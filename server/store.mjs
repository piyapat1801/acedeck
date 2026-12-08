// ── AceDeck Server — Store Persistence, Presets, Write Mutex & v2 Auto-Migration ──

import { readFileSync, writeFileSync, existsSync, mkdirSync, unlinkSync, renameSync, copyFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  normalizeChannelName,
  generateChannelKey,
  categorizeChannel,
  curateChannel,
} from '../shared/channel-rules.mjs';
import {
  hasOwn,
  isPlainObject,
  isForbiddenKey,
  sanitizeHiddenChannels,
  sanitizeChannelsMap,
} from './validation.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.ACEDECK_DATA_DIR || join(__dirname, '..', 'data');
const STORE_PATH = join(DATA_DIR, 'store.json');
const PRESETS_PATH = join(__dirname, 'verified-presets.json');

const OBSOLETE_PRESET_IDS = new Set([
  'preset-acestream-api-sport',
  'preset-acestream-api-bein',
]);

const TRANSIENT_READ_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'EMFILE', 'ENFILE', 'EAGAIN']);
const TRANSIENT_RENAME_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);
const DEFAULT_READ_RETRY_DELAYS = [15, 30, 60, 120];
const DEFAULT_RENAME_RETRY_DELAYS = [15, 30, 60, 120, 240];

const defaultFsOps = {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  unlinkSync,
  renameSync,
  copyFileSync,
  statSync,
};

const storeCache = new Map(); // storePath -> { mtimeMs, ctimeMs, size, ino, data }
let cachedPresets = null;

function cloneJson(v) {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) {
    const len = v.length;
    const out = new Array(len);
    for (let i = 0; i < len; i++) out[i] = cloneJson(v[i]);
    return out;
  }
  const out = {};
  for (const k in v) {
    if (hasOwn(v, k)) out[k] = cloneJson(v[k]);
  }
  return out;
}

export function clearStoreCache() {
  storeCache.clear();
  cachedPresets = null;
}

const sleepBuf = typeof SharedArrayBuffer === 'function' ? new Int32Array(new SharedArrayBuffer(4)) : null;

function sleepSync(ms) {
  if (ms <= 0) return;
  if (sleepBuf) {
    Atomics.wait(sleepBuf, 0, 0, ms);
  } else {
    const end = Date.now() + ms;
    while (Date.now() < end) {}
  }
}

let writeSeq = 0;
let storeLockTail = Promise.resolve();

/**
 * FIFO async mutex serializing all mutating read-modify-write store operations
 * so concurrent POST /api/store, /api/store/curate, /api/sources/sync-*, and
 * /api/schedule/sync calls never lose updates.
 */
export function withStoreLock(fn) {
  const run = storeLockTail.then(() => fn(), () => fn());
  storeLockTail = run.then(() => undefined, () => undefined);
  return run;
}

export function defaultStore() {
  return {
    storeVersion: 2,
    settings: { engineHost: '127.0.0.1', enginePort: 6878, probeDurationSec: 10, autoPromote: true },
    sources: [],
    channels: {},
    schedule: [],
    hiddenChannels: {},
  };
}

export function loadPresets() {
  if (cachedPresets !== null) {
    return cloneJson(cachedPresets);
  }
  try {
    if (!existsSync(PRESETS_PATH)) return [];
    const presets = JSON.parse(readFileSync(PRESETS_PATH, 'utf-8'));
    if (!Array.isArray(presets)) return [];
    cachedPresets = presets;
    return cloneJson(cachedPresets);
  } catch {
    return [];
  }
}

function readFileWithRetry(filePath, fsOps, retryDelaysMs) {
  let attempt = 0;
  while (true) {
    try {
      return fsOps.readFileSync(filePath, 'utf-8');
    } catch (err) {
      if (err?.code && TRANSIENT_READ_CODES.has(err.code) && attempt < retryDelaysMs.length) {
        sleepSync(retryDelaysMs[attempt++]);
        continue;
      }
      throw err;
    }
  }
}

