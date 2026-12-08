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
  Sparkles,
  ExternalLink,
  FolderDot,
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
  activeSourceLabel?: string | null;
  smoothChannelsCount: number;
  ultraHdChannelsCount?: number;
  liveMatchesCount: number;
  filterSmooth: boolean;
  filterUltraHd?: boolean;
  engine: EngineStatus;
  visibleCount: number;
  sortedCount: number;
  onToggleSmooth: () => void;
  onToggleUltraHd?: () => void;
  onFocusSchedule: () => void;
  onOpenSettings: () => void;
}

const OFFICIAL_F1_LINKS = [
  {
    label: 'Apple TV 4K',
    href: 'https://tv.apple.com/sports',
    title: 'เปิดดู F1 4K Dolby Vision HDR ทางการบน Apple TV',
  },
  {
    label: 'F1 TV',
    href: 'https://f1tv.formula1.com/',
    title: 'เปิดดู F1 ทางการบน F1 TV',
  },
] as const;

export const WorkspaceHeader: React.FC<WorkspaceHeaderProps> = ({
  activeCategory,
  activeSourceLabel = null,
  smoothChannelsCount,
  ultraHdChannelsCount = 0,
  liveMatchesCount,
  filterSmooth,
  filterUltraHd = false,
  engine,
  visibleCount,
  sortedCount,
  onToggleSmooth,
  onToggleUltraHd,
  onFocusSchedule,
  onOpenSettings,
}) => {
  const categoryMeta = CATEGORIES.find(c => c.key === activeCategory) || CATEGORIES[0];
  const CategoryIcon = activeSourceLabel ? FolderDot : (CATEGORY_ICONS[activeCategory] || LayoutGrid);
  const headingLabel = activeSourceLabel || categoryMeta.label;
  const shownCount = Math.min(visibleCount, sortedCount);

  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border bg-card/40 px-4 py-2.5">
      {/* Left: Active Category Context & Count */}
      <div className="flex min-w-0 items-center gap-2">
        <CategoryIcon className={cn('h-4 w-4 shrink-0', activeSourceLabel ? 'text-amber-400' : 'text-primary')} />
        <h1 className="truncate py-0.5 text-sm font-semibold leading-normal text-foreground">
          {headingLabel}
        </h1>
        <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
          {shownCount < sortedCount ? `${shownCount} / ${sortedCount} ช่อง` : `${sortedCount} ช่อง`}
        </span>
      </div>

      {/* Right: Compact Interactive Status Chips */}
      <div className="flex flex-wrap items-center gap-1.5">
        {activeCategory === 'f1' && (
          <div className="flex flex-wrap items-center gap-1.5">
            {OFFICIAL_F1_LINKS.map(link => (
              <a
                key={link.label}
                href={link.href}
                target="_blank"
                rel="noopener noreferrer"
                title={link.title}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-zinc-700/80 bg-zinc-900/90 px-2.5 text-xs font-medium leading-normal text-zinc-200 transition-colors hover:border-amber-500/45 hover:bg-amber-500/10 hover:text-amber-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span>{link.label}</span>
                <ExternalLink className="h-3 w-3 shrink-0 text-muted-foreground" />
              </a>
            ))}
          </div>
        )}

        {onToggleUltraHd && (
          <button
            type="button"
            onClick={onToggleUltraHd}
            aria-pressed={filterUltraHd}
            title={filterUltraHd ? 'ยกเลิกกรองเฉพาะช่อง 4K / UHD' : 'กรองดูเฉพาะช่องที่มีสตรีม 4K / UHD / HDR'}
            className={cn(
              'inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium leading-normal transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              filterUltraHd
                ? 'border-amber-500/45 bg-amber-500/15 text-amber-300'
                : 'border-border bg-background/70 text-muted-foreground hover:bg-accent hover:text-foreground'
            )}
          >
            <Sparkles className={cn('h-3 w-3 shrink-0', filterUltraHd ? 'text-amber-300' : 'text-amber-400')} />
            <span>4K / UHD</span>
            <span
              data-testid="workspace-uhd-count"
              className={cn(
                'font-mono text-xs font-semibold tabular-nums',
                filterUltraHd ? 'text-amber-200' : 'text-amber-400'
              )}
            >
              {ultraHdChannelsCount}
            </span>
          </button>
        )}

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
