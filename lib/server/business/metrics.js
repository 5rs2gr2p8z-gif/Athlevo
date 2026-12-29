/*
 * Athlevo Business workspace — the numbers (pure, no I/O).
 *
 * Two kinds of record, never mixed:
 *   periods   what a client agreed to pay for a stretch of time. MRR comes only from these.
 *   events    money received or returned on a day. Cash comes only from these.
 * A client who prepays three months is one event at the full amount and one third of the price per
 * month in MRR.
 *
 * Every figure says how it is known:
 *   actual       worked out from records kept as things happened
 *   historical   rebuilt from records entered afterwards
 *   estimated    depends on an assumption, named next to it
 *   unavailable  an input is missing: the value is null and the reason is given, never zero
 */
import { monthlyRecurringCents } from "../coachStudio/config.js";
import { addDays, daysBetween, monthsBetween, monthEnd, manilaDay, isDay } from "./dates.js";

export const RENEWAL_HORIZONS = Object.freeze([7, 14, 30]);
/** A client whose period ended this recently, with no decision recorded, is "awaiting renewal". */
export const AWAITING_DAYS = 21;
/** A client who pays again this soon after a period ended never left: they paid late. The same three weeks. */
export const LATE_DAYS = AWAITING_DAYS;
/** A deposit to keep a place can come this long before the first day. */
const DEPOSIT_DAYS = 120, NAMELESS_DAYS = 14;

/* ── Inputs ──────────────────────────────────────────────────────────────── */

/** plan_signups (website payments) as money events. A refund belongs to the day it was returned. */
export function signupEvents(rows, keyOfEmail) {
  const out = [];
  for (const s of rows || []) {
    const amount = Number(s.amount_cents), day = manilaDay(s.paid_at);
    if (!["paid", "refunded"].includes(s.status) || !day || !(amount > 0)) continue;
    const base = {
      client_key: keyOfEmail(s.customer_email, s.customer_name), client_name: s.customer_name || s.customer_email || "Website customer",
      category: "coaching", method: s.payment_method_type || "paymongo", source: "website", fee_cents: null, tax_cents: null,
      refs: [s.provider_payment_id, s.reference_number].filter(Boolean).map(String), signup_id: String(s.id)
    };
    out.push({ ...base, id: "signup:" + s.id, kind: "payment", occurred_on: day, amount_cents: amount, reference: s.reference_number || null });
    if (s.status === "refunded") {
      const back = manilaDay(s.refunded_at);
      out.push({ ...base, id: "signup:" + s.id + ":refund", kind: "refund", occurred_on: back || day, amount_cents: -amount, reference: s.reference_number || null });
    }
  }
  return out;
}

/** Old Athlevo Pro payments (payment_transactions): cash received, never coaching revenue. */
export function appEvents(rows) {
  const out = [];
  for (const t of rows || []) {
    const amount = Number(t.amount_cents), day = manilaDay(t.paid_at);
    if (!["paid", "refunded"].includes(t.status) || !day || !(amount > 0)) continue;
    const base = { client_key: "a:" + t.user_id, client_name: "Athlevo Pro customer", category: "app_pro", method: t.payment_method_type || t.provider, source: "app",
      fee_cents: null, tax_cents: null, refs: [t.provider_payment_id, t.reference_number].filter(Boolean).map(String), reference: t.reference_number || null };
    out.push({ ...base, id: "app:" + t.id, kind: "payment", occurred_on: day, amount_cents: amount });
    if (t.status === "refunded") out.push({ ...base, id: "app:" + t.id + ":refund", kind: "refund", occurred_on: manilaDay(t.refunded_at) || day, amount_cents: -amount });
  }
  return out;
}

/** The coaching time a website payment bought, for a client with no recorded period covering it. */
export function signupPeriods(rows, keyOfEmail, billingOf) {
  return (rows || []).filter(s => s.status === "paid" && manilaDay(s.paid_at) && manilaDay(s.paid_through)).map(s => ({
    id: "signup:" + s.id, origin: "website", client_key: keyOfEmail(s.customer_email, s.customer_name), client_name: s.customer_name || s.customer_email || "Website customer",
    tier: billingOf(s).tier, billing_period: billingOf(s).period, price_cents: Number(s.amount_cents) || null,
    period_start: manilaDay(s.paid_at), period_end: manilaDay(s.paid_through), is_trial: false, status: "active", renewal_status: null, created_at: s.created_at || s.paid_at
  }));
}

