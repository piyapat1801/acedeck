// ── Node 16+ Fetch Polyfill, Body-Scoped Timeouts, Bounded Readers & Safe External Fetch ──
// Node 18+ has global fetch; Node 16 falls back to node-fetch@2.

import { createRequire } from 'node:module';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isBlockedIpAddress, isIpLiteral, isValidExternalHttpUrl } from './validation.mjs';

const require = createRequire(import.meta.url);

let _fetch;
if (typeof globalThis.fetch === 'function') {
  _fetch = globalThis.fetch;
} else {
  _fetch = require('node-fetch');
}

const CLEANUP_SYM = Symbol('fetchCleanup');
const CONTROLLER_SYM = Symbol('fetchController');
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function makeAbortError(message = 'The operation was aborted') {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function makeBlockedUrlError(targetUrl) {
  const err = new Error(`Blocked external URL: ${targetUrl}`);
  err.code = 'ERR_BLOCKED_URL';
  return err;
}

function makeBodyTooLargeError(maxBytes) {
  const err = new Error(`Response body exceeds limit of ${maxBytes} bytes`);
  err.code = 'ERR_BODY_TOO_LARGE';
  return err;
}

export async function defaultLookupHost(hostname) {
  return dnsLookup(hostname, { all: true, verbatim: true });
}

/**
 * Resolve domain hostnames via DNS and reject any target whose resolved IP(s)
 * include metadata, link-local, unspecified, or IPv4-mapped blocked addresses.
 * Skips DNS lookup for IP literals (already validated by isValidExternalHttpUrl)
 * or when `lookupHost` is null/disabled (e.g. mocked fetch unit tests).
 */
export async function assertSafeResolvedHost(urlStr, lookupHost, signal = null, checkAddress = null) {
  if (!lookupHost) return;
  if (signal?.aborted) {
    throw makeAbortError();
  }
  let host;
  try {
    const u = new URL(String(urlStr || '').trim());
    host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  } catch {
    throw makeBlockedUrlError(urlStr);
  }
  if (!host) {
    throw makeBlockedUrlError(urlStr);
  }
  if (isIpLiteral(host)) {
    if (isBlockedIpAddress(host) || (checkAddress && checkAddress(host) === false)) {
      throw makeBlockedUrlError(urlStr);
    }
    return;
  }

  let records;
  try {
    records = await lookupHost(host);
  } catch (err) {
    if (err?.code === 'ERR_BLOCKED_URL') throw err;
    return;
  }

  if (signal?.aborted) {
    throw makeAbortError();
  }

  const list = Array.isArray(records) ? records : records ? [records] : [];
  for (const rec of list) {
    const addr = typeof rec === 'string' ? rec : rec?.address;
    if (
      typeof addr === 'string' &&
      addr.trim() &&
      (isBlockedIpAddress(addr) || (checkAddress && checkAddress(addr) === false))
    ) {
      throw makeBlockedUrlError(urlStr);
    }
  }
}

function stripSensitiveHeaders(headers) {
  if (!headers) return headers;
  const out = {};
  if (typeof headers.forEach === 'function') {
    headers.forEach((v, k) => {
      if (!/^(authorization|proxy-authorization|cookie)$/i.test(k)) out[k] = v;
    });
    return out;
  }
  for (const [k, v] of Object.entries(headers)) {
    if (!/^(authorization|proxy-authorization|cookie)$/i.test(k)) out[k] = v;
  }
  return out;
}

function wrapBodyMethod(res, methodName, cleanup) {
  if (typeof res?.[methodName] !== 'function') return;
  const orig = res[methodName].bind(res);
  try {
    Object.defineProperty(res, methodName, {
      configurable: true,
      writable: true,
      enumerable: false,
      value: async (...args) => {
        try {
          return await orig(...args);
        } finally {
          cleanup();
        }
      },
    });
  } catch {
    // Fallback if response object is frozen
  }
}

/**
 * Release any active timeout/abort listener and cancel an unread response body.
 */
export function releaseResponse(res) {
  if (!res) return;
  try {
    res[CLEANUP_SYM]?.();
  } catch {}
  try {
    if (res.body && !res.bodyUsed) {
      if (typeof res.body.cancel === 'function') {
        res.body.cancel().catch(() => {});
      } else if (typeof res.body.destroy === 'function') {
        res.body.destroy();
      }
    }
  } catch {}
}

/**
 * Read a fetch Response body as UTF-8 text with a hard byte cap.
 * Keeps timeout/abort active through the full body read and always releases timers/listeners.
 * - `truncate: false` (default): aborts and throws ERR_BODY_TOO_LARGE if body exceeds `maxBytes`.
 * - `truncate: true`: cleanly caps at `maxBytes` and aborts remaining stream (for live TS/HLS probes).
 */
export async function readResponseTextWithLimit(res, maxBytes, { truncate = false } = {}) {
  const controller = res?.[CONTROLLER_SYM];
  try {
    const clHeader = res?.headers?.get?.('content-length');
    const contentLength =
      clHeader !== null && clHeader !== undefined && clHeader !== '' ? Number(clHeader) : NaN;
    if (!truncate && Number.isFinite(contentLength) && contentLength > maxBytes) {
      controller?.abort();
      throw makeBodyTooLargeError(maxBytes);
    }

    if (res?.body && typeof res.body[Symbol.asyncIterator] === 'function') {
      const chunks = [];
      let total = 0;
      let capped = false;
      let overflowed = false;
      try {
        for await (const chunk of res.body) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          const remaining = maxBytes - total;
          if (buf.length > remaining) {
            if (truncate) {
              if (remaining > 0) {
                chunks.push(buf.subarray(0, remaining));
                total += remaining;
              }
              capped = true;
              break;
            }
            overflowed = true;
            break;
          }
          chunks.push(buf);
          total += buf.length;
          if (truncate && total >= maxBytes) {
            capped = true;
            break;
          }
        }
      } catch (readErr) {
        if (!capped && !overflowed) throw readErr;
      }

      if (overflowed) {
        controller?.abort();
        throw makeBodyTooLargeError(maxBytes);
      }
      if (capped) {
        controller?.abort();
      }
      return Buffer.concat(chunks).toString('utf-8');
    }

    if (res?.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const chunks = [];
      let total = 0;
      let capped = false;
      let overflowed = false;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const buf = Buffer.isBuffer(value) ? value : Buffer.from(value);
          const remaining = maxBytes - total;
          if (buf.length > remaining) {
            if (truncate) {
              if (remaining > 0) {
                chunks.push(buf.subarray(0, remaining));
                total += remaining;
              }
              capped = true;
              break;
            }
            overflowed = true;
            break;
          }
          chunks.push(buf);
          total += buf.length;
          if (truncate && total >= maxBytes) {
            capped = true;
            break;
          }
        }
      } catch (readErr) {
        if (!capped && !overflowed) throw readErr;
      } finally {
        if (capped || overflowed) {
          await reader.cancel().catch(() => {});
        }
      }

      if (overflowed) {
        controller?.abort();
        throw makeBodyTooLargeError(maxBytes);
      }
      if (capped) {
        controller?.abort();
      }
      return Buffer.concat(chunks).toString('utf-8');
    }

    // Fallback for minimal mock responses without a streaming body
    const text = await res.text();
    const rawBuf = Buffer.from(text, 'utf-8');
    if (rawBuf.length > maxBytes) {
      if (truncate) return rawBuf.subarray(0, maxBytes).toString('utf-8');
      throw makeBodyTooLargeError(maxBytes);
    }
    return text;
  } finally {
    releaseResponse(res);
  }
}

