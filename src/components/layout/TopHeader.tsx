/* ── Top Control Header (1 Primary CTA) ── */

import React from 'react';
import type { RefObject } from 'react';
import {
  Search,
  RefreshCw,
  Activity,
  Square,
  Calendar,
  Compass,
  PanelRightClose,
  PanelRightOpen,
  Menu,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

export interface TopHeaderProps {
  searchRef: RefObject<HTMLInputElement>;
  searchQuery: string;
  onSearchChange: (query: string) => void;
  onOpenMobileNav: () => void;
  onOpenDiscover: () => void;
  isTesting: boolean;
  onCancelBatch: () => void;
  onTestVisible: () => void;
  engineOnline: boolean;
  hasVisibleHLS: boolean;
  sortedCount: number;
  liveMatchesCount: number;
  desktopScheduleOpen: boolean;
  onToggleDesktopSchedule: () => void;
  onToggleSchedule: () => void;
  totalChannels: number;
  syncing: boolean;
  onSyncAll: () => void;
}

export const TopHeader: React.FC<TopHeaderProps> = ({
  searchRef,
  searchQuery,
  onSearchChange,
  onOpenMobileNav,
  onOpenDiscover,
  isTesting,
  onCancelBatch,
  onTestVisible,
  engineOnline,
  hasVisibleHLS,
  sortedCount,
  liveMatchesCount,
  desktopScheduleOpen,
  onToggleDesktopSchedule,
  onToggleSchedule,
  totalChannels,
  syncing,
  onSyncAll,
}) => (
  <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border bg-card/60 px-3 sm:px-4">
    <Button
      variant="ghost"
      size="icon"
      onClick={onOpenMobileNav}
      aria-label="เปิดเมนูนำทาง"
      className="lg:hidden"
    >
      <Menu className="h-4 w-4" />
    </Button>

    {/* Search Input */}
    <div className="relative min-w-0 flex-1 max-w-md">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        ref={searchRef}
        className="pl-9 pr-9 text-xs sm:text-sm"
        aria-label="ค้นหาช่อง หรือ Content ID"
        placeholder="ค้นหาช่อง หรือ Content ID... (กด /)"
        value={searchQuery}
        onChange={e => onSearchChange(e.target.value)}
      />
      {searchQuery ? (
        <button
          type="button"
          aria-label="ล้างคำค้นหา"
          onClick={() => onSearchChange('')}
          className="absolute right-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      ) : (
        <kbd
          aria-hidden="true"
          className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 rounded border border-border bg-card px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground sm:inline-flex"
        >
          /
        </kbd>
      )}
    </div>

    <div className="ml-auto flex items-center gap-2">
      {/* Quick Discover Shortcut (sm+; mobile accesses prominently at top of drawer) */}
      <Button
        variant="outline"
        size="sm"
        onClick={onOpenDiscover}
        aria-label="เปิดค้นหาช่องสด"
        title="ค้นหาช่องสดจากเครือข่ายสาธารณะ"
        className="hidden h-9 sm:inline-flex"
      >
        <Compass className="h-4 w-4 text-primary" />
        <span className="hidden md:inline">ค้นหาสด</span>
      </Button>

      {/* Test Visible / Cancel */}
      {isTesting ? (
        <Button
          variant="destructive"
          size="sm"
          onClick={onCancelBatch}
          aria-label="ยกเลิกทดสอบ"
          className="h-9"
        >
          <Square className="h-3.5 w-3.5 fill-current" />
          <span className="hidden sm:inline">ยกเลิกทดสอบ</span>
        </Button>
      ) : (
        <Button
          variant="outline"
          size="sm"
          onClick={onTestVisible}
          disabled={(!engineOnline && !hasVisibleHLS) || sortedCount === 0}
          aria-label="ทดสอบช่อง"
          title={
            !engineOnline && !hasVisibleHLS
              ? 'Engine ออฟไลน์ — เปิด Ace Stream Engine เพื่อทดสอบ'
              : 'ทดสอบช่องที่กำลังแสดง'
          }
          className="h-9"
        >
          <Activity className="h-4 w-4" />
          <span className="hidden md:inline">ทดสอบช่อง</span>
        </Button>
      )}

      {/* Schedule Sheet Toggle (< xl) */}
      <Button
        variant="outline"
        size="sm"
        onClick={onToggleSchedule}
        aria-label="ตารางแข่ง"
        className="h-9 xl:hidden"
      >
        <Calendar className="h-4 w-4" />
        <span className="hidden sm:inline">ตารางแข่ง</span>
        {liveMatchesCount > 0 && (
          <Badge variant="live" className="px-1.5 py-0 font-mono text-[10px] tabular-nums">
            {liveMatchesCount}
          </Badge>
        )}
      </Button>

      {/* Desktop Schedule Panel Toggle (xl+) */}
      <Button
        variant={desktopScheduleOpen ? 'secondary' : 'outline'}
        size="sm"
        onClick={onToggleDesktopSchedule}
        aria-label={desktopScheduleOpen ? 'ซ่อนแผงตารางแข่ง' : 'แสดงแผงตารางแข่ง'}
        aria-pressed={desktopScheduleOpen}
        title={desktopScheduleOpen ? 'ซ่อนแผงตารางแข่ง' : 'แสดงแผงตารางแข่ง'}
        className="hidden h-9 xl:inline-flex"
      >
        {desktopScheduleOpen ? (
          <PanelRightClose className="h-4 w-4" />
        ) : (
          <PanelRightOpen className="h-4 w-4" />
        )}
        <span className="hidden 2xl:inline">ตารางแข่ง</span>
        {!desktopScheduleOpen && liveMatchesCount > 0 && (
          <Badge variant="live" className="px-1.5 py-0 font-mono text-[10px] tabular-nums">
            {liveMatchesCount}
          </Badge>
        )}
      </Button>

      {/* Single Primary CTA */}
      {totalChannels > 0 && (
        <Button
          size="sm"
          onClick={onSyncAll}
          disabled={syncing}
          aria-label={syncing ? 'กำลังซิงค์...' : 'ซิงค์ทั้งหมด'}
          className="h-9"
        >
          <RefreshCw className={cn('h-4 w-4', syncing && 'animate-spin')} />
          {syncing ? (
            <span>กำลังซิงค์...</span>
          ) : (
            <span>
              ซิงค์<span className="hidden sm:inline">ทั้งหมด</span>
            </span>
          )}
        </Button>
      )}
    </div>
  </header>
);
