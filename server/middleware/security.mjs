// ── AceDeck Server — Security Middleware & Error Handling ──

import cors from 'cors';

const ALLOWED_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const MUTATING_POST_RE =
  /^\/api\/(store(\/curate)?|probe|discover|engine\/(play|settings)|sources\/sync-(all|local)|sources\/sync\/[^/]+|schedule\/sync|channels\/[^/]+\/find-backups)\/?$/i;

export const corsMiddleware = cors({
  origin(origin, callback) {
    if (!origin || ALLOWED_ORIGIN_RE.test(origin)) return callback(null, true);
    return callback(null, false);
  },
});

export function originAndCsrfGuard(req, res, next) {
  const origin = req.headers.origin;
  if (origin && !ALLOWED_ORIGIN_RE.test(origin)) {
    return res.status(403).json({ error: 'Origin not allowed' });
  }
  if (req.method === 'POST' && origin && MUTATING_POST_RE.test(req.path)) {
    const ct = String(req.headers['content-type'] || '').toLowerCase();
    const contentLength = Number(req.headers['content-length'] || 0);
    const hasBody = contentLength > 0 || Boolean(req.headers['transfer-encoding']);
    if (ct ? !ct.includes('application/json') : hasBody) {
      return res.status(415).json({ error: 'Content-Type must be application/json' });
    }
  }
  next();
}

export const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

export function errorHandler(err, _req, res, _next) {
  console.error('[server] Unhandled error:', err);
  res.status(500).json({ error: String(err?.message || 'Internal server error') });
}