function renameWithRetry(src, dest, fsOps, retryDelaysMs) {
  let attempt = 0;
  while (true) {
    try {
      fsOps.renameSync(src, dest);
      return;
    } catch (err) {
      if (err?.code && TRANSIENT_RENAME_CODES.has(err.code) && attempt < retryDelaysMs.length) {
        sleepSync(retryDelaysMs[attempt++]);
        continue;
      }
      throw err;
    }
  }
}

export function migrateStoreIfNeeded(parsed, storePath = null, options = {}) {
  if (!isPlainObject(parsed)) return parsed;
  const fsOps = options.fsOps || defaultFsOps;
  const currentVersion = typeof parsed.storeVersion === 'number' ? parsed.storeVersion : 0;
  const rawChannels = isPlainObject(parsed.channels) ? parsed.channels : {};
  const hasEmptyKey = hasOwn(rawChannels, '');

  if (currentVersion >= 2 && !hasEmptyKey) {
    return {
      ...parsed,
      channels: sanitizeChannelsMap(rawChannels),
      hiddenChannels: sanitizeHiddenChannels(parsed.hiddenChannels),
    };
  }

  // 1. Back up existing file on disk before migrating
  if (storePath && fsOps.existsSync(storePath)) {
    try {
      const backupPath = `${storePath}.pre-migration.${Date.now()}`;
      fsOps.copyFileSync(storePath, backupPath);
    } catch (err) {
      console.error('[store] Failed to create pre-migration backup:', err.message);
    }
  }

  // 2. Copy all non-empty, non-forbidden channel entries and split any legacy channels[''] bucket
  const migratedChannels = {};
  for (const [k, ch] of Object.entries(rawChannels)) {
    if (isForbiddenKey(k) || !isPlainObject(ch)) continue;
    migratedChannels[k] = {
      ...ch,
      canonicalName: typeof ch.canonicalName === 'string' ? ch.canonicalName : k,
      ids: Array.isArray(ch.ids) ? ch.ids.filter(isPlainObject).map(id => ({ ...id })) : [],
    };
  }

  if (hasEmptyKey && isPlainObject(rawChannels['']) && Array.isArray(rawChannels[''].ids)) {
    for (const id of rawChannels[''].ids) {
      if (!isPlainObject(id)) continue;
      const rawName = id.originalName || id.cid || id.streamUrl || 'unknown';
      const { canonical, tags: qualityTags } = normalizeChannelName(rawName);
      const newKey = generateChannelKey(canonical, id.cid || id.streamUrl || rawName);
      if (isForbiddenKey(newKey)) continue;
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
    const presets = loadPresets();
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
    hiddenChannels: sanitizeHiddenChannels(parsed.hiddenChannels),
  };

  if (storePath) {
    saveStore(migrated, storePath, options);
  }
  return migrated;
}

export function loadStore(storePath = STORE_PATH, options = {}) {
  const useCache = !options.fsOps;
  const fsOps = options.fsOps || defaultFsOps;
  const retryDelaysMs = options.readRetryDelaysMs || DEFAULT_READ_RETRY_DELAYS;
  const dir = dirname(storePath);

  if (useCache) {
    const cached = storeCache.get(storePath);
    if (cached) {
      try {
        const st = statSync(storePath);
        if (
          st.mtimeMs === cached.mtimeMs &&
          st.ctimeMs === cached.ctimeMs &&
          st.size === cached.size &&
          st.ino === cached.ino
        ) {
          return cloneJson(cached.data);
        }
      } catch (err) {
        if (err?.code === 'ENOENT') {
          storeCache.delete(storePath);
        }
      }
    }
  }

  let raw;
  try {
    raw = readFileWithRetry(storePath, fsOps, retryDelaysMs);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      if (!fsOps.existsSync(dir)) fsOps.mkdirSync(dir, { recursive: true });
      const defaults = defaultStore();
      saveStore(defaults, storePath, options);
      return defaults;
    }
    // Transient or OS-level I/O error (EBUSY/EPERM/EMFILE/EIO): NEVER wipe or reset store.json
    console.error('[store] Failed to read store:', err?.code || err?.message);
    throw err;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    console.error('[store] Corrupt JSON in store:', err.message);
    backupCorruptStore(storePath, fsOps);
    if (useCache) storeCache.delete(storePath);
    return defaultStore();
  }

  if (!isPlainObject(parsed)) {
    console.error('[store] Corrupt store root: expected JSON object');
    backupCorruptStore(storePath, fsOps);
    if (useCache) storeCache.delete(storePath);
    return defaultStore();
  }

  const base = {
    ...defaultStore(),
    ...parsed,
    storeVersion: typeof parsed.storeVersion === 'number' ? parsed.storeVersion : 0,
    settings: { ...defaultStore().settings, ...(isPlainObject(parsed.settings) ? parsed.settings : {}) },
    sources: Array.isArray(parsed.sources) ? parsed.sources.filter(isPlainObject) : [],
    channels: isPlainObject(parsed.channels) ? parsed.channels : {},
    schedule: Array.isArray(parsed.schedule) ? parsed.schedule.filter(isPlainObject) : [],
    hiddenChannels: sanitizeHiddenChannels(parsed.hiddenChannels),
  };

  const result = migrateStoreIfNeeded(base, storePath, options);

  if (useCache) {
    try {
      const st = statSync(storePath);
      storeCache.set(storePath, {
        mtimeMs: st.mtimeMs,
        ctimeMs: st.ctimeMs,
        size: st.size,
        ino: st.ino,
        data: cloneJson(result),
      });
    } catch {
      storeCache.delete(storePath);
    }
  }

  return result;
}

