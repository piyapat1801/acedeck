import type { Channel, DiscoverResponse, DiscoverSourceSummary } from '../src/types';
import type { ExtractedStreamItem } from '../server/aggregator.mjs';

export function matchesTargetChannel(
  candidateCanonical: string,
  targetKey: string,
  targetCanonical: string,
  aliasKeys: Set<string>
): boolean;

export function buildDiscoverResponse(params: {
  query: string;
  liveRes?: {
    ok?: boolean;
    items?: ExtractedStreamItem[];
    sources?: DiscoverSourceSummary[];
    error?: string | null;
  } | null;
  libraryChannels?: Record<string, Channel>;
  limit?: number;
}): DiscoverResponse;

export function collectMatchingBackups(params: {
  searchResults: Array<{
    items?: ExtractedStreamItem[];
    sources?: DiscoverSourceSummary[];
  }>;
  channelKey: string;
  targetCanonicalName: string;
  aliasKeys: Set<string>;
}): {
  matched: ExtractedStreamItem[];
  sources: DiscoverSourceSummary[];
};
