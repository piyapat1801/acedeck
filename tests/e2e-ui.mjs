// ── AceDeck Layer 2–3 Automated Browser UI & Responsive E2E Suite ──
// Self-contained, deterministic Playwright Headless Chrome suite against isolated
// Express server (built dist/ + API), mock M3U/HLS/Discover server, and mock Ace Stream Engine.
// Run: npm run test:e2e:ui

import { createServer } from 'node:http';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(__dirname, '..');

// ── Isolated Ports & Paths ──
const APP_PORT = 13089;
const MOCK_SOURCE_PORT = 13090;
const MOCK_ENGINE_PORT = 13091;

const APP_URL = `http://127.0.0.1:${APP_PORT}`;
const MOCK_SOURCE_URL = `http://127.0.0.1:${MOCK_SOURCE_PORT}`;
const MOCK_ENGINE_URL = `http://127.0.0.1:${MOCK_ENGINE_PORT}`;
const TEMP_DATA_DIR = join(PROJECT_ROOT, 'data', '.e2e-ui-temp');
const DIST_INDEX = join(PROJECT_ROOT, 'dist', 'index.html');

// ── Deterministic 40-char Hex Content IDs ──
const ID_SMOOTH        = 'aa11bb22cc33dd44ee55ff66aa11bb22cc33dd44'; // Sky Sports Premier League HD
const ID_BEIN_1        = '1122334455667788990011223344556677889900'; // beIN SPORTS 1 HD
const ID_UFC           = '2233445566778899001122334455667788990011'; // UFC Fight Pass
const ID_FAILOVER_DEAD = 'de01de02de03de04de05de06de07de08de09de10'; // ONE Lumpinee มวยไทย primary (dead)
const ID_FAILOVER_OK   = '0a010a020a030a040a050a060a070a080a090a10'; // ONE Lumpinee มวยไทย backup (ok)
const ID_F1            = '3344556677889900112233445566778899001122'; // Sky Sports F1 50fps
const ID_NBA           = '4455667788990011223344556677889900112233'; // NBA TV
const ID_DISCOVERY     = '5566778899001122334455667788990011223344'; // Discovery Channel
const ID_DEAD          = 'cc33dd44ee55ff66aa11bb22cc33dd44ee55ff66'; // BBC News (dead probe)
const ID_TIER_B        = '6677889900112233445566778899001122334455'; // Local Sports Network (Tier B)
const ID_JUNK          = '7788990011223344556677889900112233445566'; // Adult 18+ XXX (junk)

const ID_DISCOVER_UFC    = '9911223344556677889900112233445566778899';
const ID_DISCOVER_BOXING = '9922334455667788990011223344556677889911';
const ID_DISCOVER_HBO    = '9933445566778899001122334455667788991122';
const ID_DISCOVER_JUNK   = '9944556677889900112233445566778899112233';

// ── Runtime Handles ──
let backendProcess = null;
let mockSourceHandle = null;
let mockEngineHandle = null;
let browser = null;

// ── Mock Engine State ──
const engineState = {
  sessions: {},
  stopCalls: [],
  openedCids: [],
};

// ── Results & Error Tracking ──
const results = [];
let totalPassed = 0;
let totalFailed = 0;

const pageErrors = [];
const unexpectedConsoleErrors = [];
let expectDeadHlsError = false;

function record(condition, check, notes = '') {
  if (condition) {
    results.push({ check, result: '✅ PASS', notes });
    totalPassed++;
  } else {
    results.push({ check, result: '❌ FAIL', notes });
    totalFailed++;
    console.error(`    ❌ FAIL: ${check}${notes ? ` — ${notes}` : ''}`);
  }
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Build 4 minimal 188-byte MPEG-TS null packets (0x47 sync byte, PID 0x1FFF)
function createMinimalTsPayload() {
  const packetCount = 4;
  const buf = Buffer.alloc(188 * packetCount, 0xff);
  for (let i = 0; i < packetCount; i++) {
    const off = i * 188;
    buf[off] = 0x47;
    buf[off + 1] = 0x1f;
    buf[off + 2] = 0xff;
    buf[off + 3] = 0x10;
  }
  return buf;
}

const MINIMAL_TS_BUFFER = createMinimalTsPayload();

// ══════════════════════════════════════════════════════════════
//  MOCK SOURCE / HLS / DISCOVER SERVER (PORT 13090)
// ══════════════════════════════════════════════════════════════

function startMockSourceServer() {
  return new Promise((resolve, reject) => {
    const sockets = new Set();
    const server = createServer((req, res) => {
      const url = new URL(req.url, MOCK_SOURCE_URL);
      const path = url.pathname;

      const corsHeaders = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': '*',
      };

      if (req.method === 'OPTIONS') {
        res.writeHead(204, corsHeaders);
        res.end();
        return;
      }

      if (path === '/playlist.m3u') {
        res.writeHead(200, { ...corsHeaders, 'Content-Type': 'audio/mpegurl; charset=utf-8' });
        res.end(`#EXTM3U
#EXTINF:-1 group-title="Football",Sky Sports Premier League HD
acestream://${ID_SMOOTH}
#EXTINF:-1 group-title="Sports",beIN SPORTS 1 HD
acestream://${ID_BEIN_1}
#EXTINF:-1 group-title="Combat",UFC Fight Pass
acestream://${ID_UFC}
#EXTINF:-1 group-title="Combat",ONE Lumpinee มวยไทย HD
acestream://${ID_FAILOVER_DEAD}
#EXTINF:-1 group-title="Combat",ONE Lumpinee มวยไทย Backup
acestream://${ID_FAILOVER_OK}
#EXTINF:-1 group-title="Motorsport",Sky Sports F1 50fps
acestream://${ID_F1}
#EXTINF:-1 group-title="Sports",NBA TV
acestream://${ID_NBA}
#EXTINF:-1 group-title="Thai TV",ช่อง 3 HD
${MOCK_SOURCE_URL}/live.m3u8
#EXTINF:-1 group-title="Movies",HBO HD
${MOCK_SOURCE_URL}/dead.m3u8
#EXTINF:-1 group-title="Documentary",Discovery Channel
acestream://${ID_DISCOVERY}
#EXTINF:-1 group-title="News",BBC News
acestream://${ID_DEAD}
#EXTINF:-1 group-title="Sports",Local Sports Network
acestream://${ID_TIER_B}
#EXTINF:-1 group-title="Adult",Adult 18+ XXX
acestream://${ID_JUNK}
`);
        return;
      }

      if (path === '/live.m3u8') {
        res.writeHead(200, { ...corsHeaders, 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(`#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:4
#EXT-X-MEDIA-SEQUENCE:0
#EXTINF:4.0,
${MOCK_SOURCE_URL}/seg.ts
#EXT-X-ENDLIST
`);
        return;
      }

      if (path === '/seg.ts') {
        res.writeHead(200, {
          ...corsHeaders,
          'Content-Type': 'video/mp2t',
          'Content-Length': String(MINIMAL_TS_BUFFER.length),
        });
        res.end(MINIMAL_TS_BUFFER);
        return;
      }

      if (path === '/dead.m3u8') {
        res.writeHead(500, { ...corsHeaders, 'Content-Type': 'text/plain' });
        res.end('Simulated HLS upstream error');
        return;
      }

      if (path === '/logo.png') {
        const png1x1 = Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
          'base64'
        );
        res.writeHead(200, { ...corsHeaders, 'Content-Type': 'image/png', 'Content-Length': String(png1x1.length) });
        res.end(png1x1);
        return;
      }

      if (path === '/discover-api') {
        const q = (url.searchParams.get('query') || '').toLowerCase();
        res.writeHead(200, { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' });
        if (q.includes('zzzzempty')) {
          res.end(JSON.stringify([]));
          return;
        }
        res.end(JSON.stringify([
          { content_id: ID_DISCOVER_UFC, name: 'UFC 310 Live', categories: ['Sports'], availability: 0.92 },
          { content_id: ID_DISCOVER_BOXING, name: 'Boxing Championship', categories: ['Sports'], availability: 0.85 },
          { content_id: ID_DISCOVER_HBO, name: 'HBO Cinema', categories: ['Movies'], availability: 0.80 },
          { content_id: ID_DISCOVER_JUNK, name: 'Adult 18+ Junk', categories: ['Adult'], availability: 0.95 },
        ]));
        return;
      }

      if (path === '/espn/soccer/eng.1/scoreboard') {
        const soonIso = new Date(Date.now() + 2 * 3600 * 1000).toISOString();
        res.writeHead(200, { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          events: [
            {
              id: 'ui-epl-202',
              date: soonIso,
              name: 'Man City vs Liverpool',
              competitions: [{
                date: soonIso,
                competitors: [
                  { homeAway: 'home', team: { shortDisplayName: 'Man City', abbreviation: 'MCI' } },
                  { homeAway: 'away', team: { shortDisplayName: 'Liverpool', abbreviation: 'LIV' } },
                ],
                status: { type: { state: 'pre', shortDetail: 'Upcoming' } },
                broadcasts: [{ names: ['Sky Sports Premier League'] }],
              }],
            },
          ],
        }));
        return;
      }

      if (path.startsWith('/espn/')) {
        res.writeHead(200, { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ events: [] }));
        return;
      }

      if (path === '/jolpi-f1') {
        const tomorrow = new Date(Date.now() + 24 * 3600 * 1000);
        const raceDate = tomorrow.toISOString().slice(0, 10);
        res.writeHead(200, { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          MRData: {
            RaceTable: {
              Races: [
                {
                  round: '9',
                  raceName: 'Silverstone Grand Prix',
                  date: raceDate,
                  time: '14:00:00Z',
                },
              ],
            },
          },
        }));
        return;
      }

      res.writeHead(404, corsHeaders);
      res.end('Not found');
    });

    server.on('connection', (sock) => {
      sockets.add(sock);
      sock.on('close', () => sockets.delete(sock));
    });
    server.on('error', reject);
    server.listen(MOCK_SOURCE_PORT, '127.0.0.1', () => {
      console.log(`  [mock-source] Listening on ${MOCK_SOURCE_URL}`);
      resolve({
        server,
        close: () => {
          for (const sock of sockets) sock.destroy();
          server.close();
        },
      });
    });
  });
}

// ══════════════════════════════════════════════════════════════
//  MOCK ACE STREAM ENGINE SERVER (PORT 13091)
// ══════════════════════════════════════════════════════════════

function startMockEngineServer() {
  return new Promise((resolve, reject) => {
    const sockets = new Set();
    let sessionSeq = 0;

    const server = createServer((req, res) => {
      const url = new URL(req.url, MOCK_ENGINE_URL);
      const path = url.pathname;
      const params = url.searchParams;

      // Version check
      if (path === '/webui/api/service' && params.get('method') === 'get_version') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ result: { version: '3.2.1-ui-mock' } }));
        return;
      }

      // Stream start / pre-flight check
      if (path === '/ace/getstream') {
        const cid = (params.get('id') || params.get('infohash') || '').toLowerCase();
        const format = params.get('format');

        if (cid === ID_FAILOVER_DEAD) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'failed to load content' }));
          return;
        }

        if (format === 'json') {
          const sessionId = `ui-sess-${++sessionSeq}-${cid.slice(0, 8)}`;
          engineState.sessions[sessionId] = { cid, pollCount: 0 };
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            stat_url: `${MOCK_ENGINE_URL}/stat/${sessionId}`,
            command_url: `${MOCK_ENGINE_URL}/cmd/${sessionId}`,
          }));
          return;
        }

        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end();
        return;
      }

      // Telemetry stat endpoint
      if (path.startsWith('/stat/')) {
        const sessionId = path.slice('/stat/'.length);
        const session = engineState.sessions[sessionId];
        if (!session) {
          res.writeHead(404);
          res.end('Session not found');
          return;
        }

        session.pollCount++;
        const cid = session.cid;
        let stat;
        if (cid === ID_FAILOVER_OK) {
          stat = { status: 'dl', peers: 45, speed_down: 900, speed_up: 120 };
        } else if (cid === ID_SMOOTH) {
          stat = { status: 'dl', peers: 40, speed_down: 850, speed_up: 110 };
        } else if (cid === ID_DEAD) {
          stat = { status: 'prebuf', peers: 0, speed_down: 0, speed_up: 0 };
        } else {
          stat = { status: 'dl', peers: 18, speed_down: 600, speed_up: 80 };
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(stat));
        return;
      }

      // Session teardown command endpoint
      if (path.startsWith('/cmd/')) {
        const sessionId = path.slice('/cmd/'.length);
        const method = params.get('method');
        if (method === 'stop' && engineState.sessions[sessionId]) {
          engineState.stopCalls.push(engineState.sessions[sessionId].cid);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ result: 'ok' }));
        return;
      }

      // Local player control API
      if (path === '/server/api') {
        const method = params.get('method');
        if (method === 'get_available_players') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            result: {
              players: [{ id: 'p1', name: 'Ace Player HD' }],
            },
          }));
          return;
        }
        if (method === 'open_in_player') {
          const openedCid = (params.get('content_id') || params.get('infohash') || '').toLowerCase();
          if (openedCid) engineState.openedCids.push(openedCid);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ result: 'ok' }));
          return;
        }
      }

      res.writeHead(404);
      res.end('Not found');
    });

    server.on('connection', (sock) => {
      sockets.add(sock);
      sock.on('close', () => sockets.delete(sock));
    });
    server.on('error', reject);
    server.listen(MOCK_ENGINE_PORT, '127.0.0.1', () => {
      console.log(`  [mock-engine] Listening on ${MOCK_ENGINE_URL}`);
      resolve({
        server,
        close: () => {
          for (const sock of sockets) sock.destroy();
          server.close();
        },
      });
    });
  });
}

// ══════════════════════════════════════════════════════════════
//  ISOLATED ACEDECK BACKEND (PORT 13089)
// ══════════════════════════════════════════════════════════════

function startBackend() {
  return new Promise((resolve, reject) => {
    if (existsSync(TEMP_DATA_DIR)) {
      rmSync(TEMP_DATA_DIR, { recursive: true, force: true });
    }
    mkdirSync(TEMP_DATA_DIR, { recursive: true });

    const initialStore = {
      storeVersion: 2,
      settings: {
        engineHost: '127.0.0.1',
        enginePort: MOCK_ENGINE_PORT,
        probeDurationSec: 4,
        autoPromote: true,
      },
      sources: [],
      channels: {},
      schedule: [],
    };
    writeFileSync(join(TEMP_DATA_DIR, 'store.json'), JSON.stringify(initialStore, null, 2), 'utf-8');

    const env = {
      ...process.env,
      ACEDECK_PORT: String(APP_PORT),
      ACEDECK_DATA_DIR: TEMP_DATA_DIR,
      ACEDECK_DISABLE_BG_SYNC: '1',
      ACEDECK_LOCAL_SOURCES_PATH: join(TEMP_DATA_DIR, 'sources.local.json'),
      ACEDECK_DISCOVER_API_URL: `${MOCK_SOURCE_URL}/discover-api`,
      ACEDECK_ESPN_BASE_URL: `${MOCK_SOURCE_URL}/espn`,
      ACEDECK_JOLPI_F1_URL: `${MOCK_SOURCE_URL}/jolpi-f1`,
    };

    backendProcess = spawn('node', ['server/index.mjs'], {
      cwd: PROJECT_ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let started = false;
    const timeout = setTimeout(() => {
      if (!started) reject(new Error('AceDeck server failed to start within 10s'));
    }, 10000);

    backendProcess.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      if (text.includes('AceDeck Server running') && !started) {
        started = true;
        clearTimeout(timeout);
        resolve();
      }
    });

    backendProcess.stderr.on('data', (chunk) => {
      const text = chunk.toString().trim();
      if (text) console.error(`  [backend stderr] ${text}`);
    });

    backendProcess.on('error', (err) => {
      if (!started) {
        clearTimeout(timeout);
        reject(err);
      }
    });

    backendProcess.on('exit', (code) => {
      if (!started) {
        clearTimeout(timeout);
        reject(new Error(`AceDeck server exited prematurely with code ${code}`));
      }
    });
  });
}

// ══════════════════════════════════════════════════════════════
//  PLAYWRIGHT LAUNCHER (AUTO-DETECT CHROME / EDGE)
// ══════════════════════════════════════════════════════════════

async function launchBrowser() {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ];

  for (const exePath of candidates) {
    if (existsSync(exePath)) {
      console.log(`  [browser] Launching headless executable: ${exePath}`);
      return await chromium.launch({
        headless: true,
        executablePath: exePath,
        args: ['--no-sandbox', '--disable-gpu', '--autoplay-policy=no-user-gesture-required'],
      });
    }
  }

  console.log('  [browser] Launching headless channel: chrome');
  return await chromium.launch({
    headless: true,
    channel: 'chrome',
    args: ['--no-sandbox', '--disable-gpu', '--autoplay-policy=no-user-gesture-required'],
  });
}

// ══════════════════════════════════════════════════════════════
//  DOM LOCATOR HELPERS
// ══════════════════════════════════════════════════════════════

function getDesktopSidebar(page) {
  return page.locator('aside', { hasText: 'หมวดหมู่ช่อง' }).first();
}

function getDesktopSchedule(page) {
  return page.locator('aside', { hasText: 'ตารางแข่ง' }).first();
}

function getChannelCards(page) {
  return page.locator('main .grid > div');
}

function getCardByName(page, canonicalName) {
  return getChannelCards(page).filter({
    has: page.locator('h3', { hasText: new RegExp(`^${escapeRegExp(canonicalName)}$`) }),
  }).first();
}

async function waitHidden(locator, timeout = 5000) {
  await locator.waitFor({ state: 'hidden', timeout });
}

async function isVisibleSafe(locator, timeout = 3000) {
  try {
    await locator.waitFor({ state: 'visible', timeout });
    return true;
  } catch {
    return false;
  }
}

