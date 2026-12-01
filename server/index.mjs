// ── AceDeck Server — Express API + Persistence ──

import express from 'express';
import cors from 'cors';
import { readFileSync, writeFileSync, existsSync, mkdirSync, unlinkSync, renameSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchAllSources, searchAceStreamPublic } from './aggregator.mjs';
import { probeStream, probeHLSUrl } from './prober.mjs';
import { fetchWithTimeout } from './fetch-polyfill.mjs';
import {
  normalizeChannelName,
  generateChannelKey,
  categorizeChannel,
  curateChannel,
  curateChannelMap,
} from '../shared/channel-rules.mjs';
import { fetchAllSchedules, linkEventsToChannels } from './schedule-fetcher.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.ACEDECK_DATA_DIR || join(__dirname, '..', 'data');
const STORE_PATH = join(DATA_DIR, 'store.json');
const PORT = parseInt(process.env.ACEDECK_PORT, 10) || 3069;
const PRESETS_PATH = join(__dirname, 'verified-presets.json');

const ALLOWED_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i;
const MUTATING_POST_RE = /^\/api\/(store(\/curate)?|probe|discover|engine\/play|sources\/sync-all|sources\/sync\/[^/]+|schedule\/sync)\/?$/;
const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata.goog',
]);
const OBSOLETE_PRESET_IDS = new Set([
  'preset-acestream-api-sport',
  'preset-acestream-api-bein',
]);

const hasOwn = (obj, k) => Object.prototype.hasOwnProperty.call(obj, k);

const app = express();
app.use(cors({
  origin(origin, callback) {
    if (!origin || ALLOWED_ORIGIN_RE.test(origin)) return callback(null, true);
    return callback(null, false);
  },
}));
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && !ALLOWED_ORIGIN_RE.test(origin)) {
    return res.status(403).json({ error: 'Origin not allowed' });
  }
  if (req.method === 'POST' && origin && MUTATING_POST_RE.test(req.path)) {
    const ct = String(req.headers['content-type'] || '').toLowerCase();
    const contentLength = Number(req.headers['content-length'] || 0);
    const hasBody = contentLength > 0 || Boolean(req.headers['transfer-encoding']);
    if (ct ? !ct.includes('application/json') : hasBody) {
      return res.status(415).json({ error: 'Content-Type must be application/json' });
    }
  }
  next();
});
app.use(express.json({ limit: '10mb' }));

/* ── Helpers ── */

const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

function defaultStore() {
  return {
    storeVersion: 2,
    settings: { engineHost: '127.0.0.1', enginePort: 6878, probeDurationSec: 10, autoPromote: true },
    sources: [],
    channels: {},
    schedule: [],
  };
}

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function buildEngineUrl(engineHost, enginePort) {
  const raw = String(engineHost || '127.0.0.1').trim().replace(/^\[|\]$/g, '');
  const hostPart = raw.includes(':') ? `[${raw}]` : raw;
  return `http://${hostPart}:${enginePort}`;
}

