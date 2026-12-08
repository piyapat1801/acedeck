// ── AceDeck Server — Multi-Layer Live Stream Discovery & Per-Channel Backup Finder Routes ──

import { Router } from 'express';
import {
  normalizeChannelName,
  generateChannelKey,
  getSearchAliases,
  categorizeChannel,
  curateChannel,
} from '../../shared/channel-rules.mjs';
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

/** Check whether a discovered candidate stream belongs to a target channel */
function matchesTargetChannel(candidateCanonical, targetKey, targetCanonical, aliasKeys) {
  const candKey = generateChannelKey(candidateCanonical);
  if (candKey === targetKey || aliasKeys.has(candKey)) return true;

  const targetNums = (targetCanonical.match(/\b\d+\b/g) || []).join(',');
  const candNums = (candidateCanonical.match(/\b\d+\b/g) || []).join(',');
  if (targetNums && candNums && targetNums !== candNums) return false;
  if (targetNums && !candNums) return false;

  const targetTokens = targetCanonical
    .toLowerCase()
    .split(/[^a-z0-9\u0E00-\u0E7F]+/)
    .filter(t => t.length >= 2);
  if (targetTokens.length === 0) return false;

  const candLower = candidateCanonical.toLowerCase();
  return targetTokens.every(tok => candLower.includes(tok));
}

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
    const libraryChannels = store?.channels || {};

    // Build quick lookup across ALL IDs (primary + backups) -> channelKey
    const libraryByCid = new Map();
    for (const [chKey, ch] of Object.entries(libraryChannels)) {
      for (const id of ch.ids || []) {
        if (id.cid) libraryByCid.set(id.cid.toLowerCase(), chKey);
      }
    }

    const seenKeys = new Set();
    const seenChannelKeys = new Set();
    const results = [];

    // 1. Normalize, categorize & curate remote live results
    for (const item of liveRes?.items || []) {
      const cid = typeof item.cid === 'string' ? item.cid.toLowerCase() : '';
      if (!cid || seenKeys.has(cid)) continue;

      const rawName = item.name || cid;
      const { canonical, tags: qualityTags, regions: regionTags } = normalizeChannelName(rawName);
      const category = categorizeChannel(canonical, item.tags);
      const availability = typeof item.availability === 'number' ? item.availability : null;

      const { tier, curationScore } = curateChannel({
        canonicalName: canonical,
        category,
        ids: [{
          cid,
          originalName: rawName,
          qualityTags,
          regionTags,
          tags: Array.isArray(item.tags) ? item.tags : [],
          availability: availability ?? undefined,
          sources: ['discover'],
          isPrimary: true,
        }],
      });

      // Filter out hard-junk (score === 0)
      if (tier === 'junk' && curationScore === 0) continue;

      seenKeys.add(cid);
      const existingKey = libraryByCid.get(cid) || null;
      if (existingKey) seenChannelKeys.add(existingKey);
      const existingChannel = existingKey && hasOwn(libraryChannels, existingKey) ? libraryChannels[existingKey] : null;

      results.push({
        cid,
        streamUrl: null,
        protocol: 'acestream',
        streamKind: item.streamKind || 'content_id',
        name: canonical,
        canonicalName: canonical,
        originalName: rawName,
        category,
        tier,
        curationScore,
        qualityTags,
        regionTags: regionTags.length > 0 ? regionTags : undefined,
        availability,
        bitrateKbps: typeof item.bitrateKbps === 'number' ? item.bitrateKbps : null,
        logoUrl: item.logoUrl || existingChannel?.logoUrl || undefined,
        inLibrary: Boolean(existingKey),
        channelKey: existingKey || undefined,
        origin: 'live',
        sourceName: item.sourceName || 'Ace Stream API',
      });
    }

    // 2. Also include matching channels already in local library
    const queryTokens = query.toLowerCase().split(/\s+/).filter(Boolean);
    for (const [chKey, ch] of Object.entries(libraryChannels)) {
      if (seenChannelKeys.has(chKey)) continue;

      const haystack = [
        ch.canonicalName,
        chKey,
        ch.manualCategory || ch.category,
        ...(ch.ids || []).map(id => id.originalName || ''),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();

      if (!queryTokens.every(tok => haystack.includes(tok))) continue;

      const ids = Array.isArray(ch.ids) ? ch.ids : [];
      const primary = ids.find(i => i.isPrimary) || ids[0];
      if (!primary) continue;

      const isHLS = primary.protocol === 'hls' || (!primary.cid && Boolean(primary.streamUrl));
      const dedupKey = isHLS ? primary.streamUrl : (primary.cid || '').toLowerCase();
      if (!dedupKey || seenKeys.has(dedupKey)) continue;
      seenKeys.add(dedupKey);
      seenChannelKeys.add(chKey);

      const { tier, curationScore } =
        typeof ch.curationScore === 'number' && ch.tier
          ? { tier: ch.tier, curationScore: ch.curationScore }
          : curateChannel(ch);

      if (tier === 'junk' && curationScore === 0) continue;

      results.push({
        cid: isHLS ? '' : dedupKey,
        streamUrl: isHLS ? primary.streamUrl : null,
        protocol: isHLS ? 'hls' : 'acestream',
        streamKind: isHLS ? undefined : (primary.streamKind || 'content_id'),
        name: ch.canonicalName,
        canonicalName: ch.canonicalName,
        originalName: primary.originalName || ch.canonicalName,
        category: ch.manualCategory || ch.category,
        tier,
        curationScore,
        qualityTags: Array.isArray(primary.qualityTags) ? primary.qualityTags : [],
        regionTags: Array.isArray(primary.regionTags) && primary.regionTags.length > 0 ? primary.regionTags : undefined,
        availability: typeof primary.availability === 'number' ? primary.availability : null,
        bitrateKbps: typeof primary.bitrateKbps === 'number' ? primary.bitrateKbps : null,
        logoUrl: ch.logoUrl || undefined,
        inLibrary: true,
        channelKey: chKey,
        origin: 'library',
        sourceName: 'Library',
      });
    }

    results.sort((a, b) => {
      if ((b.curationScore ?? 0) !== (a.curationScore ?? 0)) {
        return (b.curationScore ?? 0) - (a.curationScore ?? 0);
      }
      const avA = typeof a.availability === 'number' ? a.availability : -1;
      const avB = typeof b.availability === 'number' ? b.availability : -1;
      if (avB !== avA) return avB - avA;
      return a.name.localeCompare(b.name);
    });

    res.json({
      query,
      results: results.slice(0, 80),
      sources: liveRes?.sources,
      liveError: liveRes?.ok ? null : (liveRes?.error || 'Live search unavailable'),
    });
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
    const seenCids = new Set();
    const matched = [];
    const sourceStats = new Map();

    for (const sr of searchResults) {
      for (const src of sr?.sources || []) {
        const prev = sourceStats.get(src.name);
        if (!prev) {
          sourceStats.set(src.name, { ...src });
        } else {
          prev.count += src.count;
          if (src.status === 'ok') prev.status = 'ok';
        }
      }

      for (const item of sr?.items || []) {
        const cid = typeof item.cid === 'string' ? item.cid.toLowerCase() : '';
        if (!cid || seenCids.has(cid)) continue;

        const { canonical } = normalizeChannelName(item.name || '');
        if (!matchesTargetChannel(canonical, channelKey, targetChannel.canonicalName, aliasKeys)) {
          continue;
        }

        seenCids.add(cid);
        matched.push({
          ...item,
          cid,
          sourceId: 'discover-backups',
        });
      }
    }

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
      sources: [...sourceStats.values()],
    });
  }));

  return router;
}

export const discoverRouter = createDiscoverRouter();
