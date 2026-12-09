// ── Shared Input, URL, SSRF & Store Payload Validation ──
// Single source of truth used by both server/ and src/ (Node 16+ & Vite/Browser).

export const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata.goog',
  'metadata.azure.internal',
  'metadata',
  'instance-data',
  '100.100.100.200',
  '0.0.0.0',
  '::',
  'fd00:ec2::254',
]);

export const hasOwn = (obj, k) => Object.prototype.hasOwnProperty.call(obj, k);

export function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function isReservedPrototypeKey(key) {
  return typeof key === 'string' && FORBIDDEN_OBJECT_KEYS.has(key);
}

export function isForbiddenKey(k) {
  return typeof k !== 'string' || k.length === 0 || FORBIDDEN_OBJECT_KEYS.has(k);
}

function isLoopbackHost(h) {
  return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}

function isBlockedIPv4Octets(a, b, c, d) {
  if (a === 169 && b === 254) return true; // link-local / cloud metadata (AWS/GCP/Azure)
  if (a === 100 && b === 100 && c === 100 && d === 200) return true; // Alibaba Cloud metadata
  if (a === 0) return true; // 0.0.0.0/8 unspecified ("this host")
  return false;
}

function parseIPv4Octets(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const octets = m.slice(1).map(Number);
  if (octets.some((n, idx) => n > 255 || String(n) !== m[idx + 1])) return null;
  return octets;
}

function parseIPv6Hextets(rawHost) {
  const addr = String(rawHost || '').split('%')[0].toLowerCase();
  if (!addr || !addr.includes(':')) return null;

  // Handle optional dotted-quad IPv4 suffix (e.g. ::ffff:169.254.169.254)
  let normalized = addr;
  const lastColon = normalized.lastIndexOf(':');
  const tail = normalized.slice(lastColon + 1);
  if (tail.includes('.')) {
    const octets = parseIPv4Octets(tail);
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

function isBlockedIPv6(host) {
  const h = parseIPv6Hextets(host);
  if (!h) return true; // malformed IPv6 literal

  // Unspecified address :: (all zeros)
  if (h.every(v => v === 0)) return true;

  // Link-local fe80::/10 (fe80..febf)
  if ((h[0] & 0xffc0) === 0xfe80) return true;

  // AWS IMDSv2 IPv6 fd00:ec2::254
  if (
    h[0] === 0xfd00 &&
    h[1] === 0x0ec2 &&
    h[2] === 0 &&
    h[3] === 0 &&
    h[4] === 0 &&
    h[5] === 0 &&
    h[6] === 0 &&
    h[7] === 0x0254
  ) {
    return true;
  }

  // IPv4-mapped (::ffff:w.x.y.z), IPv4-translated (::ffff:0:w.x.y.z),
  // NAT64 (64:ff9b::w.x.y.z), or IPv4-compatible (::w.x.y.z, excluding ::1)
  const isV4Mapped =
    h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff;
  const isV4Translated =
    h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0xffff && h[5] === 0;
  const isNat64 =
    h[0] === 0x0064 && h[1] === 0xff9b && (h[2] === 0 || h[2] === 1) && h[3] === 0 && h[4] === 0 && h[5] === 0;
  const isV4Compatible =
    h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0 &&
    !(h[6] === 0 && h[7] === 1);

  if (isV4Mapped || isV4Translated || isNat64 || isV4Compatible) {
    const a = h[6] >> 8;
    const b = h[6] & 0xff;
    const c = h[7] >> 8;
    const d = h[7] & 0xff;
    if (isBlockedIPv4Octets(a, b, c, d)) return true;
  }

  return false;
}

export function isIpLiteral(rawHost) {
  if (typeof rawHost !== 'string') return false;
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!host) return false;
  if (host.includes(':')) return parseIPv6Hextets(host) !== null;
  return parseIPv4Octets(host) !== null;
}

export function isBlockedIpAddress(rawIp) {
  if (typeof rawIp !== 'string') return true;
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!ip) return true;
  if (BLOCKED_METADATA_HOSTS.has(ip)) return true;
  if (ip.includes(':')) {
    return isBlockedIPv6(ip);
  }
  const octets = parseIPv4Octets(ip);
  if (octets) {
    return isBlockedIPv4Octets(octets[0], octets[1], octets[2], octets[3]);
  }
  return false;
}

