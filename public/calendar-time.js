// Dates and times for the Calendar, shown in any time zone.
export const DEFAULT_ZONE = 'Asia/Riyadh';
const dates = new Map();
const times = new Map();

export function dayInZone(instant, zone = DEFAULT_ZONE) {
  if (!dates.has(zone)) dates.set(zone, new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }));
  const parts = Object.fromEntries(dates.get(zone).formatToParts(new Date(instant)).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function timeInZone(instant, zone = DEFAULT_ZONE) {
  if (!times.has(zone)) times.set(zone, new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit', hour12: true }));
  return times.get(zone).format(new Date(instant));
}

export const isDay = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

export function shiftDay(day, amount) {
  // Noon keeps the date the same when days are added.
  const date = new Date(day + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

export function shiftPeriod(day, view, amount) {
  if (view === '3day') return shiftDay(day, amount * 3);
  if (view === 'week') return shiftDay(day, amount * 7);
  const date = new Date(day.slice(0, 7) + '-01T12:00:00Z');
  date.setUTCMonth(date.getUTCMonth() + (view === 'year' ? 12 : 1) * amount);
  return date.toISOString().slice(0, 10);
}

/** The days in a calendar view. Weeks start on Monday, a month shows 6 weeks, and a year gives the first day of each month. */
export function periodDays(day, view) {
  if (view === '3day') return Array.from({ length: 3 }, (_, i) => shiftDay(day, i));
  if (view === 'year') return Array.from({ length: 12 }, (_, i) => `${day.slice(0, 4)}-${String(i + 1).padStart(2, '0')}-01`);
  const first = view === 'month' ? `${day.slice(0, 7)}-01` : day;
  const weekday = new Date(first + 'T12:00:00Z').getUTCDay();
  const start = shiftDay(first, -((weekday + 6) % 7));
  const length = view === 'month' ? 42 : 7;
  return Array.from({ length }, (_, i) => shiftDay(start, i));
}

export function cityName(zone) {
  return zone.split('/').at(-1).replaceAll('_', ' ');
}

export function validZone(value) {
  if (typeof value !== 'string') return false;
  try { new Intl.DateTimeFormat('en', { timeZone: value }); return true; }
  catch { return false; }
}
