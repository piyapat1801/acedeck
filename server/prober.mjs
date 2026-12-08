// ── AceDeck Prober — Real Ace Stream Engine Telemetry + HLS Prober ──

import {
  fetch as defaultFetch,
  fetchWithTimeout as defaultFetchWithTimeout,
  safeFetchExternal as defaultSafeFetchExternal,
  releaseResponse as defaultReleaseResponse,
  readResponseTextWithLimit as defaultReadResponseTextWithLimit,
  readResponseJsonWithLimit as defaultReadResponseJsonWithLimit,
} from './fetch-polyfill.mjs';
import { isSameOriginUrl, isValidExternalHttpUrl } from './validation.mjs';

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const HLS_MAX_BYTES = 64 * 1024;
const ENGINE_JSON_MAX_BYTES = 1024 * 1024;

function buildStopCommandUrl(cmdUrl) {
  const u = new URL(cmdUrl);
  u.searchParams.set('method', 'stop');
  return u.toString();
}

/**
 * Factory creating probeStream & probeHLSUrl over injectable fetch helpers
 * for deterministic in-memory unit testing without TCP sockets.
 */
export function createProber(deps = {}) {
  const fetch = deps.fetch || defaultFetch;
  const fetchWithTimeout = deps.fetchWithTimeout || defaultFetchWithTimeout;
  const safeFetchExternal = deps.safeFetchExternal || defaultSafeFetchExternal;
  const releaseResponse = deps.releaseResponse || defaultReleaseResponse;
  const readResponseTextWithLimit = deps.readResponseTextWithLimit || defaultReadResponseTextWithLimit;
  const readResponseJsonWithLimit = deps.readResponseJsonWithLimit || defaultReadResponseJsonWithLimit;

/**
 * Probe a single Ace Stream Content ID against the local engine.
 * Returns real telemetry: startup time, speed, peers, rebuffer count, deterministic score.
 * ALWAYS tears down the session in a finally block.
 */
async function probeStream(
  cid,
  engineUrl = 'http://127.0.0.1:6878',
  durationSec = 10,
  streamKind = 'content_id',
  signal = undefined
) {
  let commandUrl = null;
  const t0 = Date.now();
  const deadlineMs = t0 + Math.max(1, Number(durationSec) || 10) * 1000;

  try {
    if (signal?.aborted) {
      return makeDeadResult('aborted');
    }

    // 1. Start session with format=json.
    // Try preferred param first (infohash vs id), then auto-fallback to the other.
    const primaryParam = streamKind === 'infohash' ? 'infohash' : 'id';
    const secondaryParam = primaryParam === 'infohash' ? 'id' : 'infohash';

    let statUrl = null;
    let activeParam = primaryParam;
    let lastErr = null;
    let engineReachable = false;

    for (const param of [primaryParam, secondaryParam]) {
      if (signal?.aborted) {
        return makeDeadResult('aborted');
      }
      try {
        const startRes = await fetchWithTimeout(
          `${engineUrl}/ace/getstream?${param}=${cid}&format=json`,
          { redirect: 'manual', signal },
          5000
        );
        engineReachable = true;
        if (!startRes.ok) {
          releaseResponse(startRes);
          continue;
        }

        const startData = await readResponseJsonWithLimit(startRes, ENGINE_JSON_MAX_BYTES).catch(() => null);
        if (!startData) continue;

        const foundStat = startData.stat_url ?? startData.response?.stat_url ?? null;
        const foundCmd = startData.command_url ?? startData.response?.command_url ?? null;
        const safeStat = foundStat && isSameOriginUrl(foundStat, engineUrl) ? foundStat : null;
        const safeCmd = foundCmd && isSameOriginUrl(foundCmd, engineUrl) ? foundCmd : null;

        if (safeStat) {
          statUrl = safeStat;
          commandUrl = safeCmd;
          activeParam = param;
          break;
        }

        // Always tear down usable command_url even if stat_url was missing or unusable
        if (safeCmd) {
          try {
            const stopRes = await fetchWithTimeout(buildStopCommandUrl(safeCmd), { redirect: 'manual' }, 3000);
            releaseResponse(stopRes);
          } catch {
            // Best-effort — swallow errors
          }
        }
      } catch (err) {
        lastErr = err;
        if (signal?.aborted) {
          return makeDeadResult('aborted');
        }
        // Try next param before giving up
      }
    }

    if (!statUrl) {
      if (signal?.aborted) {
        return makeDeadResult('aborted');
      }
      if (!engineReachable && lastErr) {
        // Engine unreachable (e.g. ECONNREFUSED or timeout) — do not attempt doomed fallbackByteProbe
        const isTimeout = lastErr?.name === 'AbortError' || lastErr?.name === 'TimeoutError';
        return makeDeadResult(isTimeout ? 'timeout' : 'error');
      }
      return await fallbackByteProbe(cid, engineUrl, durationSec, activeParam, signal);
    }

    // 2. Poll stat_url every 1000ms within wall-clock deadline
    const samples = [];
    let startupMs = null;
    let consecutiveDl = 0;

    for (let tick = 0; tick < durationSec; tick++) {
      if (signal?.aborted) break;
      const remainingMs = deadlineMs - Date.now();
      if (tick > 0 && remainingMs <= 0) break;

      const pollTimeout = Math.max(250, Math.min(3000, remainingMs > 0 ? remainingMs : 250));
      try {
        const statRes = await fetchWithTimeout(statUrl, { redirect: 'manual', signal }, pollTimeout);
        if (!statRes.ok) {
          releaseResponse(statRes);
          samples.push({ status: 'poll_error', speed_down: 0, peers: 0 });
        } else {
          const stat = await readResponseJsonWithLimit(statRes, ENGINE_JSON_MAX_BYTES);
          samples.push(stat);

          const status = stat.status ?? stat.response?.status ?? '';
          const speedDown = stat.speed_down ?? stat.response?.speed_down ?? 0;

          if (status === 'err' || status === 'error') {
            break;
          }

          if (status === 'dl') {
            if (startupMs === null) startupMs = Date.now() - t0;
            consecutiveDl++;
            if (consecutiveDl >= 3 && speedDown > 150) break;
          } else {
            consecutiveDl = 0;
          }
        }
      } catch {
        if (signal?.aborted) break;
        samples.push({ status: 'poll_error', speed_down: 0, peers: 0 });
      }

      if (tick < durationSec - 1) {
        const waitMs = Math.min(1000, deadlineMs - Date.now());
        if (waitMs <= 0 || signal?.aborted) break;
        await abortableDelay(waitMs, signal);
      }
    }

    if (signal?.aborted) {
      return makeDeadResult('aborted');
    }

    return calculateScore(samples, startupMs);

  } catch (err) {
    if (signal?.aborted) {
      return makeDeadResult('aborted');
    }
    const isTimeout = err?.name === 'AbortError' || err?.name === 'TimeoutError';
    return makeDeadResult(isTimeout ? 'timeout' : 'error');
  } finally {
    // 3. MANDATORY teardown — ALWAYS stop the P2P session (even if client aborted)
    if (commandUrl) {
      try {
        const stopRes = await fetchWithTimeout(buildStopCommandUrl(commandUrl), { redirect: 'manual' }, 3000);
        releaseResponse(stopRes);
      } catch {
        // Best-effort — swallow errors
      }
    }
  }
}

/**
 * Probe an HLS/HTTP stream URL with redirect-hop SSRF validation and a bounded 64KB body read
 * (safe against cloud metadata redirects and infinite live TS streams).
 */
async function probeHLSUrl(streamUrl, signal = undefined) {
  if (!isValidExternalHttpUrl(streamUrl)) {
    return makeDeadResult('blocked');
  }
  if (signal?.aborted) {
    return makeDeadResult('aborted');
  }

  const t0 = Date.now();

  try {
    const res = await safeFetchExternal(
      streamUrl,
      { headers: { 'User-Agent': BROWSER_UA }, signal },
      8000
    );

    const ttfb = Date.now() - t0;

    if (!res.ok) {
      releaseResponse(res);
      return makeDeadResult(`HTTP ${res.status}`);
    }

    // Read up to 64KB safely so direct infinite TS streams never OOM
    const text = await readResponseTextWithLimit(res, HLS_MAX_BYTES, { truncate: true });

    const isValidM3U = text.includes('#EXTM3U') || text.includes('#EXT-X-');

    if (!isValidM3U) {
      // Non-M3U8 response: keep score strictly < 30 to stay consistent with rating: 'dead'
      return {
        score: ttfb <= 500 ? 25 : 15,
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

    let score = 30;
    if (ttfb <= 300) score += 40;
    else if (ttfb <= 800) score += 30;
    else if (ttfb <= 1500) score += 20;
    else if (ttfb <= 3000) score += 10;
    score += 15;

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
    if (signal?.aborted) {
      return makeDeadResult('aborted');
    }
    if (err?.code === 'ERR_BLOCKED_URL') {
      return makeDeadResult('blocked');
    }
    const isTimeout = err?.name === 'AbortError' || err?.name === 'TimeoutError';
    return makeDeadResult(isTimeout ? 'timeout' : 'error');
  }
}

/**
 * Fallback: stream raw bytes, measure TTFB and throughput, stop cleanly after 512KB or timeout.
 */
async function fallbackByteProbe(cid, engineUrl, durationSec, param = 'id', signal = undefined) {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      return makeDeadResult('aborted');
    }
    signal.addEventListener?.('abort', onParentAbort, { once: true });
  }
  const timeout = setTimeout(() => controller.abort(), durationSec * 1000);
  if (timeout.unref) timeout.unref();
  const t0 = Date.now();
  let bytesReceived = 0;
  let startupMs = null;
  let reachedLimit = false;
  const MAX_BYTES = 512 * 1024;

  try {
    const res = await fetch(`${engineUrl}/ace/getstream?${param}=${cid}`, {
      signal: controller.signal,
      redirect: 'manual',
    });

    if (!res.ok || !res.body) {
      return makeDeadResult('error');
    }

    try {
      for await (const chunk of res.body) {
        if (startupMs === null) startupMs = Date.now() - t0;
        bytesReceived += chunk.length;

        if (bytesReceived >= MAX_BYTES) {
          reachedLimit = true;
          break;
        }
      }
    } catch (readErr) {
      if (!reachedLimit) throw readErr;
    } finally {
      if (reachedLimit) controller.abort();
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
    if (signal?.aborted) {
      return makeDeadResult('aborted');
    }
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
    const isTimeout = err?.name === 'AbortError' || err?.name === 'TimeoutError';
    return makeDeadResult(isTimeout ? 'timeout' : 'error');
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener?.('abort', onParentAbort);
  }
}

  return { probeStream, probeHLSUrl };
}

const defaultProber = createProber();
export const probeStream = defaultProber.probeStream;
export const probeHLSUrl = defaultProber.probeHLSUrl;

/**
 * Deterministic scoring from stat samples. No randomness.
 */
export function calculateScore(samples, startupMs) {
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
  if (reachedDl) {
    if (rebufferCount === 0) score += 15;
    else if (rebufferCount === 1) score += 8;
  }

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

function abortableDelay(ms, signal) {
  if (signal?.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}
