// ── AceDeck Aggregator — Multi-Source Fetcher & ID Extractor ──

import { fetch } from './fetch-polyfill.mjs';

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SOURCE_TIMEOUT = 15_000;

/**
 * Fetch all enabled sources concurrently with Promise.allSettled.
 * Never crashes if a source is down. Returns per-source status.
 */
export async function fetchAllSources(sources) {
  const enabled = sources.filter(s => s.enabled);

  const tasks = enabled.map(source => fetchSingleSource(source));
  const settled = await Promise.allSettled(tasks);

  const results = [];
  const allExtracted = []; // { cid?, streamUrl?, protocol, name, tags, sourceId }[]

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
  const timeout = setTimeout(() => controller.abort(), SOURCE_TIMEOUT);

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
    if (err?.name === 'AbortError') {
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

export function parseM3UText(text) {
  const items = [];
  const lines = text.split(/\r?\n/);
  let currentName = '';
  let currentTags = [];
  let currentLogo = undefined;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();

    if (line.startsWith('#EXTINF')) {
      // Extract name after the last comma (avoids commas inside quoted attributes like http-user-agent="(KHTML, like Gecko)")
      const nameMatch = line.match(/,([^,]+)$/);
      currentName = nameMatch ? nameMatch[1].trim() : '';

      // tvg-name overrides comma name
      const tvgMatch = line.match(/tvg-name="([^"]+)"/);
      if (tvgMatch) currentName = tvgMatch[1].trim();

      // Extract group-title
      const groupMatch = line.match(/group-title="([^"]+)"/);
      if (groupMatch) currentTags = [groupMatch[1]];
      else currentTags = [];

      // Extract tvg-logo (only valid http/https URLs)
      const logoMatch = line.match(/tvg-logo="([^"]+)"/i);
      currentLogo = logoMatch ? validHttpUrl(logoMatch[1]) : undefined;

      continue;
    }

    // Check for acestream:// protocol
    const aceMatch = line.match(/acestream:\/\/([a-fA-F0-9]{40})/);
    if (aceMatch) {
      items.push({ cid: aceMatch[1].toLowerCase(), name: currentName || aceMatch[1], tags: currentTags, protocol: 'acestream', logoUrl: currentLogo });
      currentName = ''; currentTags = []; currentLogo = undefined;
      continue;
    }

    // Check for /ace/getstream?id= pattern
    const getStreamMatch = line.match(/\/ace\/getstream\?id=([a-fA-F0-9]{40})/);
    if (getStreamMatch) {
      items.push({ cid: getStreamMatch[1].toLowerCase(), name: currentName || getStreamMatch[1], tags: currentTags, protocol: 'acestream', logoUrl: currentLogo });
      currentName = ''; currentTags = []; currentLogo = undefined;
      continue;
    }

    // Check for raw 40-char hex ID as a URL line
    const rawMatch = line.match(/^([a-fA-F0-9]{40})$/);
    if (rawMatch) {
      items.push({ cid: rawMatch[1].toLowerCase(), name: currentName || rawMatch[1], tags: currentTags, protocol: 'acestream', logoUrl: currentLogo });
      currentName = ''; currentTags = []; currentLogo = undefined;
      continue;
    }

    // HLS: http(s):// URL that is NOT acestream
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
    let nameHint = '';
    let cidFound = '';
    let logoFound = undefined;

    for (const [key, val] of Object.entries(data)) {
      if (typeof val === 'string') {
        if (HEX40.test(val)) cidFound = val.toLowerCase();
        if (/name|title|channel|label/i.test(key)) nameHint = val;
        if (/^(logo|icon|tvg_logo|tvgLogo|logoUrl)$/i.test(key)) {
          logoFound = validHttpUrl(val) || logoFound;
        }
      } else if (typeof val === 'object') {
        items.push(...extractFromJSON(val, nameHint || key));
      }
    }

    if (cidFound) {
      items.push({ cid: cidFound, name: nameHint || cidFound, tags: [], protocol: 'acestream', logoUrl: logoFound });
    }
  }

  return items;
}

