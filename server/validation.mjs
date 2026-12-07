// ── AceDeck Server — Input, URL, SSRF & Store Payload Validation ──

const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  '100.100.100.200',
  'fd00:ec2::254',
  'metadata.google.internal',
  'metadata.goog',
  'metadata.azure.internal',
  'metadata',
  'instance-data',
]);

const IPV6_LINK_LOCAL_RE = /^fe[89ab][0-9a-f]:/;
const RESERVED_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const hasOwn = (obj, k) => Object.prototype.hasOwnProperty.call(obj, k);

export function isReservedPrototypeKey(key) {
  return typeof key === 'string' && RESERVED_PROTO_KEYS.has(key);
}

export function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function buildEngineUrl(engineHost, enginePort) {
  const raw = String(engineHost || '127.0.0.1').trim().replace(/^\[|\]$/g, '');
  const hostPart = raw.includes(':') ? `[${raw}]` : raw;
  return `http://${hostPart}:${enginePort}`;
}

export function isAllowedEngineHost(host) {
  if (typeof host !== 'string') return false;
  const h = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return false;
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1') return true;

  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const octets = m.slice(1).map(Number);
  if (octets.some((n, idx) => n > 255 || String(n) !== m[idx + 1])) return false;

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
    if (
      host.startsWith('169.254.') ||
      host.startsWith('::ffff:a9fe:') ||
      host.startsWith('::a9fe:') ||
      host.startsWith('::ffff:6464:64c8') ||
      host.startsWith('::6464:64c8') ||
      IPV6_LINK_LOCAL_RE.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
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

  const { engineHost, enginePort, probeDurationSec, preferredPlayer, vlcNetworkCachingMs, autoSyncIntervalHours } = body.settings;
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
  for (const [key, ch] of Object.entries(body.channels)) {
    if (!key) {
      return { ok: false, error: 'Invalid channels key: empty key is not allowed' };
    }
    if (isReservedPrototypeKey(key)) {
      return { ok: false, error: `Invalid channels key: reserved prototype key "${key}" is not allowed` };
    }
    if (!isPlainObject(ch) || !Array.isArray(ch.ids)) {
      return { ok: false, error: `Invalid channels entry "${key}" (must be an object with ids array)` };
    }
  }
  if (!Array.isArray(body.schedule)) return { ok: false, error: 'Missing or invalid schedule array' };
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
        return { ok: false, error: 'Invalid hiddenChannels entry (must map non-empty key to channel name string)' };
      }
    }
  }

  return { ok: true };
}

export function isAllowedEngineUrl(urlStr, configuredHost) {
  if (!isValidHttpUrl(urlStr)) return false;
  try {
    const u = new URL(urlStr.trim());
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!isAllowedEngineHost(host)) return false;
    const cfg = String(configuredHost || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || (cfg !== '' && host === cfg);
  } catch {
    return false;
  }
}

export function resolveEngineCallbackUrl(rawUrl, engineUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const u = new URL(rawUrl.trim());
    const eng = new URL(String(engineUrl || '').trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.origin === eng.origin) return u.toString();
    const uHost = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const isLoopback = uHost === '127.0.0.1' || uHost === 'localhost' || uHost === '::1';
    const defaultPort = (proto) => (proto === 'https:' ? '443' : '80');
    const uPort = u.port || defaultPort(u.protocol);
    const engPort = eng.port || defaultPort(eng.protocol);
    if (isLoopback && uPort === engPort) {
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
