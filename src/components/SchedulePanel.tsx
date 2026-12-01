/* ── SchedulePanel — Live Sports Schedule Board (ICT GMT+7) ── */

import React, { useState, useMemo, useEffect } from 'react';
import type { ScheduleEvent, ScheduleLeague, Channel } from '../types';
import { isEventLive, formatRelativeTime, parseMatchlistText, getTodayICTDateString } from '../utils/parser';
import { IconCalendar, IconPlus, IconPaste, IconPlay, IconTrash, IconSync, IconX } from './Icons';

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
  { key: 'ALL', label: 'All' },
  { key: 'EPL', label: 'EPL' },
  { key: 'UCL', label: 'UCL' },
  { key: 'LaLiga', label: 'LaLiga' },
  { key: 'F1', label: 'F1' },
  { key: 'NFL', label: 'NFL' },
  { key: 'NBA', label: 'NBA' },
];

/** Format HH:mm explicitly in ICT (Asia/Bangkok, GMT+7) */
function formatTimeICT(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '--:--';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Bangkok',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
}

/** Format date group header in ICT (Asia/Bangkok, GMT+7) */
function formatDateGroupICT(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return 'Unknown';
  const fmt = (date: Date) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(date);

  const targetDay = fmt(d);
  const now = new Date();
  const todayDay = fmt(now);
  const tomorrowDay = fmt(new Date(now.getTime() + 86400000));
  const yesterdayDay = fmt(new Date(now.getTime() - 86400000));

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
  schedule, channels, engineOnline,
  syncingSchedule, onSyncSchedule,
  onAddEvent, onRemoveEvent, onBulkAddEvents, onPlayChannel,
}) => {
  const [showAddForm, setShowAddForm] = useState(false);
  const [showPaste, setShowPaste] = useState(false);
  const [leagueFilter, setLeagueFilter] = useState<'ALL' | ScheduleLeague>('ALL');
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 60000);
    return () => clearInterval(id);
  }, []);

  // Filter & sort events: LIVE first, then chronological
  const sorted = useMemo(() => {
    const filtered = leagueFilter === 'ALL'
      ? schedule
      : schedule.filter(ev => ev.league === leagueFilter);

    return [...filtered].sort((a, b) => {
      const aLive = isEventLive(a, nowMs) ? 1 : 0;
      const bLive = isEventLive(b, nowMs) ? 1 : 0;
      if (aLive !== bLive) return bLive - aLive;
      return new Date(a.startTime).getTime() - new Date(b.startTime).getTime();
    });
  }, [schedule, leagueFilter, nowMs]);

  // Group by ICT date
  const groups = useMemo(() => {
    const map = new Map<string, ScheduleEvent[]>();
    for (const ev of sorted) {
      const key = formatDateGroupICT(ev.startTime);
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(ev);
    }
    return map;
  }, [sorted]);

  const liveCount = useMemo(
    () => schedule.filter(ev => isEventLive(ev, nowMs)).length,
    [schedule, nowMs]
  );

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center gap-1.5 px-3 py-2.5 border-b border-slate-800">
        <IconCalendar className="w-4 h-4 text-slate-400 shrink-0" />
        <h2 className="text-sm font-semibold text-slate-200 flex-1 truncate">
          ตารางแข่ง / Schedule
          {liveCount > 0 && (
            <span className="ml-1.5 px-1.5 py-px rounded text-[9px] bg-red-950 text-red-400 border border-red-800/50 font-mono">
              {liveCount} LIVE
            </span>
          )}
        </h2>
        <button
          onClick={onSyncSchedule}
          disabled={syncingSchedule}
          className="btn-ghost py-1 px-2 text-xs text-blue-400 hover:text-blue-300"
          title="Auto-fetch live sports schedules (EPL, UCL, LaLiga, F1, NFL, NBA)"
        >
          <IconSync className={`w-3.5 h-3.5 ${syncingSchedule ? 'animate-spin' : ''}`} />
          <span className="hidden xl:inline">{syncingSchedule ? 'Syncing…' : 'Sync'}</span>
        </button>
        <button onClick={() => setShowPaste(true)} className="btn-ghost py-1 px-1.5 text-xs" title="Paste Matchlist">
          <IconPaste className="w-3.5 h-3.5" />
        </button>
        <button onClick={() => setShowAddForm(true)} className="btn-ghost py-1 px-1.5 text-xs" title="Add Event">
          <IconPlus className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* League Filter Pills */}
      <div className="flex items-center gap-1 px-2.5 py-1.5 border-b border-slate-800/70 overflow-x-auto shrink-0">
        {LEAGUE_FILTERS.map(l => (
          <button
            key={l.key}
            onClick={() => setLeagueFilter(l.key)}
            className={`px-2 py-0.5 rounded text-[10px] font-medium whitespace-nowrap transition-colors ${
              leagueFilter === l.key
                ? 'bg-blue-600/25 text-blue-400 border border-blue-500/30'
                : 'text-slate-500 hover:text-slate-300 hover:bg-panel-hover'
            }`}
          >
            {l.label}
          </button>
        ))}
      </div>

      {/* Events List */}
      <div className="flex-1 overflow-y-auto">
        {sorted.length === 0 ? (
          <div className="p-6 text-center text-slate-600 text-sm">
            <IconCalendar className="w-8 h-8 mx-auto mb-2 opacity-30" />
            <p>ยังไม่มีรายการ</p>
            <p className="text-xs mt-1 mb-3">กด Sync เพื่อดึงตารางบอล / F1 / NBA / NFL อัตโนมัติ</p>
            <button
              onClick={onSyncSchedule}
              disabled={syncingSchedule}
              className="btn-primary text-xs mx-auto"
            >
              <IconSync className={`w-3.5 h-3.5 ${syncingSchedule ? 'animate-spin' : ''}`} />
              {syncingSchedule ? 'กำลังดึงตาราง…' : 'ดึงตารางสด (7 วัน)'}
            </button>
          </div>
        ) : (
          Array.from(groups.entries()).map(([dateLabel, events]) => (
            <div key={dateLabel}>
              <div className="px-3 py-1.5 text-[10px] uppercase tracking-widest text-slate-500 font-semibold bg-canvas sticky top-0 z-10 border-b border-slate-800/40">
                {dateLabel}
              </div>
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
          ))
        )}
      </div>

      {/* Add Event Modal */}
      {showAddForm && (
        <AddEventModal
          channelKeys={Object.keys(channels)}
          channels={channels}
          onAdd={(ev) => { onAddEvent(ev); setShowAddForm(false); }}
          onClose={() => setShowAddForm(false)}
        />
      )}

      {/* Bulk Paste Modal */}
      {showPaste && (
        <PasteMatchlistModal
          onImport={(events) => { onBulkAddEvents(events); setShowPaste(false); }}
          onClose={() => setShowPaste(false)}
        />
      )}
    </div>
  );
};

