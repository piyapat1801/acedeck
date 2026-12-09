// ── AceDeck Server — Safe Streaming HLS Proxy (Bypasses Browser CORS for Desktop Web Player) ──

import { Router } from 'express';
import {
  assertSafeResolvedHost,
  defaultLookupHost,
  fetchWithTimeout as defaultFetchWithTimeout,
  releaseResponse as defaultReleaseResponse,
} from '../fetch-polyfill.mjs';
import { asyncHandler } from '../middleware/security.mjs';
import { loadStore as defaultLoadStore } from '../store.mjs';
import { isValidExternalHttpUrl } from '../validation.mjs';

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const DEFAULT_PROXY_TIMEOUT_MS = 25_000;
const DEFAULT_MAX_PROXY_BYTES = 32 * 1024 * 1024; // 32 MB cap per single manifest/segment request
const DEFAULT_MAX_REDIRECTS = 5;
const MAX_URL_LENGTH = 4096;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const SAFE_RANGE_RE = /^bytes=(?:\d+-\d*|-\d+)(?:,\s*(?:\d+-\d*|-\d+))*$/i;
const SAFE_CONTENT_RANGE_RE = /^bytes\s+(?:\d+-\d+\/(?:\d+|\*)|\*\/\d+)$/i;
const SAFE_PROXY_MEDIA_TYPE_RE =
  /^(?:application\/(?:vnd\.apple\.mpegurl|x-mpegurl|mpegurl|octet-stream)|binary\/octet-stream|video\/[a-z0-9.+-]+|audio\/[a-z0-9.+-]+|text\/(?:plain|vtt))$/i;
const ENGINE_CONTROL_PATH_RE = /^\/(?:server\/api|webui\/api|ace)(?:\/|$)/i;

