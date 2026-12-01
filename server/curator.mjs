// ── AceDeck Smart Channel Curation & Quality Scoring Engine (Server) ──
// Re-exports shared canonical rules so server & client never drift.

export {
  normalizeChannelName,
  generateChannelKey,
  categorizeChannel,
  curateChannel,
  curateChannelMap,
} from '../shared/channel-rules.mjs';
