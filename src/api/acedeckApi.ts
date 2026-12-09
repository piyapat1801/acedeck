/* ── AceDeck Frontend REST API Client ── */

import type {
  AppStore,
  Channel,
  DiscoverResponse,
  DiscoverSourceSummary,
  EngineStatus,
  PreferredPlayer,
  ProbeResult,
  ScheduleEvent,
  Source,
  SyncAllResponse,
} from '@/types';
import { isNativePlatform } from '@/native/platform';

let standalonePromise: Promise<typeof import('@/native/standaloneBackend')> | null = null;
function getStandaloneBackend() {
  if (!standalonePromise) {
    standalonePromise = import('@/native/standaloneBackend');
  }
  return standalonePromise;
}

export type ProbeRequestPayload =
  | { streamUrl: string; protocol: 'hls' }
  | { cid: string; streamKind: 'content_id' | 'infohash' };

export interface EnginePlayResponse {
  ok?: boolean;
  dead?: boolean;
  reason?: string;
  player?: string;
  resolvedAs?: string;
  peers?: number;
  speedKbps?: number;
  error?: string;
}

export interface EngineSettingsInfo {
  online: boolean;
  version: string | null;
  platform: string | null;
  supported: boolean;
  currentSettings: Record<string, unknown> | null;
  recommended: {
    liveBufferSec: number;
    vodBufferSec: number;
    diskCacheGb: number;
    uploadLimitPct: number;
    port: number;
  };
}

export interface ApplyEngineSettingsResponse {
  ok: boolean;
  supported: boolean;
  applied?: { liveBufferSec: number; vodBufferSec?: number };
  error?: string;
}

export interface FindBackupsResponse {
  ok: boolean;
  channelKey: string;
  added: number;
  matchedCount: number;
  totalIds: number;
  channel: Channel;
  channels: Record<string, Channel>;
  sources?: DiscoverSourceSummary[];
}

export interface SyncAllExtendedResponse extends SyncAllResponse {
  localEngineCount?: number;
  localConfigCount?: number;
  localConfigResults?: {
    sourceId: string;
    name?: string;
    status: 'ok' | 'timeout' | 'error';
    extractedCount: number;
    error?: string;
  }[];
  localConfigError?: string | null;
  prunedStreams?: number;
  prunedChannels?: number;
}

export interface LocalSourceSummary {
  id: string;
  name: string;
  type: string;
  enabled: boolean;
  validUrl: boolean;
  hasPattern: boolean;
  lastSyncStatus?: string | null;
  lastSyncAt?: string | null;
  extractedCount?: number;
  lastSyncError?: string | null;
}

export interface LocalSourcesStatusResponse {
  ok?: boolean;
  exists: boolean;
  error: string | null;
  count: number;
  enabledCount: number;
  lastSyncAt: string | null;
  sources: LocalSourceSummary[];
}

export interface SyncOneResponse {
  result?: {
    sourceId?: string;
    status?: string;
    extractedCount?: number;
    error?: string;
  };
  channels?: Record<string, Channel>;
  schedule?: ScheduleEvent[];
  sources?: Source[];
}

export interface ScheduleFeedResult {
  league: string;
  status: 'ok' | 'timeout' | 'error' | (string & {});
  count: number;
  error?: string;
}

export interface ScheduleSyncResponse {
  events?: ScheduleEvent[];
  feedResults?: ScheduleFeedResult[];
  lastScheduleSyncAt?: string;
}

export interface CurateStoreResponse {
  channels?: Record<string, Channel>;
  schedule?: ScheduleEvent[];
  stats?: {
    purged?: number;
  };
}

