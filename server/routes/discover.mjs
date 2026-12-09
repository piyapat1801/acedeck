// ── AceDeck Server — Multi-Layer Live Stream Discovery & Per-Channel Backup Finder Routes ──

import { Router } from 'express';
import {
  normalizeChannelName,
  generateChannelKey,
  getSearchAliases,
} from '../../shared/channel-rules.mjs';
import {
  buildDiscoverResponse,
  collectMatchingBackups,
} from '../../shared/discover-helpers.mjs';
import { searchMultiSource as defaultSearchMultiSource } from '../aggregator.mjs';
import { mergeExtracted } from '../channel-merge.mjs';
import { asyncHandler } from '../middleware/security.mjs';
import {
  loadStore as defaultLoadStore,
  saveStore as defaultSaveStore,
  withStoreLock as defaultWithStoreLock,
} from '../store.mjs';
import { buildEngineUrl, hasOwn } from '../validation.mjs';

const DEFAULT_DISCOVER_CACHE_TTL_MS = 45_000;
const DEFAULT_DISCOVER_CACHE_MAX_ENTRIES = 50;

export function createDiscoverRouter(deps = {}) {
  const router = Router();
  const searchFn =
    deps.searchMultiSource ||
    (deps.searchAceStreamPublic ? (q) => deps.searchAceStreamPublic(q) : defaultSearchMultiSource);
  const loadStore = deps.loadStore || defaultLoadStore;
  const saveStore = deps.saveStore || defaultSaveStore;
  const withStoreLock = deps.withStoreLock || defaultWithStoreLock;
  const envTtl =
    process.env.ACEDECK_DISCOVER_CACHE_TTL_MS !== undefined
      ? Number(process.env.ACEDECK_DISCOVER_CACHE_TTL_MS)
      : NaN;
  const defaultTtl = Number.isFinite(envTtl) && envTtl >= 0 ? envTtl : DEFAULT_DISCOVER_CACHE_TTL_MS;
  const cacheTtlMs = deps.cacheTtlMs ?? defaultTtl;
  const cacheMaxEntries = deps.cacheMaxEntries ?? DEFAULT_DISCOVER_CACHE_MAX_ENTRIES;
  const nowFn = deps.now || Date.now;

  const discoverCache = new Map(); // cacheKey -> { expiresAt, value }
  const inFlightDiscover = new Map(); // cacheKey -> Promise

  async function searchCached(query, engineUrl) {
    const cacheKey = `${query.toLowerCase()}|${engineUrl || ''}`;
    if (cacheTtlMs > 0) {
      const now = nowFn();
      const cached = discoverCache.get(cacheKey);
      if (cached && cached.expiresAt > now) {
        return cached.value;
      }
      if (cached) {
        discoverCache.delete(cacheKey);
      }
    }

    const existing = inFlightDiscover.get(cacheKey);
    if (existing) {
      return existing;
    }

    const promise = Promise.resolve(searchFn(query, { engineUrl }))
      .then(liveRes => {
        if (cacheTtlMs > 0 && liveRes?.ok) {
          const ts = nowFn();
          for (const [k, entry] of discoverCache.entries()) {
            if (entry.expiresAt <= ts) discoverCache.delete(k);
          }
          while (discoverCache.size >= cacheMaxEntries) {
            const oldestKey = discoverCache.keys().next().value;
            if (oldestKey === undefined) break;
            discoverCache.delete(oldestKey);
          }
          discoverCache.set(cacheKey, {
            expiresAt: ts + cacheTtlMs,
            value: liveRes,
          });
        }
        return liveRes;
      })
      .finally(() => {
        if (inFlightDiscover.get(cacheKey) === promise) {
          inFlightDiscover.delete(cacheKey);
        }
      });

    inFlightDiscover.set(cacheKey, promise);
    return promise;
  }

  // Multi-source live stream discovery (Ace Stream API + search-ace.stream + Local Engine + Local Library)
  router.post('/api/discover', asyncHandler(async (req, res) => {
    const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
    if (query.length < 2 || query.length > 80) {
      return res.status(400).json({ error: 'Query must be 2–80 characters' });
    }

    const initialStore = loadStore();
    const engineUrl = initialStore?.settings
      ? buildEngineUrl(initialStore.settings.engineHost, initialStore.settings.enginePort)
      : buildEngineUrl('127.0.0.1', 6878);

    // Fetch remote results first, then re-read store so inLibrary & local matches are always fresh
    const liveRes = await searchCached(query, engineUrl);
    const store = loadStore();
    res.json(
      buildDiscoverResponse({
        query,
        liveRes,
        libraryChannels: store?.channels || {},
        limit: 80,
      })
    );
  }));

  // Per-channel on-demand "Find More Backups" across all live search backends
  router.post('/api/channels/:key/find-backups', asyncHandler(async (req, res) => {
    const channelKey = String(req.params.key || '').trim();
    const initialStore = loadStore();
    if (!channelKey || !hasOwn(initialStore.channels || {}, channelKey)) {
      return res.status(404).json({ error: 'Channel not found' });
    }

    const targetChannel = initialStore.channels[channelKey];
    const engineUrl = buildEngineUrl(initialStore.settings.engineHost, initialStore.settings.enginePort);
    const aliases = getSearchAliases(targetChannel.canonicalName);
    const aliasKeys = new Set(aliases.map(a => generateChannelKey(normalizeChannelName(a).canonical)));

    const searchResults = await Promise.all(
      aliases.map(alias => searchFn(alias, { engineUrl }))
    );

    // Deduplicate live candidates and keep only those genuinely matching this channel
    const { matched, sources } = collectMatchingBackups({
      searchResults,
      channelKey,
      targetCanonicalName: targetChannel.canonicalName,
      aliasKeys,
    });

    const outcome = await withStoreLock(() => {
      const latestStore = loadStore();
      if (!hasOwn(latestStore.channels || {}, channelKey)) {
        return { notFound: true };
      }

      const beforeCount = latestStore.channels[channelKey].ids.length;
      const channels = { ...latestStore.channels };
      if (matched.length > 0) {
        mergeExtracted(channels, matched, null, { forceChannelKey: channelKey });
        latestStore.channels = channels;
        saveStore(latestStore);
      }

      const updatedChannel = latestStore.channels[channelKey];
      const added = Math.max(0, updatedChannel.ids.length - beforeCount);
      return {
        notFound: false,
        added,
        updatedChannel,
        channels: latestStore.channels,
      };
    });

    if (outcome.notFound) {
      return res.status(404).json({ error: 'Channel no longer exists' });
    }

    res.json({
      ok: true,
      channelKey,
      added: outcome.added,
      matchedCount: matched.length,
      totalIds: outcome.updatedChannel.ids.length,
      channel: outcome.updatedChannel,
      channels: outcome.channels,
      sources,
    });
  }));

  return router;
}

export const discoverRouter = createDiscoverRouter();