export function isAllowedEngineHost(host) {
  if (typeof host !== 'string') return false;
  const h = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return false;
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1') return true;

  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const octets = m.slice(1).map(Number);
  if (octets.some((n, idx) => n > 255 || String(n) !== m[idx + 1])) return false;

  const [a, b] = octets;
  if (a === 169 && b === 254) return false; // explicitly reject link-local / cloud metadata
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

export function isValidHttpUrl(urlStr) {
  if (typeof urlStr !== 'string') return false;
  try {
    const u = new URL(urlStr.trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isValidExternalHttpUrl(urlStr) {
  if (typeof urlStr !== 'string') return false;
  try {
    const u = new URL(urlStr.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!host) return false;
    if (BLOCKED_METADATA_HOSTS.has(host)) return false;
    if (host.startsWith('169.254.') || host.startsWith('::ffff:a9fe:')) return false;
    return true;
  } catch {
    return false;
  }
}

export function validateStorePayload(body) {
  if (!isPlainObject(body)) return { ok: false, error: 'Store payload must be an object' };
  if (!isPlainObject(body.settings)) return { ok: false, error: 'Missing or invalid settings object' };

  const { engineHost, enginePort, probeDurationSec } = body.settings;
  if (typeof engineHost !== 'string' || !isAllowedEngineHost(engineHost)) {
    return { ok: false, error: 'Invalid settings.engineHost (must be loopback or RFC1918 LAN IP)' };
  }
  const port = Number(enginePort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: 'Invalid settings.enginePort (must be 1-65535)' };
  }
  if (probeDurationSec !== undefined) {
    const dur = Number(probeDurationSec);
    if (!Number.isFinite(dur) || dur < 1 || dur > 60) {
      return { ok: false, error: 'Invalid settings.probeDurationSec (must be 1-60)' };
    }
  }
  if (!Array.isArray(body.sources)) return { ok: false, error: 'Missing or invalid sources array' };
  for (const src of body.sources) {
    if (!isPlainObject(src) || !isValidExternalHttpUrl(src.url)) {
      return { ok: false, error: 'Invalid source URL (must be http:// or https:// and non-metadata)' };
    }
    if (src.mirrorUrls !== undefined) {
      if (!Array.isArray(src.mirrorUrls) || !src.mirrorUrls.every(isValidExternalHttpUrl)) {
        return { ok: false, error: 'Invalid source mirrorUrls (must be valid http/https URLs)' };
      }
    }
  }
  if (!isPlainObject(body.channels)) return { ok: false, error: 'Missing or invalid channels map' };
  if (!Array.isArray(body.schedule)) return { ok: false, error: 'Missing or invalid schedule array' };

  return { ok: true };
}

function isAllowedEngineUrl(urlStr, configuredHost) {
  if (!isValidHttpUrl(urlStr)) return false;
  try {
    const u = new URL(urlStr.trim());
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!isAllowedEngineHost(host)) return false;
    const cfg = String(configuredHost || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || (cfg !== '' && host === cfg);
  } catch {
    return false;
  }
}

/* ── Persistence & Auto-Migration ── */

let writeSeq = 0;

export function migrateStoreIfNeeded(parsed, storePath = null) {
  if (!isPlainObject(parsed)) return parsed;
  const currentVersion = typeof parsed.storeVersion === 'number' ? parsed.storeVersion : 0;
  const rawChannels = isPlainObject(parsed.channels) ? parsed.channels : {};
  const hasEmptyKey = hasOwn(rawChannels, '');

  if (currentVersion >= 2 && !hasEmptyKey) {
    return parsed;
  }

  // 1. Back up existing file on disk before migrating
  if (storePath && existsSync(storePath)) {
    try {
      const backupPath = `${storePath}.pre-migration.${Date.now()}`;
      copyFileSync(storePath, backupPath);
    } catch (err) {
      console.error('[store] Failed to create pre-migration backup:', err.message);
    }
  }

  // 2. Copy all non-empty channel entries and split any legacy channels[''] bucket
  const migratedChannels = {};
  for (const [k, ch] of Object.entries(rawChannels)) {
    if (k === '' || !isPlainObject(ch)) continue;
    migratedChannels[k] = {
      ...ch,
      ids: Array.isArray(ch.ids) ? ch.ids.map(id => ({ ...id })) : [],
    };
  }

  if (hasEmptyKey && isPlainObject(rawChannels['']) && Array.isArray(rawChannels[''].ids)) {
    for (const id of rawChannels[''].ids) {
      if (!isPlainObject(id)) continue;
      const rawName = id.originalName || id.cid || id.streamUrl || 'unknown';
      const { canonical, tags: qualityTags } = normalizeChannelName(rawName);
      const newKey = generateChannelKey(canonical, id.cid || id.streamUrl || rawName);
      const idTags = Array.isArray(id.tags) ? id.tags : [];

      if (!hasOwn(migratedChannels, newKey)) {
        migratedChannels[newKey] = {
          canonicalName: canonical,
          category: categorizeChannel(canonical, idTags),
          favorite: false,
          manualCategory: null,
          ids: [{
            ...id,
            qualityTags: Array.isArray(id.qualityTags) && id.qualityTags.length > 0 ? id.qualityTags : qualityTags,
            isPrimary: true,
          }],
        };
      } else {
        const target = migratedChannels[newKey];
        const dup = target.ids.some(existing =>
          (id.cid && existing.cid === id.cid) ||
          (id.streamUrl && existing.streamUrl === id.streamUrl)
        );
        if (!dup) {
          target.ids.push({
            ...id,
            qualityTags: Array.isArray(id.qualityTags) && id.qualityTags.length > 0 ? id.qualityTags : qualityTags,
            isPrimary: target.ids.length === 0,
          });
        }
      }
    }
  }

  // 3. Re-categorize every channel (respecting manualCategory) and re-curate
  for (const [k, ch] of Object.entries(migratedChannels)) {
    const tags = Array.isArray(ch.ids) ? ch.ids.flatMap(i => (Array.isArray(i.tags) ? i.tags : [])) : [];
    const category = ch.manualCategory || categorizeChannel(ch.canonicalName, tags);
    const updated = { ...ch, category };
    const { tier, curationScore } = curateChannel(updated);
    migratedChannels[k] = { ...updated, tier, curationScore };
  }

  // 4. Upgrade legacy presets ONLY when store already has at least one preset-* source
  let migratedSources = Array.isArray(parsed.sources) ? [...parsed.sources] : [];
  const hasAnyPreset = migratedSources.some(s => typeof s?.id === 'string' && s.id.startsWith('preset-'));
  if (hasAnyPreset) {
    let presets = [];
    try {
      if (existsSync(PRESETS_PATH)) {
        const rawPresets = JSON.parse(readFileSync(PRESETS_PATH, 'utf-8'));
        if (Array.isArray(rawPresets)) presets = rawPresets;
      }
    } catch {}

    migratedSources = migratedSources.filter(s => !OBSOLETE_PRESET_IDS.has(s?.id));
    const existingIds = new Set(migratedSources.map(s => s?.id).filter(Boolean));
    for (const preset of presets) {
      if (preset?.id && !existingIds.has(preset.id)) {
        migratedSources.push({ ...preset });
        existingIds.add(preset.id);
      }
    }
  }

  const migrated = {
    ...defaultStore(),
    ...parsed,
    storeVersion: 2,
    settings: { ...defaultStore().settings, ...(isPlainObject(parsed.settings) ? parsed.settings : {}) },
    sources: migratedSources,
    channels: migratedChannels,
    schedule: Array.isArray(parsed.schedule) ? parsed.schedule : [],
  };

  if (storePath) {
    saveStore(migrated, storePath);
  }
  return migrated;
}

function loadStore() {
  try {
    if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
    if (!existsSync(STORE_PATH)) {
      const defaults = defaultStore();
      saveStore(defaults);
      return defaults;
    }
    const parsed = JSON.parse(readFileSync(STORE_PATH, 'utf-8'));
    if (!isPlainObject(parsed)) throw new Error('store.json root is not an object');
    const base = {
      ...defaultStore(),
      ...parsed,
      storeVersion: typeof parsed.storeVersion === 'number' ? parsed.storeVersion : 0,
      settings: { ...defaultStore().settings, ...(parsed.settings || {}) },
      sources: Array.isArray(parsed.sources) ? parsed.sources : [],
      channels: isPlainObject(parsed.channels) ? parsed.channels : {},
      schedule: Array.isArray(parsed.schedule) ? parsed.schedule : [],
    };
    return migrateStoreIfNeeded(base, STORE_PATH);
  } catch (err) {
    console.error('[store] Failed to load:', err.message);
    try {
      if (existsSync(STORE_PATH)) {
        const backupPath = `${STORE_PATH}.corrupt.${Date.now()}`;
        copyFileSync(STORE_PATH, backupPath);
        console.error('[store] Backed up corrupt store to:', backupPath);
      }
    } catch {}
    return defaultStore();
  }
}

function saveStore(store, targetPath = STORE_PATH) {
  const dir = dirname(targetPath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tmp = `${targetPath}.${process.pid}.${++writeSeq}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf-8');
    renameSync(tmp, targetPath);
  } catch (err) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {}
    console.error('[store] Failed to save:', err.message);
    throw err;
  }
}

/* ── Routes ── */

// Get full store
app.get('/api/store', (req, res) => {
  res.json(loadStore());
});

// Save full store (with schema validation + strip unknown top-level keys)
app.post('/api/store', (req, res) => {
  const check = validateStorePayload(req.body);
  if (!check.ok) {
    return res.status(400).json({ ok: false, error: check.error });
  }
  saveStore({
    storeVersion: 2,
    settings: req.body.settings,
    sources: req.body.sources,
    channels: req.body.channels,
    schedule: req.body.schedule,
  });
  res.json({ ok: true });
});

// Engine status check
app.get('/api/engine/status', asyncHandler(async (req, res) => {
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
app.post('/api/engine/play', asyncHandler(async (req, res) => {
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

// Sync all enabled sources
app.post('/api/sources/sync-all', asyncHandler(async (req, res) => {
  const initialStore = loadStore();
  const { results, extracted } = await fetchAllSources(initialStore.sources);

  const latestStore = loadStore();
  const channels = { ...latestStore.channels };
  mergeExtracted(channels, extracted);

  for (const r of results) {
    const src = latestStore.sources.find(s => s.id === r.sourceId);
    if (src) {
      src.lastSyncStatus = r.status;
      src.lastSyncAt = new Date().toISOString();
      src.extractedCount = r.extractedCount;
      src.lastSyncError = r.error || null;
    }
  }

  latestStore.channels = channels;
  if (Array.isArray(latestStore.schedule) && latestStore.schedule.length > 0) {
    latestStore.schedule = linkEventsToChannels(latestStore.schedule, latestStore.channels);
  }
  saveStore(latestStore);
  res.json({ results, channels, schedule: latestStore.schedule, sources: latestStore.sources });
}));

// Sync single source
app.post('/api/sources/sync/:id', asyncHandler(async (req, res) => {
  const initialStore = loadStore();
  const source = initialStore.sources.find(s => s.id === req.params.id);
  if (!source) return res.status(404).json({ error: 'Source not found' });

  const { results, extracted } = await fetchAllSources([{ ...source, enabled: true }]);
  const latestStore = loadStore();
  const channels = { ...latestStore.channels };
  mergeExtracted(channels, extracted);

  const latestSource = latestStore.sources.find(s => s.id === req.params.id);
  if (latestSource && results[0]) {
    latestSource.lastSyncStatus = results[0].status;
    latestSource.lastSyncAt = new Date().toISOString();
    latestSource.extractedCount = results[0].extractedCount;
    latestSource.lastSyncError = results[0].error || null;
  }

  latestStore.channels = channels;
  if (Array.isArray(latestStore.schedule) && latestStore.schedule.length > 0) {
    latestStore.schedule = linkEventsToChannels(latestStore.schedule, latestStore.channels);
  }
  saveStore(latestStore);
  res.json({ result: results[0], channels, schedule: latestStore.schedule, sources: latestStore.sources });
}));

// Probe a single CID or HLS URL
app.post('/api/probe', asyncHandler(async (req, res) => {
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
app.post('/api/schedule/sync', asyncHandler(async (req, res) => {
  const initialStore = loadStore();
  const { events: autoEvents, feedResults } = await fetchAllSchedules(initialStore.channels);

  const latestStore = loadStore();
  const linkedAutoEvents = linkEventsToChannels(autoEvents, latestStore.channels);

  // Preserve manual events (never wipe user-created items)
  const manualEvents = (latestStore.schedule || []).filter(
    ev => ev.origin !== 'auto' && !String(ev.id || '').startsWith('auto-')
  );
  const merged = [...manualEvents, ...linkedAutoEvents].sort(
    (a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime()
  );

  latestStore.schedule = merged;
  saveStore(latestStore);
  res.json({ events: merged, feedResults });
}));

// Live stream discovery (Ace Stream public search API + local library search)
app.post('/api/discover', asyncHandler(async (req, res) => {
  const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
  if (query.length < 2 || query.length > 80) {
    return res.status(400).json({ error: 'Query must be 2–80 characters' });
  }

  const store = loadStore();
  const libraryChannels = store.channels || {};

  // Build quick lookup across ALL IDs (primary + backups) -> channelKey
  const libraryByCid = new Map();
  const libraryByUrl = new Map();
  for (const [chKey, ch] of Object.entries(libraryChannels)) {
    for (const id of ch.ids || []) {
      if (id.cid) libraryByCid.set(id.cid.toLowerCase(), chKey);
      if (id.streamUrl) libraryByUrl.set(id.streamUrl, chKey);
    }
  }

  const liveRes = await searchAceStreamPublic(query);
  const seenKeys = new Set();
  const seenChannelKeys = new Set();
  const results = [];

  // 1. Normalize, categorize & curate remote live results
  for (const item of liveRes.items || []) {
    const cid = typeof item.cid === 'string' ? item.cid.toLowerCase() : '';
    if (!cid || seenKeys.has(cid)) continue;

    const rawName = item.name || cid;
    const { canonical, tags: qualityTags } = normalizeChannelName(rawName);
    const category = categorizeChannel(canonical, item.tags);
    const availability = typeof item.availability === 'number' ? item.availability : null;

    const { tier, curationScore } = curateChannel({
      canonicalName: canonical,
      category,
      ids: [{
        cid,
        originalName: rawName,
        qualityTags,
        tags: Array.isArray(item.tags) ? item.tags : [],
        availability: availability ?? undefined,
        sources: ['discover'],
        isPrimary: true,
      }],
    });

    // Filter out hard-junk (score === 0)
    if (tier === 'junk' && curationScore === 0) continue;

    seenKeys.add(cid);
    const existingKey = libraryByCid.get(cid) || null;
    if (existingKey) seenChannelKeys.add(existingKey);
    const existingChannel = existingKey && hasOwn(libraryChannels, existingKey) ? libraryChannels[existingKey] : null;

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
      availability,
      logoUrl: item.logoUrl || existingChannel?.logoUrl || undefined,
      inLibrary: Boolean(existingKey),
      channelKey: existingKey || undefined,
      origin: 'live',
    });
  }

  // 2. Also include matching channels already in local library
  const queryTokens = query.toLowerCase().split(/\s+/).filter(Boolean);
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
    const dedupKey = isHLS ? primary.streamUrl : (primary.cid || '').toLowerCase();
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
      streamUrl: isHLS ? primary.streamUrl : null,
      protocol: isHLS ? 'hls' : 'acestream',
      streamKind: isHLS ? undefined : (primary.streamKind || 'content_id'),
      name: ch.canonicalName,
      canonicalName: ch.canonicalName,
      originalName: primary.originalName || ch.canonicalName,
      category: ch.manualCategory || ch.category,
      tier,
      curationScore,
      qualityTags: Array.isArray(primary.qualityTags) ? primary.qualityTags : [],
      availability: typeof primary.availability === 'number' ? primary.availability : null,
      logoUrl: ch.logoUrl || undefined,
      inLibrary: true,
      channelKey: chKey,
      origin: 'library',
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

  res.json({
    query,
    results: results.slice(0, 60),
    liveError: liveRes.ok ? null : (liveRes.error || 'Live search unavailable'),
  });
}));

// Production static serving (built Vite SPA in dist/)
const DIST_DIR = join(__dirname, '..', 'dist');
if (existsSync(join(DIST_DIR, 'index.html'))) {
  app.use(express.static(DIST_DIR));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(join(DIST_DIR, 'index.html'));
  });
}

// Express error middleware
app.use((err, _req, res, _next) => {
  console.error('[server] Unhandled error:', err);
  res.status(500).json({ error: String(err?.message || 'Internal server error') });
});

/* ── Channel Merge Logic ── */

export function mergeExtracted(channels, extracted) {
  for (const item of extracted) {
    const isHLS = item.protocol === 'hls' || (!item.cid && item.streamUrl);
    const uniqueKey = isHLS ? item.streamUrl : item.cid;
    if (!uniqueKey) continue;

    const rawName = item.name || uniqueKey;
    const { canonical, tags: qualityTags } = normalizeChannelName(rawName);
    const key = generateChannelKey(canonical, uniqueKey);
    const itemTags = Array.isArray(item.tags) ? [...new Set(item.tags.filter(Boolean))] : [];
    const category = categorizeChannel(canonical, itemTags);

    if (!hasOwn(channels, key)) {
      channels[key] = {
        canonicalName: canonical,
        category,
        favorite: false,
        manualCategory: null,
        logoUrl: item.logoUrl || undefined,
        ids: [],
      };
    } else {
      if (item.logoUrl && !channels[key].logoUrl) {
        channels[key].logoUrl = item.logoUrl;
      }
      if (channels[key].category === 'international' && category !== 'international') {
        channels[key].category = category;
      }
    }

    if (isHLS) {
      const existing = channels[key].ids.find(id => id.streamUrl === item.streamUrl);
      if (existing) {
        if (!existing.sources.includes(item.sourceId)) existing.sources.push(item.sourceId);
        if (itemTags.length > 0) {
          const mergedTags = Array.isArray(existing.tags) ? [...existing.tags] : [];
          for (const t of itemTags) {
            if (!mergedTags.includes(t)) mergedTags.push(t);
          }
          existing.tags = mergedTags;
        }
      } else {
        channels[key].ids.push({
          cid: '',
          streamUrl: item.streamUrl,
          protocol: 'hls',
          originalName: rawName,
          qualityTags,
          tags: itemTags,
          sources: [item.sourceId],
          isPrimary: channels[key].ids.length === 0,
          isPinned: false,
          lastProbe: null,
        });
      }
    } else {
      const existing = channels[key].ids.find(id => id.cid === item.cid);
      if (existing) {
        if (!existing.sources.includes(item.sourceId)) existing.sources.push(item.sourceId);
        if (item.streamKind === 'infohash') existing.streamKind = 'infohash';
        if (typeof item.availability === 'number') existing.availability = item.availability;
        if (itemTags.length > 0) {
          const mergedTags = Array.isArray(existing.tags) ? [...existing.tags] : [];
          for (const t of itemTags) {
            if (!mergedTags.includes(t)) mergedTags.push(t);
          }
          existing.tags = mergedTags;
        }
      } else {
        channels[key].ids.push({
          cid: item.cid,
          streamUrl: null,
          protocol: 'acestream',
          streamKind: item.streamKind || 'content_id',
          availability: typeof item.availability === 'number' ? item.availability : undefined,
          originalName: rawName,
          qualityTags,
          tags: itemTags,
          sources: [item.sourceId],
          isPrimary: channels[key].ids.length === 0,
          isPinned: false,
          lastProbe: null,
        });
      }
    }

    const { tier, curationScore } = curateChannel(channels[key]);
    channels[key].tier = tier;
    channels[key].curationScore = curationScore;
  }

  crossPollinateLogos(channels);
}

function normalizeNetworkKey(name) {
  return (name || '')
    .toLowerCase()
    .replace(/\b(hd|fhd|uhd|4k|sd|uk|us|es|de|fr|it|pt|tr|th|ar|be|nl|pl|ro|ru|english|thai|turk|xtra|premium|plus|live|tv|channel|backup|donor|50fps|60fps|1080p|720p)\b/gi, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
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

/* ── Start (skip auto-listen when imported in unit tests) ── */

const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isDirectRun) {
  app.listen(PORT, '127.0.0.1', () => {
    console.log(`\n  🎛️  AceDeck Server running on http://127.0.0.1:${PORT}\n`);
  });
}

export { app };