/* ── Event Row ── */

const EventRow: React.FC<{
  event: ScheduleEvent;
  channels: Record<string, Channel>;
  engineOnline: boolean;
  nowMs: number;
  onRemove: () => void;
  onPlayChannel: (key: string) => void;
}> = ({ event, channels, engineOnline, nowMs, onRemove, onPlayChannel }) => {
  const live = isEventLive(event, nowMs);
  const finished = event.status === 'finished';
  const upcoming = !live && !finished && new Date(event.startTime).getTime() > nowMs;

  const validLinked = (event.linkedChannels || []).filter(k => !!channels[k]);

  return (
    <div className={`px-3 py-2.5 border-b border-slate-800/40 hover:bg-panel-hover transition-colors ${live ? 'bg-red-950/20' : finished ? 'opacity-65' : ''}`}>
      <div className="flex items-start gap-2">
        {/* Time & Live indicator */}
        <div className="shrink-0 w-14 text-right">
          {live ? (
            <span className="inline-flex items-center gap-1 text-[10px] text-red-400 font-semibold mb-0.5">
              <span className="w-1.5 h-1.5 rounded-full bg-red-500 pulse-live" />
              LIVE
            </span>
          ) : finished ? (
            <span className="text-[10px] text-slate-600 font-mono block">{event.clockText || 'FT'}</span>
          ) : null}
          <div className="font-mono text-xs text-slate-400">{formatTimeICT(event.startTime)}</div>
        </div>

        {/* Event Info */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5">
            {event.league && (
              <span className="px-1 py-px rounded text-[9px] font-semibold bg-slate-800 text-slate-400 shrink-0">
                {event.league}
              </span>
            )}
            <div className="text-xs font-medium text-slate-200 truncate">{event.title}</div>
          </div>

          {/* Live Score & Clock */}
          {(event.scoreText || (live && event.clockText)) && (
            <div className="flex items-center gap-2 mt-0.5">
              {event.scoreText && (
                <span className="font-mono text-[11px] font-semibold text-amber-300">
                  {event.scoreText}
                </span>
              )}
              {live && event.clockText && (
                <span className="font-mono text-[10px] text-red-400">{event.clockText}</span>
              )}
            </div>
          )}

          {event.competition && !event.league && (
            <div className="text-[11px] text-slate-500 mt-0.5">{event.competition}</div>
          )}
          {upcoming && (
            <div className="text-[10px] text-slate-600 mt-0.5 font-mono">
              ⏳ {formatRelativeTime(event.startTime)}
            </div>
          )}

          {/* Linked Channels (1-click Play) */}
          {validLinked.length > 0 ? (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {validLinked.map(key => {
                const ch = channels[key];
                if (!ch) return null;
                const primary = ch.ids.find(id => id.isPrimary) || ch.ids[0];
                const probe = primary?.lastProbe;
                const ratingCls =
                  !probe ? 'text-slate-500' :
                  probe.rating === 'smooth' ? 'text-smooth-fg' :
                  probe.rating === 'unstable' ? 'text-unstable-fg' :
                  'text-dead-fg';

                const logoSrc = ch.bannerUrl || ch.logoUrl;
                return (
                  <button
                    key={key}
                    onClick={() => onPlayChannel(key)}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-800/80 hover:bg-slate-700 transition-colors text-[10px]"
                    title={`Play ${ch.canonicalName}`}
                  >
                    {logoSrc ? (
                      <img
                        src={logoSrc}
                        alt=""
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        className="w-4 h-4 object-contain rounded-sm shrink-0"
                        onError={e => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }}
                      />
                    ) : (
                      <span className="text-slate-400">📺</span>
                    )}
                    <span className="text-slate-300 max-w-[110px] truncate">{ch.canonicalName}</span>
                    {probe && probe.rating !== 'untested' && (
                      <span className={`font-mono font-semibold ${ratingCls}`}>{probe.score}</span>
                    )}
                    {(engineOnline || primary?.protocol === 'hls') && primary && (
                      <IconPlay className="w-2.5 h-2.5 text-blue-400" />
                    )}
                  </button>
                );
              })}
            </div>
          ) : event.broadcastHints && event.broadcastHints.length > 0 ? (
            <div className="mt-1 flex flex-wrap gap-1">
              {event.broadcastHints.slice(0, 3).map(hint => (
                <span key={hint} className="px-1.5 py-px rounded bg-slate-900 text-slate-500 border border-slate-800 text-[9px]">
                  📡 {hint}
                </span>
              ))}
            </div>
          ) : null}
        </div>

        {/* Remove */}
        <button onClick={onRemove} className="shrink-0 p-1 text-slate-700 hover:text-red-400 transition-colors" title="Remove">
          <IconTrash className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};

/* ── Add Event Modal ── */

const AddEventModal: React.FC<{
  channelKeys: string[];
  channels: Record<string, Channel>;
  onAdd: (ev: ScheduleEvent) => void;
  onClose: () => void;
}> = ({ channelKeys, channels, onAdd, onClose }) => {
  const [title, setTitle] = useState('');
  const [competition, setCompetition] = useState('');
  const [date, setDate] = useState(() => getTodayICTDateString());
  const [time, setTime] = useState('21:00');
  const [duration, setDuration] = useState('2');
  const [linked, setLinked] = useState<string[]>([]);
  const [chSearch, setChSearch] = useState('');

  const filteredKeys = channelKeys.filter(k => {
    const ch = channels[k];
    if (!ch) return false;
    if (!chSearch) return true;
    return ch.canonicalName.toLowerCase().includes(chSearch.toLowerCase());
  });

  const submit = () => {
    if (!title.trim() || !date || !time) return;
    const startObj = new Date(`${date}T${time}:00+07:00`);
    if (Number.isNaN(startObj.getTime())) return;
    const startTime = startObj.toISOString();
    const hours = parseFloat(duration) || 2;
    const endTime = new Date(startObj.getTime() + hours * 3600000).toISOString();

    onAdd({
      id: `ev-${Date.now()}`,
      title: title.trim(),
      competition: competition.trim(),
      startTime,
      endTime,
      linkedChannels: linked,
      source: 'manual',
      origin: 'manual',
    });
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content max-w-md" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-700">
          <h3 className="text-sm font-semibold">เพิ่มรายการ / Add Event</h3>
          <button onClick={onClose} className="p-1 hover:text-slate-200"><IconX className="w-4 h-4" /></button>
        </div>
        <div className="p-4 space-y-3 overflow-y-auto">
          <input className="input" placeholder="ชื่อรายการ / Title" value={title} onChange={e => setTitle(e.target.value)} />
          <input className="input" placeholder="ลีก / Competition" value={competition} onChange={e => setCompetition(e.target.value)} />
          <div className="flex gap-2">
            <input className="input" type="date" value={date} onChange={e => setDate(e.target.value)} />
            <input className="input w-28" type="time" value={time} onChange={e => setTime(e.target.value)} />
            <input className="input w-20" type="number" min="0.5" step="0.5" value={duration} onChange={e => setDuration(e.target.value)} placeholder="ชม." />
          </div>
          <div>
            <label className="text-xs text-slate-500 mb-1 block">เชื่อมโยงช่อง / Link Channels</label>
            <input className="input mb-1.5" placeholder="ค้นหาช่อง..." value={chSearch} onChange={e => setChSearch(e.target.value)} />
            <div className="max-h-32 overflow-y-auto space-y-0.5">
              {filteredKeys.slice(0, 20).map(key => (
                <label key={key} className="flex items-center gap-2 px-2 py-1 rounded hover:bg-canvas cursor-pointer text-xs">
                  <input
                    type="checkbox"
                    checked={linked.includes(key)}
                    onChange={e => {
                      if (e.target.checked) setLinked([...linked, key]);
                      else setLinked(linked.filter(k => k !== key));
                    }}
                    className="rounded"
                  />
                  <span className="text-slate-300">{channels[key]?.canonicalName}</span>
                </label>
              ))}
            </div>
          </div>
        </div>
        <div className="flex justify-end gap-2 px-4 py-3 border-t border-slate-700">
          <button onClick={onClose} className="btn-ghost">ยกเลิก</button>
          <button onClick={submit} disabled={!title.trim()} className="btn-primary">เพิ่ม</button>
        </div>
      </div>
    </div>
  );
};

/* ── Bulk Paste Matchlist Modal ── */

const PasteMatchlistModal: React.FC<{
  onImport: (events: ScheduleEvent[]) => void;
  onClose: () => void;
}> = ({ onImport, onClose }) => {
  const [text, setText] = useState('');

  const parsed = useMemo(() => parseMatchlistText(text), [text]);

  const doImport = () => {
    const events: ScheduleEvent[] = parsed.map((p, i) => ({
      ...p,
      id: `paste-${Date.now()}-${i}`,
      origin: 'manual',
    }));
    onImport(events);
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-700">
          <h3 className="text-sm font-semibold">วางรายการแข่งขัน / Paste Matchlist</h3>
          <button onClick={onClose} className="p-1 hover:text-slate-200"><IconX className="w-4 h-4" /></button>
        </div>
        <div className="p-4 space-y-3 flex-1 overflow-y-auto">
          <textarea
            className="input h-36 font-mono text-xs resize-none"
            placeholder={"21:00 Arsenal vs Chelsea - Premier League\n23:30 F1 Grand Prix — Abu Dhabi\n2024-12-01 02:00 Liverpool vs Man Utd - EPL"}
            value={text}
            onChange={e => setText(e.target.value)}
          />
          {parsed.length > 0 && (
            <div>
              <div className="text-xs text-slate-500 mb-1.5">Preview ({parsed.length} events)</div>
              <div className="bg-canvas rounded-md border border-slate-800 max-h-40 overflow-y-auto">
                {parsed.map((ev, i) => (
                  <div key={i} className="px-3 py-1.5 border-b border-slate-800/40 text-xs">
                    <span className="text-slate-200">{ev.title}</span>
                    {ev.competition && <span className="text-slate-500 ml-2">— {ev.competition}</span>}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
        <div className="flex justify-end gap-2 px-4 py-3 border-t border-slate-700">
          <button onClick={onClose} className="btn-ghost">ยกเลิก</button>
          <button onClick={doImport} disabled={parsed.length === 0} className="btn-primary">
            Import {parsed.length} events
          </button>
        </div>
      </div>
    </div>
  );
};

export default SchedulePanel;
