// ── AceDeck Aggregator — Multi-Source Fetcher, HTML/M3U/JSON Extractors & Multi-Engine Live Search ──

import {
  fetchWithTimeout,
  safeFetchExternal,
  releaseResponse,
  readResponseJsonWithLimit,
} from './fetch-polyfill.mjs';
import { isValidExternalHttpUrl } from './validation.mjs';

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SOURCE_TIMEOUT = 15_000;
const MULTI_KEYWORD_SOURCE_TIMEOUT = 35_000;
const PER_ATTEMPT_TIMEOUT = 8_000;
const MAX_M3U_BYTES = 10 * 1024 * 1024;
const MAX_JSON_BYTES = 10 * 1024 * 1024;
const MAX_HTML_BYTES = 5 * 1024 * 1024;
const MAX_SEARCH_BYTES = 5 * 1024 * 1024;
const MAX_JSON_DEPTH = 32;
const MAX_CONCURRENT_SOURCES = 5;
const MAX_CONCURRENT_PER_HOST = 2;
const HEX40_EXACT = /^[a-fA-F0-9]{40}$/;
const MAX_AGGREGATOR_REDIRECTS = 5;
const MAX_AGGREGATOR_BYTES = 10 * 1024 * 1024; // 10 MB cap (fits large IPTV M3Us, prevents OOM)

function getSourceHostname(source) {
  try {
    return new URL(String(source?.url || '')).hostname.toLowerCase() || '__unknown__';
  } catch {
    return '__unknown__';
  }
}

const utf8Decoder = new TextDecoder('utf-8');
const utf8Encoder = new TextEncoder();

function toUint8Array(chunk) {
  if (chunk instanceof Uint8Array) return chunk;
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
  if (ArrayBuffer.isView(chunk)) return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  if (typeof chunk === 'string') return utf8Encoder.encode(chunk);
  return new Uint8Array(0);
}

async function readBoundedText(res, maxBytes) {
  try {
    if (res.body && typeof res.body[Symbol.asyncIterator] === 'function') {
      const chunks = [];
      let total = 0;
      let capped = false;
      try {
        for await (const chunk of res.body) {
          const buf = toUint8Array(chunk);
          const remaining = maxBytes - total;
          if (buf.byteLength > remaining) {
            if (remaining > 0) {
              chunks.push(buf.subarray(0, remaining));
              total += remaining;
            }
            capped = true;
            break;
          }
          chunks.push(buf);
          total += buf.byteLength;
        }
      } catch (readErr) {
        if (!capped) throw readErr;
      }
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const c of chunks) {
        merged.set(c, offset);
        offset += c.byteLength;
      }
      return { text: utf8Decoder.decode(merged), capped };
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
          if (buf.byteLength > remaining) {
            if (remaining > 0) {
              chunks.push(buf.subarray(0, remaining));
              total += remaining;
            }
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
        }
        reader.releaseLock?.();
      }
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const c of chunks) {
        merged.set(c, offset);
        offset += c.byteLength;
      }
      return { text: utf8Decoder.decode(merged), capped };
    }
    if (typeof res.arrayBuffer === 'function') {
      const ab = await res.arrayBuffer();
      const bytes = new Uint8Array(ab);
      const capped = bytes.byteLength > maxBytes;
      return { text: utf8Decoder.decode(capped ? bytes.subarray(0, maxBytes) : bytes), capped };
    }
    const text = await res.text();
    const bytes = utf8Encoder.encode(text);
    const capped = bytes.byteLength > maxBytes;
    return { text: capped ? utf8Decoder.decode(bytes.subarray(0, maxBytes)) : text, capped };
  } finally {
    releaseResponse(res);
  }
}

/**
 * SSRF-safe bounded external HTTP(S) text fetcher with per-hop redirect validation,
 * cross-origin auth header stripping, and body-scoped timeout via safeFetchExternal.
 */
export async function fetchSafeExternal(
  initialUrl,
  { signal = null, headers = {}, timeoutMs = SOURCE_TIMEOUT, maxBytes = MAX_AGGREGATOR_BYTES } = {}
) {
  if (signal?.aborted) {
    const abortErr = new Error('Aborted');
    abortErr.name = 'AbortError';
    throw abortErr;
  }

  const targetUrl = String(initialUrl || '').trim();
  if (!isValidExternalHttpUrl(targetUrl)) {
    return {
      ok: false,
      blocked: true,
      status: 400,
      statusText: 'Invalid or blocked source URL',
      headers: null,
      body: '',
      capped: false,
      finalUrl: targetUrl,
    };
  }

  let res;
  try {
    res = await safeFetchExternal(
      targetUrl,
      { ...(signal ? { signal } : {}), headers },
      timeoutMs,
      MAX_AGGREGATOR_REDIRECTS
    );
  } catch (err) {
    if (err?.code === 'ERR_BLOCKED_URL') {
      return {
        ok: false,
        blocked: true,
        status: 400,
        statusText: err.message || 'Invalid or blocked redirect URL',
        headers: null,
        body: '',
        capped: false,
        finalUrl: targetUrl,
      };
    }
    if (err?.code === 'ERR_TOO_MANY_REDIRECTS') {
      return {
        ok: false,
        blocked: false,
        status: 302,
        statusText: 'Too many redirects',
        headers: null,
        body: '',
        capped: false,
        finalUrl: targetUrl,
      };
    }
    throw err;
  }

  const finalUrl = res.url || targetUrl;
  if (!res.ok) {
    releaseResponse(res);
    return {
      ok: false,
      blocked: false,
      status: res.status,
      statusText: res.statusText || '',
      headers: res.headers,
      body: '',
      capped: false,
      finalUrl,
    };
  }

  const { text, capped } = await readBoundedText(res, maxBytes);
  return {
    ok: true,
    blocked: false,
    status: res.status,
    statusText: res.statusText || '',
    headers: res.headers,
    body: text,
    capped,
    finalUrl,
  };
}

