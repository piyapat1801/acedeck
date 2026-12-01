// ── Node 16 Fetch Polyfill ──
// Node 18+ has global fetch and AbortSignal.timeout; Node 16 does not.
// This module provides them using node-fetch@2 and AbortController.

import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let _fetch;
if (typeof globalThis.fetch === 'function') {
  _fetch = globalThis.fetch;
} else {
  _fetch = require('node-fetch');
}

/**
 * AbortSignal.timeout polyfill for Node 16.
 * Returns an AbortSignal that aborts after `ms` milliseconds.
 */
function abortSignalTimeout(ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  // Prevent timer from keeping Node process alive
  if (timer.unref) timer.unref();
  return controller.signal;
}

export { _fetch as fetch, abortSignalTimeout };
