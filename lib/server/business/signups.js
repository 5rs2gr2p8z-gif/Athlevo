/*
 * Athlevo Business workspace — everyone who registered, and how far each of them got (pure, no I/O).
 *
 * Six different things, never mixed:
 *   registered   an account exists. It says nothing about money.
 *   paid         money was received and recorded, on the day it arrived.
 *   scheduled    a paid coaching period starts on a later day.
 *   active       today is inside a paid coaching period. Only then does a person count in MRR.
 *   renewed      a further paid period began within three weeks of the one before.
 *   expired      the last paid day has passed: "between plans" for three weeks, "ended" after that.
 * An opened checkout is none of these. It is shown as an opened checkout and never as a payment method.
 */
import { monthlyRecurringCents, TIERS } from "../coachStudio/config.js";
import { allocate, automaticOn, groupBy, LATE_DAYS, paidPeriodOn } from "./metrics.js";
import { normName } from "./importer.js";
import { addDays, daysBetween, manilaDay } from "./dates.js";

const isPaid = p => !p.is_trial && p.price_cents !== 0;
const RUNNING = ["trialing", "active", "past_due", "canceling"];
const newestFirst = (a, b) => String(b.created_at || "").localeCompare(String(a.created_at || ""));
/** A checkout opened this long ago is no longer someone about to pay. */
export const AWAIT_DAYS = 30;
/** A checkout nobody finished: no trial began and nothing was paid. A page closed later was still not paid. */
export const isOpenedOnly = s => !s.first_paid_at && !s.trial_started_at && ["pending_checkout", "expired", "canceled"].includes(s.status) && s.kind !== "renewal";

/** status → which filter shows it. "awaiting" is about the money, so it is read from `payment`. */
export const FILTERS = Object.freeze({ all: () => true, awaiting: r => r.payment === "awaiting", starting: r => r.status === "scheduled", active: r => r.status === "active", trial: r => r.status === "trial" });

const programOf = (tier, billing, price_cents, from) => ({ tier: (TIERS[tier] && TIERS[tier].label) || null, billing_period: billing || null, price_cents: price_cents ?? null, from });

/**
 * One row for each registered athlete, newest first.
 * @param people   joinAccounts(): id, name, email, registered_at, profile, confirmed
 * @param coaches  Map athlete id → coach id, @param nameOf Map id → name
 * @param skip     client keys the founder marked as not a client (tests, staff)
 */
