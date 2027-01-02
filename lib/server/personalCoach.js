/*
 * Who an athlete's personal coach is, for everything the athlete sees and for where their messages go.
 *
 * The one source is their active assignment (lib/server/coachingMode.js). One exception: the database puts every new
 * account on the founder's list (trigger athlevo_assign_new_athlete), free accounts too. That placement is a list for
 * the team, not coaching. It counts as a personal coach only once coaching exists: a coaching period, a card
 * subscription or trial that began, a coaching payment, a published workout, or messages between them.
 * An assignment a person made always counts.
 *
 * Someone enrolled whose automatic placement was not replaced yet is placed here, by the same rule as everywhere
 * (lib/server/newAthleteCoach.js), before any name is shown.
 */
import { resolveCoachingMode } from "./coachingMode.js";
import { placeNewAthlete } from "./newAthleteCoach.js";

const NO_COACH = Object.freeze({ mode: "self_guided", coachId: null, assignment: null, ambiguous: false, activeCoachCount: 0 });
const enc = encodeURIComponent;
const near = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) <= 60000;
const COLS = "id,coach_id,athlete_id,status,permission_level,assigned_at,created_at";

/**
 * @param read  async path => ({ ok, status, rows })
 * @param write the same for changes, and rpc: optional; without them nobody is placed from here
 * @returns {{ ok: boolean, resolved }} ok false: it could not be verified, and no coach may be named
 */
export async function personalCoach({ read, write = null, rpc = null, athleteId, env = process.env }) {
  const who = enc(String(athleteId)), list = () => read(`coach_athlete_assignments?athlete_id=eq.${who}&select=${COLS}`);
  const assigned = await list();
  if (!assigned.ok) return { ok: false, resolved: NO_COACH };
  const resolved = resolveCoachingMode(assigned.rows, athleteId);
  if (resolved.mode !== "human_coached") return { ok: true, resolved };

  const mark = await read(`coach_assignment_backfill_20261216?athlete_id=eq.${who}&select=logged_at&limit=1`);
  if (!mark.ok && mark.status !== 404) return { ok: false, resolved: NO_COACH };
  const logged = mark.ok && mark.rows[0] && mark.rows[0].logged_at, a = resolved.assignment;
  if (!logged || resolved.activeCoachCount > 1 || !near(a.created_at || a.assigned_at, logged)) return { ok: true, resolved };

  const signs = await Promise.all([
    read(`coaching_enrollments?athlete_id=eq.${who}&select=id&limit=1`),
    read(`coaching_subscriptions?athlete_id=eq.${who}&or=(first_paid_at.not.is.null,trial_started_at.not.is.null)&select=id&limit=1`),
    read(`biz_ledger?athlete_id=eq.${who}&kind=eq.payment&category=eq.coaching&voided_at=is.null&select=id&limit=1`),
    read(`training_sessions?user_id=eq.${who}&published_at=not.is.null&select=id&limit=1`),
    read(`coach_messages?athlete_id=eq.${who}&coach_id=eq.${enc(resolved.coachId)}&select=id&limit=1`)
  ]);
  const found = signs.map(r => r.ok && r.rows.length > 0);
  if (!found.some(Boolean)) return signs.every(r => r.ok || r.status === 404) ? { ok: true, resolved: NO_COACH } : { ok: false, resolved: NO_COACH };

  // Enrolled, and still on the automatic list: the payment's own placement was late or failed.
  if (write && rpc && (found[0] || found[1])) {
    let state;
    try { ({ state } = await placeNewAthlete({ read, write, rpc, athleteId, env })); }
    catch (e) { console.error("[personal-coach] not placed:", e && e.message); return { ok: false, resolved: NO_COACH }; }
    if (state === "placed" || state === "already") {
      const again = await list();
      return again.ok ? { ok: true, resolved: resolveCoachingMode(again.rows, athleteId) } : { ok: false, resolved: NO_COACH };
    }
  }
  return { ok: true, resolved };
}
