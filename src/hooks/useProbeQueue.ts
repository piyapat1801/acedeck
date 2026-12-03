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

const RATING_RANK: Record<string, number> = {
  smooth: 3,
  unstable: 2,
  untested: 1,
  dead: 0,
};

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

  useEffect(() => {
    return () => {
      batchAbortRef.current?.abort();
    };
  }, []);

  /* ── Helper: maybe auto-promote after a probe result (with EN/UK/TH tie-breaker) ── */
  const maybeAutoPromote = useCallback(
    (channelKey: string, cidIndex: number, telemetry: ProbeResult['telemetry']) => {
      const currentStore = storeRef.current;
      if (!currentStore.settings.autoPromote) return;
      if (telemetry.rating !== 'smooth' && telemetry.rating !== 'unstable') return;

      const ch = currentStore.channels[channelKey];
      if (!ch) return;
      const testedSid = ch.ids[cidIndex];
      const primary = ch.ids.find(id => id.isPrimary);
      if (!testedSid || !primary || primary === testedSid || primary.isPinned) return;

      const primaryRating = primary.lastProbe?.rating || 'untested';
      const testedRatingRank = RATING_RANK[telemetry.rating] ?? 0;
      const primaryRatingRank = RATING_RANK[primaryRating] ?? 1;

      // Always promote if tested stream is strictly healthier (e.g. smooth > unstable/dead, or unstable > dead)
      if (testedRatingRank > primaryRatingRank) {
        dispatch({ type: 'PROMOTE', channelKey, cidIndex });
        return;
      }

      // Within the same health tier (e.g. both smooth), promote if effective score (including +8 EN/UK/TH bonus) beats primary
      if (testedRatingRank === primaryRatingRank && telemetry.rating === 'smooth') {
        const testedEff = telemetry.score + (hasPreferredRegion(testedSid) ? 8 : 0);
        const primaryEff = (primary.lastProbe?.score ?? -1) + (hasPreferredRegion(primary) ? 8 : 0);
        if (testedEff > primaryEff) {
          dispatch({ type: 'PROMOTE', channelKey, cidIndex });
        }
      }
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
      setTestingCid(cidOrKey);
      const isHLS = opts?.protocol === 'hls' || (!cidOrKey && !!opts?.streamUrl);
      try {
        const payload =
          isHLS && opts?.streamUrl
            ? ({ streamUrl: opts.streamUrl, protocol: 'hls' } as const)
            : ({ cid: cidOrKey, streamKind: opts?.streamKind || 'content_id' } as const);

        const data = await probeStreamApi(payload);
        if (!data?.telemetry) return;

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
          maybeAutoPromote(opts.channelKey, opts.cidIndex, data.telemetry);
          return;
        }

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
            maybeAutoPromote(key, idx, data.telemetry);
            break;
          }
        }
      } catch {
        notify('ทดสอบสตรีมไม่สำเร็จ', 'error');
      } finally {
        setTestingCid(null);
      }
    },
    [dispatch, maybeAutoPromote, notify, storeRef]
  );

  /* ── Batch Test Queue ── */
  const startBatchTest = useCallback((items: QueueItem[]) => {
    if (items.length === 0) return;
    cancelRef.current = false;
    batchAbortRef.current?.abort();
    batchAbortRef.current = null;
    testQueueRef.current = items;
    setTestQueue(items);
    const nextNonce = batchNonceRef.current + 1;
    batchNonceRef.current = nextNonce;
    setBatchNonce(nextNonce);
    setTestingIdx(0);
  }, []);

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

      notify(`กำลังคัดลิงก์ที่ลื่นที่สุดสำหรับ ${ch.canonicalName} (${items.length} ลิงก์)...`, 'info');
      startBatchTest(items);
    },
    [engineRef, notify, startBatchTest, storeRef]
  );

  useEffect(() => {
    const activeBatchNonce = batchNonceRef.current;
    const queue = testQueueRef.current;

    if (testingIdx < 0 || testingIdx >= queue.length) {
      if (testingIdx >= queue.length && queue.length > 0) {
        testQueueRef.current = [];
        setTestQueue([]);
        setTestingIdx(-1);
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
    setTestingCid(isHLS ? item.streamUrl || item.cid : item.cid);

    const payload =
      isHLS && item.streamUrl
        ? ({ streamUrl: item.streamUrl, protocol: 'hls' } as const)
        : ({ cid: item.cid, streamKind: item.streamKind || 'content_id' } as const);

    const controller = new AbortController();
    batchAbortRef.current = controller;

    probeStreamApi(payload, controller.signal)
      .then((data: ProbeResult) => {
        if (batchNonceRef.current !== activeBatchNonce || cancelRef.current || !data?.telemetry) return;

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
        maybeAutoPromote(item.channelKey, item.cidIndex, data.telemetry);

        // Smart Backup Escalation:
        // 1) If an escalated backup hits a high-confidence smooth result (>=80), skip remaining escalated backups for this channel
        if (item.isEscalatedBackup && data.telemetry.rating === 'smooth' && data.telemetry.score >= 80) {
          const prev = testQueueRef.current;
          const head = prev.slice(0, testingIdx + 1);
          const tail = prev
            .slice(testingIdx + 1)
            .filter(q => !(q.isEscalatedBackup && q.channelKey === item.channelKey));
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
      .catch(() => {})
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
  }, [testingIdx, batchNonce, maybeAutoPromote, dispatch, engineRef, storeRef]);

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
