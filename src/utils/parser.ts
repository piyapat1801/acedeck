/* ── Client-Side Parsers: Raw Paste, XMLTV, Matchlist ── */

import type { ScheduleEvent } from '../types';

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

    // Find label: check the same line before the ID
    const lineStart = text.lastIndexOf('\n', match.index) + 1;
    const before = text.substring(lineStart, match.index).trim();

    // Also check the line after the ID for context
    const lineEnd = text.indexOf('\n', match.index);
    const after = lineEnd > -1
      ? text.substring(match.index + 40, lineEnd).trim()
      : text.substring(match.index + 40, match.index + 100).trim();

    // Clean up label — remove separators, acestream:// prefix, etc.
    let label = before || after || '';
    label = label
      .replace(/acestream:\/\//gi, '')
      .replace(/^[\s\-:=|]+|[\s\-:=|]+$/g, '')
      .trim();

    results.push({ cid, label: label || cid.substring(0, 12) + '…' });
  }

  return results;
}

/** Parse bulk matchlist text into schedule events.
 *  Supports formats:
 *    "21:00 Arsenal vs Chelsea - Premier League"
 *    "9:00 PM  F1 Grand Prix — Sky Sports F1"
 *    "2024-12-01 21:00 Match Title"
 */
export function parseMatchlistText(text: string): Omit<ScheduleEvent, 'id'>[] {
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  const events: Omit<ScheduleEvent, 'id'>[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue;

    // Try: "YYYY-MM-DD HH:MM Title - Competition"
    let m = trimmed.match(/^(\d{4}-\d{2}-\d{2})\s+(\d{1,2}:\d{2})\s+(.+)/);
    if (m) {
      const { title, competition } = splitTitleCompetition(m[3]);
      events.push({
        title,
        competition,
        startTime: new Date(`${m[1]}T${padTime(m[2])}:00`).toISOString(),
        endTime: null,
        linkedChannels: [],
        source: 'paste',
      });
      continue;
    }

    // Try: "HH:MM Title - Competition"
    m = trimmed.match(/^(\d{1,2}:\d{2})\s*(?:PM|AM)?\s+(.+)/i);
    if (m) {
      const { title, competition } = splitTitleCompetition(m[2]);
      const today = new Date();
      const [h, min] = padTime(m[1]).split(':').map(Number);
      today.setHours(h, min, 0, 0);
      events.push({
        title,
        competition,
        startTime: today.toISOString(),
        endTime: null,
        linkedChannels: [],
        source: 'paste',
      });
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
  // Split on " - " or " — " or " | "
  const parts = text.split(/\s+[-—|]\s+/);
  if (parts.length >= 2) {
    return { title: parts[0].trim(), competition: parts.slice(1).join(' ').trim() };
  }
  return { title: text.trim(), competition: '' };
}

function padTime(t: string): string {
  const [h, m] = t.split(':');
  return `${h.padStart(2, '0')}:${m.padStart(2, '0')}`;
}

/** Format relative time for schedule display */
export function formatRelativeTime(isoStr: string): string {
  const now = Date.now();
  const target = new Date(isoStr).getTime();
  const diff = target - now;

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

/** Check if an event is currently ON AIR */
export function isOnAir(event: ScheduleEvent): boolean {
  const now = Date.now();
  const start = new Date(event.startTime).getTime();
  const end = event.endTime ? new Date(event.endTime).getTime() : start + 2 * 60 * 60 * 1000;
  return start <= now && now < end;
}

/** Format time as HH:MM in local timezone */
export function formatTime(isoStr: string): string {
  return new Date(isoStr).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', hour12: false });
}

/** Format date header */
export function formatDateGroup(isoStr: string): string {
  const d = new Date(isoStr);
  const today = new Date();
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);

  if (d.toDateString() === today.toDateString()) return 'วันนี้';
  if (d.toDateString() === tomorrow.toDateString()) return 'พรุ่งนี้';
  return d.toLocaleDateString('th-TH', { weekday: 'short', day: 'numeric', month: 'short' });
}
