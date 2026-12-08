/* ── Pure Channel Filtering, Sorting & KPI Selectors ── */

import type { CategoryKey, Channel, CurationFilterMode, StreamID } from '../types';
import { CATEGORIES } from '../types';
import { isUltraHdStream } from '../../shared/channel-rules.mjs';
import { getChannelCuration, getHealthPriority, TIER_ORDER } from './curator';
import { isHLSStream } from './m3u';

const NAME_COLLATOR = new Intl.Collator();

export interface ChannelFilterOptions {
  activeCategory: CategoryKey;
  sourceFilter?: string | null;
  curationMode: CurationFilterMode;
  searchQuery: string;
  filterSmooth: boolean;
  filterUltraHd?: boolean;
  filterHideDead: boolean;
}

export function hasChannelSource(ch: Channel, sourceId: string): boolean {
  return Array.isArray(ch.ids) && ch.ids.some(id => Array.isArray(id.sources) && id.sources.includes(sourceId));
}

export function hasChannelUltraHd(ch: Channel): boolean {
  return Array.isArray(ch.ids) && ch.ids.some(id => isUltraHdStream(id));
}

export function matchesCurationMode(ch: Channel, curationMode: CurationFilterMode): boolean {
  if (curationMode === 'all') return true;
  const { tier } = getChannelCuration(ch);
  if (curationMode === 'curated') return tier === 'S' || tier === 'A';
  return tier === 'S' || tier === 'A' || tier === 'B';
}

export function filterChannels(
  channels: Record<string, Channel>,
  opts: ChannelFilterOptions
): Record<string, Channel> {
  const {
    activeCategory,
    sourceFilter = null,
    curationMode,
    searchQuery,
    filterSmooth,
    filterUltraHd = false,
    filterHideDead,
  } = opts;
  const q = searchQuery.trim().toLowerCase();
  const entries = Object.entries(channels);

  return Object.fromEntries(
    entries.filter(([_, ch]) => {
      if (sourceFilter) {
        if (!hasChannelSource(ch, sourceFilter)) return false;
      } else {
        if (activeCategory !== 'favorites' && !matchesCurationMode(ch, curationMode)) return false;
        if (activeCategory === 'favorites' && !ch.favorite) return false;
        if (activeCategory !== 'all' && activeCategory !== 'favorites') {
          const effectiveCat = ch.manualCategory || ch.category;
          if (effectiveCat !== activeCategory) return false;
        }
      }
      if (q) {
        const match =
          ch.canonicalName.toLowerCase().includes(q) ||
          ch.ids.some(
            id =>
              (id.cid || '').toLowerCase().includes(q) ||
              (id.streamUrl || '').toLowerCase().includes(q) ||
              (id.originalName || '').toLowerCase().includes(q)
          );
        if (!match) return false;
      }
      const primary = ch.ids.find(id => id.isPrimary) || ch.ids[0];
      const rating = primary?.lastProbe?.rating;
      if (filterSmooth && rating !== 'smooth') return false;
      if (filterUltraHd && !hasChannelUltraHd(ch)) return false;
      if (filterHideDead && rating === 'dead') return false;
      return true;
    })
  );
}

export function sortChannelKeys(
  filteredChannels: Record<string, Channel>,
  sortBy: 'score' | 'name' | 'peers'
): string[] {
  const keys = Object.keys(filteredChannels);
  const primaryByKey = new Map<string, StreamID | undefined>();
  const curationByKey = new Map<string, ReturnType<typeof getChannelCuration>>();
  const healthByKey = new Map<string, number>();

  for (const key of keys) {
    const ch = filteredChannels[key];
    primaryByKey.set(key, ch.ids.find(id => id.isPrimary) || ch.ids[0]);
    if (sortBy === 'score') {
      curationByKey.set(key, getChannelCuration(ch));
      healthByKey.set(key, getHealthPriority(ch));
    }
  }

  return keys.sort((a, b) => {
    const chA = filteredChannels[a];
    const chB = filteredChannels[b];
    const primaryA = primaryByKey.get(a);
    const primaryB = primaryByKey.get(b);

    switch (sortBy) {
      case 'score': {
        const curA = curationByKey.get(a)!;
        const curB = curationByKey.get(b)!;
        const tierDiff = TIER_ORDER[curB.tier] - TIER_ORDER[curA.tier];
        if (tierDiff !== 0) return tierDiff;
        const healthDiff = (healthByKey.get(b) ?? 0) - (healthByKey.get(a) ?? 0);
        if (healthDiff !== 0) return healthDiff;
        if (curB.curationScore !== curA.curationScore) return curB.curationScore - curA.curationScore;
        const sA = primaryA?.lastProbe?.score ?? -1;
        const sB = primaryB?.lastProbe?.score ?? -1;
        if (sB !== sA) return sB - sA;
        return NAME_COLLATOR.compare(chA.canonicalName, chB.canonicalName);
      }
      case 'name':
        return NAME_COLLATOR.compare(chA.canonicalName, chB.canonicalName);
      case 'peers': {
        const pA = primaryA?.lastProbe?.peers ?? -1;
        const pB = primaryB?.lastProbe?.peers ?? -1;
        return pB - pA;
      }
      default:
        return 0;
    }
  });
}

export function computeCategoryCounts(
  channels: Record<string, Channel>,
  curationMode: CurationFilterMode
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const cat of CATEGORIES) counts[cat.key] = 0;

  for (const ch of Object.values(channels)) {
    if (ch.favorite) counts['favorites']++;
    if (!matchesCurationMode(ch, curationMode)) continue;
    counts['all']++;
    const effectiveCat = ch.manualCategory || ch.category;
    if (Object.prototype.hasOwnProperty.call(counts, effectiveCat)) counts[effectiveCat]++;
  }

  return counts;
}

export function computeSourceChannelCounts(
  channels: Record<string, Channel>,
  sourceIds: string[]
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const sid of sourceIds) counts[sid] = 0;
  if (sourceIds.length === 0) return counts;

  for (const ch of Object.values(channels)) {
    for (const sid of sourceIds) {
      if (hasChannelSource(ch, sid)) counts[sid]++;
    }
  }
  return counts;
}

export function countSmoothChannels(channels: Record<string, Channel>): number {
  let count = 0;
  for (const ch of Object.values(channels)) {
    const primary = ch.ids.find(id => id.isPrimary) || ch.ids[0];
    if (primary?.lastProbe?.rating === 'smooth') count++;
  }
  return count;
}

export function countUltraHdChannels(
  channels: Record<string, Channel>,
  curationMode: CurationFilterMode = 'curated'
): number {
  let count = 0;
  for (const ch of Object.values(channels)) {
    if (!matchesCurationMode(ch, curationMode)) continue;
    if (hasChannelUltraHd(ch)) count++;
  }
  return count;
}

export function hasVisibleHlsStream(
  filteredChannels: Record<string, Channel>,
  sortedKeys: string[],
  visibleCount: number
): boolean {
  return sortedKeys.slice(0, visibleCount).some(key => {
    const ch = filteredChannels[key];
    const primary = ch?.ids.find(id => id.isPrimary) || ch?.ids[0];
    return primary ? isHLSStream(primary) : false;
  });
}
