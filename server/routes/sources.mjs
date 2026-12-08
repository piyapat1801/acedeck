// ── AceDeck Server — Sources Sync Routes (Store + Local Config + Local Engine + Background Auto-Sync) ──

import { Router } from 'express';
import {
  fetchAllSources as defaultFetchAllSources,
  searchLocalEngine as defaultSearchLocalEngine,
} from '../aggregator.mjs';
import { mergeExtracted, pruneDeadStreams } from '../channel-merge.mjs';
import {
  fetchLocalConfiguredSources as defaultFetchLocalConfiguredSources,
  loadLocalSourcesConfig as defaultLoadLocalSourcesConfig,
} from '../local-sources.mjs';
import { asyncHandler } from '../middleware/security.mjs';
import { linkEventsToChannels } from '../schedule-fetcher.mjs';
import {
  loadStore as defaultLoadStore,
  saveStore as defaultSaveStore,
  withStoreLock as defaultWithStoreLock,
} from '../store.mjs';
import { buildEngineUrl } from '../validation.mjs';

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

export function createSourcesRouter(deps = {}) {
  const router = Router();
  const fetchAllSources = deps.fetchAllSources || defaultFetchAllSources;
  const searchLocalEngine = deps.searchLocalEngine || defaultSearchLocalEngine;
  const fetchLocalConfiguredSources = deps.fetchLocalConfiguredSources || defaultFetchLocalConfiguredSources;
  const loadLocalSourcesConfig = deps.loadLocalSourcesConfig || defaultLoadLocalSourcesConfig;
  const loadStore = deps.loadStore || defaultLoadStore;
  const saveStore = deps.saveStore || defaultSaveStore;
  const withStoreLock = deps.withStoreLock || defaultWithStoreLock;
  const isCustomTestDeps = Boolean(deps.fetchAllSources);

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

  async function executeSyncAll() {
    if (inFlightSyncAll) return inFlightSyncAll;

    const task = runSerializedSync(async () => {
      try {
        const initialStore = loadStore();
        const engineUrl = initialStore?.settings
          ? buildEngineUrl(initialStore.settings.engineHost, initialStore.settings.enginePort)
          : buildEngineUrl('127.0.0.1', 6878);

        const [sourcesOutcome, localOutcome, engineSportRes] = await Promise.all([
          fetchAllSources(initialStore.sources),
          isCustomTestDeps && !deps.fetchLocalConfiguredSources
            ? Promise.resolve({ exists: false, error: null, results: [], extracted: [] })
            : fetchLocalConfiguredSources(),
          isCustomTestDeps && !deps.searchLocalEngine
            ? Promise.resolve({ ok: false, items: [] })
            : searchLocalEngine('', engineUrl, { category: 'sport', pageSize: 60 }).catch(() => ({ ok: false, items: [] })),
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

        return await withStoreLock(() => {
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
        });
      } finally {
        if (inFlightSyncAll === task) inFlightSyncAll = null;
      }
    });

    inFlightSyncAll = task;
    return task;
  }

  async function executeSyncLocalOnly(options = {}) {
    const hasCustomOptions = Boolean(options && Object.keys(options).length > 0);
    if (!hasCustomOptions && inFlightSyncLocal) return inFlightSyncLocal;

    const task = runSerializedSync(async () => {
      try {
        const localOutcome = await fetchLocalConfiguredSources(options);
        const localConfigResults = Array.isArray(localOutcome?.results) ? localOutcome.results : [];
        const extracted = Array.isArray(localOutcome?.extracted) ? localOutcome.extracted : [];

        return await withStoreLock(() => {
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
        });
      } finally {
        if (inFlightSyncLocal === task) inFlightSyncLocal = null;
      }
    });

    if (!hasCustomOptions) inFlightSyncLocal = task;
    return task;
  }

  function startBackgroundAutoSync() {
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

    // Initial check 5s after boot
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
  router.get('/api/sources/local', asyncHandler(async (req, res) => {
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
  router.post('/api/sources/sync-local', asyncHandler(async (req, res) => {
    const outcome = await executeSyncLocalOnly();
    res.json(outcome);
  }));

  // Sync all enabled sources (+ external local config + live local Engine sport catalog if online + auto-prune dead links)
  router.post('/api/sources/sync-all', asyncHandler(async (req, res) => {
    const outcome = await executeSyncAll();
    res.json(outcome);
  }));

  // Sync single source (serialized with sync-all / sync-local & store lock to avoid store.json races)
  router.post('/api/sources/sync/:id', asyncHandler(async (req, res) => {
    const sourceId = req.params.id;
    const outcome = await runSerializedSync(async () => {
      const initialStore = loadStore();
      const source = initialStore.sources.find(s => s.id === sourceId);
      if (!source) return { notFound: true };

      const { results, extracted } = await fetchAllSources([{ ...source, enabled: true }]);
      return await withStoreLock(() => {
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
    });

    if (outcome.notFound) return res.status(404).json({ error: 'Source not found' });
    res.json({ result: outcome.result, channels: outcome.channels, schedule: outcome.schedule, sources: outcome.sources });
  }));

  router.executeSyncAll = executeSyncAll;
  router.executeSyncLocalOnly = executeSyncLocalOnly;
  router.startBackgroundAutoSync = startBackgroundAutoSync;
  return router;
}

export const sourcesRouter = createSourcesRouter();
export const executeSyncAll = sourcesRouter.executeSyncAll;
export const executeSyncLocalOnly = sourcesRouter.executeSyncLocalOnly;
export const startBackgroundAutoSync = sourcesRouter.startBackgroundAutoSync;
