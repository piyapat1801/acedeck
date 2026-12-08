/* ── AceDeck — Broadcast Control Room (shadcn/ui blocks: sidebar-07 + dashboard-01) ── */

import React, { Suspense, useReducer, useEffect, useCallback, useRef, useState, useMemo } from 'react';
import { AlertCircle, RotateCcw } from 'lucide-react';
import type {
  AppStore,
  CategoryKey,
  CurationFilterMode,
  DiscoverItem,
  EngineStatus,
  ScheduleEvent,
} from '@/types';
import { buildSmoothM3U, isHLSStream, isInfohashStream } from '@/utils/m3u';
import { getTodayICTDateString, isEventLive } from '@/utils/parser';
import { mergeDiscoverItem, mergePastedChannels } from '@/utils/channelImport';
import { computeSourceChannelCounts } from '@/utils/channelQuery';
import { fetchLocalSources, fetchStore } from '@/api/acedeckApi';
import type { LocalSourceSummary } from '@/api/acedeckApi';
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
import { WorkspaceHeader } from '@/components/layout/WorkspaceHeader';
import { ChannelFilterToolbar } from '@/components/layout/ChannelFilterToolbar';
import type { ChannelViewMode } from '@/components/layout/ChannelFilterToolbar';
import { ChannelGrid } from '@/components/layout/ChannelGrid';
import { ToastBanner } from '@/components/layout/ToastBanner';
import { SchedulePanel } from '@/components/SchedulePanel';
import { SourcesModal } from '@/components/SourcesModal';
import { SettingsDialog } from '@/components/SettingsDialog';
import { DiscoverDialog } from '@/components/DiscoverDialog';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import { isNativeAndroid } from '@/native/platform';
import { saveTextExport } from '@/native/saveFile';

const HlsPlayerDialog = React.lazy(() =>
  import('@/components/HlsPlayerDialog').then(m => ({ default: m.HlsPlayerDialog }))
);

function readStoredBool(key: string, fallback: boolean): boolean {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
  } catch {
    // Ignore storage errors in restricted browser contexts.
  }
  return fallback;
}

function readStoredViewMode(): ChannelViewMode {
  try {
    const raw = window.localStorage.getItem('acedeck:viewMode');
    if (raw === 'grid' || raw === 'list') return raw;
  } catch {
    // Ignore storage errors.
  }
  return 'grid';
}

