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

  useEffect(() => {
    return () => {
      batchAbortRef.current?.abort();
    };
  }, []);

  /* ── Helper: maybe auto-promote after a probe result ── */
  const maybeAutoPromote = useCallback(
    (channelKey: string, cidIndex: number, telemetry: ProbeResult['telemetry']) => {
      const currentStore = storeRef.current;
      if (!currentStore.settings.autoPromote || telemetry.rating !== 'smooth') return;
      const ch = currentStore.channels[channelKey];
      if (!ch) return;
      const primary = ch.ids.find(id => id.isPrimary);
      if (primary && !primary.isPinned) {
        const primaryScore = primary.lastProbe?.score ?? -1;
        if (telemetry.score > primaryScore) {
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
      setTestQueue([]);
      setTestingIdx(-1);
      setTestingCid(null);
      return;
    }

    const item = testQueue[testingIdx];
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
        if (cancelRef.current || !data?.telemetry) return;
        dispatch({
          type: 'UPDATE_PROBE',
          channelKey: item.channelKey,
          cidIndex: item.cidIndex,
          telemetry: data.telemetry,
        });
        maybeAutoPromote(item.channelKey, item.cidIndex, data.telemetry);
      })
      .catch(() => {})
      .finally(() => {
        if (batchAbortRef.current === controller) batchAbortRef.current = null;
        setTestingCid(null);
        if (!cancelRef.current) {
          setTestingIdx(prev => prev + 1);
        } else {
          setTestQueue([]);
          setTestingIdx(-1);
        }
      });
  }, [testingIdx, testQueue, maybeAutoPromote, dispatch]);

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
