/* ── Single & Batch Stream Probing + Auto-Promote Hook ── */

import { useState, useRef, useCallback, useEffect } from 'react';
import type { Dispatch, MutableRefObject } from 'react';
import type { AppStore, ProbeResult } from '@/types';
import type { Action } from '@/state/storeReducer';
import { probeStreamApi } from '@/api/acedeckApi';
import type { NotifyFn } from './useToast';

export interface QueueItem {
  channelKey: string;
  cidIndex: number;
  cid: string;
  streamUrl?: string;
  protocol?: string;
  streamKind?: 'content_id' | 'infohash';
}

interface UseProbeQueueParams {
  storeRef: MutableRefObject<AppStore>;
  dispatch: Dispatch<Action>;
  notify: NotifyFn;
}

export function useProbeQueue({ storeRef, dispatch, notify }: UseProbeQueueParams) {
  const [testQueue, setTestQueue] = useState<QueueItem[]>([]);
  const [testingIdx, setTestingIdx] = useState(-1);
  const [testingCid, setTestingCid] = useState<string | null>(null);
  const cancelRef = useRef(false);
  const batchAbortRef = useRef<AbortController | null>(null);
  const activeBatchKeyRef = useRef<string | null>(null);
  const activeSingleProbesRef = useRef<Map<string, number>>(new Map());
  const mountedRef = useRef(true);

  const restoreNextTestingCid = useCallback((finishedKey?: string) => {
    setTestingCid(prev => {
      if (finishedKey !== undefined && prev !== finishedKey) return prev;
      const nextSingle = activeSingleProbesRef.current.keys().next().value;
      if (typeof nextSingle === 'string') return nextSingle;
      return activeBatchKeyRef.current;
    });
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      batchAbortRef.current?.abort();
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

  /* ── Helper: maybe auto-promote after a probe result ── */
  const maybeAutoPromote = useCallback(
    (
      channelKey: string,
      isHLS: boolean,
      telemetry: ProbeResult['telemetry'],
      expectedCid?: string,
      expectedStreamUrl?: string
    ) => {
      const currentStore = storeRef.current;
      if (!currentStore.settings.autoPromote || telemetry.rating !== 'smooth') return;
      if (!Object.prototype.hasOwnProperty.call(currentStore.channels, channelKey)) return;
      const ch = currentStore.channels[channelKey];
      if (!ch) return;
      const resolvedIdx = resolveStreamIndex(channelKey, isHLS, expectedCid, expectedStreamUrl);
      if (resolvedIdx === -1) return;
      const primary = ch.ids.find(id => id.isPrimary);
      if (primary && !primary.isPinned && ch.ids[resolvedIdx] !== primary) {
        const primaryScore = primary.lastProbe?.score ?? -1;
        if (telemetry.score > primaryScore) {
          dispatch({ type: 'PROMOTE', channelKey, cidIndex: resolvedIdx });
        }
      }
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
      const probeKey = isHLS ? (effectiveStreamUrl || cidOrKey) : cidOrKey;

      const activeMap = activeSingleProbesRef.current;
      activeMap.set(probeKey, (activeMap.get(probeKey) || 0) + 1);
      setTestingCid(probeKey);

      try {
        const payload =
          isHLS && effectiveStreamUrl
            ? ({ streamUrl: effectiveStreamUrl, protocol: 'hls' } as const)
            : ({ cid: cidOrKey, streamKind: opts?.streamKind || 'content_id' } as const);

        const data = await probeStreamApi(payload);
        if (!mountedRef.current || !data?.telemetry) return;

        if (opts?.channelKey !== undefined) {
          const resolvedIdx = resolveStreamIndex(
            opts.channelKey,
            isHLS,
            isHLS ? undefined : cidOrKey,
            effectiveStreamUrl
          );
          if (resolvedIdx !== -1) {
            dispatch({
              type: 'UPDATE_PROBE',
              channelKey: opts.channelKey,
              cidIndex: resolvedIdx,
              telemetry: data.telemetry,
            });
            maybeAutoPromote(
              opts.channelKey,
              isHLS,
              data.telemetry,
              isHLS ? undefined : cidOrKey,
              effectiveStreamUrl
            );
          }
          return;
        }

        for (const [key, ch] of Object.entries(storeRef.current.channels)) {
          const idx = ch.ids.findIndex(id =>
            isHLS
              ? Boolean(effectiveStreamUrl) && id.streamUrl === effectiveStreamUrl
              : id.cid === cidOrKey
          );
          if (idx !== -1) {
            dispatch({ type: 'UPDATE_PROBE', channelKey: key, cidIndex: idx, telemetry: data.telemetry });
            maybeAutoPromote(
              key,
              isHLS,
              data.telemetry,
              isHLS ? undefined : cidOrKey,
              effectiveStreamUrl
            );
            break;
          }
        }
      } catch {
        if (mountedRef.current) {
          notify('ทดสอบสตรีมไม่สำเร็จ', 'error');
        }
      } finally {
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
    [dispatch, maybeAutoPromote, notify, resolveStreamIndex, restoreNextTestingCid, storeRef]
  );

  /* ── Batch Test Queue ── */
  const startBatchTest = useCallback((items: QueueItem[]) => {
    if (items.length === 0) return;
    batchAbortRef.current?.abort();
    batchAbortRef.current = null;
    cancelRef.current = false;
    setTestQueue(items);
    setTestingIdx(0);
  }, []);

  useEffect(() => {
    if (testingIdx < 0 || testingIdx >= testQueue.length) {
      if (testingIdx >= testQueue.length && testQueue.length > 0) {
        setTestQueue([]);
        setTestingIdx(-1);
      }
      return;
    }

    if (cancelRef.current) {
      activeBatchKeyRef.current = null;
      setTestQueue([]);
      setTestingIdx(-1);
      restoreNextTestingCid();
      return;
    }

    let active = true;
    const item = testQueue[testingIdx];
    const isHLS =
      item.protocol === 'hls' ||
      Boolean(item.streamUrl && (!item.cid || item.cid === item.streamUrl));
    const effectiveStreamUrl = isHLS ? (item.streamUrl || item.cid) : undefined;
    const itemKey = isHLS ? (effectiveStreamUrl || item.cid) : item.cid;
    activeBatchKeyRef.current = itemKey;
    setTestingCid(itemKey);

    const payload =
      isHLS && effectiveStreamUrl
        ? ({ streamUrl: effectiveStreamUrl, protocol: 'hls' } as const)
        : ({ cid: item.cid, streamKind: item.streamKind || 'content_id' } as const);

    const controller = new AbortController();
    batchAbortRef.current = controller;

    probeStreamApi(payload, controller.signal)
      .then((data: ProbeResult) => {
        if (!active || cancelRef.current || !data?.telemetry) return;
        const resolvedIdx = resolveStreamIndex(
          item.channelKey,
          isHLS,
          isHLS ? undefined : item.cid,
          effectiveStreamUrl
        );
        if (resolvedIdx === -1) return;
        dispatch({
          type: 'UPDATE_PROBE',
          channelKey: item.channelKey,
          cidIndex: resolvedIdx,
          telemetry: data.telemetry,
        });
        maybeAutoPromote(
          item.channelKey,
          isHLS,
          data.telemetry,
          isHLS ? undefined : item.cid,
          effectiveStreamUrl
        );
      })
      .catch(() => {})
      .finally(() => {
        if (batchAbortRef.current === controller) batchAbortRef.current = null;
        if (activeBatchKeyRef.current === itemKey) activeBatchKeyRef.current = null;
        if (!active) return;
        restoreNextTestingCid(itemKey);
        if (!cancelRef.current) {
          setTestingIdx(prev => prev + 1);
        } else {
          setTestQueue([]);
          setTestingIdx(-1);
        }
      });

    return () => {
      active = false;
      if (activeBatchKeyRef.current === itemKey) activeBatchKeyRef.current = null;
      controller.abort();
    };
  }, [testingIdx, testQueue, maybeAutoPromote, resolveStreamIndex, restoreNextTestingCid, dispatch]);

  const cancelBatch = useCallback(() => {
    cancelRef.current = true;
    batchAbortRef.current?.abort();
  }, []);

  const isTesting = testingIdx >= 0 && testingIdx < testQueue.length;

  return {
    testQueue,
    testingIdx,
    testingCid,
    isTesting,
    testSingleId,
    startBatchTest,
    cancelBatch,
  };
}
