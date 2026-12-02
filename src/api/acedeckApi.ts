/* ── AceDeck Frontend REST API Client ── */

import type {
  AppStore,
  Channel,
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

export interface ScheduleSyncResponse {
  events?: ScheduleEvent[];
}

export interface CurateStoreResponse {
  channels?: Record<string, Channel>;
  schedule?: ScheduleEvent[];
  stats?: {
    purged?: number;
  };
}

export async function fetchStore(): Promise<AppStore> {
  const res = await fetch('/api/store');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function postStore(store: AppStore): Promise<Response> {
  return fetch('/api/store', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(store),
  });
}

export async function fetchEngineStatus(): Promise<EngineStatus> {
  const res = await fetch('/api/engine/status');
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
  return res.ok ? res.json() : null;
}

export async function syncAllSources(): Promise<SyncAllResponse> {
  const res = await fetch('/api/sources/sync-all', { method: 'POST' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function syncSingleSource(sourceId: string): Promise<SyncOneResponse> {
  const res = await fetch(`/api/sources/sync/${sourceId}`, { method: 'POST' });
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

export async function fetchPresets(): Promise<Source[]> {
  const res = await fetch('/api/presets');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}
