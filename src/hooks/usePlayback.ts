/* ── Stream Playback, Built-in HLS Target, Hybrid Auto-Failover & Quick Backup Switching Hook ── */

import { useState, useCallback, useRef, useEffect } from 'react';
import type { Dispatch, MutableRefObject } from 'react';
import type { AppStore, Channel, DiscoverItem, EngineStatus, StreamID } from '@/types';
import type { Action } from '@/state/storeReducer';
import type { HlsBackupOption, HlsPlayerTarget } from '@/components/HlsPlayerDialog';
import { buildSingleChannelM3U, downloadM3U, isHLSStream, isInfohashStream } from '@/utils/m3u';
import { computeStreamRank } from '@/utils/categorizer';
import { resolveChannelStreamIndex } from '@/utils/playbackHelpers';
import { playInEngine } from '@/api/acedeckApi';
import { AceDeckPlayer, isNativeAndroid } from '@/native/platform';
import type { NativePlayerLaunchResult } from '@/native/platform';
import type { NotifyFn } from './useToast';

const HTTP_URL_RE = /^https?:\/\/\S+$/i;
const HEX40_RE = /^[a-fA-F0-9]{40}$/;
const MAX_FAILOVER_ATTEMPTS = 6;

function getCleanHttpUrl(url?: string | null): string {
  const trimmed = (url || '').trim();
  return HTTP_URL_RE.test(trimmed) ? trimmed : '';
}

interface UsePlaybackParams {
  storeRef: MutableRefObject<AppStore>;
  engineRef: MutableRefObject<EngineStatus>;
  dispatch: Dispatch<Action>;
  notify: NotifyFn;
}

function buildHlsBackupOptions(ch: Channel, failedIndices?: Set<number>): HlsBackupOption[] {
  return ch.ids.map((sid, idx) => ({
    cidIndex: idx,
    label: sid.originalName || ch.canonicalName,
    protocol: isHLSStream(sid) ? 'hls' : 'acestream',
    streamUrl: sid.streamUrl ?? null,
    regionTags: sid.regionTags,
    qualityTags: sid.qualityTags,
    rating: failedIndices?.has(idx) ? 'dead' : sid.lastProbe?.rating,
    score: sid.lastProbe?.score,
  }));
}

