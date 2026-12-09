// ── AceDeck E2E Backend Test Suite (Node 16 Compatible) ──
// Tests the real Express backend against mock external services.
// Run: npm run test:e2e:api

import { createServer } from 'node:http';
import { writeFileSync, existsSync, mkdirSync, rmSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';

const require = createRequire(import.meta.url);
const nodeFetch = require('node-fetch');

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(__dirname, '..');

// ── Test CIDs ──
const ID_SMOOTH = 'aa11bb22cc33dd44ee55ff66aa11bb22cc33dd44';
const ID_UNSTABLE = 'bb22cc33dd44ee55ff66aa11bb22cc33dd44ee55';
const ID_DEAD = 'cc33dd44ee55ff66aa11bb22cc33dd44ee55ff66';
const ID_M3U_1 = 'dd44ee55ff66aa11bb22cc33dd44ee55ff66aa11'; // Monomax 1
const ID_M3U_2 = 'ee55ff66aa11bb22cc33dd44ee55ff66aa11bb22'; // True Premier Football 1
const ID_M3U_3 = 'ff66aa11bb22cc33dd44ee55ff66aa11bb22cc33'; // ช่อง 3
const ID_M3U_4 = '1122334455667788990011223344556677889900'; // beIN SPORTS 1 HD
const ID_M3U_5 = '2233445566778899001122334455667788990011'; // beIN SPORTS 1 Backup
const ID_M3U_6 = '3344556677889900112233445566778899001122'; // Sky Sports F1 50fps
const ID_M3U_7 = '4455667788990011223344556677889900112233'; // Sky Sports Premier League
const ID_HTML_1 = '5566778899001122334455667788990011223344'; // HTML unique
const ID_HTML_DUP = ID_M3U_4; // duplicate of beIN SPORTS 1 HD
const ID_INFOHASH_ONLY = '6677889900112233445566778899001122334455'; // fails id=, resolves infohash=
const ID_UNRESOLVABLE = '7788990011223344556677889900112233445566'; // fails both id= and infohash=
const ID_PLAYER_500 = '8899001122334455667788990011223344556677'; // preflight ok, open_in_player 500
const ID_SLOW = '9900112233445566778899001122334455667788'; // slow M3U channel
const ID_KW_FAST1 = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'; // multi-kw fast1
const ID_KW_FAST2 = 'b2c3d4e5f60718293a4b5c6d7e8f901234567890'; // multi-kw fast2
const ID_NO_PLAYERS = 'c3d4e5f60718293a4b5c6d7e8f90123456789012'; // get_available_players returns []
const ID_OPEN_ERR_JSON = 'd4e5f60718293a4b5c6d7e8f9012345678901234'; // open_in_player returns 200 { error }
const ID_INFOHASH_WITH_CID = 'e5f60718293a4b5c6d7e8f901234567890123456'; // infohash that resolves via get_content_id
const RESOLVED_CID_FOR_IH = 'f60718293a4b5c6d7e8f90123456789012345678'; // resolved content_id for ID_INFOHASH_WITH_CID
const ID_STAT_UNKNOWN_SESSION = '0123456789abcdef0123456789abcdef01234567'; // stat_url returns "unknown playback session id"
const ID_GETSTREAM_JSON_ERR = '11223344556677889900aabbccddeeff00112233'; // getstream?format=json returns { response: null, error }
const ID_SLOW_SWARM_IH = '22334455667788990011aabbccddeeff00112233'; // infohash with peers at tick 4 and dl at tick 5
const RESOLVED_CID_SLOW_SWARM = '33445566778899001122aabbccddeeff00112233'; // resolved content_id for ID_SLOW_SWARM_IH
const ID_BUG1_PEERS_WAIT = '44556677889900112233aabbccddeeff00112233'; // peers:1 at ticks 2..4, dl@tick 5

// ── Mock Source State ──
const sourceState = {
  discoverFail: false,
};

// ── State ──
let backendProcess = null;
let mockSourceServer = null;
let mockEngineServer = null;
let tempDataDir = null;

const BACKEND_PORT = 13069;
const MOCK_SOURCE_PORT = 13070;
const MOCK_ENGINE_PORT = 13071;
const MIGRATE_BACKEND_PORT = 13079;
const BACKEND_URL = `http://127.0.0.1:${BACKEND_PORT}`;
const MOCK_SOURCE_URL = `http://127.0.0.1:${MOCK_SOURCE_PORT}`;
const MOCK_ENGINE_URL = `http://127.0.0.1:${MOCK_ENGINE_PORT}`;
const MIGRATE_BACKEND_URL = `http://127.0.0.1:${MIGRATE_BACKEND_PORT}`;

// ── Mock Engine State ──
const engineState = {
  stopCalls: [],         // tracks CIDs that received method=stop
  sessions: {},          // active sessions
  openPlayerCalls: [],   // tracks { cid, openParam, playerId, stoppedBeforeOpen }
  getContentIdCalls: [], // tracks { infohash, stoppedBeforeGetContentId }
};

function buildAudioOnlyTsSegment() {
  const pktPat = Buffer.alloc(188, 0xff);
  // TS header: sync=0x47, PUSI=1, PID=0x0000, AFC=1
  pktPat[0] = 0x47; pktPat[1] = 0x40; pktPat[2] = 0x00; pktPat[3] = 0x10;
  pktPat[4] = 0x00; // pointer_field
  // PAT section: table_id=0x00, section_length=13
  pktPat[5] = 0x00; pktPat[6] = 0xb0; pktPat[7] = 0x0d;
  pktPat[8] = 0x00; pktPat[9] = 0x01; // tsid
  pktPat[10] = 0xc1; pktPat[11] = 0x00; pktPat[12] = 0x00;
  pktPat[13] = 0x00; pktPat[14] = 0x01; // program_number=1
  pktPat[15] = 0xef; pktPat[16] = 0xff; // program_map_PID=0x0fff
  pktPat[17] = 0x00; pktPat[18] = 0x00; pktPat[19] = 0x00; pktPat[20] = 0x00; // CRC

  const pktPmt = Buffer.alloc(188, 0xff);
  // TS header: sync=0x47, PUSI=1, PID=0x0fff, AFC=1
  pktPmt[0] = 0x47; pktPmt[1] = 0x4f; pktPmt[2] = 0xff; pktPmt[3] = 0x10;
  pktPmt[4] = 0x00; // pointer_field
  // PMT section: table_id=0x02, section_length=18
  pktPmt[5] = 0x02; pktPmt[6] = 0xb0; pktPmt[7] = 0x12;
  pktPmt[8] = 0x00; pktPmt[9] = 0x01; // program_number=1
  pktPmt[10] = 0xc1; pktPmt[11] = 0x00; pktPmt[12] = 0x00;
  pktPmt[13] = 0xe0; pktPmt[14] = 0xdd; // PCR_PID=0x00dd
  pktPmt[15] = 0xf0; pktPmt[16] = 0x00; // program_info_length=0
  // Elementary stream: stream_type=0x0f (AAC ADTS), PID=0x00dd, ES_info_length=0
  pktPmt[17] = 0x0f; pktPmt[18] = 0xe0; pktPmt[19] = 0xdd;
  pktPmt[20] = 0xf0; pktPmt[21] = 0x00;
  pktPmt[22] = 0x00; pktPmt[23] = 0x00; pktPmt[24] = 0x00; pktPmt[25] = 0x00; // CRC

  const pktAudio = Buffer.alloc(188, 0xaa);
  pktAudio[0] = 0x47; pktAudio[1] = 0x40; pktAudio[2] = 0xdd; pktAudio[3] = 0x10;

  return Buffer.concat([pktPat, pktPmt, pktAudio]);
}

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
      const url = new URL(req.url, MOCK_SOURCE_URL);

      if (url.pathname === '/playlist.m3u') {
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
      } else if (url.pathname === '/slow.m3u') {
        const timer = setTimeout(() => {
          try {
            res.writeHead(200, { 'Content-Type': 'audio/mpegurl' });
            res.end(`#EXTM3U
#EXTINF:-1 group-title="Sports",Slow Channel
acestream://${ID_SLOW}
`);
          } catch { }
        }, 1200);
        if (timer.unref) timer.unref();
        req.on('close', () => clearTimeout(timer));
      } else if (url.pathname === '/page.html') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<!DOCTYPE html>
<html><body>
<table>
<tr><td>beIN SPORTS 1 HD</td><td>${ID_HTML_DUP}</td></tr>
<tr><td>Al Jazeera Sport Extra</td><td>${ID_HTML_1}</td></tr>
<tr><td>beIN SPORTS 1 HD (copy)</td><td>${ID_HTML_DUP}</td></tr>
</table>
</body></html>`);
      } else if (url.pathname === '/broken') {
        // Simulate hanging — never respond, let timeout kick in
        const timer = setTimeout(() => {
          try { res.writeHead(500); res.end('Server Error'); } catch { }
        }, 15000);
        if (timer.unref) timer.unref();
        req.on('close', () => clearTimeout(timer));
      } else if (url.pathname === '/multi-kw') {
        const q = url.searchParams.get('query');
        if (q === 'fast1') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify([
            { content_id: ID_KW_FAST1, name: 'Fast Keyword Sports 1', categories: ['Sports'], availability: 0.9 },
          ]));
        } else if (q === 'fast2') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify([
            { content_id: ID_KW_FAST2, name: 'Fast Keyword Sports 2', categories: ['Sports'], availability: 0.85 },
          ]));
        } else if (q === 'hang') {
          const timer = setTimeout(() => {
            try {
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify([]));
            } catch { }
          }, 12000);
          if (timer.unref) timer.unref();
          req.on('close', () => clearTimeout(timer));
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify([]));
        }
      } else if (req.url.startsWith('/acestream-api-mock')) {
        if (sourceState.discoverFail) {
          res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Upstream discover failure' }));
          return;
        }
        // Mock Ace Stream API JSON response (also used by POST /api/discover)
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify([
          { content_id: 'aabbccdd11223344556677889900aabbccdd1122', name: 'UFC Fight Night Live', categories: ['Sports'], availability: 0.9 },
          { content_id: 'bbccdd11223344556677889900aabbccdd112233', name: 'HBO Movies HD', categories: ['Movies'], availability: 0.8 },
          { content_id: 'ccdd11223344556677889900aabbccdd11223344', name: 'Adult 18+ XXX', categories: ['Adult'], availability: 0.9 },
          { content_id: ID_M3U_4, name: 'beIN SPORTS 1 HD (via API)', categories: ['Sports'], availability: 0.95 }, // duplicate
        ]));
      } else if (url.pathname === '/espn/soccer/eng.1/scoreboard') {
        const soonIso = new Date(Date.now() + 2 * 3600 * 1000).toISOString();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          events: [
            {
              id: 'epl-101',
              date: soonIso,
              name: 'Liverpool vs Arsenal',
              competitions: [{
                date: soonIso,
                competitors: [
                  { homeAway: 'home', team: { shortDisplayName: 'Liverpool', abbreviation: 'LIV' } },
                  { homeAway: 'away', team: { shortDisplayName: 'Arsenal', abbreviation: 'ARS' } },
                ],
                status: { type: { state: 'pre', shortDetail: 'Upcoming' } },
                broadcasts: [{ names: ['Sky Sports Premier League'] }],
              }],
            },
          ],
        }));
      } else if (url.pathname === '/espn/soccer/ita.1/scoreboard') {
        // Simulate malicious 302 SSRF redirect on one league feed to verify schedule-fetcher blocks it cleanly
        res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
        res.end();
      } else if (url.pathname.startsWith('/espn/')) {
        // Other ESPN leagues (including racing/f1) return empty so Jolpi F1 fallback triggers
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ events: [] }));
      } else if (url.pathname === '/jolpi-f1') {
        const tomorrow = new Date(Date.now() + 24 * 3600 * 1000);
        const raceDate = tomorrow.toISOString().slice(0, 10);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          MRData: {
            RaceTable: {
              Races: [
                {
                  round: '7',
                  raceName: 'Monaco Grand Prix',
                  date: raceDate,
                  time: '14:00:00Z',
                },
              ],
            },
          },
        }));
      } else if (url.pathname === '/hls-playlist.m3u8') {
        // Mock HLS playlist pointing to our mock playable segment
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(`#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\n${MOCK_SOURCE_URL}/hls-seg1.ts\n`);
      } else if (url.pathname === '/hls-seg1.ts') {
        res.writeHead(200, { 'Content-Type': 'video/mp2t' });
        res.end(Buffer.alloc(128 * 1024, 0x47));
      } else if (url.pathname === '/hls-blocked.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(`#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\n${MOCK_SOURCE_URL}/hls-seg-403.ts\n`);
      } else if (url.pathname === '/hls-seg-403.ts') {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('Geo-blocked');
      } else if (url.pathname === '/hls-audio-only-master.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(`#EXTM3U\n#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=720000,BANDWIDTH=890000,CODECS="mp4a.40.2",CLOSED-CAPTIONS=NONE\n${MOCK_SOURCE_URL}/tracks-a1/mono.ts.m3u8\n`);
      } else if (url.pathname === '/tracks-a1/mono.ts.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(`#EXTM3U\n#EXT-X-TARGETDURATION:9\n#EXTINF:9.009,\n${MOCK_SOURCE_URL}/hls-seg1.ts\n`);
      } else if (url.pathname === '/hls-ts-audio-only.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(`#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\n${MOCK_SOURCE_URL}/hls-audio-only.ts\n`);
      } else if (url.pathname === '/hls-audio-only.ts') {
        res.writeHead(200, { 'Content-Type': 'video/MP2T' });
        res.end(buildAudioOnlyTsSegment());
      } else if (url.pathname === '/hls-all-variants-fail.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2"\n${MOCK_SOURCE_URL}/hls-variant-404-a.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=854x480,CODECS="avc1.64001e,mp4a.40.2"\n${MOCK_SOURCE_URL}/hls-variant-404-b.m3u8\n`);
      } else if (url.pathname === '/hls-seg-404.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(`#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\n${MOCK_SOURCE_URL}/hls-missing-seg1.ts\n#EXTINF:4.0,\n${MOCK_SOURCE_URL}/hls-missing-seg2.ts\n`);
      } else if (url.pathname === '/hls-redirect-ssrf.m3u8') {
        res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
        res.end();
      } else if (url.pathname === '/hls-redirect-rel.m3u8') {
        res.writeHead(302, { Location: '/nested/sub/master.m3u8' });
        res.end();
      } else if (url.pathname === '/nested/sub/master.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2"\nvariant/media.m3u8\n');
      } else if (url.pathname === '/nested/sub/variant/media.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end('#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\nseg/chunk1.ts\n');
      } else if (url.pathname === '/nested/sub/variant/seg/chunk1.ts') {
        res.writeHead(200, { 'Content-Type': 'video/mp2t' });
        res.end(Buffer.alloc(128 * 1024, 0x47));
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

let engineSessionSeq = 0;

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

      // ── Server API (players & open_in_player) ──
      if (path === '/server/api') {
        const method = params.get('method');
        const cid = params.get('content_id') || params.get('infohash') || '';

        if (method === 'get_content_id') {
          const ih = params.get('infohash') || '';
          const matchingSessions = Object.values(engineState.sessions).filter(s => s.cid === ih);
          const latestSession = matchingSessions[matchingSessions.length - 1];
          const stoppedBeforeGetContentId = Boolean(latestSession && latestSession.stopped);
          engineState.getContentIdCalls.push({ infohash: ih, stoppedBeforeGetContentId });

          if (ih === ID_INFOHASH_WITH_CID) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ result: { content_id: RESOLVED_CID_FOR_IH } }));
            return;
          }
          if (ih === ID_SLOW_SWARM_IH) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ result: { content_id: RESOLVED_CID_SLOW_SWARM } }));
            return;
          }
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'not found' }));
          return;
        }

        if (method === 'get_available_players') {
          const players = cid === ID_NO_PLAYERS
            ? []
            : cid === ID_PLAYER_500
              ? [{ id: 'p1', name: 'Ace Player HD' }]
              : [{ id: 'p1', name: 'Ace Player HD' }, { id: 'p2', name: 'VLC' }];
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ result: { players } }));
          return;
        }

        if (method === 'open_in_player') {
          const openParam = params.has('infohash') ? 'infohash' : 'content_id';
          const playerId = params.get('player_id') || '';
          const sessionCid = cid === RESOLVED_CID_SLOW_SWARM
            ? ID_SLOW_SWARM_IH
            : cid === RESOLVED_CID_FOR_IH
              ? ID_INFOHASH_WITH_CID
              : cid;
          const matchingSessions = Object.values(engineState.sessions).filter(s => s.cid === sessionCid);
          const latestSession = matchingSessions[matchingSessions.length - 1];
          const stoppedBeforeOpen = Boolean(latestSession && latestSession.stopped);

          engineState.openPlayerCalls.push({ cid, openParam, playerId, stoppedBeforeOpen });

          if (cid === ID_PLAYER_500) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Internal player launch error' }));
            return;
          }

          if (cid === ID_OPEN_ERR_JSON) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'failed to open stream in player' }));
            return;
          }

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ result: 'ok' }));
          return;
        }
      }

      // ── Start stream endpoint ──
      if (path === '/ace/getstream') {
        const idParam = params.get('id');
        const infohashParam = params.get('infohash');
        const cid = idParam || infohashParam;
        const format = params.get('format');

        if (cid === ID_UNRESOLVABLE) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'failed to load content' }));
          return;
        }

        if (cid === ID_GETSTREAM_JSON_ERR) {
          if (format === 'json') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ response: null, error: 'failed to load content' }));
            return;
          }
          // Non-json fallbackByteProbe would stall 11s if erroneously invoked
          const timer = setTimeout(() => {
            try { res.writeHead(200); res.end(); } catch { }
          }, 11000);
          if (timer.unref) timer.unref();
          req.on('close', () => clearTimeout(timer));
          return;
        }

        if ((cid === ID_INFOHASH_ONLY || cid === ID_INFOHASH_WITH_CID) && idParam && !infohashParam) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'content_id not found; use infohash' }));
          return;
        }

        if (cid === ID_SLOW_SWARM_IH && idParam && !infohashParam) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ response: null, error: 'failed to load content' }));
          return;
        }

        if (format === 'json') {
          const sessionId = `session-${cid}-${Date.now()}-${++engineSessionSeq}`;
          const statUrl = `${MOCK_ENGINE_URL}/stat/${sessionId}`;
          const commandUrl = `${MOCK_ENGINE_URL}/cmd/${sessionId}`;

          engineState.sessions[sessionId] = {
            cid,
            pollCount: 0,
            started: Date.now(),
            stopped: false,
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
        } else if (cid === ID_STAT_UNKNOWN_SESSION) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ response: null, error: 'unknown playback session id' }));
          return;
        } else if (cid === ID_SLOW_SWARM_IH) {
          // Real Engine 3.2.6 ramp: {} -> prebuf(0) -> prebuf(0) -> prebuf(peers:3) -> dl
          if (session.pollCount === 1) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ response: {}, error: null }));
            return;
          }
          if (session.pollCount <= 3) {
            stat = { response: { status: 'prebuf', peers: 0, speed_down: 0, downloaded: 0 }, error: null };
          } else if (session.pollCount === 4) {
            stat = { response: { status: 'prebuf', peers: 3, speed_down: 0, downloaded: 0 }, error: null };
          } else {
            stat = { response: { status: 'dl', peers: 5, speed_down: 420, downloaded: 262144 }, error: null };
          }
        } else if (cid === ID_BUG1_PEERS_WAIT) {
          // 0-based ticks: ticks 0..1 peers=0, ticks 2..4 peers=1 speed=0, tick 5 dl speed=120 downloaded=65536
          if (session.pollCount <= 2) {
            stat = { response: { status: 'prebuf', peers: 0, speed_down: 0, downloaded: 0 }, error: null };
          } else if (session.pollCount <= 5) {
            stat = { response: { status: 'prebuf', peers: 1, speed_down: 0, downloaded: 0 }, error: null };
          } else {
            stat = { response: { status: 'dl', peers: 2, speed_down: 120, downloaded: 65536 }, error: null };
          }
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
            session.stopped = true;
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
      ACEDECK_DISABLE_BG_SYNC: '1',
      ACEDECK_DISCOVER_CACHE_TTL_MS: '0',
      ACEDECK_LOCAL_SOURCES_PATH: join(tempDataDir, 'sources.local.json'),
      ACEDECK_DISCOVER_API_URL: `${MOCK_SOURCE_URL}/acestream-api-mock`,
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
  assert(data.telemetry.score >= 70 && data.telemetry.segmentChecked === true, 'HLS probe verified playable segment as smooth', `score=${data.telemetry?.score}, speed=${data.telemetry?.avgSpeedKbps}`);
  assert(data.telemetry.startupMs !== null, 'HLS probe measured TTFB', `ttfb=${data.telemetry?.startupMs}ms`);

  // Geo-blocked / 403 HLS segment should be marked dead (not falsely smooth!)
  const { data: blocked } = await fetchJSON(`${BACKEND_URL}/api/probe`, {
    method: 'POST',
    body: JSON.stringify({ streamUrl: `${MOCK_SOURCE_URL}/hls-blocked.m3u8` }),
  });
  assert(
    blocked.telemetry?.rating === 'dead' && blocked.telemetry?.segmentChecked === true,
    'HLS probe marks 403 geo-blocked segment as dead',
    `rating=${blocked.telemetry?.rating}, finalStatus=${blocked.telemetry?.finalStatus}`
  );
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

  // 4d. Cross-site Sec-Fetch-Site without allowed Origin is blocked across /api/*
  const crossSiteApi = await nodeFetch(`${BACKEND_URL}/api/store`, {
    headers: { 'Sec-Fetch-Site': 'cross-site' },
  });
  assert(
    crossSiteApi.status === 403,
    'Security guard blocks Sec-Fetch-Site: cross-site on GET /api/store with 403',
    `status=${crossSiteApi.status}`
  );

  // 4e. Out-of-range port in Origin header is rejected with 403
  const badPortOrigin = await nodeFetch(`${BACKEND_URL}/api/presets`, {
    headers: { Origin: 'http://localhost:70000' },
  });
  assert(
    badPortOrigin.status === 403,
    'Security guard rejects Origin with port > 65535 with 403',
    `status=${badPortOrigin.status}`
  );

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

async function testEnginePlay() {
  console.log('\n── Test: Engine Play (Pre-flight, Fallback, Error Handling) ──');

  engineState.stopCalls = [];
  engineState.openPlayerCalls = [];

  // 1. ID_SMOOTH resolves as content_id and sends method=stop BEFORE open_in_player
  const smoothPlay = await fetchJSON(`${BACKEND_URL}/api/engine/play`, {
    method: 'POST',
    body: JSON.stringify({ cid: ID_SMOOTH, streamKind: 'content_id' }),
  });
  const smoothCall = engineState.openPlayerCalls.find(c => c.cid === ID_SMOOTH);
  assert(
    smoothPlay.status === 200 && smoothPlay.data.ok === true && smoothPlay.data.resolvedAs === 'content_id',
    'POST /api/engine/play resolves ID_SMOOTH as content_id',
    `ok=${smoothPlay.data.ok}, resolvedAs=${smoothPlay.data.resolvedAs}, player=${smoothPlay.data.player}`
  );
  assert(
    Boolean(smoothCall && smoothCall.stoppedBeforeOpen === true && smoothCall.openParam === 'content_id'),
    'Engine play sends method=stop BEFORE open_in_player',
    `stoppedBeforeOpen=${smoothCall?.stoppedBeforeOpen}, openParam=${smoothCall?.openParam}, playerId=${smoothCall?.playerId}`
  );

  // 1b. preferredPlayer selects matching player
  const vlcPlay = await fetchJSON(`${BACKEND_URL}/api/engine/play`, {
    method: 'POST',
    body: JSON.stringify({ cid: ID_SMOOTH, streamKind: 'content_id', preferredPlayer: 'VLC' }),
  });
  const vlcCall = engineState.openPlayerCalls[engineState.openPlayerCalls.length - 1];
  assert(
    vlcPlay.status === 200 && vlcPlay.data.ok === true && vlcPlay.data.player === 'VLC' && vlcCall?.playerId === 'p2',
    'Engine play respects preferredPlayer=VLC',
    `player=${vlcPlay.data.player}, playerId=${vlcCall?.playerId}`
  );

  // 2. ID_INFOHASH_ONLY sent with streamKind=content_id auto-falls back to infohash
  const ihPlay = await fetchJSON(`${BACKEND_URL}/api/engine/play`, {
    method: 'POST',
    body: JSON.stringify({ cid: ID_INFOHASH_ONLY, streamKind: 'content_id' }),
  });
  const ihCall = engineState.openPlayerCalls.find(c => c.cid === ID_INFOHASH_ONLY);
  assert(
    ihPlay.status === 200 && ihPlay.data.ok === true && ihPlay.data.resolvedAs === 'infohash',
    'ID_INFOHASH_ONLY auto-falls back from content_id to infohash',
    `ok=${ihPlay.data.ok}, resolvedAs=${ihPlay.data.resolvedAs}`
  );
  assert(
    Boolean(ihCall && ihCall.openParam === 'infohash' && ihCall.stoppedBeforeOpen === true),
    'ID_INFOHASH_ONLY opens player with infohash after stopping preflight',
    `openParam=${ihCall?.openParam}, stoppedBeforeOpen=${ihCall?.stoppedBeforeOpen}`
  );

  // 2b. ID_INFOHASH_WITH_CID resolves infohash -> content_id via get_content_id before open_in_player (prevents Ace Player 3.2+ "Malformed content id")
  const ihResolvedPlay = await fetchJSON(`${BACKEND_URL}/api/engine/play`, {
    method: 'POST',
    body: JSON.stringify({ cid: ID_INFOHASH_WITH_CID, streamKind: 'infohash' }),
  });
  const ihResolvedCall = engineState.openPlayerCalls.find(c => c.cid === RESOLVED_CID_FOR_IH);
  assert(
    ihResolvedPlay.status === 200 &&
    ihResolvedPlay.data.ok === true &&
    ihResolvedPlay.data.openParam === 'content_id' &&
    ihResolvedPlay.data.openId === RESOLVED_CID_FOR_IH &&
    Boolean(ihResolvedCall && ihResolvedCall.openParam === 'content_id'),
    'ID_INFOHASH_WITH_CID converts infohash -> content_id via get_content_id before open_in_player',
    `openParam=${ihResolvedPlay.data.openParam}, openId=${ihResolvedPlay.data.openId}`
  );

  // 3. ID_UNRESOLVABLE returns { ok: false, dead: true } and NEVER calls open_in_player
  const deadPlay = await fetchJSON(`${BACKEND_URL}/api/engine/play`, {
    method: 'POST',
    body: JSON.stringify({ cid: ID_UNRESOLVABLE, streamKind: 'content_id' }),
  });
  const unresolvableOpenCalled = engineState.openPlayerCalls.some(c => c.cid === ID_UNRESOLVABLE);
  assert(
    deadPlay.status === 200 && deadPlay.data.ok === false && deadPlay.data.dead === true,
    'ID_UNRESOLVABLE returns { ok: false, dead: true }',
    `ok=${deadPlay.data.ok}, dead=${deadPlay.data.dead}, error=${deadPlay.data.error}`
  );
  assert(
    !unresolvableOpenCalled,
    'ID_UNRESOLVABLE does NOT invoke open_in_player',
    `openPlayerCalled=${unresolvableOpenCalled}`
  );

  // 4. ID_PLAYER_500 returns { ok: false } (never falsely reports ok: true)
  const p500Play = await fetchJSON(`${BACKEND_URL}/api/engine/play`, {
    method: 'POST',
    body: JSON.stringify({ cid: ID_PLAYER_500, streamKind: 'content_id' }),
  });
  const p500Call = engineState.openPlayerCalls.find(c => c.cid === ID_PLAYER_500);
  assert(
    p500Play.status === 200 && p500Play.data.ok === false,
    'ID_PLAYER_500 returns { ok: false } on HTTP 500 from open_in_player',
    `ok=${p500Play.data.ok}, error=${p500Play.data.error}`
  );
  assert(
    Boolean(p500Call && p500Call.stoppedBeforeOpen === true),
    'ID_PLAYER_500 stopped preflight before open_in_player 500',
    `stoppedBeforeOpen=${p500Call?.stoppedBeforeOpen}`
  );

  // 5. Invalid CID returns HTTP 400
  const invalidPlay = await fetchJSON(`${BACKEND_URL}/api/engine/play`, {
    method: 'POST',
    body: JSON.stringify({ cid: 'not-a-valid-40-hex-cid' }),
  });
  assert(
    invalidPlay.status === 400 && invalidPlay.data.ok === false,
    'POST /api/engine/play rejects invalid CID with HTTP 400',
    `status=${invalidPlay.status}, ok=${invalidPlay.data.ok}`
  );

  // 6. Empty players list returns { ok: false, error: 'No players available' }
  const noPlayersPlay = await fetchJSON(`${BACKEND_URL}/api/engine/play`, {
    method: 'POST',
    body: JSON.stringify({ cid: ID_NO_PLAYERS, streamKind: 'content_id' }),
  });
  assert(
    noPlayersPlay.status === 200 && noPlayersPlay.data.ok === false && /No players available/i.test(noPlayersPlay.data.error || ''),
    'ID_NO_PLAYERS returns { ok: false, error: No players available }',
    `ok=${noPlayersPlay.data.ok}, error=${noPlayersPlay.data.error}`
  );

  // 7. open_in_player HTTP 200 with JSON { error } returns { ok: false, dead: true }
  const errJsonPlay = await fetchJSON(`${BACKEND_URL}/api/engine/play`, {
    method: 'POST',
    body: JSON.stringify({ cid: ID_OPEN_ERR_JSON, streamKind: 'content_id' }),
  });
  assert(
    errJsonPlay.status === 200 && errJsonPlay.data.ok === false && errJsonPlay.data.dead === true,
    'ID_OPEN_ERR_JSON returns { ok: false, dead: true } on JSON error payload',
    `ok=${errJsonPlay.data.ok}, dead=${errJsonPlay.data.dead}, error=${errJsonPlay.data.error}`
  );

  // 8. ID_DEAD (0 peers, 0 speed) fails pre-flight health check and NEVER invokes open_in_player
  const zeroPeersPlay = await fetchJSON(`${BACKEND_URL}/api/engine/play`, {
    method: 'POST',
    body: JSON.stringify({ cid: ID_DEAD, streamKind: 'content_id' }),
  });
  const deadOpenCalled = engineState.openPlayerCalls.some(c => c.cid === ID_DEAD);
  assert(
    zeroPeersPlay.status === 200 &&
    zeroPeersPlay.data.ok === false &&
    zeroPeersPlay.data.dead === true &&
    zeroPeersPlay.data.reason === 'no_peers' &&
    !deadOpenCalled,
    'ID_DEAD (0 peers) fails pre-flight health check without opening player',
    `reason=${zeroPeersPlay.data.reason}, openCalled=${deadOpenCalled}`
  );

  // 9. GET /api/engine/settings returns online status + recommended tuning
  const engSettings = await fetchJSON(`${BACKEND_URL}/api/engine/settings`);
  assert(
    engSettings.status === 200 &&
    engSettings.data.online === true &&
    engSettings.data.recommended?.liveBufferSec === 25,
    'GET /api/engine/settings returns engine info and recommended buffer tuning',
    `online=${engSettings.data.online}, supported=${engSettings.data.supported}`
  );
}

async function testSyncSingleAndCurate() {
  console.log('\n── Test: Sync Single Source & Store Curate ──');

  // Ensure src-m3u exists in store (testPersistence cleared sources earlier)
  const store = (await fetchJSON(`${BACKEND_URL}/api/store`)).data;
  if (!store.sources.some(s => s.id === 'src-m3u')) {
    store.sources.push({
      id: 'src-m3u',
      name: 'Test M3U',
      type: 'm3u',
      url: `${MOCK_SOURCE_URL}/playlist.m3u`,
      enabled: true,
      lastSyncStatus: null,
      lastSyncAt: null,
      extractedCount: 0,
    });
    await fetchJSON(`${BACKEND_URL}/api/store`, { method: 'POST', body: JSON.stringify(store) });
  }

  // 1. Non-existent source returns HTTP 404
  const missingRes = await fetchJSON(`${BACKEND_URL}/api/sources/sync/nonexistent`, { method: 'POST' });
  assert(missingRes.status === 404, 'POST /api/sources/sync/nonexistent returns HTTP 404', `status=${missingRes.status}`);

  // 2. Single source sync succeeds and returns result, channels, schedule, sources
  const singleRes = await fetchJSON(`${BACKEND_URL}/api/sources/sync/src-m3u`, { method: 'POST' });
  assert(
    singleRes.status === 200 && singleRes.data.result?.status === 'ok',
    'POST /api/sources/sync/src-m3u returns result.status === ok',
    `status=${singleRes.status}, extracted=${singleRes.data.result?.extractedCount}`
  );
  assert(
    Boolean(
      singleRes.data.channels &&
      typeof singleRes.data.channels === 'object' &&
      Array.isArray(singleRes.data.schedule) &&
      Array.isArray(singleRes.data.sources)
    ),
    'Single source sync returns channels, schedule, and sources',
    `channels=${Object.keys(singleRes.data.channels || {}).length}, sources=${singleRes.data.sources?.length}`
  );

  // 3. Curate: purge 18+ junk, re-categorize UFC to combat, preserve manualCategory
  const curateStore = (await fetchJSON(`${BACKEND_URL}/api/store`)).data;
  curateStore.channels['adult-18-test'] = {
    canonicalName: 'Adult 18+ Test',
    category: 'international',
    favorite: false,
    manualCategory: null,
    ids: [{
      cid: '1111111111111111111111111111111111111111',
      streamUrl: null,
      protocol: 'acestream',
      originalName: 'Adult 18+ Test',
      qualityTags: [],
      tags: [],
      sources: ['src-m3u'],
      isPrimary: true,
      isPinned: false,
      lastProbe: null,
    }],
  };
  curateStore.channels['ufc-main-event'] = {
    canonicalName: 'UFC Main Event',
    category: 'international',
    favorite: false,
    manualCategory: null,
    ids: [{
      cid: '2222222222222222222222222222222222222222',
      streamUrl: null,
      protocol: 'acestream',
      originalName: 'UFC Main Event',
      qualityTags: [],
      tags: [],
      sources: ['src-m3u'],
      isPrimary: true,
      isPinned: false,
      lastProbe: null,
    }],
  };
  curateStore.channels['hbo-manual'] = {
    canonicalName: 'HBO Manual',
    category: 'movies',
    favorite: false,
    manualCategory: 'thai',
    ids: [{
      cid: '3333333333333333333333333333333333333333',
      streamUrl: null,
      protocol: 'acestream',
      originalName: 'HBO Manual',
      qualityTags: [],
      tags: [],
      sources: ['src-m3u'],
      isPrimary: true,
      isPinned: false,
      lastProbe: null,
    }],
  };
  await fetchJSON(`${BACKEND_URL}/api/store`, { method: 'POST', body: JSON.stringify(curateStore) });

  const curateRes = await fetchJSON(`${BACKEND_URL}/api/store/curate`, {
    method: 'POST',
    body: JSON.stringify({ purgeJunk: true }),
  });
  assert(
    curateRes.status === 200 && !Object.prototype.hasOwnProperty.call(curateRes.data.channels || {}, 'adult-18-test'),
    'POST /api/store/curate purges Adult 18+ junk channel',
    `purged=${curateRes.data.stats?.purged}`
  );
  assert(
    curateRes.data.channels?.['ufc-main-event']?.category === 'combat',
    'POST /api/store/curate re-categorizes UFC Main Event to combat',
    `category=${curateRes.data.channels?.['ufc-main-event']?.category}`
  );
  assert(
    curateRes.data.channels?.['hbo-manual']?.category === 'thai' &&
    curateRes.data.channels?.['hbo-manual']?.manualCategory === 'thai',
    'POST /api/store/curate preserves manualCategory=thai on HBO Manual',
    `category=${curateRes.data.channels?.['hbo-manual']?.category}, manualCategory=${curateRes.data.channels?.['hbo-manual']?.manualCategory}`
  );
  assert(
    typeof curateRes.data.stats?.purged === 'number' && curateRes.data.stats.purged >= 1,
    'POST /api/store/curate reports stats.purged >= 1',
    `stats=${JSON.stringify(curateRes.data.stats)}`
  );
}

async function testConcurrencyAndMultiKeyword() {
  console.log('\n── Test: Lost-Update Concurrency & Multi-Keyword Partial Return ──');

  // 1. Lost-update concurrency race: sync-all vs concurrent POST /api/store
  const store = (await fetchJSON(`${BACKEND_URL}/api/store`)).data;
  store.sources = [
    {
      id: 'src-slow',
      name: 'Slow M3U',
      type: 'm3u',
      url: `${MOCK_SOURCE_URL}/slow.m3u`,
      enabled: true,
      lastSyncStatus: null,
      lastSyncAt: null,
      extractedCount: 0,
    },
  ];
  await fetchJSON(`${BACKEND_URL}/api/store`, { method: 'POST', body: JSON.stringify(store) });

  // Kick off slow sync-all without awaiting immediately
  const syncPromise = fetchJSON(`${BACKEND_URL}/api/sources/sync-all`, { method: 'POST' });

  // Wait 300ms (while slow.m3u is still pending at 1200ms), then save a manual schedule event
  await new Promise(r => setTimeout(r, 300));
  const midStore = (await fetchJSON(`${BACKEND_URL}/api/store`)).data;
  midStore.schedule.push({
    id: 'ev-concurrent',
    title: 'Concurrent Match',
    competition: 'UCL',
    startTime: new Date().toISOString(),
    endTime: null,
    linkedChannels: [],
    source: 'manual',
  });
  const writePromise = fetchJSON(`${BACKEND_URL}/api/store`, {
    method: 'POST',
    body: JSON.stringify(midStore),
  });

  const [syncRes, writeRes] = await Promise.all([syncPromise, writePromise]);
  assert(
    syncRes.status === 200 && writeRes.status === 200 && writeRes.data.ok === true,
    'Concurrent sync-all and POST /api/store both completed with HTTP 200',
    `syncStatus=${syncRes.status}, writeStatus=${writeRes.status}`
  );

  const afterStore = (await fetchJSON(`${BACKEND_URL}/api/store`)).data;
  const concurrentEventSurvived = Array.isArray(afterStore.schedule) &&
    afterStore.schedule.some(ev => ev.id === 'ev-concurrent');
  const slowChannelMerged = Object.values(afterStore.channels || {}).some(ch =>
    Array.isArray(ch.ids) && ch.ids.some(id => id.cid === ID_SLOW)
  );
  assert(
    concurrentEventSurvived,
    'Lost-update race: ev-concurrent survived slow sync-all',
    `scheduleIds=${(afterStore.schedule || []).map(e => e.id).join(',')}`
  );
  assert(
    slowChannelMerged,
    'Lost-update race: Slow Channel was merged into store',
    `found=${slowChannelMerged}`
  );

  // 2. Multi-keyword partial return when one keyword hangs past per-attempt 8s timeout
  afterStore.sources.push({
    id: 'src-multikw',
    name: 'Multi-Keyword API',
    type: 'acestream-api',
    url: `${MOCK_SOURCE_URL}/multi-kw`,
    keywords: ['fast1', 'fast2', 'hang'],
    enabled: true,
    lastSyncStatus: null,
    lastSyncAt: null,
    extractedCount: 0,
  });
  await fetchJSON(`${BACKEND_URL}/api/store`, { method: 'POST', body: JSON.stringify(afterStore) });

  const multiRes = await fetchJSON(`${BACKEND_URL}/api/sources/sync/src-multikw`, { method: 'POST' });
  assert(
    multiRes.status === 200 && multiRes.data.result?.status === 'ok',
    'Multi-keyword sync returns status === ok despite hanging keyword',
    `status=${multiRes.data.result?.status}, error=${multiRes.data.result?.error}`
  );
  assert(
    multiRes.data.result?.extractedCount === 2,
    'Multi-keyword sync preserved partial results (extractedCount === 2)',
    `extractedCount=${multiRes.data.result?.extractedCount}`
  );
  const allCids = new Set(
    Object.values(multiRes.data.channels || {}).flatMap(ch => (ch.ids || []).map(i => i.cid))
  );
  assert(
    allCids.has(ID_KW_FAST1) && allCids.has(ID_KW_FAST2),
    'Multi-keyword sync merged both fast1 and fast2 CIDs into channels',
    `fast1=${allCids.has(ID_KW_FAST1)}, fast2=${allCids.has(ID_KW_FAST2)}`
  );
}

async function testContentTypeCsrfAndStaticServing() {
  console.log('\n── Test: Content-Type CSRF Guard & Static SPA Serving ──');

  // 1. POST /api/store with trusted Origin + text/plain Content-Type -> HTTP 415
  const ctRes = await nodeFetch(`${BACKEND_URL}/api/store`, {
    method: 'POST',
    headers: {
      Origin: 'http://localhost:5173',
      'Content-Type': 'text/plain',
    },
    body: '{}',
  });
  assert(
    ctRes.status === 415,
    'POST /api/store with Origin + Content-Type: text/plain returns HTTP 415',
    `status=${ctRes.status}`
  );

  // 2. GET / returns HTTP 200 HTML containing AceDeck (from dist/index.html)
  const rootRes = await nodeFetch(`${BACKEND_URL}/`);
  const rootBody = await rootRes.text();
  const rootCt = rootRes.headers.get('content-type') || '';
  assert(
    rootRes.status === 200 && rootCt.includes('text/html') && rootBody.includes('AceDeck'),
    'GET / serves built dist/index.html containing AceDeck',
    `status=${rootRes.status}, ct=${rootCt}`
  );

  // 3. GET /api/does-not-exist returns HTTP 404 (not index.html)
  const api404Res = await nodeFetch(`${BACKEND_URL}/api/does-not-exist`);
  const api404Body = await api404Res.text();
  assert(
    api404Res.status === 404 && !api404Body.includes('<div id="root">'),
    'GET /api/does-not-exist returns HTTP 404 (not SPA index.html)',
    `status=${api404Res.status}`
  );
}

function spawnBackendProcess(port, dataDir) {
  return new Promise((resolve, reject) => {
    const proc = spawn('node', ['server/index.mjs'], {
      cwd: PROJECT_ROOT,
      env: {
        ...process.env,
        ACEDECK_PORT: String(port),
        ACEDECK_DATA_DIR: dataDir,
        ACEDECK_DISABLE_BG_SYNC: '1',
        ACEDECK_LOCAL_SOURCES_PATH: join(dataDir, 'sources.local.json'),
        ACEDECK_DISCOVER_API_URL: `${MOCK_SOURCE_URL}/acestream-api-mock`,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let started = false;
    const timeout = setTimeout(() => {
      if (!started) reject(new Error(`Backend on port ${port} failed to start in 10s`));
    }, 10000);

    proc.stdout.on('data', (data) => {
      if (data.toString().includes('AceDeck Server running') && !started) {
        started = true;
        clearTimeout(timeout);
        resolve(proc);
      }
    });

    proc.stderr.on('data', (data) => {
      const text = data.toString().trim();
      if (text) console.error(`  [migrate-backend stderr] ${text}`);
    });

    proc.on('error', (err) => {
      if (!started) {
        clearTimeout(timeout);
        reject(err);
      }
    });
  });
}

async function stopProcess(proc) {
  if (!proc) return;
  const exitPromise = new Promise((resolve) => {
    if (proc.exitCode !== null || proc.killed) return resolve();
    proc.once('exit', resolve);
    const t = setTimeout(resolve, 2000);
    if (t.unref) t.unref();
  });
  try { proc.kill('SIGTERM'); } catch { }
  try { process.kill(proc.pid); } catch { }
  await exitPromise;
}

async function testDiskMigrationAndCorruptRecovery() {
  console.log('\n── Test: Disk v1->v2 Migration & Corrupt JSON Recovery ──');

  const migrateTempDir = join(PROJECT_ROOT, 'data', '.e2e-migrate-temp');
  const migrateStorePath = join(migrateTempDir, 'store.json');
  let migrateProcess = null;

  try {
    if (existsSync(migrateTempDir)) rmSync(migrateTempDir, { recursive: true, force: true });
    mkdirSync(migrateTempDir, { recursive: true });

    // 1. Write legacy v1 store.json (no storeVersion, empty-key Cyrillic bucket, stale UFC, legacy preset + custom source)
    const CYRILLIC_CID = 'aaaa1111bbbb2222cccc3333dddd4444eeee5555';
    const UFC_LEGACY_CID = 'bbbb2222cccc3333dddd4444eeee5555ffff6666';
    const legacyV1Store = {
      settings: {
        engineHost: '127.0.0.1',
        enginePort: MOCK_ENGINE_PORT,
        probeDurationSec: 10,
        autoPromote: true,
      },
      sources: [
        {
          id: 'preset-acestream-api-sport',
          name: 'Legacy Ace Stream Sport',
          type: 'acestream-api',
          url: 'https://api.acestream.me/search?api_version=1.0&api_key=test_api_key&query=sport',
          enabled: true,
          lastSyncStatus: null,
          lastSyncAt: null,
          extractedCount: 0,
        },
        {
          id: 'my-custom',
          name: 'My Custom M3U',
          type: 'm3u',
          url: `${MOCK_SOURCE_URL}/playlist.m3u`,
          enabled: true,
          lastSyncStatus: null,
          lastSyncAt: null,
          extractedCount: 0,
        },
      ],
      channels: {
        '': {
          canonicalName: '',
          category: 'international',
          favorite: false,
          manualCategory: null,
          ids: [
            {
              cid: CYRILLIC_CID,
              streamUrl: null,
              protocol: 'acestream',
              originalName: 'Матч! Футбол 1 HD',
              qualityTags: [],
              tags: ['Sports'],
              sources: ['my-custom'],
              isPrimary: true,
              isPinned: false,
              lastProbe: null,
            },
          ],
        },
        'ufc-legacy': {
          canonicalName: 'UFC Fight Pass',
          category: 'international',
          favorite: false,
          manualCategory: null,
          ids: [
            {
              cid: UFC_LEGACY_CID,
              streamUrl: null,
              protocol: 'acestream',
              originalName: 'UFC Fight Pass HD',
              qualityTags: ['HD'],
              tags: [],
              sources: ['my-custom'],
              isPrimary: true,
              isPinned: false,
              lastProbe: null,
            },
          ],
        },
      },
      schedule: [],
    };

    writeFileSync(migrateStorePath, JSON.stringify(legacyV1Store, null, 2), 'utf-8');

    migrateProcess = await spawnBackendProcess(MIGRATE_BACKEND_PORT, migrateTempDir);
    await new Promise(r => setTimeout(r, 250));

    const { status: migStatus, data: migrated } = await fetchJSON(`${MIGRATE_BACKEND_URL}/api/store`);
    assert(migStatus === 200 && migrated.storeVersion === 4, 'Disk migration upgraded storeVersion to 4', `status=${migStatus}, v=${migrated.storeVersion}`);
    assert(
      !Object.prototype.hasOwnProperty.call(migrated.channels || {}, ''),
      'Disk migration removed legacy empty "" channel key',
      `keys=${Object.keys(migrated.channels || {}).join(', ')}`
    );
    const cyrillicEntry = Object.entries(migrated.channels || {}).find(
      ([k, ch]) => k.length > 0 && Array.isArray(ch.ids) && ch.ids.some(id => id.cid === CYRILLIC_CID)
    );
    assert(
      Boolean(cyrillicEntry),
      'Disk migration split Cyrillic entry into non-empty Unicode key',
      `newKey=${cyrillicEntry?.[0]}`
    );
    assert(
      migrated.channels?.['ufc-legacy']?.category === 'combat',
      'Disk migration moved stale UFC channel from international to combat',
      `category=${migrated.channels?.['ufc-legacy']?.category}`
    );
    const presetSources = (migrated.sources || []).filter(s => typeof s.id === 'string' && s.id.startsWith('preset-'));
    const hasObsoletePreset = (migrated.sources || []).some(s => s.id === 'preset-acestream-api-sport');
    const hasCustomSource = (migrated.sources || []).some(s => s.id === 'my-custom');
    assert(
      presetSources.length === 23 && !hasObsoletePreset && hasCustomSource,
      'Disk migration upgraded to 23 presets, removed legacy preset, and preserved my-custom',
      `presets=${presetSources.length}, obsolete=${hasObsoletePreset}, myCustom=${hasCustomSource}`
    );

    const filesAfterMig = readdirSync(migrateTempDir);
    const preMigBackup = filesAfterMig.find(f => f.startsWith('store.json.pre-migration.'));
    assert(
      Boolean(preMigBackup),
      'Disk migration created store.json.pre-migration.* backup on disk',
      `backup=${preMigBackup || 'none'}`
    );

    // 2. Corrupt JSON recovery
    writeFileSync(migrateStorePath, '{corrupt-json', 'utf-8');
    const { status: recStatus, data: recovered } = await fetchJSON(`${MIGRATE_BACKEND_URL}/api/store`);
    assert(
      recStatus === 200 &&
      recovered.storeVersion === 4 &&
      Object.keys(recovered.channels || {}).length === 0 &&
      Array.isArray(recovered.sources) && recovered.sources.length === 0 &&
      Array.isArray(recovered.schedule) && recovered.schedule.length === 0,
      'Corrupt store.json returns HTTP 200 with clean default store',
      `status=${recStatus}, v=${recovered.storeVersion}, channels=${Object.keys(recovered.channels || {}).length}`
    );

    const filesAfterCorrupt = readdirSync(migrateTempDir);
    const corruptBackup = filesAfterCorrupt.find(f => f.startsWith('store.json.corrupt.'));
    assert(
      Boolean(corruptBackup),
      'Corrupt store.json created store.json.corrupt.* backup on disk',
      `backup=${corruptBackup || 'none'}`
    );
  } finally {
    await stopProcess(migrateProcess);
    if (existsSync(migrateTempDir)) {
      try { rmSync(migrateTempDir, { recursive: true, force: true }); } catch { }
    }
  }
}

async function testHiddenChannelsBlocklist() {
  console.log('\n── Test: Hidden Channels Blocklist & Sync Exclusion ──');

  // Reject malformed hiddenChannels with HTTP 400
  const store = (await fetchJSON(`${BACKEND_URL}/api/store`)).data;
  const badHidden = await fetchJSON(`${BACKEND_URL}/api/store`, {
    method: 'POST',
    body: JSON.stringify({ ...store, hiddenChannels: ['not-an-object'] }),
  });
  assert(
    badHidden.status === 400,
    'POST /api/store rejects non-object hiddenChannels with HTTP 400',
    `status=${badHidden.status}`
  );

  // Persist hidden channel key and verify sync-all skips re-importing it
  const hiddenKey = 'monomax-1';
  const nextChannels = { ...(store.channels || {}) };
  delete nextChannels[hiddenKey];
  const saveRes = await fetchJSON(`${BACKEND_URL}/api/store`, {
    method: 'POST',
    body: JSON.stringify({
      ...store,
      sources: [
        {
          id: 'src-m3u-hidden-test',
          name: 'Hidden Test M3U',
          type: 'm3u',
          url: `${MOCK_SOURCE_URL}/playlist.m3u`,
          enabled: true,
          lastSyncStatus: null,
          lastSyncAt: null,
          extractedCount: 0,
        },
      ],
      channels: nextChannels,
      hiddenChannels: { [hiddenKey]: 'Monomax 1' },
    }),
  });
  assert(saveRes.status === 200 && saveRes.data.ok === true, 'POST /api/store persists hiddenChannels map');

  const syncRes = await fetchJSON(`${BACKEND_URL}/api/sources/sync-all`, { method: 'POST' });
  const reimportedHidden = Object.prototype.hasOwnProperty.call(syncRes.data.channels || {}, hiddenKey);
  assert(
    syncRes.status === 200 && !reimportedHidden && Object.keys(syncRes.data.channels || {}).length > 0,
    'POST /api/sources/sync-all skips channels in hiddenChannels blocklist',
    `reimported=${reimportedHidden}, channels=${Object.keys(syncRes.data.channels || {}).length}`
  );

  const afterStore = (await fetchJSON(`${BACKEND_URL}/api/store`)).data;
  assert(
    afterStore.hiddenChannels?.[hiddenKey] === 'Monomax 1',
    'GET /api/store retains hiddenChannels after sync-all',
    `hidden=${JSON.stringify(afterStore.hiddenChannels)}`
  );
}

async function testScheduleSync() {
  console.log('\n── Test: POST /api/schedule/sync (ESPN + Jolpi F1 + Manual Preservation) ──');

  const store = (await fetchJSON(`${BACKEND_URL}/api/store`)).data;
  const manualStart = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  store.schedule = [
    {
      id: 'manual-keep-1',
      title: 'Manual Preserved Match',
      competition: 'Custom Cup',
      league: 'EPL',
      startTime: manualStart,
      endTime: null,
      linkedChannels: [],
      source: 'manual',
      origin: 'manual',
    },
  ];
  await fetchJSON(`${BACKEND_URL}/api/store`, { method: 'POST', body: JSON.stringify(store) });

  const { status, data } = await fetchJSON(`${BACKEND_URL}/api/schedule/sync`, { method: 'POST' });
  assert(status === 200, 'POST /api/schedule/sync returns HTTP 200', `status=${status}`);
  assert(Array.isArray(data.events) && Array.isArray(data.feedResults), 'Schedule sync returns events and feedResults arrays');

  const hasManual = data.events.some(ev => ev.id === 'manual-keep-1');
  assert(hasManual, 'Schedule sync preserves existing manual events');

  const eplEvent = data.events.find(ev => ev.id === 'auto-epl-epl-101');
  assert(
    Boolean(eplEvent && eplEvent.origin === 'auto' && eplEvent.league === 'EPL'),
    'Schedule sync fetches and parses mock ESPN EPL event',
    `title=${eplEvent?.title}`
  );
  assert(
    Boolean(eplEvent && Array.isArray(eplEvent.linkedChannels) && eplEvent.linkedChannels.length > 0),
    'Schedule sync auto-links EPL event to matching library channels',
    `linked=${JSON.stringify(eplEvent?.linkedChannels)}`
  );

  const f1Event = data.events.find(ev => ev.id === 'auto-f1-r7-race');
  assert(
    Boolean(f1Event && f1Event.league === 'F1' && /Monaco Grand Prix/i.test(f1Event.title)),
    'Schedule sync falls back to mock Jolpi F1 when ESPN F1 is empty',
    `title=${f1Event?.title}`
  );
  assert(
    Boolean(f1Event && Array.isArray(f1Event.linkedChannels) && f1Event.linkedChannels.length > 0),
    'Schedule sync auto-links Jolpi F1 event to Sky Sports F1',
    `linked=${JSON.stringify(f1Event?.linkedChannels)}`
  );

  // Verify chronological ordering
  const times = data.events.map(ev => new Date(ev.startTime).getTime());
  const sortedChrono = times.every((t, i) => i === 0 || t >= times[i - 1]);
  assert(sortedChrono, 'Schedule sync sorts merged events chronologically');

  // Verify SerieA 302 redirect to cloud metadata SSRF was blocked cleanly without affecting other feeds
  const serieARes = data.feedResults.find(r => r.league === 'SerieA');
  assert(
    Boolean(serieARes && serieARes.status === 'error' && /blocked/i.test(serieARes.error || '')),
    'POST /api/schedule/sync blocks 302 cloud metadata SSRF redirect in ESPN feed',
    `status=${serieARes?.status}, error=${serieARes?.error}`
  );
}

async function testDiscoverEdgeCases() {
  console.log('\n── Test: POST /api/discover Edge Cases (Length Limit, Library Origin, liveError Degradation) ──');

  // 1. Query > 80 chars -> HTTP 400
  const longRes = await fetchJSON(`${BACKEND_URL}/api/discover`, {
    method: 'POST',
    body: JSON.stringify({ query: 'a'.repeat(81) }),
  });
  assert(longRes.status === 400, 'POST /api/discover rejects >80-char query with HTTP 400', `status=${longRes.status}`);

  // 2. Local library match returns origin: 'library' and inLibrary: true
  const libRes = await fetchJSON(`${BACKEND_URL}/api/discover`, {
    method: 'POST',
    body: JSON.stringify({ query: 'Sky Sports' }),
  });
  const libSky = (libRes.data.results || []).find(r => /Sky Sports/i.test(r.name));
  assert(
    libRes.status === 200 && Boolean(libSky && libSky.origin === 'library' && libSky.inLibrary === true),
    'POST /api/discover returns local library channels with origin=library',
    `origin=${libSky?.origin}, inLibrary=${libSky?.inLibrary}`
  );

  // 3. Remote API failure degrades gracefully: returns local library matches + non-empty liveError
  sourceState.discoverFail = true;
  try {
    const degRes = await fetchJSON(`${BACKEND_URL}/api/discover`, {
      method: 'POST',
      body: JSON.stringify({ query: 'Sky Sports' }),
    });
    const degSky = (degRes.data.results || []).find(r => /Sky Sports/i.test(r.name));
    assert(
      degRes.status === 200 &&
      typeof degRes.data.liveError === 'string' && degRes.data.liveError.length > 0 &&
      Boolean(degSky && degSky.origin === 'library'),
      'POST /api/discover degrades gracefully with liveError while returning local library matches',
      `liveError="${degRes.data.liveError}", count=${degRes.data.results?.length}`
    );
  } finally {
    sourceState.discoverFail = false;
  }
}

async function testCurateKeepJunkAndRelink() {
  console.log('\n── Test: POST /api/store/curate (purgeJunk: false & Schedule Re-link) ──');

  const store = (await fetchJSON(`${BACKEND_URL}/api/store`)).data;
  store.channels['adult-keep-check'] = {
    canonicalName: 'Adult 18+ Keep Check',
    category: 'international',
    favorite: false,
    manualCategory: null,
    ids: [{
      cid: '4444444444444444444444444444444444444444',
      streamUrl: null,
      protocol: 'acestream',
      originalName: 'Adult 18+ Keep Check',
      qualityTags: [],
      tags: [],
      sources: ['src-m3u'],
      isPrimary: true,
      isPinned: false,
      lastProbe: null,
    }],
  };
  await fetchJSON(`${BACKEND_URL}/api/store`, { method: 'POST', body: JSON.stringify(store) });

  const keepRes = await fetchJSON(`${BACKEND_URL}/api/store/curate`, {
    method: 'POST',
    body: JSON.stringify({ purgeJunk: false }),
  });
  const keptJunk = keepRes.data.channels?.['adult-keep-check'];
  assert(
    keepRes.status === 200 && Boolean(keptJunk) && keptJunk.tier === 'junk' && keepRes.data.stats?.purged === 0,
    'POST /api/store/curate with purgeJunk=false retains junk channel tagged tier=junk',
    `tier=${keptJunk?.tier}, purged=${keepRes.data.stats?.purged}`
  );
  assert(
    Array.isArray(keepRes.data.schedule) && keepRes.data.schedule.length > 0,
    'POST /api/store/curate returns re-linked schedule array',
    `scheduleCount=${keepRes.data.schedule?.length}`
  );

  // Per-channel Find More Backups route
  const storeForBackups = (await fetchJSON(`${BACKEND_URL}/api/store`)).data;
  storeForBackups.channels['ufc-fight-night'] = {
    canonicalName: 'UFC Fight Night',
    category: 'combat',
    favorite: false,
    manualCategory: null,
    ids: [{
      cid: '9999999999999999999999999999999999999999',
      streamUrl: null,
      protocol: 'acestream',
      originalName: 'UFC Fight Night Existing',
      qualityTags: [],
      sources: ['src-m3u'],
      isPrimary: true,
      isPinned: false,
      lastProbe: null,
    }],
  };
  await fetchJSON(`${BACKEND_URL}/api/store`, { method: 'POST', body: JSON.stringify(storeForBackups) });

  const backupRes = await fetchJSON(`${BACKEND_URL}/api/channels/ufc-fight-night/find-backups`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
  assert(
    backupRes.status === 200 &&
    backupRes.data.ok === true &&
    backupRes.data.added >= 1 &&
    backupRes.data.totalIds >= 2,
    'POST /api/channels/:key/find-backups merges matched backup streams into channel',
    `added=${backupRes.data.added}, totalIds=${backupRes.data.totalIds}`
  );
}

async function testHLSProberFixes() {
  console.log('\n── Test: HLS Prober Fixes (Audio-Only, Variants Fail, 404 Segments) ──');

  // 1. Audio-only master playlist (CODECS="mp4a.40.2" -> tracks-a1/mono.ts.m3u8)
  const { data: audioMaster } = await fetchJSON(`${BACKEND_URL}/api/probe`, {
    method: 'POST',
    body: JSON.stringify({ streamUrl: `${MOCK_SOURCE_URL}/hls-audio-only-master.m3u8` }),
  });
  assert(
    audioMaster.telemetry?.rating === 'dead' &&
    audioMaster.telemetry?.finalStatus === 'audio-only' &&
    audioMaster.telemetry?.segmentChecked === true,
    'HLS probe marks audio-only master playlist as dead (audio-only)',
    `rating=${audioMaster.telemetry?.rating}, finalStatus=${audioMaster.telemetry?.finalStatus}`
  );

  // 2. MPEG-TS audio-only PMT without CODECS in playlist
  const { data: audioTs } = await fetchJSON(`${BACKEND_URL}/api/probe`, {
    method: 'POST',
    body: JSON.stringify({ streamUrl: `${MOCK_SOURCE_URL}/hls-ts-audio-only.m3u8` }),
  });
  assert(
    audioTs.telemetry?.rating === 'dead' &&
    audioTs.telemetry?.finalStatus === 'audio-only' &&
    audioTs.telemetry?.segmentChecked === true,
    'HLS probe detects audio-only MPEG-TS PMT without CODECS as dead (audio-only)',
    `rating=${audioTs.telemetry?.rating}, finalStatus=${audioTs.telemetry?.finalStatus}`
  );

  // 3. All-variants-failing HLS master
  const { data: failVariants } = await fetchJSON(`${BACKEND_URL}/api/probe`, {
    method: 'POST',
    body: JSON.stringify({ streamUrl: `${MOCK_SOURCE_URL}/hls-all-variants-fail.m3u8` }),
  });
  assert(
    failVariants.telemetry?.rating === 'dead' &&
    /^variant-HTTP\s+404/i.test(failVariants.telemetry?.finalStatus || ''),
    'HLS probe marks all-variants-failing master as dead (variant-HTTP 404)',
    `rating=${failVariants.telemetry?.rating}, finalStatus=${failVariants.telemetry?.finalStatus}`
  );

  // 4. 404-segment HLS playlist
  const { data: seg404 } = await fetchJSON(`${BACKEND_URL}/api/probe`, {
    method: 'POST',
    body: JSON.stringify({ streamUrl: `${MOCK_SOURCE_URL}/hls-seg-404.m3u8` }),
  });
  assert(
    seg404.telemetry?.rating === 'dead' &&
    seg404.telemetry?.finalStatus === 'segment-HTTP 404' &&
    seg404.telemetry?.segmentChecked === true,
    'HLS probe marks 404-segment playlist as dead (segment-HTTP 404)',
    `rating=${seg404.telemetry?.rating}, finalStatus=${seg404.telemetry?.finalStatus}`
  );

  // 5. BUG-3: 302 redirect to cloud metadata SSRF is blocked; 302 redirect to subpath resolves variants/segments via finalUrl
  const { data: ssrfRedirect } = await fetchJSON(`${BACKEND_URL}/api/probe`, {
    method: 'POST',
    body: JSON.stringify({ streamUrl: `${MOCK_SOURCE_URL}/hls-redirect-ssrf.m3u8` }),
  });
  assert(
    ssrfRedirect.telemetry?.rating === 'dead' &&
    ssrfRedirect.telemetry?.finalStatus === 'blocked',
    'BUG-3: HLS 302 redirect to cloud metadata SSRF is blocked (dead/blocked)',
    `rating=${ssrfRedirect.telemetry?.rating}, finalStatus=${ssrfRedirect.telemetry?.finalStatus}`
  );

  const { data: relRedirect } = await fetchJSON(`${BACKEND_URL}/api/probe`, {
    method: 'POST',
    body: JSON.stringify({ streamUrl: `${MOCK_SOURCE_URL}/hls-redirect-rel.m3u8` }),
  });
  assert(
    relRedirect.telemetry?.rating === 'smooth' &&
    relRedirect.telemetry?.segmentChecked === true,
    'BUG-3: HLS 302 redirect to subpath resolves relative variant and segment against finalUrl',
    `rating=${relRedirect.telemetry?.rating}, score=${relRedirect.telemetry?.score}`
  );
}

async function testAceStreamProberAndPreflightEdgeCases() {
  console.log('\n── Test: Ace Stream Prober & Preflight Edge Cases (Engine 3.2.6) ──');

  engineState.stopCalls = [];
  engineState.openPlayerCalls = [];
  engineState.getContentIdCalls = [];

  // 1. stat_url returns {"response": null, "error": "unknown playback session id"} -> rapid fail
  const tPlayUnknown0 = Date.now();
  const playUnknown = await fetchJSON(`${BACKEND_URL}/api/engine/play`, {
    method: 'POST',
    body: JSON.stringify({ cid: ID_STAT_UNKNOWN_SESSION, streamKind: 'content_id' }),
  });
  const playUnknownMs = Date.now() - tPlayUnknown0;
  assert(
    playUnknown.status === 200 &&
    playUnknown.data.ok === false &&
    playUnknown.data.dead === true &&
    playUnknownMs < 3500 &&
    !engineState.openPlayerCalls.some(c => c.cid === ID_STAT_UNKNOWN_SESSION),
    'POST /api/engine/play fails rapidly on stat_url unknown playback session id error',
    `ms=${playUnknownMs}, dead=${playUnknown.data.dead}, reason=${playUnknown.data.reason}`
  );

  const tProbeUnknown0 = Date.now();
  const probeUnknown = await fetchJSON(`${BACKEND_URL}/api/probe`, {
    method: 'POST',
    body: JSON.stringify({ cid: ID_STAT_UNKNOWN_SESSION, engineUrl: MOCK_ENGINE_URL, durationSec: 10 }),
  });
  const probeUnknownMs = Date.now() - tProbeUnknown0;
  assert(
    probeUnknown.status === 200 &&
    probeUnknown.data.telemetry?.rating === 'dead' &&
    probeUnknownMs < 3500,
    'POST /api/probe breaks rapidly on stat_url unknown playback session id error',
    `ms=${probeUnknownMs}, rating=${probeUnknown.data.telemetry?.rating}, finalStatus=${probeUnknown.data.telemetry?.finalStatus}`
  );

  // 2. getstream?format=json returns {"response": null, "error": "failed to load content"} -> rapid dead without fallbackByteProbe
  const tJsonErr0 = Date.now();
  const probeJsonErr = await fetchJSON(`${BACKEND_URL}/api/probe`, {
    method: 'POST',
    body: JSON.stringify({ cid: ID_GETSTREAM_JSON_ERR, engineUrl: MOCK_ENGINE_URL, durationSec: 10 }),
  });
  const jsonErrMs = Date.now() - tJsonErr0;
  assert(
    probeJsonErr.status === 200 &&
    probeJsonErr.data.telemetry?.rating === 'dead' &&
    probeJsonErr.data.telemetry?.finalStatus === 'unresolvable' &&
    jsonErrMs < 3500,
    'POST /api/probe returns dead (unresolvable) rapidly on Engine JSON error without 10s fallbackByteProbe',
    `ms=${jsonErrMs}, finalStatus=${probeJsonErr.data.telemetry?.finalStatus}`
  );

  // 3. Slow swarm infohash (peers at tick 4, dl bytes at tick 5):
  //    passes pre-flight, resolves get_content_id BEFORE method=stop, stops BEFORE open_in_player, returns resolvedAs
  const slowPlay = await fetchJSON(`${BACKEND_URL}/api/engine/play`, {
    method: 'POST',
    body: JSON.stringify({ cid: ID_SLOW_SWARM_IH, streamKind: 'content_id' }),
  });
  const slowGetCidCall = engineState.getContentIdCalls.find(c => c.infohash === ID_SLOW_SWARM_IH);
  const slowOpenCall = engineState.openPlayerCalls.find(c => c.cid === RESOLVED_CID_SLOW_SWARM);
  assert(
    slowPlay.status === 200 &&
    slowPlay.data.ok === true &&
    slowPlay.data.resolvedAs === 'infohash' &&
    slowPlay.data.openParam === 'content_id' &&
    slowPlay.data.openId === RESOLVED_CID_SLOW_SWARM,
    'POST /api/engine/play passes pre-flight for slow swarm (peers@4, dl@5) and returns resolvedAs=infohash',
    `ok=${slowPlay.data.ok}, resolvedAs=${slowPlay.data.resolvedAs}, openId=${slowPlay.data.openId}`
  );
  assert(
    Boolean(slowGetCidCall && slowGetCidCall.stoppedBeforeGetContentId === false),
    'POST /api/engine/play resolves get_content_id BEFORE command_url?method=stop',
    `stoppedBeforeGetContentId=${slowGetCidCall?.stoppedBeforeGetContentId}`
  );
  assert(
    Boolean(slowOpenCall && slowOpenCall.stoppedBeforeOpen === true && slowOpenCall.openParam === 'content_id'),
    'POST /api/engine/play still sends method=stop BEFORE open_in_player',
    `stoppedBeforeOpen=${slowOpenCall?.stoppedBeforeOpen}, openParam=${slowOpenCall?.openParam}`
  );

  const slowProbe = await fetchJSON(`${BACKEND_URL}/api/probe`, {
    method: 'POST',
    body: JSON.stringify({ cid: ID_SLOW_SWARM_IH, streamKind: 'content_id', engineUrl: MOCK_ENGINE_URL, durationSec: 8 }),
  });
  assert(
    slowProbe.status === 200 &&
    slowProbe.data.telemetry?.resolvedAs === 'infohash' &&
    slowProbe.data.telemetry?.rating !== 'dead',
    'POST /api/probe returns resolvedAs=infohash and non-dead rating for slow swarm',
    `resolvedAs=${slowProbe.data.telemetry?.resolvedAs}, rating=${slowProbe.data.telemetry?.rating}, score=${slowProbe.data.telemetry?.score}`
  );

  // 4. BUG-1: 1-peer prebuf across ticks 2..4 -> dl at tick 5 passes pre-flight instead of aborting at tick 4
  const bug1Play = await fetchJSON(`${BACKEND_URL}/api/engine/play`, {
    method: 'POST',
    body: JSON.stringify({ cid: ID_BUG1_PEERS_WAIT, streamKind: 'content_id' }),
  });
  assert(
    bug1Play.status === 200 && bug1Play.data.ok === true,
    'BUG-1: POST /api/engine/play tolerates peers=1 prebuf at ticks 2..4 and passes at tick 5 dl',
    `ok=${bug1Play.data.ok}, error=${bug1Play.data.error}`
  );
}

async function testStoreSanitizationOnLoadAndCurate() {
  console.log('\n── Test: Store Sanitization on Load & Curate ──');

  // 1. POST /api/store/curate strips empty StreamID shells while preserving ids: [] channels
  const store = (await fetchJSON(`${BACKEND_URL}/api/store`)).data;
  store.channels['broken-shell-test'] = {
    canonicalName: 'beIN SPORTS',
    category: 'bein',
    favorite: false,
    manualCategory: null,
    ids: [
      { cid: '', originalName: 'Empty Shell', qualityTags: [], sources: ['s1'], isPrimary: true, isPinned: false, lastProbe: null },
      { cid: '', streamUrl: `${MOCK_SOURCE_URL}/hls-playlist.m3u8`, protocol: 'hls', originalName: 'Valid HLS', qualityTags: ['720P'], sources: ['s1'], isPrimary: false, isPinned: false, lastProbe: null },
    ],
  };
  store.channels['empty-ids-preserve'] = {
    canonicalName: 'Empty IDs Channel',
    category: 'sports',
    favorite: true,
    manualCategory: null,
    ids: [],
  };
  await fetchJSON(`${BACKEND_URL}/api/store`, { method: 'POST', body: JSON.stringify(store) });

  const curateRes = await fetchJSON(`${BACKEND_URL}/api/store/curate`, {
    method: 'POST',
    body: JSON.stringify({ purgeJunk: false }),
  });
  const sanitizedIds = curateRes.data.channels?.['broken-shell-test']?.ids || [];
  assert(
    curateRes.status === 200 &&
    sanitizedIds.length === 1 &&
    sanitizedIds[0].streamUrl === `${MOCK_SOURCE_URL}/hls-playlist.m3u8` &&
    sanitizedIds[0].isPrimary === true,
    'POST /api/store/curate strips empty StreamID shells and promotes valid stream',
    `count=${sanitizedIds.length}, primaryUrl=${sanitizedIds[0]?.streamUrl}`
  );
  assert(
    Boolean(curateRes.data.channels?.['empty-ids-preserve']) &&
    Array.isArray(curateRes.data.channels['empty-ids-preserve'].ids) &&
    curateRes.data.channels['empty-ids-preserve'].ids.length === 0,
    'POST /api/store/curate preserves channels with empty ids: []',
    `exists=${Boolean(curateRes.data.channels?.['empty-ids-preserve'])}`
  );

  // 2. loadStore on backend startup sanitizes empty StreamID shells from disk
  const sanitizeTempDir = join(PROJECT_ROOT, 'data', '.e2e-sanitize-temp');
  const sanitizeStorePath = join(sanitizeTempDir, 'store.json');
  let sanitizeProc = null;
  try {
    if (existsSync(sanitizeTempDir)) rmSync(sanitizeTempDir, { recursive: true, force: true });
    mkdirSync(sanitizeTempDir, { recursive: true });
    writeFileSync(sanitizeStorePath, JSON.stringify({
      storeVersion: 4,
      settings: { engineHost: '127.0.0.1', enginePort: MOCK_ENGINE_PORT, probeDurationSec: 10, autoPromote: true },
      sources: [],
      channels: {
        'disk-shell': {
          canonicalName: 'Golf Channel',
          category: 'sports',
          favorite: false,
          manualCategory: null,
          ids: [
            { cid: '', originalName: 'Broken Disk Shell', qualityTags: [], sources: ['s1'], isPrimary: true, isPinned: false, lastProbe: null },
            { cid: ID_SMOOTH, protocol: 'acestream', originalName: 'Valid Disk Ace', qualityTags: ['HD'], sources: ['s1'], isPrimary: false, isPinned: false, lastProbe: null },
          ],
        },
        'disk-empty-ids': {
          canonicalName: 'Empty Disk Channel',
          category: 'sports',
          favorite: false,
          manualCategory: null,
          ids: [],
        },
      },
      schedule: [],
    }, null, 2), 'utf-8');

    sanitizeProc = await spawnBackendProcess(MIGRATE_BACKEND_PORT + 1, sanitizeTempDir);
    const { status: loadStatus, data: loaded } = await fetchJSON(`http://127.0.0.1:${MIGRATE_BACKEND_PORT + 1}/api/store`);
    const diskIds = loaded.channels?.['disk-shell']?.ids || [];
    assert(
      loadStatus === 200 &&
      diskIds.length === 1 &&
      diskIds[0].cid === ID_SMOOTH &&
      diskIds[0].isPrimary === true &&
      Boolean(loaded.channels?.['disk-empty-ids']),
      'loadStore sanitizes empty StreamID shells on disk load while preserving ids: [] channels',
      `count=${diskIds.length}, primaryCid=${diskIds[0]?.cid?.slice(0, 8)}`
    );
  } finally {
    await stopProcess(sanitizeProc);
    if (existsSync(sanitizeTempDir)) {
      try { rmSync(sanitizeTempDir, { recursive: true, force: true }); } catch { }
    }
  }
}

// ══════════════════════════════════════════════════════════════
//  MAIN
// ══════════════════════════════════════════════════════════════

async function testAuditHardeningAndLocalRoutes() {
  console.log('\n── Test: Audit Hardening (CSRF Coverage, lastScheduleSyncAt Persistence, Local Sources API) ──');

  // 1. CSRF Content-Type guard covers previously unguarded & mixed-case mutating POST endpoints
  for (const [path, body] of [
    ['/api/sources/sync-local', '{}'],
    ['/api/engine/settings', JSON.stringify({ liveBufferSec: 25 })],
    ['/api/channels/nonexistent/find-backups', '{}'],
    ['/api/Store', '{}'],
    ['/API/sources/sync-local', '{}'],
  ]) {
    const csrfRes = await nodeFetch(`${BACKEND_URL}${path}`, {
      method: 'POST',
      headers: {
        Origin: 'http://127.0.0.1:5173',
        'Content-Type': 'text/plain',
      },
      body,
    });
    assert(
      csrfRes.status === 415,
      `CSRF guard rejects text/plain POST ${path} with HTTP 415`,
      `status=${csrfRes.status}`
    );
  }

  // 1b. IPv6 loopback origin http://[::1]:5173 is permitted by CORS/Origin guard
  const ipv6Cors = await nodeFetch(`${BACKEND_URL}/api/presets`, {
    headers: { Origin: 'http://[::1]:5173' },
  });
  assert(
    ipv6Cors.status === 200 && ipv6Cors.headers.get('access-control-allow-origin') === 'http://[::1]:5173',
    'CORS/Origin guard allows IPv6 loopback origin http://[::1]:5173',
    `status=${ipv6Cors.status}, acao=${ipv6Cors.headers.get('access-control-allow-origin')}`
  );

  // 2. POST /api/store preserves lastScheduleSyncAt and rejects invalid type
  const curStore = (await fetchJSON(`${BACKEND_URL}/api/store`)).data;
  const isoStamp = '2026-12-07T12:00:00.000Z';
  const saveOk = await fetchJSON(`${BACKEND_URL}/api/store`, {
    method: 'POST',
    body: JSON.stringify({ ...curStore, lastScheduleSyncAt: isoStamp }),
  });
  assert(saveOk.status === 200 && saveOk.data.ok === true, 'POST /api/store accepts valid lastScheduleSyncAt', `status=${saveOk.status}`);

  const reloaded = (await fetchJSON(`${BACKEND_URL}/api/store`)).data;
  assert(
    reloaded.lastScheduleSyncAt === isoStamp,
    'POST /api/store persists lastScheduleSyncAt instead of stripping it',
    `got=${reloaded.lastScheduleSyncAt}`
  );

  const saveBadStamp = await fetchJSON(`${BACKEND_URL}/api/store`, {
    method: 'POST',
    body: JSON.stringify({ ...curStore, lastScheduleSyncAt: 12345 }),
  });
  assert(
    saveBadStamp.status === 400,
    'POST /api/store rejects non-string lastScheduleSyncAt with HTTP 400',
    `status=${saveBadStamp.status}`
  );

  // 2b. POST /api/store rejects reserved prototype keys in channels / hiddenChannels and invalid settings constraints
  const protoChanRes = await fetchJSON(`${BACKEND_URL}/api/store`, {
    method: 'POST',
    body: JSON.stringify({ ...curStore, channels: undefined }).replace(
      '"schedule"',
      '"channels":{"__proto__":{"canonicalName":"Evil","ids":[]}},"schedule"'
    ),
  });
  assert(
    protoChanRes.status === 400 && /reserved prototype key/i.test(protoChanRes.data?.error || ''),
    'POST /api/store rejects __proto__ key in channels with HTTP 400',
    `status=${protoChanRes.status}, error=${protoChanRes.data?.error}`
  );

  const ctorHiddenRes = await fetchJSON(`${BACKEND_URL}/api/store`, {
    method: 'POST',
    body: JSON.stringify({ ...curStore, hiddenChannels: { constructor: 'Evil' } }),
  });
  assert(
    ctorHiddenRes.status === 400 && /reserved prototype key/i.test(ctorHiddenRes.data?.error || ''),
    'POST /api/store rejects constructor key in hiddenChannels with HTTP 400',
    `status=${ctorHiddenRes.status}, error=${ctorHiddenRes.data?.error}`
  );

  const badSettingsRes = await fetchJSON(`${BACKEND_URL}/api/store`, {
    method: 'POST',
    body: JSON.stringify({
      ...curStore,
      settings: { ...curStore.settings, autoSyncIntervalHours: null },
    }),
  });
  assert(
    badSettingsRes.status === 400,
    'POST /api/store rejects null autoSyncIntervalHours with HTTP 400',
    `status=${badSettingsRes.status}, error=${badSettingsRes.data?.error}`
  );

  const protoRootRes = await fetchJSON(`${BACKEND_URL}/api/store`, {
    method: 'POST',
    body: JSON.stringify(curStore).replace('{', '{"__proto__":{"polluted":1},'),
  });
  assert(
    protoRootRes.status === 400 && /reserved prototype key/i.test(protoRootRes.data?.error || ''),
    'POST /api/store rejects top-level __proto__ key with HTTP 400',
    `status=${protoRootRes.status}, error=${protoRootRes.data?.error}`
  );

  const badChannelEntryRes = await fetchJSON(`${BACKEND_URL}/api/store`, {
    method: 'POST',
    body: JSON.stringify({ ...curStore, channels: { bad: 123 } }),
  });
  assert(
    badChannelEntryRes.status === 400 && /Invalid channels entry/i.test(badChannelEntryRes.data?.error || ''),
    'POST /api/store rejects non-object channel entry with HTTP 400',
    `status=${badChannelEntryRes.status}, error=${badChannelEntryRes.data?.error}`
  );

  // 3. GET /api/sources/local & POST /api/sources/sync-local against isolated mock local config
  const localCfgPath = join(tempDataDir, 'sources.local.json');
  const localCid = '9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b';
  const concurrentM3uCid = '8f7e6d5c4b3a29180716253445566778899aabb0';
  const localMockServer = createServer((req, res) => {
    if (req.url === '/ssrf-redirect') {
      res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
      res.end();
      return;
    }
    if (req.url === '/concurrent.m3u') {
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'audio/mpegurl' });
        res.end(`#EXTM3U\n#EXTINF:-1 group-title="Sports",beIN SPORTS 3 HD\nacestream://${concurrentM3uCid}\n`);
      }, 150);
      return;
    }
    setTimeout(() => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<div class="ch-title">Sky Sports F1 4K HDR</div><a href="acestream://${localCid}">OPEN</a>`);
    }, 80);
  });

  await new Promise(resolve => localMockServer.listen(0, '127.0.0.1', resolve));
  const localMockPort = localMockServer.address().port;
  try {
    writeFileSync(
      localCfgPath,
      JSON.stringify({
        sources: [
          {
            id: 'e2e-f1',
            name: 'E2E Local F1',
            url: `http://127.0.0.1:${localMockPort}/f1.html`,
            enabled: true,
            type: 'html',
            extract: {
              labelSelector: 'div.ch-title',
              idPattern: 'acestream://([a-fA-F0-9]{40})',
            },
          },
          {
            id: 'e2e-redirect-ssrf',
            name: 'Redirect SSRF',
            url: `http://127.0.0.1:${localMockPort}/ssrf-redirect`,
            enabled: true,
            type: 'html',
          },
        ],
      }),
      'utf-8'
    );

    const statusBefore = await fetchJSON(`${BACKEND_URL}/api/sources/local`);
    assert(
      statusBefore.status === 200 && statusBefore.data.exists === true && statusBefore.data.enabledCount === 2,
      'GET /api/sources/local reports isolated local sources cleanly',
      `count=${statusBefore.data.count}, enabled=${statusBefore.data.enabledCount}`
    );

    const syncLocal = await fetchJSON(`${BACKEND_URL}/api/sources/sync-local`, { method: 'POST', body: '{}' });
    assert(
      syncLocal.status === 200 && syncLocal.data.extractedCount === 1,
      'POST /api/sources/sync-local extracts valid local source and isolates SSRF redirect error',
      `extracted=${syncLocal.data.extractedCount}`
    );
    const redirectRes = (syncLocal.data.results || []).find(r => r.sourceId === 'local-e2e-redirect-ssrf');
    assert(
      redirectRes && redirectRes.status === 'error' && /blocked/i.test(redirectRes.error || ''),
      'POST /api/sources/sync-local blocks 302 redirect to cloud metadata SSRF',
      `status=${redirectRes?.status}, error=${redirectRes?.error}`
    );

    const statusAfter = await fetchJSON(`${BACKEND_URL}/api/sources/local`);
    assert(
      Boolean(statusAfter.data.lastSyncAt),
      'GET /api/sources/local records lastSyncAt after successful local sync',
      `lastSyncAt=${statusAfter.data.lastSyncAt}`
    );

    // 4. Aggregator 302 metadata redirect SSRF blocked end-to-end & concurrent sync serialization
    const storeForSync = (await fetchJSON(`${BACKEND_URL}/api/store`)).data;
    storeForSync.sources = [
      {
        id: 'src-agg-ssrf',
        name: 'Aggregator Redirect SSRF',
        type: 'm3u',
        url: `http://127.0.0.1:${localMockPort}/ssrf-redirect`,
        enabled: true,
        lastSyncStatus: null,
        lastSyncAt: null,
        extractedCount: 0,
      },
      {
        id: 'src-concurrent-m3u',
        name: 'Concurrent Mock M3U',
        type: 'm3u',
        url: `http://127.0.0.1:${localMockPort}/concurrent.m3u`,
        enabled: true,
        lastSyncStatus: null,
        lastSyncAt: null,
        extractedCount: 0,
      },
    ];
    await fetchJSON(`${BACKEND_URL}/api/store`, { method: 'POST', body: JSON.stringify(storeForSync) });

    const ssrfSyncOne = await fetchJSON(`${BACKEND_URL}/api/sources/sync/src-agg-ssrf`, { method: 'POST' });
    assert(
      ssrfSyncOne.status === 200 &&
      ssrfSyncOne.data.result?.status === 'error' &&
      /blocked/i.test(ssrfSyncOne.data.result?.error || ''),
      'POST /api/sources/sync/:id blocks 302 redirect to cloud metadata SSRF in aggregator',
      `status=${ssrfSyncOne.data.result?.status}, error=${ssrfSyncOne.data.result?.error}`
    );

    // Fire simultaneous sync-all + sync-local + sync/:id to verify serialized execution with no lost updates
    const [cAll, cLocal, cOne] = await Promise.all([
      fetchJSON(`${BACKEND_URL}/api/sources/sync-all`, { method: 'POST' }),
      fetchJSON(`${BACKEND_URL}/api/sources/sync-local`, { method: 'POST', body: '{}' }),
      fetchJSON(`${BACKEND_URL}/api/sources/sync/src-concurrent-m3u`, { method: 'POST' }),
    ]);
    assert(
      cAll.status === 200 && cLocal.status === 200 && cOne.status === 200,
      'Simultaneous sync-all + sync-local + sync/:id all succeed cleanly without races',
      `all=${cAll.status}, local=${cLocal.status}, one=${cOne.status}`
    );
    const afterConcurrent = (await fetchJSON(`${BACKEND_URL}/api/store`)).data;
    const allCidsAfter = new Set(
      Object.values(afterConcurrent.channels || {}).flatMap(ch => (ch.ids || []).map(i => i.cid))
    );
    assert(
      allCidsAfter.has(localCid) && allCidsAfter.has(concurrentM3uCid),
      'Serialized concurrent syncs preserved both local-config and store M3U channels',
      `hasLocal=${allCidsAfter.has(localCid)}, hasM3u=${allCidsAfter.has(concurrentM3uCid)}`
    );
  } finally {
    localMockServer.close();
  }
}

