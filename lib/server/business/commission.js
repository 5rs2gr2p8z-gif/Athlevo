/*
 * Athlevo Business workspace — coach commission on renewals and reactivations (pure, no I/O).
 *
 * The founder's terms (January 2, 2027): a share of every successful renewal payment, on the full amount that
 * was received. The first enrollment, a trial that becomes paid, a free trial and a failed payment earn nothing.
 * An athlete who paid for coaching under a coach before and comes back to that coach earns them the same share, however
 * long they were away: a reactivation, kept apart from renewals so both can be measured. Someone who comes back to a
 * different coach is a first enrollment for that coach and earns nothing.
 * A refund takes back exactly what its payment earned. It counts for the coach the athlete had on the day of payment.
 *
 * Earned is always worked out again from the recorded payments. Approved and paid are the founder's own marks,
 * kept with the amounts as they were. What changes afterwards shows as a difference to approve, never silently.
 * Nothing here pays anybody, and a coach's fixed monthly pay is not part of it.
 */
import { allocate, groupBy, isAnonymous, LATE_DAYS } from "./metrics.js";
import { addDays, daysBetween } from "./dates.js";

const isPaid = p => !p.is_trial && p.price_cents !== 0;
const EVEN = 100;
/** What earns commission. */
export const EARNS = Object.freeze(["renewal", "reactivation"]);
const inOrder = (a, b) => a.occurred_on.localeCompare(b.occurred_on) || String(a.created_at || "").localeCompare(String(b.created_at || "")) || String(a.id).localeCompare(String(b.id));

/**
 * What each coaching payment was: "first" (also a later part of the first plan), "renewal" (within three weeks of the last plan), "returned"
 * (came back after a longer time) or "undated" (no plan is recorded that it could have paid for).
 */
export function paymentKinds({ periods, events }) {
  const byClient = groupBy(periods, "client_key"), { received } = allocate(events, byClient), periodOf = new Map(), kinds = new Map();
  for (const { period, events: list } of received.values()) for (const e of list) if (!periodOf.has(e.id) || period.period_start < periodOf.get(e.id).period_start) periodOf.set(e.id, period);
  const payments = events.filter(e => e.kind === "payment" && e.category === "coaching" && e.amount_cents > 0);
  for (const [key, all] of groupBy(payments, "client_key")) {
    if (isAnonymous(key)) continue;
    const list = [...all].sort(inOrder);
    list.forEach((e, i) => {
      if (!i) return kinds.set(e.id, "first");
      const p = periodOf.get(e.id);
      if (!p) return kinds.set(e.id, "undated");
      // A plan that was already paid in full is not what this money was for: its own plan is still to be recorded.
      // Two plans with the same first day are one plan: a converted trial leaves its own short one behind.
      const before = list.slice(0, i).filter(x => periodOf.has(x.id) && periodOf.get(x.id).period_start === p.period_start).reduce((n, x) => n + x.amount_cents, 0);
      if (before && (p.price_cents == null || before >= p.price_cents - EVEN)) return kinds.set(e.id, "undated");
      const ended = (byClient.get(key) || []).filter(x => isPaid(x) && x.period_start < p.period_start).map(x => x.period_end).sort().at(-1);
      kinds.set(e.id, !ended ? "first" : daysBetween(ended, p.period_start) <= LATE_DAYS ? "renewal" : "returned");
    });
  }
  return { kinds, periodOf };
}

