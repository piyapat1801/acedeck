/* ── Stream Telemetry / Identifier Summary Line ── */

import React from 'react';
import type { StreamID } from '@/types';

export interface TelemetrySummaryProps {
  sid: StreamID;
  isHLS: boolean;
}

export const TelemetrySummary: React.FC<TelemetrySummaryProps> = ({ sid, isHLS }) => {
  const probe = sid.lastProbe;
  if (probe && probe.rating !== 'untested') {
    const parts: string[] = [];
    if (!isHLS && probe.peers >= 0) parts.push(`${probe.peers} peers`);
    if (!isHLS && probe.avgSpeedKbps > 0) parts.push(`${probe.avgSpeedKbps} KB/s`);
    if (probe.startupMs !== null) {
      parts.push(isHLS ? `TTFB ${probe.startupMs}ms` : `${(probe.startupMs / 1000).toFixed(1)}s`);
    }
    if (parts.length > 0) {
      return (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-xs tabular-nums text-muted-foreground">
          {parts.map((part, i) => (
            <span key={i}>{part}</span>
          ))}
        </div>
      );
    }
  }

  const label = isHLS
    ? (sid.streamUrl && sid.streamUrl.length > 46 ? '…' + sid.streamUrl.slice(-42) : sid.streamUrl || '—')
    : sid.cid
      ? `${sid.cid.slice(0, 10)}…${sid.cid.slice(-6)}`
      : '—';

  return (
    <div className="truncate font-mono text-xs text-muted-foreground" title={isHLS ? (sid.streamUrl ?? '') : sid.cid}>
      {label}
    </div>
  );
};
