/* ── Single, Per-Channel Best & Smart Backup-Escalating Batch Stream Probing Hook ── */

import { useState, useRef, useCallback, useEffect } from 'react';
import type { Dispatch, MutableRefObject } from 'react';
import type { AppStore, EngineStatus, ProbeResult } from '@/types';
import type { Action } from '@/state/storeReducer';
import { probeStreamApi } from '@/api/acedeckApi';
import { computeStreamRank } from '@/utils/categorizer';
import { isHLSStream, isInfohashStream } from '@/utils/m3u';
import { shouldAutoPromoteStream } from '@/utils/probePromote';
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
  const [activeProbeKeys, setActiveProbeKeys] = useState<Set<string>>(() => new Set());
  const [batchNonce, setBatchNonce] = useState(0);
  const cancelRef = useRef(false);
  const batchAbortRef = useRef<AbortController | null>(null);
  const activeBatchKeyRef = useRef<string | null>(null);
  const activeSingleProbesRef = useRef<Map<string, number>>(new Map());
  const activeSingleControllersRef = useRef<Set<AbortController>>(new Set());
  const mountedRef = useRef(true);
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

  const syncActiveProbeKeys = useCallback(() => {
    const next = new Set<string>(activeSingleProbesRef.current.keys());
    if (activeBatchKeyRef.current) next.add(activeBatchKeyRef.current);
    setActiveProbeKeys(next);
  }, []);

  const restoreNextTestingCid = useCallback((finishedKey?: string) => {
    syncActiveProbeKeys();
    setTestingCid(prev => {
      if (finishedKey !== undefined && prev !== finishedKey) return prev;
      const nextSingle = activeSingleProbesRef.current.keys().next().value;
      if (typeof nextSingle === 'string') return nextSingle;
      return activeBatchKeyRef.current;
    });
  }, [syncActiveProbeKeys]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      batchAbortRef.current?.abort();
      for (const ctrl of activeSingleControllersRef.current) {
        ctrl.abort();
      }
      activeSingleControllersRef.current.clear();
    };
  }, []);

  /* ── Helper: re-resolve stream index safely from current store (guards mutations & prototype keys) ── */
  const resolveStreamIndex = useCallback(
    (
      channelKey: string,
      isHLS: boolean,
      expectedCid?: string,
      expectedStreamUrl?: string
    ): number => {
      const channels = storeRef.current.channels;
      if (!Object.prototype.hasOwnProperty.call(channels, channelKey)) return -1;
      const ch = channels[channelKey];
      if (!ch || !Array.isArray(ch.ids)) return -1;
      return ch.ids.findIndex(id =>
        isHLS
          ? Boolean(expectedStreamUrl) && id.streamUrl === expectedStreamUrl
          : Boolean(expectedCid) && id.cid === expectedCid
      );
    },
    [storeRef]
  );

  /* ── Helper: maybe auto-promote after a probe result (aligned with computeStreamRank: 4K/HDR + EN/UK/TH) ── */
  const maybeAutoPromote = useCallback(
    (
      channelKey: string,
      isHLS: boolean,
      telemetry: ProbeResult['telemetry'],
      expectedCid?: string,
      expectedStreamUrl?: string
    ): boolean => {
      const currentStore = storeRef.current;
      if (!currentStore.settings.autoPromote) return false;

      if (!Object.prototype.hasOwnProperty.call(currentStore.channels, channelKey)) return false;
      const ch = currentStore.channels[channelKey];
      if (!ch || !Array.isArray(ch.ids) || ch.ids.length === 0) return false;
      const resolvedIdx = resolveStreamIndex(channelKey, isHLS, expectedCid, expectedStreamUrl);
      if (resolvedIdx === -1) return false;
      const testedSid = ch.ids[resolvedIdx];
      const primary = ch.ids.find(id => id.isPrimary) || ch.ids[0];
      if (!shouldAutoPromoteStream(primary, testedSid, telemetry)) return false;

      dispatch({ type: 'PROMOTE', channelKey, cidIndex: resolvedIdx });
      return true;
    },
    [dispatch, resolveStreamIndex, storeRef]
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
      const isHLS =
        opts?.protocol === 'hls' ||
        Boolean(opts?.streamUrl && (!cidOrKey || cidOrKey === opts.streamUrl));
      const effectiveStreamUrl = isHLS ? (opts?.streamUrl || cidOrKey) : undefined;
      if (isHLS && !(effectiveStreamUrl && HTTP_URL_RE.test(effectiveStreamUrl))) {
        notify('ไม่พบลิงก์สตรีม HLS สำหรับทดสอบ', 'error');
        return;
      }

      const probeKey = isHLS ? (effectiveStreamUrl || cidOrKey) : cidOrKey;

      const activeMap = activeSingleProbesRef.current;
      activeMap.set(probeKey, (activeMap.get(probeKey) || 0) + 1);
      syncActiveProbeKeys();
      setTestingCid(probeKey);
      const controller = new AbortController();
      activeSingleControllersRef.current.add(controller);
      try {
        const payload =
          isHLS && effectiveStreamUrl
            ? ({ streamUrl: effectiveStreamUrl, protocol: 'hls' } as const)
            : ({ cid: cidOrKey, streamKind: opts?.streamKind || 'content_id' } as const);

        const data = await probeStreamApi(payload, controller.signal);
        if (!mountedRef.current || controller.signal.aborted) return;
        if (!data?.telemetry) {
          notify('ไม่ได้รับผลการทดสอบสตรีมจากเซิร์ฟเวอร์', 'error');
          return;
        }

        let chName = '';
        let promoted = false;

        if (opts?.channelKey !== undefined) {
          const resolvedIdx = resolveStreamIndex(
            opts.channelKey,
            isHLS,
            isHLS ? undefined : cidOrKey,
            effectiveStreamUrl
          );
          if (resolvedIdx !== -1) {
            const currentChannel = storeRef.current.channels[opts.channelKey];
            const currentKind = currentChannel?.ids[resolvedIdx]?.streamKind || opts.streamKind || 'content_id';
            if (!isHLS && data.telemetry.resolvedAs && data.telemetry.resolvedAs !== currentKind) {
              dispatch({
                type: 'UPDATE_STREAM_KIND',
                channelKey: opts.channelKey,
                cidIndex: resolvedIdx,
                streamKind: data.telemetry.resolvedAs,
              });
            }
            dispatch({
              type: 'UPDATE_PROBE',
              channelKey: opts.channelKey,
              cidIndex: resolvedIdx,
              telemetry: data.telemetry,
            });
            promoted = maybeAutoPromote(
              opts.channelKey,
              isHLS,
              data.telemetry,
              isHLS ? undefined : cidOrKey,
              effectiveStreamUrl
            );
            chName = currentChannel?.canonicalName || opts.channelKey;
          }
        } else {
          for (const [key, ch] of Object.entries(storeRef.current.channels)) {
            const idx = ch.ids.findIndex(id =>
              isHLS
                ? Boolean(effectiveStreamUrl) && id.streamUrl === effectiveStreamUrl
                : id.cid === cidOrKey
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
              promoted = maybeAutoPromote(
                key,
                isHLS,
                data.telemetry,
                isHLS ? undefined : cidOrKey,
                effectiveStreamUrl
              );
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
      } catch (err) {
        if (
          controller.signal.aborted ||
          (typeof err === 'object' &&
            err !== null &&
            'name' in err &&
            (err as { name?: unknown }).name === 'AbortError')
        ) {
          return;
        }
        if (mountedRef.current) {
          notify('ทดสอบสตรีมไม่สำเร็จ', 'error');
        }
      } finally {
        activeSingleControllersRef.current.delete(controller);
        const remaining = (activeMap.get(probeKey) || 1) - 1;
        if (remaining <= 0) {
          activeMap.delete(probeKey);
        } else {
          activeMap.set(probeKey, remaining);
        }
        if (mountedRef.current) {
          restoreNextTestingCid(probeKey);
        }
      }
    },
    [dispatch, maybeAutoPromote, notify, resolveStreamIndex, restoreNextTestingCid, storeRef, syncActiveProbeKeys]
  );

  /* ── Batch Test Queue ── */
  const startBatchTest = useCallback(
    (items: QueueItem[], opts?: { source?: 'batch' | 'channel-best'; channelName?: string }) => {
      if (items.length === 0) return;
      cancelRef.current = false;
      batchAbortRef.current?.abort();
      batchAbortRef.current = null;
      activeBatchKeyRef.current = null;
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
      if (!Object.prototype.hasOwnProperty.call(storeRef.current.channels, channelKey)) return;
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
        activeBatchKeyRef.current = null;
        testQueueRef.current = [];
        setTestQueue([]);
        setTestingIdx(-1);
        restoreNextTestingCid();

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
      activeBatchKeyRef.current = null;
      testQueueRef.current = [];
      setTestQueue([]);
      setTestingIdx(-1);
      restoreNextTestingCid();
      return;
    }

    let active = true;
    const item = queue[testingIdx];
    const isHLS =
      item.protocol === 'hls' ||
      Boolean(item.streamUrl && (!item.cid || item.cid === item.streamUrl));
    const effectiveStreamUrl = isHLS ? (item.streamUrl || item.cid) : undefined;
    if (isHLS && !(effectiveStreamUrl && HTTP_URL_RE.test(effectiveStreamUrl))) {
      batchStatsRef.current.error += 1;
      setTestingIdx(prev => prev + 1);
      return;
    }

    const itemKey = isHLS ? (effectiveStreamUrl || item.cid) : item.cid;
    activeBatchKeyRef.current = itemKey;
    syncActiveProbeKeys();
    setTestingCid(itemKey);

    const payload =
      isHLS && effectiveStreamUrl
        ? ({ streamUrl: effectiveStreamUrl, protocol: 'hls' } as const)
        : ({ cid: item.cid, streamKind: item.streamKind || 'content_id' } as const);

    const controller = new AbortController();
    batchAbortRef.current = controller;

    probeStreamApi(payload, controller.signal)
      .then((data: ProbeResult) => {
        if (!active || batchNonceRef.current !== activeBatchNonce || cancelRef.current) return;
        if (!data?.telemetry) {
          batchStatsRef.current.error += 1;
          return;
        }

        const resolvedIdx = resolveStreamIndex(
          item.channelKey,
          isHLS,
          isHLS ? undefined : item.cid,
          effectiveStreamUrl
        );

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

        if (resolvedIdx !== -1) {
          if (!isHLS && data.telemetry.resolvedAs && data.telemetry.resolvedAs !== item.streamKind) {
            dispatch({
              type: 'UPDATE_STREAM_KIND',
              channelKey: item.channelKey,
              cidIndex: resolvedIdx,
              streamKind: data.telemetry.resolvedAs,
            });
          }

          dispatch({
            type: 'UPDATE_PROBE',
            channelKey: item.channelKey,
            cidIndex: resolvedIdx,
            telemetry: data.telemetry,
          });
          if (
            maybeAutoPromote(
              item.channelKey,
              isHLS,
              data.telemetry,
              isHLS ? undefined : item.cid,
              effectiveStreamUrl
            )
          ) {
            batchStatsRef.current.promoted += 1;
          }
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
          if (!Object.prototype.hasOwnProperty.call(storeRef.current.channels, item.channelKey)) return;
          const ch = storeRef.current.channels[item.channelKey];
          if (!ch || ch.ids.length <= 1) return;
          const engineOnline = engineRef ? engineRef.current.online : true;
          const nowMs = Date.now();
          const currentIdx = resolvedIdx !== -1 ? resolvedIdx : item.cidIndex;
          const backups = ch.ids
            .map((sid, idx) => ({ sid, idx, rank: computeStreamRank(sid, nowMs) }))
            .filter(({ sid, idx }) => idx !== currentIdx && (isHLSStream(sid) || engineOnline))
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
        if (!active || batchNonceRef.current !== activeBatchNonce || cancelRef.current) return;
        batchStatsRef.current.error += 1;
      })
      .finally(() => {
        if (batchAbortRef.current === controller) batchAbortRef.current = null;
        if (activeBatchKeyRef.current === itemKey) activeBatchKeyRef.current = null;
        if (!active || batchNonceRef.current !== activeBatchNonce) return;
        restoreNextTestingCid(itemKey);
        if (!cancelRef.current) {
          setTestingIdx(prev => prev + 1);
        } else {
          testQueueRef.current = [];
          setTestQueue([]);
          setTestingIdx(-1);
        }
      });

    return () => {
      active = false;
      if (activeBatchKeyRef.current === itemKey) activeBatchKeyRef.current = null;
      controller.abort();
    };
  }, [
    testingIdx,
    batchNonce,
    maybeAutoPromote,
    resolveStreamIndex,
    restoreNextTestingCid,
    dispatch,
    engineRef,
    notify,
    storeRef,
    syncActiveProbeKeys,
  ]);

  const cancelBatch = useCallback(() => {
    cancelRef.current = true;
    const nextNonce = batchNonceRef.current + 1;
    batchNonceRef.current = nextNonce;
    setBatchNonce(nextNonce);
    batchAbortRef.current?.abort();
    batchAbortRef.current = null;
    activeBatchKeyRef.current = null;
    testQueueRef.current = [];
    setTestQueue([]);
    setTestingIdx(-1);
    restoreNextTestingCid();
  }, [restoreNextTestingCid]);

  const isTesting = testingIdx >= 0 && testingIdx < testQueue.length;

  return {
    testQueue,
    testingIdx,
    testingCid,
    activeProbeKeys,
    isTesting,
    testSingleId,
    testChannelBest,
    startBatchTest,
    cancelBatch,
  };
}