/** One line for each coaching payment and refund: whose it is, what it was, and what it earned (null: no rate that day). */
export function commissionLines({ periods, events, coachOn, rateOf, today }) {
  const coaching = events.filter(e => e.category === "coaching" && e.occurred_on <= today), { kinds, periodOf } = paymentKinds({ periods, events: coaching });
  const lines = new Map(), pays = coaching.filter(e => e.kind === "payment").sort(inOrder), byClient = groupBy(pays, "client_key");
  const plansOf = groupBy(periods.filter(isPaid), "client_key");
  // Paid for coaching under this coach before: they were the coach on the day of an earlier payment, or when an earlier paid plan ended.
  const hadBefore = (e, coach) => Boolean(coach) && ((byClient.get(e.client_key) || []).some(p => p.amount_cents > 0 && p.occurred_on < e.occurred_on && coachOn(p.client_key, p.occurred_on) === coach)
    || (plansOf.get(e.client_key) || []).some(p => p.period_end < e.occurred_on && coachOn(e.client_key, p.period_end) === coach));
  const add = (e, coach, rate, what, base, extra = {}) => lines.set(e.id, { id: String(e.id), on: e.occurred_on, coach_id: coach || null, name: e.client_name, kind: e.kind, what, amount_cents: e.amount_cents, base_cents: base, cents: rate ? Math.round(base * rate.percent_bp / 10000) : null, ...extra });
  for (const e of pays) {
    const coach = coachOn(e.client_key, e.occurred_on), rate = rateOf(coach, e.occurred_on), kind = kinds.get(e.id) || "undated";
    const what = kind === "returned" && hadBefore(e, coach) ? "reactivation" : kind, counts = EARNS.includes(what);
    const fee = counts && rate && rate.after_fees ? e.fee_cents : 0;
    add(e, coach, rate, what, counts ? e.amount_cents - (fee || 0) : 0, { plan: periodOf.has(e.id) ? e.client_key + "|" + periodOf.get(e.id).period_start : String(e.id), ...(fee == null && e.source === "whop" ? { fee_waiting: true } : {}) });
  }
  for (const e of coaching) {
    if (e.kind !== "refund") continue;
    const own = (byClient.get(e.client_key) || []).filter(p => p.occurred_on <= e.occurred_on);
    // By Whop's own payment number, else by the plan it was given back for, else the newest payment before it.
    const paid = own.find(p => e.reference && p.reference === e.reference) || own.find(p => e.signup_id && p.signup_id === e.signup_id) || own.filter(p => periodOf.get(e.id) && periodOf.get(p.id) === periodOf.get(e.id)).at(-1) || own.at(-1);
    const line = paid && lines.get(paid.id), coach = line ? line.coach_id : coachOn(e.client_key, e.occurred_on), rate = rateOf(coach, paid ? paid.occurred_on : e.occurred_on);
    // Never more than the payment earned, also when it is returned in parts.
    const left = line ? line.base_cents + (line.returned || 0) : 0, back = line && EARNS.includes(line.what) ? Math.max(e.amount_cents, -left) : 0;
    add(e, coach, rate, "refund", back, { of: line ? line.what : null });
    if (line) {
      line.returned = (line.returned || 0) + back;
      // The last part takes back what is left, so a full refund leaves exactly nothing.
      if (line.cents != null && back) { const l = lines.get(e.id); if (line.base_cents + line.returned === 0) l.cents = -(line.cents + (line.taken || 0)); line.taken = (line.taken || 0) + l.cents; }
    }
  }
  return lines;
}

/** Where approvals and payments to a coach are noted (coach_studio_settings). */
export const SETTLED_KEY = "coach_commission_settled";
const whole = n => Number.isInteger(n);
export function parseSettled(value) {
  const list = value && Array.isArray(value.settlements) ? value.settlements : [];
  return list.filter(s => s && s.id && s.coach_id && /^\d{4}-(0[1-9]|1[0-2])$/.test(s.month || "") && whole(s.cents) && s.approved_at && Array.isArray(s.items) && s.items.every(i => i && i.id && whole(i.cents)) && s.items.reduce((n, i) => n + i.cents, 0) === s.cents);
}

/** A month can be approved once it is over. */
export const monthOver = (month, today) => month < today.slice(0, 7);