export function sanitizeSettings(raw, defaults) {
  const base = isPlainObject(defaults) ? { ...defaults } : {};
  if (!isPlainObject(raw)) return base;
  const out = { ...base };
  for (const [k, v] of Object.entries(raw)) {
    if (!k || isReservedPrototypeKey(k)) continue;
    if (k === 'engineHost') {
      if (typeof v === 'string' && isAllowedEngineHost(v)) out[k] = v.trim();
      continue;
    }
    if (k === 'enginePort') {
      if (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 65535) out[k] = v;
      continue;
    }
    if (k === 'probeDurationSec') {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 1 && v <= 60) out[k] = v;
      continue;
    }
    if (k === 'autoPromote') {
      if (typeof v === 'boolean') out[k] = v;
      continue;
    }
    if (k === 'preferredPlayer') {
      if (v === 'auto' || v === 'aceplayer' || v === 'vlc') out[k] = v;
      continue;
    }
    if (k === 'vlcNetworkCachingMs') {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 500 && v <= 30000) out[k] = v;
      continue;
    }
    if (k === 'autoSyncIntervalHours') {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 72) out[k] = v;
      continue;
    }
    out[k] = v;
  }
  return out;
}

export function buildEngineUrl(engineHost, enginePort) {
  const raw = String(engineHost || '127.0.0.1').trim().replace(/^\[|\]$/g, '');
  const hostPart = raw.includes(':') ? `[${raw}]` : raw;
  return `http://${hostPart}:${enginePort}`;
}