export async function fetchStore(signal?: AbortSignal): Promise<AppStore> {
  if (isNativePlatform()) {
    return (await getStandaloneBackend()).standaloneFetchStore();
  }
  const res = await fetch('/api/store', { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const EMPTY_LOCAL_SOURCES: LocalSourcesStatusResponse = {
  exists: false,
  error: null,
  count: 0,
  enabledCount: 0,
  lastSyncAt: null,
  sources: [],
};

export async function fetchLocalSources(): Promise<LocalSourcesStatusResponse> {
  if (isNativePlatform()) {
    return { ...EMPTY_LOCAL_SOURCES, sources: [], ok: true };
  }
  try {
    const res = await fetch('/api/sources/local');
    if (!res.ok) {
      return { ...EMPTY_LOCAL_SOURCES, sources: [], ok: false };
    }
    const data = (await res.json()) as Partial<LocalSourcesStatusResponse> | null;
    if (!data || typeof data !== 'object' || !Array.isArray(data.sources)) {
      return { ...EMPTY_LOCAL_SOURCES, sources: [], ok: false };
    }
    return { ...(data as LocalSourcesStatusResponse), ok: true };
  } catch {
    return { ...EMPTY_LOCAL_SOURCES, sources: [], ok: false };
  }
}

export async function postStore(
  store: AppStore,
  options?: { keepalive?: boolean; signal?: AbortSignal }
): Promise<Response> {
  if (isNativePlatform()) {
    return (await getStandaloneBackend()).standalonePostStore(store);
  }
  return fetch('/api/store', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(store),
    keepalive: options?.keepalive,
    signal: options?.signal,
  });
}

export async function fetchEngineStatus(signal?: AbortSignal): Promise<EngineStatus> {
  if (isNativePlatform()) {
    return (await getStandaloneBackend()).standaloneFetchEngineStatus(signal);
  }
  const res = await fetch('/api/engine/status', { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function fetchEngineSettings(): Promise<EngineSettingsInfo> {
  if (isNativePlatform()) {
    return (await getStandaloneBackend()).standaloneFetchEngineSettings();
  }
  const res = await fetch('/api/engine/settings');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function applyEngineSettings(payload: {
  liveBufferSec: number;
  vodBufferSec?: number;
}): Promise<ApplyEngineSettingsResponse> {
  if (isNativePlatform()) {
    return (await getStandaloneBackend()).standaloneApplyEngineSettings(payload);
  }
  const res = await fetch('/api/engine/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function playInEngine(
  cid: string,
  streamKind: 'content_id' | 'infohash',
  preferredPlayer?: PreferredPlayer,
  title?: string,
  signal?: AbortSignal
): Promise<EnginePlayResponse | null> {
  if (isNativePlatform()) {
    return (await getStandaloneBackend()).standalonePlayInEngine(cid, streamKind, preferredPlayer, title, signal);
  }
  const res = await fetch('/api/engine/play', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      cid,
      streamKind,
      ...(preferredPlayer && preferredPlayer !== 'auto' ? { preferredPlayer } : {}),
    }),
    signal,
  });
  const data = await res.json().catch(() => null);
  if (data && typeof data === 'object') {
    return data as EnginePlayResponse;
  }
  return res.ok ? null : { ok: false, error: `HTTP ${res.status}` };
}

export async function findChannelBackups(channelKey: string): Promise<FindBackupsResponse> {
  if (isNativePlatform()) {
    return (await getStandaloneBackend()).standaloneFindChannelBackups(channelKey);
  }
  const res = await fetch(`/api/channels/${encodeURIComponent(channelKey)}/find-backups`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function discoverChannels(
  query: string,
  signal?: AbortSignal
): Promise<Partial<DiscoverResponse>> {
  if (isNativePlatform()) {
    return (await getStandaloneBackend()).standaloneDiscoverChannels(query, signal);
  }
  const res = await fetch('/api/discover', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
    signal,
  });
  if (!res.ok) {
    const errPayload = await res.json().catch(() => null);
    const msg =
      (errPayload && typeof errPayload.error === 'string' && errPayload.error) ||
      `HTTP ${res.status}`;
    const err = new Error(msg) as Error & { isHttpError?: boolean };
    err.isHttpError = true;
    throw err;
  }
  return (await res.json()) as Partial<DiscoverResponse>;
}

export async function syncAllSources(): Promise<SyncAllExtendedResponse> {
  if (isNativePlatform()) {
    return (await getStandaloneBackend()).standaloneSyncAllSources();
  }
  const res = await fetch('/api/sources/sync-all', { method: 'POST' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function syncSingleSource(sourceId: string): Promise<SyncOneResponse> {
  if (isNativePlatform()) {
    return (await getStandaloneBackend()).standaloneSyncSingleSource(sourceId);
  }
  const res = await fetch(`/api/sources/sync/${encodeURIComponent(sourceId)}`, { method: 'POST' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function syncSchedule(): Promise<ScheduleSyncResponse> {
  if (isNativePlatform()) {
    return (await getStandaloneBackend()).standaloneSyncSchedule();
  }
  const res = await fetch('/api/schedule/sync', { method: 'POST' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function curateStore(purgeJunk = true): Promise<CurateStoreResponse> {
  if (isNativePlatform()) {
    return (await getStandaloneBackend()).standaloneCurateStore(purgeJunk);
  }
  const res = await fetch('/api/store/curate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ purgeJunk }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function probeStreamApi(
  payload: ProbeRequestPayload,
  signal?: AbortSignal
): Promise<ProbeResult> {
  if (isNativePlatform()) {
    return (await getStandaloneBackend()).standaloneProbeStream(payload, signal);
  }
  const res = await fetch('/api/probe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function fetchPresets(): Promise<Source[]> {
  if (isNativePlatform()) {
    return (await getStandaloneBackend()).standaloneFetchPresets();
  }
  const res = await fetch('/api/presets');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}
