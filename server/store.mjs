// ── AceDeck Server — Store Persistence, Presets, Write Mutex & v4 Auto-Migration ──

import { readFileSync, writeFileSync, existsSync, mkdirSync, unlinkSync, renameSync, copyFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  normalizeChannelName,
  generateChannelKey,
  categorizeChannel,
  isValidStreamEntry,
  rankStreamIds,
} from '../shared/channel-rules.mjs';
import { reconcileAndMergeChannels } from './channel-merge.mjs';
import {
  hasOwn,
  isPlainObject,
  isForbiddenKey,
  isReservedPrototypeKey,
  sanitizeHiddenChannels,
  sanitizeChannelsMap,
  sanitizeSettings as sanitizeStoreSettings,
} from './validation.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.ACEDECK_DATA_DIR || join(__dirname, '..', 'data');
const STORE_PATH = join(DATA_DIR, 'store.json');
const PRESETS_PATH = join(__dirname, 'verified-presets.json');

export const CURRENT_STORE_VERSION = 4;

const OBSOLETE_PRESET_IDS = new Set([
  'preset-acestream-api-sport',
  'preset-acestream-api-bein',
  'preset-search-ace-f1',
  'preset-search-ace-bein',
  'preset-search-ace-sky',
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
    for (let i = 0; i < len; i++) {
      const item = v[i];
      out[i] = item === undefined ? null : cloneJson(item);
    }
    return out;
  }
  const out = {};
  for (const k in v) {
    if (hasOwn(v, k)) {
      const val = v[k];
      if (val !== undefined) out[k] = cloneJson(val);
    }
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
    storeVersion: CURRENT_STORE_VERSION,
    settings: {
      engineHost: '127.0.0.1',
      enginePort: 6878,
      probeDurationSec: 10,
      autoPromote: true,
      preferredPlayer: 'auto',
      vlcNetworkCachingMs: 5000,
      autoSyncIntervalHours: 3,
    },
    sources: [],
    channels: {},
    schedule: [],
    hiddenChannels: {},
  };
}

