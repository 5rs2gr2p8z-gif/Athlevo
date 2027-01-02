/*
 * Athlevo Retention Engine: reads, writes and scheduled sending.
 *
 *   makeEngagement(deps).athlete(req, res)    action=engagement           the signed-in athlete, their own data only
 *   makeEngagement(deps).dispatch(req, res)   action=engagement_dispatch  the scheduled run (safe to call by anyone, any number of times)
 *   makeEngagement(deps).coachOps(studio)     operations mounted inside Coach Studio, after its own sign-in and access checks
 *
 * Without the database update every read answers { available: false } and the app shows nothing new.
 */
import { personalCoach } from "../personalCoach.js";
import {
  addDays, daysBetween, weekStart, protectedRanges, computeStreak, roadmap, weekBalance, withRecordedRuns, sessionMinutes, measuredLoad, weekAdherence, weeklySummary,
  engagementReport, engagedDays, inQuietHours, pushLifetime, minutesOf, validTimezone, localClock, dueNotification, reachedMilestone, workoutWaiting, reviewNotification,
  BREAK_KINDS, PHASE_KINDS, LEVELS, ATHLETE_BREAK_MAX_DAYS, ATHLETE_BREAK_BACKDATE_DAYS
} from "./engine.js";
import { SWITCHES, prefsView, zoneOf } from "./preferences.js";
import { ACKNOWLEDGMENTS } from "../workoutReports.js";
import { extraHeading } from "../extraWorkouts.js";
import { dateKeyIn, STUDIO_TIMEZONE } from "../coachStudio/engine.js";
import { canView, canWrite, isUuid } from "../coachStudio/access.js";
import { athleteReview } from "../coachStudio/progressReview.js";

const enc = v => encodeURIComponent(String(v));
const HISTORY_DAYS = 400;
const HOUR = 3600000;
const REVIEW_GAP_MS = 30 * 60000;
const SESSION_COLS = "id,user_id,session_date,title,session_type,sport,status,coach_draft,duration_minutes,distance_km,intensity,main_set,structure,strength";
const EXEC_COLS = "user_id,training_session_id,status,completed_at,updated_at,actual_duration_minutes,actual_distance_km,imported_activity_id";
const ACTIVITY_COLS = "id,sport_type,activity_type,user_id,start_date,distance_meters,moving_time_seconds,training_load:raw_data->training_load,zones:raw_data->provider_payload->icu_hr_zone_times";

const clean = (v, max) => typeof v === "string" ? v.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) || null : null;
function day(v) {
  const k = String(v || "").slice(0, 10);
  const t = /^\d{4}-\d{2}-\d{2}$/.test(k) ? Date.parse(k + "T00:00:00Z") : NaN;
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === k ? k : null;
}
const time = v => minutesOf(v) === null || !/^\d{2}:\d{2}(:\d{2})?$/.test(String(v)) ? null : String(v).slice(0, 5);
const breakView = b => ({ id: b.id, kind: b.kind, label: BREAK_KINDS[b.kind] || "Break", starts_on: String(b.starts_on).slice(0, 10), ends_on: String(b.ends_on).slice(0, 10), source: b.source });

