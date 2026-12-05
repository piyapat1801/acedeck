/* ── Single, Per-Channel Best & Smart Backup-Escalating Batch Stream Probing Hook ── */

import { useState, useRef, useCallback, useEffect } from 'react';
import type { Dispatch, MutableRefObject } from 'react';
import type { AppStore, EngineStatus, ProbeResult } from '@/types';
import type { Action } from '@/state/storeReducer';
import { probeStreamApi } from '@/api/acedeckApi';
import { computeStreamRank, hasPreferredRegion } from '@/utils/categorizer';
import { isHLSStream, isInfohashStream } from '@/utils/m3u';
import type { NotifyFn } from './useToast';

export interface QueueItem {
  channelKey: string;
  cidIndex: number;
  cid: string;
  streamUrl?: string;
  protocol?: string;
  streamKind?: 'content_id' | 'infohash';
  /** When true, if this primary probes dead/unstable, auto-enqueue top backups for this channel */
  escalateBackups?: boolean;
  /** True for escalated backup items so remaining backups for this channel can be skipped once smooth */
  isEscalatedBackup?: boolean;
}

interface UseProbeQueueParams {
  storeRef: MutableRefObject<AppStore>;
  engineRef?: MutableRefObject<EngineStatus>;
  dispatch: Dispatch<Action>;
  notify: NotifyFn;
}

const HTTP_URL_RE = /^https?:\/\//i;

const RATING_RANK: Record<string, number> = {
  smooth: 3,
  unstable: 2,
  untested: 1,
  dead: 0,
};

const RATING_THAI: Record<string, string> = {
  smooth: 'ลื่นไหล',
  unstable: 'ไม่เสถียร',
  dead: 'ออฟไลน์',
  untested: 'ยังไม่ทดสอบ',
};

interface BatchStats {
  total: number;
  smooth: number;
  unstable: number;
  dead: number;
  error: number;
  promoted: number;
  channelName?: string;
  bestRating?: 'smooth' | 'unstable' | 'dead' | 'untested';
  bestScore?: number;
}

