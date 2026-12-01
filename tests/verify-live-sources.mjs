// ── AceDeck Live Source Verifier ──
// Tests all candidate sources from this machine/ISP in real-time.
// Only sources that return HTTP 200 AND extract >0 channels are "verified".
// Run: node tests/verify-live-sources.mjs

import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, existsSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const nodeFetch = require('node-fetch');

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(__dirname, '..');

const TIMEOUT_MS = 12000;
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// ── Helpers ──

async function fetchWithTimeout(url, opts = {}, timeoutMs = TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await nodeFetch(url, {
      signal: ctrl.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': BROWSER_UA,
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9,th;q=0.8',
        'Accept-Encoding': 'gzip, deflate',
        ...opts.headers,
      },
      ...opts,
    });
    return res;
  } finally {
    clearTimeout(timer);
  }
}

// ── Extractors ──

const HEX40 = /\b[a-fA-F0-9]{40}\b/g;

function extractAceIds(text) {
  const seen = new Set();
  const items = [];
  let m;
  HEX40.lastIndex = 0;
  while ((m = HEX40.exec(text)) !== null) {
    const cid = m[0].toLowerCase();
    if (!seen.has(cid)) { seen.add(cid); items.push(cid); }
  }
  return items;
}

function parseM3UForHLS(text) {
  const items = [];
  const lines = text.split(/\r?\n/);
  let currentName = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith('#EXTINF')) {
      const tvg = line.match(/tvg-name="([^"]+)"/);
      const comma = line.match(/,(.+)$/);
      currentName = tvg ? tvg[1] : (comma ? comma[1].trim() : '');
      continue;
    }
    if (line.startsWith('http') && !line.includes('acestream://')) {
      items.push({ url: line, name: currentName || line });
      currentName = '';
    } else if (line.includes('acestream://')) {
      const ace = line.match(/acestream:\/\/([a-fA-F0-9]{40})/);
      if (ace) items.push({ cid: ace[1].toLowerCase(), name: currentName || ace[1] });
      currentName = '';
    }
  }
  return items;
}

function parseAceStreamApiResponse(data) {
  // Handle various possible shapes
  const items = [];
  const HEX = /^[a-fA-F0-9]{40}$/;
  const arr = Array.isArray(data) ? data : (data?.result || data?.results || data?.channels || data?.items || []);
  if (Array.isArray(arr)) {
    for (const entry of arr) {
      if (typeof entry !== 'object' || !entry) continue;
      const cid = entry.content_id || entry.infohash || entry.id || entry.cid || '';
      const name = entry.name || entry.title || entry.channel_name || cid;
      if (HEX.test(cid)) items.push({ cid: cid.toLowerCase(), name });
    }
  }
  return items;
}

// ── Candidates ──

