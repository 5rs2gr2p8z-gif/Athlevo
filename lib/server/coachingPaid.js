/*
 * Who may be given personal coaching work: a first assessment or a drafted training plan.
 * Owner decision, 2027-01-02: free coaching trials ended that day, and someone new needs a confirmed payment first.
 * Whoever was already in coaching or in a trial by then keeps everything they were promised.
 *
 * A confirmed payment is a coaching period with a price: Whop writes one only when it was paid, and a coach's
 * administrator records one only for money received.
 */
import { plainDate } from "./coachStudio/engine.js";

export const TRIALS_ENDED_ON = "2027-01-02"; // Manila date; the last day a trial could start
export const PAYMENT_FIRST = "No payment is recorded for them yet. Coaching work starts once their payment is confirmed.";

const isTrial = e => Boolean(e.is_trial || (e.source === "whop" && /:trial$/.test(String(e.source_ref || ""))));

/** One coaching period: paid for, or begun while the earlier terms still applied. */
export function periodIsPaid(e) {
  const start = e && plainDate(e.period_start);
  if (!start) return false;
  return start <= TRIALS_ENDED_ON || (!isTrial(e) && Number(e.price_cents) > 0);
}

/** `assignedAt`: when this athlete came to their coach. Clients from before the change may have no recorded period at all. */
export function mayPrepareCoaching({ periods = [], assignedAt = null } = {}) {
  const since = assignedAt && !Number.isNaN(Date.parse(assignedAt)) ? new Date(Date.parse(assignedAt) + 8 * 3600000).toISOString().slice(0, 10) : null;
  return Boolean(since && since <= TRIALS_ENDED_ON) || periods.some(periodIsPaid);
}

/** The same, read from the database. Null when it could not be read: then nothing is prepared and nothing is claimed. */
export async function paidForCoaching(sbRead, athleteId) {
  const id = encodeURIComponent(String(athleteId));
  const [p, a] = await Promise.all([
    sbRead(`coaching_enrollments?athlete_id=eq.${id}&select=*&limit=200`),
    sbRead(`coach_athlete_assignments?athlete_id=eq.${id}&select=assigned_at&order=assigned_at.asc&limit=1`)
  ]);
  if (!p.ok || !a.ok) return null;
  return mayPrepareCoaching({ periods: p.rows, assignedAt: a.rows[0] && a.rows[0].assigned_at });
}
