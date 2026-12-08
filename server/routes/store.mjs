// ── AceDeck Server — Store, Curate & Presets Routes ──

import { Router } from 'express';
import { curateChannelMap, rankStreamIds } from '../../shared/channel-rules.mjs';
import { asyncHandler } from '../middleware/security.mjs';
import { linkEventsToChannels } from '../schedule-fetcher.mjs';
import { CURRENT_STORE_VERSION, loadPresets, loadStore, saveStore, withStoreLock } from '../store.mjs';
import {
  sanitizeChannelsMap,
  sanitizeHiddenChannels,
  validateStorePayload,
} from '../validation.mjs';

export const storeRouter = Router();

// Get full store (serialized via store lock so first-boot / migration writes cannot race)
storeRouter.get('/api/store', asyncHandler(async (req, res) => {
  const store = await withStoreLock(() => loadStore());
  res.json(store);
}));

// Save full store (with schema validation, prototype-safe maps, serialized via write lock)
storeRouter.post('/api/store', asyncHandler(async (req, res) => {
  const check = validateStorePayload(req.body);
  if (!check.ok) {
    return res.status(400).json({ ok: false, error: check.error });
  }
  await withStoreLock(() => {
    saveStore({
      storeVersion: CURRENT_STORE_VERSION,
      settings: req.body.settings,
      sources: req.body.sources,
      channels: sanitizeChannelsMap(req.body.channels),
      schedule: req.body.schedule,
      ...(typeof req.body.lastScheduleSyncAt === 'string' && req.body.lastScheduleSyncAt
        ? { lastScheduleSyncAt: req.body.lastScheduleSyncAt }
        : {}),
      hiddenChannels: sanitizeHiddenChannels(req.body.hiddenChannels),
    });
  });
  res.json({ ok: true });
}));

// Verified presets endpoint
storeRouter.get('/api/presets', (req, res) => {
  res.json(loadPresets());
});

// Curate store channels (tag tiers + optionally purge junk)
storeRouter.post('/api/store/curate', asyncHandler(async (req, res) => {
  const purgeJunk = req.body?.purgeJunk !== false; // default true
  const result = await withStoreLock(() => {
    const store = loadStore();
    const { channels, stats } = curateChannelMap(store.channels, { purgeJunk });
    for (const ch of Object.values(channels)) {
      if (Array.isArray(ch.ids) && ch.ids.length > 0) {
        ch.ids = rankStreamIds(ch.ids);
      }
    }
    store.channels = channels;
    if (Array.isArray(store.schedule) && store.schedule.length > 0) {
      store.schedule = linkEventsToChannels(store.schedule, store.channels);
    }
    saveStore(store);
    return { channels, stats, schedule: store.schedule };
  });
  res.json(result);
}));
