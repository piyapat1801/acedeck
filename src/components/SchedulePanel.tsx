/* ── SchedulePanel — Live Sports Schedule Board (ICT GMT+7, shadcn/ui) ── */

import React, { useState, useMemo, useEffect } from 'react';
import {
  Calendar,
  RefreshCw,
  Plus,
  ClipboardPaste,
  Play,
  Trash2,
  Clock,
  Check,
  X,
} from 'lucide-react';
import type { ScheduleEvent, ScheduleLeague, Channel } from '@/types';
import { isEventLive, formatRelativeTime, parseMatchlistText, getTodayICTDateString } from '@/utils/parser';
import { getChannelCuration, TIER_ORDER } from '@/utils/curator';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

interface SchedulePanelProps {
  schedule: ScheduleEvent[];
  channels: Record<string, Channel>;
  engineOnline: boolean;
  syncingSchedule: boolean;
  onSyncSchedule: () => void;
  onAddEvent: (event: ScheduleEvent) => void;
  onRemoveEvent: (id: string) => void;
  onBulkAddEvents: (events: ScheduleEvent[]) => void;
  onPlayChannel: (channelKey: string) => void;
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

/** Format HH:mm explicitly in ICT (Asia/Bangkok, GMT+7) */
function formatTimeICT(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Bangkok',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
}

/** Format date group header in ICT (Asia/Bangkok, GMT+7) */
function formatDateGroupICT(iso: string, nowMs: number): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'ไม่ระบุวัน';
  const fmt = (date: Date) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(date);

  const targetDay = fmt(d);
  const now = new Date(nowMs);
  const todayDay = fmt(now);
  const tomorrowDay = fmt(new Date(nowMs + 86400000));
  const yesterdayDay = fmt(new Date(nowMs - 86400000));

  if (targetDay === todayDay) return 'วันนี้ (ICT +7)';
  if (targetDay === tomorrowDay) return 'พรุ่งนี้ (ICT +7)';
  if (targetDay === yesterdayDay) return 'เมื่อวาน (ICT +7)';

