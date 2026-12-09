// ── AceDeck Prober — Strict HD Ace Stream Telemetry + Real HLS Segment Prober ──

import {
  assertSafeResolvedHost,
  defaultLookupHost,
  fetch as defaultFetch,
  fetchWithTimeout as defaultFetchWithTimeout,
  releaseResponse as defaultReleaseResponse,
  readResponseJsonWithLimit as defaultReadResponseJsonWithLimit,
} from './fetch-polyfill.mjs';
import { isValidExternalHttpUrl, resolveEngineCallbackUrl } from './validation.mjs';

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const HLS_MANIFEST_MAX_BYTES = 256 * 1024;
const HLS_SEGMENT_MAX_BYTES = 256 * 1024;
const ENGINE_JSON_MAX_BYTES = 1024 * 1024;

function isBlockedMetadataUrl(urlStr) {
  return !isValidExternalHttpUrl(urlStr);
}

function buildStopCommandUrl(cmdUrl) {
  const u = new URL(cmdUrl);
  u.searchParams.set('method', 'stop');
  return u.toString();
}

function createAbortError() {
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
}

function linkExternalSignal(signal, controller) {
  if (!signal) return () => {};
  const onAbort = () => controller.abort();
  if (signal.aborted) {
    controller.abort();
    return () => {};
  }
  signal.addEventListener?.('abort', onAbort, { once: true });
  return () => {
    signal.removeEventListener?.('abort', onAbort);
  };
}

/**
 * Factory creating probeStream & probeHLSUrl over injectable fetch helpers
 * for deterministic in-memory unit testing without TCP sockets.
 */