const candidates = [
  // ── Ace Stream API ──
  {
    id: 'acestream-api-all',
    name: 'Ace Stream API /all',
    type: 'acestream-api',
    url: 'https://api.acestream.me/all?api_version=1.0&api_key=test_api_key',
    group: 'Ace Stream API',
  },
  {
    id: 'acestream-api-sport',
    name: 'Ace Stream API /search?query=sport',
    type: 'acestream-api',
    url: 'https://api.acestream.me/search?query=sport&api_version=1.0&api_key=test_api_key',
    group: 'Ace Stream API',
  },
  {
    id: 'acestream-api-bein',
    name: 'Ace Stream API /search?query=bein',
    type: 'acestream-api',
    url: 'https://api.acestream.me/search?query=bein&api_version=1.0&api_key=test_api_key',
    group: 'Ace Stream API',
  },
  // ── HTML Scrape Sources ──
  {
    id: 'acestreamid-sport',
    name: 'AceStreamID.com /channels/sport',
    type: 'html',
    url: 'https://acestreamid.com/channels/sport',
    group: 'Web Scrapers',
  },
  {
    id: 'acestreamid-root',
    name: 'AceStreamID.com / (root)',
    type: 'html',
    url: 'https://acestreamid.com/',
    group: 'Web Scrapers',
  },
  {
    id: 'search-ace-f1',
    name: 'search-ace.stream ?query=f1',
    type: 'html',
    url: 'https://search-ace.stream/?query=f1',
    group: 'Web Scrapers',
  },
  {
    id: 'search-ace-bein',
    name: 'search-ace.stream ?query=bein',
    type: 'html',
    url: 'https://search-ace.stream/?query=bein',
    group: 'Web Scrapers',
  },
  {
    id: 'search-ace-sky',
    name: 'search-ace.stream ?query=sky',
    type: 'html',
    url: 'https://search-ace.stream/?query=sky',
    group: 'Web Scrapers',
  },
  {
    id: 'elcano-top',
    name: 'Elcano.top',
    type: 'html',
    url: 'https://elcano.top/',
    group: 'Web Scrapers',
  },
  {
    id: 'ipfs-elcano',
    name: 'IPFS elcano.top (ipfs.io)',
    type: 'html',
    url: 'https://ipfs.io/ipns/elcano.top',
    group: 'Web Scrapers',
  },
  {
    id: 'dweb-elcano',
    name: 'IPFS elcano.top (dweb.link)',
    type: 'html',
    url: 'https://dweb.link/ipns/elcano.top',
    group: 'Web Scrapers',
  },
  // ── M3U Sources ──
  {
    id: 'iptv-org-th',
    name: 'iptv-org Thailand M3U',
    type: 'm3u-hls',
    url: 'https://iptv-org.github.io/iptv/countries/th.m3u',
    group: 'Thai TV & HLS',
  },
  {
    id: 'iptv-org-sports',
    name: 'iptv-org Sports M3U',
    type: 'm3u-hls',
    url: 'https://iptv-org.github.io/iptv/categories/sports.m3u',
    group: 'Thai TV & HLS',
  },
  {
    id: 'iptv-org-tha',
    name: 'iptv-org Thai Language M3U',
    type: 'm3u-hls',
    url: 'https://iptv-org.github.io/iptv/languages/tha.m3u',
    group: 'Thai TV & HLS',
  },
];

// ── Test runner ──

async function testCandidate(c) {
  const t0 = Date.now();
  try {
    const res = await fetchWithTimeout(c.url, {
      headers: { Accept: c.type === 'acestream-api' ? 'application/json' : 'text/html,*/*' },
    });
    const latency = Date.now() - t0;
    const status = res.status;

    if (status === 403) return { ...c, httpStatus: 403, error: 'HTTP 403 Cloudflare/Blocked', items: [], latencyMs: latency };
    if (status === 404) return { ...c, httpStatus: 404, error: 'HTTP 404 Not Found', items: [], latencyMs: latency };
    if (!res.ok) return { ...c, httpStatus: status, error: `HTTP ${status}`, items: [], latencyMs: latency };

    const contentType = res.headers.get('content-type') || '';
    let items = [];
    let rawPreview = '';

    if (c.type === 'acestream-api') {
      let data;
      try { data = await res.json(); } catch { return { ...c, httpStatus: status, error: '0 IDs parsed (invalid JSON)', items: [], latencyMs: latency }; }
      rawPreview = JSON.stringify(data).substring(0, 200);
      items = parseAceStreamApiResponse(data);
    } else if (c.type === 'm3u-hls') {
      const text = await res.text();
      rawPreview = text.substring(0, 200);
      const parsed = parseM3UForHLS(text);
      items = parsed.map(p => ({ cid: p.cid || p.url, name: p.name, isHLS: !p.cid }));
    } else {
      // html
      const text = await res.text();
      rawPreview = text.substring(0, 200);
      const cids = extractAceIds(text);
      items = cids.map(cid => ({ cid, name: cid }));
    }

    if (items.length === 0) {
      return { ...c, httpStatus: status, error: `0 IDs parsed (HTTP ${status} OK but empty)`, items: [], latencyMs: latency, rawPreview };
    }

    return { ...c, httpStatus: status, error: null, items, latencyMs: latency, rawPreview };
  } catch (err) {
    const latency = Date.now() - t0;
    if (err.name === 'AbortError') return { ...c, httpStatus: 0, error: `Timeout (>${TIMEOUT_MS}ms)`, items: [], latencyMs: latency };
    const msg = err.message || String(err);
    if (msg.includes('ENOTFOUND') || msg.includes('ECONNREFUSED') || msg.includes('getaddrinfo')) {
      return { ...c, httpStatus: 0, error: `DNS/Network error: ${msg.split('\n')[0]}`, items: [], latencyMs: latency };
    }
    return { ...c, httpStatus: 0, error: msg.substring(0, 80), items: [], latencyMs: latency };
  }
}

