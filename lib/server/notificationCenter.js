/*
 * Athlevo notifications: who is told, what they see, and delivery without duplicates.
 *
 * Flow (tables in db/notifications/20261220000100_notifications.sql):
 *   enqueue()   one notification_events row per meaningful event. dedupe_key is unique, so a
 *               retried request or a double tap can never queue the same event twice.
 *   dispatch()  claims one event (only one server instance can), resolves the recipients, writes
 *               one inbox row per recipient (unique per event, recipient and app) and sends Web
 *               Push ONLY for inbox rows that were newly written. A retry after a crash therefore
 *               never pushes twice; at worst the device replaces a notification with the same tag.
 *   drain()     dispatches whatever is still waiting (database triggers, the minute sweep, retries).
 *
 * Who may be told
 *   Athlete events (registration, onboarding, trial)  founders (admins) + coaches with an ACTIVE
 *                                                      assignment to that athlete.
 *   Athlete message                                     the thread's coach, only while that coach
 *                                                      still has an active assignment (or is admin).
 *   Workout report                                      coaches with an active assignment.
 *   Plan published / updated, coach message, feedback   the athlete, subject to their Settings.
 *   Every coach recipient's role is re-read from profiles at send time, never taken from the event.
 *
 * Privacy: fixed wording only, first names only. Never message text, workout details, pain or
 * health information: a lock screen can be seen by anyone nearby.
 */

import { adminIdList } from "./coachStudio/access.js";

const enc = v => encodeURIComponent(String(v));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const LEASE_MS = 2 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const DRAIN_BATCH = 20;
const DRAIN_MAX_AGE_MS = 2 * 24 * 3600 * 1000;

export const COACH_KINDS = Object.freeze(["athlete_registered", "onboarding_completed", "trial_started", "athlete_message", "workout_report"]);
export const ATHLETE_KINDS = Object.freeze(["plan_published", "plan_updated", "coach_message", "report_feedback", "report_reviewed"]);
export const NOTIFICATION_KINDS = Object.freeze([...COACH_KINDS, ...ATHLETE_KINDS]);

// Which athlete Settings switch silences the push for a kind. The in-app list always shows it.
export const ATHLETE_PREF_FOR_KIND = Object.freeze({
  coach_message: "push_coach_messages",
  plan_published: "push_plan_updates",
  plan_updated: "push_plan_updates",
  report_feedback: "push_report_feedback",
  report_reviewed: "push_report_feedback"
});
export const ATHLETE_PREF_COLUMNS = Object.freeze(["push_coach_messages", "push_plan_updates", "push_report_feedback"]);