export function makeEngagement({ sbRead, sbWrite, rpc, getUser, push = null, messages = null, isTest = () => false, notificationsOn = () => true, now = () => new Date().toISOString() }) {
  const readIn = async (table, column, ids, rest) => {
    const parts = [];
    for (let i = 0; i < ids.length; i += 60) parts.push(ids.slice(i, i + 60));
    const got = await Promise.all(parts.map(c => pages(`${table}?${column}=in.(${c.map(enc).join(",")})&${rest}`)));
    return { ok: got.every(g => g.ok), status: (got.find(g => !g.ok) || {}).status, rows: got.flatMap(g => g.rows) };
  };
  // PostgREST answers at most 1000 rows at a time.
  async function pages(path) {
    const rows = [];
    for (let at = 0; at < 20000; at += 1000) {
      const r = await sbRead(`${path}&limit=1000&offset=${at}`);
      if (!r.ok) return { ok: false, status: r.status, rows };
      rows.push(...(r.rows || []));
      if ((r.rows || []).length < 1000) break;
    }
    return { ok: true, rows };
  }

  // The photo column is not in every database: the names must still arrive without it.
  // Once refused it is not asked for again, so Home does not wait for a read that cannot work.
  let photoColumn = true;
  const coachProfiles = async ids => {
    const full = photoColumn ? await readIn("profiles", "id", ids, "select=id,full_name,profile_photo_url") : { ok: false };
    if (full.status === 400) photoColumn = false;
    return full.ok ? full : readIn("profiles", "id", ids, "select=id,full_name");
  };

  /* ───────────────────────────── athlete ───────────────────────────── */

  async function home(userId, tz) {
    const nowIso = now(), today = dateKeyIn(nowIso, tz), dayOf = v => dateKeyIn(v, tz);
    const thisWeek = weekStart(today), lastWeek = addDays(thisWeek, -7), id = enc(userId);
    const [days, breaks, phases, sessions, activities, readiness, acks, prefs, asg, prof, checkDays, wrote, sent, review] = await Promise.all([
      sbRead(`athlete_app_days?user_id=eq.${id}&day=gte.${addDays(today, -HISTORY_DAYS)}&select=day&order=day.desc&limit=500`),
      sbRead(`athlete_breaks?athlete_id=eq.${id}&cancelled_at=is.null&ends_on=gte.${addDays(today, -HISTORY_DAYS)}&select=*&order=starts_on.desc&limit=200`),
      sbRead(`coaching_phases?athlete_id=eq.${id}&select=*&order=starts_on.asc&limit=100`),
      sbRead(`training_sessions?user_id=eq.${id}&session_date=gte.${lastWeek}&session_date=lte.${addDays(thisWeek, 6)}&select=${SESSION_COLS}&order=session_date.asc&limit=200`),
      sbRead(`activities?user_id=eq.${id}&raw_data->superseded=is.null&start_date=gte.${addDays(lastWeek, -1)}T00:00:00Z&select=${ACTIVITY_COLS}&order=start_date.asc&limit=200`),
      sbRead(`daily_readiness?user_id=eq.${id}&readiness_date=gte.${lastWeek}&select=readiness_date&limit=60`),
      sbRead(`workout_acknowledgments?athlete_id=eq.${id}&created_at=gte.${addDays(lastWeek, -1)}T00:00:00Z&select=*&order=created_at.desc&limit=100`),
      sbRead(`engagement_preferences?user_id=eq.${id}&select=*`),
      personalCoach({ read: sbRead, write: sbWrite, rpc, athleteId: userId }).then(c => ({ ok: c.ok, rows: c.resolved.coachId ? [{ coach_id: c.resolved.coachId }] : [] })),
      sbRead(`profiles?id=eq.${id}&select=target_race,race_date,goal`),
      sbRead(`daily_readiness?user_id=eq.${id}&readiness_date=gte.${addDays(today, -HISTORY_DAYS)}&select=readiness_date&order=readiness_date.desc&limit=500`),
      sbRead(`coach_messages?athlete_id=eq.${id}&sender_role=eq.athlete&created_at=gte.${addDays(today, -HISTORY_DAYS)}T00:00:00Z&select=sender_role,created_at&order=created_at.desc&limit=1000`),
      sbRead(`workout_execution_records?user_id=eq.${id}&created_at=gte.${addDays(today, -HISTORY_DAYS)}T00:00:00Z&select=created_at&order=created_at.desc&limit=1000`),
      sbRead(`coaching_progress_reviews?athlete_id=eq.${id}&status=eq.shared&shared_at=gte.${addDays(today, -45)}T00:00:00Z&select=*&order=shared_at.desc&limit=1`)
    ]);
    if (!days.ok || !breaks.ok || !phases.ok || !acks.ok || !prefs.ok) return { available: false };
    const S = (sessions.rows || []).filter(s => s.coach_draft !== true);
    const ackSessions = [...new Set((acks.rows || []).map(a => a.training_session_id))].slice(0, 60);
    const coachIds = [...new Set([...(asg.rows || []), ...(acks.rows || []), ...(review.rows || [])].map(a => a.coach_id).filter(Boolean))].slice(0, 20);
    const assigned = (asg.rows || []).map(a => String(a.coach_id)), seasonStart = (phases.rows || []).map(x => String(x.starts_on).slice(0, 10)).sort()[0] || null;
    const [exec, titles, coaches, notes, season] = await Promise.all([
      S.length ? readIn("workout_execution_records", "training_session_id", S.map(s => s.id), `user_id=eq.${id}&select=${EXEC_COLS}`) : { ok: true, rows: [] },
      ackSessions.length ? readIn("training_sessions", "id", ackSessions, `user_id=eq.${id}&select=id,title,session_date`) : { ok: true, rows: [] },
      coachIds.length ? coachProfiles(coachIds) : { ok: true, rows: [] },
      // Extras: without an answer they are simply not shown.
      assigned.length ? sbRead(`coach_messages?athlete_id=eq.${id}&coach_id=in.(${assigned.map(enc).join(",")})&sender_role=eq.coach&created_at=gte.${addDays(today, -7)}T00:00:00Z&select=id,coach_id,body,created_at,read_at&order=created_at.desc&limit=3`) : { ok: true, rows: [] },
      seasonStart && seasonStart <= today ? sbRead(`workout_execution_records?user_id=eq.${id}&status=in.(completed,modified)&completed_at=gte.${seasonStart}T00:00:00Z&select=id,training_session_id&limit=1000`) : { ok: false, rows: [] }
    ]);
    // A database that did not answer is not a week without training.
    if (![sessions, activities, readiness, asg, exec].every(r => r.ok)) return null;
    const ranges = protectedRanges(breaks.rows, phases.rows);
    const counted = withRecordedRuns({ sessions: S, executions: exec.rows, activities: activities.rows, dayOf });
    const dayList = (days.rows || []).map(d => String(d.day).slice(0, 10));
    const touch = engagedDays({ opened: dayList, checkins: (checkDays.rows || []).map(r => r.readiness_date), messages: wrote.rows || [], reports: sent.rows || [], dayOf });
    const shared = athleteReview((review.rows || [])[0]);
    const p = (prof.rows || [])[0] || {};
    const map = roadmap({ phases: phases.rows, today, raceDate: p.race_date, raceName: p.target_race, goal: p.goal });
    const title = new Map((titles.rows || []).map(t => [String(t.id), t]));
    // A reviewed workout that was not planned: its report's own id stands where the workout's id would be.
    const unplanned = ackSessions.filter(x => !title.has(String(x)));
    if (titles.ok && unplanned.length) {
      const reports = await readIn("workout_execution_records", "id", unplanned, `user_id=eq.${id}&training_session_id=is.null&imported_activity_id=not.is.null&select=id,imported_activity_id`);
      const done = (reports.rows || []).length ? await readIn("activities", "id", reports.rows.map(x => x.imported_activity_id), `user_id=eq.${id}&select=id,user_id,sport_type,activity_type,start_date,timezone,raw_data`) : { rows: [] };
      const byId = new Map((done.rows || []).map(a => [String(a.id), a]));
      for (const x of reports.rows || []) title.set(String(x.id), extraHeading(String(x.id), byId.get(String(x.imported_activity_id))));
    }
    const coachName = new Map(coaches.rows.map(c => [String(c.id), c.full_name || "Your coach"]));
    const photo = new Map(coaches.rows.map(c => [String(c.id), /^https:\/\//.test(String(c.profile_photo_url || "")) ? c.profile_photo_url : null]));
    const written = (notes.rows || []).find(m => clean(m.body, 400) && m.body !== "Photo");
    const current = (breaks.rows || []).find(b => String(b.starts_on).slice(0, 10) <= today && String(b.ends_on).slice(0, 10) >= today);
    const next = (breaks.rows || []).find(b => String(b.starts_on).slice(0, 10) > today);
    return {
      available: true, today, timezone: tz, coached: (asg.rows || []).length > 0,
      streak: computeStreak({ days: touch, today, ranges }), reminders: Boolean(pushOn()), message_alerts: Boolean(messages && messages.enabled()),
      break: current ? breakView(current) : null, next_break: next ? breakView(next) : null,
      break_kinds: Object.entries(BREAK_KINDS).map(([key, label]) => ({ key, label })), break_max_days: ATHLETE_BREAK_MAX_DAYS,
      checkin: { done_today: (readiness.rows || []).some(r => String(r.readiness_date).slice(0, 10) === today), this_week: (readiness.rows || []).filter(r => String(r.readiness_date).slice(0, 10) >= thisWeek).length },
      balance: weekBalance({ sessions: S, executions: counted, phase: map.current, start: thisWeek, today }),
      sessions_today: S.filter(s => String(s.session_date).slice(0, 10) === today).map(s => { const m = sessionMinutes(s); return { id: s.id, low: Math.round(m.low), high: Math.round(m.high), anaerobic: Math.round(m.anaerobic), estimated: m.estimated }; }),
      coach: assigned.length ? { name: coachName.get(assigned[0]) || "Your coach", photo: photo.get(assigned[0]) || null } : null,
      // The coach's own latest words from the last week. Reading them here does not mark them as read.
      coach_note: written ? { coach_name: coachName.get(String(written.coach_id)) || "Your coach", photo: photo.get(String(written.coach_id)) || null, text: String(written.body).trim(), at: written.created_at, date: dayOf(written.created_at), new: !written.read_at } : null,
      season: season.ok ? { since: seasonStart, workouts: new Set((season.rows || []).map(x => String(x.training_session_id || x.id))).size } : null, // a workout that was not planned has only its own id
      adherence: weekAdherence({ sessions: S, executions: counted, start: thisWeek, today }),
      measured: measuredLoad(activities.rows, thisWeek, dayOf),
      roadmap: map,
      reviews: (acks.rows || []).filter(a => String(a.updated_at) >= addDays(today, -7)).slice(0, 5).map(a => ({
        id: a.id, training_session_id: a.training_session_id, coach_name: coachName.get(String(a.coach_id)) || "Your coach", photo: photo.get(String(a.coach_id)) || null, title: (title.get(String(a.training_session_id)) || {}).title || "Workout",
        date: String((title.get(String(a.training_session_id)) || {}).session_date || "").slice(0, 10) || null, text: a.ack ? ACKNOWLEDGMENTS[a.ack] : null, reviewed_at: a.updated_at, new: !a.seen_at
      })),
      // Only a review the coach shared, with the facts as they were that day.
      progress_review: shared ? { ...shared, coach_name: coachName.get(String(shared.coach_id)) || "Your coach", photo: photo.get(String(shared.coach_id)) || null, date: dayOf(shared.shared_at) } : null,
      weekly: weeklySummary({ sessions: S, executions: counted, activities: activities.rows, readiness: readiness.rows, days: dayList, acknowledgments: acks.rows, ranges, start: lastWeek, dayOf }),
      preferences: prefsView((prefs.rows || [])[0])
    };
  }

  async function open(userId, tz) {
    await rpc("athlevo_record_app_day", { p_user: userId, p_day: dateKeyIn(now(), tz) });
    // The phone's timezone, for people who already chose a notification time.
    await sbWrite(`engagement_preferences?user_id=eq.${enc(userId)}&timezone=neq.${enc(tz)}`, "PATCH", { timezone: tz }, "return=minimal");
  }

  async function breakStart(userId, b, tz) {
    const today = dateKeyIn(now(), tz), from = day(b.starts_on), to = day(b.ends_on);
    if (!Object.hasOwn(BREAK_KINDS, String(b.kind))) return [400, "Choose a reason for the break."];
    if (!from || !to || to < from) return [400, "Choose when the break starts and ends."];
    if (from < addDays(today, -ATHLETE_BREAK_BACKDATE_DAYS)) return [400, `A break can start up to ${ATHLETE_BREAK_BACKDATE_DAYS} days ago.`];
    if (from > addDays(today, 60) || to < today) return [400, "Choose dates from today on."];
    if (daysBetween(from, to) + 1 > ATHLETE_BREAK_MAX_DAYS) return [400, `You can set up to ${ATHLETE_BREAK_MAX_DAYS} days yourself. Message your coach for a longer break.`];
    const clash = await sbRead(`athlete_breaks?athlete_id=eq.${enc(userId)}&cancelled_at=is.null&starts_on=lte.${to}&ends_on=gte.${from}&select=id&limit=1`);
    if (!clash.ok) return [503, "Breaks are not available right now."];
    if (clash.rows.length) return [409, "These dates are already part of a break."];
    const r = await sbWrite("athlete_breaks", "POST", { athlete_id: userId, kind: b.kind, starts_on: from, ends_on: to, source: "athlete", created_by: userId });
    return r.ok ? null : [503, "The break could not be saved."];
  }
  async function endBreak(row, today) {
    const started = String(row.starts_on).slice(0, 10) < today;
    return sbWrite(`athlete_breaks?id=eq.${enc(row.id)}`, "PATCH", started ? { ends_on: addDays(today, -1) } : { cancelled_at: now() });
  }
  async function breakEnd(userId, b, tz) {
    if (!isUuid(b.id)) return [400, "Unknown break."];
    const r = await sbRead(`athlete_breaks?id=eq.${enc(b.id)}&athlete_id=eq.${enc(userId)}&cancelled_at=is.null&select=*`);
    if (!r.ok) return [503, "Breaks are not available right now."];
    if (!r.rows.length) return [404, "That break was not found."];
    if (r.rows[0].source !== "athlete") return [403, "Your coach set this break. Message them to change it."];
    return (await endBreak(r.rows[0], dateKeyIn(now(), tz))).ok ? null : [503, "The break could not be changed."];
  }

  async function savePrefs(userId, b, tz) {
    const have = await sbRead(`engagement_preferences?user_id=eq.${enc(userId)}&select=*`);
    if (!have.ok) return [503, "Notification settings are not available right now."];
    const next = { ...prefsView(have.rows[0]), timezone: tz };
    for (const k of SWITCHES) if (typeof b[k] === "boolean") next[k] = b[k];
    for (const k of ["remind_at", "quiet_from", "quiet_to"]) if (b[k] !== undefined) { const t = time(b[k]); if (!t) return [400, "Enter a time such as 07:00."]; next[k] = t; }
    if ((next.workout_on || next.checkin_on || next.milestones_on || next.weekly_on) && inQuietHours(minutesOf(next.remind_at), next.quiet_from, next.quiet_to)) return [400, "Your reminder time is inside your quiet hours. Change one of them."];
    const r = await sbWrite("engagement_preferences?on_conflict=user_id", "POST", { user_id: userId, ...next, updated_at: now() }, "resolution=merge-duplicates,return=representation");
    return r.ok ? null : [503, "Your settings could not be saved."];
  }

  async function athlete(req, res) {
    const send = (code, payload) => { if (res.setHeader) res.setHeader("Cache-Control", "no-store"); return res.status(code).json(payload); };
    try {
      if (req.method !== "GET" && req.method !== "POST") return send(405, { error: "Method not allowed." });
      const h = (req.headers && (req.headers.authorization || req.headers.Authorization)) || "";
      const token = h.startsWith("Bearer ") ? h.slice(7).trim() : null;
      const user = token ? await getUser(token) : null;
      if (!user || !user.id) return send(401, { error: "Sign in to continue." });
      let b = req.body || {};
      if (typeof b === "string") { try { b = JSON.parse(b); } catch { b = {}; } }
      const tz = validTimezone(req.method === "GET" ? req.query && req.query.tz : b.tz) || STUDIO_TIMEZONE;
      const uid = String(user.id);
      if (req.method === "POST") {
        let bad = null;
        // Opening the app: recorded when possible, never an error for the athlete.
        if (b.op === "open") await open(uid, tz).catch(() => null);
        else if (b.op === "break_start") bad = await breakStart(uid, b, tz);
        else if (b.op === "break_end") bad = await breakEnd(uid, b, tz);
        else if (b.op === "preferences") bad = await savePrefs(uid, b, tz);
        else if (b.op === "reviews_seen") await sbWrite(`workout_acknowledgments?athlete_id=eq.${enc(uid)}&seen_at=is.null`, "PATCH", { seen_at: now() }, "return=minimal");
        else if (b.op === "progress_review_seen") { if (isUuid(b.id)) await sbWrite(`coaching_progress_reviews?id=eq.${enc(b.id)}&athlete_id=eq.${enc(uid)}&status=eq.shared&seen_at=is.null`, "PATCH", { seen_at: now() }, "return=minimal"); }
        else if (b.op === "notification_opened") {
          if (["workout", "checkin", "weekly", "milestone", "review"].includes(b.kind)) await sbWrite(`engagement_notifications?user_id=eq.${enc(uid)}&kind=eq.${b.kind}&opened_at=is.null&sent_at=gte.${enc(new Date(Date.parse(now()) - 48 * HOUR).toISOString())}`, "PATCH", { opened_at: now() }, "return=minimal");
        } else bad = [400, "Unknown operation."];
        if (bad) return send(bad[0], { error: bad[1] });
      }
      const out = await home(uid, tz);
      return out ? send(200, out) : send(503, { error: "Your week could not be loaded. Try again in a moment." });
    } catch {
      return send(500, { error: "Something went wrong. Please try again." });
    }
  }

  /* ───────────────────────── notifications ─────────────────────────── */

  // Off until the owner switches delivery on: nothing is sent, and the app does not offer it.
  const pushOn = () => { const p = notificationsOn() && push && push(); return p && p.config.enabled ? p : null; };

  /** Tells an athlete their coach reviewed workouts: once, together, never in quiet hours. */
  async function announceReviews(athleteId) {
    const p = pushOn();
    if (!p) return false;
    const nowMs = Date.parse(now()), id = enc(athleteId);
    const [prefs, last] = await Promise.all([
      sbRead(`engagement_preferences?user_id=eq.${id}&select=*`),
      sbRead(`engagement_notifications?user_id=eq.${id}&kind=eq.review&sent_at=gte.${enc(new Date(nowMs - REVIEW_GAP_MS).toISOString())}&select=id&limit=1`)
    ]);
    if (!prefs.ok || !last.ok || last.rows.length) return false; // several at once: the scheduled run sends the rest as one
    const pr = prefsView(prefs.rows[0]);
    const minute = localClock(now(), zoneOf(pr)).minute;
    if (!pr.reviews_on || inQuietHours(minute, pr.quiet_from, pr.quiet_to)) return false;
    // Claimed first, so two runs at once can never both send.
    const claimed = await sbWrite(`workout_acknowledgments?athlete_id=eq.${id}&notified_at=is.null&seen_at=is.null&created_at=gte.${enc(new Date(nowMs - 48 * HOUR).toISOString())}`, "PATCH", { notified_at: now() });
    if (!claimed.ok || !claimed.rows.length) return false;
    return deliver(p, athleteId, { ...reviewNotification(claimed.rows.length), ttl: pushLifetime(minute, pr, 12) }, "review:" + claimed.rows.map(r => r.id).sort()[0]);
  }

  async function deliver(p, userId, note, key) {
    const log = await sbWrite("engagement_notifications?on_conflict=dedupe_key", "POST", { user_id: userId, kind: note.kind, dedupe_key: key, sent_at: now() }, "resolution=ignore-duplicates,return=representation");
    if (!log.ok || !log.rows.length) return false;
    const out = await p.notify(userId, "athlete", note);
    if (out.sent) await sbWrite(`engagement_notifications?id=eq.${enc(log.rows[0].id)}`, "PATCH", { devices: out.sent }, "return=minimal");
    return Boolean(out.sent);
  }

  async function runDispatch() {
    // Two separate switches: messages held in quiet hours, and the optional reminders.
    const p = pushOn(), held = Boolean(messages && messages.enabled());
    if (!p && !held) return { skipped: "notifications_off" };
    if ((await rpc("athlevo_engagement_claim_run", {})) !== true) return { skipped: "recent_run" };
    if (held) await messages.deliverHeld().catch(() => 0);
    if (!p) return { sent: 0 };
    const nowIso = now(), cutoff = enc(new Date(Date.parse(nowIso) - 48 * HOUR).toISOString());
    let sent = 0;
    const waiting = await sbRead(`workout_acknowledgments?notified_at=is.null&seen_at=is.null&created_at=gte.${cutoff}&select=athlete_id&order=created_at.asc&limit=500`);
    for (const id of [...new Set((waiting.rows || []).map(r => String(r.athlete_id)))]) if (await announceReviews(id)) sent += 1;

    const prefs = await pages("engagement_preferences?or=(workout_on.is.true,checkin_on.is.true,milestones_on.is.true,weekly_on.is.true)&select=*&order=user_id.asc");
    const due = prefs.rows.map(r => { const pr = prefsView(r); return { id: String(r.user_id), prefs: pr, clock: localClock(nowIso, zoneOf(pr)) }; })
      // Only the people whose hour it is need any further reading.
      .filter(x => dueNotification({ prefs: { ...x.prefs, workout_on: true }, clock: x.clock, checkedIn: false, workout: true, onBreak: false, lastOpenDay: x.clock.day }));
    if (due.length) {
      const ids = due.map(x => x.id), lo = addDays(due.map(x => x.clock.day).sort()[0], -15), hi = due.map(x => x.clock.day).sort().pop();
      const [days, ready, breaks, phases, sess, exec, acts, total, told] = await Promise.all([
        readIn("athlete_app_days", "user_id", ids, `day=gte.${lo}&select=user_id,day&order=user_id.asc,day.asc`),
        readIn("daily_readiness", "user_id", ids, `readiness_date=gte.${addDays(hi, -1)}&select=user_id,readiness_date&order=user_id.asc`),
        readIn("athlete_breaks", "athlete_id", ids, `cancelled_at=is.null&ends_on=gte.${addDays(hi, -1)}&select=*&order=id.asc`),
        readIn("coaching_phases", "athlete_id", ids, `kind=eq.break&ends_on=gte.${addDays(hi, -1)}&select=*&order=id.asc`),
        readIn("training_sessions", "user_id", ids, `session_date=gte.${addDays(hi, -1)}&session_date=lte.${hi}&select=id,user_id,session_date,title,session_type,sport,status,coach_draft&order=id.asc`),
        readIn("workout_execution_records", "user_id", ids, `updated_at=gte.${addDays(hi, -2)}T00:00:00Z&select=${EXEC_COLS}&order=id.asc`),
        readIn("activities", "user_id", ids, `raw_data->superseded=is.null&start_date=gte.${addDays(lo, 13)}T00:00:00Z&select=${ACTIVITY_COLS}&order=start_date.asc`),
        readIn("workout_execution_records", "user_id", due.filter(x => x.prefs.milestones_on).map(x => x.id), "status=in.(completed,modified)&select=user_id,training_session_id,completed_at&order=id.asc"),
        readIn("engagement_notifications", "user_id", ids, `kind=eq.milestone&sent_at=gte.${enc(new Date(Date.parse(nowIso) - 96 * HOUR).toISOString())}&select=user_id&order=id.asc`)
      ]);
      // Not knowing about a break is a reason to stay quiet, not to send.
      if ([days, ready, breaks, phases, sess, exec, acts, total, told].every(r => r.ok)) for (const x of due) {
        const mine = (r, k = "user_id") => r.rows.filter(y => String(y[k]) === x.id), d = x.clock.day;
        const today = mine(sess).filter(y => y.coach_draft !== true && String(y.session_date).slice(0, 10) === d);
        const executions = withRecordedRuns({ sessions: today, executions: mine(exec), activities: mine(acts), dayOf: v => dateKeyIn(v, zoneOf(x.prefs)) });
        const done = mine(total), since = Date.parse(nowIso) - 48 * HOUR;
        const milestone = mine(told).length ? null : reachedMilestone({ total: done.length, recent: done.filter(y => Date.parse(y.completed_at) >= since).length });
        const ranges = protectedRanges(mine(breaks, "athlete_id"), mine(phases, "athlete_id"));
        const note = dueNotification({
          prefs: x.prefs, clock: x.clock, checkedIn: mine(ready).some(r => String(r.readiness_date).slice(0, 10) === d),
          workout: workoutWaiting({ sessions: today, executions, day: d }), milestone, onBreak: ranges.some(r => d >= r.starts_on && d <= r.ends_on),
          lastOpenDay: mine(days).map(y => String(y.day).slice(0, 10)).sort().pop() || null
        });
        if (note && await deliver(p, x.id, { ...note, ttl: pushLifetime(x.clock.minute, x.prefs, 3) }, `daily:${x.id}:${d}`)) sent += 1;
      }
    }
    return { sent };
  }
  async function dispatch(req, res) {
    if (res.setHeader) res.setHeader("Cache-Control", "no-store");
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed." });
    // Says nothing about who or how many: the address is public.
    try { await runDispatch(); return res.status(200).json({ ok: true }); } catch { return res.status(200).json({ ok: false }); }
  }

  /* ─────────────────────────── Coach Studio ────────────────────────── */

  function coachOps({ scopeAthleteIds, audit }) {
    const gate = (ctx, id, write) => !isUuid(id) ? [400, { error: "athlete_id is required." }]
      : !canView(ctx, id) ? [403, { error: "You are not assigned to this athlete." }]
        : write && !canWrite(ctx, id) ? [403, { error: "Your assignment to this athlete is read-only." }] : null;
    const missing = [503, { error: "The retention database update has not been applied yet." }];
    // An administrator may open any coached athlete, never someone else's account.
    const coached = async (ctx, id) => ctx.role !== "admin" || (await scopeAthleteIds(ctx)).includes(id);

    async function opEngagementAthlete(ctx, q) {
      const id = String(q.athlete_id || ""), no = gate(ctx, id, false);
      if (no) return no;
      if (!await coached(ctx, id)) return [404, { error: "This athlete is not a coached athlete." }];
      const today = dateKeyIn(now()), start = weekStart(today);
      const [days, breaks, phases, sessions, prof, checkDays, wrote, acts, sent] = await Promise.all([
        sbRead(`athlete_app_days?user_id=eq.${enc(id)}&day=gte.${addDays(today, -HISTORY_DAYS)}&select=day&order=day.desc&limit=500`),
        sbRead(`athlete_breaks?athlete_id=eq.${enc(id)}&cancelled_at=is.null&ends_on=gte.${addDays(today, -HISTORY_DAYS)}&select=*&order=starts_on.desc&limit=200`),
        sbRead(`coaching_phases?athlete_id=eq.${enc(id)}&select=*&order=starts_on.asc&limit=100`),
        sbRead(`training_sessions?user_id=eq.${enc(id)}&session_date=gte.${start}&session_date=lte.${addDays(start, 6)}&select=${SESSION_COLS}&limit=100`),
        sbRead(`profiles?id=eq.${enc(id)}&select=target_race,race_date,goal`),
        sbRead(`daily_readiness?user_id=eq.${enc(id)}&readiness_date=gte.${addDays(today, -HISTORY_DAYS)}&select=readiness_date&order=readiness_date.desc&limit=500`),
        sbRead(`coach_messages?athlete_id=eq.${enc(id)}&sender_role=eq.athlete&created_at=gte.${addDays(today, -HISTORY_DAYS)}T00:00:00Z&select=sender_role,created_at&order=created_at.desc&limit=1000`),
        sbRead(`activities?user_id=eq.${enc(id)}&raw_data->superseded=is.null&start_date=gte.${addDays(start, -1)}T00:00:00Z&select=${ACTIVITY_COLS}&order=start_date.asc&limit=200`),
        sbRead(`workout_execution_records?user_id=eq.${enc(id)}&created_at=gte.${addDays(today, -HISTORY_DAYS)}T00:00:00Z&select=created_at&order=created_at.desc&limit=1000`)
      ]);
      if (!days.ok || !breaks.ok || !phases.ok) return { available: false };
      if (!sessions.ok) return [503, { error: "This athlete's week could not be loaded." }];
      const S = sessions.rows.filter(s => s.coach_draft !== true);
      const exec = S.length ? await readIn("workout_execution_records", "training_session_id", S.map(s => s.id), `user_id=eq.${enc(id)}&select=${EXEC_COLS}`) : { rows: [] };
      const p = (prof.rows || [])[0] || {}, map = roadmap({ phases: phases.rows, today, raceDate: p.race_date, raceName: p.target_race, goal: p.goal });
      return {
        available: true, today, can_write: canWrite(ctx, id), roadmap: map, target: { goal: p.goal || null, race: p.target_race || null, race_date: p.race_date ? String(p.race_date).slice(0, 10) : null },
        streak: computeStreak({ days: engagedDays({ opened: days.rows.map(d => d.day), checkins: (checkDays.rows || []).map(r => r.readiness_date), messages: wrote.rows || [], reports: sent.rows || [], dayOf: v => dateKeyIn(v) }), today, ranges: protectedRanges(breaks.rows, phases.rows) }),
        breaks: breaks.rows.filter(b => String(b.ends_on).slice(0, 10) >= addDays(today, -30)).map(breakView),
        balance: weekBalance({ sessions: S, executions: withRecordedRuns({ sessions: S, executions: exec.rows, activities: acts.rows, dayOf: v => dateKeyIn(v) }), phase: map.current, start }),
        phase_kinds: Object.entries(PHASE_KINDS).map(([key, label]) => ({ key, label })), break_kinds: Object.entries(BREAK_KINDS).map(([key, label]) => ({ key, label }))
      };
    }

    /** One checked phase, or what is wrong with it. */
    function phaseRow(ctx, id, b) {
      const kind = String(b.kind || ""), from = day(b.starts_on), to = day(b.ends_on);
      if (!Object.hasOwn(PHASE_KINDS, kind)) return { error: "Choose a phase type." };
      if (!from || !to || to < from) return { error: "Choose a start and an end date." };
      if (daysBetween(from, to) > 366) return { error: "A phase can last up to a year." };
      const row = { athlete_id: id, kind, name: clean(b.name, 60) || PHASE_KINDS[kind], starts_on: from, ends_on: to, focus: clean(b.focus, 240), updated_by: ctx.userId };
      const max = { low: 3000, high: 1200, anaerobic: 300 };
      for (const k of LEVELS) {
        const v = b[k + "_minutes"];
        if (v === null || v === undefined || v === "") { row[k + "_minutes"] = null; continue; }
        const n = Number(v);
        if (!Number.isInteger(n) || n < 0 || n > max[k]) return { error: `Weekly minutes must be whole numbers (up to ${max[k]} for ${k === "anaerobic" ? "anaerobic" : k + " aerobic"}).` };
        row[k + "_minutes"] = n;
      }
      if (b.milestones !== undefined) {
        const list = (Array.isArray(b.milestones) ? b.milestones : []).filter(m => m && (m.title || m.date));
        if (list.length > 6) return { error: "A phase can hold up to six milestones." };
        const tidy = list.map(m => ({ date: day(m.date), title: clean(m.title, 80) }));
        if (tidy.some(m => !m.date || !m.title || m.date < from || m.date > to)) return { error: "Each milestone needs a name and a date inside the phase." };
        row.milestones = tidy.sort((x, y) => x.date.localeCompare(y.date));
      }
      return { row };
    }
    const overlap = r => /phase_overlap/.test(String(r.error || ""));

    async function opPhaseSave(ctx, b) {
      const id = String(b.athlete_id || ""), no = gate(ctx, id, true);
      if (no) return no;
      if (!await coached(ctx, id)) return [404, { error: "This athlete is not a coached athlete." }];
      const { row, error } = phaseRow(ctx, id, b);
      if (error) return [400, { error }];
      if (b.id && !isUuid(b.id)) return [400, { error: "Unknown phase." }];
      const r = b.id ? await sbWrite(`coaching_phases?id=eq.${enc(b.id)}&athlete_id=eq.${enc(id)}`, "PATCH", row) : await sbWrite("coaching_phases", "POST", { ...row, created_by: ctx.userId });
      if (!r.ok) return overlap(r) ? [409, { error: "These dates overlap another phase. Phases follow one another." }] : missing;
      if (!r.rows.length) return [404, { error: "That phase was not found." }];
      await audit(ctx, b.id ? "phase_updated" : "phase_created", "coaching_phases", r.rows[0].id, id, { kind: row.kind, starts_on: row.starts_on, ends_on: row.ends_on });
      return [200, { saved: true, id: r.rows[0].id }];
    }
    /** A whole season at once. One insert, so either every phase is saved or none is. Never edits or removes a phase. */
    async function opPhasePlan(ctx, b) {
      const id = String(b.athlete_id || ""), no = gate(ctx, id, true);
      if (no) return no;
      if (!await coached(ctx, id)) return [404, { error: "This athlete is not a coached athlete." }];
      const list = Array.isArray(b.phases) ? b.phases : [];
      if (!list.length || list.length > 12) return [400, { error: "A plan needs between 1 and 12 phases." }];
      const rows = [];
      for (const p of list) {
        const { row, error } = phaseRow(ctx, id, { ...p, milestones: p && p.milestones || [] });
        if (error) return [400, { error: `${clean(p && p.name, 60) || "Phase " + (rows.length + 1)}: ${error}` }];
        if (rows.length && row.starts_on <= rows[rows.length - 1].ends_on) return [400, { error: `${row.name} starts before ${rows[rows.length - 1].name} ends.` }];
        rows.push({ ...row, created_by: ctx.userId });
      }
      const r = await sbWrite("coaching_phases", "POST", rows);
      if (!r.ok) return overlap(r) ? [409, { error: "These dates overlap a phase this athlete already has. Start after it, or edit it first." }] : missing;
      await audit(ctx, "phase_plan_created", "coaching_phases", r.rows[0] && r.rows[0].id, id, { phases: rows.length, starts_on: rows[0].starts_on, ends_on: rows[rows.length - 1].ends_on });
      return [200, { saved: true, phases: r.rows.length }];
    }
    async function opPhaseDelete(ctx, b) {
      const id = String(b.athlete_id || ""), no = gate(ctx, id, true);
      if (no) return no;
      if (!isUuid(b.id)) return [400, { error: "Unknown phase." }];
      const r = await sbWrite(`coaching_phases?id=eq.${enc(b.id)}&athlete_id=eq.${enc(id)}`, "DELETE", null);
      if (!r.ok) return missing;
      if (!r.rows.length) return [404, { error: "That phase was not found." }];
      const p = r.rows[0];
      await audit(ctx, "phase_deleted", "coaching_phases", b.id, id, { kind: p.kind, name: p.name, starts_on: p.starts_on, ends_on: p.ends_on });
      return [200, { deleted: true }];
    }
    async function opBreakSave(ctx, b) {
      const id = String(b.athlete_id || ""), no = gate(ctx, id, true);
      if (no) return no;
      if (!await coached(ctx, id)) return [404, { error: "This athlete is not a coached athlete." }];
      const from = day(b.starts_on), to = day(b.ends_on);
      if (!Object.hasOwn(BREAK_KINDS, String(b.kind))) return [400, { error: "Choose a reason." }];
      if (!from || !to || to < from || daysBetween(from, to) > 366) return [400, { error: "Choose a start and an end date, up to a year apart." }];
      const r = await sbWrite("athlete_breaks", "POST", { athlete_id: id, kind: b.kind, starts_on: from, ends_on: to, source: "coach", created_by: ctx.userId });
      if (!r.ok) return missing;
      await audit(ctx, "break_created", "athlete_breaks", r.rows[0].id, id, { kind: b.kind, starts_on: from, ends_on: to });
      return [200, { saved: true }];
    }
    async function opBreakEnd(ctx, b) {
      const id = String(b.athlete_id || ""), no = gate(ctx, id, true);
      if (no) return no;
      if (!isUuid(b.id)) return [400, { error: "Unknown break." }];
      const r = await sbRead(`athlete_breaks?id=eq.${enc(b.id)}&athlete_id=eq.${enc(id)}&cancelled_at=is.null&select=*`);
      if (!r.ok) return missing;
      if (!r.rows.length) return [404, { error: "That break was not found." }];
      const done = await endBreak(r.rows[0], dateKeyIn(now()));
      if (!done.ok) return missing;
      await audit(ctx, "break_ended", "athlete_breaks", b.id, id, {});
      return [200, { ended: true }];
    }

    /** After a report was marked reviewed: remembers it for the athlete and tells them once. Never fails the review. */
    async function recordReview(ctx, athleteId, sessionId, ack) {
      if (String(ctx.userId) === String(athleteId)) return { recorded: false };
      try {
        // Only a workout the athlete actually reported counts as reviewed.
        let e = await sbRead(`workout_execution_records?training_session_id=eq.${enc(sessionId)}&user_id=eq.${enc(athleteId)}&select=status&limit=1`);
        // A workout that was not planned is known by its report's own id.
        if (e.ok && !e.rows.length && isUuid(sessionId)) e = await sbRead(`workout_execution_records?id=eq.${enc(sessionId)}&user_id=eq.${enc(athleteId)}&training_session_id=is.null&imported_activity_id=not.is.null&select=status&limit=1`);
        if (!e.ok || !e.rows.length) return { recorded: false };
        const row = { coach_id: ctx.userId, athlete_id: athleteId, training_session_id: sessionId, updated_at: now() };
        if (ack) row.ack = ack; // reviewing again without a phrase keeps the earlier one
        const r = await sbWrite("workout_acknowledgments?on_conflict=coach_id,athlete_id,training_session_id", "POST", row, "resolution=merge-duplicates,return=representation");
        if (!r.ok) return { recorded: false };
        return { recorded: true, notified: await announceReviews(athleteId) };
      } catch { return { recorded: false }; }
    }

    async function opEngagement(ctx) {
      const ids = await scopeAthleteIds(ctx), today = dateKeyIn(now());
      const probe = await sbRead("athlete_app_days?select=day&order=day.asc&limit=1");
      if (!probe.ok) return { available: false };
      const asg = ids.length ? await readIn("coach_athlete_assignments", "athlete_id", ids, "status=eq.active&select=athlete_id,coach_id,assigned_at&order=athlete_id.asc") : { ok: true, rows: [] };
      const from = addDays(today, -28), far = addDays(today, -130), live = new Set(asg.rows.map(a => String(a.athlete_id)));
      const get = (t, c, rest) => readIn(t, c, ids, rest);
      const [prof, days, ready, sess, exec, acks, reviews, msgs, enr, breaks, phases, notes, sent] = await Promise.all([
        get("profiles", "id", "select=id,full_name,email,role&order=id.asc"),
        get("athlete_app_days", "user_id", `day=gte.${far}&select=user_id,day&order=user_id.asc,day.asc`),
        get("daily_readiness", "user_id", `readiness_date=gte.${far}&select=user_id,readiness_date&order=id.asc`),
        get("training_sessions", "user_id", `session_date=gte.${from}&session_date=lte.${today}&select=id,user_id,session_date,title,session_type,sport,status,coach_draft&order=id.asc`),
        get("workout_execution_records", "user_id", `updated_at=gte.${from}T00:00:00Z&select=id,user_id,training_session_id,status,completed_at,updated_at&order=id.asc`),
        get("workout_acknowledgments", "athlete_id", `created_at=gte.${far}T00:00:00Z&select=athlete_id,ack,created_at,seen_at&order=id.asc`),
        get("coach_attention_reviews", "athlete_id", "alert_key=like.workout:*&select=athlete_id,alert_key&order=athlete_id.asc,alert_key.asc"),
        get("coach_messages", "athlete_id", `created_at=gte.${far}T00:00:00Z&select=athlete_id,sender_role,created_at&order=id.asc`),
        get("coaching_enrollments", "athlete_id", "select=*&order=id.asc"),
        get("athlete_breaks", "athlete_id", `cancelled_at=is.null&ends_on=gte.${far}&select=*&order=id.asc`),
        get("coaching_phases", "athlete_id", `kind=eq.break&ends_on=gte.${far}&select=*&order=id.asc`),
        get("engagement_notifications", "user_id", `sent_at=gte.${from}T00:00:00Z&select=user_id,kind,devices,opened_at&order=id.asc`),
        get("workout_execution_records", "user_id", `created_at=gte.${far}T00:00:00Z&select=user_id,created_at&order=id.asc`)
      ]);
      if (![asg, prof, days, ready, sess, exec, acks, reviews, msgs, enr, breaks, phases].every(r => r.ok)) return [503, { error: "Some records could not be read. Try again in a moment." }];
      const by = (r, k) => { const m = new Map(); for (const x of r.rows) { const id = String(x[k]); if (!m.has(id)) m.set(id, []); m.get(id).push(x); } return m; };
      const D = by(days, "user_id"), R = by(ready, "user_id"), S = by(sess, "user_id"), X = by(exec, "user_id"), K = by(acks, "athlete_id"), V = by(reviews, "athlete_id"), M = by(msgs, "athlete_id"), E = by(enr, "athlete_id"), B = by(breaks, "athlete_id"), P = by(phases, "athlete_id"), T = by(sent, "user_id");
      const given = new Map(asg.rows.map(a => [String(a.athlete_id), a.assigned_at]));
      const people = prof.rows.filter(p => !isTest(p));
      const all = people.map(p => {
        const id = String(p.id), g = m => m.get(id) || [];
        return { id, name: p.full_name || "Athlete", days: g(D).map(d => d.day), assigned_at: given.get(id) || null, readiness: g(R), engaged: engagedDays({ opened: g(D).map(d => d.day), checkins: g(R).map(r => r.readiness_date), messages: g(M), reports: g(T), dayOf: v => dateKeyIn(v) }), sessions: g(S), executions: g(X), acks: g(K), reviewed: new Set(g(V).map(v => String(v.alert_key).slice(8))), messages: g(M), enrollments: g(E), ranges: protectedRanges(g(B), g(P)) };
      });
      // Engagement is about people being coached now; renewals also need the ones who left.
      const out = engagementReport({ athletes: all.filter(a => live.has(a.id)), today });
      out.renewals = engagementReport({ athletes: all, today }).renewals;
      out.left_out = prof.rows.length - people.length;
      const sentNotes = (notes.rows || []).filter(n => n.devices > 0);
      out.notifications = { sent: sentNotes.length, opened: sentNotes.filter(n => n.opened_at).length };
      return { available: true, recording_since: probe.rows[0] ? String(probe.rows[0].day).slice(0, 10) : null, ...out };
    }
    return { opEngagement, opEngagementAthlete, opPhaseSave, opPhasePlan, opPhaseDelete, opBreakSave, opBreakEnd, recordReview };
  }

  return { athlete, dispatch, runDispatch, coachOps, announceReviews };
}
