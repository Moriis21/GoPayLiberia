// Dates and times as people read them, in one time zone for the whole app: APP_TIMEZONE (default Africa/Monrovia),
// never the clock of the computer the app happens to run on. Display only: stored values are not changed.
const DEFAULT_TZ = 'Africa/Monrovia';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function tz() {
  const want = String(process.env.APP_TIMEZONE || '').trim() || DEFAULT_TZ;
  try { new Intl.DateTimeFormat('en-GB', { timeZone: want }); return want; } catch { return DEFAULT_TZ; }
}
const parts = (d, opts) => Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz(), hourCycle: 'h23', ...opts })
  .formatToParts(d).map(p => [p.type, p.value]));

// "2026-12-14". A calendar date (a DATE column, "YYYY-MM-DD") is already a day and is kept as it is;
// a moment in time is turned into the day it was in APP_TIMEZONE.
function calendarDay(v) {
  if (v == null || v === '') return '';
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const d = v instanceof Date ? v : new Date(v);
  if (Number.isNaN(d.getTime())) return '';
  const p = parts(d, { year: 'numeric', month: '2-digit', day: '2-digit' });
  return `${p.year}-${p.month}-${p.day}`;
}
// "14 Dec 2026"
function dayLabel(v) {
  const c = calendarDay(v);
  if (!c) return '';
  const [y, m, d] = c.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}
// "14 Dec 2026, 09:30"
function dateTime(v) {
  const d = v instanceof Date ? v : new Date(v);
  if (v == null || v === '' || Number.isNaN(d.getTime())) return '';
  const p = parts(d, { hour: '2-digit', minute: '2-digit' });
  return `${dayLabel(d)}, ${p.hour}:${p.minute}`;
}

module.exports = { tz, calendarDay, dayLabel, dateTime, DEFAULT_TZ };