const DEFAULT_DISCOVER_API_URL = 'https://api.acestream.me/search?api_version=1.0&api_key=test_api_key';
const DEFAULT_DISCOVER_HTML_URL = 'https://search-ace.stream/';

// Short-lived per-engine token cache for local Ace Stream Engine Search API
const engineTokenCache = new Map();
const ENGINE_TOKEN_TTL_MS = 2 * 60 * 1000;

// Obvious non-stream static asset / promo URLs sometimes injected in community M3Us
const NON_STREAM_HTTP_RE = /\.(?:jpg|jpeg|png|gif|webp|svg|ico|pdf|zip|rar|txt|html?|css|js)(?:[?#]|$)|\/tutorial|github\.com\/[^/]+\/[^/]+\/raw\/.+\.mp4(?:[?#]|$)/i;

// Generic UI button/link labels that should never be treated as channel names in HTML extraction
const GENERIC_HTML_LABELS = new Set([
  'play',
  'play channel',
  'watch',
  'watch now',
  'copy',
  'copy id',
  'link',
  'open',
  'stream',
  'acestream',
  'download',
  'click here',
  'share',
  'info',
]);

/**
 * Fetch all enabled sources with bounded concurrency (global pool + per-host cap).
 * Never crashes if a source is down. Returns per-source status.
 */
export async function fetchAllSources(sources, options = {}) {
  const enabled = (Array.isArray(sources) ? sources : []).filter(s => s && typeof s === 'object' && s.enabled);
  if (enabled.length === 0) {
    return { results: [], extracted: [] };
  }

  const fetcher = typeof options.fetcher === 'function' ? options.fetcher : fetchSingleSource;
  const maxConcurrent = Math.max(1, Number(options.maxConcurrent) || MAX_CONCURRENT_SOURCES);
  const maxPerHost = Math.max(1, Number(options.maxPerHost) || MAX_CONCURRENT_PER_HOST);

  const pending = enabled.map((source, idx) => ({
    source,
    idx,
    host: getSourceHostname(source),
  }));
  const settled = new Array(enabled.length);
  const inFlightByHost = new Map();
  let inFlightTotal = 0;
  let completed = 0;

  await new Promise((resolve) => {
    function schedule() {
      if (completed === enabled.length) {
        resolve();
        return;
      }

      while (inFlightTotal < maxConcurrent && pending.length > 0) {
        const pickIdx = pending.findIndex(
          entry => (inFlightByHost.get(entry.host) || 0) < maxPerHost
        );
        if (pickIdx === -1) break;

        const [entry] = pending.splice(pickIdx, 1);
        inFlightTotal++;
        inFlightByHost.set(entry.host, (inFlightByHost.get(entry.host) || 0) + 1);

        Promise.resolve()
          .then(() => fetcher(entry.source))
          .then(
            value => {
              settled[entry.idx] = { status: 'fulfilled', value };
            },
            reason => {
              settled[entry.idx] = { status: 'rejected', reason };
            }
          )
          .finally(() => {
            inFlightTotal--;
            const nextHostCount = (inFlightByHost.get(entry.host) || 1) - 1;
            if (nextHostCount <= 0) inFlightByHost.delete(entry.host);
            else inFlightByHost.set(entry.host, nextHostCount);
            completed++;
            schedule();
          });
      }
    }

    schedule();
  });

  const results = [];
  const allExtracted = [];

  for (let i = 0; i < settled.length; i++) {
    const s = settled[i];
    const src = enabled[i];

    if (s.status === 'fulfilled') {
      results.push({
        sourceId: src.id,
        status: s.value.status,
        extractedCount: s.value.items.length,
        error: s.value.error || undefined,
      });
      for (const item of s.value.items) {
        allExtracted.push({ ...item, sourceId: src.id });
      }
    } else {
      results.push({
        sourceId: src.id,
        status: 'error',
        extractedCount: 0,
        error: String(s.reason),
      });
    }
  }

  return { results, extracted: allExtracted };
}

/**
 * Fetch a single source by type.
 */
async function fetchSingleSource(source) {
  const controller = new AbortController();
  const hasKeywords = Array.isArray(source.keywords) && source.keywords.length > 0;
  const timeoutMs = hasKeywords ? MULTI_KEYWORD_SOURCE_TIMEOUT : SOURCE_TIMEOUT;
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  if (timeout.unref) timeout.unref();

  try {
    switch (source.type) {
      case 'm3u':           return await fetchM3U(source, controller.signal);
      case 'json':          return await fetchJSON(source, controller.signal);
      case 'html':          return await fetchHTML(source, controller.signal);
      case 'search':        return await fetchSearch(source, controller.signal);
      case 'acestream-api': return await fetchAceStreamApi(source, controller.signal);
      default: return { status: 'error', items: [], error: `Unknown type: ${source.type}` };
    }
  } catch (err) {
    if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
      return { status: 'timeout', items: [], error: 'Request timed out' };
    }
    return { status: 'error', items: [], error: String(err?.message || err) };
  } finally {
    clearTimeout(timeout);
  }
}

/* ── Shared Mirror Helper ── */

function getUrlsWithMirrors(source) {
  const url = typeof source === 'string' ? source : source.url;
  const mirrorUrls = typeof source === 'object' && Array.isArray(source.mirrorUrls) ? source.mirrorUrls : [];
  return [url, ...mirrorUrls].filter(Boolean);
}

/* ── M3U / M3U8 Hybrid Parser (acestream + HLS, with mirrorUrls fallback) ── */

async function fetchM3U(source, signal) {
  const urlsToTry = getUrlsWithMirrors(source);
  const perTryTimeout = urlsToTry.length > 1 ? PER_ATTEMPT_TIMEOUT : SOURCE_TIMEOUT;
  let lastError = 'All mirrors failed';
  let sawTimeout = false;

  for (const tryUrl of urlsToTry) {
    try {
      const res = await fetchSafeExternal(tryUrl, {
        signal,
        headers: { 'User-Agent': BROWSER_UA },
        timeoutMs: perTryTimeout,
        maxBytes: MAX_M3U_BYTES,
      });

      if (res.blocked) {
        lastError = res.statusText || 'Invalid or blocked redirect URL';
        continue;
      }
      if (!res.ok) {
        lastError = detectCloudflare(res) ? `HTTP ${res.status} Cloudflare` : `HTTP ${res.status} ${res.statusText || ''}`.trim();
        continue;
      }

      const items = parseM3UText(res.body);
      return { status: 'ok', items };
    } catch (err) {
      if (signal?.aborted) throw err;
      if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
        sawTimeout = true;
        lastError = 'Request timed out';
      } else {
        lastError = String(err?.message || err);
      }
    }
  }

  return { status: sawTimeout ? 'timeout' : 'error', items: [], error: lastError };
}

