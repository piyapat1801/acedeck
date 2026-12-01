// ── Standalone Mock External Services for UI E2E ──
// Just starts mock source + mock engine servers and keeps running.

import { createServer } from 'node:http';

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
const MOCK_ENGINE_URL = `http://127.0.0.1:${MOCK_ENGINE_PORT}`;

const engineState = { sessions: {} };

// ── Mock Source ──
const sourceServer = createServer((req, res) => {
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
  } else { res.writeHead(404); res.end('Not found'); }
});

// ── Mock Engine ──
const engineServer = createServer((req, res) => {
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
    if (params.get('format') === 'json') {
      const sid = `s-${cid}-${Date.now()}`;
      engineState.sessions[sid] = { cid, pollCount: 0 };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ stat_url: `${MOCK_ENGINE_URL}/stat/${sid}`, command_url: `${MOCK_ENGINE_URL}/cmd/${sid}` }));
      return;
    }
    res.writeHead(200); res.end(); return;
  }
  if (path.startsWith('/stat/')) {
    const sid = path.replace('/stat/', '');
    const session = engineState.sessions[sid];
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
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ result: 'ok' }));
    return;
  }
  res.writeHead(404); res.end();
});

sourceServer.listen(MOCK_SOURCE_PORT, '127.0.0.1', () => {
  console.log(`[mock-source] Ready on http://127.0.0.1:${MOCK_SOURCE_PORT}`);
});
engineServer.listen(MOCK_ENGINE_PORT, '127.0.0.1', () => {
  console.log(`[mock-engine] Ready on http://127.0.0.1:${MOCK_ENGINE_PORT}`);
});