export function buildSignups({ people, periods, events, subs = [], leads = [], coaches = new Map(), nameOf = new Map(), skip = new Set(), today }) {
  const byClient = groupBy(periods, "client_key"), { received } = allocate(events, byClient);
  const paidBy = groupBy(events.filter(e => e.category === "coaching"), "client_key"), subsOf = groupBy(subs.map(s => ({ ...s, athlete_id: String(s.athlete_id) })), "athlete_id");
  const automatic = automaticOn(subs, today), leadOf = new Map(leads.filter(l => l.athlete_id).map(l => [String(l.athlete_id), l]));
  // Clients on a plan or waiting for one who are recorded by name or email only: they have no account to list.
  const no_account = [];
  for (const [key, list] of byClient) if (!key.startsWith("a:")) {
    const p = paidPeriodOn(list, today, today) || list.filter(x => isPaid(x) && x.status === "active" && x.period_start > today)[0];
    if (p) no_account.push({ client_key: key, name: p.client_name, from: p.period_start, to: p.period_end });
  }
  const unlinkedNames = new Set(no_account.map(x => normName(x.name)).filter(Boolean));

  const rows = [];
  for (const who of people) {
    const key = "a:" + who.id;
    if (skip.has(key)) continue;
    const list = (byClient.get(key) || []).filter(p => !p.voided_at), paid = list.filter(isPaid), mine = (subsOf.get(who.id) || []).slice().sort(newestFirst);
    const pays = (paidBy.get(key) || []).filter(e => e.kind === "payment").sort((a, b) => b.occurred_on.localeCompare(a.occurred_on)), lead = leadOf.get(who.id) || null;
    const now = paidPeriodOn(list, today, today);
    const next = paid.filter(p => p.period_start > today && p.status === "active").sort((a, b) => a.period_start.localeCompare(b.period_start))[0] || null;
    const past = paid.filter(p => p.period_start <= today).sort((a, b) => b.period_end.localeCompare(a.period_end))[0] || null;
    const trial = list.filter(p => p.is_trial && p.status === "active" && p.period_start <= today && p.period_end >= today)[0] || null;
    const live = mine.find(s => RUNNING.includes(s.status)) || null, whopTrial = live && !live.first_paid_at && (live.status === "trialing" || (live.status === "canceling" && manilaDay(live.trial_ends_at) >= today)) ? live : null;
    const opened = mine.find(isOpenedOnly) || null;
    const fresh = opened && daysBetween(manilaDay(opened.created_at) || today, today) <= AWAIT_DAYS;
    const plan = now || next || past, got = plan && received.get(plan.id), has = Boolean(got && got.net > 0);
    // The payments of the plan shown, else the newest one recorded for this person.
    const own = has ? [...new Map(got.events.filter(e => e.kind === "payment").map(e => [e.id, e])).values()].sort((a, b) => b.occurred_on.localeCompare(a.occurred_on)) : pays.slice(0, 1);

    let status, payment;
    if (now) { status = "active"; payment = has ? "paid" : "awaiting"; }
    else if (next) { status = has ? "scheduled" : "dates_only"; payment = has ? "paid" : "awaiting"; }
    else if (trial || whopTrial) { status = "trial"; payment = "trial"; }
    else if (past) {
      status = past.period_end >= today ? (past.status === "ended" ? "ended" : "paused") : past.renewal_status !== "not_renewing" && daysBetween(past.period_end, today) <= LATE_DAYS ? "between" : "ended";
      payment = fresh && manilaDay(opened.created_at) > past.period_start ? "awaiting" : has ? "paid" : "none";
    }
    else if (pays.length) { status = "no_dates"; payment = "paid"; }
    else if (lead && lead.paid_cents != null && !lead.settled_at) { status = "no_dates"; payment = "noted"; }
    else if (fresh) { status = "checkout"; payment = "awaiting"; }
    else { status = "registered"; payment = "none"; }

    const monthly = p => p && p.price_cents != null ? monthlyRecurringCents(p) || 0 : 0;
    rows.push({
      id: who.id, client_key: key, name: who.name || (who.email ? who.email.split("@")[0] : "No name yet"), email: who.email, registered_at: who.registered_at, registered_on: manilaDay(who.registered_at),
      profile: who.profile, confirmed: who.confirmed, status, payment,
      program: plan ? programOf(plan.tier, plan.billing_period, plan.price_cents, "plan") : trial ? programOf(trial.tier, null, 0, "trial") : live || opened ? programOf((live || opened).tier, (live || opened).billing_period, Number((live || opened).price_cents) || null, live ? "trial" : "checkout")
        : lead && (lead.tier || lead.billing_period) ? programOf(lead.tier, lead.billing_period, null, "lead") : null,
      paid_cents: own.length ? own.reduce((n, e) => n + e.amount_cents, 0) : null, paid_on: own.length ? own[0].occurred_on : null, method: own.length ? own[0].method || null : null, payments: pays.length,
      starts: plan ? plan.period_start : trial ? trial.period_start : null, ends: plan ? plan.period_end : trial ? trial.period_end : whopTrial ? manilaDay(whopTrial.trial_ends_at) : null,
      coach: coaches.has(who.id) ? nameOf.get(coaches.get(who.id)) || "Coach" : null,
      subscription: automatic.has(key) ? { kind: "automatic", on: manilaDay(live && live.current_period_end) } : live && live.first_paid_at ? { kind: live.status === "past_due" ? "failed" : "stopping", on: manilaDay(live.access_ends_at || live.current_period_end) }
        : whopTrial ? { kind: whopTrial.cancel_at_period_end || whopTrial.status === "canceling" ? "trial_stopping" : "trial", on: manilaDay(whopTrial.trial_ends_at) } : now || next ? { kind: "manual", on: null } : null,
      checkout: opened ? { on: manilaDay(opened.created_at), billing_period: opened.billing_period || null, open: opened.status === "pending_checkout", kind: opened.kind || "trial" } : null,
      mrr_cents: now ? monthly(now) : 0, later_mrr_cents: !now && next && has ? monthly(next) : 0,
      same_name: !now && !next && unlinkedNames.has(normName(who.name))
    });
  }
  rows.sort((a, b) => String(b.registered_at || "").localeCompare(String(a.registered_at || "")) || a.name.localeCompare(b.name));
  return { rows, no_account: no_account.sort((a, b) => String(a.name).localeCompare(String(b.name))) };
}