export function usePlayback({ storeRef, engineRef, dispatch, notify }: UsePlaybackParams) {
  const [hlsTarget, setHlsTarget] = useState<HlsPlayerTarget | null>(null);
  const hlsTargetRef = useRef<HlsPlayerTarget | null>(null);
  const [lastPlayedKey, setLastPlayedKey] = useState<string | null>(null);
  // Tracks already-failed HLS/backup indices during the current playback session to prevent failover loops
  const triedFailoverRef = useRef<{ channelKey: string; tried: Set<number> }>({
    channelKey: '',
    tried: new Set(),
  });
  const playRequestIdRef = useRef(0);
  const playAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      playAbortRef.current?.abort();
      playAbortRef.current = null;
    };
  }, []);

  const updateHlsTarget = useCallback((next: HlsPlayerTarget | null) => {
    hlsTargetRef.current = next;
    setHlsTarget(next);
  }, []);

  const closeHlsPlayer = useCallback(() => {
    playRequestIdRef.current += 1;
    playAbortRef.current?.abort();
    playAbortRef.current = null;
    updateHlsTarget(null);
  }, [updateHlsTarget]);

  /* ── Deferred PROMOTE for HLS streams once real video playback is confirmed ── */
  const onPlaybackHealthy = useCallback(
    (channelKey: string, cidIndex: number, streamUrl?: string) => {
      if (!Object.prototype.hasOwnProperty.call(storeRef.current.channels, channelKey)) return;
      const ch = storeRef.current.channels[channelKey];
      const resolvedIdx = resolveChannelStreamIndex(ch, cidIndex, {
        streamUrl: streamUrl || hlsTargetRef.current?.streamUrl,
      });
      if (!ch || resolvedIdx === -1) return;
      const targetSid = ch.ids[resolvedIdx];
      if (!targetSid || targetSid.isPrimary) return;
      dispatch({ type: 'PROMOTE', channelKey, cidIndex: resolvedIdx });
    },
    [dispatch, storeRef]
  );

  /* ── Play HLS directly in built-in player (attaches channel backups if available) ── */
  const handlePlayHls = useCallback(
    (title: string, streamUrl: string, channelKey?: string) => {
      playRequestIdRef.current += 1;
      playAbortRef.current?.abort();
      playAbortRef.current = null;
      const cleanUrl = streamUrl.trim();
      if (HTTP_URL_RE.test(cleanUrl)) {
        let backups: HlsBackupOption[] | undefined;
        let activeCidIndex: number | undefined;
        if (channelKey && Object.prototype.hasOwnProperty.call(storeRef.current.channels, channelKey)) {
          const ch = storeRef.current.channels[channelKey];
          if (ch) {
            backups = buildHlsBackupOptions(ch);
            const matchIdx = ch.ids.findIndex(id => (id.streamUrl || '').trim() === cleanUrl);
            activeCidIndex = matchIdx !== -1 ? matchIdx : 0;
          }
          setLastPlayedKey(channelKey);
          triedFailoverRef.current = {
            channelKey,
            tried: new Set(activeCidIndex !== undefined ? [activeCidIndex] : []),
          };
        } else {
          triedFailoverRef.current = { channelKey: '', tried: new Set() };
        }
        updateHlsTarget({ title, streamUrl: cleanUrl, channelKey, activeCidIndex, backups });
      } else {
        notify('ลิงก์สตรีม HLS ไม่ถูกต้อง', 'error');
      }
    },
    [notify, storeRef, updateHlsTarget]
  );

  /* ── Download single HLS M3U (or launch native Android external player directly) ── */
  const handleDownloadHlsM3U = useCallback(
    (title: string, streamUrl: string) => {
      const cleanUrl = streamUrl.trim();
      if (!HTTP_URL_RE.test(cleanUrl)) {
        notify('ลิงก์สตรีม HLS ไม่ถูกต้อง', 'error');
        return;
      }
      const safeTitle = title.replace(/[\r\n]+/g, ' ').trim() || 'AceDeck Stream';
      if (isNativeAndroid()) {
        void AceDeckPlayer.openExternalPlayer({
          url: cleanUrl,
          title: safeTitle,
          mimeType: 'application/x-mpegURL',
          preferredPlayer: 'vlc',
        }).then((res: NativePlayerLaunchResult) => {
          if (res.ok) {
            notify(`กำลังเปิด ${safeTitle} ใน ${res.launched || 'แอปเล่นวิดีโอ'}`, 'info');
          } else {
            notify(res.error || 'ไม่พบแอป VLC / แอปเล่นวิดีโอบนแท็บเล็ต', 'error');
          }
        }).catch(() => {
          notify('ไม่สามารถเปิดแอปเล่นวิดีโอภายนอกได้', 'error');
        });
        return;
      }
      const tempSid: StreamID = {
        cid: '',
        streamUrl: cleanUrl,
        protocol: 'hls',
        originalName: title,
        qualityTags: [],
        sources: [],
        isPrimary: true,
        isPinned: false,
        lastProbe: null,
      };
      const m3u = buildSingleChannelM3U(safeTitle, tempSid, storeRef.current.settings);
      downloadM3U(m3u, `${safeTitle.replace(/[^a-zA-Z0-9]/g, '_') || 'stream'}.m3u`);
      notify(`ดาวน์โหลดไฟล์ .m3u สำหรับ ${safeTitle} แล้ว`, 'info');
    },
    [notify, storeRef]
  );

  /* ── Play channel (Built-in HLS Player + Pre-flight Verified Hybrid Auto-Failover Ace ↔ HLS) ── */
  const playChannel = useCallback(
    async (
      channelKey: string,
      startAtIndex?: number,
      opts?: { isFailover?: boolean }
    ): Promise<boolean> => {
      const reqId = opts?.isFailover ? playRequestIdRef.current : ++playRequestIdRef.current;
      if (!opts?.isFailover) {
        playAbortRef.current?.abort();
        playAbortRef.current = null;
      }

      const currentStore = storeRef.current;
      if (!Object.prototype.hasOwnProperty.call(currentStore.channels, channelKey)) {
        notify('ไม่พบข้อมูลสตรีมของช่องนี้', 'error');
        return false;
      }
      const ch = currentStore.channels[channelKey];
      if (!ch || !ch.ids.length) {
        notify('ไม่พบข้อมูลสตรีมของช่องนี้', 'error');
        return false;
      }

      const primaryIdxRaw = ch.ids.findIndex(id => id.isPrimary);
      const originalPrimaryIdx = primaryIdxRaw !== -1 ? primaryIdxRaw : 0;
      const primaryIdx =
        typeof startAtIndex === 'number' && startAtIndex >= 0 && startAtIndex < ch.ids.length
          ? startAtIndex
          : originalPrimaryIdx;
      const primary = ch.ids[primaryIdx];
      if (!primary) return false;

      const preferredPlayer = currentStore.settings.preferredPlayer;
      const nowMs = Date.now();
      const engineOnline = engineRef.current.online;

      // Maintain per-session failover tracker inside playChannel
      if (
        (!opts?.isFailover && startAtIndex === undefined) ||
        triedFailoverRef.current.channelKey !== channelKey
      ) {
        triedFailoverRef.current = { channelKey, tried: new Set() };
      }
      triedFailoverRef.current.tried.add(primaryIdx);

      const excludeTried = Boolean(opts?.isFailover || startAtIndex !== undefined);
      const isKnownDeadHlsPrimary =
        isHLSStream(primary) &&
        startAtIndex === undefined &&
        !opts?.isFailover &&
        primary.lastProbe?.rating === 'dead';

      const hasValidNonDeadBackup = ch.ids.some((id, idx) => {
        if (idx === primaryIdx) return false;
        if (excludeTried && triedFailoverRef.current.tried.has(idx)) return false;
        if (id.lastProbe?.rating === 'dead') return false;
        if (isHLSStream(id)) return Boolean(getCleanHttpUrl(id.streamUrl));
        return engineOnline && Boolean(id.cid);
      });

      // If starting on HLS, open directly in built-in HLS player unless it is a known-dead primary with valid backups
      if (isHLSStream(primary)) {
        const cleanPrimaryUrl = getCleanHttpUrl(primary.streamUrl);
        if (cleanPrimaryUrl && !(isKnownDeadHlsPrimary && hasValidNonDeadBackup)) {
          if (playRequestIdRef.current !== reqId) return true;
          setLastPlayedKey(channelKey);
          const failedBeforeThis = opts?.isFailover
            ? new Set(Array.from(triedFailoverRef.current.tried).filter(i => i !== primaryIdx))
            : undefined;
          updateHlsTarget({
            title: ch.canonicalName,
            streamUrl: cleanPrimaryUrl,
            channelKey,
            activeCidIndex: primaryIdx,
            backups: buildHlsBackupOptions(ch, failedBeforeThis),
          });
          return true;
        }
        // Known-dead HLS primary with backup, or invalid HLS URL -> fall through to hybrid candidate loop
      }

      // Build Hybrid candidate list: primary (if valid/not skipped) + ranked non-dead backups,
      // ensuring the best non-dead HLS backup is never truncated behind 6+ Ace CIDs
      const includePrimary = isHLSStream(primary)
        ? Boolean(getCleanHttpUrl(primary.streamUrl)) &&
          !(isKnownDeadHlsPrimary && hasValidNonDeadBackup)
        : Boolean(primary.cid);

      const rankedBackups = ch.ids
        .map((sid, idx) => ({ sid, idx, rank: computeStreamRank(sid, nowMs) }))
        .filter(({ sid, idx }) => {
          if (idx === primaryIdx) return false;
          if (excludeTried && triedFailoverRef.current.tried.has(idx)) return false;
          if (sid.lastProbe?.rating === 'dead') return false;
          if (isHLSStream(sid)) return Boolean(getCleanHttpUrl(sid.streamUrl));
          return engineOnline && Boolean(sid.cid);
        })
        .sort((a, b) => {
          if (b.rank.healthBucket !== a.rank.healthBucket) return b.rank.healthBucket - a.rank.healthBucket;
          return b.rank.subScore - a.rank.subScore;
        });

      const maxBackupSlots = Math.max(0, MAX_FAILOVER_ATTEMPTS - (includePrimary ? 1 : 0));
      let selectedBackups = rankedBackups.slice(0, maxBackupSlots);
      const bestHlsBackup = rankedBackups.find(b => isHLSStream(b.sid));
      if (bestHlsBackup && maxBackupSlots > 0 && !selectedBackups.some(b => isHLSStream(b.sid))) {
        selectedBackups = [...selectedBackups.slice(0, maxBackupSlots - 1), bestHlsBackup];
      }

      const candidates = [
        ...(includePrimary ? [{ sid: primary, idx: primaryIdx }] : []),
        ...selectedBackups.map(({ sid, idx }) => ({ sid, idx })),
      ];

      if (engineOnline || (isHLSStream(primary) && candidates.length > 0)) {
        let sawDead = false;
        const failedIndicesInRun = new Set<number>(
          opts?.isFailover
            ? Array.from(triedFailoverRef.current.tried).filter(i => i !== primaryIdx)
            : []
        );

        for (let attemptIdx = 0; attemptIdx < candidates.length; attemptIdx++) {
          if (playRequestIdRef.current !== reqId) return true;
          const candidate = candidates[attemptIdx];

          // Hybrid failover to HLS backup (deferred PROMOTE happens only on onPlaybackHealthy)
          if (isHLSStream(candidate.sid)) {
            const cleanCandidateUrl = getCleanHttpUrl(candidate.sid.streamUrl);
            if (cleanCandidateUrl) {
              setLastPlayedKey(channelKey);
              if (attemptIdx > 0 || isKnownDeadHlsPrimary) {
                notify(`ลิงก์หลักไม่พร้อมใช้งาน — สลับไปเปิดลิงก์ HLS สำรองสำหรับ ${ch.canonicalName}`, 'info');
              }
              updateHlsTarget({
                title: ch.canonicalName,
                streamUrl: cleanCandidateUrl,
                channelKey,
                activeCidIndex: candidate.idx,
                backups: buildHlsBackupOptions(ch, failedIndicesInRun),
              });
              return true;
            }
            continue;
          }

          if (!engineOnline) continue;

          const playController = new AbortController();
          playAbortRef.current?.abort();
          playAbortRef.current = playController;

          try {
            const data = await playInEngine(
              candidate.sid.cid,
              isInfohashStream(candidate.sid) ? 'infohash' : 'content_id',
              preferredPlayer,
              ch.canonicalName,
              playController.signal
            );
            if (playAbortRef.current === playController) playAbortRef.current = null;
            if (playRequestIdRef.current !== reqId) return true;

            if (data?.ok) {
              const latestChannels = storeRef.current.channels;
              const latestCh = Object.prototype.hasOwnProperty.call(latestChannels, channelKey)
                ? latestChannels[channelKey]
                : null;
              const resolvedIdx = resolveChannelStreamIndex(latestCh, candidate.idx, {
                cid: candidate.sid.cid,
              });
              const targetIdx = resolvedIdx !== -1 ? resolvedIdx : candidate.idx;
              if (data.resolvedAs === 'infohash' && !isInfohashStream(candidate.sid) && resolvedIdx !== -1) {
                dispatch({
                  type: 'UPDATE_STREAM_KIND',
                  channelKey,
                  cidIndex: resolvedIdx,
                  streamKind: 'infohash',
                });
              }
              setLastPlayedKey(channelKey);
              updateHlsTarget(null);
              const playerNote = data.player ? ` ใน ${data.player}` : '';
              const metaNote =
                typeof data.peers === 'number' && data.peers > 0
                  ? ` (${data.peers} peers)`
                  : '';
              if (attemptIdx > 0 || targetIdx !== originalPrimaryIdx) {
                if (resolvedIdx !== -1) {
                  dispatch({ type: 'PROMOTE', channelKey, cidIndex: resolvedIdx });
                }
                notify(`เปิดช่อง ${ch.canonicalName}${playerNote} ด้วยลิงก์สำรองสำเร็จ${metaNote}`, 'info');
              } else {
                notify(`กำลังเปิดช่อง ${ch.canonicalName}${playerNote}${metaNote}`, 'info');
              }
              return true;
            }

            if (data?.dead) {
              sawDead = true;
              failedIndicesInRun.add(candidate.idx);
              triedFailoverRef.current.tried.add(candidate.idx);
              const latestChannels = storeRef.current.channels;
              const latestCh = Object.prototype.hasOwnProperty.call(latestChannels, channelKey)
                ? latestChannels[channelKey]
                : null;
              const failedResolvedIdx = resolveChannelStreamIndex(latestCh, candidate.idx, {
                cid: candidate.sid.cid,
              });
              if (failedResolvedIdx !== -1) {
                dispatch({
                  type: 'RECORD_PLAY_FAILURE',
                  channelKey,
                  cidIndex: failedResolvedIdx,
                  reason: data.reason || 'offline',
                });
              }
              if (attemptIdx + 1 < candidates.length) {
                const nextIsHls = isHLSStream(candidates[attemptIdx + 1].sid);
                notify(
                  nextIsHls
                    ? `ลิงก์ Ace Stream ไม่มี peer/ออฟไลน์ — กำลังสลับไปลอง HLS สำรอง...`
                    : `ลิงก์ไม่มี peer/ออฟไลน์ — กำลังลองลิงก์สำรอง (${attemptIdx + 2}/${candidates.length})...`,
                  'info'
                );
                continue;
              }
              notify(`ช่อง ${ch.canonicalName} ออฟไลน์หรือไม่มี peer ทุกลิงก์ในขณะนี้`, 'error');
              return false;
            }
            // Non-dead engine failure (e.g. HTTP 500 or { ok: false, error: 'No players available' })
            failedIndicesInRun.add(candidate.idx);
            triedFailoverRef.current.tried.add(candidate.idx);
            const nextHlsCandidate = candidates
              .slice(attemptIdx + 1)
              .find(c => isHLSStream(c.sid) && Boolean(c.sid.streamUrl && HTTP_URL_RE.test(c.sid.streamUrl.trim())));
            if (nextHlsCandidate) {
              notify(`เปิดผ่าน Engine ไม่สำเร็จ — กำลังสลับไปลอง HLS สำรองสำหรับ ${ch.canonicalName}...`, 'info');
              setLastPlayedKey(channelKey);
              updateHlsTarget({
                title: ch.canonicalName,
                streamUrl: nextHlsCandidate.sid.streamUrl!.trim(),
                channelKey,
                activeCidIndex: nextHlsCandidate.idx,
                backups: buildHlsBackupOptions(ch, failedIndicesInRun),
              });
              return true;
            }

            notify(
              data?.error
                ? `ไม่สามารถเปิดช่อง ${ch.canonicalName} ผ่าน Engine ได้ (${data.error})`
                : `ไม่สามารถเปิดช่อง ${ch.canonicalName} ผ่าน Engine ได้`,
              'error'
            );
            return false;
          } catch (err) {
            if (playAbortRef.current === playController) playAbortRef.current = null;
            if (
              playRequestIdRef.current !== reqId ||
              playController.signal.aborted ||
              (err instanceof Error && err.name === 'AbortError')
            ) {
              return true;
            }
            failedIndicesInRun.add(candidate.idx);
            triedFailoverRef.current.tried.add(candidate.idx);
            const nextHlsCandidate = candidates
              .slice(attemptIdx + 1)
              .find(c => isHLSStream(c.sid) && Boolean(getCleanHttpUrl(c.sid.streamUrl)));
            if (nextHlsCandidate) {
              notify(`เชื่อมต่อ Engine ไม่สำเร็จ — กำลังสลับไปลอง HLS สำรองสำหรับ ${ch.canonicalName}...`, 'info');
              setLastPlayedKey(channelKey);
              updateHlsTarget({
                title: ch.canonicalName,
                streamUrl: getCleanHttpUrl(nextHlsCandidate.sid.streamUrl),
                channelKey,
                activeCidIndex: nextHlsCandidate.idx,
                backups: buildHlsBackupOptions(ch, failedIndicesInRun),
              });
              return true;
            }
            notify('เชื่อมต่อ Ace Stream Engine ไม่สำเร็จ', 'error');
            return false;
          }
        }

        if (sawDead || candidates.length === 0) {
          notify(`ช่อง ${ch.canonicalName} ออฟไลน์หรือไม่มี peer ทุกลิงก์ในขณะนี้`, 'error');
          return false;
        }
        return false;
      }

      // Engine offline fallback: if primary is already known dead and a valid HLS backup exists, use it!
      if (primary.lastProbe?.rating === 'dead') {
        const hlsBackupIdx = ch.ids.findIndex(
          (id, idx) =>
            idx !== primaryIdx &&
            isHLSStream(id) &&
            id.lastProbe?.rating !== 'dead' &&
            Boolean(getCleanHttpUrl(id.streamUrl))
        );
        if (hlsBackupIdx !== -1) {
          const hlsSid = ch.ids[hlsBackupIdx];
          setLastPlayedKey(channelKey);
          updateHlsTarget({
            title: ch.canonicalName,
            streamUrl: getCleanHttpUrl(hlsSid.streamUrl),
            channelKey,
            activeCidIndex: hlsBackupIdx,
            backups: buildHlsBackupOptions(ch),
          });
          notify(`สลับไปเปิดลิงก์ HLS สำรองสำหรับ ${ch.canonicalName}`, 'info');
          return true;
        }
      }

      if (isHLSStream(primary)) {
        notify(`ไม่พบลิงก์สตรีม HLS ที่ถูกต้องสำหรับช่อง ${ch.canonicalName}`, 'error');
        return false;
      }

      const primaryCid = (primary.cid || '').trim();
      if (!primaryCid) {
        notify(`ไม่พบ Content ID ที่ถูกต้องสำหรับช่อง ${ch.canonicalName}`, 'error');
        return false;
      }

      if (isNativeAndroid()) {
        if (!HEX40_RE.test(primaryCid)) {
          notify(`Content ID ของช่อง ${ch.canonicalName} ไม่ถูกต้อง`, 'error');
          return false;
        }
        setLastPlayedKey(channelKey);
        if (preferredPlayer === 'aceplayer') {
          const res = await AceDeckPlayer.openAceStream({ cid: primaryCid }).catch(() => ({
            ok: false,
            error: 'ไม่สามารถเรียกแอป Ace Stream ได้',
          }));
          if (playRequestIdRef.current !== reqId) return true;
          if (res.ok) {
            notify(`กำลังเปิดช่อง ${ch.canonicalName} ใน Ace Stream`, 'info');
            return true;
          }
          notify(
            res.error || 'กรุณาติดตั้งและเปิดแอป Ace Stream Engine บนแท็บเล็ตก่อนเปิดช่องนี้',
            'error'
          );
          return false;
        }
        notify(
          'Ace Stream Engine ออฟไลน์ — แตะปุ่ม "Engine ออฟไลน์" มุมซ้ายล่าง หรือตั้ง Host เป็น IP ของ PC เพื่อเล่นผ่าน VLC โดยไม่ติด Pro',
          'error'
        );
        return false;
      }
      if (isInfohashStream(primary)) {
        const m3u = buildSingleChannelM3U(ch.canonicalName, primary, currentStore.settings);
        if (!m3u) {
          notify(`ลิงก์สตรีมของช่อง ${ch.canonicalName} ไม่ถูกต้อง`, 'error');
          return false;
        }
        setLastPlayedKey(channelKey);
        downloadM3U(m3u, `${ch.canonicalName.replace(/[^a-zA-Z0-9]/g, '_') || 'stream'}.m3u`);
        notify(`ดาวน์โหลดไฟล์ .m3u สำหรับช่อง ${ch.canonicalName} แล้ว`, 'info');
      } else {
        if (!HEX40_RE.test(primaryCid)) {
          notify(`Content ID ของช่อง ${ch.canonicalName} ไม่ถูกต้อง`, 'error');
          return false;
        }
        setLastPlayedKey(channelKey);
        window.open(`acestream://${primaryCid}`, '_blank', 'noopener,noreferrer');
        notify(`กำลังเปิดช่อง ${ch.canonicalName} (acestream://)`, 'info');
      }
      return true;
    },
    [dispatch, engineRef, notify, storeRef, updateHlsTarget]
  );

  /* ── Quick Switch to Next Backup (1-click escape from stuttering stream) ── */
  const switchToNextBackup = useCallback(
    async (channelKey: string): Promise<boolean> => {
      const currentStore = storeRef.current;
      if (!Object.prototype.hasOwnProperty.call(currentStore.channels, channelKey)) return false;
      const ch = currentStore.channels[channelKey];
      if (!ch || ch.ids.length <= 1) {
        notify('ช่องนี้ยังไม่มีลิงก์สำรองอื่น — กด "หาลิงก์สำรองเพิ่ม" ในเมนู ⋯ ได้เลย', 'info');
        return false;
      }

      const primaryIdxRaw = ch.ids.findIndex(id => id.isPrimary);
      const fallbackPrimaryIdx = primaryIdxRaw !== -1 ? primaryIdxRaw : 0;
      const activeTarget = hlsTargetRef.current;
      const currentIdx =
        activeTarget?.channelKey === channelKey &&
        typeof activeTarget.activeCidIndex === 'number' &&
        activeTarget.activeCidIndex >= 0 &&
        activeTarget.activeCidIndex < ch.ids.length
          ? activeTarget.activeCidIndex
          : fallbackPrimaryIdx;

      const isValidCandidate = (cand: StreamID) =>
        isHLSStream(cand) ? Boolean(getCleanHttpUrl(cand.streamUrl)) : Boolean(cand.cid);
      const isPlayableNow = (cand: StreamID) =>
        isValidCandidate(cand) && (isHLSStream(cand) || engineRef.current.online);

      // Prefer next non-dead stream that is playable right now, then any non-dead valid stream, then any valid stream
      let nextIdx = -1;
      for (let offset = 1; offset < ch.ids.length; offset++) {
        const candidateIdx = (currentIdx + offset) % ch.ids.length;
        const cand = ch.ids[candidateIdx];
        if (cand.lastProbe?.rating !== 'dead' && isPlayableNow(cand)) {
          nextIdx = candidateIdx;
          break;
        }
      }
      if (nextIdx === -1) {
        for (let offset = 1; offset < ch.ids.length; offset++) {
          const candidateIdx = (currentIdx + offset) % ch.ids.length;
          const cand = ch.ids[candidateIdx];
          if (cand.lastProbe?.rating !== 'dead' && isValidCandidate(cand)) {
            nextIdx = candidateIdx;
            break;
          }
        }
      }
      if (nextIdx === -1) {
        for (let offset = 1; offset < ch.ids.length; offset++) {
          const candidateIdx = (currentIdx + offset) % ch.ids.length;
          if (isValidCandidate(ch.ids[candidateIdx])) {
            nextIdx = candidateIdx;
            break;
          }
        }
      }
      if (nextIdx === -1) {
        nextIdx = (currentIdx + 1) % ch.ids.length;
      }

      triedFailoverRef.current = { channelKey, tried: new Set([currentIdx, nextIdx]) };
      notify(`สลับไปลิงก์สำรอง #${nextIdx + 1} ของ ${ch.canonicalName}...`, 'info');
      return await playChannel(channelKey, nextIdx);
    },
    [engineRef, notify, playChannel, storeRef]
  );

  /* ── Select a Specific Backup from inside HlsPlayerDialog ── */
  const selectChannelBackup = useCallback(
    async (channelKey: string, cidIndex: number): Promise<boolean> => {
      triedFailoverRef.current = { channelKey, tried: new Set([cidIndex]) };
      return await playChannel(channelKey, cidIndex);
    },
    [playChannel]
  );

  /* ── Auto-Failover when Built-in HLS Player hits a Fatal Error (HLS -> Next HLS / Ace Stream) ── */
  const handleHlsFatalError = useCallback(
    async (channelKey: string, failedCidIndex: number, failedStreamUrl?: string): Promise<boolean> => {
      const reqId = playRequestIdRef.current;
      const currentStore = storeRef.current;
      if (!Object.prototype.hasOwnProperty.call(currentStore.channels, channelKey)) return false;
      const ch = currentStore.channels[channelKey];
      if (!ch || ch.ids.length <= 1) return false;

      const resolvedFailedIdx = resolveChannelStreamIndex(ch, failedCidIndex, {
        streamUrl: failedStreamUrl || hlsTargetRef.current?.streamUrl,
      });

      if (resolvedFailedIdx !== -1) {
        dispatch({
          type: 'RECORD_PLAY_FAILURE',
          channelKey,
          cidIndex: resolvedFailedIdx,
          reason: 'hls-fatal',
        });
      }

      const effectiveFailedIdx = resolvedFailedIdx !== -1 ? resolvedFailedIdx : failedCidIndex;
      if (triedFailoverRef.current.channelKey !== channelKey) {
        triedFailoverRef.current = { channelKey, tried: new Set([effectiveFailedIdx]) };
      } else {
        triedFailoverRef.current.tried.add(effectiveFailedIdx);
      }

      const nowMs = Date.now();
      const engineOnline = engineRef.current.online;
      const nextCandidates = ch.ids
        .map((sid, idx) => ({ sid, idx, rank: computeStreamRank(sid, nowMs) }))
        .filter(({ sid, idx }) => {
          if (idx === effectiveFailedIdx || triedFailoverRef.current.tried.has(idx)) return false;
          if (sid.lastProbe?.rating === 'dead') return false;
          if (isHLSStream(sid)) return Boolean(getCleanHttpUrl(sid.streamUrl));
          return engineOnline && Boolean(sid.cid);
        })
        .sort((a, b) => {
          if (b.rank.healthBucket !== a.rank.healthBucket) return b.rank.healthBucket - a.rank.healthBucket;
          return b.rank.subScore - a.rank.subScore;
        });

      if (nextCandidates.length === 0) return false;

      const next = nextCandidates[0];
      const nextIsHls = isHLSStream(next.sid);
      notify(
        nextIsHls
          ? `ลิงก์ HLS เดิมเสีย — กำลังสลับไปลิงก์ HLS สำรองของ ${ch.canonicalName}...`
          : `ลิงก์ HLS เสีย — กำลังสลับไปเปิดลิงก์ Ace Stream สำรองของ ${ch.canonicalName}...`,
        'info'
      );

      const switched = await playChannel(channelKey, next.idx, { isFailover: true });
      if (playRequestIdRef.current !== reqId) return true;
      return switched;
    },
    [dispatch, engineRef, notify, playChannel, storeRef]
  );

  /* ── Discover: Play Item directly (returns Promise<void> for per-item loading spinner) ── */
  const handlePlayDiscoverItem = useCallback(
    async (item: DiscoverItem): Promise<void> => {
      const reqId = ++playRequestIdRef.current;
      playAbortRef.current?.abort();
      playAbortRef.current = null;

      const displayName = item.canonicalName || item.name || 'AceDeck Stream';
      const isHls = item.protocol === 'hls' || (!item.cid && Boolean(item.streamUrl));

      if (isHls) {
        const cleanUrl = (item.streamUrl || '').trim();
        if (cleanUrl && HTTP_URL_RE.test(cleanUrl)) {
          updateHlsTarget({ title: displayName, streamUrl: cleanUrl });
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
        const playController = new AbortController();
        playAbortRef.current = playController;
        try {
          const data = await playInEngine(
            cid,
            streamKind,
            storeRef.current.settings.preferredPlayer,
            displayName,
            playController.signal
          );
          if (playRequestIdRef.current !== reqId) return;
          if (data?.ok) {
            const playerNote = data.player ? ` ใน ${data.player}` : '';
            const metaNote =
              typeof data.peers === 'number' && data.peers > 0
                ? ` (${data.peers} peers)`
                : '';
            notify(`กำลังเปิดช่อง ${displayName}${playerNote}${metaNote}`, 'info');
            return;
          }
          if (data?.dead) {
            notify(`ช่อง ${displayName} ออฟไลน์หรือไม่มี peer อยู่ในขณะนี้`, 'error');
            return;
          }
          notify(
            data?.error
              ? `ไม่สามารถเปิดช่อง ${displayName} ผ่าน Engine ได้ (${data.error})`
              : `ไม่สามารถเปิดช่อง ${displayName} ผ่าน Engine ได้`,
            'error'
          );
          return;
        } catch (err) {
          if (
            playRequestIdRef.current !== reqId ||
            playController.signal.aborted ||
            (err instanceof Error && err.name === 'AbortError')
          ) {
            return;
          }
          notify('เชื่อมต่อ Ace Stream Engine ไม่สำเร็จ', 'error');
          return;
        } finally {
          if (playAbortRef.current === playController) {
            playAbortRef.current = null;
          }
        }
      }

      if (isNativeAndroid()) {
        if (storeRef.current.settings.preferredPlayer === 'aceplayer') {
          const res = await AceDeckPlayer.openAceStream({ cid }).catch(() => ({
            ok: false,
            error: 'ไม่สามารถเรียกแอป Ace Stream ได้',
          }));
          if (playRequestIdRef.current !== reqId) return;
          if (res.ok) {
            notify(`กำลังเปิดช่อง ${displayName} ใน Ace Stream`, 'info');
          } else {
            notify(
              res.error || 'กรุณาติดตั้งและเปิดแอป Ace Stream Engine บนแท็บเล็ตก่อนเปิดช่องนี้',
              'error'
            );
          }
          return;
        }
        notify(
          'Ace Stream Engine ออฟไลน์ — แตะปุ่ม "Engine ออฟไลน์" มุมซ้ายล่าง หรือตั้ง Host เป็น IP ของ PC เพื่อเล่นผ่าน VLC โดยไม่ติด Pro',
          'error'
        );
        return;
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
        notify(`ดาวน์โหลดไฟล์ .m3u สำหรับ ${displayName} แล้ว`, 'info');
      } else {
        window.open(`acestream://${cid}`, '_blank', 'noopener,noreferrer');
        notify(`กำลังเปิดช่อง ${displayName} (acestream://)`, 'info');
      }
    },
    [engineRef, notify, storeRef, updateHlsTarget]
  );

  return {
    hlsTarget,
    lastPlayedKey,
    closeHlsPlayer,
    onPlaybackHealthy,
    playChannel,
    switchToNextBackup,
    selectChannelBackup,
    handleHlsFatalError,
    handlePlayDiscoverItem,
    handlePlayHls,
    handleDownloadHlsM3U,
  };
}