// ══════════════════════════════════════════════════════════════
//  JOURNEY 1: ONBOARDING & SOURCES MODAL
// ══════════════════════════════════════════════════════════════

async function testJourney1Onboarding(page) {
  console.log('\n── Journey 1: Onboarding & SourcesModal ──');

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });

  const emptyHeading = page.getByRole('heading', { name: 'ยังไม่มีช่องในระบบ' });
  record(await isVisibleSafe(emptyHeading, 10000), 'J1.1 Empty state heading shown', 'ยังไม่มีช่องในระบบ');

  const addSourceCta = page.locator('main').getByRole('button', { name: 'เพิ่มแหล่งข้อมูล' });
  record(await isVisibleSafe(addSourceCta, 5000), 'J1.2 Primary CTA เพิ่มแหล่งข้อมูล visible');

  const sidebar = getDesktopSidebar(page);
  const engineOnlineBadge = sidebar.getByText('Engine ออนไลน์', { exact: true });
  record(
    await isVisibleSafe(engineOnlineBadge, 8000),
    'J1.3 Engine badge shows Engine ออนไลน์',
    'Connected to mock engine :13091'
  );

  // Open SourcesModal
  await addSourceCta.click();
  const sourcesDialog = page.locator('[role="dialog"]', { hasText: 'จัดการแหล่งข้อมูล' });
  record(await isVisibleSafe(sourcesDialog, 5000), 'J1.4 SourcesModal opens');

  // Switch to เพิ่มใหม่ tab
  await sourcesDialog.getByRole('tab', { name: 'เพิ่มใหม่' }).click();

  // Invalid URL validation
  await sourcesDialog.locator('#src-name').fill('Mock M3U Source');
  await sourcesDialog.locator('#src-url').fill('not-a-url');
  await sourcesDialog.getByRole('button', { name: 'บันทึกแหล่งข้อมูล' }).click();
  const invalidUrlErr = sourcesDialog.getByText('URL ต้องขึ้นต้นด้วย http:// หรือ https://');
  record(await isVisibleSafe(invalidUrlErr, 3000), 'J1.5 Invalid URL shows Thai validation error');

  // Add valid Mock M3U
  const mockPlaylistUrl = `${MOCK_SOURCE_URL}/playlist.m3u`;
  await sourcesDialog.locator('#src-url').fill(mockPlaylistUrl);
  await sourcesDialog.getByRole('button', { name: 'บันทึกแหล่งข้อมูล' }).click();

  // Modal automatically switches back to sources tab after adding
  const sourceRowVisible = await isVisibleSafe(sourcesDialog.getByText('Mock M3U Source'), 4000);
  record(sourceRowVisible, 'J1.6 Valid M3U source added and listed');

  // Duplicate URL warning
  await sourcesDialog.getByRole('tab', { name: 'เพิ่มใหม่' }).click();
  await sourcesDialog.locator('#src-name').fill('Duplicate M3U');
  await sourcesDialog.locator('#src-url').fill(mockPlaylistUrl);
  const dupWarning = sourcesDialog.getByText('URL นี้มีอยู่ในแหล่งข้อมูลแล้ว');
  const submitBtnDisabled = await sourcesDialog.getByRole('button', { name: 'บันทึกแหล่งข้อมูล' }).isDisabled();
  record(
    (await isVisibleSafe(dupWarning, 3000)) && submitBtnDisabled,
    'J1.7 Duplicate URL shows warning and disables submit'
  );

  // Switch back to แหล่งข้อมูล tab & click ซิงค์ทั้งหมด
  await sourcesDialog.getByRole('tab', { name: /^แหล่งข้อมูล/ }).click();
  await sourcesDialog.getByRole('button', { name: 'ซิงค์ทั้งหมด' }).click();

  const syncToast = page.locator('[role="status"]').filter({ hasText: 'ซิงค์เสร็จสิ้น' });
  const syncToastVisible = await isVisibleSafe(syncToast, 10000);
  const syncToastText = syncToastVisible ? ((await syncToast.textContent()) || '').trim() : '';
  record(
    syncToastVisible && syncToastText.includes('1/1'),
    'J1.8 Sync toast confirms 1/1 source synced',
    syncToastText || 'no toast'
  );

  // Close modal via Escape
  await page.keyboard.press('Escape');
  await waitHidden(sourcesDialog, 5000);
  record(!(await sourcesDialog.isVisible()), 'J1.9 SourcesModal closes on Escape');

  // Verify channels appear and 18+ junk is hidden in default curated (S+A) mode
  const skyVisible = await isVisibleSafe(getCardByName(page, 'Sky Sports Premier League'), 5000);
  const oneVisible = await isVisibleSafe(getCardByName(page, 'ONE Lumpinee มวยไทย'), 5000);
  const ch3Visible = await isVisibleSafe(getCardByName(page, 'ช่อง 3'), 5000);
  const hboVisible = await isVisibleSafe(getCardByName(page, 'HBO'), 5000);
  const junkCount = await getCardByName(page, 'Adult 18+ XXX').count();

  record(
    skyVisible && oneVisible && ch3Visible && hboVisible,
    'J1.10 Curated channels rendered in grid',
    `count=${await getChannelCards(page).count()}`
  );
  record(junkCount === 0, 'J1.11 18+ junk hidden in default คัดช่องดี (S+A) mode');
}

// ══════════════════════════════════════════════════════════════
//  JOURNEY 2: 11 CATEGORIES, SEARCH, SHORTCUTS, FILTERS & SORT
// ══════════════════════════════════════════════════════════════

async function testJourney2CategoriesAndFilters(page) {
  console.log('\n── Journey 2: 11 Categories, Search, Shortcuts, Filters & Sort ──');

  const sidebar = getDesktopSidebar(page);
  const expectedCategories = [
    'ทั้งหมด',
    'รายการโปรด',
    'ฟุตบอล',
    'beIN SPORTS',
    'มวย / Combat',
    'F1 & มอเตอร์สปอร์ต',
    'กีฬาอื่นๆ',
    'ช่องไทย',
    'หนัง & บันเทิง',
    'สารคดี & ข่าว',
    'ต่างประเทศ',
  ];

  let visibleCatCount = 0;
  for (const label of expectedCategories) {
    const btn = sidebar.locator(`button[aria-label="${label}"]`);
    if (await btn.isVisible()) visibleCatCount++;
  }
  record(
    visibleCatCount === 11,
    'J2.1 All 11 sidebar category buttons render cleanly',
    `${visibleCatCount}/11 visible`
  );

  // Category: มวย / Combat
  await sidebar.locator('button[aria-label="มวย / Combat"]').click();
  const combatOk =
    (await isVisibleSafe(getCardByName(page, 'UFC Fight Pass'), 3000)) &&
    (await isVisibleSafe(getCardByName(page, 'ONE Lumpinee มวยไทย'), 3000)) &&
    (await getCardByName(page, 'HBO').count()) === 0;
  record(combatOk, 'J2.2 Category มวย / Combat shows UFC & ONE only');

  // Category: หนัง & บันเทิง
  await sidebar.locator('button[aria-label="หนัง & บันเทิง"]').click();
  const moviesOk =
    (await isVisibleSafe(getCardByName(page, 'HBO'), 3000)) &&
    (await getCardByName(page, 'UFC Fight Pass').count()) === 0;
  record(moviesOk, 'J2.3 Category หนัง & บันเทิง shows HBO');

  // Category: สารคดี & ข่าว
  await sidebar.locator('button[aria-label="สารคดี & ข่าว"]').click();
  const docsOk =
    (await isVisibleSafe(getCardByName(page, 'Discovery Channel'), 3000)) &&
    (await isVisibleSafe(getCardByName(page, 'BBC News'), 3000));
  record(docsOk, 'J2.4 Category สารคดี & ข่าว shows Discovery & BBC');

  // Category: ช่องไทย
  await sidebar.locator('button[aria-label="ช่องไทย"]').click();
  const thaiOk =
    (await isVisibleSafe(getCardByName(page, 'ช่อง 3'), 3000)) &&
    (await getCardByName(page, 'Discovery Channel').count()) === 0;
  record(thaiOk, 'J2.5 Category ช่องไทย shows ช่อง 3');

  // Back to ทั้งหมด
  await sidebar.locator('button[aria-label="ทั้งหมด"]').click();
  const allCount = await getChannelCards(page).count();
  record(allCount >= 10, 'J2.6 Category ทั้งหมด restores full curated grid', `count=${allCount}`);

  // Keyboard shortcut '/' focuses search input
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  await page.keyboard.press('/');
  const searchInput = page.locator('header input[placeholder*="ค้นหาช่อง"]');
  const isSearchFocused = await searchInput.evaluate(el => document.activeElement === el);
  record(isSearchFocused, 'J2.7 Pressing / focuses header search input');

  // Type "Sky Sports" -> filters grid
  await page.keyboard.type('Sky Sports');
  const skyCount = await getChannelCards(page).count();
  const skyMatchOk =
    skyCount === 2 &&
    (await getCardByName(page, 'Sky Sports Premier League').isVisible()) &&
    (await getCardByName(page, 'Sky Sports F1').isVisible());
  record(skyMatchOk, 'J2.8 Search "Sky Sports" filters grid accurately', `matched=${skyCount}`);

  // Type no-match query -> empty state + reset + discover button
  await searchInput.fill('zzzz-no-match-xyz');
  const noMatchText = page.getByText('ไม่พบช่องที่ตรงกับเงื่อนไข');
  const resetFiltersBtn = page.getByRole('button', { name: 'ล้างตัวกรองทั้งหมด' });
  const discoverSearchBtn = page.getByRole('button', { name: /ค้นหาช่องสด.*zzzz-no-match-xyz/ });

  const noMatchOk =
    (await isVisibleSafe(noMatchText, 3000)) &&
    (await isVisibleSafe(resetFiltersBtn, 3000)) &&
    (await isVisibleSafe(discoverSearchBtn, 3000));
  record(noMatchOk, 'J2.9 Unmatched search shows empty state, reset CTA, and live discover CTA');

  // Click ล้างตัวกรองทั้งหมด -> restores grid
  await resetFiltersBtn.click();
  const restoredCount = await getChannelCards(page).count();
  record(
    restoredCount === allCount && (await searchInput.inputValue()) === '',
    'J2.10 ล้างตัวกรองทั้งหมด clears query and restores grid',
    `restored=${restoredCount}`
  );

  // Escape while search focused clears search
  await page.keyboard.press('/');
  await page.keyboard.type('HBO');
  const hboFiltered = (await getChannelCards(page).count()) === 1;
  await page.keyboard.press('Escape');
  const afterEscEmpty = (await searchInput.inputValue()) === '' && (await getChannelCards(page).count()) === allCount;
  record(hboFiltered && afterEscEmpty, 'J2.11 Escape while search focused clears search and restores grid');

  // Curation dropdown: sports (S+A+B) -> all -> curated (S+A)
  const curationSelect = page.locator('select[aria-label="ระดับการคัดกรองช่อง"]');
  await curationSelect.selectOption('sports');
  const hasTierBInSports =
    (await isVisibleSafe(getCardByName(page, 'Local Sports Network'), 3000)) &&
    (await getCardByName(page, 'Adult 18+ XXX').count()) === 0;
  record(hasTierBInSports, 'J2.12 Curation "คอนเทนต์ทั้งหมด (S+A+B)" shows Tier B, hides 18+ junk');

  await curationSelect.selectOption('all');
  const hasJunkInAll = await isVisibleSafe(getCardByName(page, 'Adult 18+ XXX'), 3000);
  record(hasJunkInAll, 'J2.13 Curation "ทั้งหมด (รวมช่องทั่วไป)" includes junk channels');

  await curationSelect.selectOption('curated');
  const curatedBack =
    (await getCardByName(page, 'Adult 18+ XXX').count()) === 0 &&
    (await getCardByName(page, 'Local Sports Network').count()) === 0;
  record(curatedBack, 'J2.14 Curation back to "คัดช่องดี (S+A)" hides Tier B & junk');

  // Sort dropdown: name -> peers -> score
  const sortSelect = page.locator('select[aria-label="เรียงลำดับช่อง"]');
  await sortSelect.selectOption('name');
  const namesOrder = await page.locator('main .grid > div h3').allTextContents();
  const expectedNamesOrder = await page.evaluate(
    (names) => [...names].sort((a, b) => a.localeCompare(b)),
    namesOrder
  );
  const sortedByName = namesOrder.length > 0 && namesOrder.every((n, i) => n === expectedNamesOrder[i]);
  record(sortedByName, 'J2.15 Sort by name orders cards alphabetically', `first="${namesOrder[0]}"`);

  await sortSelect.selectOption('peers');
  record((await sortSelect.inputValue()) === 'peers', 'J2.16 Sort by peers selectable');

  await sortSelect.selectOption('score');
  record((await sortSelect.inputValue()) === 'score', 'J2.17 Sort back to score');
}

// ══════════════════════════════════════════════════════════════
//  JOURNEY 3: CHANNEL CARD ACTIONS, FAVORITE, PROBE, LOGO & BATCH CANCEL
// ══════════════════════════════════════════════════════════════

async function testJourney3CardActionsAndProbe(page) {
  console.log('\n── Journey 3: Channel Card Actions, Favorite, Probe, Logo & Batch Cancel ──');

  const sidebar = getDesktopSidebar(page);

  // Favorite star on first card
  const firstCard = getChannelCards(page).first();
  const firstCardName = (await firstCard.locator('h3').textContent())?.trim() || '';
  await firstCard.locator('button[aria-label="เพิ่มในรายการโปรด"]').click();

  const favCountText = await sidebar.locator('button[aria-label="รายการโปรด"] span.font-mono').textContent();
  record(
    favCountText?.trim() === '1',
    'J3.1 Favorite toggle updates รายการโปรด sidebar count to 1',
    `card="${firstCardName}", count=${favCountText?.trim()}`
  );

  // Probe Sky Sports Premier League
  const skyCard = getCardByName(page, 'Sky Sports Premier League');
  await skyCard.locator('button[aria-label="ทดสอบความลื่นไหล"]').click();

  const smoothBadge = skyCard.getByText('ลื่นไหล');
  const becameSmooth = await isVisibleSafe(smoothBadge, 12000);
  const scoreText = becameSmooth
    ? (await skyCard.locator('span.font-mono', { hasText: /^\d+$/ }).first().textContent())?.trim()
    : '0';
  const scoreNum = Number(scoreText);
  record(
    becameSmooth && scoreNum >= 70,
    'J3.2 Probe Sky Sports Premier League turns ลื่นไหล (score >= 70)',
    `score=${scoreNum}`
  );

  // Workspace header ช่องลื่นไหล >= 1
  const smoothKpiVal = Number(
    (await page.locator('[data-testid="workspace-smooth-count"]').textContent())?.trim() || '0'
  );
  record(smoothKpiVal >= 1, 'J3.3 Workspace header ช่องลื่นไหล >= 1 after probe', `kpi=${smoothKpiVal}`);

  // Open ⋯ dropdown -> ปักหมุดเป็นลิงก์หลัก
  await skyCard.locator('button[aria-label="ตัวเลือกเพิ่มเติม"]').click();
  const pinItem = page.getByRole('menuitem', { name: 'ปักหมุดเป็นลิงก์หลัก' });
  await pinItem.waitFor({ state: 'visible', timeout: 4000 });
  await pinItem.click();
  await waitHidden(page.locator('[role="menu"]'), 4000);

  const pinnedBadge = skyCard.getByText('ปักหมุด');
  record(await isVisibleSafe(pinnedBadge, 3000), 'J3.4 Pin primary displays ปักหมุด badge');

  // Open ⋯ dropdown -> แก้ไขโลโก้ช่อง -> invalid ftp://bad -> error -> cancel
  await skyCard.locator('button[aria-label="ตัวเลือกเพิ่มเติม"]').click();
  const editLogoItem = page.getByRole('menuitem', { name: 'แก้ไขโลโก้ช่อง' });
  await editLogoItem.waitFor({ state: 'visible', timeout: 4000 });
  await editLogoItem.click();
  await waitHidden(page.locator('[role="menu"]'), 4000);

  const logoInput = skyCard.locator('input[placeholder*="วาง URL โลโก้"]');
  await logoInput.waitFor({ state: 'visible', timeout: 3000 });
  await logoInput.fill('ftp://bad');
  await skyCard.getByRole('button', { name: 'บันทึก' }).click();

  const logoErr = skyCard.getByText('กรุณากรอก URL ที่ขึ้นต้นด้วย http:// หรือ https://');
  record(await isVisibleSafe(logoErr, 3000), 'J3.5 Logo editor rejects ftp://bad with Thai error');

  await skyCard.getByRole('button', { name: 'ยกเลิก' }).click();
  await waitHidden(logoInput, 3000);
  record(!(await logoInput.isVisible()), 'J3.6 Logo editor closes cleanly on ยกเลิก');

  // Batch Test & Immediate Cancel
  const batchBtn = page.locator('header button[aria-label="ทดสอบช่อง"]');
  await batchBtn.click();

  const cancelBtn = page.locator('header button[aria-label="ยกเลิกทดสอบ"]');
  const progressBar = page.getByText(/^กำลังทดสอบ \d+ \/ \d+$/);
  const batchStarted =
    (await isVisibleSafe(cancelBtn, 4000)) && (await isVisibleSafe(progressBar, 4000));
  record(batchStarted, 'J3.7 Batch test starts and shows progress bar & cancel button');

  await cancelBtn.click();
  await waitHidden(progressBar, 5000);
  const batchStoppedCleanly = await isVisibleSafe(batchBtn, 5000);
  record(batchStoppedCleanly, 'J3.8 Batch test cancels immediately without hanging');
}

