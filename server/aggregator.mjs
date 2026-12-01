// ── AceDeck Aggregator — Multi-Source Fetcher & ID Extractor ──

import { fetch, fetchWithTimeout } from './fetch-polyfill.mjs';

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SOURCE_TIMEOUT = 15_000;
const MULTI_KEYWORD_SOURCE_TIMEOUT = 30_000;
const PER_ATTEMPT_TIMEOUT = 8_000;

/**
 * Fetch all enabled sources concurrently with Promise.allSettled.
 * Never crashes if a source is down. Returns per-source status.
 */
export async function fetchAllSources(sources) {
  const enabled = (sources || []).filter(s => s.enabled);

  const tasks = enabled.map(source => fetchSingleSource(source));
  const settled = await Promise.allSettled(tasks);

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
  const res = await fetch(url, { signal, headers: { 'User-Agent': BROWSER_UA } });
  if (!res.ok) {
    const errText = detectCloudflare(res) ? `HTTP ${res.status} Cloudflare` : `HTTP ${res.status} ${res.statusText || ''}`.trim();
    return { status: 'error', items: [], error: errText };
  }
  const text = await res.text();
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
  const res = await fetch(url, { signal, headers: { 'User-Agent': BROWSER_UA } });
  if (!res.ok) {
    const errText = detectCloudflare(res) ? `HTTP ${res.status} Cloudflare` : `HTTP ${res.status} ${res.statusText || ''}`.trim();
    return { status: 'error', items: [], error: errText };
  }
  const data = await res.json();
  const items = extractFromJSON(data);
  return { status: 'ok', items };
}

function extractFromJSON(data, parentKey = '') {
  const items = [];
  const HEX40 = /^[a-fA-F0-9]{40}$/;

  if (Array.isArray(data)) {
    for (const item of data) {
      if (typeof item === 'object' && item !== null) {
        items.push(...extractFromJSON(item, parentKey));
      } else if (typeof item === 'string' && HEX40.test(item)) {
        items.push({ cid: item.toLowerCase(), name: parentKey || item, tags: [], protocol: 'acestream' });
      }
    }
  } else if (typeof data === 'object' && data !== null) {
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
        if (HEX40.test(val)) {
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
      items.push({ cid: cidFound, name: nameHint || parentKey || cidFound, tags: [], protocol: 'acestream', streamKind, logoUrl: logoFound });
    }

    // Pass 2: recurse into nested objects with resolved nameHint
    for (const [key, val] of nested) {
      items.push(...extractFromJSON(val, nameHint || key));
    }
  }

  return items;
}

/* ── Ace Stream Public API Driver ── */

async function fetchAceStreamApi(source, signal) {
  const url = typeof source === 'string' ? source : source.url;

  const keywords = source.keywords;
  if (Array.isArray(keywords) && keywords.length > 0) {
    return await fetchAceStreamApiMultiKeyword(url, keywords, signal);
  }

  const res = await fetch(url, {
    signal,
    headers: {
      'User-Agent': BROWSER_UA,
      'Accept': 'application/json',
      'Accept-Language': 'en-US,en;q=0.9',
    },
  });

  if (!res.ok) {
    const errText = detectCloudflare(res) ? `HTTP ${res.status} Cloudflare` : `HTTP ${res.status} ${res.statusText || ''}`.trim();
    return { status: 'error', items: [], error: errText };
  }

  const data = await res.json();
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
    const res = await fetchWithTimeout(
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
      return { ok: false, items: [], error: errText };
    }

    const data = await res.json();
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
    if (timer.unref) timer.unref();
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
        const res = await fetchWithTimeout(kwUrl, {
          signal,
          headers: { 'User-Agent': BROWSER_UA, 'Accept': 'application/json' },
        }, PER_ATTEMPT_TIMEOUT);
        if (!res.ok) continue;
        succeededCount++;
        const data = await res.json();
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
  const mirrorUrls = source.mirrorUrls || [];
  const urlsToTry = [url, ...mirrorUrls];
  const perTryTimeout = urlsToTry.length > 1 ? PER_ATTEMPT_TIMEOUT : SOURCE_TIMEOUT;
  let lastError = 'All mirrors failed';
  let sawTimeout = false;

  for (let i = 0; i < urlsToTry.length; i++) {
    const tryUrl = urlsToTry[i];
    try {
      const res = await fetchWithTimeout(tryUrl, {
        signal,
        headers: {
          'User-Agent': BROWSER_UA,
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      }, perTryTimeout);

      if (!res.ok) {
        lastError = detectCloudflare(res) ? `HTTP ${res.status} Cloudflare` : `HTTP ${res.status} ${res.statusText || ''}`.trim();
        continue;
      }

      const html = await res.text();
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
  const aceKeyRe = /"(?:content_id|infohash|acestream|ace_id|stream_id|cid|url)"\s*:\s*"(?:acestream:\/\/)?([a-fA-F0-9]{40})"/gi;
  while ((m = scriptRe.exec(html)) !== null) {
    const scriptContent = m[1];
    let hm;
    while ((hm = aceKeyRe.exec(scriptContent)) !== null) {
      const cid = hm[1].toLowerCase();
      if (!seen.has(cid)) {
        seen.add(cid);
        const before = scriptContent.substring(Math.max(0, hm.index - 150), hm.index);
        const nameMatch = before.match(/"(?:name|title|channel)"\s*:\s*"([^"]{2,80})"/i);
        const label = nameMatch ? nameMatch[1].trim() : '';
        items.push({ cid, name: label || cid, tags: [], protocol: 'acestream' });
      }
    }
  }

  // Phase 3: scan data-* attributes explicitly for 40-hex
  const dataAttrRe = /data-(?:ace|stream|cid|id|infohash|channel)[a-z-]*=["']([a-fA-F0-9]{40})["']/gi;
  while ((m = dataAttrRe.exec(html)) !== null) {
    const cid = m[1].toLowerCase();
    if (!seen.has(cid)) {
      seen.add(cid);
      const before = html.substring(Math.max(0, m.index - 200), m.index);
      const label = extractNearbyLabel(before);
      items.push({ cid, name: label || cid, tags: [], protocol: 'acestream' });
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
  try {
    const res = await fetch(url, {
      signal,
      headers: { 'User-Agent': BROWSER_UA, 'Accept': 'text/html,application/json,*/*' },
    });
    if (!res.ok) {
      const errText = detectCloudflare(res) ? `HTTP ${res.status} Cloudflare` : `HTTP ${res.status} ${res.statusText || ''}`.trim();
      return { status: 'error', items: [], error: errText };
    }

    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('json')) {
      const data = await res.json();
      return { status: 'ok', items: extractFromJSON(data) };
    } else {
      const text = await res.text();
      return { status: 'ok', items: extractFromHTMLText(text) };
    }
  } catch (err) {
    if (err?.name === 'AbortError' || err?.name === 'TimeoutError') throw err;
    return { status: 'error', items: [], error: String(err?.message || err) };
  }
}
