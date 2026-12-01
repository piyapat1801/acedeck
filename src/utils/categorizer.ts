/* ── Canonical Channel Normalizer & Auto-Categorizer (Client) ── */
// Re-exports single-source rules from shared/channel-rules.mjs.

export {
  normalizeChannelName,
  generateChannelKey,
  categorizeChannel,
} from '../../shared/channel-rules.mjs';
export type { NormalizeResult } from '../../shared/channel-rules.mjs';