// ══════════════════════════════════════════════════════════════
//  JOURNEY 4: SMART ACE STREAM AUTO-FAILOVER
// ══════════════════════════════════════════════════════════════

async function testJourney4AutoFailover(page) {
  console.log('\n── Journey 4: Smart Ace Stream Auto-Failover ──');

  engineState.openedCids = [];

  const oneCard = getCardByName(page, 'ONE Lumpinee มวยไทย');
  await oneCard.scrollIntoViewIfNeeded();
  const beforeCidShown = (await oneCard.textContent()) || '';
  record(
    beforeCidShown.includes(ID_FAILOVER_DEAD.slice(0, 10)),
    'J4.1 ONE Lumpinee มวยไทย starts with dead primary CID',
    `prefix=${ID_FAILOVER_DEAD.slice(0, 10)}`
  );

  await oneCard.getByRole('button', { name: 'เล่น' }).click();

  const failoverToast = page.locator('[role="status"]').filter({ hasText: 'ด้วยลิงก์สำรองสำเร็จ' });
  const toastOk = await isVisibleSafe(failoverToast, 10000);
  record(toastOk, 'J4.2 Failover toast confirms playback with backup link');

  const openedOk =
    engineState.openedCids.includes(ID_FAILOVER_OK) &&
    !engineState.openedCids.includes(ID_FAILOVER_DEAD);
  record(
    openedOk,
    'J4.3 Engine opened backup ID_FAILOVER_OK (and NOT ID_FAILOVER_DEAD)',
    `openedCids=${JSON.stringify(engineState.openedCids)}`
  );

  // Verify auto-promotion replaced primary CID on card
  const afterCidShown = (await oneCard.textContent()) || '';
  record(
    afterCidShown.includes(ID_FAILOVER_OK.slice(0, 10)),
    'J4.4 Working backup auto-promoted to primary on card',
    `newPrefix=${ID_FAILOVER_OK.slice(0, 10)}`
  );
}

// ══════════════════════════════════════════════════════════════
//  JOURNEY 5: BUILT-IN WEB HLS PLAYER (HlsPlayerDialog)
// ══════════════════════════════════════════════════════════════

async function testJourney5HlsPlayer(page) {
  console.log('\n── Journey 5: Built-in Web HLS Player (HlsPlayerDialog) ──');

  // 1. Live HLS: ช่อง 3
  const ch3Card = getCardByName(page, 'ช่อง 3');
  await ch3Card.scrollIntoViewIfNeeded();
  await ch3Card.getByRole('button', { name: 'เล่น' }).click();

  const ch3Dialog = page.locator('[role="dialog"]').filter({
    has: page.getByRole('heading', { name: 'ช่อง 3' }),
  });
  const dialogOpened = await isVisibleSafe(ch3Dialog, 8000);
  record(dialogOpened, 'J5.1 Lazy-loaded HlsPlayerDialog opens for ช่อง 3');

  const videoVisible = await isVisibleSafe(ch3Dialog.locator('video'), 5000);
  record(videoVisible, 'J5.2 <video> element renders inside HlsPlayerDialog');

  const copyBtnVisible = await isVisibleSafe(ch3Dialog.getByRole('button', { name: 'คัดลอก URL' }), 3000);
  const openOrigVisible = await isVisibleSafe(ch3Dialog.getByRole('link', { name: 'เปิดลิงก์ต้นทาง' }), 3000);
  const vlcFooterVisible = await isVisibleSafe(ch3Dialog.getByRole('button', { name: 'เปิดใน VLC (.m3u)' }), 3000);
  record(
    copyBtnVisible && openOrigVisible && vlcFooterVisible,
    'J5.3 HlsPlayerDialog footer actions visible (คัดลอก URL, เปิดลิงก์ต้นทาง, เปิดใน VLC (.m3u))'
  );

  await page.keyboard.press('Escape');
  await waitHidden(ch3Dialog, 5000);
  record(!(await ch3Dialog.isVisible()), 'J5.4 HlsPlayerDialog closes on Escape');

  // 2. Dead HLS (HTTP 500): HBO -> triggers deterministic fatal error recovery UI
  expectDeadHlsError = true;
  try {
    const hboCard = getCardByName(page, 'HBO');
    await hboCard.scrollIntoViewIfNeeded();
    await hboCard.getByRole('button', { name: 'เล่น' }).click();

    const hboDialog = page.locator('[role="dialog"]').filter({
      has: page.getByRole('heading', { name: 'HBO' }),
    });
    await hboDialog.waitFor({ state: 'visible', timeout: 6000 });

    const retryBtn = hboDialog.getByRole('button', { name: 'ลองใหม่' });
    const downloadVlcBtn = hboDialog.getByRole('button', { name: 'ดาวน์โหลด .m3u เปิดใน VLC' });

    const errorRecoveryVisible =
      (await isVisibleSafe(retryBtn, 10000)) && (await isVisibleSafe(downloadVlcBtn, 4000));
    const bothEnabled =
      errorRecoveryVisible && (await retryBtn.isEnabled()) && (await downloadVlcBtn.isEnabled());
    const hboDialogSnapshot = bothEnabled
      ? 'recovery buttons visible & enabled'
      : `stuck text: ${((await hboDialog.textContent()) || '').replace(/\s+/g, ' ').trim().slice(0, 90)}`;

    record(
      bothEnabled,
      'J5.5 Dead HLS (HTTP 500) displays clickable ลองใหม่ and ดาวน์โหลด .m3u เปิดใน VLC buttons',
      hboDialogSnapshot
    );

    // Click ดาวน์โหลด .m3u เปิดใน VLC to verify click handler works cleanly
    if (bothEnabled) {
      await downloadVlcBtn.click();
      const dlToast = page.locator('[role="status"]').filter({ hasText: 'ดาวน์โหลดไฟล์ .m3u สำหรับ HBO แล้ว' });
      record(await isVisibleSafe(dlToast, 4000), 'J5.6 Clicking ดาวน์โหลด .m3u เปิดใน VLC triggers M3U download toast');
    }

    await page.keyboard.press('Escape');
    await waitHidden(hboDialog, 5000);
  } finally {
    await sleep(300);
    expectDeadHlsError = false;
  }
}

// ══════════════════════════════════════════════════════════════
//  JOURNEY 6: LIVE DISCOVER (DiscoverDialog)
// ══════════════════════════════════════════════════════════════

async function testJourney6DiscoverDialog(page) {
  console.log('\n── Journey 6: Live Discover (DiscoverDialog) ──');

  const sidebar = getDesktopSidebar(page);
  await sidebar.locator('button[aria-label="ค้นหาช่องสด"]').click();

  const discoverDialog = page.locator('[role="dialog"]', { hasText: 'ค้นหาช่องสด' });
  await discoverDialog.waitFor({ state: 'visible', timeout: 5000 });

  const idlePrompt = discoverDialog.getByText('ค้นหาช่องถ่ายทอดสดได้ทันที');
  record(await isVisibleSafe(idlePrompt, 3000), 'J6.1 DiscoverDialog opens in clean idle prompt state');

  // 1-char validation
  const discoverInput = discoverDialog.locator('input[aria-label="คำค้นหาช่องสด"]');
  await discoverInput.fill('a');
  await discoverDialog.getByRole('button', { name: 'ค้นหา', exact: true }).click();
  const minCharErr = discoverDialog.getByText('กรุณาพิมพ์คำค้นหาอย่างน้อย 2 ตัวอักษร');
  record(await isVisibleSafe(minCharErr, 3000), 'J6.2 1-char discover search shows Thai validation error');

  // Quick-pick chip UFC
  await discoverDialog.getByRole('button', { name: 'UFC', exact: true }).click();

  const ufcRow = discoverDialog.locator('div.flex.flex-col').filter({ hasText: 'UFC 310 Live' }).first();
  const ufcFound = await isVisibleSafe(ufcRow, 8000);
  const hasCombatLabel = ufcFound && ((await ufcRow.textContent()) || '').includes('มวย / Combat');
  const hasAdultJunk = (await discoverDialog.getByText(/Adult 18\+/i).count()) > 0;

  record(ufcFound && hasCombatLabel, 'J6.3 Quick-pick UFC returns UFC 310 Live labeled มวย / Combat');
  record(!hasAdultJunk, 'J6.4 Adult 18+ Junk filtered out from Discover results');

  // Keyboard shortcut guard: press '/' inside dialog should NOT steal focus to background header search
  await discoverDialog.getByRole('heading', { name: 'ค้นหาช่องสด' }).click();
  await page.keyboard.press('/');
  const headerSearch = page.locator('header input[placeholder*="ค้นหาช่อง"]');
  const headerStoleFocus = await headerSearch.evaluate(el => document.activeElement === el);
  record(!headerStoleFocus, 'J6.5 Pressing / inside DiscoverDialog does NOT focus background header search');

  // Add UFC 310 Live to library -> button becomes disabled อยู่ในคลัง + toast visible above overlay
  const addBtn = ufcRow.getByRole('button', { name: 'เพิ่มเข้าคลัง' });
  await addBtn.click();

  const inLibBtn = ufcRow.getByRole('button', { name: 'อยู่ในคลัง' });
  const inLibDisabled = (await isVisibleSafe(inLibBtn, 4000)) && (await inLibBtn.isDisabled());
  record(inLibDisabled, 'J6.6 Adding discover channel switches button to disabled อยู่ในคลัง');

  const addToast = page.locator('[role="status"]').filter({ hasText: 'UFC 310 Live' });
  const toastVisibleAboveOverlay = await isVisibleSafe(addToast, 4000);
  const toastZIndex = toastVisibleAboveOverlay
    ? await addToast.evaluate(el => parseInt(getComputedStyle(el).zIndex || '0', 10))
    : 0;
  record(
    toastVisibleAboveOverlay && toastZIndex > 50,
    'J6.7 Toast notification is visible above dialog overlay',
    `z-index=${toastZIndex}`
  );

  // Close (Escape) and reopen -> clean idle state (not stuck loading)
  await page.keyboard.press('Escape');
  await waitHidden(discoverDialog, 5000);

  await sidebar.locator('button[aria-label="ค้นหาช่องสด"]').click();
  await discoverDialog.waitFor({ state: 'visible', timeout: 5000 });
  const cleanIdleReopen =
    (await isVisibleSafe(discoverDialog.getByText('ค้นหาช่องถ่ายทอดสดได้ทันที'), 3000)) &&
    (await discoverDialog.locator('[aria-busy="true"]').count()) === 0;
  record(cleanIdleReopen, 'J6.8 Reopening DiscoverDialog resets cleanly to idle (not stuck loading)');

  await page.keyboard.press('Escape');
  await waitHidden(discoverDialog, 5000);
}

// ══════════════════════════════════════════════════════════════
//  JOURNEY 7: 12-LEAGUE SCHEDULE PANEL & DIALOGS
// ══════════════════════════════════════════════════════════════

async function testJourney7SchedulePanel(page) {
  console.log('\n── Journey 7: 12-League Schedule Panel & Dialogs ──');

  const schedulePanel = getDesktopSchedule(page);
  const leagues = ['EPL', 'UCL', 'LaLiga', 'Bundesliga', 'SerieA', 'UEL', 'UFC', 'F1', 'NBA', 'NFL', 'Tennis', 'Golf'];

  let foundLeagues = 0;
  for (const lg of leagues) {
    const pill = schedulePanel.locator('button', { hasText: new RegExp(`^${lg}(?: \\(\\d+\\))?$`) });
    if ((await pill.count()) > 0) foundLeagues++;
  }
  record(
    foundLeagues === 12,
    'J7.1 All 12 league pills exist in SchedulePanel',
    `${foundLeagues}/12 found`
  );

  // Add manual event: UFC 310 Main Event
  await schedulePanel.locator('button[aria-label="เพิ่มรายการแข่ง"]').click();
  const addManualItem = page.getByRole('menuitem', { name: 'เพิ่มรายการเอง' });
  await addManualItem.waitFor({ state: 'visible', timeout: 4000 });
  await addManualItem.click();
  await waitHidden(page.locator('[role="menu"]'), 4000);

  const addDialog = page.locator('[role="dialog"]', { hasText: 'เพิ่มรายการแข่งขัน' });
  await addDialog.waitFor({ state: 'visible', timeout: 4000 });
  await addDialog.locator('#ev-title').fill('UFC 310 Main Event');
  await addDialog.locator('#ev-league').selectOption('UFC');
  await addDialog.getByRole('button', { name: 'เพิ่มรายการ', exact: true }).click();
  await waitHidden(addDialog, 4000);

  const ufcPillWithCount = schedulePanel.locator('button', { hasText: /^UFC \(1\)$/ });
  record(await isVisibleSafe(ufcPillWithCount, 4000), 'J7.2 UFC league pill updates to UFC (1)');

  await ufcPillWithCount.click();
  record(
    await isVisibleSafe(schedulePanel.getByText('UFC 310 Main Event'), 3000),
    'J7.3 Clicking UFC (1) displays "UFC 310 Main Event"'
  );

  // Bulk Paste Matchlist
  await schedulePanel.locator('button[aria-label="เพิ่มรายการแข่ง"]').click();
  const pasteItem = page.getByRole('menuitem', { name: 'วางตารางแข่งหลายรายการ' });
  await pasteItem.waitFor({ state: 'visible', timeout: 4000 });
  await pasteItem.click();
  await waitHidden(page.locator('[role="menu"]'), 4000);

  const pasteDialog = page.locator('[role="dialog"]', { hasText: 'วางตารางแข่งหลายรายการ' });
  await pasteDialog.waitFor({ state: 'visible', timeout: 4000 });
  await pasteDialog.locator('#paste-matchlist').fill('9:00 PM Arsenal vs Chelsea - EPL');

  const previewShows2100 =
    (await isVisibleSafe(pasteDialog.getByText('21:00', { exact: true }), 3000)) &&
    (await isVisibleSafe(pasteDialog.getByText('Arsenal vs Chelsea', { exact: true }), 3000));
  record(previewShows2100, 'J7.4 Paste preview converts 9:00 PM to 21:00 ICT for Arsenal vs Chelsea');

  await pasteDialog.getByRole('button', { name: 'นำเข้า 1 รายการ' }).click();
  await waitHidden(pasteDialog, 4000);

  // Switch back to ทั้งหมด
  await schedulePanel.locator('button', { hasText: /^ทั้งหมด/ }).click();
  const bothEventsVisible =
    (await isVisibleSafe(schedulePanel.getByText('UFC 310 Main Event'), 3000)) &&
    (await isVisibleSafe(schedulePanel.getByText('Arsenal vs Chelsea'), 3000));
  record(bothEventsVisible, 'J7.5 Switching to ทั้งหมด shows both manual and pasted events');

  // Two-step safe delete on "Arsenal vs Chelsea" (preserve UFC 310 Main Event for reload check)
  const arsenalRow = schedulePanel.locator('div.px-4.py-3').filter({ hasText: 'Arsenal vs Chelsea' }).first();
  await arsenalRow.locator('button[aria-label="ลบรายการแข่ง"]').click();

  const confirmDelBtn = arsenalRow.locator('button[aria-label="ยืนยันลบรายการ"]');
  const step1ShowsConfirm =
    (await isVisibleSafe(confirmDelBtn, 3000)) &&
    (await schedulePanel.getByText('Arsenal vs Chelsea').isVisible());
  record(step1ShowsConfirm, 'J7.6 Two-step delete prompts confirmation before removing event');

  await confirmDelBtn.click();
  await waitHidden(schedulePanel.getByText('Arsenal vs Chelsea'), 4000);
  const deletedCleanly =
    (await schedulePanel.getByText('Arsenal vs Chelsea').count()) === 0 &&
    (await schedulePanel.getByText('UFC 310 Main Event').isVisible());
  record(deletedCleanly, 'J7.7 Confirming delete removes target event while keeping UFC 310 Main Event');
}

// ══════════════════════════════════════════════════════════════
//  JOURNEY 8: SETTINGS DIALOG (DRAFT-STATE + VALIDATION + 2-STEP DEMO)
// ══════════════════════════════════════════════════════════════

async function testJourney8SettingsDialog(page) {
  console.log('\n── Journey 8: Settings Dialog (Draft-State + Validation + 2-Step Demo) ──');

  const sidebar = getDesktopSidebar(page);
  const channelCountBefore = await getChannelCards(page).count();

  await sidebar.locator('button[aria-label="ตั้งค่า"]').click();
  const settingsDialog = page.locator('[role="dialog"]', { hasText: 'ตั้งค่าระบบ' });
  await settingsDialog.waitFor({ state: 'visible', timeout: 4000 });

  // Enter invalid port 99999 -> submit -> Thai inline error (proves noValidate works!)
  const portInput = settingsDialog.locator('#settings-port');
  await portInput.fill('99999');
  await settingsDialog.getByRole('button', { name: 'บันทึกการตั้งค่า' }).click();

  const portErr = settingsDialog.getByText('กรุณาระบุ Port ระหว่าง 1 ถึง 65535');
  record(await isVisibleSafe(portErr, 3000), 'J8.1 Invalid port 99999 shows Thai inline error (noValidate works)');

  // Cancel discards draft -> reopen shows port reset to 13091
  await settingsDialog.getByRole('button', { name: 'ยกเลิก' }).last().click();
  await waitHidden(settingsDialog, 4000);

  await sidebar.locator('button[aria-label="ตั้งค่า"]').click();
  await settingsDialog.waitFor({ state: 'visible', timeout: 4000 });
  // Allow SettingsDialog's useEffect([open, settings]) draft reset to commit
  await page.waitForFunction(
    (expected) => {
      const el = document.querySelector('#settings-port');
      return el && el.value === expected;
    },
    String(MOCK_ENGINE_PORT),
    { timeout: 1500 }
  ).catch(() => {});
  const resetPortVal = await settingsDialog.locator('#settings-port').inputValue();
  record(
    resetPortVal === String(MOCK_ENGINE_PORT),
    'J8.2 Reopening Settings resets discarded draft port back to 13091',
    `port=${resetPortVal}`
  );

  // Two-step demo confirmation -> cancel does NOT overwrite channels
  await settingsDialog.getByRole('button', { name: 'โหลดข้อมูลตัวอย่าง (แทนที่ข้อมูลปัจจุบัน)' }).click();
  const confirmBox = settingsDialog.locator('div').filter({
    hasText: 'การโหลดข้อมูลตัวอย่างจะแทนที่รายชื่อช่องและตารางแข่งปัจจุบันทั้งหมด',
  }).last();
  const warnVisible = await isVisibleSafe(confirmBox.getByRole('button', { name: 'ยืนยันโหลดข้อมูลตัวอย่าง' }), 3000);
  record(warnVisible, 'J8.3 Demo loader shows two-step overwrite confirmation warning');

  await confirmBox.getByRole('button', { name: 'ยกเลิก' }).click();
  await waitHidden(settingsDialog.getByRole('button', { name: 'ยืนยันโหลดข้อมูลตัวอย่าง' }), 3000);

  // Close Settings
  await page.keyboard.press('Escape');
  await waitHidden(settingsDialog, 4000);

  const channelCountAfter = await getChannelCards(page).count();
  record(
    channelCountAfter === channelCountBefore && (await getCardByName(page, 'UFC 310 Live').isVisible()),
    'J8.4 Canceling demo confirm preserves existing channels',
    `before=${channelCountBefore}, after=${channelCountAfter}`
  );
}

