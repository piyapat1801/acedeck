/* ── AceDeck Standalone Android Backend (Runs In-App via CapacitorHttp + IndexedDB) ── */

import type {
  AppStore,
  DiscoverItem,
  DiscoverResponse,
  DiscoverSourceSummary,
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
  categorizeChannel,
  curateChannel,
  curateChannelMap,
  rankStreamIds,
} from '../../shared/channel-rules.mjs';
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
  isAllowedEngineUrl,
  isValidExternalHttpUrl,
} from '../../server/validation.mjs';
import { fetchWithTimeout } from './nativeFetch';
import { AceDeckPlayer } from './platform';
import { getPresets, loadStandaloneStore, saveStandaloneStore } from './storeStorage';

const RECOMMENDED_ENGINE_TUNING = {
  liveBufferSec: 25,
  vodBufferSec: 15,
  diskCacheGb: 2,
  uploadLimitPct: 80,
  port: 8621,
};

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function fetchEngineVersion(engineUrl: string): Promise<{
  online: boolean;
  version: string | null;
  platform: string | null;
}> {
  try {
    const r = await fetchWithTimeout(`${engineUrl}/webui/api/service?method=get_version`, {}, 3000);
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
      {},
      2500
    );
    if (!r.ok) return null;
    const data = (await r.json().catch(() => null)) as { result?: { token?: string } } | null;
    return typeof data?.result?.token === 'string' ? data.result.token : null;
  } catch {
    return null;
  }
}

function matchesTargetChannel(
  candidateCanonical: string,
  targetKey: string,
  targetCanonical: string,
  aliasKeys: Set<string>
): boolean {
  const candKey = generateChannelKey(candidateCanonical);
  if (candKey === targetKey || aliasKeys.has(candKey)) return true;

  const targetNums = (targetCanonical.match(/\b\d+\b/g) || []).join(',');
  const candNums = (candidateCanonical.match(/\b\d+\b/g) || []).join(',');
  if (targetNums && candNums && targetNums !== candNums) return false;
  if (targetNums && !candNums) return false;

  const targetTokens = targetCanonical
    .toLowerCase()
    .split(/[^a-z0-9\u0E00-\u0E7F]+/)
    .filter(t => t.length >= 2);
  if (targetTokens.length === 0) return false;

  const candLower = candidateCanonical.toLowerCase();
  return targetTokens.every(tok => candLower.includes(tok));
}

/* ── Store & Presets ── */

export async function standaloneFetchStore(): Promise<AppStore> {
  return loadStandaloneStore();
}

export async function standalonePostStore(store: AppStore): Promise<Response> {
  const res = await saveStandaloneStore(store);
  return new Response(JSON.stringify(res), {
    status: res.ok ? 200 : 400,
    headers: { 'Content-Type': 'application/json' },
  });
}

export async function standaloneFetchPresets() {
  return getPresets();
}

export async function standaloneCurateStore(purgeJunk = true): Promise<CurateStoreResponse> {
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
  await saveStandaloneStore(nextStore);
  return { channels, stats, schedule };
}

/* ── Engine Status, Settings & Android Playback ── */

