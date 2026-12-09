// ── AceDeck Server — Engine Status, Settings Helper, Pre-flight Verified Play & Probing Routes ──

import { Router } from 'express';
import {
  fetchWithTimeout as defaultFetchWithTimeout,
  releaseResponse as defaultReleaseResponse,
  readResponseJsonWithLimit as defaultReadResponseJsonWithLimit,
} from '../fetch-polyfill.mjs';
import { asyncHandler } from '../middleware/security.mjs';
import {
  probeHLSUrl as defaultProbeHLSUrl,
  probeStream as defaultProbeStream,
} from '../prober.mjs';
import { loadStore as defaultLoadStore } from '../store.mjs';
import {
  buildEngineUrl,
  isAllowedEngineOrigin,
  isValidExternalHttpUrl,
  resolveEngineCallbackUrl,
} from '../validation.mjs';

const MAX_ENGINE_JSON_BYTES = 1024 * 1024;

const RECOMMENDED_ENGINE_TUNING = {
  liveBufferSec: 25,
  vodBufferSec: 15,
  diskCacheGb: 2,
  uploadLimitPct: 80,
  port: 8621,
};

function abortableDelay(ms, signal) {
  if (signal?.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, ms);
    if (signal) {
      signal.addEventListener?.('abort', onAbort, { once: true });
    }
  });
}

function buildStopCommandUrl(cmdUrl) {
  const u = new URL(cmdUrl);
  u.searchParams.set('method', 'stop');
  return u.toString();
}

function resolvePreferredPlayerKeyword(explicitPref, settingsPref) {
  const raw = String(explicitPref || settingsPref || '').trim();
  if (!raw || raw.toLowerCase() === 'auto') return '';
  if (raw.toLowerCase() === 'aceplayer') return 'ace';
  if (raw.toLowerCase() === 'vlc') return 'vlc';
  return raw.toLowerCase();
}