/* ── Ace Stream Public API Driver ── */

async function fetchAceStreamApi(source, signal) {
  const url = typeof source === 'string' ? source : source.url;

  // Support multi-keyword batching via source.keywords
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

async function fetchAceStreamApiMultiKeyword(baseUrl, keywords, signal) {
  const seen = new Set();
  const allItems = [];

  for (const kw of keywords) {
    try {
      const kwUrl = `${baseUrl}&query=${encodeURIComponent(kw)}`;
      const res = await fetch(kwUrl, {
        signal,
        headers: { 'User-Agent': BROWSER_UA, 'Accept': 'application/json' },
      });
      if (!res.ok) continue;
      const data = await res.json();
      const items = extractAceStreamApiItems(data);
      for (const item of items) {
        const key = item.cid || item.streamUrl || '';
        if (key && !seen.has(key)) {
          seen.add(key);
          allItems.push(item);
        }
      }
      // Polite rate spacing
      await new Promise(r => setTimeout(r, 300));
    } catch {
      // Skip failed keyword
    }
  }

  return { status: 'ok', items: allItems };
}

function extractAceStreamApiItems(data) {
  const HEX40 = /^[a-fA-F0-9]{40}$/;
  const items = [];

  // Normalize: handle root array, or {result:[], results:[], channels:[]}
  let arr = [];
  if (Array.isArray(data)) arr = data;
  else if (Array.isArray(data?.result)) arr = data.result;
  else if (Array.isArray(data?.results)) arr = data.results;
  else if (Array.isArray(data?.channels)) arr = data.channels;
  else if (typeof data === 'object' && data !== null) arr = [data];

  for (const entry of arr) {
    if (!entry || typeof entry !== 'object') continue;

    // CID: prefer content_id, then infohash, then id
    const isInfohash = !entry.content_id && !!entry.infohash;
    const rawCid = entry.content_id || entry.infohash || entry.id || '';
    if (!rawCid || !HEX40.test(rawCid)) continue;

    const cid = rawCid.toLowerCase();
    const name = entry.name || entry.title || entry.channel || cid;
    const cats = entry.categories || entry.category || [];
    const tags = Array.isArray(cats) ? cats : [cats].filter(Boolean);

    // availability: 0-1 float; pass through for curation engine
    const avail = typeof entry.availability === 'number' ? entry.availability : null;
    if (avail !== null && avail < 0.2) continue; // skip dead/stale availability

    const logoUrl = validHttpUrl(entry.logo || entry.icon || entry.tvg_logo || entry.logoUrl);

    items.push({ cid, name, tags, protocol: 'acestream', streamKind: isInfohash ? 'infohash' : 'content_id', availability: avail, logoUrl });
  }

  return items;
}

/* ── HTML Page Extractor (full HTML scan — does NOT strip <script> first) ── */

async function fetchHTML(source, signal) {
  const url = typeof source === 'string' ? source : source.url;
  const mirrorUrls = source.mirrorUrls || [];

  // Try primary URL, then mirrors on failure
  const urlsToTry = [url, ...mirrorUrls];

  for (const tryUrl of urlsToTry) {
    try {
      const res = await fetch(tryUrl, {
        signal,
        headers: {
          'User-Agent': BROWSER_UA,
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });

      if (!res.ok) {
        const errLabel = detectCloudflare(res) ? `HTTP ${res.status} Cloudflare` : `HTTP ${res.status} ${res.statusText || ''}`.trim();
        if (tryUrl === urlsToTry[urlsToTry.length - 1]) {
          return { status: 'error', items: [], error: errLabel };
        }
        // Try next mirror
        continue;
      }

      const html = await res.text();
      const items = extractFromHTMLText(html);
      return { status: 'ok', items };
    } catch (err) {
      if (err?.name === 'AbortError') throw err; // propagate timeout
      if (tryUrl === urlsToTry[urlsToTry.length - 1]) {
        return { status: 'error', items: [], error: String(err?.message || err) };
      }
    }
  }

  return { status: 'error', items: [], error: 'All mirrors failed' };
}

export function extractFromHTMLText(html) {
  const HEX40 = /\b[a-fA-F0-9]{40}\b/g;
  const items = [];
  const seen = new Set();

  // Phase 1: scan acestream:// links with inline names
  const aceHrefRe = /acestream:\/\/([a-fA-F0-9]{40})/g;
  let m;
  while ((m = aceHrefRe.exec(html)) !== null) {
    const cid = m[0].replace('acestream://', '').toLowerCase();
    if (!seen.has(cid)) {
      seen.add(cid);
      // Try to find name in nearby context (200 chars before)
      const before = html.substring(Math.max(0, m.index - 200), m.index);
      const label = extractNearbyLabel(before);
      items.push({ cid, name: label || cid, tags: [], protocol: 'acestream' });
    }
  }

  // Phase 2: scan JSON embedded in <script> tags
  const scriptRe = /<script[^>]*>([\s\S]*?)<\/script>/gi;
  while ((m = scriptRe.exec(html)) !== null) {
    const scriptContent = m[1];
    const hexRe = /\b([a-fA-F0-9]{40})\b/g;
    let hm;
    while ((hm = hexRe.exec(scriptContent)) !== null) {
      const cid = hm[1].toLowerCase();
      if (!seen.has(cid)) {
        seen.add(cid);
        // Try to find nearby name in script JSON (look for "name"/"title" key nearby)
        const before = scriptContent.substring(Math.max(0, hm.index - 150), hm.index);
        const nameMatch = before.match(/"(?:name|title|channel)"\s*:\s*"([^"]{2,80})"/i);
        const label = nameMatch ? nameMatch[1].trim() : '';
        items.push({ cid, name: label || cid, tags: [], protocol: 'acestream' });
      }
    }
  }

  // Phase 3: scan data-* attributes for 40-hex
  const dataAttrRe = /data-[a-z-]+=["']([a-fA-F0-9]{40})["']/gi;
  while ((m = dataAttrRe.exec(html)) !== null) {
    const cid = m[1].toLowerCase();
    if (!seen.has(cid)) {
      seen.add(cid);
      const before = html.substring(Math.max(0, m.index - 200), m.index);
      const label = extractNearbyLabel(before);
      items.push({ cid, name: label || cid, tags: [], protocol: 'acestream' });
    }
  }

  // Phase 4: scan visible text (strip scripts/styles first for context extraction only)
  let cleanForText = html.replace(/<script[\s\S]*?<\/script>/gi, ' ');
  cleanForText = cleanForText.replace(/<style[\s\S]*?<\/style>/gi, ' ');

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
  // Try a tag's text content
  const tagMatch = before.match(/<(?:td|th|span|h[1-6]|a|div|p|li)[^>]*>([^<]{2,80})(?:<[^>]*>)*\s*$/i);
  if (tagMatch) return tagMatch[1].replace(/&[a-z]+;/gi, ' ').replace(/\s+/g, ' ').trim();

  // Try text from same line
  const lineMatch = before.match(/([^\n<>]{3,80})\s*$/);
  if (lineMatch) return lineMatch[1].replace(/<[^>]+>/g, '').replace(/&[a-z]+;/gi, ' ').replace(/\s+/g, ' ').trim();

  return '';
}

function detectCloudflare(res) {
  const cfHeader = res.headers.get('cf-ray') || res.headers.get('server') || '';
  return cfHeader.toLowerCase().includes('cloudflare') || res.status === 403;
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
    return { status: 'error', items: [], error: String(err?.message || err) };
  }
}

/* ── Page Proxy (for frontend requests) ── */

export async function proxyFetchPage(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SOURCE_TIMEOUT);

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': BROWSER_UA },
    });
    if (!res.ok) return { error: `HTTP ${res.status}`, html: '' };
    const html = await res.text();
    return { error: null, html };
  } catch (err) {
    return { error: String(err?.message || err), html: '' };
  } finally {
    clearTimeout(timeout);
  }
}
