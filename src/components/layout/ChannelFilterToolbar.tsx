/* ── Data-Table Filter Toolbar (Single Curation Select + Health + Sort) ── */

import React from 'react';
import type { CurationFilterMode } from '@/types';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface ChannelFilterToolbarProps {
  curationMode: CurationFilterMode;
  filterSmooth: boolean;
  filterHideDead: boolean;
  hasActiveFilters: boolean;
  sortBy: 'score' | 'name' | 'peers';
  onCurationModeChange: (mode: CurationFilterMode) => void;
  onToggleSmooth: () => void;
  onToggleHideDead: () => void;
  onResetFilters: () => void;
  onSortChange: (sortBy: 'score' | 'name' | 'peers') => void;
}

export const ChannelFilterToolbar: React.FC<ChannelFilterToolbarProps> = ({
  curationMode,
  filterSmooth,
  filterHideDead,
  hasActiveFilters,
  sortBy,
  onCurationModeChange,
  onToggleSmooth,
  onToggleHideDead,
  onResetFilters,
  onSortChange,
}) => (
  <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-background px-4 py-2.5">
    <select
      aria-label="ระดับการคัดกรองช่อง"
      value={curationMode}
      onChange={e => onCurationModeChange(e.target.value as CurationFilterMode)}
      className="h-8 rounded-md border border-input bg-card px-2.5 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
    >
      <option value="curated">คัดช่องดี (S+A)</option>
      <option value="sports">คอนเทนต์ทั้งหมด (S+A+B)</option>
      <option value="all">ทั้งหมด (รวมช่องทั่วไป)</option>
    </select>

    <Button
      variant={filterSmooth ? 'secondary' : 'outline'}
      size="sm"
      onClick={onToggleSmooth}
      className={cn(filterSmooth && 'border-emerald-500/30 text-emerald-400')}
    >
      เฉพาะลื่นไหล
    </Button>

    <Button
      variant={filterHideDead ? 'secondary' : 'outline'}
      size="sm"
      onClick={onToggleHideDead}
      className={cn(filterHideDead && 'border-red-500/30 text-red-400')}
    >
      ซ่อนช่องเสีย
    </Button>

    {hasActiveFilters && (
      <Button variant="ghost" size="sm" onClick={onResetFilters}>
        ล้างตัวกรอง
      </Button>
    )}

    <div className="ml-auto flex items-center gap-2">
      <select
        aria-label="เรียงลำดับช่อง"
        value={sortBy}
        onChange={e => onSortChange(e.target.value as 'score' | 'name' | 'peers')}
        className="h-8 rounded-md border border-input bg-card px-2.5 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
      >
        <option value="score">เรียง: คะแนนสูงสุด</option>
        <option value="name">เรียง: ชื่อช่อง</option>
        <option value="peers">เรียง: จำนวน Peers</option>
      </select>
    </div>
  </div>
);