function makeCodedError(message, code) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function makeAbortError(message = 'The operation was aborted') {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function stripHeaderNewlines(value) {
  return String(value ?? '').replace(/[\r\n]+/g, '').trim();
}

function hasEmbeddedCredentials(urlStr) {
  try {
    const u = new URL(urlStr);
    return Boolean(u.username || u.password);
  } catch {
    return true;
  }
}

/**
 * Sanitize upstream Content-Type to prevent reflected XSS if someone opens
 * /api/hls-proxy?url=... directly in a browser tab on AceDeck's localhost origin.
 */
export function sanitizeProxyContentType(raw) {
  if (typeof raw !== 'string') return 'application/octet-stream';
  const clean = stripHeaderNewlines(raw);
  const mediaType = clean.split(';')[0].trim().toLowerCase();
  if (!SAFE_PROXY_MEDIA_TYPE_RE.test(mediaType)) {
    return 'application/octet-stream';
  }
  const charsetMatch = clean.match(/;\s*(charset=[a-z0-9._-]+)/i);
  return charsetMatch ? `${mediaType}; ${charsetMatch[1]}` : mediaType;
}

function parseIpv4Octets(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const octets = m.slice(1).map(Number);
  if (octets.some((n, idx) => n > 255 || String(n) !== m[idx + 1])) return null;
  return octets;
}

function parseIpv6Hextets(rawHost) {
  const addr = String(rawHost || '').split('%')[0].toLowerCase();
  if (!addr || !addr.includes(':')) return null;

  let normalized = addr;
  const lastColon = normalized.lastIndexOf(':');
  const tail = normalized.slice(lastColon + 1);
  if (tail.includes('.')) {
    const octets = parseIpv4Octets(tail);
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const parts = normalized.split('::');
  if (parts.length > 2) return null;
  const left = parts[0] ? parts[0].split(':') : [];
  const right = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (parts.length === 1 && missing !== 0) return null;
  if (parts.length === 2 && missing < 0) return null;

  const groups = [...left, ...Array(Math.max(0, missing)).fill('0'), ...right];
  if (groups.length !== 8) return null;

  const hextets = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    hextets.push(parseInt(g, 16));
  }
  return hextets;
}

function isLoopbackHost(rawHost) {
  const host = String(rawHost || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;

  const octets = parseIpv4Octets(host);
  if (octets) return octets[0] === 127;

  if (host.includes(':')) {
    const h = parseIpv6Hextets(host);
    if (!h) return true; // treat malformed IPv6 as unsafe
    const isV6Loopback =
      h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 &&
      h[4] === 0 && h[5] === 0 && h[6] === 0 && h[7] === 1;
    if (isV6Loopback) return true;

    const isV4Mapped =
      h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff;
    const isV4Translated =
      h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0xffff && h[5] === 0;
    const isNat64 =
      h[0] === 0x0064 && h[1] === 0xff9b && (h[2] === 0 || h[2] === 1) && h[3] === 0 && h[4] === 0 && h[5] === 0;
    const isV4Compatible =
      h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0 &&
      !(h[6] === 0 && h[7] === 0);

    if (isV4Mapped || isV4Translated || isNat64 || isV4Compatible) {
      const a = h[6] >> 8;
      if (a === 127) return true;
    }
  }

  return false;
}

function parseHostHeaderPort(hostHeader) {
  const clean = stripHeaderNewlines(hostHeader || '');
  if (!clean) return NaN;
  try {
    const parsed = new URL(`http://${clean}`);
    return parsed.port ? Number(parsed.port) : 80;
  } catch {
    return NaN;
  }
}

/**
 * Block proxying back to AceDeck's own server or recursively calling /api/hls-proxy.
 */
export function isSelfProxyTarget(targetUrl, req) {
  try {
    const u = new URL(targetUrl);
    if (!isLoopbackHost(u.hostname)) return false;

    const pathname = u.pathname.toLowerCase();
    if (pathname === '/api/hls-proxy' || pathname.startsWith('/api/hls-proxy/')) {
      return true;
    }

    const targetPort = u.port ? Number(u.port) : (u.protocol === 'https:' ? 443 : 80);
    const localPort = Number(req?.socket?.localPort);
    if (Number.isInteger(localPort) && localPort > 0 && targetPort === localPort) {
      return true;
    }

    const headerPort = parseHostHeaderPort(req?.headers?.host);
    if (Number.isInteger(headerPort) && headerPort > 0 && targetPort === headerPort) {
      return true;
    }

    return false;
  } catch {
    return true;
  }
}

/**
 * Block proxying to Ace Stream Engine control paths (/server/api, /webui/api, /ace/)
 * or the configured Ace Stream Engine host:port.
 */
export function isBlockedEngineProxyTarget(targetUrl, engineTarget = null) {
  try {
    const u = new URL(targetUrl);
    const collapsedRawPath = u.pathname.replace(/\/{2,}/g, '/');
    let decodedPath = collapsedRawPath;
    try {
      decodedPath = decodeURIComponent(collapsedRawPath).replace(/\/{2,}/g, '/');
    } catch {
      // Malformed percent-encoding — still test collapsed raw path below
    }
    if (ENGINE_CONTROL_PATH_RE.test(collapsedRawPath) || ENGINE_CONTROL_PATH_RE.test(decodedPath)) {
      return true;
    }

    if (engineTarget && engineTarget.engineHost && Number.isInteger(engineTarget.enginePort)) {
      const targetPort = u.port ? Number(u.port) : (u.protocol === 'https:' ? 443 : 80);
      if (targetPort === engineTarget.enginePort) {
        const targetHost = u.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
        const cfgHost = String(engineTarget.engineHost).trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
        if (targetHost === cfgHost) return true;
        if (isLoopbackHost(cfgHost) && isLoopbackHost(targetHost)) return true;
      }
    }
    return false;
  } catch {
    return true;
  }
}

function isAllowedProxyTarget(urlStr, req, engineTarget = null) {
  if (typeof urlStr !== 'string') return false;
  const trimmed = urlStr.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) return false;
  if (!isValidExternalHttpUrl(trimmed)) return false;
  if (hasEmbeddedCredentials(trimmed)) return false;
  if (isSelfProxyTarget(trimmed, req)) return false;
  if (isBlockedEngineProxyTarget(trimmed, engineTarget)) return false;
  return true;
}

function toBuffer(chunk) {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (chunk instanceof Uint8Array) return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  if (chunk instanceof ArrayBuffer) return Buffer.from(chunk);
  if (typeof chunk === 'string') return Buffer.from(chunk, 'utf-8');
  return Buffer.alloc(0);
}

function waitForDrain(res, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted || res.destroyed || res.writableEnded) {
      resolve();
      return;
    }
    const cleanup = () => {
      res.removeListener?.('drain', onDrain);
      res.removeListener?.('close', onClose);
      res.removeListener?.('error', onError);
      signal?.removeEventListener?.('abort', onAbort);
    };
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onClose = () => {
      cleanup();
      resolve();
    };
    const onAbort = () => {
      cleanup();
      resolve();
    };
    const onError = (err) => {
      cleanup();
      reject(err);
    };
    res.once?.('drain', onDrain);
    res.once?.('close', onClose);
    res.once?.('error', onError);
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

function setDefensiveHeaders(res, finalUrl) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Expose-Headers', 'X-AceDeck-Final-Url, Content-Range, Content-Length, Age');
  if (finalUrl) {
    res.setHeader('X-AceDeck-Final-Url', stripHeaderNewlines(finalUrl));
  }
}

