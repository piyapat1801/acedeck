/* ── AceDeck — Broadcast Control Room ── */

import React, { useReducer, useEffect, useCallback, useRef, useState, useMemo } from 'react';
import type {
  AppStore, Channel, CategoryKey, CurationFilterMode, EngineStatus, Settings,
  TelemetryResult, ScheduleEvent, Source, SyncAllResponse, ProbeResult,
} from './types';
import { CATEGORIES, generateDemoData } from './types';
import { categorizeChannel, generateChannelKey } from './utils/categorizer';
import { getChannelCuration, TIER_ORDER, getHealthPriority } from './utils/curator';
import { ChannelCard } from './components/ChannelCard';
import { SchedulePanel } from './components/SchedulePanel';
import { SourcesModal } from './components/SourcesModal';
import {
  IconEngine, IconSync, IconProbe, IconSearch, IconSettings, IconStop,
  IconExport, IconCheck, IconX, IconCalendar,
} from './components/Icons';

/* ── State ── */

interface AppState {
  store: AppStore;
  engine: EngineStatus;
  activeCategory: CategoryKey;
  curationMode: CurationFilterMode;
  searchQuery: string;
  filterSmooth: boolean;
  filterHideDead: boolean;
  sortBy: 'score' | 'name' | 'peers';
  showSources: boolean;
  showSettings: boolean;
  showSchedule: boolean;
}

type Action =
  | { type: 'SET_STORE'; store: AppStore }
  | { type: 'SET_ENGINE'; engine: EngineStatus }
  | { type: 'SET_CATEGORY'; category: CategoryKey }
  | { type: 'SET_CURATION_MODE'; mode: CurationFilterMode }
  | { type: 'SET_SEARCH'; query: string }
  | { type: 'TOGGLE_SMOOTH' }
  | { type: 'TOGGLE_HIDE_DEAD' }
  | { type: 'SET_SORT'; sortBy: 'score' | 'name' | 'peers' }
  | { type: 'UPDATE_PROBE'; channelKey: string; cidIndex: number; telemetry: TelemetryResult }
  | { type: 'SET_CHANNELS'; channels: Record<string, Channel> }
  | { type: 'SET_SCHEDULE'; schedule: ScheduleEvent[] }
  | { type: 'TOGGLE_FAVORITE'; channelKey: string }
  | { type: 'PIN_PRIMARY'; channelKey: string; cidIndex: number }
  | { type: 'PROMOTE'; channelKey: string; cidIndex: number }
  | { type: 'UPDATE_CHANNEL_BANNER'; channelKey: string; bannerUrl: string | undefined }
  | { type: 'SET_SOURCES'; sources: Source[] }
  | { type: 'ADD_SOURCE'; source: Source }
  | { type: 'REMOVE_SOURCE'; id: string }
  | { type: 'TOGGLE_SOURCE'; id: string }
  | { type: 'ADD_EVENT'; event: ScheduleEvent }
  | { type: 'REMOVE_EVENT'; id: string }
  | { type: 'BULK_EVENTS'; events: ScheduleEvent[] }
  | { type: 'UPDATE_SETTINGS'; settings: Partial<Settings> }
  | { type: 'SHOW_SOURCES'; show: boolean }
  | { type: 'SHOW_SETTINGS'; show: boolean }
  | { type: 'SHOW_SCHEDULE'; show: boolean }
  | { type: 'LOAD_DEMO' };

const defaultStore: AppStore = {
  settings: { engineHost: '127.0.0.1', enginePort: 6878, probeDurationSec: 10, autoPromote: true },
  sources: [],
  channels: {},
  schedule: [],
};

const defaultState: AppState = {
  store: defaultStore,
  engine: { online: false, version: null, host: '127.0.0.1', port: 6878 },
  activeCategory: 'all',
  curationMode: 'curated',
  searchQuery: '',
  filterSmooth: false,
  filterHideDead: false,
  sortBy: 'score',
  showSources: false,
  showSettings: false,
  showSchedule: false,
};