function validHttpUrl(val) {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  if (/^https?:\/\/\S+$/i.test(trimmed)) return trimmed;
  return undefined;
}

/** Extract display name from an #EXTINF line without breaking on commas inside quotes or channel names */
function extractExtInfName(line) {
  let inQuotes = false;
  let splitIdx = -1;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === ',' && !inQuotes) {
      splitIdx = i;
      break;
    }
  }
  if (splitIdx < 0) return '';
  const candidate = line.slice(splitIdx + 1).trim();
  // Guard against malformed lines with unclosed quotes where attribute markup bled into the name
  if (/(?:group-title|tvg-name|http-user-agent)="[^"]*$/i.test(candidate)) {
    const lastComma = candidate.lastIndexOf(',');
    return lastComma >= 0 ? candidate.slice(lastComma + 1).trim() : candidate;
  }
  return candidate;
}

export function parseM3UText(text) {
  const items = [];
  const lines = String(text || '').split(/\r?\n/);
  let currentName = '';
  let currentTags = [];
  let currentLogo = undefined;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();

    if (line.startsWith('#EXTINF')) {
      currentName = extractExtInfName(line);

      const tvgMatch = line.match(/tvg-name="([^"]+)"/i);
      if (tvgMatch && tvgMatch[1].trim() && !/http-user-agent|group-title=/i.test(tvgMatch[1])) {
        // Prefer display name after comma if tvg-name is empty or looks like an ID without spaces while display name is richer
        if (!currentName || tvgMatch[1].trim().length >= currentName.length * 0.6) {
          currentName = tvgMatch[1].trim();
        }
      }

      const groupMatch = line.match(/group-title="([^"]+)"/i);
      currentTags = groupMatch ? [groupMatch[1]] : [];

      const logoMatch = line.match(/tvg-logo="([^"]+)"/i);
      currentLogo = logoMatch ? validHttpUrl(logoMatch[1]) : undefined;
      continue;
    }

    const aceMatch = line.match(/acestream:\/\/([a-fA-F0-9]{40})/);
    if (aceMatch) {
      items.push({ cid: aceMatch[1].toLowerCase(), name: currentName || aceMatch[1], tags: currentTags, protocol: 'acestream', logoUrl: currentLogo });
      currentName = ''; currentTags = []; currentLogo = undefined;
      continue;
    }

    const getStreamMatch = line.match(/\/ace\/(?:getstream|manifest\.m3u8)\?(?:[^#\s]*&)?(id|infohash)=([a-fA-F0-9]{40})/i);
    if (getStreamMatch) {
      const kind = getStreamMatch[1].toLowerCase() === 'infohash' ? 'infohash' : 'content_id';
      const cid = getStreamMatch[2].toLowerCase();
      items.push({ cid, name: currentName || cid, tags: currentTags, protocol: 'acestream', streamKind: kind, logoUrl: currentLogo });
      currentName = ''; currentTags = []; currentLogo = undefined;
      continue;
    }

    const rawMatch = line.match(/^([a-fA-F0-9]{40})$/);
    if (rawMatch) {
      items.push({ cid: rawMatch[1].toLowerCase(), name: currentName || rawMatch[1], tags: currentTags, protocol: 'acestream', logoUrl: currentLogo });
      currentName = ''; currentTags = []; currentLogo = undefined;
      continue;
    }

    if ((line.startsWith('http://') || line.startsWith('https://')) && !/\/ace\/(?:getstream|manifest\.m3u8)(?:[?#]|$)/i.test(line)) {
      if (!NON_STREAM_HTTP_RE.test(line)) {
        items.push({ streamUrl: line, name: currentName || line, tags: currentTags, protocol: 'hls', logoUrl: currentLogo });
      }
      currentName = ''; currentTags = []; currentLogo = undefined;
      continue;
    }
  }

  return items;
}

/* ── JSON Feed Parser (with mirrorUrls fallback) ── */

async function fetchJSON(source, signal) {
  const urlsToTry = getUrlsWithMirrors(source);
  const perTryTimeout = urlsToTry.length > 1 ? PER_ATTEMPT_TIMEOUT : SOURCE_TIMEOUT;
  let lastError = 'All mirrors failed';
  let sawTimeout = false;

  for (const tryUrl of urlsToTry) {
    try {
      const res = await fetchSafeExternal(tryUrl, {
        signal,
        headers: { 'User-Agent': BROWSER_UA, 'Accept': 'application/json' },
        timeoutMs: perTryTimeout,
        maxBytes: MAX_JSON_BYTES,
      });
      if (res.blocked) {
        lastError = res.statusText || 'Invalid or blocked redirect URL';
        continue;
      }
      if (!res.ok) {
        lastError = detectCloudflare(res) ? `HTTP ${res.status} Cloudflare` : `HTTP ${res.status} ${res.statusText || ''}`.trim();
        continue;
      }
      if (res.capped) {
        lastError = 'JSON response exceeded size limit';
        continue;
      }
      const data = JSON.parse(res.body);
      const items = extractFromJSON(data);
      return { status: 'ok', items };
    } catch (err) {
      if (signal?.aborted) throw err;
      if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
        sawTimeout = true;
        lastError = 'Request timed out';
      } else {
        lastError = String(err?.message || err);
      }
    }
  }

  return { status: sawTimeout ? 'timeout' : 'error', items: [], error: lastError };
}

export function extractFromJSON(data, parentKey = '', out = [], depth = 0) {
  if (depth > MAX_JSON_DEPTH || data === null || data === undefined) return out;

  if (Array.isArray(data)) {
    for (let i = 0; i < data.length; i++) {
      const item = data[i];
      if (typeof item === 'object' && item !== null) {
        extractFromJSON(item, parentKey, out, depth + 1);
      } else if (typeof item === 'string' && HEX40_EXACT.test(item)) {
        out.push({ cid: item.toLowerCase(), name: parentKey || item, tags: [], protocol: 'acestream' });
      }
    }
  } else if (typeof data === 'object') {
    // Pass 1: collect scalar fields so nameHint & content_id priority don't depend on key order
    let nameHint = '';
    let contentId = '';
    let infohash = '';
    let fallbackHex = '';
    let logoFound = undefined;
    const nested = [];

    for (const [key, val] of Object.entries(data)) {
      if (typeof val === 'string') {
        if (/name|title|channel|label/i.test(key) && !nameHint) nameHint = val;
        if (/^(logo|icon|tvg_logo|tvgLogo|logoUrl)$/i.test(key)) {
          logoFound = validHttpUrl(val) || logoFound;
        }
        if (HEX40_EXACT.test(val)) {
          const lower = val.toLowerCase();
          if (/^content_?id$/i.test(key)) contentId = lower;
          else if (/^infohash$/i.test(key)) infohash = lower;
          else if (!fallbackHex) fallbackHex = lower;
        }
      } else if (typeof val === 'object' && val !== null) {
        nested.push([key, val]);
      }
    }

    const cidFound = contentId || infohash || fallbackHex;
    const streamKind = !contentId && infohash ? 'infohash' : 'content_id';

    if (cidFound) {
      out.push({ cid: cidFound, name: nameHint || parentKey || cidFound, tags: [], protocol: 'acestream', streamKind, logoUrl: logoFound });
    }

    // Pass 2: recurse into nested objects with resolved nameHint (bounded depth, no spread push)
    for (let i = 0; i < nested.length; i++) {
      const [key, val] = nested[i];
      extractFromJSON(val, nameHint || key, out, depth + 1);
    }
  }

  return out;
}

/* ── Ace Stream Public API Driver ── */

async function fetchAceStreamApi(source, signal) {
  const url = typeof source === 'string' ? source : source.url;
  if (!isValidExternalHttpUrl(url)) {
    return { status: 'error', items: [], error: 'Blocked external URL' };
  }

  const keywords = source.keywords;
  if (Array.isArray(keywords) && keywords.length > 0) {
    return await fetchMultiKeyword(url, keywords, signal, 'json');
  }

  const res = await fetchSafeExternal(url, {
    signal,
    headers: {
      'User-Agent': BROWSER_UA,
      'Accept': 'application/json',
      'Accept-Language': 'en-US,en;q=0.9',
    },
    timeoutMs: SOURCE_TIMEOUT,
    maxBytes: MAX_JSON_BYTES,
  });

  if (res.blocked) {
    return { status: 'error', items: [], error: res.statusText || 'Invalid or blocked redirect URL' };
  }
  if (!res.ok) {
    const errText = detectCloudflare(res) ? `HTTP ${res.status} Cloudflare` : `HTTP ${res.status} ${res.statusText || ''}`.trim();
    return { status: 'error', items: [], error: errText };
  }
  if (res.capped) {
    return { status: 'error', items: [], error: 'JSON response exceeded size limit' };
  }

  const data = JSON.parse(res.body);
  const items = extractAceStreamApiItems(data);
  return { status: 'ok', items };
}

export function buildKeywordQueryUrl(baseUrl, kw) {
  const u = new URL(baseUrl);
  u.searchParams.set('query', kw);
  return u.toString();
}

/**
 * Live search against the public Ace Stream search API.
 * Returns { ok: true, items } or { ok: false, items: [], error }.
 */
function getEnv(key) {
  return typeof process !== 'undefined' && process && process.env ? process.env[key] : undefined;
}

export async function searchAceStreamPublic(query, { signal = null } = {}) {
  const q = String(query || '').trim();
  if (!q) return { ok: false, items: [], error: 'Empty query' };

  const baseUrl = getEnv('ACEDECK_DISCOVER_API_URL') || DEFAULT_DISCOVER_API_URL;
  try {
    const url = buildKeywordQueryUrl(baseUrl, q);
    const res = await fetchSafeExternal(url, {
      ...(signal ? { signal } : {}),
      headers: {
        'User-Agent': BROWSER_UA,
        'Accept': 'application/json',
      },
      timeoutMs: 8000,
      maxBytes: MAX_JSON_BYTES,
    });

    if (res.blocked) {
      return { ok: false, items: [], error: res.statusText || 'Invalid or blocked redirect URL' };
    }
    if (!res.ok) {
      const errText = detectCloudflare(res)
        ? `HTTP ${res.status} Cloudflare`
        : `HTTP ${res.status} ${res.statusText || ''}`.trim();
      return { ok: false, items: [], error: errText };
    }
    if (res.capped) {
      return { ok: false, items: [], error: 'Response exceeded size limit' };
    }

    const data = JSON.parse(res.body);
    const items = extractAceStreamApiItems(data).map(item => ({ ...item, sourceName: 'Ace Stream API' }));
    return { ok: true, items };
  } catch (err) {
    if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
      return { ok: false, items: [], error: 'Request timed out' };
    }
    return { ok: false, items: [], error: String(err?.message || err) };
  }
}

/**
 * Live HTML search against search-ace.stream (different CID index from api.acestream.me).
 * Skipped automatically in isolated mock E2E unless ACEDECK_DISCOVER_HTML_URL is explicitly set.
 */
export async function searchAceStreamHtml(query, { signal = null } = {}) {
  const q = String(query || '').trim();
  if (!q) return { ok: false, items: [], error: 'Empty query', skipped: false };

  // Keep isolated E2E deterministic: if API URL is overridden for testing without HTML override, skip live web call
  if (getEnv('ACEDECK_DISCOVER_API_URL') && !getEnv('ACEDECK_DISCOVER_HTML_URL')) {
    return { ok: false, items: [], error: null, skipped: true };
  }

  const baseUrl = getEnv('ACEDECK_DISCOVER_HTML_URL') || DEFAULT_DISCOVER_HTML_URL;
  try {
    const url = buildKeywordQueryUrl(baseUrl, q);
    const res = await fetchSafeExternal(url, {
      ...(signal ? { signal } : {}),
      headers: {
        'User-Agent': BROWSER_UA,
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      timeoutMs: 7500,
    });

    if (res.blocked) {
      return { ok: false, items: [], error: res.statusText || 'Invalid or blocked redirect URL', skipped: false };
    }
    if (!res.ok) {
      const errText = detectCloudflare(res)
        ? `HTTP ${res.status} Cloudflare`
        : `HTTP ${res.status} ${res.statusText || ''}`.trim();
      return { ok: false, items: [], error: errText, skipped: false };
    }

    const items = extractFromHTMLText(res.body).map(item => ({ ...item, sourceName: 'search-ace.stream' }));
    return { ok: true, items, skipped: false };
  } catch (err) {
    if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
      return { ok: false, items: [], error: 'Request timed out', skipped: false };
    }
    return { ok: false, items: [], error: String(err?.message || err), skipped: false };
  }
}

/** Acquire or return cached API access token for the local Ace Stream Engine */
async function getLocalEngineToken(engineUrl, signal = null) {
  const cached = engineTokenCache.get(engineUrl);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.token;
  }

  const res = await fetchWithTimeout(
    `${engineUrl}/server/api?api_version=3&method=get_api_access_token`,
    { redirect: 'manual', ...(signal ? { signal } : {}) },
    2500
  );
  if (!res.ok) {
    releaseResponse(res);
    return null;
  }
  const data = await readResponseJsonWithLimit(res, MAX_JSON_BYTES).catch(() => null);
  const token = data?.result?.token;
  if (typeof token !== 'string' || !token) return null;

  engineTokenCache.set(engineUrl, { token, expiresAt: Date.now() + ENGINE_TOKEN_TTL_MS });
  return token;
}

