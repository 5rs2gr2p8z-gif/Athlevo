/*
 * Athlevo Business workspace — athletes, renewals, retention and revenue for each coach (pure, no I/O).
 *
 * Everything counts for the coach the athlete had on that day, from the assignment history, so changing a coach
 * never rewrites what the previous one earned. This is a record to read: commission is worked out in commission.js, only
 * from the rates the founder entered, and nothing here pays anybody.
 */
import { groupBy, isAnonymous, mrrOn, outcomeAfter } from "./metrics.js";
import { renewalsBetween } from "./signups.js";
import { commissionLines, EARNS } from "./commission.js";
import { manilaDay } from "./dates.js";

/** Coaches are credited from this day. An older payment made before anyone was assigned stays with nobody. */
export const CREDIT_FROM = "2026-12-31";

/**
 * Who coached an athlete on a day. Someone who pays before their account exists counts for their first coach,
 * but only from CREDIT_FROM on: history is never handed to a coach by itself. An athlete placed with the
 * coach who takes new athletes was never coached by the list every sign-up starts on, so that part is skipped.
 */
export function coachHistory(assignments, placedIds = new Set()) {
  const by = new Map();
  for (const [id, list] of groupBy(assignments.filter(a => a.assigned_at && a.status !== "invited"), "athlete_id")) {
    const sorted = [...list].sort((a, b) => String(a.assigned_at).localeCompare(String(b.assigned_at)));
    const from = sorted.findIndex(a => placedIds.has(String(a.id)));
    by.set(String(id), sorted.slice(Math.max(0, from)).map(a => ({ coach: String(a.coach_id), from: manilaDay(a.assigned_at) })));
  }
  return (clientKey, day) => {
    const list = String(clientKey).startsWith("a:") ? by.get(String(clientKey).slice(2)) : null;
    if (!list || (day < list[0].from && day < CREDIT_FROM)) return null;
    return (list.filter(a => a.from <= day).at(-1) || list[0]).coach;
  };
}

/** Where the founder's commission rates are stored (coach_studio_settings). */
export const COMMISSION_KEY = "coach_commission";
/** The stored rates that are usable, oldest first. Anything else counts as no rate: a rate is never guessed. */
export function parseRates(value) {
  const list = value && Array.isArray(value.rates) ? value.rates : [];
  return list.filter(r => r && r.coach_id && Number.isInteger(r.percent_bp) && r.percent_bp >= 0 && r.percent_bp <= 10000 && /^\d{4}-\d{2}-\d{2}$/.test(r.from || "") && r.from >= CREDIT_FROM)
    .map(r => ({ coach_id: String(r.coach_id), percent_bp: r.percent_bp, from: r.from, after_fees: r.after_fees === true }))
    .sort((a, b) => a.from.localeCompare(b.from));
}
/** A rate holds from its day until the same coach's next one, so a new rate never changes what was earned before it. */
export const rateOn = (rates, coachId, day) => (coachId && rates.filter(r => r.coach_id === String(coachId) && r.from <= day).at(-1)) || null;