function sanitizeSettings(raw) {
  return sanitizeStoreSettings(raw, defaultStore().settings);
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
  const hasReservedRootKey = Object.keys(parsed).some(isReservedPrototypeKey);
  const rawSettings = isPlainObject(parsed.settings) ? parsed.settings : null;
  const hasReservedSettingsKey = rawSettings ? Object.keys(rawSettings).some(isReservedPrototypeKey) : false;
  const rawChannels = isPlainObject(parsed.channels) ? parsed.channels : {};
  const hasEmptyKey = hasOwn(rawChannels, '');
  const hasReservedChannelKey = Object.keys(rawChannels).some(isReservedPrototypeKey);
  const rawHidden = isPlainObject(parsed.hiddenChannels) ? parsed.hiddenChannels : null;
  const hasReservedHiddenKey = rawHidden ? Object.keys(rawHidden).some(isReservedPrototypeKey) : false;

  if (
    currentVersion >= CURRENT_STORE_VERSION &&
    !hasReservedRootKey &&
    !hasReservedSettingsKey &&
    !hasEmptyKey &&
    !hasReservedChannelKey &&
    !hasReservedHiddenKey
  ) {
    return {
      ...parsed,
      settings: sanitizeSettings(parsed.settings),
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

  // 2. Copy all non-empty, non-reserved channel entries and split any legacy channels[''] bucket
  const preMergedChannels = {};
  for (const [k, ch] of Object.entries(rawChannels)) {
    if (isForbiddenKey(k) || !isPlainObject(ch)) continue;
    preMergedChannels[k] = {
      ...ch,
      canonicalName: typeof ch.canonicalName === 'string' ? ch.canonicalName : k,
      ids: Array.isArray(ch.ids) ? ch.ids.filter(isPlainObject).map(id => ({ ...id })) : [],
    };
  }

  if (hasEmptyKey && isPlainObject(rawChannels['']) && Array.isArray(rawChannels[''].ids)) {
    for (const id of rawChannels[''].ids) {
      if (!isPlainObject(id)) continue;
      const rawName = id.originalName || id.cid || id.streamUrl || 'unknown';
      const { canonical, tags: qualityTags, regions: regionTags } = normalizeChannelName(rawName);
      const newKey = generateChannelKey(canonical, id.cid || id.streamUrl || rawName);
      if (isForbiddenKey(newKey)) continue;
      const idTags = Array.isArray(id.tags) ? id.tags : [];

      if (!hasOwn(preMergedChannels, newKey)) {
        preMergedChannels[newKey] = {
          canonicalName: canonical,
          category: categorizeChannel(canonical, idTags),
          favorite: false,
          manualCategory: null,
          ids: [{
            ...id,
            qualityTags: Array.isArray(id.qualityTags) && id.qualityTags.length > 0 ? id.qualityTags : qualityTags,
            regionTags: regionTags.length > 0 ? regionTags : id.regionTags,
            isPrimary: true,
          }],
        };
      } else {
        const target = preMergedChannels[newKey];
        const dup = target.ids.some(existing =>
          (id.cid && existing.cid === id.cid) ||
          (id.streamUrl && existing.streamUrl === id.streamUrl)
        );
        if (!dup) {
          target.ids.push({
            ...id,
            qualityTags: Array.isArray(id.qualityTags) && id.qualityTags.length > 0 ? id.qualityTags : qualityTags,
            regionTags: regionTags.length > 0 ? regionTags : id.regionTags,
            isPrimary: target.ids.length === 0,
          });
        }
      }
    }
  }

  // 3. Reconcile fragmented channels, extract regionTags, re-rank streams & re-curate
  const { channels: migratedChannels, keyRemap } = reconcileAndMergeChannels(preMergedChannels);

  // Remap any schedule linkedChannels whose keys were merged in step 3
  const rawSchedule = Array.isArray(parsed.schedule) ? parsed.schedule : [];
  const hasRemap = Object.keys(keyRemap).length > 0;
  const migratedSchedule = hasRemap
    ? rawSchedule.map(ev => {
        if (!ev || !Array.isArray(ev.linkedChannels)) return ev;
        const mapped = [...new Set(ev.linkedChannels.map(k => (hasOwn(keyRemap, k) ? keyRemap[k] : k)))];
        return { ...ev, linkedChannels: mapped };
      })
    : rawSchedule;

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
    storeVersion: CURRENT_STORE_VERSION,
    settings: sanitizeSettings(parsed.settings),
    sources: migratedSources,
    channels: migratedChannels,
    schedule: migratedSchedule,
    ...(typeof parsed.lastScheduleSyncAt === 'string' && parsed.lastScheduleSyncAt
      ? { lastScheduleSyncAt: parsed.lastScheduleSyncAt }
      : {}),
    hiddenChannels: sanitizeHiddenChannels(parsed.hiddenChannels),
  };

  if (storePath) {
    saveStore(migrated, storePath, options);
  }
  return migrated;
}

function sanitizeChannelsInMemory(store) {
  if (!isPlainObject(store) || !isPlainObject(store.channels)) return store;
  const cleanChannels = {};
  for (const [key, ch] of Object.entries(store.channels)) {
    if (!key || isReservedPrototypeKey(key) || !isPlainObject(ch)) continue;
    if (Array.isArray(ch.ids) && ch.ids.length > 0) {
      const validIds = ch.ids.filter(isValidStreamEntry);
      if (validIds.length !== ch.ids.length) {
        if (validIds.length > 0 && !validIds.some(id => id.isPrimary)) {
          ch.ids = validIds.map((id, idx) => ({ ...id, isPrimary: idx === 0 }));
        } else {
          ch.ids = validIds;
        }
      }
    }
    cleanChannels[key] = ch;
  }
  store.channels = cleanChannels;
  return store;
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

  const migrated = migrateStoreIfNeeded(parsed, storePath, options);
  const normalized = sanitizeChannelsInMemory({
    storeVersion: typeof migrated.storeVersion === 'number' ? migrated.storeVersion : CURRENT_STORE_VERSION,
    settings: sanitizeSettings(migrated.settings),
    sources: Array.isArray(migrated.sources) ? migrated.sources.filter(isPlainObject) : [],
    channels: isPlainObject(migrated.channels) ? migrated.channels : {},
    schedule: Array.isArray(migrated.schedule) ? migrated.schedule.filter(isPlainObject) : [],
    ...(typeof migrated.lastScheduleSyncAt === 'string' && migrated.lastScheduleSyncAt
      ? { lastScheduleSyncAt: migrated.lastScheduleSyncAt }
      : {}),
    hiddenChannels: sanitizeHiddenChannels(migrated.hiddenChannels),
  });

  if (useCache) {
    try {
      const st = statSync(storePath);
      storeCache.set(storePath, {
        mtimeMs: st.mtimeMs,
        ctimeMs: st.ctimeMs,
        size: st.size,
        ino: st.ino,
        data: cloneJson(normalized),
      });
    } catch {
      storeCache.delete(storePath);
    }
  }

  return normalized;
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
      store.storeVersion >= CURRENT_STORE_VERSION &&
      !Object.keys(store).some(isReservedPrototypeKey) &&
      isPlainObject(store.channels) &&
      !hasOwn(store.channels, '') &&
      !Object.keys(store.channels).some(isReservedPrototypeKey);
    if (canCacheSaved) {
      try {
        const st = statSync(targetPath);
        storeCache.set(targetPath, {
          mtimeMs: st.mtimeMs,
          ctimeMs: st.ctimeMs,
          size: st.size,
          ino: st.ino,
          data: cloneJson(store),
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

export { rankStreamIds };
