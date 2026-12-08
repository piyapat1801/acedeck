/* ── Channel Filtering, Sorting, KPI Counts & Pagination Hook ── */

import { useState, useEffect, useMemo, useCallback, useDeferredValue } from 'react';
import type { CategoryKey, Channel, CurationFilterMode } from '@/types';
import {
  computeCategoryCounts,
  countSmoothChannels,
  filterChannels,
  hasVisibleHlsStream,
  sortChannelKeys,
} from '@/utils/channelQuery';

interface UseChannelFilterParams {
  channels: Record<string, Channel>;
  activeCategory: CategoryKey;
  curationMode: CurationFilterMode;
  searchQuery: string;
  filterSmooth: boolean;
  filterHideDead: boolean;
  sortBy: 'score' | 'name' | 'peers';
}

export function useChannelFilter({
  channels,
  activeCategory,
  curationMode,
  searchQuery,
  filterSmooth,
  filterHideDead,
  sortBy,
}: UseChannelFilterParams) {
  const [visibleCount, setVisibleCount] = useState(60);
  const deferredSearchQuery = useDeferredValue(searchQuery);

  // Reset pagination when filters/tab/search change
  useEffect(() => {
    setVisibleCount(60);
  }, [activeCategory, curationMode, deferredSearchQuery, filterSmooth, filterHideDead, sortBy]);

  const loadMore = useCallback(() => {
    setVisibleCount(c => c + 60);
  }, []);

  const filteredChannels = useMemo(
    () =>
      filterChannels(channels, {
        activeCategory,
        curationMode,
        searchQuery: deferredSearchQuery,
        filterSmooth,
        filterHideDead,
      }),
    [channels, activeCategory, curationMode, deferredSearchQuery, filterSmooth, filterHideDead]
  );

  const sortedKeys = useMemo(
    () => sortChannelKeys(filteredChannels, sortBy),
    [filteredChannels, sortBy]
  );

  const hasVisibleHLS = useMemo(
    () => hasVisibleHlsStream(filteredChannels, sortedKeys, visibleCount),
    [filteredChannels, sortedKeys, visibleCount]
  );

  const categoryCounts = useMemo(
    () => computeCategoryCounts(channels, curationMode),
    [channels, curationMode]
  );

  const smoothChannelsCount = useMemo(() => countSmoothChannels(channels), [channels]);

  const totalChannels = useMemo(() => Object.keys(channels).length, [channels]);
  const hasActiveFilters =
    activeCategory !== 'all' ||
    curationMode !== 'curated' ||
    Boolean(searchQuery) ||
    filterSmooth ||
    filterHideDead;

  return {
    visibleCount,
    loadMore,
    filteredChannels,
    sortedKeys,
    hasVisibleHLS,
    categoryCounts,
    smoothChannelsCount,
    totalChannels,
    hasActiveFilters,
  };
}
