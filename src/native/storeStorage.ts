/* ── IndexedDB Store Persistence & Migration for Android Standalone Mode ── */

import type { AppStore, Channel, Source } from '@/types';
import {
  normalizeChannelName,
  generateChannelKey,
  categorizeChannel,
  isValidStreamEntry,
} from '../../shared/channel-rules.mjs';
import { reconcileAndMergeChannels } from '../../server/channel-merge.mjs';
import {
  hasOwn,
  isPlainObject,
  isReservedPrototypeKey,
  sanitizeChannelsMap,
  sanitizeHiddenChannels,
  sanitizeSettings,
  validateStorePayload,
} from '../../shared/validation.mjs';
import verifiedPresets from '../../server/verified-presets.json';

export const CURRENT_STORE_VERSION = 4;

const DB_NAME = 'acedeck-standalone-db';
const DB_VERSION = 1;
const OBJECT_STORE = 'kv';
const STORE_KEY = 'appStore';
const LS_FALLBACK_KEY = 'acedeck:standalone:store';

const OBSOLETE_PRESET_IDS = new Set([
  'preset-acestream-api-sport',
  'preset-acestream-api-bein',
  'preset-search-ace-f1',
  'preset-search-ace-bein',
  'preset-search-ace-sky',
]);

let cachedStore: AppStore | null = null;
let writeChain: Promise<void> = Promise.resolve();
let storeLockTail: Promise<void> = Promise.resolve();

export function cloneJson<T>(v: T): T {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) {
    const len = v.length;
    const out = new Array(len);
    for (let i = 0; i < len; i++) {
      const item = v[i];
      out[i] = item === undefined ? null : cloneJson(item);
    }
    return out as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const k in v as Record<string, unknown>) {
    if (hasOwn(v, k)) {
      const val = (v as Record<string, unknown>)[k];
      if (val !== undefined) out[k] = cloneJson(val);
    }
  }
  return out as T;
}

/**
 * FIFO async mutex serializing all mutating read-modify-write standalone store operations
 * so concurrent sync, curate, schedule sync, and backup finder runs never lose updates.
 */
export function withStoreLock<T>(fn: () => Promise<T> | T): Promise<T> {
  const run = storeLockTail.then(() => fn(), () => fn());
  storeLockTail = run.then(() => undefined, () => undefined);
  return run;
}

export function getPresets(): Source[] {
  const list = verifiedPresets as unknown;
  return Array.isArray(list) ? (list as Source[]).map(p => ({ ...p })) : [];
}

export function createDefaultStandaloneStore(): AppStore {
  return {
    storeVersion: CURRENT_STORE_VERSION,
    settings: {
      engineHost: '127.0.0.1',
      enginePort: 6878,
      probeDurationSec: 10,
      autoPromote: true,
      preferredPlayer: 'vlc',
      vlcNetworkCachingMs: 5000,
      autoSyncIntervalHours: 3,
    },
    // Pre-populate verified presets on first Android boot so users can sync with 1 tap
    sources: getPresets(),
    channels: {},
    schedule: [],
    hiddenChannels: {},
  };
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(OBJECT_STORE)) {
        db.createObjectStore(OBJECT_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
  });
}

async function readRawStore(): Promise<unknown | null> {
  try {
    const db = await openDb();
    try {
      return await new Promise<unknown | null>((resolve, reject) => {
        const tx = db.transaction(OBJECT_STORE, 'readonly');
        const req = tx.objectStore(OBJECT_STORE).get(STORE_KEY);
        req.onsuccess = () => resolve(req.result ?? null);
        req.onerror = () => reject(req.error);
      });
    } finally {
      db.close();
    }
  } catch {
    try {
      const raw = window.localStorage.getItem(LS_FALLBACK_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }
}

async function writeRawStore(store: AppStore): Promise<void> {
  let idbErr: unknown = null;
  try {
    const db = await openDb();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(OBJECT_STORE, 'readwrite');
        tx.objectStore(OBJECT_STORE).put(store, STORE_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('IndexedDB write failed'));
      });
      return;
    } finally {
      db.close();
    }
  } catch (err) {
    idbErr = err;
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(store));
        return;
      }
      throw new Error('localStorage unavailable');
    } catch (lsErr) {
      const msg =
        (lsErr instanceof Error ? lsErr.message : String(lsErr || '')) ||
        (idbErr instanceof Error ? idbErr.message : String(idbErr || 'Storage write failed'));
      throw new Error(`Failed to persist store to IndexedDB and localStorage: ${msg}`);
    }
  }
}

