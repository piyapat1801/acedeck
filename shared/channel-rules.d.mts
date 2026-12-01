import type { CategoryKey, Channel, CurationTier } from '../src/types';

export interface NormalizeResult {
  canonical: string;
  tags: string[];
  isBackup: boolean;
}

export function normalizeChannelName(raw: string): NormalizeResult;
export function generateChannelKey(canonical: string, fallbackSeed?: string): string;
export function categorizeChannel(name: string, tags?: string[]): CategoryKey;
export function curateChannel(channel: Channel): { tier: CurationTier; curationScore: number };
export function curateChannelMap(
  channels: Record<string, Channel>,
  options?: { purgeJunk?: boolean }
): {
  channels: Record<string, Channel>;
  stats: { total: number; S: number; A: number; B: number; junk: number; purged: number };
};
