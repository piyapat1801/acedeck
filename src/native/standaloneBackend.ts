/* ── AceDeck Standalone Android Backend (Runs In-App via CapacitorHttp + IndexedDB) ── */

import type {
  AppStore,
  DiscoverResponse,
  EngineStatus,
  PreferredPlayer,
  ProbeResult,
  TelemetryResult,
} from '@/types';
import type {
  ApplyEngineSettingsResponse,
  CurateStoreResponse,
  EnginePlayResponse,
  EngineSettingsInfo,
  FindBackupsResponse,
  ProbeRequestPayload,
  ScheduleSyncResponse,
  SyncAllExtendedResponse,
  SyncOneResponse,
} from '@/api/acedeckApi';
import {
  normalizeChannelName,
  generateChannelKey,
  getSearchAliases,
  curateChannelMap,
  rankStreamIds,
} from '../../shared/channel-rules.mjs';
import {
  buildDiscoverResponse,
  collectMatchingBackups,
} from '../../shared/discover-helpers.mjs';
import {
  fetchAllSources,
  searchLocalEngine,
  searchMultiSource,
} from '../../server/aggregator.mjs';
import { mergeExtracted, pruneDeadStreams } from '../../server/channel-merge.mjs';
import { probeHLSUrl, probeStream } from '../../server/prober.mjs';
import { fetchAllSchedules, linkEventsToChannels, mergeSyncedSchedule } from '../../server/schedule-fetcher.mjs';
import {
  buildEngineUrl,
  hasOwn,
  isValidExternalHttpUrl,
  resolveEngineCallbackUrl,
} from '../../server/validation.mjs';
import { fetchWithTimeout } from './nativeFetch';
import { AceDeckPlayer } from './platform';
import {
  getPresets,
  loadStandaloneStore,
  saveStandaloneStore,
  withStoreLock,
} from './storeStorage';

const RECOMMENDED_ENGINE_TUNING = {
  liveBufferSec: 25,
  vodBufferSec: 15,
  diskCacheGb: 2,
  uploadLimitPct: 80,
  port: 8621,
};

const DISCOVER_CACHE_TTL_MS = 45_000;
const DISCOVER_CACHE_MAX_ENTRIES = 50;

let lastKeptVlcCmdUrl: string | null = null;
let inFlightSyncAll: Promise<SyncAllExtendedResponse> | null = null;
let inFlightScheduleSync: Promise<ScheduleSyncResponse> | null = null;
const discoverCache = new Map<string, { expiresAt: number; value: Awaited<ReturnType<typeof searchMultiSource>> }>();
const inFlightDiscover = new Map<
  string,
  {
    promise: Promise<Awaited<ReturnType<typeof searchMultiSource>>>;
    controller: AbortController;
    activeWaiters: number;
  }
>();

function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

function buildStopCommandUrl(cmdUrl: string): string {
  const u = new URL(cmdUrl);
  u.searchParams.set('method', 'stop');
  return u.toString();
}

async function stopEngineSessionUrl(
  cmdUrl: string | null,
  fetchFn: typeof fetchWithTimeout = fetchWithTimeout
): Promise<void> {
  if (!cmdUrl) return;
  try {
    const stopUrl = buildStopCommandUrl(cmdUrl);
    await fetchFn(stopUrl, { redirect: 'manual' }, 1500);
  } catch {
    // Best-effort engine session cleanup
  }
}

async function fetchEngineVersion(engineUrl: string, signal?: AbortSignal): Promise<{
  online: boolean;
  version: string | null;
  platform: string | null;
}> {
  try {
    const r = await fetchWithTimeout(
      `${engineUrl}/webui/api/service?method=get_version`,
      { redirect: 'manual', ...(signal ? { signal } : {}) },
      3000
    );
    if (!r.ok) return { online: false, version: null, platform: null };
    const data = (await r.json().catch(() => null)) as Record<string, unknown> | null;
    const result = (data?.result as Record<string, unknown> | undefined) ?? undefined;
    const version =
      typeof result?.version === 'string'
        ? result.version
        : typeof data?.version === 'string'
          ? data.version
          : null;
    const platform = typeof result?.platform === 'string' ? result.platform : 'android';
    return { online: true, version, platform };
  } catch {
    return { online: false, version: null, platform: null };
  }
}

