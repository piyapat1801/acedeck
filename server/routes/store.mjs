// ── AceDeck Server — Store, Curate & Presets Routes ──

import { Router } from 'express';
import { curateChannelMap, rankStreamIds } from '../../shared/channel-rules.mjs';
import { linkEventsToChannels } from '../schedule-fetcher.mjs';
import { CURRENT_STORE_VERSION, loadPresets, loadStore, saveStore } from '../store.mjs';
import { isPlainObject, validateStorePayload } from '../validation.mjs';

export const storeRouter = Router();

// Get full store
storeRouter.get('/api/store', (req, res) => {
  res.json(loadStore());
});

// Save full store (with schema validation + strip unknown top-level keys)
storeRouter.post('/api/store', (req, res) => {
  const check = validateStorePayload(req.body);
  if (!check.ok) {
    return res.status(400).json({ ok: false, error: check.error });
  }
  saveStore({
    storeVersion: CURRENT_STORE_VERSION,
    settings: req.body.settings,
    sources: req.body.sources,
    channels: req.body.channels,
    schedule: req.body.schedule,
    ...(typeof req.body.lastScheduleSyncAt === 'string' && req.body.lastScheduleSyncAt
      ? { lastScheduleSyncAt: req.body.lastScheduleSyncAt }
      : {}),
    hiddenChannels: isPlainObject(req.body.hiddenChannels) ? req.body.hiddenChannels : {},
  });
  res.json({ ok: true });
});

// Verified presets endpoint
storeRouter.get('/api/presets', (req, res) => {
  res.json(loadPresets());
});

// Curate store channels (tag tiers + optionally purge junk)
storeRouter.post('/api/store/curate', (req, res) => {
  const purgeJunk = req.body?.purgeJunk !== false; // default true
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
  res.json({ channels, stats, schedule: store.schedule });
});