// ══════════════════════════════════════════════════════════════
//  JOURNEY 9: BACKUP/EXPORT TAB & RELOAD PERSISTENCE
// ══════════════════════════════════════════════════════════════

async function testJourney9ExportAndPersistence(page) {
  console.log('\n── Journey 9: Backup/Export Tab & Reload Persistence ──');

  const sidebar = getDesktopSidebar(page);
  await sidebar.locator('button[aria-label="แหล่งข้อมูล"]').click();

  const sourcesDialog = page.locator('[role="dialog"]', { hasText: 'จัดการแหล่งข้อมูล' });
  await sourcesDialog.waitFor({ state: 'visible', timeout: 4000 });

  await sourcesDialog.getByRole('tab', { name: 'สำรองและส่งออก' }).click();

  const exportM3uBtn = sourcesDialog.getByRole('button', { name: /ส่งออก [1-9]\d* ช่องลื่นไหล \(\.m3u\)/ });
  const exportM3uEnabled = (await isVisibleSafe(exportM3uBtn, 3000)) && (await exportM3uBtn.isEnabled());
  record(exportM3uEnabled, 'J9.1 Export smooth M3U button is enabled (>= 1 smooth channel)');

  const jsonExportBtn = sourcesDialog.getByRole('button', { name: 'ดาวน์โหลดไฟล์สำรอง (.json)' });
  const jsonImportBtn = sourcesDialog.getByRole('button', { name: 'นำเข้าจากไฟล์สำรอง' });
  const jsonExportClass = (await jsonExportBtn.getAttribute('class')) || '';
  const jsonImportClass = (await jsonImportBtn.getAttribute('class')) || '';
  const jsonButtonsOutline =
    (await jsonExportBtn.isVisible()) &&
    (await jsonImportBtn.isVisible()) &&
    jsonExportClass.includes('bg-transparent') &&
    jsonImportClass.includes('bg-transparent');
  record(jsonButtonsOutline, 'J9.2 JSON backup/restore buttons render with outline styling');

  await page.keyboard.press('Escape');
  await waitHidden(sourcesDialog, 4000);

  // Record state before reload, wait 1.5s for debounced autosave
  const preReloadChannels = await getChannelCards(page).count();
  await sleep(1600);

  await page.reload({ waitUntil: 'networkidle' });

  // Wait for hydrated grid & engine status
  await getChannelCards(page).first().waitFor({ state: 'visible', timeout: 10000 });

  const postReloadChannels = await getChannelCards(page).count();
  const postReloadFav = (await getDesktopSidebar(page).locator('button[aria-label="รายการโปรด"] span.font-mono').textContent())?.trim();
  const postReloadEvent = await isVisibleSafe(getDesktopSchedule(page).getByText('UFC 310 Main Event'), 5000);

  record(
    postReloadChannels === preReloadChannels && postReloadChannels >= 11,
    'J9.3 Channel count persisted across reload (including Discover channel)',
    `before=${preReloadChannels}, after=${postReloadChannels}`
  );
  record(postReloadFav === '1', 'J9.4 Favorite count (1) persisted across reload', `fav=${postReloadFav}`);
  record(postReloadEvent, 'J9.5 Manual schedule event "UFC 310 Main Event" persisted across reload');
}

// ══════════════════════════════════════════════════════════════
//  JOURNEY 10: MULTI-VIEWPORT RESPONSIVE & OVERFLOW VERIFICATION
// ══════════════════════════════════════════════════════════════

async function testJourney10Responsive(page) {
  console.log('\n── Journey 10: Multi-Viewport Responsive & Layout Overflow ──');

  // 1. Desktop 1440×900
  await page.setViewportSize({ width: 1440, height: 900 });
  await sleep(150);

  const overflow1440 = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  record(
    overflow1440.scrollWidth <= overflow1440.innerWidth + 1,
    'J10.1 Desktop 1440×900 has zero horizontal overflow',
    `scrollWidth=${overflow1440.scrollWidth}, innerWidth=${overflow1440.innerWidth}`
  );

  // Sidebar collapse & expand toggle
  const leftAside = page.locator('aside').first();
  const widthExpanded = (await leftAside.boundingBox())?.width || 0;
  await leftAside.locator('button[aria-label="ย่อแถบด้านข้าง"]').click();
  await sleep(250);
  const widthCollapsed = (await leftAside.boundingBox())?.width || 0;
  await leftAside.locator('button[aria-label="ขยายแถบด้านข้าง"]').click();
  await sleep(250);
  const widthReExpanded = (await leftAside.boundingBox())?.width || 0;

  record(
    widthExpanded >= 200 && widthCollapsed <= 70 && widthReExpanded >= 200,
    'J10.2 Sidebar collapse & expand toggle works cleanly',
    `expanded=${Math.round(widthExpanded)}px, collapsed=${Math.round(widthCollapsed)}px, restored=${Math.round(widthReExpanded)}px`
  );

  // 2. Laptop 1280×720
  await page.setViewportSize({ width: 1280, height: 720 });
  await sleep(200);

  const overflow1280 = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  record(
    overflow1280.scrollWidth <= overflow1280.innerWidth + 1,
    'J10.3 Laptop 1280×720 has zero horizontal overflow',
    `scrollWidth=${overflow1280.scrollWidth}, innerWidth=${overflow1280.innerWidth}`
  );

  // Open HlsPlayerDialog (ช่อง 3) at 1280×720 -> footer bottom <= 720 (NO clipping!)
  const ch3CardLaptop = getCardByName(page, 'ช่อง 3');
  await ch3CardLaptop.scrollIntoViewIfNeeded();
  await ch3CardLaptop.getByRole('button', { name: 'เล่น' }).click();

  const ch3DialogLaptop = page.locator('[role="dialog"]').filter({
    has: page.getByRole('heading', { name: 'ช่อง 3' }),
  });
  await ch3DialogLaptop.waitFor({ state: 'visible', timeout: 6000 });
  await sleep(250); // wait for open transition

  const footerBtn = ch3DialogLaptop.getByRole('button', { name: 'คัดลอก URL' });
  const footerContainer = footerBtn.locator('xpath=ancestor::div[contains(@class,"border-t")][1]');
  const footerBox = await footerContainer.boundingBox();
  const dialogBox = await ch3DialogLaptop.boundingBox();
  const footerBottom = footerBox ? Math.round(footerBox.y + footerBox.height) : 9999;

  record(
    Boolean(footerBox && dialogBox && footerBox.y + footerBox.height <= 720 && dialogBox.y >= 0),
    'J10.4 Laptop 1280×720 HlsPlayerDialog footer fits inside viewport (<= 720px)',
    `footerBottom=${footerBottom}px`
  );

  await page.keyboard.press('Escape');
  await waitHidden(ch3DialogLaptop, 4000);

  // 3. Mobile 360×800
  await page.setViewportSize({ width: 360, height: 800 });
  await sleep(250);

  const overflow360 = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  record(
    overflow360.scrollWidth <= overflow360.innerWidth + 1,
    'J10.5 Mobile 360×800 has zero horizontal overflow',
    `scrollWidth=${overflow360.scrollWidth}, innerWidth=${overflow360.innerWidth}`
  );

  // Open Mobile Sidebar Sheet & verify close button
  await page.locator('header button[aria-label="เปิดเมนูนำทาง"]').click();
  const mobileNavSheet = page.locator('[role="dialog"]', { hasText: 'หมวดหมู่ช่อง' });
  const mobileNavOpened = await isVisibleSafe(mobileNavSheet, 4000);
  await sleep(250);
  await mobileNavSheet.locator('button[aria-label="ปิด"]').click();
  await waitHidden(mobileNavSheet, 4000);
  record(
    mobileNavOpened && !(await mobileNavSheet.isVisible()),
    'J10.6 Mobile 360×800 Sidebar Sheet opens and closes via close button'
  );

  // Open Mobile Schedule Sheet & verify header + content visible
  await page.locator('header button[aria-label="ตารางแข่ง"]').click();
  const mobileSchedSheet = page.locator('[role="dialog"]', { hasText: 'ตารางแข่ง (ICT +7)' });
  const mobileSchedOk =
    (await isVisibleSafe(mobileSchedSheet, 4000)) &&
    (await isVisibleSafe(mobileSchedSheet.getByText('UFC 310 Main Event'), 4000));
  await sleep(250);
  await mobileSchedSheet.locator('button[aria-label="ปิด"]').click();
  await waitHidden(mobileSchedSheet, 4000);
  record(
    mobileSchedOk && !(await mobileSchedSheet.isVisible()),
    'J10.7 Mobile 360×800 Schedule Sheet displays header & events and closes cleanly'
  );

  // Open HlsPlayerDialog on dead HLS (HBO) at 360×800 -> BOTH error recovery buttons in viewport (y + height <= 800)
  expectDeadHlsError = true;
  try {
    const hboCardMobile = getCardByName(page, 'HBO');
    await hboCardMobile.scrollIntoViewIfNeeded();
    await hboCardMobile.getByRole('button', { name: 'เล่น' }).click();

    const hboDialogMobile = page.locator('[role="dialog"]').filter({
      has: page.getByRole('heading', { name: 'HBO' }),
    });
    await hboDialogMobile.waitFor({ state: 'visible', timeout: 6000 });

    const retryBtnMob = hboDialogMobile.getByRole('button', { name: 'ลองใหม่' });
    const vlcBtnMob = hboDialogMobile.getByRole('button', { name: 'ดาวน์โหลด .m3u เปิดใน VLC' });

    const errorReady =
      (await isVisibleSafe(retryBtnMob, 10000)) && (await isVisibleSafe(vlcBtnMob, 4000));
    await sleep(200);

    const retryBox = errorReady ? await retryBtnMob.boundingBox() : null;
    const vlcBox = errorReady ? await vlcBtnMob.boundingBox() : null;

    const retryInViewport = Boolean(
      retryBox && retryBox.width > 0 && retryBox.height > 0 &&
      retryBox.y >= 0 && retryBox.y + retryBox.height <= 800 &&
      retryBox.x >= 0 && retryBox.x + retryBox.width <= 360
    );
    const vlcInViewport = Boolean(
      vlcBox && vlcBox.width > 0 && vlcBox.height > 0 &&
      vlcBox.y >= 0 && vlcBox.y + vlcBox.height <= 800 &&
      vlcBox.x >= 0 && vlcBox.x + vlcBox.width <= 360
    );

    record(
      retryInViewport && vlcInViewport,
      'J10.8 Mobile 360×800 Dead HLS recovery buttons both fit inside viewport (y + height <= 800)',
      `retryBottom=${retryBox ? Math.round(retryBox.y + retryBox.height) : 'null'}px, vlcBottom=${vlcBox ? Math.round(vlcBox.y + vlcBox.height) : 'null'}px`
    );

    await page.keyboard.press('Escape');
    await waitHidden(hboDialogMobile, 4000);
  } finally {
    await sleep(300);
    expectDeadHlsError = false;
  }
}

// ══════════════════════════════════════════════════════════════
//  JOURNEY 11: UPGRADED UI FEATURES (HEADER, LIST, LIVE, HIDE/RECOVERY)
// ══════════════════════════════════════════════════════════════

