// ── AceDeck Server — Engine Status, Settings Helper, Pre-flight Verified Play & Probing Routes ──

import { Router } from 'express';
import { fetchWithTimeout } from '../fetch-polyfill.mjs';
import { asyncHandler } from '../middleware/security.mjs';
import { probeHLSUrl, probeStream } from '../prober.mjs';
import { loadStore } from '../store.mjs';
import { buildEngineUrl, isAllowedEngineUrl, isValidExternalHttpUrl } from '../validation.mjs';

export const engineRouter = Router();

const RECOMMENDED_ENGINE_TUNING = {
  liveBufferSec: 25,
  vodBufferSec: 15,
  diskCacheGb: 2,
  uploadLimitPct: 80,
  port: 8621,
};

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function resolvePreferredPlayerKeyword(explicitPref, settingsPref) {
  const raw = String(explicitPref || settingsPref || '').trim();
  if (!raw || raw.toLowerCase() === 'auto') return '';
  if (raw.toLowerCase() === 'aceplayer') return 'ace';
  if (raw.toLowerCase() === 'vlc') return 'vlc';
  return raw.toLowerCase();
}

async function fetchEngineVersion(engineUrl) {
  try {
    const r = await fetchWithTimeout(`${engineUrl}/webui/api/service?method=get_version`, {}, 3000);
    if (!r.ok) return { online: false, version: null, platform: null };
    const data = await r.json().catch(() => null);
    const version = data?.result?.version ?? data?.version ?? null;
    const platform = data?.result?.platform ?? null;
    return { online: true, version, platform };
  } catch {
    return { online: false, version: null, platform: null };
  }
}

async function getEngineToken(engineUrl) {
  try {
    const r = await fetchWithTimeout(
      `${engineUrl}/server/api?api_version=3&method=get_api_access_token`,
      {},
      2500
    );
    if (!r.ok) return null;
    const d = await r.json().catch(() => null);
    return typeof d?.result?.token === 'string' ? d.result.token : null;
  } catch {
    return null;
  }
}

// Engine status check
engineRouter.get('/api/engine/status', asyncHandler(async (req, res) => {
  const store = loadStore();
  const { engineHost, enginePort } = store.settings;
  const engineUrl = buildEngineUrl(engineHost, enginePort);
  const info = await fetchEngineVersion(engineUrl);
  res.json({ online: info.online, version: info.version, platform: info.platform, host: engineHost, port: enginePort });
}));

