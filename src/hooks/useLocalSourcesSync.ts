/* ── Dynamic Local Sources Config & Background Server Update Pull Hook ── */

import { useState, useRef, useCallback, useEffect } from 'react';
import type { Dispatch } from 'react';
import type { Action } from '@/state/storeReducer';
import { fetchLocalSources, fetchStore } from '@/api/acedeckApi';
import type { LocalSourceSummary } from '@/api/acedeckApi';

interface UseLocalSourcesSyncParams {
  syncing: boolean;
  activeSourceFilter: string | null;
  dispatch: Dispatch<Action>;
  hasPendingSave: () => boolean;
  skipNextSave: () => void;
}

export function useLocalSourcesSync({
  syncing,
  activeSourceFilter,
  dispatch,
  hasPendingSave,
  skipNextSave,
}: UseLocalSourcesSyncParams) {
  const [localSources, setLocalSources] = useState<LocalSourceSummary[]>([]);
  const syncingRef = useRef(syncing);
  syncingRef.current = syncing;
  const activeSourceFilterRef = useRef<string | null>(activeSourceFilter);
  activeSourceFilterRef.current = activeSourceFilter;
  const lastSeenLocalSyncAtRef = useRef<string | null>(null);
  const localSourcesInitializedRef = useRef(false);
  const localPullInFlightRef = useRef(false);
  const localListSeqRef = useRef(0);
  const localPullSeqRef = useRef(0);

  const refreshLocalSources = useCallback(
    (opts?: { pullIfServerUpdated?: boolean; markSeen?: boolean }) => {
      const wantsPull = Boolean(opts?.pullIfServerUpdated);
      const markSeen = Boolean(opts?.markSeen);
      if (wantsPull && localPullInFlightRef.current) return;
      if (wantsPull) localPullInFlightRef.current = true;
      const listSeq = ++localListSeqRef.current;
      const pullSeq = wantsPull || markSeen ? ++localPullSeqRef.current : localPullSeqRef.current;

      void (async () => {
        try {
          const res = await fetchLocalSources();
          if (res.ok === false || !Array.isArray(res?.sources)) return;
          if (listSeq === localListSeqRef.current) {
            setLocalSources(res.sources);

            const curFilter = activeSourceFilterRef.current;
            if (curFilter && !res.sources.some(s => s.enabled && s.id === curFilter)) {
              dispatch({ type: 'SET_SOURCE_FILTER', sourceId: null });
            }
          }

          const prevSyncAt = lastSeenLocalSyncAtRef.current;
          const serverSyncAt = res.lastSyncAt || null;
          const initialized = localSourcesInitializedRef.current;
          localSourcesInitializedRef.current = true;

          if (!initialized || markSeen) {
            if (pullSeq === localPullSeqRef.current) {
              lastSeenLocalSyncAtRef.current = serverSyncAt;
            }
            return;
          }

          if (!wantsPull || !serverSyncAt || serverSyncAt === prevSyncAt) {
            return;
          }

          if (hasPendingSave() || syncingRef.current) {
            // Keep prevSyncAt unchanged so the next idle tick retries pulling this server update
            return;
          }

          const fresh = await fetchStore();
          if (pullSeq !== localPullSeqRef.current) return;
          if (fresh?.channels && !hasPendingSave() && !syncingRef.current) {
            skipNextSave();
            dispatch({ type: 'SET_CHANNELS', channels: fresh.channels });
            if (Array.isArray(fresh.sources)) {
              dispatch({ type: 'SET_SOURCES', sources: fresh.sources });
            }
            if (Array.isArray(fresh.schedule)) {
              dispatch({
                type: 'SET_SCHEDULE',
                schedule: fresh.schedule,
                lastScheduleSyncAt: fresh.lastScheduleSyncAt ?? undefined,
              });
            }
            lastSeenLocalSyncAtRef.current = serverSyncAt;
          }
        } catch {
          // Non-fatal background refresh error — retry on next tick
        } finally {
          if (wantsPull) localPullInFlightRef.current = false;
        }
      })();
    },
    [dispatch, hasPendingSave, skipNextSave]
  );

  useEffect(() => {
    refreshLocalSources();
  }, [refreshLocalSources]);

  return { localSources, refreshLocalSources };
}
