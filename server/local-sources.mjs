// ── AceDeck Server — Dynamic Local Sources Config Loader & Pattern-Driven Parser ──
// Reads user-defined source definitions from gitignored `config/sources.local.json`
// (or ACEDECK_LOCAL_SOURCES_PATH) with zero hardcoded third-party URLs.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractFromHTMLText, fetchSafeExternal, parseM3UText } from './aggregator.mjs';
import { isPlainObject, isValidExternalHttpUrl } from './validation.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_LOCAL_CONFIG_PATH = join(__dirname, '..', 'config', 'sources.local.json');

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FETCH_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MB cap to prevent OOM on huge/infinite responses
const MAX_REGEX_LEN = 500;
const HEX40_EXACT_RE = /^[a-fA-F0-9]{40}$/;

const CANONICAL_ALLOWED_HEADERS = {
  accept: 'Accept',
  'accept-language': 'Accept-Language',
  referer: 'Referer',
  'user-agent': 'User-Agent',
};

function escapeRegExp(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function decodeHtmlText(raw) {
  return String(raw || '')
    .replace(/<[^>]+>/g, ' ')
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
    .replace(/\s+/g, ' ')
    .trim();
}

function compileSafeRegex(pattern, flags = 'gi') {
  if (typeof pattern !== 'string') return { ok: false, error: 'Regex pattern must be a string' };
  const trimmed = pattern.trim();
  if (!trimmed) return { ok: false, error: 'Empty regex pattern' };
  if (trimmed.length > MAX_REGEX_LEN) {
    return { ok: false, error: `Regex pattern exceeds ${MAX_REGEX_LEN} characters` };
  }
  try {
    return { ok: true, regex: new RegExp(trimmed, flags) };
  } catch (err) {
    return { ok: false, error: `Invalid regex: ${err?.message || err}` };
  }
}

/**
 * Compile a lightweight CSS selector into an HTML element matcher without external DOM deps.
 * Supports: `.class`, `#id`, `tag`, `tag.class`, `tag#id`, `[attr="val"]`, `tag[attr="val"]`.
 */
export function buildSelectorRegex(selector) {
  const raw = String(selector || '').trim();
  if (!raw || raw.length > 120) return null;

  // tag[attr="val"] or [attr="val"]
  const attrMatch = /^([a-z][a-z0-9]*)?\[([a-z][a-z0-9_-]*)(?:=["']?([^"'\]]+)["']?)?\]$/i.exec(raw);
  if (attrMatch) {
    const tag = attrMatch[1] ? escapeRegExp(attrMatch[1]) : '[a-z][a-z0-9]*';
    const attr = escapeRegExp(attrMatch[2]);
    const val = attrMatch[3] !== undefined ? escapeRegExp(attrMatch[3]) : null;
    const attrPattern = val !== null
      ? `\\b${attr}\\s*=\\s*["'][^"']*${val}[^"']*["']`
      : `\\b${attr}(?:\\s*=\\s*["'][^"']*["'])?`;
    return new RegExp(`<(${tag})\\b[^>]*${attrPattern}[^>]*>([\\s\\S]{1,300}?)<\\/\\1>`, 'gi');
  }

  // tag.class or .class
  const classMatch = /^([a-z][a-z0-9]*)?\.([a-z0-9_-]+)$/i.exec(raw);
  if (classMatch) {
    const tag = classMatch[1] ? escapeRegExp(classMatch[1]) : '[a-z][a-z0-9]*';
    const cls = escapeRegExp(classMatch[2]);
    return new RegExp(
      `<(${tag})\\b[^>]*\\bclass\\s*=\\s*["'](?:[^"']*\\s)?${cls}(?:\\s[^"']*)?["'][^>]*>([\\s\\S]{1,300}?)<\\/\\1>`,
      'gi'
    );
  }

  // tag#id or #id
  const idMatch = /^([a-z][a-z0-9]*)?#([a-z0-9_-]+)$/i.exec(raw);
  if (idMatch) {
    const tag = idMatch[1] ? escapeRegExp(idMatch[1]) : '[a-z][a-z0-9]*';
    const idVal = escapeRegExp(idMatch[2]);
    return new RegExp(
      `<(${tag})\\b[^>]*\\bid\\s*=\\s*["']${idVal}["'][^>]*>([\\s\\S]{1,300}?)<\\/\\1>`,
      'gi'
    );
  }

  // Plain tag name (e.g. h3, td, div, span)
  if (/^[a-z][a-z0-9]*$/i.test(raw)) {
    const tag = escapeRegExp(raw);
    return new RegExp(`<(${tag})\\b[^>]*>([\\s\\S]{1,300}?)<\\/\\1>`, 'gi');
  }

  return null;
}

function findLastLabel(beforeHtml, { selectorRegex, labelRegex, labelGroup }) {
  const safeBefore = String(beforeHtml || '').replace(/<[^>]*$/, '');

  if (selectorRegex) {
    selectorRegex.lastIndex = 0;
    let last = '';
    let m;
    while ((m = selectorRegex.exec(safeBefore)) !== null) {
      if (m[0].length === 0) {
        selectorRegex.lastIndex++;
        continue;
      }
      const text = decodeHtmlText(m[2]);
      if (text.length >= 2 && text.length <= 160 && !HEX40_EXACT_RE.test(text)) {
        last = text;
      }
    }
    if (last) return last;
  }

  if (labelRegex) {
    labelRegex.lastIndex = 0;
    let last = '';
    let m;
    while ((m = labelRegex.exec(safeBefore)) !== null) {
      if (m[0].length === 0) {
        labelRegex.lastIndex++;
        continue;
      }
      const candidate = m[labelGroup] ?? m[1] ?? m[0];
      const text = decodeHtmlText(candidate);
      if (text.length >= 2 && text.length <= 160 && !HEX40_EXACT_RE.test(text)) {
        last = text;
      }
    }
    if (last) return last;
  }

  return '';
}

function extractGenericJsonIds(data, parentName = '', out = []) {
  if (Array.isArray(data)) {
    for (const item of data) {
      if (typeof item === 'string' && HEX40_EXACT_RE.test(item)) {
        out.push({ cid: item.toLowerCase(), name: parentName || item, tags: [], protocol: 'acestream' });
      } else if (item && typeof item === 'object') {
        extractGenericJsonIds(item, parentName, out);
      }
    }
    return out;
  }
  if (data && typeof data === 'object') {
    let nameHint = '';
    let cid = '';
    let streamKind = 'content_id';
    const nested = [];

    for (const [k, v] of Object.entries(data)) {
      if (typeof v === 'string') {
        if (/name|title|channel|label/i.test(k) && !nameHint) nameHint = v.trim();
        if (HEX40_EXACT_RE.test(v)) {
          if (/^content_?id$/i.test(k)) {
            cid = v.toLowerCase();
            streamKind = 'content_id';
          } else if (/^infohash$/i.test(k) && !cid) {
            cid = v.toLowerCase();
            streamKind = 'infohash';
          } else if (!cid) {
            cid = v.toLowerCase();
          }
        }
      } else if (v && typeof v === 'object') {
        nested.push([k, v]);
      }
    }

    if (cid) {
      out.push({ cid, name: nameHint || parentName || cid, tags: [], protocol: 'acestream', streamKind });
    }
    for (const [k, v] of nested) {
      extractGenericJsonIds(v, nameHint || k, out);
    }
  }
  return out;
}

/**
 * Resolve path to external local sources config.
 * Supports ACEDECK_LOCAL_SOURCES_PATH override for isolated testing.
 */
export function getLocalSourcesConfigPath() {
  return process.env.ACEDECK_LOCAL_SOURCES_PATH || DEFAULT_LOCAL_CONFIG_PATH;
}

/**
 * Load and validate user-defined local source entries from disk.
 * Never throws; returns structured diagnostics if file is missing or malformed.
 */
export function loadLocalSourcesConfig(configPath = getLocalSourcesConfigPath()) {
  if (!configPath || !existsSync(configPath)) {
    return { exists: false, path: configPath, sources: [], error: null };
  }

  try {
    const raw = JSON.parse(readFileSync(configPath, 'utf-8'));
    const rawList = Array.isArray(raw)
      ? raw
      : isPlainObject(raw) && Array.isArray(raw.sources)
        ? raw.sources
        : null;

    if (!rawList) {
      return {
        exists: true,
        path: configPath,
        sources: [],
        error: 'Invalid local sources config: expected { "sources": [...] }',
      };
    }

    const sources = [];
    const seenIds = new Set();

    for (let i = 0; i < rawList.length; i++) {
      const entry = rawList[i];
      if (!isPlainObject(entry)) continue;

      const rawId = typeof entry.id === 'string' && entry.id.trim()
        ? entry.id.trim()
        : `local-src-${i + 1}`;
      const id = rawId.startsWith('local-') ? rawId : `local-${rawId}`;
      if (seenIds.has(id)) continue;

      const url = typeof entry.url === 'string' ? entry.url.trim() : '';
      const validUrl = isValidExternalHttpUrl(url);
      const name = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : id;
      const type = ['html', 'm3u', 'json'].includes(String(entry.type || 'html').toLowerCase())
        ? String(entry.type || 'html').toLowerCase()
        : 'html';
      const enabled = entry.enabled !== false;
      const tags = Array.isArray(entry.tags)
        ? entry.tags.filter(t => typeof t === 'string' && t.trim()).map(t => t.trim())
        : [];
      const defaultName = typeof entry.defaultName === 'string' && entry.defaultName.trim()
        ? entry.defaultName.trim().slice(0, 140)
        : '';
      const extract = isPlainObject(entry.extract) ? entry.extract : null;
      const headers = {};
      if (isPlainObject(entry.headers)) {
        for (const [hk, hv] of Object.entries(entry.headers)) {
          const canonicalKey = CANONICAL_ALLOWED_HEADERS[hk.toLowerCase()];
          if (typeof hv === 'string' && canonicalKey) {
            const safeVal = hv.replace(/[\r\n]+/g, ' ').trim().slice(0, 300);
            if (safeVal) headers[canonicalKey] = safeVal;
          }
        }
      }

      seenIds.add(id);
      sources.push({
        id,
        name,
        url,
        validUrl,
        type,
        enabled,
        tags,
        defaultName,
        extract,
        headers,
      });
    }

    return { exists: true, path: configPath, sources, error: null };
  } catch (err) {
    return {
      exists: true,
      path: configPath,
      sources: [],
      error: `Failed to parse local sources config: ${err?.message || err}`,
    };
  }
}

/**
 * Pure, deterministic extractor applying a local source's CSS Selector / Regex Pattern
 * rules to fetched text and returning normalized AceDeck stream items.
 */
export function extractByLocalConfig(bodyText, entry = {}) {
  const text = String(bodyText || '');
  const type = String(entry.type || 'html').toLowerCase();
  const baseTags = Array.isArray(entry.tags) ? entry.tags : [];
  const defaultName = typeof entry.defaultName === 'string' && entry.defaultName.trim()
    ? entry.defaultName.trim()
    : '';

  if (type === 'm3u') {
    const items = parseM3UText(text).map(item => ({
      ...item,
      tags: [...new Set([...(item.tags || []), ...baseTags])],
    }));
    return { ok: true, items };
  }

  if (type === 'json' && !entry.extract) {
    try {
      const data = JSON.parse(text);
      const items = extractGenericJsonIds(data).map(item => ({
        ...item,
        tags: [...new Set([...(item.tags || []), ...baseTags])],
      }));
      return { ok: true, items };
    } catch (err) {
      return { ok: false, items: [], error: `Invalid JSON response: ${err?.message || err}` };
    }
  }

  const extract = isPlainObject(entry.extract) ? entry.extract : null;
  const hasCustomRule = Boolean(
    extract &&
      ((typeof extract.pairPattern === 'string' && extract.pairPattern.trim()) ||
        (typeof extract.idPattern === 'string' && extract.idPattern.trim()) ||
        (typeof extract.labelSelector === 'string' && extract.labelSelector.trim()) ||
        (typeof extract.labelPattern === 'string' && extract.labelPattern.trim()))
  );

  if (!hasCustomRule) {
    const items = extractFromHTMLText(text).map(item => ({
      ...item,
      tags: [...new Set([...(item.tags || []), ...baseTags])],
    }));
    return { ok: true, items };
  }

  const items = [];
  const seen = new Set();

  // Mode 1: Combined pairPattern capturing both label and 40-char hex ID in one regex
  if (typeof extract.pairPattern === 'string' && extract.pairPattern.trim()) {
    const compiled = compileSafeRegex(extract.pairPattern, 'gi');
    if (!compiled.ok) return { ok: false, items: [], error: compiled.error };

    const labelGroup = Number.isInteger(extract.labelGroup) ? extract.labelGroup : 1;
    const idGroup = Number.isInteger(extract.idGroup) ? extract.idGroup : 2;
    let m;
    while ((m = compiled.regex.exec(text)) !== null) {
      if (m[0].length === 0) {
        compiled.regex.lastIndex++;
        continue;
      }
      const rawCid = String(m[idGroup] || '').trim();
      if (!HEX40_EXACT_RE.test(rawCid)) continue;
      const cid = rawCid.toLowerCase();
      if (seen.has(cid)) continue;
      seen.add(cid);

      const label = decodeHtmlText(m[labelGroup] || '');
      items.push({
        cid,
        name: label || defaultName || cid,
        tags: [...baseTags],
        protocol: 'acestream',
      });
    }
    return { ok: true, items };
  }

  // Mode 2: idPattern + optional labelSelector / labelPattern lookback
  const idPatternStr =
    typeof extract.idPattern === 'string' && extract.idPattern.trim()
      ? extract.idPattern.trim()
      : '([a-fA-F0-9]{40})';
  const compiledId = compileSafeRegex(idPatternStr, 'gi');
  if (!compiledId.ok) return { ok: false, items: [], error: compiledId.error };

  let selectorRegex = null;
  if (typeof extract.labelSelector === 'string' && extract.labelSelector.trim()) {
    selectorRegex = buildSelectorRegex(extract.labelSelector);
    if (!selectorRegex) {
      return { ok: false, items: [], error: `Unsupported labelSelector: ${extract.labelSelector}` };
    }
  }

  let labelRegex = null;
  if (typeof extract.labelPattern === 'string' && extract.labelPattern.trim()) {
    const compiledLabel = compileSafeRegex(extract.labelPattern, 'gi');
    if (!compiledLabel.ok) return { ok: false, items: [], error: compiledLabel.error };
    labelRegex = compiledLabel.regex;
  }

  const idGroup = Number.isInteger(extract.idGroup) ? extract.idGroup : 1;
  const labelGroup = Number.isInteger(extract.labelGroup) ? extract.labelGroup : 1;
  const lookbackChars =
    typeof extract.lookbackChars === 'number' && Number.isFinite(extract.lookbackChars)
      ? Math.max(100, Math.min(4000, Math.round(extract.lookbackChars)))
      : 800;

  let m;
  while ((m = compiledId.regex.exec(text)) !== null) {
    if (m[0].length === 0) {
      compiledId.regex.lastIndex++;
      continue;
    }
    const rawCid = String(m[idGroup] ?? m[1] ?? m[0] ?? '').trim();
    if (!HEX40_EXACT_RE.test(rawCid)) continue;
    const cid = rawCid.toLowerCase();
    if (seen.has(cid)) continue;
    seen.add(cid);

    const before = text.substring(Math.max(0, m.index - lookbackChars), m.index);
    const label = findLastLabel(before, { selectorRegex, labelRegex, labelGroup });
    items.push({
      cid,
      name: label || defaultName || cid,
      tags: [...baseTags],
      protocol: 'acestream',
    });
  }

  return { ok: true, items };
}

/**
 * Fetch and parse all enabled entries from the external local sources config.
 * Safely enforces per-hop SSRF URL validation, response size limits, timeouts, and per-source error isolation.
 */
export async function fetchLocalConfiguredSources(options = {}) {
  const configPath = options.configPath || getLocalSourcesConfigPath();
  const loaded = loadLocalSourcesConfig(configPath);
  const maxBytes =
    typeof options.maxResponseBytes === 'number' && Number.isFinite(options.maxResponseBytes) && options.maxResponseBytes > 0
      ? Math.round(options.maxResponseBytes)
      : MAX_RESPONSE_BYTES;

  if (!loaded.exists || loaded.error) {
    return {
      exists: loaded.exists,
      configPath: loaded.path,
      error: loaded.error,
      results: [],
      extracted: [],
    };
  }

  const enabled = loaded.sources.filter(s => s.enabled);
  if (enabled.length === 0) {
    return {
      exists: true,
      configPath: loaded.path,
      error: null,
      results: [],
      extracted: [],
    };
  }

  const settled = await Promise.allSettled(
    enabled.map(async src => {
      if (!src.validUrl) {
        return { status: 'error', items: [], error: 'Invalid or blocked source URL' };
      }
      try {
        const fetched = await fetchSafeExternal(src.url, {
          headers: {
            'User-Agent': BROWSER_UA,
            Accept:
              src.type === 'json'
                ? 'application/json'
                : 'text/html,application/xhtml+xml,text/plain,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
            ...src.headers,
          },
          timeoutMs: FETCH_TIMEOUT_MS,
          maxBytes,
        });

        if (fetched.blocked) {
          return { status: 'error', items: [], error: fetched.statusText || 'Invalid or blocked redirect URL' };
        }
        if (!fetched.ok) {
          return { status: 'error', items: [], error: `HTTP ${fetched.status} ${fetched.statusText || ''}`.trim() };
        }
        if (src.type === 'json' && fetched.capped) {
          return { status: 'error', items: [], error: 'JSON response exceeded size limit' };
        }

        const parsed = extractByLocalConfig(fetched.body, src);
        if (!parsed.ok) {
          return { status: 'error', items: [], error: parsed.error || 'Extraction failed' };
        }
        return { status: 'ok', items: parsed.items };
      } catch (err) {
        if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
          return { status: 'timeout', items: [], error: 'Request timed out' };
        }
        return { status: 'error', items: [], error: String(err?.message || err) };
      }
    })
  );

  const results = [];
  const extracted = [];

  for (let i = 0; i < settled.length; i++) {
    const src = enabled[i];
    const outcome = settled[i];
    if (outcome.status === 'fulfilled') {
      results.push({
        sourceId: src.id,
        name: src.name,
        status: outcome.value.status,
        extractedCount: outcome.value.items.length,
        error: outcome.value.error || undefined,
      });
      for (const item of outcome.value.items) {
        extracted.push({ ...item, sourceId: src.id });
      }
    } else {
      results.push({
        sourceId: src.id,
        name: src.name,
        status: 'error',
        extractedCount: 0,
        error: String(outcome.reason),
      });
    }
  }

  return {
    exists: true,
    configPath: loaded.path,
    error: null,
    results,
    extracted,
  };
}
