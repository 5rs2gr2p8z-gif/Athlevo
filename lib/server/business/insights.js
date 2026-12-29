/*
 * Athlevo Business workspace — what the founder's dashboard says about the numbers (pure, no I/O).
 *
 * metrics.js works the figures out; nothing here changes one. This file compares them with the period
 * before, says which of them rest on incomplete records, and answers the four questions the dashboard
 * opens with. A figure whose inputs are missing is null with a reason, never zero.
 *
 * The usual gap: a payment from a client whose coaching dates were never recorded. It counts as cash,
 * but the client is absent from MRR, paying clients and churn. Those figures are then "recorded" ones,
 * and no growth or churn is worked out from them.
 */
import { allocate, cashBetween, groupBy, isAnonymous, LATE_DAYS, mrrMovement, mrrOn, paidPeriodOn } from "./metrics.js";
import { buildEstimates, VALUE_DAYS } from "./estimates.js";
import { addDays, addMonths, daysBetween, monthEnd, monthsBetween, monthStart } from "./dates.js";

/** A payment with no coaching dates is taken to cover at least this many days (the shortest usual plan month). */
export const COVER_DAYS = 28;
/** Someone who pays in the first months of the records may be an older client, so nobody is called new yet. */
export const SETTLING_DAYS = 90;
/** A new client gets this long to pay again, longer than a three-month plan, before counting as not returning. */
export const RETURN_DAYS = 100;
export const MIN_COHORT = 10;
/** Ad spend must cover this share of the days before a cost per client is worked out. */
export const SPEND_COVER = 0.9;
/** Spend without a decision may be this share of the coaching spend before cost figures wait for it. */
export const UNDECIDED_SHARE = 0.05;
const HISTORY_MONTHS = 12;

const missing = reason => ({ value: null, basis: "unavailable", reason });
const plural = (n, one, more) => n + " " + (n === 1 ? one : more || one + "s");
export { isAnonymous };

/** The stretch a range is compared with: the same days one or more months earlier, else the same number of days just before. */
export function priorRange(from, to) {
  if (from === monthStart(from)) {
    const n = monthsBetween(from, to).length, start = addMonths(from, -n);
    return { from: start, to: to === monthEnd(to) ? addDays(from, -1) : addMonths(to, -n) };
  }
  const days = daysBetween(from, to) + 1;
  return { from: addDays(from, -days), to: addDays(from, -1) };
}

/** Share of the days in [from, to] that a recorded cost covers. */
export function coveredShare(rows, from, to) {
  const days = new Set();
  for (const r of rows) for (let d = r.spent_from > from ? r.spent_from : from; d <= r.spent_to && d <= to; d = addDays(d, 1)) days.add(d);
  return days.size / (daysBetween(from, to) + 1);
}

