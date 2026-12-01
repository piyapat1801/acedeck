/* ── AceDeck — Broadcast Control Room ── */

import React, { useReducer, useEffect, useCallback, useRef, useState, useMemo } from 'react';
import type {
  AppStore, Channel, CurationFilterMode,
  ScheduleEvent, Source, SyncAllResponse, ProbeResult,
} from './types';
import { CATEGORIES } from './types';
import { categorizeChannel, generateChannelKey, normalizeChannelName } from './utils/categorizer';
import { curateChannel, getChannelCuration, TIER_ORDER, getHealthPriority } from './utils/curator';
import { buildSmoothM3U, buildSingleChannelM3U, downloadM3U, isHLSStream, isInfohashStream } from './utils/m3u';
import { storeReducer, defaultState } from './state/storeReducer';
import { ChannelCard } from './components/ChannelCard';
import { SchedulePanel } from './components/SchedulePanel';
import { SourcesModal } from './components/SourcesModal';
import {
  IconEngine, IconSync, IconProbe, IconSearch, IconSettings, IconStop,
  IconX, IconCalendar,
} from './components/Icons';

/* ── App ── */

interface QueueItem {
  channelKey: string;
  cidIndex: number;
  cid: string;
  streamUrl?: string;
  protocol?: string;
  streamKind?: 'content_id' | 'infohash';
}

