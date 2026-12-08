/* ── EventRow (Flat, Hairline Divided, Edit/Link, Discover & Two-Step Safe Delete) ── */

import React, { useState } from 'react';
import { Play, Loader2, Trash2, Clock, Check, X, Pencil, Compass, Link2, ExternalLink } from 'lucide-react';
import type { ScheduleEvent, Channel } from '@/types';
import { isEventLive, isEventFinished, formatRelativeTime } from '@/utils/parser';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { formatTimeICT } from './timeFormat';

export interface EventRowProps {
  event: ScheduleEvent;
  channels: Record<string, Channel>;
  engineOnline: boolean;
  nowMs: number;
  onEdit?: (event: ScheduleEvent) => void;
  onDiscover?: (query: string) => void;
  onRemove: (id: string) => void;
  onPlayChannel: (key: string) => Promise<boolean | void> | void;
}

const LEAGUE_DISCOVER_QUERY: Record<string, string> = {
  EPL: 'Premier League',
  UCL: 'Champions League',
  LaLiga: 'La Liga',
  Bundesliga: 'Bundesliga',
  SerieA: 'Serie A',
  UEL: 'Europa League',
  UFC: 'UFC',
  F1: 'F1',
  NBA: 'NBA',
  NFL: 'NFL',
  Tennis: 'Tennis',
  Golf: 'Golf',
};

