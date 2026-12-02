// ── AceDeck Server — Store Persistence, Presets & v2 Auto-Migration ──

import { readFileSync, writeFileSync, existsSync, mkdirSync, unlinkSync, renameSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  normalizeChannelName,
  generateChannelKey,
  categorizeChannel,
  curateChannel,
} from '../shared/channel-rules.mjs';
import { hasOwn, isPlainObject } from './validation.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.ACEDECK_DATA_DIR || join(__dirname, '..', 'data');
const STORE_PATH = join(DATA_DIR, 'store.json');
const PRESETS_PATH = join(__dirname, 'verified-presets.json');

const OBSOLETE_PRESET_IDS = new Set([
  'preset-acestream-api-sport',
  'preset-acestream-api-bein',
]);

let writeSeq = 0;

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
    saveStore(migrated, storePath);
  }
  return migrated;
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
