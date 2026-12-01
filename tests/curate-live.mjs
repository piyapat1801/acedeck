// ── AceDeck Live Curation & Live Schedule Verification Script (Node 16) ──
// Run: node tests/curate-live.mjs [--purge]

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { curateChannelMap } from '../server/curator.mjs';
import { fetchAllSchedules } from '../server/schedule-fetcher.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STORE_PATH = join(__dirname, '..', 'data', 'store.json');
const purgeJunk = process.argv.includes('--purge');

async function main() {
  if (!existsSync(STORE_PATH)) {
    console.error('data/store.json not found');
    process.exit(1);
  }

  const store = JSON.parse(readFileSync(STORE_PATH, 'utf-8'));

  // Clean any legacy corrupted M3U names (from quoted commas in http-user-agent)
  for (const ch of Object.values(store.channels || {})) {
    if (ch.canonicalName && ch.canonicalName.includes('like Gecko)')) {
      const cleaned = ch.canonicalName.split(',').pop().trim();
      if (cleaned) ch.canonicalName = cleaned;
    }
  }

  // ── 1. Channel Curation Pass ──
  const { channels, stats } = curateChannelMap(store.channels || {}, { purgeJunk });
  store.channels = channels;

  console.log('\n╔══════════════════════════════════════════════════════════╗');
  console.log('║   AceDeck Live Curation Report                          ║');
  console.log('╚══════════════════════════════════════════════════════════╝\n');
  console.log(`  Total Raw Channels:          ${stats.total}`);
  console.log(`  Tier S (Core Networks):      ${stats.S}`);
  console.log(`  Tier A (Quality Secondary):  ${stats.A}`);
  console.log(`  Curated Kept (Tier S + A):   ${stats.S + stats.A}`);
  console.log(`  Tier B (Other Sports):       ${stats.B}`);
  console.log(`  Junk Filtered Out:           ${stats.junk}${purgeJunk ? ` (purged ${stats.purged})` : ' (hidden in Curated Mode)'}`);

  // Breakdown by category (Curated S+A)
  const catLabels = {
    football: 'Premier League / Football',
    bein: 'beIN SPORTS',
    f1: 'F1 & Motorsport',
    thai: 'Thai TV & Sports',
    international: 'International',
  };

  console.log('\n── Curated (S+A) Breakdown by Category ──');
  for (const [catKey, label] of Object.entries(catLabels)) {
    const list = Object.values(channels)
      .filter(ch => (ch.tier === 'S' || ch.tier === 'A') && (ch.manualCategory || ch.category) === catKey)
      .sort((a, b) => (b.curationScore || 0) - (a.curationScore || 0));

    const samples = list.slice(0, 5).map(c => `${c.canonicalName} [${c.tier}]`).join(', ');
    console.log(`  ${label.padEnd(28)} : ${String(list.length).padStart(4)}  | Top 5: ${samples || '(none)'}`);
  }

  // ── 2. Live Sports Schedule Fetch & Auto-Link ──
  console.log('\n╔══════════════════════════════════════════════════════════╗');
  console.log('║   AceDeck Live Schedule Fetcher Verification            ║');
  console.log('╚══════════════════════════════════════════════════════════╝\n');

  const { events: autoEvents, feedResults } = await fetchAllSchedules(store.channels);

  for (const fr of feedResults) {
    const icon = fr.status === 'ok' ? '✅' : '❌';
    console.log(`  ${icon} ${fr.league.padEnd(8)} status=${fr.status.padEnd(8)} events=${String(fr.count).padStart(3)} ${fr.error ? `(${fr.error})` : ''}`);
  }

  // Preserve manual events
  const manualEvents = (store.schedule || []).filter(
    ev => ev.origin !== 'auto' && !String(ev.id || '').startsWith('auto-')
  );
  store.schedule = [...manualEvents, ...autoEvents].sort(
    (a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime()
  );

  // Persist updated store.json
  writeFileSync(STORE_PATH, JSON.stringify(store, null, 2));

  const linkedCount = autoEvents.filter(e => e.linkedChannels && e.linkedChannels.length > 0).length;
  console.log(`\n  Total Auto Events Fetched:   ${autoEvents.length}`);
  console.log(`  Auto-Linked to Real Channels:${linkedCount} / ${autoEvents.length}`);
  console.log(`  Manual Events Preserved:     ${manualEvents.length}`);

  if (autoEvents.length > 0) {
    console.log('\n── Sample Upcoming / Live Events (ICT +7) ──');
    for (const ev of autoEvents.slice(0, 8)) {
      const ict = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Bangkok', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
      }).format(new Date(ev.startTime));
      const chNames = (ev.linkedChannels || []).map(k => channels[k]?.canonicalName).filter(Boolean).join(', ');
      console.log(`  [${ev.league}] ${ict} ICT | ${ev.title} (${ev.status}) -> ${chNames || 'hints: ' + (ev.broadcastHints || []).join(', ')}`);
    }
  }

  console.log('\n  Saved updated data/store.json ✅\n');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