export function createHlsProxyRouter(deps = {}) {
  const router = Router();
  const fetchWithTimeout = deps.fetchWithTimeout || defaultFetchWithTimeout;
  const releaseResponse = deps.releaseResponse || defaultReleaseResponse;
  const loadStore = deps.loadStore || defaultLoadStore;
  const lookupHost =
    deps.lookupHost !== undefined
      ? deps.lookupHost
      : (deps.fetchWithTimeout ? null : defaultLookupHost);
  const getEngineTarget = deps.getEngineTarget || (() => {
    try {
      const settings = loadStore()?.settings;
      const engineHost = typeof settings?.engineHost === 'string' && settings.engineHost.trim()
        ? settings.engineHost.trim()
        : '127.0.0.1';
      const enginePort = Number(settings?.enginePort);
      return {
        engineHost,
        enginePort: Number.isInteger(enginePort) && enginePort >= 1 && enginePort <= 65535 ? enginePort : 6878,
      };
    } catch {
      return { engineHost: '127.0.0.1', enginePort: 6878 };
    }
  });
  const timeoutMs = Number.isFinite(deps.timeoutMs) && deps.timeoutMs > 0
    ? deps.timeoutMs
    : DEFAULT_PROXY_TIMEOUT_MS;
  const maxBytes = Number.isFinite(deps.maxBytes) && deps.maxBytes > 0
    ? deps.maxBytes
    : DEFAULT_MAX_PROXY_BYTES;
  const maxRedirects = Number.isInteger(deps.maxRedirects) && deps.maxRedirects >= 0
    ? deps.maxRedirects
    : DEFAULT_MAX_REDIRECTS;

  function makeResolvedAddressGuard(targetUrl, req, engineTarget) {
    return (addr) => {
      try {
        const u = new URL(targetUrl);
        const cleanAddr = String(addr || '').trim().replace(/^\[|\]$/g, '');
        u.hostname = cleanAddr.includes(':') ? `[${cleanAddr}]` : cleanAddr;
        const resolvedUrl = u.toString();
        if (isSelfProxyTarget(resolvedUrl, req)) return false;
        if (isBlockedEngineProxyTarget(resolvedUrl, engineTarget)) return false;
        return true;
      } catch {
        return false;
      }
    };
  }

  async function fetchWithValidatedRedirects(initialUrl, req, headers, signal, engineTarget) {
    let currentUrl = initialUrl;
    await assertSafeResolvedHost(
      currentUrl,
      lookupHost,
      signal,
      makeResolvedAddressGuard(currentUrl, req, engineTarget)
    );
    const deadline = Date.now() + timeoutMs;

    for (let hop = 0; hop <= maxRedirects; hop++) {
      if (signal.aborted) {
        throw makeAbortError();
      }
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        throw makeAbortError('Upstream request timed out');
      }

      const upstreamRes = await fetchWithTimeout(
        currentUrl,
        {
          method: 'GET',
          headers,
          redirect: 'manual',
          signal,
        },
        remainingMs
      );

      if (!REDIRECT_STATUSES.has(upstreamRes.status)) {
        return { upstreamRes, finalUrl: currentUrl };
      }

      const rawLocation = upstreamRes.headers?.get?.('location');
      const location = typeof rawLocation === 'string' ? rawLocation.trim() : '';
      if (!location) {
        return { upstreamRes, finalUrl: currentUrl };
      }

      releaseResponse(upstreamRes);

      if (hop >= maxRedirects) {
        throw makeCodedError(`Too many redirects (max ${maxRedirects})`, 'ERR_TOO_MANY_REDIRECTS');
      }

      let nextUrl;
      try {
        nextUrl = new URL(location, currentUrl).toString();
      } catch {
        throw makeCodedError('Blocked redirect target', 'ERR_BLOCKED_URL');
      }

      if (!isAllowedProxyTarget(nextUrl, req, engineTarget)) {
        throw makeCodedError('Blocked redirect target', 'ERR_BLOCKED_URL');
      }
      await assertSafeResolvedHost(
        nextUrl,
        lookupHost,
        signal,
        makeResolvedAddressGuard(nextUrl, req, engineTarget)
      );

      currentUrl = nextUrl;
    }

    throw makeCodedError(`Too many redirects (max ${maxRedirects})`, 'ERR_TOO_MANY_REDIRECTS');
  }

  router.get('/api/hls-proxy', asyncHandler(async (req, res) => {
    // Reject cross-site non-CORS subresource probes (e.g. <img src="http://127.0.0.1:3069/api/hls-proxy?...">)
    const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (secFetchSite === 'cross-site' && !req.headers.origin) {
      return res.status(403).json({ error: 'Cross-site request not allowed' });
    }

    const engineTarget = getEngineTarget();
    const rawUrl = typeof req.query?.url === 'string' ? req.query.url.trim() : '';
    if (!isAllowedProxyTarget(rawUrl, req, engineTarget)) {
      return res.status(400).json({ error: 'Invalid or blocked stream url' });
    }
    const normalizedUrl = new URL(rawUrl).toString();

    const upstreamHeaders = {
      'User-Agent': BROWSER_UA,
      Accept: '*/*',
    };
    const rawRange = typeof req.headers.range === 'string' ? req.headers.range.trim() : '';
    if (rawRange && rawRange.length <= 128 && SAFE_RANGE_RE.test(rawRange)) {
      upstreamHeaders.Range = rawRange;
    }

    const clientAbort = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) clientAbort.abort();
    };
    res.on?.('close', onClose);

    let upstreamRes = null;
    try {
      const fetched = await fetchWithValidatedRedirects(normalizedUrl, req, upstreamHeaders, clientAbort.signal, engineTarget);
      upstreamRes = fetched.upstreamRes;
      const finalUrl = fetched.finalUrl;

      if (clientAbort.signal.aborted || res.writableEnded || res.destroyed) {
        return;
      }

      const rawStatus = Number(upstreamRes.status);
      const status = Number.isInteger(rawStatus) && rawStatus >= 200 && rawStatus <= 599 ? rawStatus : 502;

      setDefensiveHeaders(res, finalUrl);

      // Non-2xx status: forward exact HTTP status (403/404/410/500/503) so hls.js failover reacts properly
      if (status < 200 || status >= 300) {
        releaseResponse(upstreamRes);
        upstreamRes = null;
        return res.status(status).type('text/plain; charset=utf-8').send(`Upstream HTTP ${status}`);
      }

      const contentEncoding = stripHeaderNewlines(upstreamRes.headers?.get?.('content-encoding') || '');
      const rawContentLength = upstreamRes.headers?.get?.('content-length');
      const contentLength =
        rawContentLength !== null && rawContentLength !== undefined && rawContentLength !== ''
          ? Number(rawContentLength)
          : NaN;

      if (!contentEncoding && Number.isFinite(contentLength) && contentLength > maxBytes) {
        releaseResponse(upstreamRes);
        upstreamRes = null;
        return res.status(413).json({ error: 'Upstream response exceeds proxy size limit' });
      }

      res.status(status);
      res.setHeader('Content-Type', sanitizeProxyContentType(upstreamRes.headers?.get?.('content-type')));

      // Only pass Content-Length when upstream was not transparently decompressed by fetch
      if (!contentEncoding && Number.isFinite(contentLength) && contentLength >= 0) {
        res.setHeader('Content-Length', String(Math.floor(contentLength)));
      }

      const contentRange = stripHeaderNewlines(upstreamRes.headers?.get?.('content-range') || '');
      if (contentRange && SAFE_CONTENT_RANGE_RE.test(contentRange)) {
        res.setHeader('Content-Range', contentRange);
      }

      const acceptRanges = stripHeaderNewlines(upstreamRes.headers?.get?.('accept-ranges') || '').toLowerCase();
      if (acceptRanges === 'bytes' || acceptRanges === 'none') {
        res.setHeader('Accept-Ranges', acceptRanges);
      }

      const ageHeader = stripHeaderNewlines(upstreamRes.headers?.get?.('age') || '');
      if (/^\d+(?:\.\d+)?$/.test(ageHeader)) {
        res.setHeader('Age', ageHeader);
      }

      // Stream response body with byte cap & backpressure
      const body = upstreamRes.body;
      let totalBytes = 0;

      if (body && typeof body[Symbol.asyncIterator] === 'function') {
        for await (const chunk of body) {
          if (clientAbort.signal.aborted || res.destroyed || res.writableEnded) return;
          const buf = toBuffer(chunk);
          if (buf.length === 0) continue;
          totalBytes += buf.length;
          if (totalBytes > maxBytes) {
            clientAbort.abort();
            releaseResponse(upstreamRes);
            upstreamRes = null;
            if (!res.writableEnded && !res.destroyed) {
              if (typeof res.destroy === 'function') res.destroy();
              else res.end();
            }
            return;
          }
          if (res.write(buf) === false) {
            await waitForDrain(res, clientAbort.signal);
            if (clientAbort.signal.aborted || res.destroyed || res.writableEnded) return;
          }
        }
        if (!res.writableEnded && !res.destroyed) res.end();
        return;
      }

      if (body && typeof body.getReader === 'function') {
        const reader = body.getReader();
        try {
          while (true) {
            if (clientAbort.signal.aborted || res.destroyed || res.writableEnded) {
              await reader.cancel().catch(() => {});
              return;
            }
            const { done, value } = await reader.read();
            if (done) break;
            const buf = toBuffer(value);
            if (buf.length === 0) continue;
            totalBytes += buf.length;
            if (totalBytes > maxBytes) {
              clientAbort.abort();
              await reader.cancel().catch(() => {});
              releaseResponse(upstreamRes);
              upstreamRes = null;
              if (!res.writableEnded && !res.destroyed) {
                if (typeof res.destroy === 'function') res.destroy();
                else res.end();
              }
              return;
            }
            if (res.write(buf) === false) {
              await waitForDrain(res, clientAbort.signal);
              if (clientAbort.signal.aborted || res.destroyed || res.writableEnded) {
                await reader.cancel().catch(() => {});
                return;
              }
            }
          }
        } finally {
          reader.releaseLock?.();
        }
        if (!res.writableEnded && !res.destroyed) res.end();
        return;
      }

      // Fallback for non-streaming mock responses
      let buf;
      if (typeof upstreamRes.arrayBuffer === 'function') {
        buf = Buffer.from(await upstreamRes.arrayBuffer());
      } else if (typeof upstreamRes.text === 'function') {
        buf = Buffer.from(await upstreamRes.text(), 'utf-8');
      } else {
        buf = Buffer.alloc(0);
      }

      if (clientAbort.signal.aborted || res.destroyed || res.writableEnded) return;
      if (buf.length > maxBytes) {
        if (!res.writableEnded && !res.destroyed) {
          if (typeof res.destroy === 'function') res.destroy();
          else res.end();
        }
        return;
      }
      res.end(buf);
    } catch (err) {
      if (clientAbort.signal.aborted || res.writableEnded || res.destroyed) return;

      if (res.headersSent) {
        if (typeof res.destroy === 'function') res.destroy();
        else res.end();
        return;
      }

      if (err?.code === 'ERR_BLOCKED_URL') {
        return res.status(400).json({ error: 'Invalid or blocked stream url' });
      }
      if (err?.code === 'ERR_TOO_MANY_REDIRECTS') {
        return res.status(502).json({ error: 'Upstream stream had too many redirects' });
      }
      if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
        return res.status(504).json({ error: 'Upstream stream timed out' });
      }
      return res.status(502).json({ error: 'Upstream stream unreachable' });
    } finally {
      if (upstreamRes) {
        releaseResponse(upstreamRes);
      }
      res.removeListener?.('close', onClose);
    }
  }));

  return router;
}

export const hlsProxyRouter = createHlsProxyRouter();
