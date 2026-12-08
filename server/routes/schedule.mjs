// ── AceDeck Server — Live Sports Schedule Sync Route ──

import { Router } from 'express';
import { asyncHandler } from '../middleware/security.mjs';
import {
  fetchAllSchedules as defaultFetchAllSchedules,
  mergeSyncedSchedule,
} from '../schedule-fetcher.mjs';
import {
  loadStore as defaultLoadStore,
  saveStore as defaultSaveStore,
  withStoreLock as defaultWithStoreLock,
} from '../store.mjs';

export function createScheduleRouter(deps = {}) {
  const router = Router();
  const fetchAllSchedules = deps.fetchAllSchedules || defaultFetchAllSchedules;
  const loadStore = deps.loadStore || defaultLoadStore;
  const saveStore = deps.saveStore || defaultSaveStore;
  const withStoreLock = deps.withStoreLock || defaultWithStoreLock;

  let inFlightScheduleSync = null;

  async function runScheduleSync() {
    const { events: autoEvents, feedResults } = await fetchAllSchedules({}, { linkChannels: false });

    const { merged, syncedAt } = await withStoreLock(() => {
      const latestStore = loadStore();
      const nextSchedule = mergeSyncedSchedule(latestStore.schedule, autoEvents, latestStore.channels);
      const nowIso = new Date().toISOString();

      latestStore.schedule = nextSchedule;
      latestStore.lastScheduleSyncAt = nowIso;
      saveStore(latestStore);
      return { merged: nextSchedule, syncedAt: nowIso };
    });

    return { events: merged, feedResults, lastScheduleSyncAt: syncedAt };
  }

  // Sync live sports schedules from public APIs & auto-link to real channels (single-flight coalesced)
  router.post('/api/schedule/sync', asyncHandler(async (req, res) => {
    if (!inFlightScheduleSync) {
      const task = runScheduleSync().finally(() => {
        if (inFlightScheduleSync === task) inFlightScheduleSync = null;
      });
      inFlightScheduleSync = task;
    }
    const payload = await inFlightScheduleSync;
    res.json(payload);
  }));

  return router;
}

export const scheduleRouter = createScheduleRouter();
