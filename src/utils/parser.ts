/* ── Client-Side Parsers: Raw Paste, Matchlist & Schedule Time Helpers ── */

import type { ScheduleEvent } from '../types';

const TODAY_ICT_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Bangkok',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function cleanRawLabel(segment: string): string {
  return segment
    .replace(/acestream:\/\//gi, '')
    .replace(/^[\s\-:=|]+|[\s\-:=|]+$/g, '')
    .trim();
}

/** Parse raw pasted text — extract every 40-char hex ID with its nearby label */
export function parseRawText(text: string): { cid: string; label: string }[] {
  const HEX40 = /\b[a-fA-F0-9]{40}\b/g;
  const results: { cid: string; label: string }[] = [];
  const seen = new Set<string>();
  let match: RegExpExecArray | null;

  while ((match = HEX40.exec(text)) !== null) {
    const cid = match[0].toLowerCase();
    if (seen.has(cid)) continue;
    seen.add(cid);

    const lineStart = text.lastIndexOf('\n', match.index) + 1;
    const before = text.substring(lineStart, match.index).trim();

    const lineEnd = text.indexOf('\n', match.index);
    const after = lineEnd > -1
      ? text.substring(match.index + 40, lineEnd).trim()
      : text.substring(match.index + 40, match.index + 100).trim();

    const cleanBefore = cleanRawLabel(before);
    const cleanAfter = cleanRawLabel(after);
    const label = cleanBefore || cleanAfter || '';

    results.push({ cid, label: label || cid.substring(0, 12) + '…' });
  }

  return results;
}

function parseClock24(timeStr: string, meridiem?: string): [number, number] | null {
  const [rawH, rawM] = timeStr.split(':').map(Number);
  if (!Number.isInteger(rawH) || !Number.isInteger(rawM) || rawM < 0 || rawM > 59) return null;

  let h = rawH;
  if (meridiem) {
    if (h < 1 || h > 12) return null;
    const upper = meridiem.toUpperCase();
    if (upper === 'PM' && h < 12) h += 12;
    else if (upper === 'AM' && h === 12) h = 0;
  } else if (h < 0 || h > 23) {
    return null;
  }
  return [h, rawM];
}

function parseStrictICTDateTime(dateStr: string, hour: number, minute: number): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;

  // Reject impossible calendar dates (e.g. 2026-02-31) that JS Date would roll over
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== mo - 1 ||
    check.getUTCDate() !== d
  ) {
    return null;
  }

  const hh = String(hour).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  const dt = new Date(`${dateStr}T${hh}:${mm}:00+07:00`);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

/** Parse bulk matchlist text into schedule events.
 *  Supports formats:
 *    "21:00 Arsenal vs Chelsea - Premier League"
 *    "9:00 PM  F1 Grand Prix — Sky Sports F1"
 *    "2026-12-01 21:00 Match Title"
 */
export function parseMatchlistText(text: string): Omit<ScheduleEvent, 'id'>[] {
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  const events: Omit<ScheduleEvent, 'id'>[] = [];
  const todayICT = getTodayICTDateString();

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue;

    // Try: "YYYY-MM-DD HH:MM [AM|PM] Title - Competition"
    let m = trimmed.match(/^(\d{4}-\d{2}-\d{2})\s+(\d{1,2}:\d{2})(?:\s*(AM|PM))?\s+(.+)/i);
    if (m) {
      const clock = parseClock24(m[2], m[3]);
      if (clock) {
        const d = parseStrictICTDateTime(m[1], clock[0], clock[1]);
        if (d) {
          const { title, competition } = splitTitleCompetition(m[4]);
          events.push({
            title,
            competition,
            startTime: d.toISOString(),
            endTime: null,
            linkedChannels: [],
            source: 'paste',
          });
          continue;
        }
      }
      // Invalid date/time — skip without throwing
      continue;
    }

    // Try: "HH:MM [AM|PM] Title - Competition"
    m = trimmed.match(/^(\d{1,2}:\d{2})(?:\s*(AM|PM))?\s+(.+)/i);
    if (m) {
      const clock = parseClock24(m[1], m[2]);
      if (clock) {
        const d = parseStrictICTDateTime(todayICT, clock[0], clock[1]);
        if (d) {
          const { title, competition } = splitTitleCompetition(m[3]);
          events.push({
            title,
            competition,
            startTime: d.toISOString(),
            endTime: null,
            linkedChannels: [],
            source: 'paste',
          });
        }
      }
      continue;
    }

    // Fallback: treat entire line as title
    if (trimmed.length > 3) {
      const { title, competition } = splitTitleCompetition(trimmed);
      events.push({
        title,
        competition,
        startTime: new Date().toISOString(),
        endTime: null,
        linkedChannels: [],
        source: 'paste',
      });
    }
  }

  return events;
}

