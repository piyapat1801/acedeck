// ── AceDeck Server — Store Persistence, Presets & v4 Auto-Migration ──

import { readFileSync, writeFileSync, existsSync, mkdirSync, unlinkSync, renameSync, copyFileSync } from 'node:fs';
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
import { hasOwn, isPlainObject } from './validation.mjs';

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

let writeSeq = 0;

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

function sanitizeHiddenChannels(raw) {
  if (!isPlainObject(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k && typeof v === 'string') out[k] = v.slice(0, 200);
  }
  return out;
}

export function loadPresets() {
  try {
    if (!existsSync(PRESETS_PATH)) return [];
    const presets = JSON.parse(readFileSync(PRESETS_PATH, 'utf-8'));
    return Array.isArray(presets) ? presets : [];
  } catch {
    return [];
  }
}

export function migrateStoreIfNeeded(parsed, storePath = null) {
  if (!isPlainObject(parsed)) return parsed;
  const currentVersion = typeof parsed.storeVersion === 'number' ? parsed.storeVersion : 0;
  const rawChannels = isPlainObject(parsed.channels) ? parsed.channels : {};
  const hasEmptyKey = hasOwn(rawChannels, '');

  if (currentVersion >= CURRENT_STORE_VERSION && !hasEmptyKey) {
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
  const preMergedChannels = {};
  for (const [k, ch] of Object.entries(rawChannels)) {
    if (k === '' || !isPlainObject(ch)) continue;
    preMergedChannels[k] = {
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
    ...defaultStore(),
    ...parsed,
    storeVersion: CURRENT_STORE_VERSION,
    settings: { ...defaultStore().settings, ...(isPlainObject(parsed.settings) ? parsed.settings : {}) },
    sources: migratedSources,
    channels: migratedChannels,
    schedule: migratedSchedule,
    hiddenChannels: sanitizeHiddenChannels(parsed.hiddenChannels),
  };

  if (storePath) {
    saveStore(migrated, storePath);
  }
  return migrated;
}

function sanitizeChannelsInMemory(store) {
  if (!isPlainObject(store) || !isPlainObject(store.channels)) return store;
  for (const ch of Object.values(store.channels)) {
    if (!isPlainObject(ch) || !Array.isArray(ch.ids) || ch.ids.length === 0) continue;
    const validIds = ch.ids.filter(isValidStreamEntry);
    if (validIds.length !== ch.ids.length) {
      if (validIds.length > 0 && !validIds.some(id => id.isPrimary)) {
        ch.ids = validIds.map((id, idx) => ({ ...id, isPrimary: idx === 0 }));
      } else {
        ch.ids = validIds;
      }
    }
  }
  return store;
}

export function loadStore() {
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
      hiddenChannels: sanitizeHiddenChannels(parsed.hiddenChannels),
    };
    return sanitizeChannelsInMemory(migrateStoreIfNeeded(base, STORE_PATH));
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

export function saveStore(store, targetPath = STORE_PATH) {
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

export { rankStreamIds };
