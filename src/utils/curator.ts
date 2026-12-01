/* ── AceDeck Smart Channel Curation & Quality Scoring Engine (Frontend) ── */

import type { Channel, CurationTier } from '../types';
import { curateChannel } from '../../shared/channel-rules.mjs';

export { curateChannel };

export const TIER_ORDER: Record<CurationTier, number> = { S: 3, A: 2, B: 1, junk: 0 };

export function getChannelCuration(channel: Channel): { tier: CurationTier; curationScore: number } {
  if (channel.tier && typeof channel.curationScore === 'number') {
    return { tier: channel.tier, curationScore: channel.curationScore };
  }
  return curateChannel(channel);
}

/** Health priority for composite sorting: Smooth > Unstable > Untested > Dead */
export function getHealthPriority(channel: Channel): number {
  const primary = channel.ids.find(i => i.isPrimary) || channel.ids[0];
  const rating = primary?.lastProbe?.rating;
  if (rating === 'smooth') return 3;
  if (rating === 'unstable') return 2;
  if (!rating || rating === 'untested') return 1;
  return 0; // dead
}
