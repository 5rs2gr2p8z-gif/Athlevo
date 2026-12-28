/*
 * Athlevo Business workspace — does a client buy again: first plan to second, second to third (pure, no I/O).
 *
 * A plan is one purchase: periods that one payment covered together count once. Only plans that ended at
 * least three weeks before the day asked about are judged, renewed or not. Counting early renewals while
 * the rest are still running would make the rate look better than it is.
 */
import { LATE_DAYS } from "./estimates.js";
import { addDays, addMonths, daysBetween, monthStart } from "./dates.js";
import { bandOf, inOrder } from "./retention.js";

/** Fewer judged plans than this and no rate is worked out: one client would move it too far. */
export const MIN_JUDGED = 10;
/** The baseline looks at plans that ended in this many days, so one odd month does not set it. */
export const WINDOW_DAYS = 90;

/** Joins the periods that one payment bought: three months paid at once is one purchase, also after a pause. */
export function purchases(stretches, received) {
  const paidBy = id => (received.get(id) || { events: [] }).events.map(e => e.id);
  const out = new Map();
  for (const [key, list] of stretches) {
    const plans = [];
    for (const s of list) {
      const last = plans.at(-1), by = s.id ? paidBy(s.id) : [];
      if (last && by.length && by.some(id => last.paid_by.includes(id))) { last.end = s.end; last.cents += s.cents; last.months += s.months; last.estimated = last.estimated || s.estimated; }
      else plans.push({ ...s, paid_by: by });
    }
    out.set(key, plans);
  }
  return out;
}

const tally = list => {
  const done = list.filter(x => x.judged);
  return { ended: done.length, on_time: done.filter(x => x.on_time).length, ever: done.filter(x => x.ever).length, open: list.length - done.length, estimated: done.filter(x => x.estimated).length, enough: done.length >= MIN_JUDGED };
};

/**
 * @param plans  Map client_key → purchases, oldest first
 * @param from   first day clients can be told apart from those who joined before the records began
 * @param asOf   the day the question is asked: nothing after it counts
 */
export function buildJourney({ plans, coachOf = () => null, from, asOf }) {
  const steps = [];
  for (const [key, all] of plans) {
    const list = all.filter(p => p.start <= asOf);
    if (!from || !list.length || list[0].start < from) continue;
    list.slice(0, 2).forEach((p, i) => {
      const next = list[i + 1];
      steps.push({ key, step: i + 1, ended: p.end, cohort: list[0].start.slice(0, 7), band: bandOf(list[0].cents / (list[0].months || 1)), coach: coachOf(key), estimated: p.estimated,
        judged: addDays(p.end, LATE_DAYS) <= asOf, on_time: Boolean(next && daysBetween(p.end, next.start) <= LATE_DAYS), ever: Boolean(next) });
    });
  }
  const pair = list => ({ second: tally(list.filter(x => x.step === 1)), third: tally(list.filter(x => x.step === 2)) });
  const by = field => [...new Set(steps.map(x => x[field]))].sort((a, b) => (a == null) - (b == null) || inOrder(a, b)).map(label => ({ label, ...pair(steps.filter(x => x[field] === label)) }));
  const to = addDays(asOf, -LATE_DAYS), since = addDays(to, 1 - WINDOW_DAYS);
  return { as_of: asOf, ...pair(steps), recent: { from: since, to, ...pair(steps.filter(x => x.ended >= since && x.ended <= to)) }, cohorts: by("cohort"), by_price: by("band"), by_coach: by("coach") };
}

/** The last day of the month a baseline is set on, or today while that month still runs. */
export function baselineDay(month, today) {
  const end = addDays(addMonths(monthStart(month + "-01"), 1), -1);
  return { as_of: end < today ? end : today, final: end < today };
}
