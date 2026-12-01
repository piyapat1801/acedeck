// ── AceDeck E2E Backend Test Suite (Node 16 Compatible) ──
// Tests the real Express backend against mock external services.
// Run: npm run test:e2e:api

import { createServer } from 'node:http';
import { writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';

const require = createRequire(import.meta.url);
const nodeFetch = require('node-fetch');

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(__dirname, '..');

// ── Test CIDs ──
const ID_SMOOTH   = 'aa11bb22cc33dd44ee55ff66aa11bb22cc33dd44';
const ID_UNSTABLE = 'bb22cc33dd44ee55ff66aa11bb22cc33dd44ee55';
const ID_DEAD     = 'cc33dd44ee55ff66aa11bb22cc33dd44ee55ff66';
const ID_M3U_1    = 'dd44ee55ff66aa11bb22cc33dd44ee55ff66aa11'; // Monomax 1
const ID_M3U_2    = 'ee55ff66aa11bb22cc33dd44ee55ff66aa11bb22'; // True Premier Football 1
const ID_M3U_3    = 'ff66aa11bb22cc33dd44ee55ff66aa11bb22cc33'; // ช่อง 3
const ID_M3U_4    = '1122334455667788990011223344556677889900'; // beIN SPORTS 1 HD
const ID_M3U_5    = '2233445566778899001122334455667788990011'; // beIN SPORTS 1 Backup
const ID_M3U_6    = '3344556677889900112233445566778899001122'; // Sky Sports F1 50fps
const ID_M3U_7    = '4455667788990011223344556677889900112233'; // Sky Sports Premier League
const ID_HTML_1   = '5566778899001122334455667788990011223344'; // HTML unique
const ID_HTML_DUP = ID_M3U_4; // duplicate of beIN SPORTS 1 HD

// ── State ──
let backendProcess = null;
let mockSourceServer = null;
let mockEngineServer = null;
let tempDataDir = null;

const BACKEND_PORT = 13069;
const MOCK_SOURCE_PORT = 13070;
const MOCK_ENGINE_PORT = 13071;
const BACKEND_URL = `http://127.0.0.1:${BACKEND_PORT}`;
const MOCK_SOURCE_URL = `http://127.0.0.1:${MOCK_SOURCE_PORT}`;
const MOCK_ENGINE_URL = `http://127.0.0.1:${MOCK_ENGINE_PORT}`;

// ── Mock Engine State ──
const engineState = {
  stopCalls: [],     // tracks CIDs that received method=stop
  sessions: {},      // active sessions
};

// ── Test Results ──
const results = [];
let totalPassed = 0;
let totalFailed = 0;

function assert(condition, label, details = '') {
  if (condition) {
    results.push({ check: label, result: '✅ PASS', notes: details });
    totalPassed++;
  } else {
    results.push({ check: label, result: '❌ FAIL', notes: details });
    totalFailed++;
  }
}

async function fetchJSON(url, options = {}) {
  const res = await nodeFetch(url, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...options.headers },
  });
  return { status: res.status, data: await res.json() };
}

// ══════════════════════════════════════════════════════════════
//  MOCK SOURCE SERVER
// ══════════════════════════════════════════════════════════════

