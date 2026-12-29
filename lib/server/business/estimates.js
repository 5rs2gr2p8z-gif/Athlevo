/*
 * Athlevo Business workspace — estimates from payments whose coaching dates were never recorded (pure, no I/O).
 *
 * Nothing here is written anywhere and no recorded figure changes. A payment without dates is given the
 * plan length its amount usually bought, only so that MRR, churn and client value can be estimated.
 * Recorded dates always win, and every figure made here says it is an estimate.
 */
import { groupBy, LATE_DAYS, mrrOn, paidPeriodOn } from "./metrics.js";
import { addDays, addMonths, daysBetween, monthEnd, monthStart } from "./dates.js";

export const PLAN_MONTH_DAYS = 28;
export { LATE_DAYS };
/** A second payment this soon after the first is the rest of the same price. */
const PART_DAYS = 14;
export const VALUE_DAYS = 180;
const MIN_OPEN = 10, MIN_VALUE_COHORT = 20, CHURN_MONTHS = 3;

/**
 * How many plan months an amount usually bought. Dean confirmed on 2026-12-24 that payments of 5,000, 6,000
 * and 8,000 were for one month and 10,000 for three. `sure` is false where nothing settles it.
 */
export function planMonths(cents) {
  const p = cents / 100;
  if (p <= 2600 || (p >= 3400 && p <= 4100) || (p >= 4900 && p <= 8000)) return { months: 1, sure: true };
  if ((p >= 2900 && p <= 3100) || (p >= 4400 && p <= 4600) || p === 10000) return { months: 3, sure: true };
  return { months: 3, sure: false };
}

/** Estimated periods for one client's payments, oldest first. The next payment ends a period that would run past it. */
export function estimateClient(payments) {
  const bought = [];
  for (const e of [...payments].sort((a, b) => a.occurred_on.localeCompare(b.occurred_on))) {
    const last = bought.at(-1);
    if (last && daysBetween(last.start, e.occurred_on) <= PART_DAYS) last.cents += e.amount_cents;
    else bought.push({ start: e.occurred_on, cents: e.amount_cents });
  }
  return bought.map((b, i) => {
    const next = bought[i + 1], plan = planMonths(b.cents);
    let months = plan.months, end = addDays(b.start, PLAN_MONTH_DAYS * months - 1);
    if (next && next.start <= end) { end = addDays(next.start, -1); months = Math.max(1, Math.min(months, Math.round(daysBetween(b.start, next.start) / PLAN_MONTH_DAYS))); }
    else if (next && daysBetween(end, next.start) <= LATE_DAYS) end = addDays(next.start, -1);
    return { start: b.start, end, months, cents: b.cents, monthly: Math.round(b.cents / months), sure: plan.sure };
  });
}

/**
 * @param loose payments that belong to no recorded period
 * @param paid  every coaching payment, oldest first
 * @param from  the first day clients can be told apart from those who joined before the records began
 */
export function buildEstimates({ byClient, loose, paid, from, today, isAnonymous }) {
  const guessed = new Map();
  for (const [key, rows] of groupBy(loose, "client_key")) {
    if (isAnonymous(key)) rows.forEach(e => guessed.set(e.id, estimateClient([e])));
    else guessed.set(key, estimateClient(rows));
  }
  const guessedOn = day => [...guessed].flatMap(([key, list]) => {
    const p = list.find(x => x.start <= day && x.end >= day);
    return p && !paidPeriodOn(byClient.get(key) || [], day, today) ? [[key, p]] : [];
  });
  const known = day => Boolean(from) && day >= from;

  const mrr = day => {
    if (!known(day)) return null;
    const recorded = mrrOn(byClient, day, today), extra = guessedOn(day);
    return { value: recorded.cents + extra.reduce((n, [, p]) => n + p.monthly, 0), paying: recorded.paying + extra.length, estimated_clients: extra.length, unsure: extra.filter(([, p]) => !p.sure).length };
  };
  const activeOn = day => {
    const set = new Set(guessedOn(day).map(([key]) => key));
    for (const [key, list] of byClient) if (paidPeriodOn(list, day, today)) set.add(key);
    return new Set([...set].filter(key => byClient.has(key) || (guessed.has(key) && paid.some(e => e.client_key === key))));
  };

  /** Clients who left ÷ clients at the start, over the last few months old enough for a late payment to have arrived. */
  const churn = upTo => {
    let end = monthEnd(upTo), left = 0, open = 0;
    while (end > upTo || addDays(end, LATE_DAYS) > today) end = addDays(monthStart(end), -1);
    const months = [];
    for (let i = 0; i < CHURN_MONTHS; i++) {
      const last = monthEnd(addMonths(monthStart(end), -i)), before = addDays(monthStart(last), -1);
      if (!known(before)) break;
      const at = activeOn(before), after = activeOn(last);
      open += at.size; left += [...at].filter(key => !after.has(key)).length;
      months.unshift(last.slice(0, 7));
    }
    return open >= MIN_OPEN ? { value: left / open, left, open, months } : null;
  };

  /** Cash a new client paid in their first 180 days, for clients who have had that long. Never projected further. */
  const clientValue = () => {
    const first = new Map(), named = paid.filter(e => !isAnonymous(e.client_key));
    for (const e of named) if (!first.has(e.client_key)) first.set(e.client_key, e.occurred_on);
    const group = new Map([...first].filter(([, d]) => known(d) && daysBetween(d, today) >= VALUE_DAYS));
    if (group.size < MIN_VALUE_COHORT) return { value: null, clients: group.size };
    const cash = named.filter(e => group.has(e.client_key) && daysBetween(group.get(e.client_key), e.occurred_on) < VALUE_DAYS).reduce((n, e) => n + e.amount_cents, 0);
    const rows = [...group].map(([key, first]) => { const own = named.filter(e => e.client_key === key && daysBetween(first, e.occurred_on) < VALUE_DAYS); return { client_key: key, name: own[0].client_name, first, payments: own.length, cents: own.reduce((n, e) => n + e.amount_cents, 0) }; });
    return { value: Math.round(cash / group.size), clients: group.size, rows };
  };
  /** Every stretch of paid time per named client: recorded dates first, estimated ones where nothing is recorded. */
  const stretches = () => {
    const out = new Map();
    for (const key of new Set([...byClient.keys(), ...guessed.keys()])) {
      if (isAnonymous(key) || !(byClient.has(key) || paid.some(e => e.client_key === key))) continue;
      const real = (byClient.get(key) || []).filter(p => !p.is_trial && p.price_cents !== 0)
        .map(p => ({ id: p.id, start: p.period_start, end: p.period_end, cents: p.price_cents || 0, months: Math.max(1, Math.round((daysBetween(p.period_start, p.period_end) + 1) / PLAN_MONTH_DAYS)), estimated: /^Assumed\b/.test(p.note || "") }));
      const extra = (guessed.get(key) || []).filter(g => !real.some(p => p.start <= g.end && p.end >= g.start)).map(g => ({ start: g.start, end: g.end, cents: g.cents, months: g.months, estimated: true }));
      const list = [...real, ...extra].sort((a, b) => a.start.localeCompare(b.start));
      if (list.length) out.set(key, list);
    }
    return out;
  };
  return { mrr, churn, clientValue, stretches };
}