async function testJourney11UpgradedUiFeatures(page) {
  console.log('\n── Journey 11: Upgraded UI Features (Header, List, Schedule Collapse, LIVE, Category & Blocklist) ──');

  await page.setViewportSize({ width: 1440, height: 900 });
  await sleep(150);

  const sidebar = getDesktopSidebar(page);

  // J11.1: WorkspaceHeader active category heading & clickable smooth filter chip
  const headingAll = page.locator('h1', { hasText: 'ทั้งหมด' });
  const headingAllOk = await isVisibleSafe(headingAll, 3000);
  await sidebar.locator('button[aria-label="มวย / Combat"]').click();
  const headingCombatOk = await isVisibleSafe(page.locator('h1', { hasText: 'มวย / Combat' }), 3000);
  await sidebar.locator('button[aria-label="ทั้งหมด"]').click();
  await isVisibleSafe(headingAll, 3000);

  const totalBeforeSmooth = await getChannelCards(page).count();
  const smoothChip = page.locator('button', { hasText: 'ช่องลื่นไหล' }).first();
  await smoothChip.click();
  const smoothPressed = (await smoothChip.getAttribute('aria-pressed')) === 'true';
  const smoothFilteredCount = await getChannelCards(page).count();
  const skyInSmooth = await isVisibleSafe(getCardByName(page, 'Sky Sports Premier League'), 3000);
  await smoothChip.click();
  const smoothUnpressed = (await smoothChip.getAttribute('aria-pressed')) === 'false';
  const restoredAfterSmooth = (await getChannelCards(page).count()) === totalBeforeSmooth;

  record(
    headingAllOk && headingCombatOk && smoothPressed && smoothFilteredCount < totalBeforeSmooth && skyInSmooth && smoothUnpressed && restoredAfterSmooth,
    'J11.1 WorkspaceHeader shows active category heading and interactive smooth chip toggles filter',
    `before=${totalBeforeSmooth}, smoothOnly=${smoothFilteredCount}`
  );

  // J11.2: Compact List / Card Grid view mode toggle
  const listViewBtn = page.locator('button[aria-label="มุมมองรายการกะทัดรัด"]');
  const gridViewBtn = page.locator('button[aria-label="มุมมองการ์ด"]');
  await listViewBtn.click();
  const listPressed = (await listViewBtn.getAttribute('aria-pressed')) === 'true';
  const gridHiddenInList = (await page.locator('main .grid').count()) === 0;
  const skyInList = await isVisibleSafe(page.locator('main h3', { hasText: 'Sky Sports Premier League' }).first(), 3000);

  await gridViewBtn.click();
  const gridRestored =
    (await gridViewBtn.getAttribute('aria-pressed')) === 'true' &&
    (await getChannelCards(page).count()) === totalBeforeSmooth;

  record(
    listPressed && gridHiddenInList && skyInList && gridRestored,
    'J11.2 View mode toggles cleanly between Compact List and Card Grid'
  );

  // J11.3: Desktop collapsible Schedule panel toggle
  const hideSchedBtn = page.locator('header button[aria-label="ซ่อนแผงตารางแข่ง"]');
  await hideSchedBtn.click();
  const schedCollapsed =
    (await getDesktopSchedule(page).count()) === 0 &&
    (await isVisibleSafe(page.locator('header button[aria-label="แสดงแผงตารางแข่ง"]'), 3000));

  await page.locator('header button[aria-label="แสดงแผงตารางแข่ง"]').click();
  const schedExpanded = await isVisibleSafe(getDesktopSchedule(page), 3000);
  record(schedCollapsed && schedExpanded, 'J11.3 Desktop SchedulePanel collapses and expands via TopHeader toggle');

  // J11.4 & J11.5: Edit event, link Sky Sports Premier League, set LIVE NOW -> verify EventRow & ChannelCard LIVE strip
  const schedulePanel = getDesktopSchedule(page);
  const ufcEventRow = schedulePanel.locator('div.px-4.py-3').filter({ hasText: 'UFC 310 Main Event' }).first();
  await ufcEventRow.locator('button[aria-label="แก้ไขหรือเชื่อมช่อง"]').click();

  const editDialog = page.locator('[role="dialog"]', { hasText: 'แก้ไขรายการและเชื่อมโยงช่อง' });
  const editOpened = await isVisibleSafe(editDialog, 4000);

  const liveStart = new Date(Date.now() - 30 * 60000);
  const liveDateIct = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(liveStart);
  const liveTimeIct = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Bangkok',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(liveStart);

  await editDialog.locator('#ev-comp').fill('UFC Main Card');
  await editDialog.locator('#ev-date').fill(liveDateIct);
  await editDialog.locator('#ev-time').fill(liveTimeIct);
  await editDialog.locator('#ev-ch-search').fill('Sky Sports Premier League');
  await editDialog.locator('label', { hasText: 'Sky Sports Premier League' }).first().click();
  await editDialog.getByRole('button', { name: 'บันทึกการแก้ไข' }).click();
  await waitHidden(editDialog, 4000);

  const updatedRow = schedulePanel.locator('div.px-4.py-3').filter({ hasText: 'UFC 310 Main Event' }).first();
  const rowHasLiveAndChannel =
    (await isVisibleSafe(updatedRow.getByText('LIVE', { exact: true }), 3000)) &&
    (await isVisibleSafe(updatedRow.getByRole('button', { name: /Sky Sports Premier League/ }), 3000));
  record(editOpened && rowHasLiveAndChannel, 'J11.4 Editing schedule event links channel and marks LIVE on EventRow');

  const liveCountVal = Number((await page.locator('[data-testid="workspace-live-count"]').textContent())?.trim() || '0');
  const skyCard = getCardByName(page, 'Sky Sports Premier League');
  const cardHasLiveStrip =
    (await isVisibleSafe(skyCard.getByText('UFC 310 Main Event'), 3000)) &&
    (await isVisibleSafe(skyCard.getByText('LIVE', { exact: true }), 3000));
  record(
    liveCountVal >= 1 && cardHasLiveStrip,
    'J11.5 Live schedule event displays LIVE strip on linked ChannelCard and updates WorkspaceHeader live count',
    `liveCount=${liveCountVal}`
  );

  // J11.6: TopHeader Discover shortcut + origin badges & origin filter tabs (เครือข่ายสด / ในคลัง)
  await page.locator('header button[aria-label="เปิดค้นหาช่องสด"]').click();
  const discoverDialog = page.locator('[role="dialog"]', { hasText: 'ค้นหาช่องสด' });
  await discoverDialog.waitFor({ state: 'visible', timeout: 5000 });
  await discoverDialog.getByRole('button', { name: 'UFC', exact: true }).click();

  const liveOriginTab = discoverDialog.locator('button', { hasText: /^เครือข่ายสด \(\d+\)$/ });
  const libOriginTab = discoverDialog.locator('button', { hasText: /^ในคลัง \(\d+\)$/ });
  const bothOriginTabsVisible =
    (await isVisibleSafe(liveOriginTab, 6000)) && (await isVisibleSafe(libOriginTab, 3000));

  await libOriginTab.click();
  const libFilterOk =
    (await isVisibleSafe(discoverDialog.locator('div.flex.flex-col').filter({ hasText: 'UFC Fight Pass' }).first(), 3000)) &&
    (await discoverDialog.locator('div.flex.flex-col').filter({ hasText: 'UFC 310 Live' }).count()) === 0;

  await liveOriginTab.click();
  const liveFilterOk =
    (await isVisibleSafe(discoverDialog.locator('div.flex.flex-col').filter({ hasText: 'UFC 310 Live' }).first(), 3000)) &&
    (await discoverDialog.locator('div.flex.flex-col').filter({ hasText: 'UFC Fight Pass' }).count()) === 0;

  record(
    bothOriginTabsVisible && libFilterOk && liveFilterOk,
    'J11.6 TopHeader Discover shortcut opens dialog and origin filters separate เครือข่ายสด vs ในคลัง'
  );

  await page.keyboard.press('Escape');
  await waitHidden(discoverDialog, 4000);

  // J11.7: Manual category override via card ⋯ menu (HBO -> ช่องไทย)
  const hboCard = getCardByName(page, 'HBO');
  await hboCard.scrollIntoViewIfNeeded();
  await hboCard.locator('button[aria-label="ตัวเลือกเพิ่มเติม"]').click();
  const editCatItem = page.getByRole('menuitem', { name: 'เปลี่ยนหมวดหมู่' });
  await editCatItem.waitFor({ state: 'visible', timeout: 4000 });
  await editCatItem.click();
  await waitHidden(page.locator('[role="menu"]'), 4000);

  const catSelect = hboCard.locator('select[aria-label="เลือกหมวดหมู่ช่อง"]');
  await catSelect.selectOption('thai');
  await hboCard.getByRole('button', { name: 'บันทึก' }).click();
  await waitHidden(catSelect, 3000);

  await sidebar.locator('button[aria-label="ช่องไทย"]').click();
  const hboMovedToThai = await isVisibleSafe(getCardByName(page, 'HBO'), 3000);
  await sidebar.locator('button[aria-label="ทั้งหมด"]').click();
  record(hboMovedToThai, 'J11.7 Manual category change moves HBO into ช่องไทย category');

  // J11.8 – J11.10: Permanent hide channel -> stays hidden after Sync All -> recover in Settings -> returns after Sync All
  const discCard = getCardByName(page, 'Discovery Channel');
  await discCard.scrollIntoViewIfNeeded();
  await discCard.locator('button[aria-label="ตัวเลือกเพิ่มเติม"]').click();
  const hideMenuItem = page.getByRole('menuitem', { name: 'ซ่อนช่องนี้ถาวร' });
  await hideMenuItem.waitFor({ state: 'visible', timeout: 4000 });
  await hideMenuItem.click();
  await waitHidden(page.locator('[role="menu"]'), 4000);

  const confirmHideBtn = discCard.getByRole('button', { name: 'ยืนยันซ่อนช่อง' });
  const hideConfirmVisible = await isVisibleSafe(confirmHideBtn, 3000);
  await confirmHideBtn.click();
  await waitHidden(discCard, 4000);
  const discHiddenNow = (await getCardByName(page, 'Discovery Channel').count()) === 0;
  record(hideConfirmVisible && discHiddenNow, 'J11.8 Two-step ซ่อนช่องนี้ถาวร removes Discovery Channel from grid');

  // Dismiss any visible toast before Sync All
  const dismissToastBtn1 = page.locator('button[aria-label="ปิดการแจ้งเตือน"]');
  if (await dismissToastBtn1.isVisible().catch(() => false)) {
    await dismissToastBtn1.click().catch(() => {});
  }
  await page.locator('header button[aria-label="ซิงค์ทั้งหมด"]').click();
  await isVisibleSafe(page.locator('[role="status"]').filter({ hasText: 'ซิงค์เสร็จสิ้น' }), 10000);
  const staysHiddenAfterSync = (await getCardByName(page, 'Discovery Channel').count()) === 0;
  record(staysHiddenAfterSync, 'J11.9 Discovery Channel stays hidden after Sync All (blocklist persisted)');

  // Recover in SettingsDialog
  await sidebar.locator('button[aria-label="ตั้งค่า"]').click();
  const settingsDialog = page.locator('[role="dialog"]', { hasText: 'ตั้งค่าระบบ' });
  await settingsDialog.waitFor({ state: 'visible', timeout: 4000 });
  const hiddenSectionListed =
    (await isVisibleSafe(settingsDialog.getByText('ช่องที่ซ่อนถาวร (1)'), 3000)) &&
    (await isVisibleSafe(settingsDialog.getByText('Discovery Channel'), 3000));

  await settingsDialog.getByRole('button', { name: 'กู้คืน', exact: true }).click();
  const hiddenClearedInSettings = await isVisibleSafe(settingsDialog.getByText('ช่องที่ซ่อนถาวร (0)'), 3000);
  await page.keyboard.press('Escape');
  await waitHidden(settingsDialog, 4000);

  const dismissToastBtn2 = page.locator('button[aria-label="ปิดการแจ้งเตือน"]');
  if (await dismissToastBtn2.isVisible().catch(() => false)) {
    await dismissToastBtn2.click().catch(() => {});
  }
  await page.locator('header button[aria-label="ซิงค์ทั้งหมด"]').click();
  await isVisibleSafe(page.locator('[role="status"]').filter({ hasText: 'ซิงค์เสร็จสิ้น' }), 10000);
  const discRestoredAfterSync = await isVisibleSafe(getCardByName(page, 'Discovery Channel'), 5000);
  record(
    hiddenSectionListed && hiddenClearedInSettings && discRestoredAfterSync,
    'J11.10 SettingsDialog recovers hidden channel and next Sync All restores Discovery Channel'
  );
}

// ══════════════════════════════════════════════════════════════
//  JOURNEY 12: SOURCES MODAL FULL ACTIONS (RAW PASTE, CONTROLS, EXPORT/IMPORT)
// ══════════════════════════════════════════════════════════════

async function testJourney12SourcesFullActions(page) {
  console.log('\n── Journey 12: Sources Modal Full Actions (Raw Paste, Source Controls, Export/Import) ──');

  await page.setViewportSize({ width: 1440, height: 900 });
  const sidebar = getDesktopSidebar(page);
  await sidebar.locator('button[aria-label="แหล่งข้อมูล"]').click();

  const sourcesDialog = page.locator('[role="dialog"]', { hasText: 'จัดการแหล่งข้อมูล' });
  await sourcesDialog.waitFor({ state: 'visible', timeout: 5000 });

  // J12.1: Raw Paste Tab — invalid text warning -> valid CID paste -> preview -> import
  await sourcesDialog.getByRole('tab', { name: 'วาง ID' }).click();
  const rawTextarea = sourcesDialog.locator('#raw-paste-input');
  await rawTextarea.fill('no valid hex id here');
  const invalidPasteWarn = await isVisibleSafe(
    sourcesDialog.getByText('ไม่พบ Content ID (40 ตัวอักษรฐาน 16) ในข้อความที่วาง'),
    3000
  );

  const RAW_PASTE_CID = 'f0e1d2c3b4a5968778695a4b3c2d1e0f12345678';
  await rawTextarea.fill(`beIN SPORTS 3 - ${RAW_PASTE_CID}`);
  const previewOk = await isVisibleSafe(sourcesDialog.getByText('พบทั้งหมด 1 รายการ'), 3000);
  await sourcesDialog.getByRole('button', { name: 'นำเข้า 1 รายการ' }).click();
  await waitHidden(sourcesDialog, 5000);

  const pastedCardVisible = await isVisibleSafe(getCardByName(page, 'beIN SPORTS 3'), 5000);
  record(
    invalidPasteWarn && previewOk && pastedCardVisible,
    'J12.1 Raw Paste tab validates input, previews CID, and imports beIN SPORTS 3'
  );

  // Reopen SourcesModal for SourcesListTab controls
  await sidebar.locator('button[aria-label="แหล่งข้อมูล"]').click();
  await sourcesDialog.waitFor({ state: 'visible', timeout: 5000 });

  // J12.2: Toggle source switch off -> Sync All disabled -> toggle back on -> Single source sync
  const toggleSwitch = sourcesDialog.locator('button[aria-label="เปิดหรือปิดแหล่งข้อมูล Mock M3U Source"]');
  await toggleSwitch.click();
  const syncAllDisabled = await sourcesDialog.getByRole('button', { name: 'ซิงค์ทั้งหมด' }).isDisabled();
  await toggleSwitch.click();
  const syncAllReEnabled = !(await sourcesDialog.getByRole('button', { name: 'ซิงค์ทั้งหมด' }).isDisabled());

  await sourcesDialog.locator('button[aria-label="ซิงค์ Mock M3U Source"]').click();
  const singleSyncToast = await isVisibleSafe(
    page.locator('[role="status"]').filter({ hasText: 'ซิงค์สำเร็จ (พบ' }),
    10000
  );
  record(
    syncAllDisabled && syncAllReEnabled && singleSyncToast,
    'J12.2 Source toggle disables/enables Sync All and single-source sync succeeds',
    `disabled=${syncAllDisabled}, reEnabled=${syncAllReEnabled}, toast=${singleSyncToast}`
  );

  // J12.3: Add temporary secondary source & two-step delete it
  await sourcesDialog.getByRole('tab', { name: 'เพิ่มใหม่' }).click();
  await sourcesDialog.locator('#src-name').fill('Temp Delete Source');
  await sourcesDialog.locator('#src-url').fill(`${MOCK_SOURCE_URL}/live.m3u8`);
  await sourcesDialog.getByRole('button', { name: 'บันทึกแหล่งข้อมูล' }).click();
  const tempAdded = await isVisibleSafe(sourcesDialog.getByText('Temp Delete Source'), 4000);

  await sourcesDialog.locator('button[aria-label="ลบ Temp Delete Source"]').click();
  const confirmDelSrcBtn = sourcesDialog.locator('button[aria-label="ยืนยันลบแหล่งข้อมูล"]');
  const step1DelVisible = await isVisibleSafe(confirmDelSrcBtn, 3000);
  await confirmDelSrcBtn.click();
  await waitHidden(sourcesDialog.getByText('Temp Delete Source'), 4000);
  const tempDeleted = (await sourcesDialog.getByText('Temp Delete Source').count()) === 0;
  record(
    tempAdded && step1DelVisible && tempDeleted,
    'J12.3 Two-step delete removes secondary source cleanly'
  );

  // J12.4: Two-step Purge Junk in SourcesListTab
  await sourcesDialog.getByRole('button', { name: 'ล้างช่องขยะ' }).click();
  const confirmPurgeBtn = sourcesDialog.getByRole('button', { name: 'ยืนยัน', exact: true });
  const purgePromptVisible = await isVisibleSafe(confirmPurgeBtn, 3000);
  await confirmPurgeBtn.click();
  const purgeDoneMsg = await isVisibleSafe(sourcesDialog.getByText(/ล้างช่องขยะ \d+ ช่องเรียบร้อย/), 6000);
  record(
    purgePromptVisible && purgeDoneMsg,
    'J12.4 Two-step ล้างช่องขยะ purges junk channels and shows summary banner'
  );

  // J12.5: BackupExportTab — Export M3U & Export JSON downloads
  await sourcesDialog.getByRole('tab', { name: 'สำรองและส่งออก' }).click();

  const [m3uDownload] = await Promise.all([
    page.waitForEvent('download', { timeout: 5000 }),
    sourcesDialog.getByRole('button', { name: /ส่งออก [1-9]\d* ช่องลื่นไหล \(\.m3u\)/ }).click(),
  ]);
  const [jsonDownload] = await Promise.all([
    page.waitForEvent('download', { timeout: 5000 }),
    sourcesDialog.getByRole('button', { name: 'ดาวน์โหลดไฟล์สำรอง (.json)' }).click(),
  ]);
  record(
    m3uDownload.suggestedFilename().endsWith('.m3u') && jsonDownload.suggestedFilename().endsWith('.json'),
    'J12.5 Export M3U and Export JSON trigger expected file downloads',
    `m3u=${m3uDownload.suggestedFilename()}, json=${jsonDownload.suggestedFilename()}`
  );

  // J12.6: JSON Import — invalid JSON error + valid JSON two-step confirm (and cancel)
  const importBtn = sourcesDialog.getByRole('button', { name: 'นำเข้าจากไฟล์สำรอง' });
  const [badChooser] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 5000 }),
    importBtn.click(),
  ]);
  await badChooser.setFiles({
    name: 'bad.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{not-valid-json', 'utf-8'),
  });
  const badJsonErr = await isVisibleSafe(
    sourcesDialog.getByText('ไม่สามารถอ่านไฟล์ JSON ได้ กรุณาตรวจสอบไฟล์'),
    3000
  );

  const validBackupPayload = JSON.stringify({
    settings: { engineHost: '127.0.0.1', enginePort: MOCK_ENGINE_PORT, probeDurationSec: 6, autoPromote: true },
    sources: [],
    channels: {},
    schedule: [],
  });
  const [goodChooser] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 5000 }),
    importBtn.click(),
  ]);
  await goodChooser.setFiles({
    name: 'valid-backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(validBackupPayload, 'utf-8'),
  });
  const confirmImportBtn = sourcesDialog.getByRole('button', { name: 'ยืนยันนำเข้าข้อมูล' });
  const importConfirmShown = await isVisibleSafe(confirmImportBtn, 3000);
  await sourcesDialog.getByRole('button', { name: 'ยกเลิก' }).click();
  await waitHidden(confirmImportBtn, 3000);

  record(
    badJsonErr && importConfirmShown,
    'J12.6 JSON Import rejects malformed file and prompts two-step confirmation for valid backup'
  );

  await page.keyboard.press('Escape');
  await waitHidden(sourcesDialog, 4000);
}

// ══════════════════════════════════════════════════════════════
//  JOURNEY 13: CHANNEL CARD BACKUPS, LOGO/UNPIN/VLC & LIST VIEW ACTIONS
// ══════════════════════════════════════════════════════════════

