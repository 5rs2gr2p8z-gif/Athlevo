/*
 * Athlevo Business workspace — the review queue (pure, no I/O).
 *
 * Everything in the records that only the founder can settle, each with the facts it rests on. A guess
 * (how long an amount usually bought, two names that look alike) is shown as a guess and never applied.
 */
import { allocate, automaticOn, groupBy, paidPeriodOn, reconcile } from "./metrics.js";
import { planMonths } from "./estimates.js";
import { normName } from "./importer.js";
import { isAnonymous } from "./insights.js";
import { addDays, daysBetween } from "./dates.js";

/** Payments this recent decide today's MRR, paying athletes and churn. */
export const RECENT_DAYS = 100;
/** Ask for the renewal price this long before the paid time ends. */
export const RENEWAL_ASK_DAYS = 45;

/** Two spellings that may be one person. Only ever a question. */
export function namesAlike(a, b) {
  const x = normName(a).split(" ").filter(Boolean), y = normName(b).split(" ").filter(Boolean);
  if (!x.length || !y.length) return false;
  if (x.join(" ") === y.join(" ")) return true;
  const [s, l] = x.length <= y.length ? [x, y] : [y, x];
  if (s.join("").length >= 3 && s.every(t => l.includes(t))) return true;
  if (s.length === 1) return s[0].length >= 4 && l[0].startsWith(s[0]);
  return s.at(-1) === l.at(-1) && s[0].slice(0, 3) === l[0].slice(0, 3) && s[0].length >= 3;
}

export function buildReview({ periods, events, subscriptions = [], enrollments = [], accounts = [], answers = [], held = [], today }) {
  const answered = new Map(answers.map(a => [a.item_key, a]));
  const open = key => !answered.has(key);
  const byClient = groupBy(periods, "client_key");
  const loose = allocate(events, byClient).loose.filter(e => e.kind === "payment" && e.category === "coaching");

  const dates = loose.filter(e => !isAnonymous(e.client_key) && open("payment:" + e.id)).sort((a, b) => b.occurred_on.localeCompare(a.occurred_on)).map(e => {
    const plan = planMonths(e.amount_cents);
    return { key: "payment:" + e.id, id: e.id, client_key: e.client_key, name: e.client_name, paid_on: e.occurred_on, amount_cents: e.amount_cents,
      usually: plan.sure ? plan.months : null, recent: daysBetween(e.occurred_on, today) <= RECENT_DAYS, athlete_id: e.client_key.startsWith("a:") ? e.client_key.slice(2) : null };
  });
  const nameless = events.filter(e => e.kind === "payment" && isAnonymous(e.client_key) && open("payment:" + e.id)).sort((a, b) => b.occurred_on.localeCompare(a.occurred_on))
    .map(e => ({ key: "payment:" + e.id, id: e.id, name: e.client_name, paid_on: e.occurred_on, amount_cents: e.amount_cents, source: e.source }));

  // Names that may be one person: with an account (link), or both without one (join).
  const people = [...groupBy([...events, ...periods].filter(x => !x.client_key.startsWith("a:") && !isAnonymous(x.client_key)), "client_key")]
    .map(([key, list]) => ({ key, name: list[0].client_name, records: list.length }));
  const same = [];
  for (const [i, p] of people.entries()) {
    for (const a of accounts) if (namesAlike(p.name, a.name)) same.push({ key: `same:${p.key}|a:${a.id}`, from: p.key, name: p.name, records: p.records, athlete_id: a.id, other: a.name });
    for (const q of people.slice(i + 1)) if (namesAlike(p.name, q.name)) {
      // A name with an email, or the longer spelling, is the one kept.
      const [from, to] = (p.key[0] === q.key[0] ? normName(p.name).length <= normName(q.name).length : p.key[0] === "n") ? [p, q] : [q, p];
      same.push({ key: `same:${from.key}|${to.key}`, from: from.key, name: from.name, records: from.records, to: to.key, other: to.name });
    }
  }

  const amounts = reconcile({ periods, events, today }).rows.filter(r => !/^matched/.test(r.state) && open("period:" + r.id))
    .map(r => ({ key: "period:" + r.id, name: r.name, state: r.state, from: r.period_start, to: r.period_end, expected_cents: r.expected_cents, received_cents: r.received_cents, difference_cents: r.difference_cents,
      athlete_id: r.client_key.startsWith("a:") ? r.client_key.slice(2) : null }));

  // The first price is never taken as the renewal price: it has to be agreed. Whop charges its own price by itself.
  const automatic = automaticOn(subscriptions, today);
  const renewals = [...byClient.values()].map(list => list.filter(p => !p.is_trial && p.price_cents !== 0 && p.status === "active").sort((a, b) => b.period_end.localeCompare(a.period_end))[0])
    .filter(p => p && !automatic.has(p.client_key) && p.period_end >= addDays(today, -14) && p.period_end <= addDays(today, RENEWAL_ASK_DAYS) && p.renewal_status !== "not_renewing")
    .sort((a, b) => a.period_end.localeCompare(b.period_end))
    .map(p => ({ key: "renewal:" + p.id, name: p.client_name, ends: p.period_end, price_cents: p.price_cents, billing_period: p.billing_period, athlete_id: p.athlete_id || null, agreed_cents: answered.has("renewal:" + p.id) ? Number(answered.get("renewal:" + p.id).amount_cents) || null : null }));

  // Someone on a manual paid period who also has a live Whop subscription could pay twice.
  const live = subscriptions.filter(s => ["trialing", "active", "past_due"].includes(s.status) && !s.cancel_at_period_end);
  const twice = live.flatMap(s => {
    const own = enrollments.filter(e => String(e.athlete_id) === String(s.athlete_id) && e.source !== "whop" && !e.is_trial && e.status !== "ended" && Number(e.price_cents) !== 0 && e.period_end >= today)
      .sort((a, b) => b.period_end.localeCompare(a.period_end))[0];
    const key = `twice:${s.id}:${own && own.id}`;
    return own && open(key) ? [{ key, athlete_id: String(s.athlete_id), name: (accounts.find(a => a.id === String(s.athlete_id)) || {}).name || "Athlete", paid_until: own.period_end, status: s.status }] : [];
  });
  const known = new Map(events.map(e => [String(e.id), e]));
  const whop = held.filter(x => !x.decision).map(x => { const e = known.get(String(x.looks_like)); return { id: x.id, name: x.payment.client_name, paid_on: x.payment.occurred_on, amount_cents: Number(x.payment.amount_cents), tax_cents: x.payment.tax_cents == null ? null : Number(x.payment.tax_cents),
    match: e ? { name: e.client_name, paid_on: e.occurred_on, amount_cents: e.amount_cents } : null }; });

  const settled = same.filter(s => open(s.key)), asks = renewals.filter(r => r.agreed_cents == null && open(r.key));
  return {
    today, whop, twice, dates, nameless, same: settled, amounts, renewals: asks, agreed: renewals.filter(r => r.agreed_cents != null),
    counts: { urgent: whop.length + twice.length + dates.filter(x => x.recent).length + asks.length, total: whop.length + twice.length + dates.length + nameless.length + settled.length + amounts.length + asks.length },
    answered: answers.length,
    current: byClient.size ? [...byClient.values()].filter(l => paidPeriodOn(l, today, today)).length : 0
  };
}
