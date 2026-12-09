// ── AceDeck Server — Security Middleware & Error Handling ──

import cors from 'cors';

const ALLOWED_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::([1-9]\d{0,4}))?$/i;
const ALLOWED_HOST_RE = /^(localhost|127\.0\.0\.1|\[::1\])(?::([1-9]\d{0,4}))?$/i;
const MUTATING_POST_RE =
  /^\/api\/(store(\/curate)?|probe|discover|engine\/(play|settings)|sources\/sync-(all|local)|sources\/sync\/[^/]+|schedule\/sync|channels\/[^/]+\/find-backups)\/?$/i;

export function isAllowedOrigin(origin) {
  if (typeof origin !== 'string') return false;
  const trimmed = origin.trim();
  const m = ALLOWED_ORIGIN_RE.exec(trimmed);
  if (!m) return false;
  if (m[2] !== undefined) {
    const port = Number(m[2]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  }
  return true;
}

/**
 * Validate HTTP Host header to prevent DNS rebinding attacks against the localhost API.
 */
export function isAllowedHostHeader(hostHeader) {
  if (typeof hostHeader !== 'string') return false;
  const trimmed = hostHeader.trim();
  const m = ALLOWED_HOST_RE.exec(trimmed);
  if (!m) return false;
  if (m[2] !== undefined) {
    const port = Number(m[2]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  }
  return true;
}

export const corsMiddleware = cors({
  origin(origin, callback) {
    if (!origin || isAllowedOrigin(origin)) return callback(null, true);
    return callback(null, false);
  },
});

export function originAndCsrfGuard(req, res, next) {
  const host = req.headers.host;
  if (!isAllowedHostHeader(host)) {
    return res.status(403).json({ error: 'Host not allowed' });
  }

  const origin = req.headers.origin;
  if (origin && !isAllowedOrigin(origin)) {
    return res.status(403).json({ error: 'Origin not allowed' });
  }

  const secFetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
  if (/^\/api(?:\/|$)/i.test(req.path || '') && secFetchSite === 'cross-site') {
    if (!origin || !isAllowedOrigin(origin)) {
      return res.status(403).json({ error: 'Cross-site request not allowed' });
    }
  }

  if (req.method === 'POST' && origin && MUTATING_POST_RE.test(req.path)) {
    const ct = String(req.headers['content-type'] || '').toLowerCase();
    const mediaType = ct.split(';')[0].trim();
    const contentLength = Number(req.headers['content-length'] || 0);
    const hasBody = contentLength > 0 || Boolean(req.headers['transfer-encoding']);
    if (ct ? mediaType !== 'application/json' : hasBody) {
      return res.status(415).json({ error: 'Content-Type must be application/json' });
    }
  }
  next();
}

export const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

export function errorHandler(err, _req, res, _next) {
  if (res.headersSent) return _next(err);

  const rawStatus = Number(err?.status ?? err?.statusCode);
  const status = Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500;

  if (status >= 500) {
    console.error('[server] Unhandled error:', err);
    return res.status(status).json({ error: 'Internal server error' });
  }

  if (status === 413 || err?.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Request payload too large' });
  }
  if (status === 400 && (err?.type === 'entity.parse.failed' || err instanceof SyntaxError)) {
    return res.status(400).json({ error: 'Invalid JSON payload' });
  }
  return res.status(status).json({ error: 'Bad request' });
}
