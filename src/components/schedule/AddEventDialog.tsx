/* ── AddEventDialog (shadcn Dialog + Explicit Labels) ── */

import React, { useState, useMemo, useEffect } from 'react';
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

export interface AddEventDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  channels: Record<string, Channel>;
  onAdd: (ev: ScheduleEvent) => void;
}

export const AddEventDialog: React.FC<AddEventDialogProps> = ({
  open,
  onOpenChange,
  channels,
  onAdd,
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
