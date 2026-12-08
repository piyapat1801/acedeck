/* ── SchedulePanel — Live Sports Schedule Board (ICT GMT+7, shadcn/ui) ── */

import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { Calendar, RefreshCw, Plus, ClipboardPaste, X } from 'lucide-react';
import type { ScheduleEvent, ScheduleLeague, Channel } from '@/types';
import { isEventLive } from '@/utils/parser';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { formatDateGroupICT, formatTimeICT } from './schedule/timeFormat';
import { EventRow } from './schedule/EventRow';
import { AddEventDialog } from './schedule/AddEventDialog';
import { PasteMatchlistDialog } from './schedule/PasteMatchlistDialog';

interface SchedulePanelProps {
  schedule: ScheduleEvent[];
  channels: Record<string, Channel>;
  engineOnline: boolean;
  syncingSchedule: boolean;
  nowMs?: number;
  lastScheduleSyncAt?: string | null;
  showTimezoneInHeader?: boolean;
  nestedBackCloseRef?: React.MutableRefObject<(() => boolean) | null>;
  onCloseSheet?: () => void;
  onSyncSchedule: () => void;
  onAddEvent: (event: ScheduleEvent) => void;
  onUpdateEvent: (event: ScheduleEvent) => void;
  onRemoveEvent: (id: string) => void;
  onBulkAddEvents: (events: ScheduleEvent[]) => void;
  onPlayChannel: (channelKey: string) => Promise<boolean | void> | void;
  onDiscoverQuery?: (query: string) => void;
}

const LEAGUE_FILTERS: { key: 'ALL' | ScheduleLeague; label: string }[] = [
  { key: 'ALL', label: 'ทั้งหมด' },
  { key: 'EPL', label: 'EPL' },
  { key: 'UCL', label: 'UCL' },
  { key: 'LaLiga', label: 'LaLiga' },
  { key: 'Bundesliga', label: 'Bundesliga' },
  { key: 'SerieA', label: 'SerieA' },
  { key: 'UEL', label: 'UEL' },
  { key: 'UFC', label: 'UFC' },
  { key: 'F1', label: 'F1' },
  { key: 'NBA', label: 'NBA' },
  { key: 'NFL', label: 'NFL' },
  { key: 'Tennis', label: 'Tennis' },
  { key: 'Golf', label: 'Golf' },
];

