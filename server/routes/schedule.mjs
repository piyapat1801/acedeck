// ── AceDeck Server — Live Sports Schedule Sync Route ──

import { Router } from 'express';
import { asyncHandler } from '../middleware/security.mjs';
import { fetchAllSchedules, linkEventsToChannels } from '../schedule-fetcher.mjs';
import { loadStore, saveStore } from '../store.mjs';

export const scheduleRouter = Router();

// Sync live sports schedules from public APIs & auto-link to real channels
scheduleRouter.post('/api/schedule/sync', asyncHandler(async (req, res) => {
  const initialStore = loadStore();
  const { events: autoEvents, feedResults } = await fetchAllSchedules(initialStore.channels);

  const latestStore = loadStore();
  const linkedAutoEvents = linkEventsToChannels(autoEvents, latestStore.channels);

  // Preserve manual events (never wipe user-created items)
  const manualEvents = (latestStore.schedule || []).filter(
    ev => ev.origin !== 'auto' && !String(ev.id || '').startsWith('auto-')
  );
  const merged = [...manualEvents, ...linkedAutoEvents].sort(
    (a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime()
  );

  latestStore.schedule = merged;
  saveStore(latestStore);
  res.json({ events: merged, feedResults });
}));
