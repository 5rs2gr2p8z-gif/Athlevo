/*
 * Athlevo — which coach a newly enrolled athlete gets.
 *
 * The founder names one coach in Coach Studio, Settings ("New athletes go to"). From that moment an athlete whose
 * first coaching period begins (card, GCash, free trial, any length) is placed with that coach. The sign-up
 * rule in the database still puts every new account on the founder's list; only that automatic placement is replaced.
 *
 * Never moved: anyone enrolled before the rule, anyone renewing or coming back, anyone an administrator assigned
 * by hand, and anyone whose private invitation names a coach. Safe to run again and again: it does nothing twice.
 */
import { resolveStudioRole } from "./coachStudio/access.js";

export const NEW_COACH_KEY = "new_athlete_coach";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const enc = encodeURIComponent;
const manilaDay = ms => new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10);

async function rows(read, path) {
  const r = await read(path);
  if (!r || r.ok === false) throw new Error(`${path.split("?")[0]} could not be read`);
  return r.rows || [];
}

/** The stored rule, or null when there is none (or it is not usable): then nothing is ever moved. */
export function parseRule(value) {
  const v = value && typeof value === "object" ? value : null, since = v && Date.parse(v.since);
  return v && UUID.test(String(v.coach_id || "")) && Number.isFinite(since) ? { coachId: String(v.coach_id), since } : null;
}
export async function readRule(read) {
  return parseRule(((await rows(read, `coach_studio_settings?key=eq.${NEW_COACH_KEY}&select=value&limit=1`))[0] || {}).value);
}

/** Enrolled for the first time since the rule began: no period recorded, or started, before it. */
async function isNew(read, athleteId, rule, { enrolled }) {
  const list = await rows(read, `coaching_enrollments?athlete_id=eq.${enc(athleteId)}&select=created_at,period_start`);
  if (enrolled && !list.length) return false;
  // A client whose earlier payment was only written in the money records is not new either.
  const paid = await read(`biz_ledger?athlete_id=eq.${enc(athleteId)}&kind=eq.payment&category=eq.coaching&voided_at=is.null&occurred_on=lt.${manilaDay(rule.since)}&select=id&limit=1`);
  if (!paid || (paid.ok === false && paid.status !== 404)) throw new Error("biz_ledger could not be read");
  if (paid.ok !== false && (paid.rows || []).length) return false;
  return list.every(e => Date.parse(e.created_at) >= rule.since && String(e.period_start) >= manilaDay(rule.since));
}

/** The coach written on a new card checkout: one a person already chose, the last one for someone coming back, else the rule's. */
export async function coachForCheckout({ read, rpc = null, athleteId, fallback = null }) {
  try {
    const rule = await readRule(read);
    if (!rule) return fallback;
    if (await isNew(read, athleteId, rule, { enrolled: false })) {
      const live = rpc ? await rows(read, `coach_athlete_assignments?athlete_id=eq.${enc(athleteId)}&status=in.(invited,active,paused)&select=id,coach_id,status`) : [];
      const auto = live.length ? String(await rpc("athlevo_signup_auto_assignment", { p_athlete: athleteId }) || "") : "";
      const chosen = live.find(a => a.status === "active" && String(a.id) !== auto);
      if (chosen) return chosen.coach_id;
      return rule.coachId === String(athleteId) ? fallback : rule.coachId;
    }
    const last = (await rows(read, `coach_athlete_assignments?athlete_id=eq.${enc(athleteId)}&select=coach_id,assigned_at&order=assigned_at.desc&limit=1`))[0];
    return last ? last.coach_id : fallback;
  } catch (e) { console.error("[new-athlete-coach] checkout:", e && e.message); return fallback; }
}

/** Card subscriptions follow the assignment, so that a cancellation ends the right one. */
export async function relinkSubscriptions({ write, athleteId, fromIds, to }) {
  for (const id of fromIds) {
    const r = await write(`coaching_subscriptions?athlete_id=eq.${enc(athleteId)}&assignment_id=eq.${enc(id)}`, "PATCH", { assignment_id: to.id, coach_id: to.coach_id }, "return=minimal");
    if (!r || r.ok === false) throw new Error("the subscription could not be linked to the new coach");
  }
}

/**
 * An athlete given a coach by hand before paying. Their open checkout has to name that assignment: an assignment made by
 * a person with no checkout behind it reads as coaching that is paid by hand, and the card page then refuses them.
 */
export async function linkOpenCheckout({ write, athleteId, to }) {
  const r = await write(`coaching_subscriptions?athlete_id=eq.${enc(athleteId)}&status=eq.pending_checkout&kind=in.(direct,trial)&whop_membership_id=is.null`, "PATCH", { assignment_id: to.id, coach_id: to.coach_id }, "return=minimal");
  if (!r || r.ok === false) throw new Error("the open checkout could not be linked to the new coach");
}
/** Paid by hand after all: the unused checkout lets go of the coach, so that its expiry cannot end the coaching. */
export async function releaseOpenCheckout({ write, athleteId }) {
  const r = await write(`coaching_subscriptions?athlete_id=eq.${enc(athleteId)}&status=eq.pending_checkout&kind=in.(direct,trial)&whop_membership_id=is.null&assignment_id=not.is.null`, "PATCH", { assignment_id: null }, "return=minimal");
  if (!r || r.ok === false) throw new Error("the unused checkout could not be released");
}

/**
 * Places one athlete. Call after a coaching period was recorded.
 * @returns {state} "placed" | "already" | "kept" | "not_new" | "no_rule" | "coach_unavailable"
 */