export function createProber(deps = {}) {
  const fetch = deps.fetch || defaultFetch;
  const fetchWithTimeout = deps.fetchWithTimeout || defaultFetchWithTimeout;
  const releaseResponse = deps.releaseResponse || defaultReleaseResponse;
  const readResponseJsonWithLimit = deps.readResponseJsonWithLimit || defaultReadResponseJsonWithLimit;
  const lookupHost =
    deps.lookupHost !== undefined
      ? deps.lookupHost
      : (deps.fetch ? null : defaultLookupHost);

/**
 * Probe a single Ace Stream Content ID against the local engine.
 * - Fast-fails dead 0-peer / 0-speed streams in ~4 seconds instead of waiting full durationSec.
 * - Requires realistic HD throughput & peer counts before early-pass or rating 'smooth'.
 * - ALWAYS tears down the session in a finally block.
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
      throw createAbortError();
    }

    // 1. Start session with format=json.
    // Real Ace Stream Engine 3.2.6 typically takes 3.5-6s to fetch the transport file over P2P.
    const primaryParam = streamKind === 'infohash' ? 'infohash' : 'id';
    const secondaryParam = primaryParam === 'infohash' ? 'id' : 'infohash';

    let statUrl = null;
    let activeParam = primaryParam;
    let lastErr = null;
    let engineReachable = false;
    let sawEngineJsonError = false;

    for (const param of [primaryParam, secondaryParam]) {
      if (signal?.aborted) {
        throw createAbortError();
      }
      try {
        const probePid = `probe_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const startRes = await fetchWithTimeout(
          `${engineUrl}/ace/getstream?${param}=${cid}&format=json&pid=${probePid}`,
          { redirect: 'manual', ...(signal ? { signal } : {}) },
          8000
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
        const safeStat = resolveEngineCallbackUrl(foundStat, engineUrl);
        const safeCmd = resolveEngineCallbackUrl(foundCmd, engineUrl);

        if (!foundStat && typeof startData === 'object' && typeof startData.error === 'string' && startData.error.trim().length > 0) {
          sawEngineJsonError = true;
        }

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
          throw createAbortError();
        }
        // Try next param before giving up
      }
    }

    if (!statUrl) {
      if (signal?.aborted) {
        throw createAbortError();
      }
      if (!engineReachable && lastErr) {
        // Engine unreachable (e.g. ECONNREFUSED or timeout) — do not attempt doomed fallbackByteProbe
        const isTimeout = lastErr?.name === 'AbortError' || lastErr?.name === 'TimeoutError';
        return makeDeadResult(isTimeout ? 'timeout' : 'error');
      }
      if (sawEngineJsonError) {
        return makeDeadResult('unresolvable');
      }
      return await fallbackByteProbe(cid, engineUrl, durationSec, activeParam, signal);
    }

    // 2. Poll stat_url every 1000ms within wall-clock deadline, with Fast-Fail and realistic HD Early-Pass
    // Note: Real Engine 3.2.6 returns {} on tick 0, discovers peers at tick 2-3, and downloads in 'prebuf'
    // (speed_down > 0, downloaded > 0) for 10-20s before switching status to 'dl'.
    const samples = [];
    let startupMs = null;
    let consecutiveDl = 0;
    let consecutiveError = 0;
    let maxPeersSeen = 0;
    let maxSpeedSeen = 0;
    let maxDownloadedSeen = 0;
    let minDlSpeed = Infinity;

    for (let tick = 0; tick < durationSec; tick++) {
      if (signal?.aborted) break;
      const remainingMs = deadlineMs - Date.now();
      if (tick > 0 && remainingMs <= 0) break;

      const pollTimeout = Math.max(250, Math.min(3000, remainingMs > 0 ? remainingMs : 250));
      try {
        const statRes = await fetchWithTimeout(
          statUrl,
          { redirect: 'manual', ...(signal ? { signal } : {}) },
          pollTimeout
        );
        if (!statRes.ok) {
          releaseResponse(statRes);
          samples.push({ status: 'poll_error', speed_down: 0, peers: 0 });
          consecutiveError++;
          if (consecutiveError >= 3) break;
        } else {
          const stat = await readResponseJsonWithLimit(statRes, ENGINE_JSON_MAX_BYTES).catch(() => null);
          if (!stat || typeof stat !== 'object') {
            samples.push({ status: 'poll_error', speed_down: 0, peers: 0 });
            consecutiveError++;
            if (consecutiveError >= 3) break;
          } else {
            const statErr = typeof stat?.error === 'string'
              ? stat.error.trim()
              : typeof stat?.response?.error === 'string'
                ? stat.response.error.trim()
                : '';
            if (statErr) {
              samples.push({ status: 'error', speed_down: 0, peers: 0 });
              break;
            }

            samples.push(stat);

            const status = stat.status ?? stat.response?.status ?? '';
            const speedDown = Number(stat.speed_down ?? stat.response?.speed_down ?? 0) || 0;
            const peers = Number(stat.peers ?? stat.response?.peers ?? 0) || 0;
            const downloaded = Number(stat.downloaded ?? stat.response?.downloaded ?? 0) || 0;

            if (peers > maxPeersSeen) maxPeersSeen = peers;
            if (speedDown > maxSpeedSeen) maxSpeedSeen = speedDown;
            if (downloaded > maxDownloadedSeen) maxDownloadedSeen = downloaded;

            if (status === 'err') {
              break;
            }

            const isActiveDownload = status === 'dl' || (status === 'prebuf' && (speedDown > 0 || downloaded > 0));

            if (isActiveDownload) {
              if (startupMs === null) startupMs = Date.now() - t0;
              if (speedDown > 0 && speedDown < minDlSpeed) minDlSpeed = speedDown;
              consecutiveError = 0;
              if (status === 'dl') {
                consecutiveDl++;
                // Early-pass ONLY when truly smooth for HD sports (>= 450 KB/s, >= 10 peers, steady floor)
                if (consecutiveDl >= 3 && speedDown >= 450 && peers >= 10 && minDlSpeed >= 300) {
                  break;
                }
              } else {
                consecutiveDl = 0;
              }
            } else {
              consecutiveDl = 0;
              if (status === 'error') {
                consecutiveError++;
                if (consecutiveError >= 2) break;
              } else {
                consecutiveError = 0;
              }
            }

            // Fast-fail dead 0-peer / 0-speed streams after 6 polls (~5-6s after getstream)
            if (tick >= 5 && startupMs === null && maxPeersSeen === 0 && maxSpeedSeen === 0 && maxDownloadedSeen === 0) {
              break;
            }
          }
        }
      } catch {
        if (signal?.aborted) break;
        samples.push({ status: 'poll_error', speed_down: 0, peers: 0 });
        consecutiveError++;
        if (consecutiveError >= 3) break;
      }

      if (tick < durationSec - 1) {
        const waitMs = Math.min(1000, deadlineMs - Date.now());
        if (waitMs <= 0 || signal?.aborted) break;
        await abortableDelay(waitMs, signal);
      }
    }

    if (signal?.aborted) {
      throw createAbortError();
    }

    return {
      ...calculateScore(samples, startupMs),
      resolvedAs: activeParam === 'infohash' ? 'infohash' : 'content_id',
    };

  } catch (err) {
    if (signal?.aborted) {
      throw createAbortError();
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

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8');

function toUint8Array(chunk) {
  if (chunk instanceof Uint8Array) return chunk;
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
  if (ArrayBuffer.isView(chunk)) return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  if (typeof chunk === 'string') return utf8Encoder.encode(chunk);
  return new Uint8Array(0);
}

function concatUint8Arrays(chunks, totalLength) {
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** Read up to maxBytes from a fetch response stream safely (prevents OOM on infinite streams) */
async function readBoundedBytes(res, controller, maxBytes) {
  if (res.body && typeof res.body[Symbol.asyncIterator] === 'function') {
    const chunks = [];
    let total = 0;
    let capped = false;
    try {
      for await (const chunk of res.body) {
        const buf = toUint8Array(chunk);
        const remaining = maxBytes - total;
        if (buf.byteLength >= remaining) {
          chunks.push(buf.subarray(0, remaining));
          total += remaining;
          capped = true;
          break;
        }
        chunks.push(buf);
        total += buf.byteLength;
      }
    } catch (readErr) {
      if (!capped) throw readErr;
    } finally {
      if (capped) controller.abort();
    }
    return concatUint8Arrays(chunks, total);
  }
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    let capped = false;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const buf = toUint8Array(value);
        const remaining = maxBytes - total;
        if (buf.byteLength >= remaining) {
          chunks.push(buf.subarray(0, remaining));
          total += remaining;
          capped = true;
          break;
        }
        chunks.push(buf);
        total += buf.byteLength;
      }
    } catch (readErr) {
      if (!capped) throw readErr;
    } finally {
      if (capped) {
        await reader.cancel().catch(() => {});
        controller.abort();
      }
      reader.releaseLock?.();
    }
    return concatUint8Arrays(chunks, total);
  }
  if (typeof res.arrayBuffer === 'function') {
    const ab = await res.arrayBuffer();
    const bytes = new Uint8Array(ab);
    return bytes.byteLength > maxBytes ? bytes.subarray(0, maxBytes) : bytes;
  }
  const text = (await res.text()).slice(0, maxBytes);
  return utf8Encoder.encode(text);
}

