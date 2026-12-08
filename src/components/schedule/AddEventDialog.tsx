/* ── AddEventDialog (Create & Edit Schedule Event + Channel Linking) ── */

import React, { useState, useMemo, useEffect, useRef } from 'react';
import { ChevronDown, X } from 'lucide-react';
import type { ScheduleEvent, ScheduleLeague, Channel } from '@/types';
import { getTodayICTDateString } from '@/utils/parser';
import { getChannelCuration, TIER_ORDER } from '@/utils/curator';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { formatDateInputICT, formatTimeICT } from './timeFormat';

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

const PICKER_LIMIT = 25;

export interface AddEventDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  channels: Record<string, Channel>;
  editingEvent?: ScheduleEvent | null;
  onAdd: (ev: ScheduleEvent) => void;
  onUpdate?: (ev: ScheduleEvent) => void;
}

export const AddEventDialog: React.FC<AddEventDialogProps> = ({
  open,
  onOpenChange,
  channels,
  editingEvent = null,
  onAdd,
  onUpdate,
}) => {
  const [title, setTitle] = useState('');
  const [competition, setCompetition] = useState('');
  const [league, setLeague] = useState<'' | ScheduleLeague>('');
  const [date, setDate] = useState(() => getTodayICTDateString());
  const [time, setTime] = useState('21:00');
  const [duration, setDuration] = useState('2');
  const [linked, setLinked] = useState<string[]>([]);
  const [chSearch, setChSearch] = useState('');
  const [formError, setFormError] = useState('');

  const isEditing = Boolean(editingEvent);
  const channelsRef = useRef(channels);
  channelsRef.current = channels;

  // Sync draft whenever dialog opens (channels via ref so background sync/probe never wipes edits)
  useEffect(() => {
    if (!open) return;
    if (editingEvent) {
      const startMs = new Date(editingEvent.startTime).getTime();
      const endMs = editingEvent.endTime ? new Date(editingEvent.endTime).getTime() : NaN;
      const computedHours =
        Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs
          ? Math.round(((endMs - startMs) / 3600000) * 2) / 2
          : 2;

      setTitle(editingEvent.title || '');
      setCompetition(editingEvent.competition || '');
      setLeague(editingEvent.league || '');
      setDate(formatDateInputICT(editingEvent.startTime) || getTodayICTDateString());
      const parsedTime = formatTimeICT(editingEvent.startTime);
      setTime(parsedTime !== '--:--' ? parsedTime : '21:00');
      setDuration(String(Math.min(24, Math.max(0.5, computedHours || 2))));
      setLinked(
        (editingEvent.linkedChannels || []).filter(k =>
          Object.prototype.hasOwnProperty.call(channelsRef.current, k)
        )
      );
    } else {
      setTitle('');
      setCompetition('');
      setLeague('');
      setDate(getTodayICTDateString());
      setTime('21:00');
      setDuration('2');
      setLinked([]);
    }
    setChSearch('');
    setFormError('');
  }, [open, editingEvent]);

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

  // Pin already-linked channels to the top of filtered results
  const filteredKeys = useMemo(() => {
    const base = !chSearch.trim()
      ? sortedChannelKeys
      : sortedChannelKeys.filter(k =>
          channels[k]?.canonicalName.toLowerCase().includes(chSearch.trim().toLowerCase())
        );

    if (linked.length === 0) return base;
    const selectedSet = new Set(linked);
    const selected: string[] = [];
    const rest: string[] = [];
    for (const k of base) {
      if (selectedSet.has(k)) selected.push(k);
      else rest.push(k);
    }
    return [...selected, ...rest];
  }, [sortedChannelKeys, channels, chSearch, linked]);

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
    const rawDuration = duration.trim();
    const parsedHours = rawDuration === '' ? 2 : Number(rawDuration);
    if (!Number.isFinite(parsedHours) || parsedHours < 0.5 || parsedHours > 24) {
      setFormError('ระยะเวลาต้องอยู่ระหว่าง 0.5 ถึง 24 ชั่วโมง');
      return;
    }
    const nextStartIso = startObj.toISOString();
    const endTime = new Date(startObj.getTime() + parsedHours * 3600000).toISOString();

    if (editingEvent && onUpdate) {
      const timeChanged =
        nextStartIso !== editingEvent.startTime || endTime !== editingEvent.endTime;
      const isAutoEvent =
        editingEvent.origin === 'auto' || String(editingEvent.id || '').startsWith('auto-');
      onUpdate({
        ...editingEvent,
        title: title.trim(),
        competition: competition.trim(),
        league: league || undefined,
        startTime: nextStartIso,
        endTime,
        status: timeChanged ? undefined : editingEvent.status,
        clockText: timeChanged ? undefined : editingEvent.clockText,
        linkedChannels: linked,
        confirmedChannels: linked,
        manualLinks: true,
        channelMatchQuality: 'manual',
        origin: isAutoEvent ? 'auto' : 'manual',
      });
      return;
    }

    onAdd({
      id: `ev-${Date.now()}`,
      title: title.trim(),
      competition: competition.trim(),
      ...(league ? { league } : {}),
      startTime: nextStartIso,
      endTime,
      linkedChannels: linked,
      confirmedChannels: linked,
      manualLinks: true,
      channelMatchQuality: 'manual',
      source: 'manual',
      origin: 'manual',
    });
  };

  const hiddenPickerCount = Math.max(0, filteredKeys.length - PICKER_LIMIT);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{isEditing ? 'แก้ไขรายการและเชื่อมโยงช่อง' : 'เพิ่มรายการแข่งขัน'}</DialogTitle>
          <DialogDescription>เวลาทั้งหมดบันทึกตามเวลาประเทศไทย (ICT +7)</DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} noValidate className="flex min-h-0 flex-1 flex-col">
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
                <Label htmlFor="ev-league">ลีก (หมวดตัวกรอง)</Label>
                <div className="relative">
                  <select
                    id="ev-league"
                    value={league}
                    onChange={e => setLeague(e.target.value as '' | ScheduleLeague)}
                    className="flex h-9 w-full appearance-none rounded-md border border-input bg-background pl-3 pr-8 py-1.5 text-sm leading-normal text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <option value="">ไม่ระบุ</option>
                    {SCHEDULE_LEAGUES.map(lg => (
                      <option key={lg} value={lg}>
                        {lg}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="ev-comp">รายการเพิ่มเติม (ไม่บังคับ)</Label>
                <Input
                  id="ev-comp"
                  placeholder="เช่น Premier League, รอบชิง"
                  value={competition}
                  onChange={e => setCompetition(e.target.value)}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="ev-date">วันที่</Label>
                <Input
                  id="ev-date"
                  type="date"
                  value={date}
                  onChange={e => {
                    setDate(e.target.value);
                    if (formError) setFormError('');
                  }}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ev-time">เวลา (ICT)</Label>
                <Input
                  id="ev-time"
                  type="time"
                  value={time}
                  onChange={e => {
                    setTime(e.target.value);
                    if (formError) setFormError('');
                  }}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ev-dur">ระยะเวลา (ชม.)</Label>
                <Input
                  id="ev-dur"
                  type="number"
                  min="0.5"
                  max="24"
                  step="0.5"
                  value={duration}
                  onChange={e => {
                    setDuration(e.target.value);
                    if (formError) setFormError('');
                  }}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="ev-ch-search">
                เชื่อมโยงช่อง {linked.length > 0 ? `(เลือกแล้ว ${linked.length} ช่อง)` : ''}
              </Label>

              {/* Selected Channels Summary Chips */}
              {linked.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pb-0.5">
                  {linked.map(key => {
                    const ch = channels[key];
                    if (!ch) return null;
                    return (
                      <span
                        key={key}
                        className="inline-flex max-w-full items-center gap-1 rounded-md border border-primary/35 bg-primary/10 px-2 py-0.5 text-xs text-foreground"
                      >
                        <span className="max-w-[140px] truncate py-0.5 leading-normal">{ch.canonicalName}</span>
                        <button
                          type="button"
                          onClick={() => setLinked(prev => prev.filter(k => k !== key))}
                          aria-label={`ยกเลิกการเชื่อมช่อง ${ch.canonicalName}`}
                          className="rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    );
                  })}
                </div>
              )}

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
                  <>
                    {filteredKeys.slice(0, PICKER_LIMIT).map(key => {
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
                    })}
                    {hiddenPickerCount > 0 && (
                      <div className="px-3 py-2 text-center text-[11px] tabular-nums text-muted-foreground">
                        แสดง {PICKER_LIMIT} จาก {filteredKeys.length} ช่อง — พิมพ์ชื่อช่องเพื่อค้นหาอีก {hiddenPickerCount} ช่อง
                      </div>
                    )}
                  </>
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
              {isEditing ? 'บันทึกการแก้ไข' : 'เพิ่มรายการ'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