function sanitizeChannelsInMemory(store: AppStore): AppStore {
  if (!isPlainObject(store.channels)) return store;
  const cleanChannels: Record<string, Channel> = {};
  for (const [key, ch] of Object.entries(store.channels)) {
    if (!key || isReservedPrototypeKey(key) || !isPlainObject(ch)) continue;
    if (Array.isArray(ch.ids) && ch.ids.length > 0) {
      const validIds = ch.ids.filter(id => isValidStreamEntry(id));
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

function migrateStoreIfNeeded(parsed: Record<string, unknown>): { store: AppStore; migrated: boolean } {
  const defaults = createDefaultStandaloneStore();
  const currentVersion = typeof parsed.storeVersion === 'number' ? parsed.storeVersion : 0;
  const hasReservedRootKey = Object.keys(parsed).some(isReservedPrototypeKey);
  const rawSettings = isPlainObject(parsed.settings) ? parsed.settings : null;
  const hasReservedSettingsKey = rawSettings ? Object.keys(rawSettings).some(isReservedPrototypeKey) : false;
  const rawChannels = isPlainObject(parsed.channels) ? (parsed.channels as Record<string, Channel>) : {};
  const hasEmptyKey = hasOwn(rawChannels, '');
  const hasReservedChannelKey = Object.keys(rawChannels).some(isReservedPrototypeKey);
  const rawHidden = isPlainObject(parsed.hiddenChannels) ? parsed.hiddenChannels : null;
  const hasReservedHiddenKey = rawHidden ? Object.keys(rawHidden).some(isReservedPrototypeKey) : false;

  const base: AppStore = {
    storeVersion: currentVersion || CURRENT_STORE_VERSION,
    settings: sanitizeSettings(parsed.settings, defaults.settings),
    sources: Array.isArray(parsed.sources) ? (parsed.sources as Source[]) : [],
    channels: sanitizeChannelsMap<Record<string, Channel>>(rawChannels),
    schedule: Array.isArray(parsed.schedule) ? (parsed.schedule as AppStore['schedule']) : [],
    lastScheduleSyncAt:
      typeof parsed.lastScheduleSyncAt === 'string' ? parsed.lastScheduleSyncAt : null,
    hiddenChannels: sanitizeHiddenChannels(parsed.hiddenChannels),
  };

  if (
    currentVersion >= CURRENT_STORE_VERSION &&
    !hasReservedRootKey &&
    !hasReservedSettingsKey &&
    !hasEmptyKey &&
    !hasReservedChannelKey &&
    !hasReservedHiddenKey
  ) {
    return { store: sanitizeChannelsInMemory(base), migrated: false };
  }

  const preMerged: Record<string, Channel> = {};
  for (const [k, ch] of Object.entries(rawChannels)) {
    if (k === '' || isReservedPrototypeKey(k) || !isPlainObject(ch)) continue;
    preMerged[k] = {
      ...ch,
      ids: Array.isArray(ch.ids) ? ch.ids.map(id => ({ ...id })) : [],
    };
  }

  if (hasEmptyKey && isPlainObject(rawChannels['']) && Array.isArray(rawChannels[''].ids)) {
    for (const id of rawChannels[''].ids) {
      if (!isPlainObject(id)) continue;
      const rawName = id.originalName || id.cid || id.streamUrl || 'unknown';
      const { canonical, tags: qualityTags, regions: regionTags } = normalizeChannelName(rawName);
      const newKey = generateChannelKey(canonical, id.cid || id.streamUrl || rawName);
      const idTags = Array.isArray(id.tags) ? id.tags : [];

      if (!hasOwn(preMerged, newKey)) {
        preMerged[newKey] = {
          canonicalName: canonical,
          category: categorizeChannel(canonical, idTags),
          favorite: false,
          manualCategory: null,
          ids: [
            {
              ...id,
              qualityTags:
                Array.isArray(id.qualityTags) && id.qualityTags.length > 0 ? id.qualityTags : qualityTags,
              regionTags: regionTags.length > 0 ? regionTags : id.regionTags,
              isPrimary: true,
            },
          ],
        };
      } else {
        const target = preMerged[newKey];
        const dup = target.ids.some(
          existing =>
            (id.cid && existing.cid === id.cid) || (id.streamUrl && existing.streamUrl === id.streamUrl)
        );
        if (!dup) {
          target.ids.push({
            ...id,
            qualityTags:
              Array.isArray(id.qualityTags) && id.qualityTags.length > 0 ? id.qualityTags : qualityTags,
            regionTags: regionTags.length > 0 ? regionTags : id.regionTags,
            isPrimary: target.ids.length === 0,
          });
        }
      }
    }
  }

  const { channels: migratedChannels, keyRemap } = reconcileAndMergeChannels(preMerged);
  const hasRemap = Object.keys(keyRemap).length > 0;
  const migratedSchedule = hasRemap
    ? base.schedule.map(ev => {
        if (!ev || !Array.isArray(ev.linkedChannels)) return ev;
        const mapped = [
          ...new Set(ev.linkedChannels.map(k => (hasOwn(keyRemap, k) ? keyRemap[k] : k))),
        ];
        return { ...ev, linkedChannels: mapped };
      })
    : base.schedule;

  let migratedSources = [...base.sources];
  const hasAnyPreset = migratedSources.some(s => typeof s?.id === 'string' && s.id.startsWith('preset-'));
  if (hasAnyPreset) {
    const presets = getPresets();
    migratedSources = migratedSources.filter(s => !OBSOLETE_PRESET_IDS.has(s?.id));
    const existingIds = new Set(migratedSources.map(s => s?.id).filter(Boolean));
    for (const preset of presets) {
      if (preset?.id && !existingIds.has(preset.id)) {
        migratedSources.push({ ...preset });
        existingIds.add(preset.id);
      }
    }
  }

  return {
    store: sanitizeChannelsInMemory({
      ...base,
      storeVersion: CURRENT_STORE_VERSION,
      sources: migratedSources,
      channels: migratedChannels,
      schedule: migratedSchedule,
    }),
    migrated: true,
  };
}

export async function loadStandaloneStore(): Promise<AppStore> {
  if (cachedStore) {
    return cloneJson(cachedStore);
  }

  const raw = await readRawStore();
  if (!isPlainObject(raw)) {
    const fresh = createDefaultStandaloneStore();
    cachedStore = cloneJson(fresh);
    await saveStandaloneStore(fresh).catch(() => {});
    return cloneJson(cachedStore);
  }

  const { store, migrated } = migrateStoreIfNeeded(raw);
  cachedStore = cloneJson(store);
  if (migrated) {
    await saveStandaloneStore(store).catch(() => {});
  }
  return cloneJson(cachedStore);
}

export async function saveStandaloneStore(
  store: AppStore
): Promise<{ ok: boolean; error?: string; storageError?: boolean }> {
  const check = validateStorePayload(store);
  if (!check.ok) {
    return { ok: false, error: check.error };
  }

  const defaults = createDefaultStandaloneStore();
  const sanitized = cloneJson<AppStore>({
    storeVersion: CURRENT_STORE_VERSION,
    settings: sanitizeSettings(store.settings, defaults.settings),
    sources: Array.isArray(store.sources) ? store.sources : [],
    channels: sanitizeChannelsMap<Record<string, Channel>>(store.channels),
    schedule: Array.isArray(store.schedule) ? store.schedule : [],
    ...(store.lastScheduleSyncAt ? { lastScheduleSyncAt: store.lastScheduleSyncAt } : {}),
    hiddenChannels: sanitizeHiddenChannels(store.hiddenChannels),
  });

  const writeOp = writeChain
    .catch(() => {})
    .then(async () => {
      await writeRawStore(sanitized);
      cachedStore = cloneJson(sanitized);
    });
  writeChain = writeOp.catch(() => {});

  try {
    await writeOp;
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      storageError: true,
      error: err instanceof Error ? err.message : String(err || 'Storage write failed'),
    };
  }
}