// ── Main ──

async function main() {
  console.log('╔══════════════════════════════════════════════════════════════╗');
  console.log('║   AceDeck Live Source Verifier                              ║');
  console.log('╚══════════════════════════════════════════════════════════════╝\n');
  console.log(`Testing ${candidates.length} candidates from this machine (timeout ${TIMEOUT_MS}ms each)...\n`);

  // Run all in parallel with individual timeouts
  const results = await Promise.all(candidates.map(c => testCandidate(c)));

  // ── Print table ──
  const W = { name: 32, type: 12, http: 6, count: 8, status: 36 };
  const hr = `${'─'.repeat(W.name)}  ${'─'.repeat(W.type)}  ${'─'.repeat(W.http)}  ${'─'.repeat(W.count)}  ${'─'.repeat(W.status)}`;
  console.log(`${'Source Name'.padEnd(W.name)}  ${'Type'.padEnd(W.type)}  ${'HTTP'.padEnd(W.http)}  ${'Channels'.padEnd(W.count)}  Status / Error`);
  console.log(hr);

  let currentGroup = '';
  const verified = [];
  for (const r of results) {
    if (r.group !== currentGroup) {
      currentGroup = r.group;
      console.log(`\n  ── ${currentGroup} ──`);
    }
    const icon = r.error ? '❌' : '✅';
    const countStr = r.items.length > 0 ? String(r.items.length) : '0';
    const statusStr = r.error || `OK (${r.latencyMs}ms)`;
    console.log(
      `${(icon + ' ' + r.name).padEnd(W.name + 2)}  ${r.type.padEnd(W.type)}  ${String(r.httpStatus || '-').padEnd(W.http)}  ${countStr.padEnd(W.count)}  ${statusStr.substring(0, W.status)}`
    );
    if (!r.error && r.items.length > 0) {
      verified.push(r);
      // Print samples
      const samples = r.items.slice(0, 3).map(i => i.name || i.cid).join(', ');
      console.log(`${''.padEnd(W.name + 2)}  ${''.padEnd(W.type)}  ${''.padEnd(W.http)}  ${''.padEnd(W.count)}  └─ e.g.: ${samples.substring(0, 60)}`);
    }
  }

  console.log(`\n${hr}`);
  console.log(`\n✅ Verified: ${verified.length}/${candidates.length} sources work from this machine.\n`);

  // ── Build verified preset list ──
  const presets = verified.map(r => ({
    id: `preset-${r.id}`,
    name: r.name,
    type: r.type === 'm3u-hls' ? 'm3u' : r.type === 'acestream-api' ? 'acestream-api' : r.type,
    url: r.url,
    enabled: true,
    lastSyncStatus: null,
    lastSyncAt: null,
    extractedCount: 0,
  }));

  // Write verified presets to a JSON file for the app to load
  const presetsPath = join(PROJECT_ROOT, 'server', 'verified-presets.json');
  writeFileSync(presetsPath, JSON.stringify(presets, null, 2));
  console.log(`Wrote ${presets.length} verified presets → server/verified-presets.json\n`);

  // ── Update store.json with verified presets ──
  const storePath = join(PROJECT_ROOT, 'data', 'store.json');
  const backupPath = join(PROJECT_ROOT, 'data', 'store.json.verify-backup');

  if (existsSync(storePath)) {
    copyFileSync(storePath, backupPath);
    console.log('Backed up existing store.json → store.json.verify-backup');
  }

  let store = { settings: { engineHost: '127.0.0.1', enginePort: 6878, probeDurationSec: 10, autoPromote: true }, sources: [], channels: {}, schedule: [] };
  if (existsSync(backupPath)) {
    try { store = JSON.parse(readFileSync(backupPath, 'utf-8')); } catch {}
  }

  // Replace sources with verified presets (preserving existing channels/schedule)
  store.sources = presets;
  writeFileSync(storePath, JSON.stringify(store, null, 2));
  console.log(`Updated store.json with ${presets.length} verified sources.\n`);

  if (verified.length === 0) {
    console.log('⚠️  No sources verified — all candidates failed from this machine/ISP.');
    console.log('   The app will keep default empty sources until sources are manually added.');
  }

  return verified;
}

main().catch(err => { console.error('Fatal:', err); process.exit(1); });