/**
 * Live P2P search via the user's running local Ace Stream Engine (/server/api?method=search).
 * Returns live active swarms with infohash, availability, and bitrate.
 */
export async function searchLocalEngine(query, engineUrl, { category = '', pageSize = 40, signal = null } = {}) {
  const q = String(query || '').trim();
  const cat = String(category || '').trim();
  if (!engineUrl || (!q && !cat)) {
    return { ok: false, items: [], error: null, skipped: true };
  }

  try {
    const token = await getLocalEngineToken(engineUrl, signal);
    if (!token) {
      return { ok: false, items: [], error: null, skipped: true };
    }

    const u = new URL(`${engineUrl}/server/api`);
    u.searchParams.set('api_version', '3');
    u.searchParams.set('method', 'search');
    u.searchParams.set('token', token);
    u.searchParams.set('page_size', String(pageSize));
    if (q) u.searchParams.set('query', q);
    if (cat) u.searchParams.set('category', cat);

    const res = await fetchWithTimeout(
      u.toString(),
      { redirect: 'manual', ...(signal ? { signal } : {}) },
      4500
    );
    if (!res.ok) {
      releaseResponse(res);
      return { ok: false, items: [], error: `HTTP ${res.status}`, skipped: false };
    }

    const data = await readResponseJsonWithLimit(res, MAX_JSON_BYTES).catch(() => null);
    if (!data || data.error) {
      return { ok: false, items: [], error: data?.error?.message || 'Engine search unavailable', skipped: false };
    }

    const HEX40 = /^[a-fA-F0-9]{40}$/;
    const groups = Array.isArray(data?.result?.results) ? data.result.results : [];
    const seen = new Set();
    const items = [];

    for (const group of groups) {
      const groupName = typeof group?.name === 'string' ? group.name : '';
      const groupLogo = validHttpUrl(group?.icon || group?.logo);
      const subItems = Array.isArray(group?.items) ? group.items : [group];

      for (const entry of subItems) {
        if (!entry || typeof entry !== 'object' || entry.disabled === true) continue;
        const rawCid = entry.content_id || entry.infohash || '';
        if (!rawCid || !HEX40.test(rawCid)) continue;
        const cid = rawCid.toLowerCase();
        if (seen.has(cid)) continue;

        const avail = typeof entry.availability === 'number' ? entry.availability : null;
        if (avail !== null && avail < 0.2) continue;

        seen.add(cid);
        const isInfohash = !entry.content_id && Boolean(entry.infohash);
        const cats = entry.categories || entry.category || [];
        const tags = Array.isArray(cats) ? cats.filter(Boolean) : [cats].filter(Boolean);
        // Engine search bitrate is in bytes/sec or bits/sec (e.g. 800000 -> ~800 KB/s or 6400 kbps; normalize heuristically to kbps)
        let bitrateKbps = undefined;
        if (typeof entry.bitrate === 'number' && entry.bitrate > 0) {
          bitrateKbps = entry.bitrate > 20_000 ? Math.round(entry.bitrate / 1000) : Math.round(entry.bitrate);
        }

        items.push({
          cid,
          name: entry.name || groupName || cid,
          tags,
          protocol: 'acestream',
          streamKind: isInfohash ? 'infohash' : 'content_id',
          availability: avail,
          bitrateKbps,
          logoUrl: validHttpUrl(entry.icon || entry.logo) || groupLogo,
          sourceName: 'Local Engine',
        });
      }
    }

    return { ok: true, items, skipped: false };
  } catch (err) {
    // Offline engine should be treated cleanly as skipped rather than an error
    const msg = String(err?.message || err);
    const isOffline = /ECONNREFUSED|ENOTFOUND|fetch failed/i.test(msg);
    return { ok: false, items: [], error: isOffline ? null : msg, skipped: isOffline };
  }
}