async function testHlsProxyEndpoint() {
  console.log('\n── HLS CORS Proxy Endpoint (/api/hls-proxy) ──');

  // 1. Proxies non-CORS HLS playlist with CORS allow-origin for localhost & defensive headers
  const playlistRes = await nodeFetch(
    `${BACKEND_URL}/api/hls-proxy?url=${encodeURIComponent(`${MOCK_SOURCE_URL}/hls-playlist.m3u8`)}`,
    { headers: { Origin: 'http://localhost:5173' } }
  );
  const playlistText = await playlistRes.text();
  assert(
    playlistRes.status === 200 &&
      playlistText.includes('#EXTM3U') &&
      playlistRes.headers.get('access-control-allow-origin') === 'http://localhost:5173' &&
      playlistRes.headers.get('x-acedeck-final-url') === `${MOCK_SOURCE_URL}/hls-playlist.m3u8` &&
      playlistRes.headers.get('x-content-type-options') === 'nosniff',
    'GET /api/hls-proxy serves upstream HLS playlist with localhost CORS & X-AceDeck-Final-Url',
    `status=${playlistRes.status}, final=${playlistRes.headers.get('x-acedeck-final-url')}`
  );

  // 2. Follows safe relative redirect and returns final redirected URL in X-AceDeck-Final-Url
  const redirRes = await nodeFetch(
    `${BACKEND_URL}/api/hls-proxy?url=${encodeURIComponent(`${MOCK_SOURCE_URL}/hls-redirect-rel.m3u8`)}`
  );
  const redirText = await redirRes.text();
  assert(
    redirRes.status === 200 &&
      redirText.includes('variant/media.m3u8') &&
      redirRes.headers.get('x-acedeck-final-url') === `${MOCK_SOURCE_URL}/nested/sub/master.m3u8`,
    'GET /api/hls-proxy follows safe redirect and exposes resolved X-AceDeck-Final-Url',
    `status=${redirRes.status}, final=${redirRes.headers.get('x-acedeck-final-url')}`
  );

  // 3. Streams binary MPEG-TS segment intact
  const segRes = await nodeFetch(
    `${BACKEND_URL}/api/hls-proxy?url=${encodeURIComponent(`${MOCK_SOURCE_URL}/hls-seg1.ts`)}`
  );
  const segBuf = Buffer.from(await segRes.arrayBuffer());
  assert(
    segRes.status === 200 &&
      segRes.headers.get('content-type') === 'video/mp2t' &&
      segBuf.length === 128 * 1024 &&
      segBuf[0] === 0x47,
    'GET /api/hls-proxy streams binary MPEG-TS segment intact',
    `status=${segRes.status}, ct=${segRes.headers.get('content-type')}, bytes=${segBuf.length}`
  );

  // 4. Passes through upstream 403 status cleanly (/hls-seg-403.ts returns 403; /hls-blocked.m3u8 returns 200 playlist)
  const blockedRes = await nodeFetch(
    `${BACKEND_URL}/api/hls-proxy?url=${encodeURIComponent(`${MOCK_SOURCE_URL}/hls-seg-403.ts`)}`
  );
  const blockedText = await blockedRes.text();
  assert(
    blockedRes.status === 403 && blockedText === 'Upstream HTTP 403',
    'GET /api/hls-proxy passes through upstream HTTP 403 status',
    `status=${blockedRes.status}, body=${blockedText}`
  );

  // 5. Blocks SSRF redirect (302 -> cloud metadata) and self-proxy loopback targets (including 127.0.0.2 & IPv4-mapped IPv6)
  const ssrfRedirRes = await nodeFetch(
    `${BACKEND_URL}/api/hls-proxy?url=${encodeURIComponent(`${MOCK_SOURCE_URL}/hls-redirect-ssrf.m3u8`)}`
  );
  assert(
    ssrfRedirRes.status === 400,
    'GET /api/hls-proxy blocks SSRF redirect to cloud metadata with HTTP 400',
    `status=${ssrfRedirRes.status}`
  );

  const selfProxyRes = await nodeFetch(
    `${BACKEND_URL}/api/hls-proxy?url=${encodeURIComponent(`${BACKEND_URL}/api/store`)}`
  );
  const mappedSelfUrl = `http://[::ffff:127.0.0.1]:${BACKEND_PORT}/api/store`;
  const mappedSelfRes = await nodeFetch(
    `${BACKEND_URL}/api/hls-proxy?url=${encodeURIComponent(mappedSelfUrl)}`
  );
  assert(
    selfProxyRes.status === 400 && mappedSelfRes.status === 400,
    'GET /api/hls-proxy blocks self-proxy to AceDeck own port (127.0.0.1 & IPv4-mapped IPv6) with HTTP 400',
    `self=${selfProxyRes.status}, mapped=${mappedSelfRes.status}`
  );

  const engineApiProxyRes = await nodeFetch(
    `${BACKEND_URL}/api/hls-proxy?url=${encodeURIComponent(`${MOCK_SOURCE_URL}/server/api?method=get_version`)}`
  );
  const enginePortProxyRes = await nodeFetch(
    `${BACKEND_URL}/api/hls-proxy?url=${encodeURIComponent(`http://127.0.0.1:${MOCK_ENGINE_PORT}/live.m3u8`)}`
  );
  assert(
    engineApiProxyRes.status === 400 && enginePortProxyRes.status === 400,
    'GET /api/hls-proxy blocks Ace Stream Engine control paths and configured engine host:port with HTTP 400',
    `apiPath=${engineApiProxyRes.status}, enginePort=${enginePortProxyRes.status}`
  );
}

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
    await testEnginePlay();
    await testSyncSingleAndCurate();
    await testConcurrencyAndMultiKeyword();
    await testContentTypeCsrfAndStaticServing();
    await testHiddenChannelsBlocklist();
    await testScheduleSync();
    await testDiscoverEdgeCases();
    await testCurateKeepJunkAndRelink();
    await testHLSProberFixes();
    await testAceStreamProberAndPreflightEdgeCases();
    await testStoreSanitizationOnLoadAndCurate();
    await testAuditHardeningAndLocalRoutes();
    await testHlsProxyEndpoint();
    await testDiskMigrationAndCorruptRecovery();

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
      try { process.kill(backendProcess.pid); } catch { }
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
      try { rmSync(tempDataDir, { recursive: true, force: true }); } catch { }
      console.log('  Cleaned temp data dir');
    }

    console.log('  Done.\n');
  }
}

main();