/**
 * For each coach and month: earned, still to approve, approved and not paid yet, and paid. A line whose amount
 * changed after it was approved, or that was removed, is the difference to approve in its month.
 */
export function buildStatements({ lines, settled, names, today }) {
  const rows = new Map(), done = new Map();
  const row = (coach, month) => { const k = coach + "|" + month; if (!rows.has(k)) rows.set(k, { coach_id: coach, name: names.get(coach) || "Coach", month, over: monthOver(month, today), earned_cents: 0, renewals: 0, renewal_cents: 0, reactivations: 0, reactivation_cents: 0, open_cents: 0, approved_cents: 0, paid_cents: 0, items: [], settlements: [] }); return rows.get(k); };
  for (const s of settled) {
    const r = row(String(s.coach_id), s.month);
    r[s.paid_on ? "paid_cents" : "approved_cents"] += s.cents;
    r.settlements.push({ id: s.id, cents: s.cents, approved_at: s.approved_at, paid_on: s.paid_on || null });
    for (const i of s.items) { const k = s.coach_id + "|" + i.id, was = done.get(k); done.set(k, { cents: (was ? was.cents : 0) + i.cents, month: was ? was.month : s.month, coach: String(s.coach_id), id: i.id }); }
  }
  for (const l of lines.values()) {
    const before = l.coach_id ? done.get(l.coach_id + "|" + l.id) : null;
    if (!l.coach_id || (!l.cents && !before)) continue;
    const r = row(l.coach_id, before ? before.month : l.on.slice(0, 7)), diff = (l.cents || 0) - (before ? before.cents : 0);
    r.earned_cents += l.cents || 0;
    const type = l.what === "refund" ? l.of : l.what;
    if (EARNS.includes(type)) r[type + "_cents"] += l.cents || 0;
    if (EARNS.includes(l.what) && l.cents) r[l.what + "s"]++;
    if (diff) { r.open_cents += diff; r.items.push({ id: l.id, cents: diff }); }
    if (before) done.delete(l.coach_id + "|" + l.id);
  }
  for (const x of done.values()) if (x.cents) { const r = row(x.coach, x.month); r.open_cents -= x.cents; r.items.push({ id: x.id, cents: -x.cents }); }
  return [...rows.values()].sort((a, b) => b.month.localeCompare(a.month) || a.name.localeCompare(b.name));
}

/** approve, undo, paid, unpaid → the new list, or the reason it cannot be done. */
export function settle({ settled, statements, action, coach_id, month, cents, settlement_id, paid_on, userId, nowIso, today, newId }) {
  if (action === "approve") {
    const s = statements.find(x => x.coach_id === coach_id && x.month === month);
    if (!s || !s.items.length) return { error: "There is nothing to approve for that month." };
    if (!s.over) return { error: "A month can be approved once it is over." };
    if (s.open_cents !== cents) return { status: 409, error: "The amount has changed. Open the page again and check it before you approve." };
    return { settled: [...settled, { id: newId(), coach_id, month, cents: s.open_cents, items: s.items, approved_at: nowIso, approved_by: userId, paid_on: null }] };
  }
  const one = settled.find(s => s.id === settlement_id);
  if (!one) return { error: "That approval was not found. Open the page again." };
  if (action === "undo") return one.paid_on ? { error: "This is marked as paid. Mark it as not paid first." } : { settled: settled.filter(s => s !== one) };
  if (action === "paid") {
    if (one.paid_on) return { error: "This is already marked as paid." };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(paid_on || "") || paid_on > today || paid_on < addDays(one.month + "-01", 0)) return { error: "Choose the day you paid it, today or earlier." };
    return { settled: settled.map(s => s === one ? { ...s, paid_on, paid_by: userId } : s) };
  }
  if (action === "unpaid") return one.paid_on ? { settled: settled.map(s => s === one ? { ...s, paid_on: null, paid_by: null } : s) } : { error: "This is not marked as paid." };
  return { error: "Unknown action." };
}