const PERIOD = { weekly: "weekly", monthly: "monthly", quarterly: "3-month", other: "" };
/** Everything recorded about one person, oldest first. Each line comes from one stored record. */
export function historyOf(who, { periods, events, subs = [], assignments = [], nameOf = new Map(), notes = [], today }) {
  const key = "a:" + who.id, out = [], add = (at, kind, text, x = {}) => { if (at) out.push({ at: String(at), kind, text, ...x }); };
  const mine = periods.filter(p => p.client_key === key && !p.voided_at).sort((a, b) => a.period_start.localeCompare(b.period_start)), money = events.filter(e => e.client_key === key).sort((a, b) => a.occurred_on.localeCompare(b.occurred_on));
  add(who.registered_at, "registered", who.profile ? "Registered" : "Registered, has not opened the app yet");
  for (const s of subs.filter(x => String(x.athlete_id) === who.id)) {
    const named = [PERIOD[s.billing_period], s.kind === "direct" ? "coaching" : s.kind === "renewal" ? "renewal" : "free trial"].filter(Boolean).join(" ");
    add(s.created_at, "checkout", `Opened a card checkout (${named})` + (isOpenedOnly(s) ? ", not completed" : ""));
    add(s.trial_started_at, "trial", "Free trial started on Whop");
    add(s.first_paid_at, "whop", "First card payment on Whop");
    add(s.last_payment_failed_at, "failed", "A card payment failed");
    add(s.canceled_at, "stopped", "Cancelled the Whop subscription");
    if (!isOpenedOnly(s)) add(s.ended_at, "stopped", "Whop subscription ended");
  }
  const { received } = allocate(events, groupBy(periods, "client_key"));
  mine.forEach(p => {
    const before = mine.filter(q => isPaid(q) && q.period_start < p.period_start).at(-1), length = PERIOD[p.billing_period] ? PERIOD[p.billing_period] + " " : "";
    if (p.period_start <= today) add(p.period_start, p.is_trial ? "trial" : "active", p.is_trial ? "Free trial began" : before ? daysBetween(before.period_end, p.period_start) <= LATE_DAYS ? `Renewed: ${length}coaching began` : `Came back: ${length}coaching began` : `Coaching began (${length.trim() || "own dates"})`);
    else add(p.period_start, "scheduled", p.is_trial ? "Free trial begins" : "Coaching begins", { later: true });
    if (p.period_end < today) add(p.period_end, "expired", p.is_trial ? "Free trial ended" : "Last paid day");
    else add(p.period_end, "expires", p.is_trial ? "Last day of the free trial" : "Last paid day", { later: true });
  });
  for (const e of money) add(e.occurred_on, e.kind === "payment" ? "paid" : e.kind, e.kind === "payment" ? "Paid" : e.kind === "refund" ? "Refunded" : "Adjustment", { amount_cents: e.amount_cents, method: e.method || null });
  for (const a of assignments) add(a.assigned_at, "coach", "Coach assigned: " + (nameOf.get(String(a.coach_id)) || "Coach"));
  for (const n of notes) add(n.created_at, "note", n.body || n.kind);
  // Within a day, what has a time comes first, in that order. Payments and coaching dates have only a day.
  const day = x => manilaDay(x.at) || "", timed = x => x.at.includes("T") ? 0 : 1, rank = { expired: 0, paid: 1 };
  out.sort((a, b) => day(a).localeCompare(day(b)) || timed(a) - timed(b) || (timed(a) ? (rank[a.kind] ?? 2) - (rank[b.kind] ?? 2) : Date.parse(a.at) - Date.parse(b.at)));
  return {
    timeline: out,
    payments: money.map(e => ({ date: e.occurred_on, kind: e.kind, amount_cents: e.amount_cents, method: e.method || null, reference: e.reference || null, source: e.source })).reverse(),
    periods: mine.map(p => { const got = received.get(p.id); return { from: p.period_start, to: p.period_end, tier: (TIERS[p.tier] && TIERS[p.tier].label) || null, billing_period: p.billing_period, price_cents: p.price_cents, is_trial: p.is_trial, received_cents: got ? got.net : 0,
      state: p.status === "paused" || p.status === "ended" ? p.status : p.period_end < today ? "expired" : p.period_start > today ? "scheduled" : "active" }; }).reverse()
  };
}

