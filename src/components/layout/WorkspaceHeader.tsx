/* ── Compact Workspace Header (Active Category Context + Interactive Status Chips) ── */

import React from 'react';
import {
  LayoutGrid,
  Star,
  Trophy,
  Tv,
  Swords,
  Flag,
  Dumbbell,
  Radio,
  Film,
  Newspaper,
  Globe,
  AlertTriangle,
} from 'lucide-react';
import type { CategoryKey, EngineStatus } from '@/types';
import { CATEGORIES } from '@/types';
import { cn } from '@/lib/utils';

const CATEGORY_ICONS: Record<CategoryKey, React.FC<{ className?: string }>> = {
  all: LayoutGrid,
  favorites: Star,
  football: Trophy,
  bein: Tv,
  combat: Swords,
  f1: Flag,
  sports: Dumbbell,
  thai: Radio,
  movies: Film,
  docs_news: Newspaper,
  international: Globe,
};

export interface WorkspaceHeaderProps {
  activeCategory: CategoryKey;
  smoothChannelsCount: number;
  liveMatchesCount: number;
  filterSmooth: boolean;
  engine: EngineStatus;
  visibleCount: number;
  sortedCount: number;
  onToggleSmooth: () => void;
  onFocusSchedule: () => void;
  onOpenSettings: () => void;
}

export const WorkspaceHeader: React.FC<WorkspaceHeaderProps> = ({
  activeCategory,
  smoothChannelsCount,
  liveMatchesCount,
  filterSmooth,
  engine,
  visibleCount,
  sortedCount,
  onToggleSmooth,
  onFocusSchedule,
  onOpenSettings,
}) => {
  const categoryMeta = CATEGORIES.find(c => c.key === activeCategory) || CATEGORIES[0];
  const CategoryIcon = CATEGORY_ICONS[activeCategory] || LayoutGrid;
  const shownCount = Math.min(visibleCount, sortedCount);

  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border bg-card/40 px-4 py-2.5">
      {/* Left: Active Category Context & Count */}
      <div className="flex min-w-0 items-center gap-2">
        <CategoryIcon className="h-4 w-4 shrink-0 text-primary" />
        <h1 className="truncate py-0.5 text-sm font-semibold leading-normal text-foreground">
          {categoryMeta.label}
        </h1>
        <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
          {shownCount < sortedCount ? `${shownCount} / ${sortedCount} ช่อง` : `${sortedCount} ช่อง`}
        </span>
      </div>

      {/* Right: Compact Interactive Status Chips */}
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={onToggleSmooth}
          aria-pressed={filterSmooth}
          title={filterSmooth ? 'ยกเลิกกรองเฉพาะช่องลื่นไหล' : 'กรองดูเฉพาะช่องลื่นไหล'}
          className={cn(
            'inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium leading-normal transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            filterSmooth
              ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
              : 'border-border bg-background/70 text-muted-foreground hover:bg-accent hover:text-foreground'
          )}
        >
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
          <span>ช่องลื่นไหล</span>
          <span
            data-testid="workspace-smooth-count"
            className={cn(
              'font-mono text-xs font-semibold tabular-nums',
              filterSmooth ? 'text-emerald-300' : 'text-emerald-400'
            )}
          >
            {smoothChannelsCount}
          </span>
        </button>

        <button
          type="button"
          onClick={onFocusSchedule}
          title="ดูตารางแข่งสด"
          className={cn(
            'inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium leading-normal transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            liveMatchesCount > 0
              ? 'border-red-500/30 bg-red-500/10 text-red-300 hover:bg-red-500/15'
              : 'border-border bg-background/70 text-muted-foreground hover:bg-accent hover:text-foreground'
          )}
        >
          {liveMatchesCount > 0 && (
            <span className="h-1.5 w-1.5 rounded-full bg-red-500 pulse-live" />
          )}
          <span>กำลังแข่งสด</span>
          <span
            data-testid="workspace-live-count"
            className={cn(
              'font-mono text-xs font-semibold tabular-nums',
              liveMatchesCount > 0 ? 'text-red-300' : 'text-foreground'
            )}
          >
            {liveMatchesCount}
          </span>
        </button>

        {/* Mobile/Tablet-only offline warning (Desktop already shows Engine status in Sidebar footer) */}
        {!engine.online && (
          <button
            type="button"
            onClick={onOpenSettings}
            title="Ace Stream Engine ออฟไลน์ — คลิกเพื่อตั้งค่า"
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-red-500/30 bg-red-500/10 px-2.5 text-xs font-medium leading-normal text-red-300 transition-colors hover:bg-red-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:hidden"
          >
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-400" />
            <span>Engine ออฟไลน์</span>
          </button>
        )}
      </div>
    </div>
  );
};
