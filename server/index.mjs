// ── AceDeck Server — Express Entry Point & Route Wiring ──

import express from 'express';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { corsMiddleware, errorHandler, originAndCsrfGuard } from './middleware/security.mjs';
import { storeRouter } from './routes/store.mjs';
import { engineRouter } from './routes/engine.mjs';
import { sourcesRouter, startBackgroundAutoSync } from './routes/sources.mjs';
import { scheduleRouter } from './routes/schedule.mjs';
import { discoverRouter } from './routes/discover.mjs';
import { hlsProxyRouter } from './routes/hls-proxy.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = parseInt(process.env.ACEDECK_PORT, 10) || 3069;
const DIST_DIR = join(__dirname, '..', 'dist');

const app = express();

// Security & JSON body parsing
app.use(corsMiddleware);
app.use(originAndCsrfGuard);
app.use(express.json({ limit: '10mb' }));

// API Routes
app.use(storeRouter);
app.use(engineRouter);
app.use(sourcesRouter);
app.use(scheduleRouter);
app.use(discoverRouter);
app.use(hlsProxyRouter);

// JSON 404 for unknown API endpoints
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API route not found' });
});

// Production static serving (built Vite SPA in dist/)
if (existsSync(join(DIST_DIR, 'index.html'))) {
  app.use(express.static(DIST_DIR));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(join(DIST_DIR, 'index.html'));
  });
}

// Express error middleware
app.use(errorHandler);

/* ── Start (skip auto-listen when imported in unit tests) ── */

const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isDirectRun) {
  app.listen(PORT, '127.0.0.1', () => {
    console.log(`\n  🎛️  AceDeck Server running on http://127.0.0.1:${PORT}\n`);
    startBackgroundAutoSync();
  });
}

// Re-export core helpers for backward compatibility with unit tests
export {
  isAllowedEngineHost,
  isAllowedEngineOrigin,
  isSameOriginUrl,
  isValidHttpUrl,
  isValidExternalHttpUrl,
  validateStorePayload,
} from './validation.mjs';
export { migrateStoreIfNeeded, loadStore, saveStore, withStoreLock, CURRENT_STORE_VERSION } from './store.mjs';
export { mergeExtracted, crossPollinateLogos, pruneDeadStreams, reconcileAndMergeChannels } from './channel-merge.mjs';
export { app };
