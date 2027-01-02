/**
 * When someone deletes their Athlevo account, their card must not be charged again.
 *
 * On 2027-01-02 an account was deleted while its Whop subscription kept running: deletion only knew the old
 * `subscriptions` table, not `coaching_subscriptions`. This stops every card subscription of the athlete at the end of
 * its current period (for a trial: before the first charge), and closes payment pages that are still open.
 *
 * It runs BEFORE any row is deleted, because the rows hold the Whop ids. It never throws: a deletion is not refused
 * because Whop is down. Whatever could not be confirmed is returned, so the athlete is told and the owner gets an email
 * that names the subscription, the last trace of it once the account is gone.
 */
import { closeOpenCheckouts } from "./checkoutWatch.js";
import { normalizeMembership } from "./whopCoachingBilling.js";

const enc = encodeURIComponent;
const OVER = ["canceled", "expired", "completed"];

export async function stopCoachingCharges({ db, whop, athleteId }) {
  const out = { stopped: [], failed: [] };
  let rows;
  try {
    const r = await db.read(`coaching_subscriptions?athlete_id=eq.${enc(athleteId)}&status=not.in.(canceled,expired)&whop_membership_id=not.is.null&select=id,whop_membership_id`);
    if (!r.ok) throw new Error("unreadable");
    rows = r.rows;
  } catch { return { stopped: [], failed: ["their subscriptions could not be read"] }; }
  for (const s of rows) {
    const mid = s.whop_membership_id;
    let m = null;
    for (let i = 0; i < 2 && !m; i++) {
      try { m = normalizeMembership(await whop.setCancelAtPeriodEnd(mid, true)); }
      catch (e) {
        if (!e || !e.status || e.status >= 500) continue;
        // Refused: it may have ended already. Only Whop's own answer counts.
        try { m = normalizeMembership(await whop.getMembership(mid)); } catch { /* stays unconfirmed */ }
        break;
      }
    }
    const safe = m && m.id === mid && (m.cancel_at_period_end || OVER.includes(String(m.status).toLowerCase()));
    (safe ? out.stopped : out.failed).push(mid);
  }
  const pages = await closeOpenCheckouts({ read: db.read, write: db.write, whop, athleteId, kinds: "direct,trial,renewal" });
  if (pages.failed) out.failed.push("an open payment page");
  return out;
}