function splitTitleCompetition(text: string): { title: string; competition: string } {
  const parts = text.split(/\s+[-—|]\s+/);
  if (parts.length >= 2) {
    return { title: parts[0].trim(), competition: parts.slice(1).join(' ').trim() };
  }
  return { title: text.trim(), competition: '' };
}

/** Format relative time for schedule display */
export function formatRelativeTime(isoStr: string, nowMs = Date.now()): string {
  const target = new Date(isoStr).getTime();
  if (Number.isNaN(target)) return '';
  const diff = target - nowMs;

  if (diff < 0) {
    const mins = Math.floor(-diff / 60000);
    if (mins < 60) return `${mins} นาทีที่แล้ว`;
    const hours = Math.floor(mins / 60);
    return `${hours} ชม.ที่แล้ว`;
  }

  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'ตอนนี้';
  if (mins < 60) return `อีก ${mins} นาที`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) {
    return remMins > 0 ? `อีก ${hours} ชม. ${remMins} นาที` : `อีก ${hours} ชม.`;
  }
  const days = Math.floor(hours / 24);
  return `อีก ${days} วัน`;
}

const LIVE_OVERTIME_GRACE_MS = 45 * 60 * 1000;
const DEFAULT_EVENT_DURATION_MS = 2.5 * 60 * 60 * 1000;
const UPCOMING_STALE_GRACE_MS = 5 * 60 * 1000;

/** Check if an event's time window overlaps `nowMs` */
export function isOnAir(event: ScheduleEvent, nowMs = Date.now()): boolean {
  const start = new Date(event.startTime).getTime();
  if (Number.isNaN(start)) return false;
  const end = event.endTime ? new Date(event.endTime).getTime() : start + DEFAULT_EVENT_DURATION_MS;
  if (Number.isNaN(end)) return false;
  return start <= nowMs && nowMs < end;
}

/** Canonical live check — respects explicit 'finished', expires stale 'live' past endTime + grace,
 *  and promotes stale 'upcoming' once past kickoff + 5m before endTime. */
export function isEventLive(event: ScheduleEvent, nowMs = Date.now()): boolean {
  if (event.status === 'finished') return false;

  const start = new Date(event.startTime).getTime();
  const end = event.endTime
    ? new Date(event.endTime).getTime()
    : Number.isNaN(start)
      ? NaN
      : start + DEFAULT_EVENT_DURATION_MS;

  if (event.status === 'live') {
    if (!Number.isNaN(end) && nowMs > end + LIVE_OVERTIME_GRACE_MS) {
      return false;
    }
    return true;
  }

  if (event.status === 'upcoming') {
    if (!Number.isNaN(start) && !Number.isNaN(end)) {
      return nowMs >= start + UPCOMING_STALE_GRACE_MS && nowMs < end;
    }
    return false;
  }

  return isOnAir(event, nowMs);
}

/** Detect finished events including stale snapshots well past their broadcast window */
export function isEventFinished(event: ScheduleEvent, nowMs = Date.now()): boolean {
  if (event.status === 'finished') return true;
  const start = new Date(event.startTime).getTime();
  if (Number.isNaN(start)) return false;
  const end = event.endTime ? new Date(event.endTime).getTime() : start + DEFAULT_EVENT_DURATION_MS;
  if (Number.isNaN(end)) return false;
  return nowMs > end + LIVE_OVERTIME_GRACE_MS;
}

/** Current calendar date (YYYY-MM-DD) in ICT (Asia/Bangkok, UTC+7) */
export function getTodayICTDateString(now = new Date()): string {
  return TODAY_ICT_FMT.format(now);
}