export const SchedulePanel: React.NamedExoticComponent<SchedulePanelProps> = React.memo(
  function SchedulePanel({
    schedule,
    channels,
    engineOnline,
    syncingSchedule,
    nowMs: externalNowMs,
    lastScheduleSyncAt,
    showTimezoneInHeader = false,
    nestedBackCloseRef,
    onCloseSheet,
    onSyncSchedule,
    onAddEvent,
    onUpdateEvent,
    onRemoveEvent,
    onBulkAddEvents,
    onPlayChannel,
    onDiscoverQuery,
  }: SchedulePanelProps) {
    const [showAddForm, setShowAddForm] = useState(false);
    const [editingEvent, setEditingEvent] = useState<ScheduleEvent | null>(null);
    const [showPaste, setShowPaste] = useState(false);
    const [leagueFilter, setLeagueFilter] = useState<'ALL' | ScheduleLeague>('ALL');
    const [fallbackNowMs, setFallbackNowMs] = useState(() => Date.now());

    useEffect(() => {
      if (externalNowMs !== undefined) return;
      const id = setInterval(() => setFallbackNowMs(Date.now()), 60000);
      return () => clearInterval(id);
    }, [externalNowMs]);

    const nowMs = externalNowMs ?? fallbackNowMs;

  useEffect(() => {
    if (!nestedBackCloseRef) return;
    if (!showAddForm && !showPaste) {
      return;
    }
    const handler = () => {
      if (showAddForm) {
        setShowAddForm(false);
        setEditingEvent(null);
        return true;
      }
      if (showPaste) {
        setShowPaste(false);
        return true;
      }
      return false;
    };
    nestedBackCloseRef.current = handler;
    return () => {
      if (nestedBackCloseRef.current === handler) {
        nestedBackCloseRef.current = null;
      }
    };
  }, [nestedBackCloseRef, showAddForm, showPaste]);

  const sorted = useMemo(() => {
    const filtered =
      leagueFilter === 'ALL' ? schedule : schedule.filter(ev => ev.league === leagueFilter);

    return [...filtered].sort((a, b) => {
      const aLive = isEventLive(a, nowMs) ? 1 : 0;
      const bLive = isEventLive(b, nowMs) ? 1 : 0;
      if (aLive !== bLive) return bLive - aLive;
      const tA = new Date(a.startTime).getTime();
      const tB = new Date(b.startTime).getTime();
      const validA = Number.isFinite(tA);
      const validB = Number.isFinite(tB);
      if (validA && validB) return tA - tB;
      if (validA) return -1;
      if (validB) return 1;
      return 0;
    });
  }, [schedule, leagueFilter, nowMs]);

  const groups = useMemo(() => {
    const map = new Map<string, ScheduleEvent[]>();
    for (const ev of sorted) {
      const key = formatDateGroupICT(ev.startTime, nowMs);
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(ev);
    }
    return map;
  }, [sorted, nowMs]);

  const liveCount = useMemo(
    () => schedule.filter(ev => isEventLive(ev, nowMs)).length,
    [schedule, nowMs]
  );

  const leagueCounts = useMemo(() => {
    const counts: Record<string, number> = { ALL: schedule.length };
    for (const ev of schedule) {
      if (ev.league) {
        counts[ev.league] = (counts[ev.league] || 0) + 1;
      }
    }
    return counts;
  }, [schedule]);

  // Surface active leagues (count > 0) before empty leagues while keeping all 12 accessible
  const orderedLeagues = useMemo(() => {
    const [allItem, ...leagues] = LEAGUE_FILTERS;
    const withEvents = leagues.filter(f => (leagueCounts[f.key] || 0) > 0);
    const empty = leagues.filter(f => (leagueCounts[f.key] || 0) === 0);
    return [allItem, ...withEvents, ...empty];
  }, [leagueCounts]);

  const handleOpenCreate = useCallback(() => {
    setEditingEvent(null);
    setShowAddForm(true);
  }, []);

  const handleOpenEdit = useCallback((ev: ScheduleEvent) => {
    setEditingEvent(ev);
    setShowAddForm(true);
  }, []);

  const handleDiscoverFromRow = useCallback(
    (q: string) => {
      onCloseSheet?.();
      onDiscoverQuery?.(q);
    },
    [onCloseSheet, onDiscoverQuery]
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* ── Single Unified Header (Desktop + Mobile Sheet) ── */}
      <div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-border px-4">
        <div className="flex min-w-0 items-center gap-2">
          <Calendar className="h-4 w-4 shrink-0 text-muted-foreground" />
          <h2 className="truncate py-0.5 text-sm font-semibold leading-normal text-foreground">
            {showTimezoneInHeader ? 'ตารางแข่ง (ICT +7)' : 'ตารางแข่ง'}
          </h2>
          {liveCount > 0 && (
            <Badge variant="live" className="shrink-0 font-mono text-[11px] tabular-nums">
              {liveCount} LIVE
            </Badge>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="outline"
            size="icon-sm"
            onClick={onSyncSchedule}
            disabled={syncingSchedule}
            aria-label="ซิงค์ตารางแข่ง"
            title={
              lastScheduleSyncAt
                ? `ซิงค์ตารางแข่ง (อัปเดตล่าสุด ${formatTimeICT(lastScheduleSyncAt)} ICT)`
                : 'ซิงค์ตารางแข่ง (7 วัน)'
            }
          >
            <RefreshCw className={cn('h-3.5 w-3.5', syncingSchedule && 'animate-spin')} />
          </Button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="icon-sm" aria-label="เพิ่มรายการแข่ง" title="เพิ่มรายการแข่ง">
                <Plus className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={handleOpenCreate}>
                <Plus className="h-3.5 w-3.5" />
                <span>เพิ่มรายการเอง</span>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setShowPaste(true)}>
                <ClipboardPaste className="h-3.5 w-3.5" />
                <span>วางตารางแข่งหลายรายการ</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          {onCloseSheet && (
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={onCloseSheet}
              aria-label="ปิด"
              title="ปิด"
            >
              <X className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>

      {/* ── League Filter Bar (Active leagues first, 0-count leagues softened) ── */}
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border px-3 py-2">
        {orderedLeagues.map(f => {
          const active = leagueFilter === f.key;
          const count = leagueCounts[f.key] || 0;
          const isEmptyLeague = f.key !== 'ALL' && count === 0;
          return (
            <button
              key={f.key}
              type="button"
              aria-pressed={active}
              onClick={() => setLeagueFilter(f.key)}
              className={cn(
                'whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium leading-normal tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                active
                  ? 'bg-secondary text-foreground'
                  : isEmptyLeague
                    ? 'text-muted-foreground/50 hover:bg-accent/50 hover:text-muted-foreground'
                    : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
              )}
            >
              {count > 0 ? `${f.label} (${count})` : f.label}
            </button>
          );
        })}
      </div>

      {/* ── Refreshing indicator when schedule already exists ── */}
      {syncingSchedule && schedule.length > 0 && (
        <div className="shrink-0 border-b border-border bg-secondary/40 px-4 py-1.5 text-xs text-muted-foreground">
          กำลังอัปเดตตารางแข่ง...
        </div>
      )}

      {/* ── Schedule List Body ── */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {syncingSchedule && schedule.length === 0 ? (
          /* Loading Skeleton Rows */
          <div className="divide-y divide-border">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="space-y-2 px-4 py-3.5">
                <div className="flex items-center gap-2">
                  <Skeleton className="h-4 w-12" />
                  <Skeleton className="h-4 w-16" />
                </div>
                <Skeleton className="h-4 w-3/4" />
                <div className="flex gap-1.5">
                  <Skeleton className="h-6 w-24" />
                  <Skeleton className="h-6 w-20" />
                </div>
              </div>
            ))}
          </div>
        ) : schedule.length === 0 ? (
          /* Empty State: 0 total events — Single Primary CTA */
          <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
            <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground">
              <Calendar className="h-5 w-5" />
            </div>
            <p className="text-sm font-medium leading-normal text-foreground">ยังไม่มีตารางแข่ง</p>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              ดึงตารางแข่งกีฬาล่วงหน้า 7 วัน หรือเพิ่มรายการด้วยตัวเอง
            </p>
            <Button
              size="sm"
              onClick={onSyncSchedule}
              disabled={syncingSchedule}
              className="mt-4"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', syncingSchedule && 'animate-spin')} />
              <span>ดึงตารางแข่ง (7 วัน)</span>
            </Button>
          </div>
        ) : sorted.length === 0 ? (
          /* Empty State: 0 events in active league filter */
          <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
            <p className="text-sm font-medium leading-normal text-foreground">
              ไม่มีการแข่งขันในลีก {leagueFilter}
            </p>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              ลองสลับกลับไปดูทุกลีกที่กำลังแข่งขัน
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setLeagueFilter('ALL')}
              className="mt-4"
            >
              แสดงทุกลีก
            </Button>
          </div>
        ) : (
          Array.from(groups.entries()).map(([dateLabel, events]) => (
            <div key={dateLabel}>
              <div className="sticky top-0 z-10 border-b border-border bg-card/95 px-4 py-1.5 text-xs font-medium leading-normal text-muted-foreground">
                {dateLabel}
              </div>
              <div className="divide-y divide-border">
                {events.map(ev => (
                  <EventRow
                    key={ev.id}
                    event={ev}
                    channels={channels}
                    engineOnline={engineOnline}
                    nowMs={nowMs}
                    onEdit={handleOpenEdit}
                    onDiscover={onDiscoverQuery ? handleDiscoverFromRow : undefined}
                    onRemove={onRemoveEvent}
                    onPlayChannel={onPlayChannel}
                  />
                ))}
              </div>
            </div>
          ))
        )}
      </div>

      {/* ── Create / Edit Event Dialog ── */}
      <AddEventDialog
        open={showAddForm}
        onOpenChange={open => {
          setShowAddForm(open);
          if (!open) setEditingEvent(null);
        }}
        channels={channels}
        editingEvent={editingEvent}
        onAdd={ev => {
          onAddEvent(ev);
          setShowAddForm(false);
        }}
        onUpdate={ev => {
          onUpdateEvent(ev);
          setShowAddForm(false);
          setEditingEvent(null);
        }}
      />

      {/* ── Bulk Paste Matchlist Dialog ── */}
      <PasteMatchlistDialog
        open={showPaste}
        onOpenChange={setShowPaste}
        onImport={events => {
          onBulkAddEvents(events);
          setShowPaste(false);
        }}
      />
    </div>
  );
});
