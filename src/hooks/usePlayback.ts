/* ── Stream Playback, Built-in HLS Target & Ace Stream Auto-Failover Hook ── */

import { useState, useCallback } from 'react';
import type { Dispatch, MutableRefObject } from 'react';
import type { AppStore, DiscoverItem, EngineStatus, StreamID } from '@/types';
import type { Action } from '@/state/storeReducer';
import type { HlsPlayerTarget } from '@/components/HlsPlayerDialog';
import { buildSingleChannelM3U, downloadM3U, isHLSStream, isInfohashStream } from '@/utils/m3u';
import { playInEngine } from '@/api/acedeckApi';
import type { NotifyFn } from './useToast';

const HTTP_URL_RE = /^https?:\/\/\S+$/i;
const HEX40_RE = /^[a-fA-F0-9]{40}$/;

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
      const cleanUrl = streamUrl.trim();
      if (HTTP_URL_RE.test(cleanUrl)) {
        if (channelKey) setLastPlayedKey(channelKey);
        setHlsTarget({ title, streamUrl: cleanUrl });
      } else {
        notify('ลิงก์สตรีม HLS ไม่ถูกต้อง', 'error');
      }
    },
    [notify]
  );

  /* ── Download single HLS M3U (from HlsPlayerDialog) ── */
  const handleDownloadHlsM3U = useCallback(
    (title: string, streamUrl: string) => {
      const cleanUrl = streamUrl.trim();
      if (!HTTP_URL_RE.test(cleanUrl)) {
        notify('ลิงก์สตรีม HLS ไม่ถูกต้อง', 'error');
        return;
      }
      const safeTitle = title.replace(/[\r\n]+/g, ' ').trim() || 'AceDeck Stream';
      const m3u = `#EXTM3U\n#EXTINF:-1,${safeTitle}\n${cleanUrl}\n`;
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
        const cleanUrl = (primary.streamUrl || '').trim();
        if (cleanUrl && HTTP_URL_RE.test(cleanUrl)) {
          setLastPlayedKey(channelKey);
          setHlsTarget({ title: ch.canonicalName, streamUrl: cleanUrl });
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
                const latestChannels = storeRef.current.channels;
                const latestCh = Object.prototype.hasOwnProperty.call(latestChannels, channelKey)
                  ? latestChannels[channelKey]
                  : null;
                const resolvedIdx = latestCh
                  ? latestCh.ids.findIndex(id => id.cid === candidate.sid.cid)
                  : -1;
                if (resolvedIdx !== -1) {
                  dispatch({ type: 'PROMOTE', channelKey, cidIndex: resolvedIdx });
                }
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
            if (data && !data.ok && !data.dead) {
              notify(
                data.error
                  ? `ไม่สามารถเปิดช่อง ${ch.canonicalName} ผ่าน Engine ได้ (${data.error})`
                  : `ไม่สามารถเปิดช่อง ${ch.canonicalName} ผ่าน Engine ได้`,
                'error'
              );
              return;
            }
          } catch {
            notify('เชื่อมต่อ Ace Stream Engine ไม่สำเร็จ', 'error');
            return;
          }
        }

        if (sawDead) {
          notify(`ช่อง ${ch.canonicalName} ออฟไลน์ทุกลิงก์ในขณะนี้`, 'error');
          return;
        }
      }

      if (isInfohashStream(primary)) {
        const m3u = buildSingleChannelM3U(ch.canonicalName, primary, currentStore.settings);
        if (!m3u) {
          notify(`ลิงก์สตรีมของช่อง ${ch.canonicalName} ไม่ถูกต้อง`, 'error');
          return;
        }
        setLastPlayedKey(channelKey);
        downloadM3U(m3u, `${ch.canonicalName.replace(/[^a-zA-Z0-9]/g, '_') || 'stream'}.m3u`);
        notify(`ดาวน์โหลดไฟล์ .m3u สำหรับช่อง ${ch.canonicalName} แล้ว`, 'info');
      } else {
        const cid = (primary.cid || '').trim();
        if (!HEX40_RE.test(cid)) {
          notify(`Content ID ของช่อง ${ch.canonicalName} ไม่ถูกต้อง`, 'error');
          return;
        }
        setLastPlayedKey(channelKey);
        window.open(`acestream://${cid}`, '_blank', 'noopener,noreferrer');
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
        const cleanUrl = (item.streamUrl || '').trim();
        if (cleanUrl && HTTP_URL_RE.test(cleanUrl)) {
          setHlsTarget({ title: displayName, streamUrl: cleanUrl });
        } else {
          notify('ไม่พบลิงก์สตรีม HLS ที่ถูกต้อง', 'error');
        }
        return;
      }

      const cid = (item.cid || '').trim();
      if (!HEX40_RE.test(cid)) {
        notify(`Content ID ของช่อง ${displayName} ไม่ถูกต้อง`, 'error');
        return;
      }
      const streamKind = item.streamKind || 'content_id';
      const isInfohash = streamKind === 'infohash';

      if (engineRef.current.online) {
        try {
          const data = await playInEngine(cid, streamKind);
          if (data?.ok) return;
          if (data?.dead) {
            notify(`ช่อง ${displayName} ออฟไลน์อยู่ในขณะนี้`, 'error');
            return;
          }
          notify(
            data?.error
              ? `ไม่สามารถเปิดช่อง ${displayName} ผ่าน Engine ได้ (${data.error})`
              : `ไม่สามารถเปิดช่อง ${displayName} ผ่าน Engine ได้`,
            'error'
          );
          return;
        } catch {
          notify('เชื่อมต่อ Ace Stream Engine ไม่สำเร็จ', 'error');
          return;
        }
      }

      if (isInfohash) {
        const tempSid: StreamID = {
          cid,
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
        window.open(`acestream://${cid}`, '_blank', 'noopener,noreferrer');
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