async function testJourney13CardBackupsAndListView(page) {
  console.log('\n── Journey 13: Channel Card Backups, Logo/Unpin/VLC & List View Actions ──');

  // J13.1: Expand backups on ONE Lumpinee มวยไทย -> promote backup -> verify primary swaps
  const oneCard = getCardByName(page, 'ONE Lumpinee มวยไทย');
  await oneCard.scrollIntoViewIfNeeded();
  const primaryBeforePromote = (await oneCard.textContent()) || '';
  const hasOkPrimary = primaryBeforePromote.includes(ID_FAILOVER_OK.slice(0, 10));

  const backupsToggle = oneCard.getByRole('button', { name: /ลิงก์สำรอง \(1\)/ });
  await backupsToggle.click();
  const promoteBtn = oneCard.locator('button[aria-label="ตั้งเป็นลิงก์หลัก"]');
  const backupRowVisible = await isVisibleSafe(promoteBtn, 3000);
  await promoteBtn.click();

  const primaryAfterPromote = (await oneCard.textContent()) || '';
  const swappedToOther =
    hasOkPrimary &&
    primaryAfterPromote.includes('ออฟไลน์') &&
    primaryAfterPromote.includes('0 peers') &&
    !primaryAfterPromote.includes(ID_FAILOVER_OK.slice(0, 10));
  // Promote working link back so card stays healthy
  await oneCard.locator('button[aria-label="ตั้งเป็นลิงก์หลัก"]').click();
  const restoredPrimaryText = (await oneCard.textContent()) || '';
  record(
    backupRowVisible && swappedToOther && restoredPrimaryText.includes(ID_FAILOVER_OK.slice(0, 10)),
    'J13.1 Expanding ลิงก์สำรอง and clicking ตั้งเป็นลิงก์หลัก swaps primary CID'
  );

  // J13.2: Unpin primary, save valid custom logo URL, clear custom logo, download VLC .m3u
  const skyCard = getCardByName(page, 'Sky Sports Premier League');
  await skyCard.scrollIntoViewIfNeeded();

  // Unpin primary (was pinned in J3.4)
  await skyCard.locator('button[aria-label="ตัวเลือกเพิ่มเติม"]').click();
  const unpinItem = page.getByRole('menuitem', { name: 'ยกเลิกปักหมุดหลัก' });
  await unpinItem.waitFor({ state: 'visible', timeout: 4000 });
  await unpinItem.click();
  await waitHidden(page.locator('[role="menu"]'), 4000);
  const unpinnedOk = (await skyCard.getByText('ปักหมุด').count()) === 0;

  // Save valid logo URL then clear it
  await skyCard.locator('button[aria-label="ตัวเลือกเพิ่มเติม"]').click();
  await page.getByRole('menuitem', { name: 'แก้ไขโลโก้ช่อง' }).click();
  await waitHidden(page.locator('[role="menu"]'), 4000);
  const logoInput = skyCard.locator('input[placeholder*="วาง URL โลโก้"]');
  await logoInput.fill(`${MOCK_SOURCE_URL}/logo.png`);
  await skyCard.getByRole('button', { name: 'บันทึก' }).click();
  await waitHidden(logoInput, 3000);

  await skyCard.locator('button[aria-label="ตัวเลือกเพิ่มเติม"]').click();
  await page.getByRole('menuitem', { name: 'แก้ไขโลโก้ช่อง' }).click();
  await waitHidden(page.locator('[role="menu"]'), 4000);
  const clearLogoBtn = skyCard.getByRole('button', { name: 'ลบ', exact: true });
  const clearLogoVisible = await isVisibleSafe(clearLogoBtn, 3000);
  if (clearLogoVisible) {
    await clearLogoBtn.click();
    await waitHidden(logoInput, 3000);
  }

  // VLC .m3u download button on card
  const [vlcCardDl] = await Promise.all([
    page.waitForEvent('download', { timeout: 5000 }),
    skyCard.getByRole('button', { name: 'VLC' }).click(),
  ]);
  record(
    unpinnedOk && clearLogoVisible && vlcCardDl.suggestedFilename().endsWith('.m3u'),
    'J13.2 Card unpin, valid custom logo save/clear, and VLC .m3u download work cleanly',
    `vlcFile=${vlcCardDl.suggestedFilename()}`
  );

  // J13.3: Playing card sets ล่าสุด badge, visible in both Card Grid and Compact List View
  await skyCard.getByRole('button', { name: 'เล่น' }).click();
  const lastPlayedBadgeCard = await isVisibleSafe(skyCard.getByText('ล่าสุด', { exact: true }), 5000);

  await page.locator('button[aria-label="มุมมองรายการกะทัดรัด"]').click();
  const listRowSky = page.locator('main > div > div > div').filter({
    has: page.locator('h3', { hasText: /^Sky Sports Premier League$/ }),
  }).first();
  const lastPlayedInList = await isVisibleSafe(listRowSky.getByText('ล่าสุด', { exact: true }), 4000);

  // Expand backups inside Compact List View on ONE Lumpinee มวยไทย
  const listRowOne = page.locator('main > div > div').filter({
    has: page.locator('h3', { hasText: /^ONE Lumpinee มวยไทย$/ }),
  }).first();
  await listRowOne.locator('button', { hasText: '+1' }).click();
  const listBackupVisible = await isVisibleSafe(listRowOne.locator('button[aria-label="ตั้งเป็นลิงก์หลัก"]'), 3000);

  await page.locator('button[aria-label="มุมมองการ์ด"]').click();
  record(
    lastPlayedBadgeCard && lastPlayedInList && listBackupVisible,
    'J13.3 Last-played ล่าสุด badge syncs across Grid/List views and List View expands backup streams'
  );
}

// ══════════════════════════════════════════════════════════════
//  JOURNEY 14: SCHEDULE SYNC/PLAY, DISCOVER INITIALQUERY/PLAY & SETTINGS SAVE/DEMO
// ══════════════════════════════════════════════════════════════

async function testJourney14ScheduleDiscoverSettings(page) {
  console.log('\n── Journey 14: Schedule Sync/Play, Discover InitialQuery/Play & Settings Save/Demo ──');

  const schedulePanel = getDesktopSchedule(page);

  // J14.1: Empty league filter state & แสดงทุกลีก reset
  await schedulePanel.locator('button', { hasText: /^Golf$/ }).click();
  const emptyLeagueVisible = await isVisibleSafe(schedulePanel.getByText('ไม่มีการแข่งขันในลีก Golf'), 3000);
  await schedulePanel.getByRole('button', { name: 'แสดงทุกลีก' }).click();
  const restoredUfcEvent = await isVisibleSafe(schedulePanel.getByText('UFC 310 Main Event'), 3000);
  record(emptyLeagueVisible && restoredUfcEvent, 'J14.1 Empty league filter shows empty state and แสดงทุกลีก resets');

  // J14.2: Live Schedule Sync via mock ESPN + Jolpi F1 preserves manual event & auto-links channel
  await schedulePanel.locator('button[aria-label="ซิงค์ตารางแข่ง"]').click();
  const syncedEplVisible = await isVisibleSafe(schedulePanel.getByText('Man City vs Liverpool'), 8000);
  const syncedF1Visible = await isVisibleSafe(schedulePanel.getByText(/Silverstone Grand Prix/), 5000);
  const manualStillKept = await isVisibleSafe(schedulePanel.getByText('UFC 310 Main Event'), 3000);
  record(
    syncedEplVisible && syncedF1Visible && manualStillKept,
    'J14.2 Schedule Sync loads mock ESPN EPL + Jolpi F1 events while preserving manual event'
  );

  // J14.3: Clicking linked channel button on EventRow plays channel via engine
  engineState.openedCids = [];
  const eplRow = schedulePanel.locator('div.px-4.py-3').filter({ hasText: 'Man City vs Liverpool' }).first();
  await eplRow.getByRole('button', { name: /Sky Sports Premier League/ }).click();
  await sleep(800);
  record(
    engineState.openedCids.includes(ID_SMOOTH),
    'J14.3 Clicking linked channel on EventRow launches stream in Engine',
    `opened=${JSON.stringify(engineState.openedCids)}`
  );

  // J14.4: Opening Discover from no-match main search passes initialQuery & shows empty state
  const searchInput = page.locator('header input[placeholder*="ค้นหาช่อง"]');
  await searchInput.fill('zzzzempty');
  const discoverFromSearchBtn = page.getByRole('button', { name: /ค้นหาช่องสด.*zzzzempty/ });
  await discoverFromSearchBtn.click();

  const discoverDialog = page.locator('[role="dialog"]', { hasText: 'ค้นหาช่องสด' });
  await discoverDialog.waitFor({ state: 'visible', timeout: 5000 });
  const emptyDiscoverVisible = await isVisibleSafe(discoverDialog.getByText('ไม่พบช่องที่ตรงกับคำค้นหา'), 8000);
  const prefilledVal = await discoverDialog.locator('input[aria-label="คำค้นหาช่องสด"]').inputValue();
  const j144Notes = emptyDiscoverVisible && prefilledVal === 'zzzzempty'
    ? ''
    : `prefilled=${prefilledVal}, empty=${emptyDiscoverVisible}`;
  record(
    prefilledVal === 'zzzzempty' && emptyDiscoverVisible,
    'J14.4 No-match search CTA opens Discover with prefilled query and renders empty results state',
    j144Notes
  );

  // J14.5: Direct Play from DiscoverDialog
  engineState.openedCids = [];
  await discoverDialog.getByRole('button', { name: 'UFC', exact: true }).click();
  const ufcLiveRow = discoverDialog.locator('div.flex.flex-col').filter({ hasText: 'UFC 310 Live' }).first();
  await ufcLiveRow.waitFor({ state: 'visible', timeout: 6000 });
  await ufcLiveRow.getByRole('button', { name: 'เล่น' }).click();
  await sleep(800);
  record(
    engineState.openedCids.includes(ID_DISCOVER_UFC),
    'J14.5 Clicking เล่น inside DiscoverDialog launches remote stream in Engine',
    `opened=${JSON.stringify(engineState.openedCids)}`
  );

  await page.keyboard.press('Escape');
  await waitHidden(discoverDialog, 4000);
  await page.getByRole('button', { name: 'ล้างตัวกรองทั้งหมด' }).click();

  // J14.6: SettingsDialog — save valid settings & verify persistence on reopen
  const sidebar = getDesktopSidebar(page);
  await sidebar.locator('button[aria-label="ตั้งค่า"]').click();
  const settingsDialog = page.locator('[role="dialog"]', { hasText: 'ตั้งค่าระบบ' });
  await settingsDialog.waitFor({ state: 'visible', timeout: 4000 });

  await settingsDialog.locator('#settings-duration').fill('12');
  await settingsDialog.locator('#settings-autopromote').click();
  await settingsDialog.getByRole('button', { name: 'บันทึกการตั้งค่า' }).click();
  await waitHidden(settingsDialog, 4000);

  await sidebar.locator('button[aria-label="ตั้งค่า"]').click();
  await settingsDialog.waitFor({ state: 'visible', timeout: 4000 });
  const savedDurationVisible = await isVisibleSafe(settingsDialog.getByText('12 วินาที', { exact: true }), 3000);
  const autoPromoteUnchecked =
    (await settingsDialog.locator('#settings-autopromote').getAttribute('aria-checked')) === 'false';
  record(
    savedDurationVisible && autoPromoteUnchecked,
    'J14.6 Saving valid settings persists probeDuration=12 and autoPromote=false'
  );

  // J14.7: Confirm Demo Data Load (two-step destructive confirm)
  await settingsDialog.getByRole('button', { name: 'โหลดข้อมูลตัวอย่าง (แทนที่ข้อมูลปัจจุบัน)' }).click();
  await settingsDialog.getByRole('button', { name: 'ยืนยันโหลดข้อมูลตัวอย่าง' }).click();
  await waitHidden(settingsDialog, 5000);

  const demoCount = await getChannelCards(page).count();
  record(
    demoCount > 0,
    'J14.7 Confirming Demo Data load replaces library and renders demo channels',
    `demoCards=${demoCount}`
  );
}

// ══════════════════════════════════════════════════════════════
//  JOURNEY 15: COMPREHENSIVE INTERACTIVE CONTROLS, PARITY & ASYNC FEEDBACK AUDIT
// ══════════════════════════════════════════════════════════════

async function dismissToastIfVisible(page) {
  const dismissBtn = page.locator('button[aria-label="ปิดการแจ้งเตือน"]');
  if (await dismissBtn.isVisible().catch(() => false)) {
    await dismissBtn.click().catch(() => {});
    await sleep(100);
  }
}