const OFFICIAL_F1_BROADCAST_LINKS = [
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

function buildEventDiscoverQuery(ev: ScheduleEvent): string {
  if (ev.league && LEAGUE_DISCOVER_QUERY[ev.league]) {
    return LEAGUE_DISCOVER_QUERY[ev.league];
  }
  if (ev.competition && ev.competition.trim().length >= 2) {
    return ev.competition.trim();
  }
  const firstSegment = ev.title.split(/\bvs\.?\b|—|-/i)[0]?.trim() || ev.title.trim();
  return firstSegment.slice(0, 40);
}

export const EventRow: React.NamedExoticComponent<EventRowProps> = React.memo(function EventRow({
  event,
  channels,
  engineOnline,
  nowMs,
  onEdit,
  onDiscover,
  onRemove,
  onPlayChannel,
}: EventRowProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [launchingKey, setLaunchingKey] = useState<string | null>(null);

  const handleChannelClick = async (key: string) => {
    if (launchingKey !== null) return;
    setLaunchingKey(key);
    try {
      await onPlayChannel(key);
    } finally {
      setLaunchingKey(null);
    }
  };

  const live = isEventLive(event, nowMs);
  const finished = !live && isEventFinished(event, nowMs);
  const upcoming = !live && !finished && new Date(event.startTime).getTime() > nowMs;
  const validLinked = (event.linkedChannels || []).filter(k =>
    Object.prototype.hasOwnProperty.call(channels, k)
  );
  const isManualEvent =
    event.manualLinks === true ||
    event.channelMatchQuality === 'manual' ||
    event.origin === 'manual' ||
    event.source === 'manual' ||
    event.source === 'paste';
  const confirmedSet = new Set(
    isManualEvent
      ? validLinked
      : Array.isArray(event.confirmedChannels)
        ? event.confirmedChannels
        : []
  );
  const hasAnyConfirmed = validLinked.some(k => confirmedSet.has(k));
  const leagueOrCompetition = event.league || event.competition?.trim() || '';
  const isF1Event =
    event.league === 'F1' || /\b(?:formula\s*1|f1)\b/i.test(event.competition || '');
  const discoverQuery = buildEventDiscoverQuery(event);

  return (
    <div
      className={cn(
        'px-4 py-3 transition-colors hover:bg-accent/40',
        live && 'bg-red-500/5',
        finished && 'opacity-70'
      )}
    >
      {/* Top Meta Line: Status / Time / League or Competition / Actions */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {live ? (
            <Badge variant="live" className="px-1.5 py-0 font-mono text-[11px]">
              <span className="h-1.5 w-1.5 rounded-full bg-red-400 pulse-live" />
              LIVE
            </Badge>
          ) : finished ? (
            <Badge variant="outline" className="px-1.5 py-0 font-mono text-[11px]">
              {event.status === 'finished' ? (event.clockText || 'FT') : 'FT'}
            </Badge>
          ) : null}
          <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
            {formatTimeICT(event.startTime)}
          </span>
          {leagueOrCompetition && (
            <span
              className="truncate py-0.5 font-mono text-xs font-medium leading-normal text-muted-foreground"
              title={event.competition || event.league}
            >
              {leagueOrCompetition}
            </span>
          )}
          {upcoming && (
            <span className="inline-flex shrink-0 items-center gap-1 text-xs tabular-nums text-muted-foreground">
              <Clock className="h-3 w-3" />
              {formatRelativeTime(event.startTime, nowMs)}
            </span>
          )}
        </div>

        {/* Row Actions: Edit + Two-Step Safe Delete */}
        {confirmDelete ? (
          <div className="flex shrink-0 items-center gap-1">
            <Button
              variant="destructive"
              size="icon-sm"
              onClick={() => onRemove(event.id)}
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
          <div className="flex shrink-0 items-center gap-0.5">
            {onEdit && (
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={() => onEdit(event)}
                aria-label="แก้ไขหรือเชื่อมช่อง"
                title="แก้ไขรายการ / เชื่อมโยงช่อง"
                className="h-8 w-8 text-muted-foreground hover:text-foreground"
              >
                <Pencil className="h-3.5 w-3.5" />
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => setConfirmDelete(true)}
              aria-label="ลบรายการแข่ง"
              title="ลบรายการ"
              className="h-8 w-8 text-muted-foreground hover:text-red-400"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        )}
      </div>

      {/* Match Title (2-line clamp with safe Thai line-height) */}
      <div className="mt-1.5 line-clamp-2 py-0.5 text-xs font-medium leading-normal text-foreground">
        {event.title}
      </div>

      {/* Score & Clock */}
      {(event.scoreText || (live && event.clockText)) && (
        <div className="mt-1 flex items-center gap-2 font-mono text-xs tabular-nums text-zinc-300">
          {event.scoreText && <span className="font-semibold">{event.scoreText}</span>}
          {live && event.clockText && <span className="text-red-400">{event.clockText}</span>}
        </div>
      )}

      {/* Linked Channels or Quick Link / Discover Actions */}
      {validLinked.length > 0 ? (
        <div className="mt-2.5 space-y-1.5">
          {!hasAnyConfirmed && !isManualEvent && (
            <div className="text-[10px] font-medium tracking-wide text-muted-foreground/80">
              ช่องแนะนำตามลีก (ยังไม่ยืนยันช่องรายคู่)
            </div>
          )}
          <div className="flex flex-wrap items-center gap-1.5">
            {validLinked.map(key => {
              const ch = channels[key];
              if (!ch) return null;
              const primary = ch.ids.find(i => i.isPrimary) || ch.ids[0];
              const rating = primary?.lastProbe?.rating;
              const score = primary?.lastProbe?.score;
              const isConfirmed = confirmedSet.has(key);
              return (
                <button
                  key={key}
                  type="button"
                  disabled={launchingKey !== null}
                  onClick={() => void handleChannelClick(key)}
                  title={
                    isConfirmed
                      ? `${engineOnline ? 'เล่นช่อง' : 'เปิดช่อง'} ${ch.canonicalName} (${isManualEvent ? 'เชื่อมเอง' : 'ตรงรายการ'})`
                      : `ช่องแนะนำตามลีก · ${engineOnline ? 'เล่นช่อง' : 'เปิดช่อง'} ${ch.canonicalName}`
                  }
                  className={cn(
                    'inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1 text-xs leading-normal transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60',
                    isConfirmed
                      ? 'border-border bg-background text-foreground hover:border-zinc-600 hover:bg-accent'
                      : 'border-dashed border-border/75 bg-background/50 text-muted-foreground hover:border-zinc-500 hover:bg-accent/70 hover:text-foreground'
                  )}
                >
                  {launchingKey === key ? (
                    <Loader2 className="h-3 w-3 shrink-0 animate-spin text-primary" />
                  ) : (
                    <Play
                      className={cn(
                        'h-3 w-3 shrink-0 fill-current',
                        isConfirmed ? 'text-primary' : 'text-muted-foreground'
                      )}
                    />
                  )}
                  <span className="max-w-[140px] truncate py-0.5 leading-normal">{ch.canonicalName}</span>
                  {typeof score === 'number' && (
                    <span
                      className={cn(
                        'font-mono text-[11px] tabular-nums',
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
            {onDiscover && discoverQuery.length >= 2 && (
              <button
                type="button"
                onClick={() => onDiscover(discoverQuery)}
                aria-label={`ค้นหาช่องสดสำหรับ ${event.title}`}
                title={`ค้นหาช่องสด "${discoverQuery}"`}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-dashed border-border text-muted-foreground transition-colors hover:border-zinc-500 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Compass className="h-3.5 w-3.5" />
              </button>
            )}
            {isF1Event &&
              OFFICIAL_F1_BROADCAST_LINKS.map(link => (
                <a
                  key={link.label}
                  href={link.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={link.title}
                  className="inline-flex items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] font-medium leading-normal text-amber-200 transition-colors hover:border-amber-400/50 hover:bg-amber-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span>{link.label}</span>
                  <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                </a>
              ))}
          </div>
        </div>
      ) : (onEdit || onDiscover || isF1Event) && !finished ? (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {onEdit && (
            <button
              type="button"
              onClick={() => onEdit(event)}
              className="inline-flex items-center gap-1 rounded-md border border-dashed border-border px-2 py-1 text-[11px] leading-normal text-muted-foreground transition-colors hover:border-zinc-500 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Link2 className="h-3 w-3" />
              <span>เชื่อมช่อง</span>
            </button>
          )}
          {onDiscover && discoverQuery.length >= 2 && (
            <button
              type="button"
              onClick={() => onDiscover(discoverQuery)}
              className="inline-flex items-center gap-1 rounded-md border border-dashed border-border px-2 py-1 text-[11px] leading-normal text-muted-foreground transition-colors hover:border-zinc-500 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Compass className="h-3 w-3 text-primary" />
              <span>ค้นหาช่องสด</span>
            </button>
          )}
          {isF1Event &&
            OFFICIAL_F1_BROADCAST_LINKS.map(link => (
              <a
                key={link.label}
                href={link.href}
                target="_blank"
                rel="noopener noreferrer"
                title={link.title}
                className="inline-flex items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] font-medium leading-normal text-amber-200 transition-colors hover:border-amber-400/50 hover:bg-amber-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span>{link.label}</span>
                <ExternalLink className="h-2.5 w-2.5 shrink-0" />
              </a>
            ))}
        </div>
      ) : null}
    </div>
  );
});