function reducer(state: AppState, action: Action): AppState {
  const s = { ...state, store: { ...state.store } };

  switch (action.type) {
    case 'SET_STORE':
      return { ...state, store: action.store };
    case 'SET_ENGINE':
      return { ...state, engine: action.engine };
    case 'SET_CATEGORY':
      return { ...state, activeCategory: action.category };
    case 'SET_CURATION_MODE':
      return { ...state, curationMode: action.mode };
    case 'SET_SCHEDULE':
      s.store.schedule = action.schedule;
      return s;
    case 'SET_SEARCH':
      return { ...state, searchQuery: action.query };
    case 'TOGGLE_SMOOTH':
      return { ...state, filterSmooth: !state.filterSmooth };
    case 'TOGGLE_HIDE_DEAD':
      return { ...state, filterHideDead: !state.filterHideDead };
    case 'SET_SORT':
      return { ...state, sortBy: action.sortBy };

    case 'UPDATE_PROBE': {
      const ch = { ...s.store.channels[action.channelKey] };
      if (!ch) return state;
      ch.ids = [...ch.ids];
      ch.ids[action.cidIndex] = { ...ch.ids[action.cidIndex], lastProbe: action.telemetry };
      s.store.channels = { ...s.store.channels, [action.channelKey]: ch };
      return s;
    }

    case 'SET_CHANNELS':
      s.store.channels = action.channels;
      return s;

    case 'TOGGLE_FAVORITE': {
      const ch = { ...s.store.channels[action.channelKey] };
      ch.favorite = !ch.favorite;
      s.store.channels = { ...s.store.channels, [action.channelKey]: ch };
      return s;
    }

    case 'UPDATE_CHANNEL_BANNER': {
      const ch = { ...s.store.channels[action.channelKey], bannerUrl: action.bannerUrl };
      s.store.channels = { ...s.store.channels, [action.channelKey]: ch };
      return s;
    }

    case 'PIN_PRIMARY': {
      const ch = { ...s.store.channels[action.channelKey] };
      ch.ids = ch.ids.map((id, i) => ({
        ...id,
        isPinned: i === action.cidIndex ? !id.isPinned : id.isPinned,
      }));
      s.store.channels = { ...s.store.channels, [action.channelKey]: ch };
      return s;
    }

    case 'PROMOTE': {
      const ch = { ...s.store.channels[action.channelKey] };
      ch.ids = ch.ids.map((id, i) => ({
        ...id,
        isPrimary: i === action.cidIndex,
      }));
      s.store.channels = { ...s.store.channels, [action.channelKey]: ch };
      return s;
    }

    case 'SET_SOURCES':
      s.store.sources = action.sources;
      return s;
    case 'ADD_SOURCE':
      s.store.sources = [...s.store.sources, action.source];
      return s;
    case 'REMOVE_SOURCE':
      s.store.sources = s.store.sources.filter(src => src.id !== action.id);
      return s;
    case 'TOGGLE_SOURCE':
      s.store.sources = s.store.sources.map(src =>
        src.id === action.id ? { ...src, enabled: !src.enabled } : src
      );
      return s;

    case 'ADD_EVENT':
      s.store.schedule = [...s.store.schedule, action.event];
      return s;
    case 'REMOVE_EVENT':
      s.store.schedule = s.store.schedule.filter(ev => ev.id !== action.id);
      return s;
    case 'BULK_EVENTS':
      s.store.schedule = [...s.store.schedule, ...action.events];
      return s;

    case 'UPDATE_SETTINGS':
      s.store.settings = { ...s.store.settings, ...action.settings };
      return s;

    case 'SHOW_SOURCES':
      return { ...state, showSources: action.show };
    case 'SHOW_SETTINGS':
      return { ...state, showSettings: action.show };
    case 'SHOW_SCHEDULE':
      return { ...state, showSchedule: action.show };

    case 'LOAD_DEMO': {
      const demo = generateDemoData();
      s.store.channels = demo.channels;
      s.store.schedule = demo.schedule;
      return s;
    }

    default:
      return state;
  }
}

/* ── App ── */

