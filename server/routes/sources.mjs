// ── AceDeck Server — Sources Sync Routes (Store + Local Config + Local Engine + Background Auto-Sync) ──

import { Router } from 'express';
import { fetchAllSources, searchLocalEngine } from '../aggregator.mjs';
import { mergeExtracted, pruneDeadStreams } from '../channel-merge.mjs';
import { fetchLocalConfiguredSources, loadLocalSourcesConfig } from '../local-sources.mjs';
import { asyncHandler } from '../middleware/security.mjs';
import { linkEventsToChannels } from '../schedule-fetcher.mjs';
import { loadStore, saveStore } from '../store.mjs';
import { buildEngineUrl } from '../validation.mjs';

export const sourcesRouter = Router();

let activeSyncCount = 0;
let syncQueue = Promise.resolve();
let inFlightSyncAll = null;
let inFlightSyncLocal = null;
let lastLocalSyncMs = 0;
const localSyncStatsById = new Map();

function runSerializedSync(fn) {
  activeSyncCount++;
  const task = syncQueue.catch(() => {}).then(async () => {
    try {
      return await fn();
    } finally {
      activeSyncCount = Math.max(0, activeSyncCount - 1);
    }
  });
  syncQueue = task.catch(() => {});
  return task;
}

function recordLocalSyncResults(results, nowIso) {
  if (!Array.isArray(results) || results.length === 0) return;
  if (results.some(r => r?.status === 'ok')) {
    lastLocalSyncMs = Date.now();
  }
  for (const r of results) {
    if (!r?.sourceId) continue;
    localSyncStatsById.set(r.sourceId, {
      lastSyncStatus: r.status || null,
      lastSyncAt: nowIso,
      extractedCount: typeof r.extractedCount === 'number' ? r.extractedCount : 0,
      lastSyncError: r.error || null,
    });
  }
}

/**
 * Unified Sync-All workflow shared by HTTP POST /api/sources/sync-all and Periodic Background Auto-Sync.
 * Pulls enabled store sources + enabled external `config/sources.local.json` sources + live Local Engine catalog.
 * Coalesces concurrent sync-all calls and waits for any active local-only sync to avoid store.json races.
 */
export async function executeSyncAll() {
  if (inFlightSyncAll) return inFlightSyncAll;

  const task = runSerializedSync(async () => {
    try {
      const initialStore = loadStore();
      const engineUrl = buildEngineUrl(initialStore.settings.engineHost, initialStore.settings.enginePort);

      const [sourcesOutcome, localOutcome, engineSportRes] = await Promise.all([
        fetchAllSources(initialStore.sources),
        fetchLocalConfiguredSources(),
        searchLocalEngine('', engineUrl, { category: 'sport', pageSize: 60 }).catch(() => ({ ok: false, items: [] })),
      ]);

      const { results, extracted } = sourcesOutcome;
      const localConfigResults = Array.isArray(localOutcome?.results) ? localOutcome.results : [];
      const localConfigExtracted = Array.isArray(localOutcome?.extracted) ? localOutcome.extracted : [];
      const combinedExtracted = [...extracted, ...localConfigExtracted];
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
      for (const lr of localConfigResults) {
        if (lr.status === 'ok') succeededSourceIds.push(lr.sourceId);
      }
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

      recordLocalSyncResults(localConfigResults, nowIso);

      latestStore.channels = channels;
      if (Array.isArray(latestStore.schedule) && latestStore.schedule.length > 0) {
        latestStore.schedule = linkEventsToChannels(latestStore.schedule, latestStore.channels);
      }
      saveStore(latestStore);

      return {
        results,
        localConfigResults,
        localConfigCount: localConfigExtracted.length,
        localConfigError: localOutcome?.error || null,
        channels,
        schedule: latestStore.schedule,
        sources: latestStore.sources,
        localEngineCount,
        prunedStreams: pruneStats.prunedStreams,
        prunedChannels: pruneStats.prunedChannels,
      };
    } finally {
      if (inFlightSyncAll === task) inFlightSyncAll = null;
    }
  });

  inFlightSyncAll = task;
  return task;
}

/**
 * Sync ONLY external `config/sources.local.json` entries into `data/store.json`.
 */