  return new Intl.DateTimeFormat('th-TH', {
    timeZone: 'Asia/Bangkok',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(d);
}

export const SchedulePanel: React.FC<SchedulePanelProps> = ({
  schedule,
  channels,
  engineOnline,
  syncingSchedule,
  onSyncSchedule,
  onAddEvent,
  onRemoveEvent,
  onBulkAddEvents,
  onPlayChannel,
}) => {
  const [showAddForm, setShowAddForm] = useState(false);
  const [showPaste, setShowPaste] = useState(false);
  const [leagueFilter, setLeagueFilter] = useState<'ALL' | ScheduleLeague>('ALL');
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 60000);
    return () => clearInterval(id);
  }, []);

  const sorted = useMemo(() => {
    const filtered =
      leagueFilter === 'ALL' ? schedule : schedule.filter(ev => ev.league === leagueFilter);

    return [...filtered].sort((a, b) => {
      const aLive = isEventLive(a, nowMs) ? 1 : 0;
      const bLive = isEventLive(b, nowMs) ? 1 : 0;
      if (aLive !== bLive) return bLive - aLive;
      return new Date(a.startTime).getTime() - new Date(b.startTime).getTime();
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

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* ── Header ── */}
      <div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-border px-4">
        <div className="flex min-w-0 items-center gap-2">
          <Calendar className="h-4 w-4 shrink-0 text-muted-foreground" />
          <h2 className="truncate py-0.5 text-sm font-semibold leading-normal text-foreground">
            ตารางแข่ง
          </h2>
          {liveCount > 0 && (
            <Badge variant="live" className="shrink-0 font-mono text-[11px]">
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
            title="ซิงค์ตารางแข่ง (7 วัน)"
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
              <DropdownMenuItem onClick={() => setShowAddForm(true)}>
                <Plus className="h-3.5 w-3.5" />
                <span>เพิ่มรายการเอง</span>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setShowPaste(true)}>
                <ClipboardPaste className="h-3.5 w-3.5" />
                <span>วางตารางแข่งหลายรายการ</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* ── League Filter Bar ── */}
      <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border px-3 py-2">
        {LEAGUE_FILTERS.map(f => {
          const active = leagueFilter === f.key;
          const count = leagueCounts[f.key] || 0;
          return (
            <button
              key={f.key}
              type="button"
              aria-pressed={active}
              onClick={() => setLeagueFilter(f.key)}
              className={cn(
                'whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium leading-normal transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                active
                  ? 'bg-secondary text-foreground'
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
                    onRemove={() => onRemoveEvent(ev.id)}
                    onPlayChannel={onPlayChannel}
                  />
                ))}
              </div>
            </div>
          ))
        )}
      </div>

      {/* ── Add Event Dialog ── */}
      <AddEventDialog
        open={showAddForm}
        onOpenChange={setShowAddForm}
        channels={channels}
        onAdd={ev => {
          onAddEvent(ev);
          setShowAddForm(false);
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
};

/* ── Event Row (Flat, Hairline Divided, Two-Step Safe Delete) ── */

const EventRow: React.FC<{
  event: ScheduleEvent;
  channels: Record<string, Channel>;
  engineOnline: boolean;
  nowMs: number;
  onRemove: () => void;
  onPlayChannel: (key: string) => void;
}> = ({ event, channels, engineOnline, nowMs, onRemove, onPlayChannel }) => {
  const [confirmDelete, setConfirmDelete] = useState(false);

  const live = isEventLive(event, nowMs);
  const finished = event.status === 'finished';
  const upcoming = !live && !finished && new Date(event.startTime).getTime() > nowMs;
  const validLinked = (event.linkedChannels || []).filter(k => Boolean(channels[k]));

  return (
    <div
      className={cn(
        'px-4 py-3 transition-colors hover:bg-accent/40',
        live && 'bg-red-500/5',
        finished && 'opacity-70'
      )}
    >
      {/* Top Meta Line: Status / Time / League / Delete */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {live ? (
            <Badge variant="live" className="px-1.5 py-0 font-mono text-[11px]">
              <span className="h-1.5 w-1.5 rounded-full bg-red-400 pulse-live" />
              LIVE
            </Badge>
          ) : finished ? (
            <Badge variant="outline" className="px-1.5 py-0 font-mono text-[11px]">
              {event.clockText || 'FT'}
            </Badge>
          ) : null}
          <span className="font-mono text-xs text-muted-foreground">
            {formatTimeICT(event.startTime)}
          </span>
          {event.league && (
            <span className="font-mono text-xs font-medium text-muted-foreground">
              {event.league}
            </span>
          )}
          {upcoming && (
            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
              <Clock className="h-3 w-3" />
              {formatRelativeTime(event.startTime, nowMs)}
            </span>
          )}
        </div>

        {/* Two-step safe delete */}
        {confirmDelete ? (
          <div className="flex shrink-0 items-center gap-1">
            <Button
              variant="destructive"
              size="icon-sm"
              onClick={onRemove}
              aria-label="ยืนยันลบรายการ"
              title="ยืนยันลบ"
              className="h-8 w-8"
            >
              <Check className="h-3.5 w-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => setConfirmDelete(false)}
              aria-label="ยกเลิกการลบ"
              title="ยกเลิก"
              className="h-8 w-8"
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
        ) : (
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => setConfirmDelete(true)}
            aria-label="ลบรายการแข่ง"
            title="ลบรายการ"
            className="h-8 w-8 shrink-0 text-muted-foreground hover:text-red-400"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>

      {/* Match Title (2-line clamp with safe Thai line-height) */}
      <div className="mt-1.5 line-clamp-2 py-0.5 text-xs font-medium leading-normal text-foreground">
        {event.title}
      </div>

      {/* Score & Clock */}
      {(event.scoreText || (live && event.clockText)) && (
        <div className="mt-1 flex items-center gap-2 font-mono text-xs text-zinc-300">
          {event.scoreText && <span className="font-semibold">{event.scoreText}</span>}
          {live && event.clockText && <span className="text-red-400">{event.clockText}</span>}
        </div>
      )}

      {/* Linked Channels (12px readable pills) */}
      {validLinked.length > 0 && (
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {validLinked.map(key => {
            const ch = channels[key];
            if (!ch) return null;
            const primary = ch.ids.find(i => i.isPrimary) || ch.ids[0];
            const rating = primary?.lastProbe?.rating;
            const score = primary?.lastProbe?.score;
            return (
              <button
                key={key}
                type="button"
                onClick={() => onPlayChannel(key)}
                title={
                  engineOnline
                    ? `เล่นช่อง ${ch.canonicalName}`
                    : `เปิดช่อง ${ch.canonicalName}`
                }
                className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-border bg-background px-2 py-1 text-xs leading-normal text-foreground transition-colors hover:border-zinc-600 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Play className="h-3 w-3 shrink-0 fill-current text-primary" />
                <span className="max-w-[140px] truncate py-0.5">{ch.canonicalName}</span>
                {typeof score === 'number' && (
                  <span
                    className={cn(
                      'font-mono text-[11px]',
                      rating === 'smooth' && 'text-emerald-400',
                      rating === 'unstable' && 'text-amber-400',
                      rating === 'dead' && 'text-red-400',
                      (!rating || rating === 'untested') && 'text-muted-foreground'
                    )}
                  >
                    {score}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

/* ── Add Event Dialog (shadcn Dialog + Explicit Labels) ── */

const SCHEDULE_LEAGUES: ScheduleLeague[] = [
  'EPL',
  'UCL',
  'LaLiga',
  'Bundesliga',
  'SerieA',
  'UEL',
  'UFC',
  'F1',
  'NBA',
  'NFL',
  'Tennis',
  'Golf',
];

const AddEventDialog: React.FC<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  channels: Record<string, Channel>;
  onAdd: (ev: ScheduleEvent) => void;
}> = ({ open, onOpenChange, channels, onAdd }) => {
  const [title, setTitle] = useState('');
  const [competition, setCompetition] = useState('');
  const [league, setLeague] = useState<'' | ScheduleLeague>('');
  const [date, setDate] = useState(() => getTodayICTDateString());
  const [time, setTime] = useState('21:00');
  const [duration, setDuration] = useState('2');
  const [linked, setLinked] = useState<string[]>([]);
  const [chSearch, setChSearch] = useState('');
  const [formError, setFormError] = useState('');

  // Reset draft whenever dialog opens
  useEffect(() => {
    if (open) {
      setTitle('');
      setCompetition('');
      setLeague('');
      setDate(getTodayICTDateString());
      setTime('21:00');
      setDuration('2');
      setLinked([]);
      setChSearch('');
      setFormError('');
    }
  }, [open]);

  // Sort channels by Tier & curationScore so top channels surface first
  const sortedChannelKeys = useMemo(() => {
    if (!open) return [];
    return Object.keys(channels).sort((a, b) => {
      const ca = getChannelCuration(channels[a]);
      const cb = getChannelCuration(channels[b]);
      const td = TIER_ORDER[cb.tier] - TIER_ORDER[ca.tier];
      if (td !== 0) return td;
      if (cb.curationScore !== ca.curationScore) return cb.curationScore - ca.curationScore;
      return channels[a].canonicalName.localeCompare(channels[b].canonicalName);
    });
  }, [open, channels]);

  const filteredKeys = useMemo(() => {
    if (!chSearch.trim()) return sortedChannelKeys;
    const q = chSearch.toLowerCase();
    return sortedChannelKeys.filter(k =>
      channels[k]?.canonicalName.toLowerCase().includes(q)
    );
  }, [sortedChannelKeys, channels, chSearch]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setFormError('กรุณากรอกชื่อรายการแข่งขัน');
      return;
    }
    if (!date || !time) {
      setFormError('กรุณาระบุวันที่และเวลาเริ่มต้น');
      return;
    }
    const startObj = new Date(`${date}T${time}:00+07:00`);
    if (Number.isNaN(startObj.getTime())) {
      setFormError('รูปแบบวันที่หรือเวลาไม่ถูกต้อง');
      return;
    }
    const hours = parseFloat(duration) || 2;
    const endTime = new Date(startObj.getTime() + hours * 3600000).toISOString();

    onAdd({
      id: `ev-${Date.now()}`,
      title: title.trim(),
      competition: competition.trim(),
      ...(league ? { league } : {}),
      startTime: startObj.toISOString(),
      endTime,
      linkedChannels: linked,
      source: 'manual',
      origin: 'manual',
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>เพิ่มรายการแข่งขัน</DialogTitle>
          <DialogDescription>เวลาทั้งหมดบันทึกตามเวลาประเทศไทย (ICT +7)</DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
          <div className="space-y-4 overflow-y-auto px-5 py-4">
            <div className="space-y-1.5">
              <Label htmlFor="ev-title">ชื่อรายการ *</Label>
              <Input
                id="ev-title"
                placeholder="เช่น Arsenal vs Chelsea"
                value={title}
                onChange={e => {
                  setTitle(e.target.value);
                  if (formError) setFormError('');
                }}
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="ev-comp">ลีก / การแข่งขัน</Label>
                <Input
                  id="ev-comp"
                  placeholder="เช่น Premier League, Formula 1"
                  value={competition}
                  onChange={e => setCompetition(e.target.value)}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="ev-league">ลีก (ตัวกรอง)</Label>
                <select
                  id="ev-league"
                  value={league}
                  onChange={e => setLeague(e.target.value as '' | ScheduleLeague)}
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm leading-normal text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value="">ไม่ระบุ</option>
                  {SCHEDULE_LEAGUES.map(lg => (
                    <option key={lg} value={lg}>
                      {lg}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="ev-date">วันที่</Label>
                <Input id="ev-date" type="date" value={date} onChange={e => setDate(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ev-time">เวลา (ICT)</Label>
                <Input id="ev-time" type="time" value={time} onChange={e => setTime(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ev-dur">ระยะเวลา (ชม.)</Label>
                <Input
                  id="ev-dur"
                  type="number"
                  min="0.5"
                  step="0.5"
                  value={duration}
                  onChange={e => setDuration(e.target.value)}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="ev-ch-search">
                เชื่อมโยงช่อง {linked.length > 0 ? `(เลือกแล้ว ${linked.length} ช่อง)` : ''}
              </Label>
              <Input
                id="ev-ch-search"
                placeholder="ค้นหาช่องเพื่อเชื่อมโยง..."
                value={chSearch}
                onChange={e => setChSearch(e.target.value)}
              />
              <div className="max-h-36 divide-y divide-border overflow-y-auto rounded-md border border-border bg-background">
                {filteredKeys.length === 0 ? (
                  <div className="px-3 py-4 text-center text-xs text-muted-foreground">
                    ไม่พบช่องที่ค้นหา
                  </div>
                ) : (
                  filteredKeys.slice(0, 25).map(key => {
                    const checked = linked.includes(key);
                    return (
                      <label
                        key={key}
                        className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-xs leading-normal transition-colors hover:bg-accent/50"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={e => {
                            if (e.target.checked) setLinked(prev => [...prev, key]);
                            else setLinked(prev => prev.filter(k => k !== key));
                          }}
                          className="h-3.5 w-3.5 rounded border-border accent-blue-600"
                        />
                        <span className="truncate py-0.5 text-foreground">
                          {channels[key]?.canonicalName}
                        </span>
                      </label>
                    );
                  })
                )}
              </div>
            </div>

            {formError && <p className="text-xs text-red-400">{formError}</p>}
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              ยกเลิก
            </Button>
            <Button type="submit" disabled={!title.trim()}>
              เพิ่มรายการ
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

/* ── Bulk Paste Matchlist Dialog (shadcn Dialog) ── */

const PasteMatchlistDialog: React.FC<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onImport: (events: ScheduleEvent[]) => void;
}> = ({ open, onOpenChange, onImport }) => {
  const [text, setText] = useState('');

  useEffect(() => {
    if (open) setText('');
  }, [open]);

  const parsed = useMemo(() => parseMatchlistText(text), [text]);

  const doImport = () => {
    if (parsed.length === 0) return;
    const events: ScheduleEvent[] = parsed.map((p, i) => ({
      ...p,
      id: `paste-${Date.now()}-${i}`,
      origin: 'manual',
    }));
    onImport(events);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>วางตารางแข่งหลายรายการ</DialogTitle>
          <DialogDescription>
            วาง 1 รายการต่อบรรทัด เช่น &quot;21:00 Arsenal vs Chelsea - Premier League&quot; หรือ &quot;9:00 PM F1 Grand Prix&quot;
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 overflow-y-auto px-5 py-4">
          <div className="space-y-1.5">
            <Label htmlFor="paste-matchlist">ข้อความตารางแข่ง</Label>
            <textarea
              id="paste-matchlist"
              rows={6}
              value={text}
              onChange={e => setText(e.target.value)}
              placeholder={'21:00 Arsenal vs Chelsea - Premier League\n23:00 F1 Grand Prix — Formula 1\n2026-12-02 02:45 Real Madrid vs Barcelona - La Liga'}
              className="flex w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs leading-relaxed text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>

          {text.trim().length > 0 && parsed.length === 0 ? (
            <p className="text-xs leading-relaxed text-amber-400">
              ไม่พบรายการที่อ่านได้ กรุณาตรวจสอบรูปแบบเวลา (เช่น 21:00 ชื่อคู่แข่ง)
            </p>
          ) : parsed.length > 0 ? (
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-muted-foreground">
                ตัวอย่างรายการที่พบ ({parsed.length} รายการ)
              </div>
              <div className="max-h-40 divide-y divide-border overflow-y-auto rounded-md border border-border bg-background">
                {parsed.map((ev, idx) => (
                  <div key={idx} className="flex items-center gap-2.5 px-3 py-2 text-xs leading-normal">
                    <span className="shrink-0 font-mono text-muted-foreground">
                      {formatTimeICT(ev.startTime)}
                    </span>
                    <span className="min-w-0 flex-1 truncate py-0.5 text-foreground">{ev.title}</span>
                    {ev.competition && (
                      <span
                        className="max-w-[120px] shrink-0 truncate py-0.5 text-muted-foreground"
                        title={ev.competition}
                      >
                        {ev.competition}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            ยกเลิก
          </Button>
          <Button type="button" onClick={doImport} disabled={parsed.length === 0}>
            นำเข้า {parsed.length} รายการ
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