const RANK = { enrollment: 0, import: 1, website: 2 };
const overlapDays = (a, b) => {
  const from = a.period_start > b.period_start ? a.period_start : b.period_start;
  const to = a.period_end < b.period_end ? a.period_end : b.period_end;
  return from > to ? 0 : daysBetween(from, to) + 1;
};

/** Recorded periods first; a website payment's period only where nothing recorded covers that time. */
export function mergePeriods(recorded, website) {
  const list = (recorded || []).filter(p => !p.voided_at && isDay(p.period_start) && isDay(p.period_end));
  const byClient = groupBy(list, "client_key");
  return list.concat((website || []).filter(w => !(byClient.get(w.client_key) || []).some(p => !p.is_trial && overlapDays(p, w) > 3)));
}

export function groupBy(rows, key) {
  const m = new Map();
  for (const r of rows) { if (!m.has(r[key])) m.set(r[key], []); m.get(r[key]).push(r); }
  return m;
}

/* ── Recurring revenue ───────────────────────────────────────────────────── */

const isPaid = p => !p.is_trial && p.price_cents !== 0;
function covers(p, day, today) {
  if (p.period_start > day || p.period_end < day) return false;
  // The day a period was paused or closed is not recorded, so it stops counting from today on and the
  // months it already ran are left as they were.
  return !(day >= today && (p.status === "ended" || p.status === "paused" || p.renewal_status === "paused"));
}

/** The one paid period a client is on that day, or null. A client is never counted twice. */
export function paidPeriodOn(periods, day, today) {
  return periods.filter(p => isPaid(p) && covers(p, day, today))
    .sort((a, b) => RANK[a.origin] - RANK[b.origin] || b.period_start.localeCompare(a.period_start))[0] || null;
}

export function mrrOn(byClient, day, today) {
  const out = { cents: 0, paying: 0, unpriced: 0, clients: new Map(), on: new Map(), late: 0, by_tier: {}, by_billing: {} };
  for (const [key, periods] of byClient) {
    const p = paidPeriodOn(periods, day, today);
    if (!p) continue;
    out.paying++;
    out.on.set(key, p);
    const m = p.price_cents == null ? null : monthlyRecurringCents(p);
    if (m == null) { out.unpriced++; out.clients.set(key, null); continue; }
    out.cents += m;
    out.clients.set(key, m);
    out.by_tier[p.tier || "unknown"] = (out.by_tier[p.tier || "unknown"] || 0) + m;
    out.by_billing[p.billing_period] = (out.by_billing[p.billing_period] || 0) + m;
    if (manilaDay(p.created_at) > day) out.late++;
  }
  return out;
}

/**
 * What became of a client whose paid time ran out by `day`: "late" when they paid again within three weeks,
 * "open" while those three weeks are not over, "left" otherwise. A gap between two plans is not a client lost.
 */
export function outcomeAfter(list, day, today) {
  const paid = list.filter(isPaid), last = paid.filter(p => p.period_start <= day).sort((a, b) => b.period_end.localeCompare(a.period_end))[0];
  if (!last) return { state: "left", ended: null };
  // Paused or closed before its last day: when that happened is not recorded, so today is the end.
  const stopped = last.period_end >= day, ended = stopped ? day : last.period_end;
  const next = paid.filter(p => p.period_start > ended && p.status !== "ended").sort((a, b) => a.period_start.localeCompare(b.period_start))[0];
  if (next && daysBetween(ended, next.period_start) <= LATE_DAYS) return { state: "late", ended, next: next.period_start };
  if (last.renewal_status === "not_renewing" || (stopped && last.status === "ended")) return { state: "left", ended };
  return { state: addDays(ended, LATE_DAYS) >= today ? "open" : "left", ended, next: next ? next.period_start : null };
}

/**
 * Why MRR differs between two days. A client who paid before, left and came back is "returning". Clients
 * between two plans, whose three weeks to renew are not over or who renewed within them, are "between": the
 * months they are missing are real, but they are neither lost nor won back.
 */