export function buildInsights({ dashboard, periods, events, adSpend = [], adRuns = [], adGaps = [], undecided = [], expenses = [], leads = [], today, judgedOn = today }) {
  const { from, to } = dashboard.range, m = dashboard.metrics;
  const byClient = groupBy(periods, "client_key");
  const coaching = events.filter(e => e.category === "coaching");
  const paid = coaching.filter(e => e.kind === "payment").sort((a, b) => a.occurred_on.localeCompare(b.occurred_on));
  const start = events.reduce((d, e) => !d || e.occurred_on < d ? e.occurred_on : d, null);
  const { received, loose: left } = allocate(events, byClient), loose = left.filter(e => e.kind === "payment");

  /** Clients who had paid by `day`, not long before, and whose coaching dates are nowhere recorded. */
  const unrecordedOn = day => {
    const rows = loose.filter(e => e.occurred_on <= day && daysBetween(e.occurred_on, day) < COVER_DAYS && !paidPeriodOn(byClient.get(e.client_key) || [], day, today));
    const people = new Map();
    for (const e of rows) people.set(isAnonymous(e.client_key) ? e.id : e.client_key, e);
    return [...people.values()].map(e => ({ client_key: e.client_key, name: e.client_name, paid_on: e.occurred_on, amount_cents: e.amount_cents })).sort((a, b) => b.paid_on.localeCompare(a.paid_on));
  };
  const known = day => Boolean(start) && day >= start;

  /* ── Compared with the period before. MRR and clients are a level, so they compare with the day before the range. ── */
  const prior = priorRange(from, to);
  const before = cashBetween(events, prior.from, prior.to);
  const comparable = known(prior.from);
  const cash = m.cash_collected.value;
  const cashGrowth = cash == null ? missing(m.cash_collected.reason)
    : !comparable ? missing("The payment records do not go back far enough to compare.")
    : !before.gross ? missing("No payment is recorded in the period before.")
    : { value: cash / before.gross - 1, basis: "actual", prior_cents: before.gross };

  const gapsNow = unrecordedOn(to), gapsThen = unrecordedOn(addDays(from, -1)), then = mrrOn(byClient, addDays(from, -1), today);
  const why = "Coaching dates are missing for clients who paid, so a change could come from the records and not from the business.";
  const compare = (value, old) => value == null ? missing(m.mrr.reason) : gapsNow.length || gapsThen.length || !known(addDays(from, -1)) ? missing(why) : { value: old ? value / old - 1 : null, basis: "actual", prior: old };

  /* ── New and returning clients, from who paid ── */
  const firstPaid = new Map();
  for (const e of paid) if (!isAnonymous(e.client_key) && !firstPaid.has(e.client_key)) firstPaid.set(e.client_key, e.occurred_on);
  const countNewFrom = start ? addDays(start, SETTLING_DAYS) : null;
  const newIn = (f, t) => !countNewFrom || f < countNewFrom ? null : [...firstPaid.values()].filter(d => d >= f && d <= t).length;
  const nameless = (f, t) => paid.filter(e => isAnonymous(e.client_key) && e.occurred_on >= f && e.occurred_on <= t).length;
  const returningCash = (f, t) => paid.filter(e => e.occurred_on >= f && e.occurred_on <= t && firstPaid.get(e.client_key) < e.occurred_on).reduce((n, e) => n + e.amount_cents, 0);
  const fresh = newIn(from, to), freshBefore = comparable ? newIn(prior.from, prior.to) : null;
  const newClients = !paid.length ? missing("No payment is recorded yet.")
    : fresh == null ? missing("The first " + SETTLING_DAYS + " days of the records are left out: someone who paid then may already have been a client.")
    : { value: fresh, basis: "estimated", prior: freshBefore, nameless: nameless(from, to) };

  const cohort = [...firstPaid].filter(([, d]) => countNewFrom && d >= countNewFrom && daysBetween(d, today) >= RETURN_DAYS);
  const back = cohort.filter(([key, d]) => paid.some(e => e.client_key === key && e.occurred_on > d && daysBetween(d, e.occurred_on) <= RETURN_DAYS));
  const secondPayment = cohort.length < MIN_COHORT ? missing("Needs at least " + MIN_COHORT + " new clients who first paid more than " + RETURN_DAYS + " days ago. There " + (cohort.length === 1 ? "is " : "are ") + cohort.length + ".")
    : { value: back.length / cohort.length, basis: "estimated", returned: back.length, clients: cohort.length };

  // Churn needs the client list to be complete at both ends of a finished month, and the three weeks a client
  // has to renew late to be over. Before that, someone between two plans would be called lost.
  let lastMonth = monthEnd(addDays(monthStart(addDays(to, 1)), -1));
  while (addDays(lastMonth, LATE_DAYS) >= judgedOn) lastMonth = addDays(monthStart(lastMonth), -1);
  const opened = addDays(monthStart(lastMonth), -1);
  const open = mrrOn(byClient, opened, today), close = mrrOn(byClient, lastMonth, today);
  const holes = new Set([...unrecordedOn(opened), ...unrecordedOn(lastMonth)].map(x => x.client_key)).size;
  // Plan lengths recorded by a rule, not from memory or records, carry a note that starts with "Assumed".
  const assumed = [...open.clients.keys()].filter(k => /^Assumed\b/.test((paidPeriodOn(byClient.get(k), opened, today) || {}).note || "")).length;
  const moved = mrrMovement(byClient, open, close, opened, lastMonth, judgedOn);
  const churn = !open.paying && !holes ? missing("No client was paying at the start of that month.")
    : holes ? missing(plural(holes, "client") + " paid around " + lastMonth.slice(0, 7) + " without coaching dates recorded, so who left cannot be told.")
    : { value: moved.churned_clients / open.paying, basis: assumed ? "estimated" : "actual", month: lastMonth.slice(0, 7), base: open.paying, left: moved.churned_clients, assumed };

  /* ── The same figures with payments that have no dates, always marked as estimates ── */
  const guess = buildEstimates({ byClient, loose, paid, from: countNewFrom, today, isAnonymous });
  const mrrEstimate = gapsNow.length ? guess.mrr(to) : null, churnGuess = churn.value == null ? guess.churn(to) : null;
  const churnShown = churnGuess ? { ...churnGuess, basis: "estimated" } : churn;
  const worth = guess.clientValue();
  const ltv = m.ltv.value != null ? m.ltv : worth.value != null ? { value: worth.value, basis: "estimated", clients: worth.clients, days: VALUE_DAYS }
    : missing("Needs at least 20 new clients who first paid more than " + VALUE_DAYS + " days ago. There " + (worth.clients === 1 ? "is " : "are ") + worth.clients + ".");

  /* ── What it cost ── */
  const ads = adSpend.filter(a => a.purpose === "coaching" && a.spent_to >= from && a.spent_from <= to);
  // Days Meta was read for in full count as covered even when nothing was spent.
  const adShare = coveredShare(ads.concat(adRuns), from, to), adDays = daysBetween(from, to) + 1;
  // Read in full with nothing spent is a real zero. Anything else without spend is missing, never zero.
  const adsKnown = ads.length > 0 || coveredShare(adRuns, from, to) === 1;
  const adCost = adsKnown ? { ...m.ad_spend, days: Math.round(adShare * adDays), of: adDays } : missing("No Athlevo coaching ad spend is recorded for these dates.");
  // Spend of campaigns nobody has decided on, over all dates read. Small next to the rest it is said and the cost
  // figures stand; otherwise they wait for the decision.
  const openCents = undecided.reduce((n, c) => n + (Number(c.amount_cents) || 0), 0), tooOpen = openCents > UNDECIDED_SHARE * (m.ad_spend.value || 0);
  if (adCost.value != null && openCents) adCost.undecided = { campaigns: undecided.length, cents: openCents };
  if (adCost.value != null && adGaps.length) adCost.unrecorded = adGaps;
  const adsWhole = adsKnown && adShare >= SPEND_COVER && !tooOpen;
  const partial = tooOpen ? undecided.length + " campaign" + (undecided.length === 1 ? "" : "s") + " with ₱" + Math.round(openCents / 100).toLocaleString("en-PH") + " of spend wait for you to say whether they are Athlevo's." : adGaps.length ? "The ad account ending in " + adGaps.map(g => g.account_ref.slice(-4) + " has spend recorded only to " + g.recorded_to).join(" and the one ending in ") + ". Connect it, or enter its spend since then." : "Ad spend is recorded for " + Math.round(adShare * adDays) + " of " + adDays + " days, so the result would look better than it is.";
  const cac = !adsKnown ? missing("Needs the coaching ad spend for these dates.") : !adsWhole ? missing(partial)
    : newClients.value == null ? missing(newClients.reason) : !newClients.value ? missing("No new client in these dates.")
    : { value: Math.round(m.ad_spend.value / newClients.value), basis: "estimated", clients: newClients.value };
  const spentOnAds = adsWhole && m.ad_spend.value > 0 ? m.ad_spend.value : null, noSpend = missing(adsWhole ? "Nothing was spent on coaching ads in these dates." : !adsKnown ? "Needs the coaching ad spend for these dates." : partial);
  const coachingCash = coaching.filter(e => e.occurred_on >= from && e.occurred_on <= to).reduce((n, e) => n + e.amount_cents, 0);
  const newCash = fresh == null ? null : paid.filter(e => e.occurred_on >= from && e.occurred_on <= to && firstPaid.get(e.client_key) >= from).reduce((n, e) => n + e.amount_cents, 0);
  const roas = !spentOnAds ? noSpend : { value: coachingCash / spentOnAds, basis: "estimated" };
  const newRoas = !spentOnAds ? noSpend : newCash == null ? missing(newClients.reason) : { value: newCash / spentOnAds, basis: "estimated", cents: newCash };
  const months = monthsBetween(from, to);
  const costMonths = months.filter(x => expenses.some(e => e.spent_on >= x.start && e.spent_on <= x.end && e.spent_on >= from && e.spent_on <= to)).length;
  const costs = costMonths ? { ...m.expenses, months: costMonths, of: months.length } : missing("No operating expense is recorded for these dates.");
  // What coaching brings in after the costs that grow with it. Coach pay and tools stay under expenses.
  const money = cashBetween(coaching, from, to), kept = money.collected - money.fees - m.ad_spend.value;
  const contribution = cash == null ? missing(m.cash_collected.reason) : !adsWhole ? missing(adsKnown ? partial : "Needs the coaching ad spend for these dates.")
    : { value: kept, basis: "estimated", share: money.collected > 0 ? kept / money.collected : null, fees_unknown: money.fees_unknown };
  const lacking = [adsKnown ? !adsWhole && (tooOpen ? "a decision on new ad campaigns" : adGaps.length ? "the spend of the ad account ending in " + adGaps.map(g => g.account_ref.slice(-4) + " since " + g.recorded_to).join(" and ") : "advertising for every day") : "advertising", costMonths ? costMonths < months.length && "operating expenses for every month" : "operating expenses"].filter(Boolean);
  const c = cashBetween(events, from, to);
  const result = cash == null ? missing(m.cash_collected.reason) : lacking.length ? missing("Not recorded yet: " + lacking.join(" and ") + ".")
    : { value: c.collected - c.fees - m.ad_spend.value - m.expenses.value, basis: "estimated", fees_unknown: c.fees_unknown };
  const margin = result.value == null ? missing(result.reason) : c.collected > 0 ? { value: result.value / c.collected, basis: "estimated" } : missing("No cash was collected in these dates.");

  /* ── Twelve months, whatever range is chosen ── */
  const history = monthsBetween(addMonths(monthStart(to), 1 - HISTORY_MONTHS), to).map(x => {
    const last = x.end > to ? to : x.end, has = known(x.end), money = cashBetween(events, x.start, last);
    const r = mrrOn(byClient, last, today), gaps = has ? unrecordedOn(last).length : 0;
    const spent = adSpend.some(a => a.purpose === "coaching" && a.spent_to >= x.start && a.spent_from <= last);
    return {
      month: x.month, through: last, complete: x.end < today && x.end <= to,
      cash_cents: has ? money.gross : null, payments: money.payments, returning_cents: has && x.start >= (countNewFrom || "9999") ? returningCash(x.start, last) : null,
      mrr_cents: !r.paying ? null : r.cents, paying: r.paying, unrecorded: gaps, estimate: has && gaps ? guess.mrr(last) : null,
      new_clients: newIn(x.start, last), nameless: nameless(x.start, last), ads_recorded: spent
    };
  });

  // Months of the detailed table whose client list is incomplete at either end.
  const gaps = Object.fromEntries(dashboard.trend.map(t => {
    const last = monthEnd(t.month + "-01") > to ? to : monthEnd(t.month + "-01");
    return [t.month, unrecordedOn(last).length || unrecordedOn(addDays(t.month + "-01", -1)).length];
  }));

  /* ── What needs doing ── */
  // Dates without the money are a plan, not a paid enrollment: the two are never listed together.
  const upcoming = periods.filter(p => p.period_start > today && !p.is_trial && p.price_cents !== 0 && !paidPeriodOn(byClient.get(p.client_key), today, today))
    .sort((a, b) => a.period_start.localeCompare(b.period_start)).map(p => ({ client_key: p.client_key, name: p.client_name, starts: p.period_start, price_cents: p.price_cents, received_cents: (received.get(p.id) || { net: 0 }).net }));
  const starting = upcoming.filter(p => p.received_cents > 0), starting_unpaid = upcoming.filter(p => !(p.received_cents > 0));
  const unlinked = leads.filter(l => l.paid_cents != null && !l.settled_at).map(l => ({ id: l.id, name: l.full_name, paid_cents: Number(l.paid_cents), paid_on: l.paid_on }));
  const openGaps = unrecordedOn(today);
  const followUps = leads.filter(l => l.follow_up_on && l.follow_up_on <= today).sort((a, b) => a.follow_up_on.localeCompare(b.follow_up_on)).map(l => ({ id: l.id, name: l.full_name, on: l.follow_up_on }));
  const actions = { follow_ups: followUps, renewals: dashboard.renewals.at(-1), awaiting: dashboard.awaiting, starting, starting_unpaid, current_unpaid: dashboard.unpaid, unlinked, failed: dashboard.at_risk, no_dates: openGaps, no_terms: dashboard.coverage.without_terms };

  /* ── The four questions ── */
  const lastTwo = history.filter(x => x.complete && x.cash_cents).slice(-2);
  const answers = {
    growing: cashGrowth.value == null ? { state: "unknown" } : { state: cashGrowth.value > 0.02 ? "up" : cashGrowth.value < -0.02 ? "down" : "flat", change: cashGrowth.value, last_months: lastTwo.length === 2 ? lastTwo.map(x => ({ month: x.month, cash_cents: x.cash_cents })) : null },
    profitable: result.value == null ? { state: "unknown", lacking } : { state: result.value > 0 ? "up" : "down", value: result.value },
    acquiring: { state: cac.value != null ? "known" : "unknown", cac: cac.value, new_clients: newClients.value, prior: newClients.prior ?? null },
    retaining: churnShown.value != null ? { state: "known", churn: churnShown.value, estimated: Boolean(churnGuess) } : secondPayment.value != null ? { state: "partial", returned: secondPayment.returned, clients: secondPayment.clients } : { state: "unknown" }
  };

  return {
    records_from: start, prior: { ...prior, comparable },
    cash_growth: cashGrowth, mrr_change: compare(m.mrr.value, then.cents), paying_change: compare(m.paying_users.value, then.paying),
    recorded_only: gapsNow.length ? { clients: gapsNow.length, cents: gapsNow.reduce((n, x) => n + x.amount_cents, 0) } : null,
    new_clients: newClients, second_payment: secondPayment, churn: churnShown, mrr_estimate: mrrEstimate,
    returning_cash: cash && countNewFrom && from >= countNewFrom ? { value: returningCash(from, to) / cash, basis: "estimated", cents: returningCash(from, to) } : missing("Needs payments recorded for at least " + SETTLING_DAYS + " days before these dates."),
    ad_spend: adCost, cac, roas, new_roas: newRoas, margin, ltv,
    ltv_cac: ltv.value == null || cac.value == null ? missing("Needs both client value and acquisition cost.") : { value: ltv.value / cac.value, basis: "estimated" }, expenses: costs, result, contribution,
    history, gaps, actions, answers,
    // The people behind two averages, for "See records". Not sent with the dashboard.
    detail: { returned: cohort.map(([key, first]) => { const own = paid.filter(e => e.client_key === key && daysBetween(first, e.occurred_on) <= RETURN_DAYS); return { client_key: key, name: own[0].client_name, first, payments: own.length, cents: own.reduce((n, e) => n + e.amount_cents, 0), back: back.some(b => b[0] === key) }; }), value: m.ltv.value == null && worth.rows || [] }
  };
}