export function useProbeQueue({ storeRef, engineRef, dispatch, notify }: UseProbeQueueParams) {
  const [testQueue, setTestQueue] = useState<QueueItem[]>([]);
  const [testingIdx, setTestingIdx] = useState(-1);
  const [testingCid, setTestingCid] = useState<string | null>(null);
  const [batchNonce, setBatchNonce] = useState(0);
  const cancelRef = useRef(false);
  const batchAbortRef = useRef<AbortController | null>(null);
  const batchNonceRef = useRef(0);
  const testQueueRef = useRef<QueueItem[]>(testQueue);
  testQueueRef.current = testQueue;
  const batchSourceRef = useRef<'batch' | 'channel-best'>('batch');
  const batchStatsRef = useRef<BatchStats>({
    total: 0,
    smooth: 0,
    unstable: 0,
    dead: 0,
    error: 0,
    promoted: 0,
  });

  useEffect(() => {
    return () => {
      batchAbortRef.current?.abort();
    };
  }, []);

  /* ── Helper: maybe auto-promote after a probe result (with EN/UK/TH tie-breaker) ── */
  const maybeAutoPromote = useCallback(
    (channelKey: string, cidIndex: number, telemetry: ProbeResult['telemetry']): boolean => {
      const currentStore = storeRef.current;
      if (!currentStore.settings.autoPromote) return false;
      if (telemetry.rating !== 'smooth' && telemetry.rating !== 'unstable') return false;

      const ch = currentStore.channels[channelKey];
      if (!ch) return false;
      const testedSid = ch.ids[cidIndex];
      const primary = ch.ids.find(id => id.isPrimary);
      if (!testedSid || !primary || primary === testedSid || primary.isPinned) return false;

      const primaryRating = primary.lastProbe?.rating || 'untested';
      const testedRatingRank = RATING_RANK[telemetry.rating] ?? 0;
      const primaryRatingRank = RATING_RANK[primaryRating] ?? 1;

      // Always promote if tested stream is strictly healthier (e.g. smooth > unstable/dead, or unstable > dead)
      if (testedRatingRank > primaryRatingRank) {
        dispatch({ type: 'PROMOTE', channelKey, cidIndex });
        return true;
      }

      // Within the same health tier (e.g. both smooth), promote if effective score (including +8 EN/UK/TH bonus) beats primary
      if (testedRatingRank === primaryRatingRank && telemetry.rating === 'smooth') {
        const testedEff = telemetry.score + (hasPreferredRegion(testedSid) ? 8 : 0);
        const primaryEff = (primary.lastProbe?.score ?? -1) + (hasPreferredRegion(primary) ? 8 : 0);
        if (testedEff > primaryEff) {
          dispatch({ type: 'PROMOTE', channelKey, cidIndex });
          return true;
        }
      }
      return false;
    },
    [dispatch, storeRef]
  );

  /* ── Test single ID (Ace Stream or HLS) ── */
  const testSingleId = useCallback(
    async (
      cidOrKey: string,
      opts?: {
        streamUrl?: string;
        protocol?: string;
        streamKind?: 'content_id' | 'infohash';
        channelKey?: string;
        cidIndex?: number;
      }
    ) => {
      const isHLS = opts?.protocol === 'hls' || (!cidOrKey && !!opts?.streamUrl);
      if (isHLS && !(opts?.streamUrl && HTTP_URL_RE.test(opts.streamUrl))) {
        notify('ไม่พบลิงก์สตรีม HLS สำหรับทดสอบ', 'error');
        return;
      }

      const targetKey = isHLS ? opts?.streamUrl || cidOrKey : cidOrKey;
      setTestingCid(targetKey);
      try {
        const payload =
          isHLS && opts?.streamUrl
            ? ({ streamUrl: opts.streamUrl, protocol: 'hls' } as const)
            : ({ cid: cidOrKey, streamKind: opts?.streamKind || 'content_id' } as const);

        const data = await probeStreamApi(payload);
        if (!data?.telemetry) {
          notify('ไม่ได้รับผลการทดสอบสตรีมจากเซิร์ฟเวอร์', 'error');
          return;
        }

        let chName = '';
        let promoted = false;

        if (opts?.channelKey !== undefined && opts?.cidIndex !== undefined) {
          if (!isHLS && data.telemetry.resolvedAs && data.telemetry.resolvedAs !== (opts.streamKind || 'content_id')) {
            dispatch({
              type: 'UPDATE_STREAM_KIND',
              channelKey: opts.channelKey,
              cidIndex: opts.cidIndex,
              streamKind: data.telemetry.resolvedAs,
            });
          }
          dispatch({
            type: 'UPDATE_PROBE',
            channelKey: opts.channelKey,
            cidIndex: opts.cidIndex,
            telemetry: data.telemetry,
          });
          promoted = maybeAutoPromote(opts.channelKey, opts.cidIndex, data.telemetry);
          chName = Object.prototype.hasOwnProperty.call(storeRef.current.channels, opts.channelKey)
            ? storeRef.current.channels[opts.channelKey]?.canonicalName || opts.channelKey
            : opts.channelKey;
        } else {
          for (const [key, ch] of Object.entries(storeRef.current.channels)) {
            const idx = ch.ids.findIndex(id =>
              isHLS ? id.streamUrl === opts?.streamUrl : id.cid === cidOrKey
            );
            if (idx !== -1) {
              if (!isHLS && data.telemetry.resolvedAs && data.telemetry.resolvedAs !== ch.ids[idx].streamKind) {
                dispatch({
                  type: 'UPDATE_STREAM_KIND',
                  channelKey: key,
                  cidIndex: idx,
                  streamKind: data.telemetry.resolvedAs,
                });
              }
              dispatch({ type: 'UPDATE_PROBE', channelKey: key, cidIndex: idx, telemetry: data.telemetry });
              promoted = maybeAutoPromote(key, idx, data.telemetry);
              chName = ch.canonicalName || key;
              break;
            }
          }
        }

        const ratingThai = RATING_THAI[data.telemetry.rating] || data.telemetry.rating;
        const chLabel = chName ? ` ${chName}` : '';
        notify(
          `ผลทดสอบ${chLabel}: ${ratingThai} (${data.telemetry.score} คะแนน)${promoted ? ' · เลื่อนเป็นลิงก์หลักแล้ว' : ''}`,
          'info'
        );
      } catch {
        notify('ทดสอบสตรีมไม่สำเร็จ', 'error');
      } finally {
        setTestingCid(prev => (prev === targetKey && !batchAbortRef.current ? null : prev));
      }
    },
    [dispatch, maybeAutoPromote, notify, storeRef]
  );

  /* ── Batch Test Queue ── */
  const startBatchTest = useCallback(
    (items: QueueItem[], opts?: { source?: 'batch' | 'channel-best'; channelName?: string }) => {
      if (items.length === 0) return;
      cancelRef.current = false;
      batchAbortRef.current?.abort();
      batchAbortRef.current = null;
      batchSourceRef.current = opts?.source || 'batch';
      batchStatsRef.current = {
        total: items.length,
        smooth: 0,
        unstable: 0,
        dead: 0,
        error: 0,
        promoted: 0,
        channelName: opts?.channelName,
      };
      testQueueRef.current = items;
      setTestQueue(items);
      const nextNonce = batchNonceRef.current + 1;
      batchNonceRef.current = nextNonce;
      setBatchNonce(nextNonce);
      setTestingIdx(0);
    },
    []
  );

  /* ── Per-Channel "Find Smoothest Stream" (tests all testable streams of one channel) ── */
  const testChannelBest = useCallback(
    (channelKey: string) => {
      const ch = storeRef.current.channels[channelKey];
      if (!ch || !ch.ids.length) return;

      const engineOnline = engineRef ? engineRef.current.online : true;
      const nowMs = Date.now();
      const candidates = ch.ids
        .map((sid, idx) => ({ sid, idx, rank: computeStreamRank(sid, nowMs) }))
        .filter(({ sid }) => isHLSStream(sid) || engineOnline)
        .sort((a, b) => {
          if (b.rank.isPinned !== a.rank.isPinned) return b.rank.isPinned - a.rank.isPinned;
          if (b.rank.healthBucket !== a.rank.healthBucket) return b.rank.healthBucket - a.rank.healthBucket;
          return b.rank.subScore - a.rank.subScore;
        })
        .slice(0, 8);

      if (candidates.length === 0) {
        notify('Engine ออฟไลน์ — ไม่สามารถทดสอบลิงก์ Ace Stream ของช่องนี้ได้', 'error');
        return;
      }

      const items: QueueItem[] = candidates.map(({ sid, idx }) => ({
        channelKey,
        cidIndex: idx,
        cid: sid.cid,
        streamUrl: sid.streamUrl ?? undefined,
        protocol: sid.protocol,
        streamKind: isInfohashStream(sid) ? 'infohash' : 'content_id',
        isEscalatedBackup: true,
      }));

      batchSourceRef.current = 'channel-best';
      notify(`กำลังคัดลิงก์ที่ลื่นที่สุดสำหรับ ${ch.canonicalName} (${items.length} ลิงก์)...`, 'info');
      startBatchTest(items, { source: 'channel-best', channelName: ch.canonicalName });
    },
    [engineRef, notify, startBatchTest, storeRef]
  );

  useEffect(() => {
    const activeBatchNonce = batchNonceRef.current;
    const queue = testQueueRef.current;

    if (testingIdx < 0 || testingIdx >= queue.length) {
      if (testingIdx >= queue.length && queue.length > 0) {
        const wasCanceled = cancelRef.current;
        const stats = { ...batchStatsRef.current };
        const source = batchSourceRef.current;
        testQueueRef.current = [];
        setTestQueue([]);
        setTestingIdx(-1);

        if (!wasCanceled) {
          const testedOk = stats.smooth + stats.unstable + stats.dead;
          if (source === 'channel-best') {
            const chLabel = stats.channelName ? ` ${stats.channelName} ` : '';
            if (testedOk === 0 && stats.error > 0) {
              notify(`คัดลิงก์ที่ลื่นที่สุด${chLabel}ไม่สำเร็จ (${stats.error}/${stats.total} ลิงก์ผิดพลาด)`, 'error');
            } else if (stats.bestRating) {
              const bestThai = RATING_THAI[stats.bestRating] || stats.bestRating;
              const bestScoreText = typeof stats.bestScore === 'number' ? ` (${stats.bestScore} คะแนน)` : '';
              const promoText = stats.promoted > 0 ? ' · เลื่อนเป็นลิงก์หลักแล้ว' : '';
              notify(
                `คัดลิงก์${chLabel}เสร็จสิ้น: ดีที่สุด ${bestThai}${bestScoreText}${promoText}`,
                'info'
              );
            } else {
              notify(`คัดลิงก์${chLabel}เสร็จสิ้น (${testedOk}/${stats.total})`, 'info');
            }
          } else {
            notify(
              `ทดสอบช่องเสร็จสิ้น (${testedOk}/${stats.total} · ลื่นไหล ${stats.smooth} · ไม่เสถียร ${stats.unstable} · ออฟไลน์ ${stats.dead})`,
              testedOk === 0 && stats.error > 0 ? 'error' : 'info'
            );
          }
        }
      }
      return;
    }

    if (cancelRef.current) {
      testQueueRef.current = [];
      setTestQueue([]);
      setTestingIdx(-1);
      setTestingCid(null);
      return;
    }

    const item = queue[testingIdx];
    const isHLS = item.protocol === 'hls' || (!item.cid && !!item.streamUrl);
    if (isHLS && !(item.streamUrl && HTTP_URL_RE.test(item.streamUrl))) {
      batchStatsRef.current.error += 1;
      setTestingIdx(prev => prev + 1);
      return;
    }

    setTestingCid(isHLS ? item.streamUrl || item.cid : item.cid);

    const payload =
      isHLS && item.streamUrl
        ? ({ streamUrl: item.streamUrl, protocol: 'hls' } as const)
        : ({ cid: item.cid, streamKind: item.streamKind || 'content_id' } as const);

    const controller = new AbortController();
    batchAbortRef.current = controller;

    probeStreamApi(payload, controller.signal)
      .then((data: ProbeResult) => {
        if (batchNonceRef.current !== activeBatchNonce || cancelRef.current) return;
        if (!data?.telemetry) {
          batchStatsRef.current.error += 1;
          return;
        }

        const rating = data.telemetry.rating;
        if (rating === 'smooth') batchStatsRef.current.smooth += 1;
        else if (rating === 'unstable') batchStatsRef.current.unstable += 1;
        else if (rating === 'dead') batchStatsRef.current.dead += 1;

        const curBestRank = batchStatsRef.current.bestRating
          ? (RATING_RANK[batchStatsRef.current.bestRating] ?? -1)
          : -1;
        const newRank = RATING_RANK[rating] ?? 0;
        const curBestScore = batchStatsRef.current.bestScore ?? -1;
        if (
          newRank > curBestRank ||
          (newRank === curBestRank && data.telemetry.score > curBestScore)
        ) {
          batchStatsRef.current.bestRating = rating;
          batchStatsRef.current.bestScore = data.telemetry.score;
        }

        if (!isHLS && data.telemetry.resolvedAs && data.telemetry.resolvedAs !== item.streamKind) {
          dispatch({
            type: 'UPDATE_STREAM_KIND',
            channelKey: item.channelKey,
            cidIndex: item.cidIndex,
            streamKind: data.telemetry.resolvedAs,
          });
        }

        dispatch({
          type: 'UPDATE_PROBE',
          channelKey: item.channelKey,
          cidIndex: item.cidIndex,
          telemetry: data.telemetry,
        });
        if (maybeAutoPromote(item.channelKey, item.cidIndex, data.telemetry)) {
          batchStatsRef.current.promoted += 1;
        }

        // Smart Backup Escalation:
        // 1) If an escalated backup hits a high-confidence smooth result (>=80), skip remaining escalated backups for this channel
        if (item.isEscalatedBackup && data.telemetry.rating === 'smooth' && data.telemetry.score >= 80) {
          const prev = testQueueRef.current;
          const head = prev.slice(0, testingIdx + 1);
          const tail = prev
            .slice(testingIdx + 1)
            .filter(q => !(q.isEscalatedBackup && q.channelKey === item.channelKey));
          const skipped = prev.slice(testingIdx + 1).length - tail.length;
          if (skipped > 0) {
            batchStatsRef.current.total = Math.max(0, batchStatsRef.current.total - skipped);
          }
          const next = head.concat(tail);
          testQueueRef.current = next;
          setTestQueue(next);
          return;
        }

        // 2) If a batch-tested primary came back dead or unstable, auto-enqueue up to 4 best backups right next
        if (
          item.escalateBackups &&
          (data.telemetry.rating === 'dead' || data.telemetry.rating === 'unstable')
        ) {
          const ch = storeRef.current.channels[item.channelKey];
          if (!ch || ch.ids.length <= 1) return;
          const engineOnline = engineRef ? engineRef.current.online : true;
          const nowMs = Date.now();
          const backups = ch.ids
            .map((sid, idx) => ({ sid, idx, rank: computeStreamRank(sid, nowMs) }))
            .filter(({ sid, idx }) => idx !== item.cidIndex && (isHLSStream(sid) || engineOnline))
            .sort((a, b) => {
              if (b.rank.healthBucket !== a.rank.healthBucket) return b.rank.healthBucket - a.rank.healthBucket;
              return b.rank.subScore - a.rank.subScore;
            })
            .slice(0, 4);

          if (backups.length > 0) {
            const extraItems: QueueItem[] = backups.map(({ sid, idx }) => ({
              channelKey: item.channelKey,
              cidIndex: idx,
              cid: sid.cid,
              streamUrl: sid.streamUrl ?? undefined,
              protocol: sid.protocol,
              streamKind: isInfohashStream(sid) ? 'infohash' : 'content_id',
              isEscalatedBackup: true,
            }));

            const prev = testQueueRef.current;
            const alreadyQueued = new Set(
              prev.map(q => `${q.channelKey}::${q.cidIndex}`)
            );
            const fresh = extraItems.filter(
              e => !alreadyQueued.has(`${e.channelKey}::${e.cidIndex}`)
            );
            if (fresh.length > 0) {
              batchStatsRef.current.total += fresh.length;
              const next = [
                ...prev.slice(0, testingIdx + 1),
                ...fresh,
                ...prev.slice(testingIdx + 1),
              ];
              testQueueRef.current = next;
              setTestQueue(next);
            }
          }
        }
      })
      .catch((err: unknown) => {
        if (
          typeof err === 'object' &&
          err !== null &&
          'name' in err &&
          (err as { name?: unknown }).name === 'AbortError'
        ) {
          return;
        }
        if (batchNonceRef.current !== activeBatchNonce || cancelRef.current) return;
        batchStatsRef.current.error += 1;
      })
      .finally(() => {
        if (batchAbortRef.current === controller) batchAbortRef.current = null;
        if (batchNonceRef.current !== activeBatchNonce) return;
        setTestingCid(null);
        if (!cancelRef.current) {
          setTestingIdx(prev => prev + 1);
        } else {
          testQueueRef.current = [];
          setTestQueue([]);
          setTestingIdx(-1);
        }
      });
  }, [testingIdx, batchNonce, maybeAutoPromote, dispatch, engineRef, notify, storeRef]);

  const cancelBatch = useCallback(() => {
    cancelRef.current = true;
    const nextNonce = batchNonceRef.current + 1;
    batchNonceRef.current = nextNonce;
    setBatchNonce(nextNonce);
    batchAbortRef.current?.abort();
    batchAbortRef.current = null;
    testQueueRef.current = [];
    setTestQueue([]);
    setTestingIdx(-1);
    setTestingCid(null);
  }, []);

  const isTesting = testingIdx >= 0 && testingIdx < testQueue.length;

  return {
    testQueue,
    testingIdx,
    testingCid,
    isTesting,
    testSingleId,
    testChannelBest,
    startBatchTest,
    cancelBatch,
  };
}
