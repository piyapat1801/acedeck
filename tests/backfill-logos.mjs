// ── AceDeck Live Logo Backfill Script (Node 16) ──
// Fetches enabled M3U sources, extracts real tvg-logo URLs, merges & cross-pollinates into data/store.json.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchAllSources } from '../server/aggregator.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STORE_PATH = join(__dirname, '..', 'data', 'store.json');

function normalizeNetworkKey(name) {
  return (name || '')
    .toLowerCase()
    .replace(/\b(hd|fhd|uhd|4k|sd|uk|us|es|de|fr|it|pt|tr|th|ar|be|nl|pl|ro|ru|english|thai|turk|xtra|premium|plus|live|tv|channel|backup|donor|50fps|60fps|1080p|720p)\b/gi, ' ')
    .replace(/[^a-z0-9\u0E00-\u0E7F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function main() {
  if (!existsSync(STORE_PATH)) {
    console.error('data/store.json not found');
    process.exit(1);
  }

  const store = JSON.parse(readFileSync(STORE_PATH, 'utf-8'));
  const m3uSources = (store.sources || []).filter(s => s.enabled && s.type === 'm3u');

  console.log(`\nFetching ${m3uSources.length} enabled M3U sources for tvg-logo extraction...`);
  const { extracted } = await fetchAllSources(m3uSources);

  // Build logo lookup by both exact streamUrl, canonical key, and normalized network key
  const logoByUrl = new Map();
  const logoByKey = new Map();
  const logoByNorm = new Map();
  const NOISE = /\b(HD|FHD|UHD|4K|1080[pi]?|720p|480p|50fps|60fps|backup|donor|uk|es|th|ar)\b|\[.*?\]|\(.*?\)/gi;

  let extractedWithLogos = 0;
  for (const item of extracted) {
    if (!item.logoUrl) continue;
    extractedWithLogos++;
    if (item.streamUrl) logoByUrl.set(item.streamUrl, item.logoUrl);

    const canonical = (item.name || '').replace(NOISE, '').replace(/\s+/g, ' ').trim();
    const key = canonical.toLowerCase().replace(/[^a-z0-9\u0E00-\u0E7F]+/g, '-').replace(/(^-|-$)/g, '');
    if (key && !logoByKey.has(key)) logoByKey.set(key, item.logoUrl);

    const norm = normalizeNetworkKey(canonical);
    if (norm && norm.length >= 3 && !logoByNorm.has(norm)) logoByNorm.set(norm, item.logoUrl);
  }

  let totalChannels = 0;
  let directMatched = 0;
  let crossPollinated = 0;
  let brandFallback = 0;
  let curatedWithLogo = 0;
  let curatedTotal = 0;

  for (const [key, ch] of Object.entries(store.channels || {})) {
    totalChannels++;
    const isCurated = ch.tier === 'S' || ch.tier === 'A';
    if (isCurated) curatedTotal++;

    if (!ch.logoUrl) {
      // 1. Direct match by streamUrl
      const urlHit = (ch.ids || []).map(i => i.streamUrl && logoByUrl.get(i.streamUrl)).find(Boolean);
      if (urlHit) {
        ch.logoUrl = urlHit;
        directMatched++;
      }
      // 2. Match by canonical key
      else if (logoByKey.has(key)) {
        ch.logoUrl = logoByKey.get(key);
        directMatched++;
      }
      // 3. Cross-pollinate by normalized network key
      else {
        const norm = normalizeNetworkKey(ch.canonicalName);
        if (norm && logoByNorm.has(norm)) {
          ch.logoUrl = logoByNorm.get(norm);
          crossPollinated++;
        }
      }
    }

    if (ch.logoUrl) {
      if (isCurated) curatedWithLogo++;
    } else {
      brandFallback++;
    }
  }

  writeFileSync(STORE_PATH, JSON.stringify(store, null, 2));

  const totalWithLogo = totalChannels - brandFallback;
  console.log('\n╔══════════════════════════════════════════════════════════╗');
  console.log('║   AceDeck Logo Backfill Report                          ║');
  console.log('╚══════════════════════════════════════════════════════════╝\n');
  console.log(`  M3U entries with tvg-logo:       ${extractedWithLogos}`);
  console.log(`  Total Channels in store.json:    ${totalChannels}`);
  console.log(`  Channels with real logoUrl:      ${totalWithLogo} (direct: ${directMatched}, cross-pollinated: ${crossPollinated})`);
  console.log(`  Channels using Brand Fallback:   ${brandFallback}`);
  console.log(`  Curated (S+A) with real logoUrl: ${curatedWithLogo} / ${curatedTotal}`);
  console.log('\n  Updated data/store.json ✅\n');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
