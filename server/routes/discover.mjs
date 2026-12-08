// ── AceDeck Server — Live Stream Discovery Route ──

import { Router } from 'express';
import {
  normalizeChannelName,
  categorizeChannel,
  curateChannel,
} from '../../shared/channel-rules.mjs';
import { searchAceStreamPublic as defaultSearchAceStreamPublic } from '../aggregator.mjs';
import { asyncHandler } from '../middleware/security.mjs';
import { loadStore as defaultLoadStore } from '../store.mjs';
import { hasOwn } from '../validation.mjs';

const DEFAULT_DISCOVER_CACHE_TTL_MS = 45_000;
const DEFAULT_DISCOVER_CACHE_MAX_ENTRIES = 50;

export function createDiscoverRouter(deps = {}) {
  const router = Router();
  const searchAceStreamPublic = deps.searchAceStreamPublic || defaultSearchAceStreamPublic;
  const loadStore = deps.loadStore || defaultLoadStore;
  const cacheTtlMs = deps.cacheTtlMs ?? DEFAULT_DISCOVER_CACHE_TTL_MS;
  const cacheMaxEntries = deps.cacheMaxEntries ?? DEFAULT_DISCOVER_CACHE_MAX_ENTRIES;
  const nowFn = deps.now || Date.now;

  const discoverCache = new Map(); // normalizedQuery -> { expiresAt, value }
  const inFlightDiscover = new Map(); // normalizedQuery -> Promise

  async function searchPublicCached(query) {
    const cacheKey = query.toLowerCase();
    const now = nowFn();
    const cached = discoverCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }
    if (cached) {
      discoverCache.delete(cacheKey);
    }

    const existing = inFlightDiscover.get(cacheKey);
    if (existing) {
      return existing;
    }

    const promise = searchAceStreamPublic(query)
      .then(liveRes => {
        if (liveRes?.ok) {
          // Evict expired entries first, then oldest if at capacity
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

  // Live stream discovery (Ace Stream public search API + local library search)
  router.post('/api/discover', asyncHandler(async (req, res) => {
    const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
    if (query.length < 2 || query.length > 80) {
      return res.status(400).json({ error: 'Query must be 2–80 characters' });
    }

    // Fetch remote results first, then read store so inLibrary & local matches are always fresh
    const liveRes = await searchPublicCached(query);
    const store = loadStore();
    const libraryChannels = store.channels || {};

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
  for (const item of liveRes.items || []) {
    const cid = typeof item.cid === 'string' ? item.cid.toLowerCase() : '';
    if (!cid || seenKeys.has(cid)) continue;

    const rawName = item.name || cid;
    const { canonical, tags: qualityTags } = normalizeChannelName(rawName);
    const category = categorizeChannel(canonical, item.tags);
    const availability = typeof item.availability === 'number' ? item.availability : null;

    const { tier, curationScore } = curateChannel({
      canonicalName: canonical,
      category,
      ids: [{
        cid,
        originalName: rawName,
        qualityTags,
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
      availability,
      logoUrl: item.logoUrl || existingChannel?.logoUrl || undefined,
      inLibrary: Boolean(existingKey),
      channelKey: existingKey || undefined,
      origin: 'live',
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
      availability: typeof primary.availability === 'number' ? primary.availability : null,
      logoUrl: ch.logoUrl || undefined,
      inLibrary: true,
      channelKey: chKey,
      origin: 'library',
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
      results: results.slice(0, 60),
      liveError: liveRes.ok ? null : (liveRes.error || 'Live search unavailable'),
    });
  }));

  return router;
}

export const discoverRouter = createDiscoverRouter();
