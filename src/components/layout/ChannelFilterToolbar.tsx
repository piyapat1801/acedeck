/* ── Data-Table Filter Toolbar (Curation Select + Health Toggles + Sort + View Mode) ── */

import React from 'react';
import { ChevronDown, LayoutGrid, List } from 'lucide-react';
import type { CurationFilterMode } from '@/types';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export type ChannelViewMode = 'grid' | 'list';

export interface ChannelFilterToolbarProps {
  curationMode: CurationFilterMode;
  filterSmooth: boolean;
  filterHideDead: boolean;
  hasActiveFilters: boolean;
  sortBy: 'score' | 'name' | 'peers';
  viewMode: ChannelViewMode;
  onCurationModeChange: (mode: CurationFilterMode) => void;
  onToggleSmooth: () => void;
  onToggleHideDead: () => void;
  onResetFilters: () => void;
  onSortChange: (sortBy: 'score' | 'name' | 'peers') => void;
  onViewModeChange: (mode: ChannelViewMode) => void;
}

export const ChannelFilterToolbar: React.FC<ChannelFilterToolbarProps> = ({
  curationMode,
  filterSmooth,
  filterHideDead,
  hasActiveFilters,
  sortBy,
  viewMode,
  onCurationModeChange,
  onToggleSmooth,
  onToggleHideDead,
  onResetFilters,
  onSortChange,
  onViewModeChange,
}) => (
  <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-background px-4 py-2.5">
    <div className="relative">
      <select
        aria-label="ระดับการคัดกรองช่อง"
        value={curationMode}
        onChange={e => onCurationModeChange(e.target.value as CurationFilterMode)}
        className="h-8 appearance-none rounded-md border border-input bg-card pl-2.5 pr-7 text-xs text-foreground transition-colors hover:border-zinc-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <option value="curated">คัดช่องดี (S+A)</option>
        <option value="sports">คอนเทนต์ทั้งหมด (S+A+B)</option>
        <option value="all">ทั้งหมด (รวมช่องทั่วไป)</option>
      </select>
      <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
    </div>

    <Button
      variant={filterSmooth ? 'secondary' : 'outline'}
      size="sm"
      aria-pressed={filterSmooth}
      onClick={onToggleSmooth}
      className={cn(filterSmooth && 'border-emerald-500/35 bg-emerald-500/10 text-emerald-400')}
    >
      เฉพาะลื่นไหล
    </Button>

    <Button
      variant={filterHideDead ? 'secondary' : 'outline'}
      size="sm"
      aria-pressed={filterHideDead}
      onClick={onToggleHideDead}
      className={cn(filterHideDead && 'border-red-500/35 bg-red-500/10 text-red-400')}
    >
      ซ่อนช่องเสีย
    </Button>

    {hasActiveFilters && (
      <Button variant="ghost" size="sm" onClick={onResetFilters}>
        ล้างตัวกรอง
      </Button>
    )}

    <div className="ml-auto flex items-center gap-2">
      <div className="relative">
        <select
          aria-label="เรียงลำดับช่อง"
          value={sortBy}
          onChange={e => onSortChange(e.target.value as 'score' | 'name' | 'peers')}
          className="h-8 appearance-none rounded-md border border-input bg-card pl-2.5 pr-7 text-xs text-foreground transition-colors hover:border-zinc-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <option value="score">เรียง: คะแนนสูงสุด</option>
          <option value="name">เรียง: ชื่อช่อง</option>
          <option value="peers">เรียง: จำนวน Peers</option>
        </select>
        <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
      </div>

      {/* View Mode Segmented Toggle (Grid / Compact List) */}
      <div
        role="group"
        aria-label="รูปแบบการแสดงผลช่อง"
        className="inline-flex h-8 items-center rounded-md border border-input bg-card p-0.5"
      >
        <button
          type="button"
          onClick={() => onViewModeChange('grid')}
          aria-label="มุมมองการ์ด"
          aria-pressed={viewMode === 'grid'}
          title="มุมมองการ์ด"
          className={cn(
            'inline-flex h-7 w-7 items-center justify-center rounded-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            viewMode === 'grid'
              ? 'bg-accent text-foreground'
              : 'text-muted-foreground hover:text-foreground'
          )}
        >
          <LayoutGrid className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => onViewModeChange('list')}
          aria-label="มุมมองรายการกะทัดรัด"
          aria-pressed={viewMode === 'list'}
          title="มุมมองรายการกะทัดรัด"
          className={cn(
            'inline-flex h-7 w-7 items-center justify-center rounded-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            viewMode === 'list'
              ? 'bg-accent text-foreground'
              : 'text-muted-foreground hover:text-foreground'
          )}
        >
          <List className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  </div>
);
