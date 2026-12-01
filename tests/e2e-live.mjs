// ── AceDeck Live Internet Smoke Suite (Node 16 ESM Compatible) ──
// Strictly read-only live-network diagnostic test against real external feeds.
// NEVER reads or writes data/store.json.
// Run: node tests/e2e-live.mjs

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchAllSources, searchAceStreamPublic } from '../server/aggregator.mjs';
import { fetchAllSchedules } from '../server/schedule-fetcher.mjs';
import {
  normalizeChannelName,
  generateChannelKey,
  categorizeChannel,
  curateChannel,
} from '../shared/channel-rules.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(__dirname, '..');
const PRESETS_PATH = join(PROJECT_ROOT, 'server', 'verified-presets.json');

const hasOwn = (obj, k) => Object.prototype.hasOwnProperty.call(obj, k);

// Canonical 11 UI categories from src/types.ts (9 content + 2 virtual: favorites, all)
const CONTENT_CATEGORIES = [
  'football',
  'bein',
  'combat',
  'f1',
  'sports',
  'thai',
  'movies',
  'docs_news',
  'international',
];

function fmtDuration(ms) {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

function truncate(str, maxLen = 64) {
  const s = String(str == null ? '' : str).replace(/\s+/g, ' ').trim();
  if (s.length <= maxLen) return s;
  return `${s.slice(0, maxLen - 1)}…`;
}

/** Render a clean ASCII table; pass null inside rows to print a horizontal rule. */
function printTable(headers, rows, rightAlignCols = new Set()) {
  const widths = headers.map(h => String(h).length);
  for (const row of rows) {
    if (!row) continue;
    for (let i = 0; i < headers.length; i++) {
      const cell = String(row[i] == null ? '' : row[i]);
      if (cell.length > widths[i]) widths[i] = cell.length;
    }
  }

  const formatRow = (cols) =>
    cols
      .map((val, i) => {
        const str = String(val == null ? '' : val);
        return rightAlignCols.has(i) ? str.padStart(widths[i]) : str.padEnd(widths[i]);
      })
      .join(' | ');

  const sep = widths.map(w => '-'.repeat(w)).join('-+-');

  console.log(`  ${formatRow(headers)}`);
  console.log(`  ${sep}`);
  for (const row of rows) {
    if (!row) {
      console.log(`  ${sep}`);
    } else {
      console.log(`  ${formatRow(row)}`);
    }
  }
}

/**
 * Pure in-memory channel merge + categorization + curation (mirrors server/index.mjs mergeExtracted).
 * Never touches disk or data/store.json.
 */
function analyzeExtractedChannels(extracted) {
  const channels = {};
  let acestreamExtracted = 0;
  let hlsExtracted = 0;

  for (const item of extracted) {
    const isHLS = item.protocol === 'hls' || (!item.cid && item.streamUrl);
    const uniqueKey = isHLS ? item.streamUrl : item.cid;
    if (!uniqueKey) continue;

    if (isHLS) hlsExtracted++;
    else acestreamExtracted++;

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
        ids: [],
      };
    } else if (channels[key].category === 'international' && category !== 'international') {
      channels[key].category = category;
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
  }

  const makeBucket = () => ({ total: 0, S: 0, A: 0, B: 0, junk: 0 });
  const byCategory = {};
  for (const cat of CONTENT_CATEGORIES) {
    byCategory[cat] = makeBucket();
  }
  const totals = makeBucket();

  for (const ch of Object.values(channels)) {
    const allTags = ch.ids.flatMap(i => (Array.isArray(i.tags) ? i.tags : []));
    const category = categorizeChannel(ch.canonicalName, allTags);
    const { tier, curationScore } = curateChannel({ ...ch, category });
    ch.category = category;
    ch.tier = tier;
    ch.curationScore = curationScore;

    if (!hasOwn(byCategory, category)) {
      byCategory[category] = makeBucket();
    }
    byCategory[category].total++;
    byCategory[category][tier]++;
    totals.total++;
    totals[tier]++;
  }

  return {
    totalExtracted: extracted.length,
    acestreamExtracted,
    hlsExtracted,
    uniqueChannels: Object.keys(channels).length,
    byCategory,
    totals,
  };
}

