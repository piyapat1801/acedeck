// ── AceDeck Unit Test Suite (Node 16 ESM Compatible) ──
// Verifies shared channel rules, server aggregator/linker/validation, AND frontend reducer/parser/m3u.
// Run: npm run test:unit

import assert from 'node:assert/strict';
import { writeFileSync, unlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import {
  normalizeChannelName,
  generateChannelKey,
  categorizeChannel,
  curateChannel,
} from '../shared/channel-rules.mjs';
import { parseM3UText, extractFromHTMLText, buildKeywordQueryUrl } from '../server/aggregator.mjs';
import { linkEventsToChannels } from '../server/schedule-fetcher.mjs';
import {
  mergeExtracted,
  crossPollinateLogos,
  validateStorePayload,
  isValidHttpUrl,
  isAllowedEngineHost,
  isValidExternalHttpUrl,
  migrateStoreIfNeeded,
} from '../server/index.mjs';
import { buildEngineUrl, isAllowedEngineUrl } from '../server/validation.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(__dirname, '..');

async function loadTsModule(relPath) {
  const result = esbuild.buildSync({
    entryPoints: [join(PROJECT_ROOT, relPath)],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    write: false,
  });
  const tmpFile = join(__dirname, `.tmp-${Date.now()}-${Math.random().toString(36).slice(2)}.mjs`);
  writeFileSync(tmpFile, result.outputFiles[0].text, 'utf-8');
  try {
    return await import(pathToFileURL(tmpFile).href);
  } finally {
    try { unlinkSync(tmpFile); } catch {}
  }
}

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  ✅ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ❌ ${name}\n     ${err.message}`);
    failed++;
  }
}

async function main() {
  console.log('\n── AceDeck Unit Logic Tests ──\n');

  // ── P0-1: Unicode channel key generation (prevents "" key collision) ──
  test('P0-1: Cyrillic/Arabic/CJK names generate distinct non-empty keys', () => {
    const k1 = generateChannelKey('Матч! ТВ');
    const k2 = generateChannelKey('Матч! Футбол 1');
    const k3 = generateChannelKey('Киноджем 1');
    const k4 = generateChannelKey('上虞1新闻综合');
    const k5 = generateChannelKey('!!!', 'aabbcc112233');
    assert.ok(k1.length > 0 && k1 !== '');
    assert.notEqual(k1, k2);
    assert.notEqual(k2, k3);
    assert.notEqual(k3, k4);
    assert.ok(k5.startsWith('ch-'));
  });

  test('P0-1: mergeExtracted never collapses Cyrillic channels into "" key', () => {
    const channels = {};
    mergeExtracted(channels, [
      { cid: 'a'.repeat(40), name: 'Матч! ТВ', protocol: 'acestream', sourceId: 's1' },
      { cid: 'b'.repeat(40), name: 'Россия 1', protocol: 'acestream', sourceId: 's1' },
    ]);
    assert.equal(channels[''], undefined);
    assert.equal(Object.keys(channels).length, 2);
  });

  // ── P0-2 / P0-3: Store payload & URL validation ──
  test('P0-2: validateStorePayload rejects empty/malformed payloads and accepts valid store', () => {
    assert.equal(validateStorePayload(null).ok, false);
    assert.equal(validateStorePayload({}).ok, false);
    assert.equal(validateStorePayload({ settings: { engineHost: '127.0.0.1', enginePort: 99999 }, sources: [], channels: {}, schedule: [] }).ok, false);
    assert.equal(validateStorePayload({ settings: { engineHost: '127.0.0.1', enginePort: 6878 }, sources: [], channels: [], schedule: [] }).ok, false);
    assert.equal(validateStorePayload({ settings: { engineHost: '127.0.0.1', enginePort: 6878 }, sources: [], channels: {}, schedule: [] }).ok, true);
  });

  test('P0-3: isValidHttpUrl allows only http(s)', () => {
    assert.equal(isValidHttpUrl('https://example.com/a.m3u8'), true);
    assert.equal(isValidHttpUrl('http://127.0.0.1:8080/live.m3u8'), true);
    assert.equal(isValidHttpUrl('file:///etc/passwd'), false);
    assert.equal(isValidHttpUrl('javascript:alert(1)'), false);
  });

  test('Security & Prototype Safety: reserved keys, engineHost allowlist, cloud metadata SSRF block, tags persistence', () => {
    assert.equal(generateChannelKey('Constructor'), 'ch-constructor');
    const channels = {};
    mergeExtracted(channels, [
      { cid: 'e'.repeat(40), name: 'Constructor', tags: ['Movies'], protocol: 'acestream', sourceId: 's1' },
    ]);
    assert.ok(Object.prototype.hasOwnProperty.call(channels, 'ch-constructor'));
    assert.deepEqual(channels['ch-constructor'].ids[0].tags, ['Movies']);

    assert.equal(isAllowedEngineHost('127.0.0.1'), true);
    assert.equal(isAllowedEngineHost('192.168.1.50'), true);
    assert.equal(isAllowedEngineHost('169.254.169.254'), false);
    assert.equal(isAllowedEngineHost('evil.example.com'), false);
    assert.equal(isValidExternalHttpUrl('http://169.254.169.254/latest/meta-data/'), false);
    assert.equal(isValidExternalHttpUrl('https://example.com/stream.m3u8'), true);
  });

  test('Auto-Migration v2: splits "" key, re-categorizes channels, preserves manualCategory & custom sources', () => {
    const legacy = {
      settings: { engineHost: '127.0.0.1', enginePort: 6878, probeDurationSec: 10, autoPromote: true },
      sources: [
        { id: 'preset-acestream-api-sport', name: 'Old Sport', type: 'acestream-api', url: 'https://api.acestream.me/search?query=sport', enabled: true },
        { id: 'custom-1', name: 'My Custom', type: 'm3u', url: 'https://example.com/my.m3u', enabled: true },
      ],
      channels: {
        '': {
          canonicalName: 'Broken',
          category: 'international',
          favorite: false,
          manualCategory: null,
          ids: [
            { cid: 'a'.repeat(40), originalName: 'Матч! ТВ', qualityTags: [], sources: ['s1'], isPrimary: true, isPinned: false, lastProbe: null },
          ],
        },
        'ufc-old': {
          canonicalName: 'UFC Fight Pass',
          category: 'international',
          favorite: false,
          manualCategory: null,
          ids: [{ cid: 'b'.repeat(40), originalName: 'UFC Fight Pass', qualityTags: [], sources: ['s1'], isPrimary: true, isPinned: false, lastProbe: null }],
        },
        'manual-pinned': {
          canonicalName: 'HBO HD',
          category: 'international',
          favorite: false,
          manualCategory: 'thai',
          ids: [{ cid: 'c'.repeat(40), originalName: 'HBO HD', qualityTags: [], sources: ['s1'], isPrimary: true, isPinned: false, lastProbe: null }],
        },
      },
      schedule: [],
    };
    const migrated = migrateStoreIfNeeded(legacy, null);
    assert.equal(migrated.storeVersion, 2);
    assert.equal(Object.prototype.hasOwnProperty.call(migrated.channels, ''), false);
    assert.equal(migrated.channels['ufc-old'].category, 'combat');
    assert.equal(migrated.channels['manual-pinned'].category, 'thai');
    assert.ok(migrated.sources.some(s => s.id === 'custom-1'));
    assert.equal(migrated.sources.some(s => s.id === 'preset-acestream-api-sport'), false);
    assert.ok(migrated.sources.some(s => s.id === 'preset-acestream-api-combat'));
  });

  // ── P1-13: Curation & Categorizer regex fixes ──
  test('P1-13: HARD_JUNK_RE catches 18+ channels', () => {
    const res = curateChannel({ canonicalName: 'Channel 18+ Movies', ids: [] });
    assert.equal(res.tier, 'junk');
  });

  test('P1-13: Tier S Thai TV does not misclassify Channel 23 HD or 27 HD', () => {
    const ch23 = curateChannel({ canonicalName: 'Channel 23 HD', ids: [] });
    const ch27 = curateChannel({ canonicalName: 'TV 27 HD', ids: [] });
    const ch3 = curateChannel({ canonicalName: 'ช่อง 3 HD', ids: [] });
    const ch7 = curateChannel({ canonicalName: 'Ch 7 HD', ids: [] });
    assert.notEqual(ch23.tier, 'S');
    assert.notEqual(ch27.tier, 'S');
    assert.equal(ch3.tier, 'S');
    assert.equal(ch7.tier, 'S');
  });

  test('P1-13: Monomax & True Premier categorize consistently as thai', () => {
    assert.equal(categorizeChannel('Monomax'), 'thai');
    assert.equal(categorizeChannel('True Premier Football 1'), 'thai');
    assert.equal(categorizeChannel('Sky Sports Premier League'), 'football');
    assert.equal(categorizeChannel('beIN SPORTS 1'), 'bein');
    assert.equal(categorizeChannel('Sky Sports F1'), 'f1');
  });

  // ── P1-14: mergeExtracted upgrades streamKind to infohash ──
  test('P1-14: mergeExtracted upgrades existing content_id to infohash when reported by API', () => {
    const channels = {};
    const cid = 'c'.repeat(40);
    mergeExtracted(channels, [
      { cid, name: 'beIN SPORTS 1 HD', protocol: 'acestream', sourceId: 'm3u' },
      { cid, name: 'beIN SPORTS 1 HD', protocol: 'acestream', streamKind: 'infohash', sourceId: 'ace-api' },
    ]);
    const ch = Object.values(channels)[0];
    assert.equal(ch.ids.length, 1);
    assert.equal(ch.ids[0].streamKind, 'infohash');
    assert.deepEqual(ch.ids[0].sources, ['m3u', 'ace-api']);
  });

  // ── P1-12: Aggregator parser fixes ──
  test('P1-12: parseM3UText preserves commas in channel names and parses infohash URLs', () => {
    const cid = 'd'.repeat(40);
    const items = parseM3UText(`#EXTM3U
#EXTINF:-1 group-title="Sports" http-user-agent="Mozilla/5.0 (KHTML, like Gecko)",Sky Sports, Main Event
http://127.0.0.1:6878/ace/getstream?infohash=${cid}
`);
    assert.equal(items.length, 1);
    assert.equal(items[0].name, 'Sky Sports, Main Event');
    assert.equal(items[0].streamKind, 'infohash');
    assert.equal(items[0].cid, cid);
  });

  test('P1-12: extractFromHTMLText ignores random webpack chunk hashes in <script> tags', () => {
    const fakeHash = '1234567890abcdef1234567890abcdef12345678';
    const realCid = 'abcdef1234567890abcdef1234567890abcdef12';
    const html = `<html><head><script>window.__BUILD_SHA__="${fakeHash}"; const s={"name":"Sky F1","content_id":"${realCid}"};</script></head><body></body></html>`;
    const items = extractFromHTMLText(html);
    assert.equal(items.some(i => i.cid === fakeHash), false);
    assert.equal(items.some(i => i.cid === realCid), true);
  });

  test('P1-12: buildKeywordQueryUrl works whether baseUrl has query params or not', () => {
    assert.equal(buildKeywordQueryUrl('https://api.example.com/all', 'sky sports'), 'https://api.example.com/all?query=sky+sports');
    assert.equal(buildKeywordQueryUrl('https://api.example.com/all?api_version=1', 'f1'), 'https://api.example.com/all?api_version=1&query=f1');
  });

  // ── P1-11: Schedule linker fixes ──
  test('P1-11: linkEventsToChannels preserves legacy manual links and avoids NBC matching CNBC', () => {
    const channels = {
      'cnbc': { canonicalName: 'CNBC News', category: 'international', tier: 'A', curationScore: 50, ids: [{ cid: '1'.repeat(40), isPrimary: true }] },
      'nbc-sports': { canonicalName: 'NBC Sports', category: 'international', tier: 'A', curationScore: 50, ids: [{ cid: '2'.repeat(40), isPrimary: true }] },
      'monomax': { canonicalName: 'Monomax', category: 'thai', tier: 'S', curationScore: 70, ids: [{ cid: '3'.repeat(40), isPrimary: true }] },
    };
    const events = [
      { id: 'ev1', title: 'Manual Match', source: 'manual', linkedChannels: ['monomax'] },
      { id: 'ev2', title: 'NFL Game', league: 'NFL', origin: 'auto', broadcastHints: ['NBC'], linkedChannels: [] },
    ];
    const linked = linkEventsToChannels(events, channels);
    assert.deepEqual(linked[0].linkedChannels, ['monomax']);
    assert.equal(linked[1].linkedChannels.includes('cnbc'), false);
    assert.equal(linked[1].linkedChannels.includes('nbc-sports'), true);
  });

  test('normalizeChannelName extracts quality tags cleanly', () => {
    const norm = normalizeChannelName('beIN SPORTS 1 FHD 50fps [UK]');
    assert.equal(norm.canonical, 'beIN SPORTS 1');
    assert.deepEqual(norm.tags, ['FHD', '50FPS']);
  });

  // ── Expanded 11-Category Content & Curation Tests ──
  test('Content Expansion: combat, sports, movies, docs_news categorize & curate as S/A (not junk)', () => {
    assert.equal(categorizeChannel('UFC Fight Pass'), 'combat');
    assert.equal(categorizeChannel('ONE Lumpinee มวยไทย'), 'combat');
    assert.equal(categorizeChannel('DAZN Boxing HD'), 'combat');
    assert.equal(categorizeChannel('NBA TV'), 'sports');
    assert.equal(categorizeChannel('Tennis Channel'), 'sports');
    assert.equal(categorizeChannel('HBO HD'), 'movies');
    assert.equal(categorizeChannel('Indie Cinema', ['Movies']), 'movies');
    assert.equal(categorizeChannel('Discovery Channel'), 'docs_news');
    assert.equal(categorizeChannel('Al Jazeera English', ['News']), 'docs_news');

    assert.equal(curateChannel({ canonicalName: 'UFC Fight Night', ids: [] }).tier, 'S');
    assert.equal(curateChannel({ canonicalName: 'ONE Championship', ids: [] }).tier, 'S');
    assert.equal(curateChannel({ canonicalName: 'HBO HD', ids: [] }).tier, 'A');
    assert.equal(curateChannel({ canonicalName: 'Discovery Channel', ids: [] }).tier, 'A');
    assert.equal(curateChannel({ canonicalName: 'Al Jazeera English', ids: [] }).tier, 'A');
    assert.equal(curateChannel({ canonicalName: 'Adult 18+ Movie', ids: [] }).tier, 'junk');
    assert.equal(curateChannel({ canonicalName: 'Gospel Church TV', ids: [] }).tier, 'junk');
  });

  test('Content Expansion: 12-league schedule linker links UFC, Tennis, Golf, Bundesliga events', () => {
    const channels = {
      'ufc-tv': { canonicalName: 'UFC Fight Pass', category: 'combat', tier: 'S', curationScore: 70, ids: [{ cid: '1'.repeat(40), isPrimary: true }] },
      'tennis-ch': { canonicalName: 'Tennis Channel', category: 'sports', tier: 'A', curationScore: 60, ids: [{ cid: '2'.repeat(40), isPrimary: true }] },
      'golf-ch': { canonicalName: 'Golf Channel', category: 'sports', tier: 'A', curationScore: 60, ids: [{ cid: '3'.repeat(40), isPrimary: true }] },
    };
    const events = [
      { id: 'u1', title: 'UFC 310', league: 'UFC', origin: 'auto', broadcastHints: [], linkedChannels: [] },
      { id: 't1', title: 'ATP Finals', league: 'Tennis', origin: 'auto', broadcastHints: [], linkedChannels: [] },
      { id: 'g1', title: 'PGA Tour', league: 'Golf', origin: 'auto', broadcastHints: [], linkedChannels: [] },
    ];
    const linked = linkEventsToChannels(events, channels);
    assert.ok(linked[0].linkedChannels.includes('ufc-tv'));
    assert.ok(linked[1].linkedChannels.includes('tennis-ch'));
    assert.ok(linked[2].linkedChannels.includes('golf-ch'));
  });

  // ── Frontend Pure Logic Tests (loaded via esbuild) ──
  const parser = await loadTsModule('src/utils/parser.ts');
  const m3u = await loadTsModule('src/utils/m3u.ts');
  const reducerMod = await loadTsModule('src/state/storeReducer.ts');
  const channelImport = await loadTsModule('src/utils/channelImport.ts');
  const channelQuery = await loadTsModule('src/utils/channelQuery.ts');
  const timeFormat = await loadTsModule('src/components/schedule/timeFormat.ts');

  test('P1-9: parseMatchlistText parses AM/PM accurately and never crashes on invalid dates', () => {
    const evs = parser.parseMatchlistText(`9:00 PM F1 Grand Prix - Formula 1\n12:00 AM Late Match\n2026-99-99 99:99 Bad Date Line`);
    assert.equal(evs.length, 2);
    assert.equal(new Date(evs[0].startTime).getHours(), 21);
    assert.equal(new Date(evs[1].startTime).getHours(), 0);
    assert.equal(parser.formatRelativeTime('invalid-date'), '');
  });

  test('P1-10: isEventLive does not mark finished events with future endTime as live', () => {
    const now = Date.now();
    const finishedEv = {
      id: 'e1',
      title: 'Match',
      competition: 'EPL',
      startTime: new Date(now - 3600000).toISOString(),
      endTime: new Date(now + 3600000).toISOString(),
      status: 'finished',
      linkedChannels: [],
      source: 'epg',
    };
    assert.equal(parser.isEventLive(finishedEv, now), false);
  });

  test('P1-7: buildSmoothM3U exports valid URLs for HLS, infohash, and content_id', () => {
    const channels = {
      hls: {
        canonicalName: 'Thai PBS',
        category: 'thai',
        favorite: false,
        manualCategory: null,
        ids: [{ cid: '', streamUrl: 'https://live.example.com/tpbs.m3u8', protocol: 'hls', originalName: 'Thai PBS', qualityTags: [], sources: ['m3u'], isPrimary: true, isPinned: false, lastProbe: { score: 85, rating: 'smooth' } }],
      },
      infohash: {
        canonicalName: 'Sky F1',
        category: 'f1',
        favorite: false,
        manualCategory: null,
        ids: [{ cid: 'a'.repeat(40), protocol: 'acestream', streamKind: 'infohash', originalName: 'Sky F1', qualityTags: [], sources: ['acestream-api'], isPrimary: true, isPinned: false, lastProbe: { score: 80, rating: 'smooth' } }],
      },
      cid: {
        canonicalName: 'beIN 1',
        category: 'bein',
        favorite: false,
        manualCategory: null,
        ids: [{ cid: 'b'.repeat(40), protocol: 'acestream', streamKind: 'content_id', originalName: 'beIN 1', qualityTags: [], sources: ['m3u'], isPrimary: true, isPinned: false, lastProbe: { score: 90, rating: 'smooth' } }],
      },
    };
    const out = m3u.buildSmoothM3U(channels, { engineHost: '127.0.0.1', enginePort: 6878 });
    assert.ok(out.includes('https://live.example.com/tpbs.m3u8'));
    assert.ok(out.includes(`http://127.0.0.1:6878/ace/getstream?infohash=${'a'.repeat(40)}`));
    assert.ok(out.includes(`http://127.0.0.1:6878/ace/getstream?id=${'b'.repeat(40)}`));
    // Explicit content_id from acestream-api must NOT be misclassified as infohash
    assert.equal(
      m3u.isInfohashStream({
        cid: 'f'.repeat(40),
        protocol: 'acestream',
        streamKind: 'content_id',
        originalName: 'Explicit CID',
        qualityTags: [],
        sources: ['preset-acestream-api-all'],
        isPrimary: true,
        isPinned: false,
        lastProbe: null,
      }),
      false
    );
  });

  test('P0-4 & P1-15: storeReducer guards missing channelKey/bad cidIndex and clears old isPinned on PROMOTE', () => {
    const s0 = reducerMod.defaultState;
    // Must not crash on missing key
    const s1 = reducerMod.storeReducer(s0, {
      type: 'UPDATE_PROBE',
      channelKey: 'nonexistent',
      cidIndex: 0,
      telemetry: { score: 80, rating: 'smooth', startupMs: 1000, avgSpeedKbps: 500, peakSpeedKbps: 600, peers: 10, rebufferCount: 0, finalStatus: 'dl', testedAt: new Date().toISOString() },
    });
    assert.equal(s1, s0);

    // PROMOTE clears isPinned on demoted ID and updates curationScore
    const ch = {
      canonicalName: 'Sky Sports Premier League',
      category: 'football',
      favorite: false,
      manualCategory: null,
      ids: [
        { cid: 'a'.repeat(40), originalName: 'Sky 1', qualityTags: [], sources: ['s1'], isPrimary: true, isPinned: true, lastProbe: { score: 10, rating: 'dead', startupMs: null, avgSpeedKbps: 0, peakSpeedKbps: 0, peers: 0, rebufferCount: 0, finalStatus: 'error', testedAt: '' } },
        { cid: 'b'.repeat(40), originalName: 'Sky 2', qualityTags: [], sources: ['s1'], isPrimary: false, isPinned: false, lastProbe: { score: 90, rating: 'smooth', startupMs: 900, avgSpeedKbps: 800, peakSpeedKbps: 900, peers: 20, rebufferCount: 0, finalStatus: 'dl', testedAt: '' } },
      ],
    };
    const withCh = reducerMod.storeReducer(s0, { type: 'SET_CHANNELS', channels: { sky: ch } });
    const promoted = reducerMod.storeReducer(withCh, { type: 'PROMOTE', channelKey: 'sky', cidIndex: 1 });
    assert.equal(promoted.store.channels.sky.ids[0].isPrimary, false);
    assert.equal(promoted.store.channels.sky.ids[0].isPinned, false);
    assert.equal(promoted.store.channels.sky.ids[1].isPrimary, true);
    assert.ok((promoted.store.channels.sky.curationScore ?? 0) >= 70);
  });

  test('Refactor-P1: mergePastedChannels & mergeDiscoverItem are immutable, deduplicated, and curated', () => {
    const cid1 = '1'.repeat(40);
    const cid2 = '2'.repeat(40);
    const initial = {};
    const afterPaste = channelImport.mergePastedChannels(initial, [
      { cid: cid1, label: 'Sky Sports Premier League HD' },
      { cid: cid1, label: 'Sky Sports Premier League HD' },
      { cid: cid2, label: 'Sky Sports Premier League FHD' },
    ]);
    // Immutability
    assert.equal(Object.keys(initial).length, 0);
    const keys = Object.keys(afterPaste);
    assert.equal(keys.length, 1);
    const ch = afterPaste[keys[0]];
    assert.equal(ch.ids.length, 2);
    assert.equal(ch.ids[0].isPrimary, true);
    assert.equal(ch.ids[1].isPrimary, false);
    assert.ok(ch.tier && typeof ch.curationScore === 'number');

    // Discover HLS + dedup
    const hlsUrl = 'https://live.example.com/tpbs.m3u8';
    const d1 = channelImport.mergeDiscoverItem(afterPaste, {
      cid: '',
      streamUrl: hlsUrl,
      protocol: 'hls',
      name: 'Thai PBS HD',
      canonicalName: 'Thai PBS',
      category: 'thai',
      tier: 'A',
      curationScore: 75,
      logoUrl: 'https://img.example.com/tpbs.png',
      inLibrary: false,
    });
    assert.equal(d1.displayName, 'Thai PBS');
    const hlsKey = Object.keys(d1.channels).find(k => d1.channels[k].canonicalName === 'Thai PBS');
    assert.ok(hlsKey);
    assert.equal(d1.channels[hlsKey].ids.length, 1);
    assert.equal(d1.channels[hlsKey].logoUrl, 'https://img.example.com/tpbs.png');

    // Re-adding same HLS streamUrl does not duplicate ID
    const d2 = channelImport.mergeDiscoverItem(d1.channels, {
      cid: '',
      streamUrl: hlsUrl,
      protocol: 'hls',
      name: 'Thai PBS HD',
      canonicalName: 'Thai PBS',
      category: 'all',
      tier: 'A',
      curationScore: 75,
      inLibrary: true,
      channelKey: hlsKey,
    });
    assert.equal(d2.channels[hlsKey].ids.length, 1);
  });

  test('Refactor-P1: channelQuery filters, sorts, counts categories/KPIs, and detects visible HLS', () => {
    const channels = {
      sky: {
        canonicalName: 'Sky Sports Premier League',
        category: 'football',
        favorite: false,
        manualCategory: null,
        tier: 'S',
        curationScore: 95,
        ids: [{ cid: 'a'.repeat(40), protocol: 'acestream', originalName: 'Sky PL', qualityTags: ['HD'], sources: ['s1'], isPrimary: true, isPinned: false, lastProbe: { score: 90, rating: 'smooth', peers: 30 } }],
      },
      tpbs: {
        canonicalName: 'Thai PBS',
        category: 'thai',
        favorite: true,
        manualCategory: null,
        tier: 'B',
        curationScore: 55,
        ids: [{ cid: '', streamUrl: 'https://live.example.com/tpbs.m3u8', protocol: 'hls', originalName: 'Thai PBS', qualityTags: ['HD'], sources: ['s1'], isPrimary: true, isPinned: false, lastProbe: { score: 75, rating: 'smooth', peers: 0 } }],
      },
      deadch: {
        canonicalName: 'beIN SPORTS 1',
        category: 'bein',
        favorite: false,
        manualCategory: null,
        tier: 'A',
        curationScore: 80,
        ids: [{ cid: 'b'.repeat(40), protocol: 'acestream', originalName: 'beIN 1', qualityTags: ['HD'], sources: ['s1'], isPrimary: true, isPinned: false, lastProbe: { score: 10, rating: 'dead', peers: 1 } }],
      },
    };

    // Curated (S+A) excludes tier B unless in favorites
    const curatedAll = channelQuery.filterChannels(channels, {
      activeCategory: 'all',
      curationMode: 'curated',
      searchQuery: '',
      filterSmooth: false,
      filterHideDead: true,
    });
    assert.deepEqual(Object.keys(curatedAll), ['sky']);

    // Favorites includes tier B favorite even in curated mode
    const favs = channelQuery.filterChannels(channels, {
      activeCategory: 'favorites',
      curationMode: 'curated',
      searchQuery: '',
      filterSmooth: false,
      filterHideDead: false,
    });
    assert.deepEqual(Object.keys(favs), ['tpbs']);

    // Sort by name and peers
    const byName = channelQuery.sortChannelKeys(channels, 'name');
    assert.deepEqual(byName, ['deadch', 'sky', 'tpbs']);
    const byPeers = channelQuery.sortChannelKeys(channels, 'peers');
    assert.equal(byPeers[0], 'sky');

    // Category counts, smooth count, visible HLS detection
    const counts = channelQuery.computeCategoryCounts(channels, 'curated');
    assert.equal(counts.all, 2);
    assert.equal(counts.favorites, 1);
    assert.equal(counts.football, 1);
    assert.equal(counts.bein, 1);
    assert.equal(counts.thai, 0);
    assert.equal(channelQuery.countSmoothChannels(channels), 2);
    assert.equal(channelQuery.hasVisibleHlsStream(channels, ['sky', 'tpbs'], 1), false);
    assert.equal(channelQuery.hasVisibleHlsStream(channels, ['sky', 'tpbs'], 2), true);
  });

  test('Refactor-P2: buildEngineUrl, isAllowedEngineUrl, and crossPollinateLogos work cleanly', () => {
    assert.equal(buildEngineUrl('127.0.0.1', 6878), 'http://127.0.0.1:6878');
    assert.equal(buildEngineUrl('::1', 6878), 'http://[::1]:6878');
    assert.equal(buildEngineUrl('[::1]', 6878), 'http://[::1]:6878');
    assert.equal(isAllowedEngineUrl('http://127.0.0.1:6878/stat', '192.168.1.50'), true);
    assert.equal(isAllowedEngineUrl('http://192.168.1.50:6878/stat', '192.168.1.50'), true);
    assert.equal(isAllowedEngineUrl('http://192.168.1.99:6878/stat', '192.168.1.50'), false);
    assert.equal(isAllowedEngineUrl('http://169.254.169.254/latest', '169.254.169.254'), false);

    const logoChannels = {
      a: { canonicalName: 'Sky Sports F1 HD', logoUrl: 'https://img.example.com/skyf1.png', ids: [] },
      b: { canonicalName: 'Sky Sports F1 50fps Backup', ids: [] },
      c: { canonicalName: 'BBC News', ids: [] },
    };
    crossPollinateLogos(logoChannels);
    assert.equal(logoChannels.b.logoUrl, 'https://img.example.com/skyf1.png');
    assert.equal(logoChannels.c.logoUrl, undefined);
  });

  test('Refactor-P3: schedule timeFormat formats ICT +7 hours and relative date groups accurately', () => {
    assert.equal(timeFormat.formatTimeICT('2026-12-02T14:30:00.000Z'), '21:30');
    assert.equal(timeFormat.formatTimeICT('invalid-iso'), '--:--');

    const nowMs = new Date('2026-12-02T12:00:00+07:00').getTime();
    assert.equal(timeFormat.formatDateGroupICT('2026-12-02T21:00:00+07:00', nowMs), 'วันนี้ (ICT +7)');
    assert.equal(timeFormat.formatDateGroupICT('2026-12-03T01:00:00+07:00', nowMs), 'พรุ่งนี้ (ICT +7)');
    assert.equal(timeFormat.formatDateGroupICT('2026-12-01T23:00:00+07:00', nowMs), 'เมื่อวาน (ICT +7)');
    assert.equal(timeFormat.formatDateGroupICT('bad-date', nowMs), 'ไม่ระบุวัน');
    assert.equal(timeFormat.formatDateInputICT('2026-12-02T18:30:00.000Z'), '2026-12-03');
    assert.equal(timeFormat.formatDateInputICT('invalid'), '');
  });

  test('UI Upgrade: hiddenChannels validation, mergeExtracted blocklist skip, and reducer channel/event actions', () => {
    // 1. validateStorePayload accepts valid hiddenChannels and rejects invalid shapes
    assert.equal(
      validateStorePayload({
        settings: { engineHost: '127.0.0.1', enginePort: 6878 },
        sources: [],
        channels: {},
        schedule: [],
        hiddenChannels: { 'bbc-news': 'BBC News' },
      }).ok,
      true
    );
    assert.equal(
      validateStorePayload({
        settings: { engineHost: '127.0.0.1', enginePort: 6878 },
        sources: [],
        channels: {},
        schedule: [],
        hiddenChannels: ['bad-array'],
      }).ok,
      false
    );
    assert.equal(
      validateStorePayload({
        settings: { engineHost: '127.0.0.1', enginePort: 6878 },
        sources: [],
        channels: {},
        schedule: [],
        hiddenChannels: { 'bad-val': 123 },
      }).ok,
      false
    );

    // 2. mergeExtracted skips hidden channel keys
    const hiddenKey = generateChannelKey('BBC News');
    const merged = {};
    mergeExtracted(
      merged,
      [
        { cid: 'a'.repeat(40), name: 'BBC News', protocol: 'acestream', sourceId: 's1' },
        { cid: 'b'.repeat(40), name: 'Sky Sports F1', protocol: 'acestream', sourceId: 's1' },
      ],
      { [hiddenKey]: 'BBC News' }
    );
    assert.equal(Object.prototype.hasOwnProperty.call(merged, hiddenKey), false);
    assert.equal(Object.keys(merged).length, 1);

    // 3. storeReducer: SET_MANUAL_CATEGORY, HIDE_CHANNEL, UNHIDE_CHANNEL, SET_CHANNELS(unhidePresent), UPDATE_EVENT
    const baseChannel = {
      canonicalName: 'HBO',
      category: 'movies',
      favorite: false,
      manualCategory: null,
      ids: [{ cid: 'c'.repeat(40), originalName: 'HBO HD', qualityTags: ['HD'], sources: ['s1'], isPrimary: true, isPinned: false, lastProbe: null }],
    };
    let st = reducerMod.storeReducer(reducerMod.defaultState, {
      type: 'SET_CHANNELS',
      channels: { hbo: baseChannel },
    });
    st = reducerMod.storeReducer(st, {
      type: 'SET_MANUAL_CATEGORY',
      channelKey: 'hbo',
      category: 'thai',
    });
    assert.equal(st.store.channels.hbo.manualCategory, 'thai');
    // 'all' resets manualCategory back to null
    st = reducerMod.storeReducer(st, {
      type: 'SET_MANUAL_CATEGORY',
      channelKey: 'hbo',
      category: 'all',
    });
    assert.equal(st.store.channels.hbo.manualCategory, null);

    // HIDE_CHANNEL removes from channels & adds to hiddenChannels
    st = reducerMod.storeReducer(st, { type: 'HIDE_CHANNEL', channelKey: 'hbo' });
    assert.equal(Object.prototype.hasOwnProperty.call(st.store.channels, 'hbo'), false);
    assert.equal(st.store.hiddenChannels.hbo, 'HBO');

    // Explicit re-add with unhidePresent clears blocklist entry
    st = reducerMod.storeReducer(st, {
      type: 'SET_CHANNELS',
      channels: { hbo: baseChannel },
      unhidePresent: true,
    });
    assert.equal(Object.prototype.hasOwnProperty.call(st.store.hiddenChannels, 'hbo'), false);

    // Hide again and test UNHIDE_CHANNEL + UNHIDE_ALL_CHANNELS
    st = reducerMod.storeReducer(st, { type: 'HIDE_CHANNEL', channelKey: 'hbo' });
    st = reducerMod.storeReducer(st, { type: 'UNHIDE_CHANNEL', channelKey: 'hbo' });
    assert.equal(Object.keys(st.store.hiddenChannels).length, 0);

    // UPDATE_EVENT updates matching event in place
    st = reducerMod.storeReducer(st, {
      type: 'ADD_EVENT',
      event: {
        id: 'ev-edit-1',
        title: 'Team A vs Team B',
        competition: 'EPL',
        startTime: '2026-12-02T14:00:00.000Z',
        endTime: '2026-12-02T16:00:00.000Z',
        linkedChannels: [],
        source: 'manual',
      },
    });
    st = reducerMod.storeReducer(st, {
      type: 'UPDATE_EVENT',
      event: {
        id: 'ev-edit-1',
        title: 'Team A vs Team B (Updated)',
        competition: 'Premier League',
        league: 'EPL',
        startTime: '2026-12-02T14:00:00.000Z',
        endTime: '2026-12-02T16:00:00.000Z',
        linkedChannels: ['hbo'],
        source: 'manual',
        origin: 'manual',
      },
    });
    assert.equal(st.store.schedule[0].title, 'Team A vs Team B (Updated)');
    assert.deepEqual(st.store.schedule[0].linkedChannels, ['hbo']);
  });

  console.log(`\nUnit tests: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