/**
 * Clients who bought again. A renewal is a further paid period that began within three weeks of the one
 * before; after a longer gap the client came back. One payment that covers several periods renews once.
 * It belongs to the day its payment arrived, or to its first day when no payment is recorded.
 */
export function renewalsBetween({ periods, events }, from, to) {
  const byClient = groupBy(periods, "client_key"), { received } = allocate(events, byClient), rows = [];
  for (const [key, all] of byClient) {
    const list = all.filter(isPaid).sort((a, b) => a.period_start.localeCompare(b.period_start));
    list.forEach((p, i) => {
      const before = list[i - 1];
      if (!before) return;
      const ids = x => (received.get(x.id) || { events: [] }).events.filter(e => e.kind === "payment"), own = ids(p);
      if (own.length && own.every(e => ids(before).some(b => b.id === e.id))) return;
      // The same time recorded twice, by hand and in Coach Studio, is not a second purchase.
      if (!own.length && daysBetween(p.period_start, before.period_end) > 14) return;
      const on = own.length ? own.map(e => e.occurred_on).sort()[0] : p.period_start;
      if (on < from || on > to) return;
      rows.push({ client_key: key, name: p.client_name, on, starts: p.period_start, ends: p.period_end, before: before.period_end, late: daysBetween(before.period_end, p.period_start), renewed: daysBetween(before.period_end, p.period_start) <= LATE_DAYS,
        paid_cents: own.reduce((n, e) => n + e.amount_cents, 0), recorded: own.length > 0 });
    });
  }
  return rows.sort((a, b) => b.on.localeCompare(a.on) || String(a.name).localeCompare(String(b.name)));
}

/** What happened today and what is coming up: always about today, whichever dates the page shows. */
export function buildPulse({ rows, periods, events, renewals, today }) {
  const week = addDays(today, -6), soon = addDays(today, 7), pays = events.filter(e => e.kind === "payment"), sum = l => l.reduce((n, e) => n + e.amount_cents, 0);
  const paidToday = pays.filter(e => e.occurred_on === today), paidWeek = pays.filter(e => e.occurred_on >= week && e.occurred_on <= today);
  const starting = rows.starting.filter(w => w.starts <= soon), ending = renewals.filter(c => c.ends <= soon), renewed = renewalsBetween({ periods, events }, week, today).filter(r => r.renewed);
  const awaiting = rows.people.filter(FILTERS.awaiting);
  return {
    today, week_from: week,
    registered: { today: rows.people.filter(r => r.registered_on === today).length, week: rows.people.filter(r => r.registered_on >= week && r.registered_on <= today).length },
    paid: { today: paidToday.length, today_cents: sum(paidToday), week: paidWeek.length, week_cents: sum(paidWeek) },
    starting: { count: starting.length, names: starting.map(w => ({ name: w.name, on: w.starts })) },
    renewed: { count: renewed.length, cents: renewed.reduce((n, r) => n + r.paid_cents, 0) },
    ending: { count: ending.length, cents: ending.reduce((n, c) => n + (c.price_cents || 0), 0), names: ending.map(c => ({ name: c.name, on: c.ends })) },
    awaiting: { count: awaiting.length, names: awaiting.map(r => ({ name: r.name, on: r.checkout && r.status === "checkout" ? r.checkout.on : r.starts })) }
  };
}
