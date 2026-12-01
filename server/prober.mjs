// ── AceDeck Prober — Real Ace Stream Engine Telemetry + HLS Prober ──

import { fetch, abortSignalTimeout } from './fetch-polyfill.mjs';

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/**
 * Probe a single Ace Stream Content ID against the local engine.
 * Returns real telemetry: startup time, speed, peers, rebuffer count, deterministic score.
 * ALWAYS tears down the session in a finally block.
 */
export async function probeStream(cid, engineUrl = 'http://127.0.0.1:6878', durationSec = 10, streamKind = 'content_id') {
  let commandUrl = null;
  const t0 = Date.now();

  try {
    // 1. Start session with format=json.
    // Try preferred param first (infohash vs id), then auto-fallback to the other
    // if the engine responds with "failed to load content" / no stat_url.
    const primaryParam = streamKind === 'infohash' ? 'infohash' : 'id';
    const secondaryParam = primaryParam === 'infohash' ? 'id' : 'infohash';

    let statUrl = null;
    let activeParam = primaryParam;

    for (const param of [primaryParam, secondaryParam]) {
      const startRes = await fetch(
        `${engineUrl}/ace/getstream?${param}=${cid}&format=json`,
        { signal: abortSignalTimeout(5000) }
      );
      if (!startRes.ok) {
        if (param === secondaryParam) return await fallbackByteProbe(cid, engineUrl, durationSec, primaryParam);
        continue;
      }

      let startData;
      try {
        startData = await startRes.json();
      } catch {
        if (param === secondaryParam) return await fallbackByteProbe(cid, engineUrl, durationSec, primaryParam);
        continue;
      }

      const foundStat = startData.stat_url ?? startData.response?.stat_url ?? null;
      const foundCmd = startData.command_url ?? startData.response?.command_url ?? null;

      if (foundStat) {
        statUrl = foundStat;
        commandUrl = foundCmd;
        activeParam = param;
        break;
      }
    }

    if (!statUrl) {
      return await fallbackByteProbe(cid, engineUrl, durationSec, activeParam);
    }

    // 2. Poll stat_url every 1000ms
    const samples = [];
    let startupMs = null;
    let consecutiveDl = 0;

    for (let tick = 0; tick < durationSec; tick++) {
      try {
        const statRes = await fetch(statUrl, { signal: abortSignalTimeout(3000) });
        const stat = await statRes.json();
        samples.push(stat);

        const status = stat.status ?? stat.response?.status ?? '';
        const speedDown = stat.speed_down ?? stat.response?.speed_down ?? 0;

        if (status === 'dl') {
          if (startupMs === null) startupMs = Date.now() - t0;
          consecutiveDl++;
          if (consecutiveDl >= 3 && speedDown > 150) break;
        } else {
          consecutiveDl = 0;
        }
      } catch {
        samples.push({ status: 'poll_error', speed_down: 0, peers: 0 });
      }

      await delay(1000);
    }

    return calculateScore(samples, startupMs, Date.now() - t0);

  } catch (err) {
    return {
      score: 0,
      rating: 'dead',
      startupMs: null,
      avgSpeedKbps: 0,
      peakSpeedKbps: 0,
      peers: 0,
      rebufferCount: 0,
      finalStatus: err?.name === 'TimeoutError' ? 'timeout' : 'error',
      testedAt: new Date().toISOString(),
    };
  } finally {
    // 3. MANDATORY teardown — ALWAYS stop the P2P session
    if (commandUrl) {
      try {
        await fetch(`${commandUrl}?method=stop`, { signal: abortSignalTimeout(3000) });
      } catch {
        // Best-effort — swallow errors
      }
    }
  }
}

/**
 * Probe an HLS/HTTP stream URL.
 * Fetches the playlist, checks for valid #EXTM3U content, and measures TTFB.
 * Returns the same TelemetryResult shape as probeStream().
 */
export async function probeHLSUrl(streamUrl) {
  const t0 = Date.now();

  try {
    const res = await fetch(streamUrl, {
      signal: abortSignalTimeout(8000),
      headers: { 'User-Agent': BROWSER_UA },
    });

    const ttfb = Date.now() - t0;

    if (!res.ok) {
      return makeDeadResult(`HTTP ${res.status}`);
    }

    const text = await res.text();
    const isValidM3U = text.includes('#EXTM3U') || text.includes('#EXT-X-');

    if (!isValidM3U) {
      // Could be a direct TS stream — still count as reachable but score lower
      let score = 25;
      if (ttfb <= 500) score += 10;
      return {
        score,
        rating: 'dead',
        startupMs: ttfb,
        avgSpeedKbps: 0,
        peakSpeedKbps: 0,
        peers: -1,
        rebufferCount: 0,
        finalStatus: 'not-m3u8',
        testedAt: new Date().toISOString(),
      };
    }

    // Score based on TTFB latency
    let score = 30; // reachable + valid M3U
    if (ttfb <= 300) score += 40;
    else if (ttfb <= 800) score += 30;
    else if (ttfb <= 1500) score += 20;
    else if (ttfb <= 3000) score += 10;
    score += 15; // baseline for no measurable rebuffers

    const rating = score >= 70 ? 'smooth' : score >= 30 ? 'unstable' : 'dead';

    return {
      score,
      rating,
      startupMs: ttfb,
      avgSpeedKbps: 0,
      peakSpeedKbps: 0,
      peers: -1,
      rebufferCount: 0,
      finalStatus: 'dl',
      testedAt: new Date().toISOString(),
    };

  } catch (err) {
    return makeDeadResult(err?.name === 'AbortError' ? 'timeout' : 'error');
  }
}

