/*
 * Athlevo Business workspace — the records behind one figure (pure, no I/O).
 *
 * Every list is made from the same records and by the same rules as the figure it explains, and says what
 * its own rows add up to, so a difference would show at once. Tests hold each total to the dashboard's.
 */
import { monthlyRecurringCents } from "../coachStudio/config.js";
import { allocate, groupBy, isAnonymous, mrrMovement, mrrOn } from "./metrics.js";
import { addDays, daysBetween, monthEnd } from "./dates.js";

const isPaid = p => !p.is_trial && p.price_cents !== 0;
const sum = (rows, f = r => r.amount_cents) => rows.reduce((n, r) => n + (f(r) || 0), 0);
const newest = (a, b) => String(b.date).localeCompare(String(a.date)) || String(a.name).localeCompare(String(b.name));
const pesos = c => "₱" + (c / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const FIGURES = ["mrr", "paying", "cash", "starting", "renewals", "between", "new_clients", "churn", "trials", "ad_spend", "cac", "expenses", "prepaid", "result", "fees"];
export const isFigure = f => FIGURES.includes(f);

/**
 * @param d     what the endpoint loads: periods, events, adSpend, expenses
 * @param board the dashboard for the range, @param x its insights, @param status today's standing
 * @returns { title, unit: "cents"|"count", total, groups: [{ label, cents, rows: [{ name, date, until, note, amount_cents }] }], note }
 */
export function buildBreakdown(figure, { d, board, insights: x, status }) {
  const { from, to } = board.range, today = d.today, byClient = groupBy(d.periods, "client_key"), { received } = allocate(d.events, byClient);
  const inRange = (day, a = from, b = to) => day >= a && day <= b;
  const group = (label, rows) => ({ label, cents: sum(rows), rows });
  const plan = p => {
    const got = received.get(p.id);
    return { name: p.client_name, client_key: p.client_key, date: p.period_start, until: p.period_end, amount_cents: p.price_cents == null ? null : monthlyRecurringCents(p),
      note: p.price_cents == null ? "No price recorded" : { price_cents: p.price_cents, billing_period: p.billing_period, received_cents: got ? got.net : 0, paid_on: got ? got.events.map(e => e.occurred_on).sort().at(-1) : null } };
  };
  const money = e => ({ name: e.client_name, client_key: e.client_key, date: e.occurred_on, amount_cents: e.amount_cents, note: [e.kind === "payment" ? null : e.kind, e.method, e.reference, { import: "from your list", manual: "entered by hand", whop: "from Whop", website: "website", app: "old app plan" }[e.source]].filter(Boolean).join(" · ") });

  if (figure === "mrr" || figure === "paying") {
    const rows = [...mrrOn(byClient, to, today).on.values()].map(plan).sort((a, b) => (b.amount_cents || 0) - (a.amount_cents || 0) || String(a.name).localeCompare(String(b.name)));
    const backed = rows.filter(r => typeof r.note === "string" || r.note.received_cents > 0), rest = rows.filter(r => !backed.includes(r));
    return { title: figure === "mrr" ? "Recorded MRR" : "Paying athletes", unit: figure === "mrr" ? "cents" : "count", total: figure === "mrr" ? sum(rows) : rows.length,
      groups: [group("Paid", backed), rest.length ? group("On a plan, no payment recorded", rest) : null].filter(Boolean), note: "Each athlete's own price as a monthly amount, on " + to + "." };
  }
  if (figure === "cash") {
    const rows = d.events.filter(e => e.kind === "payment" && inRange(e.occurred_on)).map(money).sort(newest), other = d.events.filter(e => e.kind !== "payment" && inRange(e.occurred_on)).map(money).sort(newest);
    return { title: "Cash collected", unit: "cents", total: sum(rows), groups: [group("Payments received", rows), other.length ? group("Refunds and adjustments, not in the total", other) : null].filter(Boolean), note: "On the day the money arrived." };
  }
  if (figure === "fees") {
    const pays = d.events.filter(e => e.kind === "payment" && inRange(e.occurred_on)), row = e => ({ ...money(e), amount_cents: e.fee_cents, note: (e.fee_cents == null ? "" : "from ") + pesos(e.amount_cents) + " paid" + (e.reference ? " · " + e.reference : "") }), waiting = pays.filter(e => e.fee_cents == null && e.source === "whop"), hand = pays.length - waiting.length - pays.filter(e => e.fee_cents != null).length;
    return { title: "Processing fees", unit: "cents", exact: true, total: board.metrics.fees.value, groups: [group("Fee recorded", pays.filter(e => e.fee_cents != null).map(row).sort(newest)), waiting.length ? group("Card payments waiting for Whop's fee", waiting.map(row).sort(newest)) : null].filter(Boolean), note: hand ? hand + (hand === 1 ? " payment" : " payments") + " made another way have no fee recorded." : "Every payment is listed." };
  }
  if (figure === "starting") {
    const row = y => ({ name: y.name, client_key: y.client_key, date: y.starts, amount_cents: y.received_cents, note: y.received_cents > 0 ? "paid " + (y.paid_on || "") : "no payment recorded" });
    return { title: "Paid, not started", unit: "count", total: status.waiting.count, groups: [group("Paid, waiting for the first day", status.waiting.clients.map(row)), status.not_paid.count ? group("Dates recorded, no payment, not in the total", status.not_paid.clients.map(row)) : null].filter(Boolean), note: "As of today." };
  }
  if (figure === "renewals") {
    const all = board.renewals.at(-1).clients.map(c => ({ name: c.name, client_key: c.client_key, date: c.ends, amount_cents: c.price_cents, note: c.billing_period })), cut = [7, 14, 30];
    return { title: "Renewals in 30 days", unit: "count", total: all.length, groups: cut.map((n, i) => group(i ? "In " + (cut[i - 1] + 1) + " to " + n + " days" : "In " + n + " days", all.filter(r => r.date <= addDays(today, n) && (!i || r.date > addDays(today, cut[i - 1]))))).filter(g => g.rows.length), note: "Plans that end with no next plan recorded, at their last price. Expected, not received." };
  }
  if (figure === "between") {
    const rows = board.awaiting.map(y => ({ name: y.name, client_key: y.client_key, date: y.ended, amount_cents: y.monthly_cents, note: "plan ended" })).sort(newest);
    return { title: "Between plans", unit: "count", total: rows.length, groups: [group("Ended in the last three weeks, not renewed yet", rows)], note: "Not in MRR or paying athletes. They count as left only after three weeks without a new plan." };
  }
  if (figure === "new_clients" || figure === "cac") {
    const first = new Map();
    for (const e of [...d.events].filter(e => e.kind === "payment" && e.category === "coaching" && !isAnonymous(e.client_key)).sort((a, b) => a.occurred_on.localeCompare(b.occurred_on))) if (!first.has(e.client_key)) first.set(e.client_key, e);
    const people = group("First recorded payment in these dates", [...first.values()].filter(e => inRange(e.occurred_on)).map(money).sort(newest));
    if (figure === "new_clients") return { title: "New clients", unit: "count", total: people.rows.length, groups: [people], note: x.new_clients.value == null ? x.new_clients.reason : "By first recorded payment, whether or not coaching has started." };
    return { title: "Cost per new client", unit: "cents", total: x.cac.value, groups: [...adGroups(), people], note: x.cac.value == null ? x.cac.reason : "Coaching ad spend ÷ " + people.rows.length + " new clients." };
  }
  if (figure === "churn") {
    if (!x.churn.month) return { title: "Monthly churn", unit: "rate", total: x.churn.value, groups: [], note: x.churn.value == null ? x.churn.reason : "Estimated from payments without coaching dates." };
    const last = monthEnd(x.churn.month + "-01"), opened = addDays(x.churn.month + "-01", -1), open = mrrOn(byClient, opened, today), mv = mrrMovement(byClient, open, mrrOn(byClient, last, today), opened, last, today);
    const gone = new Set(mv.left.map(l => l.client_key));
    const row = l => ({ name: l.name, client_key: l.client_key, date: l.ended, amount_cents: l.monthly_cents, note: "plan ended" });
    return { title: "Monthly churn", unit: "rate", total: x.churn.value, groups: [group("Left in " + x.churn.month, mv.left.map(row).sort(newest)), group("Stayed", [...open.on.values()].filter(p => !gone.has(p.client_key)).map(plan))], note: mv.left.length + " of the " + open.paying + " athletes paying when " + x.churn.month + " began did not renew within three weeks of their last paid day." };
  }
  if (figure === "trials") {
    const rows = d.periods.filter(p => p.is_trial && p.status === "active" && p.period_start <= today && p.period_end >= today).map(p => ({ name: p.client_name, client_key: p.client_key, date: p.period_start, until: p.period_end, amount_cents: null, note: "free trial" }));
    const have = new Set(rows.map(r => r.client_key));
    for (const s of d.subs) { const key = "a:" + s.athlete_id; if (s.status === "trialing" && !have.has(key)) { have.add(key); rows.push({ name: d.nameOf.get(String(s.athlete_id)) || "Athlete", client_key: key, date: null, amount_cents: null, note: "Whop trial" }); } }
    return { title: "Free trials", unit: "count", total: have.size, groups: [group("Running today", rows)], note: "Never counted as paying or as revenue." };
  }
  if (figure === "ad_spend") return { title: "Coaching ad spend", unit: "cents", total: x.ad_spend.value, groups: adGroups(), note: x.ad_spend.value == null ? x.ad_spend.reason : "With the 12% VAT on Meta ads. Campaigns of other businesses are never included." + (x.ad_spend.unrecorded || []).map(g => " The account ending in " + g.account_ref.slice(-4) + " is recorded only to " + g.recorded_to + ".").join("") };
  if (figure === "expenses") return { title: "Operating expenses", unit: "cents", total: x.expenses.value, groups: [expenseGroup()], note: x.expenses.value == null ? x.expenses.reason : "On the day they were paid." };
  if (figure === "prepaid") {
    const rows = [];
    for (const { period: p, net } of allocate(d.events.filter(e => e.occurred_on <= to), byClient).received.values()) {
      if (net <= 0 || p.period_end <= to) continue;
      const days = daysBetween(p.period_start, p.period_end) + 1, left = Math.min(days, daysBetween(to, p.period_end));
      rows.push({ name: p.client_name, client_key: p.client_key, date: p.period_start, until: p.period_end, amount_cents: Math.round(net * left / days), note: left + " of " + days + " days still to come" });
    }
    return { title: "Paid ahead", unit: "cents", total: sum(rows), groups: [group("Coaching still to deliver", rows.sort((a, b) => b.amount_cents - a.amount_cents))], note: "Already in the cash of the day it was paid. Not added to MRR." };
  }
  // The operating result, line by line. Costs carry a minus, so the lines add up to the result.
  const m = board.metrics, line = (name, cents, note) => ({ name, date: null, amount_cents: cents, note });
  const adjust = d.events.filter(e => e.kind === "adjustment" && inRange(e.occurred_on)).reduce((n, e) => n + e.amount_cents, 0);
  return { title: "Operating result", unit: "cents", total: x.result.value, groups: [group("Money in and out", [line("Cash collected", m.cash_collected.value), line("Refunds", -(m.refunds.value || 0)), adjust ? line("Adjustments", adjust) : null,
    line("Payment fees", -(m.fees.value || 0), x.result.fees_unknown ? "not recorded for " + x.result.fees_unknown + " payments" : null), line("Coaching ads", x.ad_spend.value == null ? null : -x.ad_spend.value, x.ad_spend.value == null ? "not recorded" : null), line("Operating expenses", x.expenses.value == null ? null : -x.expenses.value, x.expenses.value == null ? "not recorded" : null)].filter(Boolean))],
    note: x.result.value == null ? x.result.reason : "Cash collected minus the costs you recorded." };

  function expenseGroup() { return group("Expenses", d.expenses.filter(e => inRange(e.spent_on)).map(e => ({ name: e.description, date: e.spent_on, amount_cents: e.amount_cents, note: e.category })).sort(newest)); }
  function adGroups() {
    const rows = d.adSpend.filter(a => a.purpose === "coaching" && a.spent_to >= from && a.spent_from <= to), names = groupBy(rows, "campaign_key");
    const inside = a => { const s = a.spent_from > from ? a.spent_from : from, e = a.spent_to < to ? a.spent_to : to; return a.amount_cents * (daysBetween(s, e) + 1) / (daysBetween(a.spent_from, a.spent_to) + 1); };
    return [group("Coaching campaigns", [...names.values()].map(l => ({ name: l.at(-1).campaign, date: l.map(a => a.spent_from).sort()[0], until: l.map(a => a.spent_to).sort().at(-1), amount_cents: Math.round(sum(l, inside)), note: l.some(a => a.daily) ? "read from Meta" : "entered by hand" })).filter(r => r.amount_cents).sort((a, b) => b.amount_cents - a.amount_cents))];
  }
}