async function testJourney15InteractiveControlsAudit(page) {
  console.log('\n── Journey 15: Comprehensive Interactive Controls, Parity & Async Feedback Audit ──');

  await page.setViewportSize({ width: 1440, height: 900 });
  const sidebar = getDesktopSidebar(page);

  // J15.1: BackupExportTab — Export JSON toast, invalid source URL rejection, and clean import setup
  await sidebar.locator('button[aria-label="แหล่งข้อมูล"]').click();
  const sourcesDialog = page.locator('[role="dialog"]', { hasText: 'จัดการแหล่งข้อมูล' });
  await sourcesDialog.waitFor({ state: 'visible', timeout: 5000 });
  await sourcesDialog.getByRole('tab', { name: 'สำรองและส่งออก' }).click();

  await dismissToastIfVisible(page);
  const [jsonDl] = await Promise.all([
    page.waitForEvent('download', { timeout: 5000 }),
    sourcesDialog.getByRole('button', { name: 'ดาวน์โหลดไฟล์สำรอง (.json)' }).click(),
  ]);
  const jsonExportToast = await isVisibleSafe(
    page.locator('[role="status"]').filter({ hasText: 'ดาวน์โหลดไฟล์สำรอง (.json) แล้ว' }),
    4000
  );
  record(
    jsonDl.suggestedFilename().endsWith('.json') && jsonExportToast,
    'J15.1 Export JSON triggers download and confirmation toast',
    jsonDl.suggestedFilename()
  );

  // Import JSON with invalid source URL (ftp://bad) -> rejected with Thai error
  const importBtn = sourcesDialog.getByRole('button', { name: 'นำเข้าจากไฟล์สำรอง' });
  const [invalidUrlChooser] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 5000 }),
    importBtn.click(),
  ]);
  await invalidUrlChooser.setFiles({
    name: 'invalid-source-url.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        settings: { engineHost: '127.0.0.1', enginePort: MOCK_ENGINE_PORT, probeDurationSec: 4, autoPromote: true },
        sources: [{ id: 'bad-src', name: 'Bad FTP', type: 'm3u', url: 'ftp://bad', enabled: true }],
        channels: {},
        schedule: [],
      }),
      'utf-8'
    ),
  });
  const badSourceUrlErr = await isVisibleSafe(
    sourcesDialog.getByText('ข้อมูลแหล่งข้อมูลไม่ถูกต้อง — URL ทุกแหล่งต้องขึ้นต้นด้วย http:// หรือ https://'),
    3000
  );
  record(badSourceUrlErr, 'J15.2 JSON Import rejects source URL starting with ftp://bad');

  // Import valid clean backup for Journey 15 with 2 sources + deterministic channels
  const j15BackupPayload = {
    storeVersion: 2,
    settings: {
      engineHost: '127.0.0.1',
      enginePort: MOCK_ENGINE_PORT,
      probeDurationSec: 4,
      autoPromote: true,
      preferredPlayer: 'auto',
      vlcNetworkCachingMs: 5000,
      autoSyncIntervalHours: 3,
    },
    sources: [
      { id: 'src-a', name: 'Mock Source A', type: 'm3u', url: `${MOCK_SOURCE_URL}/playlist.m3u`, enabled: true },
      { id: 'src-b', name: 'Mock Source B', type: 'm3u', url: `${MOCK_SOURCE_URL}/live.m3u8`, enabled: true },
    ],
    channels: {
      'sky-sports-premier-league': {
        canonicalName: 'Sky Sports Premier League',
        category: 'football',
        favorite: false,
        manualCategory: null,
        tier: 'S',
        curationScore: 95,
        ids: [
          {
            cid: ID_SMOOTH,
            protocol: 'acestream',
            streamKind: 'content_id',
            originalName: 'Sky Sports Premier League HD',
            qualityTags: ['HD'],
            sources: ['src-a'],
            isPrimary: true,
            isPinned: false,
            lastProbe: { score: 88, rating: 'smooth', startupMs: 1200, avgSpeedKbps: 800, peakSpeedKbps: 900, peers: 40, rebufferCount: 0, finalStatus: 'dl', testedAt: new Date().toISOString() },
          },
          {
            cid: ID_BEIN_1,
            protocol: 'acestream',
            streamKind: 'content_id',
            originalName: 'Sky Sports PL Backup',
            qualityTags: [],
            sources: ['src-a'],
            isPrimary: false,
            isPinned: false,
            lastProbe: null,
          },
        ],
      },
      'ch-3': {
        canonicalName: 'ช่อง 3',
        category: 'thai',
        favorite: false,
        manualCategory: null,
        tier: 'S',
        curationScore: 90,
        ids: [
          {
            cid: '',
            streamUrl: `${MOCK_SOURCE_URL}/live.m3u8`,
            protocol: 'hls',
            originalName: 'ช่อง 3 HD',
            qualityTags: ['HD'],
            sources: ['src-a'],
            isPrimary: true,
            isPinned: false,
            lastProbe: null,
          },
        ],
      },
      'thai-only-ch': {
        canonicalName: 'ช่องไทยล้วน',
        category: 'thai',
        favorite: false,
        manualCategory: null,
        tier: 'S',
        curationScore: 85,
        ids: [
          {
            cid: '',
            streamUrl: `${MOCK_SOURCE_URL}/live.m3u8`,
            protocol: 'hls',
            originalName: 'ช่องไทยล้วน',
            qualityTags: [],
            sources: ['src-b'],
            isPrimary: true,
            isPinned: false,
            lastProbe: null,
          },
        ],
      },
      'bein-invalid-hls': {
        canonicalName: 'beIN SPORTS Test HLS',
        category: 'bein',
        favorite: false,
        manualCategory: null,
        tier: 'A',
        curationScore: 80,
        ids: [
          {
            cid: '',
            streamUrl: 'ftp://bad-hls',
            protocol: 'hls',
            originalName: 'beIN Invalid HLS',
            qualityTags: [],
            sources: ['src-a'],
            isPrimary: true,
            isPinned: false,
            lastProbe: null,
          },
        ],
      },
    },
    schedule: [],
    hiddenChannels: {},
  };

  await dismissToastIfVisible(page);
  const [validChooser] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 5000 }),
    importBtn.click(),
  ]);
  await validChooser.setFiles({
    name: 'j15-valid-backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(j15BackupPayload), 'utf-8'),
  });
  await sourcesDialog.getByRole('button', { name: 'ยืนยันนำเข้าข้อมูล' }).click();
  const importToastOk = await isVisibleSafe(
    page.locator('[role="status"]').filter({ hasText: 'นำเข้าข้อมูลสำรองเรียบร้อยแล้ว' }),
    4000
  );
  record(importToastOk, 'J15.3 Confirming valid JSON import emits toast notification');

  await page.keyboard.press('Escape');
  await waitHidden(sourcesDialog, 4000);

  // J15.4: Invalid HLS streamUrl probe skips /api/probe and emits Thai error toast (before backend sync strips non-http URLs)
  let invalidHlsProbeCalls = 0;
  await page.route('**/api/probe', async (route) => {
    invalidHlsProbeCalls++;
    await route.continue();
  });
  let invalidHlsGuardOk = false;
  try {
    const invalidHlsCard = getCardByName(page, 'beIN SPORTS Test HLS');
    await invalidHlsCard.scrollIntoViewIfNeeded();
    await dismissToastIfVisible(page);
    await invalidHlsCard.locator('button[aria-label="ทดสอบความลื่นไหล"]').click();
    const invalidHlsToast = await isVisibleSafe(
      page.locator('[role="alert"]').filter({ hasText: 'ไม่พบลิงก์สตรีม HLS สำหรับทดสอบ' }),
      4000
    );
    invalidHlsGuardOk = invalidHlsToast && invalidHlsProbeCalls === 0;
  } finally {
    await page.unroute('**/api/probe');
  }
  record(
    invalidHlsGuardOk,
    'J15.4 Invalid HLS streamUrl probe skips /api/probe and shows Thai error toast'
  );

  // J15.5: Single-source sync locks other single-source sync buttons and ซิงค์ทั้งหมด until finished
  await sidebar.locator('button[aria-label="แหล่งข้อมูล"]').click();
  await sourcesDialog.waitFor({ state: 'visible', timeout: 5000 });
  await sourcesDialog.getByRole('tab', { name: /^แหล่งข้อมูล/ }).click();
  await page.route('**/api/sources/sync/*', async (route) => {
    await sleep(600);
    await route.continue();
  });
  try {
    await dismissToastIfVisible(page);
    const syncABtn = sourcesDialog.locator('button[aria-label="ซิงค์ Mock Source A"]');
    const syncBBtn = sourcesDialog.locator('button[aria-label="ซิงค์ Mock Source B"]');
    const syncAllModalBtn = sourcesDialog.getByRole('button', { name: /ซิงค์ทั้งหมด|กำลังซิงค์/ });

    await syncABtn.click();
    await sleep(100);
    const bLocked = await syncBBtn.isDisabled();
    const allLocked = await syncAllModalBtn.isDisabled();
    const syncDoneToast = await isVisibleSafe(
      page.locator('[role="status"]').filter({ hasText: 'ซิงค์สำเร็จ (พบ' }),
      8000
    );
    await sleep(150);
    const bUnlockedAfter = !(await syncBBtn.isDisabled());
    record(
      bLocked && allLocked && syncDoneToast && bUnlockedAfter,
      'J15.5 Single-source sync mutually locks other source sync buttons and ซิงค์ทั้งหมด until done',
      `bLocked=${bLocked}, allLocked=${allLocked}, unlockedAfter=${bUnlockedAfter}`
    );
  } finally {
    await page.unroute('**/api/sources/sync/*');
  }

  await page.keyboard.press('Escape');
  await waitHidden(sourcesDialog, 4000);

  // J15.6: Channel Card VLC download emits clean trimmed filename + toast (ASCII & Thai-only fallback)
  const skyCard = getCardByName(page, 'Sky Sports Premier League');
  await skyCard.scrollIntoViewIfNeeded();
  await dismissToastIfVisible(page);
  const [skyVlcDl] = await Promise.all([
    page.waitForEvent('download', { timeout: 5000 }),
    skyCard.getByRole('button', { name: 'VLC' }).click(),
  ]);
  const skyVlcToast = await isVisibleSafe(
    page.locator('[role="status"]').filter({ hasText: 'ดาวน์โหลดไฟล์ .m3u สำหรับ Sky Sports Premier League แล้ว' }),
    4000
  );

  const thaiOnlyCard = getCardByName(page, 'ช่องไทยล้วน');
  await thaiOnlyCard.scrollIntoViewIfNeeded();
  await dismissToastIfVisible(page);
  const [thaiVlcDl] = await Promise.all([
    page.waitForEvent('download', { timeout: 5000 }),
    thaiOnlyCard.getByRole('button', { name: 'VLC' }).click(),
  ]);
  const thaiVlcToast = await isVisibleSafe(
    page.locator('[role="status"]').filter({ hasText: 'ดาวน์โหลดไฟล์ .m3u สำหรับ ช่องไทยล้วน แล้ว' }),
    4000
  );
  record(
    skyVlcDl.suggestedFilename() === 'Sky_Sports_Premier_League_HD.m3u' &&
      skyVlcToast &&
      thaiVlcDl.suggestedFilename() === 'stream_hls.m3u' &&
      thaiVlcToast,
    'J15.6 Channel Card VLC download emits clean trimmed filenames and toast confirmations',
    `sky=${skyVlcDl.suggestedFilename()}, thai=${thaiVlcDl.suggestedFilename()}`
  );

  // J15.7: หาลิงก์สำรองเพิ่ม shows inline กำลังหาลิงก์สำรอง... badge while in flight + completion toast
  await skyCard.scrollIntoViewIfNeeded();
  await page.route('**/api/channels/*/find-backups', async (route) => {
    await sleep(600);
    await route.continue();
  });
  try {
    await dismissToastIfVisible(page);
    await skyCard.locator('button[aria-label="ตัวเลือกเพิ่มเติม"]').click();
    const findBackupsItem = page.getByRole('menuitem', { name: 'หาลิงก์สำรองเพิ่ม' });
    await findBackupsItem.waitFor({ state: 'visible', timeout: 4000 });
    await findBackupsItem.click();

    const inlineFindingBadge = skyCard.getByText('กำลังหาลิงก์สำรอง...');
    const badgeShownInFlight = await isVisibleSafe(inlineFindingBadge, 3000);
    const completionToast = await isVisibleSafe(
      page.locator('[role="status"]').filter({ hasText: /ยังไม่พบลิงก์สำรองใหม่เพิ่มเติมสำหรับ Sky Sports Premier League|พบลิงก์สำรองเพิ่ม/ }),
      8000
    );
    await waitHidden(inlineFindingBadge, 3000);
    record(
      badgeShownInFlight && completionToast && !(await inlineFindingBadge.isVisible()),
      'J15.7 หาลิงก์สำรองเพิ่ม displays inline loading badge in flight and completion toast'
    );
  } finally {
    await page.unroute('**/api/channels/*/find-backups');
  }

  // J15.8: Compact List View parity — pin badge + toast, logo save & clear (ลบ) + toast, backup switch กำลังสลับ... & Play disabled
  await page.locator('button[aria-label="มุมมองรายการกะทัดรัด"]').click();
  const listRowSky = page.locator('main > div > div > div').filter({
    has: page.locator('h3', { hasText: /^Sky Sports Premier League$/ }),
  }).first();
  await listRowSky.waitFor({ state: 'visible', timeout: 4000 });

  // Pin primary in List View
  await dismissToastIfVisible(page);
  await listRowSky.locator('button[aria-label="ตัวเลือกเพิ่มเติม"]').click();
  await page.getByRole('menuitem', { name: 'ปักหมุดเป็นลิงก์หลัก' }).click();
  await waitHidden(page.locator('[role="menu"]'), 4000);
  const listPinBadge = await isVisibleSafe(listRowSky.getByText('ปักหมุด'), 3000);
  const listPinToast = await isVisibleSafe(
    page.locator('[role="status"]').filter({ hasText: 'ปักหมุดเป็นลิงก์หลักแล้ว' }),
    3000
  );

  // Edit logo in List View -> save -> reopen -> verify ลบ button -> clear with toast
  await dismissToastIfVisible(page);
  await listRowSky.locator('button[aria-label="ตัวเลือกเพิ่มเติม"]').click();
  await page.getByRole('menuitem', { name: 'แก้ไขโลโก้ช่อง' }).click();
  await waitHidden(page.locator('[role="menu"]'), 4000);
  const listLogoInput = listRowSky.locator('input[placeholder*="วาง URL โลโก้"]');
  await listLogoInput.fill(`${MOCK_SOURCE_URL}/logo.png`);
  await listRowSky.getByRole('button', { name: 'บันทึก' }).click();
  await waitHidden(listLogoInput, 3000);
  const listLogoSavedToast = await isVisibleSafe(
    page.locator('[role="status"]').filter({ hasText: 'อัปเดตโลโก้ช่องแล้ว' }),
    3000
  );

  await dismissToastIfVisible(page);
  await listRowSky.locator('button[aria-label="ตัวเลือกเพิ่มเติม"]').click();
  await page.getByRole('menuitem', { name: 'แก้ไขโลโก้ช่อง' }).click();
  await waitHidden(page.locator('[role="menu"]'), 4000);
  const listClearLogoBtn = listRowSky.getByRole('button', { name: 'ลบ', exact: true });
  const listClearBtnVisible = await isVisibleSafe(listClearLogoBtn, 3000);
  if (listClearBtnVisible) {
    await listClearLogoBtn.click();
    await waitHidden(listLogoInput, 3000);
  }
  const listLogoClearedToast = await isVisibleSafe(
    page.locator('[role="status"]').filter({ hasText: 'ลบโลโก้ช่องแล้ว' }),
    3000
  );

  // Backup switch in List View -> กำลังสลับ... + Play button disabled while switching
  await page.route('**/api/engine/play', async (route) => {
    await sleep(600);
    await route.continue();
  });
  let switchBadgeShown = false;
  let playDisabledWhileSwitching = false;
  let switchCompletedOk = false;
  try {
    await dismissToastIfVisible(page);
    await listRowSky.locator('button[aria-label="ตัวเลือกเพิ่มเติม"]').click();
    await page.getByRole('menuitem', { name: 'สลับลิงก์สำรองถัดไป' }).click();
    const switchingBadge = listRowSky.getByText('กำลังสลับ...');
    switchBadgeShown = await isVisibleSafe(switchingBadge, 3000);
    const playBtnInRow = listRowSky.getByRole('button', { name: /^(เล่น|เปิด\.\.\.)$/ });
    playDisabledWhileSwitching = await playBtnInRow.isDisabled();
    await waitHidden(switchingBadge, 8000);
    switchCompletedOk = !(await playBtnInRow.isDisabled());
  } finally {
    await page.unroute('**/api/engine/play');
  }

  record(
    listPinBadge &&
      listPinToast &&
      listLogoSavedToast &&
      listClearBtnVisible &&
      listLogoClearedToast &&
      switchBadgeShown &&
      playDisabledWhileSwitching &&
      switchCompletedOk,
    'J15.8 Compact List View parity: pin badge+toast, logo ลบ clear+toast, and switching indicator+disabled Play'
  );

  await page.locator('button[aria-label="มุมมองการ์ด"]').click();

  // J15.9: Desktop กำลังแข่งสด KPI chip toggles schedule panel cleanly
  const liveKpiChipBtn = page.locator('button', { has: page.locator('[data-testid="workspace-live-count"]') }).first();
  const schedOpenBefore = await isVisibleSafe(getDesktopSchedule(page), 3000);
  await liveKpiChipBtn.click();
  await sleep(150);
  const schedClosedAfterClick = (await getDesktopSchedule(page).count()) === 0;
  await liveKpiChipBtn.click();
  const schedReopenedAfterClick = await isVisibleSafe(getDesktopSchedule(page), 3000);
  record(
    schedOpenBefore && schedClosedAfterClick && schedReopenedAfterClick,
    'J15.9 Desktop กำลังแข่งสด KPI chip toggles SchedulePanel closed and open'
  );

  // J15.10: Schedule Panel & EventRow — AddEventDialog duration=0 validation, add/delete toasts, EventRow chip spinner
  const schedulePanel = getDesktopSchedule(page);
  await schedulePanel.locator('button[aria-label="เพิ่มรายการแข่ง"]').click();
  await page.getByRole('menuitem', { name: 'เพิ่มรายการเอง' }).click();
  await waitHidden(page.locator('[role="menu"]'), 4000);

  const addDialog = page.locator('[role="dialog"]', { hasText: 'เพิ่มรายการแข่งขัน' });
  await addDialog.waitFor({ state: 'visible', timeout: 4000 });
  await addDialog.locator('#ev-title').fill('EPL Big Match');
  await addDialog.locator('#ev-dur').fill('0');
  await addDialog.locator('#ev-ch-search').fill('Sky Sports Premier League');
  await addDialog.locator('label', { hasText: 'Sky Sports Premier League' }).first().click();
  await addDialog.getByRole('button', { name: 'เพิ่มรายการ', exact: true }).click();
  const durErrVisible = await isVisibleSafe(
    addDialog.getByText('กรุณาระบุระยะเวลาที่มากกว่า 0 ชั่วโมง'),
    3000
  );

  await dismissToastIfVisible(page);
  await addDialog.locator('#ev-dur').fill('2');
  await addDialog.getByRole('button', { name: 'เพิ่มรายการ', exact: true }).click();
  await waitHidden(addDialog, 4000);
  const addEventToast = await isVisibleSafe(
    page.locator('[role="status"]').filter({ hasText: 'เพิ่มรายการแข่งขันแล้ว' }),
    4000
  );

  // EventRow linked channel chip spinner + disabled state during async play
  engineState.openedCids = [];
  await page.route('**/api/engine/play', async (route) => {
    await sleep(600);
    await route.continue();
  });
  let chipDisabledInFlight = false;
  let chipSpinnerInFlight = false;
  let chipPlayedInEngine = false;
  try {
    const matchRow = schedulePanel.locator('div.px-4.py-3').filter({ hasText: 'EPL Big Match' }).first();
    const chipBtn = matchRow.getByRole('button', { name: /Sky Sports Premier League/ });
    await chipBtn.click();
    await sleep(100);
    chipDisabledInFlight = await chipBtn.isDisabled();
    chipSpinnerInFlight = await chipBtn.locator('svg.animate-spin').isVisible();
    await page.waitForFunction(
      (title) => {
        const rows = Array.from(document.querySelectorAll('div.px-4.py-3'));
        const row = rows.find(r => r.textContent && r.textContent.includes(title));
        const btn = row ? Array.from(row.querySelectorAll('button')).find(b => b.textContent && b.textContent.includes('Sky Sports Premier League')) : null;
        return Boolean(btn && !btn.disabled);
      },
      'EPL Big Match',
      { timeout: 8000 }
    );
    chipPlayedInEngine = engineState.openedCids.length > 0;
  } finally {
    await page.unroute('**/api/engine/play');
  }

  // Delete event toast
  await dismissToastIfVisible(page);
  const matchRowToDel = schedulePanel.locator('div.px-4.py-3').filter({ hasText: 'EPL Big Match' }).first();
  await matchRowToDel.locator('button[aria-label="ลบรายการแข่ง"]').click();
  await matchRowToDel.locator('button[aria-label="ยืนยันลบรายการ"]').click();
  const delEventToast = await isVisibleSafe(
    page.locator('[role="status"]').filter({ hasText: 'ลบรายการแข่งขันแล้ว' }),
    4000
  );
  record(
    durErrVisible &&
      addEventToast &&
      chipDisabledInFlight &&
      chipSpinnerInFlight &&
      chipPlayedInEngine &&
      delEventToast,
    'J15.10 AddEventDialog duration=0 validation, add/delete toasts, and EventRow chip async spinner'
  );

  // J15.11: Settings Dialog — buffer error renders in text-amber-300 (NOT text-emerald-300) + async save closes cleanly
  await page.route('**/api/engine/settings', async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          online: true,
          version: '3.2.1-ui-mock',
          platform: 'win32',
          supported: true,
          currentSettings: null,
          recommended: { liveBufferSec: 25, vodBufferSec: 15 },
        }),
      });
      return;
    }
    await route.continue();
  });
  await page.route('**/api/store', async (route) => {
    if (route.request().method() === 'POST') {
      await sleep(500);
    }
    await route.continue();
  });

  let bufferErrorNonGreen = false;
  let savingGuardWorked = false;
  let settingsSavedToast = false;
  try {
    await sidebar.locator('button[aria-label="ตั้งค่า"]').click();
    const settingsDialog = page.locator('[role="dialog"]', { hasText: 'ตั้งค่าระบบ' });
    await settingsDialog.waitFor({ state: 'visible', timeout: 4000 });

    const applyBufferBtn = settingsDialog.getByRole('button', { name: 'ใช้ค่าแนะนำ (Live Buffer 25s)' });
    await applyBufferBtn.waitFor({ state: 'visible', timeout: 4000 });
    await applyBufferBtn.click();

    const bufMsgEl = settingsDialog.getByText(/Local Ace Stream Engine|ตั้งค่า Live Buffer|ไม่สามารถส่งคำสั่ง/);
    if (await isVisibleSafe(bufMsgEl, 4000)) {
      const cls = (await bufMsgEl.getAttribute('class')) || '';
      bufferErrorNonGreen = cls.includes('text-amber-300') && !cls.includes('text-emerald-300');
    }

    await dismissToastIfVisible(page);
    await settingsDialog.locator('#settings-duration').fill('10');
    await settingsDialog.getByRole('button', { name: 'บันทึกการตั้งค่า' }).click();
    const savingBtn = settingsDialog.getByRole('button', { name: 'กำลังบันทึก...' });
    const savingShown = await isVisibleSafe(savingBtn, 2000);
    const savingDisabled = savingShown ? await savingBtn.isDisabled() : false;
    await page.keyboard.press('Escape');
    const stayedOpenWhileSaving = await settingsDialog.isVisible();
    savingGuardWorked = savingShown && savingDisabled && stayedOpenWhileSaving;

    await waitHidden(settingsDialog, 6000);
    settingsSavedToast = await isVisibleSafe(
      page.locator('[role="status"]').filter({ hasText: 'บันทึกการตั้งค่าแล้ว' }),
      4000
    );
  } finally {
    await page.unroute('**/api/engine/settings');
    await page.unroute('**/api/store');
  }
  record(
    bufferErrorNonGreen && savingGuardWorked && settingsSavedToast,
    'J15.11 Settings buffer error renders in text-amber-300 and async save guards Escape + closes on success'
  );

  // J15.12: Discover Direct Play toast + Batch Test completion summary toast
  await sidebar.locator('button[aria-label="ค้นหาช่องสด"]').click();
  const discoverDialog = page.locator('[role="dialog"]', { hasText: 'ค้นหาช่องสด' });
  await discoverDialog.waitFor({ state: 'visible', timeout: 4000 });
  await discoverDialog.getByRole('button', { name: 'UFC', exact: true }).click();
  const ufcDiscoverRow = discoverDialog.locator('div.flex.flex-col').filter({ hasText: 'UFC 310 Live' }).first();
  await ufcDiscoverRow.waitFor({ state: 'visible', timeout: 6000 });
  await dismissToastIfVisible(page);
  await ufcDiscoverRow.getByRole('button', { name: 'เล่น' }).click();
  const discoverPlayToast = await isVisibleSafe(
    page.locator('[role="status"]').filter({ hasText: 'กำลังเปิดช่อง UFC 310 Live' }),
    6000
  );
  await page.keyboard.press('Escape');
  await waitHidden(discoverDialog, 4000);

  // Batch test visible (filtered to fast HLS channel 'ช่อง 3') emits completion summary toast
  const headerSearch = page.locator('header input[placeholder*="ค้นหาช่อง"]');
  await headerSearch.fill('ช่อง 3');
  await dismissToastIfVisible(page);
  await page.locator('header button[aria-label="ทดสอบช่อง"]').click();
  const batchSummaryToast = await isVisibleSafe(
    page.locator('[role="status"]').filter({ hasText: /ทดสอบช่องเสร็จสิ้น \(\d+\/\d+/ }),
    8000
  );
  await page.locator('header button[aria-label="ล้างคำค้นหา"]').click();

  record(
    discoverPlayToast && batchSummaryToast,
    'J15.12 Discover direct play toast and batch test summary toast both appear cleanly'
  );
}