function resolveRelativeUrl(baseUrl, candidate) {
  try {
    return new URL(String(candidate || '').trim(), baseUrl).toString();
  } catch {
    return null;
  }
}

const TS_VIDEO_STREAM_TYPES = new Set([0x01, 0x02, 0x10, 0x1b, 0x24, 0xea]);
const TS_AUDIO_STREAM_TYPES = new Set([0x03, 0x04, 0x0f, 0x11, 0x81, 0x87]);

function parseTsPsiSection(buf, off) {
  if (buf[off] !== 0x47) return null;
  const pusi = (buf[off + 1] & 0x40) !== 0;
  const pid = ((buf[off + 1] & 0x1f) << 8) | buf[off + 2];
  const afc = (buf[off + 3] >> 4) & 0x03;
  if ((afc & 0x01) === 0) return null;

  let payloadStart = off + 4;
  if ((afc & 0x02) !== 0) {
    if (payloadStart >= off + 188) return null;
    const afLen = buf[payloadStart];
    payloadStart += 1 + afLen;
  }
  if (payloadStart >= off + 188 || !pusi) return null;

  const pointer = buf[payloadStart];
  const secStart = payloadStart + 1 + pointer;
  if (secStart + 8 > off + 188) return null;

  const tableId = buf[secStart];
  const sectionLength = ((buf[secStart + 1] & 0x0f) << 8) | buf[secStart + 2];
  const secEnd = Math.min(off + 188, secStart + 3 + sectionLength);
  const hasCompleteCrc = secStart + 3 + sectionLength <= off + 188 && sectionLength >= 9;
  const limit = hasCompleteCrc ? secEnd - 4 : secEnd;
  return { pid, tableId, secStart, secEnd, hasCompleteCrc, limit };
}

/**
 * Inspect MPEG-TS packets (two-pass PAT -> PMT elementary stream_type) to detect audio-only streams.
 * Returns false if no complete PMT is parsed (e.g. minimal null-packet mocks or truncated multi-packet PMT).
 */
function detectAudioOnlyInTs(buf) {
  if (!(buf instanceof Uint8Array) || buf.byteLength < 188 || buf[0] !== 0x47) return false;
  let pmtPid = null;

  // Pass 1: Locate PMT PID from PAT (PID 0x0000) anywhere in buffer
  for (let off = 0; off + 188 <= buf.length; off += 188) {
    const psi = parseTsPsiSection(buf, off);
    if (!psi || psi.pid !== 0x0000 || psi.tableId !== 0x00) continue;
    for (let p = psi.secStart + 8; p + 4 <= psi.limit; p += 4) {
      const progNum = (buf[p] << 8) | buf[p + 1];
      const progPid = ((buf[p + 2] & 0x1f) << 8) | buf[p + 3];
      if (progNum !== 0) {
        pmtPid = progPid;
        break;
      }
    }
    if (pmtPid !== null) break;
  }

  if (pmtPid === null) return false;

  // Pass 2: Inspect complete PMT packets matching pmtPid (even if PMT preceded PAT)
  for (let off = 0; off + 188 <= buf.length; off += 188) {
    const psi = parseTsPsiSection(buf, off);
    if (!psi || psi.pid !== pmtPid || psi.tableId !== 0x02) continue;
    if (psi.secStart + 12 > psi.secEnd) continue;
    const progInfoLen = ((buf[psi.secStart + 10] & 0x0f) << 8) | buf[psi.secStart + 11];
    let esPos = psi.secStart + 12 + progInfoLen;
    let audioStreams = 0;
    let videoStreams = 0;

    while (esPos + 5 <= psi.limit) {
      const streamType = buf[esPos];
      const esInfoLen = ((buf[esPos + 3] & 0x0f) << 8) | buf[esPos + 4];
      if (TS_VIDEO_STREAM_TYPES.has(streamType)) videoStreams++;
      else if (TS_AUDIO_STREAM_TYPES.has(streamType)) audioStreams++;
      esPos += 5 + esInfoLen;
    }

    if (videoStreams > 0) return false;
    if (psi.hasCompleteCrc && audioStreams > 0) return true;
  }

  return false;
}