/**
 * Fallback: stream raw bytes, measure TTFB and throughput, abort after 512KB or timeout.
 */
async function fallbackByteProbe(cid, engineUrl, durationSec, param = 'id') {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), durationSec * 1000);
  const t0 = Date.now();
  let bytesReceived = 0;
  let startupMs = null;
  const MAX_BYTES = 512 * 1024;

  try {
    const res = await fetch(`${engineUrl}/ace/getstream?${param}=${cid}`, {
      signal: controller.signal,
    });

    if (!res.ok || !res.body) {
      return makeDeadResult('error');
    }

    for await (const chunk of res.body) {
      if (startupMs === null) startupMs = Date.now() - t0;
      bytesReceived += chunk.length;

      if (bytesReceived >= MAX_BYTES) {
        controller.abort();
        break;
      }
    }

    const elapsed = (Date.now() - t0) / 1000;
    const avgSpeedKbps = elapsed > 0 ? Math.floor((bytesReceived / 1024) / elapsed) : 0;

    let score = 0;
    if (bytesReceived > 0) score += 30;
    if (avgSpeedKbps >= 500) score += 25;
    else if (avgSpeedKbps >= 300) score += 18;
    else if (avgSpeedKbps >= 100) score += 10;
    if (startupMs !== null && startupMs <= 3000) score += 15;
    else if (startupMs !== null && startupMs <= 6000) score += 10;
    else if (startupMs !== null) score += 5;
    if (bytesReceived >= MAX_BYTES) score += 15;

    const rating = score >= 70 ? 'smooth' : score >= 30 ? 'unstable' : 'dead';

    return {
      score,
      rating,
      startupMs,
      avgSpeedKbps,
      peakSpeedKbps: avgSpeedKbps,
      peers: -1,
      rebufferCount: 0,
      finalStatus: bytesReceived > 0 ? 'dl' : 'error',
      testedAt: new Date().toISOString(),
    };

  } catch (err) {
    if (bytesReceived > 0) {
      const elapsed = (Date.now() - t0) / 1000;
      const avgSpeedKbps = elapsed > 0 ? Math.floor((bytesReceived / 1024) / elapsed) : 0;
      return {
        score: avgSpeedKbps >= 300 ? 55 : avgSpeedKbps >= 100 ? 35 : 15,
        rating: avgSpeedKbps >= 300 ? 'unstable' : avgSpeedKbps >= 100 ? 'unstable' : 'dead',
        startupMs,
        avgSpeedKbps,
        peakSpeedKbps: avgSpeedKbps,
        peers: -1,
        rebufferCount: 0,
        finalStatus: 'aborted',
        testedAt: new Date().toISOString(),
      };
    }
    return makeDeadResult(err?.name === 'AbortError' ? 'timeout' : 'error');
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Deterministic scoring from stat samples. No randomness.
 */
function calculateScore(samples, startupMs, totalMs) {
  if (!samples.length) return makeDeadResult('timeout');

  const statuses = samples.map(s => s.status ?? s.response?.status ?? '');
  const speeds = samples.map(s => s.speed_down ?? s.response?.speed_down ?? 0);
  const peerCounts = samples.map(s => s.peers ?? s.response?.peers ?? 0);

  const finalStatus = statuses[statuses.length - 1] || 'unknown';
  const reachedDl = statuses.includes('dl');
  const avgSpeed = speeds.length ? speeds.reduce((a, b) => a + b, 0) / speeds.length : 0;
  const peakSpeed = Math.max(0, ...speeds);
  const maxPeers = Math.max(0, ...peerCounts);

  let rebufferCount = 0;
  for (let i = 1; i < statuses.length; i++) {
    if (statuses[i - 1] === 'dl' && (statuses[i] === 'buf' || statuses[i] === 'prebuf')) {
      rebufferCount++;
    }
  }

  let score = 0;
  if (reachedDl) score += 30;
  if (maxPeers >= 5) score += 15;
  else if (maxPeers >= 2) score += 8;
  if (avgSpeed >= 500) score += 25;
  else if (avgSpeed >= 300) score += 18;
  else if (avgSpeed >= 100) score += 10;
  if (startupMs !== null && startupMs <= 3000) score += 15;
  else if (startupMs !== null && startupMs <= 6000) score += 10;
  else if (startupMs !== null && startupMs <= 10000) score += 5;
  if (rebufferCount === 0) score += 15;
  else if (rebufferCount === 1) score += 8;

  const rating = score >= 70 ? 'smooth' : score >= 30 ? 'unstable' : 'dead';

  return {
    score,
    rating,
    startupMs,
    avgSpeedKbps: Math.round(avgSpeed),
    peakSpeedKbps: Math.round(peakSpeed),
    peers: maxPeers,
    rebufferCount,
    finalStatus,
    testedAt: new Date().toISOString(),
  };
}

function makeDeadResult(finalStatus) {
  return {
    score: 0,
    rating: 'dead',
    startupMs: null,
    avgSpeedKbps: 0,
    peakSpeedKbps: 0,
    peers: 0,
    rebufferCount: 0,
    finalStatus,
    testedAt: new Date().toISOString(),
  };
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
