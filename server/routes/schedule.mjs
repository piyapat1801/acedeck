// ── AceDeck Server — Live Sports Schedule Sync Route ──

import { Router } from 'express';
import { asyncHandler } from '../middleware/security.mjs';
import {
  fetchAllSchedules as defaultFetchAllSchedules,
  linkEventsToChannels,
} from '../schedule-fetcher.mjs';
import {
  loadStore as defaultLoadStore,
  saveStore as defaultSaveStore,
  withStoreLock as defaultWithStoreLock,
} from '../store.mjs';

function compareStartTime(a, b) {
  const tA = new Date(a?.startTime).getTime();
  const tB = new Date(b?.startTime).getTime();
  const validA = Number.isFinite(tA);
  const validB = Number.isFinite(tB);
  if (validA && validB) return tA - tB;
  if (validA) return -1;
  if (validB) return 1;
  return 0;
}

export function createScheduleRouter(deps = {}) {
  const router = Router();
  const fetchAllSchedules = deps.fetchAllSchedules || defaultFetchAllSchedules;
  const loadStore = deps.loadStore || defaultLoadStore;
  const saveStore = deps.saveStore || defaultSaveStore;
  const withStoreLock = deps.withStoreLock || defaultWithStoreLock;

  let inFlightScheduleSync = null;

  async function runScheduleSync() {
    const { events: autoEvents, feedResults } = await fetchAllSchedules({}, { linkChannels: false });

    const merged = await withStoreLock(() => {
      const latestStore = loadStore();
      const linkedAutoEvents = linkEventsToChannels(autoEvents, latestStore.channels);

      // Preserve manual events (never wipe user-created items)
      const manualEvents = (latestStore.schedule || []).filter(
        ev => ev.origin !== 'auto' && !String(ev.id || '').startsWith('auto-')
      );
      const nextSchedule = [...manualEvents, ...linkedAutoEvents].sort(compareStartTime);

      latestStore.schedule = nextSchedule;
      saveStore(latestStore);
      return nextSchedule;
    });

    return { events: merged, feedResults };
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