const App: React.FC = () => {
  const [state, dispatch] = useReducer(storeReducer, defaultState);
  const { store, engine, activeCategory, curationMode, searchQuery, filterSmooth, filterHideDead, sortBy } = state;
  const searchRef = useRef<HTMLInputElement>(null);

  // Test queue state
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

  // Reset pagination when filters/tab/search change
  useEffect(() => {
    setVisibleCount(60);
  }, [activeCategory, curationMode, searchQuery, filterSmooth, filterHideDead, sortBy]);

  /* ── Load store on mount ── */
  useEffect(() => {
    fetch('/api/store')
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(data => {
        skipNextSaveRef.current = true;
        dispatch({ type: 'SET_STORE', store: data });
        requestAnimationFrame(() => { isHydrated.current = true; });
      })
      .catch(() => { isHydrated.current = true; });
  }, []);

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
      } catch {}
    }
  }, []);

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
      }).catch(() => {});
    }, 1000);
  }, [store]);

  useEffect(() => {
    return () => {
      clearTimeout(saveTimer.current);
      batchAbortRef.current?.abort();
    };
  }, []);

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
      if (!res.ok) return;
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
    } catch {} finally {
      setSyncing(false);
    }
  }, [flushStoreNow]);

  /* ── Sync Live Sports Schedule ── */
  const handleSyncSchedule = useCallback(async () => {
    setSyncingSchedule(true);
    try {
      await flushStoreNow();
      const res = await fetch('/api/schedule/sync', { method: 'POST' });
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.events)) {
        skipNextSaveRef.current = true;
        dispatch({ type: 'SET_SCHEDULE', schedule: data.events });
      }
    } catch {} finally {
      setSyncingSchedule(false);
    }
  }, [flushStoreNow]);

  /* ── Purge Junk Channels from Store ── */
  const handlePurgeJunk = useCallback(async () => {
    try {
      await flushStoreNow();
      const res = await fetch('/api/store/curate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ purgeJunk: true }),
      });
      if (!res.ok) return null;
      const data = await res.json();
      skipNextSaveRef.current = true;
      if (data.channels) dispatch({ type: 'SET_CHANNELS', channels: data.channels });
      if (Array.isArray(data.schedule)) dispatch({ type: 'SET_SCHEDULE', schedule: data.schedule });
      return {
        purged: data.stats?.purged ?? 0,
        remaining: Object.keys(data.channels || {}).length,
      };
    } catch {
      return null;
    }
  }, [flushStoreNow]);

  /* ── Sync One ── */
  const handleSyncOne = useCallback(async (sourceId: string) => {
    try {
      await flushStoreNow();
      const res = await fetch(`/api/sources/sync/${sourceId}`, { method: 'POST' });
      if (!res.ok) return;
      const data = await res.json();
      skipNextSaveRef.current = true;
      if (data.channels) dispatch({ type: 'SET_CHANNELS', channels: data.channels });
      if (Array.isArray(data.schedule)) dispatch({ type: 'SET_SCHEDULE', schedule: data.schedule });
      if (Array.isArray(data.sources)) {
        dispatch({ type: 'SET_SOURCES', sources: data.sources });
      } else {
        const storeRes = await fetch('/api/store').then(r => r.json());
        if (Array.isArray(storeRes.sources)) dispatch({ type: 'SET_SOURCES', sources: storeRes.sources });
      }
    } catch {}
  }, [flushStoreNow]);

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
  const testSingleId = useCallback(async (
    cidOrKey: string,
    opts?: { streamUrl?: string; protocol?: string; streamKind?: 'content_id' | 'infohash'; channelKey?: string; cidIndex?: number }
  ) => {
    setTestingCid(cidOrKey);
    const isHLS = opts?.protocol === 'hls' || (!cidOrKey && !!opts?.streamUrl);
    try {
      const payload = isHLS && opts?.streamUrl
        ? { streamUrl: opts.streamUrl, protocol: 'hls' }
        : { cid: cidOrKey, streamKind: opts?.streamKind || 'content_id' };

      const res = await fetch('/api/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) return;
      const data: ProbeResult = await res.json();
      if (!data?.telemetry) return;

      // Prefer exact (channelKey, cidIndex) if provided; otherwise scan channels
      if (opts?.channelKey !== undefined && opts?.cidIndex !== undefined) {
        dispatch({ type: 'UPDATE_PROBE', channelKey: opts.channelKey, cidIndex: opts.cidIndex, telemetry: data.telemetry });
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
    } catch {} finally {
      setTestingCid(null);
    }
  }, [maybeAutoPromote]);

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

    const payload = isHLS && item.streamUrl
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
        dispatch({ type: 'UPDATE_PROBE', channelKey: item.channelKey, cidIndex: item.cidIndex, telemetry: data.telemetry });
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
  const handleImportPaste = useCallback((items: { cid: string; label: string }[]) => {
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
  }, []);

  /* ── Export M3U (supports HLS + infohash + content_id) ── */
  const exportM3U = useCallback(() => {
    const m3u = buildSmoothM3U(store.channels, store.settings);
    downloadM3U(m3u, `acedeck-smooth-${new Date().toISOString().slice(0, 10)}.m3u`);
  }, [store.channels, store.settings]);

  /* ── Restore Verified Presets ── */
  const handleRestorePresets = useCallback(async () => {
    try {
      const res = await fetch('/api/presets');
      if (!res.ok) return;
      const presets: Source[] = await res.json();
      for (const preset of presets) {
        if (!storeRef.current.sources.find(s => s.url === preset.url)) {
          dispatch({ type: 'ADD_SOURCE', source: preset });
        }
      }
    } catch {}
  }, []);

  /* ── Play channel (via Engine API for Ace Stream, or direct URL for HLS) ── */
  const playChannel = useCallback(async (channelKey: string) => {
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
        if (data?.ok || data?.dead) return;
      } catch {}
    }
    if (isInfohash) {
      const m3u = buildSingleChannelM3U(ch.canonicalName, primary, store.settings);
      downloadM3U(m3u, `${ch.canonicalName.replace(/[^a-zA-Z0-9]/g, '_')}.m3u`);
    } else {
      window.open(`acestream://${primary.cid}`, '_blank');
    }
  }, [store.channels, store.settings, engine.online]);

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

        // Health filters (use rating so dead HLS with score 25-35 is properly hidden)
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

  const hasVisibleHLS = useMemo(() => {
    return sortedKeys.slice(0, visibleCount).some(key => {
      const ch = filteredChannels[key];
      const primary = ch?.ids.find(id => id.isPrimary) || ch?.ids[0];
      return primary ? isHLSStream(primary) : false;
    });
  }, [sortedKeys, visibleCount, filteredChannels]);

  /* ── Test visible channels (supports HLS even when engine is offline) ── */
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
              disabled={(!engine.online && !hasVisibleHLS) || sortedKeys.length === 0}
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
