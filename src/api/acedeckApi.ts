/* ── AceDeck Frontend REST API Client ── */

import type {
  AppStore,
  Channel,
  DiscoverSourceSummary,
  EngineStatus,
  PreferredPlayer,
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
  prunedStreams?: number;
  prunedChannels?: number;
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
  feedResults?: { league: string; status: string; count: number; error?: string }[];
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

export async function fetchEngineSettings(): Promise<EngineSettingsInfo> {
  const res = await fetch('/api/engine/settings');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function applyEngineSettings(payload: {
  liveBufferSec: number;
  vodBufferSec?: number;
}): Promise<ApplyEngineSettingsResponse> {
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
  preferredPlayer?: PreferredPlayer
): Promise<EnginePlayResponse | null> {
  const res = await fetch('/api/engine/play', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      cid,
      streamKind,
      ...(preferredPlayer && preferredPlayer !== 'auto' ? { preferredPlayer } : {}),
    }),
  });
  try {
    return (await res.json()) as EnginePlayResponse;
  } catch {
    return null;
  }
}

export async function findChannelBackups(channelKey: string): Promise<FindBackupsResponse> {
  const res = await fetch(`/api/channels/${encodeURIComponent(channelKey)}/find-backups`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function syncAllSources(): Promise<SyncAllExtendedResponse> {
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