async function main() {
  const suiteStart = Date.now();
  console.log('\n══════════════════════════════════════════════════════════════════════════════');
  console.log('  AceDeck Live Internet Smoke Suite (Read-Only — Never touches data/store.json)');
  console.log(`  Started: ${new Date().toISOString()} | Node ${process.version}`);
  console.log('══════════════════════════════════════════════════════════════════════════════\n');

  // ── 1 & 2. Presets Fetch + Category / Curation Breakdown ──
  const rawPresets = JSON.parse(readFileSync(PRESETS_PATH, 'utf-8'));
  const presets = rawPresets.map(p => ({ ...p, enabled: true }));
  console.log(`[1/3] Fetching ${presets.length} verified presets via fetchAllSources(presets)...`);

  const presetsStart = Date.now();
  const { results: presetResults, extracted } = await fetchAllSources(presets);
  const presetsDurationMs = Date.now() - presetsStart;

  const resultById = new Map(presetResults.map(r => [r.sourceId, r]));
  const presetRows = presets.map(p => {
    const r = resultById.get(p.id) || { status: 'error', extractedCount: 0, error: 'Missing result' };
    let notes = '-';
    if (r.error) {
      notes = truncate(r.error, 56);
    } else if (r.status === 'ok' && r.extractedCount === 0) {
      notes = 'Empty (0 items — JS-rendered or no matches)';
    } else if (Array.isArray(p.keywords) && p.keywords.length > 0) {
      notes = `OK (${p.keywords.length} keywords)`;
    } else {
      notes = 'OK';
    }
    return [p.id, p.type, r.status, String(r.extractedCount), notes];
  });

  console.log(`\n── Presets Fetch Results (${fmtDuration(presetsDurationMs)}) ──\n`);
  printTable(['ID', 'TYPE', 'STATUS', 'EXTRACTED', 'ERROR/NOTES'], presetRows, new Set([3]));

  const stats = analyzeExtractedChannels(extracted);
  console.log(
    `\n  Extracted streams: ${stats.totalExtracted} total (${stats.acestreamExtracted} Ace Stream, ${stats.hlsExtracted} HLS)` +
    ` -> ${stats.uniqueChannels} unique canonical channels`
  );

  const extraCats = Object.keys(stats.byCategory).filter(c => !CONTENT_CATEGORIES.includes(c));
  const orderedCats = [...CONTENT_CATEGORIES, ...extraCats];
  const categoryRows = orderedCats.map(cat => {
    const b = stats.byCategory[cat];
    const curated = b.S + b.A + b.B;
    return [cat, String(b.total), String(b.S), String(b.A), String(b.B), String(b.junk), String(curated)];
  });
  // Include virtual UI categories so all 11 CategoryKey entries are accounted for explicitly
  categoryRows.push(['favorites (virtual)', '0', '0', '0', '0', '0', '0']);
  categoryRows.push(null);
  const totalCurated = stats.totals.S + stats.totals.A + stats.totals.B;
  categoryRows.push([
    'all (TOTAL)',
    String(stats.totals.total),
    String(stats.totals.S),
    String(stats.totals.A),
    String(stats.totals.B),
    String(stats.totals.junk),
    String(totalCurated),
  ]);

  console.log('\n── Category & Curation Breakdown (11 Categories: 9 Content + favorites + all) ──\n');
  printTable(
    ['CATEGORY', 'TOTAL', 'TIER S', 'TIER A', 'TIER B', 'JUNK', 'CURATED (S+A+B)'],
    categoryRows,
    new Set([1, 2, 3, 4, 5, 6])
  );

  // ── 3. Live Schedules Fetch (ESPN 12 Leagues + Jolpi F1 Fallback) ──
  console.log('\n[2/3] Fetching live schedules via fetchAllSchedules({}) (ESPN 12 leagues + Jolpi F1)...');

  const schedStart = Date.now();
  const { events, feedResults } = await fetchAllSchedules({});
  const schedDurationMs = Date.now() - schedStart;

  const f1Events = events.filter(e => e.league === 'F1');
  const f1UsedJolpi = f1Events.some(e => /^auto-f1-r\d+-/.test(e.id));

  const schedRows = feedResults.map(f => [
    f.league,
    f.status,
    String(f.count),
    f.error ? truncate(f.error, 56) : '-',
  ]);

  console.log(`\n── Live Sports Schedules (${fmtDuration(schedDurationMs)}) ──\n`);
  printTable(['LEAGUE', 'STATUS', 'EVENTS', 'ERROR'], schedRows, new Set([2]));

  const liveEvCount = events.filter(e => e.status === 'live').length;
  const upcomingEvCount = events.filter(e => e.status === 'upcoming').length;
  const finishedEvCount = events.filter(e => e.status === 'finished').length;
  const f1OriginNote = f1Events.length === 0
    ? 'none (0 events in window)'
    : f1UsedJolpi
      ? `Jolpi F1 fallback (${f1Events.length} sessions)`
      : `ESPN F1 (${f1Events.length} sessions)`;

  console.log(
    `\n  Total events: ${events.length} (live: ${liveEvCount}, upcoming: ${upcomingEvCount}, finished: ${finishedEvCount})` +
    ` | F1 source: ${f1OriginNote}`
  );

  // ── 4. Live Discover Search (Ace Stream Public API) ──
  console.log("\n[3/3] Testing live Discover via searchAceStreamPublic('ufc') & searchAceStreamPublic('bein')...");

  const discoverQueries = ['ufc', 'bein'];
  const discoverResults = [];

  for (const q of discoverQueries) {
    const t0 = Date.now();
    const res = await searchAceStreamPublic(q);
    const ms = Date.now() - t0;
    discoverResults.push({ query: q, ms, ...res });
  }

  const discoverRows = discoverResults.map(d => {
    let detail;
    if (!d.ok) {
      detail = truncate(d.error || 'Unavailable', 56);
    } else if (d.items.length === 0) {
      detail = 'Reachable (0 items returned)';
    } else {
      const avails = d.items.map(i => i.availability).filter(v => typeof v === 'number');
      const avgAvail = avails.length > 0
        ? `avg avail ${(avails.reduce((a, b) => a + b, 0) / avails.length).toFixed(2)}`
        : 'avail n/a';
      const samples = d.items.slice(0, 2).map(i => i.name).join(', ');
      detail = truncate(`${avgAvail} | e.g. ${samples}`, 56);
    }
    return [d.query, d.ok ? 'ok' : 'error', String(d.items.length), fmtDuration(d.ms), detail];
  });

  console.log('\n── Live Discover Search (api.acestream.me/search) ──\n');
  printTable(['QUERY', 'STATUS', 'ITEMS', 'DURATION', 'AVAILABILITY / ERROR'], discoverRows, new Set([2, 3]));

  // ── 5. Crisp Health Summary & Exit Code ──
  const healthyPresets = presetResults.filter(r => r.status === 'ok' && r.extractedCount > 0);
  const emptyPresets = presetResults.filter(r => r.status === 'ok' && r.extractedCount === 0);
  const failedPresets = presetResults.filter(r => r.status !== 'ok');

  const okSchedules = feedResults.filter(f => f.status === 'ok');
  const activeSchedules = okSchedules.filter(f => f.count > 0);
  const quietSchedules = okSchedules.filter(f => f.count === 0);
  const failedSchedules = feedResults.filter(f => f.status !== 'ok');

  const okDiscover = discoverResults.filter(d => d.ok);
  const failedDiscover = discoverResults.filter(d => !d.ok);

  const totalDurationMs = Date.now() - suiteStart;

  console.log('\n══════════════════════════════════════════════════════════════════════════════');
  console.log('  LIVE DIAGNOSTIC SUMMARY');
  console.log('══════════════════════════════════════════════════════════════════════════════');
  console.log(
    `  Presets   : ${healthyPresets.length}/${presets.length} healthy (data), ` +
    `${emptyPresets.length} empty/degraded, ${failedPresets.length} blocked/failed`
  );
  if (emptyPresets.length > 0) {
    console.log(`    ↳ Empty   : ${emptyPresets.map(r => r.sourceId).join(', ')}`);
  }
  if (failedPresets.length > 0) {
    console.log(
      `    ↳ Blocked : ${failedPresets.map(r => `${r.sourceId} (${r.error || r.status})`).join('; ')}`
    );
  }

  console.log(
    `  Schedules : ${okSchedules.length}/${feedResults.length} ok ` +
    `(${activeSchedules.length} with events, ${quietSchedules.length} off-season/quiet), ` +
    `${failedSchedules.length} failed`
  );
  if (failedSchedules.length > 0) {
    console.log(
      `    ↳ Failed  : ${failedSchedules.map(f => `${f.league} (${f.error || f.status})`).join('; ')}`
    );
  }

  console.log(
    `  Discover  : ${okDiscover.length}/${discoverResults.length} ok ` +
    `(${discoverResults.map(d => `${d.query}=${d.ok ? d.items.length : 'ERR'}`).join(', ')})`
  );
  if (failedDiscover.length > 0) {
    console.log(
      `    ↳ Blocked : ${failedDiscover.map(d => `${d.query} (${d.error || 'error'})`).join('; ')}`
    );
  }

  console.log(
    `  Curation  : ${stats.uniqueChannels} unique channels -> ` +
    `S=${stats.totals.S}, A=${stats.totals.A}, B=${stats.totals.B}, junk=${stats.totals.junk} ` +
    `(curated=${totalCurated})`
  );
  console.log(`  Duration  : ${fmtDuration(totalDurationMs)} total`);

  const passed = healthyPresets.length >= 1 && okSchedules.length >= 1;
  if (passed) {
    console.log('  Verdict   : PASS (at least 1 preset with data AND 1 schedule feed succeeded)');
    console.log('══════════════════════════════════════════════════════════════════════════════\n');
    return 0;
  } else {
    console.log('  Verdict   : FAIL (total outage — presets or schedules completely unavailable)');
    console.log('══════════════════════════════════════════════════════════════════════════════\n');
    return 1;
  }
}

// Keep Node 16 event loop alive during standalone execution:
// server/aggregator.mjs uses timer.unref() in abortableDelay(), which would otherwise let
// the event loop drain and exit early with code 0 when all sockets finish between keyword batches.
const keepAlive = setInterval(() => {}, 1000);

main()
  .then(code => {
    clearInterval(keepAlive);
    process.exit(code);
  })
  .catch(err => {
    clearInterval(keepAlive);
    console.error('\n[e2e-live] Unhandled fatal error:', err);
    process.exit(1);
  });
