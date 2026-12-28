/*
 * Athlevo Business workspace — where every athlete stands today, and what is paid but not started (pure, no I/O).
 *
 * Always about today, whichever dates the page shows. A person is in one group only: on a paid plan, paid and
 * waiting for their first day, on a free trial, or registered without a plan. Money received for coaching that
 * has not started is cash already. It is shown here so nobody looks for it, and never added to MRR.
 */
import { monthlyRecurringCents } from "../coachStudio/config.js";
import { allocate, groupBy, paidPeriodOn } from "./metrics.js";
import { normName } from "./importer.js";
import { addDays, manilaDay } from "./dates.js";

const isPaid = p => !p.is_trial && p.price_cents !== 0;
const STARTED = ["pending_checkout"];

export function buildStatus({ periods, events, subscriptions = [], athletes = [], skip = new Set(), today }) {
  const byClient = groupBy(periods, "client_key"), { received } = allocate(events, byClient);
  const active = new Map(), waiting = [], unpaid = [];
  for (const [key, list] of byClient) {
    const now = paidPeriodOn(list, today, today);
    if (now) { active.set(key, now); continue; }
    const next = list.filter(p => isPaid(p) && p.period_start > today && p.status === "active").sort((a, b) => a.period_start.localeCompare(b.period_start))[0];
    if (!next) continue;
    const got = received.get(next.id), row = { client_key: key, name: next.client_name, starts: next.period_start, price_cents: next.price_cents, received_cents: got ? got.net : 0, monthly_cents: next.price_cents == null ? null : monthlyRecurringCents(next),
      paid_on: got ? got.events.map(e => e.occurred_on).sort().at(-1) : null };
    (got && got.net > 0 ? waiting : unpaid).push(row);
  }
  const byStart = (a, b) => a.starts.localeCompare(b.starts) || String(a.name).localeCompare(String(b.name));
  waiting.sort(byStart); unpaid.sort(byStart);

  const trials = new Set(periods.filter(p => p.is_trial && p.status === "active" && p.period_start <= today && p.period_end >= today).map(p => p.client_key));
  for (const s of subscriptions) if (s.status === "trialing" || (s.status === "canceling" && !s.first_paid_at && manilaDay(s.trial_ends_at) >= today)) trials.add("a:" + s.athlete_id);

  // Coaching that is paid for and starts later, also for athletes who are on a plan now.
  let ahead = 0, aheadCount = 0;
  const aheadClients = new Set();
  for (const { period, net } of received.values()) if (period.period_start > today && period.status === "active" && net > 0) { ahead += net; aheadCount++; aheadClients.add(period.client_key); }

  const placed = new Set([...active.keys(), ...waiting.map(w => w.client_key), ...unpaid.map(w => w.client_key), ...trials]);
  // A payer recorded by name only, with the name of an account: probably the same person, so not called free.
  const named = new Set([...placed].filter(k => !k.startsWith("a:")).map(k => normName((byClient.get(k) || [{}])[0].client_name)).filter(Boolean));
  const open = new Set(subscriptions.filter(s => STARTED.includes(s.status)).map(s => "a:" + s.athlete_id));
  const free = [], unlinked = [];
  for (const a of athletes) {
    const key = "a:" + a.id;
    if (placed.has(key) || skip.has(key)) continue;
    if (named.has(normName(a.name))) { unlinked.push({ name: a.name }); continue; }
    free.push({ name: a.name, joined: a.joined, checkout: open.has(key), paid_before: (byClient.get(key) || []).some(isPaid) || events.some(e => e.client_key === key && e.kind === "payment") });
  }
  free.sort((a, b) => String(b.joined).localeCompare(String(a.joined)));

  const ending = [...active].filter(([key, p]) => p.period_end === today && !byClient.get(key).some(o => isPaid(o) && o.period_start > p.period_start && o.period_end > p.period_end)).map(([, p]) => p.client_name);
  const tomorrow = addDays(today, 1);
  return {
    today, active: active.size,
    waiting: { count: waiting.length, received_cents: waiting.reduce((n, w) => n + w.received_cents, 0), monthly_cents: waiting.reduce((n, w) => n + (w.monthly_cents || 0), 0), tomorrow: waiting.filter(w => w.starts === tomorrow).length, clients: waiting },
    // Dates recorded for later without the money: neither paid nor counted.
    not_paid: { count: unpaid.length, clients: unpaid },
    trials: trials.size,
    free: { count: free.length, checkout: free.filter(f => f.checkout).length, paid_before: free.filter(f => f.paid_before).length, clients: free, unlinked },
    ahead: { cents: ahead, periods: aheadCount, clients: aheadClients.size },
    ending_today: { count: ending.length, names: ending }
  };
}

/** When each source last brought something, so an old figure is never mistaken for a current one. */
export function buildFreshness({ now, events, message, failed, stored, sync, ads }) {
  const seen = events.filter(e => e.kind === "payment"), latest = seen.map(e => e.recorded_at || null).filter(Boolean).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1) || null;
  return {
    calculated_at: now, last_payment_on: seen.map(e => e.occurred_on).sort().at(-1) || null, last_payment_recorded_at: latest,
    whop: { last_message_at: message, failed, error: stored && stored.error || (sync && sync.status === "failed" ? sync.message : null), last_added_at: sync && sync.status === "ok" ? sync.finished_at : null },
    meta: ads && ads.ready ? { last_ok_at: ads.last_ok_at, stale: ads.stale, error: ads.error } : null
  };
}
