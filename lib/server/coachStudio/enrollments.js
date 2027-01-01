/*
 * Coach Studio — enrollments, renewals and business metrics (pure, no I/O).
 *
 * Source of truth, in order:
 *   1. coaching_enrollments rows (recorded by the founder/admin in Coach Studio);
 *   2. otherwise, a paid row in plan_signups for the athlete's email, read as an INFERRED
 *      enrollment (marked inferred: true everywhere it is shown). Nothing is written back.
 * Existing subscriptions/payment rows are never modified, and no athlete's price or access
 * changes because of anything computed here.
 */

import {
  PRODUCT_TIER, TIERS, NON_RENEWAL_REASONS, monthlyRecurringCents, defaultSettings, OFFERS, LEGACY_ARRANGEMENTS, listPriceCents
} from "./config.js";
import { dateKeyIn, daysBetween, addDays, enrollmentState, isTrialEnrollment } from "./engine.js";

function plainDate(v) {
  const k = String(v || "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(k) ? k : null;
}

export function billingPeriodFromDays(days) {
  const d = Number(days);
  if (!Number.isFinite(d)) return "other";
  if (d === 7) return "weekly";
  if (d >= 28 && d <= 31) return "monthly";
  if (d >= 84 && d <= 93) return "quarterly";
  return "other";
}

/** A paid plan_signups row → read-only inferred enrollment. Refunded rows are ignored. */
export function inferEnrollmentFromSignup(row, athleteId) {
  if (!row || row.status !== "paid") return null;
  const start = dateKeyIn(row.paid_at);
  const end = dateKeyIn(row.paid_through);
  if (!start || !end) return null;
  const product = OFFERS.product(row.product_id);
  const paid = Number(row.amount_cents) || null;
  // The payment row says what was sold (since 2026-12-16 its metadata carries the tier, period and
  // list price). Older rows are read from the catalog by product id and amount.
  const offer = row.metadata && row.metadata.offer || null;
  const discounted = Boolean(row.partner_code || (row.metadata && row.metadata.partner_code));
  const percent = Number(row.metadata && row.metadata.discount_percent);
  const listPaid = offer && Number.isFinite(offer.list_price_cents) ? offer.list_price_cents
    : discounted && Number.isFinite(percent)
      ? (OFFERS.knownPrices(row.product_id).find(c => Math.round(c * (100 - percent) / 100) === paid) ?? paid)
      : paid;
  const cls = product ? OFFERS.classifyPayment(row.product_id, listPaid, {}) : null;
  const legacy = cls ? cls.legacy : true;
  const legacyKey = cls && cls.legacyKey || null;
  return {
    id: "signup:" + row.id,
    athlete_id: athleteId,
    tier: product ? product.tier : null,
    billing_period: product ? product.period : billingPeriodFromDays(row.entitlement_days),
    price_cents: paid,
    list_price_cents: product ? listPriceCents(product.tier, product.period) : null,
    currency: row.currency || "PHP",
    is_legacy_pricing: legacy,
    legacy_arrangement: legacyKey || (legacy ? "unrecognised_product" : null),
    entitlements_note: legacyKey && LEGACY_ARRANGEMENTS[legacyKey] ? LEGACY_ARRANGEMENTS[legacyKey].note : null,
    discounted,
    period_start: start,
    period_end: end,
    status: "active",
    renewal_status: "upcoming",
    non_renewal_reason: null,
    source: "plan_signup",
    source_ref: String(row.id),
    product_id: row.product_id,
    inferred: true
  };
}

/**
 * The athlete's current enrollment plus history. Stored rows win over payments; a payment that a
 * stored row already references (source_ref) is not shown twice.
 */
export function resolveEnrollments(stored, signups, athleteId, today) {
  const rows = (Array.isArray(stored) ? stored : []).filter(r => r && String(r.athlete_id) === String(athleteId))
    .map(r => ({ ...r, inferred: false }));
  const referenced = new Set(rows.filter(r => r.source === "plan_signup" && r.source_ref).map(r => String(r.source_ref)));
  const inferred = (Array.isArray(signups) ? signups : [])
    .filter(s => !referenced.has(String(s.id)))
    .map(s => inferEnrollmentFromSignup(s, athleteId)).filter(Boolean);
  const all = [...rows, ...inferred].sort((a, b) =>
    String(b.period_end).localeCompare(String(a.period_end)) || String(b.period_start).localeCompare(String(a.period_start)));
  // Current = the stored row covering today, else the latest stored row, else the latest payment.
  const covering = rows.filter(r => r.period_start <= today && r.period_end >= today)
    .sort((a, b) => String(b.period_start).localeCompare(String(a.period_start)))[0];
  const latestStored = rows.slice().sort((a, b) => String(b.period_end).localeCompare(String(a.period_end)))[0];
  const current = covering || latestStored || inferred.sort((a, b) => String(b.period_end).localeCompare(String(a.period_end)))[0] || null;
  return { current, history: all };
}

export const RENEWAL_BUCKETS = Object.freeze([
  { key: "14", label: "Within 14 days" },
  { key: "7", label: "Within 7 days" },
  { key: "3", label: "Within 3 days" },
  { key: "today", label: "Expiring today" },
  { key: "expired", label: "Recently expired" }
]);

export { isTrialEnrollment };

/**
 * Monthly renewal cohort: enrollments whose period ended in [monthStart, monthEnd] (and before
 * today). Renewed = marked renewed, or the athlete has a later enrollment starting within 14 days
 * of the end. Not renewed = marked not renewing, or ended more than `recently_expired_days` ago
 * with no renewal. Anything still being decided is "pending" and left out of the rate.
 */
export function renewalCohort(allEnrollments, monthStart, monthEnd, today, settings) {
  const s = settings || defaultSettings();
  const byAthlete = new Map();
  for (const e of allEnrollments) {
    const k = String(e.athlete_id);
    if (!byAthlete.has(k)) byAthlete.set(k, []);
    byAthlete.get(k).push(e);
  }
  const out = { eligible: 0, renewed: 0, not_renewed: 0, pending: 0, reasons: {} };
  for (const e of allEnrollments) {
    const end = plainDate(e.period_end);
    if (!end || end < monthStart || end > monthEnd || end >= today) continue;
    if (e.renewal_status === "paused" || e.status === "paused") continue;
    const later = (byAthlete.get(String(e.athlete_id)) || []).some(o => o !== e &&
      plainDate(o.period_start) > plainDate(e.period_start) &&
      daysBetween(end, o.period_start) <= 14);
    if (e.renewal_status === "renewed" || later) { out.eligible++; out.renewed++; continue; }
    if (e.renewal_status === "not_renewing" || daysBetween(end, today) > s.recently_expired_days) {
      out.eligible++; out.not_renewed++;
      const r = e.non_renewal_reason || "not_provided";
      out.reasons[r] = (out.reasons[r] || 0) + 1;
      continue;
    }
    out.pending++;
  }
  out.rate = out.eligible ? out.renewed / out.eligible : null;
  return out;
}

function monthBounds(today, offset = 0) {
  const [y, m] = today.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 + offset, 1));
  const last = new Date(Date.UTC(y, m + offset, 0));
  return { start: first.toISOString().slice(0, 10), end: last.toISOString().slice(0, 10), label: first.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" }) };
}