const App: React.FC = () => {
  const [state, dispatch] = useReducer(reducer, defaultState);
  const { store, engine, activeCategory, curationMode, searchQuery, filterSmooth, filterHideDead, sortBy } = state;
  const searchRef = useRef<HTMLInputElement>(null);

  // Test queue state
  const [testQueue, setTestQueue] = useState<{ channelKey: string; cidIndex: number; cid: string; streamUrl?: string; protocol?: string }[]>([]);
  const [testingIdx, setTestingIdx] = useState(-1);
  const [testingCid, setTestingCid] = useState<string | null>(null);
  const cancelRef = useRef(false);
  const [syncing, setSyncing] = useState(false);
  const [syncingSchedule, setSyncingSchedule] = useState(false);
  const isHydrated = useRef(false);
  const [visibleCount, setVisibleCount] = useState(60);

  // Reset pagination when filters/tab/search change
  useEffect(() => {
    setVisibleCount(60);
  }, [activeCategory, curationMode, searchQuery, filterSmooth, filterHideDead, sortBy]);

  /* ── Load store on mount ── */
  useEffect(() => {
    fetch('/api/store')
      .then(r => r.json())
      .then(data => {
        dispatch({ type: 'SET_STORE', store: data });
        // Mark hydrated on the NEXT tick so the save effect triggered
        // by SET_STORE sees isHydrated === false and skips.
        requestAnimationFrame(() => { isHydrated.current = true; });
      })
      .catch(() => { isHydrated.current = true; });
  }, []);

  /* ── Persist store on change (only after initial hydration) ── */
  const saveTimer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => {
    if (!isHydrated.current) return;          // ← skip pre-hydration & hydration render
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      fetch('/api/store', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(store),
      }).catch(() => {});
    }, 1000);
  }, [store]);

  /* ── Engine status polling ── */
  useEffect(() => {
    const poll = () =>
      fetch('/api/engine/status')
        .then(r => r.json())
        .then(data => dispatch({ type: 'SET_ENGINE', engine: data }))
        .catch(() => dispatch({ type: 'SET_ENGINE', engine: { online: false, version: null, host: store.settings.engineHost, port: store.settings.enginePort } }));

    poll();
    const id = setInterval(poll, 15000);
    return () => clearInterval(id);
  }, [store.settings.engineHost, store.settings.enginePort]);

  /* ── Keyboard shortcuts ── */
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === '/' && !e.ctrlKey && !e.metaKey && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
        e.preventDefault();
        searchRef.current?.focus();
      }
      if (e.key === 'Escape') {
        searchRef.current?.blur();
        dispatch({ type: 'SET_SEARCH', query: '' });
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  /* ── Sync All ── */
  const handleSyncAll = useCallback(async () => {
    setSyncing(true);
    try {
      const res = await fetch('/api/sources/sync-all', { method: 'POST' });
      const data: SyncAllResponse & { schedule?: ScheduleEvent[] } = await res.json();
      dispatch({ type: 'SET_CHANNELS', channels: data.channels });
      if (Array.isArray(data.schedule)) dispatch({ type: 'SET_SCHEDULE', schedule: data.schedule });
      // Refresh sources status
      const storeRes = await fetch('/api/store').then(r => r.json());
      dispatch({ type: 'SET_SOURCES', sources: storeRes.sources });
    } catch {}
    setSyncing(false);
  }, []);

  /* ── Sync Live Sports Schedule ── */
  const handleSyncSchedule = useCallback(async () => {
    setSyncingSchedule(true);
    try {
      const res = await fetch('/api/schedule/sync', { method: 'POST' });
      const data = await res.json();
      if (Array.isArray(data.events)) {
        dispatch({ type: 'SET_SCHEDULE', schedule: data.events });
      }
    } catch {}
    setSyncingSchedule(false);
  }, []);

  /* ── Purge Junk Channels from Store ── */
  const handlePurgeJunk = useCallback(async () => {
    try {
      const res = await fetch('/api/store/curate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ purgeJunk: true }),
      });
      const data = await res.json();
      if (data.channels) dispatch({ type: 'SET_CHANNELS', channels: data.channels });
      if (Array.isArray(data.schedule)) dispatch({ type: 'SET_SCHEDULE', schedule: data.schedule });
      return {
        purged: data.stats?.purged ?? 0,
        remaining: Object.keys(data.channels || {}).length,
      };
    } catch {
      return null;
    }
  }, []);

  /* ── Sync One ── */
  const handleSyncOne = useCallback(async (sourceId: string) => {
    try {
      const res = await fetch(`/api/sources/sync/${sourceId}`, { method: 'POST' });
      const data = await res.json();
      if (data.channels) dispatch({ type: 'SET_CHANNELS', channels: data.channels });
      const storeRes = await fetch('/api/store').then(r => r.json());
      dispatch({ type: 'SET_SOURCES', sources: storeRes.sources });
    } catch {}
  }, []);

  /* ── Test single ID (Ace Stream or HLS) ── */
  const testSingleId = useCallback(async (cidOrKey: string, opts?: { streamUrl?: string; protocol?: string }) => {
    setTestingCid(cidOrKey);
    const isHLS = opts?.protocol === 'hls' || (!cidOrKey && !!opts?.streamUrl);
    try {
      const payload = isHLS && opts?.streamUrl
        ? { streamUrl: opts.streamUrl, protocol: 'hls' }
        : { cid: cidOrKey };

      const res = await fetch('/api/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data: ProbeResult = await res.json();

      // Find which channel and index this stream belongs to
      for (const [key, ch] of Object.entries(store.channels)) {
        const idx = ch.ids.findIndex(id =>
          isHLS ? id.streamUrl === opts?.streamUrl : id.cid === cidOrKey
        );
        if (idx !== -1) {
          dispatch({ type: 'UPDATE_PROBE', channelKey: key, cidIndex: idx, telemetry: data.telemetry });

          // Auto-promote if enabled
          if (store.settings.autoPromote && data.telemetry.rating === 'smooth') {
            const primary = ch.ids.find(id => id.isPrimary);
            if (primary && !primary.isPinned) {
              const primaryScore = primary.lastProbe?.score ?? -1;
              if (data.telemetry.score > primaryScore) {
                dispatch({ type: 'PROMOTE', channelKey: key, cidIndex: idx });
              }
            }
          }
          break;
        }
      }
    } catch {}
    setTestingCid(null);
  }, [store.channels, store.settings.autoPromote]);

  /* ── Batch Test Queue ── */
  const startBatchTest = useCallback((items: { channelKey: string; cidIndex: number; cid: string; streamUrl?: string; protocol?: string }[]) => {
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

    const payload = isHLS && item.streamUrl
      ? { streamUrl: item.streamUrl, protocol: 'hls' }
      : { cid: item.cid };

    fetch('/api/probe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
      .then(r => r.json())
      .then((data: ProbeResult) => {
        dispatch({ type: 'UPDATE_PROBE', channelKey: item.channelKey, cidIndex: item.cidIndex, telemetry: data.telemetry });
      })
      .catch(() => {})
      .finally(() => {
        setTestingCid(null);
        setTestingIdx(prev => prev + 1);
      });
  }, [testingIdx, testQueue]);

  const cancelBatch = useCallback(() => {
    cancelRef.current = true;
  }, []);

  /* ── Import Raw Paste ── */
  const handleImportPaste = useCallback((items: { cid: string; label: string }[]) => {
    const channels = { ...store.channels };
    for (const item of items) {
      const key = generateChannelKey(item.label);
      const category = categorizeChannel(item.label);
      if (!channels[key]) {
        channels[key] = {
          canonicalName: item.label,
          category,
          favorite: false,
          manualCategory: null,
          ids: [],
        };
      }
      if (!channels[key].ids.find(id => id.cid === item.cid)) {
        channels[key].ids.push({
          cid: item.cid,
          originalName: item.label,
          qualityTags: [],
          sources: ['paste'],
          isPrimary: channels[key].ids.length === 0,
          isPinned: false,
          lastProbe: null,
        });
      }
    }
    dispatch({ type: 'SET_CHANNELS', channels });
    dispatch({ type: 'SHOW_SOURCES', show: false });
  }, [store.channels]);

  /* ── Export M3U ── */
  const exportM3U = useCallback(() => {
    let m3u = '#EXTM3U\n';
    const { engineHost, enginePort } = store.settings;
    for (const ch of Object.values(store.channels)) {
      const primary = ch.ids.find(id => id.isPrimary) || ch.ids[0];
      if (!primary || primary.lastProbe?.rating !== 'smooth') continue;
      m3u += `#EXTINF:-1,${ch.canonicalName}\n`;
      m3u += `http://${engineHost}:${enginePort}/ace/getstream?id=${primary.cid}\n`;
    }
    const blob = new Blob([m3u], { type: 'audio/mpegurl' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `acedeck-smooth-${new Date().toISOString().slice(0, 10)}.m3u`;
    a.click();
    URL.revokeObjectURL(a.href);
  }, [store.channels, store.settings]);

  /* ── Restore Verified Presets ── */
  const handleRestorePresets = useCallback(async () => {
    try {
      const res = await fetch('/api/presets');
      if (!res.ok) return;
      const presets: Source[] = await res.json();
      for (const preset of presets) {
        if (!store.sources.find(s => s.url === preset.url)) {
          dispatch({ type: 'ADD_SOURCE', source: preset });
        }
      }
    } catch {
      // Silently ignore
    }
  }, [store.sources]);

  /* ── Play channel (via Engine API for Ace Stream, or direct URL for HLS) ── */
  const playChannel = useCallback(async (channelKey: string) => {
    const ch = store.channels[channelKey];
    if (!ch) return;
    const primary = ch.ids.find(id => id.isPrimary) || ch.ids[0];
    if (!primary) return;
    if (primary.protocol === 'hls' || (!primary.cid && primary.streamUrl)) {
      if (primary.streamUrl) window.open(primary.streamUrl, '_blank');
      return;
    }
    const isInfohash =
      primary.streamKind === 'infohash' ||
      primary.sources.some(s => s.includes('acestream-api'));

    if (engine.online) {
      try {
        const res = await fetch('/api/engine/play', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ cid: primary.cid, streamKind: isInfohash ? 'infohash' : 'content_id' }),
        });
        const data = await res.json();
        if (data?.ok || data?.dead) return;
      } catch {}
    }
    if (!isInfohash) window.open(`acestream://${primary.cid}`, '_blank');
  }, [store.channels, engine.online]);

  /* ── Filter & Sort Channels ── */
  const matchesCurationMode = useCallback((ch: Channel) => {
    if (curationMode === 'all') return true;
    const { tier } = getChannelCuration(ch);
    if (curationMode === 'curated') return tier === 'S' || tier === 'A';
    return tier === 'S' || tier === 'A' || tier === 'B';
  }, [curationMode]);

  const filteredChannels = useMemo(() => {
    const entries = Object.entries(store.channels);
    return Object.fromEntries(
      entries.filter(([_, ch]) => {
        // Curation tier filter (Favorites always bypass junk filter)
        if (activeCategory !== 'favorites' && !matchesCurationMode(ch)) return false;

        // Category filter
        if (activeCategory === 'favorites' && !ch.favorite) return false;
        if (activeCategory !== 'all' && activeCategory !== 'favorites') {
          const effectiveCat = ch.manualCategory || ch.category;
          if (effectiveCat !== activeCategory) return false;
        }

        // Search filter
        if (searchQuery) {
          const q = searchQuery.toLowerCase();
          const match = ch.canonicalName.toLowerCase().includes(q) ||
            ch.ids.some(id =>
              (id.cid || '').toLowerCase().includes(q) ||
              (id.streamUrl || '').toLowerCase().includes(q) ||
              (id.originalName || '').toLowerCase().includes(q)
            );
          if (!match) return false;
        }

        // Health filters
        const primary = ch.ids.find(id => id.isPrimary) || ch.ids[0];
        const score = primary?.lastProbe?.score ?? -1;
        if (filterSmooth && score < 70) return false;
        if (filterHideDead && score >= 0 && score < 30) return false;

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
          // 1. Tier priority (S > A > B > junk)
          const tierDiff = TIER_ORDER[curB.tier] - TIER_ORDER[curA.tier];
          if (tierDiff !== 0) return tierDiff;
          // 2. Verified health (Smooth > Unstable > Untested > Dead)
          const healthDiff = getHealthPriority(chB) - getHealthPriority(chA);
          if (healthDiff !== 0) return healthDiff;
          // 3. Curation score
          if (curB.curationScore !== curA.curationScore) return curB.curationScore - curA.curationScore;
          // 4. Probe score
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

  /* ── Test visible channels ── */
  const testVisible = useCallback(() => {
    const items: { channelKey: string; cidIndex: number; cid: string; streamUrl?: string; protocol?: string }[] = [];
    for (const key of sortedKeys.slice(0, visibleCount)) {
      const ch = filteredChannels[key];
      if (!ch) continue;
      const idx = ch.ids.findIndex(id => id.isPrimary);
      const targetIdx = idx !== -1 ? idx : 0;
      const sid = ch.ids[targetIdx];
      if (sid) {
        items.push({
          channelKey: key,
          cidIndex: targetIdx,
          cid: sid.cid,
          streamUrl: sid.streamUrl ?? undefined,
          protocol: sid.protocol,
        });
      }
    }
    startBatchTest(items);
  }, [sortedKeys, visibleCount, filteredChannels, startBatchTest]);

  /* ── Category counts ── */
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

  const isTesting = testingIdx >= 0 && testingIdx < testQueue.length;
  const totalChannels = Object.keys(store.channels).length;

  return (
    <div className="h-screen flex flex-col bg-canvas">
      {/* ── Top Control Bar ── */}
      <header className="shrink-0 border-b border-slate-800 bg-panel px-3 py-2">
        <div className="flex items-center gap-2 flex-wrap">
          {/* Logo */}
          <div className="flex items-center gap-1.5 mr-2">
            <span className="text-lg">📡</span>
            <span className="font-bold text-sm text-slate-200 tracking-tight">AceDeck</span>
          </div>

          {/* Search */}
          <div className="relative flex-1 min-w-[180px] max-w-md">
            <IconSearch className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-500" />
            <input
              ref={searchRef}
              className="input pl-8 py-1.5 text-xs"
              placeholder="ค้นหาช่อง... (กด /)"
              value={searchQuery}
              onChange={e => dispatch({ type: 'SET_SEARCH', query: e.target.value })}
            />
            {searchQuery && (
              <button
                onClick={() => dispatch({ type: 'SET_SEARCH', query: '' })}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300"
              >
                <IconX className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Engine Status */}
          <div className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium ${
            engine.online ? 'bg-smooth-bg text-smooth-fg' : 'bg-dead-bg text-dead-fg'
          }`}>
            <IconEngine className="w-3.5 h-3.5" />
            <span>{engine.online ? 'Online' : 'Offline'}</span>
            {engine.version && <span className="text-[10px] opacity-70">v{engine.version}</span>}
          </div>

          {/* Sync All */}
          <button onClick={handleSyncAll} disabled={syncing} className="btn-ghost py-1 px-2 text-xs">
            <IconSync className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
            Sync
          </button>

          {/* Test Visible */}
          {isTesting ? (
            <div className="flex items-center gap-2">
              <div className="text-xs text-slate-400 font-mono">
                Testing {testingIdx + 1}/{testQueue.length}
              </div>
              <div className="w-20 h-1.5 bg-slate-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-blue-500 transition-all"
                  style={{ width: `${((testingIdx + 1) / testQueue.length) * 100}%` }}
                />
              </div>
              <button onClick={cancelBatch} className="btn-danger py-1 px-2 text-xs">
                <IconStop className="w-3.5 h-3.5" /> Cancel
              </button>
            </div>
          ) : (
            <button
              onClick={testVisible}
              disabled={!engine.online || sortedKeys.length === 0}
              className="btn-ghost py-1 px-2 text-xs"
            >
              <IconProbe className="w-3.5 h-3.5" /> Test Visible
            </button>
          )}

          {/* Sources / Settings / Schedule toggle */}
          <button
            onClick={() => dispatch({ type: 'SHOW_SOURCES', show: true })}
            className="btn-ghost py-1 px-2 text-xs"
          >
            Sources
          </button>
          <button
            onClick={() => dispatch({ type: 'SHOW_SCHEDULE', show: !state.showSchedule })}
            className={`btn-ghost py-1 px-2 text-xs lg:hidden ${state.showSchedule ? 'text-blue-400' : ''}`}
          >
            <IconCalendar className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => dispatch({ type: 'SHOW_SETTINGS', show: !state.showSettings })}
            className="btn-ghost py-1 px-2 text-xs"
          >
            <IconSettings className="w-3.5 h-3.5" />
          </button>
        </div>
      </header>

      {/* ── Category Tabs & Filters ── */}
      <div className="shrink-0 border-b border-slate-800 bg-panel/50 px-3 py-1.5 flex items-center gap-1 overflow-x-auto">
        {CATEGORIES.map(cat => (
          <button
            key={cat.key}
            onClick={() => dispatch({ type: 'SET_CATEGORY', category: cat.key })}
            className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
              activeCategory === cat.key
                ? 'bg-blue-600/20 text-blue-400'
                : 'text-slate-500 hover:text-slate-300 hover:bg-panel-hover'
            }`}
          >
            <span>{cat.emoji}</span>
            <span>{cat.label}</span>
            <span className="text-[10px] opacity-60">({categoryCounts[cat.key] || 0})</span>
          </button>
        ))}

        <div className="w-px h-5 bg-slate-800 mx-1" />

        {/* Curation Filter Pill + Mode Selector */}
        <button
          onClick={() =>
            dispatch({
              type: 'SET_CURATION_MODE',
              mode: curationMode === 'curated' ? 'all' : 'curated',
            })
          }
          className={`px-2 py-1 rounded text-[11px] font-medium whitespace-nowrap transition-colors ${
            curationMode === 'curated'
              ? 'bg-emerald-950/90 text-amber-300 border border-emerald-600/40'
              : 'text-slate-500 hover:text-slate-300'
          }`}
          title="Show only Tier S & A curated channels"
        >
          ✦ Curated Only (คัดช่องดี)
        </button>
        <select
          value={curationMode}
          onChange={e => dispatch({ type: 'SET_CURATION_MODE', mode: e.target.value as CurationFilterMode })}
          className="bg-slate-900/70 border border-slate-800 rounded px-1.5 py-0.5 text-[11px] text-slate-400 focus:text-slate-200 focus:outline-none cursor-pointer"
          title="Channel Curation Tier Filter"
        >
          <option value="curated">Curated (S+A)</option>
          <option value="sports">All Sports (S+A+B)</option>
          <option value="all">Raw All</option>
        </select>

        <div className="w-px h-5 bg-slate-800 mx-1" />

        {/* Filter toggles */}
        <button
          onClick={() => dispatch({ type: 'TOGGLE_SMOOTH' })}
          className={`px-2 py-1 rounded text-[11px] font-medium transition-colors ${
            filterSmooth ? 'bg-smooth-bg text-smooth-fg' : 'text-slate-500 hover:text-slate-300'
          }`}
        >
          Smooth Only
        </button>
        <button
          onClick={() => dispatch({ type: 'TOGGLE_HIDE_DEAD' })}
          className={`px-2 py-1 rounded text-[11px] font-medium transition-colors ${
            filterHideDead ? 'bg-dead-bg text-dead-fg' : 'text-slate-500 hover:text-slate-300'
          }`}
        >
          Hide Dead
        </button>

        <div className="w-px h-5 bg-slate-800 mx-1" />

        {/* Sort */}
        <select
          value={sortBy}
          onChange={e => dispatch({ type: 'SET_SORT', sortBy: e.target.value as typeof sortBy })}
          className="bg-transparent text-[11px] text-slate-500 focus:text-slate-300 focus:outline-none cursor-pointer"
        >
          <option value="score">Sort: Score ↓</option>
          <option value="name">Sort: Name</option>
          <option value="peers">Sort: Peers ↓</option>
        </select>
      </div>

      {/* ── Main Content ── */}
      <div className="flex-1 flex overflow-hidden">
        {/* Channel Grid */}
        <main className="flex-1 overflow-y-auto p-3">
          {totalChannels === 0 ? (
            /* Empty state */
            <div className="flex flex-col items-center justify-center h-full text-center">
              <span className="text-5xl mb-4 opacity-30">📡</span>
              <h2 className="text-lg font-semibold text-slate-400 mb-2">AceDeck Control Room</h2>
              <p className="text-sm text-slate-600 mb-4 max-w-md">
                ยังไม่มีช่อง — เพิ่ม Source แล้ว Sync หรือใช้ Raw Paste เพื่อนำเข้า Content ID
              </p>
              <div className="flex gap-2">
                <button
                  onClick={() => dispatch({ type: 'SHOW_SOURCES', show: true })}
                  className="btn-primary text-sm"
                >
                  เพิ่ม Sources
                </button>
                <button
                  onClick={() => dispatch({ type: 'LOAD_DEMO' })}
                  className="btn-ghost text-sm border border-slate-700"
                >
                  🧪 Load Demo Mock Dataset
                </button>
              </div>
            </div>
          ) : sortedKeys.length === 0 ? (
            /* No results */
            <div className="flex flex-col items-center justify-center h-64 text-center">
              <p className="text-sm text-slate-600">ไม่พบช่องที่ตรงกับตัวกรอง</p>
            </div>
          ) : (
            /* Channel cards grid (paginated to keep DOM instant) */
            <div>
              <div className="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-2.5">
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
                    onUpdateBanner={(k, url) => dispatch({ type: 'UPDATE_CHANNEL_BANNER', channelKey: k, bannerUrl: url })}
                  />
                ))}
              </div>
              {visibleCount < sortedKeys.length && (
                <div className="flex justify-center py-6">
                  <button
                    onClick={() => setVisibleCount(c => c + 60)}
                    className="btn-ghost border border-slate-700 hover:border-blue-500/50 hover:text-blue-400 text-xs px-4 py-2"
                  >
                    Load More (+60) — showing {visibleCount} of {sortedKeys.length}
                  </button>
                </div>
              )}
            </div>
          )}
        </main>

        {/* Schedule Sidebar (desktop) or mobile overlay */}
        <aside className={`shrink-0 border-l border-slate-800 bg-panel overflow-hidden transition-all ${
          state.showSchedule
            ? 'fixed inset-0 z-40 lg:static lg:w-80 xl:w-96'
            : 'hidden lg:block lg:w-80 xl:w-96'
        }`}>
          {/* Mobile close button */}
          <div className="flex items-center justify-end p-2 lg:hidden border-b border-slate-800">
            <button onClick={() => dispatch({ type: 'SHOW_SCHEDULE', show: false })} className="btn-ghost py-1">
              <IconX className="w-4 h-4" /> ปิด
            </button>
          </div>
          <SchedulePanel
            schedule={store.schedule}
            channels={store.channels}
            settings={store.settings}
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

      {/* ── Sources Modal ── */}
      {state.showSources && (
        <SourcesModal
          sources={store.sources}
          store={store}
          channels={store.channels}
          settings={store.settings}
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

      {/* ── Settings Drawer ── */}
      {state.showSettings && (
        <div className="modal-overlay" onClick={() => dispatch({ type: 'SHOW_SETTINGS', show: false })}>
          <div className="modal-content max-w-sm" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-700">
              <h3 className="text-sm font-semibold">⚙ Settings / ตั้งค่า</h3>
              <button onClick={() => dispatch({ type: 'SHOW_SETTINGS', show: false })} className="p-1 hover:text-slate-200">
                <IconX className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-4">
              <div>
                <label className="text-xs text-slate-500 mb-1 block">Ace Stream Engine Host</label>
                <input
                  className="input font-mono text-xs"
                  value={store.settings.engineHost}
                  onChange={e => dispatch({ type: 'UPDATE_SETTINGS', settings: { engineHost: e.target.value } })}
                />
              </div>
              <div>
                <label className="text-xs text-slate-500 mb-1 block">Port</label>
                <input
                  className="input font-mono text-xs w-28"
                  type="number"
                  value={store.settings.enginePort}
                  onChange={e => dispatch({ type: 'UPDATE_SETTINGS', settings: { enginePort: parseInt(e.target.value) || 6878 } })}
                />
              </div>
              <div>
                <label className="text-xs text-slate-500 mb-1 block">
                  Probe Duration: {store.settings.probeDurationSec}s
                </label>
                <input
                  type="range"
                  min={6}
                  max={15}
                  value={store.settings.probeDurationSec}
                  onChange={e => dispatch({ type: 'UPDATE_SETTINGS', settings: { probeDurationSec: parseInt(e.target.value) } })}
                  className="w-full accent-blue-500"
                />
              </div>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={store.settings.autoPromote}
                  onChange={e => dispatch({ type: 'UPDATE_SETTINGS', settings: { autoPromote: e.target.checked } })}
                  className="rounded"
                />
                <span className="text-sm text-slate-300">Auto-Promote Smoothest ID</span>
              </label>

              <div className="border-t border-slate-700 pt-3">
                <button
                  onClick={() => { dispatch({ type: 'LOAD_DEMO' }); dispatch({ type: 'SHOW_SETTINGS', show: false }); }}
                  className="btn-ghost text-xs border border-slate-700 w-full justify-center"
                >
                  🧪 Load Demo Mock Dataset
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default App;
