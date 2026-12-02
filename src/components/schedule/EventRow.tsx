/* ── EventRow (Flat, Hairline Divided, Two-Step Safe Delete) ── */

import React, { useState } from 'react';
import { Play, Trash2, Clock, Check, X } from 'lucide-react';
import type { ScheduleEvent, Channel } from '@/types';
import { isEventLive, formatRelativeTime } from '@/utils/parser';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { formatTimeICT } from './timeFormat';

export interface EventRowProps {
  event: ScheduleEvent;
  channels: Record<string, Channel>;
  engineOnline: boolean;
  nowMs: number;
  onRemove: () => void;
  onPlayChannel: (key: string) => void;
}

export const EventRow: React.FC<EventRowProps> = ({
  event,
  channels,
  engineOnline,
  nowMs,
  onRemove,
  onPlayChannel,
}) => {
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