export async function readResponseJsonWithLimit(res, maxBytes) {
  const text = await readResponseTextWithLimit(res, maxBytes, { truncate: false });
  return JSON.parse(text);
}

/**
 * Factory creating timeout-bound and redirect-validating fetch helpers over a given fetch impl.
 * Exported for deterministic in-memory unit testing without network sockets.
 */
export function createFetchHelpers(fetchImpl, helperOptions = {}) {
  const lookupHost =
    helperOptions.lookupHost !== undefined
      ? helperOptions.lookupHost
      : (fetchImpl === _fetch ? defaultLookupHost : null);
  /**
   * Run a fetch with a bounded timeout and parent AbortSignal that BOTH remain active
   * through response body consumption (not cleared prematurely when headers arrive).
   */
  async function fetchWithTimeout(url, options = {}, timeoutMs = 10000) {
    const controller = new AbortController();
    let cleaned = false;

    const onParentAbort = () => {
      controller.abort();
      cleanup();
    };

    const timer = setTimeout(() => {
      controller.abort();
      cleanup();
    }, timeoutMs);
    if (timer.unref) timer.unref();

    function cleanup() {
      if (cleaned) return;
      cleaned = true;
      clearTimeout(timer);
      options.signal?.removeEventListener?.('abort', onParentAbort);
    }

    if (options.signal) {
      if (options.signal.aborted) {
        cleanup();
        controller.abort();
        throw makeAbortError();
      } else {
        options.signal.addEventListener?.('abort', onParentAbort, { once: true });
      }
    }

    let res;
    try {
      res = await fetchImpl(url, { ...options, signal: controller.signal });
    } catch (err) {
      cleanup();
      throw err;
    }

    // Keep timer + parent abort active until body is consumed or response is released
    try {
      res[CLEANUP_SYM] = cleanup;
      res[CONTROLLER_SYM] = controller;
    } catch {}
    wrapBodyMethod(res, 'text', cleanup);
    wrapBodyMethod(res, 'json', cleanup);
    wrapBodyMethod(res, 'arrayBuffer', cleanup);
    wrapBodyMethod(res, 'blob', cleanup);
    wrapBodyMethod(res, 'bytes', cleanup);
    wrapBodyMethod(res, 'buffer', cleanup);

    return res;
  }

  /**
   * Fetch an external HTTP(S) URL safely:
   * - Validates initial URL against SSRF/metadata/link-local/unspecified blocklist.
   * - Uses `redirect: 'manual'` and validates every `Location` hop (max 5 hops).
   * - Strips sensitive auth/cookie headers on cross-origin redirects.
   * - Enforces a single overall timeout budget across redirects AND body read.
   */
  async function safeFetchExternal(url, options = {}, timeoutMs = 10000, maxRedirects = 5) {
    if (!isValidExternalHttpUrl(url)) {
      throw makeBlockedUrlError(url);
    }

    let currentUrl = String(url).trim();
    await assertSafeResolvedHost(currentUrl, lookupHost, options.signal);
    let currentOptions = { ...options };
    const deadline = Date.now() + timeoutMs;

    for (let hop = 0; hop <= maxRedirects; hop++) {
      if (options.signal?.aborted) {
        throw makeAbortError();
      }
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        throw makeAbortError('Request timed out');
      }

      const res = await fetchWithTimeout(
        currentUrl,
        { ...currentOptions, redirect: 'manual' },
        remainingMs
      );

      if (!REDIRECT_STATUSES.has(res.status)) {
        return res;
      }

      const location = res.headers?.get?.('location');
      if (!location) {
        return res;
      }

      releaseResponse(res);

      if (hop >= maxRedirects) {
        const err = new Error(`Too many redirects (max ${maxRedirects})`);
        err.code = 'ERR_TOO_MANY_REDIRECTS';
        throw err;
      }

      let nextUrl;
      try {
        nextUrl = new URL(location, currentUrl).toString();
      } catch {
        throw makeBlockedUrlError(location);
      }

      if (!isValidExternalHttpUrl(nextUrl)) {
        throw makeBlockedUrlError(nextUrl);
      }
      await assertSafeResolvedHost(nextUrl, lookupHost, options.signal);

      const prevOrigin = new URL(currentUrl).origin;
      const nextOrigin = new URL(nextUrl).origin;
      if (prevOrigin !== nextOrigin && currentOptions.headers) {
        currentOptions = {
          ...currentOptions,
          headers: stripSensitiveHeaders(currentOptions.headers),
        };
      }

      const method = String(currentOptions.method || 'GET').toUpperCase();
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method !== 'GET' && method !== 'HEAD')) {
        const { body: _ignoredBody, ...rest } = currentOptions;
        currentOptions = { ...rest, method: 'GET' };
      }

      currentUrl = nextUrl;
    }

    const err = new Error(`Too many redirects (max ${maxRedirects})`);
    err.code = 'ERR_TOO_MANY_REDIRECTS';
    throw err;
  }

  return {
    fetchWithTimeout,
    safeFetchExternal,
    releaseResponse,
    readResponseTextWithLimit,
    readResponseJsonWithLimit,
  };
}

const defaultHelpers = createFetchHelpers(_fetch);
export const fetchWithTimeout = defaultHelpers.fetchWithTimeout;
export const safeFetchExternal = defaultHelpers.safeFetchExternal;
export { _fetch as fetch };