/**
 * Business metrics for the admin dashboard. `athletes` are evaluated directory rows
 * ({ id, coach_id, enrollment, history, evaluation }). `payments` are plan_signups rows.
 * Metrics that the data cannot support yet are returned with value null and a reason.
 */
export function buildBusinessMetrics({ athletes, payments, checkins, actions, today, settings, includeFinancial }) {
  const s = settings || defaultSettings();
  const list = Array.isArray(athletes) ? athletes : [];
  // A free trial is not a subscription: it is neither revenue nor, when it ends unpaid, a lost client.
  const allEnrollments = list.flatMap(a => a.history || []).filter(e => !isTrialEnrollment(e));
  const active = list.filter(a => a.enrollment && enrollmentState(a.enrollment, today, s).state === "active");
  const metrics = {};

  metrics.active_athletes = { value: active.length, definition: "Athletes with a coaching enrollment (recorded, or read from a paid sign-up) that covers today. Athletes you coach without an Athlevo account are not here: Business counts them too." };
  const firstStart = a => (a.history || []).map(e => e.period_start).filter(Boolean).sort()[0];
  const newOnes = list.filter(a => { const f = firstStart(a); return f && daysBetween(f, today) >= 0 && daysBetween(f, today) < 30; });
  metrics.new_athletes = { value: newOnes.length, definition: "Athletes whose first enrollment started in the last 30 days." };
  metrics.needs_attention = { value: list.filter(a => ["red", "amber"].includes(a.evaluation.attention.level)).length, definition: "Athletes with an urgent (red) or needs-attention (amber) indicator." };
  metrics.urgent = { value: list.filter(a => a.evaluation.attention.level === "red").length };
  metrics.unreviewed_reports = { value: list.reduce((n, a) => n + (a.evaluation.facts.unreviewed_reports || 0), 0), definition: "Training reports from the last 14 days not yet reviewed by a coach (or changed since review)." };
  metrics.outstanding_checkins = {
    value: list.filter(a => a.evaluation.candidates.some(c => c.rule_key === "checkin_overdue" || c.rule_key === "followup_overdue")).length,
    definition: "Athletes whose personal check-in or follow-up is past due for their tier commitment."
  };
  metrics.upcoming_expirations = {
    value: list.filter(a => { const r = a.evaluation.facts.renewal; return r && r.bucket && r.bucket !== "expired" && !["renewed", "not_renewing", "paused"].includes(r.status); }).length,
    definition: `Enrollments ending within ${s.renewal_window_days} days with no renewal decision yet.`
  };

  const thisMonth = monthBounds(today, 0);
  const lastMonth = monthBounds(today, -1);
  const cohortNow = renewalCohort(allEnrollments, thisMonth.start, thisMonth.end, today, s);
  const cohortPrev = renewalCohort(allEnrollments, lastMonth.start, lastMonth.end, today, s);
  const rateMetric = (c, label) => c.eligible
    ? { value: c.rate, period: label, cohort: c, definition: "Renewed ÷ enrollments that ended in the month and have a known outcome. Pending decisions are excluded." }
    : { value: null, period: label, cohort: c, unavailable: "No enrollment with a known outcome ended in this month yet." };
  metrics.renewal_rate = rateMetric(cohortNow, thisMonth.label);
  metrics.renewal_rate_previous = rateMetric(cohortPrev, lastMonth.label);
  metrics.churn_rate = cohortNow.eligible
    ? { value: 1 - cohortNow.rate, period: thisMonth.label, definition: "Not renewed ÷ the same monthly renewal cohort." }
    : { value: null, period: thisMonth.label, unavailable: "No enrollment with a known outcome ended in this month yet." };

  // Distribution
  const byTier = {};
  const byCoach = {};
  for (const a of active) {
    const t = a.enrollment.tier || "unknown";
    byTier[t] = (byTier[t] || 0) + 1;
  }
  for (const a of list) {
    const k = a.coach_id || "unassigned";
    if (!byCoach[k]) byCoach[k] = { coach_id: a.coach_id || null, coach_name: a.coach_name || "Unassigned", athletes: 0, paying: 0, trial: 0, free: 0, ended: 0, without_plan: 0, urgent: 0, needs_attention: 0, open_actions: 0, overdue_checkins: 0 };
    byCoach[k].athletes++;
    const group = membershipOf(a.billing);
    if (group) byCoach[k][group]++;
    if (a.evaluation.facts && a.evaluation.facts.plan_missing) byCoach[k].without_plan++;
    if (a.evaluation.attention.level === "red") byCoach[k].urgent++;
    if (a.evaluation.attention.level === "amber") byCoach[k].needs_attention++;
    if (a.evaluation.candidates.some(c => c.rule_key === "checkin_overdue")) byCoach[k].overdue_checkins++;
  }
  for (const act of Array.isArray(actions) ? actions : []) {
    if (act.status === "resolved") continue;
    const a = list.find(x => String(x.id) === String(act.athlete_id));
    const k = (a && a.coach_id) || "unassigned";
    if (byCoach[k]) byCoach[k].open_actions++;
  }
  metrics.tier_distribution = { value: byTier, definition: "Active athletes by coaching tier." };
  metrics.coach_distribution = { value: Object.values(byCoach), definition: "Athletes in scope by assigned coach, with their current workload." };

  // Onboarding completion: athletes whose onboarding window has finished in the last 60 days.
  const finished = list.filter(a => {
    const o = a.evaluation.onboarding;
    if (!o || !o.start_date) return false;
    const age = daysBetween(o.start_date, today);
    return age >= s.onboarding_window_days && age <= 60;
  });
  metrics.onboarding_completion = finished.length
    ? { value: finished.filter(a => a.evaluation.onboarding.complete).length / finished.length, sample: finished.length,
        definition: `Share of athletes who started in the last 60 days, past their first ${s.onboarding_window_days} days, with every onboarding milestone complete.` }
    : { value: null, unavailable: "No athlete has finished their first week in the last 60 days yet." };

  // Check-in completion: scheduled check-ins due in the last 30 days.
  const due = (Array.isArray(checkins) ? checkins : []).filter(c => c.due_on && c.due_on <= today && daysBetween(c.due_on, today) <= 30 && c.status !== "cancelled");
  metrics.checkin_completion = due.length
    ? { value: due.filter(c => c.status === "completed").length / due.length, sample: due.length, definition: "Scheduled check-ins and follow-ups due in the last 30 days that were completed." }
    : { value: null, unavailable: "No scheduled check-ins were due in the last 30 days. Coach Studio starts measuring from the first one." };

  metrics.unresolved_concerns = {
    value: (Array.isArray(actions) ? actions : []).filter(a => a.status !== "resolved" && a.attention_level === "red").length +
      (Array.isArray(checkins) ? checkins : []).filter(c => c.concern_level === "serious" && !c.concern_resolved_at).length,
    definition: "Open urgent actions (pain, serious complaints) plus serious concerns not yet marked resolved."
  };

  // Average observed subscription duration (months), across athletes with any enrollment history.
  const tenures = list.filter(a => (a.history || []).length).map(a => {
    const first = firstStart(a);
    const last = (a.history || []).map(e => e.period_end).filter(Boolean).sort().pop();
    const end = last && last < today ? last : today;
    return Math.max(0, daysBetween(first, end)) / 30.44;
  });
  metrics.average_duration = tenures.length
    ? { value: tenures.reduce((x, y) => x + y, 0) / tenures.length, sample: tenures.length,
        definition: "Average months from first enrollment to the latest period end (or today if still active). Observed so far, not a lifetime estimate." }
    : { value: null, unavailable: "No enrollment history yet." };

  // Cancellation reasons (all time, recorded by coaches).
  const reasons = {};
  for (const e of allEnrollments) {
    if (e.renewal_status !== "not_renewing") continue;
    const r = e.non_renewal_reason || "not_provided";
    reasons[r] = (reasons[r] || 0) + 1;
  }
  metrics.cancellation_reasons = {
    value: Object.entries(reasons).map(([key, count]) => ({ key, label: NON_RENEWAL_REASONS[key] || key, count })).sort((a, b) => b.count - a.count),
    definition: "Reasons recorded when an athlete is marked not renewing."
  };

  if (includeFinancial) {
    let mrr = 0, renewedWithoutPeriod = 0, inferredCount = 0, unknownPrice = 0, legacyMrr = 0, legacyCount = 0, listMrr = 0;
    const byTierRevenue = {};
    const byArrangement = {};
    for (const a of active) {
      if (a.enrollment.status === "paused" || a.enrollment.renewal_status === "paused" || isTrialEnrollment(a.enrollment)) continue;
      // Marked renewed, but the next period was never recorded: nothing covers today.
      if (String(a.enrollment.period_end) < today) { renewedWithoutPeriod++; continue; }
      const m = monthlyRecurringCents(a.enrollment);
      if (m == null) { unknownPrice++; continue; }
      mrr += m;
      if (a.enrollment.inferred) inferredCount++;
      const t = a.enrollment.tier || "unknown";
      byTierRevenue[t] = (byTierRevenue[t] || 0) + m;
      // What the same athletes would be worth at today's list prices (for comparison only:
      // existing arrangements are never re-priced).
      const list = listPriceCents(a.enrollment.tier, a.enrollment.billing_period);
      if (list != null) listMrr += monthlyRecurringCents({ ...a.enrollment, price_cents: list });
      if (a.enrollment.is_legacy_pricing) {
        legacyCount++; legacyMrr += m;
        const k = a.enrollment.legacy_arrangement || "unnamed";
        byArrangement[k] = (byArrangement[k] || 0) + 1;
      }
    }
    metrics.mrr = {
      value_cents: mrr, inferred_count: inferredCount, renewed_without_period: renewedWithoutPeriod, unknown_price_count: unknownPrice,
      definition: "Sum of each active, unpaused enrollment's price per month. Quarterly prices are divided by 3. Free trials are left out. This is recurring value, not cash received. Only athletes with an Athlevo account are here, so it is lower than the company MRR in Business."
    };
    metrics.revenue_by_tier = { value_cents: byTierRevenue, definition: "Monthly recurring revenue split by coaching tier (the coaching delivered, not the price paid)." };
    metrics.legacy_arrangements = {
      count: legacyCount, mrr_cents: legacyMrr, list_price_mrr_cents: listMrr,
      by_arrangement: Object.entries(byArrangement).map(([key, count]) => ({ key, label: (LEGACY_ARRANGEMENTS[key] || {}).label || (key === "unnamed" ? "Unnamed legacy price" : key), count })),
      definition: "Active athletes on an earlier price or a discontinued offer, kept as agreed. The list-price figure is what all active athletes would be worth at today's prices, for comparison only."
    };
    const paidThisMonth = (Array.isArray(payments) ? payments : []).filter(p => p.status === "paid" && dateKeyIn(p.paid_at) >= thisMonth.start && dateKeyIn(p.paid_at) <= thisMonth.end);
    metrics.cash_collected = {
      value_cents: paidThisMonth.reduce((n, p) => n + (Number(p.amount_cents) || 0), 0), count: paidThisMonth.length, period: thisMonth.label,
      definition: "Upfront payments received this month through public checkout (plan_signups). Manual or GCash payments recorded elsewhere are not included."
    };
  }
  metrics.lifetime_value = { value: null, unavailable: "Not shown: lifetime value would be an estimate, and Coach Studio only reports observed data." };
  return metrics;
}

