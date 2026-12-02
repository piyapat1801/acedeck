/* ── Compact Hairline KPI Strip (dashboard-01) ── */

import React from 'react';
import type { EngineStatus } from '@/types';

export interface KpiStripProps {
  smoothChannelsCount: number;
  liveMatchesCount: number;
  engine: EngineStatus;
  visibleCount: number;
  sortedCount: number;
  onOpenSettings: () => void;
}

export const KpiStrip: React.FC<KpiStripProps> = ({
  smoothChannelsCount,
  liveMatchesCount,
  engine,
  visibleCount,
  sortedCount,
  onOpenSettings,
}) => (
  <div className="grid shrink-0 grid-cols-2 gap-px border-b border-border bg-border sm:grid-cols-4">
    <div className="bg-card/95 px-4 py-2.5">
      <div className="text-xs text-muted-foreground">ช่องลื่นไหล</div>
      <div className="mt-0.5 font-mono text-base font-semibold text-emerald-400">
        {smoothChannelsCount}
      </div>
    </div>
    <div className="bg-card/95 px-4 py-2.5">
      <div className="text-xs text-muted-foreground">กำลังแข่งสด</div>
      <div className="mt-0.5 flex items-center gap-1.5 font-mono text-base font-semibold text-foreground">
        {liveMatchesCount > 0 && <span className="h-2 w-2 rounded-full bg-red-500 pulse-live" />}
        <span>{liveMatchesCount}</span>
      </div>
    </div>
    <div className="bg-card/95 px-4 py-2.5">
      <div className="text-xs text-muted-foreground">Ace Stream Engine</div>
      <div className="mt-0.5 flex items-center gap-2 text-xs font-medium leading-normal">
        <span className={engine.online ? 'text-emerald-400' : 'text-red-400'}>
          {engine.online ? `ออนไลน์${engine.version ? ` v${engine.version}` : ''}` : 'ออฟไลน์'}
        </span>
        {!engine.online && (
          <button
            type="button"
            onClick={onOpenSettings}
            className="text-primary underline-offset-2 hover:underline"
          >
            ตั้งค่า
          </button>
        )}
      </div>
    </div>
    <div className="bg-card/95 px-4 py-2.5">
      <div className="text-xs text-muted-foreground">ช่องที่แสดง</div>
      <div className="mt-0.5 font-mono text-base font-semibold text-foreground">
        {Math.min(visibleCount, sortedCount)}
        <span className="text-xs font-normal text-muted-foreground"> / {sortedCount}</span>
      </div>
    </div>
  </div>
);