function extractVariants(masterText, baseUrl) {
  const lines = String(masterText || '').split(/\r?\n/).map(l => l.trim());
  const variants = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('#EXT-X-STREAM-INF')) {
      const inf = lines[i];
      const resMatch = inf.match(/RESOLUTION=(\d+)x(\d+)/i);
      const hasResolution = Boolean(resMatch);
      const resolutionPixels = resMatch ? (Number(resMatch[1]) * Number(resMatch[2])) || 0 : 0;
      const bwMatch = inf.match(/BANDWIDTH=(\d+)/i);
      const bandwidth = bwMatch ? Number(bwMatch[1]) || 0 : 0;
      const codecsMatch = inf.match(/CODECS="([^"]+)"/i);
      const codecs = codecsMatch ? codecsMatch[1] : '';
      const hasVideoCodec = /(?:avc1|hev1|hvc1|vp09|av01|mp4v)/i.test(codecs);
      const hasAudioCodec = /(?:mp4a|ac-3|ec-3|opus)/i.test(codecs);
      for (let j = i + 1; j < lines.length; j++) {
        if (lines[j] && !lines[j].startsWith('#')) {
          const url = resolveRelativeUrl(baseUrl, lines[j]);
          if (url) {
            const isAudioOnly =
              !hasResolution &&
              !hasVideoCodec &&
              (hasAudioCodec || /tracks-a\d+/i.test(url));
            variants.push({
              url,
              bandwidth,
              resolutionPixels,
              hasVideo: hasResolution || hasVideoCodec,
              isAudioOnly,
            });
          }
          break;
        }
      }
    }
  }
  const videoVariants = variants
    .filter(v => !v.isAudioOnly)
    .sort((a, b) => {
      if (Number(b.hasVideo) !== Number(a.hasVideo)) return Number(b.hasVideo) - Number(a.hasVideo);
      if (b.resolutionPixels !== a.resolutionPixels) return b.resolutionPixels - a.resolutionPixels;
      return b.bandwidth - a.bandwidth;
    });
  const audioVariants = variants
    .filter(v => v.isAudioOnly)
    .sort((a, b) => b.bandwidth - a.bandwidth);
  return { videoVariants, audioVariants };
}

function extractLiveEdgeSegmentUrls(mediaText, baseUrl) {
  const lines = String(mediaText || '').split(/\r?\n/).map(l => l.trim());
  const segments = [];
  let mapUrl = null;
  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith('#')) {
      const mapMatch = line.match(/#EXT-X-MAP:[^,\n]*URI="([^"]+)"/i);
      if (mapMatch && !mapUrl) {
        mapUrl = resolveRelativeUrl(baseUrl, mapMatch[1]);
      }
      continue;
    }
    const resolved = resolveRelativeUrl(baseUrl, line);
    if (resolved) segments.push(resolved);
  }
  if (segments.length === 0) return mapUrl ? [mapUrl] : [];
  // Pick up to 2 live-edge segments (second-to-last, then last) to avoid false 404s on expiring edge
  if (segments.length >= 2) {
    return [segments[segments.length - 2], segments[segments.length - 1]];
  }
  return [segments[0]];
}

async function fetchWithSafeRedirects(initialUrl, controller, maxRedirects = 5, extraHeaders = null) {
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (isBlockedMetadataUrl(currentUrl)) {
      return { blocked: true, status: 400, finalUrl: currentUrl, res: null };
    }
    try {
      await assertSafeResolvedHost(currentUrl, lookupHost, controller.signal);
    } catch (err) {
      if (err?.code === 'ERR_BLOCKED_URL') {
        return { blocked: true, status: 400, finalUrl: currentUrl, res: null };
      }
      throw err;
    }
    const headers = extraHeaders ? { 'User-Agent': BROWSER_UA, ...extraHeaders } : { 'User-Agent': BROWSER_UA };
    const res = await fetch(currentUrl, {
      signal: controller.signal,
      headers,
      redirect: 'manual',
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers?.get?.('location');
      releaseResponse(res);
      if (!location) {
        return { blocked: false, status: res.status, finalUrl: currentUrl, res: null };
      }
      if (hop === maxRedirects) {
        return { blocked: false, status: res.status, finalUrl: currentUrl, res: null };
      }
      const nextUrl = resolveRelativeUrl(currentUrl, location);
      if (!nextUrl || isBlockedMetadataUrl(nextUrl)) {
        return { blocked: true, status: 400, finalUrl: nextUrl || currentUrl, res: null };
      }
      currentUrl = nextUrl;
      continue;
    }
    return { blocked: false, status: res.status, finalUrl: currentUrl, res };
  }
  return { blocked: false, status: 0, finalUrl: currentUrl, res: null };
}

