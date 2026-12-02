/* ── Stream Playback, Built-in HLS Target & Ace Stream Auto-Failover Hook ── */

import { useState, useCallback } from 'react';
import type { Dispatch, MutableRefObject } from 'react';
import type { AppStore, DiscoverItem, EngineStatus, StreamID } from '@/types';
import type { Action } from '@/state/storeReducer';
import type { HlsPlayerTarget } from '@/components/HlsPlayerDialog';
import { buildSingleChannelM3U, downloadM3U, isHLSStream, isInfohashStream } from '@/utils/m3u';
import { playInEngine } from '@/api/acedeckApi';
import type { NotifyFn } from './useToast';

const HTTP_URL_RE = /^https?:\/\//i;

interface UsePlaybackParams {
  storeRef: MutableRefObject<AppStore>;
  engineRef: MutableRefObject<EngineStatus>;
  dispatch: Dispatch<Action>;
  notify: NotifyFn;
}

export function usePlayback({ storeRef, engineRef, dispatch, notify }: UsePlaybackParams) {
  const [hlsTarget, setHlsTarget] = useState<HlsPlayerTarget | null>(null);
  const [lastPlayedKey, setLastPlayedKey] = useState<string | null>(null);

  const closeHlsPlayer = useCallback(() => {
    setHlsTarget(null);
  }, []);

  /* ── Play HLS directly in built-in player ── */
  const handlePlayHls = useCallback(
    (title: string, streamUrl: string, channelKey?: string) => {
      if (HTTP_URL_RE.test(streamUrl)) {
        if (channelKey) setLastPlayedKey(channelKey);
        setHlsTarget({ title, streamUrl });
      } else {
        notify('ลิงก์สตรีม HLS ไม่ถูกต้อง', 'error');
      }
    },
    [notify]
  );

  /* ── Download single HLS M3U (from HlsPlayerDialog) ── */
  const handleDownloadHlsM3U = useCallback(
    (title: string, streamUrl: string) => {
      if (!HTTP_URL_RE.test(streamUrl)) {
        notify('ลิงก์สตรีม HLS ไม่ถูกต้อง', 'error');
        return;
      }
      const safeTitle = title.replace(/[\r\n]+/g, ' ').trim() || 'AceDeck Stream';
      const m3u = `#EXTM3U\n#EXTINF:-1,${safeTitle}\n${streamUrl}\n`;
      downloadM3U(m3u, `${safeTitle.replace(/[^a-zA-Z0-9]/g, '_') || 'stream'}.m3u`);
      notify(`ดาวน์โหลดไฟล์ .m3u สำหรับ ${safeTitle} แล้ว`, 'info');
    },
    [notify]
  );

  /* ── Play channel (Built-in HLS Player + Smart Auto-Failover up to 3 attempts) ── */
  const playChannel = useCallback(
    async (channelKey: string) => {
      const currentStore = storeRef.current;
      if (!Object.prototype.hasOwnProperty.call(currentStore.channels, channelKey)) return;
      const ch = currentStore.channels[channelKey];
      if (!ch || !ch.ids.length) return;
      const primaryIdxRaw = ch.ids.findIndex(id => id.isPrimary);
      const primaryIdx = primaryIdxRaw !== -1 ? primaryIdxRaw : 0;
      const primary = ch.ids[primaryIdx];
      if (!primary) return;

      if (isHLSStream(primary)) {
        if (primary.streamUrl && HTTP_URL_RE.test(primary.streamUrl)) {
          setLastPlayedKey(channelKey);
          setHlsTarget({ title: ch.canonicalName, streamUrl: primary.streamUrl });
        } else {
          notify(`ไม่พบลิงก์สตรีม HLS ที่ถูกต้องสำหรับช่อง ${ch.canonicalName}`, 'error');
        }
        return;
      }

      if (engineRef.current.online) {
        const backups = ch.ids
          .map((sid, idx) => ({ sid, idx }))
          .filter(({ sid, idx }) => idx !== primaryIdx && !isHLSStream(sid) && sid.lastProbe?.rating !== 'dead')
          .sort((a, b) => (b.sid.lastProbe?.score ?? -1) - (a.sid.lastProbe?.score ?? -1));

        const candidates = [{ sid: primary, idx: primaryIdx }, ...backups].slice(0, 3);
        let sawDead = false;

        for (let attemptIdx = 0; attemptIdx < candidates.length; attemptIdx++) {
          const candidate = candidates[attemptIdx];
          try {
            const data = await playInEngine(
              candidate.sid.cid,
              isInfohashStream(candidate.sid) ? 'infohash' : 'content_id'
            );
            if (data?.ok) {
              setLastPlayedKey(channelKey);
              if (attemptIdx > 0) {
                dispatch({ type: 'PROMOTE', channelKey, cidIndex: candidate.idx });
                notify(`เปิดช่อง ${ch.canonicalName} ด้วยลิงก์สำรองสำเร็จ`, 'info');
              } else {
                notify(`กำลังเปิดช่อง ${ch.canonicalName}`, 'info');
              }
              return;
            }
            if (data?.dead) {
              sawDead = true;
              if (attemptIdx + 1 < candidates.length) {
                notify(
                  `ลิงก์หลักออฟไลน์ — กำลังลองลิงก์สำรอง (${attemptIdx + 2}/${candidates.length})...`,
                  'info'
                );
                continue;
              }
              notify(`ช่อง ${ch.canonicalName} ออฟไลน์ทุกลิงก์ในขณะนี้`, 'error');
              return;
            }
          } catch {
            notify('เชื่อมต่อ Ace Stream Engine ไม่สำเร็จ', 'error');
            break;
          }
        }

        if (sawDead) {
          notify(`ช่อง ${ch.canonicalName} ออฟไลน์ทุกลิงก์ในขณะนี้`, 'error');
          return;
        }
      }

      setLastPlayedKey(channelKey);
      if (isInfohashStream(primary)) {
        const m3u = buildSingleChannelM3U(ch.canonicalName, primary, currentStore.settings);
        downloadM3U(m3u, `${ch.canonicalName.replace(/[^a-zA-Z0-9]/g, '_') || 'stream'}.m3u`);
        notify(`ดาวน์โหลดไฟล์ .m3u สำหรับช่อง ${ch.canonicalName} แล้ว`, 'info');
      } else {
        window.open(`acestream://${primary.cid}`, '_blank', 'noopener,noreferrer');
        notify(`กำลังเปิดช่อง ${ch.canonicalName}`, 'info');
      }
    },
    [dispatch, engineRef, notify, storeRef]
  );

  /* ── Discover: Play Item directly (returns Promise<void> for per-item loading spinner) ── */
  const handlePlayDiscoverItem = useCallback(
    async (item: DiscoverItem): Promise<void> => {
      const displayName = item.canonicalName || item.name || 'AceDeck Stream';
      const isHls = item.protocol === 'hls' || (!item.cid && Boolean(item.streamUrl));

      if (isHls) {
        if (item.streamUrl && HTTP_URL_RE.test(item.streamUrl)) {
          setHlsTarget({ title: displayName, streamUrl: item.streamUrl });
        } else {
          notify('ไม่พบลิงก์สตรีม HLS ที่ถูกต้อง', 'error');
        }
        return;
      }

      if (!item.cid) return;
      const streamKind = item.streamKind || 'content_id';
      const isInfohash = streamKind === 'infohash';

      if (engineRef.current.online) {
        try {
          const data = await playInEngine(item.cid, streamKind);
          if (data?.ok) return;
          if (data?.dead) {
            notify(`ช่อง ${displayName} ออฟไลน์อยู่ในขณะนี้`, 'error');
            return;
          }
          notify(`ไม่สามารถเปิดช่อง ${displayName} ผ่าน Engine ได้`, 'error');
          return;
        } catch {
          notify('เชื่อมต่อ Ace Stream Engine ไม่สำเร็จ', 'error');
          return;
        }
      }

      if (isInfohash) {
        const tempSid: StreamID = {
          cid: item.cid,
          streamUrl: null,
          protocol: 'acestream',
          streamKind: 'infohash',
          originalName: displayName,
          qualityTags: item.qualityTags || [],
          sources: ['discover'],
          isPrimary: true,
          isPinned: false,
          lastProbe: null,
        };
        const m3u = buildSingleChannelM3U(displayName, tempSid, storeRef.current.settings);
        downloadM3U(m3u, `${displayName.replace(/[^a-zA-Z0-9]/g, '_') || 'stream'}.m3u`);
      } else {
        window.open(`acestream://${item.cid}`, '_blank', 'noopener,noreferrer');
      }
    },
    [engineRef, notify, storeRef]
  );

  return {
    hlsTarget,
    lastPlayedKey,
    closeHlsPlayer,
    playChannel,
    handlePlayDiscoverItem,
    handlePlayHls,
    handleDownloadHlsM3U,
  };
}