const App: React.FC = () => {
  const [state, dispatch] = useReducer(storeReducer, defaultState);
  const {
    store,
    engine,
    activeCategory,
    activeSourceFilter,
    curationMode,
    searchQuery,
    filterSmooth,
    filterUltraHd,
    filterHideDead,
    sortBy,
  } = state;
  const searchRef = useRef<HTMLInputElement>(null);
  const scheduleNestedBackRef = useRef<(() => boolean) | null>(null);

  // Navigation, Layout Preferences & Dialog Shell States
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() =>
    readStoredBool('acedeck:sidebarCollapsed', false)
  );
  const [desktopScheduleOpen, setDesktopScheduleOpen] = useState(() =>
    readStoredBool('acedeck:desktopScheduleOpen', true)
  );
  const [viewMode, setViewMode] = useState<ChannelViewMode>(() => readStoredViewMode());
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [showDiscover, setShowDiscover] = useState(false);
  const [discoverSeedQuery, setDiscoverSeedQuery] = useState('');
  const [localSources, setLocalSources] = useState<LocalSourceSummary[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Persist lightweight UI layout preferences
  useEffect(() => {
    try {
      window.localStorage.setItem('acedeck:sidebarCollapsed', String(sidebarCollapsed));
    } catch {}
  }, [sidebarCollapsed]);

  useEffect(() => {
    try {
      window.localStorage.setItem('acedeck:desktopScheduleOpen', String(desktopScheduleOpen));
    } catch {}
  }, [desktopScheduleOpen]);

  useEffect(() => {
    try {
      window.localStorage.setItem('acedeck:viewMode', viewMode);
    } catch {}
  }, [viewMode]);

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
    hasPendingSave,
    handleSaveSettings,
    handleImportStore,
  } = useStorePersistence({ store, storeRef, dispatch, notify, pollEngineStatus });

  const {
    syncing,
    syncingSchedule,
    isBusy,
    findingBackupsKey,
    handleSyncAll,
    handleSyncOne,
    handleFindMoreBackups,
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
    testChannelBest,
    startBatchTest,
    cancelBatch,
  } = useProbeQueue({ storeRef, engineRef, dispatch, notify });

  const {
    hlsTarget,
    lastPlayedKey,
    closeHlsPlayer,
    onPlaybackHealthy,
    playChannel,
    switchToNextBackup,
    selectChannelBackup,
    handleHlsFatalError,
    handlePlayDiscoverItem,
    handlePlayHls,
    handleDownloadHlsM3U,
  } = usePlayback({ storeRef, engineRef, dispatch, notify });

  // Load external local config source list (for dynamic Sidebar categories) on boot & after sync.
  // Also reconciles channels if the server's background auto-sync updated store.json while this tab was open.
  const syncingRef = useRef(syncing);
  syncingRef.current = syncing;
  const activeSourceFilterRef = useRef<string | null>(activeSourceFilter);
  activeSourceFilterRef.current = activeSourceFilter;
  const lastSeenLocalSyncAtRef = useRef<string | null>(null);
  const localSourcesInitializedRef = useRef(false);
  const localPullInFlightRef = useRef(false);
  const localListSeqRef = useRef(0);
  const localPullSeqRef = useRef(0);

  const refreshLocalSources = useCallback((opts?: { pullIfServerUpdated?: boolean; markSeen?: boolean }) => {
    const wantsPull = Boolean(opts?.pullIfServerUpdated);
    const markSeen = Boolean(opts?.markSeen);
    if (wantsPull && localPullInFlightRef.current) return;
    if (wantsPull) localPullInFlightRef.current = true;
    const listSeq = ++localListSeqRef.current;
    const pullSeq = wantsPull || markSeen ? ++localPullSeqRef.current : localPullSeqRef.current;

    void (async () => {
      try {
        const res = await fetchLocalSources();
        if (res.ok === false || !Array.isArray(res?.sources)) return;
        if (listSeq === localListSeqRef.current) {
          setLocalSources(res.sources);

          const curFilter = activeSourceFilterRef.current;
          if (curFilter && !res.sources.some(s => s.enabled && s.id === curFilter)) {
            dispatch({ type: 'SET_SOURCE_FILTER', sourceId: null });
          }
        }

        const prevSyncAt = lastSeenLocalSyncAtRef.current;
        const serverSyncAt = res.lastSyncAt || null;
        const initialized = localSourcesInitializedRef.current;
        localSourcesInitializedRef.current = true;

        if (!initialized || markSeen) {
          if (pullSeq === localPullSeqRef.current) {
            lastSeenLocalSyncAtRef.current = serverSyncAt;
          }
          return;
        }

        if (!wantsPull || !serverSyncAt || serverSyncAt === prevSyncAt) {
          return;
        }

        if (hasPendingSave() || syncingRef.current) {
          // Keep prevSyncAt unchanged so the next idle tick retries pulling this server update
          return;
        }

        const fresh = await fetchStore();
        if (pullSeq !== localPullSeqRef.current) return;
        if (fresh?.channels && !hasPendingSave() && !syncingRef.current) {
          skipNextSave();
          dispatch({ type: 'SET_CHANNELS', channels: fresh.channels });
          if (Array.isArray(fresh.schedule)) {
            dispatch({
              type: 'SET_SCHEDULE',
              schedule: fresh.schedule,
              lastScheduleSyncAt: fresh.lastScheduleSyncAt ?? undefined,
            });
          }
          lastSeenLocalSyncAtRef.current = serverSyncAt;
        }
      } catch {
        // Non-fatal background refresh error — retry on next tick
      } finally {
        if (wantsPull) localPullInFlightRef.current = false;
      }
    })();
  }, [hasPendingSave, skipNextSave]);

  useEffect(() => {
    refreshLocalSources();
  }, [refreshLocalSources]);

  const handleSyncAllWithLocal = useCallback(async () => {
    const synced = await handleSyncAll();
    if (synced) {
      refreshLocalSources({ markSeen: true });
    }
  }, [handleSyncAll, refreshLocalSources]);

  // Non-blocking Auto-Sync on startup + periodic background refresh while app stays open
  const lastAutoSyncAttemptRef = useRef(0);

  const maybeAutoSyncSources = useCallback(() => {
    if (syncingRef.current) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;

    // Pick up any background local-config sync finished by the Node server
    refreshLocalSources({ pullIfServerUpdated: true });

    const intervalHours = storeRef.current.settings.autoSyncIntervalHours ?? 3;
    if (intervalHours <= 0) return;

    const enabledSources = storeRef.current.sources.filter(s => s.enabled);
    if (enabledSources.length === 0) return;

    const syncTimestamps = enabledSources
      .map(s => (s.lastSyncAt ? Date.parse(s.lastSyncAt) : NaN))
      .filter(ts => Number.isFinite(ts));

    // Only auto-sync if the store has been synced at least once before and is now older than intervalHours
    if (syncTimestamps.length === 0) return;
    const now = Date.now();
    const intervalMs = intervalHours * 3_600_000;
    const newestSyncMs = Math.max(...syncTimestamps);
    if (now - lastAutoSyncAttemptRef.current < Math.min(intervalMs, 5 * 60_000)) return;
    if (now - newestSyncMs >= intervalMs) {
      lastAutoSyncAttemptRef.current = now;
      void handleSyncAllWithLocal();
    }
  }, [handleSyncAllWithLocal, refreshLocalSources]);

  useEffect(() => {
    if (isLoadingStore || loadError) return;
    maybeAutoSyncSources();

    const timerId = setInterval(maybeAutoSyncSources, 60_000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        maybeAutoSyncSources();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(timerId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [isLoadingStore, loadError, maybeAutoSyncSources]);

  // Non-blocking Schedule Auto-Sync on startup & adaptive live refresh (2.5m when live/imminent, 15m idle)
  const scheduleStartupSyncRef = useRef(false);
  const lastScheduleAutoAttemptRef = useRef(0);

  const shouldRefreshScheduleNow = useCallback((now: number, minIntervalMs: number) => {
    const cur = storeRef.current;
    const hasAutoHistory =
      Boolean(cur.lastScheduleSyncAt) ||
      cur.schedule.some(ev => ev.origin === 'auto' || String(ev.id || '').startsWith('auto-'));
    if (!hasAutoHistory) return false;

    const lastSyncedMs = cur.lastScheduleSyncAt ? Date.parse(cur.lastScheduleSyncAt) : NaN;
    const lastAttemptMs = lastScheduleAutoAttemptRef.current;
    const newestMs = Math.max(Number.isFinite(lastSyncedMs) ? lastSyncedMs : 0, lastAttemptMs);
    return now - newestMs >= minIntervalMs;
  }, []);

  const hasActiveOrImminentMatch = useCallback((now: number) => {
    const imminentWindowMs = 20 * 60 * 1000;
    return storeRef.current.schedule.some(ev => {
      if (isEventLive(ev, now)) return true;
      if (ev.status === 'live') return true; // stale live snapshot needing fresh FT/score update
      if (ev.status === 'finished') return false;
      const startMs = Date.parse(ev.startTime);
      return Number.isFinite(startMs) && startMs >= now - 10 * 60 * 1000 && startMs <= now + imminentWindowMs;
    });
  }, []);

  useEffect(() => {
    if (isLoadingStore || loadError || scheduleStartupSyncRef.current) return;
    scheduleStartupSyncRef.current = true;

    const now = Date.now();
    const active = hasActiveOrImminentMatch(now);
    const startupThresholdMs = active ? 2 * 60 * 1000 : 5 * 60 * 1000;
    if (shouldRefreshScheduleNow(now, startupThresholdMs)) {
      lastScheduleAutoAttemptRef.current = now;
      void handleSyncSchedule({ silent: true });
    }
  }, [isLoadingStore, loadError, hasActiveOrImminentMatch, shouldRefreshScheduleNow, handleSyncSchedule]);

  useEffect(() => {
    if (isLoadingStore || loadError) return;

    const maybeRefresh = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const now = Date.now();
      const intervalMs = hasActiveOrImminentMatch(now) ? 150_000 : 900_000;
      if (shouldRefreshScheduleNow(now, intervalMs)) {
        lastScheduleAutoAttemptRef.current = now;
        void handleSyncSchedule({ silent: true });
      }
    };

    const timerId = setInterval(maybeRefresh, 60_000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        maybeRefresh();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(timerId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [isLoadingStore, loadError, hasActiveOrImminentMatch, shouldRefreshScheduleNow, handleSyncSchedule]);

  const localSourceCounts = useMemo(
    () =>
      computeSourceChannelCounts(
        store.channels,
        localSources.filter(s => s.enabled).map(s => s.id)
      ),
    [store.channels, localSources]
  );

  const activeSourceLabel = useMemo(() => {
    if (!activeSourceFilter) return null;
    return localSources.find(s => s.id === activeSourceFilter)?.name || activeSourceFilter;
  }, [activeSourceFilter, localSources]);

  const {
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
  } = useChannelFilter({
    channels: store.channels,
    activeCategory,
    activeSourceFilter,
    curationMode,
    searchQuery,
    filterSmooth,
    filterUltraHd,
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

  // Android native tablet polish: dark status bar + hardware/gesture Back button closes overlays cleanly
  const backStateRef = useRef({
    hlsOpen: false,
    showDiscover: false,
    showSources: false,
    showSettings: false,
    showSchedule: false,
    mobileNavOpen: false,
    hasSearch: false,
  });
  backStateRef.current = {
    hlsOpen: Boolean(hlsTarget),
    showDiscover,
    showSources: state.showSources,
    showSettings: state.showSettings,
    showSchedule: state.showSchedule,
    mobileNavOpen,
    hasSearch: Boolean(searchQuery),
  };

  useEffect(() => {
    if (!isNativeAndroid()) return;
    let disposed = false;
    let removeBackListener: (() => Promise<void>) | null = null;

    void (async () => {
      try {
        const [{ App: CapApp }, { StatusBar, Style }] = await Promise.all([
          import('@capacitor/app'),
          import('@capacitor/status-bar'),
        ]);
        if (disposed) return;

        await StatusBar.setOverlaysWebView({ overlay: false }).catch(() => {});
        await StatusBar.setStyle({ style: Style.Dark }).catch(() => {});
        await StatusBar.setBackgroundColor({ color: '#09090b' }).catch(() => {});

        const handle = await CapApp.addListener('backButton', () => {
          const openMenu = document.querySelector('[data-radix-menu-content]');
          if (openMenu) {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            return;
          }
          const cur = backStateRef.current;
          if (cur.hlsOpen) {
            closeHlsPlayer();
          } else if (cur.showDiscover) {
            setShowDiscover(false);
          } else if (cur.showSources) {
            dispatch({ type: 'SHOW_SOURCES', show: false });
          } else if (cur.showSettings) {
            dispatch({ type: 'SHOW_SETTINGS', show: false });
          } else if (scheduleNestedBackRef.current?.()) {
            return;
          } else if (cur.showSchedule) {
            dispatch({ type: 'SHOW_SCHEDULE', show: false });
          } else if (cur.mobileNavOpen) {
            setMobileNavOpen(false);
          } else if (cur.hasSearch) {
            dispatch({ type: 'SET_SEARCH', query: '' });
          } else {
            void CapApp.minimizeApp();
          }
        });
        if (disposed) {
          await handle.remove();
        } else {
          removeBackListener = () => handle.remove();
        }
      } catch {
        // Ignore if Capacitor native plugins are unavailable
      }
    })();

    return () => {
      disposed = true;
      if (removeBackListener) {
        void removeBackListener();
      }
    };
  }, [closeHlsPlayer]);

  /* ── Import Raw Paste (Immutable + Normalized + Curated + Un-hide) ── */
  const handleImportPaste = useCallback(
    (items: { cid: string; label: string }[]) => {
      const channels = mergePastedChannels(storeRef.current.channels, items);
      dispatch({ type: 'SET_CHANNELS', channels, unhidePresent: true });
      dispatch({ type: 'SHOW_SOURCES', show: false });
      notify(`นำเข้า ${items.length} รายการเรียบร้อย`, 'info');
    },
    [notify]
  );

  /* ── Discover: Add Item to Library (Immutable + Prototype-Safe + Curated + Un-hide) ── */
  const handleAddDiscoverItem = useCallback(
    (item: DiscoverItem) => {
      const { channels, displayName } = mergeDiscoverItem(storeRef.current.channels, item);
      dispatch({ type: 'SET_CHANNELS', channels, unhidePresent: true });
      notify(`เพิ่มช่อง "${displayName}" เข้าคลังแล้ว`, 'info');
    },
    [notify]
  );

  /* ── Export M3U ── */
  const exportM3U = useCallback(async () => {
    const m3u = buildSmoothM3U(store.channels, store.settings);
    const filename = `acedeck-smooth-${getTodayICTDateString()}.m3u`;
    const res = await saveTextExport(filename, m3u, 'audio/mpegurl');
    if (isNativeAndroid()) {
      notify(
        res.ok
          ? `ส่งออกไฟล์เพลย์ลิสต์ (${res.filename || 'acedeck-smooth.m3u'}) ลงโฟลเดอร์ Download แล้ว`
          : res.error || 'ไม่สามารถส่งออกไฟล์ได้',
        res.ok ? 'info' : 'error'
      );
    } else if (res.ok) {
      notify('ส่งออกไฟล์เพลย์ลิสต์ (.m3u) แล้ว', 'info');
    } else {
      notify(res.error || 'ไม่สามารถส่งออกไฟล์ได้', 'error');
    }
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
        escalateBackups: true,
      });
    }
    if (items.length === 0) {
      notify('ไม่พบสตรีมที่สามารถทดสอบได้ในมุมมองนี้', 'error');
      return;
    }
    startBatchTest(items);
  }, [sortedKeys, visibleCount, filteredChannels, engine.online, notify, startBatchTest]);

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

  const handleSetManualCategory = useCallback(
    (channelKey: string, category: CategoryKey | null) => {
      dispatch({ type: 'SET_MANUAL_CATEGORY', channelKey, category });
      notify('อัปเดตหมวดหมู่ช่องแล้ว', 'info');
    },
    [notify]
  );

  const handleHideChannel = useCallback(
    (channelKey: string) => {
      const name = Object.prototype.hasOwnProperty.call(storeRef.current.channels, channelKey)
        ? storeRef.current.channels[channelKey]?.canonicalName
        : '';
      dispatch({ type: 'HIDE_CHANNEL', channelKey });
      notify(
        name
          ? `ซ่อนช่อง "${name}" ถาวรแล้ว (กู้คืนได้ในหน้าตั้งค่า)`
          : 'ซ่อนช่องถาวรแล้ว (กู้คืนได้ในหน้าตั้งค่า)',
        'info'
      );
    },
    [notify]
  );

  const handleUnhideChannel = useCallback(
    (channelKey: string) => {
      dispatch({ type: 'UNHIDE_CHANNEL', channelKey });
      notify('กู้คืนรายชื่อช่องแล้ว กดซิงค์เพื่อดึงช่องกลับมา', 'info');
    },
    [notify]
  );

  const handleUnhideAllChannels = useCallback(() => {
    dispatch({ type: 'UNHIDE_ALL_CHANNELS' });
    notify('กู้คืนช่องที่ซ่อนทั้งหมดแล้ว กดซิงค์เพื่อดึงช่องกลับมา', 'info');
  }, [notify]);

  const handleAddEvent = useCallback(
    (event: ScheduleEvent) => {
      dispatch({ type: 'ADD_EVENT', event });
      notify('เพิ่มรายการแข่งขันแล้ว', 'info');
    },
    [notify]
  );

  const handleUpdateEvent = useCallback(
    (event: ScheduleEvent) => {
      dispatch({ type: 'UPDATE_EVENT', event });
      notify('บันทึกรายการแข่งขันแล้ว', 'info');
    },
    [notify]
  );

  const handleRemoveEvent = useCallback(
    (id: string) => {
      dispatch({ type: 'REMOVE_EVENT', id });
      notify('ลบรายการแข่งขันแล้ว', 'info');
    },
    [notify]
  );

  const handleBulkAddEvents = useCallback(
    (events: ScheduleEvent[]) => {
      dispatch({ type: 'BULK_EVENTS', events });
      notify(`นำเข้า ${events.length} รายการแข่งขันแล้ว`, 'info');
    },
    [notify]
  );

  const handleCloseScheduleSheet = useCallback(() => {
    dispatch({ type: 'SHOW_SCHEDULE', show: false });
  }, []);

  const handleAddSource = useCallback(
    (source: AppStore['sources'][number]) => {
      dispatch({ type: 'ADD_SOURCE', source });
      notify(`เพิ่มแหล่งข้อมูล "${source.name}" แล้ว`, 'info');
    },
    [notify]
  );

  const handleRemoveSource = useCallback(
    (id: string) => {
      dispatch({ type: 'REMOVE_SOURCE', id });
      notify('ลบแหล่งข้อมูลแล้ว', 'info');
    },
    [notify]
  );

  const handleLoadDemo = useCallback(() => {
    dispatch({ type: 'LOAD_DEMO' });
    notify('โหลดข้อมูลตัวอย่างแล้ว', 'info');
  }, [notify]);

  const handleSelectCategory = useCallback((category: CategoryKey) => {
    dispatch({ type: 'SET_CATEGORY', category });
  }, []);

  const handleSelectSourceFilter = useCallback((sourceId: string | null) => {
    dispatch({ type: 'SET_SOURCE_FILTER', sourceId });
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

  const handleFocusSchedule = useCallback(() => {
    if (window.innerWidth < 1280) {
      dispatch({ type: 'SHOW_SCHEDULE', show: true });
    } else {
      setDesktopScheduleOpen(o => !o);
    }
  }, []);

  const handleManualSyncSchedule = useCallback(() => {
    void handleSyncSchedule();
  }, [handleSyncSchedule]);

  const { liveMatchesCount, liveEventByChannel } = useMemo(() => {
    let count = 0;
    const byChannel: Record<string, ScheduleEvent> = {};
    for (const ev of store.schedule) {
      if (!isEventLive(ev, nowMs)) continue;
      count++;
      // Only attach red LIVE banners to ChannelCards for confirmed or user-linked channels,
      // never for unconfirmed league-fallback guesses.
      const isManualEvent =
        ev.manualLinks === true ||
        ev.channelMatchQuality === 'manual' ||
        ev.origin === 'manual' ||
        ev.source === 'manual' ||
        ev.source === 'paste';
      const bannerKeys = isManualEvent
        ? ev.linkedChannels || []
        : Array.isArray(ev.confirmedChannels)
          ? ev.confirmedChannels
          : [];
      for (const chKey of bannerKeys) {
        if (chKey && !Object.prototype.hasOwnProperty.call(byChannel, chKey)) {
          byChannel[chKey] = ev;
        }
      }
    }
    return { liveMatchesCount: count, liveEventByChannel: byChannel };
  }, [store.schedule, nowMs]);

  const hiddenChannelsCount = useMemo(
    () => Object.keys(store.hiddenChannels || {}).length,
    [store.hiddenChannels]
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
          activeSourceFilter={activeSourceFilter}
          categoryCounts={categoryCounts}
          localSources={localSources}
          localSourceCounts={localSourceCounts}
          sourcesCount={store.sources.length}
          hiddenCount={hiddenChannelsCount}
          engine={engine}
          settings={store.settings}
          onToggleCollapse={() => setSidebarCollapsed(c => !c)}
          onSelectCategory={handleSelectCategory}
          onSelectSourceFilter={handleSelectSourceFilter}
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
            activeSourceFilter={activeSourceFilter}
            categoryCounts={categoryCounts}
            localSources={localSources}
            localSourceCounts={localSourceCounts}
            sourcesCount={store.sources.length}
            hiddenCount={hiddenChannelsCount}
            engine={engine}
            settings={store.settings}
            onSelectCategory={handleSelectCategory}
            onSelectSourceFilter={handleSelectSourceFilter}
            onOpenDiscover={handleOpenDiscover}
            onOpenSources={handleOpenSources}
            onOpenSettings={handleOpenSettings}
            onSelectClose={() => setMobileNavOpen(false)}
          />
        </SheetContent>
      </Sheet>

      {/* ── Center Workspace + Collapsible Desktop Schedule Panel ── */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <TopHeader
          searchRef={searchRef}
          searchQuery={searchQuery}
          onSearchChange={query => dispatch({ type: 'SET_SEARCH', query })}
          onOpenMobileNav={() => setMobileNavOpen(true)}
          onOpenDiscover={handleOpenDiscover}
          isTesting={isTesting}
          onCancelBatch={cancelBatch}
          onTestVisible={testVisible}
          engineOnline={engine.online}
          hasVisibleHLS={hasVisibleHLS}
          sortedCount={sortedKeys.length}
          liveMatchesCount={liveMatchesCount}
          desktopScheduleOpen={desktopScheduleOpen}
          onToggleDesktopSchedule={() => setDesktopScheduleOpen(o => !o)}
          onToggleSchedule={() => dispatch({ type: 'SHOW_SCHEDULE', show: !state.showSchedule })}
          totalChannels={totalChannels}
          syncing={syncing}
          onSyncAll={handleSyncAllWithLocal}
        />

        {/* ── Main Body + Optional Desktop Right Schedule ── */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            <WorkspaceHeader
              activeCategory={activeCategory}
              activeSourceLabel={activeSourceLabel}
              smoothChannelsCount={smoothChannelsCount}
              ultraHdChannelsCount={ultraHdChannelsCount}
              liveMatchesCount={liveMatchesCount}
              filterSmooth={filterSmooth}
              filterUltraHd={filterUltraHd}
              engine={engine}
              visibleCount={visibleCount}
              sortedCount={sortedKeys.length}
              onToggleSmooth={() => dispatch({ type: 'TOGGLE_SMOOTH' })}
              onToggleUltraHd={() => dispatch({ type: 'TOGGLE_ULTRA_HD' })}
              onFocusSchedule={handleFocusSchedule}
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
                <span className="font-mono tabular-nums text-muted-foreground">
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
              viewMode={viewMode}
              onCurationModeChange={(mode: CurationFilterMode) => dispatch({ type: 'SET_CURATION_MODE', mode })}
              onToggleSmooth={() => dispatch({ type: 'TOGGLE_SMOOTH' })}
              onToggleHideDead={() => dispatch({ type: 'TOGGLE_HIDE_DEAD' })}
              onResetFilters={handleResetFilters}
              onSortChange={nextSort => dispatch({ type: 'SET_SORT', sortBy: nextSort })}
              onViewModeChange={setViewMode}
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
              findingBackupsKey={findingBackupsKey}
              viewMode={viewMode}
              wideGrid={!desktopScheduleOpen}
              liveEventByChannel={liveEventByChannel}
              lastPlayedKey={lastPlayedKey}
              onSyncAll={handleSyncAllWithLocal}
              onOpenSources={handleOpenSources}
              onLoadDemo={handleLoadDemo}
              onResetFilters={handleResetFilters}
              onOpenDiscoverWithQuery={handleOpenDiscoverWithQuery}
              onLoadMore={loadMore}
              onToggleFavorite={handleToggleFavorite}
              onTestId={testSingleId}
              onTestChannelBest={testChannelBest}
              onFindMoreBackups={handleFindMoreBackups}
              onSwitchNextBackup={switchToNextBackup}
              onPinPrimary={handlePinPrimary}
              onPromote={handlePromote}
              onUpdateBanner={handleUpdateBanner}
              onSetManualCategory={handleSetManualCategory}
              onHideChannel={handleHideChannel}
              onNotify={notify}
              onPlayHls={handlePlayHls}
              onPlayPrimary={playChannel}
              onPlayBackup={playChannel}
            />
          </div>

          {/* ── Desktop Right Schedule Panel (xl+, Collapsible) ── */}
          {desktopScheduleOpen && (
            <aside className="hidden w-80 shrink-0 flex-col border-l border-border bg-card xl:flex 2xl:w-96">
              <SchedulePanel
                schedule={store.schedule}
                channels={store.channels}
                engineOnline={engine.online}
                syncingSchedule={syncingSchedule}
                nowMs={nowMs}
                lastScheduleSyncAt={store.lastScheduleSyncAt}
                nestedBackCloseRef={scheduleNestedBackRef}
                onSyncSchedule={handleManualSyncSchedule}
                onAddEvent={handleAddEvent}
                onUpdateEvent={handleUpdateEvent}
                onRemoveEvent={handleRemoveEvent}
                onBulkAddEvents={handleBulkAddEvents}
                onPlayChannel={playChannel}
                onDiscoverQuery={handleOpenDiscoverWithQuery}
              />
            </aside>
          )}
        </div>
      </div>

      {/* ── Mobile / Tablet Schedule Sheet (< xl) — Single Unified Header ── */}
      <Sheet open={state.showSchedule} onOpenChange={open => dispatch({ type: 'SHOW_SCHEDULE', show: open })}>
        <SheetContent side="right" hideClose className="p-0">
          <SheetHeader className="sr-only">
            <SheetTitle>ตารางแข่ง</SheetTitle>
            <SheetDescription>รายการแข่งขันสดและกำลังจะมาถึง</SheetDescription>
          </SheetHeader>
          <SchedulePanel
            schedule={store.schedule}
            channels={store.channels}
            engineOnline={engine.online}
            syncingSchedule={syncingSchedule}
            nowMs={nowMs}
            lastScheduleSyncAt={store.lastScheduleSyncAt}
            showTimezoneInHeader
            nestedBackCloseRef={scheduleNestedBackRef}
            onCloseSheet={handleCloseScheduleSheet}
            onSyncSchedule={handleManualSyncSchedule}
            onAddEvent={handleAddEvent}
            onUpdateEvent={handleUpdateEvent}
            onRemoveEvent={handleRemoveEvent}
            onBulkAddEvents={handleBulkAddEvents}
            onPlayChannel={playChannel}
            onDiscoverQuery={handleOpenDiscoverWithQuery}
          />
        </SheetContent>
      </Sheet>

      {/* ── Sources Modal ── */}
      <SourcesModal
        open={state.showSources}
        sources={store.sources}
        store={store}
        syncing={syncing}
        isBusy={isBusy}
        onClose={() => dispatch({ type: 'SHOW_SOURCES', show: false })}
        onAddSource={handleAddSource}
        onRemoveSource={handleRemoveSource}
        onToggleSource={id => dispatch({ type: 'TOGGLE_SOURCE', id })}
        onSyncAll={handleSyncAllWithLocal}
        onSyncOne={handleSyncOne}
        onImportPaste={handleImportPaste}
        onImportStore={handleImportStore}
        onExportM3U={exportM3U}
        onRestorePresets={handleRestorePresets}
        onPurgeJunk={handlePurgeJunk}
        onNotify={notify}
      />

      {/* ── Settings Dialog ── */}
      <SettingsDialog
        open={state.showSettings}
        onOpenChange={open => dispatch({ type: 'SHOW_SETTINGS', show: open })}
        settings={store.settings}
        engine={engine}
        hiddenChannels={store.hiddenChannels}
        onUnhideChannel={handleUnhideChannel}
        onUnhideAllChannels={handleUnhideAllChannels}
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
            onSwitchNextBackup={switchToNextBackup}
            onSelectBackup={selectChannelBackup}
            onFatalError={handleHlsFatalError}
            onPlaybackHealthy={onPlaybackHealthy}
          />
        )}
      </Suspense>

      <ToastBanner toast={toast} onDismiss={dismissToast} />
    </div>
  );
};

export default App;
