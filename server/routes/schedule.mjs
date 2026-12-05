// ── AceDeck Server — Live Sports Schedule Sync Route ──

import { Router } from 'express';
import { asyncHandler } from '../middleware/security.mjs';
import { fetchAllSchedules, mergeSyncedSchedule } from '../schedule-fetcher.mjs';
import { loadStore, saveStore } from '../store.mjs';

export const scheduleRouter = Router();

// Sync live sports schedules from public APIs & auto-link to real channels
scheduleRouter.post('/api/schedule/sync', asyncHandler(async (req, res) => {
  const initialStore = loadStore();
  const { events: autoEvents, feedResults } = await fetchAllSchedules(initialStore.channels);

  const latestStore = loadStore();
  const merged = mergeSyncedSchedule(latestStore.schedule, autoEvents, latestStore.channels);
  const syncedAt = new Date().toISOString();

  latestStore.schedule = merged;
  latestStore.lastScheduleSyncAt = syncedAt;
  saveStore(latestStore);
  res.json({ events: merged, feedResults, lastScheduleSyncAt: syncedAt });
}));