export function mrrMovement(byClient, before, after, dayBefore, day, today) {
  const out = { start: before.cents, end: after.cents, new: 0, returning: 0, between: 0, expansion: 0, contraction: 0, churned: 0, new_clients: 0, returning_clients: 0, between_clients: 0, churned_clients: 0, open_clients: 0, left: [], open: [], rows: [] };
  for (const key of new Set([...before.clients.keys(), ...after.clients.keys()])) {
    const a = before.clients.get(key), b = after.clients.get(key);
    const had = before.clients.has(key), has = after.clients.has(key);
    const say = (kind, cents) => out.rows.push({ kind, client_key: key, name: (after.on.get(key) || before.on.get(key)).client_name, date: has ? after.on.get(key).period_start : before.on.get(key).period_end, cents });
    if (!had && has) {
      const list = byClient.get(key), start = after.on.get(key).period_start;
      const old = list.filter(p => isPaid(p) && p.period_end <= dayBefore).sort((x, y) => y.period_end.localeCompare(x.period_end))[0];
      const kind = !old ? "new" : daysBetween(old.period_end, firstDayAfter(list, old.period_end, start)) <= LATE_DAYS ? "between" : "returning";
      out[kind] += b || 0;
      out[kind + "_clients"]++;
      say(kind, b || 0);
    } else if (had && !has) {
      const o = outcomeAfter(byClient.get(key), day, today), row = { client_key: key, name: before.on.get(key).client_name, ended: o.ended, monthly_cents: a ?? null };
      say(o.state === "left" ? "churned" : "between", -(a || 0));
      if (o.state === "left") { out.churned -= a || 0; out.churned_clients++; out.left.push(row); }
      else { out.between -= a || 0; out.between_clients++; if (o.state === "open") { out.open_clients++; out.open.push(row); } }
    }
    else if ((b || 0) > (a || 0)) { out.expansion += (b || 0) - (a || 0); say("expansion", (b || 0) - (a || 0)); }
    else if ((b || 0) < (a || 0)) { out.contraction += (b || 0) - (a || 0); say("contraction", (b || 0) - (a || 0)); }
  }
  return out;
}
/** The first paid day after `end`: a client can have finished a short plan before the one they are on now. */
function firstDayAfter(list, end, fallback) {
  return list.filter(p => isPaid(p) && p.period_start > end).map(p => p.period_start).sort()[0] || fallback;
}

/* ── Cash ────────────────────────────────────────────────────────────────── */

export function cashBetween(events, from, to) {
  const list = events.filter(e => e.occurred_on >= from && e.occurred_on <= to);
  const sum = (rows, f = e => e.amount_cents) => rows.reduce((n, e) => n + f(e), 0);
  const payments = list.filter(e => e.kind === "payment");
  const taxKnown = payments.filter(e => e.tax_cents != null), feeKnown = payments.filter(e => e.fee_cents != null);
  const out = {
    gross: sum(payments), payments: payments.length,
    refunds: -sum(list.filter(e => e.kind === "refund")), refund_count: list.filter(e => e.kind === "refund").length,
    adjustments: sum(list.filter(e => e.kind === "adjustment")),
    fees: sum(feeKnown, e => e.fee_cents), fees_unknown: payments.length - feeKnown.length, fees_waiting: payments.filter(e => e.source === "whop" && e.fee_cents == null).length,
    tax: sum(taxKnown, e => e.tax_cents), tax_unknown: payments.length - taxKnown.length,
    by_method: {}, by_category: {}
  };
  for (const e of payments) {
    const m = e.method || "not recorded";
    out.by_method[m] = (out.by_method[m] || 0) + e.amount_cents;
    out.by_category[e.category] = (out.by_category[e.category] || 0) + e.amount_cents;
  }
  out.collected = out.gross - out.refunds + out.adjustments;
  return out;
}

/**
 * Which period each payment paid for: the client's period whose start is closest to the day the money
 * arrived, from 30 days before the period to 14 days after it. A refund goes to the period the client
 * was on. What fits nowhere is returned as unallocated, never guessed.
 */
