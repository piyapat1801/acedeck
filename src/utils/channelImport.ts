/* ── Pure Immutable Channel Import & Discover Merge Helpers ── */

import type { Channel, DiscoverItem } from '../types';
import {
  categorizeChannel,
  generateChannelKey,
  normalizeChannelName,
  rankStreamIds,
} from './categorizer';
import { curateChannel } from './curator';

const hasOwn = (obj: Record<string, Channel>, key: string) =>
  Object.prototype.hasOwnProperty.call(obj, key);

export function mergePastedChannels(
  existingChannels: Record<string, Channel>,
  items: { cid: string; label: string }[]
): Record<string, Channel> {
  const channels: Record<string, Channel> = { ...existingChannels };

  const nowIso = new Date().toISOString();

  for (const item of items) {
    const { canonical, tags, regions } = normalizeChannelName(item.label);
    const key = generateChannelKey(canonical, item.cid);
    const category = categorizeChannel(canonical);
    const existingCh = hasOwn(channels, key) ? channels[key] : undefined;
    const nextIds = existingCh ? [...existingCh.ids] : [];

    if (!nextIds.some(id => id.cid === item.cid)) {
      nextIds.push({
        cid: item.cid,
        streamUrl: null,
        protocol: 'acestream',
        streamKind: 'content_id',
        originalName: item.label,
        qualityTags: tags,
        regionTags: regions.length > 0 ? regions : undefined,
        sources: ['paste'],
        isPrimary: nextIds.length === 0,
        isPinned: false,
        lastSeenAt: nowIso,
        lastProbe: null,
      });
    }

    const rankedIds = rankStreamIds(nextIds);
    const nextCh: Channel = existingCh
      ? { ...existingCh, ids: rankedIds }
      : {
          canonicalName: canonical,
          category,
          favorite: false,
          manualCategory: null,
          ids: rankedIds,
        };

    const { tier, curationScore } = curateChannel(nextCh);
    nextCh.tier = tier;
    nextCh.curationScore = curationScore;
    channels[key] = nextCh;
  }

  return channels;
}

export function mergeDiscoverItem(
  existingChannels: Record<string, Channel>,
  item: DiscoverItem
): { channels: Record<string, Channel>; displayName: string } {
  const channels: Record<string, Channel> = { ...existingChannels };
  const rawLabel = item.originalName || item.name || item.canonicalName;
  const normalized = normalizeChannelName(rawLabel);
  const canonical = (item.canonicalName || normalized.canonical).trim() || rawLabel;
  const tags = item.qualityTags?.length ? item.qualityTags : normalized.tags;
  const regions = item.regionTags?.length ? item.regionTags : normalized.regions;
  const isHls = item.protocol === 'hls' || (!item.cid && Boolean(item.streamUrl));
  const key =
    item.channelKey ||
    generateChannelKey(canonical, isHls ? item.streamUrl || canonical : item.cid);
  const existingCh = hasOwn(channels, key) ? channels[key] : undefined;
  const nextIds = existingCh ? [...existingCh.ids] : [];
  const nowIso = new Date().toISOString();

  const alreadyExists = isHls
    ? nextIds.some(id => Boolean(id.streamUrl) && id.streamUrl === item.streamUrl)
    : nextIds.some(id => Boolean(id.cid) && id.cid === item.cid);

  if (!alreadyExists) {
    nextIds.push({
      cid: isHls ? '' : item.cid,
      streamUrl: isHls ? (item.streamUrl ?? null) : null,
      protocol: isHls ? 'hls' : 'acestream',
      streamKind: isHls ? undefined : item.streamKind || 'content_id',
      availability: typeof item.availability === 'number' ? item.availability : undefined,
      bitrateKbps: typeof item.bitrateKbps === 'number' ? item.bitrateKbps : undefined,
      originalName: rawLabel,
      qualityTags: tags,
      regionTags: regions.length > 0 ? regions : undefined,
      sources: ['discover'],
      isPrimary: nextIds.length === 0,
      isPinned: false,
      lastSeenAt: nowIso,
      lastProbe: null,
    });
  }

  const rankedIds = rankStreamIds(nextIds);
  const category =
    item.category && item.category !== 'all' && item.category !== 'favorites'
      ? item.category
      : categorizeChannel(canonical);

  const nextCh: Channel = existingCh
    ? { ...existingCh, logoUrl: existingCh.logoUrl || item.logoUrl, ids: rankedIds }
    : {
        canonicalName: canonical,
        category,
        favorite: false,
        manualCategory: null,
        logoUrl: item.logoUrl,
        ids: rankedIds,
      };

  const { tier, curationScore } = curateChannel(nextCh);
  nextCh.tier = tier;
  nextCh.curationScore = curationScore;
  channels[key] = nextCh;

  return {
    channels,
    displayName: item.canonicalName || canonical,
  };
}
