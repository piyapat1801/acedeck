// ── AceDeck UI E2E — Mock Servers + Backend + Vite ──
// Starts mock external services, then starts the real AceDeck app pointed at them.
// Leave running for browser-based verification.

import { createServer } from 'node:http';
import { writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(__dirname, '..');

// ── Test CIDs ──
const ID_SMOOTH   = 'aa11bb22cc33dd44ee55ff66aa11bb22cc33dd44';
const ID_UNSTABLE = 'bb22cc33dd44ee55ff66aa11bb22cc33dd44ee55';
const ID_DEAD     = 'cc33dd44ee55ff66aa11bb22cc33dd44ee55ff66';
const ID_M3U_1    = 'dd44ee55ff66aa11bb22cc33dd44ee55ff66aa11';
const ID_M3U_2    = 'ee55ff66aa11bb22cc33dd44ee55ff66aa11bb22';
const ID_M3U_3    = 'ff66aa11bb22cc33dd44ee55ff66aa11bb22cc33';
const ID_M3U_4    = '1122334455667788990011223344556677889900';
const ID_M3U_5    = '2233445566778899001122334455667788990011';
const ID_M3U_6    = '3344556677889900112233445566778899001122';
const ID_M3U_7    = '4455667788990011223344556677889900112233';
const ID_HTML_1   = '5566778899001122334455667788990011223344';

const MOCK_SOURCE_PORT = 13070;
const MOCK_ENGINE_PORT = 13071;
const MOCK_SOURCE_URL = `http://127.0.0.1:${MOCK_SOURCE_PORT}`;
const MOCK_ENGINE_URL = `http://127.0.0.1:${MOCK_ENGINE_PORT}`;

const engineState = { stopCalls: [], sessions: {} };

// ── Mock Source Server ──
function startMockSource() {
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
        res.end(`<html><body><table>
<tr><td>beIN SPORTS 1 HD</td><td>${ID_M3U_4}</td></tr>
<tr><td>Al Jazeera Sport Extra</td><td>${ID_HTML_1}</td></tr>
</table></body></html>`);
      } else {
        res.writeHead(404); res.end('Not found');
      }
    });
    server.listen(MOCK_SOURCE_PORT, '127.0.0.1', () => {
      console.log(`[mock-source] http://127.0.0.1:${MOCK_SOURCE_PORT}`);
      resolve(server);
    });
  });
}

// ── Mock Engine Server ──
function startMockEngine() {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url, MOCK_ENGINE_URL);
      const path = url.pathname;
      const params = url.searchParams;

      if (path === '/webui/api/service' && params.get('method') === 'get_version') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ result: { version: '3.2.1-mock' } }));
        return;
      }

      if (path === '/ace/getstream') {
        const cid = params.get('id');
        const format = params.get('format');
        if (format === 'json') {
          const sessionId = `s-${cid}-${Date.now()}`;
          engineState.sessions[sessionId] = { cid, pollCount: 0 };
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            stat_url: `${MOCK_ENGINE_URL}/stat/${sessionId}`,
            command_url: `${MOCK_ENGINE_URL}/cmd/${sessionId}`,
          }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' }); res.end(); return;
      }

      if (path.startsWith('/stat/')) {
        const sessionId = path.replace('/stat/', '');
        const session = engineState.sessions[sessionId];
        if (!session) { res.writeHead(404); res.end(); return; }
        session.pollCount++;
        const cid = session.cid;
        let stat;
        if (cid === ID_SMOOTH) stat = { status: 'dl', peers: 42, speed_down: 850 };
        else if (cid === ID_UNSTABLE) {
          if (session.pollCount <= 2) stat = { status: 'prebuf', peers: 2, speed_down: 50 };
          else if (session.pollCount <= 4) stat = { status: 'dl', peers: 3, speed_down: 120 };
          else stat = { status: 'buf', peers: 2, speed_down: 80 };
        } else if (cid === ID_DEAD) stat = { status: 'prebuf', peers: 0, speed_down: 0 };
        else stat = { status: 'dl', peers: 10, speed_down: 500 };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(stat));
        return;
      }

      if (path.startsWith('/cmd/')) {
        const sessionId = path.replace('/cmd/', '');
        if (params.get('method') === 'stop' && engineState.sessions[sessionId]) {
          engineState.stopCalls.push(engineState.sessions[sessionId].cid);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ result: 'ok' }));
        return;
      }

      res.writeHead(404); res.end('Not found');
    });
    server.listen(MOCK_ENGINE_PORT, '127.0.0.1', () => {
      console.log(`[mock-engine] http://127.0.0.1:${MOCK_ENGINE_PORT}`);
      resolve(server);
    });
  });
}

// ── Main ──
async function main() {
  // Isolate UI harness data dir so real data/store.json is never touched
  const tempDataDir = join(PROJECT_ROOT, 'data', '.ui-harness-temp');
  if (!existsSync(tempDataDir)) mkdirSync(tempDataDir, { recursive: true });
  const storePath = join(tempDataDir, 'store.json');

  const store = {
    settings: { engineHost: '127.0.0.1', enginePort: MOCK_ENGINE_PORT, probeDurationSec: 10, autoPromote: true },
    sources: [],
    channels: {},
    schedule: [],
  };
  writeFileSync(storePath, JSON.stringify(store, null, 2));

  await startMockSource();
  await startMockEngine();

  console.log('\n[info] Mock servers ready. Starting AceDeck...');
  console.log(`[info] Isolated Data Dir: ${tempDataDir}`);
  console.log(`[info] Mock Source: ${MOCK_SOURCE_URL}`);
  console.log(`[info] Mock Engine: ${MOCK_ENGINE_URL}`);
  console.log(`[info] Use these URLs in the UI for testing.\n`);

  // Start real AceDeck (server + vite) pointed at isolated temp data dir
  const child = spawn('npx', ['concurrently', '-n', 'server,client', '-c', 'blue,green',
    'node server/index.mjs', 'npx vite'], {
    cwd: PROJECT_ROOT,
    env: {
      ...process.env,
      ACEDECK_DATA_DIR: tempDataDir,
      ACEDECK_DISABLE_BG_SYNC: '1',
      ACEDECK_LOCAL_SOURCES_PATH: join(tempDataDir, 'sources.local.json'),
    },
    stdio: 'inherit',
    shell: true,
  });

  process.on('SIGINT', () => {
    console.log('\n[cleanup] Cleaning up temporary UI harness data...');
    if (existsSync(tempDataDir)) {
      try { rmSync(tempDataDir, { recursive: true, force: true }); } catch {}
    }
    child.kill();
    process.exit(0);
  });
}

main().catch(err => { console.error(err); process.exit(1); });
