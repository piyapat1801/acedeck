/* ── Background Source Auto-Sync & Adaptive Live Schedule Refresh Schedulers Hook ── */

import { useRef, useCallback, useEffect } from 'react';
import type { MutableRefObject } from 'react';
import type { AppStore } from '@/types';
import { isEventLive } from '@/utils/parser';

interface UseAutoSyncSchedulersParams {
  storeRef: MutableRefObject<AppStore>;
  syncing: boolean;
  isLoadingStore: boolean;
  loadError: string | null;
  refreshLocalSources: (opts?: { pullIfServerUpdated?: boolean; markSeen?: boolean }) => void;
  handleSyncAllWithLocal: () => Promise<void>;
  handleSyncSchedule: (options?: { silent?: boolean }) => Promise<void>;
}

export function useAutoSyncSchedulers({
  storeRef,
  syncing,
  isLoadingStore,
  loadError,
  refreshLocalSources,
  handleSyncAllWithLocal,
  handleSyncSchedule,
}: UseAutoSyncSchedulersParams) {
  const syncingRef = useRef(syncing);
  syncingRef.current = syncing;
  const lastAutoSyncAttemptRef = useRef(0);
  const scheduleStartupSyncRef = useRef(false);
  const lastScheduleAutoAttemptRef = useRef(0);

  const maybeAutoSyncSources = useCallback(() => {
    if (syncingRef.current) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;

    // Pick up any background local-config sync finished by the Node server
    refreshLocalSources({ pullIfServerUpdated: true });

    const intervalHours = storeRef.current.settings.autoSyncIntervalHours ?? 3;
    if (intervalHours <= 0) return;

    const enabledSources = storeRef.current.sources.filter(s => s.enabled);
    if (enabledSources.length === 0) return;

    const syncTimestamps = enabledSources
      .map(s => (s.lastSyncAt ? Date.parse(s.lastSyncAt) : NaN))
      .filter(ts => Number.isFinite(ts));

    // Only auto-sync if the store has been synced at least once before and is now older than intervalHours
    if (syncTimestamps.length === 0) return;
    const now = Date.now();
    const intervalMs = intervalHours * 3_600_000;
    const newestSyncMs = Math.max(...syncTimestamps);
    if (now - lastAutoSyncAttemptRef.current < Math.min(intervalMs, 5 * 60_000)) return;
    if (now - newestSyncMs >= intervalMs) {
      lastAutoSyncAttemptRef.current = now;
      void handleSyncAllWithLocal();
    }
  }, [handleSyncAllWithLocal, refreshLocalSources, storeRef]);

  useEffect(() => {
    if (isLoadingStore || loadError) return;
    maybeAutoSyncSources();

    const timerId = setInterval(maybeAutoSyncSources, 60_000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        maybeAutoSyncSources();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(timerId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [isLoadingStore, loadError, maybeAutoSyncSources]);

  const shouldRefreshScheduleNow = useCallback(
    (now: number, minIntervalMs: number) => {
      const cur = storeRef.current;
      const hasAutoHistory =
        Boolean(cur.lastScheduleSyncAt) ||
        cur.schedule.some(ev => ev.origin === 'auto' || String(ev.id || '').startsWith('auto-'));
      if (!hasAutoHistory) return false;

      const lastSyncedMs = cur.lastScheduleSyncAt ? Date.parse(cur.lastScheduleSyncAt) : NaN;
      const lastAttemptMs = lastScheduleAutoAttemptRef.current;
      const newestMs = Math.max(Number.isFinite(lastSyncedMs) ? lastSyncedMs : 0, lastAttemptMs);
      return now - newestMs >= minIntervalMs;
    },
    [storeRef]
  );

  const hasActiveOrImminentMatch = useCallback(
    (now: number) => {
      const imminentWindowMs = 20 * 60 * 1000;
      return storeRef.current.schedule.some(ev => {
        if (isEventLive(ev, now)) return true;
        if (ev.status === 'live') return true; // stale live snapshot needing fresh FT/score update
        if (ev.status === 'finished') return false;
        const startMs = Date.parse(ev.startTime);
        return Number.isFinite(startMs) && startMs >= now - 10 * 60 * 1000 && startMs <= now + imminentWindowMs;
      });
    },
    [storeRef]
  );

  useEffect(() => {
    if (isLoadingStore || loadError || scheduleStartupSyncRef.current) return;
    scheduleStartupSyncRef.current = true;

    const now = Date.now();
    const active = hasActiveOrImminentMatch(now);
    const startupThresholdMs = active ? 2 * 60 * 1000 : 5 * 60 * 1000;
    if (shouldRefreshScheduleNow(now, startupThresholdMs)) {
      lastScheduleAutoAttemptRef.current = now;
      void handleSyncSchedule({ silent: true });
    }
  }, [isLoadingStore, loadError, hasActiveOrImminentMatch, shouldRefreshScheduleNow, handleSyncSchedule]);

  useEffect(() => {
    if (isLoadingStore || loadError) return;

    const maybeRefresh = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const now = Date.now();
      const intervalMs = hasActiveOrImminentMatch(now) ? 150_000 : 900_000;
      if (shouldRefreshScheduleNow(now, intervalMs)) {
        lastScheduleAutoAttemptRef.current = now;
        void handleSyncSchedule({ silent: true });
      }
    };

    const timerId = setInterval(maybeRefresh, 60_000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        maybeRefresh();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(timerId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [isLoadingStore, loadError, hasActiveOrImminentMatch, shouldRefreshScheduleNow, handleSyncSchedule]);
}