export async function executeSyncLocalOnly(options = {}) {
  const hasCustomOptions = Boolean(options && Object.keys(options).length > 0);
  if (!hasCustomOptions && inFlightSyncLocal) return inFlightSyncLocal;

  const task = runSerializedSync(async () => {
    try {
      const localOutcome = await fetchLocalConfiguredSources(options);
      const localConfigResults = Array.isArray(localOutcome?.results) ? localOutcome.results : [];
      const extracted = Array.isArray(localOutcome?.extracted) ? localOutcome.extracted : [];

      const latestStore = loadStore();
      const channels = { ...latestStore.channels };
      const nowIso = new Date().toISOString();

      if (extracted.length > 0) {
        mergeExtracted(channels, extracted, latestStore.hiddenChannels, { nowIso });
      }

      const succeededIds = localConfigResults
        .filter(r => r.status === 'ok')
        .map(r => r.sourceId);
      const pruneStats = pruneDeadStreams(channels, extracted, succeededIds);

      recordLocalSyncResults(localConfigResults, nowIso);

      latestStore.channels = channels;
      if (Array.isArray(latestStore.schedule) && latestStore.schedule.length > 0) {
        latestStore.schedule = linkEventsToChannels(latestStore.schedule, latestStore.channels);
      }
      saveStore(latestStore);

      return {
        exists: localOutcome.exists,
        error: localOutcome.error,
        results: localConfigResults,
        extractedCount: extracted.length,
        prunedStreams: pruneStats.prunedStreams,
        prunedChannels: pruneStats.prunedChannels,
        channels,
        schedule: latestStore.schedule,
      };
    } finally {
      if (inFlightSyncLocal === task) inFlightSyncLocal = null;
    }
  });

  if (!hasCustomOptions) inFlightSyncLocal = task;
  return task;
}

/**
 * Evaluate whether store sources and/or external local-config sources are due for background auto-sync.
 * Keeps `lastLocalSyncMs === 0` eligible across periodic ticks (gated by `minRetryGapMs`) so a failed
 * startup attempt or a config added after server boot is never permanently locked out.
 */
export function evaluateBackgroundSyncDue({
  now,
  intervalMs,
  lastAttemptMs,
  lastLocalSyncMs,
  enabledStoreSources,
  hasEnabledLocal,
}) {
  if (typeof intervalMs !== 'number' || !Number.isFinite(intervalMs) || intervalMs <= 0) {
    return { storeDue: false, localDue: false };
  }
  const minRetryGapMs = Math.min(intervalMs, 5 * 60_000);
  if (now - lastAttemptMs < minRetryGapMs) {
    return { storeDue: false, localDue: false };
  }

  const storeSyncTimes = (enabledStoreSources || [])
    .map(s => (s.lastSyncAt ? Date.parse(s.lastSyncAt) : NaN))
    .filter(ts => Number.isFinite(ts));
  const storeDue = storeSyncTimes.length > 0 && now - Math.max(...storeSyncTimes) >= intervalMs;
  const localDue = Boolean(hasEnabledLocal) && (lastLocalSyncMs === 0 || now - lastLocalSyncMs >= intervalMs);
  return { storeDue, localDue };
}

/**
 * Periodic Background Auto-Sync scheduler for the Node server process.
 * Respects `store.settings.autoSyncIntervalHours` and syncs both store sources and `config/sources.local.json`.
 */