/** First name only, one line, at most 40 characters. */
export function firstName(fullName) {
  const clean = String(fullName || "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return clean ? clean.split(" ")[0].slice(0, 40) : "";
}

/** "Coach Dean" from a coach's profile name ("Dean Castro" or "Coach Dean"). */
export function coachLabel(fullName) {
  const clean = String(fullName || "").replace(/\s+/g, " ").trim();
  if (/^coach\b/i.test(clean)) return ("Coach " + firstName(clean.replace(/^coach\s*/i, ""))).trim();
  const first = firstName(clean);
  return first ? "Coach " + first : "Your coach";
}

/** Time bucket for coalescing a burst of plan edits into one notification. */
export function planBucket(nowMs, minutes = 10) {
  return Math.floor(nowMs / (minutes * 60000));
}

/**
 * The wording and destination for one recipient. Pure. Only fixed text plus a first name.
 * Returns { title, body, url, tag } or null for an unknown kind.
 */
export function notificationFor(kind, { athleteId, athleteName, coachName, ref } = {}) {
  const who = firstName(athleteName) || "An athlete";
  const coach = coachLabel(coachName);
  const id = UUID.test(String(athleteId || "")) ? String(athleteId) : "";
  const profile = id ? `/athlevo-coach-studio#/athlete/${id}` : "/athlevo-coach-studio#/athletes";
  const day = DATE.test(String(ref || "")) ? String(ref) : "";
  const calendar = day ? `/ai?open=calendar&date=${day}` : "/ai?open=calendar";
  switch (kind) {
    case "athlete_registered":
      return { title: "New athlete", body: `${who} just created an Athlevo account`, url: profile, tag: `cs-reg-${id}` };
    case "onboarding_completed":
      return { title: "Ready for assessment", body: `${who} finished onboarding`, url: profile, tag: `cs-onb-${id}` };
    case "trial_started":
      return { title: "New free trial", body: `${who} started a free trial`, url: profile, tag: `cs-trial-${id}` };
    case "athlete_message":
      return { title: "New message", body: `New message from ${who}`,
        url: id ? `/athlevo-coach-studio#/messages/${id}` : "/athlevo-coach-studio#/messages", tag: `cs-msg-${id}` };
    case "workout_report":
      return { title: "Workout report to review", body: `${who} sent a workout report`,
        url: id ? `/athlevo-coach-studio#/athlete/${id}/training` : "/athlevo-coach-studio#/reports", tag: `cs-rep-${id}` };
    case "plan_published":
      return { title: "New training plan", body: `${coach} published new training for you`, url: calendar, tag: "ath-plan" };
    case "plan_updated":
      return { title: "Training plan updated", body: `${coach} updated your training plan`, url: calendar, tag: "ath-plan" };
    case "coach_message":
      return { title: "New message", body: `New message from ${coach}`, url: "/ai?open=coach", tag: "ath-msg" };
    case "report_feedback":
      return { title: "Coach feedback", body: `${coach} replied to your workout report`, url: "/ai?open=coach", tag: "ath-feedback" };
    case "report_reviewed":
      return { title: "Workout reviewed", body: `${coach} reviewed your workout`, url: calendar, tag: "ath-feedback" };
    default:
      return null;
  }
}

/** Dedupe keys: the same real-world event always maps to the same key. */
export function dedupeKeyFor(kind, { athleteId, ref, messageId, nowMs = Date.now() } = {}) {
  switch (kind) {
    case "athlete_message":
    case "coach_message":
    case "report_feedback":
      return messageId ? `msg:${messageId}` : null;
    case "workout_report":
      return ref ? `report:${athleteId}:${ref}` : null;
    case "report_reviewed":
      return messageId ? `reviewed:${athleteId}:${messageId}` : null; // messageId = the workout id
    case "plan_published":
    case "plan_updated":
      return `${kind}:${athleteId}:${planBucket(nowMs)}`;
    default:
      return null; // registration, onboarding and trials are keyed by their database triggers
  }
}

/**
 * Recipients for one event (pure). `coaches` is every ACTIVE assignment row for the athlete,
 * `profiles` maps user id → { role }, `admins` is the founder id list.
 * Returns [{ userId, app }].
 */
export function recipientsFor(event, { coaches = [], profiles = {}, admins = [] } = {}) {
  const athleteId = String(event.athlete_id || "");
  if (!athleteId) return [];
  if (ATHLETE_KINDS.includes(event.kind)) return [{ userId: athleteId, app: "athlete" }];
  const adminSet = new Set(admins.map(String));
  const roleOf = id => {
    if (adminSet.has(String(id))) return "admin";
    const r = profiles[String(id)] && profiles[String(id)].role;
    return typeof r === "string" ? r.trim().toLowerCase() : "";
  };
  const isStaff = id => ["coach", "admin"].includes(roleOf(id));
  const assigned = new Set(coaches
    .filter(a => a && a.status === "active" && String(a.athlete_id) === athleteId)
    .map(a => String(a.coach_id))
    .filter(isStaff));
  const out = new Set();
  if (event.kind === "athlete_message") {
    const coachId = event.coach_id ? String(event.coach_id) : "";
    if (coachId && (assigned.has(coachId) || roleOf(coachId) === "admin")) out.add(coachId);
  } else if (event.kind === "workout_report") {
    assigned.forEach(id => out.add(id));
  } else if (["athlete_registered", "onboarding_completed", "trial_started"].includes(event.kind)) {
    assigned.forEach(id => out.add(id));
    Object.keys(profiles).filter(id => roleOf(id) === "admin").forEach(id => out.add(id));
    adminSet.forEach(id => out.add(id));
  }
  out.delete(athleteId); // nobody is told about their own action
  return [...out].map(userId => ({ userId, app: "studio" }));
}

/** Whether the athlete's Settings allow a push for this kind (the inbox row is kept regardless). */
export function athleteWantsPush(kind, prefs) {
  const column = ATHLETE_PREF_FOR_KIND[kind];
  if (!column) return true;
  return !(prefs && prefs[column] === false);
}

/**
 * read(path) → { ok, rows }, write(path, method, body, prefer) → { ok, rows } are the service-role
 * PostgREST helpers. push is makePushService(): notify(userId, app, notification) → { sent }.
 */
export function makeNotificationCenter({ read, write, push, env = process.env, now = () => Date.now() } = {}) {
  const admins = adminIdList(env).filter(id => UUID.test(id));

  async function enqueue({ kind, athleteId, coachId = null, ref = null, messageId = null }) {
    if (!NOTIFICATION_KINDS.includes(kind) || !UUID.test(String(athleteId || ""))) return { ok: false };
    const dedupe = dedupeKeyFor(kind, { athleteId, ref, messageId, nowMs: now() });
    if (!dedupe) return { ok: false };
    const row = { kind, athlete_id: athleteId, coach_id: coachId && UUID.test(String(coachId)) ? coachId : null,
      ref: ref ? String(ref).slice(0, 120) : null, dedupe_key: dedupe };
    const r = await write("notification_events?on_conflict=dedupe_key", "POST", row,
      "resolution=ignore-duplicates,return=representation");
    if (!r.ok) return { ok: false, unavailable: true };
    if (!r.rows[0]) return { ok: true, duplicate: true };
    return { ok: true, id: String(r.rows[0].id) };
  }

  async function claim(eventId) {
    const got = await read(`notification_events?id=eq.${enc(eventId)}&select=*`);
    const ev = got.ok && got.rows[0];
    if (!ev || ev.processed_at || ev.attempts >= MAX_ATTEMPTS) return null;
    if (ev.claimed_at && now() - Date.parse(ev.claimed_at) < LEASE_MS) return null;
    const stamp = new Date(now()).toISOString();
    const guard = `id=eq.${enc(eventId)}&processed_at=is.null&attempts=eq.${Number(ev.attempts) || 0}`;
    const r = await write(`notification_events?${guard}`, "PATCH", { attempts: (Number(ev.attempts) || 0) + 1, claimed_at: stamp });
    return r.ok && r.rows[0] ? r.rows[0] : null;
  }

  async function loadContext(ev) {
    const athleteId = String(ev.athlete_id);
    const coaches = ATHLETE_KINDS.includes(ev.kind) ? { rows: [] }
      : await read(`coach_athlete_assignments?athlete_id=eq.${enc(athleteId)}&status=eq.active&select=coach_id,athlete_id,status`);
    const ids = new Set([athleteId, ...admins]);
    (coaches.rows || []).forEach(a => ids.add(String(a.coach_id)));
    if (ev.coach_id) ids.add(String(ev.coach_id));
    const profileRows = await read(`profiles?or=(id.in.(${[...ids].map(enc).join(",")}),role.eq.admin)&select=id,role,full_name`);
    const profiles = {};
    (profileRows.rows || []).forEach(p => { profiles[String(p.id)] = p; });
    return { coaches: coaches.rows || [], profiles };
  }

  async function dispatch(eventId) {
    const ev = await claim(eventId);
    if (!ev) return { skipped: true };
    try {
      const ctx = await loadContext(ev);
      const recipients = recipientsFor(ev, { ...ctx, admins });
      const athleteName = ctx.profiles[String(ev.athlete_id)] && ctx.profiles[String(ev.athlete_id)].full_name;
      const coachName = ev.coach_id && ctx.profiles[String(ev.coach_id)] ? ctx.profiles[String(ev.coach_id)].full_name : "";
      const content = notificationFor(ev.kind, { athleteId: ev.athlete_id, athleteName, coachName, ref: ev.ref });
      let pushed = 0;
      if (content && recipients.length) {
        const rows = recipients.map(r => ({ event_id: ev.id, recipient_id: r.userId, app: r.app, kind: ev.kind,
          athlete_id: ev.athlete_id, title: content.title, body: content.body, url: content.url }));
        const ins = await write("notifications?on_conflict=event_id,recipient_id,app", "POST", rows,
          "resolution=ignore-duplicates,return=representation");
        if (!ins.ok) throw new Error("inbox_write_failed");
        let prefs = null;
        if (ATHLETE_KINDS.includes(ev.kind)) {
          const p = await read(`notification_preferences?user_id=eq.${enc(ev.athlete_id)}&select=${ATHLETE_PREF_COLUMNS.join(",")}`);
          prefs = (p.rows || [])[0] || null;
        }
        for (const row of ins.rows) {
          if (row.app === "athlete" && !athleteWantsPush(ev.kind, prefs)) continue;
          const out = push && push.notify ? await push.notify(row.recipient_id, row.app,
            { title: content.title, body: content.body, url: content.url, tag: content.tag, id: row.id }) : { sent: 0 };
          if (out && out.sent) {
            pushed += out.sent;
            await write(`notifications?id=eq.${enc(row.id)}`, "PATCH", { push_sent: out.sent }, "return=minimal");
          }
        }
      }
      await write(`notification_events?id=eq.${enc(ev.id)}`, "PATCH",
        { processed_at: new Date(now()).toISOString(), last_error: null }, "return=minimal");
      return { recipients: recipients.length, pushed };
    } catch (err) {
      await write(`notification_events?id=eq.${enc(ev.id)}`, "PATCH",
        { claimed_at: null, last_error: String(err && err.message || "dispatch_failed").slice(0, 300) }, "return=minimal");
      return { error: true };
    }
  }

  /** enqueue + dispatch in one go, for events the server itself creates. Never throws. */
  async function emit(event) {
    try {
      const q = await enqueue(event);
      if (q.ok && q.id) return await dispatch(q.id);
      return q;
    } catch {
      return { error: true };
    }
  }

  async function drain(limit = DRAIN_BATCH) {
    const since = new Date(now() - DRAIN_MAX_AGE_MS).toISOString();
    const r = await read(`notification_events?processed_at=is.null&attempts=lt.${MAX_ATTEMPTS}` +
      `&created_at=gt.${enc(since)}&select=id&order=created_at.asc&limit=${Math.min(Math.max(1, limit), 50)}`);
    let done = 0;
    for (const row of r.rows || []) {
      const out = await dispatch(row.id);
      if (out && !out.skipped && !out.error) done += 1;
    }
    return { pending: (r.rows || []).length, dispatched: done };
  }

  async function list(userId, app, { limit = 30 } = {}) {
    const n = Math.min(Math.max(1, Number(limit) || 30), 50);
    const base = `notifications?recipient_id=eq.${enc(userId)}&app=eq.${app}`;
    const [items, unread] = await Promise.all([
      read(`${base}&select=id,kind,athlete_id,title,body,url,created_at,read_at&order=created_at.desc&limit=${n}`),
      read(`${base}&read_at=is.null&select=id&limit=100`)
    ]);
    if (!items.ok) return { ok: false };
    return { ok: true, items: items.rows, unread: (unread.rows || []).length };
  }

  /** Marks the caller's own notifications read: by ids, by kinds (e.g. on opening a thread), or all. */
  async function markRead(userId, app, { ids, kinds, athleteId, all } = {}) {
    let filter = `recipient_id=eq.${enc(userId)}&app=eq.${app}&read_at=is.null`;
    if (Array.isArray(ids) && ids.length) {
      const clean = ids.map(String).filter(id => UUID.test(id)).slice(0, 100);
      if (!clean.length) return { ok: true };
      filter += `&id=in.(${clean.map(enc).join(",")})`;
    } else if (Array.isArray(kinds) && kinds.length) {
      const clean = kinds.filter(k => NOTIFICATION_KINDS.includes(k));
      if (!clean.length) return { ok: true };
      filter += `&kind=in.(${clean.join(",")})`;
      if (athleteId && UUID.test(String(athleteId))) filter += `&athlete_id=eq.${enc(athleteId)}`;
    } else if (all !== true) return { ok: false };
    const r = await write(`notifications?${filter}`, "PATCH", { read_at: new Date(now()).toISOString() }, "return=minimal");
    return { ok: r.ok };
  }

  async function getPrefs(userId) {
    const r = await read(`notification_preferences?user_id=eq.${enc(userId)}&select=${ATHLETE_PREF_COLUMNS.join(",")},push_prompt_answer`);
    const row = (r.rows || [])[0] || {};
    const out = {};
    ATHLETE_PREF_COLUMNS.forEach(c => { out[c] = row[c] !== false; });
    out.push_prompt_answer = row.push_prompt_answer || null;
    return { ok: r.ok, prefs: out };
  }

  async function savePrefs(userId, input) {
    const patch = { user_id: userId, updated_at: new Date(now()).toISOString() };
    ATHLETE_PREF_COLUMNS.forEach(c => { if (typeof (input || {})[c] === "boolean") patch[c] = input[c]; });
    if (["enabled", "later", "unavailable"].includes(input && input.push_prompt_answer)) {
      patch.push_prompt_answer = input.push_prompt_answer;
      patch.push_prompt_at = new Date(now()).toISOString();
    }
    const r = await write("notification_preferences?on_conflict=user_id", "POST", patch, "resolution=merge-duplicates,return=minimal");
    return { ok: r.ok };
  }

  return { enqueue, dispatch, emit, drain, list, markRead, getPrefs, savePrefs };
}