// Engine tuning & settings inspection (auto-detects whether local Engine build exposes settings API)
engineRouter.get('/api/engine/settings', asyncHandler(async (req, res) => {
  const store = loadStore();
  const { engineHost, enginePort } = store.settings;
  const engineUrl = buildEngineUrl(engineHost, enginePort);

  const info = await fetchEngineVersion(engineUrl);
  if (!info.online) {
    return res.json({
      online: false,
      version: null,
      platform: null,
      supported: false,
      currentSettings: null,
      recommended: RECOMMENDED_ENGINE_TUNING,
    });
  }

  const token = await getEngineToken(engineUrl);
  let supported = false;
  let currentSettings = null;

  if (token) {
    const endpoints = [
      `${engineUrl}/server/api?api_version=3&method=get_settings&token=${encodeURIComponent(token)}`,
      `${engineUrl}/webui/api/service?method=get_settings&token=${encodeURIComponent(token)}`,
    ];
    for (const url of endpoints) {
      try {
        const r = await fetchWithTimeout(url, {}, 2500);
        if (!r.ok) continue;
        const data = await r.json().catch(() => null);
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

  res.json({
    online: true,
    version: info.version,
    platform: info.platform,
    supported,
    currentSettings,
    recommended: RECOMMENDED_ENGINE_TUNING,
  });
}));

// Apply recommended/custom buffer settings when the local Engine exposes set_settings
engineRouter.post('/api/engine/settings', asyncHandler(async (req, res) => {
  const liveBufferSec = Number(req.body?.liveBufferSec);
  const vodBufferSec = req.body?.vodBufferSec !== undefined ? Number(req.body.vodBufferSec) : undefined;
  if (!Number.isFinite(liveBufferSec) || liveBufferSec < 5 || liveBufferSec > 60) {
    return res.status(400).json({ ok: false, error: 'liveBufferSec must be between 5 and 60' });
  }
  if (vodBufferSec !== undefined && (!Number.isFinite(vodBufferSec) || vodBufferSec < 5 || vodBufferSec > 60)) {
    return res.status(400).json({ ok: false, error: 'vodBufferSec must be between 5 and 60' });
  }

  const store = loadStore();
  const { engineHost, enginePort } = store.settings;
  const engineUrl = buildEngineUrl(engineHost, enginePort);
  const token = await getEngineToken(engineUrl);

  if (!token) {
    return res.json({
      ok: false,
      supported: false,
      error: 'Local Ace Stream Engine is offline or did not grant an API token',
    });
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
    const data = r.ok ? await r.json().catch(() => null) : null;
    if (data && !data.error) {
      return res.json({
        ok: true,
        supported: true,
        applied: { liveBufferSec: Math.round(liveBufferSec), vodBufferSec: vodBufferSec !== undefined ? Math.round(vodBufferSec) : undefined },
      });
    }
    return res.json({
      ok: false,
      supported: false,
      error: data?.error?.message || 'This Ace Stream Engine build requires manual buffer adjustment in System Tray Options',
    });
  } catch (err) {
    return res.json({ ok: false, supported: false, error: String(err?.message || err) });
  }
}));

// Launch stream directly in local Ace Stream Engine player (Ace Player HD / VLC)
// Includes Pre-flight Live Health Verification so 0-peer / stalled swarms trigger failover instead of hanging the player.
engineRouter.post('/api/engine/play', asyncHandler(async (req, res) => {
  const { cid, streamKind, preferredPlayer, skipHealthCheck } = req.body || {};
  if (!cid || !/^[a-fA-F0-9]{40}$/.test(cid)) {
    return res.status(400).json({ ok: false, dead: true, error: 'Invalid ID' });
  }

  const store = loadStore();
  const { engineHost, enginePort } = store.settings;
  const engineUrl = buildEngineUrl(engineHost, enginePort);

  const firstParam = streamKind === 'infohash' ? 'infohash' : 'id';
  const secondParam = firstParam === 'infohash' ? 'id' : 'infohash';

  try {
    // 1. Pre-flight: detect which parameter (`infohash` vs `id`) resolves AND verify active peers/download
    let workingParam = null;
    let preflightHealthy = false;
    let preflightPeers = 0;
    let preflightSpeed = 0;
    let resolvedContentId = null;

    for (const p of [firstParam, secondParam]) {
      let cmdUrl = null;
      try {
        // Real Ace Stream Engine 3.2.6 often takes 3.5-6s to resolve transport file from P2P network
        const checkRes = await fetchWithTimeout(
          `${engineUrl}/ace/getstream?${p}=${cid}&format=json`,
          {},
          8000
        );
        if (!checkRes.ok) continue;
        const checkData = await checkRes.json().catch(() => null);
        const rawStatUrl = checkData?.stat_url ?? checkData?.response?.stat_url ?? null;
        const rawCmdUrl = checkData?.command_url ?? checkData?.response?.command_url ?? null;
        const statUrl = rawStatUrl && isAllowedEngineUrl(rawStatUrl, engineHost) ? rawStatUrl : null;
        cmdUrl = rawCmdUrl && isAllowedEngineUrl(rawCmdUrl, engineHost) ? rawCmdUrl : null;

        if (!statUrl) continue;

        workingParam = p;

        if (skipHealthCheck) {
          preflightHealthy = true;
        } else {
          // Real Engine 3.2.6 returns {} on tick 0, discovers peers around tick 2-4, and starts downloading in prebuf.
          // Poll up to 8 ticks (800ms delay = ~5.6s post-getstream).
          let firstPeerTick = null;
          let sawStatError = false;
          for (let tick = 0; tick < 8; tick++) {
            try {
              const sRes = await fetchWithTimeout(statUrl, {}, 2000);
              if (sRes.ok) {
                const stat = await sRes.json().catch(() => null);
                const statErr = typeof stat?.error === 'string'
                  ? stat.error.trim()
                  : (typeof stat?.response?.error === 'string' ? stat.response.error.trim() : '');
                if (statErr) {
                  sawStatError = true;
                  break;
                }

                const status = stat?.status ?? stat?.response?.status ?? '';
                const peers = Number(stat?.peers ?? stat?.response?.peers ?? 0) || 0;
                const speed = Number(stat?.speed_down ?? stat?.response?.speed_down ?? 0) || 0;
                const downloaded = Number(stat?.downloaded ?? stat?.response?.downloaded ?? 0) || 0;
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
                    // Polled up to 4 more ticks after seeing peers without byte flow; stop early
                    break;
                  }
                }
              }
            } catch {
              // Ignore single poll error and retry briefly
            }
            if (tick < 7) await delay(800);
          }

          if (!preflightHealthy && !sawStatError && preflightPeers >= 2) {
            preflightHealthy = true;
          }
        }

        // Resolve infohash -> content_id while torrent metadata is still hot in Engine memory (BEFORE finally stops session)
        if (preflightHealthy && p === 'infohash') {
          try {
            const gcRes = await fetchWithTimeout(
              `${engineUrl}/server/api?api_version=3&method=get_content_id&infohash=${cid}`,
              {},
              3000
            );
            if (gcRes.ok) {
              const gcData = await gcRes.json().catch(() => null);
              const cidRes = gcData?.result?.content_id;
              if (typeof cidRes === 'string' && /^[a-fA-F0-9]{40}$/.test(cidRes)) {
                resolvedContentId = cidRes;
              }
            }
          } catch {
            // Post-stop fallback retained below
          }
        }
        break;
      } catch {
        // Try next param
      } finally {
        if (cmdUrl) {
          await fetchWithTimeout(`${cmdUrl}?method=stop`, {}, 1500).catch(() => {});
        }
      }
    }

    if (!workingParam) {
      return res.json({
        ok: false,
        dead: true,
        reason: 'unresolvable',
        error: 'Stream offline / cannot get transport file',
      });
    }

    if (!preflightHealthy) {
      return res.json({
        ok: false,
        dead: true,
        reason: 'no_peers',
        peers: preflightPeers,
        speedKbps: preflightSpeed,
        error: 'Stream has 0 active peers / stalled during pre-flight',
      });
    }

    // 2. Open in local player using the verified working parameter.
    // Ace Stream Engine 3.2+ Ace Player HD pops up "Malformed content id" when open_in_player
    // receives raw `infohash=`. Use resolved `content_id` (or post-stop fallback) when available.
    let openParam = workingParam === 'infohash' ? 'infohash' : 'content_id';
    let openId = cid;

    if (workingParam === 'infohash') {
      if (resolvedContentId) {
        openParam = 'content_id';
        openId = resolvedContentId;
      } else {
        try {
          const gcRes = await fetchWithTimeout(
            `${engineUrl}/server/api?api_version=3&method=get_content_id&infohash=${cid}`,
            {},
            3000
          );
          if (gcRes.ok) {
            const gcData = await gcRes.json().catch(() => null);
            const resolvedCid = gcData?.result?.content_id;
            if (typeof resolvedCid === 'string' && /^[a-fA-F0-9]{40}$/.test(resolvedCid)) {
              openParam = 'content_id';
              openId = resolvedCid;
            }
          }
        } catch {
          // Fallback to raw infohash if engine doesn't support get_content_id
        }
      }
    }

    const pRes = await fetchWithTimeout(
      `${engineUrl}/server/api?api_version=3&method=get_available_players&${openParam}=${openId}`,
      {},
      4000
    );
    if (!pRes.ok) return res.json({ ok: false, error: `HTTP ${pRes.status}` });
    const pData = await pRes.json();
    const players = Array.isArray(pData?.result?.players) ? pData.result.players : [];
    if (players.length === 0) return res.json({ ok: false, error: 'No players available' });

    const prefKeyword = resolvePreferredPlayerKeyword(preferredPlayer, store.settings.preferredPlayer);
    const player = prefKeyword
      ? players.find(p => String(p?.name || '').toLowerCase().includes(prefKeyword)) || players[0]
      : players[0];

    if (!player?.id) {
      return res.json({ ok: false, error: 'Invalid player response' });
    }

    const openRes = await fetchWithTimeout(
      `${engineUrl}/server/api?api_version=3&method=open_in_player&${openParam}=${openId}&player_id=${encodeURIComponent(player.id)}`,
      {},
      10000
    );
    if (!openRes.ok) {
      return res.json({ ok: false, error: `HTTP ${openRes.status}` });
    }
    const openData = await openRes.json().catch(() => ({}));
    if (openData?.error) return res.json({ ok: false, dead: true, error: openData.error });

    res.json({
      ok: true,
      player: player.name || 'Player',
      resolvedAs: workingParam === 'infohash' ? 'infohash' : 'content_id',
      openParam,
      openId,
      peers: preflightPeers,
      speedKbps: preflightSpeed,
    });
  } catch (err) {
    res.json({ ok: false, error: String(err?.message || err) });
  }
}));

// Probe a single CID or HLS URL
engineRouter.post('/api/probe', asyncHandler(async (req, res) => {
  const { cid, streamUrl, streamKind, engineUrl } = req.body || {};

  // HLS probe path
  if (streamUrl && !cid) {
    if (!isValidExternalHttpUrl(streamUrl)) {
      return res.status(400).json({ error: 'Invalid streamUrl (must be http:// or https:// and non-metadata)' });
    }
    const telemetry = await probeHLSUrl(streamUrl);
    return res.json({ cid: streamUrl, telemetry });
  }

  // Ace Stream probe path
  if (!cid || !/^[a-fA-F0-9]{40}$/.test(cid)) {
    return res.status(400).json({ error: 'Invalid Content ID (must be 40-char hex) or streamUrl required' });
  }

  const store = loadStore();
  const { engineHost, enginePort, probeDurationSec } = store.settings;
  let targetEngineUrl = buildEngineUrl(engineHost, enginePort);
  if (engineUrl) {
    if (!isAllowedEngineUrl(engineUrl, engineHost)) {
      return res.status(400).json({ error: 'Invalid engineUrl (must target localhost or configured engineHost)' });
    }
    targetEngineUrl = engineUrl;
  }

  const telemetry = await probeStream(cid, targetEngineUrl, probeDurationSec, streamKind || 'content_id');
  res.json({ cid, telemetry });
}));
