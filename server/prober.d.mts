import type { TelemetryResult } from '../src/types';

export function probeStream(
  cid: string,
  engineUrl?: string,
  durationSec?: number,
  streamKind?: 'content_id' | 'infohash'
): Promise<TelemetryResult>;

export function probeHLSUrl(streamUrl: string): Promise<TelemetryResult>;
