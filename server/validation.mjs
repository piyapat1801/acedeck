// ── AceDeck Server — Input, URL, SSRF & Store Payload Validation ──

const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata.goog',
]);

export const hasOwn = (obj, k) => Object.prototype.hasOwnProperty.call(obj, k);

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
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!host) return false;
    if (BLOCKED_METADATA_HOSTS.has(host)) return false;
    if (host.startsWith('169.254.') || host.startsWith('::ffff:a9fe:')) return false;
    return true;
  } catch {
    return false;
  }
}

export function validateStorePayload(body) {
  if (!isPlainObject(body)) return { ok: false, error: 'Store payload must be an object' };
  if (!isPlainObject(body.settings)) return { ok: false, error: 'Missing or invalid settings object' };

  const { engineHost, enginePort, probeDurationSec, preferredPlayer, vlcNetworkCachingMs, autoSyncIntervalHours } = body.settings;
  if (typeof engineHost !== 'string' || !isAllowedEngineHost(engineHost)) {
    return { ok: false, error: 'Invalid settings.engineHost (must be loopback or RFC1918 LAN IP)' };
  }
  const port = Number(enginePort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: 'Invalid settings.enginePort (must be 1-65535)' };
  }
  if (probeDurationSec !== undefined) {
    const dur = Number(probeDurationSec);
    if (!Number.isFinite(dur) || dur < 1 || dur > 60) {
      return { ok: false, error: 'Invalid settings.probeDurationSec (must be 1-60)' };
    }
  }
  if (preferredPlayer !== undefined && !['auto', 'aceplayer', 'vlc'].includes(preferredPlayer)) {
    return { ok: false, error: 'Invalid settings.preferredPlayer (must be auto, aceplayer, or vlc)' };
  }
  if (vlcNetworkCachingMs !== undefined) {
    const cacheMs = Number(vlcNetworkCachingMs);
    if (!Number.isFinite(cacheMs) || cacheMs < 500 || cacheMs > 30000) {
      return { ok: false, error: 'Invalid settings.vlcNetworkCachingMs (must be 500-30000)' };
    }
  }
  if (autoSyncIntervalHours !== undefined) {
    const hours = Number(autoSyncIntervalHours);
    if (!Number.isFinite(hours) || hours < 0 || hours > 72) {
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
  if (!Array.isArray(body.schedule)) return { ok: false, error: 'Missing or invalid schedule array' };
  if (body.hiddenChannels !== undefined) {
    if (!isPlainObject(body.hiddenChannels)) {
      return { ok: false, error: 'Invalid hiddenChannels map' };
    }
    for (const [k, v] of Object.entries(body.hiddenChannels)) {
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
