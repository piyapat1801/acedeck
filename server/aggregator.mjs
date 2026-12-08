// ── AceDeck Aggregator — Multi-Source Fetcher & ID Extractor ──

import {
  safeFetchExternal,
  releaseResponse,
  readResponseTextWithLimit,
  readResponseJsonWithLimit,
} from './fetch-polyfill.mjs';
import { isValidExternalHttpUrl } from './validation.mjs';

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SOURCE_TIMEOUT = 15_000;
const MULTI_KEYWORD_SOURCE_TIMEOUT = 30_000;
const PER_ATTEMPT_TIMEOUT = 8_000;
const MAX_M3U_BYTES = 10 * 1024 * 1024;
const MAX_JSON_BYTES = 10 * 1024 * 1024;
const MAX_HTML_BYTES = 5 * 1024 * 1024;
const MAX_SEARCH_BYTES = 5 * 1024 * 1024;
const MAX_JSON_DEPTH = 32;
const MAX_CONCURRENT_SOURCES = 5;
const MAX_CONCURRENT_PER_HOST = 2;
const HEX40_EXACT = /^[a-fA-F0-9]{40}$/;

function getSourceHostname(source) {
  try {
    return new URL(String(source?.url || '')).hostname.toLowerCase() || '__unknown__';
  } catch {
    return '__unknown__';
  }
}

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
  const timeoutMs =
    source.type === 'acestream-api' && Array.isArray(source.keywords) && source.keywords.length > 0
      ? MULTI_KEYWORD_SOURCE_TIMEOUT
      : SOURCE_TIMEOUT;
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  if (timeout.unref) timeout.unref();

  try {
    switch (source.type) {
      case 'm3u':           return await fetchM3U(source, controller.signal);
      case 'json':          return await fetchJSON(source.url, controller.signal);
      case 'html':          return await fetchHTML(source, controller.signal);
      case 'search':        return await fetchSearch(source.url, controller.signal);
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

/* ── M3U / M3U8 Hybrid Parser (acestream + HLS) ── */

async function fetchM3U(source, signal) {
  const url = typeof source === 'string' ? source : source.url;
  if (!isValidExternalHttpUrl(url)) {
    return { status: 'error', items: [], error: 'Blocked external URL' };
  }
  const res = await safeFetchExternal(url, { signal, headers: { 'User-Agent': BROWSER_UA } }, SOURCE_TIMEOUT);
  if (!res.ok) {
    const errText = detectCloudflare(res) ? `HTTP ${res.status} Cloudflare` : `HTTP ${res.status} ${res.statusText || ''}`.trim();
    releaseResponse(res);
    return { status: 'error', items: [], error: errText };
  }
  const text = await readResponseTextWithLimit(res, MAX_M3U_BYTES);
  const items = parseM3UText(text);
  return { status: 'ok', items };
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
  return splitIdx >= 0 ? line.slice(splitIdx + 1).trim() : '';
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

      const tvgMatch = line.match(/tvg-name="([^"]+)"/);
      if (tvgMatch && tvgMatch[1].trim()) currentName = tvgMatch[1].trim();

      const groupMatch = line.match(/group-title="([^"]+)"/);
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

    const getStreamMatch = line.match(/\/ace\/getstream\?(?:[^#\s]*&)?(id|infohash)=([a-fA-F0-9]{40})/i);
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

    if ((line.startsWith('http://') || line.startsWith('https://')) && !line.includes('acestream')) {
      items.push({ streamUrl: line, name: currentName || line, tags: currentTags, protocol: 'hls', logoUrl: currentLogo });
      currentName = ''; currentTags = []; currentLogo = undefined;
      continue;
    }
  }

  return items;
}

/* ── JSON Feed Parser ── */

async function fetchJSON(url, signal) {
  if (!isValidExternalHttpUrl(url)) {
    return { status: 'error', items: [], error: 'Blocked external URL' };
  }
  const res = await safeFetchExternal(url, { signal, headers: { 'User-Agent': BROWSER_UA } }, SOURCE_TIMEOUT);
  if (!res.ok) {
    const errText = detectCloudflare(res) ? `HTTP ${res.status} Cloudflare` : `HTTP ${res.status} ${res.statusText || ''}`.trim();
    releaseResponse(res);
    return { status: 'error', items: [], error: errText };
  }
  const data = await readResponseJsonWithLimit(res, MAX_JSON_BYTES);
  const items = extractFromJSON(data);
  return { status: 'ok', items };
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
    return await fetchAceStreamApiMultiKeyword(url, keywords, signal);
  }

  const res = await safeFetchExternal(url, {
    signal,
    headers: {
      'User-Agent': BROWSER_UA,
      'Accept': 'application/json',
      'Accept-Language': 'en-US,en;q=0.9',
    },
  }, SOURCE_TIMEOUT);

  if (!res.ok) {
    const errText = detectCloudflare(res) ? `HTTP ${res.status} Cloudflare` : `HTTP ${res.status} ${res.statusText || ''}`.trim();
    releaseResponse(res);
    return { status: 'error', items: [], error: errText };
  }

  const data = await readResponseJsonWithLimit(res, MAX_JSON_BYTES);
  const items = extractAceStreamApiItems(data);
  return { status: 'ok', items };
}

export function buildKeywordQueryUrl(baseUrl, kw) {
  const u = new URL(baseUrl);
  u.searchParams.set('query', kw);
  return u.toString();
}

const DEFAULT_DISCOVER_API_URL = 'https://api.acestream.me/search?api_version=1.0&api_key=test_api_key';

/**
 * Live search against the public Ace Stream search API.
 * Returns { ok: true, items } or { ok: false, items: [], error }.
 */
export async function searchAceStreamPublic(query) {
  const q = String(query || '').trim();
  if (!q) return { ok: false, items: [], error: 'Empty query' };

  const baseUrl = process.env.ACEDECK_DISCOVER_API_URL || DEFAULT_DISCOVER_API_URL;
  try {
    const url = buildKeywordQueryUrl(baseUrl, q);
    const res = await safeFetchExternal(
      url,
      {
        headers: {
          'User-Agent': BROWSER_UA,
          'Accept': 'application/json',
        },
      },
      8000
    );

    if (!res.ok) {
      const errText = detectCloudflare(res)
        ? `HTTP ${res.status} Cloudflare`
        : `HTTP ${res.status} ${res.statusText || ''}`.trim();
      releaseResponse(res);
      return { ok: false, items: [], error: errText };
    }

    const data = await readResponseJsonWithLimit(res, MAX_JSON_BYTES);
    const items = extractAceStreamApiItems(data);
    return { ok: true, items };
  } catch (err) {
    if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
      return { ok: false, items: [], error: 'Request timed out' };
    }
    return { ok: false, items: [], error: String(err?.message || err) };
  }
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

async function fetchAceStreamApiMultiKeyword(baseUrl, keywords, signal) {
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
        const res = await safeFetchExternal(kwUrl, {
          signal,
          headers: { 'User-Agent': BROWSER_UA, 'Accept': 'application/json' },
        }, PER_ATTEMPT_TIMEOUT);
        if (!res.ok) {
          releaseResponse(res);
          continue;
        }
        const data = await readResponseJsonWithLimit(res, MAX_JSON_BYTES);
        succeededCount++;
        const items = extractAceStreamApiItems(data);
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
  const url = typeof source === 'string' ? source : source.url;
  const mirrorUrls = Array.isArray(source?.mirrorUrls) ? source.mirrorUrls : [];
  const urlsToTry = [url, ...mirrorUrls];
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
      const res = await safeFetchExternal(tryUrl, {
        signal,
        headers: {
          'User-Agent': BROWSER_UA,
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      }, perTryTimeout);

      if (!res.ok) {
        lastError = detectCloudflare(res) ? `HTTP ${res.status} Cloudflare` : `HTTP ${res.status} ${res.statusText || ''}`.trim();
        releaseResponse(res);
        continue;
      }

      const html = await readResponseTextWithLimit(res, MAX_HTML_BYTES);
      const items = extractFromHTMLText(html);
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

export function extractFromHTMLText(html) {
  const HEX40 = /\b[a-fA-F0-9]{40}\b/g;
  const items = [];
  const seen = new Set();

  // Phase 1: scan acestream:// links
  const aceHrefRe = /acestream:\/\/([a-fA-F0-9]{40})/g;
  let m;
  while ((m = aceHrefRe.exec(html)) !== null) {
    const cid = m[1].toLowerCase();
    if (!seen.has(cid)) {
      seen.add(cid);
      const before = html.substring(Math.max(0, m.index - 200), m.index);
      const label = extractNearbyLabel(before);
      items.push({ cid, name: label || cid, tags: [], protocol: 'acestream' });
    }
  }

  // Phase 2: scan JSON embedded in <script> tags ONLY when near Ace Stream field names
  // (avoids harvesting webpack chunk hashes, git SHAs, SRI hashes, etc.)
  const scriptRe = /<script[^>]*>([\s\S]*?)<\/script>/gi;
  const aceKeyRe = /"(content_id|infohash|acestream|ace_id|stream_id|cid|url)"\s*:\s*"(?:acestream:\/\/)?([a-fA-F0-9]{40})"/gi;
  const nearbyNameRe = /"(?:name|title|channel)"\s*:\s*"([^"]{2,80})"/gi;
  while ((m = scriptRe.exec(html)) !== null) {
    const scriptContent = m[1];
    aceKeyRe.lastIndex = 0;
    let hm;
    while ((hm = aceKeyRe.exec(scriptContent)) !== null) {
      const matchedField = hm[1].toLowerCase();
      const cid = hm[2].toLowerCase();
      if (!seen.has(cid)) {
        seen.add(cid);
        const before = scriptContent.substring(Math.max(0, hm.index - 150), hm.index);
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
  const dataAttrRe = /(data-(?:ace|stream|cid|id|infohash|channel)[a-z-]*)=["']([a-fA-F0-9]{40})["']/gi;
  while ((m = dataAttrRe.exec(html)) !== null) {
    const attrName = m[1].toLowerCase();
    const cid = m[2].toLowerCase();
    if (!seen.has(cid)) {
      seen.add(cid);
      const before = html.substring(Math.max(0, m.index - 200), m.index);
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

    const before = cleanForText.substring(Math.max(0, m.index - 200), m.index);
    const label = extractNearbyLabel(before);
    items.push({ cid, name: label || cid, tags: [], protocol: 'acestream' });
  }

  return items;
}

function extractNearbyLabel(before) {
  const tagMatch = before.match(/<(?:td|th|span|h[1-6]|a|div|p|li)[^>]*>([^<]{2,80})(?:<[^>]*>)*\s*$/i);
  if (tagMatch) return tagMatch[1].replace(/&[a-z]+;/gi, ' ').replace(/\s+/g, ' ').trim();

  const lineMatch = before.match(/([^\n<>]{3,80})\s*$/);
  if (lineMatch) return lineMatch[1].replace(/<[^>]+>/g, '').replace(/&[a-z]+;/gi, ' ').replace(/\s+/g, ' ').trim();

  return '';
}

function detectCloudflare(res) {
  const cfRay = res.headers.get('cf-ray') || '';
  const server = res.headers.get('server') || '';
  return Boolean(cfRay) || server.toLowerCase().includes('cloudflare');
}

/* ── Ace Search Connector ── */

async function fetchSearch(url, signal) {
  if (!isValidExternalHttpUrl(url)) {
    return { status: 'error', items: [], error: 'Blocked external URL' };
  }
  try {
    const res = await safeFetchExternal(url, {
      signal,
      headers: { 'User-Agent': BROWSER_UA, 'Accept': 'text/html,application/json,*/*' },
    }, SOURCE_TIMEOUT);
    if (!res.ok) {
      const errText = detectCloudflare(res) ? `HTTP ${res.status} Cloudflare` : `HTTP ${res.status} ${res.statusText || ''}`.trim();
      releaseResponse(res);
      return { status: 'error', items: [], error: errText };
    }

    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('json')) {
      const data = await readResponseJsonWithLimit(res, MAX_SEARCH_BYTES);
      return { status: 'ok', items: extractFromJSON(data) };
    } else {
      const text = await readResponseTextWithLimit(res, MAX_SEARCH_BYTES);
      return { status: 'ok', items: extractFromHTMLText(text) };
    }
  } catch (err) {
    if (err?.name === 'AbortError' || err?.name === 'TimeoutError') throw err;
    return { status: 'error', items: [], error: String(err?.message || err) };
  }
}
