// ── AceDeck Server — Engine Status, Playback & Stream Probing Routes ──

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
  isSameOriginUrl,
  isValidExternalHttpUrl,
} from '../validation.mjs';

const MAX_ENGINE_JSON_BYTES = 1024 * 1024;

function buildStopCommandUrl(cmdUrl) {
  const u = new URL(cmdUrl);
  u.searchParams.set('method', 'stop');
  return u.toString();
}

export function createEngineRouter(deps = {}) {
  const router = Router();
  const fetchWithTimeout = deps.fetchWithTimeout || defaultFetchWithTimeout;
  const releaseResponse = deps.releaseResponse || defaultReleaseResponse;
  const readResponseJsonWithLimit = deps.readResponseJsonWithLimit || defaultReadResponseJsonWithLimit;
  const probeHLSUrl = deps.probeHLSUrl || defaultProbeHLSUrl;
  const probeStream = deps.probeStream || defaultProbeStream;
  const loadStore = deps.loadStore || defaultLoadStore;

// Engine status check
router.get('/api/engine/status', asyncHandler(async (req, res) => {
  const store = loadStore();
  const { engineHost, enginePort } = store.settings;
  const engineUrl = buildEngineUrl(engineHost, enginePort);

  try {
    const r = await fetchWithTimeout(
      `${engineUrl}/webui/api/service?method=get_version`,
      { redirect: 'manual' },
      3000
    );
    if (r.ok) {
      const data = await readResponseJsonWithLimit(r, MAX_ENGINE_JSON_BYTES);
      const version = data?.result?.version ?? data?.version ?? null;
      return res.json({ online: true, version, host: engineHost, port: enginePort });
    }
    releaseResponse(r);
    res.json({ online: false, version: null, host: engineHost, port: enginePort });
  } catch {
    res.json({ online: false, version: null, host: engineHost, port: enginePort });
  }
}));

// Launch stream directly in local Ace Stream Engine player (Ace Player HD / VLC)
router.post('/api/engine/play', asyncHandler(async (req, res) => {
  const { cid, streamKind, preferredPlayer } = req.body || {};
  if (!cid || !/^[a-fA-F0-9]{40}$/.test(cid)) {
    return res.status(400).json({ ok: false, dead: true, error: 'Invalid ID' });
  }

  const store = loadStore();
  const { engineHost, enginePort } = store.settings;
  const engineUrl = buildEngineUrl(engineHost, enginePort);

  const firstParam = streamKind === 'infohash' ? 'infohash' : 'id';
  const secondParam = firstParam === 'infohash' ? 'id' : 'infohash';

  try {
    // 1. Pre-flight: detect which parameter (`infohash` vs `id`) the Engine can actually resolve
    let workingParam = null;
    for (const p of [firstParam, secondParam]) {
      try {
        const checkRes = await fetchWithTimeout(
          `${engineUrl}/ace/getstream?${p}=${cid}&format=json`,
          { redirect: 'manual' },
          4500
        );
        if (!checkRes.ok) {
          releaseResponse(checkRes);
          continue;
        }
        const checkData = await readResponseJsonWithLimit(checkRes, MAX_ENGINE_JSON_BYTES).catch(() => null);
        const rawStatUrl = checkData?.stat_url ?? checkData?.response?.stat_url ?? null;
        const rawCmdUrl = checkData?.command_url ?? checkData?.response?.command_url ?? null;
        // Strict exact same-origin check prevents a compromised LAN engine from pivoting to localhost
        const statUrl = rawStatUrl && isSameOriginUrl(rawStatUrl, engineUrl) ? rawStatUrl : null;
        const cmdUrl = rawCmdUrl && isSameOriginUrl(rawCmdUrl, engineUrl) ? rawCmdUrl : null;

        if (cmdUrl) {
          const stopRes = await fetchWithTimeout(
            buildStopCommandUrl(cmdUrl),
            { redirect: 'manual' },
            1500
          ).catch(() => null);
          releaseResponse(stopRes);
        }

        if (statUrl) {
          workingParam = p;
          break;
        }
      } catch {
        // try next param
      }
    }

    if (!workingParam) {
      return res.json({
        ok: false,
        dead: true,
        error: 'Stream offline / cannot get transport file',
      });
    }

    // 2. Open in local player using the verified working parameter
    const openParam = workingParam === 'infohash' ? 'infohash' : 'content_id';
    const pRes = await fetchWithTimeout(
      `${engineUrl}/server/api?api_version=3&method=get_available_players&${openParam}=${cid}`,
      { redirect: 'manual' },
      4000
    );
    if (!pRes.ok) {
      releaseResponse(pRes);
      return res.json({ ok: false, error: `HTTP ${pRes.status}` });
    }
    const pData = await readResponseJsonWithLimit(pRes, MAX_ENGINE_JSON_BYTES);
    const players = Array.isArray(pData?.result?.players) ? pData.result.players : [];
    if (players.length === 0) return res.json({ ok: false, error: 'No players available' });

    const player = preferredPlayer
      ? players.find(p => String(p?.name || '').toLowerCase().includes(String(preferredPlayer).toLowerCase())) || players[0]
      : players[0];

    if (!player?.id) {
      return res.json({ ok: false, error: 'Invalid player response' });
    }

    const openRes = await fetchWithTimeout(
      `${engineUrl}/server/api?api_version=3&method=open_in_player&${openParam}=${cid}&player_id=${encodeURIComponent(player.id)}`,
      { redirect: 'manual' },
      5000
    );
    if (!openRes.ok) {
      releaseResponse(openRes);
      return res.json({ ok: false, error: `HTTP ${openRes.status}` });
    }
    const openData = await readResponseJsonWithLimit(openRes, MAX_ENGINE_JSON_BYTES).catch(() => ({}));
    if (openData?.error) return res.json({ ok: false, dead: true, error: openData.error });

    res.json({ ok: true, player: player.name || 'Player', resolvedAs: openParam });
  } catch (err) {
    res.json({ ok: false, error: String(err?.message || err) });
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
  } finally {
    res.removeListener?.('close', onClose);
  }
}));

  return router;
}

export const engineRouter = createEngineRouter();