/**
 * Multi-layer live search across Ace Stream Public API, search-ace.stream, and Local Engine Search API.
 * Deduplicates by CID and reports per-backend status cleanly.
 */
export async function searchMultiSource(query, { engineUrl = null, signal = null } = {}) {
  const [apiRes, htmlRes, engineRes] = await Promise.all([
    searchAceStreamPublic(query, { signal }),
    searchAceStreamHtml(query, { signal }),
    engineUrl
      ? searchLocalEngine(query, engineUrl, { signal })
      : Promise.resolve({ ok: false, items: [], error: null, skipped: true }),
  ]);

  const sources = [
    {
      name: 'Ace Stream API',
      status: apiRes.ok ? 'ok' : 'error',
      count: apiRes.items.length,
      error: apiRes.ok ? undefined : (apiRes.error || undefined),
    },
    {
      name: 'search-ace.stream',
      status: htmlRes.skipped ? 'skipped' : htmlRes.ok ? 'ok' : 'error',
      count: htmlRes.items.length,
      error: !htmlRes.skipped && !htmlRes.ok ? (htmlRes.error || undefined) : undefined,
    },
    {
      name: 'Local Engine',
      status: engineRes.skipped ? 'skipped' : engineRes.ok ? 'ok' : 'error',
      count: engineRes.items.length,
      error: !engineRes.skipped && !engineRes.ok ? (engineRes.error || undefined) : undefined,
    },
  ];

  // Merge in priority order: Local Engine (live active swarms) -> Ace Stream API (has availability) -> search-ace.stream
  const byCid = new Map();
  for (const batch of [engineRes.items, apiRes.items, htmlRes.items]) {
    for (const item of batch || []) {
      const cid = typeof item.cid === 'string' ? item.cid.toLowerCase() : '';
      if (!cid) continue;
      if (!byCid.has(cid)) {
        byCid.set(cid, { ...item, cid });
      } else {
        const existing = byCid.get(cid);
        if (existing.availability == null && typeof item.availability === 'number') {
          existing.availability = item.availability;
        }
        if (existing.bitrateKbps == null && typeof item.bitrateKbps === 'number') {
          existing.bitrateKbps = item.bitrateKbps;
        }
        if (!existing.logoUrl && item.logoUrl) {
          existing.logoUrl = item.logoUrl;
        }
      }
    }
  }

  const anyLiveOk = sources.some(s => s.status === 'ok');
  const firstError = sources.find(s => s.status === 'error')?.error || null;

  return {
    ok: anyLiveOk,
    items: [...byCid.values()],
    sources,
    error: anyLiveOk ? null : (firstError || 'Live search unavailable'),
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
    if (timer.unref) timer.unref();
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

async function fetchMultiKeyword(baseUrl, keywords, signal, mode = 'json') {
  const seen = new Set();
  const allItems = [];
  let succeededCount = 0;
  let nextIdx = 0;

  const workerCount = Math.min(2, keywords.length);

  async function worker() {
    while (nextIdx < keywords.length) {
      if (signal?.aborted) return;
      const kw = keywords[nextIdx++];
      try {
        const kwUrl = buildKeywordQueryUrl(baseUrl, kw);
        const accept =
          mode === 'json'
            ? 'application/json'
            : 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
        const res = await fetchSafeExternal(kwUrl, {
          signal,
          headers: { 'User-Agent': BROWSER_UA, 'Accept': accept },
          timeoutMs: PER_ATTEMPT_TIMEOUT,
          maxBytes: mode === 'json' ? MAX_JSON_BYTES : MAX_HTML_BYTES,
        });
        if (!res.ok) continue;

        let items = [];
        if (mode === 'json') {
          if (res.capped) continue;
          const data = JSON.parse(res.body);
          items = extractAceStreamApiItems(data);
        } else {
          const contentType = res.headers?.get?.('content-type') || '';
          if (contentType.includes('json')) {
            if (res.capped) continue;
            const data = JSON.parse(res.body);
            items = extractFromJSON(data);
          } else {
            items = extractFromHTMLText(res.body);
          }
        }
        succeededCount++;
        for (const item of items) {
          const key = item.cid || item.streamUrl || '';
          if (key && !seen.has(key)) {
            seen.add(key);
            allItems.push(item);
          }
        }
        if (nextIdx < keywords.length && !signal?.aborted) {
          await abortableDelay(150, signal);
        }
      } catch {
        if (signal?.aborted) return;
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  if (signal?.aborted) {
    if (allItems.length > 0) {
      return { status: 'ok', items: allItems };
    }
    const abortErr = new Error('Request timed out');
    abortErr.name = 'AbortError';
    throw abortErr;
  }

  if (succeededCount === 0 && allItems.length === 0) {
    return { status: 'error', items: [], error: 'All keyword queries failed' };
  }

  return { status: 'ok', items: allItems };
}

function extractAceStreamApiItems(data) {
  const HEX40 = /^[a-fA-F0-9]{40}$/;
  const items = [];

  let arr = [];
  if (Array.isArray(data)) arr = data;
  else if (Array.isArray(data?.result)) arr = data.result;
  else if (Array.isArray(data?.results)) arr = data.results;
  else if (Array.isArray(data?.channels)) arr = data.channels;
  else if (typeof data === 'object' && data !== null) arr = [data];

  for (const entry of arr) {
    if (!entry || typeof entry !== 'object') continue;

    const isInfohash = !entry.content_id && !!entry.infohash;
    const rawCid = entry.content_id || entry.infohash || entry.id || '';
    if (!rawCid || !HEX40.test(rawCid)) continue;

    const cid = rawCid.toLowerCase();
    const name = entry.name || entry.title || entry.channel || cid;
    const cats = entry.categories || entry.category || [];
    const tags = Array.isArray(cats) ? cats : [cats].filter(Boolean);

    const avail = typeof entry.availability === 'number' ? entry.availability : null;
    if (avail !== null && avail < 0.2) continue;

    const logoUrl = validHttpUrl(entry.logo || entry.icon || entry.tvg_logo || entry.logoUrl);

    items.push({ cid, name, tags, protocol: 'acestream', streamKind: isInfohash ? 'infohash' : 'content_id', availability: avail, logoUrl });
  }

  return items;
}

/* ── HTML Page Extractor ── */

async function fetchHTML(source, signal) {
  if (typeof source === 'object' && Array.isArray(source.keywords) && source.keywords.length > 0) {
    return await fetchMultiKeyword(source.url, source.keywords, signal, 'html');
  }

  const urlsToTry = getUrlsWithMirrors(source);
  const perTryTimeout = urlsToTry.length > 1 ? PER_ATTEMPT_TIMEOUT : SOURCE_TIMEOUT;
  let lastError = 'All mirrors failed';
  let sawTimeout = false;

  for (let i = 0; i < urlsToTry.length; i++) {
    const tryUrl = urlsToTry[i];
    if (!isValidExternalHttpUrl(tryUrl)) {
      lastError = 'Blocked external URL';
      continue;
    }
    try {
      const res = await fetchSafeExternal(tryUrl, {
        signal,
        headers: {
          'User-Agent': BROWSER_UA,
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
        timeoutMs: perTryTimeout,
        maxBytes: MAX_HTML_BYTES,
      });

      if (res.blocked) {
        lastError = res.statusText || 'Invalid or blocked redirect URL';
        continue;
      }
      if (!res.ok) {
        lastError = detectCloudflare(res) ? `HTTP ${res.status} Cloudflare` : `HTTP ${res.status} ${res.statusText || ''}`.trim();
        continue;
      }

      const items = extractFromHTMLText(res.body);
      return { status: 'ok', items };
    } catch (err) {
      if (signal?.aborted) throw err;
      if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
        sawTimeout = true;
        lastError = 'Request timed out';
      } else {
        lastError = String(err?.message || err);
      }
    }
  }

  return { status: sawTimeout ? 'timeout' : 'error', items: [], error: lastError };
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/gi, '&')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return Number.isFinite(code) && code >= 32 && code < 0x110000 ? String.fromCodePoint(code) : ' ';
    })
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isUsableHtmlLabel(text) {
  const clean = decodeHtmlEntities(text);
  if (!clean || clean.length < 2 || clean.length > 140) return false;
  if (/^[a-f0-9]{32,40}$/i.test(clean)) return false;
  if (GENERIC_HTML_LABELS.has(clean.toLowerCase())) return false;
  if (/(?:href=|title=|class=|src=|data-)/i.test(clean)) return false;
  return true;
}

function extractNearbyLabel(before) {
  // 1. Strip any unclosed opening tag fragment at the very end (e.g. `<a title="Play channel" href="`)
  const safeBefore = String(before || '').replace(/<[^>]*$/, '');

  // 2. High-signal patterns used by Ace Stream directories (search-ace.stream, acestreamid.com, elcano tables)
  const highSignalRes = [
    /<td[^>]*class="[^"]*stream-name[^"]*"[^>]*>([^<]{2,140})<\/td>/gi,
    /<tr[^>]*title="([^"]{2,140})"/gi,
    /<div[^>]*col_title[^>]*>[\s\S]*?<a[^>]*>([^<]{2,140})<\/a>/gi,
    /<a[^>]*href="\/channel\/[^"]*"[^>]*>([^<]{2,140})<\/a>/gi,
  ];
  for (const re of highSignalRes) {
    let lastMatch = '';
    let m;
    while ((m = re.exec(safeBefore)) !== null) {
      if (isUsableHtmlLabel(m[1])) lastMatch = decodeHtmlEntities(m[1]);
    }
    if (lastMatch) return lastMatch;
  }

  // 3. Generic: find the last meaningful text inside common label elements within the lookback window
  const tagRe = /<(?:td|th|span|h[1-6]|a|div|p|li|strong|b)[^>]*>([^<]{2,140})<\/(?:td|th|span|h[1-6]|a|div|p|li|strong|b)>/gi;
  let lastTagLabel = '';
  let tm;
  while ((tm = tagRe.exec(safeBefore)) !== null) {
    if (isUsableHtmlLabel(tm[1])) {
      lastTagLabel = decodeHtmlEntities(tm[1]);
    }
  }
  if (lastTagLabel) return lastTagLabel;

  // 4. Plain-text fallback (strip all remaining tags first so attributes can never leak)
  const stripped = safeBefore.replace(/<[^>]+>/g, '\n');
  const lines = stripped.split(/\r?\n/).map(l => decodeHtmlEntities(l)).filter(isUsableHtmlLabel);
  if (lines.length > 0) return lines[lines.length - 1];

  return '';
}