export function isAllowedEngineHost(host) {
  if (typeof host !== 'string') return false;
  const trimmed = host.trim().toLowerCase();
  if (!trimmed) return false;
  if (
    trimmed === 'localhost' ||
    trimmed === '127.0.0.1' ||
    trimmed === '::1' ||
    trimmed === '[::1]'
  ) {
    return true;
  }

  const octets = parseIPv4Octets(trimmed);
  if (!octets) return false;

  const [a, b] = octets;
  if (a === 169 && b === 254) return false; // explicitly reject link-local / cloud metadata
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

export function isValidHttpUrl(urlStr) {
  if (typeof urlStr !== 'string') return false;
  try {
    const u = new URL(urlStr.trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isValidExternalHttpUrl(urlStr) {
  if (typeof urlStr !== 'string') return false;
  try {
    const u = new URL(urlStr.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
    if (!host) return false;
    if (BLOCKED_METADATA_HOSTS.has(host)) return false;

    if (host.includes(':')) {
      return !isBlockedIPv6(host);
    }

    const octets = parseIPv4Octets(host);
    if (octets) {
      return !isBlockedIPv4Octets(octets[0], octets[1], octets[2], octets[3]);
    }

    return true;
  } catch {
    return false;
  }
}

export function sanitizeHiddenChannels(raw) {
  if (!isPlainObject(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!isForbiddenKey(k) && typeof v === 'string') {
      out[k] = v.slice(0, 200);
    }
  }
  return out;
}

export function sanitizeChannelsMap(raw) {
  if (!isPlainObject(raw)) return {};
  const out = {};
  for (const [k, ch] of Object.entries(raw)) {
    if (isForbiddenKey(k) || !isPlainObject(ch)) continue;
    const safeIds = Array.isArray(ch.ids)
      ? ch.ids.filter(id => isPlainObject(id))
      : [];
    out[k] = {
      ...ch,
      canonicalName: typeof ch.canonicalName === 'string' ? ch.canonicalName : k,
      ids: safeIds,
    };
  }
  return out;
}

export function validateStorePayload(body) {
  if (!isPlainObject(body)) return { ok: false, error: 'Store payload must be an object' };
  for (const key of Object.keys(body)) {
    if (isReservedPrototypeKey(key)) {
      return { ok: false, error: `Invalid store payload key: reserved prototype key "${key}" is not allowed` };
    }
  }
  if (!isPlainObject(body.settings)) return { ok: false, error: 'Missing or invalid settings object' };
  for (const key of Object.keys(body.settings)) {
    if (isReservedPrototypeKey(key)) {
      return { ok: false, error: `Invalid settings key: reserved prototype key "${key}" is not allowed` };
    }
  }

  const {
    engineHost,
    enginePort,
    probeDurationSec,
    preferredPlayer,
    vlcNetworkCachingMs,
    autoSyncIntervalHours,
  } = body.settings;
  if (typeof engineHost !== 'string' || !isAllowedEngineHost(engineHost)) {
    return { ok: false, error: 'Invalid settings.engineHost (must be loopback or RFC1918 LAN IP)' };
  }
  if (typeof enginePort !== 'number' || !Number.isInteger(enginePort) || enginePort < 1 || enginePort > 65535) {
    return { ok: false, error: 'Invalid settings.enginePort (must be 1-65535)' };
  }
  if (probeDurationSec !== undefined) {
    if (typeof probeDurationSec !== 'number' || !Number.isFinite(probeDurationSec) || probeDurationSec < 1 || probeDurationSec > 60) {
      return { ok: false, error: 'Invalid settings.probeDurationSec (must be 1-60)' };
    }
  }
  if (preferredPlayer !== undefined && !['auto', 'aceplayer', 'vlc'].includes(preferredPlayer)) {
    return { ok: false, error: 'Invalid settings.preferredPlayer (must be auto, aceplayer, or vlc)' };
  }
  if (vlcNetworkCachingMs !== undefined) {
    if (typeof vlcNetworkCachingMs !== 'number' || !Number.isFinite(vlcNetworkCachingMs) || vlcNetworkCachingMs < 500 || vlcNetworkCachingMs > 30000) {
      return { ok: false, error: 'Invalid settings.vlcNetworkCachingMs (must be 500-30000)' };
    }
  }
  if (autoSyncIntervalHours !== undefined) {
    if (typeof autoSyncIntervalHours !== 'number' || !Number.isFinite(autoSyncIntervalHours) || autoSyncIntervalHours < 0 || autoSyncIntervalHours > 72) {
      return { ok: false, error: 'Invalid settings.autoSyncIntervalHours (must be 0-72)' };
    }
  }
  if (!Array.isArray(body.sources)) return { ok: false, error: 'Missing or invalid sources array' };
  for (const src of body.sources) {
    if (!isPlainObject(src) || !isValidExternalHttpUrl(src.url)) {
      return { ok: false, error: 'Invalid source URL (must be http:// or https:// and non-metadata)' };
    }
    if (src.mirrorUrls !== undefined) {
      if (!Array.isArray(src.mirrorUrls) || !src.mirrorUrls.every(isValidExternalHttpUrl)) {
        return { ok: false, error: 'Invalid source mirrorUrls (must be valid http/https URLs)' };
      }
    }
  }
  if (!isPlainObject(body.channels)) return { ok: false, error: 'Missing or invalid channels map' };
  for (const [k, ch] of Object.entries(body.channels)) {
    if (!k) {
      return { ok: false, error: 'Invalid channels key: empty key is not allowed' };
    }
    if (isReservedPrototypeKey(k)) {
      return { ok: false, error: `Invalid channels key: reserved prototype key "${k}" is not allowed` };
    }
    if (!isPlainObject(ch)) {
      return { ok: false, error: `Invalid channels entry "${k}" (must be an object with ids array)` };
    }
    if (typeof ch.canonicalName !== 'string') {
      return { ok: false, error: 'Invalid channel canonicalName (must be a string)' };
    }
    if (!Array.isArray(ch.ids) || !ch.ids.every(isPlainObject)) {
      return { ok: false, error: 'Invalid channel ids (must be an array of stream objects)' };
    }
  }
  if (!Array.isArray(body.schedule) || !body.schedule.every(isPlainObject)) {
    return { ok: false, error: 'Missing or invalid schedule array' };
  }
  if (body.lastScheduleSyncAt !== undefined && body.lastScheduleSyncAt !== null) {
    if (typeof body.lastScheduleSyncAt !== 'string' || body.lastScheduleSyncAt.length > 64) {
      return { ok: false, error: 'Invalid lastScheduleSyncAt (must be ISO date string or null)' };
    }
  }
  if (body.hiddenChannels !== undefined) {
    if (!isPlainObject(body.hiddenChannels)) {
      return { ok: false, error: 'Invalid hiddenChannels map' };
    }
    for (const [k, v] of Object.entries(body.hiddenChannels)) {
      if (isReservedPrototypeKey(k)) {
        return { ok: false, error: `Invalid hiddenChannels key: reserved prototype key "${k}" is not allowed` };
      }
      if (!k || typeof v !== 'string' || v.length > 200) {
        return { ok: false, error: 'Invalid hiddenChannels entry (must map non-empty safe key to channel name string)' };
      }
    }
  }

  return { ok: true };
}

export function isAllowedEngineUrl(urlStr, configuredHost) {
  if (!isValidHttpUrl(urlStr)) return false;
  try {
    const trimmed = urlStr.trim();
    if (trimmed.includes('#')) return false;
    const u = new URL(trimmed);
    if (u.username || u.password) return false;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!isAllowedEngineHost(host)) return false;
    const cfg = String(configuredHost || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
    return isLoopbackHost(host) || (cfg !== '' && host === cfg);
  } catch {
    return false;
  }
}

/**
 * Strict clean-origin check for POST /api/probe `engineUrl` override.
 * Rejects path, query, hash, userinfo, non-matching port, and LAN-to-localhost pivot.
 */
export function isAllowedEngineOrigin(urlStr, configuredHost, configuredPort) {
  if (!isValidHttpUrl(urlStr)) return false;
  try {
    const trimmed = urlStr.trim();
    if (/[?#]/.test(trimmed)) return false;
    const u = new URL(trimmed);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    if (u.pathname !== '/' || u.search !== '' || u.hash !== '') return false;
    // Reject any path segments (including /.. or //) beyond bare origin or single trailing slash
    const afterAuthority = trimmed.replace(/^https?:\/\/[^/?#]+/i, '');
    if (afterAuthority !== '' && afterAuthority !== '/') return false;

    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!isAllowedEngineHost(host)) return false;

    const cfg = String(configuredHost || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (!cfg) {
      if (!isLoopbackHost(host)) return false;
    } else if (isLoopbackHost(cfg)) {
      if (!isLoopbackHost(host)) return false;
    } else if (host !== cfg) {
      return false;
    }

    if (configuredPort !== undefined && configuredPort !== null) {
      const urlPort = u.port ? Number(u.port) : (u.protocol === 'https:' ? 443 : 80);
      if (urlPort !== Number(configuredPort)) return false;
    }

    return true;
  } catch {
    return false;
  }
}

/**
 * Exact same-origin check (scheme + host + port) with userinfo rejected.
 * Prevents a compromised LAN engine from pivoting stat_url/command_url to localhost.
 */
export function isSameOriginUrl(urlStr, baseUrl) {
  if (typeof urlStr !== 'string' || typeof baseUrl !== 'string') return false;
  try {
    const trimmed = urlStr.trim();
    if (trimmed.includes('#')) return false;
    const u = new URL(trimmed);
    const base = new URL(baseUrl.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    return u.origin === base.origin;
  } catch {
    return false;
  }
}

/**
 * Resolve an Ace Stream Engine callback URL (`stat_url`, `command_url`, `playback_url`).
 * Allows exact same-origin URLs OR rewrites engine-reported loopback (`127.0.0.1` on the
 * same port) to the configured LAN engine host while rejecting `#` fragments and userinfo.
 */
export function resolveEngineCallbackUrl(rawUrl, engineUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const trimmed = rawUrl.trim();
    if (trimmed.includes('#')) return null;
    const u = new URL(trimmed);
    const eng = new URL(String(engineUrl || '').trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.username || u.password) return null;
    if (u.origin === eng.origin) return u.toString();
    const uHost = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const defaultPort = (proto) => (proto === 'https:' ? '443' : '80');
    const uPort = u.port || defaultPort(u.protocol);
    const engPort = eng.port || defaultPort(eng.protocol);
    if (isLoopbackHost(uHost) && uPort === engPort) {
      u.protocol = eng.protocol;
      u.hostname = eng.hostname;
      u.port = eng.port;
      return u.toString();
    }
    return null;
  } catch {
    return null;
  }
}
