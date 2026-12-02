// ── AceDeck Server — Channel Merge & Logo Cross-Pollination ──

import {
  normalizeChannelName,
  generateChannelKey,
  categorizeChannel,
  curateChannel,
} from '../shared/channel-rules.mjs';
import { hasOwn } from './validation.mjs';

export function mergeExtracted(channels, extracted, hiddenChannels = null) {
  for (const item of extracted) {
    const isHLS = item.protocol === 'hls' || (!item.cid && item.streamUrl);
    const uniqueKey = isHLS ? item.streamUrl : item.cid;
    if (!uniqueKey) continue;

    const rawName = item.name || uniqueKey;
    const { canonical, tags: qualityTags } = normalizeChannelName(rawName);
    const key = generateChannelKey(canonical, uniqueKey);
    if (hiddenChannels && hasOwn(hiddenChannels, key)) continue;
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

    if (isHLS) {
      const existing = channels[key].ids.find(id => id.streamUrl === item.streamUrl);
      if (existing) {
        if (!existing.sources.includes(item.sourceId)) existing.sources.push(item.sourceId);
        if (itemTags.length > 0) {
          const mergedTags = Array.isArray(existing.tags) ? [...existing.tags] : [];
          for (const t of itemTags) {
            if (!mergedTags.includes(t)) mergedTags.push(t);
          }
          existing.tags = mergedTags;
        }
      } else {
        channels[key].ids.push({
          cid: '',
          streamUrl: item.streamUrl,
          protocol: 'hls',
          originalName: rawName,
          qualityTags,
          tags: itemTags,
          sources: [item.sourceId],
          isPrimary: channels[key].ids.length === 0,
          isPinned: false,
          lastProbe: null,
        });
      }
    } else {
      const existing = channels[key].ids.find(id => id.cid === item.cid);
      if (existing) {
        if (!existing.sources.includes(item.sourceId)) existing.sources.push(item.sourceId);
        if (item.streamKind === 'infohash') existing.streamKind = 'infohash';
        if (typeof item.availability === 'number') existing.availability = item.availability;
        if (itemTags.length > 0) {
          const mergedTags = Array.isArray(existing.tags) ? [...existing.tags] : [];
          for (const t of itemTags) {
            if (!mergedTags.includes(t)) mergedTags.push(t);
          }
          existing.tags = mergedTags;
        }
      } else {
        channels[key].ids.push({
          cid: item.cid,
          streamUrl: null,
          protocol: 'acestream',
          streamKind: item.streamKind || 'content_id',
          availability: typeof item.availability === 'number' ? item.availability : undefined,
          originalName: rawName,
          qualityTags,
          tags: itemTags,
          sources: [item.sourceId],
          isPrimary: channels[key].ids.length === 0,
          isPinned: false,
          lastProbe: null,
        });
      }
    }

    const { tier, curationScore } = curateChannel(channels[key]);
    channels[key].tier = tier;
    channels[key].curationScore = curationScore;
  }

  crossPollinateLogos(channels);
}

function normalizeNetworkKey(name) {
  return (name || '')
    .toLowerCase()
    .replace(/\b(hd|fhd|uhd|4k|sd|uk|us|es|de|fr|it|pt|tr|th|ar|be|nl|pl|ro|ru|english|thai|turk|xtra|premium|plus|live|tv|channel|backup|donor|50fps|60fps|1080p|720p)\b/gi, ' ')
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
