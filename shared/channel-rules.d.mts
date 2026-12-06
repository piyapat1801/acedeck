import type { CategoryKey, Channel, CurationTier, StreamID } from '../src/types';

export interface NormalizeResult {
  canonical: string;
  tags: string[];
  regions: string[];
  isBackup: boolean;
}

export interface StreamRank {
  isPinned: number;
  healthBucket: number;
  subScore: number;
}

export const PREFERRED_REGIONS: Set<string>;
export function isUltraHdQualityTag(tag: string): boolean;
export function isHighFrameRateTag(tag: string): boolean;
export function isUltraHdStream(sid: StreamID | null | undefined): boolean;
export function normalizeChannelName(raw: string): NormalizeResult;
export function getSearchAliases(canonicalName: string): string[];
export function generateChannelKey(canonical: string, fallbackSeed?: string): string;
export function categorizeChannel(name: string, tags?: string[]): CategoryKey;
export function hasPreferredRegion(sid: StreamID, preferredRegions?: Set<string>): boolean;
export function isValidStreamEntry(sid: unknown): boolean;
export function isEventTitledChannel(name: string): boolean;
export function computeStreamRank(sid: StreamID, nowMs?: number, preferredRegions?: Set<string>): StreamRank;
export function rankStreamIds(ids: StreamID[], options?: { nowMs?: number; preferredRegions?: Set<string> }): StreamID[];
export function curateChannel(channel: Channel): { tier: CurationTier; curationScore: number };
export function curateChannelMap(
  channels: Record<string, Channel>,
  options?: { purgeJunk?: boolean }
): {
  channels: Record<string, Channel>;
  stats: { total: number; S: number; A: number; B: number; junk: number; purged: number };
};
