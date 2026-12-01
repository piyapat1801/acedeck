// ── Node 16 Fetch Polyfill ──
// Node 18+ has global fetch; Node 16 does not.
// This module provides fetch and fetchWithTimeout using node-fetch@2 and AbortController.

import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let _fetch;
if (typeof globalThis.fetch === 'function') {
  _fetch = globalThis.fetch;
} else {
  _fetch = require('node-fetch');
}

/**
 * Run a fetch with a bounded timeout and guaranteed timer cleanup.
 */
async function fetchWithTimeout(url, options = {}, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (timer.unref) timer.unref();

  const onParentAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) {
      clearTimeout(timer);
      controller.abort();
    } else {
      options.signal.addEventListener?.('abort', onParentAbort, { once: true });
    }
  }

  try {
    return await _fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener?.('abort', onParentAbort);
  }
}

export { _fetch as fetch, fetchWithTimeout };
