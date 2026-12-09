/* ── Reconcile Server-Synced Channels with Concurrent Local User Edits ── */
/* Relative imports only so esbuild unit tests can import this directly. */

import type { Channel } from '../types';

const hasOwn = (obj: unknown, k: string): boolean =>
  typeof obj === 'object' && obj !== null && Object.prototype.hasOwnProperty.call(obj, k);

function getStreamIdentity(id: { cid?: string; streamUrl?: string | null; protocol?: string }): string {
  const url = typeof id.streamUrl === 'string' ? id.streamUrl.trim() : '';
  if (id.protocol === 'hls' || (!id.cid && url)) {
    return url ? `hls:${url}` : '';
  }
  const cid = typeof id.cid === 'string' ? id.cid.trim().toLowerCase() : '';
  return cid ? `ace:${cid}` : '';
}

/**
 * Preserve user edits (favorite, manualCategory, bannerUrl, isPinned, newly hidden channels)
 * made while a server-side sync/backup/curate request was in flight.
 */
export function reconcileServerChannelsWithLocalEdits(
  serverChannels: Record<string, Channel>,
  baseChannels: Record<string, Channel>,
  currentChannels: Record<string, Channel>,
  baseHidden: Record<string, string> = {},
  currentHidden: Record<string, string> = {}
): { channels: Record<string, Channel>; hadLocalEdits: boolean } {
  if (currentChannels === baseChannels && currentHidden === baseHidden) {
    return { channels: serverChannels, hadLocalEdits: false };
  }

  let hadLocalEdits = false;
  const newlyHiddenKeys = new Set<string>();
  for (const k of Object.keys(currentHidden || {})) {
    if (!hasOwn(baseHidden || {}, k)) {
      newlyHiddenKeys.add(k);
    }
  }

  const out: Record<string, Channel> = {};

  for (const [key, serverCh] of Object.entries(serverChannels || {})) {
    if (newlyHiddenKeys.has(key)) {
      hadLocalEdits = true;
      continue;
    }

    const baseCh = hasOwn(baseChannels, key) ? baseChannels[key] : undefined;
    const curCh = hasOwn(currentChannels, key) ? currentChannels[key] : undefined;
    if (!curCh || curCh === baseCh) {
      out[key] = serverCh;
      continue;
    }

    let nextCh = serverCh;
    let changed = false;

    if (curCh.favorite !== baseCh?.favorite && curCh.favorite !== nextCh.favorite) {
      nextCh = { ...nextCh, favorite: curCh.favorite };
      changed = true;
    }

    if (curCh.manualCategory !== baseCh?.manualCategory && curCh.manualCategory !== nextCh.manualCategory) {
      nextCh = {
        ...nextCh,
        manualCategory: curCh.manualCategory,
        category: curCh.manualCategory || nextCh.category,
      };
      changed = true;
    }

    if (curCh.bannerUrl !== baseCh?.bannerUrl && curCh.bannerUrl !== nextCh.bannerUrl) {
      nextCh = { ...nextCh, bannerUrl: curCh.bannerUrl };
      changed = true;
    }

    // Reconcile per-stream isPinned changes
    const basePins = new Map<string, boolean>();
    for (const id of baseCh?.ids || []) {
      const ident = getStreamIdentity(id);
      if (ident) basePins.set(ident, Boolean(id.isPinned));
    }
    const pinChanges = new Map<string, boolean>();
    for (const id of curCh.ids || []) {
      const ident = getStreamIdentity(id);
      if (!ident) continue;
      const wasPinned = basePins.get(ident) ?? false;
      if (Boolean(id.isPinned) !== wasPinned) {
        pinChanges.set(ident, Boolean(id.isPinned));
      }
    }

    if (pinChanges.size > 0 && Array.isArray(nextCh.ids) && nextCh.ids.length > 0) {
      let pinnedIdent: string | null = null;
      for (const [ident, val] of pinChanges.entries()) {
        if (val) pinnedIdent = ident;
      }

      const updatedIds = nextCh.ids.map(id => {
        const ident = getStreamIdentity(id);
        if (pinnedIdent) {
          const isMatch = ident === pinnedIdent;
          return { ...id, isPinned: isMatch, isPrimary: isMatch };
        }
        if (ident && pinChanges.has(ident)) {
          return { ...id, isPinned: Boolean(pinChanges.get(ident)) };
        }
        return id;
      });

      // Ensure at least one primary remains
      if (pinnedIdent && !updatedIds.some(id => id.isPrimary)) {
        updatedIds[0] = { ...updatedIds[0], isPrimary: true };
      } else if (pinnedIdent) {
        // Move newly pinned stream to index 0 so primary ordering matches rankStreamIds
        const pinIdx = updatedIds.findIndex(id => id.isPinned);
        if (pinIdx > 0) {
          const [pinned] = updatedIds.splice(pinIdx, 1);
          updatedIds.unshift(pinned);
        }
      }

      nextCh = { ...nextCh, ids: updatedIds };
      changed = true;
    }

    if (changed) hadLocalEdits = true;
    out[key] = nextCh;
  }

  // Preserve channels newly added locally (e.g. via Paste or Discover) while the server sync was in flight
  for (const [key, curCh] of Object.entries(currentChannels || {})) {
    if (!hasOwn(baseChannels || {}, key) && !hasOwn(out, key) && !newlyHiddenKeys.has(key)) {
      out[key] = curCh;
      hadLocalEdits = true;
    }
  }

  return { channels: hadLocalEdits ? out : serverChannels, hadLocalEdits };
}
