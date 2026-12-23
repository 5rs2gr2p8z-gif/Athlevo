/* Calendar-day helpers for the Business workspace (pure). Days are "YYYY-MM-DD" in Manila time. */
const DAY = 86400000;
const ms = d => Date.parse(d + "T00:00:00Z");
const key = t => new Date(t).toISOString().slice(0, 10);

export function isDay(v) {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(ms(v)) && key(ms(v)) === v;
}
/** The Manila calendar day of a timestamp (UTC+8, no daylight saving); a plain day stays as it is. */
export function manilaDay(v) {
  if (v == null) return null;
  const s = String(v);
  if (isDay(s)) return s;
  const t = Date.parse(s);
  return Number.isFinite(t) ? key(t + 8 * 3600000) : null;
}
export const addDays = (d, n) => key(ms(d) + n * DAY);
/** Whole days from a to b (negative when b is earlier). */
export const daysBetween = (a, b) => Math.round((ms(b) - ms(a)) / DAY);
export const monthStart = d => d.slice(0, 7) + "-01";
export function monthEnd(d) { const [y, m] = d.split("-").map(Number); return key(Date.UTC(y, m, 0)); }
/** The same day n months later, or that month's last day when it has no such day. */
export function addMonths(d, n) {
  const [y, m, day] = d.split("-").map(Number);
  const last = new Date(Date.UTC(y, m + n, 0)).getUTCDate();
  return key(Date.UTC(y, m - 1 + n, Math.min(day, last)));
}
/** Every month touched by [from, to], as its first and last day. */
export function monthsBetween(from, to) {
  const out = [];
  for (let m = monthStart(from); m <= to && out.length < 120; m = addMonths(m, 1)) out.push({ month: m.slice(0, 7), start: m, end: monthEnd(m) });
  return out;
}
