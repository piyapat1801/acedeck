// ── AceDeck Server — Channel Merge, Reconcile, Auto-Prune & Logo Cross-Pollination ──

import {
  normalizeChannelName,
  generateChannelKey,
  categorizeChannel,
  curateChannel,
  isValidStreamEntry,
  rankStreamIds,
} from '../shared/channel-rules.mjs';
import { hasOwn, isReservedPrototypeKey } from './validation.mjs';

function mergeUniqueStrings(existing, incoming) {
  const out = Array.isArray(existing) ? [...existing] : [];
  for (const val of incoming || []) {
    if (val && !out.includes(val)) out.push(val);
  }
  return out;
}

/**
 * Merge extracted stream items into the channels map:
 * - Normalizes names, extracts quality & region tags, unifies aliases
 * - Updates lastSeenAt & deduplicates CID/streamUrl
 * - Re-ranks each touched channel's ids (pinned > smooth > fresh untested by avail/region/quality > unstable > dead)
 */
export function mergeExtracted(channels, extracted, hiddenChannels = null, options = {}) {
  const nowIso = options.nowIso || new Date().toISOString();
  const touchedKeys = new Set();

  for (const item of extracted || []) {
    const isHLS = item.protocol === 'hls' || (!item.cid && Boolean(item.streamUrl));
    const uniqueKey = isHLS
      ? (typeof item.streamUrl === 'string' && /^https?:\/\//i.test(item.streamUrl.trim()) ? item.streamUrl.trim() : '')
      : (typeof item.cid === 'string' ? item.cid.trim() : '');
    if (!uniqueKey) continue;

    const rawName = item.name || uniqueKey;
    const { canonical, tags: qualityTags, regions: regionTags } = normalizeChannelName(rawName);
    const key = options.forceChannelKey || generateChannelKey(canonical, uniqueKey);
    if (!key || isReservedPrototypeKey(key)) continue;
    if (!options.forceChannelKey && hiddenChannels && hasOwn(hiddenChannels, key)) continue;

    const itemTags = Array.isArray(item.tags) ? [...new Set(item.tags.filter(Boolean))] : [];
    const category = categorizeChannel(canonical, itemTags);

    if (!hasOwn(channels, key)) {
      channels[key] = {
        canonicalName: canonical,
        category,
        favorite: false,
        manualCategory: null,
        logoUrl: item.logoUrl || undefined,
        ids: [],
      };
    } else {
      if (item.logoUrl && !channels[key].logoUrl) {
        channels[key].logoUrl = item.logoUrl;
      }
      if (channels[key].category === 'international' && category !== 'international') {
        channels[key].category = category;
      }
    }

    const ch = channels[key];
    touchedKeys.add(key);

    if (isHLS) {
      const existing = ch.ids.find(id => id.streamUrl === uniqueKey);
      if (existing) {
        if (!existing.cid && existing.streamUrl) existing.protocol = 'hls';
        if (item.sourceId && !existing.sources.includes(item.sourceId)) existing.sources.push(item.sourceId);
        if (itemTags.length > 0) existing.tags = mergeUniqueStrings(existing.tags, itemTags);
        if (qualityTags.length > 0) existing.qualityTags = mergeUniqueStrings(existing.qualityTags, qualityTags);
        if (regionTags.length > 0) existing.regionTags = mergeUniqueStrings(existing.regionTags, regionTags);
        existing.lastSeenAt = nowIso;
      } else {
        ch.ids.push({
          cid: '',
          streamUrl: uniqueKey,
          protocol: 'hls',
          originalName: rawName,
          qualityTags,
          regionTags: regionTags.length > 0 ? regionTags : undefined,
          tags: itemTags,
          sources: item.sourceId ? [item.sourceId] : [],
          isPrimary: ch.ids.length === 0,
          isPinned: false,
          lastSeenAt: nowIso,
          failCount: 0,
          lastProbe: null,
        });
      }
    } else {
      const normCid = uniqueKey.toLowerCase();
      const existing = ch.ids.find(id => (id.cid || '').trim().toLowerCase() === normCid);
      if (existing) {
        if (item.sourceId && !existing.sources.includes(item.sourceId)) existing.sources.push(item.sourceId);
        if (item.streamKind === 'infohash') existing.streamKind = 'infohash';
        if (typeof item.availability === 'number') existing.availability = item.availability;
        if (typeof item.bitrateKbps === 'number') existing.bitrateKbps = item.bitrateKbps;
        if (itemTags.length > 0) existing.tags = mergeUniqueStrings(existing.tags, itemTags);
        if (qualityTags.length > 0) existing.qualityTags = mergeUniqueStrings(existing.qualityTags, qualityTags);
        if (regionTags.length > 0) existing.regionTags = mergeUniqueStrings(existing.regionTags, regionTags);
        existing.lastSeenAt = nowIso;
      } else {
        ch.ids.push({
          cid: normCid,
          streamUrl: null,
          protocol: 'acestream',
          streamKind: item.streamKind || 'content_id',
          availability: typeof item.availability === 'number' ? item.availability : undefined,
          bitrateKbps: typeof item.bitrateKbps === 'number' ? item.bitrateKbps : undefined,
          originalName: rawName,
          qualityTags,
          regionTags: regionTags.length > 0 ? regionTags : undefined,
          tags: itemTags,
          sources: item.sourceId ? [item.sourceId] : [],
          isPrimary: ch.ids.length === 0,
          isPinned: false,
          lastSeenAt: nowIso,
          failCount: 0,
          lastProbe: null,
        });
      }
    }
  }

  // Re-rank streams & re-curate every touched channel
  for (const key of touchedKeys) {
    if (!hasOwn(channels, key)) continue;
    const ch = channels[key];
    ch.ids = rankStreamIds(
      (Array.isArray(ch.ids) ? ch.ids : [])
        .filter(isValidStreamEntry)
        .map(id => (!id.cid && id.streamUrl ? { ...id, protocol: 'hls' } : id))
    );
    const { tier, curationScore } = curateChannel(ch);
    ch.tier = tier;
    ch.curationScore = curationScore;
  }

  crossPollinateLogos(channels);
}

/**
 * Auto-prune persistently dead streams that disappeared from every source that succeeded during sync-all.
 * Never prunes:
 * - Pinned streams (isPinned === true)
 * - Manually added streams ('paste', 'discover', 'demo')
 * - Streams whose sources did NOT succeed in this sync cycle
 * Returns { prunedStreams, prunedChannels }.
 */
export function pruneDeadStreams(channels, extracted, succeededSourceIds) {
  const okSources = new Set(succeededSourceIds || []);
  if (okSources.size === 0) return { prunedStreams: 0, prunedChannels: 0 };

  const seenCids = new Set();
  const seenUrls = new Set();
  for (const item of extracted || []) {
    if (typeof item.cid === 'string' && item.cid.trim()) seenCids.add(item.cid.trim().toLowerCase());
    if (typeof item.streamUrl === 'string' && item.streamUrl.trim()) seenUrls.add(item.streamUrl.trim());
  }

  const protectedOriginSources = new Set(['paste', 'discover', 'demo']);
  let prunedStreams = 0;
  let prunedChannels = 0;

  for (const [key, ch] of Object.entries(channels || {})) {
    if (!ch || !Array.isArray(ch.ids) || ch.ids.length === 0) continue;

    const kept = [];
    const totalIds = ch.ids.length;

    for (const sid of ch.ids) {
      if (sid.isPinned) {
        kept.push(sid);
        continue;
      }

      const sources = Array.isArray(sid.sources) ? sid.sources : [];
      const hasProtectedOrigin = sources.some(s => protectedOriginSources.has(s));
      const allSourcesSyncedOk = sources.length > 0 && sources.every(s => okSources.has(s));

      const isHLS = sid.protocol === 'hls' || (!sid.cid && Boolean(sid.streamUrl));
      const seenNow = isHLS ? seenUrls.has(sid.streamUrl) : seenCids.has((sid.cid || '').toLowerCase());
      const failCount = typeof sid.failCount === 'number' ? sid.failCount : 0;
      const isDead = sid.lastProbe?.rating === 'dead';

      // Prune only when missing from all its synced sources AND repeatedly dead
      const missingAndDead = !hasProtectedOrigin && allSourcesSyncedOk && !seenNow && isDead;
      const shouldPrune =
        (missingAndDead && failCount >= 2 && totalIds > 1) ||
        (missingAndDead && failCount >= 3);

      if (shouldPrune) {
        prunedStreams++;
      } else {
        kept.push(sid);
      }
    }

    if (kept.length === 0 && ch.favorite) {
      // Never leave a favorited channel with an empty ids array — retain its best remaining stream
      const fallback = rankStreamIds(ch.ids)[0] || ch.ids[0];
      if (fallback) {
        kept.push(fallback);
        prunedStreams = Math.max(0, prunedStreams - 1);
      }
    }

    if (kept.length === 0 && !ch.favorite) {
      delete channels[key];
      prunedChannels++;
    } else if (kept.length !== ch.ids.length) {
      ch.ids = rankStreamIds(kept);
      const { tier, curationScore } = curateChannel(ch);
      ch.tier = tier;
      ch.curationScore = curationScore;
    }
  }

  return { prunedStreams, prunedChannels };
}

const POLLUTED_KEY_RE = /like-gecko|safari-|shickat|elcano-top|ipfs-io|zeronet|http-|https-|new-era|new-loop|enlace-/i;

/**
 * Re-normalize and merge previously fragmented channels in an existing store (used in v3 migration).
 * - Preserves existing keys for clean singleton entries (never breaking manual keys or existing links).
 * - Merges fragmented equivalents (e.g. sky-sport-f1 + sky-sports-f1, bt-sport-1 + tnt-sports-1)
 *   and cleans spam-polluted keys into their canonical key.
 * - Preserves favorite, manualCategory, bannerUrl, logoUrl, isPinned, and probe telemetry.
 * Returns { channels, keyRemap } so schedule.linkedChannels can be updated if keys merged.
 */
export function reconcileAndMergeChannels(rawChannels) {
  const groups = new Map();

  for (const [oldKey, ch] of Object.entries(rawChannels || {})) {
    if (!oldKey || isReservedPrototypeKey(oldKey) || !ch || typeof ch !== 'object') continue;
    const { canonical: normChanName } = normalizeChannelName(ch.canonicalName || oldKey);
    const normKey = generateChannelKey(normChanName, oldKey);
    if (!groups.has(normKey)) groups.set(normKey, []);
    groups.get(normKey).push({ oldKey, ch, normChanName });
  }

  const merged = {};
  const keyRemap = {};

  for (const [normKey, entries] of groups.entries()) {
    const isCleanSingleton = entries.length === 1 && !POLLUTED_KEY_RE.test(entries[0].oldKey);
    const targetKey = isCleanSingleton ? entries[0].oldKey : normKey;
    const canonicalName = entries[0].normChanName || entries[0].ch.canonicalName || targetKey;

    const target = {
      canonicalName,
      category: entries[0].ch.category || 'international',
      favorite: false,
      manualCategory: null,
      logoUrl: undefined,
      bannerUrl: undefined,
      ids: [],
    };

    for (const { oldKey, ch } of entries) {
      if (oldKey !== targetKey) keyRemap[oldKey] = targetKey;
      target.favorite = Boolean(target.favorite || ch.favorite);
      if (!target.manualCategory && ch.manualCategory) target.manualCategory = ch.manualCategory;
      if (!target.bannerUrl && ch.bannerUrl) target.bannerUrl = ch.bannerUrl;
      if (!target.logoUrl && ch.logoUrl) target.logoUrl = ch.logoUrl;

      const rawIds = Array.isArray(ch.ids) ? ch.ids : [];
      for (const id of rawIds) {
        if (!isValidStreamEntry(id)) continue;
        const isHLS = id.protocol === 'hls' || (!id.cid && Boolean(id.streamUrl));
        const normFromOrig = normalizeChannelName(id.originalName || ch.canonicalName || '');
        const qualityTags = mergeUniqueStrings(id.qualityTags, normFromOrig.tags);
        const regionTags = mergeUniqueStrings(id.regionTags, normFromOrig.regions);

        const existing = isHLS
          ? target.ids.find(e => e.streamUrl && e.streamUrl === id.streamUrl)
          : target.ids.find(e => e.cid && id.cid && e.cid.toLowerCase() === id.cid.toLowerCase());

        if (existing) {
          if (!existing.cid && existing.streamUrl) existing.protocol = 'hls';
          existing.sources = mergeUniqueStrings(existing.sources, id.sources);
          existing.tags = mergeUniqueStrings(existing.tags, id.tags);
          existing.qualityTags = mergeUniqueStrings(existing.qualityTags, qualityTags);
          if (regionTags.length > 0) existing.regionTags = mergeUniqueStrings(existing.regionTags, regionTags);
          if (id.isPinned) existing.isPinned = true;
          if (id.streamKind === 'infohash') existing.streamKind = 'infohash';
          if (typeof id.availability === 'number' && (existing.availability == null || id.availability > existing.availability)) {
            existing.availability = id.availability;
          }
          if (id.lastProbe && (!existing.lastProbe || (id.lastProbe.testedAt || '') > (existing.lastProbe.testedAt || ''))) {
            existing.lastProbe = id.lastProbe;
          }
        } else {
          target.ids.push({
            ...id,
            cid: isHLS ? '' : String(id.cid || '').toLowerCase(),
            protocol: isHLS ? 'hls' : (id.protocol || 'acestream'),
            qualityTags,
            regionTags: regionTags.length > 0 ? regionTags : undefined,
            sources: Array.isArray(id.sources) ? [...id.sources] : [],
          });
        }
      }
    }

    target.ids = rankStreamIds(target.ids);
    const allTags = target.ids.flatMap(i => (Array.isArray(i.tags) ? i.tags : []));
    const category = target.manualCategory || categorizeChannel(target.canonicalName, allTags);
    const { tier, curationScore } = curateChannel({ ...target, category });
    merged[targetKey] = { ...target, category, tier, curationScore };
  }

  crossPollinateLogos(merged);
  return { channels: merged, keyRemap };
}

function normalizeNetworkKey(name) {
  return (name || '')
    .toLowerCase()
    .replace(/\b(hd|fhd|uhd|4k|2160p|hdr10\+?|hdr|dv|hevc|h265|sd|uk|us|es|de|fr|it|pt|tr|th|ar|be|nl|pl|ro|ru|english|thai|turk|xtra|premium|plus|live|tv|channel|backup|donor|50fps|60fps|1080p|720p)\b/gi, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function crossPollinateLogos(channels) {
  const logoByNorm = new Map();
  for (const ch of Object.values(channels)) {
    if (ch.logoUrl && /^https?:\/\//i.test(ch.logoUrl)) {
      const norm = normalizeNetworkKey(ch.canonicalName);
      if (norm && norm.length >= 3 && !logoByNorm.has(norm)) {
        logoByNorm.set(norm, ch.logoUrl);
      }
    }
  }
  for (const ch of Object.values(channels)) {
    if (!ch.logoUrl) {
      const norm = normalizeNetworkKey(ch.canonicalName);
      if (norm && logoByNorm.has(norm)) {
        ch.logoUrl = logoByNorm.get(norm);
      }
    }
  }
}