export function extractFromHTMLText(html) {
  const HEX40 = /\b[a-fA-F0-9]{40}\b/g;
  const LOOKBACK = 650;
  const items = [];
  const seen = new Set();

  // Phase 1: scan acestream:// links
  const aceHrefRe = /acestream:\/\/([a-fA-F0-9]{40})/g;
  let m;
  while ((m = aceHrefRe.exec(html)) !== null) {
    const cid = m[1].toLowerCase();
    if (!seen.has(cid)) {
      seen.add(cid);
      const before = html.substring(Math.max(0, m.index - LOOKBACK), m.index);
      const label = extractNearbyLabel(before);
      items.push({ cid, name: label || cid, tags: [], protocol: 'acestream' });
    }
  }

  // Phase 2: scan JSON embedded in <script> tags ONLY when near Ace Stream field names
  // (avoids harvesting webpack chunk hashes, git SHAs, SRI hashes, etc.)
  const scriptRe = /<script[^>]*>([\s\S]*?)<\/script>/gi;
  const aceKeyRe = /"(content_id|infohash|acestream|ace_id|stream_id|cid|url)"\s*:\s*"(?:acestream:\/\/)?([a-fA-F0-9]{40})"/gi;
  const nearbyNameRe = /"(?:name|title|channel)"\s*:\s*"([^"]{2,100})"/gi;
  while ((m = scriptRe.exec(html)) !== null) {
    const scriptContent = m[1];
    aceKeyRe.lastIndex = 0;
    let hm;
    while ((hm = aceKeyRe.exec(scriptContent)) !== null) {
      const matchedField = hm[1].toLowerCase();
      const cid = hm[2].toLowerCase();
      if (!seen.has(cid)) {
        seen.add(cid);
        const before = scriptContent.substring(Math.max(0, hm.index - 200), hm.index);
        nearbyNameRe.lastIndex = 0;
        let lastName = '';
        let nm;
        while ((nm = nearbyNameRe.exec(before)) !== null) {
          lastName = nm[1].trim();
        }
        items.push({
          cid,
          name: lastName || cid,
          tags: [],
          protocol: 'acestream',
          streamKind: matchedField === 'infohash' ? 'infohash' : 'content_id',
        });
      }
    }
  }

  // Phase 3: scan data-* attributes explicitly for 40-hex
  const dataAttrRe = /(data-(?:ace|stream|cid|id|infohash|channel|clipboard-text)[a-z-]*)=["']([a-fA-F0-9]{40})["']/gi;
  while ((m = dataAttrRe.exec(html)) !== null) {
    const attrName = m[1].toLowerCase();
    const cid = m[2].toLowerCase();
    if (!seen.has(cid)) {
      seen.add(cid);
      const before = html.substring(Math.max(0, m.index - LOOKBACK), m.index);
      const label = extractNearbyLabel(before);
      items.push({
        cid,
        name: label || cid,
        tags: [],
        protocol: 'acestream',
        streamKind: attrName.includes('infohash') ? 'infohash' : 'content_id',
      });
    }
  }

  // Phase 4: scan visible text (strip scripts, styles, and tag attributes first)
  let cleanForText = html.replace(/<script[\s\S]*?<\/script>/gi, ' ');
  cleanForText = cleanForText.replace(/<style[\s\S]*?<\/style>/gi, ' ');
  // Keep tag boundaries for label extraction while removing attribute payloads that can hold hashes
  cleanForText = cleanForText.replace(/<([a-z][a-z0-9]*)[^>]*>/gi, '<$1>');

  while ((m = HEX40.exec(cleanForText)) !== null) {
    const cid = m[0].toLowerCase();
    if (seen.has(cid)) continue;
    seen.add(cid);

    const before = cleanForText.substring(Math.max(0, m.index - LOOKBACK), m.index);
    const label = extractNearbyLabel(before);
    items.push({ cid, name: label || cid, tags: [], protocol: 'acestream' });
  }

  return items;
}

