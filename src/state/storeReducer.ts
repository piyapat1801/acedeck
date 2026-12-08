/* ── AceDeck Application State & Pure Reducer ── */

import type {
  AppStore,
  CategoryKey,
  Channel,
  CurationFilterMode,
  EngineStatus,
  ScheduleEvent,
  Settings,
  Source,
  TelemetryResult,
} from '../types';
import { generateDemoData } from '../types';
import { curateChannel } from '../utils/curator';
import {
  isAllowedEngineHost,
  isPlainObject,
  sanitizeChannelsMap,
  sanitizeHiddenChannels,
} from '../../shared/validation.mjs';

export interface AppState {
  store: AppStore;
  engine: EngineStatus;
  activeCategory: CategoryKey;
  activeSourceFilter: string | null;
  curationMode: CurationFilterMode;
  searchQuery: string;
  filterSmooth: boolean;
  filterUltraHd: boolean;
  filterHideDead: boolean;
  sortBy: 'score' | 'name' | 'peers';
  showSources: boolean;
  showSettings: boolean;
  showSchedule: boolean;
}

export type Action =
  | { type: 'SET_STORE'; store: AppStore }
  | { type: 'SET_ENGINE'; engine: EngineStatus }
  | { type: 'SET_CATEGORY'; category: CategoryKey }
  | { type: 'SET_SOURCE_FILTER'; sourceId: string | null }
  | { type: 'SET_CURATION_MODE'; mode: CurationFilterMode }
  | { type: 'SET_SEARCH'; query: string }
  | { type: 'TOGGLE_SMOOTH' }
  | { type: 'TOGGLE_ULTRA_HD' }
  | { type: 'TOGGLE_HIDE_DEAD' }
  | { type: 'SET_SORT'; sortBy: 'score' | 'name' | 'peers' }
  | { type: 'UPDATE_PROBE'; channelKey: string; cidIndex: number; telemetry: TelemetryResult }
  | { type: 'UPDATE_STREAM_KIND'; channelKey: string; cidIndex: number; streamKind: 'content_id' | 'infohash' }
  | { type: 'RECORD_PLAY_FAILURE'; channelKey: string; cidIndex: number; reason?: string }
  | { type: 'SET_CHANNELS'; channels: Record<string, Channel>; unhidePresent?: boolean }
  | { type: 'SET_SCHEDULE'; schedule: ScheduleEvent[]; lastScheduleSyncAt?: string }
  | { type: 'TOGGLE_FAVORITE'; channelKey: string }
  | { type: 'PIN_PRIMARY'; channelKey: string; cidIndex: number }
  | { type: 'PROMOTE'; channelKey: string; cidIndex: number }
  | { type: 'UPDATE_CHANNEL_BANNER'; channelKey: string; bannerUrl: string | undefined }
  | { type: 'SET_MANUAL_CATEGORY'; channelKey: string; category: CategoryKey | null }
  | { type: 'HIDE_CHANNEL'; channelKey: string }
  | { type: 'UNHIDE_CHANNEL'; channelKey: string }
  | { type: 'UNHIDE_ALL_CHANNELS' }
  | { type: 'SET_SOURCES'; sources: Source[] }
  | { type: 'ADD_SOURCE'; source: Source }
  | { type: 'REMOVE_SOURCE'; id: string }
  | { type: 'TOGGLE_SOURCE'; id: string }
  | { type: 'ADD_EVENT'; event: ScheduleEvent }
  | { type: 'UPDATE_EVENT'; event: ScheduleEvent }
  | { type: 'REMOVE_EVENT'; id: string }
  | { type: 'BULK_EVENTS'; events: ScheduleEvent[] }
  | { type: 'UPDATE_SETTINGS'; settings: Partial<Settings> }
  | { type: 'SHOW_SOURCES'; show: boolean }
  | { type: 'SHOW_SETTINGS'; show: boolean }
  | { type: 'SHOW_SCHEDULE'; show: boolean }
  | { type: 'RESET_FILTERS' }
  | { type: 'LOAD_DEMO' };

export const defaultStore: AppStore = {
  settings: {
    engineHost: '127.0.0.1',
    enginePort: 6878,
    probeDurationSec: 10,
    autoPromote: true,
    preferredPlayer: 'auto',
    vlcNetworkCachingMs: 5000,
    autoSyncIntervalHours: 3,
  },
  sources: [],
  channels: {},
  schedule: [],
  hiddenChannels: {},
};

