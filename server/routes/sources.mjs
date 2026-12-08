// ── AceDeck Server — Sources Sync Routes ──

import { Router } from 'express';
import { fetchAllSources as defaultFetchAllSources } from '../aggregator.mjs';
import { mergeExtracted } from '../channel-merge.mjs';
import { asyncHandler } from '../middleware/security.mjs';
import { linkEventsToChannels } from '../schedule-fetcher.mjs';
import {
  loadStore as defaultLoadStore,
  saveStore as defaultSaveStore,
  withStoreLock as defaultWithStoreLock,
} from '../store.mjs';

export function createSourcesRouter(deps = {}) {
  const router = Router();
  const fetchAllSources = deps.fetchAllSources || defaultFetchAllSources;
  const loadStore = deps.loadStore || defaultLoadStore;
  const saveStore = deps.saveStore || defaultSaveStore;
  const withStoreLock = deps.withStoreLock || defaultWithStoreLock;

  let inFlightSyncAll = null;

  async function runSyncAll() {
    const initialStore = loadStore();
    const { results, extracted } = await fetchAllSources(initialStore.sources);

    return withStoreLock(() => {
      const latestStore = loadStore();
      const channels = { ...latestStore.channels };
      mergeExtracted(channels, extracted, latestStore.hiddenChannels);

      for (const r of results) {
        const src = latestStore.sources.find(s => s.id === r.sourceId);
        if (src) {
          src.lastSyncStatus = r.status;
          src.lastSyncAt = new Date().toISOString();
          src.extractedCount = r.extractedCount;
          src.lastSyncError = r.error || null;
        }
      }

      latestStore.channels = channels;
      if (Array.isArray(latestStore.schedule) && latestStore.schedule.length > 0) {
        latestStore.schedule = linkEventsToChannels(latestStore.schedule, latestStore.channels);
      }
      saveStore(latestStore);
      return { results, channels, schedule: latestStore.schedule, sources: latestStore.sources };
    });
  }

  // Sync all enabled sources (single-flight coalesced)
  router.post('/api/sources/sync-all', asyncHandler(async (req, res) => {
    if (!inFlightSyncAll) {
      const task = runSyncAll().finally(() => {
        if (inFlightSyncAll === task) inFlightSyncAll = null;
      });
      inFlightSyncAll = task;
    }
    const payload = await inFlightSyncAll;
    res.json(payload);
  }));

  // Sync single source
  router.post('/api/sources/sync/:id', asyncHandler(async (req, res) => {
    const initialStore = loadStore();
    const source = initialStore.sources.find(s => s.id === req.params.id);
    if (!source) return res.status(404).json({ error: 'Source not found' });

    const { results, extracted } = await fetchAllSources([{ ...source, enabled: true }]);

    const payload = await withStoreLock(() => {
      const latestStore = loadStore();
      const channels = { ...latestStore.channels };
      mergeExtracted(channels, extracted, latestStore.hiddenChannels);

      const latestSource = latestStore.sources.find(s => s.id === req.params.id);
      if (latestSource && results[0]) {
        latestSource.lastSyncStatus = results[0].status;
        latestSource.lastSyncAt = new Date().toISOString();
        latestSource.extractedCount = results[0].extractedCount;
        latestSource.lastSyncError = results[0].error || null;
      }

      latestStore.channels = channels;
      if (Array.isArray(latestStore.schedule) && latestStore.schedule.length > 0) {
        latestStore.schedule = linkEventsToChannels(latestStore.schedule, latestStore.channels);
      }
      saveStore(latestStore);
      return { result: results[0], channels, schedule: latestStore.schedule, sources: latestStore.sources };
    });

    res.json(payload);
  }));

  return router;
}

export const sourcesRouter = createSourcesRouter();
