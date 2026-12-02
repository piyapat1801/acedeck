/* ── Channel Filtering, Sorting, KPI Counts & Pagination Hook ── */

import { useState, useEffect, useMemo, useCallback } from 'react';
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

  // Reset pagination when filters/tab/search change
  useEffect(() => {
    setVisibleCount(60);
  }, [activeCategory, curationMode, searchQuery, filterSmooth, filterHideDead, sortBy]);

  const loadMore = useCallback(() => {
    setVisibleCount(c => c + 60);
  }, []);

  const filteredChannels = useMemo(
    () =>
      filterChannels(channels, {
        activeCategory,
        curationMode,
        searchQuery,
        filterSmooth,
        filterHideDead,
      }),
    [channels, activeCategory, curationMode, searchQuery, filterSmooth, filterHideDead]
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

  const totalChannels = Object.keys(channels).length;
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
