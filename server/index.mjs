// ── AceDeck Server — Express API + Persistence ──

import express from 'express';
import cors from 'cors';
import { readFileSync, writeFileSync, existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchAllSources, extractFromHTMLText, proxyFetchPage } from './aggregator.mjs';
import { probeStream, probeHLSUrl } from './prober.mjs';
import { fetch, abortSignalTimeout } from './fetch-polyfill.mjs';
import { curateChannel, curateChannelMap } from './curator.mjs';
import { fetchAllSchedules, linkEventsToChannels } from './schedule-fetcher.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.ACEDECK_DATA_DIR || join(__dirname, '..', 'data');
const STORE_PATH = join(DATA_DIR, 'store.json');
const PORT = parseInt(process.env.ACEDECK_PORT, 10) || 3069;
const PRESETS_PATH = join(__dirname, 'verified-presets.json');

const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));

/* ── Persistence ── */

function loadStore() {
  try {
    if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
    if (!existsSync(STORE_PATH)) {
      const defaults = {
        settings: { engineHost: '127.0.0.1', enginePort: 6878, probeDurationSec: 10, autoPromote: true },
        sources: [],
        channels: {},
        schedule: [],
      };
      writeFileSync(STORE_PATH, JSON.stringify(defaults, null, 2));
      return defaults;
    }
    return JSON.parse(readFileSync(STORE_PATH, 'utf-8'));
  } catch (err) {
    console.error('[store] Failed to load:', err.message);
    return { settings: { engineHost: '127.0.0.1', enginePort: 6878, probeDurationSec: 10, autoPromote: true }, sources: [], channels: {}, schedule: [] };
  }
}

function saveStore(store) {
  try {
    if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
    const tmp = STORE_PATH + '.tmp';
    writeFileSync(tmp, JSON.stringify(store, null, 2));
    writeFileSync(STORE_PATH, readFileSync(tmp));
    try { unlinkSync(tmp); } catch {}
  } catch (err) {
    console.error('[store] Failed to save:', err.message);
  }
}

/* ── Routes ── */

// Get full store
app.get('/api/store', (req, res) => {
  res.json(loadStore());
});

// Save full store
app.post('/api/store', (req, res) => {
  saveStore(req.body);
  res.json({ ok: true });
});

// Engine status check
app.get('/api/engine/status', async (req, res) => {
  const store = loadStore();
  const { engineHost, enginePort } = store.settings;
  const engineUrl = `http://${engineHost}:${enginePort}`;

  try {
    const r = await fetch(`${engineUrl}/webui/api/service?method=get_version`, {
      signal: abortSignalTimeout(3000),
    });
    if (r.ok) {
      const data = await r.json();
      const version = data?.result?.version ?? data?.version ?? null;
      return res.json({ online: true, version, host: engineHost, port: enginePort });
    }
    res.json({ online: false, version: null, host: engineHost, port: enginePort });
  } catch {
    res.json({ online: false, version: null, host: engineHost, port: enginePort });
  }
});

