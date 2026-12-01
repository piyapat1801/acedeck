/* ── AceDeck — Broadcast Control Room (shadcn/ui blocks: sidebar-07 + dashboard-01) ── */

import React, { useReducer, useEffect, useCallback, useRef, useState, useMemo } from 'react';
import {
  Radio,
  Search,
  RefreshCw,
  Activity,
  Square,
  Calendar,
  Settings as SettingsIcon,
  Database,
  LayoutGrid,
  Star,
  Trophy,
  Tv,
  Flag,
  Globe,
  PanelLeftClose,
  PanelLeftOpen,
  Menu,
  X,
  AlertCircle,
  RotateCcw,
} from 'lucide-react';
import type {
  AppStore,
  CategoryKey,
  Channel,
  CurationFilterMode,
  Source,
  SyncAllResponse,
  ProbeResult,
} from '@/types';
import { CATEGORIES } from '@/types';
import { categorizeChannel, generateChannelKey, normalizeChannelName } from '@/utils/categorizer';
import { curateChannel, getChannelCuration, TIER_ORDER, getHealthPriority } from '@/utils/curator';
import { buildSmoothM3U, buildSingleChannelM3U, downloadM3U, isHLSStream, isInfohashStream } from '@/utils/m3u';
import { isEventLive } from '@/utils/parser';
import { storeReducer, defaultState } from '@/state/storeReducer';
import { ChannelCard } from '@/components/ChannelCard';
import { SchedulePanel } from '@/components/SchedulePanel';
import { SourcesModal } from '@/components/SourcesModal';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import { Card } from '@/components/ui/card';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';

interface QueueItem {
  channelKey: string;
  cidIndex: number;
  cid: string;
  streamUrl?: string;
  protocol?: string;
  streamKind?: 'content_id' | 'infohash';
}

interface ToastState {
  id: number;
  message: string;
  tone: 'info' | 'error';
}

const CATEGORY_ICONS: Record<CategoryKey, React.FC<{ className?: string }>> = {
  all: LayoutGrid,
  favorites: Star,
  football: Trophy,
  bein: Tv,
  f1: Flag,
  thai: Radio,
  international: Globe,
};

