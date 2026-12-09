/* ── Pure Playback Stream Identity Resolution Helpers (Relative imports for esbuild unit tests) ── */

import type { Channel } from '../types';

/**
 * Re-resolve a stream's index in the latest channel object by its immutable identity
 * (`streamUrl` for HLS or `cid` for Ace Stream) so concurrent sync/re-sort mutations
 * never promote or mark the wrong backup index.
 */
export function resolveChannelStreamIndex(
  ch: Channel | null | undefined,
  fallbackIndex: number,
  identity?: { cid?: string | null; streamUrl?: string | null }
): number {
  if (!ch || !Array.isArray(ch.ids) || ch.ids.length === 0) return -1;

  const expectedUrl = (identity?.streamUrl || '').trim();
  if (expectedUrl) {
    const byUrl = ch.ids.findIndex(id => (id.streamUrl || '').trim() === expectedUrl);
    if (byUrl !== -1) return byUrl;
  }

  const expectedCid = (identity?.cid || '').trim().toLowerCase();
  if (expectedCid) {
    const byCid = ch.ids.findIndex(id => (id.cid || '').trim().toLowerCase() === expectedCid);
    if (byCid !== -1) return byCid;
  }

  // Only trust fallbackIndex when no identity was supplied; if identity was provided and no longer exists, return -1.
  if (expectedUrl || expectedCid) return -1;
  return fallbackIndex >= 0 && fallbackIndex < ch.ids.length ? fallbackIndex : -1;
}