// Launch stream directly in local Ace Stream Engine player (Ace Player HD / VLC)
// Pre-flight verifies whether the 40-hex works as `infohash` or `id` BEFORE opening the player,
// so Ace Stream Player NEVER pops up "cannot get transport file".
app.post('/api/engine/play', async (req, res) => {
  const { cid, streamKind, preferredPlayer } = req.body;
  if (!cid || !/^[a-fA-F0-9]{40}$/.test(cid)) {
    return res.status(400).json({ ok: false, dead: true, error: 'Invalid ID' });
  }

  const store = loadStore();
  const { engineHost, enginePort } = store.settings;
  const engineUrl = `http://${engineHost}:${enginePort}`;

  const firstParam = streamKind === 'infohash' ? 'infohash' : 'id';
  const secondParam = firstParam === 'infohash' ? 'id' : 'infohash';

  try {
    // 1. Pre-flight: detect which parameter (`infohash` vs `id`) the Engine can actually resolve
    let workingParam = null;
    for (const p of [firstParam, secondParam]) {
      try {
        const checkRes = await fetch(
          `${engineUrl}/ace/getstream?${p}=${cid}&format=json`,
          { signal: abortSignalTimeout(4500) }
        );
        if (!checkRes.ok) continue;
        const checkData = await checkRes.json().catch(() => null);
        const statUrl = checkData?.stat_url ?? checkData?.response?.stat_url ?? null;
        const cmdUrl = checkData?.command_url ?? checkData?.response?.command_url ?? null;

        if (statUrl) {
          workingParam = p;
          // Stop the preflight session cleanly before handing off to player
          if (cmdUrl) {
            fetch(`${cmdUrl}?method=stop`, { signal: abortSignalTimeout(2000) }).catch(() => {});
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
    const pRes = await fetch(
      `${engineUrl}/server/api?api_version=3&method=get_available_players&${openParam}=${cid}`,
      { signal: abortSignalTimeout(4000) }
    );
    if (!pRes.ok) return res.json({ ok: false, error: `HTTP ${pRes.status}` });
    const pData = await pRes.json();
    const players = pData?.result?.players || [];
    if (players.length === 0) return res.json({ ok: false, error: 'No players available' });

    const player = preferredPlayer
      ? players.find(p => p.name.toLowerCase().includes(preferredPlayer.toLowerCase())) || players[0]
      : players[0];

    const openRes = await fetch(
      `${engineUrl}/server/api?api_version=3&method=open_in_player&${openParam}=${cid}&player_id=${encodeURIComponent(player.id)}`,
      { signal: abortSignalTimeout(5000) }
    );
    const openData = await openRes.json().catch(() => ({}));
    if (openData?.error) return res.json({ ok: false, dead: true, error: openData.error });

    res.json({ ok: true, player: player.name, resolvedAs: openParam });
  } catch (err) {
    res.json({ ok: false, error: String(err?.message || err) });
  }
});

// Sync all enabled sources
app.post('/api/sources/sync-all', async (req, res) => {
  const store = loadStore();
  const { results, extracted } = await fetchAllSources(store.sources);

  const channels = { ...store.channels };
  mergeExtracted(channels, extracted);

  // Update source sync status (including exact error message)
  for (const r of results) {
    const src = store.sources.find(s => s.id === r.sourceId);
    if (src) {
      src.lastSyncStatus = r.status;
      src.lastSyncAt = new Date().toISOString();
      src.extractedCount = r.extractedCount;
      src.lastSyncError = r.error || null;
    }
  }

  store.channels = channels;
  // Re-link existing schedule events to newly synced channels
  if (Array.isArray(store.schedule) && store.schedule.length > 0) {
    store.schedule = linkEventsToChannels(store.schedule, store.channels);
  }
  saveStore(store);
  res.json({ results, channels, schedule: store.schedule });
});

// Sync single source
app.post('/api/sources/sync/:id', async (req, res) => {
  const store = loadStore();
  const source = store.sources.find(s => s.id === req.params.id);
  if (!source) return res.status(404).json({ error: 'Source not found' });

  const { results, extracted } = await fetchAllSources([{ ...source, enabled: true }]);
  const channels = { ...store.channels };
  mergeExtracted(channels, extracted);

  if (results[0]) {
    source.lastSyncStatus = results[0].status;
    source.lastSyncAt = new Date().toISOString();
    source.extractedCount = results[0].extractedCount;
    source.lastSyncError = results[0].error || null;
  }

  store.channels = channels;
  saveStore(store);
  res.json({ result: results[0], channels });
});

// Probe a single CID or HLS URL
app.post('/api/probe', async (req, res) => {
  const { cid, streamUrl, streamKind, engineUrl } = req.body;

  // HLS probe path
  if (streamUrl && !cid) {
    const telemetry = await probeHLSUrl(streamUrl);
    return res.json({ cid: streamUrl, telemetry });
  }

  // Ace Stream probe path
  if (!cid || !/^[a-fA-F0-9]{40}$/.test(cid)) {
    return res.status(400).json({ error: 'Invalid Content ID (must be 40-char hex) or streamUrl required' });
  }

  const store = loadStore();
  const { engineHost, enginePort, probeDurationSec } = store.settings;
  const url = engineUrl || `http://${engineHost}:${enginePort}`;

  const telemetry = await probeStream(cid, url, probeDurationSec, streamKind || 'content_id');
  res.json({ cid, telemetry });
});

// Proxy-fetch HTML page and extract IDs
app.post('/api/parse/page', async (req, res) => {
  const { url } = req.body;
  if (!url) return res.status(400).json({ error: 'URL required' });

  const { error, html } = await proxyFetchPage(url);
  if (error) return res.json({ error, items: [] });

  const items = extractFromHTMLText(html);
  res.json({ error: null, items });
});

// Proxy-fetch XMLTV EPG
app.post('/api/parse/epg', async (req, res) => {
  const { url } = req.body;
  if (!url) return res.status(400).json({ error: 'URL required' });

  try {
    const r = await fetch(url, {
      signal: abortSignalTimeout(15000),
      headers: { 'User-Agent': 'AceDeck/1.0' },
    });
    if (!r.ok) return res.json({ error: `HTTP ${r.status}`, events: [] });
    const xml = await r.text();

    const events = [];
    const progRe = /<programme\s+start="([^"]+)"\s+stop="([^"]*)"[^>]*>([\s\S]*?)<\/programme>/gi;
    let m;

    while ((m = progRe.exec(xml)) !== null) {
      const startStr = m[1];
      const stopStr = m[2];
      const body = m[3];

      const titleMatch = body.match(/<title[^>]*>([^<]+)<\/title>/i);
      const subMatch = body.match(/<sub-title[^>]*>([^<]+)<\/sub-title>/i);
      const catMatch = body.match(/<category[^>]*>([^<]+)<\/category>/i);

      const title = titleMatch ? titleMatch[1].trim() : 'Unknown';
      const competition = subMatch ? subMatch[1].trim() : (catMatch ? catMatch[1].trim() : '');

      const parseXMLTVDate = (s) => {
        if (!s) return null;
        const p = s.match(/(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\s*([+-]\d{4})?/);
        if (!p) return null;
        return new Date(`${p[1]}-${p[2]}-${p[3]}T${p[4]}:${p[5]}:${p[6]}${p[7] ? p[7].replace(/(\d{2})(\d{2})/, '$1:$2') : '+00:00'}`).toISOString();
      };

      events.push({
        id: `epg-${events.length}`,
        title,
        competition,
        startTime: parseXMLTVDate(startStr) || startStr,
        endTime: parseXMLTVDate(stopStr) || null,
        linkedChannels: [],
        source: 'epg',
      });
    }

    res.json({ error: null, events });
  } catch (err) {
    res.json({ error: String(err?.message || err), events: [] });
  }
});

// Verified presets endpoint
app.get('/api/presets', (req, res) => {
  try {
    if (!existsSync(PRESETS_PATH)) return res.json([]);
    const presets = JSON.parse(readFileSync(PRESETS_PATH, 'utf-8'));
    res.json(Array.isArray(presets) ? presets : []);
  } catch {
    res.json([]);
  }
});

// Curate store channels (tag tiers + optionally purge junk)
app.post('/api/store/curate', (req, res) => {
  const purgeJunk = req.body?.purgeJunk !== false; // default true
  const store = loadStore();
  const { channels, stats } = curateChannelMap(store.channels, { purgeJunk });
  store.channels = channels;
  if (Array.isArray(store.schedule) && store.schedule.length > 0) {
    store.schedule = linkEventsToChannels(store.schedule, store.channels);
  }
  saveStore(store);
  res.json({ channels, stats, schedule: store.schedule });
});

// Sync live sports schedules from public APIs & auto-link to real channels
app.post('/api/schedule/sync', async (req, res) => {
  const store = loadStore();
  const { events: autoEvents, feedResults } = await fetchAllSchedules(store.channels);

  // Preserve manual events (never wipe user-created items)
  const manualEvents = (store.schedule || []).filter(ev => ev.origin !== 'auto' && !String(ev.id || '').startsWith('auto-'));
  const merged = [...manualEvents, ...autoEvents].sort(
    (a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime()
  );

  store.schedule = merged;
  saveStore(store);
  res.json({ events: merged, feedResults });
});

/* ── Channel Merge Logic ── */

function mergeExtracted(channels, extracted) {
  const NOISE = /\b(HD|FHD|UHD|4K|1080[pi]?|720p|480p|50fps|60fps|backup|donor|uk|es|th|ar)\b|\[.*?\]|\(.*?\)/gi;

  for (const item of extracted) {
    // HLS items use streamUrl as unique key; acestream items use cid
    const isHLS = item.protocol === 'hls' || (!item.cid && item.streamUrl);
    const uniqueKey = isHLS ? item.streamUrl : item.cid;
    if (!uniqueKey) continue;

    const rawName = item.name || uniqueKey;
    const canonical = rawName.replace(NOISE, '').replace(/\s+/g, ' ').trim() || rawName;
    const key = canonical.toLowerCase().replace(/[^a-z0-9\u0E00-\u0E7F]+/g, '-').replace(/(^-|-$)/g, '');

    const tagMatches = rawName.match(/\b(HD|FHD|UHD|4K|1080p|720p|50fps|60fps)\b/gi) || [];
    const qualityTags = [...new Set(tagMatches.map(t => t.toUpperCase()))];

    const category = categorizeChannel(canonical);

    if (!channels[key]) {
      channels[key] = {
        canonicalName: canonical,
        category,
        favorite: false,
        manualCategory: null,
        logoUrl: item.logoUrl || undefined,
        ids: [],
      };
    } else if (item.logoUrl && !channels[key].logoUrl) {
      // Preserve first valid logoUrl — never overwrite an existing valid logoUrl
      channels[key].logoUrl = item.logoUrl;
    }

    if (isHLS) {
      // For HLS, deduplicate by streamUrl
      const existing = channels[key].ids.find(id => id.streamUrl === item.streamUrl);
      if (existing) {
        if (!existing.sources.includes(item.sourceId)) existing.sources.push(item.sourceId);
      } else {
        channels[key].ids.push({
          cid: '',
          streamUrl: item.streamUrl,
          protocol: 'hls',
          originalName: rawName,
          qualityTags,
          sources: [item.sourceId],
          isPrimary: channels[key].ids.length === 0,
          isPinned: false,
          lastProbe: null,
        });
      }
    } else {
      // Acestream: deduplicate by cid
      const existing = channels[key].ids.find(id => id.cid === item.cid);
      if (existing) {
        if (!existing.sources.includes(item.sourceId)) existing.sources.push(item.sourceId);
        if (item.streamKind === 'infohash' && !existing.streamKind) existing.streamKind = 'infohash';
        if (typeof item.availability === 'number') existing.availability = item.availability;
      } else {
        channels[key].ids.push({
          cid: item.cid,
          streamUrl: null,
          protocol: 'acestream',
          streamKind: item.streamKind || 'content_id',
          availability: typeof item.availability === 'number' ? item.availability : undefined,
          originalName: rawName,
          qualityTags,
          sources: [item.sourceId],
          isPrimary: channels[key].ids.length === 0,
          isPinned: false,
          lastProbe: null,
        });
      }
    }

    // Update channel curation tier & score
    const { tier, curationScore } = curateChannel(channels[key]);
    channels[key].tier = tier;
    channels[key].curationScore = curationScore;
  }

  // Cross-pollinate logoUrl by normalized network key (e.g. M3U/HLS tvg-logo -> matching Ace Stream channels)
  crossPollinateLogos(channels);
}

function normalizeNetworkKey(name) {
  return (name || '')
    .toLowerCase()
    .replace(/\b(hd|fhd|uhd|4k|sd|uk|us|es|de|fr|it|pt|tr|th|ar|be|nl|pl|ro|ru|english|thai|turk|xtra|premium|plus|live|tv|channel|backup|donor|50fps|60fps|1080p|720p)\b/gi, ' ')
    .replace(/[^a-z0-9\u0E00-\u0E7F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function crossPollinateLogos(channels) {
  const logoByNorm = new Map();
  for (const ch of Object.values(channels)) {
    if (ch.logoUrl && /^https?:\/\//i.test(ch.logoUrl)) {
      const norm = normalizeNetworkKey(ch.canonicalName);
      if (norm && norm.length >= 3 && !logoByNorm.has(norm)) {
        logoByNorm.set(norm, ch.logoUrl);
      }
    }
  }
  for (const ch of Object.values(channels)) {
    if (!ch.logoUrl) {
      const norm = normalizeNetworkKey(ch.canonicalName);
      if (norm && logoByNorm.has(norm)) {
        ch.logoUrl = logoByNorm.get(norm);
      }
    }
  }
}

function categorizeChannel(name) {
  const rules = [
    ['bein', /\bbein\b/i],
    ['f1', /\b(f1|formula.?1|motogp|motorsport|sky.?sports.?f1|movistar.?f1|dazn.?f1)\b/i],
    ['football', /\b(premier|epl|sky.?sports.?(main|football|premier)|tnt.?sport|bt.?sport|usa.?network|optus|astro.?supersport|setanta|dazn|movistar.?la.?liga|m\+.?liga|supersport|true.?premier|monomax)\b/i],
    ['thai', /\b(monomax|mono.?29|true.?(premier|sports)|ais.?play|pptv|thairath|one.?31|workpoint|amarin|t-?sports|3hd|ch3|ch7|7hd|gmm|nation)\b|[\u0E00-\u0E7F]/i],
    ['international', /.*/],
  ];

  for (const [cat, re] of rules) {
    if (re.test(name)) return cat;
  }
  return 'international';
}

/* ── Start ── */

app.listen(PORT, () => {
  console.log(`\n  🎛️  AceDeck Server running on http://localhost:${PORT}\n`);
});