async function getEngineToken(engineUrl: string): Promise<string | null> {
  try {
    const r = await fetchWithTimeout(
      `${engineUrl}/server/api?api_version=3&method=get_api_access_token`,
      { redirect: 'manual' },
      2500
    );
    if (!r.ok) return null;
    const data = (await r.json().catch(() => null)) as { result?: { token?: string } } | null;
    return typeof data?.result?.token === 'string' ? data.result.token : null;
  } catch {
    return null;
  }
}

/* ── Store & Presets ── */

export async function standaloneFetchStore(): Promise<AppStore> {
  return loadStandaloneStore();
}

export async function standalonePostStore(store: AppStore): Promise<Response> {
  const res = await withStoreLock(() => saveStandaloneStore(store));
  const status = res.ok ? 200 : res.storageError ? 500 : 400;
  return new Response(JSON.stringify(res), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export async function standaloneFetchPresets() {
  return getPresets();
}

export async function standaloneCurateStore(purgeJunk = true): Promise<CurateStoreResponse> {
  return withStoreLock(async () => {
    const store = await loadStandaloneStore();
    const { channels, stats } = curateChannelMap(store.channels, { purgeJunk });
    for (const ch of Object.values(channels)) {
      if (Array.isArray(ch.ids) && ch.ids.length > 0) {
        ch.ids = rankStreamIds(ch.ids);
      }
    }
    const schedule =
      Array.isArray(store.schedule) && store.schedule.length > 0
        ? linkEventsToChannels(store.schedule, channels)
        : store.schedule;
    const nextStore: AppStore = { ...store, channels, schedule };
    const saved = await saveStandaloneStore(nextStore);
    if (!saved.ok) {
      throw new Error(saved.error || 'Failed to save curated store');
    }
    return { channels, stats, schedule };
  });
}

/* ── Engine Status, Settings & Android Playback ── */

export async function standaloneFetchEngineStatus(signal?: AbortSignal): Promise<EngineStatus> {
  const store = await loadStandaloneStore();
  const { engineHost, enginePort } = store.settings;
  const engineUrl = buildEngineUrl(engineHost, enginePort);
  const info = await fetchEngineVersion(engineUrl, signal);
  return {
    online: info.online,
    version: info.version,
    platform: info.platform,
    host: engineHost,
    port: enginePort,
  };
}

export async function standaloneFetchEngineSettings(): Promise<EngineSettingsInfo> {
  const store = await loadStandaloneStore();
  const { engineHost, enginePort } = store.settings;
  const engineUrl = buildEngineUrl(engineHost, enginePort);
  const info = await fetchEngineVersion(engineUrl);

  if (!info.online) {
    return {
      online: false,
      version: null,
      platform: null,
      supported: false,
      currentSettings: null,
      recommended: RECOMMENDED_ENGINE_TUNING,
    };
  }

  const token = await getEngineToken(engineUrl);
  let supported = false;
  let currentSettings: Record<string, unknown> | null = null;

  if (token) {
    const endpoints = [
      `${engineUrl}/server/api?api_version=3&method=get_settings&token=${encodeURIComponent(token)}`,
      `${engineUrl}/webui/api/service?method=get_settings&token=${encodeURIComponent(token)}`,
    ];
    for (const url of endpoints) {
      try {
        const r = await fetchWithTimeout(url, { redirect: 'manual' }, 2500);
        if (!r.ok) continue;
        const data = (await r.json().catch(() => null)) as {
          error?: unknown;
          result?: Record<string, unknown>;
        } | null;
        if (data && !data.error && data.result && typeof data.result === 'object') {
          supported = true;
          currentSettings = data.result;
          break;
        }
      } catch {
        // Try next endpoint
      }
    }
  }

  return {
    online: true,
    version: info.version,
    platform: info.platform,
    supported,
    currentSettings,
    recommended: RECOMMENDED_ENGINE_TUNING,
  };
}

export async function standaloneApplyEngineSettings(payload: {
  liveBufferSec: number;
  vodBufferSec?: number;
}): Promise<ApplyEngineSettingsResponse> {
  const liveBufferSec = Number(payload.liveBufferSec);
  const vodBufferSec = payload.vodBufferSec !== undefined ? Number(payload.vodBufferSec) : undefined;
  if (!Number.isFinite(liveBufferSec) || liveBufferSec < 5 || liveBufferSec > 60) {
    return { ok: false, supported: false, error: 'liveBufferSec must be between 5 and 60' };
  }
  if (vodBufferSec !== undefined && (!Number.isFinite(vodBufferSec) || vodBufferSec < 5 || vodBufferSec > 60)) {
    return { ok: false, supported: false, error: 'vodBufferSec must be between 5 and 60' };
  }

  const store = await loadStandaloneStore();
  const { engineHost, enginePort } = store.settings;
  const engineUrl = buildEngineUrl(engineHost, enginePort);
  const token = await getEngineToken(engineUrl);
  if (!token) {
    return {
      ok: false,
      supported: false,
      error: 'Ace Stream Engine บน Android ออฟไลน์ หรือไม่ได้เปิดสิทธิ์ API token',
    };
  }

  const params = new URLSearchParams({
    api_version: '3',
    method: 'set_settings',
    token,
    live_buffer_time: String(Math.round(liveBufferSec)),
  });
  if (vodBufferSec !== undefined) {
    params.set('vod_buffer_time', String(Math.round(vodBufferSec)));
  }

  try {
    const r = await fetchWithTimeout(`${engineUrl}/server/api?${params.toString()}`, { redirect: 'manual' }, 3500);
    const data = r.ok ? ((await r.json().catch(() => null)) as { error?: { message?: string } } | null) : null;
    if (data && !data.error) {
      return {
        ok: true,
        supported: true,
        applied: {
          liveBufferSec: Math.round(liveBufferSec),
          vodBufferSec: vodBufferSec !== undefined ? Math.round(vodBufferSec) : undefined,
        },
      };
    }
    return {
      ok: false,
      supported: false,
      error: data?.error?.message || 'กรุณาปรับค่า Buffer ในแอป Ace Stream Engine บน Android โดยตรง',
    };
  } catch (err) {
    return { ok: false, supported: false, error: String((err as Error)?.message || err) };
  }
}

function isPremiumGateError(msg: string): boolean {
  return /activate\s+premium|premium\s+required|subscription|pro\s+version/i.test(msg);
}

export interface StandalonePlayDeps {
  loadStore?: typeof loadStandaloneStore;
  fetchFn?: typeof fetchWithTimeout;
  player?: Pick<typeof AceDeckPlayer, 'openAceStream' | 'openExternalPlayer'>;
}

export async function standalonePlayInEngine(
  cid: string,
  streamKind: 'content_id' | 'infohash',
  preferredPlayer?: PreferredPlayer,
  title?: string,
  signal?: AbortSignal,
  deps?: StandalonePlayDeps
): Promise<EnginePlayResponse> {
  const loadStoreFn = deps?.loadStore ?? loadStandaloneStore;
  const fetchFn = deps?.fetchFn ?? fetchWithTimeout;
  const playerBridge = deps?.player ?? AceDeckPlayer;

  if (!cid || !/^[a-fA-F0-9]{40}$/.test(cid)) {
    return { ok: false, dead: true, error: 'Invalid ID' };
  }
  if (signal?.aborted) {
    throw createAbortError();
  }

  // Stop any previous kept VLC session before warming a new stream
  if (lastKeptVlcCmdUrl) {
    const prevCmdUrl = lastKeptVlcCmdUrl;
    lastKeptVlcCmdUrl = null;
    await stopEngineSessionUrl(prevCmdUrl, fetchFn);
  }

  const store = await loadStoreFn();
  const { engineHost, enginePort } = store.settings;
  const engineUrl = buildEngineUrl(engineHost, enginePort);
  const effectivePref = preferredPlayer && preferredPlayer !== 'auto'
    ? preferredPlayer
    : store.settings.preferredPlayer || 'vlc';
  const streamTitle = (title || 'AceDeck Stream').replace(/[\r\n]+/g, ' ').trim() || 'AceDeck Stream';

  const firstParam = streamKind === 'infohash' ? 'infohash' : 'id';
  const secondParam = firstParam === 'infohash' ? 'id' : 'infohash';

  let workingParam: 'id' | 'infohash' | null = null;
  let preflightHealthy = false;
  let preflightPeers = 0;
  let preflightSpeed = 0;
  let resolvedContentId: string | null = null;
  let activePlaybackUrl: string | null = null;
  let activeCmdUrl: string | null = null;
  let sawPremiumGate = false;

  for (const p of [firstParam, secondParam] as const) {
    if (signal?.aborted) break;
    let cmdUrl: string | null = null;
    let keepSessionForVlc = false;
    const preflightPid = `pf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    try {
      const checkRes = await fetchFn(
        `${engineUrl}/ace/getstream?${p}=${cid}&format=json&pid=${preflightPid}`,
        { redirect: 'manual', ...(signal ? { signal } : {}) },
        8000
      );
      if (!checkRes.ok) {
        const errBody = await checkRes.text().catch(() => '');
        if (isPremiumGateError(errBody)) {
          sawPremiumGate = true;
          break;
        }
        continue;
      }
      const checkData = (await checkRes.json().catch(() => null)) as {
        error?: string | null;
        stat_url?: string;
        command_url?: string;
        playback_url?: string;
        response?: {
          error?: string | null;
          stat_url?: string;
          command_url?: string;
          playback_url?: string;
        } | null;
      } | null;

      const jsonErr = String(checkData?.error ?? checkData?.response?.error ?? '').trim();
      if (jsonErr && isPremiumGateError(jsonErr)) {
        sawPremiumGate = true;
        break;
      }

      const rawStatUrl = checkData?.stat_url ?? checkData?.response?.stat_url ?? null;
      const rawCmdUrl = checkData?.command_url ?? checkData?.response?.command_url ?? null;
      const rawPlaybackUrl = checkData?.playback_url ?? checkData?.response?.playback_url ?? null;
      const statUrl = resolveEngineCallbackUrl(rawStatUrl, engineUrl);
      cmdUrl = resolveEngineCallbackUrl(rawCmdUrl, engineUrl);
      const playbackUrl = resolveEngineCallbackUrl(rawPlaybackUrl, engineUrl);
      if (!statUrl) continue;

      workingParam = p;

      let firstPeerTick: number | null = null;
      let sawStatError = false;
      for (let tick = 0; tick < 8; tick++) {
        if (signal?.aborted) break;
        try {
          const sRes = await fetchFn(
            statUrl,
            { redirect: 'manual', ...(signal ? { signal } : {}) },
            2000
          );
          if (sRes.ok) {
            const stat = (await sRes.json().catch(() => null)) as Record<string, unknown> | null;
            const resp = (stat?.response as Record<string, unknown> | undefined) ?? undefined;
            const statErr =
              typeof stat?.error === 'string'
                ? stat.error.trim()
                : typeof resp?.error === 'string'
                  ? resp.error.trim()
                  : '';
            if (statErr) {
              if (isPremiumGateError(statErr)) sawPremiumGate = true;
              sawStatError = true;
              break;
            }
            const status = String(stat?.status ?? resp?.status ?? '');
            const peers = Number(stat?.peers ?? resp?.peers ?? 0) || 0;
            const speed = Number(stat?.speed_down ?? resp?.speed_down ?? 0) || 0;
            const downloaded = Number(stat?.downloaded ?? resp?.downloaded ?? 0) || 0;
            if (peers > preflightPeers) preflightPeers = peers;
            if (speed > preflightSpeed) preflightSpeed = speed;

            if (status === 'dl' || speed > 0 || downloaded > 0) {
              preflightHealthy = true;
              break;
            }
            if (status === 'error') {
              sawStatError = true;
              break;
            }
            if (peers >= 1) {
              if (firstPeerTick === null) {
                firstPeerTick = tick;
              } else if (tick - firstPeerTick >= 4) {
                break;
              }
            }
          }
        } catch {
          if (signal?.aborted) break;
          // Retry next poll tick
        }
        if (tick < 7 && !signal?.aborted) await abortableDelay(800, signal);
      }

      if (!preflightHealthy && !sawStatError && preflightPeers >= 2) {
        preflightHealthy = true;
      }

      if (preflightHealthy && effectivePref !== 'aceplayer' && playbackUrl && !signal?.aborted) {
        // Hand the ALREADY-WARMED single session directly to VLC instead of stopping & opening a 2nd session
        keepSessionForVlc = true;
        activePlaybackUrl = playbackUrl;
        activeCmdUrl = cmdUrl;
      }

      if (preflightHealthy && p === 'infohash' && effectivePref === 'aceplayer' && !signal?.aborted) {
        try {
          const gcRes = await fetchFn(
            `${engineUrl}/server/api?api_version=3&method=get_content_id&infohash=${cid}`,
            { redirect: 'manual', ...(signal ? { signal } : {}) },
            3000
          );
          if (gcRes.ok) {
            const gcData = (await gcRes.json().catch(() => null)) as {
              result?: { content_id?: string };
            } | null;
            const cidRes = gcData?.result?.content_id;
            if (typeof cidRes === 'string' && /^[a-fA-F0-9]{40}$/.test(cidRes)) {
              resolvedContentId = cidRes;
            }
          }
        } catch {
          // Fallback to getstream URL below
        }
      }
      break;
    } catch {
      // Try next param
    } finally {
      if (cmdUrl && (!keepSessionForVlc || signal?.aborted)) {
        await stopEngineSessionUrl(cmdUrl, fetchFn);
      }
    }
  }

  if (signal?.aborted) {
    throw createAbortError();
  }

  if (sawPremiumGate) {
    return {
      ok: false,
      dead: false,
      reason: 'premium_required',
      error:
        'Ace Stream Engine บนแท็บเล็ตติดสิทธิ์ Premium — ตั้งค่า Host เป็น IP ของ PC ใน Wi-Fi เดียวกัน (เช่น 192.168.1.x:6878) เพื่อดูผ่าน VLC ได้ไม่จำกัด',
    };
  }

  if (!workingParam) {
    return {
      ok: false,
      dead: true,
      reason: 'unresolvable',
      error: 'Stream offline / cannot get transport file',
    };
  }

  if (!preflightHealthy) {
    return {
      ok: false,
      dead: true,
      reason: 'no_peers',
      peers: preflightPeers,
      speedKbps: preflightSpeed,
      error: 'Stream has 0 active peers / stalled during pre-flight',
    };
  }

  const effectiveCid = workingParam === 'infohash' && resolvedContentId ? resolvedContentId : cid;
  const httpStreamUrl =
    activePlaybackUrl ||
    `${engineUrl}/ace/getstream?${workingParam}=${cid}&pid=vlc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  // Android native launch strategy:
  // - Default ('vlc' or 'auto') -> launch VLC directly with the warmed playback_url (single session, avoids Ace Stream Pro player limits)
  // - Only if user explicitly chose 'aceplayer' -> try acestream:// intent first, then fallback to external player
  if (effectivePref === 'aceplayer') {
    if (workingParam === 'id' || resolvedContentId) {
      try {
        const aceRes = await playerBridge.openAceStream({ cid: effectiveCid });
        if (aceRes?.ok) {
          return {
            ok: true,
            player: aceRes.launched || 'Ace Stream',
            resolvedAs: workingParam === 'infohash' ? 'infohash' : 'content_id',
            peers: preflightPeers,
            speedKbps: preflightSpeed,
          };
        }
      } catch {
        // Fallback to external player below
      }
      if (signal?.aborted) {
        throw createAbortError();
      }
    }
  }

  let keptSession = false;
  try {
    const vlcRes = await playerBridge.openExternalPlayer({
      url: httpStreamUrl,
      title: streamTitle,
      mimeType: 'video/*',
      preferredPlayer: 'vlc',
    });
    if (vlcRes?.ok) {
      lastKeptVlcCmdUrl = activeCmdUrl;
      keptSession = true;
      return {
        ok: true,
        player: vlcRes.launched || 'VLC',
        resolvedAs: workingParam === 'infohash' ? 'infohash' : 'content_id',
        peers: preflightPeers,
        speedKbps: preflightSpeed,
      };
    }

    return {
      ok: false,
      error: vlcRes?.error || 'ไม่พบแอป VLC บนแท็บเล็ต กรุณาติดตั้ง VLC for Android',
    };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error && err.message
          ? err.message
          : 'ไม่พบแอป VLC บนแท็บเล็ต กรุณาติดตั้ง VLC for Android',
    };
  } finally {
    // Clean up kept session if VLC failed to launch or the bridge threw
    if (!keptSession && activeCmdUrl) {
      await stopEngineSessionUrl(activeCmdUrl, fetchFn);
    }
  }
}

/* ── Probe ── */

const probeHLSUrlWithSignal = probeHLSUrl as (
  streamUrl: string,
  signal?: AbortSignal | null
) => Promise<TelemetryResult>;

const probeStreamWithSignal = probeStream as (
  cid: string,
  engineUrl?: string,
  durationSec?: number,
  streamKind?: 'content_id' | 'infohash',
  signal?: AbortSignal | null
) => Promise<TelemetryResult>;

export async function standaloneProbeStream(
  payload: ProbeRequestPayload,
  signal?: AbortSignal
): Promise<ProbeResult> {
  if ('protocol' in payload && payload.protocol === 'hls') {
    if (!isValidExternalHttpUrl(payload.streamUrl)) {
      throw new Error('Invalid streamUrl');
    }
    const telemetry = await probeHLSUrlWithSignal(payload.streamUrl, signal);
    return { cid: payload.streamUrl, telemetry };
  }

  if (!('cid' in payload) || !payload.cid || !/^[a-fA-F0-9]{40}$/.test(payload.cid)) {
    throw new Error('Invalid Content ID');
  }
  const { cid, streamKind } = payload;
  const store = await loadStandaloneStore();
  const { engineHost, enginePort, probeDurationSec } = store.settings;
  const engineUrl = buildEngineUrl(engineHost, enginePort);
  const telemetry = await probeStreamWithSignal(
    cid,
    engineUrl,
    probeDurationSec,
    streamKind || 'content_id',
    signal
  );
  return { cid, telemetry };
}

/* ── Sources Sync ── */

export async function standaloneSyncAllSources(): Promise<SyncAllExtendedResponse> {
  if (inFlightSyncAll) return inFlightSyncAll;

  const task = (async (): Promise<SyncAllExtendedResponse> => {
    const initialStore = await loadStandaloneStore();
    const engineUrl = buildEngineUrl(initialStore.settings.engineHost, initialStore.settings.enginePort);

    const [sourcesOutcome, engineSportRes] = await Promise.all([
      fetchAllSources(initialStore.sources),
      searchLocalEngine('', engineUrl, { category: 'sport', pageSize: 60 }).catch(() => ({
        ok: false,
        items: [],
      })),
    ]);

    const { results, extracted } = sourcesOutcome;
    const combinedExtracted = [...extracted];
    let localEngineCount = 0;

    if (engineSportRes?.ok && Array.isArray(engineSportRes.items) && engineSportRes.items.length > 0) {
      for (const item of engineSportRes.items) {
        combinedExtracted.push({ ...item, sourceId: 'local-engine-search' });
      }
      localEngineCount = engineSportRes.items.length;
    }

    return withStoreLock(async () => {
      const latestStore = await loadStandaloneStore();
      const channels = { ...latestStore.channels };
      const nowIso = new Date().toISOString();
      mergeExtracted(channels, combinedExtracted, latestStore.hiddenChannels, { nowIso });

      const succeededSourceIds = results.filter(r => r.status === 'ok').map(r => r.sourceId);
      if (localEngineCount > 0) succeededSourceIds.push('local-engine-search');

      const pruneStats = pruneDeadStreams(channels, combinedExtracted, succeededSourceIds);

      const updatedSources = latestStore.sources.map(src => {
        const r = results.find(res => res.sourceId === src.id);
        if (!r) return src;
        return {
          ...src,
          lastSyncStatus: r.status,
          lastSyncAt: nowIso,
          extractedCount: r.extractedCount,
          lastSyncError: r.error || null,
        };
      });

      const updatedSchedule =
        Array.isArray(latestStore.schedule) && latestStore.schedule.length > 0
          ? linkEventsToChannels(latestStore.schedule, channels)
          : latestStore.schedule;

      const saved = await saveStandaloneStore({
        ...latestStore,
        channels,
        schedule: updatedSchedule,
        sources: updatedSources,
      });
      if (!saved.ok) {
        throw new Error(saved.error || 'Failed to save synced sources');
      }

      return {
        results,
        channels,
        schedule: updatedSchedule,
        sources: updatedSources,
        localEngineCount,
        prunedStreams: pruneStats.prunedStreams,
        prunedChannels: pruneStats.prunedChannels,
      };
    });
  })().finally(() => {
    if (inFlightSyncAll === task) inFlightSyncAll = null;
  });

  inFlightSyncAll = task;
  return task;
}

export async function standaloneSyncSingleSource(sourceId: string): Promise<SyncOneResponse> {
  const initialStore = await loadStandaloneStore();
  const source = initialStore.sources.find(s => s.id === sourceId);
  if (!source) throw new Error('Source not found');

  const { results, extracted } = await fetchAllSources([{ ...source, enabled: true }]);
  return withStoreLock(async () => {
    const latestStore = await loadStandaloneStore();
    const channels = { ...latestStore.channels };
    const nowIso = new Date().toISOString();
    mergeExtracted(channels, extracted, latestStore.hiddenChannels, { nowIso });

    const updatedSources = latestStore.sources.map(src => {
      if (src.id !== sourceId || !results[0]) return src;
      return {
        ...src,
        lastSyncStatus: results[0].status,
        lastSyncAt: nowIso,
        extractedCount: results[0].extractedCount,
        lastSyncError: results[0].error || null,
      };
    });

    const updatedSchedule =
      Array.isArray(latestStore.schedule) && latestStore.schedule.length > 0
        ? linkEventsToChannels(latestStore.schedule, channels)
        : latestStore.schedule;

    const saved = await saveStandaloneStore({
      ...latestStore,
      channels,
      schedule: updatedSchedule,
      sources: updatedSources,
    });
    if (!saved.ok) {
      throw new Error(saved.error || 'Failed to save synced source');
    }

    return {
      result: results[0],
      channels,
      schedule: updatedSchedule,
      sources: updatedSources,
    };
  });
}

/* ── Schedule Sync ── */

export async function standaloneSyncSchedule(): Promise<ScheduleSyncResponse> {
  if (inFlightScheduleSync) return inFlightScheduleSync;

  const task = (async (): Promise<ScheduleSyncResponse> => {
    const { events: autoEvents, feedResults } = await fetchAllSchedules({}, { linkChannels: false });

    return withStoreLock(async () => {
      const latestStore = await loadStandaloneStore();
      const merged = mergeSyncedSchedule(latestStore.schedule, autoEvents, latestStore.channels);
      const syncedAt = new Date().toISOString();

      const saved = await saveStandaloneStore({
        ...latestStore,
        schedule: merged,
        lastScheduleSyncAt: syncedAt,
      });
      if (!saved.ok) {
        throw new Error(saved.error || 'Failed to save synced schedule');
      }
      return { events: merged, feedResults, lastScheduleSyncAt: syncedAt };
    });
  })().finally(() => {
    if (inFlightScheduleSync === task) inFlightScheduleSync = null;
  });

  inFlightScheduleSync = task;
  return task;
}

/* ── Live Discover & Find More Backups ── */

function createAbortError(): Error {
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
}

export async function searchDiscoverCached(
  query: string,
  engineUrl: string,
  signal?: AbortSignal,
  searchFn: typeof searchMultiSource = searchMultiSource
) {
  if (signal?.aborted) {
    throw createAbortError();
  }

  const cacheKey = `${query.toLowerCase()}|${engineUrl || ''}`;
  const now = Date.now();
  const cached = discoverCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }
  if (cached) {
    discoverCache.delete(cacheKey);
  }

  let entry = inFlightDiscover.get(cacheKey);
  if (!entry || entry.controller.signal.aborted) {
    const controller = new AbortController();
    const sharedEntry = {
      controller,
      activeWaiters: 0,
      promise: Promise.resolve(searchFn(query, { engineUrl, signal: controller.signal }))
        .then(liveRes => {
          if (liveRes?.ok && !controller.signal.aborted) {
            const ts = Date.now();
            for (const [k, item] of discoverCache.entries()) {
              if (item.expiresAt <= ts) discoverCache.delete(k);
            }
            while (discoverCache.size >= DISCOVER_CACHE_MAX_ENTRIES) {
              const oldestKey = discoverCache.keys().next().value;
              if (oldestKey === undefined) break;
              discoverCache.delete(oldestKey);
            }
            discoverCache.set(cacheKey, {
              expiresAt: ts + DISCOVER_CACHE_TTL_MS,
              value: liveRes,
            });
          }
          return liveRes;
        })
        .finally(() => {
          if (inFlightDiscover.get(cacheKey) === sharedEntry) {
            inFlightDiscover.delete(cacheKey);
          }
        }),
    };
    // Prevent unhandled rejection if the sole waiter aborts before attaching handlers
    sharedEntry.promise.catch(() => {});
    inFlightDiscover.set(cacheKey, sharedEntry);
    entry = sharedEntry;
  }

  entry.activeWaiters += 1;
  if (!signal) {
    try {
      return await entry.promise;
    } finally {
      entry.activeWaiters = Math.max(0, entry.activeWaiters - 1);
    }
  }

  const sharedEntry = entry;
  return await new Promise<Awaited<ReturnType<typeof searchMultiSource>>>((resolve, reject) => {
    let settled = false;
    const releaseWaiter = () => {
      sharedEntry.activeWaiters = Math.max(0, sharedEntry.activeWaiters - 1);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      releaseWaiter();
      if (sharedEntry.activeWaiters === 0) {
        if (inFlightDiscover.get(cacheKey) === sharedEntry) {
          inFlightDiscover.delete(cacheKey);
        }
        sharedEntry.controller.abort();
      }
      reject(createAbortError());
    };

    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });

    sharedEntry.promise.then(
      val => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        releaseWaiter();
        resolve(val);
      },
      err => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        releaseWaiter();
        reject(err);
      }
    );
  });
}