export async function placeNewAthlete({ read, write, rpc, athleteId, env = process.env, nowMs = Date.now() }) {
  const rule = await readRule(read);
  if (!rule) return { state: "no_rule" };
  if (!UUID.test(String(athleteId || "")) || String(athleteId) === rule.coachId) return { state: "kept" };
  if (!(await isNew(read, athleteId, rule, { enrolled: true }))) return { state: "not_new" };
  const coach = (await rows(read, `profiles?id=eq.${enc(rule.coachId)}&select=id,role&limit=1`))[0];
  if (!coach || resolveStudioRole(coach, rule.coachId, env) === "none") return { state: "coach_unavailable" };

  const live = await rows(read, `coach_athlete_assignments?athlete_id=eq.${enc(athleteId)}&status=in.(invited,active,paused)&select=id,coach_id,status`);
  const auto = String(await rpc("athlevo_signup_auto_assignment", { p_athlete: athleteId }) || "");
  const mine = live.find(a => String(a.coach_id) === rule.coachId && a.status === "active");
  // Anyone else on the list was put there by a person.
  if (live.some(a => String(a.id) !== auto && a !== mine)) return { state: "kept" };
  const old = live.find(a => String(a.id) === auto && a !== mine) || null;
  const subs = await rows(read, `coaching_subscriptions?athlete_id=eq.${enc(athleteId)}&status=in.(trialing,active,past_due,canceling)&select=id,invite_id,coach_id,assignment_id`);
  if (subs.some(s => s.invite_id && s.coach_id && String(s.coach_id) !== rule.coachId)) return { state: "kept" };
  if (!live.length) {
    // Someone an administrator (or a cancellation) took off every list stays off it.
    if ((await rows(read, `coach_athlete_assignments?athlete_id=eq.${enc(athleteId)}&select=id&limit=1`)).length) return { state: "kept" };
  }

  // The new coach first, then the old list: at no moment is the athlete without a coach.
  const now = new Date(nowMs).toISOString();
  let to = mine || null;
  if (!to) {
    const made = await write("coach_athlete_assignments", "POST", { coach_id: rule.coachId, athlete_id: athleteId, status: "active", permission_level: "read_write", created_by: rule.coachId, assigned_at: now }, "return=representation");
    if (made && made.status === 409) return { state: "already" };          // two messages at once: the other one is doing it
    if (!made || made.ok === false || !made.rows || !made.rows[0]) throw new Error("the coach could not be assigned");
    to = made.rows[0];
  }
  for (const s of subs) if (String(s.assignment_id || "") !== String(to.id)) {
    const r = await write(`coaching_subscriptions?id=eq.${enc(s.id)}`, "PATCH", { assignment_id: to.id, coach_id: rule.coachId }, "return=minimal");
    if (!r || r.ok === false) throw new Error("the subscription could not be linked to the coach");
  }
  if (old) {
    const r = await write(`coach_athlete_assignments?id=eq.${enc(old.id)}&status=in.(invited,active,paused)`, "PATCH", { status: "ended", ended_at: now, updated_at: now }, "return=minimal");
    if (!r || r.ok === false) throw new Error("the automatic placement could not be ended");
  }
  if (mine && !old) return { state: "already" };
  await write("coach_studio_audit_log", "POST", { actor_id: null, actor_role: "system", action: "new_athlete_placed", entity: "assignment", entity_id: String(to.id), athlete_id: athleteId,
    details: { coach_id: rule.coachId, previous_coach_ids: old ? [old.coach_id] : [] } }, "return=minimal");
  return { state: "placed", coach_id: rule.coachId };
}

/** The same, for places where a payment has just been saved: whatever happens here, the payment stands. */
export async function placeQuietly(args) {
  try { return await placeNewAthlete(args); }
  catch (e) { console.error("[new-athlete-coach] not placed:", e && e.message); return { state: "failed" }; }
}

/**
 * Once a day: anyone a payment message or a hand-recorded period did not place. `problems` names every athlete in
 * coaching today (card, trial or GCash) who still does not have exactly one coach, so nobody has to check by hand.
 */
export async function placeWaiting({ read, write, rpc, env = process.env, nowMs = Date.now() }) {
  const out = { checked: 0, placed: 0, failed: 0, problems: [] };
  try {
    const rule = await readRule(read);
    if (!rule) return out;
    const from = new Date(Math.max(rule.since, nowMs - 60 * 86400000)).toISOString();
    const recent = await rows(read, `coaching_enrollments?created_at=gte.${enc(from)}&select=athlete_id,period_end,status&order=created_at.desc&limit=1000`), today = manilaDay(nowMs);
    const running = new Set(recent.filter(e => e.status !== "ended" && String(e.period_end || "9999") >= today).map(e => String(e.athlete_id)));
    for (const id of new Set(recent.map(e => String(e.athlete_id)))) {
      const r = await placeQuietly({ read, write, rpc, athleteId: id, env, nowMs });
      out.checked++; if (r.state === "placed") out.placed++;
      if (r.state === "failed" || r.state === "coach_unavailable") { out.failed++; out.problems.push({ athleteId: id, why: r.state === "failed" ? "The coach could not be assigned." : "The coach who takes new athletes cannot open Coach Studio." }); continue; }
      if (!running.has(id)) continue;
      const n = (await rows(read, `coach_athlete_assignments?athlete_id=eq.${enc(id)}&status=eq.active&select=id`)).length;
      if (n !== 1) out.problems.push({ athleteId: id, why: n ? `${n} coaches are assigned at the same time.` : "No coach is assigned." });
    }
  } catch (e) { out.failed++; out.problems.push({ athleteId: null, why: "The daily check of new athletes could not finish." }); console.error("[new-athlete-coach] daily check:", e && e.message); }
  return out;
}