export function allocate(events, byClient) {
  const received = new Map(), loose = [];
  for (const e of events) {
    if (e.category !== "coaching") continue;
    let list = (byClient.get(e.client_key) || []).filter(isPaid);
    if (e.signup_id) {
      const own = list.find(p => p.id === "signup:" + e.signup_id);
      if (own) list = [own];
    }
    const fit = list.filter(p => e.occurred_on >= addDays(p.period_start, -30) && e.occurred_on <= addDays(p.period_end, 14));
    const best = e.kind === "payment"
      ? fit.sort((a, b) => Math.abs(daysBetween(a.period_start, e.occurred_on)) - Math.abs(daysBetween(b.period_start, e.occurred_on)))[0]
      : fit.filter(p => p.period_start <= e.occurred_on).sort((a, b) => b.period_start.localeCompare(a.period_start))[0] || fit[0];
    if (!best) { loose.push(e); continue; }
    if (!received.has(best.id)) received.set(best.id, { period: best, events: [], net: 0 });
    const r = received.get(best.id);
    r.events.push(e);
    r.net += e.amount_cents - (e.tax_cents || 0);
  }
  settleAcross(received, loose, byClient);
  return { received, loose };
}

const EVEN = 100;
const near = (a, b) => Math.abs(a - b) <= EVEN;
/**
 * One payment for several periods, and a deposit paid long before the start. Money above a period's price
 * moves on only when it pays the client's next periods exactly (as its own payment, when it was one), and a deposit is used only when it is exactly
 * what a later period still lacks. Anything else stays visible as a difference.
 */
function settleAcross(received, loose, byClient) {
  for (const key of new Set([...received.values()].map(r => r.period.client_key))) {
    const list = byClient.get(key).filter(p => isPaid(p) && p.price_cents != null).sort((a, b) => a.period_start.localeCompare(b.period_start));
    for (const [i, p] of list.entries()) {
      const got = received.get(p.id);
      if (!got) continue;
      let left = got.net - p.price_cents;
      if (left < -EVEN) {
        const at = loose.findIndex(e => e.kind === "payment" && e.client_key === key && e.occurred_on < p.period_start && daysBetween(e.occurred_on, p.period_start) <= DEPOSIT_DAYS && near(e.amount_cents - (e.tax_cents || 0), -left));
        if (at >= 0) { const [e] = loose.splice(at, 1); got.events.push(e); got.net += e.amount_cents - (e.tax_cents || 0); }
        continue;
      }
      if (left <= EVEN) continue;
      const pays = [];
      for (const q of list.slice(i + 1)) {
        if (left <= EVEN || received.has(q.id) || q.price_cents > left + EVEN) break;
        pays.push(q); left -= q.price_cents;
      }
      if (!pays.length || Math.abs(left) > EVEN) continue;
      for (const q of pays.reverse()) {
        // The newest payment, when it is exactly the next period's price, is that period's own. Otherwise one payment paid for both.
        const whole = got.events.filter(e => e.kind === "payment").sort((a, b) => a.occurred_on.localeCompare(b.occurred_on)), last = whole.at(-1), own = whole.length > 1 && last.occurred_on > whole[0].occurred_on && near(last.amount_cents - (last.tax_cents || 0), q.price_cents) ? last : null;
        if (own) got.events.splice(got.events.indexOf(own), 1);
        received.set(q.id, { period: q, events: [last], net: q.price_cents }); got.net -= q.price_cents;
      }
    }
  }
}

/** Payments nobody could put a name to. Each is money, but not a person who can be counted. */
export const isAnonymous = key => key === "n:website customer" || /^n:unidentified\b/.test(key);

/**
 * Payments without a name whose payers are recorded: the clients with a period at the same price that starts
 * within two weeks and has no payment. Used only when there are exactly as many such periods as payments, so
 * nobody is left over and no total depends on which of them paid which. Nothing stored changes.
 */