async function fetchBoundedText(url, timeoutMs, maxBytes, signal = null) {
  if (signal?.aborted) {
    throw createAbortError();
  }
  if (isBlockedMetadataUrl(url)) {
    return { ok: false, status: 400, blocked: true, text: '', ttfb: 0, finalUrl: url };
  }
  const t0 = Date.now();
  const controller = new AbortController();
  const unlinkSignal = linkExternalSignal(signal, controller);
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (timer.unref) timer.unref();
  try {
    const { blocked, status, finalUrl, res } = await fetchWithSafeRedirects(url, controller, 5);
    const ttfb = Date.now() - t0;
    if (blocked || !res) {
      return { ok: false, status: status || 400, blocked: Boolean(blocked), text: '', ttfb, finalUrl };
    }
    if (!res.ok) {
      releaseResponse(res);
      controller.abort();
      return { ok: false, status: res.status, text: '', ttfb, finalUrl };
    }
    const buf = await readBoundedBytes(res, controller, maxBytes);
    if (signal?.aborted) {
      throw createAbortError();
    }
    return { ok: true, status: res.status, text: utf8Decoder.decode(buf), ttfb, finalUrl };
  } finally {
    clearTimeout(timer);
    unlinkSignal();
  }
}

async function probeSegmentThroughput(segmentUrl, signal = null) {
  if (signal?.aborted) {
    throw createAbortError();
  }
  if (!segmentUrl || isBlockedMetadataUrl(segmentUrl)) {
    return { ok: false, blocked: true, status: 0, bytes: 0, speedKbps: 0, timedOut: false, audioOnlyDetected: false };
  }
  const t0 = Date.now();
  const controller = new AbortController();
  const unlinkSignal = linkExternalSignal(signal, controller);
  const timer = setTimeout(() => controller.abort(), 5000);
  if (timer.unref) timer.unref();
  try {
    let { blocked, status, res } = await fetchWithSafeRedirects(segmentUrl, controller, 5, {
      Range: `bytes=0-${HLS_SEGMENT_MAX_BYTES - 1}`,
    });
    // Some strict HLS/IPTV origins reject Range headers with 400/416/501 — retry once without Range
    if (!blocked && res && !res.ok && (res.status === 400 || res.status === 416 || res.status === 501)) {
      releaseResponse(res);
      if (signal?.aborted) {
        throw createAbortError();
      }
      ({ blocked, status, res } = await fetchWithSafeRedirects(segmentUrl, controller, 5, null));
    }
    if (blocked || !res) {
      return { ok: false, blocked: Boolean(blocked), status: blocked ? 400 : status, bytes: 0, speedKbps: 0, timedOut: false, audioOnlyDetected: false };
    }
    if (!res.ok) {
      releaseResponse(res);
      controller.abort();
      return { ok: false, status: res.status, bytes: 0, speedKbps: 0, timedOut: false, audioOnlyDetected: false };
    }
    const buf = await readBoundedBytes(res, controller, HLS_SEGMENT_MAX_BYTES);
    if (signal?.aborted) {
      throw createAbortError();
    }
    const elapsedSec = Math.max(0.05, (Date.now() - t0) / 1000);
    const speedKbps = Math.round((buf.length / 1024) / elapsedSec);
    return {
      ok: buf.length > 0,
      status: res.status,
      bytes: buf.length,
      speedKbps,
      timedOut: false,
      audioOnlyDetected: detectAudioOnlyInTs(buf),
    };
  } catch (err) {
    if (signal?.aborted) {
      throw createAbortError();
    }
    const timedOut = err?.name === 'AbortError' || err?.name === 'TimeoutError';
    return { ok: false, status: 0, bytes: 0, speedKbps: 0, timedOut, audioOnlyDetected: false };
  } finally {
    clearTimeout(timer);
    unlinkSignal();
  }
}

/**
 * Probe an HLS/HTTP stream URL:
 * 1. Fetches manifest (bounded 256KB, SSRF-safe) and checks #EXTM3U / #EXT-X-.
 * 2. Resolves master -> variant playlist if needed (trying up to 3 video variants).
 * 3. Fetches a bounded 256KB sample of live-edge segments to verify playability, video presence & throughput.
 */