export async function standaloneDiscoverChannels(
  query: string,
  signal?: AbortSignal
): Promise<DiscoverResponse> {
  const trimmed = String(query || '').trim();
  if (trimmed.length < 2 || trimmed.length > 80) {
    throw new Error('Query must be 2–80 characters');
  }
  if (signal?.aborted) {
    const err = new Error('Aborted');
    err.name = 'AbortError';
    throw err;
  }

  const initialStore = await loadStandaloneStore();
  const engineUrl = buildEngineUrl(initialStore.settings.engineHost, initialStore.settings.enginePort);

  const liveRes = await searchDiscoverCached(trimmed, engineUrl, signal);
  if (signal?.aborted) {
    const err = new Error('Aborted');
    err.name = 'AbortError';
    throw err;
  }

  const store = await loadStandaloneStore();
  return buildDiscoverResponse({
    query: trimmed,
    liveRes,
    libraryChannels: store.channels || {},
    limit: 80,
  });
}

export async function standaloneFindChannelBackups(channelKey: string): Promise<FindBackupsResponse> {
  const initialStore = await loadStandaloneStore();
  if (!channelKey || !hasOwn(initialStore.channels || {}, channelKey)) {
    throw new Error('Channel not found');
  }

  const targetChannel = initialStore.channels[channelKey];
  const engineUrl = buildEngineUrl(initialStore.settings.engineHost, initialStore.settings.enginePort);
  const aliases = getSearchAliases(targetChannel.canonicalName);
  const aliasKeys = new Set(aliases.map(a => generateChannelKey(normalizeChannelName(a).canonical)));

  const searchResults = await Promise.all(
    aliases.map(alias => searchMultiSource(alias, { engineUrl }))
  );

  const { matched, sources } = collectMatchingBackups({
    searchResults,
    channelKey,
    targetCanonicalName: targetChannel.canonicalName,
    aliasKeys,
  });

  return withStoreLock(async () => {
    const latestStore = await loadStandaloneStore();
    if (!hasOwn(latestStore.channels || {}, channelKey)) {
      throw new Error('Channel no longer exists');
    }

    const beforeCount = latestStore.channels[channelKey].ids.length;
    const channels = { ...latestStore.channels };
    if (matched.length > 0) {
      mergeExtracted(channels, matched, null, { forceChannelKey: channelKey });
      const saved = await saveStandaloneStore({ ...latestStore, channels });
      if (!saved.ok) {
        throw new Error(saved.error || 'Failed to save channel backups');
      }
    }

    const updatedChannel = channels[channelKey];
    const added = Math.max(0, updatedChannel.ids.length - beforeCount);

    return {
      ok: true,
      channelKey,
      added,
      matchedCount: matched.length,
      totalIds: updatedChannel.ids.length,
      channel: updatedChannel,
      channels,
      sources,
    };
  });
}