function backupCorruptStore(storePath, fsOps) {
  try {
    if (fsOps.existsSync(storePath)) {
      const backupPath = `${storePath}.corrupt.${Date.now()}`;
      fsOps.copyFileSync(storePath, backupPath);
      console.error('[store] Backed up corrupt store to:', backupPath);
    }
  } catch {}
}

export function saveStore(store, targetPath = STORE_PATH, options = {}) {
  const useCache = !options.fsOps;
  const fsOps = options.fsOps || defaultFsOps;
  const retryDelaysMs = options.renameRetryDelaysMs || DEFAULT_RENAME_RETRY_DELAYS;
  const dir = dirname(targetPath);
  if (!fsOps.existsSync(dir)) fsOps.mkdirSync(dir, { recursive: true });
  const tmp = `${targetPath}.${process.pid}.${++writeSeq}.tmp`;
  const serialized = JSON.stringify(store, null, 2);
  try {
    fsOps.writeFileSync(tmp, serialized, 'utf-8');
    renameWithRetry(tmp, targetPath, fsOps, retryDelaysMs);
    const canCacheSaved =
      useCache &&
      isPlainObject(store) &&
      typeof store.storeVersion === 'number' &&
      store.storeVersion >= 2 &&
      isPlainObject(store.channels) &&
      !hasOwn(store.channels, '');
    if (canCacheSaved) {
      try {
        const st = statSync(targetPath);
        storeCache.set(targetPath, {
          mtimeMs: st.mtimeMs,
          ctimeMs: st.ctimeMs,
          size: st.size,
          ino: st.ino,
          data: JSON.parse(serialized),
        });
      } catch {
        storeCache.delete(targetPath);
      }
    } else {
      storeCache.delete(targetPath);
    }
  } catch (err) {
    try {
      if (fsOps.existsSync(tmp)) fsOps.unlinkSync(tmp);
    } catch {}
    console.error('[store] Failed to save:', err.message);
    throw err;
  }
}
