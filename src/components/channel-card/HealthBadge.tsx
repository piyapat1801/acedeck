/* ── Stream Health Status Badge ── */

import React from 'react';
import type { TelemetryResult } from '@/types';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

export interface HealthBadgeProps {
  probe: TelemetryResult | null;
  compact?: boolean;
}

export const HealthBadge: React.FC<HealthBadgeProps> = ({ probe, compact }) => {
  if (!probe || probe.rating === 'untested') {
    return (
      <Badge variant="outline" className="text-xs">
        ยังไม่ทดสอบ
      </Badge>
    );
  }

  const variant =
    probe.rating === 'smooth' ? 'smooth' : probe.rating === 'unstable' ? 'unstable' : 'dead';

  const label =
    probe.rating === 'smooth' ? 'ลื่นไหล' : probe.rating === 'unstable' ? 'ไม่เสถียร' : 'ออฟไลน์';

  return (
    <Badge variant={variant} className="text-xs">
      <span
        className={cn(
          'h-1.5 w-1.5 rounded-full',
          probe.rating === 'smooth' && 'bg-emerald-400',
          probe.rating === 'unstable' && 'bg-amber-400',
          probe.rating === 'dead' && 'bg-red-400'
        )}
      />
      <span className="font-mono tabular-nums">{probe.score}</span>
      {!compact && <span>{label}</span>}
    </Badge>
  );
};
