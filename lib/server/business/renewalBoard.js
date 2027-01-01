/*
 * Athlevo Business workspace — where every client's renewal stands today, and a message to start from (pure, no I/O).
 *
 * Each client is in one group. A period that ended without a new one means only that no renewal is recorded: it is
 * never read as a client who left. Nothing here is sent: the founder reads, changes and sends each message.
 */
import { automaticOn, groupBy, isAnonymous } from "./metrics.js";
import { renewalsBetween } from "./signups.js";
import { coachHistory, buildByCoach } from "./byCoach.js";
import { addDays, daysBetween } from "./dates.js";

/** Plans that end this soon are "expiring". */
export const EXPIRING_DAYS = 14;
/** A plan that ended this recently is followed up. Older ones are counted, not listed. */
export const FOLLOW_UP_DAYS = 90;
const RENEWED_DAYS = 30, RATE_DAYS = 90;
export const GROUPS = Object.freeze(["expired", "expiring", "renewed", "automatic", "later", "decided"]);

const isPaid = p => !p.is_trial && p.price_cents !== 0;
const day = d => new Date(d + "T00:00:00Z").toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
const ENDING = { weekly: "coaching week ends", monthly: "coaching month ends", quarterly: "three months of coaching end" };
function firstName(name) {
  const w = String(name || "").trim().split(/\s+/)[0] || "";
  if (!/^\p{L}[\p{L}'’.-]+$/u.test(w) || /^(unnamed|athlete|client|website)$/i.test(w)) return "";
  return w.length < 3 ? w : w === w.toUpperCase() || w === w.toLowerCase() ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : w;
}

/** No price is named: what the next plan costs is the founder's to say. */
export function renewalDraft({ group, name, ends, days, plans, billing_period, paymentFailed }) {
  const who = firstName(name), hi = who ? `Hi ${who}! ` : "Hi! ", thanks = plans > 1 ? " Thank you for staying with us." : "";
  if (paymentFailed) return hi + "The card payment for your coaching did not go through. Could you check your card, or tell me if you would rather pay another way? Your plan and training history are safe.";
  if (group === "expiring") return hi + `Your ${ENDING[billing_period] || "coaching period ends"} ${days === 0 ? "today" : days === 1 ? "tomorrow" : "on " + day(ends)}.${thanks} How has training been going, and what would you like to work toward next? If you would like to continue, tell me and I will send the payment details and plan the next block.`;
  if (group !== "expired") return null;
  if (days >= -21) return hi + `Your coaching period ended on ${day(ends)}.${thanks} Would you like to continue? If you have already paid, please send me the receipt so I can record it. If you would like a break, that is fine too. Just let me know.`;
  return hi + `It has been a while since your coaching period ended on ${day(ends)}. How are you, and how is training going? If you would like to start again, I can plan an easy first week around your schedule. No pressure either way.`;
}

export function buildRenewalBoard({ periods, events, subscriptions, assignments, placedIds, names, coachIds = [], contacted = new Map(), agreed = new Map(), pain = new Set(), leaving = new Set(), today }) {
  const coachOn = coachHistory(assignments, placedIds), auto = automaticOn(subscriptions, today);
  const pastDue = new Set(subscriptions.filter(s => s.status === "past_due").map(s => "a:" + s.athlete_id));
  // The newest renewal of each client, also one already recorded for a later start.
  const renewed = new Map();
  for (const r of renewalsBetween({ periods, events }, addDays(today, -RENEWED_DAYS), addDays(today, 366))) if (r.renewed && !renewed.has(r.client_key)) renewed.set(r.client_key, r);
  const groups = Object.fromEntries(GROUPS.map(g => [g, []]));
  let older = 0;
  for (const [key, list] of groupBy(periods, "client_key")) {
    if (isAnonymous(key)) continue;
    const paid = list.filter(isPaid).sort((a, b) => b.period_end.localeCompare(a.period_end) || b.period_start.localeCompare(a.period_start)), last = paid[0];
    if (!last) continue;
    const days = daysBetween(today, last.period_end), failed = pastDue.has(key);
    const said = leaving.has("leaving:" + last.id), stopped = said || last.renewal_status === "not_renewing" || last.status === "ended", paused = last.status === "paused" || last.renewal_status === "paused";
    const group = stopped || paused ? "decided" : days < 0 ? "expired" : auto.has(key) ? "automatic" : days <= EXPIRING_DAYS ? "expiring" : renewed.has(key) ? "renewed" : "later";
    if (days < -FOLLOW_UP_DAYS) { if (group === "expired") older++; continue; }
    const coach = coachOn(key, today), again = renewed.get(key), item = "renewal:" + last.id, starts = new Set(paid.map(p => p.period_start));
    const row = { key: item, client_key: key, athlete_id: key.startsWith("a:") ? key.slice(2) : null, name: last.client_name, coach_id: coach, coach_name: coach ? names.get(coach) || "Coach" : null,
      ends: last.period_end, days, billing_period: last.billing_period, price_cents: last.price_cents, agreed_cents: agreed.get(item) || null, plans: starts.size,
      renewed_on: again && group !== "expired" ? again.on : null, payment_failed: failed, decision: stopped ? "not_renewing" : paused ? "paused" : null, decision_here: said, contacted_on: contacted.get("contact:" + last.id) || null };
    // Health comes before a renewal, and never shares a message with one.
    row.pain = pain.has(key);
    row.draft = row.pain ? null : renewalDraft({ group, name: row.name, ends: row.ends, days, plans: row.plans, billing_period: row.billing_period, paymentFailed: failed && group !== "decided" });
    groups[group].push(row);
  }
  groups.expired.sort((a, b) => b.ends.localeCompare(a.ends) || String(a.name).localeCompare(String(b.name)));
  groups.renewed.sort((a, b) => b.renewed_on.localeCompare(a.renewed_on));
  for (const g of ["expiring", "automatic", "later", "decided"]) groups[g].sort((a, b) => a.ends.localeCompare(b.ends) || String(a.name).localeCompare(String(b.name)));

  const from = addDays(today, -RATE_DAYS), rates = buildByCoach({ periods, events, assignments, placedIds, names, coachIds, from, to: today, today });
  const count = id => Object.fromEntries(GROUPS.map(g => [g, groups[g].filter(r => id === undefined || r.coach_id === id).length]));
  const rate = r => ({ ended: r.ended, kept: r.kept, waiting: r.waiting, renewals: r.renewals, renewed_cents: r.renewed_cents, reactivations: r.reactivations, reactivated_cents: r.reactivated_cents });
  const ids = new Set([...rates.rows.map(r => r.coach_id), ...GROUPS.flatMap(g => groups[g].map(r => r.coach_id))]);
  const none = { ended: 0, kept: 0, waiting: 0, renewals: 0, renewed_cents: 0, reactivations: 0, reactivated_cents: 0 };
  const by_coach = [...ids].map(id => ({ coach_id: id, name: id ? names.get(id) || "Coach" : null, ...count(id), ...rate(rates.rows.find(r => r.coach_id === id) || none) }))
    .sort((a, b) => (a.coach_id ? 0 : 1) - (b.coach_id ? 0 : 1) || String(a.name).localeCompare(String(b.name)));
  return { today, groups, counts: count(), older, by_coach, total: { ...count(), ...rate(rates.total) }, rate_from: from, expiring_days: EXPIRING_DAYS, follow_up_days: FOLLOW_UP_DAYS, renewed_days: RENEWED_DAYS };
}
