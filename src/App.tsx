/* ── AceDeck — Broadcast Control Room (shadcn/ui blocks: sidebar-07 + dashboard-01) ── */

import React, { Suspense, useReducer, useEffect, useCallback, useRef, useState, useMemo } from 'react';
import { X, AlertCircle, RotateCcw } from 'lucide-react';
import type { AppStore, CategoryKey, CurationFilterMode, DiscoverItem, EngineStatus } from '@/types';
import { buildSmoothM3U, downloadM3U, isHLSStream, isInfohashStream } from '@/utils/m3u';
import { isEventLive } from '@/utils/parser';
import { mergeDiscoverItem, mergePastedChannels } from '@/utils/channelImport';
import { storeReducer, defaultState } from '@/state/storeReducer';
import { useToast } from '@/hooks/useToast';
import { useEngineStatus } from '@/hooks/useEngineStatus';
import { useStorePersistence } from '@/hooks/useStorePersistence';
import { useSyncActions } from '@/hooks/useSyncActions';
import { useProbeQueue } from '@/hooks/useProbeQueue';
import type { QueueItem } from '@/hooks/useProbeQueue';
import { usePlayback } from '@/hooks/usePlayback';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { useChannelFilter } from '@/hooks/useChannelFilter';
import { SidebarNav } from '@/components/layout/SidebarNav';
import { TopHeader } from '@/components/layout/TopHeader';
import { KpiStrip } from '@/components/layout/KpiStrip';
import { ChannelFilterToolbar } from '@/components/layout/ChannelFilterToolbar';
import { ChannelGrid } from '@/components/layout/ChannelGrid';
import { ToastBanner } from '@/components/layout/ToastBanner';
import { SchedulePanel } from '@/components/SchedulePanel';
import { SourcesModal } from '@/components/SourcesModal';
import { SettingsDialog } from '@/components/SettingsDialog';
import { DiscoverDialog } from '@/components/DiscoverDialog';
import { Button } from '@/components/ui/button';
import { Sheet, SheetClose, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';

const HlsPlayerDialog = React.lazy(() =>
  import('@/components/HlsPlayerDialog').then(m => ({ default: m.HlsPlayerDialog }))
);

const App: React.FC = () => {
  const [state, dispatch] = useReducer(storeReducer, defaultState);
  const { store, engine, activeCategory, curationMode, searchQuery, filterSmooth, filterHideDead, sortBy } = state;
  const searchRef = useRef<HTMLInputElement>(null);

  // Navigation & Dialog shell states
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [showDiscover, setShowDiscover] = useState(false);
  const [discoverSeedQuery, setDiscoverSeedQuery] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Latest-state refs for async hooks & callbacks
  const storeRef = useRef<AppStore>(store);
  storeRef.current = store;
  const engineRef = useRef<EngineStatus>(engine);
  engineRef.current = engine;

  // Periodic clock tick for liveMatchesCount parity with SchedulePanel
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 60000);
    return () => clearInterval(id);
  }, []);

  // Core domain hooks
  const { toast, notify, dismissToast } = useToast();
  const { pollEngineStatus } = useEngineStatus({ dispatch, storeRef, engineRef });
  const {
    isLoadingStore,
    loadError,
    fetchInitialStore,
    flushStoreNow,
    skipNextSave,
    handleSaveSettings,
  } = useStorePersistence({ store, storeRef, dispatch, notify, pollEngineStatus });

  const {
    syncing,
    syncingSchedule,
    handleSyncAll,
    handleSyncOne,
    handleSyncSchedule,
    handlePurgeJunk,
    handleRestorePresets,
  } = useSyncActions({ storeRef, dispatch, flushStoreNow, skipNextSave, notify });

  const {
    testQueue,
    testingIdx,
    testingCid,
    isTesting,
    testSingleId,
    startBatchTest,
    cancelBatch,
  } = useProbeQueue({ storeRef, dispatch, notify });

  const {
    hlsTarget,
    closeHlsPlayer,
    playChannel,
    handlePlayDiscoverItem,
    handlePlayHls,
    handleDownloadHlsM3U,
  } = usePlayback({ storeRef, engineRef, dispatch, notify });

  const {
    visibleCount,
    loadMore,
    filteredChannels,
    sortedKeys,
    hasVisibleHLS,
    categoryCounts,
    smoothChannelsCount,
    totalChannels,
    hasActiveFilters,
  } = useChannelFilter({
    channels: store.channels,
    activeCategory,
    curationMode,
    searchQuery,
    filterSmooth,
    filterHideDead,
    sortBy,
  });

  const handleClearSearch = useCallback(() => {
    dispatch({ type: 'SET_SEARCH', query: '' });
  }, []);

  const anyOverlayOpen =
    state.showSources ||
    state.showSettings ||
    state.showSchedule ||
    showDiscover ||
    Boolean(hlsTarget) ||
    mobileNavOpen;

  useKeyboardShortcuts({ searchRef, anyOverlayOpen, onClearSearch: handleClearSearch });

  /* ── Import Raw Paste (Immutable + Normalized + Curated) ── */
  const handleImportPaste = useCallback(
    (items: { cid: string; label: string }[]) => {
      const channels = mergePastedChannels(storeRef.current.channels, items);
      dispatch({ type: 'SET_CHANNELS', channels });
      dispatch({ type: 'SHOW_SOURCES', show: false });
      notify(`นำเข้า ${items.length} รายการเรียบร้อย`, 'info');
    },
    [notify]
  );

  /* ── Discover: Add Item to Library (Immutable + Prototype-Safe + Curated) ── */
  const handleAddDiscoverItem = useCallback(
    (item: DiscoverItem) => {
      const { channels, displayName } = mergeDiscoverItem(storeRef.current.channels, item);
      dispatch({ type: 'SET_CHANNELS', channels });
      notify(`เพิ่มช่อง "${displayName}" เข้าคลังแล้ว`, 'info');
    },
    [notify]
  );

  /* ── Export M3U ── */
  const exportM3U = useCallback(() => {
    const m3u = buildSmoothM3U(store.channels, store.settings);
    downloadM3U(m3u, `acedeck-smooth-${new Date().toISOString().slice(0, 10)}.m3u`);
    notify('ส่งออกไฟล์เพลย์ลิสต์ (.m3u) แล้ว', 'info');
  }, [store.channels, store.settings, notify]);

  /* ── Batch Test Visible Channels ── */
  const testVisible = useCallback(() => {
    const items: QueueItem[] = [];
    for (const key of sortedKeys.slice(0, visibleCount)) {
      const ch = filteredChannels[key];
      if (!ch) continue;
      const idx = ch.ids.findIndex(id => id.isPrimary);
      const targetIdx = idx !== -1 ? idx : 0;
      const sid = ch.ids[targetIdx];
      if (!sid) continue;
      const isHLS = isHLSStream(sid);
      if (!isHLS && !engine.online) continue;
      items.push({
        channelKey: key,
        cidIndex: targetIdx,
        cid: sid.cid,
        streamUrl: sid.streamUrl ?? undefined,
        protocol: sid.protocol,
        streamKind: isInfohashStream(sid) ? 'infohash' : 'content_id',
      });
    }
    startBatchTest(items);
  }, [sortedKeys, visibleCount, filteredChannels, engine.online, startBatchTest]);

  /* ── Memoized ChannelCard & Shell Callbacks ── */
  const handleToggleFavorite = useCallback((channelKey: string) => {
    dispatch({ type: 'TOGGLE_FAVORITE', channelKey });
  }, []);

  const handlePinPrimary = useCallback((channelKey: string, cidIndex: number) => {
    dispatch({ type: 'PIN_PRIMARY', channelKey, cidIndex });
  }, []);

  const handlePromote = useCallback((channelKey: string, cidIndex: number) => {
    dispatch({ type: 'PROMOTE', channelKey, cidIndex });
  }, []);

  const handleUpdateBanner = useCallback((channelKey: string, bannerUrl: string | undefined) => {
    dispatch({ type: 'UPDATE_CHANNEL_BANNER', channelKey, bannerUrl });
  }, []);

  const handleLoadDemo = useCallback(() => {
    dispatch({ type: 'LOAD_DEMO' });
    notify('โหลดข้อมูลตัวอย่างแล้ว', 'info');
  }, [notify]);

  const handleSelectCategory = useCallback((category: CategoryKey) => {
    dispatch({ type: 'SET_CATEGORY', category });
  }, []);

  const handleOpenDiscover = useCallback(() => {
    setDiscoverSeedQuery('');
    setShowDiscover(true);
  }, []);

  const handleOpenDiscoverWithQuery = useCallback((query: string) => {
    setDiscoverSeedQuery(query);
    setShowDiscover(true);
  }, []);

  const handleOpenSources = useCallback(() => {
    dispatch({ type: 'SHOW_SOURCES', show: true });
  }, []);

  const handleOpenSettings = useCallback(() => {
    dispatch({ type: 'SHOW_SETTINGS', show: true });
  }, []);

  const handleResetFilters = useCallback(() => {
    dispatch({ type: 'RESET_FILTERS' });
  }, []);

  const liveMatchesCount = useMemo(
    () => store.schedule.filter(ev => isEventLive(ev, nowMs)).length,
    [store.schedule, nowMs]
  );

  return (
    <div className="flex h-screen overflow-hidden bg-background text-foreground">
      {/* ── Desktop Collapsible Sidebar (sidebar-07) ── */}
      <aside
        className={cn(
          'hidden shrink-0 border-r border-border bg-card transition-[width] duration-150 lg:block',
          sidebarCollapsed ? 'w-14' : 'w-56'
        )}
      >
        <SidebarNav
          collapsed={sidebarCollapsed}
          activeCategory={activeCategory}
          categoryCounts={categoryCounts}
          sourcesCount={store.sources.length}
          engine={engine}
          settings={store.settings}
          onToggleCollapse={() => setSidebarCollapsed(c => !c)}
          onSelectCategory={handleSelectCategory}
          onOpenDiscover={handleOpenDiscover}
          onOpenSources={handleOpenSources}
          onOpenSettings={handleOpenSettings}
        />
      </aside>

      {/* ── Mobile Sidebar Sheet ── */}
      <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
        <SheetContent side="left" className="p-0">
          <SheetHeader className="sr-only">
            <SheetTitle>เมนูหลัก</SheetTitle>
            <SheetDescription>เลือกหมวดหมู่ช่องและเมนูระบบ</SheetDescription>
          </SheetHeader>
          <SidebarNav
            collapsed={false}
            activeCategory={activeCategory}
            categoryCounts={categoryCounts}
            sourcesCount={store.sources.length}
            engine={engine}
            settings={store.settings}
            onSelectCategory={handleSelectCategory}
            onOpenDiscover={handleOpenDiscover}
            onOpenSources={handleOpenSources}
            onOpenSettings={handleOpenSettings}
            onSelectClose={() => setMobileNavOpen(false)}
          />
        </SheetContent>
      </Sheet>

      {/* ── Center Workspace + Optional Right Schedule Panel ── */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <TopHeader
          searchRef={searchRef}
          searchQuery={searchQuery}
          onSearchChange={query => dispatch({ type: 'SET_SEARCH', query })}
          onOpenMobileNav={() => setMobileNavOpen(true)}
          isTesting={isTesting}
          onCancelBatch={cancelBatch}
          onTestVisible={testVisible}
          engineOnline={engine.online}
          hasVisibleHLS={hasVisibleHLS}
          sortedCount={sortedKeys.length}
          liveMatchesCount={liveMatchesCount}
          onToggleSchedule={() => dispatch({ type: 'SHOW_SCHEDULE', show: !state.showSchedule })}
          totalChannels={totalChannels}
          syncing={syncing}
          onSyncAll={handleSyncAll}
        />

        {/* ── Main Body + Desktop Right Schedule ── */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            <KpiStrip
              smoothChannelsCount={smoothChannelsCount}
              liveMatchesCount={liveMatchesCount}
              engine={engine}
              visibleCount={visibleCount}
              sortedCount={sortedKeys.length}
              onOpenSettings={handleOpenSettings}
            />

            {/* ── Inline Load Error Alert ── */}
            {loadError && (
              <div className="flex shrink-0 items-center justify-between gap-3 border-b border-red-500/25 bg-red-500/10 px-4 py-2.5 text-xs text-red-300">
                <div className="flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
                  <span>{loadError}</span>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={fetchInitialStore}
                  className="h-7 shrink-0 border-red-500/30 text-red-200 hover:bg-red-500/20"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  ลองใหม่
                </Button>
              </div>
            )}

            {/* ── Batch Test Progress Bar ── */}
            {isTesting && (
              <div className="flex shrink-0 items-center gap-3 border-b border-border bg-card/50 px-4 py-2 text-xs">
                <span className="font-mono text-muted-foreground">
                  กำลังทดสอบ {testingIdx + 1} / {testQueue.length}
                </span>
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-secondary">
                  <div
                    className="h-full bg-primary transition-all duration-200"
                    style={{ width: `${((testingIdx + 1) / testQueue.length) * 100}%` }}
                  />
                </div>
              </div>
            )}

            <ChannelFilterToolbar
              curationMode={curationMode}
              filterSmooth={filterSmooth}
              filterHideDead={filterHideDead}
              hasActiveFilters={hasActiveFilters}
              sortBy={sortBy}
              onCurationModeChange={(mode: CurationFilterMode) => dispatch({ type: 'SET_CURATION_MODE', mode })}
              onToggleSmooth={() => dispatch({ type: 'TOGGLE_SMOOTH' })}
              onToggleHideDead={() => dispatch({ type: 'TOGGLE_HIDE_DEAD' })}
              onResetFilters={handleResetFilters}
              onSortChange={nextSort => dispatch({ type: 'SET_SORT', sortBy: nextSort })}
            />

            <ChannelGrid
              isLoadingStore={isLoadingStore}
              totalChannels={totalChannels}
              sourcesCount={store.sources.length}
              syncing={syncing}
              searchQuery={searchQuery}
              sortedKeys={sortedKeys}
              visibleCount={visibleCount}
              filteredChannels={filteredChannels}
              settings={store.settings}
              engineOnline={engine.online}
              testingCid={testingCid}
              onSyncAll={handleSyncAll}
              onOpenSources={handleOpenSources}
              onLoadDemo={handleLoadDemo}
              onResetFilters={handleResetFilters}
              onOpenDiscoverWithQuery={handleOpenDiscoverWithQuery}
              onLoadMore={loadMore}
              onToggleFavorite={handleToggleFavorite}
              onTestId={testSingleId}
              onPinPrimary={handlePinPrimary}
              onPromote={handlePromote}
              onUpdateBanner={handleUpdateBanner}
              onNotify={notify}
              onPlayHls={handlePlayHls}
              onPlayPrimary={playChannel}
            />
          </div>

          {/* ── Desktop Right Schedule Panel (xl+) ── */}
          <aside className="hidden w-80 shrink-0 flex-col border-l border-border bg-card xl:flex 2xl:w-96">
            <SchedulePanel
              schedule={store.schedule}
              channels={store.channels}
              engineOnline={engine.online}
              syncingSchedule={syncingSchedule}
              onSyncSchedule={handleSyncSchedule}
              onAddEvent={ev => dispatch({ type: 'ADD_EVENT', event: ev })}
              onRemoveEvent={id => dispatch({ type: 'REMOVE_EVENT', id })}
              onBulkAddEvents={events => dispatch({ type: 'BULK_EVENTS', events })}
              onPlayChannel={playChannel}
            />
          </aside>
        </div>
      </div>

      {/* ── Mobile / Tablet Schedule Sheet (< xl) — Proper Flex Layout, Zero Dead Gap ── */}
      <Sheet open={state.showSchedule} onOpenChange={open => dispatch({ type: 'SHOW_SCHEDULE', show: open })}>
        <SheetContent side="right" hideClose className="p-0">
          <SheetHeader className="sr-only">
            <SheetTitle>ตารางแข่ง</SheetTitle>
            <SheetDescription>รายการแข่งขันสดและกำลังจะมาถึง</SheetDescription>
          </SheetHeader>
          <div className="flex h-full flex-col">
            <div className="flex h-10 shrink-0 items-center justify-between border-b border-border px-4">
              <span className="text-xs font-semibold text-foreground">ตารางแข่ง (ICT +7)</span>
              <SheetClose
                aria-label="ปิด"
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X className="h-4 w-4" />
              </SheetClose>
            </div>
            <div className="flex min-h-0 flex-1 flex-col">
              <SchedulePanel
                schedule={store.schedule}
                channels={store.channels}
                engineOnline={engine.online}
                syncingSchedule={syncingSchedule}
                onSyncSchedule={handleSyncSchedule}
                onAddEvent={ev => dispatch({ type: 'ADD_EVENT', event: ev })}
                onRemoveEvent={id => dispatch({ type: 'REMOVE_EVENT', id })}
                onBulkAddEvents={events => dispatch({ type: 'BULK_EVENTS', events })}
                onPlayChannel={playChannel}
              />
            </div>
          </div>
        </SheetContent>
      </Sheet>

      {/* ── Sources Modal ── */}
      <SourcesModal
        open={state.showSources}
        sources={store.sources}
        store={store}
        syncing={syncing}
        onClose={() => dispatch({ type: 'SHOW_SOURCES', show: false })}
        onAddSource={src => dispatch({ type: 'ADD_SOURCE', source: src })}
        onRemoveSource={id => dispatch({ type: 'REMOVE_SOURCE', id })}
        onToggleSource={id => dispatch({ type: 'TOGGLE_SOURCE', id })}
        onSyncAll={handleSyncAll}
        onSyncOne={handleSyncOne}
        onImportPaste={handleImportPaste}
        onImportStore={data => dispatch({ type: 'SET_STORE', store: data })}
        onExportM3U={exportM3U}
        onRestorePresets={handleRestorePresets}
        onPurgeJunk={handlePurgeJunk}
      />

      {/* ── Settings Dialog ── */}
      <SettingsDialog
        open={state.showSettings}
        onOpenChange={open => dispatch({ type: 'SHOW_SETTINGS', show: open })}
        settings={store.settings}
        engine={engine}
        onSave={handleSaveSettings}
        onLoadDemo={handleLoadDemo}
      />

      {/* ── Discover Live Channels Dialog ── */}
      <DiscoverDialog
        open={showDiscover}
        onOpenChange={setShowDiscover}
        initialQuery={discoverSeedQuery}
        engineOnline={engine.online}
        onAddItem={handleAddDiscoverItem}
        onPlayItem={handlePlayDiscoverItem}
      />

      {/* ── Lazy-Loaded Built-in HLS Player Dialog ── */}
      <Suspense fallback={null}>
        {hlsTarget && (
          <HlsPlayerDialog
            target={hlsTarget}
            onClose={closeHlsPlayer}
            onDownloadM3U={handleDownloadHlsM3U}
          />
        )}
      </Suspense>

      <ToastBanner toast={toast} onDismiss={dismissToast} />
    </div>
  );
};

export default App;
