/* ── Pure Auto-Promote Decision Helper (Aligned with shared computeStreamRank) ── */

import type { StreamID, TelemetryResult } from '../types';
import { computeStreamRank } from './categorizer';

/**
 * Determine whether a newly-probed backup stream should replace the current primary stream.
 * Uses the same healthBucket + quality/region subScore ordering as `computeStreamRank`:
 *   smooth (3) > fresh untested (2) > unstable (1) > repeated-fail untested (0.5) > dead (0)
 */
export function shouldAutoPromoteStream(
  primary: StreamID | undefined,
  testedSid: StreamID | undefined,
  telemetry: TelemetryResult,
  nowMs = Date.now()
): boolean {
  if (telemetry.rating !== 'smooth' && telemetry.rating !== 'unstable') return false;
  if (!testedSid || !primary || primary === testedSid || primary.isPinned) return false;

  const testedRank = computeStreamRank({ ...testedSid, lastProbe: telemetry }, nowMs);
  const primaryRank = computeStreamRank(primary, nowMs);

  if (testedRank.healthBucket > primaryRank.healthBucket) {
    return true;
  }

  if (testedRank.healthBucket === primaryRank.healthBucket) {
    return testedRank.subScore > primaryRank.subScore;
  }

  return false;
}
