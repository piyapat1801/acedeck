// ── AceDeck Server — Engine Status, Playback & Stream Probing Routes ──

import { Router } from 'express';
import { fetchWithTimeout } from '../fetch-polyfill.mjs';
import { asyncHandler } from '../middleware/security.mjs';
import { probeHLSUrl, probeStream } from '../prober.mjs';
import { loadStore } from '../store.mjs';
import { buildEngineUrl, isAllowedEngineUrl, isValidExternalHttpUrl } from '../validation.mjs';

export const engineRouter = Router();

// Engine status check
engineRouter.get('/api/engine/status', asyncHandler(async (req, res) => {
  const store = loadStore();
  const { engineHost, enginePort } = store.settings;
  const engineUrl = buildEngineUrl(engineHost, enginePort);

  try {
    const r = await fetchWithTimeout(`${engineUrl}/webui/api/service?method=get_version`, {}, 3000);
    if (r.ok) {
      const data = await r.json();
      const version = data?.result?.version ?? data?.version ?? null;
      return res.json({ online: true, version, host: engineHost, port: enginePort });
    }
    res.json({ online: false, version: null, host: engineHost, port: enginePort });
  } catch {
    res.json({ online: false, version: null, host: engineHost, port: enginePort });
  }
}));

// Launch stream directly in local Ace Stream Engine player (Ace Player HD / VLC)
engineRouter.post('/api/engine/play', asyncHandler(async (req, res) => {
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
          {},
          4500
        );
        if (!checkRes.ok) continue;
        const checkData = await checkRes.json().catch(() => null);
        const rawStatUrl = checkData?.stat_url ?? checkData?.response?.stat_url ?? null;
        const rawCmdUrl = checkData?.command_url ?? checkData?.response?.command_url ?? null;
        const statUrl = rawStatUrl && isAllowedEngineUrl(rawStatUrl, engineHost) ? rawStatUrl : null;
        const cmdUrl = rawCmdUrl && isAllowedEngineUrl(rawCmdUrl, engineHost) ? rawCmdUrl : null;

        if (statUrl) {
          workingParam = p;
          if (cmdUrl) {
            await fetchWithTimeout(`${cmdUrl}?method=stop`, {}, 1500).catch(() => {});
          }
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
      {},
      4000
    );
    if (!pRes.ok) return res.json({ ok: false, error: `HTTP ${pRes.status}` });
    const pData = await pRes.json();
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
      {},
      5000
    );
    if (!openRes.ok) {
      return res.json({ ok: false, error: `HTTP ${openRes.status}` });
    }
    const openData = await openRes.json().catch(() => ({}));
    if (openData?.error) return res.json({ ok: false, dead: true, error: openData.error });

    res.json({ ok: true, player: player.name || 'Player', resolvedAs: openParam });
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