export function nameEvents(events, recorded) {
  const nameless = events.filter(e => e.kind === "payment" && e.category === "coaching" && isAnonymous(e.client_key));
  if (!nameless.length) return events;
  const periods = recorded.filter(p => isPaid(p) && !p.voided_at && !isAnonymous(p.client_key));
  const { received } = allocate(events.filter(e => !isAnonymous(e.client_key)), groupBy(periods, "client_key"));
  const unpaid = periods.filter(p => !received.has(p.id)), named = new Map();
  for (const [amount, pays] of groupBy(nameless, "amount_cents")) {
    const fits = (e, p) => Math.abs(daysBetween(e.occurred_on, p.period_start)) <= NAMELESS_DAYS;
    const open = unpaid.filter(p => p.price_cents === amount && pays.some(e => fits(e, p))).sort((a, b) => a.period_start.localeCompare(b.period_start));
    const sorted = [...pays].sort((a, b) => a.occurred_on.localeCompare(b.occurred_on));
    if (open.length !== sorted.length || !sorted.every((e, i) => fits(e, open[i]))) continue;
    sorted.forEach((e, i) => named.set(e.id, open[i]));
  }
  // A refund of such a payment belongs to the same person.
  for (const e of nameless) if (named.has(e.id) && e.signup_id) for (const r of events) if (r.kind === "refund" && r.signup_id === e.signup_id) named.set(r.id, named.get(e.id));
  return events.map(e => named.has(e.id) ? { ...e, client_key: named.get(e.id).client_key, client_name: named.get(e.id).client_name, named_by_plan: true } : e);
}

/** Money already received for coaching days after `day`, without tax. */
export function prepaidOn(events, byClient, day) {
  const { received, loose } = allocate(events.filter(e => e.occurred_on <= day), byClient);
  let cents = 0, clients = new Set();
  for (const { period, net } of received.values()) {
    if (net <= 0 || period.period_end <= day) continue;
    const total = daysBetween(period.period_start, period.period_end) + 1;
    const left = Math.min(total, daysBetween(day, period.period_end));
    cents += Math.round(net * left / total);
    clients.add(period.client_key);
  }
  return { cents, clients: clients.size, unallocated: loose.filter(e => e.kind === "payment").length };
}

/** Whether a Whop subscription has been paid and charges again by itself, as things stood on a day. */
function chargesItself(s, day) {
  // A cancellation that was taken back leaves no trace that counts.
  const going = !s.cancel_at_period_end && ["active", "past_due"].includes(s.status);
  const paid = manilaDay(s.first_paid_at), stop = going ? null : manilaDay(s.canceled_at), end = manilaDay(s.ended_at);
  return !(!paid || paid > day || (end && end <= day) || (stop && stop <= day) || (!stop && !going));
}
/** The clients Whop charges by itself. Everyone else on a plan pays again only when they decide to. */
export const automaticOn = (subs, day) => new Set(subs.filter(s => chargesItself(s, day)).map(s => "a:" + s.athlete_id));

/**
 * Monthly value of Whop subscriptions that charge by themselves and are not set to stop, on a day. This is a
 * part of MRR, not an addition: everyone else pays again only when they decide to.
 */
export function recurringOn(subs, day) {
  let cents = 0, clients = 0;
  for (const s of subs) {
    if (!chargesItself(s, day)) continue;
    const m = s.price_cents == null ? null : monthlyRecurringCents({ billing_period: s.billing_period, price_cents: Number(s.price_cents) });
    if (m == null) continue;
    cents += m; clients++;
  }
  return { value: cents, clients, basis: "actual" };
}

/* ── Dashboard ───────────────────────────────────────────────────────────── */

const RECURRING_NOTE = "Each client's own agreed price before tax. Weekly × 52 ÷ 12, monthly × 1, quarterly ÷ 3.";

