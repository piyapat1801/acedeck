/* ── Ace Stream Engine Status Polling Hook ── */

import { useCallback, useEffect, useRef } from 'react';
import type { Dispatch, MutableRefObject } from 'react';
import type { AppStore, EngineStatus } from '@/types';
import type { Action } from '@/state/storeReducer';
import { fetchEngineStatus } from '@/api/acedeckApi';

interface UseEngineStatusParams {
  dispatch: Dispatch<Action>;
  storeRef: MutableRefObject<AppStore>;
  engineRef: MutableRefObject<EngineStatus>;
}

export function useEngineStatus({ dispatch, storeRef, engineRef }: UseEngineStatusParams) {
  const seqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  const pollEngineStatus = useCallback(
    async (hostOverride?: string, portOverride?: number) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const seq = ++seqRef.current;

      const applyEngine = (next: EngineStatus) => {
        if (!mountedRef.current || seq !== seqRef.current) return;
        const prev = engineRef.current;
        if (
          prev.online === next.online &&
          prev.version === next.version &&
          prev.host === next.host &&
          prev.port === next.port
        ) {
          return;
        }
        engineRef.current = next;
        dispatch({ type: 'SET_ENGINE', engine: next });
      };

      try {
        const data = await fetchEngineStatus(controller.signal);
        applyEngine(data);
      } catch (err) {
        if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
          return;
        }
        applyEngine({
          online: false,
          version: null,
          host: hostOverride ?? storeRef.current.settings.engineHost,
          port: portOverride ?? storeRef.current.settings.enginePort,
        });
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
      }
    },
    [dispatch, engineRef, storeRef]
  );

  useEffect(() => {
    mountedRef.current = true;
    void pollEngineStatus();

    const id = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void pollEngineStatus();
    }, 15000);

    const handleVisibility = () => {
      if (!document.hidden) {
        void pollEngineStatus();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      mountedRef.current = false;
      clearInterval(id);
      document.removeEventListener('visibilitychange', handleVisibility);
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [pollEngineStatus]);

  return { pollEngineStatus };
}
