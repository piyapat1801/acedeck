/* ── AceDeck Frontend REST API Client ── */

import type {
  AppStore,
  Channel,
  DiscoverResponse,
  EngineStatus,
  ProbeResult,
  ScheduleEvent,
  Source,
  SyncAllResponse,
} from '@/types';

export type ProbeRequestPayload =
  | { streamUrl: string; protocol: 'hls' }
  | { cid: string; streamKind: 'content_id' | 'infohash' };

export interface EnginePlayResponse {
  ok?: boolean;
  dead?: boolean;
  player?: string;
  resolvedAs?: string;
  error?: string;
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
  status: 'ok' | 'timeout' | 'error';
  count: number;
  error?: string;
}

export interface ScheduleSyncResponse {
  events?: ScheduleEvent[];
  feedResults?: ScheduleFeedResult[];
}

export interface CurateStoreResponse {
  channels?: Record<string, Channel>;
  schedule?: ScheduleEvent[];
  stats?: {
    purged?: number;
  };
}

export async function fetchStore(signal?: AbortSignal): Promise<AppStore> {
  const res = await fetch('/api/store', { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function postStore(
  store: AppStore,
  options?: { keepalive?: boolean; signal?: AbortSignal }
): Promise<Response> {
  return fetch('/api/store', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(store),
    keepalive: options?.keepalive,
    signal: options?.signal,
  });
}

export async function fetchEngineStatus(signal?: AbortSignal): Promise<EngineStatus> {
  const res = await fetch('/api/engine/status', { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function playInEngine(
  cid: string,
  streamKind: 'content_id' | 'infohash'
): Promise<EnginePlayResponse | null> {
  const res = await fetch('/api/engine/play', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cid, streamKind }),
  });
  const data = await res.json().catch(() => null);
  if (data && typeof data === 'object') {
    return data as EnginePlayResponse;
  }
  return res.ok ? null : { ok: false, error: `HTTP ${res.status}` };
}

export async function syncAllSources(): Promise<SyncAllResponse> {
  const res = await fetch('/api/sources/sync-all', { method: 'POST' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function syncSingleSource(sourceId: string): Promise<SyncOneResponse> {
  const res = await fetch(`/api/sources/sync/${encodeURIComponent(sourceId)}`, { method: 'POST' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function syncSchedule(): Promise<ScheduleSyncResponse> {
  const res = await fetch('/api/schedule/sync', { method: 'POST' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function curateStore(purgeJunk = true): Promise<CurateStoreResponse> {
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
  const res = await fetch('/api/probe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function discoverChannels(
  query: string,
  signal?: AbortSignal
): Promise<Partial<DiscoverResponse>> {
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
    throw new Error(msg);
  }
  return res.json();
}

export async function fetchPresets(): Promise<Source[]> {
  const res = await fetch('/api/presets');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}