const App: React.FC = () => {
  const [state, dispatch] = useReducer(storeReducer, defaultState);
  const { store, engine, activeCategory, curationMode, searchQuery, filterSmooth, filterHideDead, sortBy } = state;
  const searchRef = useRef<HTMLInputElement>(null);

  // Loading & feedback states
  const [isLoadingStore, setIsLoadingStore] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout>>();

  // Navigation shell states
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // Test queue & sync states
  const [testQueue, setTestQueue] = useState<QueueItem[]>([]);
  const [testingIdx, setTestingIdx] = useState(-1);
  const [testingCid, setTestingCid] = useState<string | null>(null);
  const cancelRef = useRef(false);
  const batchAbortRef = useRef<AbortController | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncingSchedule, setSyncingSchedule] = useState(false);
  const isHydrated = useRef(false);
  const skipNextSaveRef = useRef(false);
  const storeRef = useRef<AppStore>(store);
  storeRef.current = store;
  const [visibleCount, setVisibleCount] = useState(60);

  const notify = useCallback((message: string, tone: 'info' | 'error' = 'info') => {
    setToast({ id: Date.now(), message, tone });
    clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 4000);
  }, []);

  // Reset pagination when filters/tab/search change
  useEffect(() => {
    setVisibleCount(60);
  }, [activeCategory, curationMode, searchQuery, filterSmooth, filterHideDead, sortBy]);

  /* ── Load store on mount ── */
  const fetchInitialStore = useCallback(async () => {
    setIsLoadingStore(true);
    setLoadError(null);
    try {
      const r = await fetch('/api/store');
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const data = await r.json();
      skipNextSaveRef.current = true;
      dispatch({ type: 'SET_STORE', store: data });
      requestAnimationFrame(() => {
        isHydrated.current = true;
      });
    } catch {
      setLoadError('ไม่สามารถโหลดข้อมูลจากเซิร์ฟเวอร์ได้ กรุณาตรวจสอบว่าเซิร์ฟเวอร์ทำงานอยู่');
      isHydrated.current = true;
    } finally {
      setIsLoadingStore(false);
    }
  }, []);

  useEffect(() => {
    fetchInitialStore();
  }, [fetchInitialStore]);

  /* ── Persist store on change (skipping server-origin updates + flushing before sync) ── */
  const saveTimer = useRef<ReturnType<typeof setTimeout>>();

  const flushStoreNow = useCallback(async () => {
    if (!isHydrated.current) return;
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = undefined;
      try {
        await fetch('/api/store', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(storeRef.current),
        });
      } catch {
        notify('บันทึกข้อมูลลงเซิร์ฟเวอร์ไม่สำเร็จ', 'error');
      }
    }
  }, [notify]);

  useEffect(() => {
    if (!isHydrated.current) return;
    if (skipNextSaveRef.current) {
      skipNextSaveRef.current = false;
      return;
    }
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      saveTimer.current = undefined;
      fetch('/api/store', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(storeRef.current),
      }).catch(() => notify('บันทึกข้อมูลอัตโนมัติไม่สำเร็จ', 'error'));
    }, 1000);
  }, [store, notify]);

  useEffect(() => {
    return () => {
      clearTimeout(saveTimer.current);
      clearTimeout(toastTimerRef.current);
      batchAbortRef.current?.abort();
    };
  }, []);

  /* ── Engine status polling ── */
  useEffect(() => {
    const poll = () =>
      fetch('/api/engine/status')
        .then(r => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then(data => dispatch({ type: 'SET_ENGINE', engine: data }))
        .catch(() =>
          dispatch({
            type: 'SET_ENGINE',
            engine: { online: false, version: null, host: store.settings.engineHost, port: store.settings.enginePort },
          })
        );

    poll();
    const id = setInterval(poll, 15000);
    return () => clearInterval(id);
  }, [store.settings.engineHost, store.settings.enginePort]);

  /* ── Keyboard shortcuts ── */
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (
        e.key === '/' &&
        !e.ctrlKey &&
        !e.metaKey &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA'
      ) {
        e.preventDefault();
        searchRef.current?.focus();
      }
      if (e.key === 'Escape') {
        if (state.showSettings) {
          dispatch({ type: 'SHOW_SETTINGS', show: false });
          return;
        }
        if (state.showSources) {
          dispatch({ type: 'SHOW_SOURCES', show: false });
          return;
        }
        if (state.showSchedule) {
          dispatch({ type: 'SHOW_SCHEDULE', show: false });
          return;
        }
        if (document.activeElement === searchRef.current) {
          searchRef.current?.blur();
          dispatch({ type: 'SET_SEARCH', query: '' });
        }
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [state.showSettings, state.showSources, state.showSchedule]);

  /* ── Sync All ── */
  const handleSyncAll = useCallback(async () => {
    setSyncing(true);
    try {
      await flushStoreNow();
      const res = await fetch('/api/sources/sync-all', { method: 'POST' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data: SyncAllResponse = await res.json();
      skipNextSaveRef.current = true;
      dispatch({ type: 'SET_CHANNELS', channels: data.channels });
      if (Array.isArray(data.schedule)) dispatch({ type: 'SET_SCHEDULE', schedule: data.schedule });
      if (Array.isArray(data.sources)) {
        dispatch({ type: 'SET_SOURCES', sources: data.sources });
      } else {
        const storeRes = await fetch('/api/store').then(r => r.json());
        if (Array.isArray(storeRes.sources)) dispatch({ type: 'SET_SOURCES', sources: storeRes.sources });
      }
      const okCount = data.results.filter(r => r.status === 'ok').length;
      notify(`ซิงค์เสร็จสิ้น (${okCount}/${data.results.length} แหล่งข้อมูล)`, 'info');
    } catch {
      notify('ซิงค์แหล่งข้อมูลไม่สำเร็จ กรุณาลองใหม่', 'error');
    } finally {
      setSyncing(false);
    }
  }, [flushStoreNow, notify]);

  /* ── Sync Live Sports Schedule ── */
  const handleSyncSchedule = useCallback(async () => {
    setSyncingSchedule(true);
    try {
      await flushStoreNow();
      const res = await fetch('/api/schedule/sync', { method: 'POST' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (Array.isArray(data.events)) {
        skipNextSaveRef.current = true;
        dispatch({ type: 'SET_SCHEDULE', schedule: data.events });
        notify(`อัปเดตตารางแข่งแล้ว (${data.events.length} รายการ)`, 'info');
      }
    } catch {
      notify('ดึงตารางแข่งไม่สำเร็จ กรุณาลองใหม่', 'error');
    } finally {
      setSyncingSchedule(false);
    }
  }, [flushStoreNow, notify]);

  /* ── Purge Junk Channels from Store ── */
  const handlePurgeJunk = useCallback(async () => {
    try {
      await flushStoreNow();
      const res = await fetch('/api/store/curate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ purgeJunk: true }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      skipNextSaveRef.current = true;
      if (data.channels) dispatch({ type: 'SET_CHANNELS', channels: data.channels });
      if (Array.isArray(data.schedule)) dispatch({ type: 'SET_SCHEDULE', schedule: data.schedule });
      return {
        purged: data.stats?.purged ?? 0,
        remaining: Object.keys(data.channels || {}).length,
      };
    } catch {
      notify('ล้างช่องขยะไม่สำเร็จ', 'error');
      return null;
    }
  }, [flushStoreNow, notify]);

  /* ── Sync One ── */
  const handleSyncOne = useCallback(async (sourceId: string) => {
    try {
      await flushStoreNow();
      const res = await fetch(`/api/sources/sync/${sourceId}`, { method: 'POST' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      skipNextSaveRef.current = true;
      if (data.channels) dispatch({ type: 'SET_CHANNELS', channels: data.channels });
      if (Array.isArray(data.schedule)) dispatch({ type: 'SET_SCHEDULE', schedule: data.schedule });
      if (Array.isArray(data.sources)) {
        dispatch({ type: 'SET_SOURCES', sources: data.sources });
      }
      if (data.result?.status === 'ok') {
        notify(`ซิงค์สำเร็จ (พบ ${data.result.extractedCount} รายการ)`, 'info');
      } else {
        notify(`ซิงค์ไม่สำเร็จ: ${data.result?.error || data.result?.status || 'Error'}`, 'error');
      }
    } catch {
      notify('ซิงค์แหล่งข้อมูลไม่สำเร็จ', 'error');
    }
  }, [flushStoreNow, notify]);

  /* ── Helper: maybe auto-promote after a probe result ── */
  const maybeAutoPromote = useCallback((channelKey: string, cidIndex: number, telemetry: ProbeResult['telemetry']) => {
    const currentStore = storeRef.current;
    if (!currentStore.settings.autoPromote || telemetry.rating !== 'smooth') return;
    const ch = currentStore.channels[channelKey];
    if (!ch) return;
    const primary = ch.ids.find(id => id.isPrimary);
    if (primary && !primary.isPinned) {
      const primaryScore = primary.lastProbe?.score ?? -1;
      if (telemetry.score > primaryScore) {
        dispatch({ type: 'PROMOTE', channelKey, cidIndex });
      }
    }
  }, []);

  /* ── Test single ID (Ace Stream or HLS) ── */
  const testSingleId = useCallback(
    async (
      cidOrKey: string,
      opts?: {
        streamUrl?: string;
        protocol?: string;
        streamKind?: 'content_id' | 'infohash';
        channelKey?: string;
        cidIndex?: number;
      }
    ) => {
      setTestingCid(cidOrKey);
      const isHLS = opts?.protocol === 'hls' || (!cidOrKey && !!opts?.streamUrl);
      try {
        const payload =
          isHLS && opts?.streamUrl
            ? { streamUrl: opts.streamUrl, protocol: 'hls' }
            : { cid: cidOrKey, streamKind: opts?.streamKind || 'content_id' };

        const res = await fetch('/api/probe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data: ProbeResult = await res.json();
        if (!data?.telemetry) return;

        if (opts?.channelKey !== undefined && opts?.cidIndex !== undefined) {
          dispatch({
            type: 'UPDATE_PROBE',
            channelKey: opts.channelKey,
            cidIndex: opts.cidIndex,
            telemetry: data.telemetry,
          });
          maybeAutoPromote(opts.channelKey, opts.cidIndex, data.telemetry);
          return;
        }

        for (const [key, ch] of Object.entries(storeRef.current.channels)) {
          const idx = ch.ids.findIndex(id =>
            isHLS ? id.streamUrl === opts?.streamUrl : id.cid === cidOrKey
          );
          if (idx !== -1) {
            dispatch({ type: 'UPDATE_PROBE', channelKey: key, cidIndex: idx, telemetry: data.telemetry });
            maybeAutoPromote(key, idx, data.telemetry);
            break;
          }
        }
      } catch {
        notify('ทดสอบสตรีมไม่สำเร็จ', 'error');
      } finally {
        setTestingCid(null);
      }
    },
    [maybeAutoPromote, notify]
  );

  /* ── Batch Test Queue ── */
  const startBatchTest = useCallback((items: QueueItem[]) => {
    if (items.length === 0) return;
    cancelRef.current = false;
    setTestQueue(items);
    setTestingIdx(0);
  }, []);

  useEffect(() => {
    if (testingIdx < 0 || testingIdx >= testQueue.length) {
      if (testingIdx >= testQueue.length && testQueue.length > 0) {
        setTestQueue([]);
        setTestingIdx(-1);
      }
      return;
    }

    if (cancelRef.current) {
      setTestQueue([]);
      setTestingIdx(-1);
      setTestingCid(null);
      return;
    }

    const item = testQueue[testingIdx];
    const isHLS = item.protocol === 'hls' || (!item.cid && !!item.streamUrl);
    setTestingCid(isHLS ? (item.streamUrl || item.cid) : item.cid);

    const payload =
      isHLS && item.streamUrl
        ? { streamUrl: item.streamUrl, protocol: 'hls' }
        : { cid: item.cid, streamKind: item.streamKind || 'content_id' };

    const controller = new AbortController();
    batchAbortRef.current = controller;

    fetch('/api/probe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((data: ProbeResult) => {
        if (cancelRef.current || !data?.telemetry) return;
        dispatch({
          type: 'UPDATE_PROBE',
          channelKey: item.channelKey,
          cidIndex: item.cidIndex,
          telemetry: data.telemetry,
        });
        maybeAutoPromote(item.channelKey, item.cidIndex, data.telemetry);
      })
      .catch(() => {})
      .finally(() => {
        if (batchAbortRef.current === controller) batchAbortRef.current = null;
        setTestingCid(null);
        if (!cancelRef.current) {
          setTestingIdx(prev => prev + 1);
        } else {
          setTestQueue([]);
          setTestingIdx(-1);
        }
      });
  }, [testingIdx, testQueue, maybeAutoPromote]);

  const cancelBatch = useCallback(() => {
    cancelRef.current = true;
    batchAbortRef.current?.abort();
  }, []);

  /* ── Import Raw Paste (Immutable + Normalized + Curated) ── */
  const handleImportPaste = useCallback(
    (items: { cid: string; label: string }[]) => {
      const channels: Record<string, Channel> = { ...storeRef.current.channels };
      for (const item of items) {
        const { canonical, tags } = normalizeChannelName(item.label);
        const key = generateChannelKey(canonical, item.cid);
        const category = categorizeChannel(canonical);
        const existingCh = channels[key];
        const nextIds = existingCh ? [...existingCh.ids] : [];
        if (!nextIds.some(id => id.cid === item.cid)) {
          nextIds.push({
            cid: item.cid,
            streamUrl: null,
            protocol: 'acestream',
            streamKind: 'content_id',
            originalName: item.label,
            qualityTags: tags,
            sources: ['paste'],
            isPrimary: nextIds.length === 0,
            isPinned: false,
            lastProbe: null,
          });
        }
        const nextCh: Channel = existingCh
          ? { ...existingCh, ids: nextIds }
          : {
              canonicalName: canonical,
              category,
              favorite: false,
              manualCategory: null,
              ids: nextIds,
            };
        const { tier, curationScore } = curateChannel(nextCh);
        nextCh.tier = tier;
        nextCh.curationScore = curationScore;
        channels[key] = nextCh;
      }
      dispatch({ type: 'SET_CHANNELS', channels });
      dispatch({ type: 'SHOW_SOURCES', show: false });
      notify(`นำเข้า ${items.length} รายการเรียบร้อย`, 'info');
    },
    [notify]
  );

  /* ── Export M3U ── */
  const exportM3U = useCallback(() => {
    const m3u = buildSmoothM3U(store.channels, store.settings);
    downloadM3U(m3u, `acedeck-smooth-${new Date().toISOString().slice(0, 10)}.m3u`);
    notify('ส่งออกไฟล์เพลย์ลิสต์ (.m3u) แล้ว', 'info');
  }, [store.channels, store.settings, notify]);

  /* ── Restore Verified Presets ── */
  const handleRestorePresets = useCallback(async () => {
    try {
      const res = await fetch('/api/presets');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const presets: Source[] = await res.json();
      let added = 0;
      for (const preset of presets) {
        if (!storeRef.current.sources.find(s => s.url === preset.url)) {
          dispatch({ type: 'ADD_SOURCE', source: preset });
          added++;
        }
      }
      notify(
        added > 0 ? `เพิ่มแหล่งข้อมูลแนะนำ ${added} รายการแล้ว` : 'มีแหล่งข้อมูลแนะนำครบทั้งหมดแล้ว',
        'info'
      );
    } catch {
      notify('โหลดแหล่งข้อมูลแนะนำไม่สำเร็จ', 'error');
    }
  }, [notify]);

  /* ── Play channel ── */
  const playChannel = useCallback(
    async (channelKey: string) => {
      const ch = store.channels[channelKey];
      if (!ch) return;
      const primary = ch.ids.find(id => id.isPrimary) || ch.ids[0];
      if (!primary) return;
      if (isHLSStream(primary)) {
        if (primary.streamUrl) window.open(primary.streamUrl, '_blank');
        return;
      }
      const isInfohash = isInfohashStream(primary);

      if (engine.online) {
        try {
          const res = await fetch('/api/engine/play', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cid: primary.cid, streamKind: isInfohash ? 'infohash' : 'content_id' }),
          });
          const data = res.ok ? await res.json() : null;
          if (data?.ok) return;
          if (data?.dead) {
            notify(`ช่อง ${ch.canonicalName} ออฟไลน์อยู่ในขณะนี้`, 'error');
            return;
          }
        } catch {
          notify('เชื่อมต่อ Ace Stream Engine ไม่สำเร็จ', 'error');
        }
      }
      if (isInfohash) {
        const m3u = buildSingleChannelM3U(ch.canonicalName, primary, store.settings);
        downloadM3U(m3u, `${ch.canonicalName.replace(/[^a-zA-Z0-9]/g, '_')}.m3u`);
      } else {
        window.open(`acestream://${primary.cid}`, '_blank');
      }
    },
    [store.channels, store.settings, engine.online, notify]
  );

  /* ── Filter & Sort Channels ── */
  const matchesCurationMode = useCallback(
    (ch: Channel) => {
      if (curationMode === 'all') return true;
      const { tier } = getChannelCuration(ch);
      if (curationMode === 'curated') return tier === 'S' || tier === 'A';
      return tier === 'S' || tier === 'A' || tier === 'B';
    },
    [curationMode]
  );

  const filteredChannels = useMemo(() => {
    const entries = Object.entries(store.channels);
    return Object.fromEntries(
      entries.filter(([_, ch]) => {
        if (activeCategory !== 'favorites' && !matchesCurationMode(ch)) return false;
        if (activeCategory === 'favorites' && !ch.favorite) return false;
        if (activeCategory !== 'all' && activeCategory !== 'favorites') {
          const effectiveCat = ch.manualCategory || ch.category;
          if (effectiveCat !== activeCategory) return false;
        }
        if (searchQuery) {
          const q = searchQuery.toLowerCase();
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
        if (filterHideDead && rating === 'dead') return false;
        return true;
      })
    );
  }, [store.channels, activeCategory, matchesCurationMode, searchQuery, filterSmooth, filterHideDead]);

  const sortedKeys = useMemo(() => {
    const keys = Object.keys(filteredChannels);
    return keys.sort((a, b) => {
      const chA = filteredChannels[a];
      const chB = filteredChannels[b];
      const primaryA = chA.ids.find(id => id.isPrimary) || chA.ids[0];
      const primaryB = chB.ids.find(id => id.isPrimary) || chB.ids[0];

      switch (sortBy) {
        case 'score': {
          const curA = getChannelCuration(chA);
          const curB = getChannelCuration(chB);
          const tierDiff = TIER_ORDER[curB.tier] - TIER_ORDER[curA.tier];
          if (tierDiff !== 0) return tierDiff;
          const healthDiff = getHealthPriority(chB) - getHealthPriority(chA);
          if (healthDiff !== 0) return healthDiff;
          if (curB.curationScore !== curA.curationScore) return curB.curationScore - curA.curationScore;
          const sA = primaryA?.lastProbe?.score ?? -1;
          const sB = primaryB?.lastProbe?.score ?? -1;
          if (sB !== sA) return sB - sA;
          return chA.canonicalName.localeCompare(chB.canonicalName);
        }
        case 'name':
          return chA.canonicalName.localeCompare(chB.canonicalName);
        case 'peers': {
          const pA = primaryA?.lastProbe?.peers ?? -1;
          const pB = primaryB?.lastProbe?.peers ?? -1;
          return pB - pA;
        }
        default:
          return 0;
      }
    });
  }, [filteredChannels, sortBy]);

  const hasVisibleHLS = useMemo(() => {
    return sortedKeys.slice(0, visibleCount).some(key => {
      const ch = filteredChannels[key];
      const primary = ch?.ids.find(id => id.isPrimary) || ch?.ids[0];
      return primary ? isHLSStream(primary) : false;
    });
  }, [sortedKeys, visibleCount, filteredChannels]);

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

  /* ── Category & KPI counts ── */
  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const cat of CATEGORIES) counts[cat.key] = 0;

    for (const ch of Object.values(store.channels)) {
      if (ch.favorite) counts['favorites']++;
      if (!matchesCurationMode(ch)) continue;
      counts['all']++;
      const effectiveCat = ch.manualCategory || ch.category;
      if (counts[effectiveCat] !== undefined) counts[effectiveCat]++;
    }
    return counts;
  }, [store.channels, matchesCurationMode]);

  const smoothChannelsCount = useMemo(() => {
    let count = 0;
    for (const ch of Object.values(store.channels)) {
      const primary = ch.ids.find(id => id.isPrimary) || ch.ids[0];
      if (primary?.lastProbe?.rating === 'smooth') count++;
    }
    return count;
  }, [store.channels]);

  const liveMatchesCount = useMemo(
    () => store.schedule.filter(ev => isEventLive(ev)).length,
    [store.schedule]
  );

  const isTesting = testingIdx >= 0 && testingIdx < testQueue.length;
  const totalChannels = Object.keys(store.channels).length;
  const hasActiveFilters =
    activeCategory !== 'all' || curationMode !== 'curated' || Boolean(searchQuery) || filterSmooth || filterHideDead;

  /* ── Reusable Sidebar Nav Content (sidebar-07) ── */
  const renderSidebarNav = (collapsed: boolean, onSelectClose?: () => void) => (
    <div className="flex h-full flex-col">
      {/* Brand Header */}
      <div className={cn('flex h-14 items-center border-b border-border px-3', collapsed ? 'justify-center' : 'justify-between')}>
        {!collapsed && (
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-md bg-primary/15 text-primary">
              <Radio className="h-4 w-4" />
            </div>
            <span className="text-sm font-semibold tracking-tight text-foreground">AceDeck</span>
          </div>
        )}
        {!onSelectClose && (
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => setSidebarCollapsed(c => !c)}
            aria-label={collapsed ? 'ขยายแถบด้านข้าง' : 'ย่อแถบด้านข้าง'}
            title={collapsed ? 'ขยายแถบด้านข้าง' : 'ย่อแถบด้านข้าง'}
          >
            {collapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
          </Button>
        )}
      </div>

      {/* Category Navigation */}
      <div className="flex-1 space-y-1 overflow-y-auto px-2 py-3">
        {!collapsed && (
          <div className="px-2 pb-1.5 text-xs font-medium text-muted-foreground">หมวดหมู่ช่อง</div>
        )}
        {CATEGORIES.map(cat => {
          const Icon = CATEGORY_ICONS[cat.key];
          const active = activeCategory === cat.key;
          return (
            <button
              key={cat.key}
              type="button"
              onClick={() => {
                dispatch({ type: 'SET_CATEGORY', category: cat.key });
                onSelectClose?.();
              }}
              title={cat.label}
              className={cn(
                'flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-xs font-medium leading-normal transition-colors',
                collapsed && 'justify-center px-0',
                active
                  ? 'bg-accent text-foreground'
                  : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
              )}
            >
              <Icon className={cn('h-4 w-4 shrink-0', active && 'text-primary')} />
              {!collapsed && (
                <>
                  <span className="flex-1 truncate py-0.5 text-left">{cat.label}</span>
                  <span className="font-mono text-[11px] text-muted-foreground">
                    {categoryCounts[cat.key] || 0}
                  </span>
                </>
              )}
            </button>
          );
        })}

        <Separator className="my-3" />

        {!collapsed && (
          <div className="px-2 pb-1.5 text-xs font-medium text-muted-foreground">ระบบ</div>
        )}
        <button
          type="button"
          onClick={() => {
            dispatch({ type: 'SHOW_SOURCES', show: true });
            onSelectClose?.();
          }}
          title="แหล่งข้อมูล"
          className={cn(
            'flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-xs font-medium leading-normal text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground',
            collapsed && 'justify-center px-0'
          )}
        >
          <Database className="h-4 w-4 shrink-0" />
          {!collapsed && (
            <>
              <span className="flex-1 truncate py-0.5 text-left">แหล่งข้อมูล</span>
              <span className="font-mono text-[11px] text-muted-foreground">{store.sources.length}</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={() => {
            dispatch({ type: 'SHOW_SETTINGS', show: true });
            onSelectClose?.();
          }}
          title="ตั้งค่า"
          className={cn(
            'flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-xs font-medium leading-normal text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground',
            collapsed && 'justify-center px-0'
          )}
        >
          <SettingsIcon className="h-4 w-4 shrink-0" />
          {!collapsed && <span className="flex-1 truncate py-0.5 text-left">ตั้งค่า</span>}
        </button>
      </div>

      {/* Engine Status Footer */}
      <div className="border-t border-border p-2.5">
        <button
          type="button"
          onClick={() => {
            dispatch({ type: 'SHOW_SETTINGS', show: true });
            onSelectClose?.();
          }}
          title={engine.online ? `Ace Stream Engine v${engine.version || ''}` : 'Engine ออฟไลน์ — คลิกเพื่อตั้งค่า'}
          className={cn(
            'flex w-full items-center gap-2 rounded-md px-2 py-2 text-xs transition-colors hover:bg-accent/60',
            collapsed && 'justify-center px-0'
          )}
        >
          <span
            className={cn(
              'h-2 w-2 shrink-0 rounded-full',
              engine.online ? 'bg-emerald-400' : 'bg-red-400'
            )}
          />
          {!collapsed && (
            <div className="min-w-0 flex-1 text-left">
              <div className="truncate py-0.5 font-medium leading-normal text-foreground">
                {engine.online ? 'Engine ออนไลน์' : 'Engine ออฟไลน์'}
              </div>
              <div className="truncate font-mono text-[11px] text-muted-foreground">
                {engine.online
                  ? `v${engine.version || 'ready'} · :${engine.port}`
                  : `${store.settings.engineHost}:${store.settings.enginePort}`}
              </div>
            </div>
          )}
        </button>
      </div>
    </div>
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
        {renderSidebarNav(sidebarCollapsed)}
      </aside>

      {/* ── Mobile Sidebar Sheet ── */}
      <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
        <SheetContent side="left" className="p-0">
          <SheetHeader className="sr-only">
            <SheetTitle>เมนูหลัก</SheetTitle>
            <SheetDescription>เลือกหมวดหมู่ช่องและเมนูระบบ</SheetDescription>
          </SheetHeader>
          {renderSidebarNav(false, () => setMobileNavOpen(false))}
        </SheetContent>
      </Sheet>

      {/* ── Center Workspace + Optional Right Schedule Panel ── */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* ── Top Control Header (1 Primary CTA) ── */}
        <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border bg-card/60 px-3 sm:px-4">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setMobileNavOpen(true)}
            aria-label="เปิดเมนูนำทาง"
            className="lg:hidden"
          >
            <Menu className="h-4 w-4" />
          </Button>

          {/* Search Input */}
          <div className="relative flex-1 max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={searchRef}
              className="pl-9 pr-8 text-xs sm:text-sm"
              placeholder="ค้นหาช่อง หรือ Content ID... (กด /)"
              value={searchQuery}
              onChange={e => dispatch({ type: 'SET_SEARCH', query: e.target.value })}
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="ล้างคำค้นหา"
                onClick={() => dispatch({ type: 'SET_SEARCH', query: '' })}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="ml-auto flex items-center gap-2">
            {/* Test Visible / Cancel */}
            {isTesting ? (
              <Button variant="destructive" size="sm" onClick={cancelBatch} className="h-9">
                <Square className="h-3.5 w-3.5 fill-current" />
                <span className="hidden sm:inline">ยกเลิกทดสอบ</span>
              </Button>
            ) : (
              <Button
                variant="outline"
                size="sm"
                onClick={testVisible}
                disabled={(!engine.online && !hasVisibleHLS) || sortedKeys.length === 0}
                title={
                  !engine.online && !hasVisibleHLS
                    ? 'Engine ออฟไลน์ — เปิด Ace Stream Engine เพื่อทดสอบ'
                    : 'ทดสอบช่องที่กำลังแสดง'
                }
                className="h-9"
              >
                <Activity className="h-4 w-4" />
                <span className="hidden md:inline">ทดสอบช่อง</span>
              </Button>
            )}

            {/* Schedule Sheet Toggle (< xl) */}
            <Button
              variant="outline"
              size="sm"
              onClick={() => dispatch({ type: 'SHOW_SCHEDULE', show: !state.showSchedule })}
              className="h-9 xl:hidden"
            >
              <Calendar className="h-4 w-4" />
              <span className="hidden sm:inline">ตารางแข่ง</span>
              {liveMatchesCount > 0 && (
                <Badge variant="live" className="px-1.5 py-0 font-mono text-[10px]">
                  {liveMatchesCount}
                </Badge>
              )}
            </Button>

            {/* Single Primary CTA */}
            {totalChannels > 0 && (
              <Button size="sm" onClick={handleSyncAll} disabled={syncing} className="h-9">
                <RefreshCw className={cn('h-4 w-4', syncing && 'animate-spin')} />
                <span>{syncing ? 'กำลังซิงค์...' : 'ซิงค์ทั้งหมด'}</span>
              </Button>
            )}
          </div>
        </header>

        {/* ── Main Body + Desktop Right Schedule ── */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            {/* ── Compact Hairline KPI Strip (dashboard-01) ── */}
            <div className="grid shrink-0 grid-cols-2 gap-px border-b border-border bg-border sm:grid-cols-4">
              <div className="bg-card/95 px-4 py-2.5">
                <div className="text-xs text-muted-foreground">ช่องลื่นไหล</div>
                <div className="mt-0.5 font-mono text-base font-semibold text-emerald-400">
                  {smoothChannelsCount}
                </div>
              </div>
              <div className="bg-card/95 px-4 py-2.5">
                <div className="text-xs text-muted-foreground">กำลังแข่งสด</div>
                <div className="mt-0.5 flex items-center gap-1.5 font-mono text-base font-semibold text-foreground">
                  {liveMatchesCount > 0 && <span className="h-2 w-2 rounded-full bg-red-500 pulse-live" />}
                  <span>{liveMatchesCount}</span>
                </div>
              </div>
              <div className="bg-card/95 px-4 py-2.5">
                <div className="text-xs text-muted-foreground">Ace Stream Engine</div>
                <div className="mt-0.5 flex items-center gap-2 text-xs font-medium leading-normal">
                  <span className={engine.online ? 'text-emerald-400' : 'text-red-400'}>
                    {engine.online ? `ออนไลน์${engine.version ? ` v${engine.version}` : ''}` : 'ออฟไลน์'}
                  </span>
                  {!engine.online && (
                    <button
                      type="button"
                      onClick={() => dispatch({ type: 'SHOW_SETTINGS', show: true })}
                      className="text-primary underline-offset-2 hover:underline"
                    >
                      ตั้งค่า
                    </button>
                  )}
                </div>
              </div>
              <div className="bg-card/95 px-4 py-2.5">
                <div className="text-xs text-muted-foreground">ช่องที่แสดง</div>
                <div className="mt-0.5 font-mono text-base font-semibold text-foreground">
                  {Math.min(visibleCount, sortedKeys.length)}
                  <span className="text-xs font-normal text-muted-foreground"> / {sortedKeys.length}</span>
                </div>
              </div>
            </div>

            {/* ── Inline Load Error Alert ── */}
            {loadError && (
              <div className="flex shrink-0 items-center justify-between gap-3 border-b border-red-500/25 bg-red-500/10 px-4 py-2.5 text-xs text-red-300">
                <div className="flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
                  <span>{loadError}</span>
                </div>
                <Button variant="outline" size="sm" onClick={fetchInitialStore} className="h-7 shrink-0 border-red-500/30 text-red-200 hover:bg-red-500/20">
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

            {/* ── Data-Table Filter Toolbar (Single Curation Select + Health + Sort) ── */}
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-background px-4 py-2.5">
              <select
                aria-label="ระดับการคัดกรองช่อง"
                value={curationMode}
                onChange={e => dispatch({ type: 'SET_CURATION_MODE', mode: e.target.value as CurationFilterMode })}
                className="h-8 rounded-md border border-input bg-card px-2.5 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="curated">คัดช่องดี (S+A)</option>
                <option value="sports">กีฬาทั้งหมด (S+A+B)</option>
                <option value="all">ทั้งหมด (รวมช่องทั่วไป)</option>
              </select>

              <Button
                variant={filterSmooth ? 'secondary' : 'outline'}
                size="sm"
                onClick={() => dispatch({ type: 'TOGGLE_SMOOTH' })}
                className={cn(filterSmooth && 'border-emerald-500/30 text-emerald-400')}
              >
                เฉพาะลื่นไหล
              </Button>

              <Button
                variant={filterHideDead ? 'secondary' : 'outline'}
                size="sm"
                onClick={() => dispatch({ type: 'TOGGLE_HIDE_DEAD' })}
                className={cn(filterHideDead && 'border-red-500/30 text-red-400')}
              >
                ซ่อนช่องเสีย
              </Button>

              {hasActiveFilters && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => dispatch({ type: 'RESET_FILTERS' })}
                >
                  ล้างตัวกรอง
                </Button>
              )}

              <div className="ml-auto flex items-center gap-2">
                <select
                  aria-label="เรียงลำดับช่อง"
                  value={sortBy}
                  onChange={e => dispatch({ type: 'SET_SORT', sortBy: e.target.value as typeof sortBy })}
                  className="h-8 rounded-md border border-input bg-card px-2.5 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  <option value="score">เรียง: คะแนนสูงสุด</option>
                  <option value="name">เรียง: ชื่อช่อง</option>
                  <option value="peers">เรียง: จำนวน Peers</option>
                </select>
              </div>
            </div>

            {/* ── Channel Grid Content ── */}
            <main className="flex-1 overflow-y-auto p-4">
              {isLoadingStore ? (
                /* Loading Skeleton Grid */
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2 2xl:grid-cols-3">
                  {Array.from({ length: 6 }).map((_, idx) => (
                    <Card key={idx} className="space-y-3 p-4">
                      <div className="flex items-center gap-3">
                        <Skeleton className="h-9 w-9 rounded-md" />
                        <div className="flex-1 space-y-2">
                          <Skeleton className="h-4 w-2/3" />
                          <Skeleton className="h-3 w-1/3" />
                        </div>
                      </div>
                      <Skeleton className="h-px w-full" />
                      <div className="flex gap-2">
                        <Skeleton className="h-5 w-16" />
                        <Skeleton className="h-5 w-12" />
                      </div>
                      <div className="flex gap-2">
                        <Skeleton className="h-8 w-20" />
                        <Skeleton className="h-8 w-16" />
                        <Skeleton className="h-8 w-8" />
                      </div>
                    </Card>
                  ))}
                </div>
              ) : totalChannels === 0 ? (
                /* Empty State (0 channels) — Single Primary CTA */
                <div className="flex h-full flex-col items-center justify-center py-16 text-center">
                  <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground">
                    <Radio className="h-6 w-6" />
                  </div>
                  <h2 className="text-base font-semibold leading-normal text-foreground">
                    ยังไม่มีช่องในระบบ
                  </h2>
                  <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-muted-foreground">
                    เพิ่มแหล่งข้อมูล M3U / Ace Stream แล้วซิงค์ หรือวาง Content ID เพื่อเริ่มใช้งาน
                  </p>
                  <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                    <Button onClick={() => dispatch({ type: 'SHOW_SOURCES', show: true })}>
                      เพิ่มแหล่งข้อมูล
                    </Button>
                    <Button variant="outline" onClick={() => dispatch({ type: 'LOAD_DEMO' })}>
                      โหลดข้อมูลตัวอย่าง
                    </Button>
                  </div>
                </div>
              ) : sortedKeys.length === 0 ? (
                /* Filtered Empty State */
                <div className="flex flex-col items-center justify-center py-16 text-center">
                  <p className="text-sm font-medium leading-normal text-foreground">
                    ไม่พบช่องที่ตรงกับเงื่อนไข
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    ลองเปลี่ยนคำค้นหา หมวดหมู่ หรือปรับระดับการคัดกรอง
                  </p>
                  <Button
                    variant="outline"
                    size="sm"
                    className="mt-4"
                    onClick={() => dispatch({ type: 'RESET_FILTERS' })}
                  >
                    ล้างตัวกรองทั้งหมด
                  </Button>
                </div>
              ) : (
                /* Channel Cards Grid */
                <div>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2 2xl:grid-cols-3">
                    {sortedKeys.slice(0, visibleCount).map(key => (
                      <ChannelCard
                        key={key}
                        channelKey={key}
                        channel={filteredChannels[key]}
                        settings={store.settings}
                        engineOnline={engine.online}
                        testingCid={testingCid}
                        onToggleFavorite={k => dispatch({ type: 'TOGGLE_FAVORITE', channelKey: k })}
                        onTestId={testSingleId}
                        onPinPrimary={(k, i) => dispatch({ type: 'PIN_PRIMARY', channelKey: k, cidIndex: i })}
                        onPromote={(k, i) => dispatch({ type: 'PROMOTE', channelKey: k, cidIndex: i })}
                        onUpdateBanner={(k, url) =>
                          dispatch({ type: 'UPDATE_CHANNEL_BANNER', channelKey: k, bannerUrl: url })
                        }
                        onNotify={notify}
                      />
                    ))}
                  </div>
                  {visibleCount < sortedKeys.length && (
                    <div className="flex justify-center py-6">
                      <Button variant="outline" size="sm" onClick={() => setVisibleCount(c => c + 60)}>
                        โหลดเพิ่ม (+60) — แสดง {visibleCount} จาก {sortedKeys.length} ช่อง
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </main>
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

      {/* ── Mobile / Tablet Schedule Sheet (< xl) — Proper Flex Layout, Zero Overflow ── */}
      <Sheet open={state.showSchedule} onOpenChange={open => dispatch({ type: 'SHOW_SCHEDULE', show: open })}>
        <SheetContent side="right" className="p-0">
          <SheetHeader className="sr-only">
            <SheetTitle>ตารางแข่ง</SheetTitle>
            <SheetDescription>รายการแข่งขันสดและกำลังจะมาถึง</SheetDescription>
          </SheetHeader>
          <div className="flex h-full flex-col pt-10">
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
        </SheetContent>
      </Sheet>

      {/* ── Sources Modal (Step 3.4 will migrate internals to shadcn Dialog/Tabs) ── */}
      {state.showSources && (
        <SourcesModal
          sources={store.sources}
          store={store}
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
      )}

      {/* ── Settings Modal (Step 3.5 will extract to SettingsDialog with shadcn Dialog/Switch) ── */}
      {state.showSettings && (
        <div className="modal-overlay" onClick={() => dispatch({ type: 'SHOW_SETTINGS', show: false })}>
          <div className="modal-content max-w-sm" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-border px-4 py-3">
              <h3 className="text-sm font-semibold">ตั้งค่าระบบ</h3>
              <button
                type="button"
                onClick={() => dispatch({ type: 'SHOW_SETTINGS', show: false })}
                className="p-1 text-muted-foreground hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-4 p-4">
              <div>
                <label className="mb-1 block text-xs text-muted-foreground">Ace Stream Engine Host</label>
                <input
                  className="input font-mono text-xs"
                  value={store.settings.engineHost}
                  onChange={e => dispatch({ type: 'UPDATE_SETTINGS', settings: { engineHost: e.target.value } })}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-muted-foreground">Ace Stream Engine Port</label>
                <input
                  className="input font-mono text-xs"
                  type="number"
                  value={store.settings.enginePort}
                  onChange={e =>
                    dispatch({ type: 'UPDATE_SETTINGS', settings: { enginePort: parseInt(e.target.value, 10) || 6878 } })
                  }
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-muted-foreground">
                  ระยะเวลาทดสอบ: {store.settings.probeDurationSec} วินาที
                </label>
                <input
                  type="range"
                  min={6}
                  max={15}
                  value={store.settings.probeDurationSec}
                  onChange={e =>
                    dispatch({ type: 'UPDATE_SETTINGS', settings: { probeDurationSec: parseInt(e.target.value, 10) } })
                  }
                  className="w-full accent-blue-500"
                />
              </div>
              <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
                <input
                  type="checkbox"
                  checked={store.settings.autoPromote}
                  onChange={e => dispatch({ type: 'UPDATE_SETTINGS', settings: { autoPromote: e.target.checked } })}
                  className="rounded"
                />
                เลื่อนลิงก์ที่ลื่นที่สุดเป็นหลักอัตโนมัติ
              </label>
              <div className="border-t border-border pt-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    dispatch({ type: 'LOAD_DEMO' });
                    dispatch({ type: 'SHOW_SETTINGS', show: false });
                  }}
                  className="w-full"
                >
                  โหลดข้อมูลตัวอย่าง
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Global Toast Notification ── */}
      {toast && (
        <div
          role="status"
          className={cn(
            'fixed bottom-4 right-4 z-50 flex max-w-sm items-center gap-2 rounded-md border px-3.5 py-2.5 text-xs leading-normal',
            toast.tone === 'error'
              ? 'border-red-500/30 bg-zinc-950 text-red-300'
              : 'border-border bg-card text-foreground'
          )}
        >
          <span className="flex-1">{toast.message}</span>
          <button
            type="button"
            aria-label="ปิดการแจ้งเตือน"
            onClick={() => setToast(null)}
            className="text-muted-foreground hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
};

export default App;
