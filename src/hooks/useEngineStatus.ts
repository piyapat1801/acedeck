/* ── Ace Stream Engine Status Polling Hook ── */

import { useCallback, useEffect } from 'react';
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
  const pollEngineStatus = useCallback(
    async (hostOverride?: string, portOverride?: number) => {
      const applyEngine = (next: EngineStatus) => {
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
        const data = await fetchEngineStatus();
        applyEngine(data);
      } catch {
        applyEngine({
          online: false,
          version: null,
          host: hostOverride ?? storeRef.current.settings.engineHost,
          port: portOverride ?? storeRef.current.settings.enginePort,
        });
      }
    },
    [dispatch, engineRef, storeRef]
  );

  useEffect(() => {
    void pollEngineStatus();
    const id = setInterval(() => {
      void pollEngineStatus();
    }, 15000);
    return () => clearInterval(id);
  }, [pollEngineStatus]);

  return { pollEngineStatus };
}
