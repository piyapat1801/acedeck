import type { DiscoverSourceSummary, Source } from '../src/types';

export interface ExtractedStreamItem {
  cid?: string;
  streamUrl?: string | null;
  protocol?: 'acestream' | 'hls';
  streamKind?: 'content_id' | 'infohash';
  name?: string;
  logoUrl?: string;
  tags?: string[];
  availability?: number | null;
  bitrateKbps?: number | null;
  sourceId?: string;
  sourceName?: string;
}

export interface SourceSyncItemResult {
  sourceId: string;
  status: 'ok' | 'timeout' | 'error';
  extractedCount: number;
  error?: string;
}

export function fetchAllSources(sources: Source[]): Promise<{
  results: SourceSyncItemResult[];
  extracted: ExtractedStreamItem[];
}>;

export function searchLocalEngine(
  query: string,
  engineUrl: string,
  opts?: { category?: string; pageSize?: number; signal?: AbortSignal }
): Promise<{ ok: boolean; items: ExtractedStreamItem[]; error?: string }>;

export function searchMultiSource(
  query: string,
  opts?: { engineUrl?: string; signal?: AbortSignal }
): Promise<{
  ok: boolean;
  items: ExtractedStreamItem[];
  sources: DiscoverSourceSummary[];
  error?: string;
}>;