export async function standaloneFetchEngineStatus(): Promise<EngineStatus> {
  const store = await loadStandaloneStore();
  const { engineHost, enginePort } = store.settings;
  const engineUrl = buildEngineUrl(engineHost, enginePort);
  const info = await fetchEngineVersion(engineUrl);
  return { online: info.online, version: info.version, host: engineHost, port: enginePort };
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
        const r = await fetchWithTimeout(url, {}, 2500);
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
    const r = await fetchWithTimeout(`${engineUrl}/server/api?${params.toString()}`, {}, 3500);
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

function resolveEngineCallbackUrl(rawUrl: string | null | undefined, engineUrl: string): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const u = new URL(rawUrl);
    const eng = new URL(engineUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.origin === eng.origin) return u.toString();
    const isLoopback = u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '::1';
    if (isLoopback && (u.port || '80') === (eng.port || '80')) {
      u.protocol = eng.protocol;
      u.hostname = eng.hostname;
      u.port = eng.port;
      return u.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function isPremiumGateError(msg: string): boolean {
  return /activate\s+premium|premium\s+required|subscription|pro\s+version/i.test(msg);
}

export async function standalonePlayInEngine(
  cid: string,
  streamKind: 'content_id' | 'infohash',
  preferredPlayer?: PreferredPlayer,
  title?: string
): Promise<EnginePlayResponse> {
  if (!cid || !/^[a-fA-F0-9]{40}$/.test(cid)) {
    return { ok: false, dead: true, error: 'Invalid ID' };
  }

  const store = await loadStandaloneStore();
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
    let cmdUrl: string | null = null;
    let keepSessionForVlc = false;
    const preflightPid = `pf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    try {
      const checkRes = await fetchWithTimeout(
        `${engineUrl}/ace/getstream?${p}=${cid}&format=json&pid=${preflightPid}`,
        {},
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
      const statUrl =
        resolveEngineCallbackUrl(rawStatUrl, engineUrl) ||
        (rawStatUrl && isAllowedEngineUrl(rawStatUrl, engineHost) ? rawStatUrl : null);
      cmdUrl =
        resolveEngineCallbackUrl(rawCmdUrl, engineUrl) ||
        (rawCmdUrl && isAllowedEngineUrl(rawCmdUrl, engineHost) ? rawCmdUrl : null);
      const playbackUrl =
        resolveEngineCallbackUrl(rawPlaybackUrl, engineUrl) ||
        (rawPlaybackUrl && isAllowedEngineUrl(rawPlaybackUrl, engineHost) ? rawPlaybackUrl : null);
      if (!statUrl) continue;

      workingParam = p;

      let firstPeerTick: number | null = null;
      let sawStatError = false;
      for (let tick = 0; tick < 8; tick++) {
        try {
          const sRes = await fetchWithTimeout(statUrl, {}, 2000);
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
          // Retry next poll tick
        }
        if (tick < 7) await delay(800);
      }

      if (!preflightHealthy && !sawStatError && preflightPeers >= 2) {
        preflightHealthy = true;
      }

      if (preflightHealthy && effectivePref !== 'aceplayer' && playbackUrl) {
        // Hand the ALREADY-WARMED single session directly to VLC instead of stopping & opening a 2nd session
        keepSessionForVlc = true;
        activePlaybackUrl = playbackUrl;
        activeCmdUrl = cmdUrl;
      }

      if (preflightHealthy && p === 'infohash' && effectivePref === 'aceplayer') {
        try {
          const gcRes = await fetchWithTimeout(
            `${engineUrl}/server/api?api_version=3&method=get_content_id&infohash=${cid}`,
            {},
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
      if (cmdUrl && !keepSessionForVlc) {
        await fetchWithTimeout(`${cmdUrl}?method=stop`, {}, 1500).catch(() => {});
      }
    }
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
      const aceRes = await AceDeckPlayer.openAceStream({ cid: effectiveCid });
      if (aceRes.ok) {
        return {
          ok: true,
          player: aceRes.launched || 'Ace Stream',
          resolvedAs: workingParam === 'infohash' ? 'infohash' : 'content_id',
          peers: preflightPeers,
          speedKbps: preflightSpeed,
        };
      }
    }
  }

  const vlcRes = await AceDeckPlayer.openExternalPlayer({
    url: httpStreamUrl,
    title: streamTitle,
    mimeType: 'video/*',
    preferredPlayer: 'vlc',
  });
  if (vlcRes.ok) {
    return {
      ok: true,
      player: vlcRes.launched || 'VLC',
      resolvedAs: workingParam === 'infohash' ? 'infohash' : 'content_id',
      peers: preflightPeers,
      speedKbps: preflightSpeed,
    };
  }

  // Clean up kept session if VLC failed to launch
  if (activeCmdUrl) {
    await fetchWithTimeout(`${activeCmdUrl}?method=stop`, {}, 1500).catch(() => {});
  }

  return {
    ok: false,
    error: vlcRes.error || 'ไม่พบแอป VLC บนแท็บเล็ต กรุณาติดตั้ง VLC for Android',
  };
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

  await saveStandaloneStore({
    ...latestStore,
    channels,
    schedule: updatedSchedule,
    sources: updatedSources,
  });

  return {
    results,
    channels,
    schedule: updatedSchedule,
    sources: updatedSources,
    localEngineCount,
    prunedStreams: pruneStats.prunedStreams,
    prunedChannels: pruneStats.prunedChannels,
  };
}

export async function standaloneSyncSingleSource(sourceId: string): Promise<SyncOneResponse> {
  const initialStore = await loadStandaloneStore();
  const source = initialStore.sources.find(s => s.id === sourceId);
  if (!source) throw new Error('Source not found');

  const { results, extracted } = await fetchAllSources([{ ...source, enabled: true }]);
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

  await saveStandaloneStore({
    ...latestStore,
    channels,
    schedule: updatedSchedule,
    sources: updatedSources,
  });

  return {
    result: results[0],
    channels,
    schedule: updatedSchedule,
    sources: updatedSources,
  };
}

/* ── Schedule Sync ── */

export async function standaloneSyncSchedule(): Promise<ScheduleSyncResponse> {
  const initialStore = await loadStandaloneStore();
  const { events: autoEvents, feedResults } = await fetchAllSchedules(initialStore.channels);

  const latestStore = await loadStandaloneStore();
  const merged = mergeSyncedSchedule(latestStore.schedule, autoEvents, latestStore.channels);
  const syncedAt = new Date().toISOString();

  await saveStandaloneStore({
    ...latestStore,
    schedule: merged,
    lastScheduleSyncAt: syncedAt,
  });
  return { events: merged, feedResults, lastScheduleSyncAt: syncedAt };
}

/* ── Live Discover & Find More Backups ── */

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

  const store = await loadStandaloneStore();
  const libraryChannels = store.channels || {};
  const engineUrl = buildEngineUrl(store.settings.engineHost, store.settings.enginePort);

  const libraryByCid = new Map<string, string>();
  for (const [chKey, ch] of Object.entries(libraryChannels)) {
    for (const id of ch.ids || []) {
      if (id.cid) libraryByCid.set(id.cid.toLowerCase(), chKey);
    }
  }

  const liveRes = await searchMultiSource(trimmed, { engineUrl });
  if (signal?.aborted) {
    const err = new Error('Aborted');
    err.name = 'AbortError';
    throw err;
  }

  const seenKeys = new Set<string>();
  const seenChannelKeys = new Set<string>();
  const results: DiscoverItem[] = [];

  for (const item of liveRes.items || []) {
    const cid = typeof item.cid === 'string' ? item.cid.toLowerCase() : '';
    if (!cid || seenKeys.has(cid)) continue;

    const rawName = item.name || cid;
    const { canonical, tags: qualityTags, regions: regionTags } = normalizeChannelName(rawName);
    const category = categorizeChannel(canonical, item.tags);
    const availability = typeof item.availability === 'number' ? item.availability : null;

    const { tier, curationScore } = curateChannel({
      canonicalName: canonical,
      category,
      favorite: false,
      manualCategory: null,
      ids: [
        {
          cid,
          originalName: rawName,
          qualityTags,
          regionTags,
          tags: Array.isArray(item.tags) ? item.tags : [],
          availability: availability ?? undefined,
          sources: ['discover'],
          isPrimary: true,
          isPinned: false,
          lastProbe: null,
        },
      ],
    });

    if (tier === 'junk' && curationScore === 0) continue;

    seenKeys.add(cid);
    const existingKey = libraryByCid.get(cid) || null;
    if (existingKey) seenChannelKeys.add(existingKey);
    const existingChannel =
      existingKey && hasOwn(libraryChannels, existingKey) ? libraryChannels[existingKey] : null;

    results.push({
      cid,
      streamUrl: null,
      protocol: 'acestream',
      streamKind: item.streamKind || 'content_id',
      name: canonical,
      canonicalName: canonical,
      originalName: rawName,
      category,
      tier,
      curationScore,
      qualityTags,
      regionTags: regionTags.length > 0 ? regionTags : undefined,
      availability,
      bitrateKbps: typeof item.bitrateKbps === 'number' ? item.bitrateKbps : null,
      logoUrl: item.logoUrl || existingChannel?.logoUrl || undefined,
      inLibrary: Boolean(existingKey),
      channelKey: existingKey || undefined,
      origin: 'live',
      sourceName: item.sourceName || 'Ace Stream API',
    });
  }

  const queryTokens = trimmed.toLowerCase().split(/\s+/).filter(Boolean);
  for (const [chKey, ch] of Object.entries(libraryChannels)) {
    if (seenChannelKeys.has(chKey)) continue;

    const haystack = [
      ch.canonicalName,
      chKey,
      ch.manualCategory || ch.category,
      ...(ch.ids || []).map(id => id.originalName || ''),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();

    if (!queryTokens.every(tok => haystack.includes(tok))) continue;

    const ids = Array.isArray(ch.ids) ? ch.ids : [];
    const primary = ids.find(i => i.isPrimary) || ids[0];
    if (!primary) continue;

    const isHLS = primary.protocol === 'hls' || (!primary.cid && Boolean(primary.streamUrl));
    const dedupKey = isHLS ? primary.streamUrl || '' : (primary.cid || '').toLowerCase();
    if (!dedupKey || seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);
    seenChannelKeys.add(chKey);

    const { tier, curationScore } =
      typeof ch.curationScore === 'number' && ch.tier
        ? { tier: ch.tier, curationScore: ch.curationScore }
        : curateChannel(ch);

    if (tier === 'junk' && curationScore === 0) continue;

    results.push({
      cid: isHLS ? '' : dedupKey,
      streamUrl: isHLS ? primary.streamUrl ?? null : null,
      protocol: isHLS ? 'hls' : 'acestream',
      streamKind: isHLS ? undefined : primary.streamKind || 'content_id',
      name: ch.canonicalName,
      canonicalName: ch.canonicalName,
      originalName: primary.originalName || ch.canonicalName,
      category: ch.manualCategory || ch.category,
      tier,
      curationScore,
      qualityTags: Array.isArray(primary.qualityTags) ? primary.qualityTags : [],
      regionTags:
        Array.isArray(primary.regionTags) && primary.regionTags.length > 0 ? primary.regionTags : undefined,
      availability: typeof primary.availability === 'number' ? primary.availability : null,
      bitrateKbps: typeof primary.bitrateKbps === 'number' ? primary.bitrateKbps : null,
      logoUrl: ch.logoUrl || undefined,
      inLibrary: true,
      channelKey: chKey,
      origin: 'library',
      sourceName: 'Library',
    });
  }

  results.sort((a, b) => {
    if ((b.curationScore ?? 0) !== (a.curationScore ?? 0)) {
      return (b.curationScore ?? 0) - (a.curationScore ?? 0);
    }
    const avA = typeof a.availability === 'number' ? a.availability : -1;
    const avB = typeof b.availability === 'number' ? b.availability : -1;
    if (avB !== avA) return avB - avA;
    return a.name.localeCompare(b.name);
  });

  return {
    query: trimmed,
    results: results.slice(0, 80),
    sources: liveRes.sources,
    liveError: liveRes.ok ? null : liveRes.error || 'Live search unavailable',
  };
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

  const seenCids = new Set<string>();
  const matched = [];
  const sourceStats = new Map<string, DiscoverSourceSummary>();

  for (const sr of searchResults) {
    for (const src of sr.sources || []) {
      const prev = sourceStats.get(src.name);
      if (!prev) {
        sourceStats.set(src.name, { ...src });
      } else {
        prev.count += src.count;
        if (src.status === 'ok') prev.status = 'ok';
      }
    }

    for (const item of sr.items || []) {
      const cid = typeof item.cid === 'string' ? item.cid.toLowerCase() : '';
      if (!cid || seenCids.has(cid)) continue;

      const { canonical } = normalizeChannelName(item.name || '');
      if (!matchesTargetChannel(canonical, channelKey, targetChannel.canonicalName, aliasKeys)) {
        continue;
      }

      seenCids.add(cid);
      matched.push({ ...item, cid, sourceId: 'discover-backups' });
    }
  }

  const latestStore = await loadStandaloneStore();
  if (!hasOwn(latestStore.channels || {}, channelKey)) {
    throw new Error('Channel no longer exists');
  }

  const beforeCount = latestStore.channels[channelKey].ids.length;
  const channels = { ...latestStore.channels };
  if (matched.length > 0) {
    mergeExtracted(channels, matched, null, { forceChannelKey: channelKey });
    await saveStandaloneStore({ ...latestStore, channels });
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
    sources: [...sourceStats.values()],
  };
}