function createMockSourceServer() {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      if (req.url === '/playlist.m3u') {
        res.writeHead(200, { 'Content-Type': 'audio/mpegurl' });
        res.end(`#EXTM3U
#EXTINF:-1 group-title="Thai Sports",Monomax 1
acestream://${ID_M3U_1}
#EXTINF:-1 group-title="Thai Sports",True Premier Football 1
acestream://${ID_M3U_2}
#EXTINF:-1 group-title="Thai TV",ช่อง 3
acestream://${ID_M3U_3}
#EXTINF:-1 group-title="Sports",beIN SPORTS 1 HD
acestream://${ID_M3U_4}
#EXTINF:-1 group-title="Sports",beIN SPORTS 1 Backup
acestream://${ID_M3U_5}
#EXTINF:-1 group-title="Motorsport",Sky Sports F1 50fps
acestream://${ID_M3U_6}
#EXTINF:-1 group-title="Football",Sky Sports Premier League
acestream://${ID_M3U_7}
`);
      } else if (req.url === '/page.html') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<!DOCTYPE html>
<html><body>
<table>
<tr><td>beIN SPORTS 1 HD</td><td>${ID_HTML_DUP}</td></tr>
<tr><td>Al Jazeera Sport Extra</td><td>${ID_HTML_1}</td></tr>
<tr><td>beIN SPORTS 1 HD (copy)</td><td>${ID_HTML_DUP}</td></tr>
</table>
</body></html>`);
      } else if (req.url === '/broken') {
        // Simulate hanging — never respond, let timeout kick in
        setTimeout(() => {
          try { res.writeHead(500); res.end('Server Error'); } catch {}
        }, 15000);
      } else if (req.url.startsWith('/acestream-api-mock')) {
        // Mock Ace Stream API JSON response (also used by POST /api/discover)
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify([
          { content_id: 'aabbccdd11223344556677889900aabbccdd1122', name: 'UFC Fight Night Live', categories: ['Sports'], availability: 0.9 },
          { content_id: 'bbccdd11223344556677889900aabbccdd112233', name: 'HBO Movies HD', categories: ['Movies'], availability: 0.8 },
          { content_id: 'ccdd11223344556677889900aabbccdd11223344', name: 'Adult 18+ XXX', categories: ['Adult'], availability: 0.9 },
          { content_id: ID_M3U_4, name: 'beIN SPORTS 1 HD (via API)', categories: ['Sports'], availability: 0.95 }, // duplicate
        ]));
      } else if (req.url === '/hls-playlist.m3u8') {
        // Mock HLS playlist for probe test
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end('#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\nhttps://example.com/seg1.ts\n');
      } else {
        res.writeHead(404);
        res.end('Not found');
      }
    });

    server.listen(MOCK_SOURCE_PORT, '127.0.0.1', () => {
      console.log(`  [mock-source] Listening on ${MOCK_SOURCE_URL}`);
      resolve(server);
    });
  });
}

// ══════════════════════════════════════════════════════════════
//  MOCK ACE STREAM ENGINE SERVER
// ══════════════════════════════════════════════════════════════

function createMockEngineServer() {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url, MOCK_ENGINE_URL);
      const path = url.pathname;
      const params = url.searchParams;

      // ── Version endpoint ──
      if (path === '/webui/api/service' && params.get('method') === 'get_version') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ result: { version: '3.2.1-mock' } }));
        return;
      }

      // ── Start stream endpoint ──
      if (path === '/ace/getstream') {
        const cid = params.get('id') || params.get('infohash');
        const format = params.get('format');

        if (format === 'json') {
          const sessionId = `session-${cid}-${Date.now()}`;
          const statUrl = `${MOCK_ENGINE_URL}/stat/${sessionId}`;
          const commandUrl = `${MOCK_ENGINE_URL}/cmd/${sessionId}`;

          engineState.sessions[sessionId] = {
            cid,
            pollCount: 0,
            started: Date.now(),
          };

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ stat_url: statUrl, command_url: commandUrl }));
          return;
        }

        // Non-JSON format: return empty stream
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end();
        return;
      }

      // ── Stat polling endpoint ──
      if (path.startsWith('/stat/')) {
        const sessionId = path.replace('/stat/', '');
        const session = engineState.sessions[sessionId];
        if (!session) {
          res.writeHead(404);
          res.end('Session not found');
          return;
        }

        session.pollCount++;
        const cid = session.cid;
        let stat;

        if (cid === ID_SMOOTH) {
          // Enters 'dl' immediately, good peers and speed
          stat = { status: 'dl', peers: 42, speed_down: 850, speed_up: 120 };
        } else if (cid === ID_UNSTABLE) {
          // Slow prebuf, then fluctuates
          if (session.pollCount <= 2) {
            stat = { status: 'prebuf', peers: 2, speed_down: 50, speed_up: 10 };
          } else if (session.pollCount <= 4) {
            stat = { status: 'dl', peers: 3, speed_down: 120, speed_up: 20 };
          } else {
            stat = { status: 'buf', peers: 2, speed_down: 80, speed_up: 15 };
          }
        } else if (cid === ID_DEAD) {
          // Never leaves prebuf
          stat = { status: 'prebuf', peers: 0, speed_down: 0, speed_up: 0 };
        } else {
          // Unknown CID — treat as smooth for simplicity
          stat = { status: 'dl', peers: 10, speed_down: 500, speed_up: 50 };
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(stat));
        return;
      }

      // ── Command endpoint (stop) ──
      if (path.startsWith('/cmd/')) {
        const sessionId = path.replace('/cmd/', '');
        const method = params.get('method');
        if (method === 'stop') {
          const session = engineState.sessions[sessionId];
          if (session) {
            engineState.stopCalls.push(session.cid);
          }
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ result: 'ok' }));
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    });

    server.listen(MOCK_ENGINE_PORT, '127.0.0.1', () => {
      console.log(`  [mock-engine] Listening on ${MOCK_ENGINE_URL}`);
      resolve(server);
    });
  });
}

// ══════════════════════════════════════════════════════════════
//  BACKEND PROCESS MANAGEMENT
// ══════════════════════════════════════════════════════════════

function startBackend() {
  return new Promise((resolve, reject) => {
    // Create temp data dir
    tempDataDir = join(PROJECT_ROOT, 'data', '.e2e-temp');
    if (!existsSync(tempDataDir)) mkdirSync(tempDataDir, { recursive: true });

    // Write clean initial store
    const initStore = {
      settings: {
        engineHost: '127.0.0.1',
        enginePort: MOCK_ENGINE_PORT,
        probeDurationSec: 10,
        autoPromote: true,
      },
      sources: [
        { id: 'src-m3u', name: 'Test M3U', type: 'm3u', url: `${MOCK_SOURCE_URL}/playlist.m3u`, enabled: true, lastSyncStatus: null, lastSyncAt: null, extractedCount: 0 },
        { id: 'src-html', name: 'Test HTML', type: 'html', url: `${MOCK_SOURCE_URL}/page.html`, enabled: true, lastSyncStatus: null, lastSyncAt: null, extractedCount: 0 },
        { id: 'src-broken', name: 'Broken Source', type: 'html', url: `${MOCK_SOURCE_URL}/broken`, enabled: true, lastSyncStatus: null, lastSyncAt: null, extractedCount: 0 },
      ],
      channels: {},
      schedule: [],
    };
    writeFileSync(join(tempDataDir, 'store.json'), JSON.stringify(initStore, null, 2));

    const env = {
      ...process.env,
      ACEDECK_PORT: String(BACKEND_PORT),
      ACEDECK_DATA_DIR: tempDataDir,
      ACEDECK_DISCOVER_API_URL: `${MOCK_SOURCE_URL}/acestream-api-mock`,
    };

    backendProcess = spawn('node', ['server/index.mjs'], {
      cwd: PROJECT_ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let started = false;
    const timeout = setTimeout(() => {
      if (!started) reject(new Error('Backend failed to start in 10s'));
    }, 10000);

    backendProcess.stdout.on('data', (data) => {
      const text = data.toString();
      if (text.includes('AceDeck Server running') && !started) {
        started = true;
        clearTimeout(timeout);
        resolve();
      }
    });

    backendProcess.stderr.on('data', (data) => {
      const text = data.toString();
      if (text.trim()) console.error(`  [backend stderr] ${text.trim()}`);
    });

    backendProcess.on('error', (err) => {
      if (!started) {
        clearTimeout(timeout);
        reject(err);
      }
    });
  });
}

// ══════════════════════════════════════════════════════════════
//  TEST CASES
// ══════════════════════════════════════════════════════════════

async function testEngineStatus() {
  console.log('\n── Test: Engine Status ──');

  // Should report online against mock engine
  const { data: online } = await fetchJSON(`${BACKEND_URL}/api/engine/status`);
  assert(online.online === true, 'Engine status online', `version=${online.version}`);
  assert(online.version === '3.2.1-mock', 'Engine version correct', online.version);

  // Now change settings to closed port and check offline
  const store = (await fetchJSON(`${BACKEND_URL}/api/store`)).data;
  const origPort = store.settings.enginePort;
  store.settings.enginePort = 19999; // closed port
  await fetchJSON(`${BACKEND_URL}/api/store`, {
    method: 'POST',
    body: JSON.stringify(store),
  });

  const { data: offline } = await fetchJSON(`${BACKEND_URL}/api/engine/status`);
  assert(offline.online === false, 'Engine status offline (closed port)', `No crash — returned online=${offline.online}`);

  // Restore
  store.settings.enginePort = origPort;
  await fetchJSON(`${BACKEND_URL}/api/store`, {
    method: 'POST',
    body: JSON.stringify(store),
  });
}

async function testSyncAll() {
  console.log('\n── Test: Sync All Sources ──');

  const { data } = await fetchJSON(`${BACKEND_URL}/api/sources/sync-all`, { method: 'POST' });

  // Check results array
  assert(Array.isArray(data.results), 'sync-all returns results array');

  // M3U source should succeed
  const m3uResult = data.results.find(r => r.sourceId === 'src-m3u');
  assert(m3uResult && m3uResult.status === 'ok', 'M3U source synced OK', `extracted=${m3uResult?.extractedCount}`);
  assert(m3uResult && m3uResult.extractedCount === 7, 'M3U extracted 7 channels', `got ${m3uResult?.extractedCount}`);

  // HTML source should succeed
  const htmlResult = data.results.find(r => r.sourceId === 'src-html');
  assert(htmlResult && htmlResult.status === 'ok', 'HTML source synced OK', `extracted=${htmlResult?.extractedCount}`);

  // Broken source should NOT crash the batch — should be error or timeout
  const brokenResult = data.results.find(r => r.sourceId === 'src-broken');
  assert(
    brokenResult && (brokenResult.status === 'error' || brokenResult.status === 'timeout'),
    'Broken source handled gracefully',
    `status=${brokenResult?.status}, error=${brokenResult?.error}`
  );

  // Verify channels exist
  const channels = data.channels;
  const channelKeys = Object.keys(channels);
  assert(channelKeys.length > 0, 'Channels populated', `${channelKeys.length} channel(s)`);

  // Deduplication: beIN SPORTS 1 HD appears in both M3U and HTML
  // Should have its CID tracked under multi-source
  let foundMultiSource = false;
  for (const ch of Object.values(channels)) {
    for (const id of ch.ids) {
      if (id.cid === ID_M3U_4.toLowerCase() && id.sources.length >= 2) {
        foundMultiSource = true;
      }
    }
  }
  assert(foundMultiSource, 'Multi-source deduplication works', `beIN SPORTS 1 HD CID tracked from >=2 sources`);

  // HTML unique ID should exist
  let foundHtmlUnique = false;
  for (const ch of Object.values(channels)) {
    for (const id of ch.ids) {
      if (id.cid === ID_HTML_1.toLowerCase()) foundHtmlUnique = true;
    }
  }
  assert(foundHtmlUnique, 'HTML-unique ID extracted', `CID ${ID_HTML_1.substring(0, 8)}…`);

  // HTML duplicate should NOT create a second entry with same CID
  let cidCount = 0;
  for (const ch of Object.values(channels)) {
    for (const id of ch.ids) {
      if (id.cid === ID_HTML_DUP.toLowerCase()) cidCount++;
    }
  }
  assert(cidCount === 1, 'HTML duplicate CID deduplicated', `Found ${cidCount} entry(s) for dup CID`);
}

async function testProbe() {
  console.log('\n── Test: Probe Streams ──');

  // Reset stop-call tracker
  engineState.stopCalls = [];

  // Test ID_SMOOTH
  const { data: smooth } = await fetchJSON(`${BACKEND_URL}/api/probe`, {
    method: 'POST',
    body: JSON.stringify({ cid: ID_SMOOTH, engineUrl: MOCK_ENGINE_URL }),
  });
  console.log(`    ID_SMOOTH: score=${smooth.telemetry?.score}, rating=${smooth.telemetry?.rating}`);
  assert(
    smooth.telemetry && smooth.telemetry.score >= 70,
    'ID_SMOOTH scored >= 70 (Smooth)',
    `score=${smooth.telemetry?.score}, rating=${smooth.telemetry?.rating}`
  );

  // Test ID_UNSTABLE
  const { data: unstable } = await fetchJSON(`${BACKEND_URL}/api/probe`, {
    method: 'POST',
    body: JSON.stringify({ cid: ID_UNSTABLE, engineUrl: MOCK_ENGINE_URL }),
  });
  console.log(`    ID_UNSTABLE: score=${unstable.telemetry?.score}, rating=${unstable.telemetry?.rating}`);
  assert(
    unstable.telemetry && unstable.telemetry.score >= 30 && unstable.telemetry.score <= 69,
    'ID_UNSTABLE scored 30–69 (Unstable)',
    `score=${unstable.telemetry?.score}, rating=${unstable.telemetry?.rating}`
  );

  // Test ID_DEAD
  const { data: dead } = await fetchJSON(`${BACKEND_URL}/api/probe`, {
    method: 'POST',
    body: JSON.stringify({ cid: ID_DEAD, engineUrl: MOCK_ENGINE_URL }),
  });
  console.log(`    ID_DEAD: score=${dead.telemetry?.score}, rating=${dead.telemetry?.rating}`);
  assert(
    dead.telemetry && dead.telemetry.score <= 29,
    'ID_DEAD scored <= 29 (Dead)',
    `score=${dead.telemetry?.score}, rating=${dead.telemetry?.rating}`
  );

  // ── CRITICAL LEAK CHECK: All 3 probed CIDs must have received method=stop ──
  // Wait a moment for stop calls to settle
  await new Promise(r => setTimeout(r, 500));

  const probedCids = [ID_SMOOTH, ID_UNSTABLE, ID_DEAD];
  const stoppedSet = new Set(engineState.stopCalls);
  const allStopped = probedCids.every(cid => stoppedSet.has(cid));
  const missedStops = probedCids.filter(cid => !stoppedSet.has(cid));

  assert(
    allStopped,
    'LEAK CHECK: All probed CIDs received method=stop',
    allStopped
      ? `${stoppedSet.size} stop calls for ${probedCids.length} probed CIDs`
      : `MISSED STOP for: ${missedStops.map(c => c.substring(0, 8) + '…').join(', ')}`
  );
}

async function testPersistence() {
  console.log('\n── Test: Data Persistence ──');

  // Write data via POST
  const testData = {
    settings: { engineHost: '127.0.0.1', enginePort: MOCK_ENGINE_PORT, probeDurationSec: 8, autoPromote: true },
    sources: [],
    channels: { 'test-ch': { canonicalName: 'Test Channel', category: 'football', favorite: true, manualCategory: null, ids: [] } },
    schedule: [{ id: 'ev-test', title: 'Test Match', competition: 'EPL', startTime: new Date().toISOString(), endTime: null, linkedChannels: ['test-ch'], source: 'manual' }],
  };

  const { data: writeRes } = await fetchJSON(`${BACKEND_URL}/api/store`, {
    method: 'POST',
    body: JSON.stringify(testData),
  });
  assert(writeRes.ok === true, 'POST /api/store succeeded');

  // Read it back
  const { data: readRes } = await fetchJSON(`${BACKEND_URL}/api/store`);
  assert(readRes.channels?.['test-ch']?.canonicalName === 'Test Channel', 'Round-trip persistence: channel name');
  assert(readRes.schedule?.length === 1 && readRes.schedule[0].id === 'ev-test', 'Round-trip persistence: schedule');
  assert(readRes.settings?.probeDurationSec === 8, 'Round-trip persistence: settings');
}

async function testInvalidProbe() {
  console.log('\n── Test: Invalid Probe Input ──');

  // Invalid CID should return 400
  const { status } = await fetchJSON(`${BACKEND_URL}/api/probe`, {
    method: 'POST',
    body: JSON.stringify({ cid: 'not-a-hex-id' }),
  });
  assert(status === 400, 'Invalid CID returns HTTP 400', `status=${status}`);
}

async function testAceStreamApiSource() {
  console.log('\n── Test: acestream-api Source Type ──');

  // Add a mock acestream-api source pointing to our mock server
  const store = (await fetchJSON(`${BACKEND_URL}/api/store`)).data;
  store.sources.push({
    id: 'src-aceapi',
    name: 'Mock Ace API',
    type: 'acestream-api',
    url: `${MOCK_SOURCE_URL}/acestream-api-mock`,
    enabled: true,
    lastSyncStatus: null,
    lastSyncAt: null,
    extractedCount: 0,
  });
  await fetchJSON(`${BACKEND_URL}/api/store`, { method: 'POST', body: JSON.stringify(store) });

  const { data } = await fetchJSON(`${BACKEND_URL}/api/sources/sync-all`, { method: 'POST' });
  const apiResult = data.results.find(r => r.sourceId === 'src-aceapi');

  assert(apiResult && apiResult.status === 'ok', 'acestream-api source synced OK', `extracted=${apiResult?.extractedCount}`);
  assert(apiResult && apiResult.extractedCount >= 2, 'acestream-api extracted >= 2 channels', `got ${apiResult?.extractedCount}`);

  // The duplicate CID (ID_M3U_4) should be tracked under multi-source
  let foundApiMultiSource = false;
  for (const ch of Object.values(data.channels)) {
    for (const id of ch.ids) {
      if (id.cid === ID_M3U_4.toLowerCase() && id.sources.includes('src-aceapi')) {
        foundApiMultiSource = true;
      }
    }
  }
  assert(foundApiMultiSource, 'acestream-api deduplicated with M3U source', 'duplicate CID tracked under both sources');
}

async function testHLSProbe() {
  console.log('\n── Test: HLS Probe via POST /api/probe ──');

  const { data } = await fetchJSON(`${BACKEND_URL}/api/probe`, {
    method: 'POST',
    body: JSON.stringify({ streamUrl: `${MOCK_SOURCE_URL}/hls-playlist.m3u8` }),
  });

  assert(data.telemetry !== undefined, 'HLS probe returns telemetry');
  assert(data.telemetry.finalStatus !== 'error', 'HLS probe did not error', `finalStatus=${data.telemetry?.finalStatus}`);
  assert(data.telemetry.score >= 30, 'HLS probe scored >= 30 (valid playlist)', `score=${data.telemetry?.score}`);
  assert(data.telemetry.startupMs !== null, 'HLS probe measured TTFB', `ttfb=${data.telemetry?.startupMs}ms`);
}

async function testPresetsEndpoint() {
  console.log('\n── Test: GET /api/presets ──');

  const { status, data } = await fetchJSON(`${BACKEND_URL}/api/presets`);
  assert(status === 200, 'GET /api/presets returns 200');
  assert(Array.isArray(data), 'Presets endpoint returns array');
  console.log(`    Presets count: ${data.length}`);
  assert(data.length >= 15, 'Expanded presets list loaded (>= 15 entries)', `count=${data.length}`);
}

async function testDiscoverEndpoint() {
  console.log('\n── Test: POST /api/discover ──');

  const bad = await fetchJSON(`${BACKEND_URL}/api/discover`, {
    method: 'POST',
    body: JSON.stringify({ query: 'a' }),
  });
  assert(bad.status === 400, 'POST /api/discover rejects 1-char query with HTTP 400', `status=${bad.status}`);

  const { status, data } = await fetchJSON(`${BACKEND_URL}/api/discover`, {
    method: 'POST',
    body: JSON.stringify({ query: 'ufc' }),
  });
  assert(status === 200, 'POST /api/discover returns HTTP 200', `status=${status}`);
  assert(Array.isArray(data.results) && data.results.length >= 2, 'Discover returns curated live results', `count=${data.results?.length}`);
  assert(!data.results.some(r => /18\+|xxx/i.test(r.name)), 'Discover filters out hard-junk 18+ results');
  const ufc = data.results.find(r => /ufc/i.test(r.name));
  assert(Boolean(ufc && ufc.category === 'combat'), 'Discover categorizes UFC as combat', `cat=${ufc?.category}`);
}

async function testExactErrorMessages() {
  console.log('\n── Test: Exact Error Messages in Sync Results ──');

  // Must run after testSyncAll and BEFORE testPersistence wipes sources
  const { data: store } = await fetchJSON(`${BACKEND_URL}/api/store`);
  const brokenSrc = store.sources?.find(s => s.id === 'src-broken');

  assert(
    Boolean(brokenSrc && (brokenSrc.lastSyncStatus === 'error' || brokenSrc.lastSyncStatus === 'timeout')),
    'Broken source recorded error/timeout status',
    `status=${brokenSrc?.lastSyncStatus}`
  );
  assert(
    typeof brokenSrc?.lastSyncError === 'string' && brokenSrc.lastSyncError.length > 0,
    'Broken source has non-empty lastSyncError field',
    `error="${brokenSrc?.lastSyncError}"`
  );
}

async function testSecurityAndValidation() {
  console.log('\n── Test: Security & Schema Validation ──');

  // 1. Invalid store payload rejected with 400 and does NOT wipe store
  const before = (await fetchJSON(`${BACKEND_URL}/api/store`)).data;
  const badStore = await fetchJSON(`${BACKEND_URL}/api/store`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
  assert(badStore.status === 400, 'POST /api/store rejects invalid {} with HTTP 400', `status=${badStore.status}`);
  const after = (await fetchJSON(`${BACKEND_URL}/api/store`)).data;
  assert(
    Object.keys(after.channels || {}).length === Object.keys(before.channels || {}).length,
    'Rejected store payload did not wipe existing data'
  );

  // 2. Non-http(s) streamUrl rejected with 400
  const badUrl = await fetchJSON(`${BACKEND_URL}/api/probe`, {
    method: 'POST',
    body: JSON.stringify({ streamUrl: 'file:///etc/passwd' }),
  });
  assert(badUrl.status === 400, 'POST /api/probe rejects file:// streamUrl with 400', `status=${badUrl.status}`);

  // 3. External engineUrl SSRF override rejected with 400
  const badEngine = await fetchJSON(`${BACKEND_URL}/api/probe`, {
    method: 'POST',
    body: JSON.stringify({ cid: ID_SMOOTH, engineUrl: 'http://169.254.169.254:80' }),
  });
  assert(badEngine.status === 400, 'POST /api/probe rejects external engineUrl SSRF with 400', `status=${badEngine.status}`);

  // 4. Disallowed CORS / CSRF origin is explicitly rejected with HTTP 403
  const corsRes = await nodeFetch(`${BACKEND_URL}/api/presets`, {
    headers: { Origin: 'https://evil.example.com' },
  });
  assert(
    corsRes.status === 403 && !corsRes.headers.get('access-control-allow-origin'),
    'CSRF/CORS blocks untrusted external origins with HTTP 403',
    `status=${corsRes.status}, acao=${corsRes.headers.get('access-control-allow-origin')}`
  );

  // 4b. Cross-origin state-mutating POST /api/store/curate rejected with 403
  const csrfPost = await nodeFetch(`${BACKEND_URL}/api/store/curate`, {
    method: 'POST',
    headers: { Origin: 'https://evil.example.com', 'Content-Type': 'text/plain' },
    body: 'purge',
  });
  assert(csrfPost.status === 403, 'CSRF blocks cross-origin POST /api/store/curate with 403', `status=${csrfPost.status}`);

  // 4c. Cloud metadata SSRF on /api/probe rejected with 400
  const metaProbe = await fetchJSON(`${BACKEND_URL}/api/probe`, {
    method: 'POST',
    body: JSON.stringify({ streamUrl: 'http://169.254.169.254/latest/meta-data/' }),
  });
  assert(metaProbe.status === 400, 'SSRF blocks cloud metadata URL in /api/probe with 400', `status=${metaProbe.status}`);

  // 5. Localhost CORS origin allowed
  const okCors = await nodeFetch(`${BACKEND_URL}/api/presets`, {
    headers: { Origin: 'http://localhost:5173' },
  });
  assert(
    okCors.headers.get('access-control-allow-origin') === 'http://localhost:5173',
    'CORS allows localhost Vite dev origin'
  );

  // 6. Removed dead SSRF routes return 404
  const deadPage = await nodeFetch(`${BACKEND_URL}/api/parse/page`, { method: 'POST' });
  assert(deadPage.status === 404, 'Removed /api/parse/page returns 404', `status=${deadPage.status}`);
}

// ══════════════════════════════════════════════════════════════
//  MAIN
// ══════════════════════════════════════════════════════════════

async function main() {
  console.log('╔══════════════════════════════════════════════════╗');
  console.log('║   AceDeck E2E Backend Test Suite (Node 16)      ║');
  console.log('╚══════════════════════════════════════════════════╝');
  console.log(`  Node ${process.version}`);

  try {
    // ── Setup ──
    console.log('\n── Setup ──');
    // Backend runs strictly in isolated ACEDECK_DATA_DIR (data/.e2e-temp); never touches real data/store.json

    mockSourceServer = await createMockSourceServer();
    mockEngineServer = await createMockEngineServer();
    await startBackend();
    console.log(`  Backend started on ${BACKEND_URL}`);

    // Brief pause for server readiness
    await new Promise(r => setTimeout(r, 500));

    // ── Run Tests ──
    await testEngineStatus();
    await testSyncAll();
    await testExactErrorMessages();
    await testProbe();
    await testSecurityAndValidation();
    await testPersistence();
    await testInvalidProbe();
    await testAceStreamApiSource();
    await testHLSProbe();
    await testPresetsEndpoint();
    await testDiscoverEndpoint();

    // ── Report ──
    console.log('\n╔══════════════════════════════════════════════════╗');
    console.log('║   E2E RESULTS                                    ║');
    console.log('╚══════════════════════════════════════════════════╝\n');

    const maxCheck = Math.max(...results.map(r => r.check.length), 10);
    console.log(`${'CHECK'.padEnd(maxCheck)}  RESULT     NOTES`);
    console.log(`${'─'.repeat(maxCheck)}  ${'─'.repeat(9)}  ${'─'.repeat(40)}`);
    for (const r of results) {
      console.log(`${r.check.padEnd(maxCheck)}  ${r.result.padEnd(9)}  ${r.notes}`);
    }

    console.log(`\nTotal: ${totalPassed} passed, ${totalFailed} failed out of ${results.length}\n`);

    if (totalFailed > 0) process.exitCode = 1;

  } catch (err) {
    console.error('\n💥 Test suite crashed:', err);
    process.exitCode = 1;
  } finally {
    // ── Teardown ──
    console.log('── Teardown ──');

    if (backendProcess) {
      backendProcess.kill('SIGTERM');
      // On Windows, also try to kill the process tree
      try { process.kill(backendProcess.pid); } catch {}
      console.log('  Backend process killed');
    }

    if (mockSourceServer) {
      mockSourceServer.close();
      console.log('  Mock source server closed');
    }

    if (mockEngineServer) {
      mockEngineServer.close();
      console.log('  Mock engine server closed');
    }

    // Clean temp data dir
    if (tempDataDir && existsSync(tempDataDir)) {
      try { rmSync(tempDataDir, { recursive: true, force: true }); } catch {}
      console.log('  Cleaned temp data dir');
    }

    console.log('  Done.\n');
  }
}

main();
