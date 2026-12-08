/* ── Channel Filtering, Sorting, KPI Counts & Pagination Hook ── */

import { useState, useEffect, useMemo, useCallback, useDeferredValue } from 'react';
import type { CategoryKey, Channel, CurationFilterMode } from '@/types';
import {
  computeCategoryCounts,
  countSmoothChannels,
  countUltraHdChannels,
  filterChannels,
  hasVisibleHlsStream,
  sortChannelKeys,
} from '@/utils/channelQuery';

interface UseChannelFilterParams {
  channels: Record<string, Channel>;
  activeCategory: CategoryKey;
  activeSourceFilter?: string | null;
  curationMode: CurationFilterMode;
  searchQuery: string;
  filterSmooth: boolean;
  filterUltraHd: boolean;
  filterHideDead: boolean;
  sortBy: 'score' | 'name' | 'peers';
}

export function useChannelFilter({
  channels,
  activeCategory,
  activeSourceFilter = null,
  curationMode,
  searchQuery,
  filterSmooth,
  filterUltraHd,
  filterHideDead,
  sortBy,
}: UseChannelFilterParams) {
  const [visibleCount, setVisibleCount] = useState(60);
  const deferredSearchQuery = useDeferredValue(searchQuery);

  // Reset pagination when filters/tab/search change
  useEffect(() => {
    setVisibleCount(60);
  }, [activeCategory, activeSourceFilter, curationMode, deferredSearchQuery, filterSmooth, filterUltraHd, filterHideDead, sortBy]);

  const loadMore = useCallback(() => {
    setVisibleCount(c => c + 60);
  }, []);

  const filteredChannels = useMemo(
    () =>
      filterChannels(channels, {
        activeCategory,
        sourceFilter: activeSourceFilter,
        curationMode,
        searchQuery: deferredSearchQuery,
        filterSmooth,
        filterUltraHd,
        filterHideDead,
      }),
    [channels, activeCategory, activeSourceFilter, curationMode, deferredSearchQuery, filterSmooth, filterUltraHd, filterHideDead]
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
  const ultraHdChannelsCount = useMemo(
    () => countUltraHdChannels(channels, curationMode),
    [channels, curationMode]
  );

  const totalChannels = useMemo(() => Object.keys(channels).length, [channels]);
  const hasActiveFilters =
    activeCategory !== 'all' ||
    Boolean(activeSourceFilter) ||
    curationMode !== 'curated' ||
    Boolean(searchQuery) ||
    filterSmooth ||
    filterUltraHd ||
    filterHideDead;

  return {
    visibleCount,
    loadMore,
    filteredChannels,
    sortedKeys,
    hasVisibleHLS,
    categoryCounts,
    smoothChannelsCount,
    ultraHdChannelsCount,
    totalChannels,
    hasActiveFilters,
  };
}