export function createEngineRouter(deps = {}) {
  const router = Router();
  const fetchWithTimeout = deps.fetchWithTimeout || defaultFetchWithTimeout;
  const releaseResponse = deps.releaseResponse || defaultReleaseResponse;
  const readResponseJsonWithLimit = deps.readResponseJsonWithLimit || defaultReadResponseJsonWithLimit;
  const probeHLSUrl = deps.probeHLSUrl || defaultProbeHLSUrl;
  const probeStream = deps.probeStream || defaultProbeStream;
  const loadStore = deps.loadStore || defaultLoadStore;

  async function fetchEngineVersion(engineUrl) {
    try {
      const r = await fetchWithTimeout(
        `${engineUrl}/webui/api/service?method=get_version`,
        { redirect: 'manual' },
        3000
      );
      if (!r.ok) {
        releaseResponse(r);
        return { online: false, version: null, platform: null };
      }
      const data = await readResponseJsonWithLimit(r, MAX_ENGINE_JSON_BYTES).catch(() => null);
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
        { redirect: 'manual' },
        2500
      );
      if (!r.ok) {
        releaseResponse(r);
        return null;
      }
      const d = await readResponseJsonWithLimit(r, MAX_ENGINE_JSON_BYTES).catch(() => null);
      return typeof d?.result?.token === 'string' ? d.result.token : null;
    } catch {
      return null;
    }
  }

  // Engine status check
  router.get('/api/engine/status', asyncHandler(async (req, res) => {
    const store = loadStore();
    const { engineHost, enginePort } = store.settings;
    const engineUrl = buildEngineUrl(engineHost, enginePort);
    const info = await fetchEngineVersion(engineUrl);
    res.json({ online: info.online, version: info.version, platform: info.platform, host: engineHost, port: enginePort });
  }));

  // Engine tuning & settings inspection (auto-detects whether local Engine build exposes settings API)
  router.get('/api/engine/settings', asyncHandler(async (req, res) => {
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
          const r = await fetchWithTimeout(url, { redirect: 'manual' }, 2500);
          if (!r.ok) {
            releaseResponse(r);
            continue;
          }
          const data = await readResponseJsonWithLimit(r, MAX_ENGINE_JSON_BYTES).catch(() => null);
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
  router.post('/api/engine/settings', asyncHandler(async (req, res) => {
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
      const r = await fetchWithTimeout(
        `${engineUrl}/server/api?${params.toString()}`,
        { redirect: 'manual' },
        3500
      );
      if (!r.ok) {
        releaseResponse(r);
        return res.json({
          ok: false,
          supported: false,
          error: 'This Ace Stream Engine build requires manual buffer adjustment in System Tray Options',
        });
      }
      const data = await readResponseJsonWithLimit(r, MAX_ENGINE_JSON_BYTES).catch(() => null);
      if (data && !data.error) {
        return res.json({
          ok: true,
          supported: true,
          applied: {
            liveBufferSec: Math.round(liveBufferSec),
            vodBufferSec: vodBufferSec !== undefined ? Math.round(vodBufferSec) : undefined,
          },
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
  router.post('/api/engine/play', asyncHandler(async (req, res) => {
    const { cid, streamKind, preferredPlayer, skipHealthCheck } = req.body || {};
    if (!cid || !/^[a-fA-F0-9]{40}$/.test(cid)) {
      return res.status(400).json({ ok: false, dead: true, error: 'Invalid ID' });
    }

    const store = loadStore();
    const { engineHost, enginePort } = store.settings;
    const engineUrl = buildEngineUrl(engineHost, enginePort);

    const firstParam = streamKind === 'infohash' ? 'infohash' : 'id';
    const secondParam = firstParam === 'infohash' ? 'id' : 'infohash';

    const clientAbort = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) clientAbort.abort();
    };
    res.on?.('close', onClose);

    try {
      // 1. Pre-flight: detect which parameter (`infohash` vs `id`) resolves AND verify active peers/download
      let workingParam = null;
      let preflightHealthy = false;
      let preflightPeers = 0;
      let preflightSpeed = 0;
      let resolvedContentId = null;

      for (const p of [firstParam, secondParam]) {
        if (clientAbort.signal.aborted) break;
        let cmdUrl = null;
        try {
          const preflightPid = `pf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
          // Real Ace Stream Engine 3.2.6 often takes 3.5-6s to resolve transport file from P2P network
          const checkRes = await fetchWithTimeout(
            `${engineUrl}/ace/getstream?${p}=${cid}&format=json&pid=${preflightPid}`,
            { redirect: 'manual', signal: clientAbort.signal },
            8000
          );
          if (!checkRes.ok) {
            releaseResponse(checkRes);
            continue;
          }
          const checkData = await readResponseJsonWithLimit(checkRes, MAX_ENGINE_JSON_BYTES).catch(() => null);
          const rawStatUrl = checkData?.stat_url ?? checkData?.response?.stat_url ?? null;
          const rawCmdUrl = checkData?.command_url ?? checkData?.response?.command_url ?? null;
          const statUrl = resolveEngineCallbackUrl(rawStatUrl, engineUrl);
          cmdUrl = resolveEngineCallbackUrl(rawCmdUrl, engineUrl);

          if (!statUrl) continue;

          workingParam = p;

          if (skipHealthCheck) {
            preflightHealthy = true;
          } else {
            let firstPeerTick = null;
            let sawStatError = false;
            for (let tick = 0; tick < 8; tick++) {
              if (clientAbort.signal.aborted) break;
              try {
                const sRes = await fetchWithTimeout(statUrl, { redirect: 'manual', signal: clientAbort.signal }, 2000);
                if (sRes.ok) {
                  const stat = await readResponseJsonWithLimit(sRes, MAX_ENGINE_JSON_BYTES).catch(() => null);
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
                      break;
                    }
                  }
                } else {
                  releaseResponse(sRes);
                }
              } catch {
                if (clientAbort.signal.aborted) break;
                // Ignore single poll error and retry briefly
              }
              if (tick < 7 && !clientAbort.signal.aborted) await abortableDelay(800, clientAbort.signal);
            }

            if (!preflightHealthy && !sawStatError && preflightPeers >= 2) {
              preflightHealthy = true;
            }
          }

          // Resolve infohash -> content_id while torrent metadata is still hot in Engine memory
          if (preflightHealthy && p === 'infohash' && !clientAbort.signal.aborted) {
            try {
              const gcRes = await fetchWithTimeout(
                `${engineUrl}/server/api?api_version=3&method=get_content_id&infohash=${cid}`,
                { redirect: 'manual', signal: clientAbort.signal },
                3000
              );
              if (gcRes.ok) {
                const gcData = await readResponseJsonWithLimit(gcRes, MAX_ENGINE_JSON_BYTES).catch(() => null);
                const cidRes = gcData?.result?.content_id;
                if (typeof cidRes === 'string' && /^[a-fA-F0-9]{40}$/.test(cidRes)) {
                  resolvedContentId = cidRes;
                }
              } else {
                releaseResponse(gcRes);
              }
            } catch {
              // Post-stop fallback retained below
            }
          }
          break;
        } catch {
          if (clientAbort.signal.aborted) break;
          // Try next param
        } finally {
          if (cmdUrl) {
            const stopRes = await fetchWithTimeout(
              buildStopCommandUrl(cmdUrl),
              { redirect: 'manual' },
              1500
            ).catch(() => null);
            releaseResponse(stopRes);
          }
        }
      }

      if (clientAbort.signal.aborted || res.writableEnded) return;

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
              { redirect: 'manual', signal: clientAbort.signal },
              3000
            );
            if (gcRes.ok) {
              const gcData = await readResponseJsonWithLimit(gcRes, MAX_ENGINE_JSON_BYTES).catch(() => null);
              const resolvedCid = gcData?.result?.content_id;
              if (typeof resolvedCid === 'string' && /^[a-fA-F0-9]{40}$/.test(resolvedCid)) {
                openParam = 'content_id';
                openId = resolvedCid;
              }
            } else {
              releaseResponse(gcRes);
            }
          } catch {
            // Fallback to raw infohash if engine doesn't support get_content_id
          }
        }
      }

      if (clientAbort.signal.aborted || res.writableEnded) return;

      const pRes = await fetchWithTimeout(
        `${engineUrl}/server/api?api_version=3&method=get_available_players&${openParam}=${openId}`,
        { redirect: 'manual', signal: clientAbort.signal },
        4000
      );
      if (!pRes.ok) {
        releaseResponse(pRes);
        if (clientAbort.signal.aborted || res.writableEnded) return;
        return res.json({ ok: false, error: `HTTP ${pRes.status}` });
      }
      const pData = await readResponseJsonWithLimit(pRes, MAX_ENGINE_JSON_BYTES);
      if (clientAbort.signal.aborted || res.writableEnded) return;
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
        { redirect: 'manual', signal: clientAbort.signal },
        10000
      );
      if (!openRes.ok) {
        releaseResponse(openRes);
        if (clientAbort.signal.aborted || res.writableEnded) return;
        return res.json({ ok: false, error: `HTTP ${openRes.status}` });
      }
      const openData = await readResponseJsonWithLimit(openRes, MAX_ENGINE_JSON_BYTES).catch(() => ({}));
      if (clientAbort.signal.aborted || res.writableEnded) return;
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
      if (clientAbort.signal.aborted || res.writableEnded || err?.name === 'AbortError') return;
      res.json({ ok: false, error: String(err?.message || err) });
    } finally {
      res.removeListener?.('close', onClose);
    }
  }));

  // Probe a single CID or HLS URL
  router.post('/api/probe', asyncHandler(async (req, res) => {
    const { cid, streamUrl, streamKind, engineUrl } = req.body || {};

    // HLS probe path
    if (streamUrl && !cid) {
      if (!isValidExternalHttpUrl(streamUrl)) {
        return res.status(400).json({ error: 'Invalid streamUrl (must be http:// or https:// and non-metadata)' });
      }
      const clientAbort = new AbortController();
      const onClose = () => {
        if (!res.writableEnded) clientAbort.abort();
      };
      res.on?.('close', onClose);
      try {
        const telemetry = await probeHLSUrl(streamUrl, clientAbort.signal);
        if (clientAbort.signal.aborted || res.writableEnded) return;
        return res.json({ cid: streamUrl, telemetry });
      } catch (err) {
        if (clientAbort.signal.aborted || res.writableEnded || err?.name === 'AbortError') return;
        throw err;
      } finally {
        res.removeListener?.('close', onClose);
      }
    }

    // Ace Stream probe path
    if (!cid || !/^[a-fA-F0-9]{40}$/.test(cid)) {
      return res.status(400).json({ error: 'Invalid Content ID (must be 40-char hex) or streamUrl required' });
    }

    const store = loadStore();
    const { engineHost, enginePort, probeDurationSec } = store.settings;
    let targetEngineUrl = buildEngineUrl(engineHost, enginePort);
    if (engineUrl) {
      if (!isAllowedEngineOrigin(engineUrl, engineHost, enginePort)) {
        return res.status(400).json({
          error: 'Invalid engineUrl (must be a clean origin matching configured engine host and port)',
        });
      }
      targetEngineUrl = new URL(engineUrl.trim()).origin;
    }

    const clientAbort = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) clientAbort.abort();
    };
    res.on?.('close', onClose);
    try {
      const telemetry = await probeStream(
        cid,
        targetEngineUrl,
        probeDurationSec,
        streamKind || 'content_id',
        clientAbort.signal
      );
      if (clientAbort.signal.aborted || res.writableEnded) return;
      res.json({ cid, telemetry });
    } catch (err) {
      if (clientAbort.signal.aborted || res.writableEnded || err?.name === 'AbortError') return;
      throw err;
    } finally {
      res.removeListener?.('close', onClose);
    }
  }));

  return router;
}

export const engineRouter = createEngineRouter();
