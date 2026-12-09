// ── AceDeck Unit Test Suite (Node 16 ESM Compatible) ──
// Verifies shared channel rules, server aggregator/linker/validation, AND frontend reducer/parser/m3u.
// Run: npm run test:unit

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { readdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { Readable } from 'node:stream';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import express from 'express';
import esbuild from 'esbuild';
import {
  normalizeChannelName,
  generateChannelKey,
  getSearchAliases,
  categorizeChannel,
  curateChannel,
  curateChannelMap,
  rankStreamIds,
  isValidStreamEntry,
  isEventTitledChannel,
  isUltraHdQualityTag,
  isHighFrameRateTag,
  isUltraHdStream,
} from '../shared/channel-rules.mjs';
import {
  parseM3UText,
  extractFromHTMLText,
  extractFromJSON,
  buildKeywordQueryUrl,
  fetchAllSources,
  fetchSafeExternal,
} from '../server/aggregator.mjs';
import { fetchAllSchedules, linkEventsToChannels, mergeSyncedSchedule } from '../server/schedule-fetcher.mjs';
import { calculateScore, createProber, probeStream, probeHLSUrl } from '../server/prober.mjs';
import { clearStoreCache, loadPresets } from '../server/store.mjs';
import { createDiscoverRouter } from '../server/routes/discover.mjs';
import { createSourcesRouter, evaluateBackgroundSyncDue } from '../server/routes/sources.mjs';
import { createScheduleRouter } from '../server/routes/schedule.mjs';
import { createEngineRouter } from '../server/routes/engine.mjs';
import {
  createHlsProxyRouter,
  sanitizeProxyContentType,
  isSelfProxyTarget,
  isBlockedEngineProxyTarget,
} from '../server/routes/hls-proxy.mjs';
import {
  mergeExtracted,
  crossPollinateLogos,
  pruneDeadStreams,
  reconcileAndMergeChannels,
  validateStorePayload,
  isValidHttpUrl,
  isAllowedEngineHost,
  isAllowedEngineOrigin,
  isSameOriginUrl,
  isValidExternalHttpUrl,
  migrateStoreIfNeeded,
  loadStore,
  saveStore,
  withStoreLock,
  CURRENT_STORE_VERSION,
  app,
} from '../server/index.mjs';
import {
  buildEngineUrl,
  isAllowedEngineUrl,
  resolveEngineCallbackUrl,
  isIpLiteral,
  isBlockedIpAddress,
  sanitizeSettings,
  sanitizeChannelsMap,
} from '../server/validation.mjs';
import { createFetchHelpers, assertSafeResolvedHost } from '../server/fetch-polyfill.mjs';
import {
  corsMiddleware,
  isAllowedOrigin,
  isAllowedHostHeader,
  originAndCsrfGuard,
  errorHandler,
} from '../server/middleware/security.mjs';
import {
  buildSelectorRegex,
  extractByLocalConfig,
  loadLocalSourcesConfig,
  fetchLocalConfiguredSources,
} from '../server/local-sources.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(__dirname, '..');

async function loadTsModule(relPath, { platform = 'neutral' } = {}) {
  const result = esbuild.buildSync({
    entryPoints: [join(PROJECT_ROOT, relPath)],
    bundle: true,
    format: 'esm',
    platform,
    mainFields: ['module', 'main'],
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

async function asyncTest(name, fn) {
  try {
    await fn();
    console.log(`  ✅ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ❌ ${name}\n     ${err.message}`);
    failed++;
  }
}

const testAsync = asyncTest;

async function withMockHttpServer(handler, fn) {
  const sockets = new Set();
  const server = createServer(handler);
  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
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
    assert.equal(migrated.storeVersion, CURRENT_STORE_VERSION);
    assert.equal(Object.prototype.hasOwnProperty.call(migrated.channels, ''), false);
    assert.equal(migrated.channels['ufc-old'].category, 'combat');
    assert.equal(migrated.channels['manual-pinned'].category, 'thai');
    assert.ok(migrated.sources.some(s => s.id === 'custom-1'));
    assert.equal(migrated.sources.some(s => s.id === 'preset-acestream-api-sport'), false);
    assert.ok(migrated.sources.some(s => s.id === 'preset-acestream-api-combat'));
    assert.ok(migrated.sources.some(s => s.id === 'preset-acestream-api-f1-uhd'));
    assert.ok(migrated.sources.some(s => s.id === 'preset-search-ace-f1-uhd'));
    assert.ok(migrated.sources.some(s => s.id === 'preset-community-pinovski-sports'));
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

  // ── Wave 1 — B2: Shared Engine Host Allowlist & SET_STORE Defensive Guards ──
  test('Wave1-B2: isAllowedEngineHost matches loopback/IPv6/RFC1918 and rejects external/metadata/non-RFC1918', () => {
    assert.equal(isAllowedEngineHost('localhost'), true);
    assert.equal(isAllowedEngineHost('127.0.0.1'), true);
    assert.equal(isAllowedEngineHost('::1'), true);
    assert.equal(isAllowedEngineHost('[::1]'), true);
    assert.equal(isAllowedEngineHost('10.0.0.5'), true);
    assert.equal(isAllowedEngineHost('172.16.0.1'), true);
    assert.equal(isAllowedEngineHost('172.31.255.254'), true);
    assert.equal(isAllowedEngineHost('192.168.1.50'), true);
    assert.equal(isAllowedEngineHost('172.15.0.1'), false);
    assert.equal(isAllowedEngineHost('172.32.0.1'), false);
    assert.equal(isAllowedEngineHost('169.254.169.254'), false);
    assert.equal(isAllowedEngineHost('8.8.8.8'), false);
    assert.equal(isAllowedEngineHost('evil.example.com'), false);
    assert.equal(isAllowedEngineHost('0127.0.0.1'), false);
    assert.equal(isAllowedEngineHost(''), false);
  });

  test('Wave1-B2: SET_STORE rejects array channels, forbidden keys, and malformed channel entries', () => {
    // Array channels must collapse to {}
    const sArr = reducerMod.storeReducer(reducerMod.defaultState, {
      type: 'SET_STORE',
      store: {
        settings: ['not-an-object'],
        sources: [],
        channels: [{ canonicalName: 'Bad', ids: [] }],
        schedule: [],
      },
    });
    assert.equal(Array.isArray(sArr.store.channels), false);
    assert.deepEqual(sArr.store.channels, {});
    assert.equal(sArr.store.settings.engineHost, '127.0.0.1');

    // Malformed channel entries & forbidden keys (__proto__/constructor/prototype) stripped safely
    const malicious = JSON.parse(
      '{"__proto__":{"polluted":true,"canonicalName":"X","ids":[]},"constructor":{"canonicalName":"Y","ids":[]},"nullCh":null,"good":{"canonicalName":"Sky F1","ids":[null,"bad",{"cid":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}]}}'
    );
    const maliciousHidden = JSON.parse('{"__proto__":"evil","constructor":"evil","ok":"BBC"}');
    const sSan = reducerMod.storeReducer(reducerMod.defaultState, {
      type: 'SET_STORE',
      store: {
        settings: { engineHost: '127.0.0.1', enginePort: 6878, probeDurationSec: 10, autoPromote: true },
        sources: [],
        channels: malicious,
        schedule: [],
        hiddenChannels: maliciousHidden,
      },
    });
    assert.equal(({}).polluted, undefined);
    assert.deepEqual(Object.keys(sSan.store.channels), ['good']);
    assert.equal(sSan.store.channels.good.ids.length, 1);
    assert.deepEqual(Object.keys(sSan.store.hiddenChannels), ['ok']);
  });

  // ── Wave 1 — H2: Prototype Mutation & Malformed Channel Hardening ──
  test('Wave1-H2: validateStorePayload rejects __proto__/constructor/prototype and malformed channel entries', () => {
    const base = {
      settings: { engineHost: '127.0.0.1', enginePort: 6878 },
      sources: [],
      schedule: [],
    };
    const protoChannels = JSON.parse('{"__proto__":{"canonicalName":"X","ids":[]}}');
    const ctorChannels = { constructor: { canonicalName: 'X', ids: [] } };
    const protoHidden = JSON.parse('{"__proto__":"x"}');
    assert.equal(validateStorePayload({ ...base, channels: protoChannels }).ok, false);
    assert.equal(validateStorePayload({ ...base, channels: ctorChannels }).ok, false);
    assert.equal(validateStorePayload({ ...base, channels: { prototype: { canonicalName: 'X', ids: [] } } }).ok, false);
    assert.equal(validateStorePayload({ ...base, channels: {}, hiddenChannels: protoHidden }).ok, false);
    assert.equal(validateStorePayload({ ...base, channels: { bad: null } }).ok, false);
    assert.equal(validateStorePayload({ ...base, channels: { bad: { canonicalName: 42, ids: [] } } }).ok, false);
    assert.equal(validateStorePayload({ ...base, channels: { bad: { canonicalName: 'OK', ids: 'bad' } } }).ok, false);
    assert.equal(validateStorePayload({ ...base, channels: { bad: { canonicalName: 'OK', ids: [null] } } }).ok, false);
    assert.equal(
      validateStorePayload({
        ...base,
        channels: { ok: { canonicalName: 'Sky F1', ids: [{ cid: 'a'.repeat(40) }] } },
      }).ok,
      true
    );
  });

  test('Wave1-H2: curateChannelMap & migrateStoreIfNeeded survive null/malformed channels and forbidden keys', () => {
    const raw = JSON.parse(
      '{"__proto__":{"canonicalName":"Sky F1","ids":[]},"nullCh":null,"badIds":{"canonicalName":"Sky Sports F1","ids":[null,"x",{"cid":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","tags":["Sports"]}]}}'
    );
    const curated = curateChannelMap(raw, { purgeJunk: false });
    assert.equal(({}).canonicalName, undefined);
    assert.deepEqual(Object.keys(curated.channels), ['badIds']);
    assert.equal(curated.channels.badIds.ids.length, 1);
    assert.equal(curated.channels.badIds.tier, 'S');

    const migrated = migrateStoreIfNeeded({
      storeVersion: 1,
      settings: { engineHost: '127.0.0.1', enginePort: 6878 },
      sources: [],
      channels: raw,
      schedule: [],
    }, null);
    assert.equal(({}).canonicalName, undefined);
    assert.deepEqual(Object.keys(migrated.channels), ['badIds']);
    assert.equal(migrated.channels.badIds.ids.length, 1);
  });

  // ── Wave 1 — B3: Store Load Transient I/O Protection, Windows Rename Retry & Write Mutex ──
  test('Wave1-B3: loadStore retries transient EBUSY and rethrows persistent I/O errors without wiping store', () => {
    // 1. Transient EBUSY twice then succeeds -> returns real store without corrupt backup
    let reads = 0;
    let backupCalls = 0;
    const validJson = JSON.stringify({
      storeVersion: CURRENT_STORE_VERSION,
      settings: { engineHost: '127.0.0.1', enginePort: 6878, probeDurationSec: 10, autoPromote: true },
      sources: [],
      channels: { keep: { canonicalName: 'Keep Me', ids: [] } },
      schedule: [],
      hiddenChannels: {},
    });
    const transientFs = {
      readFileSync() {
        reads++;
        if (reads <= 2) {
          const e = new Error('resource busy');
          e.code = 'EBUSY';
          throw e;
        }
        return validJson;
      },
      existsSync: () => true,
      mkdirSync: () => {},
      writeFileSync: () => {},
      renameSync: () => {},
      unlinkSync: () => {},
      copyFileSync() { backupCalls++; },
    };
    const loaded = loadStore('mock-store.json', { fsOps: transientFs, readRetryDelaysMs: [0, 0, 0] });
    assert.equal(reads, 3);
    assert.equal(backupCalls, 0);
    assert.equal(loaded.channels.keep.canonicalName, 'Keep Me');

    // 2. Persistent EMFILE -> MUST rethrow, never create corrupt backup or return empty defaults
    let emfileBackups = 0;
    const emfileFs = {
      ...transientFs,
      readFileSync() {
        const e = new Error('too many open files');
        e.code = 'EMFILE';
        throw e;
      },
      copyFileSync() { emfileBackups++; },
    };
    assert.throws(
      () => loadStore('mock-store.json', { fsOps: emfileFs, readRetryDelaysMs: [0, 0] }),
      err => err.code === 'EMFILE'
    );
    assert.equal(emfileBackups, 0);

    // 3. Genuine SyntaxError -> backs up as .corrupt.* and returns defaultStore
    let corruptBackups = 0;
    const corruptFs = {
      ...transientFs,
      readFileSync: () => '{broken json',
      copyFileSync() { corruptBackups++; },
    };
    const recovered = loadStore('mock-store.json', { fsOps: corruptFs, readRetryDelaysMs: [0] });
    assert.equal(corruptBackups, 1);
    assert.deepEqual(recovered.channels, {});
  });

  test('Wave1-B3: saveStore retries Windows EPERM/EBUSY on renameSync and cleans up tmp on permanent failure', () => {
    let renameAttempts = 0;
    let unlinked = [];
    const retryFs = {
      existsSync: () => true,
      mkdirSync: () => {},
      writeFileSync: () => {},
      renameSync() {
        renameAttempts++;
        if (renameAttempts <= 2) {
          const e = new Error('operation not permitted');
          e.code = renameAttempts === 1 ? 'EPERM' : 'EBUSY';
          throw e;
        }
      },
      unlinkSync(p) { unlinked.push(p); },
    };
    saveStore({ ok: true }, 'mock-store.json', { fsOps: retryFs, renameRetryDelaysMs: [0, 0, 0] });
    assert.equal(renameAttempts, 3);
    assert.equal(unlinked.length, 0);

    // Permanent failure unlinks temp file and rethrows
    const failFs = {
      ...retryFs,
      renameSync() {
        const e = new Error('still locked');
        e.code = 'EPERM';
        throw e;
      },
    };
    assert.throws(
      () => saveStore({ ok: true }, 'mock-store.json', { fsOps: failFs, renameRetryDelaysMs: [0, 0] }),
      err => err.code === 'EPERM'
    );
    assert.equal(unlinked.length, 1);
  });

  await asyncTest('Wave1-B3: withStoreLock serializes concurrent mutations and recovers after errors', async () => {
    const order = [];
    let counter = 0;
    const t1 = withStoreLock(async () => {
      order.push('t1-start');
      const v = counter;
      await new Promise(r => setTimeout(r, 25));
      counter = v + 1;
      order.push('t1-end');
      return counter;
    });
    const t2 = withStoreLock(async () => {
      order.push('t2-fail');
      throw new Error('boom');
    });
    const t3 = withStoreLock(async () => {
      order.push('t3-start');
      const v = counter;
      await new Promise(r => setTimeout(r, 5));
      counter = v + 1;
      order.push('t3-end');
      return counter;
    });

    const r1 = await t1;
    await assert.rejects(t2, /boom/);
    const r3 = await t3;

    assert.equal(r1, 1);
    assert.equal(r3, 2);
    assert.deepEqual(order, ['t1-start', 't1-end', 't2-fail', 't3-start', 't3-end']);
  });

  // ── Wave 2 — B1: External URL SSRF Bypasses & safeFetchExternal Redirect Validation ──
  test('Wave2-B1: isValidExternalHttpUrl blocks trailing dots, IPv6 metadata/link-local, Alibaba metadata, and 0.0.0.0/::', () => {
    // Blocked targets
    assert.equal(isValidExternalHttpUrl('http://metadata.google.internal./computeMetadata/v1/'), false);
    assert.equal(isValidExternalHttpUrl('http://metadata.goog./'), false);
    assert.equal(isValidExternalHttpUrl('http://[fd00:ec2::254]/latest/meta-data/'), false);
    assert.equal(isValidExternalHttpUrl('http://[fd00:0ec2:0:0:0:0:0:254]/latest/meta-data/'), false);
    assert.equal(isValidExternalHttpUrl('http://[fe80::1]/'), false);
    assert.equal(isValidExternalHttpUrl('http://[febf:ffff::1]/'), false);
    assert.equal(isValidExternalHttpUrl('http://[::a9fe:a9fe]/latest/meta-data/'), false);
    assert.equal(isValidExternalHttpUrl('http://[::ffff:169.254.169.254]/'), false);
    assert.equal(isValidExternalHttpUrl('http://[::ffff:100.100.100.200]/'), false);
    assert.equal(isValidExternalHttpUrl('http://[::ffff:0.0.0.0]/'), false);
    assert.equal(isValidExternalHttpUrl('http://100.100.100.200/latest/meta-data/'), false);
    assert.equal(isValidExternalHttpUrl('http://0.0.0.0/'), false);
    assert.equal(isValidExternalHttpUrl('http://0.1.2.3/'), false);
    assert.equal(isValidExternalHttpUrl('http://[::]/'), false);
    assert.equal(isValidExternalHttpUrl('http://[0:0:0:0:0:0:0:0]/'), false);
    // Allowed targets (public + loopback for local E2E mocks)
    assert.equal(isValidExternalHttpUrl('https://example.com/playlist.m3u'), true);
    assert.equal(isValidExternalHttpUrl('http://[2606:4700:4700::1111]/stream.m3u8'), true);
    assert.equal(isValidExternalHttpUrl('http://127.0.0.1:13070/playlist.m3u'), true);
    assert.equal(isValidExternalHttpUrl('http://[::1]:13070/playlist.m3u'), true);
  });

  await asyncTest('Wave2-B1: safeFetchExternal validates every redirect hop, strips cross-origin auth, and caps hops at 5', async () => {
    // 1. Redirect to cloud metadata must be blocked before hitting metadata host
    const calledUrls = [];
    const redirectToMeta = createFetchHelpers(async (url, opts) => {
      calledUrls.push({ url, redirect: opts.redirect, headers: opts.headers });
      if (url === 'https://evil.example/start') {
        return {
          status: 302,
          ok: false,
          headers: new Map([['location', 'http://169.254.169.254/latest/meta-data/']]),
          body: null,
        };
      }
      throw new Error('Should never fetch blocked metadata URL');
    });
    await assert.rejects(
      redirectToMeta.safeFetchExternal('https://evil.example/start'),
      err => err.code === 'ERR_BLOCKED_URL'
    );
    assert.equal(calledUrls.length, 1);
    assert.equal(calledUrls[0].redirect, 'manual');

    // 2. Redirect to IPv6 IMDSv2 blocked
    const redirectToV6Meta = createFetchHelpers(async () => ({
      status: 301,
      ok: false,
      headers: new Map([['location', 'http://[fd00:ec2::254]/latest/meta-data/']]),
      body: null,
    }));
    await assert.rejects(
      redirectToV6Meta.safeFetchExternal('https://evil.example/v6'),
      err => err.code === 'ERR_BLOCKED_URL'
    );

    // 3. Valid cross-origin redirect strips Authorization & Cookie headers
    const seenHeaders = [];
    const crossOriginRedirect = createFetchHelpers(async (url, opts) => {
      seenHeaders.push({ url, headers: opts.headers });
      if (url === 'https://a.example/go') {
        return {
          status: 302,
          ok: false,
          headers: new Map([['location', 'https://b.example/final']]),
          body: null,
        };
      }
      return {
        status: 200,
        ok: true,
        headers: new Map(),
        text: async () => 'ok',
      };
    });
    const finalRes = await crossOriginRedirect.safeFetchExternal('https://a.example/go', {
      headers: { Authorization: 'Bearer secret', Cookie: 'sid=1', 'User-Agent': 'AceDeck' },
    });
    assert.equal(await finalRes.text(), 'ok');
    assert.equal(seenHeaders[1].headers.Authorization, undefined);
    assert.equal(seenHeaders[1].headers.Cookie, undefined);
    assert.equal(seenHeaders[1].headers['User-Agent'], 'AceDeck');

    // 4. Up to 5 redirects succeed; 6th redirect throws ERR_TOO_MANY_REDIRECTS
    let reqCount5 = 0;
    const fiveHopOk = createFetchHelpers(async () => {
      reqCount5++;
      if (reqCount5 <= 5) {
        return {
          status: 302,
          ok: false,
          headers: new Map([['location', `https://ok.example/hop-${reqCount5}`]]),
          body: null,
        };
      }
      return { status: 200, ok: true, headers: new Map(), text: async () => 'done' };
    });
    const res5 = await fiveHopOk.safeFetchExternal('https://ok.example/hop-0');
    assert.equal(await res5.text(), 'done');
    assert.equal(reqCount5, 6); // 1 initial request + 5 followed redirects

    let reqCount6 = 0;
    const loopHelper = createFetchHelpers(async () => ({
      status: 302,
      ok: false,
      headers: new Map([['location', `https://loop.example/hop-${++reqCount6}`]]),
      body: null,
    }));
    await assert.rejects(
      loopHelper.safeFetchExternal('https://loop.example/hop-0'),
      err => err.code === 'ERR_TOO_MANY_REDIRECTS'
    );
    assert.equal(reqCount6, 6); // stopped after 5 redirects without following the 6th
  });

  // ── Wave 2 — H1: Strict Engine Origin & Exact Same-Origin Enforcement ──
  test('Wave2-H1: isAllowedEngineOrigin rejects path/query/hash/userinfo/wrong-port/LAN-pivot; isSameOriginUrl enforces exact origin', () => {
    assert.equal(isAllowedEngineOrigin('http://127.0.0.1:6878', '127.0.0.1', 6878), true);
    assert.equal(isAllowedEngineOrigin('http://127.0.0.1:6878/', '127.0.0.1', 6878), true);
    assert.equal(isAllowedEngineOrigin('http://localhost:6878', '127.0.0.1', 6878), true);
    assert.equal(isAllowedEngineOrigin('http://[::1]:6878', '127.0.0.1', 6878), true);
    assert.equal(isAllowedEngineOrigin('http://192.168.1.50:6878', '192.168.1.50', 6878), true);

    // Reject path, query, hash, userinfo, arbitrary port, and LAN->localhost pivot
    assert.equal(isAllowedEngineOrigin('http://127.0.0.1:9222', '127.0.0.1', 6878), false);
    assert.equal(isAllowedEngineOrigin('http://127.0.0.1:6878/stat', '127.0.0.1', 6878), false);
    assert.equal(isAllowedEngineOrigin('http://127.0.0.1:6878/..', '127.0.0.1', 6878), false);
    assert.equal(isAllowedEngineOrigin('http://127.0.0.1:6878//', '127.0.0.1', 6878), false);
    assert.equal(isAllowedEngineOrigin('http://127.0.0.1:6878?x=1', '127.0.0.1', 6878), false);
    assert.equal(isAllowedEngineOrigin('http://127.0.0.1:6878#', '127.0.0.1', 6878), false);
    assert.equal(isAllowedEngineOrigin('http://user:pass@127.0.0.1:6878', '127.0.0.1', 6878), false);
    assert.equal(isAllowedEngineOrigin('http://127.0.0.1:6878', '192.168.1.50', 6878), false);

    // Exact same-origin check for /api/engine/play stat_url/command_url
    assert.equal(isSameOriginUrl('http://192.168.1.50:6878/stat/abc', 'http://192.168.1.50:6878'), true);
    assert.equal(isSameOriginUrl('http://127.0.0.1:6878/stat/abc', 'http://192.168.1.50:6878'), false);
    assert.equal(isSameOriginUrl('http://127.0.0.1:9222/json', 'http://127.0.0.1:6878'), false);
    assert.equal(isSameOriginUrl('http://user@127.0.0.1:6878/stat/abc', 'http://127.0.0.1:6878'), false);
  });

  // ── Wave 2 — H3: fetchWithTimeout Keeps Timeout & Parent Abort Active Through Body Read ──
  await asyncTest('Wave2-H3: fetchWithTimeout aborts hanging body reads on timeout and parent AbortSignal', async () => {
    const slowBodyHelper = createFetchHelpers(async (_url, opts) => ({
      status: 200,
      ok: true,
      headers: new Map(),
      text: () =>
        new Promise((_resolve, reject) => {
          // Simulate an active open socket keeping the event loop alive while reading body
          const socketKeepAlive = setTimeout(() => {}, 5000);
          const onAbort = () => {
            clearTimeout(socketKeepAlive);
            const err = new Error('Body aborted');
            err.name = 'AbortError';
            reject(err);
          };
          if (opts.signal?.aborted) return onAbort();
          opts.signal?.addEventListener('abort', onAbort, { once: true });
        }),
    }));

    // 1. Timeout fires AFTER headers resolved, while awaiting res.text()
    const res1 = await slowBodyHelper.fetchWithTimeout('https://example.com/slow', {}, 40);
    await assert.rejects(res1.text(), err => err.name === 'AbortError');

    // 2. Parent AbortSignal fires AFTER headers resolved, while awaiting res.text()
    const parent = new AbortController();
    const res2 = await slowBodyHelper.fetchWithTimeout('https://example.com/slow', { signal: parent.signal }, 5000);
    setTimeout(() => parent.abort(), 30);
    await assert.rejects(res2.text(), err => err.name === 'AbortError');
  });

  // ── Wave 2 — H4: Bounded Body Reads & Stack-Safe extractFromJSON ──
  await asyncTest('Wave2-H4: readResponseTextWithLimit enforces byte cap on Content-Length & streaming bodies; extractFromJSON handles huge/deep inputs', async () => {
    const helpers = createFetchHelpers(async () => ({}));

    // 1. Oversized Content-Length rejected immediately
    const bigHeaderRes = {
      headers: new Map([['content-length', '999999']]),
      body: null,
      text: async () => 'x',
    };
    await assert.rejects(
      helpers.readResponseTextWithLimit(bigHeaderRes, 1024),
      err => err.code === 'ERR_BODY_TOO_LARGE'
    );

    // 2. Streaming body exceeding cap throws ERR_BODY_TOO_LARGE when truncate=false
    async function* makeStream(chunkCount, chunkSize) {
      for (let i = 0; i < chunkCount; i++) {
        yield Buffer.alloc(chunkSize, 'a');
      }
    }
    await assert.rejects(
      helpers.readResponseTextWithLimit({ headers: new Map(), body: makeStream(10, 200) }, 500),
      err => err.code === 'ERR_BODY_TOO_LARGE'
    );

    // 3. Streaming body cleanly caps when truncate=true (HLS/TS live probe mode)
    const truncated = await helpers.readResponseTextWithLimit(
      { headers: new Map(), body: makeStream(10, 200) },
      500,
      { truncate: true }
    );
    assert.equal(Buffer.byteLength(truncated, 'utf-8'), 500);

    // 4. extractFromJSON handles 100,000 items without spread stack overflow
    const cid = 'a'.repeat(40);
    const largeArr = Array.from({ length: 100_000 }, (_, i) => ({
      name: `Ch ${i}`,
      content_id: cid,
    }));
    const extractedLarge = extractFromJSON(largeArr);
    assert.equal(extractedLarge.length, 100_000);

    // 5. extractFromJSON handles 200-level deep nesting without RangeError
    let deep = { name: 'Too Deep', content_id: cid };
    for (let i = 0; i < 200; i++) {
      deep = { child: deep };
    }
    const extractedDeep = extractFromJSON(deep);
    assert.equal(extractedDeep.length, 0);
  });

  // ── Wave 2 — H7: Host Header DNS Rebinding Guard, Exact MIME Check & Safe Error Handler ──
  test('Wave2-H7: originAndCsrfGuard blocks DNS rebinding & MIME spoofing; errorHandler preserves 400/413 without leaking err.message', () => {
    assert.equal(isAllowedHostHeader('localhost:3069'), true);
    assert.equal(isAllowedHostHeader('127.0.0.1:3069'), true);
    assert.equal(isAllowedHostHeader('[::1]:3069'), true);
    assert.equal(isAllowedHostHeader('evil.example.com:3069'), false);
    assert.equal(isAllowedHostHeader('127.0.0.1.evil.com:3069'), false);
    assert.equal(isAllowedHostHeader('localhost:99999'), false);
    assert.equal(isAllowedHostHeader(undefined), false);

    function runGuard(req) {
      let nextCalled = false;
      let statusCode = 200;
      let body = null;
      const res = {
        status(code) { statusCode = code; return this; },
        json(payload) { body = payload; return this; },
      };
      originAndCsrfGuard(req, res, () => { nextCalled = true; });
      return { nextCalled, statusCode, body };
    }

    // DNS rebinding Host rejected with 403
    const rebind = runGuard({ method: 'GET', path: '/api/store', headers: { host: 'rebind.evil:3069' } });
    assert.equal(rebind.nextCalled, false);
    assert.equal(rebind.statusCode, 403);

    // MIME substring spoof (text/plain; x=application/json) rejected with 415
    const spoofMime = runGuard({
      method: 'POST',
      path: '/api/store',
      headers: {
        host: '127.0.0.1:3069',
        origin: 'http://localhost:5173',
        'content-type': 'text/plain; x=application/json',
        'content-length': '20',
      },
    });
    assert.equal(spoofMime.nextCalled, false);
    assert.equal(spoofMime.statusCode, 415);

    // Valid application/json; charset=utf-8 allowed
    const okPost = runGuard({
      method: 'POST',
      path: '/api/store',
      headers: {
        host: '127.0.0.1:3069',
        origin: 'http://localhost:5173',
        'content-type': 'application/json; charset=utf-8',
        'content-length': '20',
      },
    });
    assert.equal(okPost.nextCalled, true);

    // errorHandler: 400 JSON parse, 413 payload too large, 500 hides raw err.message
    function runErr(err) {
      let statusCode = 0;
      let body = null;
      const res = {
        headersSent: false,
        status(code) { statusCode = code; return this; },
        json(payload) { body = payload; return this; },
      };
      errorHandler(err, {}, res, () => {});
      return { statusCode, body };
    }

    const parseErr = Object.assign(new SyntaxError('Unexpected token } in C:\\secret'), {
      status: 400,
      type: 'entity.parse.failed',
    });
    const r400 = runErr(parseErr);
    assert.equal(r400.statusCode, 400);
    assert.equal(r400.body.error, 'Invalid JSON payload');
    assert.equal(r400.body.error.includes('C:\\secret'), false);

    const largeErr = Object.assign(new Error('request entity too large'), {
      status: 413,
      type: 'entity.too.large',
    });
    const r413 = runErr(largeErr);
    assert.equal(r413.statusCode, 413);
    assert.equal(r413.body.error, 'Request payload too large');

    const r500 = runErr(new Error('EACCES: permission denied C:\\Users\\secret\\store.json'));
    assert.equal(r500.statusCode, 500);
    assert.equal(r500.body.error, 'Internal server error');
    assert.equal(r500.body.error.includes('secret'), false);

    // headersSent delegates to next(err)
    let delegatedErr = null;
    const sentErr = new Error('late failure');
    errorHandler(sentErr, {}, { headersSent: true }, (e) => { delegatedErr = e; });
    assert.equal(delegatedErr, sentErr);

    // Leading-zero port rejected in Host header
    assert.equal(isAllowedHostHeader('localhost:00080'), false);
    assert.equal(isAllowedHostHeader('localhost:0'), false);
  });

  // ── Review Hardening: Brackets, Type Coercion, NAT64, Fragments, Pre-Aborted Signal & Full Express Pipeline ──
  test('Review-Hardening: bracket/coercion validation, SET_STORE settings fallback, NAT64 & # fragment blocking', () => {
    // Unbalanced or non-IPv6 brackets rejected in isAllowedEngineHost
    assert.equal(isAllowedEngineHost('[127.0.0.1]'), false);
    assert.equal(isAllowedEngineHost('[localhost]'), false);
    assert.equal(isAllowedEngineHost('[192.168.1.5]'), false);
    assert.equal(isAllowedEngineHost('[::1'), false);
    assert.equal(isAllowedEngineHost('::1]'), false);

    // Boolean/string coercion for enginePort / probeDurationSec & null schedule entries rejected
    const baseStore = {
      settings: { engineHost: '127.0.0.1', enginePort: 6878, probeDurationSec: 10 },
      sources: [],
      channels: {},
      schedule: [],
    };
    assert.equal(
      validateStorePayload({ ...baseStore, settings: { engineHost: '127.0.0.1', enginePort: true } }).ok,
      false
    );
    assert.equal(
      validateStorePayload({ ...baseStore, settings: { engineHost: '127.0.0.1', enginePort: [6878] } }).ok,
      false
    );
    assert.equal(
      validateStorePayload({ ...baseStore, settings: { engineHost: '127.0.0.1', enginePort: 6878, probeDurationSec: true } }).ok,
      false
    );
    assert.equal(validateStorePayload({ ...baseStore, schedule: [null] }).ok, false);

    // SET_STORE falls back invalid settings fields to safe defaults and filters non-object schedule/sources
    const sanitizedState = reducerMod.storeReducer(reducerMod.defaultState, {
      type: 'SET_STORE',
      store: {
        settings: { engineHost: 'evil.example.com', enginePort: true, probeDurationSec: 999, autoPromote: 'yes' },
        sources: [null, { id: 's1', name: 'Valid', type: 'm3u', url: 'https://example.com/a.m3u', enabled: true }],
        channels: {},
        schedule: [null, { id: 'e1', title: 'Match' }],
      },
    });
    assert.equal(sanitizedState.store.settings.engineHost, '127.0.0.1');
    assert.equal(sanitizedState.store.settings.enginePort, 6878);
    assert.equal(sanitizedState.store.settings.probeDurationSec, 10);
    assert.equal(sanitizedState.store.settings.autoPromote, true);
    assert.equal(sanitizedState.store.sources.length, 1);
    assert.equal(sanitizedState.store.schedule.length, 1);

    // RFC 8215 local-use NAT64 metadata bypass blocked
    assert.equal(isValidExternalHttpUrl('http://[64:ff9b:1::169.254.169.254]/latest/meta-data/'), false);

    // isSameOriginUrl rejects # fragments (would break ?method=stop)
    assert.equal(isSameOriginUrl('http://192.168.1.50:6878/cmd/1#frag', 'http://192.168.1.50:6878'), false);

    // linkEventsToChannels survives null entries in channels or events
    const linked = linkEventsToChannels([null, { id: 'e1', title: 'Test', league: 'EPL', origin: 'auto' }], {
      bad: null,
      good: { canonicalName: 'Sky Sports Premier League', category: 'football', tier: 'S', curationScore: 80, ids: [null, { cid: '1'.repeat(40), isPrimary: true }] },
    });
    assert.equal(linked.length, 1);
    assert.deepEqual(linked[0].linkedChannels, ['good']);
  });

  await asyncTest('Review-Hardening: fetchWithTimeout aborts before fetchImpl on pre-aborted signal; Express pipeline enforces 400/403/413/415', async () => {
    // 1. Pre-aborted parent signal must NOT invoke fetchImpl
    let invoked = false;
    const preAbortedHelper = createFetchHelpers(async () => {
      invoked = true;
      return { status: 200, ok: true, headers: new Map(), text: async () => 'ok' };
    });
    const aborted = new AbortController();
    aborted.abort();
    await assert.rejects(
      preAbortedHelper.fetchWithTimeout('https://example.com/', { signal: aborted.signal }, 5000),
      err => err.name === 'AbortError'
    );
    assert.equal(invoked, false);

    // 2. Full in-memory Express app middleware pipeline checks (no TCP socket required)
    function invokeApp(method, path, headers, bodyStr = '') {
      return new Promise((resolve) => {
        const buf = Buffer.from(bodyStr);
        const req = Readable.from(bodyStr ? [buf] : []);
        req.method = method;
        req.url = path;
        req.headers = {
          host: '127.0.0.1:3069',
          ...(bodyStr ? { 'content-length': String(buf.length) } : {}),
          ...headers,
        };
        req.connection = { remoteAddress: '127.0.0.1' };
        req.socket = req.connection;
        let statusCode = 200;
        const resHeaders = {};
        const chunks = [];
        const res = {
          headersSent: false,
          get statusCode() { return statusCode; },
          set statusCode(v) { statusCode = v; },
          setHeader(k, v) { resHeaders[k.toLowerCase()] = v; },
          getHeader(k) { return resHeaders[k.toLowerCase()]; },
          removeHeader(k) { delete resHeaders[k.toLowerCase()]; },
          writeHead(code, hdrs) { statusCode = code; if (hdrs) Object.assign(resHeaders, hdrs); },
          write(chunk) { chunks.push(Buffer.from(chunk)); },
          end(chunk) {
            if (chunk) chunks.push(Buffer.from(chunk));
            this.headersSent = true;
            resolve({ status: statusCode, headers: resHeaders, body: Buffer.concat(chunks).toString('utf-8') });
          },
          on() {}, once() {}, emit() {},
        };
        app(req, res, (err) => resolve({ status: 500, headers: resHeaders, body: String(err) }));
      });
    }

    const badJson = await invokeApp('POST', '/api/store', { 'content-type': 'application/json' }, '{malformed');
    assert.equal(badJson.status, 400);
    assert.deepEqual(JSON.parse(badJson.body), { error: 'Invalid JSON payload' });

    const tooLarge = await invokeApp('POST', '/api/store', { 'content-type': 'application/json' }, 'x'.repeat(11 * 1024 * 1024));
    assert.equal(tooLarge.status, 413);
    assert.deepEqual(JSON.parse(tooLarge.body), { error: 'Request payload too large' });

    const rebind = await invokeApp('GET', '/api/presets', { host: 'evil.rebind:3069' });
    assert.equal(rebind.status, 403);

    const mimeSpoof = await invokeApp(
      'POST',
      '/api/store',
      { origin: 'http://localhost:5173', 'content-type': 'text/plain; x=application/json' },
      '{}'
    );
    assert.equal(mimeSpoof.status, 415);

    const protoStore = await invokeApp(
      'POST',
      '/api/store',
      { 'content-type': 'application/json' },
      '{"settings":{"engineHost":"127.0.0.1","enginePort":6878},"sources":[],"channels":{"__proto__":{"canonicalName":"x","ids":[]}},"schedule":[]}'
    );
    assert.equal(protoStore.status, 400);
    assert.match(JSON.parse(protoStore.body).error, /reserved prototype key.*__proto__|Invalid channel/i);

    const badProbeOrigin = await invokeApp(
      'POST',
      '/api/probe',
      { 'content-type': 'application/json' },
      JSON.stringify({ cid: 'a'.repeat(40), engineUrl: 'http://127.0.0.1:6878/evil-path' })
    );
    assert.equal(badProbeOrigin.status, 400);

    // Wave5-M4: unknown /api/* route returns JSON 404
    const notFoundApi = await invokeApp('GET', '/api/non-existent-endpoint', {});
    assert.equal(notFoundApi.status, 404);
    assert.deepEqual(JSON.parse(notFoundApi.body), { error: 'API route not found' });
  });

  // ── Wave 3 Tests: H9a Manual Category Curation & H10 Parser Fixes ──
  test('Wave3-H9a: curateChannel & storeReducer preserve non-junk tier for manualCategory channels', () => {
    const baseCh = {
      canonicalName: 'My Custom Feed',
      category: 'international',
      manualCategory: 'sports',
      favorite: false,
      ids: [{ cid: 'a'.repeat(40), originalName: 'My Custom Feed', qualityTags: [], sources: ['s1'], isPrimary: true, isPinned: false, lastProbe: null }],
    };
    const curated = curateChannel(baseCh);
    assert.equal(curated.tier, 'B');
    assert.ok(curated.curationScore >= 24);

    // Verify SET_MANUAL_CATEGORY -> UPDATE_PROBE -> PROMOTE never demotes back to junk
    const initialState = {
      ...reducerMod.defaultState,
      store: {
        ...reducerMod.defaultStore,
        channels: {
          'my-custom-feed': {
            ...baseCh,
            manualCategory: null,
            ids: [
              ...baseCh.ids,
              { cid: 'b'.repeat(40), originalName: 'Backup Feed', qualityTags: [], sources: ['s1'], isPrimary: false, isPinned: false, lastProbe: null },
            ],
          },
        },
      },
    };
    const s1 = reducerMod.storeReducer(initialState, {
      type: 'SET_MANUAL_CATEGORY',
      channelKey: 'my-custom-feed',
      category: 'movies',
    });
    assert.equal(s1.store.channels['my-custom-feed'].tier, 'B');

    const s2 = reducerMod.storeReducer(s1, {
      type: 'UPDATE_PROBE',
      channelKey: 'my-custom-feed',
      cidIndex: 1,
      telemetry: { score: 85, rating: 'smooth', startupMs: 1200, avgSpeedKbps: 600, peakSpeedKbps: 800, peers: 12, rebufferCount: 0, finalStatus: 'dl', testedAt: new Date().toISOString() },
    });
    assert.equal(s2.store.channels['my-custom-feed'].tier, 'B');

    const s3 = reducerMod.storeReducer(s2, {
      type: 'PROMOTE',
      channelKey: 'my-custom-feed',
      cidIndex: 1,
    });
    assert.equal(s3.store.channels['my-custom-feed'].tier, 'B');
  });

  test('Wave3-H10: parseRawText keeps trailing label after acestream://; parseMatchlistText enforces ICT +07:00 & rejects rollover dates', () => {
    const cidA = 'a'.repeat(40);
    const cidB = 'b'.repeat(40);
    const rawItems = parser.parseRawText(
      `acestream://${cidA} Sky Sports F1 HD\n  ---  ${cidB}  ---  beIN SPORTS 1`
    );
    assert.equal(rawItems.length, 2);
    assert.equal(rawItems[0].label, 'Sky Sports F1 HD');
    assert.equal(rawItems[1].label, 'beIN SPORTS 1');

    // Rollover calendar dates (Feb 31, Apr 31, non-leap Feb 29) must be rejected
    const matchEvs = parser.parseMatchlistText(
      [
        '2026-02-31 21:00 Fake Rollover Match - EPL',
        '2026-04-31 20:00 Fake April Match - UCL',
        '2025-02-29 19:00 Non-Leap Match - NBA',
        '2024-02-29 21:30 Valid Leap Match - EPL',
        '20:15 Tonight Match - UFC',
      ].join('\n')
    );
    assert.equal(matchEvs.length, 2);
    assert.equal(matchEvs[0].title, 'Valid Leap Match');
    // 2024-02-29 21:30 ICT (+07:00) === 2024-02-29T14:30:00.000Z
    assert.equal(matchEvs[0].startTime, '2024-02-29T14:30:00.000Z');
    assert.equal(timeFormat.formatTimeICT(matchEvs[0].startTime), '21:30');
    assert.equal(matchEvs[1].title, 'Tonight Match');
    assert.equal(timeFormat.formatTimeICT(matchEvs[1].startTime), '20:15');
  });

  // ── Wave 4 Tests: H5 Store Cache & Concurrency Pool, H6 Prober Reliability, H11 Demo & Query ──
  await asyncTest('Wave4-H5: loadStore caches with isolated clones & mtime invalidation; fetchAllSources bounds global & per-host concurrency', async () => {
    // 1. Store cache isolation & mtime/size refresh
    const tmpStorePath = join(PROJECT_ROOT, 'data', `.tmp-cache-test-${Date.now()}.json`);
    clearStoreCache();
    try {
      const initial = {
        storeVersion: CURRENT_STORE_VERSION,
        settings: { engineHost: '127.0.0.1', enginePort: 6878, probeDurationSec: 10, autoPromote: true },
        sources: [],
        channels: {},
        schedule: [],
        hiddenChannels: {},
      };
      saveStore(initial, tmpStorePath);
      const first = loadStore(tmpStorePath);
      first.settings.enginePort = 9999; // mutate returned object
      const second = loadStore(tmpStorePath);
      assert.equal(second.settings.enginePort, 6878, 'cache must return isolated clone');

      // External file edit with different size must invalidate cache
      const updated = { ...initial, settings: { ...initial.settings, enginePort: 6879, probeDurationSec: 15 } };
      writeFileSync(tmpStorePath, JSON.stringify(updated, null, 2) + '\n', 'utf-8');
      const third = loadStore(tmpStorePath);
      assert.equal(third.settings.enginePort, 6879);

      // loadPresets returns cloned arrays
      const p1 = loadPresets();
      if (p1.length > 0) {
        const origName = p1[0].name;
        p1[0].name = 'MUTATED';
        const p2 = loadPresets();
        assert.equal(p2[0].name, origName);
      }
    } finally {
      try { unlinkSync(tmpStorePath); } catch {}
      clearStoreCache();
    }

    // 2. fetchAllSources concurrency pool (global <= 5, per-host <= 2)
    const mockSources = [
      { id: 'a1', enabled: true, url: 'https://alpha.example/1' },
      { id: 'a2', enabled: true, url: 'https://alpha.example/2' },
      { id: 'a3', enabled: true, url: 'https://alpha.example/3' },
      { id: 'a4', enabled: true, url: 'https://alpha.example/4' },
      { id: 'b1', enabled: true, url: 'https://beta.example/1' },
      { id: 'b2', enabled: true, url: 'https://beta.example/2' },
      { id: 'c1', enabled: true, url: 'https://gamma.example/1' },
      { id: 'd1', enabled: true, url: 'https://delta.example/1' },
      { id: 'e1', enabled: true, url: 'https://epsilon.example/1' },
      { id: 'off', enabled: false, url: 'https://disabled.example/1' },
    ];
    let activeTotal = 0;
    let peakTotal = 0;
    const activeByHost = new Map();
    const peakByHost = new Map();

    const poolRes = await fetchAllSources(mockSources, {
      maxConcurrent: 5,
      maxPerHost: 2,
      fetcher: async (src) => {
        const host = new URL(src.url).hostname;
        activeTotal++;
        peakTotal = Math.max(peakTotal, activeTotal);
        const hc = (activeByHost.get(host) || 0) + 1;
        activeByHost.set(host, hc);
        peakByHost.set(host, Math.max(peakByHost.get(host) || 0, hc));
        await new Promise(r => setTimeout(r, 25));
        activeTotal--;
        activeByHost.set(host, activeByHost.get(host) - 1);
        return { status: 'ok', items: [{ cid: '1'.repeat(40), name: src.id }] };
      },
    });
    assert.equal(poolRes.results.length, 9);
    assert.deepEqual(poolRes.results.map(r => r.sourceId), ['a1', 'a2', 'a3', 'a4', 'b1', 'b2', 'c1', 'd1', 'e1']);
    assert.ok(peakTotal <= 5, `global concurrency exceeded 5: ${peakTotal}`);
    assert.ok(peakTotal >= 3, `expected parallel execution, saw peakTotal=${peakTotal}`);
    assert.ok((peakByHost.get('alpha.example') || 0) <= 2, `per-host concurrency exceeded 2: ${peakByHost.get('alpha.example')}`);
  });

  await asyncTest('Wave4-H6: calculateScore gates rebuffer bonus on reachedDl; probeStream tears down command_url, early-exits on err, and honors AbortSignal', async () => {
    // 1. Dead stream with high peers but never reached 'dl' must stay 'dead' (< 30)
    const deadWithPeers = calculateScore(
      [{ status: 'prebuf', speed_down: 0, peers: 12 }, { status: 'err', speed_down: 0, peers: 10 }],
      null
    );
    assert.equal(deadWithPeers.rating, 'dead');
    assert.ok(deadWithPeers.score < 30, `expected score < 30, got ${deadWithPeers.score}`);

    // 2. Pre-aborted AbortSignal rejects with AbortError immediately
    const preAborted = new AbortController();
    preAborted.abort();
    await assert.rejects(
      () => probeStream('a'.repeat(40), 'http://127.0.0.1:6878', 5, 'content_id', preAborted.signal),
      err => err && err.name === 'AbortError'
    );
    await assert.rejects(
      () => probeHLSUrl('https://example.com/live.m3u8', preAborted.signal),
      err => err && err.name === 'AbortError'
    );

    // 3. In-memory mock engine verifying:
    //    (a) command_url teardown when stat_url is rejected/missing
    //    (b) ECONNREFUSED returns 'error' without invoking doomed fallbackByteProbe
    //    (c) early exit on terminal 'err' status
    //    (d) AbortSignal stops in-flight polling AND still executes command_url?method=stop
    const engineOrigin = 'http://127.0.0.1:16878';
    const stops = [];
    const seenUrls = [];
    let statPolls = 0;
    let mode = 'no_stat';

    const makeJsonRes = (obj, status = 200) => {
      const bodyStr = JSON.stringify(obj);
      return {
        status,
        ok: status >= 200 && status < 300,
        headers: new Map([['content-type', 'application/json']]),
        text: async () => bodyStr,
        json: async () => obj,
      };
    };

    const mockFetchImpl = async (url, init = {}) => {
      seenUrls.push(url);
      if (init.signal?.aborted) {
        const err = new Error('aborted');
        err.name = 'AbortError';
        throw err;
      }
      const u = new URL(url);
      if (mode === 'refused') {
        const err = new Error('connect ECONNREFUSED 127.0.0.1:16878');
        err.code = 'ECONNREFUSED';
        throw err;
      }
      if (u.pathname === '/ace/getstream') {
        if (!u.searchParams.has('format')) {
          // fallbackByteProbe hit!
          return { status: 404, ok: false, headers: new Map(), body: null, text: async () => '' };
        }
        if (mode === 'no_stat') {
          return makeJsonRes({
            stat_url: 'http://169.254.169.254/bad', // blocked cross-origin stat_url
            command_url: `${engineOrigin}/cmd/orphan`,
          });
        }
        if (mode === 'terminal_err') {
          return makeJsonRes({
            stat_url: `${engineOrigin}/stat/err`,
            command_url: `${engineOrigin}/cmd/err`,
          });
        }
        if (mode === 'slow_prebuf') {
          return makeJsonRes({
            stat_url: `${engineOrigin}/stat/prebuf`,
            command_url: `${engineOrigin}/cmd/prebuf`,
          });
        }
      }
      if (u.pathname === '/stat/err') {
        statPolls++;
        return makeJsonRes({ status: 'err', speed_down: 0, peers: 8 });
      }
      if (u.pathname === '/stat/prebuf') {
        statPolls++;
        return makeJsonRes({ status: 'prebuf', speed_down: 0, peers: 1 });
      }
      if (u.pathname.startsWith('/cmd/')) {
        stops.push(u.pathname + u.search);
        return makeJsonRes({});
      }
      return makeJsonRes({}, 404);
    };

    const mockHelpers = createFetchHelpers(mockFetchImpl);
    const mockProber = createProber({ fetch: mockFetchImpl, ...mockHelpers });

    // (a) Even when stat_url is rejected/missing, safe command_url must be stopped
    mode = 'no_stat';
    await mockProber.probeStream('c'.repeat(40), engineOrigin, 1, 'content_id');
    assert.ok(stops.some(s => s === '/cmd/orphan?method=stop'), `expected orphan teardown, got ${JSON.stringify(stops)}`);

    // (b) ECONNREFUSED returns 'error' directly without falling back to raw byte probe
    mode = 'refused';
    seenUrls.length = 0;
    const refusedRes = await mockProber.probeStream('e'.repeat(40), engineOrigin, 5, 'content_id');
    assert.equal(refusedRes.rating, 'dead');
    assert.equal(refusedRes.finalStatus, 'error');
    assert.equal(seenUrls.every(u => u.includes('format=json')), true, 'must not call fallbackByteProbe when engine unreachable');

    // (c) Terminal 'err' exits poll loop after 1 poll (not 8s) and tears down command_url
    mode = 'terminal_err';
    statPolls = 0;
    const tStart = Date.now();
    const errRes = await mockProber.probeStream('d'.repeat(40), engineOrigin, 8, 'content_id');
    const elapsed = Date.now() - tStart;
    assert.equal(statPolls, 1, `expected early exit after 1 poll, got ${statPolls}`);
    assert.equal(errRes.rating, 'dead');
    assert.ok(elapsed < 2000, `expected fast early exit, took ${elapsed}ms`);
    assert.ok(stops.some(s => s === '/cmd/err?method=stop'));

    // (d) In-flight AbortSignal interrupts poll delay, returns 'aborted', AND still tears down command_url
    mode = 'slow_prebuf';
    statPolls = 0;
    const abortCtrl = new AbortController();
    setTimeout(() => abortCtrl.abort(), 80);
    const tAbort = Date.now();
    await assert.rejects(
      () => mockProber.probeStream('f'.repeat(40), engineOrigin, 10, 'content_id', abortCtrl.signal),
      err => err && err.name === 'AbortError'
    );
    assert.ok(Date.now() - tAbort < 1500, 'abort must interrupt 1000ms poll sleep promptly');
    assert.ok(stops.some(s => s === '/cmd/prebuf?method=stop'), 'teardown must still fire after client abort');
  });

  test('Wave4-H11: generateDemoData populates tier/curationScore; channelQuery trims search & guards prototype keys', () => {
    const demo = reducerMod.storeReducer(reducerMod.defaultState, { type: 'LOAD_DEMO' });
    const demoChannels = Object.values(demo.store.channels);
    assert.ok(demoChannels.length > 0);
    for (const ch of demoChannels) {
      assert.ok(['S', 'A', 'B', 'junk'].includes(ch.tier), `missing tier on ${ch.canonicalName}`);
      assert.equal(typeof ch.curationScore, 'number', `missing curationScore on ${ch.canonicalName}`);
    }

    // Search trimming & prototype-safe category counting
    const filtered = channelQuery.filterChannels(demo.store.channels, {
      activeCategory: 'all',
      curationMode: 'all',
      searchQuery: '  sky sports f1  ',
      filterSmooth: false,
      filterHideDead: false,
    });
    assert.deepEqual(Object.keys(filtered), ['sky-sports-f1']);

    const counts = channelQuery.computeCategoryCounts(
      {
        weird: {
          canonicalName: 'Sky Sports 1',
          category: 'toString',
          manualCategory: 'constructor',
          favorite: false,
          ids: [],
        },
      },
      'all'
    );
    assert.equal(counts.all, 1);
    assert.equal(typeof counts.toString, 'function');
  });

  // ── Wave 5 Tests: M1 M3U IPv6/CRLF Hygiene & M3 Merge/HTML Extraction ──
  test('Wave5-M1 & M3: M3U brackets IPv6 & strips CRLF; mergeExtracted lowercases cid; HTML Phase 2/3 keeps closest name & infohash', () => {
    const sid = {
      cid: 'a'.repeat(40),
      originalName: 'Sky Sports',
      qualityTags: [],
      sources: ['s1'],
      isPrimary: true,
      isPinned: false,
      lastProbe: null,
    };
    assert.equal(
      m3u.buildStreamUrl(sid, { engineHost: '::1', enginePort: 6878 }),
      `http://[::1]:6878/ace/getstream?id=${'a'.repeat(40)}`
    );
    assert.equal(
      m3u.buildStreamUrl(sid, { engineHost: '[::1]', enginePort: 6878 }),
      `http://[::1]:6878/ace/getstream?id=${'a'.repeat(40)}`
    );

    const single = m3u.buildSingleChannelM3U('Sky\r\n#EXTINF:-1,Injected', sid, { engineHost: '127.0.0.1', enginePort: 6878 });
    const lines = single.trim().split('\n');
    assert.equal(lines.length, 4, 'CRLF in title must not inject extra M3U lines (EXTM3U + EXTINF + EXTVLCOPT + URL)');
    assert.equal(lines[1], '#EXTINF:-1,Sky #EXTINF:-1,Injected');

    // Invalid HLS URL with whitespace/CRLF rejected
    assert.equal(
      m3u.buildStreamUrl({ ...sid, cid: '', protocol: 'hls', streamUrl: 'https://cdn.test/live.m3u8\nhttp://evil' }, { engineHost: '127.0.0.1', enginePort: 6878 }),
      ''
    );

    // M3: mergeExtracted deduplicates mixed-case CIDs
    const chMap = {};
    const upperCid = 'AB'.repeat(20);
    mergeExtracted(chMap, [
      { cid: upperCid, name: 'beIN SPORTS 1 HD', protocol: 'acestream', sourceId: 's1' },
      { cid: upperCid.toLowerCase(), name: 'beIN SPORTS 1 FHD', protocol: 'acestream', sourceId: 's2' },
    ]);
    const beinKey = Object.keys(chMap)[0];
    assert.equal(chMap[beinKey].ids.length, 1);
    assert.equal(chMap[beinKey].ids[0].cid, upperCid.toLowerCase());
    assert.deepEqual(chMap[beinKey].ids[0].sources, ['s1', 's2']);

    // M3: HTML Phase 2 picks closest/last "name" and preserves infohash streamKind; Phase 3 preserves data-infohash
    const h1 = '1'.repeat(40);
    const h2 = '2'.repeat(40);
    const html = `
      <script>
        var items = [
          {"name":"Wrong Earlier Channel","other":1,"name":"Sky Sports Main Event","infohash":"${h1}"}
        ];
      </script>
      <div data-infohash="${h2}">TNT Sports 1</div>
    `;
    const extracted = extractFromHTMLText(html);
    const item1 = extracted.find(i => i.cid === h1);
    const item2 = extracted.find(i => i.cid === h2);
    assert.ok(item1);
    assert.equal(item1.name, 'Sky Sports Main Event');
    assert.equal(item1.streamKind, 'infohash');
    assert.ok(item2);
    assert.equal(item2.streamKind, 'infohash');
  });

  // ── Deep Review Tests: Store Cache v1 Safety, Route Coalescing/Cache/Abort, Schedule Fetcher Edge Cases ──
  await asyncTest('Review-Wave4-Routes: Discover cache/coalescing/fresh-store, sync single-flight, and /api/probe res.close abort', async () => {
    function invokeRouterApp(targetApp, method, path, bodyObj = {}, onCreatedRes = null) {
      return new Promise((resolve) => {
        const bodyStr = method === 'GET' ? '' : JSON.stringify(bodyObj);
        const buf = Buffer.from(bodyStr);
        const req = Readable.from(bodyStr ? [buf] : []);
        req.method = method;
        req.url = path;
        req.headers = {
          host: '127.0.0.1:3069',
          ...(bodyStr ? { 'content-type': 'application/json', 'content-length': String(buf.length) } : {}),
        };
        req.connection = { remoteAddress: '127.0.0.1' };
        req.socket = req.connection;
        const emitter = new EventEmitter();
        let statusCode = 200;
        const resHeaders = {};
        const chunks = [];
        const res = {
          headersSent: false,
          writableEnded: false,
          get statusCode() { return statusCode; },
          set statusCode(v) { statusCode = v; },
          setHeader(k, v) { resHeaders[k.toLowerCase()] = v; },
          getHeader(k) { return resHeaders[k.toLowerCase()]; },
          removeHeader(k) { delete resHeaders[k.toLowerCase()]; },
          writeHead(code, hdrs) { statusCode = code; if (hdrs) Object.assign(resHeaders, hdrs); },
          write(chunk) { chunks.push(Buffer.from(chunk)); },
          end(chunk) {
            if (chunk) chunks.push(Buffer.from(chunk));
            this.headersSent = true;
            this.writableEnded = true;
            emitter.emit('close');
            resolve({ status: statusCode, headers: resHeaders, body: Buffer.concat(chunks).toString('utf-8') });
          },
          on(ev, fn) { emitter.on(ev, fn); },
          once(ev, fn) { emitter.once(ev, fn); },
          removeListener(ev, fn) { emitter.removeListener(ev, fn); },
          emit(ev, ...args) { return emitter.emit(ev, ...args); },
        };
        if (onCreatedRes) onCreatedRes(res, resolve);
        targetApp(req, res, (err) => resolve({ status: 500, headers: resHeaders, body: String(err) }));
      });
    }

    // 1. Store cache must NOT skip v1 migration when saveStore writes unmigrated v1 payload
    const tmpV1Path = join(PROJECT_ROOT, 'data', `.tmp-v1-cache-${Date.now()}.json`);
    clearStoreCache();
    try {
      saveStore(
        {
          storeVersion: 1,
          settings: { engineHost: '127.0.0.1', enginePort: 6878, probeDurationSec: 10, autoPromote: true },
          sources: [],
          channels: {
            '': {
              canonicalName: '',
              category: 'international',
              ids: [{ cid: 'a'.repeat(40), originalName: 'Sky Sports F1 HD', sources: ['s1'], isPrimary: true }],
            },
          },
          schedule: [],
        },
        tmpV1Path
      );
      const loaded = loadStore(tmpV1Path);
      assert.equal(loaded.storeVersion, CURRENT_STORE_VERSION);
      assert.equal(Object.prototype.hasOwnProperty.call(loaded.channels, ''), false);
      assert.ok(Object.keys(loaded.channels).length === 1);
    } finally {
      try { unlinkSync(tmpV1Path); } catch {}
      try {
        const dataDir = join(PROJECT_ROOT, 'data');
        for (const f of readdirSync(dataDir)) {
          if (f.startsWith('.tmp-v1-cache-')) unlinkSync(join(dataDir, f));
        }
      } catch {}
      clearStoreCache();
    }

    // 2. Discover cache: in-flight coalescing, fresh inLibrary after store mutation, no caching of ok:false, maxEntries eviction
    let fakeNow = 1000;
    let searchCalls = 0;
    let searchShouldFail = false;
    const cidUfc = 'a'.repeat(40);
    const liveStore = { channels: {} };
    const discoverApp = express();
    discoverApp.use(express.json());
    discoverApp.use(
      createDiscoverRouter({
        now: () => fakeNow,
        cacheTtlMs: 30_000,
        cacheMaxEntries: 2,
        loadStore: () => liveStore,
        searchAceStreamPublic: async (q) => {
          searchCalls++;
          await new Promise(r => setTimeout(r, 20));
          if (searchShouldFail) return { ok: false, items: [], error: 'Upstream 503' };
          return {
            ok: true,
            items: [{ cid: cidUfc, name: `${q} Live UFC`, tags: ['Sports'], availability: 0.9 }],
          };
        },
      })
    );

    // Concurrent calls coalesce into 1 upstream search, AND adding channel to store while in-flight reflects fresh inLibrary:true
    const pA = invokeRouterApp(discoverApp, 'POST', '/api/discover', { query: 'UFC' });
    const pB = invokeRouterApp(discoverApp, 'POST', '/api/discover', { query: 'ufc' });
    setTimeout(() => {
      liveStore.channels['ufc-live'] = {
        canonicalName: 'UFC Live',
        category: 'combat',
        tier: 'S',
        curationScore: 80,
        ids: [{ cid: cidUfc, originalName: 'UFC Live', isPrimary: true }],
      };
    }, 5);
    const [dA, dB] = await Promise.all([pA, pB]);
    assert.equal(searchCalls, 1, 'concurrent identical discover queries must coalesce');
    assert.equal(JSON.parse(dA.body).results[0].inLibrary, true, 'store must be read after remote fetch for fresh inLibrary');
    assert.equal(JSON.parse(dB.body).results[0].inLibrary, true);

    // Cached hit within TTL
    const dCached = await invokeRouterApp(discoverApp, 'POST', '/api/discover', { query: 'UFC' });
    assert.equal(searchCalls, 1, 'second call within TTL must hit cache');
    assert.equal(dCached.status, 200);

    // Failed upstream response must NOT be cached
    searchShouldFail = true;
    const dFail1 = await invokeRouterApp(discoverApp, 'POST', '/api/discover', { query: 'F1' });
    assert.equal(JSON.parse(dFail1.body).liveError, 'Upstream 503');
    searchShouldFail = false;
    const dFail2 = await invokeRouterApp(discoverApp, 'POST', '/api/discover', { query: 'F1' });
    assert.equal(JSON.parse(dFail2.body).liveError, null, 'failed discover response must not be cached');

    // Eviction when exceeding cacheMaxEntries=2 (cached: ufc, f1 -> add nba evicts ufc)
    await invokeRouterApp(discoverApp, 'POST', '/api/discover', { query: 'NBA' });
    const callsBeforeEvicted = searchCalls;
    await invokeRouterApp(discoverApp, 'POST', '/api/discover', { query: 'UFC' });
    assert.equal(searchCalls, callsBeforeEvicted + 1, 'oldest cache entry must be evicted at capacity');

    // 3. Single-flight coalescing for POST /api/sources/sync-all and POST /api/schedule/sync
    let srcFetchCalls = 0;
    const memStore = {
      settings: { engineHost: '127.0.0.1', enginePort: 6878, probeDurationSec: 5 },
      sources: [{ id: 's1', name: 'S1', type: 'm3u', url: 'https://example.com/a.m3u', enabled: true }],
      channels: {},
      schedule: [{ id: 'manual-1', title: 'Manual Match', startTime: '2026-05-01T12:00:00Z', origin: 'manual', linkedChannels: [] }],
      hiddenChannels: {},
    };
    const syncApp = express();
    syncApp.use(express.json());
    syncApp.use(
      createSourcesRouter({
        loadStore: () => memStore,
        saveStore: (s) => Object.assign(memStore, s),
        withStoreLock: async (fn) => fn(),
        fetchAllSources: async () => {
          srcFetchCalls++;
          await new Promise(r => setTimeout(r, 25));
          return {
            results: [{ sourceId: 's1', status: 'ok', extractedCount: 1 }],
            extracted: [{ cid: cidUfc, name: 'Sky Sports F1 HD', protocol: 'acestream', sourceId: 's1' }],
          };
        },
      })
    );
    let schedFetchCalls = 0;
    let passedLinkOpt = null;
    syncApp.use(
      createScheduleRouter({
        loadStore: () => memStore,
        saveStore: (s) => Object.assign(memStore, s),
        withStoreLock: async (fn) => fn(),
        fetchAllSchedules: async (_ch, opts) => {
          schedFetchCalls++;
          passedLinkOpt = opts?.linkChannels;
          await new Promise(r => setTimeout(r, 25));
          return {
            events: [{ id: 'auto-f1-1', title: 'GP Race', league: 'F1', startTime: '2026-05-01T14:00:00Z', origin: 'auto', linkedChannels: [] }],
            feedResults: [{ league: 'F1', status: 'ok', count: 1 }],
          };
        },
      })
    );

    const [sr1, sr2] = await Promise.all([
      invokeRouterApp(syncApp, 'POST', '/api/sources/sync-all'),
      invokeRouterApp(syncApp, 'POST', '/api/sources/sync-all'),
    ]);
    assert.equal(srcFetchCalls, 1, 'concurrent sync-all calls must coalesce');
    assert.equal(sr1.status, 200);
    assert.equal(sr2.status, 200);
    await invokeRouterApp(syncApp, 'POST', '/api/sources/sync-all');
    assert.equal(srcFetchCalls, 2, 'subsequent sync-all after completion must run fresh');

    const [sc1, sc2] = await Promise.all([
      invokeRouterApp(syncApp, 'POST', '/api/schedule/sync'),
      invokeRouterApp(syncApp, 'POST', '/api/schedule/sync'),
    ]);
    assert.equal(schedFetchCalls, 1, 'concurrent schedule/sync calls must coalesce');
    assert.equal(passedLinkOpt, false, 'schedule route must pass linkChannels: false to avoid double pass');
    const scBody = JSON.parse(sc1.body);
    assert.equal(scBody.events.length, 2, 'manual and auto events must both be present');
    assert.equal(sc2.status, 200);

    // 4. POST /api/probe wires res.on('close') to AbortSignal on both Ace Stream and HLS paths
    let aceSignalAborted = false;
    let hlsSignalAborted = false;
    const engApp = express();
    engApp.use(express.json());
    engApp.use(
      createEngineRouter({
        loadStore: () => memStore,
        probeStream: async (_cid, _url, _dur, _kind, signal) => {
          await new Promise(r => {
            signal.addEventListener('abort', () => {
              aceSignalAborted = true;
              r();
            }, { once: true });
          });
          return { rating: 'dead', finalStatus: 'aborted' };
        },
        probeHLSUrl: async (_url, signal) => {
          await new Promise(r => {
            signal.addEventListener('abort', () => {
              hlsSignalAborted = true;
              r();
            }, { once: true });
          });
          return { rating: 'dead', finalStatus: 'aborted' };
        },
      })
    );

    await invokeRouterApp(engApp, 'POST', '/api/probe', { cid: cidUfc }, (res, resolve) => {
      setTimeout(() => {
        res.emit('close');
        setTimeout(() => resolve({ status: 0, headers: {}, body: '' }), 15);
      }, 10);
    });
    assert.equal(aceSignalAborted, true, 'res close must abort probeStream signal');

    await invokeRouterApp(engApp, 'POST', '/api/probe', { streamUrl: 'https://cdn.example/live.m3u8' }, (res, resolve) => {
      setTimeout(() => {
        res.emit('close');
        setTimeout(() => resolve({ status: 0, headers: {}, body: '' }), 15);
      }, 10);
    });
    assert.equal(hlsSignalAborted, true, 'res close must abort probeHLSUrl signal');
  });

  await asyncTest('Review-Wave5-ScheduleFetcher: null/empty/0 scores, upcoming clockText suppression, Jolpi Z-suffix & per-URL lastErr reset', async () => {
    const tomorrow = new Date(Date.now() + 24 * 3600 * 1000);
    const raceDate = tomorrow.toISOString().slice(0, 10);
    const soonIso = new Date(Date.now() + 3600 * 1000).toISOString();

    const makeJsonRes = (obj, status = 200) => ({
      status,
      ok: status >= 200 && status < 300,
      headers: new Map([['content-type', 'application/json']]),
      text: async () => JSON.stringify(obj),
    });

    const mockSafeFetch = async (url) => {
      // EPL: 2 events — one live with null/"" score (must omit scoreText), one live with 0 - 2 (must keep scoreText)
      if (url.includes('/soccer/eng.1/scoreboard')) {
        return makeJsonRes({
          events: [
            {
              id: 'epl-null-score',
              date: soonIso,
              competitions: [{
                date: soonIso,
                competitors: [
                  { homeAway: 'home', score: '', team: { shortDisplayName: 'Arsenal', abbreviation: 'ARS' } },
                  { homeAway: 'away', score: null, team: { shortDisplayName: 'Chelsea', abbreviation: 'CHE' } },
                ],
                status: { type: { state: 'in', shortDetail: "12'" } },
              }],
            },
            {
              id: 'epl-zero-score',
              date: soonIso,
              competitions: [{
                date: soonIso,
                competitors: [
                  { homeAway: 'home', score: '0', team: { shortDisplayName: 'Liverpool', abbreviation: 'LIV' } },
                  { homeAway: 'away', score: '2', team: { shortDisplayName: 'Man City', abbreviation: 'MCI' } },
                ],
                status: { type: { state: 'in', shortDetail: "60'" } },
              }],
            },
          ],
        });
      }
      // Golf: upcoming event with shortDetail must NOT leak clockText
      if (url.includes('/golf/pga/scoreboard')) {
        return makeJsonRes({
          events: [{
            id: 'golf-1',
            shortName: 'The Masters',
            date: soonIso,
            status: { type: { state: 'pre', shortDetail: 'Thu 8:00 AM' } },
            competitions: [{ date: soonIso, status: { type: { state: 'pre', shortDetail: 'Thu 8:00 AM' } } }],
          }],
        });
      }
      // NBA: URL 1 (?dates=...) throws TimeoutError, URL 2 returns HTTP 503 -> must report HTTP 503 (not stale Timeout)
      if (url.includes('/basketball/nba/scoreboard')) {
        if (url.includes('?dates=')) {
          const err = new Error('timed out');
          err.name = 'AbortError';
          throw err;
        }
        return makeJsonRes({}, 503);
      }
      // F1 ESPN empty -> triggers Jolpi fallback with bare time missing 'Z'
      if (url.includes('/racing/f1/scoreboard')) {
        return makeJsonRes({ events: [] });
      }
      if (url.includes('jolpi') || url.includes('ergast')) {
        return makeJsonRes({
          MRData: {
            RaceTable: {
              Races: [{
                round: '12',
                raceName: 'Monza GP',
                date: raceDate,
                time: '14:00:00', // missing Z!
              }],
            },
          },
        });
      }
      return makeJsonRes({ events: [] });
    };

    const { events, feedResults } = await fetchAllSchedules({}, {
      linkChannels: false,
      safeFetchExternal: mockSafeFetch,
      releaseResponse: () => {},
      readResponseJsonWithLimit: async (r) => JSON.parse(await r.text()),
    });

    const nullScoreEv = events.find(e => e.id === 'auto-epl-epl-null-score');
    assert.ok(nullScoreEv);
    assert.equal(nullScoreEv.scoreText, undefined, 'null/empty score must not produce scoreText');

    const zeroScoreEv = events.find(e => e.id === 'auto-epl-epl-zero-score');
    assert.ok(zeroScoreEv);
    assert.equal(zeroScoreEv.scoreText, 'LIV 0 - 2 MCI', 'numeric 0 score must be preserved');

    const golfEv = events.find(e => e.id === 'auto-golf-golf-1');
    assert.ok(golfEv);
    assert.equal(golfEv.clockText, undefined, 'upcoming golf event must suppress shortDetail clockText');

    const f1Ev = events.find(e => e.id === 'auto-f1-r12-race');
    assert.ok(f1Ev, 'Jolpi F1 fallback must run inside F1 task');
    assert.equal(f1Ev.startTime, `${raceDate}T14:00:00.000Z`, 'Jolpi time without Z must be normalized as UTC');

    const nbaFeed = feedResults.find(f => f.league === 'NBA');
    assert.ok(nbaFeed);
    assert.equal(nbaFeed.status, 'error');
    assert.equal(nbaFeed.error, 'HTTP 503', 'second URL 503 must not be masked by first URL timeout');
  });

  // ── Source Discovery, Deep Pooling, Strict HD Probing, Auto-Prune & VLC Cache Tests ──
  test('Deep Normalization & Alias Pooling: strips distributor spam, extracts regions, unifies equivalents', () => {
    const n1 = normalizeChannelName('⚽ DAZN LaLiga · 720p ** · Enlace 3');
    assert.equal(n1.canonical, 'DAZN LaLiga');
    assert.deepEqual(n1.tags, ['720P']);

    const n2 = normalizeChannelName('BeIN Sports 1 [BE] --> New Loop');
    assert.equal(n2.canonical, 'beIN SPORTS 1');
    assert.deepEqual(n2.regions, ['BE']);

    const n3 = normalizeChannelName('DAZN F1  dc14 - E');
    assert.equal(n3.canonical, 'DAZN F1');

    const n4 = normalizeChannelName('DAZN F1 Shickat | shickat.online (VPN) | https://ipfs.io/ipns/abc');
    assert.equal(n4.canonical, 'DAZN F1');

    const n5 = normalizeChannelName('BT Sport 1 [UK] --> New Loop');
    assert.equal(n5.canonical, 'TNT Sports 1');
    assert.deepEqual(n5.regions, ['UK']);

    const n6 = normalizeChannelName('Sky Sport F1 (Italy)');
    const n7 = normalizeChannelName('Sky Sports F1 HD [UK]');
    assert.equal(n6.canonical, 'Sky Sports F1');
    assert.equal(n7.canonical, 'Sky Sports F1');
    assert.deepEqual(n6.regions, ['IT']);
    assert.deepEqual(n7.regions, ['UK']);

    const n8 = normalizeChannelName('M+ LaLiga · 1080p ** · Enlace 1');
    assert.equal(n8.canonical, 'Movistar LaLiga');
    assert.deepEqual(n8.tags, ['1080P']);

    const n9 = normalizeChannelName('like Gecko) Chrome/156.0.0.0 Safari/537.36" group-title="Sports",DAZN 1 Germany');
    assert.equal(n9.canonical, 'DAZN 1');
    assert.deepEqual(n9.regions, ['DE']);

    // Protected brands must NOT lose their official region word
    assert.equal(normalizeChannelName('Al Jazeera English').canonical, 'Al Jazeera English');
    assert.equal(normalizeChannelName('USA Network HD').canonical, 'USA Network');

    // Aliases for backup finder
    const aliases = getSearchAliases('TNT Sports 1');
    assert.ok(aliases.includes('BT Sport 1'));
  });

  test('HTML Extractor: extracts real channel names from search-ace.stream & acestreamid.com markup', () => {
    const cid1 = 'eab7aeef0218ce8b0752e596e4792b69eda4df5e';
    const cid2 = '016d48fb89bb9505ab3f883db1bfb3a7c0a3eccc';
    const searchAceHtml = `
      <tr title="Sky Sports Main Event [UK]">
        <td class="stream-name px-3 py-4 border-b border-gray-500">Sky Sports Main Event [UK]</td>
        <td class="content-id-cell px-3 py-4 border-b border-gray-500">
          <div class="content-actions">
            <a title="Play channel" href="acestream://${cid1}" target="_blank" class="action_icon"><i></i></a>
          </div>
        </td>
      </tr>`;
    const items1 = extractFromHTMLText(searchAceHtml);
    assert.equal(items1.length, 1);
    assert.equal(items1[0].name, 'Sky Sports Main Event [UK]');

    const aceIdHtml = `
      <li class="collection-item acestreamidID">
        <div class="row">
          <div class="col m3 s12 col_title">
            <a class="font-small grey-text truncate content" title="Sport TV 1" href="/channel/sport-tv-1">
              Sport TV 1
            </a>
          </div>
          <div class="col m7 s12 col_id">
            <div class="content wrap">
              <a href="acestream://${cid2}"><i class="fa"></i></a>
            </div>
          </div>
        </div>
      </li>`;
    const items2 = extractFromHTMLText(aceIdHtml);
    assert.equal(items2.length, 1);
    assert.equal(items2[0].name, 'Sport TV 1');
  });

  test('rankStreamIds: pinned first, smooth > untested > unstable > dead, EN/UK/TH tie-breaker', () => {
    const ranked = rankStreamIds([
      { cid: '1'.repeat(40), originalName: 'Sky F1 [TR]', regionTags: ['TR'], qualityTags: ['HD'], sources: ['s1'], isPrimary: true, isPinned: false, lastProbe: { score: 85, rating: 'smooth' } },
      { cid: '2'.repeat(40), originalName: 'Sky F1 [UK]', regionTags: ['UK'], qualityTags: ['FHD'], sources: ['s1'], isPrimary: false, isPinned: false, lastProbe: { score: 82, rating: 'smooth' } },
      { cid: '3'.repeat(40), originalName: 'Sky F1 Dead', regionTags: ['UK'], qualityTags: [], sources: ['s1'], isPrimary: false, isPinned: false, lastProbe: { score: 0, rating: 'dead' } },
    ]);
    // 82 + 8 (UK bonus) = 90 > 85 (TR)
    assert.equal(ranked[0].cid, '2'.repeat(40));
    assert.equal(ranked[0].isPrimary, true);
    assert.equal(ranked[1].cid, '1'.repeat(40));
    assert.equal(ranked[2].cid, '3'.repeat(40));

    // Untested ACE 1080P must rank above untested flaky HLS US 576P
    const hybridRanked = rankStreamIds([
      { cid: '', streamUrl: 'https://example.com/bein.m3u8', protocol: 'hls', originalName: 'beIN Sports USA (576p)', regionTags: ['US'], qualityTags: ['576P'], sources: ['iptv'], isPrimary: true, isPinned: false, lastProbe: null },
      { cid: '4'.repeat(40), protocol: 'acestream', originalName: 'beIN SPORTS 1080p', regionTags: [], qualityTags: ['1080P'], sources: ['ace'], isPrimary: false, isPinned: false, lastProbe: null },
    ]);
    assert.equal(hybridRanked[0].cid, '4'.repeat(40));
    assert.equal(hybridRanked[0].isPrimary, true);
  });

  test('Strict HD Prober Guardrails: 150 KB/s or repeated rebuffers cannot score smooth', () => {
    const slowStream = calculateScore(
      [
        { status: 'dl', speed_down: 150, peers: 3 },
        { status: 'dl', speed_down: 160, peers: 3 },
        { status: 'dl', speed_down: 140, peers: 3 },
      ],
      1800
    );
    assert.notEqual(slowStream.rating, 'smooth');

    const hdStream = calculateScore(
      [
        { status: 'dl', speed_down: 750, peers: 30 },
        { status: 'dl', speed_down: 820, peers: 32 },
        { status: 'dl', speed_down: 780, peers: 35 },
      ],
      1500
    );
    assert.equal(hdStream.rating, 'smooth');
    assert.ok(hdStream.score >= 85);
  });

  test('pruneDeadStreams & reconcileAndMergeChannels: prunes missing dead streams safely & merges fragments', () => {
    const channels = {
      'sky-sport-f1': {
        canonicalName: 'Sky Sport F1',
        category: 'f1',
        favorite: false,
        manualCategory: null,
        ids: [{ cid: 'a'.repeat(40), originalName: 'Sky Sport F1 [DE]', qualityTags: [], sources: ['s1'], isPrimary: true, isPinned: false, failCount: 2, lastProbe: { score: 0, rating: 'dead' } }],
      },
      'sky-sports-f1': {
        canonicalName: 'Sky Sports F1',
        category: 'f1',
        favorite: true,
        manualCategory: null,
        ids: [{ cid: 'b'.repeat(40), originalName: 'Sky Sports F1 [UK]', qualityTags: ['FHD'], sources: ['s1'], isPrimary: true, isPinned: false, failCount: 0, lastProbe: { score: 90, rating: 'smooth' } }],
      },
    };
    const { channels: reconciled, keyRemap } = reconcileAndMergeChannels(channels);
    assert.equal(Object.keys(reconciled).length, 1);
    assert.equal(reconciled['sky-sports-f1'].ids.length, 2);
    assert.equal(reconciled['sky-sports-f1'].favorite, true);
    assert.equal(keyRemap['sky-sport-f1'], 'sky-sports-f1');

    // Prune missing dead CID 'a' while keeping live CID 'b'
    const pruned = pruneDeadStreams(reconciled, [{ cid: 'b'.repeat(40), sourceId: 's1' }], ['s1']);
    assert.equal(pruned.prunedStreams, 1);
    assert.equal(reconciled['sky-sports-f1'].ids.length, 1);
    assert.equal(reconciled['sky-sports-f1'].ids[0].cid, 'b'.repeat(40));
  });

  test('VLC network-caching M3U option & reducer failCount tracking', () => {
    const m3uText = m3u.buildSingleChannelM3U(
      'Sky Sports F1',
      { cid: 'a'.repeat(40), protocol: 'acestream', originalName: 'Sky Sports F1', qualityTags: [], sources: ['s1'], isPrimary: true, isPinned: false, lastProbe: null },
      { engineHost: '127.0.0.1', enginePort: 6878, vlcNetworkCachingMs: 8000 }
    );
    assert.ok(m3uText.includes('#EXTVLCOPT:network-caching=8000'));

    let st = reducerMod.storeReducer(reducerMod.defaultState, {
      type: 'SET_CHANNELS',
      channels: {
        sky: {
          canonicalName: 'Sky Sports F1',
          category: 'f1',
          favorite: false,
          manualCategory: null,
          ids: [{ cid: 'a'.repeat(40), originalName: 'Sky F1', qualityTags: [], sources: ['s1'], isPrimary: true, isPinned: false, lastProbe: null }],
        },
      },
    });
    st = reducerMod.storeReducer(st, { type: 'RECORD_PLAY_FAILURE', channelKey: 'sky', cidIndex: 0, reason: 'no_peers' });
    assert.equal(st.store.channels.sky.ids[0].failCount, 1);
    assert.equal(st.store.channels.sky.ids[0].lastProbe.rating, 'dead');
  });

  test('Playback Audit: isValidStreamEntry & rankStreamIds filter empty StreamID shells', () => {
    assert.equal(isValidStreamEntry({ cid: 'a'.repeat(40) }), true);
    assert.equal(isValidStreamEntry({ cid: '', streamUrl: 'https://live.example.com/ok.m3u8', protocol: 'hls' }), true);
    assert.equal(isValidStreamEntry({ cid: '', streamUrl: 'http://live.example.com/ok.m3u8' }), true);
    assert.equal(isValidStreamEntry({ cid: '', streamUrl: undefined }), false);
    assert.equal(isValidStreamEntry({ cid: '   ', streamUrl: '' }), false);
    assert.equal(isValidStreamEntry({ cid: '', streamUrl: 'javascript:alert(1)' }), false);
    assert.equal(isValidStreamEntry(null), false);

    const ranked = rankStreamIds([
      { cid: '', streamUrl: undefined, originalName: 'Broken Shell', qualityTags: [], sources: ['s1'], isPrimary: true, isPinned: false, lastProbe: null },
      { cid: '', streamUrl: 'https://live.example.com/ok.m3u8', protocol: 'hls', originalName: 'Valid HLS', qualityTags: ['720P'], sources: ['iptv'], isPrimary: false, isPinned: false, lastProbe: null },
      { cid: 'b'.repeat(40), protocol: 'acestream', originalName: 'Valid Ace', qualityTags: ['HD'], sources: ['ace'], isPrimary: false, isPinned: false, lastProbe: null },
    ]);
    assert.equal(ranked.length, 2);
    assert.equal(ranked[0].cid, 'b'.repeat(40));
    assert.equal(ranked[0].isPrimary, true);
    assert.equal(ranked[1].streamUrl, 'https://live.example.com/ok.m3u8');
    assert.equal(ranked[1].isPrimary, false);

    // All-invalid input returns []
    assert.deepEqual(
      rankStreamIds([{ cid: '', streamUrl: undefined }, { cid: '  ', streamUrl: '' }]),
      []
    );
  });

  test('Playback Audit: storeReducer UPDATE_STREAM_KIND updates immutably and guards bad indices', () => {
    const ch = {
      canonicalName: 'TNT Sports 3',
      category: 'football',
      favorite: false,
      manualCategory: null,
      ids: [
        { cid: 'a'.repeat(40), protocol: 'acestream', streamKind: 'content_id', originalName: 'TNT 3 A', qualityTags: [], sources: ['s1'], isPrimary: true, isPinned: false, lastProbe: null },
        { cid: 'b'.repeat(40), protocol: 'acestream', streamKind: 'content_id', originalName: 'TNT 3 B', qualityTags: [], sources: ['s1'], isPrimary: false, isPinned: false, lastProbe: null },
      ],
    };
    const s0 = reducerMod.storeReducer(reducerMod.defaultState, {
      type: 'SET_CHANNELS',
      channels: { 'tnt-sports-3': ch },
    });
    const s1 = reducerMod.storeReducer(s0, {
      type: 'UPDATE_STREAM_KIND',
      channelKey: 'tnt-sports-3',
      cidIndex: 1,
      streamKind: 'infohash',
    });
    assert.equal(s0.store.channels['tnt-sports-3'].ids[1].streamKind, 'content_id');
    assert.equal(s1.store.channels['tnt-sports-3'].ids[1].streamKind, 'infohash');
    assert.equal(s1.store.channels['tnt-sports-3'].ids[0].streamKind, 'content_id');

    // Out-of-bounds or missing channel returns same state safely
    assert.equal(
      reducerMod.storeReducer(s1, { type: 'UPDATE_STREAM_KIND', channelKey: 'missing', cidIndex: 0, streamKind: 'infohash' }),
      s1
    );
    assert.equal(
      reducerMod.storeReducer(s1, { type: 'UPDATE_STREAM_KIND', channelKey: 'tnt-sports-3', cidIndex: 99, streamKind: 'infohash' }),
      s1
    );
  });

  test('Playback Audit: buildStreamUrl returns empty string for invalid/empty Ace entries', () => {
    const settings = { engineHost: '127.0.0.1', enginePort: 6878 };
    assert.equal(
      m3u.buildStreamUrl(
        { cid: '', protocol: 'acestream', originalName: 'Broken', qualityTags: [], sources: [], isPrimary: true, isPinned: false, lastProbe: null },
        settings
      ),
      ''
    );
    assert.equal(
      m3u.buildStreamUrl(
        { cid: '', streamUrl: 'https://live.example.com/ok.m3u8', protocol: 'hls', originalName: 'HLS', qualityTags: [], sources: [], isPrimary: true, isPinned: false, lastProbe: null },
        settings
      ),
      'https://live.example.com/ok.m3u8'
    );
    assert.equal(
      m3u.buildStreamUrl(
        { cid: 'c'.repeat(40), protocol: 'acestream', streamKind: 'infohash', originalName: 'Ace IH', qualityTags: [], sources: [], isPrimary: true, isPinned: false, lastProbe: null },
        settings
      ),
      `http://127.0.0.1:6878/ace/getstream?infohash=${'c'.repeat(40)}`
    );
  });

  test('Playback Audit: calculateScore handles prebuf byte progress and error ticks accurately', () => {
    const errorScore = calculateScore(
      [
        { status: 'error', speed_down: 0, peers: 0 },
        { status: 'error', speed_down: 0, peers: 0 },
      ],
      null
    );
    assert.equal(errorScore.rating, 'dead');
    assert.equal(errorScore.finalStatus, 'error');
    assert.ok(errorScore.score <= 29);

    const idlePrebuf = calculateScore(
      [
        { status: 'prebuf', speed_down: 0, peers: 0, downloaded: 0 },
        { status: 'prebuf', speed_down: 0, peers: 0, downloaded: 0 },
        { status: 'prebuf', speed_down: 0, peers: 0, downloaded: 0 },
      ],
      null
    );
    assert.equal(idlePrebuf.rating, 'dead');
    assert.ok(idlePrebuf.score <= 29);

    const activePrebufThenDl = calculateScore(
      [
        { status: 'prebuf', speed_down: 0, peers: 0, downloaded: 0 },
        { status: 'prebuf', speed_down: 280, peers: 4, downloaded: 600000 },
        { status: 'dl', speed_down: 680, peers: 18, downloaded: 2000000 },
        { status: 'dl', speed_down: 740, peers: 20, downloaded: 3000000 },
        { status: 'dl', speed_down: 760, peers: 22, downloaded: 4000000 },
      ],
      2500
    );
    assert.equal(activePrebufThenDl.rating, 'smooth');
    assert.ok(activePrebufThenDl.score >= 70);
  });

  test('M4 Audit: buildSingleChannelM3U sanitizes names and guards empty streams; reducer PIN_PRIMARY & banner updates', () => {
    const emptyM3u = m3u.buildSingleChannelM3U(
      'Broken Channel',
      { cid: '', protocol: 'acestream', originalName: 'Broken', qualityTags: [], sources: [], isPrimary: true, isPinned: false, lastProbe: null },
      { engineHost: '127.0.0.1', enginePort: 6878 }
    );
    assert.equal(emptyM3u, '');

    const sanitizedM3u = m3u.buildSingleChannelM3U(
      'Sky\r\nSports  ',
      { cid: 'd'.repeat(40), protocol: 'acestream', originalName: 'Sky', qualityTags: [], sources: [], isPrimary: true, isPinned: false, lastProbe: null },
      { engineHost: '127.0.0.1', enginePort: 6878, vlcNetworkCachingMs: 5000 }
    );
    assert.ok(sanitizedM3u.includes('#EXTINF:-1,Sky Sports\n'));

    const baseCh = {
      canonicalName: 'beIN SPORTS 1',
      category: 'bein',
      favorite: false,
      manualCategory: null,
      ids: [
        { cid: 'a'.repeat(40), protocol: 'acestream', originalName: 'beIN A', qualityTags: [], sources: ['s1'], isPrimary: true, isPinned: false, lastProbe: null },
        { cid: 'b'.repeat(40), protocol: 'acestream', originalName: 'beIN B', qualityTags: [], sources: ['s1'], isPrimary: false, isPinned: false, lastProbe: null },
      ],
    };
    let st = reducerMod.storeReducer(reducerMod.defaultState, {
      type: 'SET_CHANNELS',
      channels: { bein1: baseCh },
    });
    st = reducerMod.storeReducer(st, { type: 'PIN_PRIMARY', channelKey: 'bein1', cidIndex: 0 });
    assert.equal(st.store.channels.bein1.ids[0].isPrimary, true);
    assert.equal(st.store.channels.bein1.ids[0].isPinned, true);
    assert.equal(st.store.channels.bein1.ids[1].isPinned, false);

    // Toggle pin off on same index
    st = reducerMod.storeReducer(st, { type: 'PIN_PRIMARY', channelKey: 'bein1', cidIndex: 0 });
    assert.equal(st.store.channels.bein1.ids[0].isPinned, false);

    st = reducerMod.storeReducer(st, { type: 'UPDATE_CHANNEL_BANNER', channelKey: 'bein1', bannerUrl: 'https://img.example.com/bein.png' });
    assert.equal(st.store.channels.bein1.bannerUrl, 'https://img.example.com/bein.png');
    st = reducerMod.storeReducer(st, { type: 'UPDATE_CHANNEL_BANNER', channelKey: 'bein1', bannerUrl: undefined });
    assert.equal(st.store.channels.bein1.bannerUrl, undefined);

    const prevDuration = st.store.settings.probeDurationSec;
    const stSettings = reducerMod.storeReducer(st, { type: 'UPDATE_SETTINGS', settings: { probeDurationSec: 14 } });
    assert.equal(st.store.settings.probeDurationSec, prevDuration);
    assert.equal(stSettings.store.settings.probeDurationSec, 14);
  });

  // ── Prober AbortSignal Cancellation & Teardown Regression Tests ──
  await testAsync('Prober Abort: probeStream aborts immediately with AbortError mid-poll and still sends command_url?method=stop', async () => {
    let getstreamCalls = 0;
    let statCalls = 0;
    let stopCalls = 0;
    const ac = new AbortController();

    await withMockHttpServer(
      (req, res) => {
        const host = req.headers.host || '127.0.0.1';
        const url = new URL(req.url || '/', `http://${host}`);
        if (url.pathname === '/ace/getstream') {
          getstreamCalls++;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              response: {
                stat_url: `http://${host}/stat/s1`,
                command_url: `http://${host}/cmd/s1`,
              },
            })
          );
          return;
        }
        if (url.pathname === '/stat/s1') {
          statCalls++;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ response: { status: 'prebuf', speed_down: 0, peers: 0, downloaded: 0 } }));
          if (statCalls === 1) {
            setTimeout(() => ac.abort(), 30);
          }
          return;
        }
        if (url.pathname === '/cmd/s1' && url.searchParams.get('method') === 'stop') {
          stopCalls++;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ response: {} }));
          return;
        }
        res.writeHead(404);
        res.end();
      },
      async baseUrl => {
        const t0 = Date.now();
        await assert.rejects(
          () => probeStream('a'.repeat(40), baseUrl, 10, 'content_id', ac.signal),
          err => err && err.name === 'AbortError'
        );
        const elapsedMs = Date.now() - t0;
        assert.ok(elapsedMs < 1000, `Expected immediate abort, took ${elapsedMs}ms`);
        assert.equal(getstreamCalls, 1);
        assert.equal(statCalls, 1);
        assert.equal(stopCalls, 1);
      }
    );
  });

  await testAsync('Prober Abort: probeHLSUrl aborts immediately with AbortError when signal aborts', async () => {
    let manifestCalls = 0;
    let segmentCalls = 0;
    const ac = new AbortController();

    await withMockHttpServer(
      (req, res) => {
        const host = req.headers.host || '127.0.0.1';
        const url = new URL(req.url || '/', `http://${host}`);
        if (url.pathname === '/live.m3u8') {
          manifestCalls++;
          res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
          res.end('#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\nseg1.ts\n');
          return;
        }
        if (url.pathname === '/seg1.ts') {
          segmentCalls++;
          const timer = setTimeout(() => ac.abort(), 30);
          req.on('close', () => clearTimeout(timer));
          // Hold segment response open until client aborts
          return;
        }
        res.writeHead(404);
        res.end();
      },
      async baseUrl => {
        const preAborted = new AbortController();
        preAborted.abort();
        await assert.rejects(
          () => probeHLSUrl(`${baseUrl}/live.m3u8`, preAborted.signal),
          err => err && err.name === 'AbortError'
        );
        assert.equal(manifestCalls, 0);

        const t0 = Date.now();
        await assert.rejects(
          () => probeHLSUrl(`${baseUrl}/live.m3u8`, ac.signal),
          err => err && err.name === 'AbortError'
        );
        const elapsedMs = Date.now() - t0;
        assert.ok(elapsedMs < 1000, `Expected immediate HLS abort, took ${elapsedMs}ms`);
        assert.equal(manifestCalls, 1);
        assert.equal(segmentCalls, 1);
      }
    );
  });

  test('Schedule Matcher Hardening: prevents cross-sport/substring mismatches, prioritizes flagships, and matches exact event streams', () => {
    // Event-titled daily streams demote to Tier B so they stay out of S+A permanent TV grid
    assert.equal(isEventTitledChannel('3h00 Juventus vs Sassuolo 5 DAZN 1'), true);
    assert.equal(isEventTitledChannel('DAZN 1'), false);
    assert.equal(curateChannel({ canonicalName: '3h00 Juventus vs Sassuolo 5 DAZN 1', ids: [] }).tier, 'B');
    assert.equal(curateChannel({ canonicalName: 'DAZN 1', ids: [] }).tier, 'S');

    const channels = {
      'juve-sassuolo': { canonicalName: '3h00 Juventus vs Sassuolo 5 DAZN 1', category: 'football', tier: 'B', curationScore: 30, ids: [{ cid: '1'.repeat(40), isPrimary: true }] },
      'che-liv-dazn': { canonicalName: '19h30 CHELSEA vs LIVERPOOL 3 DAZN 1', category: 'football', tier: 'B', curationScore: 35, ids: [{ cid: '2'.repeat(40), isPrimary: true }] },
      'paramount-ufc': { canonicalName: 'Paramount+ UFC', category: 'combat', tier: 'S', curationScore: 80, ids: [{ cid: '3'.repeat(40), isPrimary: true }] },
      'cbs-golazo': { canonicalName: 'CBS Sports Golazo Network', category: 'football', tier: 'A', curationScore: 70, ids: [{ cid: '4'.repeat(40), isPrimary: true }] },
      'nbc-lx-home': { canonicalName: 'NBC LX Home', category: 'international', tier: 'A', curationScore: 60, ids: [{ cid: '5'.repeat(40), isPrimary: true }] },
      'dazn-laliga': { canonicalName: 'DAZN LaLiga', category: 'football', tier: 'S', curationScore: 100, ids: [{ cid: '6'.repeat(40), isPrimary: true }] },
      'dazn-baloncesto': { canonicalName: 'DAZN Baloncesto', category: 'sports', tier: 'S', curationScore: 95, ids: [{ cid: '7'.repeat(40), isPrimary: true }] },
      'dazn-1': { canonicalName: 'DAZN 1', category: 'football', tier: 'S', curationScore: 90, ids: [{ cid: '8'.repeat(40), isPrimary: true }] },
      'tnt-3': { canonicalName: 'TNT Sports 3', category: 'football', tier: 'S', curationScore: 100, ids: [{ cid: '9'.repeat(40), isPrimary: true, lastProbe: { rating: 'smooth', score: 90 } }] },
      'tnt-1': { canonicalName: 'TNT Sports 1', category: 'football', tier: 'S', curationScore: 95, ids: [{ cid: 'a'.repeat(40), isPrimary: true }] },
      'bt-espn': { canonicalName: 'BT Sport / ESPN', category: 'football', tier: 'S', curationScore: 100, ids: [{ cid: 'b'.repeat(40), isPrimary: true }] },
      'espn': { canonicalName: 'ESPN', category: 'sports', tier: 'A', curationScore: 80, ids: [{ cid: 'c'.repeat(40), isPrimary: true }] },
      'nba-tv': { canonicalName: 'NBA TV', category: 'sports', tier: 'A', curationScore: 75, ids: [{ cid: 'd'.repeat(40), isPrimary: true }] },
      'golf-ch': { canonicalName: 'Golf Channel', category: 'sports', tier: 'A', curationScore: 75, ids: [{ cid: 'e'.repeat(40), isPrimary: true }] },
      'sky-nfl': { canonicalName: 'Sky Sports NFL', category: 'sports', tier: 'A', curationScore: 75, ids: [{ cid: 'f'.repeat(40), isPrimary: true }] },
      'sky-pl': { canonicalName: 'Sky Sports Premier League', category: 'football', tier: 'S', curationScore: 95, ids: [{ cid: '0'.repeat(40), isPrimary: true }] },
    };

    const events = [
      { id: 'auto-nba-1', title: 'Mavericks vs Spurs', league: 'NBA', origin: 'auto', broadcastHints: ['Prime Video', 'DAZN SAS'], linkedChannels: [] },
      { id: 'auto-seriea-1', title: 'Monza vs Como', league: 'SerieA', origin: 'auto', broadcastHints: ['Paramount+'], linkedChannels: [] },
      { id: 'auto-nfl-1', title: 'Falcons vs Lions', league: 'NFL', origin: 'auto', broadcastHints: ['CBS'], linkedChannels: [] },
      { id: 'auto-golf-1', title: 'Hero World Challenge', league: 'Golf', origin: 'auto', broadcastHints: ['NBC', 'Golf Chnl'], linkedChannels: [] },
      { id: 'auto-bundes-1', title: 'Union Berlin vs Hamburg', league: 'Bundesliga', origin: 'auto', broadcastHints: ['Fandango'], linkedChannels: [] },
      { id: 'auto-epl-1', title: 'Chelsea vs Liverpool', league: 'EPL', origin: 'auto', broadcastHints: ['Peacock'], linkedChannels: [] },
      { id: 'auto-epl-2', title: 'Chelsea vs C Palace', league: 'EPL', origin: 'auto', broadcastHints: ['Peacock'], linkedChannels: [] },
    ];

    const linked = linkEventsToChannels(events, channels);
    const byId = Object.fromEntries(linked.map(e => [e.id, e]));

    // NBA: never matches Juventus vs Sassuolo or TNT Sports 3 or BT Sport / ESPN
    assert.equal(byId['auto-nba-1'].linkedChannels.includes('juve-sassuolo'), false);
    assert.equal(byId['auto-nba-1'].linkedChannels.includes('tnt-3'), false);
    assert.equal(byId['auto-nba-1'].linkedChannels.includes('bt-espn'), false);
    assert.ok(byId['auto-nba-1'].linkedChannels.includes('nba-tv'));
    assert.ok(byId['auto-nba-1'].linkedChannels.includes('espn'));
    assert.equal(byId['auto-nba-1'].channelMatchQuality, 'suggested');
    assert.deepEqual(byId['auto-nba-1'].confirmedChannels, []);

    // Serie A: Paramount+ must NEVER match Paramount+ UFC; TNT Sports 1 beats TNT Sports 3; DAZN 1 beats DAZN LaLiga/Baloncesto
    assert.equal(byId['auto-seriea-1'].linkedChannels.includes('paramount-ufc'), false);
    assert.equal(byId['auto-seriea-1'].linkedChannels[0], 'tnt-1');
    assert.ok(byId['auto-seriea-1'].linkedChannels.includes('dazn-1'));
    assert.equal(byId['auto-seriea-1'].linkedChannels.includes('dazn-baloncesto'), false);

    // NFL: CBS must NEVER match CBS Sports Golazo Network (soccer-only)
    assert.equal(byId['auto-nfl-1'].linkedChannels.includes('cbs-golazo'), false);
    assert.ok(byId['auto-nfl-1'].linkedChannels.includes('sky-nfl'));

    // Golf: NBC must NEVER match NBC LX Home; Golf Chnl confirms Golf Channel
    assert.equal(byId['auto-golf-1'].linkedChannels.includes('nbc-lx-home'), false);
    assert.deepEqual(byId['auto-golf-1'].confirmedChannels, ['golf-ch']);
    assert.equal(byId['auto-golf-1'].channelMatchQuality, 'confirmed');

    // Bundesliga: DAZN must match DAZN 1 (NOT DAZN LaLiga or DAZN Baloncesto) and ESPN beats BT Sport / ESPN
    assert.equal(byId['auto-bundes-1'].linkedChannels.includes('dazn-laliga'), false);
    assert.equal(byId['auto-bundes-1'].linkedChannels.includes('dazn-baloncesto'), false);
    assert.ok(byId['auto-bundes-1'].linkedChannels.includes('dazn-1'));
    assert.ok(byId['auto-bundes-1'].linkedChannels.includes('espn'));
    assert.equal(byId['auto-bundes-1'].linkedChannels.includes('bt-espn'), false);

    // Exact match-specific stream matches Chelsea vs Liverpool (confirmed), NOT Chelsea vs C Palace
    assert.deepEqual(byId['auto-epl-1'].confirmedChannels, ['che-liv-dazn']);
    assert.equal(byId['auto-epl-1'].channelMatchQuality, 'confirmed');
    assert.equal(byId['auto-epl-2'].linkedChannels.includes('che-liv-dazn'), false);
    assert.equal(byId['auto-epl-2'].channelMatchQuality, 'suggested');
    assert.deepEqual(byId['auto-epl-2'].confirmedChannels, []);
  });

  test('mergeSyncedSchedule preserves manual events and user-edited channel links on auto events while updating scores', () => {
    const channels = {
      'sky-pl': { canonicalName: 'Sky Sports Premier League', category: 'football', tier: 'S', curationScore: 95, ids: [{ cid: '1'.repeat(40), isPrimary: true }] },
      'bein-1': { canonicalName: 'beIN SPORTS 1', category: 'bein', tier: 'S', curationScore: 90, ids: [{ cid: '2'.repeat(40), isPrimary: true }] },
    };
    const existing = [
      { id: 'manual-1', title: 'My Custom Match', startTime: '2026-12-05T14:00:00Z', linkedChannels: ['bein-1'], source: 'manual', origin: 'manual' },
      { id: 'auto-epl-99', title: 'Chelsea vs Liverpool', league: 'EPL', startTime: '2026-12-05T12:30:00Z', status: 'live', clockText: "18'", linkedChannels: ['bein-1'], manualLinks: true, origin: 'auto', source: 'epg' },
    ];
    const freshAuto = [
      { id: 'auto-epl-99', title: 'Chelsea vs Liverpool', league: 'EPL', startTime: '2026-12-05T12:30:00Z', status: 'finished', scoreText: 'CHE 1 - 2 LIV', clockText: 'FT', broadcastHints: ['Peacock'], linkedChannels: [], origin: 'auto', source: 'epg' },
    ];
    const merged = mergeSyncedSchedule(existing, freshAuto, channels);
    assert.equal(merged.length, 2);
    const updatedAuto = merged.find(e => e.id === 'auto-epl-99');
    assert.equal(updatedAuto.status, 'finished');
    assert.equal(updatedAuto.scoreText, 'CHE 1 - 2 LIV');
    assert.deepEqual(updatedAuto.linkedChannels, ['bein-1']);
    assert.deepEqual(updatedAuto.confirmedChannels, ['bein-1']);
    assert.equal(updatedAuto.manualLinks, true);
    assert.equal(updatedAuto.channelMatchQuality, 'manual');
    assert.ok(merged.some(e => e.id === 'manual-1'));
  });

  test('isEventLive & isEventFinished expire stale live events past endTime+grace and promote stale upcoming events', () => {
    const now = Date.now();
    const staleLive = {
      id: 'auto-epl-stale',
      title: 'Chelsea vs Liverpool',
      competition: 'Premier League',
      startTime: new Date(now - 4 * 3600 * 1000).toISOString(),
      endTime: new Date(now - 90 * 60 * 1000).toISOString(),
      status: 'live',
      clockText: "18'",
      linkedChannels: [],
      source: 'epg',
    };
    assert.equal(parser.isEventLive(staleLive, now), false);
    assert.equal(parser.isEventFinished(staleLive, now), true);

    const staleUpcoming = {
      id: 'auto-epl-started',
      title: 'Bournemouth vs Hull',
      competition: 'Premier League',
      startTime: new Date(now - 15 * 60 * 1000).toISOString(),
      endTime: new Date(now + 2 * 3600 * 1000).toISOString(),
      status: 'upcoming',
      linkedChannels: [],
      source: 'epg',
    };
    assert.equal(parser.isEventLive(staleUpcoming, now), true);
    assert.equal(parser.isEventFinished(staleUpcoming, now), false);
  });

  test('F1 4K/HDR & Apple TV F1: tag extraction, 4K-first ranking, Apple TV F1 curation/linking, and UHD filter', () => {
    // 1. Tag normalization & Ultra-HD detection
    const normApple = normalizeChannelName('Apple TV+ F1 4K Dolby Vision HDR 60fps H.265 [US]');
    assert.equal(normApple.canonical, 'Apple TV F1');
    assert.deepEqual(normApple.regions, ['US']);
    assert.ok(normApple.tags.includes('4K'));
    assert.ok(normApple.tags.includes('DV'));
    assert.ok(normApple.tags.includes('HDR'));
    assert.ok(normApple.tags.includes('60FPS'));
    assert.ok(normApple.tags.includes('HEVC'));
    assert.equal(isUltraHdQualityTag('4K'), true);
    assert.equal(isUltraHdQualityTag('DV'), true);
    assert.equal(isUltraHdQualityTag('1080P'), false);
    assert.equal(isHighFrameRateTag('60FPS'), true);
    assert.equal(isUltraHdStream({ qualityTags: ['4K', 'HDR'] }), true);
    assert.equal(isUltraHdStream({ qualityTags: ['1080P'], originalName: 'Sky Sports F1 1080p' }), false);

    // 2. Categorization, curation, and aliases for Apple TV F1 & F1 TV Pro
    assert.equal(categorizeChannel('Apple TV F1'), 'f1');
    assert.equal(curateChannel({ canonicalName: 'Apple TV F1', ids: [] }).tier, 'S');
    assert.equal(normalizeChannelName('F1 TV Pro 2160p HDR10').canonical, 'F1 TV');
    const normServerPrefix = normalizeChannelName('Server 1: F1TV FHD 1080p/50fps');
    assert.equal(normServerPrefix.canonical, 'F1 TV');
    assert.ok(normServerPrefix.tags.includes('1080P'));
    assert.ok(normServerPrefix.tags.includes('50FPS'));
    assert.equal(normalizeChannelName('Server 3: BT Sport 1 [UK]').canonical, 'TNT Sports 1');
    assert.equal(
      validateStorePayload({
        settings: { engineHost: '127.0.0.1', enginePort: 6878, autoSyncIntervalHours: 0.5 },
        sources: [],
        channels: {},
        schedule: [],
      }).ok,
      true
    );
    assert.equal(categorizeChannel('F1 TV'), 'f1');
    assert.equal(curateChannel({ canonicalName: 'F1 TV', ids: [] }).tier, 'S');
    assert.ok(getSearchAliases('Apple TV F1').includes('Apple TV'));
    assert.ok(getSearchAliases('Sky Sports F1').includes('Sky F1'));

    // 3. 4K-first stream ranking (4K beats HD even with higher avail; dead 4K still loses to healthy HD)
    const rankedF1 = rankStreamIds([
      { cid: '1'.repeat(40), protocol: 'acestream', originalName: 'DAZN F1 HD', qualityTags: ['HD'], availability: 1, bitrateKbps: 1200, sources: ['s1'], isPrimary: true, isPinned: false, lastProbe: null },
      { cid: '2'.repeat(40), protocol: 'acestream', originalName: 'DAZN F1 4K HDR 60fps', qualityTags: ['4K', 'HDR', '60FPS'], availability: 0.75, bitrateKbps: 9000, sources: ['s1'], isPrimary: false, isPinned: false, lastProbe: null },
      { cid: '3'.repeat(40), protocol: 'acestream', originalName: 'DAZN F1 4K Dead', qualityTags: ['4K'], availability: 1, sources: ['s1'], isPrimary: false, isPinned: false, lastProbe: { score: 0, rating: 'dead' } },
    ]);
    assert.equal(rankedF1[0].cid, '2'.repeat(40));
    assert.equal(rankedF1[0].isPrimary, true);
    assert.equal(rankedF1[1].cid, '1'.repeat(40));
    assert.equal(rankedF1[2].cid, '3'.repeat(40));

    // Smooth 4K beats smooth 720p; UK/US tie-breaks among equal 4K quality
    const rankedSmooth = rankStreamIds([
      { cid: '4'.repeat(40), protocol: 'acestream', originalName: 'Sky F1 720p [UK]', regionTags: ['UK'], qualityTags: ['720P'], sources: ['s1'], isPrimary: true, isPinned: false, lastProbe: { score: 88, rating: 'smooth' } },
      { cid: '5'.repeat(40), protocol: 'acestream', originalName: 'Sky F1 4K [DE]', regionTags: ['DE'], qualityTags: ['4K'], sources: ['s1'], isPrimary: false, isPinned: false, lastProbe: { score: 80, rating: 'smooth' } },
      { cid: '6'.repeat(40), protocol: 'acestream', originalName: 'Sky F1 4K [UK]', regionTags: ['UK'], qualityTags: ['4K'], sources: ['s1'], isPrimary: false, isPinned: false, lastProbe: { score: 80, rating: 'smooth' } },
    ]);
    assert.equal(rankedSmooth[0].cid, '6'.repeat(40));
    assert.equal(rankedSmooth[1].cid, '5'.repeat(40));
    assert.equal(rankedSmooth[2].cid, '4'.repeat(40));

    // 4. F1 schedule linker matches Apple TV broadcast hint for F1 (and ignores Apple TV for NBA)
    const schedChannels = {
      'apple-tv-f1': { canonicalName: 'Apple TV F1', category: 'f1', tier: 'S', curationScore: 95, ids: [{ cid: '7'.repeat(40), qualityTags: ['4K', 'DV'], isPrimary: true }] },
      'sky-f1': { canonicalName: 'Sky Sports F1', category: 'f1', tier: 'S', curationScore: 90, ids: [{ cid: '8'.repeat(40), qualityTags: ['1080P'], isPrimary: true }] },
    };
    const linked = linkEventsToChannels(
      [
        { id: 'auto-f1-1', title: 'Abu Dhabi Grand Prix — Race', league: 'F1', origin: 'auto', broadcastHints: ['Apple TV'], linkedChannels: [] },
        { id: 'auto-nba-2', title: 'Lakers vs Celtics', league: 'NBA', origin: 'auto', broadcastHints: ['Apple TV'], linkedChannels: [] },
      ],
      schedChannels
    );
    assert.ok(linked[0].confirmedChannels.includes('apple-tv-f1'));
    assert.equal(linked[0].channelMatchQuality, 'confirmed');
    assert.equal(linked[1].linkedChannels.includes('apple-tv-f1'), false);

    // 5. channelQuery Ultra-HD filter & count + storeReducer TOGGLE_ULTRA_HD
    const uhdFiltered = channelQuery.filterChannels(schedChannels, {
      activeCategory: 'all',
      curationMode: 'curated',
      searchQuery: '',
      filterSmooth: false,
      filterUltraHd: true,
      filterHideDead: false,
    });
    assert.deepEqual(Object.keys(uhdFiltered), ['apple-tv-f1']);
    assert.equal(channelQuery.countUltraHdChannels(schedChannels, 'curated'), 1);

    let st = reducerMod.storeReducer(reducerMod.defaultState, { type: 'TOGGLE_ULTRA_HD' });
    assert.equal(st.filterUltraHd, true);
    st = reducerMod.storeReducer(st, { type: 'SET_SOURCE_FILTER', sourceId: 'local-custom-1' });
    assert.equal(st.activeSourceFilter, 'local-custom-1');
    st = reducerMod.storeReducer(st, { type: 'SET_CATEGORY', category: 'f1' });
    assert.equal(st.activeSourceFilter, null);
    st = reducerMod.storeReducer(st, { type: 'RESET_FILTERS' });
    assert.equal(st.filterUltraHd, false);
    assert.equal(st.activeSourceFilter, null);

    // 6. Dynamic local source filtering & counts in channelQuery
    const srcFiltered = channelQuery.filterChannels(
      {
        a: { canonicalName: 'F1 TV', category: 'f1', favorite: false, manualCategory: null, tier: 'S', ids: [{ cid: '1'.repeat(40), sources: ['local-custom-1'], isPrimary: true }] },
        b: { canonicalName: 'HBO', category: 'movies', favorite: false, manualCategory: null, tier: 'A', ids: [{ cid: '2'.repeat(40), sources: ['preset-1'], isPrimary: true }] },
      },
      { activeCategory: 'all', sourceFilter: 'local-custom-1', curationMode: 'curated', searchQuery: '', filterSmooth: false, filterHideDead: false }
    );
    assert.deepEqual(Object.keys(srcFiltered), ['a']);
    const srcCounts = channelQuery.computeSourceChannelCounts(
      {
        a: { canonicalName: 'F1 TV', category: 'f1', favorite: false, manualCategory: null, tier: 'S', ids: [{ cid: '1'.repeat(40), sources: ['local-custom-1'], isPrimary: true }] },
        b: { canonicalName: 'HBO', category: 'movies', favorite: false, manualCategory: null, tier: 'A', ids: [{ cid: '2'.repeat(40), sources: ['preset-1'], isPrimary: true }] },
      },
      ['local-custom-1', 'local-empty']
    );
    assert.equal(srcCounts['local-custom-1'], 1);
    assert.equal(srcCounts['local-empty'], 0);
  });

  await testAsync('Dynamic Local Sources: CSS selector/regex extraction, empty-slot skipping, SSRF block, and mock HTTP fetch', async () => {
    // 1. Selector regex & labelSelector + idPattern extraction
    assert.ok(buildSelectorRegex('.channel-title'));
    assert.ok(buildSelectorRegex('div.text2'));
    assert.ok(buildSelectorRegex('span[data-role="name"]'));

    const cid1 = 'a1'.repeat(20);
    const cid2 = 'b2'.repeat(20);
    const sampleHtml = `
      <div class="text2">Server 1: F1TV FHD 1080p/50fps</div>
      <div class="box"><input value="${cid1}" /><a href="acestream://${cid1}">OPEN</a></div>
      <div class="text2">Server 2: Empty Slot</div>
      <div class="box"><input value="" /><a href="acestream://">OPEN</a></div>
      <div class="text2">Server 3: Sky Sport F1 [DE]</div>
      <div class="box"><a href="acestream://${cid2}">OPEN</a></div>
    `;

    const resSel = extractByLocalConfig(sampleHtml, {
      type: 'html',
      extract: {
        labelSelector: 'div.text2',
        idPattern: 'acestream://([a-fA-F0-9]{40})',
        idGroup: 1,
      },
    });
    assert.equal(resSel.ok, true);
    assert.equal(resSel.items.length, 2);
    assert.equal(resSel.items[0].cid, cid1);
    assert.equal(resSel.items[0].name, 'Server 1: F1TV FHD 1080p/50fps');
    assert.equal(resSel.items[1].cid, cid2);
    assert.equal(resSel.items[1].name, 'Server 3: Sky Sport F1 [DE]');

    // 2. pairPattern mode & invalid regex guardrail
    const resPair = extractByLocalConfig(sampleHtml, {
      type: 'html',
      extract: {
        pairPattern: '<div class="text2">([^<]+)</div>[\\s\\S]{0,200}?acestream://([a-fA-F0-9]{40})',
        labelGroup: 1,
        idGroup: 2,
      },
    });
    assert.equal(resPair.ok, true);
    assert.equal(resPair.items.length, 2);
    assert.equal(resPair.items[0].cid, cid1);

    const badRegex = extractByLocalConfig(sampleHtml, {
      type: 'html',
      extract: { idPattern: '[unclosed(' },
    });
    assert.equal(badRegex.ok, false);

    // 3. End-to-end loadLocalSourcesConfig + fetchLocalConfiguredSources with SSRF check
    const tmpCfg = join(__dirname, `.tmp-local-sources-${Date.now()}.json`);
    await withMockHttpServer(
      (req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(sampleHtml);
      },
      async baseUrl => {
        try {
          writeFileSync(
            tmpCfg,
            JSON.stringify({
              sources: [
                {
                  id: 'mock-html',
                  name: 'Mock Local HTML',
                  url: `${baseUrl}/feed.html`,
                  enabled: true,
                  type: 'html',
                  extract: {
                    labelSelector: '.text2',
                    idPattern: 'acestream://([a-fA-F0-9]{40})',
                  },
                },
                {
                  id: 'ssrf-blocked',
                  name: 'Blocked Metadata',
                  url: 'http://169.254.169.254/latest/meta-data/',
                  enabled: true,
                  type: 'html',
                },
                {
                  id: 'disabled-src',
                  name: 'Disabled Source',
                  url: `${baseUrl}/ignored.html`,
                  enabled: false,
                  type: 'html',
                },
              ],
            }),
            'utf-8'
          );

          const loaded = loadLocalSourcesConfig(tmpCfg);
          assert.equal(loaded.exists, true);
          assert.equal(loaded.error, null);
          assert.equal(loaded.sources.length, 3);
          assert.equal(loaded.sources[1].validUrl, false);

          const fetched = await fetchLocalConfiguredSources({ configPath: tmpCfg });
          assert.equal(fetched.results.length, 2);
          assert.equal(fetched.results[0].status, 'ok');
          assert.equal(fetched.results[0].extractedCount, 2);
          assert.equal(fetched.results[1].status, 'error');
          assert.equal(fetched.extracted.length, 2);
          assert.equal(fetched.extracted[0].sourceId, 'local-mock-html');
        } finally {
          try { unlinkSync(tmpCfg); } catch {}
        }
      }
    );
  });

  await testAsync('Audit Hardening: SSRF IPv6/FQDN, Local Sources redirect/cap/regex/headers, IPv6 M3U & reducer guards', async () => {
    // 1. SSRF metadata bypass variants
    assert.equal(isValidExternalHttpUrl('http://metadata.google.internal./computeMetadata/v1/'), false);
    assert.equal(isValidExternalHttpUrl('http://[fd00:ec2::254]/latest/meta-data/'), false);
    assert.equal(isValidExternalHttpUrl('http://[fe80::1]/'), false);
    assert.equal(isValidExternalHttpUrl('http://100.100.100.200/latest/meta-data/'), false);
    assert.equal(isValidExternalHttpUrl('http://127.0.0.1:13070/feed.m3u'), true);

    // 2. Zero-length labelPattern does not hang (infinite loop regression)
    const zeroCid = 'c3'.repeat(20);
    const zeroRes = extractByLocalConfig(`<div>Title</div>acestream://${zeroCid}`, {
      type: 'html',
      defaultName: 'Fallback Channel',
      extract: {
        labelPattern: '.*',
        idPattern: 'acestream://([a-fA-F0-9]{40})',
      },
    });
    assert.equal(zeroRes.ok, true);
    assert.equal(zeroRes.items.length, 1);
    assert.equal(zeroRes.items[0].cid, zeroCid);

    // 3. Local sources: defaultName preserved, headers canonicalized & CRLF stripped, redirect SSRF blocked, response capped
    const tmpCfg = join(__dirname, `.tmp-local-audit-${Date.now()}.json`);
    const capCid = 'd4'.repeat(20);
    let capturedUa = '';
    await withMockHttpServer(
      (req, res) => {
        if (req.url === '/redirect-ssrf') {
          res.writeHead(302, { Location: 'http://[fd00:ec2::254]/latest/meta-data/' });
          res.end();
          return;
        }
        if (req.url === '/huge') {
          capturedUa = String(req.headers['user-agent'] || '');
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('x'.repeat(5000) + `acestream://${capCid}`);
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<a href="acestream://${capCid}">OPEN</a>`);
      },
      async baseUrl => {
        try {
          writeFileSync(
            tmpCfg,
            JSON.stringify({
              sources: [
                {
                  id: 'default-name-test',
                  name: 'Default Name Test',
                  defaultName: 'Sky Sports F1',
                  url: `${baseUrl}/plain`,
                  enabled: true,
                  type: 'html',
                  headers: {
                    'user-agent': 'CustomUA/1.0\r\nX-Injected: evil',
                    authorization: 'Bearer secret-should-be-dropped',
                  },
                  extract: {
                    idPattern: 'acestream://([a-fA-F0-9]{40})',
                  },
                },
                {
                  id: 'redirect-ssrf',
                  name: 'Redirect SSRF',
                  url: `${baseUrl}/redirect-ssrf`,
                  enabled: true,
                  type: 'html',
                },
                {
                  id: 'huge-body',
                  name: 'Huge Body',
                  url: `${baseUrl}/huge`,
                  enabled: true,
                  type: 'html',
                  headers: { 'user-agent': 'BoundedUA/2.0' },
                },
              ],
            }),
            'utf-8'
          );

          const loaded = loadLocalSourcesConfig(tmpCfg);
          assert.equal(loaded.sources[0].defaultName, 'Sky Sports F1');
          assert.equal(loaded.sources[0].headers['User-Agent'], 'CustomUA/1.0 X-Injected: evil');
          assert.equal(loaded.sources[0].headers.authorization, undefined);

          const fetched = await fetchLocalConfiguredSources({ configPath: tmpCfg, maxResponseBytes: 1024 });
          assert.equal(fetched.results[0].status, 'ok');
          assert.equal(fetched.extracted[0].name, 'Sky Sports F1');
          assert.equal(fetched.results[1].status, 'error');
          assert.match(fetched.results[1].error || '', /blocked/i);
          assert.equal(fetched.results[2].status, 'ok');
          assert.equal(fetched.results[2].extractedCount, 0); // CID past 1024-byte cap was truncated safely
          assert.equal(capturedUa, 'BoundedUA/2.0');
        } finally {
          try { unlinkSync(tmpCfg); } catch {}
        }
      }
    );

    // 4. mergeExtracted trims whitespace CIDs cleanly
    const trimChannels = {};
    const trimCid = 'e5'.repeat(20);
    mergeExtracted(trimChannels, [{ cid: `  ${trimCid.toUpperCase()}  `, name: 'Sky Sports F1', sourceId: 's1' }]);
    const mergedF1 = Object.values(trimChannels)[0];
    assert.equal(mergedF1.ids[0].cid, trimCid);

    // 5. buildStreamUrl brackets IPv6 host & buildSmoothM3U strips CRLF injection
    const m3uMod = await loadTsModule('src/utils/m3u.ts');
    const ipv6Url = m3uMod.buildStreamUrl(
      { cid: trimCid, originalName: 'F1', qualityTags: [], sources: [], isPrimary: true, isPinned: false, lastProbe: null },
      { engineHost: '::1', enginePort: 6878 }
    );
    assert.equal(ipv6Url, `http://[::1]:6878/ace/getstream?id=${trimCid}`);

    const crlfM3u = m3uMod.buildSmoothM3U(
      {
        f1: {
          canonicalName: 'Sky Sports F1\r\n#EXTVLCOPT:bad=1',
          category: 'f1',
          favorite: false,
          manualCategory: null,
          ids: [{
            cid: trimCid,
            originalName: 'Sky Sports F1',
            qualityTags: [],
            sources: [],
            isPrimary: true,
            isPinned: false,
            lastProbe: { score: 90, rating: 'smooth', startupMs: 1200, avgSpeedKbps: 900, peakSpeedKbps: 1000, peers: 20, rebufferCount: 0, finalStatus: 'dl', testedAt: new Date().toISOString() },
          }],
        },
      },
      { engineHost: '127.0.0.1', enginePort: 6878 }
    );
    assert.equal(crlfM3u.includes('\r\n#EXTVLCOPT:bad=1'), false);
    assert.ok(crlfM3u.includes('#EXTINF:-1,Sky Sports F1 #EXTVLCOPT:bad=1\n'));

    // 6. storeReducer SET_STORE rejects Array channels & channelQuery guards prototype keys
    const reducerMod = await loadTsModule('src/state/storeReducer.ts');
    const queryMod = await loadTsModule('src/utils/channelQuery.ts');
    const badStoreState = reducerMod.storeReducer(reducerMod.defaultState, {
      type: 'SET_STORE',
      store: { settings: reducerMod.defaultStore.settings, sources: [], channels: ['bad'], schedule: [] },
    });
    assert.deepEqual(badStoreState.store.channels, {});

    const protoCounts = queryMod.computeCategoryCounts(
      {
        p1: {
          canonicalName: 'Sky Sports F1',
          category: 'constructor',
          favorite: false,
          manualCategory: null,
          tier: 'S',
          ids: [{ cid: trimCid, originalName: 'Sky Sports F1', qualityTags: [], sources: [], isPrimary: true, isPinned: false, lastProbe: null }],
        },
      },
      'curated'
    );
    assert.equal(protoCounts.all, 1);
    assert.equal(Object.prototype.hasOwnProperty.call(protoCounts, 'constructor'), false);
  });

  await testAsync('Review Audit: Extended IPv6/Metadata SSRF, resolveEngineCallbackUrl, Aggregator Redirect/Cap & shouldAutoPromoteStream', async () => {
    // 1. Extended IPv6 link-local (fe80::/10), IPv4-compatible IPv6 & cloud metadata aliases
    assert.equal(isValidExternalHttpUrl('http://[fe90::1]/'), false);
    assert.equal(isValidExternalHttpUrl('http://[febf::1234]/'), false);
    assert.equal(isValidExternalHttpUrl('http://[::169.254.169.254]/latest/meta-data/'), false);
    assert.equal(isValidExternalHttpUrl('http://[::100.100.100.200]/latest/meta-data/'), false);
    assert.equal(isValidExternalHttpUrl('http://instance-data/latest/meta-data/'), false);
    assert.equal(isValidExternalHttpUrl('http://metadata/computeMetadata/v1/'), false);
    assert.equal(isValidExternalHttpUrl('http://metadata.azure.internal./metadata/instance'), false);

    // 2. resolveEngineCallbackUrl handles IPv6 [::1] and LAN engineHost callback rewriting safely
    assert.equal(
      resolveEngineCallbackUrl('http://127.0.0.1:6878/ace/stat/s1', 'http://192.168.1.50:6878'),
      'http://192.168.1.50:6878/ace/stat/s1'
    );
    assert.equal(
      resolveEngineCallbackUrl('http://[::1]:6878/ace/stat/s1', 'http://192.168.1.50:6878'),
      'http://192.168.1.50:6878/ace/stat/s1'
    );
    assert.equal(
      resolveEngineCallbackUrl('http://127.0.0.1:6878/ace/cmd/s1', 'http://[::1]:6878'),
      'http://[::1]:6878/ace/cmd/s1'
    );
    assert.equal(
      resolveEngineCallbackUrl('http://169.254.169.254:6878/latest/meta-data/', 'http://192.168.1.50:6878'),
      null
    );
    assert.equal(
      resolveEngineCallbackUrl('http://127.0.0.1:9999/ace/stat/s1', 'http://192.168.1.50:6878'),
      null
    );

    // 3. Aggregator SSRF redirect blocking + valid relative redirect + bounded byte cap
    const okCid = 'f6'.repeat(20);
    await withMockHttpServer(
      (req, res) => {
        if (req.url === '/m3u-ssrf') {
          res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
          res.end();
          return;
        }
        if (req.url === '/json-ssrf') {
          res.writeHead(302, { Location: 'http://[fd00:ec2::254]/latest/meta-data/' });
          res.end();
          return;
        }
        if (req.url === '/m3u-redirect-ok') {
          res.writeHead(302, { Location: '/real-playlist.m3u' });
          res.end();
          return;
        }
        if (req.url === '/real-playlist.m3u') {
          res.writeHead(200, { 'Content-Type': 'audio/mpegurl' });
          res.end(`#EXTM3U\n#EXTINF:-1,Sky Sports F1 4K\nacestream://${okCid}\n`);
          return;
        }
        if (req.url === '/oversized') {
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end('A'.repeat(4096));
          return;
        }
        res.writeHead(404);
        res.end();
      },
      async baseUrl => {
        const out = await fetchAllSources([
          { id: 'agg-ssrf-m3u', type: 'm3u', url: `${baseUrl}/m3u-ssrf`, enabled: true },
          { id: 'agg-ssrf-json', type: 'json', url: `${baseUrl}/json-ssrf`, enabled: true },
          { id: 'agg-ok-redir', type: 'm3u', url: `${baseUrl}/m3u-redirect-ok`, enabled: true },
        ]);
        const rM3u = out.results.find(r => r.sourceId === 'agg-ssrf-m3u');
        const rJson = out.results.find(r => r.sourceId === 'agg-ssrf-json');
        const rOk = out.results.find(r => r.sourceId === 'agg-ok-redir');
        assert.equal(rM3u.status, 'error');
        assert.match(rM3u.error || '', /blocked/i);
        assert.equal(rJson.status, 'error');
        assert.match(rJson.error || '', /blocked/i);
        assert.equal(rOk.status, 'ok');
        assert.equal(rOk.extractedCount, 1);
        assert.equal(out.extracted[0].cid, okCid);

        const cappedRes = await fetchSafeExternal(`${baseUrl}/oversized`, { maxBytes: 512 });
        assert.equal(cappedRes.ok, true);
        assert.equal(cappedRes.capped, true);
        assert.equal(cappedRes.body.length, 512);
      }
    );

    // 4. shouldAutoPromoteStream: 4K HDR protection, promotion, untested-vs-unstable guard, pinned protection
    const promoteMod = await loadTsModule('src/utils/probePromote.ts');
    const makeProbe = (rating, score) => ({
      score,
      rating,
      startupMs: 1200,
      avgSpeedKbps: rating === 'smooth' ? 800 : 180,
      peakSpeedKbps: rating === 'smooth' ? 950 : 220,
      peers: rating === 'smooth' ? 25 : 3,
      rebufferCount: 0,
      finalStatus: rating === 'dead' ? 'error' : 'dl',
      testedAt: new Date().toISOString(),
    });
    const smooth4kPrimary = {
      cid: '1'.repeat(40),
      originalName: 'Sky Sports F1 4K HDR [UK]',
      qualityTags: ['4K', 'HDR'],
      regionTags: ['UK'],
      sources: ['s1'],
      isPrimary: true,
      isPinned: false,
      lastProbe: makeProbe('smooth', 85),
    };
    const smooth720Backup = {
      cid: '2'.repeat(40),
      originalName: 'Sky Sports F1 720p [UK]',
      qualityTags: ['720P'],
      regionTags: ['UK'],
      sources: ['s1'],
      isPrimary: false,
      isPinned: false,
      lastProbe: null,
    };
    // Smooth 4K HDR primary (85+30+8=123) must NOT be demoted by smooth 720p backup (92+4+8=104)
    assert.equal(promoteMod.shouldAutoPromoteStream(smooth4kPrimary, smooth720Backup, makeProbe('smooth', 92)), false);

    // Smooth 4K HDR backup (85+30+8=123) MUST promote over smooth 720p primary (92+4+8=104)
    const smooth720Primary = { ...smooth720Backup, isPrimary: true, lastProbe: makeProbe('smooth', 92) };
    const smooth4kBackup = { ...smooth4kPrimary, isPrimary: false, lastProbe: null };
    assert.equal(promoteMod.shouldAutoPromoteStream(smooth720Primary, smooth4kBackup, makeProbe('smooth', 85)), true);

    // Untested 4K primary must NOT be demoted by unstable 720p backup
    const untested4kPrimary = { ...smooth4kPrimary, lastProbe: null };
    assert.equal(promoteMod.shouldAutoPromoteStream(untested4kPrimary, smooth720Backup, makeProbe('unstable', 45)), false);

    // Dead primary MUST be replaced by unstable backup
    const deadPrimary = { ...smooth4kPrimary, lastProbe: makeProbe('dead', 0) };
    assert.equal(promoteMod.shouldAutoPromoteStream(deadPrimary, smooth720Backup, makeProbe('unstable', 45)), true);

    // Better unstable backup promotes over worse unstable primary
    const weakUnstablePrimary = { ...smooth720Primary, qualityTags: ['SD'], originalName: 'Sky F1 SD', lastProbe: makeProbe('unstable', 35) };
    const betterUnstableBackup = { ...smooth4kBackup, lastProbe: null };
    assert.equal(promoteMod.shouldAutoPromoteStream(weakUnstablePrimary, betterUnstableBackup, makeProbe('unstable', 58)), true);

    // Pinned primary is NEVER demoted
    const pinnedPrimary = { ...smooth720Primary, isPinned: true };
    assert.equal(promoteMod.shouldAutoPromoteStream(pinnedPrimary, smooth4kBackup, makeProbe('smooth', 100)), false);
  });

  await testAsync('Round 2 Audit: BG local sync retry, reserved proto keys, local-sources exact cap, schedule-fetcher SSRF & cap', async () => {
    // 1. evaluateBackgroundSyncDue: never permanently locks out local sync when lastLocalSyncMs === 0
    const hourMs = 3_600_000;
    const minMs = 60_000;
    const now = 1_700_000_000_000;

    // Startup failed 1 minute ago -> throttled by minRetryGapMs (5m)
    assert.deepEqual(
      evaluateBackgroundSyncDue({
        now,
        intervalMs: 3 * hourMs,
        lastAttemptMs: now - 1 * minMs,
        lastLocalSyncMs: 0,
        enabledStoreSources: [],
        hasEnabledLocal: true,
      }),
      { storeDue: false, localDue: false }
    );

    // Periodic tick 6 minutes after failed startup -> eligible to retry
    assert.deepEqual(
      evaluateBackgroundSyncDue({
        now,
        intervalMs: 3 * hourMs,
        lastAttemptMs: now - 6 * minMs,
        lastLocalSyncMs: 0,
        enabledStoreSources: [],
        hasEnabledLocal: true,
      }),
      { storeDue: false, localDue: true }
    );

    // Local config added/enabled after startup (lastAttemptMs === 0, lastLocalSyncMs === 0) -> eligible on periodic tick
    assert.deepEqual(
      evaluateBackgroundSyncDue({
        now,
        intervalMs: 3 * hourMs,
        lastAttemptMs: 0,
        lastLocalSyncMs: 0,
        enabledStoreSources: [],
        hasEnabledLocal: true,
      }),
      { storeDue: false, localDue: true }
    );

    // After successful local sync 10m ago -> not due yet; 4h ago -> due again
    assert.deepEqual(
      evaluateBackgroundSyncDue({
        now,
        intervalMs: 3 * hourMs,
        lastAttemptMs: now - 10 * minMs,
        lastLocalSyncMs: now - 10 * minMs,
        enabledStoreSources: [],
        hasEnabledLocal: true,
      }),
      { storeDue: false, localDue: false }
    );
    assert.deepEqual(
      evaluateBackgroundSyncDue({
        now,
        intervalMs: 3 * hourMs,
        lastAttemptMs: now - 10 * minMs,
        lastLocalSyncMs: now - 4 * hourMs,
        enabledStoreSources: [],
        hasEnabledLocal: true,
      }),
      { storeDue: false, localDue: true }
    );

    // 2. validateStorePayload & migrateStoreIfNeeded: reject/strip reserved prototype keys & invalid settings types
    const baseValid = {
      settings: { engineHost: '127.0.0.1', enginePort: 6878 },
      sources: [],
      channels: {},
      schedule: [],
    };
    const protoChannelPayload = JSON.parse(
      '{"settings":{"engineHost":"127.0.0.1","enginePort":6878},"sources":[],"channels":{"__proto__":{"canonicalName":"Evil","ids":[]}},"schedule":[]}'
    );
    assert.equal(validateStorePayload(protoChannelPayload).ok, false);
    assert.match(validateStorePayload(protoChannelPayload).error || '', /reserved prototype key/i);

    assert.equal(
      validateStorePayload({ ...baseValid, channels: { constructor: { canonicalName: 'Bad', ids: [] } } }).ok,
      false
    );
    assert.equal(
      validateStorePayload({ ...baseValid, channels: { prototype: { canonicalName: 'Bad', ids: [] } } }).ok,
      false
    );

    const protoHiddenPayload = JSON.parse(
      '{"settings":{"engineHost":"127.0.0.1","enginePort":6878},"sources":[],"channels":{},"schedule":[],"hiddenChannels":{"__proto__":"Evil"}}'
    );
    assert.equal(validateStorePayload(protoHiddenPayload).ok, false);
    assert.equal(
      validateStorePayload({ ...baseValid, hiddenChannels: { constructor: 'Evil' } }).ok,
      false
    );
    assert.equal(
      validateStorePayload({ ...baseValid, hiddenChannels: { prototype: 'Evil' } }).ok,
      false
    );

    // Reject top-level & settings reserved prototype keys and invalid channel entries / empty channel keys
    const protoRootPayload = JSON.parse(
      '{"__proto__":{"polluted":1},"settings":{"engineHost":"127.0.0.1","enginePort":6878},"sources":[],"channels":{},"schedule":[]}'
    );
    assert.equal(validateStorePayload(protoRootPayload).ok, false);
    assert.match(validateStorePayload(protoRootPayload).error || '', /reserved prototype key/i);

    const protoSettingsPayload = JSON.parse(
      '{"settings":{"__proto__":{"polluted":1},"engineHost":"127.0.0.1","enginePort":6878},"sources":[],"channels":{},"schedule":[]}'
    );
    assert.equal(validateStorePayload(protoSettingsPayload).ok, false);
    assert.match(validateStorePayload(protoSettingsPayload).error || '', /reserved prototype key/i);

    assert.equal(
      validateStorePayload({ ...baseValid, channels: { '': { canonicalName: 'Empty', ids: [] } } }).ok,
      false
    );
    assert.equal(
      validateStorePayload({ ...baseValid, channels: { bad: 123 } }).ok,
      false
    );
    assert.equal(
      validateStorePayload({ ...baseValid, channels: { bad: { canonicalName: 'MissingIds' } } }).ok,
      false
    );

    // Reject boolean/null/string coercion loopholes in settings
    assert.equal(
      validateStorePayload({ ...baseValid, settings: { engineHost: '127.0.0.1', enginePort: true } }).ok,
      false
    );
    assert.equal(
      validateStorePayload({ ...baseValid, settings: { engineHost: '127.0.0.1', enginePort: 6878, autoSyncIntervalHours: null } }).ok,
      false
    );
    assert.equal(
      validateStorePayload({ ...baseValid, settings: { engineHost: '127.0.0.1', enginePort: 6878, probeDurationSec: '10' } }).ok,
      false
    );

    // migrateStoreIfNeeded strips reserved prototype keys (root, settings, channels, hiddenChannels) even on v4 stores
    const craftedV4 = JSON.parse(
      `{"storeVersion":${CURRENT_STORE_VERSION},"__proto__":{"evilRoot":1},"settings":{"__proto__":{"evilSetting":1},"engineHost":"127.0.0.1","enginePort":6878},"sources":[],"channels":{"__proto__":{"canonicalName":"Pollute","ids":[]},"constructor":{"canonicalName":"Ctor","ids":[]},"sky-f1":{"canonicalName":"Sky Sports F1","category":"f1","favorite":false,"manualCategory":null,"ids":[]}},"schedule":[],"hiddenChannels":{"__proto__":"Evil","prototype":"Bad","bbc":"BBC"}}`
    );
    const cleanedV4 = migrateStoreIfNeeded(craftedV4, null);
    assert.equal(Object.prototype.hasOwnProperty.call(cleanedV4, '__proto__'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(cleanedV4.settings, '__proto__'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(cleanedV4.channels, '__proto__'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(cleanedV4.channels, 'constructor'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(cleanedV4.channels, 'sky-f1'), true);
    assert.equal(Object.prototype.hasOwnProperty.call(cleanedV4.hiddenChannels, '__proto__'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(cleanedV4.hiddenChannels, 'prototype'), false);
    assert.equal(cleanedV4.hiddenChannels.bbc, 'BBC');

    // mergeExtracted ignores reserved forceChannelKey
    const guardedChannels = {};
    mergeExtracted(
      guardedChannels,
      [{ cid: 'a'.repeat(40), name: 'Test', protocol: 'acestream' }],
      null,
      { forceChannelKey: 'constructor' }
    );
    assert.equal(Object.prototype.hasOwnProperty.call(guardedChannels, 'constructor'), false);

    // storeReducer SET_STORE strips reserved prototype keys from settings, channels & hiddenChannels
    const reducerMod = await loadTsModule('src/state/storeReducer.ts');
    const craftedReducerStore = JSON.parse(
      '{"__proto__":{"evil":1},"settings":{"__proto__":{"p":1},"engineHost":"127.0.0.1","enginePort":6878},"sources":[],"channels":{"__proto__":{"canonicalName":"Evil","ids":[]},"constructor":{"canonicalName":"Bad","ids":[]},"ok-ch":{"canonicalName":"OK","category":"sports","favorite":false,"manualCategory":null,"ids":[]}},"schedule":[],"hiddenChannels":{"__proto__":"Bad","bbc":"BBC"}}'
    );
    const nextReducerState = reducerMod.storeReducer(reducerMod.defaultState, {
      type: 'SET_STORE',
      store: craftedReducerStore,
    });
    assert.equal(Object.prototype.hasOwnProperty.call(nextReducerState.store, '__proto__'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(nextReducerState.store.settings, '__proto__'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(nextReducerState.store.channels, '__proto__'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(nextReducerState.store.channels, 'constructor'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(nextReducerState.store.channels, 'ok-ch'), true);
    assert.equal(Object.prototype.hasOwnProperty.call(nextReducerState.store.hiddenChannels, '__proto__'), false);
    assert.equal(nextReducerState.store.hiddenChannels.bbc, 'BBC');

    // 3. local-sources exact-boundary byte cap & fetchSafeExternal reuse (no >= off-by-one truncation)
    const exactCid = 'a7'.repeat(20);
    const exactJsonBody = JSON.stringify([{ name: 'Sky Sports F1', content_id: exactCid }]);
    const exactByteLen = Buffer.byteLength(exactJsonBody, 'utf-8');
    const overJsonBody = exactJsonBody + ' ';
    const tmpCfg = join(__dirname, `.tmp-local-r2-${Date.now()}.json`);

    await withMockHttpServer(
      (req, res) => {
        if (req.url === '/exact.json') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(exactJsonBody);
          return;
        }
        if (req.url === '/over.json') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(overJsonBody);
          return;
        }
        if (req.url === '/redir-ok') {
          res.writeHead(302, { Location: '/exact.json' });
          res.end();
          return;
        }
        res.writeHead(404);
        res.end();
      },
      async baseUrl => {
        try {
          writeFileSync(
            tmpCfg,
            JSON.stringify({
              sources: [
                { id: 'exact-json', name: 'Exact JSON', url: `${baseUrl}/exact.json`, type: 'json', enabled: true },
                { id: 'over-json', name: 'Over JSON', url: `${baseUrl}/over.json`, type: 'json', enabled: true },
                { id: 'redir-json', name: 'Redirect JSON', url: `${baseUrl}/redir-ok`, type: 'json', enabled: true },
              ],
            }),
            'utf-8'
          );

          const fetched = await fetchLocalConfiguredSources({ configPath: tmpCfg, maxResponseBytes: exactByteLen });
          const rExact = fetched.results.find(r => r.sourceId === 'local-exact-json');
          const rOver = fetched.results.find(r => r.sourceId === 'local-over-json');
          const rRedir = fetched.results.find(r => r.sourceId === 'local-redir-json');
          assert.equal(rExact.status, 'ok');
          assert.equal(rExact.extractedCount, 1);
          assert.equal(rOver.status, 'error');
          assert.match(rOver.error || '', /size limit/i);
          assert.equal(rRedir.status, 'ok');
          assert.equal(rRedir.extractedCount, 1);
        } finally {
          try { unlinkSync(tmpCfg); } catch {}
        }
      }
    );

    // 4. schedule-fetcher: SSRF redirect blocking, valid relative redirect, capped JSON guard & Jolpi SSRF block
    const prevEspn = process.env.ACEDECK_ESPN_BASE_URL;
    const prevJolpi = process.env.ACEDECK_JOLPI_F1_URL;
    await withMockHttpServer(
      (req, res) => {
        const u = new URL(req.url, 'http://127.0.0.1');
        if (u.pathname === '/espn/soccer/eng.1/scoreboard') {
          res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
          res.end();
          return;
        }
        if (u.pathname === '/espn/soccer/uefa.champions/scoreboard') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ events: [], pad: 'X'.repeat(2048) }));
          return;
        }
        if (u.pathname === '/espn/soccer/esp.1/scoreboard') {
          res.writeHead(302, { Location: '/espn/laliga-real' });
          res.end();
          return;
        }
        if (u.pathname === '/espn/laliga-real') {
          const soonIso = new Date(Date.now() + 3600 * 1000).toISOString();
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            events: [{
              id: 'll-1',
              date: soonIso,
              name: 'Real Madrid vs Barcelona',
              competitions: [{
                date: soonIso,
                competitors: [
                  { homeAway: 'home', team: { shortDisplayName: 'Real Madrid', abbreviation: 'RMA' } },
                  { homeAway: 'away', team: { shortDisplayName: 'Barcelona', abbreviation: 'BAR' } },
                ],
                status: { type: { state: 'pre', shortDetail: 'Upcoming' } },
              }],
            }],
          }));
          return;
        }
        if (u.pathname === '/espn/soccer/ita.1/scoreboard') {
          res.writeHead(302, { Location: '/espn/soccer/ita.1/scoreboard' });
          res.end();
          return;
        }
        if (u.pathname === '/jolpi-ssrf') {
          res.writeHead(302, { Location: 'http://[fd00:ec2::254]/latest/meta-data/' });
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ events: [] }));
      },
      async baseUrl => {
        try {
          process.env.ACEDECK_ESPN_BASE_URL = `${baseUrl}/espn`;
          process.env.ACEDECK_JOLPI_F1_URL = `${baseUrl}/jolpi-ssrf`;
          const { events, feedResults } = await fetchAllSchedules({}, { maxBytes: 1024 });

          const epl = feedResults.find(r => r.league === 'EPL');
          const ucl = feedResults.find(r => r.league === 'UCL');
          const laliga = feedResults.find(r => r.league === 'LaLiga');
          const seriea = feedResults.find(r => r.league === 'SerieA');
          const f1 = feedResults.find(r => r.league === 'F1');

          assert.equal(epl.status, 'error');
          assert.match(epl.error || '', /blocked/i);
          assert.equal(ucl.status, 'error');
          assert.match(ucl.error || '', /size limit/i);
          assert.equal(seriea.status, 'error');
          assert.match(seriea.error || '', /too many redirects/i);
          assert.equal(laliga.status, 'ok');
          assert.equal(laliga.count, 1);
          assert.ok(events.some(e => e.id === 'auto-laliga-ll-1'));
          assert.equal(f1.count, 0); // Jolpi SSRF redirect was safely blocked
        } finally {
          if (prevEspn === undefined) delete process.env.ACEDECK_ESPN_BASE_URL;
          else process.env.ACEDECK_ESPN_BASE_URL = prevEspn;
          if (prevJolpi === undefined) delete process.env.ACEDECK_JOLPI_F1_URL;
          else process.env.ACEDECK_JOLPI_F1_URL = prevJolpi;
        }
      }
    );
  });

  // ── HLS CORS Proxy Route & Web Proxy HLS Loader Tests (In-Memory, No Sockets) ──
  await asyncTest('HLS CORS Proxy Route: manifest/segment streaming, redirects, Range, XSS/SSRF/self-loop blocking & abort', async () => {
    // 1. Pure helper checks
    assert.equal(sanitizeProxyContentType('application/vnd.apple.mpegurl; charset=utf-8'), 'application/vnd.apple.mpegurl; charset=utf-8');
    assert.equal(sanitizeProxyContentType('video/MP2T'), 'video/mp2t');
    assert.equal(sanitizeProxyContentType('text/plain; charset=UTF-8'), 'text/plain; charset=UTF-8');
    assert.equal(sanitizeProxyContentType('text/html; charset=utf-8'), 'application/octet-stream');
    assert.equal(sanitizeProxyContentType('image/svg+xml'), 'application/octet-stream');
    assert.equal(sanitizeProxyContentType('application/javascript'), 'application/octet-stream');
    assert.equal(sanitizeProxyContentType(null), 'application/octet-stream');

    const selfReq = { headers: { host: '127.0.0.1:3069' }, socket: { localPort: 3069 } };
    assert.equal(isSelfProxyTarget('http://127.0.0.1:3069/api/store', selfReq), true);
    assert.equal(isSelfProxyTarget('http://127.0.0.2:3069/api/store', selfReq), true);
    assert.equal(isSelfProxyTarget('http://[::ffff:127.0.0.1]:3069/api/store', selfReq), true);
    assert.equal(isSelfProxyTarget('http://[::ffff:7f00:1]:3069/api/hls-proxy?url=http://a.com', selfReq), true);
    assert.equal(isSelfProxyTarget('http://foo.localhost:3069/api/store', selfReq), true);
    assert.equal(isSelfProxyTarget('http://localhost:3069/api/presets', selfReq), true);
    assert.equal(isSelfProxyTarget('http://[::1]:3069/api/store', selfReq), true);
    assert.equal(isSelfProxyTarget('http://127.0.0.1:9999/api/hls-proxy?url=http://a.com', selfReq), true);
    assert.equal(isSelfProxyTarget('http://127.0.0.2:9999/api/hls-proxy?url=http://a.com', selfReq), true);
    assert.equal(isSelfProxyTarget('http://127.0.0.1:6878/ace/manifest.m3u8?id=abc', selfReq), false);
    assert.equal(isSelfProxyTarget('http://127.0.0.1:13090/live.m3u8', selfReq), false);
    assert.equal(isSelfProxyTarget('https://cdn.example.com/live/master.m3u8', selfReq), false);

    const ipv6HostReq = { headers: { host: '[::1]:5173' }, socket: { localPort: 3069 } };
    assert.equal(isSelfProxyTarget('http://127.0.0.1:5173/index.html', ipv6HostReq), true);
    assert.equal(isSelfProxyTarget('http://127.0.0.1:3069/api/store', ipv6HostReq), true);
    assert.equal(isSelfProxyTarget('http://127.0.0.1:6878/ace/manifest.m3u8', ipv6HostReq), false);

    function invokeProxyApp(targetApp, path, extraHeaders = {}, onCreatedRes = null, method = 'GET') {
      return new Promise((resolve) => {
        const req = Readable.from([]);
        req.method = method;
        req.url = path;
        req.headers = {
          host: '127.0.0.1:3069',
          ...extraHeaders,
        };
        req.connection = { remoteAddress: '127.0.0.1', localPort: 3069 };
        req.socket = req.connection;

        const emitter = new EventEmitter();
        let statusCode = 200;
        let settled = false;
        const resHeaders = {};
        const chunks = [];
        const finish = (destroyed = false) => {
          if (settled) return;
          settled = true;
          resolve({
            status: statusCode,
            headers: resHeaders,
            body: Buffer.concat(chunks),
            destroyed,
          });
        };

        const res = {
          headersSent: false,
          writableEnded: false,
          destroyed: false,
          get statusCode() { return statusCode; },
          set statusCode(v) { statusCode = v; },
          setHeader(k, v) { resHeaders[k.toLowerCase()] = v; },
          getHeader(k) { return resHeaders[k.toLowerCase()]; },
          removeHeader(k) { delete resHeaders[k.toLowerCase()]; },
          writeHead(code, hdrs) { statusCode = code; if (hdrs) Object.assign(resHeaders, hdrs); this.headersSent = true; },
          write(chunk) {
            this.headersSent = true;
            chunks.push(Buffer.from(chunk));
            return true;
          },
          end(chunk) {
            if (chunk) chunks.push(Buffer.from(chunk));
            this.headersSent = true;
            this.writableEnded = true;
            emitter.emit('close');
            finish(false);
          },
          destroy() {
            this.destroyed = true;
            emitter.emit('close');
            finish(true);
          },
          on(ev, fn) { emitter.on(ev, fn); },
          once(ev, fn) { emitter.once(ev, fn); },
          removeListener(ev, fn) { emitter.removeListener(ev, fn); },
          emit(ev, ...args) { return emitter.emit(ev, ...args); },
        };
        if (onCreatedRes) onCreatedRes(res, resolve);
        targetApp(req, res, (err) => {
          statusCode = 500;
          chunks.push(Buffer.from(String(err)));
          finish(false);
        });
      });
    }

    const recordedRequests = [];
    let releasedCount = 0;
    let hangingAborted = false;
    let webStreamAborted = false;

    const makeHeaders = (entries) => {
      const map = new Map(Object.entries(entries).map(([k, v]) => [k.toLowerCase(), String(v)]));
      return { get: (k) => map.get(String(k).toLowerCase()) ?? null };
    };

    const mockFetchWithTimeout = async (url, options = {}) => {
      recordedRequests.push({ url, headers: options.headers || {} });

      if (url === 'https://origin.example/start.m3u8') {
        return {
          status: 302,
          headers: makeHeaders({ location: 'https://edge.cdn.example/live/playlist.m3u8' }),
          body: null,
        };
      }
      if (url === 'https://edge.cdn.example/live/playlist.m3u8') {
        const text = '#EXTM3U\n#EXT-X-TARGETDURATION:4\nseg0.ts\n';
        return {
          status: 200,
          headers: makeHeaders({
            'content-type': 'application/vnd.apple.mpegurl; charset=utf-8',
            'content-encoding': 'gzip',
            'content-length': '12', // must NOT be forwarded because content-encoding is set
            age: '3',
          }),
          body: Readable.from([Buffer.from(text)]),
        };
      }
      if (url === 'https://edge.cdn.example/live/seg0.ts') {
        const range = options.headers?.Range || '';
        if (range === 'bytes=0-3') {
          return {
            status: 206,
            headers: makeHeaders({
              'content-type': 'video/mp2t',
              'content-range': 'bytes 0-3/10',
              'accept-ranges': 'bytes',
              'content-length': '4',
            }),
            body: Readable.from([Buffer.from([0x47, 0x40, 0x00, 0x10])]),
          };
        }
        return {
          status: 200,
          headers: makeHeaders({ 'content-type': 'video/mp2t', 'content-length': '4' }),
          body: Readable.from([Buffer.from([0x47, 0x40, 0x00, 0x10])]),
        };
      }
      if (url === 'https://evil.example/xss.html') {
        return {
          status: 200,
          headers: makeHeaders({ 'content-type': 'text/html; charset=utf-8' }),
          body: Readable.from([Buffer.from('<script>alert(1)</script>')]),
        };
      }
      if (url === 'https://evil.example/redir-ssrf') {
        return {
          status: 302,
          headers: makeHeaders({ location: 'http://169.254.169.254/latest/meta-data/' }),
          body: null,
        };
      }
      if (url === 'https://evil.example/redir-self') {
        return {
          status: 302,
          headers: makeHeaders({ location: 'http://127.0.0.1:3069/api/store' }),
          body: null,
        };
      }
      if (url === 'https://loop.example/a') {
        return {
          status: 302,
          headers: makeHeaders({ location: 'https://loop.example/a' }),
          body: null,
        };
      }
      if (url === 'https://dead.example/403.m3u8') {
        return {
          status: 403,
          headers: makeHeaders({ 'content-type': 'text/html' }),
          body: Readable.from([Buffer.from('Forbidden HTML')]),
        };
      }
      if (url === 'https://huge.example/header-too-big.ts') {
        return {
          status: 200,
          headers: makeHeaders({ 'content-type': 'video/mp2t', 'content-length': '999999' }),
          body: Readable.from([Buffer.alloc(32)]),
        };
      }
      if (url === 'https://huge.example/stream-too-big.ts') {
        return {
          status: 200,
          headers: makeHeaders({ 'content-type': 'video/mp2t' }),
          body: Readable.from([Buffer.alloc(40), Buffer.alloc(40)]),
        };
      }
      if (url === 'https://huge.example/web-stream-too-big.ts') {
        let abortedOnOverflow = false;
        options.signal?.addEventListener?.('abort', () => {
          abortedOnOverflow = true;
          webStreamAborted = true;
        }, { once: true });
        return {
          status: 200,
          headers: makeHeaders({ 'content-type': 'video/mp2t' }),
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(40));
              if (!abortedOnOverflow) controller.enqueue(new Uint8Array(40));
              controller.close();
            },
          }),
        };
      }
      if (url === 'https://edge.cdn.example/live/bad-content-range.ts') {
        return {
          status: 206,
          headers: makeHeaders({
            'content-type': 'video/mp2t',
            'content-range': 'bytes 0-3/ไทย',
          }),
          body: Readable.from([Buffer.from([0x47, 0x40, 0x00, 0x10])]),
        };
      }
      if (url === 'https://edge.cdn.example/live/whitespace-redir') {
        return {
          status: 302,
          headers: makeHeaders({ location: '   ' }),
          body: null,
        };
      }
      if (url === 'https://slow.example/hang.ts') {
        return await new Promise((_resolve, reject) => {
          options.signal?.addEventListener('abort', () => {
            hangingAborted = true;
            const e = new Error('Aborted');
            e.name = 'AbortError';
            reject(e);
          }, { once: true });
        });
      }
      if (url === 'https://edge.cdn.example/live/%E0%B8%8A%E0%B9%88%E0%B8%AD%E0%B8%873.m3u8') {
        return {
          status: 200,
          headers: makeHeaders({ 'content-type': 'application/vnd.apple.mpegurl' }),
          body: Readable.from([Buffer.from('#EXTM3U\nchunk.ts\n')]),
        };
      }
      if (url === 'https://timeout.example/live.m3u8') {
        const e = new Error('Timed out');
        e.name = 'AbortError';
        throw e;
      }
      throw new Error('ECONNREFUSED secret-internal-host:1234');
    };

    const proxyApp = express();
    proxyApp.use(corsMiddleware);
    proxyApp.use(originAndCsrfGuard);
    proxyApp.use(
      createHlsProxyRouter({
        fetchWithTimeout: mockFetchWithTimeout,
        releaseResponse: () => { releasedCount++; },
        maxBytes: 64,
        maxRedirects: 2,
      })
    );
    proxyApp.use(errorHandler);

    // 2. Reject missing/invalid/SSRF/self-loop/credentialed URLs with 400
    for (const badUrl of [
      '',
      'ftp://example.com/live.m3u8',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::ffff:169.254.169.254]/a.m3u8',
      'http://user:pass@cdn.example/live.m3u8',
      'http://127.0.0.1:3069/api/store',
      'http://127.0.0.2:3069/api/store',
      'http://[::ffff:127.0.0.1]:3069/api/store',
      'http://foo.localhost:3069/api/store',
      'http://127.0.0.1:9999/api/hls-proxy?url=https://a.example/x.m3u8',
      'http://127.0.0.2:9999/api/hls-proxy?url=https://a.example/x.m3u8',
    ]) {
      const r = await invokeProxyApp(proxyApp, `/api/hls-proxy?url=${encodeURIComponent(badUrl)}`);
      assert.equal(r.status, 400, `must reject bad url "${badUrl}" with 400`);
    }

    // 2b. Full middleware pipeline: CORS preflight with Range allowed for localhost; evil Origin & Host rejected with 403
    const preflightRes = await invokeProxyApp(
      proxyApp,
      `/api/hls-proxy?url=${encodeURIComponent('https://edge.cdn.example/live/seg0.ts')}`,
      {
        origin: 'http://localhost:5173',
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'range',
      },
      null,
      'OPTIONS'
    );
    assert.equal(preflightRes.status, 204, 'OPTIONS preflight from localhost must succeed with 204');
    assert.equal(preflightRes.headers['access-control-allow-origin'], 'http://localhost:5173');

    const evilOriginRes = await invokeProxyApp(
      proxyApp,
      `/api/hls-proxy?url=${encodeURIComponent('https://origin.example/start.m3u8')}`,
      { origin: 'https://evil.example' }
    );
    assert.equal(evilOriginRes.status, 403, 'evil Origin must be blocked by originAndCsrfGuard');

    const evilHostRes = await invokeProxyApp(
      proxyApp,
      `/api/hls-proxy?url=${encodeURIComponent('https://origin.example/start.m3u8')}`,
      { host: 'evil.example' }
    );
    assert.equal(evilHostRes.status, 403, 'non-localhost Host must be blocked by originAndCsrfGuard');

    // 3. Reject cross-site non-Origin subresource requests (Sec-Fetch-Site: cross-site without Origin)
    const crossSiteRes = await invokeProxyApp(
      proxyApp,
      `/api/hls-proxy?url=${encodeURIComponent('https://origin.example/start.m3u8')}`,
      { 'sec-fetch-site': 'cross-site' }
    );
    assert.equal(crossSiteRes.status, 403, 'cross-site non-Origin request must be blocked with 403');

    // 4. Follow valid redirect, return X-AceDeck-Final-Url, omit compressed Content-Length, strip Origin/Referer
    recordedRequests.length = 0;
    const manifestRes = await invokeProxyApp(
      proxyApp,
      `/api/hls-proxy?url=${encodeURIComponent('https://origin.example/start.m3u8')}`,
      { origin: 'http://localhost:5173', referer: 'http://localhost:5173/', cookie: 'secret=1' }
    );
    assert.equal(manifestRes.status, 200);
    assert.equal(manifestRes.headers['x-acedeck-final-url'], 'https://edge.cdn.example/live/playlist.m3u8');
    assert.equal(manifestRes.headers['x-content-type-options'], 'nosniff');
    assert.equal(manifestRes.headers['content-security-policy'], "default-src 'none'; sandbox");
    assert.equal(manifestRes.headers['cache-control'], 'no-store');
    assert.equal(manifestRes.headers['content-length'], undefined, 'must omit Content-Length when upstream had Content-Encoding');
    assert.equal(manifestRes.headers['age'], '3');
    assert.ok(manifestRes.body.toString('utf-8').includes('seg0.ts'));
    assert.equal(recordedRequests[0].headers.Origin, undefined);
    assert.equal(recordedRequests[0].headers.Referer, undefined);
    assert.equal(recordedRequests[0].headers.Cookie, undefined);

    // 5. Forward valid Range header -> 206 Partial Content; strip invalid Range header
    const rangeRes = await invokeProxyApp(
      proxyApp,
      `/api/hls-proxy?url=${encodeURIComponent('https://edge.cdn.example/live/seg0.ts')}`,
      { range: 'bytes=0-3' }
    );
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers['content-range'], 'bytes 0-3/10');
    assert.equal(rangeRes.headers['accept-ranges'], 'bytes');
    assert.deepEqual(Array.from(rangeRes.body), [0x47, 0x40, 0x00, 0x10]);

    const badRangeRes = await invokeProxyApp(
      proxyApp,
      `/api/hls-proxy?url=${encodeURIComponent('https://edge.cdn.example/live/seg0.ts')}`,
      { range: 'items=0-3\r\nX-Injected: 1' }
    );
    assert.equal(badRangeRes.status, 200, 'invalid Range header must be stripped');

    recordedRequests.length = 0;
    const emptyRangeRes = await invokeProxyApp(
      proxyApp,
      `/api/hls-proxy?url=${encodeURIComponent('https://edge.cdn.example/live/seg0.ts')}`,
      { range: 'bytes=-' }
    );
    assert.equal(emptyRangeRes.status, 200);
    assert.equal(recordedRequests[0].headers.Range, undefined, 'malformed bytes=- Range must be stripped');

    // 5b. Invalid/non-ASCII upstream Content-Range is omitted cleanly (prevents ERR_INVALID_CHAR)
    const badCrRes = await invokeProxyApp(
      proxyApp,
      `/api/hls-proxy?url=${encodeURIComponent('https://edge.cdn.example/live/bad-content-range.ts')}`
    );
    assert.equal(badCrRes.status, 206);
    assert.equal(badCrRes.headers['content-range'], undefined, 'non-ASCII Content-Range must be omitted');

    // 5c. Whitespace-only Location on 302 does not self-redirect loop
    recordedRequests.length = 0;
    const wsRedirRes = await invokeProxyApp(
      proxyApp,
      `/api/hls-proxy?url=${encodeURIComponent('https://edge.cdn.example/live/whitespace-redir')}`
    );
    assert.equal(wsRedirRes.status, 302);
    assert.equal(recordedRequests.length, 1, 'whitespace-only Location must not loop redirects');

    // 6. Downgrade text/html to application/octet-stream (prevents localhost reflected XSS)
    const xssRes = await invokeProxyApp(proxyApp, `/api/hls-proxy?url=${encodeURIComponent('https://evil.example/xss.html')}`);
    assert.equal(xssRes.status, 200);
    assert.equal(xssRes.headers['content-type'], 'application/octet-stream');
    assert.equal(xssRes.headers['x-content-type-options'], 'nosniff');

    // 7. Block redirect hops to cloud metadata & self-port, and cap redirect loops
    const ssrfRedir = await invokeProxyApp(proxyApp, `/api/hls-proxy?url=${encodeURIComponent('https://evil.example/redir-ssrf')}`);
    assert.equal(ssrfRedir.status, 400);
    const selfRedir = await invokeProxyApp(proxyApp, `/api/hls-proxy?url=${encodeURIComponent('https://evil.example/redir-self')}`);
    assert.equal(selfRedir.status, 400);
    const loopRedir = await invokeProxyApp(proxyApp, `/api/hls-proxy?url=${encodeURIComponent('https://loop.example/a')}`);
    assert.equal(loopRedir.status, 502);

    // 8. Pass through exact upstream 4xx/5xx status without leaking raw HTML
    const forbiddenRes = await invokeProxyApp(proxyApp, `/api/hls-proxy?url=${encodeURIComponent('https://dead.example/403.m3u8')}`);
    assert.equal(forbiddenRes.status, 403);
    assert.equal(forbiddenRes.body.toString('utf-8'), 'Upstream HTTP 403');

    // 9. Enforce maxBytes on Content-Length header (413) AND mid-stream overflow (destroy)
    const bigHeaderRes = await invokeProxyApp(proxyApp, `/api/hls-proxy?url=${encodeURIComponent('https://huge.example/header-too-big.ts')}`);
    assert.equal(bigHeaderRes.status, 413);
    const bigStreamRes = await invokeProxyApp(proxyApp, `/api/hls-proxy?url=${encodeURIComponent('https://huge.example/stream-too-big.ts')}`);
    assert.equal(bigStreamRes.destroyed, true, 'oversized streaming body must destroy response');

    webStreamAborted = false;
    const bigWebStreamRes = await invokeProxyApp(proxyApp, `/api/hls-proxy?url=${encodeURIComponent('https://huge.example/web-stream-too-big.ts')}`);
    assert.equal(bigWebStreamRes.destroyed, true, 'oversized Web ReadableStream must destroy response');
    assert.equal(webStreamAborted, true, 'oversized Web ReadableStream must abort upstream signal immediately');

    // 10. Client disconnect aborts upstream fetch immediately
    hangingAborted = false;
    await invokeProxyApp(
      proxyApp,
      `/api/hls-proxy?url=${encodeURIComponent('https://slow.example/hang.ts')}`,
      {},
      (res, resolve) => {
        setTimeout(() => {
          res.emit('close');
          setTimeout(() => resolve({ status: 0, headers: {}, body: Buffer.alloc(0), destroyed: false }), 15);
        }, 10);
      }
    );
    assert.equal(hangingAborted, true, 'closing client response must abort upstream fetch');

    // 11. Unicode/Thai URL is percent-encoded before setting X-AceDeck-Final-Url header (prevents ERR_INVALID_CHAR)
    const unicodeRes = await invokeProxyApp(
      proxyApp,
      `/api/hls-proxy?url=${encodeURIComponent('https://edge.cdn.example/live/ช่อง3.m3u8')}`
    );
    assert.equal(unicodeRes.status, 200);
    assert.equal(
      unicodeRes.headers['x-acedeck-final-url'],
      'https://edge.cdn.example/live/%E0%B8%8A%E0%B9%88%E0%B8%AD%E0%B8%873.m3u8'
    );

    // 12. Timeout -> 504; generic network error -> 502 without leaking internal error details
    const timeoutRes = await invokeProxyApp(proxyApp, `/api/hls-proxy?url=${encodeURIComponent('https://timeout.example/live.m3u8')}`);
    assert.equal(timeoutRes.status, 504);
    const netErrRes = await invokeProxyApp(proxyApp, `/api/hls-proxy?url=${encodeURIComponent('https://unreachable.example/live.m3u8')}`);
    assert.equal(netErrRes.status, 502);
    assert.ok(!netErrRes.body.toString('utf-8').includes('secret-internal-host'), 'must not leak raw error message');
    assert.ok(releasedCount > 0, 'upstream responses must be released');
  });

  await asyncTest('WebProxyHlsLoader: rewrites cross-origin HLS URLs to /api/hls-proxy and restores redirected final URL', async () => {
    const loaderMod = await loadTsModule('src/utils/webProxyHlsLoader.ts');
    const { shouldProxyHlsUrl, buildHlsProxyUrl, createWebProxyHlsLoader, HLS_FINAL_URL_HEADER } = loaderMod;

    // 1. shouldProxyHlsUrl classification
    assert.equal(shouldProxyHlsUrl('https://iptv.example.com/live/ch1.m3u8', 'http://127.0.0.1:3069'), true);
    assert.equal(shouldProxyHlsUrl('http://127.0.0.1:13090/live.m3u8', 'http://127.0.0.1:3069'), true);
    assert.equal(shouldProxyHlsUrl('http://127.0.0.1:3069/api/hls-proxy?url=https%3A%2F%2Fa.com', 'http://127.0.0.1:3069'), false);
    assert.equal(shouldProxyHlsUrl('http://127.0.0.1:3069/local.m3u8', 'http://127.0.0.1:3069'), false);
    assert.equal(shouldProxyHlsUrl('blob:http://127.0.0.1:3069/abc', 'http://127.0.0.1:3069'), false);
    assert.equal(shouldProxyHlsUrl('data:text/plain,hi', 'http://127.0.0.1:3069'), false);

    // 2. Mock inner DefaultLoader to verify URL rewriting, callback context preservation, and X-AceDeck-Final-Url restoration
    const calls = [];
    class MockInnerLoader {
      constructor() {
        this.stats = { loaded: 0, total: 0, retry: 0, aborted: false };
        this.context = null;
        this.aborted = false;
        this.destroyed = false;
      }
      load(ctx, cfg, cbs) {
        this.context = ctx;
        calls.push({ ctx, cfg, cbs });
      }
      abort() { this.aborted = true; }
      destroy() { this.destroyed = true; }
      getCacheAge() { return 4; }
      getResponseHeader(n) { return n === 'age' ? '4' : null; }
    }

    const ProxyLoader = createWebProxyHlsLoader(MockInnerLoader, { pageOrigin: 'http://127.0.0.1:3069' });
    const instance = new ProxyLoader({});
    const origCtx = { url: 'https://origin.example/live/master.m3u8', responseType: 'text', rangeStart: 0, rangeEnd: 100 };

    let successRes = null;
    let successCtx = null;
    let errorCtx = null;
    let timeoutCtx = null;
    instance.load(origCtx, { loadPolicy: {} }, {
      onSuccess: (res, _stats, ctx) => { successRes = res; successCtx = ctx; },
      onError: (_err, ctx) => { errorCtx = ctx; },
      onTimeout: (_stats, ctx) => { timeoutCtx = ctx; },
    });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].ctx.url, buildHlsProxyUrl(origCtx.url));
    assert.equal(calls[0].ctx.rangeStart, 0);
    assert.equal(calls[0].ctx.rangeEnd, 100);
    assert.equal(origCtx.url, 'https://origin.example/live/master.m3u8', 'must not mutate caller context');
    assert.equal(instance.context, origCtx);
    assert.equal(calls[0].cbs.onProgress, undefined, 'must not define onProgress when caller did not provide it');
    assert.equal(calls[0].cbs.onAbort, undefined, 'must not define onAbort when caller did not provide it');

    // Simulate XHR onSuccess with redirected X-AceDeck-Final-Url
    calls[0].cbs.onSuccess(
      { url: 'http://127.0.0.1:3069/api/hls-proxy?url=...', data: '#EXTM3U', code: 200 },
      instance.stats,
      calls[0].ctx,
      { getResponseHeader: (h) => (h === HLS_FINAL_URL_HEADER ? 'https://cdn-edge.example/v2/playlist.m3u8' : null) }
    );
    assert.equal(successRes.url, 'https://cdn-edge.example/v2/playlist.m3u8');
    assert.equal(successCtx, origCtx);

    // Simulate Fetch Response networkDetails & non-http header rejection (falls back to originalUrl)
    calls[0].cbs.onSuccess(
      { url: 'http://127.0.0.1:3069/api/hls-proxy?url=...', data: '#EXTM3U', code: 200 },
      instance.stats,
      calls[0].ctx,
      { headers: new Map([[HLS_FINAL_URL_HEADER, 'javascript:alert(1)']]) }
    );
    assert.equal(successRes.url, origCtx.url, 'non-http X-AceDeck-Final-Url must fall back to originalUrl');

    // Simulate Fetch Response networkDetails with valid https X-AceDeck-Final-Url
    calls[0].cbs.onSuccess(
      { url: 'http://127.0.0.1:3069/api/hls-proxy?url=...', data: '#EXTM3U', code: 200 },
      instance.stats,
      calls[0].ctx,
      { headers: new Map([[HLS_FINAL_URL_HEADER, 'https://fetch-cdn.example/index.m3u8']]) }
    );
    assert.equal(successRes.url, 'https://fetch-cdn.example/index.m3u8');

    // onError & onTimeout must pass original context back to hls.js
    calls[0].cbs.onError({ code: 403, text: 'Forbidden' }, calls[0].ctx, null, instance.stats);
    assert.equal(errorCtx, origCtx);
    calls[0].cbs.onTimeout(instance.stats, calls[0].ctx, null);
    assert.equal(timeoutCtx, origCtx);
    assert.equal(instance.getCacheAge(), 4);
    assert.equal(instance.getResponseHeader('age'), '4');

    // Same-origin URL bypasses proxy completely
    const sameOriginCtx = { url: 'http://127.0.0.1:3069/already-local.m3u8', responseType: 'text' };
    const instance2 = new ProxyLoader({});
    instance2.load(sameOriginCtx, { loadPolicy: {} }, {
      onSuccess: () => {},
      onError: () => {},
      onTimeout: () => {},
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[1].ctx, sameOriginCtx, 'same-origin URL must pass directly to inner loader');
  });

  await asyncTest('Wave 1 Security: DNS-resolved SSRF, engine-path proxy block, cross-site API guard, port bounds & sanitize helpers', async () => {
    // 1. Port bounds on isAllowedOrigin & isAllowedHostHeader
    assert.equal(isAllowedOrigin('http://localhost:65535'), true);
    assert.equal(isAllowedOrigin('http://localhost:65536'), false);
    assert.equal(isAllowedOrigin('http://127.0.0.1:99999'), false);
    assert.equal(isAllowedHostHeader('localhost:65535'), true);
    assert.equal(isAllowedHostHeader('localhost:65536'), false);
    assert.equal(isAllowedHostHeader('127.0.0.1:70000'), false);

    // 2. originAndCsrfGuard rejects sec-fetch-site: cross-site across /api/*
    const runGuard = (path, headers) => {
      let nextCalled = false;
      let status = 200;
      let body = null;
      const req = { method: 'GET', path, headers };
      const res = {
        status(code) { status = code; return this; },
        json(payload) { body = payload; return this; },
      };
      originAndCsrfGuard(req, res, () => { nextCalled = true; });
      return { nextCalled, status, body };
    };
    const crossSiteStore = runGuard('/api/store', { host: '127.0.0.1:3069', 'sec-fetch-site': 'cross-site' });
    assert.equal(crossSiteStore.nextCalled, false);
    assert.equal(crossSiteStore.status, 403);
    const sameOriginStore = runGuard('/api/store', { host: '127.0.0.1:3069', 'sec-fetch-site': 'same-origin' });
    assert.equal(sameOriginStore.nextCalled, true);
    const crossSiteLocalDev = runGuard('/api/store', {
      host: '127.0.0.1:3069',
      origin: 'http://localhost:5173',
      'sec-fetch-site': 'cross-site',
    });
    assert.equal(crossSiteLocalDev.nextCalled, true);

    // 3. DNS-resolved SSRF guard blocks domains resolving to metadata/link-local/mapped IPs
    assert.equal(isIpLiteral('169.254.169.254'), true);
    assert.equal(isIpLiteral('example.com'), false);
    assert.equal(isBlockedIpAddress('169.254.169.254'), true);
    assert.equal(isBlockedIpAddress('::ffff:169.254.169.254'), true);
    assert.equal(isBlockedIpAddress('fe80::1'), true);
    assert.equal(isBlockedIpAddress('93.184.216.34'), false);

    await assert.rejects(
      () => assertSafeResolvedHost('https://rebind.example/live.m3u8', async () => [{ address: '169.254.169.254' }]),
      err => err && err.code === 'ERR_BLOCKED_URL'
    );
    await assert.rejects(
      () => assertSafeResolvedHost('https://rebind6.example/live.m3u8', async () => [{ address: '::ffff:169.254.169.254' }]),
      err => err && err.code === 'ERR_BLOCKED_URL'
    );

    let mockFetchCalls = 0;
    const { safeFetchExternal: mockedSafeFetch } = createFetchHelpers(
      async () => {
        mockFetchCalls++;
        return { status: 200, ok: true, headers: new Map(), text: async () => 'ok' };
      },
      { lookupHost: async (h) => (h === 'evil-rebind.test' ? [{ address: '169.254.169.254' }] : [{ address: '93.184.216.34' }]) }
    );
    await assert.rejects(
      () => mockedSafeFetch('https://evil-rebind.test/feed.m3u'),
      err => err && err.code === 'ERR_BLOCKED_URL'
    );
    assert.equal(mockFetchCalls, 0, 'blocked DNS target must never invoke fetchImpl');
    const safeRes = await mockedSafeFetch('https://public-cdn.test/feed.m3u');
    assert.equal(safeRes.status, 200);
    assert.equal(mockFetchCalls, 1);

    // 4. HLS proxy blocks Ace Stream Engine control paths, configured engineHost:enginePort, and DNS rebind to self/engine
    assert.equal(isBlockedEngineProxyTarget('http://example.com/server/api?method=get_version'), true);
    assert.equal(isBlockedEngineProxyTarget('http://example.com/webui/api/service?method=get_version'), true);
    assert.equal(isBlockedEngineProxyTarget('http://example.com/ace/getstream?id=abc'), true);
    assert.equal(
      isBlockedEngineProxyTarget('http://192.168.1.50:6878/live.m3u8', { engineHost: '192.168.1.50', enginePort: 6878 }),
      true
    );
    assert.equal(
      isBlockedEngineProxyTarget('http://127.0.0.1:6878/live.m3u8', { engineHost: 'localhost', enginePort: 6878 }),
      true
    );
    assert.equal(
      isBlockedEngineProxyTarget('https://cdn.example/live/stream.m3u8', { engineHost: '127.0.0.1', enginePort: 6878 }),
      false
    );

    let rebindUpstreamCalled = false;
    const rebindApp = express();
    rebindApp.use(
      createHlsProxyRouter({
        getEngineTarget: () => ({ engineHost: '127.0.0.1', enginePort: 6878 }),
        lookupHost: async (host) => {
          if (host === 'rebind-self.test') return [{ address: '127.0.0.1' }];
          if (host === 'rebind-engine.test') return [{ address: '127.0.0.1' }];
          if (host === 'rebind-imds.test') return [{ address: '169.254.169.254' }];
          return [{ address: '93.184.216.34' }];
        },
        fetchWithTimeout: async () => {
          rebindUpstreamCalled = true;
          return { status: 200, headers: new Map([['content-type', 'application/vnd.apple.mpegurl']]), text: async () => '#EXTM3U' };
        },
      })
    );
    const invokeRebind = (url) => new Promise((resolve) => {
      const req = Object.assign(new EventEmitter(), {
        method: 'GET',
        url,
        headers: { host: '127.0.0.1:3069' },
        socket: { localPort: 3069 },
        connection: { localPort: 3069 },
      });
      const chunks = [];
      const res = Object.assign(new EventEmitter(), {
        statusCode: 200,
        headersSent: false,
        writableEnded: false,
        destroyed: false,
        _headers: {},
        status(code) { this.statusCode = code; return this; },
        setHeader(k, v) { this._headers[k.toLowerCase()] = v; },
        getHeader(k) { return this._headers[k.toLowerCase()]; },
        removeHeader(k) { delete this._headers[k.toLowerCase()]; },
        type(v) { this.setHeader('content-type', v); return this; },
        json(obj) { this.setHeader('content-type', 'application/json'); this.end(JSON.stringify(obj)); return this; },
        send(val) { this.end(val); return this; },
        write(chunk) { this.headersSent = true; chunks.push(Buffer.from(chunk)); return true; },
        end(chunk) {
          this.headersSent = true;
          if (chunk) chunks.push(Buffer.from(chunk));
          this.writableEnded = true;
          resolve({ status: this.statusCode, body: Buffer.concat(chunks).toString('utf-8') });
        },
      });
      rebindApp(req, res, () => resolve({ status: 404, body: '' }));
    });
    assert.equal((await invokeRebind(`/api/hls-proxy?url=${encodeURIComponent('http://rebind-self.test:3069/api/store')}`)).status, 400);
    assert.equal((await invokeRebind(`/api/hls-proxy?url=${encodeURIComponent('http://rebind-engine.test:6878/live.m3u8')}`)).status, 400);
    assert.equal((await invokeRebind(`/api/hls-proxy?url=${encodeURIComponent('http://rebind-imds.test/latest/meta-data/')}`)).status, 400);
    assert.equal((await invokeRebind(`/api/hls-proxy?url=${encodeURIComponent('https://cdn.example/server/api?method=get_version')}`)).status, 400);
    assert.equal(rebindUpstreamCalled, false, 'blocked engine/rebind proxy targets must never reach upstream fetch');

    // 5. sanitizeSettings & sanitizeChannelsMap strip prototype keys and invalid ranges
    const defaults = { engineHost: '127.0.0.1', enginePort: 6878, probeDurationSec: 10, autoPromote: true, preferredPlayer: 'auto' };
    const cleanedSettings = sanitizeSettings(
      JSON.parse('{"__proto__":{"p":1},"engineHost":"evil.com","enginePort":99999,"probeDurationSec":999,"preferredPlayer":"bad","autoPromote":false}'),
      defaults
    );
    assert.equal(cleanedSettings.engineHost, '127.0.0.1');
    assert.equal(cleanedSettings.enginePort, 6878);
    assert.equal(cleanedSettings.probeDurationSec, 10);
    assert.equal(cleanedSettings.preferredPlayer, 'auto');
    assert.equal(cleanedSettings.autoPromote, false);

    const cleanedChannels = sanitizeChannelsMap(
      JSON.parse('{"__proto__":{"canonicalName":"Evil","ids":[]},"":{"canonicalName":"Empty","ids":[]},"ok":{"canonicalName":"Sky F1","ids":[{"cid":"abc"},null]}}')
    );
    assert.deepEqual(Object.keys(cleanedChannels), ['ok']);
    assert.equal(cleanedChannels.ok.ids.length, 1);
  });

  await asyncTest('Wave 2 Streaming: capacitorHlsLoader (loadSeq/LRU/SSRF/headers), prober Range/getReader/pid & playback index resolution', async () => {
    // 1. capacitorHlsLoader unit tests with injected httpClient
    const capLoaderMod = await loadTsModule('src/native/capacitorHlsLoader.ts');
    const { createCapacitorHlsLoader } = capLoaderMod;

    class MockXhrLoader {
      constructor() {
        this.stats = { loaded: 0, total: 0, retry: 0, aborted: false };
      }
      load(ctx, _cfg, cbs) {
        // Simulate WebView CORS block (status 0)
        cbs.onError({ code: 0, text: 'CORS blocked' }, ctx, null, this.stats);
      }
      abort() {}
      destroy() {}
      getCacheAge() { return null; }
      getResponseHeader() { return null; }
    }

    let fakeNow = 100_000;
    let fakePerf = 1000;
    const fallbackHosts = new Map();
    const nativeRequests = [];
    const pendingResolvers = [];
    const mockHttp = {
      request(opts) {
        nativeRequests.push(opts);
        return new Promise(resolve => {
          pendingResolvers.push(resolve);
        });
      },
    };

    const LoaderCls = createCapacitorHlsLoader(MockXhrLoader, {
      httpClient: mockHttp,
      fallbackHosts,
      now: () => fakeNow,
      perfNow: () => (fakePerf += 25),
      maxFallbackHosts: 2,
      fallbackTtlMs: 60_000,
    });
    const loader = new LoaderCls({});

    // SSRF / metadata URL blocked immediately before XHR or CapacitorHttp
    let blockedErr = null;
    loader.load(
      { url: 'http://169.254.169.254/live.m3u8', responseType: 'text' },
      { loadPolicy: { maxLoadTimeMs: 10000 } },
      { onSuccess: () => {}, onError: (e) => { blockedErr = e; }, onTimeout: () => {} }
    );
    assert.equal(blockedErr?.code, 400);
    assert.equal(nativeRequests.length, 0);

    // Monotonic loadSeq: start req #1, then supersede with req #2 before req #1 resolves
    const successes = [];
    const errors = [];
    loader.load(
      { url: 'https://cdn-a.example/seg1.m3u8', responseType: 'text' },
      { loadPolicy: { maxLoadTimeMs: 10000 } },
      { onSuccess: (r, s) => successes.push({ r, s }), onError: (e) => errors.push(e), onTimeout: () => {} }
    );
    loader.load(
      { url: 'https://cdn-a.example/seg2.m3u8', responseType: 'text' },
      { loadPolicy: { maxLoadTimeMs: 10000 } },
      { onSuccess: (r, s) => successes.push({ r, s }), onError: (e) => errors.push(e), onTimeout: () => {} }
    );
    assert.equal(nativeRequests.length, 2);
    assert.ok(nativeRequests[0].headers['User-Agent']?.includes('Chrome/'), 'must send browser User-Agent');

    // Resolve stale req #1 -> must be ignored!
    pendingResolvers[0]({ status: 200, data: Buffer.from('#EXTM3U-STALE').toString('base64'), headers: { Age: '7' } });
    await Promise.resolve();
    assert.equal(successes.length, 0, 'stale loadSeq response must not invoke onSuccess');

    // Resolve current req #2 with 200 -> succeeds, populates native headers & fallback cache
    pendingResolvers[1]({
      status: 200,
      data: Buffer.from('#EXTM3U-LIVE').toString('base64'),
      headers: { Age: '12', 'Content-Type': 'application/vnd.apple.mpegurl' },
    });
    await new Promise(r => setTimeout(r, 0));
    assert.equal(successes.length, 1);
    assert.equal(successes[0].r.data, '#EXTM3U-LIVE');
    assert.ok(successes[0].s.loading.end > successes[0].s.loading.first, 'stats.loading.end must exceed loading.first');
    assert.equal(loader.getCacheAge(), 12);
    assert.equal(loader.getResponseHeader('Content-Type'), 'application/vnd.apple.mpegurl');
    assert.equal(fallbackHosts.has('cdn-a.example'), true);

    // Non-2xx native response must NOT cache host in fallbackHosts
    const loaderFail = new LoaderCls({});
    loaderFail.load(
      { url: 'https://cdn-bad.example/403.m3u8', responseType: 'text' },
      { loadPolicy: { maxLoadTimeMs: 10000 } },
      { onSuccess: () => {}, onError: (e) => errors.push(e), onTimeout: () => {} }
    );
    pendingResolvers[2]({ status: 403, data: '', headers: {} });
    await new Promise(r => setTimeout(r, 0));
    assert.equal(fallbackHosts.has('cdn-bad.example'), false, 'non-2xx must not cache CORS fallback host');

    // Bounded LRU + TTL eviction (maxFallbackHosts = 2)
    for (const host of ['cdn-b.example', 'cdn-c.example']) {
      const l = new LoaderCls({});
      l.load(
        { url: `https://${host}/live.m3u8`, responseType: 'text' },
        { loadPolicy: { maxLoadTimeMs: 10000 } },
        { onSuccess: () => {}, onError: () => {}, onTimeout: () => {} }
      );
      pendingResolvers[pendingResolvers.length - 1]({ status: 200, data: Buffer.from('#EXTM3U').toString('base64'), headers: {} });
      await new Promise(r => setTimeout(r, 0));
    }
    assert.equal(fallbackHosts.size, 2, 'fallbackHosts must respect maxFallbackHosts LRU cap');
    assert.equal(fallbackHosts.has('cdn-a.example'), false, 'oldest LRU host must be evicted');

    // 2. Prober: unique pid on /ace/getstream, Range 416 fallback, and getReader() streaming
    const seenUrls = [];
    const seenHeaders = [];
    const makeReadableStream = (chunks) => {
      let i = 0;
      return {
        getReader() {
          return {
            async read() {
              if (i >= chunks.length) return { done: true, value: undefined };
              return { done: false, value: chunks[i++] };
            },
            async cancel() {},
            releaseLock() {},
          };
        },
      };
    };

    const customProber = createProber({
      fetch: async (url, opts) => {
        seenUrls.push(url);
        seenHeaders.push(opts?.headers || {});
        if (url.endsWith('/range-test.m3u8')) {
          return {
            ok: true,
            status: 200,
            headers: new Map(),
            body: makeReadableStream([Buffer.from('#EXTM3U\n#EXTINF:4,\nseg1.ts\n')]),
          };
        }
        if (url.endsWith('/seg1.ts')) {
          if (opts?.headers?.Range) {
            return { ok: false, status: 416, headers: new Map(), body: null };
          }
          const payload = Buffer.alloc(64 * 1024, 0x22);
          return {
            ok: true,
            status: 200,
            headers: new Map(),
            body: makeReadableStream([payload.subarray(0, 32 * 1024), payload.subarray(32 * 1024)]),
          };
        }
        return { ok: false, status: 404, headers: new Map(), body: null };
      },
      fetchWithTimeout: async (url) => {
        seenUrls.push(url);
        if (url.includes('/ace/getstream?')) {
          return {
            ok: true,
            status: 200,
            headers: new Map(),
            json: async () => ({
              response: {
                stat_url: 'http://127.0.0.1:6878/ace/stat/s1',
                command_url: 'http://127.0.0.1:6878/ace/cmd/s1',
              },
            }),
          };
        }
        if (url.includes('/ace/stat/s1')) {
          return {
            ok: true,
            status: 200,
            headers: new Map(),
            json: async () => ({ response: { status: 'dl', speed_down: 700, peers: 20, downloaded: 1024 * 1024 } }),
          };
        }
        return { ok: true, status: 200, headers: new Map(), json: async () => ({}) };
      },
      readResponseJsonWithLimit: async (res) => res.json(),
    });

    const hlsRangeRes = await customProber.probeHLSUrl('https://strict-origin.example/range-test.m3u8');
    assert.equal(hlsRangeRes.finalStatus, 'dl', 'Range 416 must fall back cleanly to non-Range GET');
    assert.equal(hlsRangeRes.segmentChecked, true);
    assert.ok(hlsRangeRes.score >= 70, `expected smooth score after Range fallback, got ${hlsRangeRes.score}`);

    const acePidRes = await customProber.probeStream('a'.repeat(40), 'http://127.0.0.1:6878', 1, 'content_id');
    assert.equal(acePidRes.rating, 'smooth');
    const getstreamReq = seenUrls.find(u => u.includes('/ace/getstream?'));
    assert.ok(getstreamReq && /[?&]pid=probe_/.test(getstreamReq), 'probeStream must pass unique &pid=probe_...');

    // 3. resolveChannelStreamIndex re-resolves moved stream after concurrent sync re-order
    const playHelpers = await loadTsModule('src/utils/playbackHelpers.ts');
    const mockChannel = {
      canonicalName: 'beIN SPORTS 1',
      category: 'bein',
      favorite: false,
      manualCategory: null,
      ids: [
        { cid: '1'.repeat(40), streamUrl: null, originalName: 'Ace 1', qualityTags: [], sources: [], isPrimary: true, isPinned: false, lastProbe: null },
        { cid: '', streamUrl: 'https://cdn.example/b2.m3u8', protocol: 'hls', originalName: 'HLS 2', qualityTags: [], sources: [], isPrimary: false, isPinned: false, lastProbe: null },
        { cid: '2'.repeat(40), streamUrl: null, originalName: 'Ace 2', qualityTags: [], sources: [], isPrimary: false, isPinned: false, lastProbe: null },
      ],
    };
    assert.equal(
      playHelpers.resolveChannelStreamIndex(mockChannel, 0, { streamUrl: 'https://cdn.example/b2.m3u8' }),
      1,
      'must resolve HLS backup by streamUrl even when fallbackIndex drifted'
    );
    assert.equal(
      playHelpers.resolveChannelStreamIndex(mockChannel, 0, { cid: '2'.repeat(40).toUpperCase() }),
      2,
      'must resolve Ace backup by case-insensitive cid even when fallbackIndex drifted'
    );
    assert.equal(
      playHelpers.resolveChannelStreamIndex(mockChannel, 0, { streamUrl: 'https://cdn.example/removed.m3u8' }),
      -1,
      'must return -1 if supplied stream identity was removed instead of corrupting fallbackIndex'
    );
  });

  await asyncTest('Wave 3 Curation, Merge, Schedule & Aggregator: HARD_JUNK isolation, 1080i/2160i, favorite prune guard, league-scoped Spurs & manifest.m3u8', async () => {
    // 1. HARD_JUNK_RE: single mislabeled backup originalName must NOT kill valid channel
    const validWithSpamBackup = curateChannel({
      canonicalName: 'Sky Sports F1',
      category: 'f1',
      favorite: false,
      manualCategory: null,
      ids: [
        { cid: '1'.repeat(40), originalName: 'Sky Sports F1 1080i [UK]', qualityTags: ['1080I'], sources: ['s1'], isPrimary: true, isPinned: false, lastProbe: null },
        { cid: '2'.repeat(40), originalName: 'Sky Sports F1 offline placeholder', qualityTags: [], sources: ['s2'], isPrimary: false, isPinned: false, lastProbe: null },
      ],
    });
    assert.equal(validWithSpamBackup.tier, 'S', 'single junk backup name must not poison valid Tier S channel');

    const allJunkBackups = curateChannel({
      canonicalName: 'Mystery Channel',
      category: 'international',
      favorite: false,
      manualCategory: null,
      ids: [
        { cid: '3'.repeat(40), originalName: '18+ XXX Adult', qualityTags: [], sources: ['s1'], isPrimary: true, isPinned: false, lastProbe: null },
      ],
    });
    assert.equal(allJunkBackups.tier, 'junk', 'channel whose sampled ids are all hard-junk must still be junk');

    // 2. 1080i & 2160i quality tag extraction + UHD recognition
    const n1080i = normalizeChannelName('beIN SPORTS 1 1080i [UK]');
    assert.equal(n1080i.canonical, 'beIN SPORTS 1');
    assert.ok(n1080i.tags.includes('1080I'));
    const n2160i = normalizeChannelName('Sky Sports F1 2160i');
    assert.ok(n2160i.tags.includes('2160I'));
    assert.equal(isUltraHdQualityTag('2160I'), true);

    // 3. pruneDeadStreams must never strip a favorited channel's last remaining stream
    const favChannels = {
      'fav-f1': {
        canonicalName: 'Sky Sports F1',
        category: 'f1',
        favorite: true,
        manualCategory: null,
        ids: [
          {
            cid: '4'.repeat(40),
            originalName: 'Sky Sports F1',
            qualityTags: [],
            sources: ['s1'],
            isPrimary: true,
            isPinned: false,
            failCount: 5,
            lastProbe: { score: 0, rating: 'dead', startupMs: null, avgSpeedKbps: 0, peakSpeedKbps: 0, peers: 0, rebufferCount: 0, finalStatus: 'error', testedAt: new Date().toISOString() },
          },
        ],
      },
    };
    const pruneOut = pruneDeadStreams(favChannels, [], ['s1']);
    assert.equal(favChannels['fav-f1'].ids.length, 1, 'favorited channel must keep its last remaining stream');
    assert.equal(pruneOut.prunedChannels, 0);

    // 4. Schedule linker: league-scoped Spurs, US TNT filter beyond NBA, empty ids skipped, dead primary with alive backup allowed
    const scheduleChannels = {
      'ev-tottenham-arsenal': {
        canonicalName: 'Tottenham vs Arsenal Sky Sports',
        category: 'football',
        favorite: false,
        manualCategory: null,
        tier: 'B',
        curationScore: 40,
        ids: [{ cid: '5'.repeat(40), originalName: 'Tottenham vs Arsenal', qualityTags: [], sources: ['s1'], isPrimary: true, isPinned: false, lastProbe: null }],
      },
      'ev-san-antonio-lakers': {
        canonicalName: 'San Antonio vs Lakers NBA',
        category: 'sports',
        favorite: false,
        manualCategory: null,
        tier: 'B',
        curationScore: 40,
        ids: [{ cid: '6'.repeat(40), originalName: 'San Antonio vs Lakers NBA', qualityTags: [], sources: ['s1'], isPrimary: true, isPinned: false, lastProbe: null }],
      },
      'tnt-sports-1': {
        canonicalName: 'TNT Sports 1',
        category: 'football',
        favorite: false,
        manualCategory: null,
        tier: 'S',
        curationScore: 80,
        ids: [{ cid: '7'.repeat(40), originalName: 'TNT Sports 1', qualityTags: [], sources: ['s1'], isPrimary: true, isPinned: false, lastProbe: null }],
      },
      'empty-sky': {
        canonicalName: 'Sky Sports Premier League',
        category: 'football',
        favorite: false,
        manualCategory: null,
        tier: 'S',
        curationScore: 90,
        ids: [],
      },
      'dead-primary-alive-backup': {
        canonicalName: 'beIN SPORTS 1',
        category: 'bein',
        favorite: false,
        manualCategory: null,
        tier: 'S',
        curationScore: 80,
        ids: [
          { cid: '8'.repeat(40), originalName: 'beIN 1 dead', qualityTags: [], sources: ['s1'], isPrimary: true, isPinned: false, lastProbe: { score: 0, rating: 'dead', startupMs: null, avgSpeedKbps: 0, peakSpeedKbps: 0, peers: 0, rebufferCount: 0, finalStatus: 'error', testedAt: new Date().toISOString() } },
          { cid: '9'.repeat(40), originalName: 'beIN 1 alive', qualityTags: [], sources: ['s1'], isPrimary: false, isPinned: false, lastProbe: { score: 88, rating: 'smooth', startupMs: 1000, avgSpeedKbps: 900, peakSpeedKbps: 1000, peers: 20, rebufferCount: 0, finalStatus: 'dl', testedAt: new Date().toISOString() } },
        ],
      },
    };

    const linked = linkEventsToChannels(
      [
        { id: 'epl-spurs', title: 'Spurs vs Arsenal', league: 'EPL', startTime: '2026-05-01T15:00:00Z', broadcastHints: ['beIN SPORTS'], linkedChannels: [] },
        { id: 'nba-spurs', title: 'Spurs vs Lakers', league: 'NBA', startTime: '2026-05-01T20:00:00Z', broadcastHints: ['TNT'], linkedChannels: [] },
        { id: 'golf-tnt', title: 'PGA Tour', league: 'Golf', startTime: '2026-05-01T18:00:00Z', broadcastHints: ['TNT'], linkedChannels: [] },
      ],
      scheduleChannels
    );
    assert.ok(linked[0].confirmedChannels.includes('ev-tottenham-arsenal'), 'EPL Spurs must match Tottenham');
    assert.ok(linked[0].confirmedChannels.includes('dead-primary-alive-backup'), 'channel with dead primary + smooth backup must remain linkable');
    assert.ok(!linked[0].linkedChannels.includes('empty-sky'), 'channel with empty ids:[] must never be linked');
    assert.ok(linked[1].confirmedChannels.includes('ev-san-antonio-lakers'), 'NBA Spurs must match San Antonio');
    assert.ok(!linked[1].confirmedChannels.includes('tnt-sports-1'), 'US TNT hint for NBA must not match UK TNT Sports');
    assert.ok(!linked[2].confirmedChannels.includes('tnt-sports-1'), 'US TNT hint for Golf must not match UK TNT Sports');

    // 5. fetchESPNFeed skips baseUrl fallback retry on 5xx HTTP errors (only retries HTTP errors on 400/404)
    let serverErrFeedCalls = 0;
    let notFoundFeedCalls = 0;
    await fetchAllSchedules({}, {
      linkChannels: false,
      safeFetchExternal: async (url) => {
        if (url.includes('/soccer/eng.1/')) {
          serverErrFeedCalls++;
          return { ok: false, status: 503, statusText: 'Service Unavailable' };
        }
        if (url.includes('/soccer/esp.1/')) {
          notFoundFeedCalls++;
          if (url.includes('?dates=')) {
            return { ok: false, status: 404, statusText: 'Not Found' };
          }
          return { ok: true, status: 200, json: async () => ({ events: [] }) };
        }
        return { ok: true, status: 200, json: async () => ({ events: [] }) };
      },
      releaseResponse: () => {},
      readResponseJsonWithLimit: async (r) => r.json(),
    });
    assert.equal(serverErrFeedCalls, 1, 'fetchESPNFeed must not retry baseUrl after HTTP 503');
    assert.equal(notFoundFeedCalls, 2, 'fetchESPNFeed must retry baseUrl after HTTP 404 on ?dates=');

    // 6. mergeSyncedSchedule uses compareStartTime (handles invalid startTime cleanly)
    const mergedSched = mergeSyncedSchedule(
      [{ id: 'manual-bad', title: 'Manual Bad Date', competition: 'EPL', startTime: 'not-a-date', endTime: null, linkedChannels: [], source: 'manual', origin: 'manual' }],
      [{ id: 'auto-1', title: 'Match 1', competition: 'EPL', startTime: '2026-05-02T12:00:00Z', endTime: null, linkedChannels: [], source: 'epg', origin: 'auto' }],
      {}
    );
    assert.equal(mergedSched[0].id, 'auto-1', 'valid ISO startTime must sort before invalid startTime');
    assert.equal(mergedSched[1].id, 'manual-bad');

    // 7. parseM3UText parses /ace/manifest.m3u8?id= and preserves non-Ace HTTP URLs containing "acestream"
    const cidHex = 'a'.repeat(40);
    const ihHex = 'b'.repeat(40);
    const parsedM3u = parseM3UText([
      '#EXTM3U',
      '#EXTINF:-1,Sky Sports F1 Manifest',
      `http://127.0.0.1:6878/ace/manifest.m3u8?id=${cidHex}`,
      '#EXTINF:-1,TNT Infohash Manifest',
      `http://127.0.0.1:6878/ace/manifest.m3u8?infohash=${ihHex}`,
      '#EXTINF:-1,CDN Mirror HLS',
      'https://cdn.example/acestream-backup/live.m3u8',
    ].join('\n'));
    assert.equal(parsedM3u.length, 3);
    assert.equal(parsedM3u[0].cid, cidHex);
    assert.equal(parsedM3u[0].protocol, 'acestream');
    assert.equal(parsedM3u[1].cid, ihHex);
    assert.equal(parsedM3u[1].streamKind, 'infohash');
    assert.equal(parsedM3u[2].protocol, 'hls');
    assert.equal(parsedM3u[2].streamUrl, 'https://cdn.example/acestream-backup/live.m3u8');

    // 8. local-sources JSON mode reuses extractFromJSON (depth cap + logoUrl)
    const deepJson = { name: 'Sky Sports F1', content_id: cidHex, logoUrl: 'https://cdn.example/f1.png' };
    let cursor = deepJson;
    for (let i = 0; i < 45; i++) {
      cursor.nested = { idx: i };
      cursor = cursor.nested;
    }
    const localJsonRes = extractByLocalConfig(JSON.stringify(deepJson), { type: 'json' });
    assert.equal(localJsonRes.ok, true);
    assert.equal(localJsonRes.items.length, 1);
    assert.equal(localJsonRes.items[0].logoUrl, 'https://cdn.example/f1.png');
  });

  await asyncTest('Wave 4 Concurrency & Native Parity: reconcileServerChannelsWithLocalEdits & strict Base64 validation', async () => {
    const recMod = await loadTsModule('src/utils/channelReconcile.ts');
    const baseChannels = {
      f1: {
        canonicalName: 'Sky Sports F1',
        category: 'f1',
        favorite: false,
        manualCategory: null,
        bannerUrl: undefined,
        ids: [
          { cid: '1'.repeat(40), originalName: 'F1 Primary', qualityTags: [], sources: ['s1'], isPrimary: true, isPinned: false, lastProbe: null },
          { cid: '2'.repeat(40), originalName: 'F1 Backup', qualityTags: [], sources: ['s1'], isPrimary: false, isPinned: false, lastProbe: null },
        ],
      },
      hiddenCh: {
        canonicalName: 'Spam Channel',
        category: 'international',
        favorite: false,
        manualCategory: null,
        ids: [{ cid: '3'.repeat(40), originalName: 'Spam', qualityTags: [], sources: ['s1'], isPrimary: true, isPinned: false, lastProbe: null }],
      },
    };

    // User toggled favorite, set manualCategory, set bannerUrl, pinned backup #2, and hid hiddenCh while sync was in flight
    const currentChannels = {
      f1: {
        ...baseChannels.f1,
        favorite: true,
        manualCategory: 'sports',
        bannerUrl: 'https://cdn.example/custom-f1.png',
        ids: [
          { ...baseChannels.f1.ids[0], isPrimary: false, isPinned: false },
          { ...baseChannels.f1.ids[1], isPrimary: true, isPinned: true },
        ],
      },
    };
    const serverChannels = {
      f1: {
        ...baseChannels.f1,
        ids: [
          ...baseChannels.f1.ids,
          { cid: '4'.repeat(40), originalName: 'F1 Fresh Backup', qualityTags: ['4K'], sources: ['s2'], isPrimary: false, isPinned: false, lastProbe: null },
        ],
      },
      hiddenCh: baseChannels.hiddenCh,
    };

    const reconciled = recMod.reconcileServerChannelsWithLocalEdits(
      serverChannels,
      baseChannels,
      currentChannels,
      {},
      { hiddenCh: 'Spam Channel' }
    );
    assert.equal(reconciled.hadLocalEdits, true);
    assert.equal(reconciled.channels.f1.favorite, true, 'must preserve concurrent favorite toggle');
    assert.equal(reconciled.channels.f1.manualCategory, 'sports', 'must preserve concurrent manualCategory');
    assert.equal(reconciled.channels.f1.bannerUrl, 'https://cdn.example/custom-f1.png', 'must preserve concurrent bannerUrl');
    assert.equal(reconciled.channels.f1.ids.length, 3, 'must keep fresh server backup stream');
    assert.equal(reconciled.channels.f1.ids[0].cid, '2'.repeat(40), 'must keep newly pinned stream at index 0');
    assert.equal(reconciled.channels.f1.ids[0].isPinned, true);
    assert.equal(reconciled.channels.hiddenCh, undefined, 'must not resurrect channel hidden while sync was in flight');

    // Fast path when no concurrent edits occurred
    const unchanged = recMod.reconcileServerChannelsWithLocalEdits(serverChannels, baseChannels, baseChannels, {}, {});
    assert.equal(unchanged.hadLocalEdits, false);
    assert.equal(unchanged.channels, serverChannels);

    // Strict Base64 validation in nativeFetch.ts
    const nfMod = await loadTsModule('src/native/nativeFetch.ts');
    const decoded = nfMod.base64ToUint8Array(Buffer.from('Hello AceDeck').toString('base64'));
    assert.equal(Buffer.from(decoded).toString('utf-8'), 'Hello AceDeck');
    assert.throws(() => nfMod.base64ToUint8Array('{"ok":true}'), /Invalid Base64/);
    assert.throws(() => nfMod.base64ToUint8Array('abc'), /Invalid Base64/);
    assert.throws(() => nfMod.base64ToUint8Array('ab=c'), /Invalid Base64/);
    assert.throws(() => nfMod.base64ToUint8Array('a==='), /Invalid Base64/);
  });

  await asyncTest('Review Fixes: proxy path normalization, prober DNS SSRF, capacitorHlsLoader text/abort/redirect, reconcile new channels & JSON cache fidelity', async () => {
    // 1. isBlockedEngineProxyTarget blocks double-slash and percent-encoded Ace Stream control paths
    assert.equal(isBlockedEngineProxyTarget('http://example.com//ace/getstream?id=abc'), true);
    assert.equal(isBlockedEngineProxyTarget('http://example.com/%61ce/getstream?id=abc'), true);
    assert.equal(isBlockedEngineProxyTarget('http://example.com/server/%61pi?method=get_version'), true);
    assert.equal(isBlockedEngineProxyTarget('http://example.com/webui/%61pi/service'), true);

    // 2. probeHLSUrl enforces DNS-resolved SSRF guard before fetching
    let dnsFetchCalls = 0;
    const dnsGuardedProber = createProber({
      lookupHost: async (host) => (host === 'rebind-hls.test' ? [{ address: '169.254.169.254' }] : [{ address: '93.184.216.34' }]),
      fetch: async () => {
        dnsFetchCalls++;
        return { ok: true, status: 200, headers: new Map(), text: async () => '#EXTM3U' };
      },
    });
    const rebindProbe = await dnsGuardedProber.probeHLSUrl('https://rebind-hls.test/live.m3u8');
    assert.equal(rebindProbe.rating, 'dead');
    assert.equal(rebindProbe.finalStatus, 'blocked');
    assert.equal(dnsFetchCalls, 0, 'DNS-rebound HLS probe target must never reach fetch');

    // 3. capacitorHlsLoader: raw text M3U8 fallback, native abort() fires onAbort, blocked redirect rejected
    const capLoaderMod = await loadTsModule('src/native/capacitorHlsLoader.ts');
    const { createCapacitorHlsLoader } = capLoaderMod;

    class MockCorsFailLoader {
      constructor() {
        this.stats = { loaded: 0, total: 0, retry: 0, aborted: false };
      }
      load(ctx, _cfg, cbs) {
        cbs.onError({ code: 0, text: 'CORS' }, ctx, null, this.stats);
      }
      abort() {}
      destroy() {}
    }

    const fallbackHosts = new Map();
    const resolvers = [];
    const LoaderCls = createCapacitorHlsLoader(MockCorsFailLoader, {
      fallbackHosts,
      httpClient: {
        request() {
          return new Promise(resolve => resolvers.push(resolve));
        },
      },
    });

    // 3a. Raw plain-text #EXTM3U (not Base64) decodes cleanly instead of throwing Invalid Base64
    const lText = new LoaderCls({});
    let textRes = null;
    let textErr = null;
    lText.load(
      { url: 'https://raw-text.example/live.m3u8', responseType: 'text' },
      { loadPolicy: { maxLoadTimeMs: 8000 } },
      { onSuccess: (r) => { textRes = r; }, onError: (e) => { textErr = e; }, onTimeout: () => {} }
    );
    resolvers[0]({ status: 200, data: '#EXTM3U\n#EXTINF:4,\nseg.ts\n', headers: {} });
    await new Promise(r => setTimeout(r, 0));
    assert.equal(textErr, null);
    assert.equal(textRes?.data, '#EXTM3U\n#EXTINF:4,\nseg.ts\n');

    // 3b. abort() during native request fires onAbort synchronously and suppresses late onSuccess
    const lAbort = new LoaderCls({});
    let abortCalled = 0;
    let abortedStat = false;
    let lateSuccess = 0;
    lAbort.load(
      { url: 'https://abort-test.example/live.m3u8', responseType: 'text' },
      { loadPolicy: { maxLoadTimeMs: 8000 } },
      {
        onSuccess: () => { lateSuccess++; },
        onError: () => {},
        onTimeout: () => {},
        onAbort: (s) => { abortCalled++; abortedStat = Boolean(s?.aborted); },
      }
    );
    lAbort.abort();
    assert.equal(abortCalled, 1, 'abort() during native request must invoke callbacks.onAbort');
    assert.equal(abortedStat, true, 'stats.aborted must be true on native abort');
    resolvers[1]({ status: 200, data: Buffer.from('#EXTM3U').toString('base64'), headers: {} });
    await new Promise(r => setTimeout(r, 0));
    assert.equal(lateSuccess, 0, 'aborted native request must never invoke onSuccess later');

    // 3c. Blocked redirect target in res.url must reject with 400 and never pass body to onSuccess
    const lRedir = new LoaderCls({});
    let redirSuccess = 0;
    let redirErr = null;
    lRedir.load(
      { url: 'https://evil-redir.example/live.m3u8', responseType: 'text' },
      { loadPolicy: { maxLoadTimeMs: 8000 } },
      { onSuccess: () => { redirSuccess++; }, onError: (e) => { redirErr = e; }, onTimeout: () => {} }
    );
    resolvers[2]({ status: 200, url: 'http://169.254.169.254/latest/meta-data/', data: Buffer.from('secret').toString('base64'), headers: {} });
    await new Promise(r => setTimeout(r, 0));
    assert.equal(redirSuccess, 0, 'blocked redirect target must never deliver body to onSuccess');
    assert.equal(redirErr?.code, 400);
    assert.equal(fallbackHosts.has('evil-redir.example'), false);

    // 4. reconcileServerChannelsWithLocalEdits preserves newly added local channels during sync
    const recMod = await loadTsModule('src/utils/channelReconcile.ts');
    const recNew = recMod.reconcileServerChannelsWithLocalEdits(
      { existing: { canonicalName: 'Existing', category: 'sports', favorite: false, manualCategory: null, ids: [] } },
      { existing: { canonicalName: 'Existing', category: 'sports', favorite: false, manualCategory: null, ids: [] } },
      {
        existing: { canonicalName: 'Existing', category: 'sports', favorite: false, manualCategory: null, ids: [] },
        'newly-pasted': { canonicalName: 'Newly Pasted', category: 'football', favorite: true, manualCategory: null, ids: [] },
      },
      {},
      {}
    );
    assert.equal(recNew.hadLocalEdits, true);
    assert.equal(recNew.channels['newly-pasted']?.canonicalName, 'Newly Pasted');

    // 5. saveStore -> loadStore cache clone matches JSON semantics (strips undefined keys)
    const tmpStorePath = join(__dirname, `.tmp-store-undef-${Date.now()}.json`);
    try {
      clearStoreCache();
      const payloadWithUndef = {
        storeVersion: CURRENT_STORE_VERSION,
        settings: { engineHost: '127.0.0.1', enginePort: 6878, probeDurationSec: 10, autoPromote: true, preferredPlayer: 'auto', vlcNetworkCachingMs: 5000, autoSyncIntervalHours: 3 },
        sources: [],
        channels: {
          sky: { canonicalName: 'Sky Sports F1', category: 'f1', favorite: false, manualCategory: null, bannerUrl: undefined, ids: [] },
        },
        schedule: [],
        hiddenChannels: {},
      };
      saveStore(payloadWithUndef, tmpStorePath);
      const cachedRead = loadStore(tmpStorePath);
      assert.equal(Object.prototype.hasOwnProperty.call(cachedRead.channels.sky, 'bannerUrl'), false, 'cached clone must strip undefined object keys like JSON.stringify');
    } finally {
      clearStoreCache();
      try { unlinkSync(tmpStorePath); } catch {}
    }
  });

  await asyncTest('Pre-Commit Review Fixes: standalone searchDiscoverCached abort-poisoning, standalonePlayInEngine bridge cleanup & storeStorage cloneJson', async () => {
    // 1. searchDiscoverCached: immediate re-query after aborting the sole waiter must NOT inherit the aborted entry
    const standaloneMod = await loadTsModule('src/native/standaloneBackend.ts', { platform: 'node' });
    const { searchDiscoverCached, standalonePlayInEngine } = standaloneMod;

    let searchCallCount = 0;
    const seenSignals = [];
    const resolvers = [];
    const mockSearch = (_query, opts) => {
      searchCallCount += 1;
      const callNum = searchCallCount;
      seenSignals.push(opts?.signal);
      return new Promise((resolve, reject) => {
        resolvers.push({ resolve, reject, callNum });
      });
    };

    const ac1 = new AbortController();
    const p1 = searchDiscoverCached('abort-poison-query', 'http://127.0.0.1:6878', ac1.signal, mockSearch);
    assert.equal(searchCallCount, 1);
    assert.equal(seenSignals[0].aborted, false);

    // Re-entrant re-query inside the upstream controller's abort listener proves inFlightDiscover.delete runs BEFORE controller.abort()
    let reentrantPromise = null;
    seenSignals[0].addEventListener('abort', () => {
      reentrantPromise = searchDiscoverCached('abort-poison-query', 'http://127.0.0.1:6878', undefined, mockSearch);
    }, { once: true });

    // Abort sole waiter -> triggers re-entrant re-query synchronously during abort
    ac1.abort();
    assert.equal(seenSignals[0].aborted, true, 'aborting sole waiter must abort upstream controller');
    assert.equal(searchCallCount, 2, 're-entrant immediate re-query after sole-waiter abort must start a fresh search');
    assert.equal(seenSignals[1].aborted, false, 'fresh search must receive an unaborted AbortSignal');

    // Verify first waiter rejected with AbortError
    await assert.rejects(p1, err => err && err.name === 'AbortError');

    // Even if the first aborted upstream promise resolves late with ok:true, it must NOT evict p2 or pollute discoverCache
    resolvers[0].resolve({ ok: true, items: [{ cid: 'f'.repeat(40), name: 'Stale Aborted Stream' }], sources: [] });
    await new Promise(r => setTimeout(r, 0));

    // Resolve second call and verify it succeeds cleanly & populates cache
    const freshPayload = { ok: true, items: [{ cid: 'a'.repeat(40), name: 'Fresh Stream' }], sources: [] };
    resolvers[1].resolve(freshPayload);
    const res2 = await reentrantPromise;
    assert.deepEqual(res2, freshPayload);

    // Subsequent call must hit fresh cached payload, never the stale aborted payload
    const cachedRes = await searchDiscoverCached('abort-poison-query', 'http://127.0.0.1:6878', undefined, mockSearch);
    assert.deepEqual(cachedRes, freshPayload);
    assert.equal(searchCallCount, 2, 'subsequent call should serve cached freshPayload');

    // Aborted upstream promise REJECTING (realistic fetch abort) must not trigger unhandled rejection or poison immediate re-query
    const callsBeforeRej = searchCallCount;
    const acRej1 = new AbortController();
    const pRej1 = searchDiscoverCached('abort-reject-query', 'http://127.0.0.1:6878', acRej1.signal, mockSearch);
    acRej1.abort();
    const acRej2 = new AbortController();
    const pRej2 = searchDiscoverCached('abort-reject-query', 'http://127.0.0.1:6878', acRej2.signal, mockSearch);
    assert.equal(searchCallCount, callsBeforeRej + 2);
    await assert.rejects(pRej1, err => err && err.name === 'AbortError');
    const rejErr = new Error('Fetch aborted');
    rejErr.name = 'AbortError';
    resolvers[resolvers.length - 2].reject(rejErr);
    await new Promise(r => setTimeout(r, 0));
    const rejFreshPayload = { ok: true, items: [{ cid: 'c'.repeat(40), name: 'After Reject' }], sources: [] };
    resolvers[resolvers.length - 1].resolve(rejFreshPayload);
    assert.deepEqual(await pRej2, rejFreshPayload);

    // Multi-waiter coalescing: aborting 1 of 2 waiters must NOT abort upstream or fail the remaining waiter
    const callsBeforeShared = searchCallCount;
    const ac3 = new AbortController();
    const ac4 = new AbortController();
    const p3 = searchDiscoverCached('shared-waiter-query', 'http://127.0.0.1:6878', ac3.signal, mockSearch);
    const p4 = searchDiscoverCached('shared-waiter-query', 'http://127.0.0.1:6878', ac4.signal, mockSearch);
    assert.equal(searchCallCount, callsBeforeShared + 1, 'concurrent waiters must coalesce into one upstream call');
    ac3.abort();
    await assert.rejects(p3, err => err && err.name === 'AbortError');
    assert.equal(seenSignals[seenSignals.length - 1].aborted, false, 'upstream must stay alive while another waiter remains');
    const sharedPayload = { ok: true, items: [{ cid: 'b'.repeat(40), name: 'Shared Stream' }], sources: [] };
    resolvers[resolvers.length - 1].resolve(sharedPayload);
    assert.deepEqual(await p4, sharedPayload);

    // Pre-aborted signal must reject immediately without invoking searchFn
    const preAborted = new AbortController();
    preAborted.abort();
    const callsBeforePre = searchCallCount;
    await assert.rejects(
      searchDiscoverCached('pre-aborted-query', 'http://127.0.0.1:6878', preAborted.signal, mockSearch),
      err => err && err.name === 'AbortError'
    );
    assert.equal(searchCallCount, callsBeforePre);

    // 2. standalonePlayInEngine: VLC bridge rejection & { ok: false } must stop kept engine session; aceplayer bridge rejection falls back to VLC
    const testCid = '1234567890abcdef1234567890abcdef12345678';
    const fakeStore = {
      settings: { engineHost: '127.0.0.1', enginePort: 6878, preferredPlayer: 'vlc' },
    };
    const makeMockEngineFetch = (sessionTag, stoppedUrls) => async (url) => {
      if (url.includes('/ace/getstream?')) {
        return {
          ok: true,
          json: async () => ({
            response: {
              stat_url: `http://127.0.0.1:6878/ace/stat/${sessionTag}`,
              command_url: `http://127.0.0.1:6878/ace/cmd/${sessionTag}`,
              playback_url: `http://127.0.0.1:6878/ace/r/${sessionTag}`,
            },
          }),
        };
      }
      if (url.includes('/ace/stat/')) {
        return {
          ok: true,
          json: async () => ({ response: { status: 'dl', peers: 5, speed_down: 900, downloaded: 1024 } }),
        };
      }
      if (url.includes('method=stop')) {
        stoppedUrls.push(url);
        return { ok: true, json: async () => ({}) };
      }
      return { ok: false, text: async () => 'not found' };
    };

    // 2a. openExternalPlayer REJECTS -> returns { ok: false, error } AND stops activeCmdUrl
    const stoppedOnReject = [];
    const rejRes = await standalonePlayInEngine(testCid, 'content_id', 'vlc', 'Test Reject', undefined, {
      loadStore: async () => fakeStore,
      fetchFn: makeMockEngineFetch('sess-reject', stoppedOnReject),
      player: {
        openAceStream: async () => ({ ok: false }),
        openExternalPlayer: async () => { throw new Error('Capacitor bridge crashed'); },
      },
    });
    assert.equal(rejRes.ok, false);
    assert.match(rejRes.error || '', /Capacitor bridge crashed/);
    assert.equal(stoppedOnReject.length, 1, 'rejecting openExternalPlayer must clean up activeCmdUrl');
    assert.equal(stoppedOnReject[0], 'http://127.0.0.1:6878/ace/cmd/sess-reject?method=stop');

    // 2b. openExternalPlayer returns { ok: false } -> stops activeCmdUrl
    const stoppedOnFalse = [];
    const falseRes = await standalonePlayInEngine(testCid, 'content_id', 'vlc', 'Test False', undefined, {
      loadStore: async () => fakeStore,
      fetchFn: makeMockEngineFetch('sess-false', stoppedOnFalse),
      player: {
        openAceStream: async () => ({ ok: false }),
        openExternalPlayer: async () => ({ ok: false, error: 'VLC not installed' }),
      },
    });
    assert.equal(falseRes.ok, false);
    assert.equal(falseRes.error, 'VLC not installed');
    assert.equal(stoppedOnFalse.length, 1);
    assert.equal(stoppedOnFalse[0], 'http://127.0.0.1:6878/ace/cmd/sess-false?method=stop');

    // 2c. openExternalPlayer succeeds -> keeps session; aceplayer openAceStream rejection falls back to VLC AND stops previous kept VLC session
    const stoppedOnKeep = [];
    const okVlcRes = await standalonePlayInEngine(testCid, 'content_id', 'vlc', 'Test Keep', undefined, {
      loadStore: async () => fakeStore,
      fetchFn: makeMockEngineFetch('sess-keep', stoppedOnKeep),
      player: {
        openAceStream: async () => ({ ok: false }),
        openExternalPlayer: async () => ({ ok: true, launched: 'VLC' }),
      },
    });
    assert.equal(okVlcRes.ok, true);
    assert.equal(stoppedOnKeep.length, 0, 'successful VLC launch must keep warmed session alive');

    const stoppedOnAceFallback = [];
    const aceFallbackRes = await standalonePlayInEngine(testCid, 'content_id', 'aceplayer', 'Test Ace Fallback', undefined, {
      loadStore: async () => fakeStore,
      fetchFn: makeMockEngineFetch('sess-ace', stoppedOnAceFallback),
      player: {
        openAceStream: async () => { throw new Error('Intent bridge error'); },
        openExternalPlayer: async () => ({ ok: true, launched: 'VLC' }),
      },
    });
    assert.equal(aceFallbackRes.ok, true);
    assert.equal(aceFallbackRes.player, 'VLC');
    assert.ok(
      stoppedOnAceFallback.includes('http://127.0.0.1:6878/ace/cmd/sess-keep?method=stop'),
      'next standalonePlayInEngine must stop previously kept VLC session'
    );

    // 3. storeStorage cloneJson: strips undefined object properties & maps undefined/sparse array slots to null
    const storageMod = await loadTsModule('src/native/storeStorage.ts');
    // eslint-disable-next-line no-sparse-arrays
    const sparseArr = [1, , 3];
    const srcObj = {
      keep: 'ok',
      drop: undefined,
      nested: { a: 1, b: undefined },
      arr: [1, undefined, { x: undefined, y: 'yes' }],
      sparse: sparseArr,
    };
    const cloned = storageMod.cloneJson(srcObj);
    assert.equal(Object.prototype.hasOwnProperty.call(cloned, 'drop'), false, 'top-level undefined property must be stripped');
    assert.equal(Object.prototype.hasOwnProperty.call(cloned.nested, 'b'), false, 'nested undefined property must be stripped');
    assert.deepEqual(cloned.arr, [1, null, { y: 'yes' }], 'undefined array slots must map to null and nested object undef stripped');
    assert.deepEqual(cloned.sparse, [1, null, 3], 'sparse array holes must map to null like JSON.stringify');
    assert.equal(Object.prototype.hasOwnProperty.call(cloned.arr[2], 'x'), false);
    cloned.nested.a = 999;
    assert.equal(srcObj.nested.a, 1, 'cloneJson must deep-clone without mutating input');
  });

  console.log(`\nUnit tests: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
