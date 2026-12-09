/* ── Sidebar Navigation Content (sidebar-07 — Desktop & Mobile Sheet) ── */

import React from 'react';
import {
  Radio,
  Settings as SettingsIcon,
  Database,
  Compass,
  LayoutGrid,
  Star,
  Trophy,
  Tv,
  Swords,
  Flag,
  Dumbbell,
  Film,
  Newspaper,
  Globe,
  PanelLeftClose,
  PanelLeftOpen,
  FolderDot,
} from 'lucide-react';
import type { CategoryKey, EngineStatus, Settings } from '@/types';
import { CATEGORIES } from '@/types';
import type { LocalSourceSummary } from '@/api/acedeckApi';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { AceDeckPlayer, isNativeAndroid } from '@/native/platform';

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

function isLoopbackEngineHost(host: string): boolean {
  const h = String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

export interface SidebarNavProps {
  collapsed: boolean;
  activeCategory: CategoryKey;
  activeSourceFilter?: string | null;
  categoryCounts: Record<string, number>;
  localSources?: LocalSourceSummary[];
  localSourceCounts?: Record<string, number>;
  sourcesCount: number;
  hiddenCount?: number;
  engine: EngineStatus;
  settings: Pick<Settings, 'engineHost' | 'enginePort'>;
  onToggleCollapse?: () => void;
  onSelectCategory: (category: CategoryKey) => void;
  onSelectSourceFilter?: (sourceId: string | null) => void;
  onOpenDiscover: () => void;
  onOpenSources: () => void;
  onOpenSettings: () => void;
  onSelectClose?: () => void;
}

export const SidebarNav: React.FC<SidebarNavProps> = ({
  collapsed,
  activeCategory,
  activeSourceFilter = null,
  categoryCounts,
  localSources = [],
  localSourceCounts = {},
  sourcesCount,
  hiddenCount = 0,
  engine,
  settings,
  onToggleCollapse,
  onSelectCategory,
  onSelectSourceFilter,
  onOpenDiscover,
  onOpenSources,
  onOpenSettings,
  onSelectClose,
}) => (
  <div className="flex h-full flex-col">
    {/* Brand Header */}
    <div
      className={cn(
        'flex h-14 shrink-0 items-center border-b border-border px-3',
        collapsed ? 'justify-center' : 'justify-between'
      )}
    >
      {!collapsed && (
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-md bg-primary/15 text-primary">
            <Radio className="h-4 w-4" />
          </div>
          <span className="text-sm font-semibold tracking-tight text-foreground">AceDeck</span>
        </div>
      )}
      {!onSelectClose && onToggleCollapse && (
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onToggleCollapse}
          aria-label={collapsed ? 'ขยายแถบด้านข้าง' : 'ย่อแถบด้านข้าง'}
          title={collapsed ? 'ขยายแถบด้านข้าง' : 'ย่อแถบด้านข้าง'}
        >
          {collapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
        </Button>
      )}
    </div>

    {/* Prominent Discover Entry (Core Workflow — above categories) */}
    <div className="shrink-0 border-b border-border px-2 py-2.5">
      <button
        type="button"
        onClick={() => {
          onOpenDiscover();
          onSelectClose?.();
        }}
        title="ค้นหาช่องสดจากเครือข่ายสาธารณะ"
        aria-label="ค้นหาช่องสด"
        className={cn(
          'flex h-9 w-full items-center gap-2.5 rounded-md border border-border bg-background/80 px-2.5 text-xs font-medium leading-normal text-foreground transition-colors hover:border-zinc-600 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          collapsed && 'justify-center px-0'
        )}
      >
        <Compass className="h-4 w-4 shrink-0 text-primary" />
        {!collapsed && <span className="flex-1 truncate py-0.5 text-left">ค้นหาช่องสด</span>}
      </button>
    </div>

    {/* Category Navigation */}
    <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 py-2">
      {!collapsed && (
        <div className="px-2 pb-1 text-xs font-medium text-muted-foreground">หมวดหมู่ช่อง</div>
      )}
      {CATEGORIES.map(cat => {
        const Icon = CATEGORY_ICONS[cat.key];
        const active = activeCategory === cat.key && !activeSourceFilter;
        return (
          <button
            key={cat.key}
            type="button"
            onClick={() => {
              onSelectCategory(cat.key);
              onSelectClose?.();
            }}
            title={cat.label}
            aria-label={cat.label}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-xs font-medium leading-normal transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              collapsed && 'justify-center px-0',
              active
                ? 'bg-accent text-foreground'
                : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
            )}
          >
            <Icon className={cn('h-4 w-4 shrink-0', active && 'text-primary')} />
            {!collapsed && (
              <>
                <span className="flex-1 truncate py-0.5 text-left">{cat.label}</span>
                <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                  {categoryCounts[cat.key] || 0}
                </span>
              </>
            )}
          </button>
        );
      })}

      {/* Dynamic Local Config Sources (auto-populated from config/sources.local.json) */}
      {localSources.filter(s => s.enabled).length > 0 && onSelectSourceFilter && (
        <div className="mt-2 border-t border-border/70 pt-2">
          {!collapsed && (
            <div className="px-2 pb-1 text-xs font-medium text-muted-foreground">แหล่งส่วนตัว</div>
          )}
          {localSources
            .filter(s => s.enabled)
            .map(src => {
              const active = activeSourceFilter === src.id;
              return (
                <button
                  key={src.id}
                  type="button"
                  onClick={() => {
                    onSelectSourceFilter(src.id);
                    onSelectClose?.();
                  }}
                  title={src.name}
                  aria-label={src.name}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-xs font-medium leading-normal transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    collapsed && 'justify-center px-0',
                    active
                      ? 'bg-accent text-foreground'
                      : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
                  )}
                >
                  <FolderDot className={cn('h-4 w-4 shrink-0', active ? 'text-amber-400' : 'text-amber-400/80')} />
                  {!collapsed && (
                    <>
                      <span className="flex-1 truncate py-0.5 text-left">{src.name}</span>
                      <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                        {localSourceCounts[src.id] || 0}
                      </span>
                    </>
                  )}
                </button>
              );
            })}
        </div>
      )}
    </div>

    {/* System Actions (Pinned above Engine Footer) */}
    <div className="shrink-0 space-y-0.5 border-t border-border px-2 py-1.5">
      {!collapsed && (
        <div className="px-2 pb-1 text-xs font-medium text-muted-foreground">ระบบ</div>
      )}

      <button
        type="button"
        onClick={() => {
          onOpenSources();
          onSelectClose?.();
        }}
        title="แหล่งข้อมูล"
        aria-label="แหล่งข้อมูล"
        className={cn(
          'flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-xs font-medium leading-normal text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          collapsed && 'justify-center px-0'
        )}
      >
        <Database className="h-4 w-4 shrink-0" />
        {!collapsed && (
          <>
            <span className="flex-1 truncate py-0.5 text-left">แหล่งข้อมูล</span>
            <span className="font-mono text-[11px] tabular-nums text-muted-foreground">{sourcesCount}</span>
          </>
        )}
      </button>

      <button
        type="button"
        onClick={() => {
          onOpenSettings();
          onSelectClose?.();
        }}
        title="ตั้งค่า"
        aria-label="ตั้งค่า"
        className={cn(
          'flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-xs font-medium leading-normal text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          collapsed && 'justify-center px-0'
        )}
      >
        <SettingsIcon className="h-4 w-4 shrink-0" />
        {!collapsed && (
          <>
            <span className="flex-1 truncate py-0.5 text-left">ตั้งค่า</span>
            {hiddenCount > 0 && (
              <span
                className="font-mono text-[11px] tabular-nums text-muted-foreground"
                title={`มีช่องที่ซ่อนไว้ ${hiddenCount} ช่อง`}
              >
                ซ่อน {hiddenCount}
              </span>
            )}
          </>
        )}
      </button>
    </div>

    {/* Engine Status Footer */}
    <div className="shrink-0 border-t border-border p-2.5">
      <button
        type="button"
        onClick={() => {
          if (!engine.online && isNativeAndroid() && isLoopbackEngineHost(settings.engineHost)) {
            void AceDeckPlayer.launchAceStreamApp()
              .then(res => {
                if (!res.ok) {
                  onOpenSettings();
                }
              })
              .catch(() => onOpenSettings());
            onSelectClose?.();
            return;
          }
          onOpenSettings();
          onSelectClose?.();
        }}
        title={engine.online ? `Ace Stream Engine v${engine.version || ''}` : 'Engine ออฟไลน์ — คลิกเพื่อตั้งค่า'}
        aria-label={
          engine.online
            ? 'สถานะ Ace Stream Engine ออนไลน์ — เปิดตั้งค่า'
            : 'สถานะ Ace Stream Engine ออฟไลน์ — เปิดตั้งค่า'
        }
        className={cn(
          'flex w-full items-center gap-2 rounded-md px-2 py-2 text-xs transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          collapsed && 'justify-center px-0'
        )}
      >
        <span
          className={cn(
            'h-2 w-2 shrink-0 rounded-full',
            engine.online ? 'bg-emerald-400' : 'bg-red-400'
          )}
        />
        {!collapsed && (
          <div className="min-w-0 flex-1 text-left">
            <div className="truncate py-0.5 font-medium leading-normal text-foreground">
              {engine.online ? 'Engine ออนไลน์' : 'Engine ออฟไลน์'}
            </div>
            <div className="truncate font-mono text-[11px] text-muted-foreground">
              {engine.online
                ? `v${engine.version || 'ready'} · :${engine.port}`
                : `${settings.engineHost}:${settings.enginePort}`}
            </div>
          </div>
        )}
      </button>
    </div>
  </div>
);
