/* ── ICT (Asia/Bangkok, GMT+7) Schedule Time Formatting Helpers ── */

const TIME_ICT_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Bangkok',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const DATE_CA_ICT_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Bangkok',
});

const DATE_TH_ICT_FMT = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
});

/** Format HH:mm explicitly in ICT (Asia/Bangkok, GMT+7) */
export function formatTimeICT(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--';
  return TIME_ICT_FMT.format(d);
}

/** Format YYYY-MM-DD explicitly in ICT (Asia/Bangkok, GMT+7) for <input type="date"> */
export function formatDateInputICT(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return DATE_CA_ICT_FMT.format(d);
}

/** Format date group header in ICT (Asia/Bangkok, GMT+7) */
export function formatDateGroupICT(iso: string, nowMs: number): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'ไม่ระบุวัน';

  const targetDay = DATE_CA_ICT_FMT.format(d);
  const todayDay = DATE_CA_ICT_FMT.format(new Date(nowMs));
  const tomorrowDay = DATE_CA_ICT_FMT.format(new Date(nowMs + 86400000));
  const yesterdayDay = DATE_CA_ICT_FMT.format(new Date(nowMs - 86400000));

  if (targetDay === todayDay) return 'วันนี้ (ICT +7)';
  if (targetDay === tomorrowDay) return 'พรุ่งนี้ (ICT +7)';
  if (targetDay === yesterdayDay) return 'เมื่อวาน (ICT +7)';

  return DATE_TH_ICT_FMT.format(d);
}