function detectCloudflare(res) {
  const cfRay = res?.headers?.get?.('cf-ray') || '';
  const server = res?.headers?.get?.('server') || '';
  return Boolean(cfRay) || server.toLowerCase().includes('cloudflare');
}

/* ── Ace Search Connector ── */

async function fetchSearch(source, signal) {
  if (typeof source === 'object' && Array.isArray(source.keywords) && source.keywords.length > 0) {
    return await fetchMultiKeyword(source.url, source.keywords, signal, 'html');
  }

  const url = typeof source === 'string' ? source : source.url;
  try {
    const res = await fetchSafeExternal(url, {
      signal,
      headers: { 'User-Agent': BROWSER_UA, 'Accept': 'text/html,application/json,*/*' },
      timeoutMs: SOURCE_TIMEOUT,
      maxBytes: MAX_SEARCH_BYTES,
    });
    if (res.blocked) {
      return { status: 'error', items: [], error: res.statusText || 'Invalid or blocked redirect URL' };
    }
    if (!res.ok) {
      const errText = detectCloudflare(res) ? `HTTP ${res.status} Cloudflare` : `HTTP ${res.status} ${res.statusText || ''}`.trim();
      return { status: 'error', items: [], error: errText };
    }

    const contentType = res.headers?.get?.('content-type') || '';
    if (contentType.includes('json')) {
      if (res.capped) return { status: 'error', items: [], error: 'JSON response exceeded size limit' };
      const data = JSON.parse(res.body);
      return { status: 'ok', items: extractFromJSON(data) };
    } else {
      return { status: 'ok', items: extractFromHTMLText(res.body) };
    }
  } catch (err) {
    if (err?.name === 'AbortError' || err?.name === 'TimeoutError') throw err;
    return { status: 'error', items: [], error: String(err?.message || err) };
  }
}
