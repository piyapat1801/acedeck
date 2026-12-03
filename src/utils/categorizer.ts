/* ── Canonical Channel Normalizer & Auto-Categorizer (Client) ── */
// Re-exports single-source rules from shared/channel-rules.mjs.

export {
  normalizeChannelName,
  generateChannelKey,
  categorizeChannel,
  getSearchAliases,
  hasPreferredRegion,
  computeStreamRank,
  rankStreamIds,
} from '../../shared/channel-rules.mjs';
export type { NormalizeResult, StreamRank } from '../../shared/channel-rules.mjs';