export const defaultState: AppState = {
  store: defaultStore,
  engine: { online: false, version: null, host: '127.0.0.1', port: 6878 },
  activeCategory: 'all',
  activeSourceFilter: null,
  curationMode: 'curated',
  searchQuery: '',
  filterSmooth: false,
  filterUltraHd: false,
  filterHideDead: false,
  sortBy: 'score',
  showSources: false,
  showSettings: false,
  showSchedule: false,
};

export function storeReducer(state: AppState, action: Action): AppState {
  const s = { ...state, store: { ...state.store } };

  switch (action.type) {
    case 'SET_STORE': {
      const rawSettings: Record<string, unknown> = isPlainObject(action.store?.settings)
        ? action.store.settings
        : {};
      const safeSettings: Settings = {
        engineHost:
          typeof rawSettings.engineHost === 'string' && isAllowedEngineHost(rawSettings.engineHost)
            ? rawSettings.engineHost.trim()
            : defaultStore.settings.engineHost,
        enginePort:
          typeof rawSettings.enginePort === 'number' &&
          Number.isInteger(rawSettings.enginePort) &&
          rawSettings.enginePort >= 1 &&
          rawSettings.enginePort <= 65535
            ? rawSettings.enginePort
            : defaultStore.settings.enginePort,
        probeDurationSec:
          typeof rawSettings.probeDurationSec === 'number' &&
          Number.isFinite(rawSettings.probeDurationSec) &&
          rawSettings.probeDurationSec >= 1 &&
          rawSettings.probeDurationSec <= 60
            ? rawSettings.probeDurationSec
            : defaultStore.settings.probeDurationSec,
        autoPromote:
          typeof rawSettings.autoPromote === 'boolean'
            ? rawSettings.autoPromote
            : defaultStore.settings.autoPromote,
        preferredPlayer:
          rawSettings.preferredPlayer === 'auto' ||
          rawSettings.preferredPlayer === 'aceplayer' ||
          rawSettings.preferredPlayer === 'vlc'
            ? rawSettings.preferredPlayer
            : defaultStore.settings.preferredPlayer,
        vlcNetworkCachingMs:
          typeof rawSettings.vlcNetworkCachingMs === 'number' &&
          Number.isFinite(rawSettings.vlcNetworkCachingMs) &&
          rawSettings.vlcNetworkCachingMs >= 500 &&
          rawSettings.vlcNetworkCachingMs <= 30000
            ? rawSettings.vlcNetworkCachingMs
            : defaultStore.settings.vlcNetworkCachingMs,
        autoSyncIntervalHours:
          typeof rawSettings.autoSyncIntervalHours === 'number' &&
          Number.isFinite(rawSettings.autoSyncIntervalHours) &&
          rawSettings.autoSyncIntervalHours >= 0 &&
          rawSettings.autoSyncIntervalHours <= 72
            ? rawSettings.autoSyncIntervalHours
            : defaultStore.settings.autoSyncIntervalHours,
      };
      const safeChannels = sanitizeChannelsMap<Record<string, Channel>>(action.store?.channels);
      const safeHidden = sanitizeHiddenChannels(action.store?.hiddenChannels);
      const safeSources = Array.isArray(action.store?.sources)
        ? (action.store.sources.filter(isPlainObject) as unknown as Source[])
        : [];
      const safeSchedule = Array.isArray(action.store?.schedule)
        ? (action.store.schedule.filter(isPlainObject) as unknown as ScheduleEvent[])
        : [];
      const safeLastScheduleSyncAt =
        action.store?.lastScheduleSyncAt === null ||
        (typeof action.store?.lastScheduleSyncAt === 'string' &&
          action.store.lastScheduleSyncAt.length <= 64)
          ? action.store.lastScheduleSyncAt
          : undefined;
      return {
        ...state,
        store: {
          ...defaultStore,
          ...(typeof action.store?.storeVersion === 'number'
            ? { storeVersion: action.store.storeVersion }
            : {}),
          ...(safeLastScheduleSyncAt !== undefined
            ? { lastScheduleSyncAt: safeLastScheduleSyncAt }
            : {}),
          settings: safeSettings,
          sources: safeSources,
          channels: safeChannels,
          schedule: safeSchedule,
          hiddenChannels: safeHidden,
        },
      };
    }
    case 'SET_ENGINE':
      return { ...state, engine: action.engine };
    case 'SET_CATEGORY':
      return { ...state, activeCategory: action.category, activeSourceFilter: null };
    case 'SET_SOURCE_FILTER':
      return {
        ...state,
        activeSourceFilter: action.sourceId,
        ...(action.sourceId ? { activeCategory: 'all' as CategoryKey } : {}),
      };
    case 'SET_CURATION_MODE':
      return { ...state, curationMode: action.mode };
    case 'SET_SCHEDULE':
      s.store.schedule = action.schedule;
      if (action.lastScheduleSyncAt) {
        s.store.lastScheduleSyncAt = action.lastScheduleSyncAt;
      }
      return s;
    case 'SET_SEARCH':
      return { ...state, searchQuery: action.query };
    case 'TOGGLE_SMOOTH':
      return { ...state, filterSmooth: !state.filterSmooth };
    case 'TOGGLE_ULTRA_HD':
      return { ...state, filterUltraHd: !state.filterUltraHd };
    case 'TOGGLE_HIDE_DEAD':
      return { ...state, filterHideDead: !state.filterHideDead };
    case 'SET_SORT':
      return { ...state, sortBy: action.sortBy };
    case 'RESET_FILTERS':
      return {
        ...state,
        activeCategory: 'all',
        activeSourceFilter: null,
        curationMode: 'curated',
        searchQuery: '',
        filterSmooth: false,
        filterUltraHd: false,
        filterHideDead: false,
      };

    case 'UPDATE_PROBE': {
      if (!Object.prototype.hasOwnProperty.call(s.store.channels, action.channelKey)) return state;
      const existing = s.store.channels[action.channelKey];
      if (!existing || !Array.isArray(existing.ids)) return state;
      if (action.cidIndex < 0 || action.cidIndex >= existing.ids.length) return state;

      const ids = [...existing.ids];
      const prevId = ids[action.cidIndex];
      const nextFailCount =
        action.telemetry.rating === 'dead'
          ? (typeof prevId.failCount === 'number' ? prevId.failCount : 0) + 1
          : 0;
      ids[action.cidIndex] = {
        ...prevId,
        lastProbe: action.telemetry,
        failCount: nextFailCount,
      };
      const updated: Channel = { ...existing, ids };
      const { tier, curationScore } = curateChannel(updated);
      updated.tier = tier;
      updated.curationScore = curationScore;

      s.store.channels = { ...s.store.channels, [action.channelKey]: updated };
      return s;
    }

    case 'UPDATE_STREAM_KIND': {
      if (!Object.prototype.hasOwnProperty.call(s.store.channels, action.channelKey)) return state;
      const existing = s.store.channels[action.channelKey];
      if (!existing || !Array.isArray(existing.ids)) return state;
      if (action.cidIndex < 0 || action.cidIndex >= existing.ids.length) return state;

      const prevId = existing.ids[action.cidIndex];
      if (prevId.streamKind === action.streamKind) return state;

      const ids = [...existing.ids];
      ids[action.cidIndex] = { ...prevId, streamKind: action.streamKind };
      s.store.channels = {
        ...s.store.channels,
        [action.channelKey]: { ...existing, ids },
      };
      return s;
    }

    case 'RECORD_PLAY_FAILURE': {
      if (!Object.prototype.hasOwnProperty.call(s.store.channels, action.channelKey)) return state;
      const existing = s.store.channels[action.channelKey];
      if (!existing || !Array.isArray(existing.ids)) return state;
      if (action.cidIndex < 0 || action.cidIndex >= existing.ids.length) return state;

      const ids = [...existing.ids];
      const prevId = ids[action.cidIndex];
      const nextFailCount = (typeof prevId.failCount === 'number' ? prevId.failCount : 0) + 1;
      ids[action.cidIndex] = {
        ...prevId,
        failCount: nextFailCount,
        lastProbe: {
          score: 0,
          rating: 'dead',
          startupMs: null,
          avgSpeedKbps: 0,
          peakSpeedKbps: 0,
          minSpeedKbps: 0,
          peers: 0,
          rebufferCount: 0,
          finalStatus: action.reason || 'play-offline',
          testedAt: new Date().toISOString(),
        },
      };
      const updated: Channel = { ...existing, ids };
      const { tier, curationScore } = curateChannel(updated);
      updated.tier = tier;
      updated.curationScore = curationScore;

      s.store.channels = { ...s.store.channels, [action.channelKey]: updated };
      return s;
    }

    case 'SET_CHANNELS': {
      s.store.channels = action.channels;
      if (action.unhidePresent && s.store.hiddenChannels) {
        const nextHidden = { ...s.store.hiddenChannels };
        let changed = false;
        for (const key of Object.keys(action.channels)) {
          if (Object.prototype.hasOwnProperty.call(nextHidden, key)) {
            delete nextHidden[key];
            changed = true;
          }
        }
        if (changed) s.store.hiddenChannels = nextHidden;
      }
      return s;
    }

    case 'TOGGLE_FAVORITE': {
      if (!Object.prototype.hasOwnProperty.call(s.store.channels, action.channelKey)) return state;
      const existing = s.store.channels[action.channelKey];
      if (!existing) return state;
      s.store.channels = {
        ...s.store.channels,
        [action.channelKey]: { ...existing, favorite: !existing.favorite },
      };
      return s;
    }

    case 'UPDATE_CHANNEL_BANNER': {
      if (!Object.prototype.hasOwnProperty.call(s.store.channels, action.channelKey)) return state;
      const existing = s.store.channels[action.channelKey];
      if (!existing) return state;
      s.store.channels = {
        ...s.store.channels,
        [action.channelKey]: { ...existing, bannerUrl: action.bannerUrl },
      };
      return s;
    }

    case 'SET_MANUAL_CATEGORY': {
      if (!Object.prototype.hasOwnProperty.call(s.store.channels, action.channelKey)) return state;
      const existing = s.store.channels[action.channelKey];
      if (!existing) return state;
      const nextManual =
        action.category && action.category !== 'all' && action.category !== 'favorites'
          ? action.category
          : null;
      const updated: Channel = { ...existing, manualCategory: nextManual };
      const { tier, curationScore } = curateChannel(updated);
      updated.tier = tier;
      updated.curationScore = curationScore;
      s.store.channels = {
        ...s.store.channels,
        [action.channelKey]: updated,
      };
      return s;
    }

    case 'HIDE_CHANNEL': {
      if (!Object.prototype.hasOwnProperty.call(s.store.channels, action.channelKey)) return state;
      const existing = s.store.channels[action.channelKey];
      if (!existing) return state;
      const nextChannels = { ...s.store.channels };
      delete nextChannels[action.channelKey];
      s.store.channels = nextChannels;
      s.store.hiddenChannels = {
        ...(s.store.hiddenChannels || {}),
        [action.channelKey]: existing.canonicalName,
      };
      return s;
    }

    case 'UNHIDE_CHANNEL': {
      const currentHidden = s.store.hiddenChannels || {};
      if (!Object.prototype.hasOwnProperty.call(currentHidden, action.channelKey)) return state;
      const nextHidden = { ...currentHidden };
      delete nextHidden[action.channelKey];
      s.store.hiddenChannels = nextHidden;
      return s;
    }

    case 'UNHIDE_ALL_CHANNELS': {
      s.store.hiddenChannels = {};
      return s;
    }

    case 'PIN_PRIMARY': {
      if (!Object.prototype.hasOwnProperty.call(s.store.channels, action.channelKey)) return state;
      const existing = s.store.channels[action.channelKey];
      if (!existing || !Array.isArray(existing.ids)) return state;
      if (action.cidIndex < 0 || action.cidIndex >= existing.ids.length) return state;

      const ids = existing.ids.map((id, i) => ({
        ...id,
        isPinned: i === action.cidIndex ? !id.isPinned : id.isPinned,
      }));
      s.store.channels = { ...s.store.channels, [action.channelKey]: { ...existing, ids } };
      return s;
    }

    case 'PROMOTE': {
      if (!Object.prototype.hasOwnProperty.call(s.store.channels, action.channelKey)) return state;
      const existing = s.store.channels[action.channelKey];
      if (!existing || !Array.isArray(existing.ids)) return state;
      if (action.cidIndex < 0 || action.cidIndex >= existing.ids.length) return state;

      const ids = existing.ids.map((id, i) => ({
        ...id,
        isPrimary: i === action.cidIndex,
        isPinned: i === action.cidIndex ? id.isPinned : false,
      }));
      const updated: Channel = { ...existing, ids };
      const { tier, curationScore } = curateChannel(updated);
      updated.tier = tier;
      updated.curationScore = curationScore;

      s.store.channels = { ...s.store.channels, [action.channelKey]: updated };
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
    case 'UPDATE_EVENT':
      s.store.schedule = s.store.schedule.map(ev =>
        ev.id === action.event.id ? { ...ev, ...action.event } : ev
      );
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
      s.store.hiddenChannels = {};
      return s;
    }

    default:
      return state;
  }
}
