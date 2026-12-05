import type { Channel } from '../src/types';
import type { ExtractedStreamItem } from './aggregator.mjs';

export function mergeExtracted(
  channels: Record<string, Channel>,
  extracted: ExtractedStreamItem[],
  hiddenChannels?: Record<string, string> | null,
  opts?: { nowIso?: string; forceChannelKey?: string }
): void;

export function pruneDeadStreams(
  channels: Record<string, Channel>,
  extracted: ExtractedStreamItem[],
  succeededSourceIds: string[]
): { prunedStreams: number; prunedChannels: number };

export function reconcileAndMergeChannels(
  channels: Record<string, Channel>
): {
  channels: Record<string, Channel>;
  keyRemap: Record<string, string>;
};