export function buildByCoach({ periods, events, assignments, placedIds, names, coachIds = [], rates = [], from, to, today }) {
  const coachOn = coachHistory(assignments, placedIds), rows = new Map();
  const row = id => {
    const key = id || "";
    if (!rows.has(key)) rows.set(key, { coach_id: id || null, name: id ? names.get(id) || "Coach" : null, assigned: 0, paying: 0, mrr_cents: 0, new_clients: 0, payments: 0, gross_cents: 0, tax_cents: 0, refunds_cents: 0, net_cents: 0, commission_cents: 0, commission_base_cents: 0, fees_waiting: 0, renewal_commission_cents: 0, reactivation_commission_cents: 0, renewals: 0, renewed_cents: 0, reactivations: 0, reactivated_cents: 0, ended: 0, kept: 0, left: 0, waiting: 0, clients: [] });
    return rows.get(key);
  };
  for (const id of coachIds) row(id);
  for (const a of assignments) if (a.status === "active") row(String(a.coach_id)).assigned++;

  const byClient = groupBy(periods, "client_key");
  // Today's clients, whichever dates are chosen.
  const now = mrrOn(byClient, today, today);
  for (const [key, cents] of now.clients) { const r = row(coachOn(key, today)); r.paying++; r.mrr_cents += cents || 0; }

  const coaching = events.filter(e => e.category === "coaching" && e.occurred_on <= today);
  const first = new Map();
  for (const e of coaching) if (e.kind === "payment" && !isAnonymous(e.client_key) && (!first.has(e.client_key) || e.occurred_on < first.get(e.client_key))) first.set(e.client_key, e.occurred_on);
  const lines = commissionLines({ periods, events, coachOn, rateOf: (coach, day) => rateOn(rates, coach, day), today });
  const back = new Set();
  for (const e of coaching) {
    if (e.occurred_on < from || e.occurred_on > to) continue;
    const r = row(coachOn(e.client_key, e.occurred_on)), line = lines.get(e.id);
    if (e.kind === "payment") { r.payments++; r.gross_cents += e.amount_cents; r.tax_cents += e.tax_cents || 0; }
    else if (e.kind === "refund") r.refunds_cents -= e.amount_cents;
    r.net_cents += e.amount_cents - (e.kind === "payment" ? e.tax_cents || 0 : 0);
    r.clients.push({ name: e.client_name, on: e.occurred_on, kind: e.kind, what: line ? line.what : null, amount_cents: e.amount_cents, commission_cents: line && line.coach_id ? line.cents : null });
    // A refund takes back from the coach who earned it, also when the athlete has another coach by then.
    // Back in paid coaching after more than three weeks, with the same coach or another: recovered, never counted as a renewal.
    if (line && ["reactivation", "returned"].includes(line.what)) { if (!back.has(line.plan)) { back.add(line.plan); r.reactivations++; } r.reactivated_cents += e.amount_cents; }
    const type = line && (line.what === "refund" ? line.of : line.what);
    if (line && line.coach_id && line.cents != null && EARNS.includes(type)) row(line.coach_id)[type + "_commission_cents"] += line.cents;
    if (line && line.coach_id && line.cents != null) { const c = row(line.coach_id); c.commission_cents += line.cents; c.commission_base_cents += line.base_cents; if (line.fee_waiting) c.fees_waiting++; }
  }
  for (const [key, day] of first) if (day >= from && day <= to) row(coachOn(key, day)).new_clients++;
  for (const x of renewalsBetween({ periods, events }, from, to < today ? to : today)) { const r = row(coachOn(x.client_key, x.on)); if (x.renewed) { r.renewals++; r.renewed_cents += x.paid_cents; } }

  // Plans that ran out in these dates: paid again within three weeks, gone, or still inside the three weeks.
  for (const [key, list] of byClient) {
    if (isAnonymous(key)) continue;
    const paid = list.filter(p => !p.is_trial && p.price_cents !== 0);
    for (const p of paid) {
      if (p.period_end < from || p.period_end > to || p.period_end >= today) continue;
      if (paid.some(o => o !== p && o.period_start <= p.period_end && o.period_end > p.period_end)) { const r = row(coachOn(key, p.period_end)); r.ended++; r.kept++; continue; }
      if (paid.some(o => o !== p && o.period_end === p.period_end && String(o.id) < String(p.id))) continue; // recorded twice
      const o = outcomeAfter(list, p.period_end, today), r = row(coachOn(key, p.period_end));
      if (o.state === "open") { r.waiting++; continue; }
      r.ended++; if (o.state === "late") r.kept++; else r.left++;
    }
  }
  const out = [...rows.values()].sort((a, b) => (a.coach_id ? 0 : 1) - (b.coach_id ? 0 : 1) || b.gross_cents - a.gross_cents || String(a.name).localeCompare(String(b.name)));
  for (const r of out) r.clients.sort((a, b) => b.on.localeCompare(a.on));
  const sum = k => out.reduce((n, r) => n + r[k], 0);
  return { lines, rows: out.filter(r => r.coach_id || r.payments || r.paying || r.refunds_cents), total: Object.fromEntries(["paying", "mrr_cents", "new_clients", "payments", "gross_cents", "tax_cents", "refunds_cents", "net_cents", "commission_cents", "commission_base_cents", "fees_waiting", "renewal_commission_cents", "reactivation_commission_cents", "renewals", "renewed_cents", "reactivations", "reactivated_cents", "ended", "kept", "left", "waiting"].map(k => [k, sum(k)])) };
}