export function startBackgroundAutoSync() {
  if (process.env.ACEDECK_DISABLE_BG_SYNC === '1') return null;

  let lastAttemptMs = 0;

  const runCheck = async () => {
    if (activeSyncCount > 0) return;

    const store = loadStore();
    const intervalHours = store?.settings?.autoSyncIntervalHours ?? 3;
    if (typeof intervalHours !== 'number' || !Number.isFinite(intervalHours) || intervalHours <= 0) {
      return;
    }

    const now = Date.now();
    const intervalMs = intervalHours * 3_600_000;
    const enabledStoreSources = (store.sources || []).filter(s => s.enabled);
    const localCfg = loadLocalSourcesConfig();
    const hasEnabledLocal = !localCfg.error && localCfg.sources.some(s => s.enabled && s.validUrl);

    const { storeDue, localDue } = evaluateBackgroundSyncDue({
      now,
      intervalMs,
      lastAttemptMs,
      lastLocalSyncMs,
      enabledStoreSources,
      hasEnabledLocal,
    });

    if (!storeDue && !localDue) return;

    lastAttemptMs = now;
    try {
      if (storeDue) {
        const out = await executeSyncAll();
        console.log(
          `[auto-sync] Synced store (${out.results.length}) + local config (${out.localConfigResults.length}, extracted=${out.localConfigCount})`
        );
      } else if (localDue) {
        const out = await executeSyncLocalOnly();
        console.log(
          `[auto-sync] Synced local config (${out.results.length} source(s), extracted=${out.extractedCount})`
        );
      }
    } catch (err) {
      console.error('[auto-sync] Background sync failed:', err?.message || err);
    }
  };

  // Initial check 5s after boot (fires if local config has enabled entries or previously-synced store sources are stale)
  const startupTimer = setTimeout(() => {
    void runCheck();
  }, 5_000);
  if (startupTimer.unref) startupTimer.unref();

  const periodicTimer = setInterval(() => {
    void runCheck();
  }, 60_000);
  if (periodicTimer.unref) periodicTimer.unref();

  return () => {
    clearTimeout(startupTimer);
    clearInterval(periodicTimer);
  };
}

// Inspect sanitized local config status (`config/sources.local.json`)
sourcesRouter.get('/api/sources/local', asyncHandler(async (req, res) => {
  const loaded = loadLocalSourcesConfig();
  res.json({
    exists: loaded.exists,
    error: loaded.error,
    count: loaded.sources.length,
    enabledCount: loaded.sources.filter(s => s.enabled).length,
    lastSyncAt: lastLocalSyncMs > 0 ? new Date(lastLocalSyncMs).toISOString() : null,
    sources: loaded.sources.map(s => {
      const stat = localSyncStatsById.get(s.id) || null;
      return {
        id: s.id,
        name: s.name,
        type: s.type,
        enabled: s.enabled,
        validUrl: s.validUrl,
        hasPattern: Boolean(
          s.extract &&
            (s.extract.pairPattern || s.extract.idPattern || s.extract.labelSelector || s.extract.labelPattern)
        ),
        lastSyncStatus: stat?.lastSyncStatus ?? null,
        lastSyncAt: stat?.lastSyncAt ?? null,
        extractedCount: stat?.extractedCount ?? 0,
        lastSyncError: stat?.lastSyncError ?? null,
      };
    }),
  });
}));

// Sync ONLY external `config/sources.local.json` sources into data/store.json
sourcesRouter.post('/api/sources/sync-local', asyncHandler(async (req, res) => {
  const outcome = await executeSyncLocalOnly();
  res.json(outcome);
}));

// Sync all enabled sources (+ external local config + live local Engine sport catalog if online + auto-prune dead links)
sourcesRouter.post('/api/sources/sync-all', asyncHandler(async (req, res) => {
  const outcome = await executeSyncAll();
  res.json(outcome);
}));

// Sync single source (serialized with sync-all / sync-local to avoid store.json & metadata races)
sourcesRouter.post('/api/sources/sync/:id', asyncHandler(async (req, res) => {
  const sourceId = req.params.id;
  const outcome = await runSerializedSync(async () => {
    const initialStore = loadStore();
    const source = initialStore.sources.find(s => s.id === sourceId);
    if (!source) return { notFound: true };

    const { results, extracted } = await fetchAllSources([{ ...source, enabled: true }]);
    const latestStore = loadStore();
    const channels = { ...latestStore.channels };
    const nowIso = new Date().toISOString();
    mergeExtracted(channels, extracted, latestStore.hiddenChannels, { nowIso });

    const latestSource = latestStore.sources.find(s => s.id === sourceId);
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
    return { notFound: false, result: results[0], channels, schedule: latestStore.schedule, sources: latestStore.sources };
  });

  if (outcome.notFound) return res.status(404).json({ error: 'Source not found' });
  res.json({ result: outcome.result, channels: outcome.channels, schedule: outcome.schedule, sources: outcome.sources });
}));