export function buildDashboard({ periods, events, adSpend, expenses = [], subscriptions = [], today, from, to, coachedWithoutTerms = [] }) {
  const end = to > today ? today : to;
  const byClient = groupBy(periods, "client_key");
  const now = mrrOn(byClient, end, today);
  const before = addDays(from, -1);
  const start = mrrOn(byClient, before, today);
  const basis = m => m.late ? "historical" : "actual";
  const noPeriods = !periods.some(isPaid) ? "No paid subscription period is recorded yet." : null;
  const noEvents = !events.length ? "No payment is recorded yet." : null;
  const metric = (value, label, definition, extra) => ({ value, basis: label, definition, ...(extra || {}) });
  const missing = reason => ({ value: null, basis: "unavailable", reason });

  const move = mrrMovement(byClient, start, now, before, end, today);
  const cash = cashBetween(events, from, end);
  const prepaid = prepaidOn(events, byClient, end);
  const paid = periods.filter(isPaid);

  // A plan with a price and no money recorded for it: a payment not entered yet, or one that never came.
  const { received } = allocate(events, byClient);
  const unpaid = [...now.on.values()].filter(p => p.price_cents && !(received.has(p.id) && received.get(p.id).net > 0))
    .map(p => ({ client_key: p.client_key, name: p.client_name, starts: p.period_start, ends: p.period_end, price_cents: p.price_cents, monthly_cents: monthlyRecurringCents(p) || 0 }));

  // First paid period of each client that starts in the range.
  const firsts = [...byClient.values()].map(list => list.filter(isPaid).sort((a, b) => a.period_start.localeCompare(b.period_start))[0]).filter(Boolean);
  const newSubs = firsts.filter(p => p.period_start >= from && p.period_start <= end);

  // A decision not to continue belongs to the day the paid time ended: decision days are not recorded.
  const cancelled = paid.filter(p => p.renewal_status === "not_renewing" && p.period_end >= from && p.period_end <= end);
  const leaving = [...byClient.values()].map(l => paidPeriodOn(l, today, today)).filter(p => p && p.renewal_status === "not_renewing" && p.period_end >= today);
  const whopLeaving = subscriptions.filter(s => s.cancel_at_period_end && s.first_paid_at && ["active", "canceling"].includes(s.status)).map(s => "a:" + s.athlete_id);
  const leavingKeys = new Set(leaving.map(p => p.client_key).concat(whopLeaving));

  const trials = new Set(periods.filter(p => p.is_trial && covers(p, today, today)).map(p => p.client_key));
  for (const s of subscriptions) if (s.status === "trialing") trials.add("a:" + s.athlete_id);

  const current = [...byClient.values()].map(l => ({ l, p: paidPeriodOn(l, today, today) })).filter(x => x.p);
  const renewals = RENEWAL_HORIZONS.map(days => {
    const due = current.filter(({ l, p }) => p.period_end <= addDays(today, days) && !leavingKeys.has(p.client_key) &&
      !l.some(o => o !== p && isPaid(o) && o.period_start > p.period_start && o.period_end > p.period_end));
    return { days, count: due.length, value_cents: due.reduce((n, x) => n + (x.p.price_cents || 0), 0), unpriced: due.filter(x => x.p.price_cents == null).length,
      clients: due.map(x => ({ client_key: x.p.client_key, name: x.p.client_name, ends: x.p.period_end, price_cents: x.p.price_cents, billing_period: x.p.billing_period })).sort((a, b) => a.ends.localeCompare(b.ends)) };
  });
  // Paid time ran out in the last three weeks and nobody recorded what the client decided.
  const awaiting = [...byClient.values()].filter(l => !paidPeriodOn(l, today, today)).map(l => l.filter(isPaid).sort((a, b) => b.period_end.localeCompare(a.period_end))[0])
    .filter(p => p && p.period_end < today && daysBetween(p.period_end, today) <= AWAITING_DAYS && p.status !== "paused" && !["not_renewing", "paused"].includes(p.renewal_status))
    .map(p => ({ client_key: p.client_key, name: p.client_name, ended: p.period_end, monthly_cents: p.price_cents == null ? null : monthlyRecurringCents(p) }));
  const pastDue = subscriptions.filter(s => s.status === "past_due");

  const spend = adSpend.filter(a => a.spent_to >= from && a.spent_from <= end);
  // A cost that covers several days counts only for the days inside the range.
  const share = (a, f, t) => {
    const s = a.spent_from > f ? a.spent_from : f, e = a.spent_to < t ? a.spent_to : t;
    return s > e ? 0 : a.amount_cents * (daysBetween(s, e) + 1) / (daysBetween(a.spent_from, a.spent_to) + 1);
  };
  const spendIn = (f, t, purpose) => Math.round(adSpend.filter(a => !purpose || a.purpose === purpose).reduce((n, a) => n + share(a, f, t), 0));
  const costIn = (f, t) => expenses.filter(x => x.spent_on >= f && x.spent_on <= t).reduce((n, x) => n + x.amount_cents, 0);
  const split = spend.some(a => a.spent_from < from || a.spent_to > end);

  const trend = monthsBetween(from, end).slice(-36).map(m => {
    const last = m.end > end ? end : m.end;
    const open = mrrOn(byClient, addDays(m.start, -1), today), close = mrrOn(byClient, last, today);
    const mv = mrrMovement(byClient, open, close, addDays(m.start, -1), last, today);
    const c = cashBetween(events, m.start, last);
    const complete = m.end < today;
    return {
      month: m.month, complete, basis: basis(close), mrr_cents: close.cents, paying: close.paying, unpriced: close.unpriced,
      new_clients: mv.new_clients, returning_clients: mv.returning_clients, churned_clients: mv.churned_clients, open_clients: mv.open_clients,
      churn_rate: complete && open.paying ? mv.churned_clients / open.paying : null, churn_base: open.paying,
      cash_cents: c.gross, refunds_cents: c.refunds, payments: c.payments,
      ad_spend_cents: spendIn(m.start, last, "coaching"), expenses_cents: costIn(m.start, last)
    };
  });

  const growth = start.cents > 0 ? now.cents / start.cents - 1 : null;
  return {
    range: { from, to: end, today },
    metrics: {
      mrr: noPeriods ? missing(noPeriods) : metric(now.cents, basis(now), "Monthly recurring revenue. " + RECURRING_NOTE + " Free trials, paused clients, ended periods and tax are left out.", { unpriced: now.unpriced, unpaid_cents: unpaid.reduce((n, x) => n + x.monthly_cents, 0) }),
      arr: noPeriods ? missing(noPeriods) : metric(now.cents * 12, basis(now), "MRR × 12: the yearly pace if nothing changes. Not a forecast."),
      mrr_growth: noPeriods ? missing(noPeriods) : growth == null ? missing("There was no recurring revenue before this range to compare with.") : metric(growth, now.late || start.late ? "historical" : "actual", "Change in MRR from the day before the range to its last day."),
      cash_collected: noEvents ? missing(noEvents) : metric(cash.gross, "actual", "Payments received in the range, on the day they arrived, including tax. Prepayments count in full here and never as MRR.", { count: cash.payments }),
      refunds: noEvents ? missing(noEvents) : metric(cash.refunds, "actual", "Money returned in the range, on the day it was returned.", { count: cash.refund_count }),
      fees: noEvents ? missing(noEvents) : !cash.payments ? metric(0, "actual", "Payment processing fees.") : cash.fees_unknown === cash.payments ? missing(cash.fees_waiting ? "Whop has not confirmed the fee of the card payments yet. It is added by itself." : "No payment in this range has its fee recorded.")
        : metric(cash.fees, "actual", "What Whop kept from card payments, and any fee typed by hand. The payments themselves count in full as cash.", { unknown: cash.fees_unknown, waiting: cash.fees_waiting }),
      tax: noEvents ? missing(noEvents) : cash.payments && cash.tax_unknown === cash.payments ? missing("No payment in this range has its tax recorded.") : metric(cash.tax, "actual", "Tax included in the payments received.", { unknown: cash.tax_unknown }),
      net_cash: noEvents ? missing(noEvents) : cash.fees_unknown ? missing(cash.fees_unknown + " of " + cash.payments + " payments have no fee recorded, so net cash would be overstated.")
        : metric(cash.collected - cash.fees, "actual", "Payments minus refunds and processing fees, plus adjustments. Sales tax is still included, also where Whop pays it on for you."),
      prepaid: noEvents || noPeriods ? missing(noEvents || noPeriods) : metric(prepaid.cents, "actual", "Money already received for coaching days still to come, without tax. Spread evenly over each paid period.", { clients: prepaid.clients, unallocated: prepaid.unallocated }),
      paying_users: noPeriods ? missing(noPeriods) : metric(now.paying, basis(now), "Clients inside a paid period on the last day of the range. Trials are not counted.", { unpaid: unpaid.length }),
      new_subscriptions: noPeriods ? missing(noPeriods) : metric(newSubs.length, newSubs.some(p => manilaDay(p.created_at) > monthEnd(p.period_start)) ? "historical" : "actual", "Clients whose first recorded paid period starts in the range."),
      active_trials: metric(trials.size, "actual", "Whop and manual free trials running today."),
      cancellations: noPeriods ? missing(noPeriods) : metric(new Set(cancelled.map(p => p.client_key)).size, "actual", "Clients recorded as not renewing whose paid time ended in the range.", { leaving: leavingKeys.size }),
      ad_spend: !adSpend.length ? missing("No advertising spend is recorded yet.") : metric(spendIn(from, end, "coaching"), split ? "estimated" : "actual",
        "Spend of the campaigns you confirmed as Athlevo coaching. Other businesses' campaigns are never recorded." + (split ? " A cost that covers more days than this range is spread evenly, so this is an estimate." : ""), { app_cents: spendIn(from, end, "app") }),
      expenses: !expenses.length ? missing("No operating expense is recorded yet.") : metric(costIn(from, end), "actual", "Operating expenses you recorded, on the day they were paid. Advertising and payment processing fees are shown separately."),
      cac: missing("Planned for Phase 3. It needs reviewed ad spend and the other sales costs."),
      ltv: missing("Planned for Phase 4. It needs at least 6 complete months and 10 clients who have left.")
    },
    movement: noPeriods ? null : { ...move, rows: undefined },
    cash: { gross: cash.gross, by_method: cash.by_method, by_category: cash.by_category },
    split: { by_tier: now.by_tier, by_billing: now.by_billing, renewal: renewalSplit(now, subscriptions, end) },
    renewals, awaiting, unpaid,
    at_risk: { past_due: pastDue.length, monthly_cents: pastDue.reduce((n, s) => n + (monthlyRecurringCents(s) || 0), 0) },
    trend,
    coverage: { recorded_clients: new Set(paid.map(p => p.client_key)).size, late_entries: now.late, without_terms: coachedWithoutTerms }
  };
}

