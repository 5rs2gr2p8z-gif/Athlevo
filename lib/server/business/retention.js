/*
 * Athlevo Business workspace — do clients stay, and what are they worth (pure, no I/O).
 *
 * Works on stretches of paid time per client: recorded coaching dates, and where a payment has none, the
 * length its amount usually bought (estimates.js). Anything that rests on such a payment is an estimate.
 */
import { LATE_DAYS, PLAN_MONTH_DAYS } from "./estimates.js";
import { addDays, addMonths, daysBetween, monthEnd, monthStart } from "./dates.js";

export const HORIZONS = Object.freeze([90, 180, 365]);
const MIN_CLIENTS = 20, MIN_GROUP = 10, MONTHS_SHOWN = 6;

const lengthOf = s => s.months >= 3 ? "3 months or more" : "1 month";
export const bandOf = cents => { const p = cents / 100; return p <= 2600 ? "Up to ₱2,600 a month" : p <= 4200 ? "₱2,601 to ₱4,200 a month" : "Above ₱4,200 a month"; };

const ORDER = ["1 month", "Up to", "3 months", "\u20b12,601", "Above"], rank = l => ORDER.findIndex(o => String(l).startsWith(o));
export const inOrder = (a, b) => rank(a) - rank(b) || String(a).localeCompare(String(b));

/** @param stretches Map client_key → [{ start, end, cents, months, estimated }] oldest first */
export function buildRetention({ stretches, paid, from, today }) {
  const ended = [];
  for (const [key, list] of stretches) list.forEach((s, i) => {
    const next = list[i + 1];
    // Old enough for a late payment to have arrived, unless they already renewed.
    if (!from || s.start < from || s.end >= today || (addDays(s.end, LATE_DAYS) > today && !next)) return;
    ended.push({ key, month: s.end.slice(0, 7), renewed: Boolean(next && daysBetween(s.end, next.start) <= LATE_DAYS), estimated: s.estimated, length: lengthOf(s), band: bandOf(s.cents / (s.months || 1)) });
  });
  const rate = list => ({ ended: list.length, renewed: list.filter(x => x.renewed).length, estimated: list.filter(x => x.estimated).length });
  const last = monthStart(addDays(today, -LATE_DAYS));
  const months = Array.from({ length: MONTHS_SHOWN }, (_, i) => addMonths(last, i - MONTHS_SHOWN)).map(m => ({ month: m.slice(0, 7), ...rate(ended.filter(x => x.month === m.slice(0, 7))) }));
  const recent = ended.filter(x => x.month >= months[0].month && x.month <= months.at(-1).month);
  const split = field => [...new Set(recent.map(x => x[field]))].sort(inOrder).map(label => ({ label, ...rate(recent.filter(x => x[field] === label)) }));

  // Clients by the month they first paid: how many were still with us so many plan months later.
  const first = new Map();
  for (const e of paid) if (stretches.has(e.client_key) && !first.has(e.client_key)) first.set(e.client_key, e.occurred_on);
  const starters = [...first].filter(([, d]) => from && d >= from);
  const cohorts = [...new Set(starters.map(([, d]) => d.slice(0, 7)))].sort().map(month => {
    const list = starters.filter(([, d]) => d.slice(0, 7) === month), close = monthEnd(month + "-01");
    return { month, clients: list.length, stayed: Array.from({ length: MONTHS_SHOWN }, (_, i) => {
      const after = PLAN_MONTH_DAYS * (i + 1);
      // Shown only once every client of the month has had that long.
      if (addDays(close, after + LATE_DAYS) > today) return null;
      return list.filter(([key, d]) => stretches.get(key).some(s => s.end >= addDays(d, after) && s.start <= addDays(d, after + LATE_DAYS))).length;
    }) };
  });

  const worth = (days, keep = () => true, least = MIN_CLIENTS) => {
    const group = new Map(starters.filter(([key, d]) => daysBetween(d, today) >= days && keep(key)));
    if (group.size < least) return { days, clients: group.size, value: null, needs: least };
    const cash = paid.filter(e => group.has(e.client_key) && daysBetween(group.get(e.client_key), e.occurred_on) < days).reduce((n, e) => n + e.amount_cents, 0);
    return { days, clients: group.size, value: Math.round(cash / group.size) };
  };
  const firstBand = key => { const s = stretches.get(key)[0]; return s && bandOf(s.cents / (s.months || 1)); };
  return {
    renewal: rate(recent), months, by_length: split("length"), by_price: split("band"), cohorts,
    value: HORIZONS.map(d => worth(d)),
    value_by_price: [...new Set(starters.map(([k]) => firstBand(k)))].filter(Boolean).sort(inOrder).map(label => ({ label, ...worth(180, k => firstBand(k) === label, MIN_GROUP) }))
  };
}