// ── Journey 16: F1 4K/UHD Filter, Badges, Official Apple TV 4K / F1 TV Launchers & Discover ──
async function testJourney16F1UltraHdAndAppleTv(page) {
  console.log('\n── Journey 16: F1 4K/UHD Filter, Badges & Official Launchers ──');
  await page.setViewportSize({ width: 1440, height: 900 });
  const sidebar = getDesktopSidebar(page);

  // Seed store via Backup JSON Import with 2 4K F1 channels + 1 non-4K channel + 1 F1 schedule event
  await sidebar.locator('button[aria-label="แหล่งข้อมูล"]').click();
  const sourcesDialog = page.locator('[role="dialog"]', { hasText: 'จัดการแหล่งข้อมูล' });
  await sourcesDialog.waitFor({ state: 'visible', timeout: 5000 });
  await sourcesDialog.getByRole('tab', { name: 'สำรองและส่งออก' }).click();

  const futureStart = new Date(Date.now() + 2 * 3600 * 1000).toISOString();
  const futureEnd = new Date(Date.now() + 4 * 3600 * 1000).toISOString();
  const j16BackupPayload = {
    storeVersion: 4,
    settings: {
      engineHost: '127.0.0.1',
      enginePort: MOCK_ENGINE_PORT,
      probeDurationSec: 4,
      autoPromote: true,
      preferredPlayer: 'auto',
      vlcNetworkCachingMs: 5000,
      autoSyncIntervalHours: 3,
    },
    sources: [],
    channels: {
      'apple-tv-f1': {
        canonicalName: 'Apple TV F1',
        category: 'f1',
        favorite: false,
        manualCategory: null,
        tier: 'S',
        curationScore: 98,
        ids: [
          {
            cid: ID_SMOOTH,
            protocol: 'acestream',
            streamKind: 'content_id',
            originalName: 'Apple TV+ F1 4K Dolby Vision 60fps [US]',
            qualityTags: ['4K', 'DV', '60FPS'],
            regionTags: ['US'],
            sources: ['manual'],
            isPrimary: true,
            isPinned: false,
            lastProbe: { score: 96, rating: 'smooth', startupMs: 900, avgSpeedKbps: 1500, peakSpeedKbps: 1800, peers: 50, rebufferCount: 0, finalStatus: 'dl', testedAt: new Date().toISOString() },
          },
        ],
      },
      'dazn-f1': {
        canonicalName: 'DAZN F1',
        category: 'f1',
        favorite: false,
        manualCategory: null,
        tier: 'S',
        curationScore: 94,
        ids: [
          {
            cid: ID_BEIN_1,
            protocol: 'acestream',
            streamKind: 'content_id',
            originalName: 'DAZN F1 4K --> NEW ERA',
            qualityTags: ['4K'],
            sources: ['manual'],
            isPrimary: true,
            isPinned: false,
            lastProbe: null,
          },
        ],
      },
      'sky-pl-hd': {
        canonicalName: 'Sky Sports Premier League',
        category: 'football',
        favorite: false,
        manualCategory: null,
        tier: 'S',
        curationScore: 90,
        ids: [
          {
            cid: ID_SMOOTH,
            protocol: 'acestream',
            streamKind: 'content_id',
            originalName: 'Sky Sports Premier League HD',
            qualityTags: ['HD'],
            sources: ['manual'],
            isPrimary: true,
            isPinned: false,
            lastProbe: null,
          },
        ],
      },
    },
    schedule: [
      {
        id: 'auto-f1-j16',
        title: 'Abu Dhabi Grand Prix — Race',
        competition: 'Formula 1',
        league: 'F1',
        startTime: futureStart,
        endTime: futureEnd,
        status: 'upcoming',
        broadcastHints: ['Apple TV'],
        linkedChannels: ['apple-tv-f1'],
        confirmedChannels: ['apple-tv-f1'],
        channelMatchQuality: 'confirmed',
        source: 'epg',
        origin: 'auto',
      },
    ],
    hiddenChannels: {},
  };

  await dismissToastIfVisible(page);
  const importBtn = sourcesDialog.getByRole('button', { name: 'นำเข้าจากไฟล์สำรอง' });
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 5000 }),
    importBtn.click(),
  ]);
  await chooser.setFiles({
    name: 'j16-f1-uhd.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(j16BackupPayload), 'utf-8'),
  });
  await sourcesDialog.getByRole('button', { name: 'ยืนยันนำเข้าข้อมูล' }).click();
  await page.locator('[role="status"]').filter({ hasText: 'นำเข้าข้อมูลสำรองเรียบร้อยแล้ว' }).waitFor({ state: 'visible', timeout: 4000 });
  await page.keyboard.press('Escape');
  await waitHidden(sourcesDialog, 4000);

  // J16.1: 4K / UHD filter chip shows count=2 and filters grid down to 4K channels only
  const uhdCountText = (await page.locator('[data-testid="workspace-uhd-count"]').textContent())?.trim();
  const uhdFilterBtn = page.getByRole('button', { name: /4K \/ UHD/ });
  await uhdFilterBtn.click();
  const uhdPressed = await uhdFilterBtn.getAttribute('aria-pressed');
  const appleVisibleInUhd = await isVisibleSafe(getCardByName(page, 'Apple TV F1'), 3000);
  const daznVisibleInUhd = await isVisibleSafe(getCardByName(page, 'DAZN F1'), 3000);
  const skyHiddenInUhd = !(await isVisibleSafe(getCardByName(page, 'Sky Sports Premier League'), 1000));
  record(
    uhdCountText === '2' && uhdPressed === 'true' && appleVisibleInUhd && daznVisibleInUhd && skyHiddenInUhd,
    'J16.1 Workspace 4K/UHD filter chip shows accurate count and filters grid to 4K/HDR channels only',
    `count=${uhdCountText}, pressed=${uhdPressed}, apple=${appleVisibleInUhd}, dazn=${daznVisibleInUhd}, skyHidden=${skyHiddenInUhd}`
  );

  // J16.2: Highlighted 4K / DV / 60FPS badges render on Apple TV F1 card
  const appleCard = getCardByName(page, 'Apple TV F1');
  const badge4kClass = (await appleCard.getByText('4K', { exact: true }).first().getAttribute('class')) || '';
  const badgeDvClass = (await appleCard.getByText('DV', { exact: true }).first().getAttribute('class')) || '';
  const badge60Class = (await appleCard.getByText('60FPS', { exact: true }).first().getAttribute('class')) || '';
  record(
    badge4kClass.includes('text-amber-300') && badgeDvClass.includes('text-amber-300') && badge60Class.includes('text-sky-300'),
    'J16.2 Channel card highlights 4K & DV tags in amber and 60FPS tag in sky blue',
    `4K=${badge4kClass.includes('text-amber-300')}, DV=${badgeDvClass.includes('text-amber-300')}, 60FPS=${badge60Class.includes('text-sky-300')}`
  );

  // Reset filter via ล้างตัวกรอง
  await page.getByRole('button', { name: 'ล้างตัวกรอง' }).click();
  const uhdResetOk = (await uhdFilterBtn.getAttribute('aria-pressed')) === 'false';

  // J16.3: F1 category header shows official Apple TV 4K & F1 TV external links
  await sidebar.getByRole('button', { name: /F1 & มอเตอร์สปอร์ต/ }).click();
  const headerAppleLink = page.locator('a[href="https://tv.apple.com/sports"]', { hasText: 'Apple TV 4K' }).first();
  const headerF1TvLink = page.locator('a[href="https://f1tv.formula1.com/"]', { hasText: 'F1 TV' }).first();
  const headerAppleVisible = await isVisibleSafe(headerAppleLink, 3000);
  const headerF1TvVisible = await isVisibleSafe(headerF1TvLink, 3000);
  const headerTargetBlank = (await headerAppleLink.getAttribute('target')) === '_blank';
  record(
    uhdResetOk && headerAppleVisible && headerF1TvVisible && headerTargetBlank,
    'J16.3 Reset clears 4K filter and F1 category header renders official Apple TV 4K & F1 TV links',
    `reset=${uhdResetOk}, apple=${headerAppleVisible}, f1tv=${headerF1TvVisible}`
  );

  // J16.4: F1 schedule row renders official Apple TV 4K / F1 TV links and plays linked Apple TV F1 stream
  const f1Row = page.locator('div.px-4.py-3').filter({ hasText: 'Abu Dhabi Grand Prix — Race' }).first();
  await f1Row.waitFor({ state: 'visible', timeout: 4000 });
  const rowHasAppleLink = await isVisibleSafe(f1Row.locator('a[href="https://tv.apple.com/sports"]'), 2000);
  const rowHasF1TvLink = await isVisibleSafe(f1Row.locator('a[href="https://f1tv.formula1.com/"]'), 2000);
  await dismissToastIfVisible(page);
  await f1Row.getByRole('button', { name: /Apple TV F1/ }).click();
  const playF1Toast = await isVisibleSafe(
    page.locator('[role="status"]').filter({ hasText: /เปิดช่อง Apple TV F1|กำลังเปิดช่อง Apple TV F1/ }),
    6000
  );
  record(
    rowHasAppleLink && rowHasF1TvLink && playF1Toast,
    'J16.4 F1 schedule row shows official Apple TV 4K & F1 TV links and launches linked F1 channel cleanly',
    `appleLink=${rowHasAppleLink}, f1tvLink=${rowHasF1TvLink}, playToast=${playF1Toast}`
  );

  // J16.5: DiscoverDialog exposes F1 4K & Sky Sports F1 quick-picks
  await sidebar.locator('button[aria-label="ค้นหาช่องสด"]').click();
  const discoverDialog = page.locator('[role="dialog"]', { hasText: 'ค้นหาช่องสด' });
  await discoverDialog.waitFor({ state: 'visible', timeout: 4000 });
  const hasF14kPick = await isVisibleSafe(discoverDialog.getByRole('button', { name: 'F1 4K', exact: true }), 2000);
  const hasSkyF1Pick = await isVisibleSafe(discoverDialog.getByRole('button', { name: 'Sky Sports F1', exact: true }), 2000);
  await page.keyboard.press('Escape');
  await waitHidden(discoverDialog, 4000);
  record(
    hasF14kPick && hasSkyF1Pick,
    'J16.5 DiscoverDialog renders F1 4K and Sky Sports F1 quick-pick buttons',
    `f1_4k=${hasF14kPick}, sky_f1=${hasSkyF1Pick}`
  );
}

// ══════════════════════════════════════════════════════════════
//  MAIN RUNNER
// ══════════════════════════════════════════════════════════════

async function main() {
  console.log('╔══════════════════════════════════════════════════════════════╗');
  console.log('║   AceDeck Layer 2–3 Browser UI & Responsive E2E Suite       ║');
  console.log('╚══════════════════════════════════════════════════════════════╝');
  console.log(`  Node ${process.version}`);

  if (!existsSync(DIST_INDEX)) {
    console.error(`\n❌ Missing built frontend at ${DIST_INDEX}`);
    console.error('   Please run "npm run build" before running "npm run test:e2e:ui".\n');
    process.exit(1);
  }

  try {
    console.log('\n── Infrastructure Setup ──');
    mockSourceHandle = await startMockSourceServer();
    mockEngineHandle = await startMockEngineServer();
    await startBackend();
    console.log(`  [acedeck] Serving dist/ + API on ${APP_URL} (dataDir=${TEMP_DATA_DIR})`);

    await sleep(300);

    browser = await launchBrowser();
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      acceptDownloads: true,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);

    // Global console & uncaught page error monitors
    page.on('pageerror', (err) => {
      pageErrors.push(err?.stack || err?.message || String(err));
    });
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      const text = msg.text();
      const locUrl = msg.location()?.url || '';
      const isExpectedDeadHls =
        expectDeadHlsError &&
        (locUrl.includes('/dead.m3u8') ||
          (text.includes('500') && text.includes('Failed to load resource')));
      if (!isExpectedDeadHls) {
        unexpectedConsoleErrors.push(`${text}${locUrl ? ` (${locUrl})` : ''}`);
      }
    });

    // Execute all 15 journeys (catch per-journey unexpected exceptions so table always prints)
    const journeys = [
      ['Journey 1', testJourney1Onboarding],
      ['Journey 2', testJourney2CategoriesAndFilters],
      ['Journey 3', testJourney3CardActionsAndProbe],
      ['Journey 4', testJourney4AutoFailover],
      ['Journey 5', testJourney5HlsPlayer],
      ['Journey 6', testJourney6DiscoverDialog],
      ['Journey 7', testJourney7SchedulePanel],
      ['Journey 8', testJourney8SettingsDialog],
      ['Journey 9', testJourney9ExportAndPersistence],
      ['Journey 10', testJourney10Responsive],
      ['Journey 11', testJourney11UpgradedUiFeatures],
      ['Journey 12', testJourney12SourcesFullActions],
      ['Journey 13', testJourney13CardBackupsAndListView],
      ['Journey 14', testJourney14ScheduleDiscoverSettings],
      ['Journey 15', testJourney15InteractiveControlsAudit],
      ['Journey 16', testJourney16F1UltraHdAndAppleTv],
    ];
    for (const [name, fn] of journeys) {
      try {
        await fn(page);
      } catch (err) {
        record(false, `${name} unexpected error`, err?.message?.split('\n')[0] || String(err));
      }
    }

    // Console & PageError assertions
    console.log('\n── Global Runtime Hygiene ──');
    record(
      pageErrors.length === 0,
      'Global: 0 uncaught pageerrors across all 16 journeys',
      pageErrors.length ? pageErrors.join(' | ') : 'clean'
    );
    record(
      unexpectedConsoleErrors.length === 0,
      'Global: 0 unexpected console.errors across all 16 journeys',
      unexpectedConsoleErrors.length ? unexpectedConsoleErrors.join(' | ') : 'clean'
    );

    // Results Table
    console.log('\n╔══════════════════════════════════════════════════════════════╗');
    console.log('║   UI & RESPONSIVE E2E RESULTS                                ║');
    console.log('╚══════════════════════════════════════════════════════════════╝\n');

    const maxCheck = Math.max(...results.map(r => r.check.length), 10);
    console.log(`${'CHECK'.padEnd(maxCheck)}  RESULT     NOTES`);
    console.log(`${'─'.repeat(maxCheck)}  ${'─'.repeat(9)}  ${'─'.repeat(42)}`);
    for (const r of results) {
      console.log(`${r.check.padEnd(maxCheck)}  ${r.result.padEnd(9)}  ${r.notes}`);
    }

    console.log(`\nTotal: ${totalPassed} passed, ${totalFailed} failed out of ${results.length}\n`);

    if (totalFailed > 0) {
      process.exitCode = 1;
    }
  } catch (err) {
    console.error('\n💥 UI E2E suite crashed:', err);
    process.exitCode = 1;
  } finally {
    console.log('── Teardown ──');

    if (browser) {
      try { await browser.close(); } catch {}
      console.log('  Browser closed');
    }

    if (backendProcess) {
      await new Promise((resolve) => {
        const done = () => resolve();
        backendProcess.once('exit', done);
        try { backendProcess.kill('SIGTERM'); } catch {}
        setTimeout(() => {
          try { backendProcess.kill('SIGKILL'); } catch {}
          resolve();
        }, 1500);
      });
      console.log('  AceDeck backend stopped');
    }

    if (mockSourceHandle) {
      try { mockSourceHandle.close(); } catch {}
      console.log('  Mock source server closed');
    }

    if (mockEngineHandle) {
      try { mockEngineHandle.close(); } catch {}
      console.log('  Mock engine server closed');
    }

    if (existsSync(TEMP_DATA_DIR)) {
      try {
        rmSync(TEMP_DATA_DIR, { recursive: true, force: true });
        console.log('  Cleaned temp data dir (data/.e2e-ui-temp)');
      } catch (err) {
        console.error('  Warning: failed to remove temp dir:', err.message);
      }
    }

    console.log('  Done.\n');
  }
}

main();