/**
 * One athlete's billing state, kept apart from their coach (roster) and their coaching records:
 *   manual       paid coaching recorded by hand (GCash, bank transfer) and still running
 *   whop         billed automatically by Whop (paid, renewing, or a failed payment being retried)
 *   trial        in a Whop free trial
 *   expired      had paid coaching or a subscription, now ended
 *   unpaid       no paid coaching: the free app (an automatic roster entry grants nothing)
 * An opened checkout that was never finished changes neither the state nor the method: it is listed apart.
 * A pending or authorised renewal of a manual client is reported with the manual state.
 */
export function billingState({ account, subscriptions = [], enrollments = [], today, nowMs = Date.now() }) {
  const live = ["trialing", "active", "past_due", "canceling"];
  const subs = subscriptions.slice().sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  const sub = subs.find(s => live.includes(s.status)) || null;
  const renewal = subs.find(s => s.kind === "renewal" && s.status === "pending_checkout") || null;
  const manual = enrollments.filter(e => e.source !== "whop").sort((a, b) => String(b.period_end).localeCompare(String(a.period_end)));
  const manualNow = manual.find(e => e.status !== "ended" && String(e.period_start) <= today && String(e.period_end) >= today)
    || manual.find(e => e.status !== "ended" && String(e.period_start) > today) || null;
  const ended = subs.find(s => ["canceled", "expired"].includes(s.status) && s.first_paid_at) || (manual.length && !manualNow ? manual[0] : null);
  // How they pay comes from what is confirmed: a running subscription, a recorded period, or the last thing they
  // had. The stored billing mode changes as soon as someone opens a card checkout, so it says nothing about that.
  const method = sub ? "whop" : manualNow || (account && account.legacy_protected && !ended) ? "manual" : ended ? (ended.first_paid_at ? "whop" : "manual") : account && account.legacy_protected ? "manual" : "none";
  const opened = subs.find(s => s.status === "pending_checkout" && s.kind !== "renewal" && !s.first_paid_at && !s.trial_started_at) || null;
  // Calendar dates as they are; timestamps as the Manila calendar date (UTC+8, no daylight saving).
  const date = v => {
    if (!v) return null;
    const t = String(v);
    if (t.length <= 10) return t;
    const ms = Date.parse(t);
    return Number.isFinite(ms) ? new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10) : t.slice(0, 10);
  };
  const subView = sub ? { status: sub.status, kind: sub.kind || "trial", tier: sub.tier, billing_period: sub.billing_period, price_cents: sub.price_cents,
    trial_ends_at: sub.trial_ends_at, current_period_end: sub.current_period_end, cancel_at_period_end: Boolean(sub.cancel_at_period_end), access_ends_at: sub.access_ends_at } : null;
  const renewalView = renewal ? { authorized: Boolean(renewal.renewal_authorized_at), first_charge_at: renewal.renewal_first_charge_at,
    tier: renewal.tier, billing_period: renewal.billing_period, price_cents: renewal.price_cents, checkout_ref: renewal.checkout_ref, athlete_chooses: Boolean(renewal.renewal_period_choice) } : null;
  let state, label, detail = null;
  if (sub && sub.status === "trialing" || (sub && sub.status === "canceling" && !sub.first_paid_at)) {
    state = "trial"; label = "Free trial";
    detail = sub.cancel_at_period_end ? `Cancelled · ends ${date(sub.trial_ends_at)} without a charge` : `First charge ${date(sub.trial_ends_at)}`;
  } else if (sub) {
    state = "whop"; label = "Whop subscription";
    detail = sub.status === "past_due" ? "Payment failed · Whop is retrying"
      : sub.cancel_at_period_end ? `Cancelled · active until ${date(sub.access_ends_at || sub.current_period_end)}` : `Renews ${date(sub.current_period_end)}`;
  } else if (manualNow && manualNow.is_trial) {
    state = "trial"; label = "Free trial (manual)";
    detail = `Ends ${date(manualNow.period_end)}` + (renewalView ? (renewalView.authorized ? ` · Whop billing authorised, first charge ${date(renewalView.first_charge_at)}` : " · Whop link sent, not yet authorised") : "");
  } else if (manualNow) {
    state = "manual"; label = "Manual subscription";
    detail = (String(manualNow.period_start) > today ? `Starts ${date(manualNow.period_start)} · paid until ${date(manualNow.period_end)}` : `Paid until ${date(manualNow.period_end)}`) + (renewalView ? (renewalView.authorized ? ` · Whop renewal set up, first charge ${date(renewalView.first_charge_at)}` : " · renewal link sent, not yet authorised") : "");
  } else if (ended && ended.is_trial) {
    state = "expired"; label = "Trial ended";
    detail = `Ended ${date(ended.period_end)}` + (renewalView ? (renewalView.authorized ? " · Whop billing authorised" : " · Whop link sent") : "");
  } else if (ended) {
    state = "expired"; label = "Expired";
    detail = ended.period_end ? `Ended ${date(ended.period_end)}` : `Ended ${date(ended.ended_at || ended.access_ends_at)}`;
    if (renewalView) detail += renewalView.authorized ? " · Whop renewal set up" : " · renewal link sent";
  } else if (account && account.legacy_protected) {
    // A confirmed manual client whose payment and dates are not recorded yet: never offered the trial.
    state = "manual_pending"; label = "Manual · not recorded";
    detail = "Protected from the free trial. Record the payment and coaching dates.";
  } else {
    state = "unpaid"; label = "Free app";
  }
  const trialEnr = manual.find(e => e.is_trial) || null;
  const manualTrial = trialEnr ? { period_start: trialEnr.period_start, period_end: trialEnr.period_end, running: trialEnr === manualNow } : null;
  const checkout = opened && !sub ? { opened_on: date(opened.created_at), kind: opened.kind || "trial", billing_period: opened.billing_period } : null;
  // whop_mode: the database still treats this account as billed by Whop, so it refuses a renewal link for now.
  return { state, label, detail, method, checkout, whop_mode: Boolean(account && account.billing_mode === "whop_managed"), subscription: subView, renewal: renewalView, manual_trial: manualTrial, now: nowMs };
}

/** The four groups a coach works with. A confirmed manual client whose dates are missing counts as paying. */
export function membershipOf(billing) {
  const s = billing && billing.state;
  return ["whop", "manual", "manual_pending"].includes(s) ? "paying" : s === "trial" ? "trial" : s === "expired" ? "ended" : s === "unpaid" ? "free" : null;
}

export function tierLabel(tier) {
  return (TIERS[tier] && TIERS[tier].label) || "Unknown";
}

export { addDays };
