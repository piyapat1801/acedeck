// ── AceDeck Server — Sources Sync Routes (with Local Engine Enrichment & Dead-Link Auto-Prune) ──

import { Router } from 'express';
import { fetchAllSources, searchLocalEngine } from '../aggregator.mjs';
import { mergeExtracted, pruneDeadStreams } from '../channel-merge.mjs';
import { asyncHandler } from '../middleware/security.mjs';
import { linkEventsToChannels } from '../schedule-fetcher.mjs';
import { loadStore, saveStore } from '../store.mjs';
import { buildEngineUrl } from '../validation.mjs';

export const sourcesRouter = Router();

// Sync all enabled sources (+ live local Engine sport catalog if online + auto-prune dead links)
sourcesRouter.post('/api/sources/sync-all', asyncHandler(async (req, res) => {
  const initialStore = loadStore();
  const engineUrl = buildEngineUrl(initialStore.settings.engineHost, initialStore.settings.enginePort);

  // Pull external sources + live P2P sport swarms from local Ace Stream Engine in parallel
  const [sourcesOutcome, engineSportRes] = await Promise.all([
    fetchAllSources(initialStore.sources),
    searchLocalEngine('', engineUrl, { category: 'sport', pageSize: 60 }).catch(() => ({ ok: false, items: [] })),
  ]);

  const { results, extracted } = sourcesOutcome;
  const combinedExtracted = [...extracted];
  let localEngineCount = 0;

  if (engineSportRes?.ok && Array.isArray(engineSportRes.items) && engineSportRes.items.length > 0) {
    for (const item of engineSportRes.items) {
      combinedExtracted.push({ ...item, sourceId: 'local-engine-search' });
    }
    localEngineCount = engineSportRes.items.length;
  }

  const latestStore = loadStore();
  const channels = { ...latestStore.channels };
  const nowIso = new Date().toISOString();
  mergeExtracted(channels, combinedExtracted, latestStore.hiddenChannels, { nowIso });

  const succeededSourceIds = results
    .filter(r => r.status === 'ok')
    .map(r => r.sourceId);
  if (localEngineCount > 0) succeededSourceIds.push('local-engine-search');

  const pruneStats = pruneDeadStreams(channels, combinedExtracted, succeededSourceIds);

  for (const r of results) {
    const src = latestStore.sources.find(s => s.id === r.sourceId);
    if (src) {
      src.lastSyncStatus = r.status;
      src.lastSyncAt = nowIso;
      src.extractedCount = r.extractedCount;
      src.lastSyncError = r.error || null;
    }
  }

  latestStore.channels = channels;
  if (Array.isArray(latestStore.schedule) && latestStore.schedule.length > 0) {
    latestStore.schedule = linkEventsToChannels(latestStore.schedule, latestStore.channels);
  }
  saveStore(latestStore);
  res.json({
    results,
    channels,
    schedule: latestStore.schedule,
    sources: latestStore.sources,
    localEngineCount,
    prunedStreams: pruneStats.prunedStreams,
    prunedChannels: pruneStats.prunedChannels,
  });
}));

// Sync single source
sourcesRouter.post('/api/sources/sync/:id', asyncHandler(async (req, res) => {
  const initialStore = loadStore();
  const source = initialStore.sources.find(s => s.id === req.params.id);
  if (!source) return res.status(404).json({ error: 'Source not found' });

  const { results, extracted } = await fetchAllSources([{ ...source, enabled: true }]);
  const latestStore = loadStore();
  const channels = { ...latestStore.channels };
  const nowIso = new Date().toISOString();
  mergeExtracted(channels, extracted, latestStore.hiddenChannels, { nowIso });

  const latestSource = latestStore.sources.find(s => s.id === req.params.id);
  if (latestSource && results[0]) {
    latestSource.lastSyncStatus = results[0].status;
    latestSource.lastSyncAt = nowIso;
    latestSource.extractedCount = results[0].extractedCount;
    latestSource.lastSyncError = results[0].error || null;
  }

  latestStore.channels = channels;
  if (Array.isArray(latestStore.schedule) && latestStore.schedule.length > 0) {
    latestStore.schedule = linkEventsToChannels(latestStore.schedule, latestStore.channels);
  }
  saveStore(latestStore);
  res.json({ result: results[0], channels, schedule: latestStore.schedule, sources: latestStore.sources });
}));