/** MRR by how the next payment comes in. The two parts always add up to MRR. */
function renewalSplit(now, subscriptions, day) {
  const auto = automaticOn(subscriptions, day), out = { automatic_cents: 0, automatic_clients: 0, manual_cents: 0, manual_clients: 0 };
  for (const [key, cents] of now.clients) { const k = auto.has(key) ? "automatic" : "manual"; out[k + "_cents"] += cents || 0; out[k + "_clients"]++; }
  return out;
}

/* ── Reconciliation ──────────────────────────────────────────────────────── */

/** Every paid period against the money received for it, and the money that belongs to no period. */
export function reconcile({ periods, events, today }) {
  const byClient = groupBy(periods, "client_key");
  const { received, loose } = allocate(events, byClient);
  const rows = periods.filter(isPaid).filter(p => p.period_start <= today).map(p => {
    const got = received.get(p.id), net = got ? got.net : 0;
    const taxUnknown = Boolean(got && got.events.some(e => e.kind === "payment" && e.tax_cents == null));
    let state;
    if (p.price_cents == null) state = "no_price";
    else if (!got) state = "no_payment";
    else if (Math.abs(net - p.price_cents) <= 100) state = "matched";
    // Whop adds 12% on top of the agreed price. Without the tax recorded that looks like an overpayment.
    else if (taxUnknown && Math.abs(net - Math.round(p.price_cents * 1.12)) <= 100) state = "matched_with_tax";
    else state = net < p.price_cents ? "short" : "over";
    return { id: p.id, client_key: p.client_key, name: p.client_name, period_start: p.period_start, period_end: p.period_end, billing_period: p.billing_period, origin: p.origin,
      expected_cents: p.price_cents, received_cents: net, difference_cents: p.price_cents == null ? null : net - p.price_cents, state, payments: got ? got.events.length : 0 };
  }).sort((a, b) => b.period_start.localeCompare(a.period_start));
  const summary = {};
  for (const r of rows) summary[r.state] = (summary[r.state] || 0) + 1;
  return {
    summary, rows,
    unmatched: loose.map(e => ({ id: e.id, client_key: e.client_key, name: e.client_name, occurred_on: e.occurred_on, amount_cents: e.amount_cents, kind: e.kind, source: e.source })).sort((a, b) => b.occurred_on.localeCompare(a.occurred_on)),
    // Imported people who are not tied to an athlete account yet.
    unlinked: [...groupBy([...periods, ...events].filter(x => !x.client_key.startsWith("a:")), "client_key")].map(([key, list]) => ({ client_key: key, name: list[0].client_name, records: list.length })).sort((a, b) => String(a.name).localeCompare(String(b.name)))
  };
}