async function probeHLSUrl(streamUrl, signal = undefined) {
  if (isBlockedMetadataUrl(streamUrl)) {
    return makeDeadResult('blocked');
  }
  if (signal?.aborted) {
    throw createAbortError();
  }

  try {
    const manifest = await fetchBoundedText(streamUrl, 8000, HLS_MANIFEST_MAX_BYTES, signal);
    if (!manifest.ok) {
      return makeDeadResult(manifest.blocked ? 'blocked' : `HTTP ${manifest.status}`);
    }

    const isValidM3U = manifest.text.includes('#EXTM3U') || manifest.text.includes('#EXT-X-');
    if (!isValidM3U) {
      return {
        score: manifest.ttfb <= 500 ? 25 : 15,
        rating: 'dead',
        startupMs: manifest.ttfb,
        avgSpeedKbps: 0,
        peakSpeedKbps: 0,
        peers: -1,
        rebufferCount: 0,
        finalStatus: 'not-m3u8',
        segmentChecked: false,
        testedAt: new Date().toISOString(),
      };
    }

    const manifestBaseUrl = manifest.finalUrl || streamUrl;
    let mediaText = manifest.text;
    let mediaBaseUrl = manifestBaseUrl;
    let audioOnlyMaster = false;

    // Resolve master playlist -> best video variant playlist (up to 3 candidates)
    if (manifest.text.includes('#EXT-X-STREAM-INF')) {
      const { videoVariants, audioVariants } = extractVariants(manifest.text, manifestBaseUrl);
      audioOnlyMaster = videoVariants.length === 0 && audioVariants.length > 0;
      const candidates = videoVariants.length > 0 ? videoVariants.slice(0, 3) : audioVariants.slice(0, 1);

      let resolvedVariant = false;
      let lastVariantStatus = 0;

      for (const candidate of candidates) {
        if (signal?.aborted) throw createAbortError();
        if (!candidate.url || isBlockedMetadataUrl(candidate.url)) continue;
        try {
          const variant = await fetchBoundedText(candidate.url, 5000, HLS_MANIFEST_MAX_BYTES, signal);
          if (variant.ok && (variant.text.includes('#EXTM3U') || variant.text.includes('#EXT-X-'))) {
            mediaText = variant.text;
            mediaBaseUrl = variant.finalUrl || candidate.url;
            resolvedVariant = true;
            break;
          }
          if (!variant.ok && variant.status) {
            lastVariantStatus = variant.status;
          }
        } catch {
          if (signal?.aborted) throw createAbortError();
          // Try next variant candidate
        }
      }

      if (!resolvedVariant) {
        return {
          score: 15,
          rating: 'dead',
          startupMs: manifest.ttfb,
          avgSpeedKbps: 0,
          peakSpeedKbps: 0,
          peers: -1,
          rebufferCount: 0,
          finalStatus: lastVariantStatus ? `variant-HTTP ${lastVariantStatus}` : 'variant-unreachable',
          segmentChecked: true,
          testedAt: new Date().toISOString(),
        };
      }
    }

    const segmentUrls = extractLiveEdgeSegmentUrls(mediaText, mediaBaseUrl);
    if (segmentUrls.length > 0) {
      let seg = null;
      for (const segmentUrl of segmentUrls) {
        if (signal?.aborted) throw createAbortError();
        seg = await probeSegmentThroughput(segmentUrl, signal);
        if (seg.ok) break;
        if ([401, 403, 410, 451].includes(seg.status)) {
          return {
            score: 15,
            rating: 'dead',
            startupMs: manifest.ttfb,
            avgSpeedKbps: 0,
            peakSpeedKbps: 0,
            peers: -1,
            rebufferCount: 0,
            finalStatus: `segment-HTTP ${seg.status}`,
            segmentChecked: true,
            testedAt: new Date().toISOString(),
          };
        }
      }

      if (seg && seg.ok) {
        // Audio-only streams (master or MPEG-TS PMT without video) are unusable for live TV playback
        if (audioOnlyMaster || seg.audioOnlyDetected) {
          return {
            score: 15,
            rating: 'dead',
            startupMs: manifest.ttfb,
            avgSpeedKbps: seg.speedKbps,
            peakSpeedKbps: seg.speedKbps,
            peers: -1,
            rebufferCount: 0,
            finalStatus: 'audio-only',
            segmentChecked: true,
            testedAt: new Date().toISOString(),
          };
        }

        let score = 35; // valid manifest + playable segment
        if (manifest.ttfb <= 400) score += 25;
        else if (manifest.ttfb <= 1000) score += 20;
        else if (manifest.ttfb <= 2000) score += 12;
        else if (manifest.ttfb <= 3500) score += 6;

        if (seg.speedKbps >= 500) score += 35;
        else if (seg.speedKbps >= 250) score += 26;
        else if (seg.speedKbps >= 100) score += 16;
        else score += 8;

        score = Math.min(100, score);
        const rating = score >= 70 ? 'smooth' : score >= 30 ? 'unstable' : 'dead';
        return {
          score,
          rating,
          startupMs: manifest.ttfb,
          avgSpeedKbps: seg.speedKbps,
          peakSpeedKbps: seg.speedKbps,
          peers: -1,
          rebufferCount: 0,
          finalStatus: 'dl',
          segmentChecked: true,
          testedAt: new Date().toISOString(),
        };
      }

      // Live-edge segments failed (404/410/5xx/unreachable/timeout) => dead so playback skips broken HLS
      const isServerOrTimeout = Boolean(seg && (seg.status >= 500 || seg.timedOut));
      return {
        score: isServerOrTimeout ? 20 : 15,
        rating: 'dead',
        startupMs: manifest.ttfb,
        avgSpeedKbps: 0,
        peakSpeedKbps: 0,
        peers: -1,
        rebufferCount: 0,
        finalStatus: seg?.status ? `segment-HTTP ${seg.status}` : 'segment-unreachable',
        segmentChecked: true,
        testedAt: new Date().toISOString(),
      };
    }

    // Valid M3U8 with no resolvable segment URL yet
    const baseScore = manifest.ttfb <= 800 ? 55 : 40;
    return {
      score: baseScore,
      rating: 'unstable',
      startupMs: manifest.ttfb,
      avgSpeedKbps: 0,
      peakSpeedKbps: 0,
      peers: -1,
      rebufferCount: 0,
      finalStatus: 'manifest-only',
      segmentChecked: false,
      testedAt: new Date().toISOString(),
    };
  } catch (err) {
    if (signal?.aborted) {
      throw createAbortError();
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
  if (signal?.aborted) {
    throw createAbortError();
  }
  const controller = new AbortController();
  const unlinkSignal = linkExternalSignal(signal, controller);
  const timeout = setTimeout(() => controller.abort(), durationSec * 1000);
  if (timeout.unref) timeout.unref();
  const t0 = Date.now();
  let bytesReceived = 0;
  let startupMs = null;
  let reachedLimit = false;
  const MAX_BYTES = 512 * 1024;

  try {
    const probePid = `probe_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const res = await fetch(`${engineUrl}/ace/getstream?${param}=${cid}&pid=${probePid}`, {
      signal: controller.signal,
      redirect: 'manual',
    });

    if (!res.ok || !res.body) {
      return makeDeadResult('error');
    }

    if (typeof res.body[Symbol.asyncIterator] === 'function') {
      try {
        for await (const chunk of res.body) {
          if (startupMs === null) startupMs = Date.now() - t0;
          bytesReceived += toUint8Array(chunk).byteLength;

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
    } else if (typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (startupMs === null) startupMs = Date.now() - t0;
          bytesReceived += toUint8Array(value).byteLength;

          if (bytesReceived >= MAX_BYTES) {
            reachedLimit = true;
            break;
          }
        }
      } catch (readErr) {
        if (!reachedLimit) throw readErr;
      } finally {
        if (reachedLimit) {
          await reader.cancel().catch(() => {});
          controller.abort();
        }
        reader.releaseLock?.();
      }
    } else {
      return makeDeadResult('error');
    }

    const elapsed = (Date.now() - t0) / 1000;
    const avgSpeedKbps = elapsed > 0 ? Math.floor((bytesReceived / 1024) / elapsed) : 0;

    let score = 0;
    if (bytesReceived > 0) score += 25;
    if (avgSpeedKbps >= 700) score += 35;
    else if (avgSpeedKbps >= 450) score += 28;
    else if (avgSpeedKbps >= 250) score += 18;
    else if (avgSpeedKbps >= 120) score += 10;
    if (startupMs !== null && startupMs <= 3000) score += 15;
    else if (startupMs !== null && startupMs <= 6000) score += 10;
    else if (startupMs !== null) score += 5;
    if (bytesReceived >= MAX_BYTES) score += 15;

    if (avgSpeedKbps < 200) score = Math.min(score, 60);

    const rating = score >= 70 ? 'smooth' : score >= 30 ? 'unstable' : 'dead';

    return {
      score,
      rating,
      startupMs,
      avgSpeedKbps,
      peakSpeedKbps: avgSpeedKbps,
      minSpeedKbps: avgSpeedKbps,
      peers: -1,
      rebufferCount: 0,
      finalStatus: bytesReceived > 0 ? 'dl' : 'error',
      testedAt: new Date().toISOString(),
    };

  } catch (err) {
    if (signal?.aborted) {
      throw createAbortError();
    }
    if (bytesReceived > 0) {
      const elapsed = (Date.now() - t0) / 1000;
      const avgSpeedKbps = elapsed > 0 ? Math.floor((bytesReceived / 1024) / elapsed) : 0;
      return {
        score: avgSpeedKbps >= 300 ? 55 : avgSpeedKbps >= 100 ? 35 : 15,
        rating: avgSpeedKbps >= 100 ? 'unstable' : 'dead',
        startupMs,
        avgSpeedKbps,
        peakSpeedKbps: avgSpeedKbps,
        minSpeedKbps: avgSpeedKbps,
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
    unlinkSignal();
  }
}

  return { probeStream, probeHLSUrl };
}

const defaultProber = createProber();
export const probeStream = defaultProber.probeStream;
export const probeHLSUrl = defaultProber.probeHLSUrl;

/**
 * Deterministic HD-calibrated scoring from stat samples. No randomness.
 * Prevents low-speed (<200 KB/s), low-peer (<2), or repeatedly rebuffering streams from scoring 'smooth'.
 */
export function calculateScore(samples, startupMs) {
  if (!samples.length) return makeDeadResult('timeout');

  const statuses = samples.map(s => s.status ?? s.response?.status ?? '');
  const speeds = samples.map(s => Number(s.speed_down ?? s.response?.speed_down ?? 0) || 0);
  const peerCounts = samples.map(s => Number(s.peers ?? s.response?.peers ?? 0) || 0);
  const downloadedVals = samples.map(s => Number(s.downloaded ?? s.response?.downloaded ?? 0) || 0);

  const finalStatus = [...statuses].reverse().find(Boolean) || 'unknown';
  const reachedDl = statuses.includes('dl');
  const maxDownloaded = Math.max(0, ...downloadedVals);
  const peakSpeed = Math.max(0, ...speeds);
  const maxPeers = Math.max(0, ...peerCounts);

  // Real Engine 3.2.6 downloads live buffer in 'prebuf' (speed_down > 0, downloaded > 0) for 10-20s
  const activeSpeeds = speeds.filter((sp, i) => {
    const st = statuses[i];
    return st === 'dl' || (st === 'prebuf' && (sp > 0 || downloadedVals[i] > 0));
  });
  const reachedActiveDownload = reachedDl || (activeSpeeds.length > 0 && (peakSpeed >= 50 || maxDownloaded >= 128 * 1024));

  const dlOnlySpeeds = speeds.filter((_, i) => statuses[i] === 'dl');
  // Steady-state throughput: average of the last 3 active download samples (avoids penalizing initial ramp-up 0s)
  const steadyWindow = (dlOnlySpeeds.length > 0 ? dlOnlySpeeds : activeSpeeds).slice(-3);
  const avgSpeed = steadyWindow.length > 0
    ? steadyWindow.reduce((a, b) => a + b, 0) / steadyWindow.length
    : (speeds.length ? speeds.reduce((a, b) => a + b, 0) / speeds.length : 0);
  const minDlSpeed = dlOnlySpeeds.length > 0
    ? Math.min(...dlOnlySpeeds)
    : (steadyWindow.length > 0 ? Math.min(...steadyWindow) : 0);

  let rebufferCount = 0;
  for (let i = 1; i < statuses.length; i++) {
    if (statuses[i - 1] === 'dl' && (statuses[i] === 'buf' || statuses[i] === 'prebuf')) {
      rebufferCount++;
    }
  }
  const speedDropCount = dlOnlySpeeds.filter(sp => sp < 100).length;

  let score = 0;
  if (reachedActiveDownload) score += 25;

  // HD-realistic speed scoring (30 pts)
  if (avgSpeed >= 700) score += 30;
  else if (avgSpeed >= 450) score += 24;
  else if (avgSpeed >= 250) score += 16;
  else if (avgSpeed >= 120) score += 8;
  else if (avgSpeed >= 50) score += 4;

  // P2P swarm health scoring (20 pts)
  if (maxPeers >= 25) score += 20;
  else if (maxPeers >= 12) score += 15;
  else if (maxPeers >= 5) score += 10;
  else if (maxPeers >= 2) score += 5;

  // Startup latency scoring (10 pts)
  if (startupMs !== null && startupMs <= 3000) score += 10;
  else if (startupMs !== null && startupMs <= 6000) score += 7;
  else if (startupMs !== null && startupMs <= 10000) score += 4;

  // Stability & rebuffer scoring (15 pts)
  if (reachedActiveDownload) {
    if (rebufferCount === 0 && speedDropCount === 0) score += 15;
    else if (rebufferCount === 0) score += 10;
    else if (rebufferCount === 1) score += 5;
  }

  // Hard guardrails against false-positive 'smooth'
  if (!reachedActiveDownload) {
    score = Math.min(score, 25);
  } else if (rebufferCount >= 2 || avgSpeed < 200 || maxPeers < 2) {
    score = Math.min(score, 65);
  }

  const rating = score >= 70 ? 'smooth' : score >= 30 ? 'unstable' : 'dead';

  return {
    score,
    rating,
    startupMs,
    avgSpeedKbps: Math.round(avgSpeed),
    peakSpeedKbps: Math.round(peakSpeed),
    minSpeedKbps: Math.round(minDlSpeed),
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
    minSpeedKbps: 0,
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
    if (signal) {
      signal.addEventListener?.('abort', onAbort, { once: true });
    }
  });
}
