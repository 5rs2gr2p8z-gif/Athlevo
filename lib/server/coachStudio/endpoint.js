/*
 * Athlevo Coach Studio — server endpoint.
 *
 * Mounted in api/providers/index.js as action=coach_studio (the deployment is at Vercel's
 * function limit). Every request:
 *   1. needs a valid Supabase access token (401 otherwise);
 *   2. loads the caller's role from their own profiles row with the service role (403 for
 *      athletes and anyone else);
 *   3. scopes every read and write to the athletes the caller may see: all coached athletes for
 *      an admin, ACTIVE assignments only for a coach. An athlete id the caller is not allowed to
 *      see gets 403, never data.
 * Payment amounts, MRR, cash and settings are admin-only. Nothing here sends a message to an
 * athlete, changes a price, or changes what an athlete can use in the app.
 */

import { makeUnreadMarks } from "./unreadMarks.js";
import { createHash } from "node:crypto";
import {
  resolveSettings, SETTING_DEFS, validSettingValue, TIERS, TIER_KEYS, RENEWAL_STATUSES, LEGACY_ARRANGEMENTS, listPriceCents,
  RENEWAL_STATUS_LABELS, NON_RENEWAL_REASONS, CHECKIN_REASONS, CHECKIN_CHANNELS,
  ONBOARDING_MILESTONES, ONBOARDING_KEYS, ACTION_RESOLUTIONS, PRIORITY_RANK, BILLING_PERIODS,
  COACH_STUDIO_VERSION
} from "./config.js";
import { evaluateAthlete, dateKeyIn, addDays, daysBetween } from "./engine.js";
import { resolveEnrollments, buildBusinessMetrics, RENEWAL_BUCKETS, billingState, membershipOf } from "./enrollments.js";
import { resolveStudioRole, canView, canWrite, canSeeFinancial, isUuid } from "./access.js";
import { isBusinessOwner } from "../business/access.js";
import { makeMessageStore, makeMessageStorage, validateCoachMessage } from "../coachMessaging.js";
import { NEW_COACH_KEY, parseRule, placeQuietly, relinkSubscriptions, linkOpenCheckout, releaseOpenCheckout } from "../newAthleteCoach.js";
import { makeTrialOps } from "./trials.js";
import { mayPrepareCoaching } from "../coachingPaid.js";
import { cardChargeState, closeOpenCheckouts } from "../checkoutWatch.js";
import { readableExtraReports } from "../extraWorkouts.js";
import { coachingBillingConfig, makeWhopV1Client } from "../whopCoachingBilling.js";
import { ACKNOWLEDGMENTS } from "../workoutReports.js";
import { buildQueue, queueFacts, suggestDraft, situationOf, QUEUE_GROUPS } from "./queue.js";
import { makeReviewOps } from "./progressReview.js";

const enc = v => encodeURIComponent(String(v));
const CHUNK = 60, MAX_ROWS = 1000;
const BUSY = [503, "Coach Studio is busy right now. Try again in a moment."];
const AUTO_CLEAR_RULES = new Set([
  "unanswered_message", "missing_reports", "unreviewed_reports", "renewal_upcoming", "renewal_expired",
  "checkin_overdue", "followup_overdue", "serious_concern", "onboarding_incomplete", "race_upcoming",
  "post_race", "milestone", "gone_quiet", "no_upcoming_training", "app_away", "sync_problem", "progress_review_due",
  "training_gap", "feedback_gap", "first_plan_due", "trial_ending", "assessment_due", "assessment_review", "drafts_waiting", "plan_adjustment"
]);
// Each first draft reads an athlete's whole record, so a page prepares a few and the next page the rest.
const PREPARE_AT_ONCE = 3;

function text(v, max) {
  if (typeof v !== "string") return null;
  const t = v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
  return t ? t.slice(0, max) : null;
}
function dateOnly(v) {
  const k = String(v || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) return null;
  const t = Date.parse(k + "T00:00:00Z");
  // A real calendar day only: 2027-02-30 is refused, not rolled over to March.
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === k ? k : null;
}
function chunks(list, n = CHUNK) {
  const out = [];
  for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
  return out;
}
function bearer(req) {
  const h = (req.headers && (req.headers.authorization || req.headers.Authorization)) || "";
  return h.startsWith("Bearer ") ? h.slice(7).trim() : null;
}
function body(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") { try { return JSON.parse(req.body); } catch { return {}; } }
  return {};
}

/** `fn`, with no more than `max` calls running at once. The rest wait their turn, in order. */
export function limited(fn, max) {
  let running = 0;
  const waiting = [];
  const next = () => { running -= 1; if (waiting.length) waiting.shift()(); };
  return async (...args) => {
    if (running >= max) await new Promise(go => waiting.push(go));
    running += 1;
    try { return await fn(...args); } finally { next(); }
  };
}

export function makeCoachStudioHandler(deps) {
  const { sbWrite, getUser } = deps;
  // At most this many reads at the same moment from one server: a page that needs a dozen tables
  // must not take every database connection from the other coaches and athletes.
  const sbRead = limited(deps.sbRead, 8);
  const env = deps.env || process.env;
  const prepareAssessment = deps.prepareAssessment || null; // writes a new athlete's first assessment draft (assessmentEndpoint.js)
  const clock = deps.now || (() => new Date().toISOString());

  /*
   * Short per-instance memory of what this request family already read. A coach going
   * Overview → Athletes → Reports within a few seconds no longer re-reads 13 tables each
   * time. Keyed by user and role, never shared between users. Any write through this
   * handler empties it, and a client that has just written sends fresh=1 to bypass it
   * (another server instance may still hold an older copy for up to MEMO_MS).
   */
  const MEMO_MS = 15000;
  const AUTH_MEMO_MS = 30000;
  const memo = new Map();
  function memoGet(key, ttl) {
    const hit = memo.get(key);
    if (hit && Date.now() - hit.at < (ttl || MEMO_MS)) return hit.value;
    if (hit) memo.delete(key);
    return undefined;
  }
  function memoSet(key, value) {
    if (memo.size > 200) memo.delete(memo.keys().next().value);
    memo.set(key, { at: Date.now(), value });
    return value;
  }
  function memoClear() { memo.clear(); }
  // The same question asked by several requests at the same moment is one question.
  const asking = new Map();
  function together(key, fn) {
    if (!asking.has(key)) asking.set(key, Promise.resolve().then(fn).finally(() => asking.delete(key)));
    return asking.get(key);
  }

  async function readAll(path) {
    const r = await sbRead(path);
    return r;
  }
  /*
   * The database answers at most MAX_ROWS rows to one question, whatever limit is asked for, and says nothing about
   * the rest. With more athletes the last rows (the coming workouts) would silently be missing. So a full answer
   * is not trusted: the same question is asked again for half the athletes at a time. A caller that wants fewer rows
   * than that says so with its own limit.
   */
  async function readBatch(table, column, ids, rest) {
    const r = await sbRead(`${table}?${column}=in.(${ids.map(enc).join(",")})${rest ? "&" + rest : ""}`);
    const wanted = Number((/(?:^|&)limit=(\d+)/.exec(rest || "") || [])[1]) || MAX_ROWS;
    if (!r.ok || ids.length < 2 || wanted < MAX_ROWS || (r.rows || []).length < MAX_ROWS) return r;
    const half = Math.ceil(ids.length / 2);
    const [a, b] = await Promise.all([readBatch(table, column, ids.slice(0, half), rest), readBatch(table, column, ids.slice(half), rest)]);
    return { ok: a.ok && b.ok, rows: [...(a.rows || []), ...(b.rows || [])] };
  }
  async function readIn(table, column, ids, rest) {
    if (!ids.length) return { ok: true, rows: [] };
    const parts = await Promise.all(chunks(ids).map(c => readBatch(table, column, c, rest)));
    return { ok: parts.every(p => p.ok), rows: parts.flatMap(p => p.rows || []) };
  }
  /** Every row of a question that names no athletes. The path must not carry an order or a limit. */
  async function readEvery(path) {
    const rows = [];
    for (let at = 0; at < 20 * MAX_ROWS; at += MAX_ROWS) {
      const r = await sbRead(`${path}&order=id.asc&limit=${MAX_ROWS}&offset=${at}`);
      if (!r.ok) return { ok: false, rows };
      rows.push(...(r.rows || []));
      if ((r.rows || []).length < MAX_ROWS) break;
    }
    return { ok: true, rows };
  }

  async function audit(ctx, action, entity, entityId, athleteId, details) {
    await sbWrite("coach_studio_audit_log", "POST", {
      actor_id: ctx.userId, actor_role: ctx.role, action, entity,
      entity_id: entityId == null ? null : String(entityId), athlete_id: athleteId || null, details: details || {}
    }, "return=minimal");
  }

  // ── Authentication + role ──────────────────────────────────────────────────
  async function authenticate(req) {
    const token = bearer(req);
    if (!token) return { error: [401, "Authentication is required."] };
    // The token's user is remembered for 30 seconds (by a hash of the token, never the token).
    const tokenKey = "auth:" + createHash("sha256").update(token).digest("hex");
    let user = memoGet(tokenKey, AUTH_MEMO_MS);
    if (!user) {
      user = await together(tokenKey, () => getUser(token));
      if (user && user.id) memoSet(tokenKey, user);
    }
    if (!user || !user.id) return { error: [401, "Your session is invalid or expired."] };
    // Profile and assignments only depend on the user: read both at once.
    const who = () => Promise.all([
      sbRead(`profiles?id=eq.${enc(user.id)}&select=id,role,full_name,email`),
      sbRead(`coach_athlete_assignments?coach_id=eq.${enc(user.id)}&status=eq.active&select=id,coach_id,athlete_id,status,permission_level,assigned_at`)
    ]);
    // Access is read again for every moment in time; a change, or a read right after one, never shares.
    const alone = req.method !== "GET" || (req.query && req.query.fresh === "1");
    const [prof, asg] = await (alone ? who() : together("who:" + user.id, who));
    // A database that did not answer is not the same as a coach without access.
    if (prof.ok === false || asg.ok === false) return { error: BUSY };
    const profile = (prof.rows || [])[0] || null;
    const role = resolveStudioRole(profile, user.id, env);
    if (role === "none") return { error: [403, "Coach Studio is for Athlevo coaches and administrators."] };
    const assignments = asg.rows || [];
    // Company totals (recurring revenue, cash collected) are the founder's; other administrators keep the rest.
    return { ctx: { userId: String(user.id), role, owner: isBusinessOwner(role, user.id, env), name: (profile && profile.full_name) || user.email || "Coach", email: user.email || null, assignments } };
  }

  // ── Scope + data loading ───────────────────────────────────────────────────
  async function loadSettings() {
    const cached = memoGet("settings");
    if (cached) return cached;
    const r = await sbRead("coach_studio_settings?select=key,value");
    const out = { settings: resolveSettings(r.rows), schemaReady: r.ok };
    return r.ok ? memoSet("settings", out) : out;
  }

  async function scopeAthleteIds(ctx) {
    if (ctx.role === "coach") return [...new Set(ctx.assignments.map(a => String(a.athlete_id)))];
    const key = "scope:" + ctx.userId;
    if (!ctx.fresh) { const cached = memoGet(key); if (cached) return cached; }
    return memoSet(key, await scopeAdminAthleteIds());
  }

  async function scopeAdminAthleteIds() {
    // Admin: every athlete Athlevo coaches or has coached: live assignments, recorded enrollments
    // and paid sign-ups matched to an account by email.
    const [asg, enr, sign] = await Promise.all([
      readEvery("coach_athlete_assignments?status=in.(active,paused)&select=athlete_id"),
      readEvery("coaching_enrollments?select=athlete_id"),
      readEvery("plan_signups?status=eq.paid&select=customer_email")
    ]);
    const ids = new Set([...(asg.rows || []), ...(enr.rows || [])].map(r => String(r.athlete_id)));
    const emails = [...new Set((sign.rows || []).map(r => String(r.customer_email || "").trim().toLowerCase()).filter(Boolean))];
    if (emails.length) {
      const prof = await readIn("profiles", "email", emails, "select=id,role");
      for (const p of prof.rows) if (!p.role || p.role === "athlete") ids.add(String(p.id));
    }
    return [...ids];
  }

  async function loadData(ctx, ids, opts = {}) {
    const key = "data:" + ctx.userId + ":" + ctx.role + ":" + (ids.length === 1 ? ids[0] : ids.length + ":" + createHash("sha1").update(ids.slice().sort().join(",")).digest("hex"));
    if (!ctx.fresh) { const cached = memoGet(key); if (cached) return cached; }
    return memoSet(key, await loadDataUncached(ctx, ids, opts));
  }

  async function loadDataUncached(ctx, ids, opts = {}) {
    const now = clock();
    const today = dateKeyIn(now);
    const from = addDays(today, -35);
    const warnings = [];
    const note = (name, r) => { if (!r.ok) warnings.push(name); return r.rows || []; };
    const settingsPromise = loadSettings();
    if (!ids.length) { const { settings, schemaReady } = await settingsPromise; return { now, today, settings, schemaReady, warnings, athletes: [], actions: [], checkins: [], payments: [], coachName: new Map(), extraHeadings: new Map() }; }

    // Settings are read alongside the athlete tables instead of before them.
    const [{ settings, schemaReady }, profiles, assignments, enrollments, sessions, executions, readiness, activities, messages, reviews, checkins, onboarding, races, actions, breakRows, breakPhases, appDays, firstOpen, providerRows, reviewRows, assessmentRows] = await Promise.all([
      settingsPromise,
      readIn("profiles", "id", ids, "select=id,full_name,email,created_at,onboarding_complete,goal,target_race,race_date,race_type,target_time,primary_sport,experience_years,weekly_distance,training_days,work_schedule,preferred_training_time,location,age")
        // A database without the newer onboarding columns still loads the core profile.
        .then(r => r.ok ? r : readIn("profiles", "id", ids, "select=id,full_name,email,created_at,onboarding_complete,goal,target_race,race_date,race_type,primary_sport,experience_years,weekly_distance,training_days,location,age")),
      readIn("coach_athlete_assignments", "athlete_id", ids, "status=in.(active,paused)&select=id,coach_id,athlete_id,status,permission_level,assigned_at"),
      readIn("coaching_enrollments", "athlete_id", ids, "select=*&order=period_end.desc"),
      readIn("training_sessions", "user_id", ids, `session_date=gte.${from}&session_date=lte.${addDays(today, 42)}&select=id,user_id,session_date,title,session_type,status,coach_draft,published_at,source,duration_minutes,distance_km,intensity,target_rpe&order=session_date.asc&limit=5000`),
      readIn("workout_execution_records", "user_id", ids, `updated_at=gte.${from}T00:00:00Z&select=id,user_id,training_session_id,imported_activity_id,status,completed_at,updated_at,actual_duration_minutes,actual_distance_km,actual_rpe,overall_feeling,pain_present,pain_location,pain_severity,athlete_notes,modification_reason,skip_reason&limit=5000`),
      readIn("daily_readiness", "user_id", ids, `readiness_date=gte.${from}&select=user_id,readiness_date,energy,muscle_soreness,sleep_quality,mental_stress,pain_present,pain_location,pain_severity,notes&order=readiness_date.desc&limit=5000`),
      readIn("activities", "user_id", ids, `start_date=gte.${from}T00:00:00Z&select=id,user_id,start_date,distance_meters,moving_time_seconds,sport_type,activity_type,timezone,superseded:raw_data->superseded,manual_day:raw_data->>manual_day&limit=5000`),
      readIn("coach_messages", "athlete_id", ids, `created_at=gte.${addDays(today, -60)}T00:00:00Z&select=id,coach_id,athlete_id,sender_role,created_at&order=created_at.asc&limit=5000`),
      readIn("coach_attention_reviews", "athlete_id", ids, "alert_key=like.workout:*&select=athlete_id,coach_id,alert_key,reviewed_at&limit=5000"),
      readIn("coach_studio_checkins", "athlete_id", ids, "select=*&order=created_at.desc&limit=5000"),
      readIn("coach_studio_onboarding", "athlete_id", ids, "select=*"),
      readIn("race_results", "user_id", ids, `created_at=gte.${addDays(today, -14)}T00:00:00Z&select=id,user_id,race_type,race_date,created_at,distance_meters,duration_seconds`),
      readIn("coach_studio_actions", "athlete_id", ids, `or=(status.neq.resolved,resolved_at.gte.${addDays(today, -30)}T00:00:00Z)&select=*&order=detected_at.desc&limit=5000`),
      // Absent before the retention update: then nobody is on a break and nobody is called quiet.
      readIn("athlete_breaks", "athlete_id", ids, `cancelled_at=is.null&ends_on=gte.${from}&select=athlete_id,starts_on,ends_on,kind`),
      readIn("coaching_phases", "athlete_id", ids, `kind=eq.break&ends_on=gte.${from}&select=athlete_id,starts_on,ends_on,kind`),
      readIn("athlete_app_days", "user_id", ids, `day=gte.${from}&select=user_id,day&order=day.desc&limit=5000`),
      sbRead("athlete_app_days?select=day&order=day.asc&limit=1"),
      // The state of the connection only, never its keys.
      readIn("provider_accounts", "user_id", ids, "select=user_id,provider,status,last_sync_at,last_sync_status,connected_at,updated_at"),
      readIn("coaching_progress_reviews", "athlete_id", ids, "select=id,athlete_id,status,shared_at,seen_at,updated_at&order=created_at.desc&limit=1000"),
      readIn("athlete_assessments", "athlete_id", ids, "select=id,athlete_id,status,created_at&limit=1000")
    ]);

    const P = note("profiles", profiles);
    const A = note("coach_athlete_assignments", assignments);
    const E = note("coaching_enrollments", enrollments);
    const S = note("training_sessions", sessions);
    const allActivities = note("activities", activities).map(({ superseded, manual_day, ...a }) => ({ ...a, raw_data: { superseded: superseded === true, manual_day } }));
    // Workouts nobody planned: reports with a heading of their own, never counted as planned workouts.
    const { executions: X, headings: extraHeadings } = readableExtraReports(note("workout_execution_records", executions), allActivities);
    const R = note("daily_readiness", readiness);
    const ACT = allActivities.filter(a => !a.raw_data.superseded);
    const M = note("coach_messages", messages);
    const RV = note("coach_attention_reviews", reviews);
    const C = note("coach_studio_checkins", checkins);
    const O = note("coach_studio_onboarding", onboarding);
    const RR = note("race_results", races);
    const ACTIONS = note("coach_studio_actions", actions);

    // Payments: matched by email. Coaches never receive amounts (stripped below).
    const emails = [...new Set(P.map(p => String(p.email || "").trim().toLowerCase()).filter(Boolean))];
    const coachIds = [...new Set(A.map(a => String(a.coach_id)))];
    // Payments and coach names are independent: read them at the same time.
    const [signupRes, coachRes, subRes, billRes] = await Promise.all([
      emails.length
        ? readIn("plan_signups", "customer_email", emails, "status=in.(paid,refunded)&select=id,product_id,amount_cents,currency,entitlement_days,paid_at,paid_through,status,customer_email,livemode,refunded_at,metadata")
        : Promise.resolve({ ok: true, rows: [] }),
      coachIds.length ? readIn("profiles", "id", coachIds, "select=id,full_name") : Promise.resolve({ ok: true, rows: [] }),
      // Billing method and Whop subscriptions (absent before the billing migration: treated as manual).
      readIn("coaching_subscriptions", "athlete_id", ids, "select=*&order=created_at.desc&limit=5000"),
      readIn("athlete_billing_accounts", "athlete_id", ids, "select=athlete_id,billing_mode,legacy_protected,source")
    ]);
    const allowTest = String(env.ATHLEVO_ENV || "").toLowerCase() === "staging";
    const payments = note("plan_signups", signupRes).filter(p => p.livemode !== false || allowTest);
    const coachRows = coachRes.rows || [];
    const coachName = new Map(coachRows.map(c => [String(c.id), c.full_name || "Coach"]));

    const by = (rows, key) => {
      const m = new Map();
      for (const r of rows) { const k = String(r[key]); if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
      return m;
    };
    const bySessions = by(S, "user_id"), byExec = by(X, "user_id"), byReady = by(R, "user_id"), byAct = by(ACT, "user_id");
    const byMsg = by(M, "athlete_id"), byRev = by(RV, "athlete_id"), byChk = by(C, "athlete_id"), byOnb = by(O, "athlete_id");
    const byRace = by(RR, "user_id"), byEnr = by(E, "athlete_id"), byAsg = by(A, "athlete_id");
    const bySub = by(subRes && subRes.ok ? subRes.rows || [] : [], "athlete_id");
    const okRows = r => (r && r.ok && r.rows) || [];
    const byBreak = by([...okRows(breakRows), ...okRows(breakPhases)], "athlete_id"), byOpen = by(okRows(appDays), "user_id");
    const opensSince = appDays && appDays.ok && okRows(firstOpen)[0] ? String(okRows(firstOpen)[0].day).slice(0, 10) : null;
    const provOf = new Map(okRows(providerRows).map(r => [String(r.user_id), r])), byReview = by(okRows(reviewRows), "athlete_id"), byAssess = by(okRows(assessmentRows), "athlete_id");
    const billOf = new Map((billRes && billRes.ok ? billRes.rows || [] : []).map(b => [String(b.athlete_id), b]));
    const payByEmail = by(payments.map(p => ({ ...p, _email: String(p.customer_email || "").trim().toLowerCase() })), "_email");

    const athletes = P.map(p => {
      const id = String(p.id);
      const asgs = (byAsg.get(id) || []).sort((a, b) => (a.status === "active" ? 0 : 1) - (b.status === "active" ? 0 : 1));
      const asg = asgs[0] || null;
      const myPayments = payByEmail.get(String(p.email || "").trim().toLowerCase()) || [];
      const { current, history } = resolveEnrollments(byEnr.get(id) || [], myPayments, id, today);
      const coach = asg ? { coach_id: String(asg.coach_id), coach_name: coachName.get(String(asg.coach_id)) || "Coach", assigned_at: asg.assigned_at, permission_level: asg.permission_level, status: asg.status } : null;
      const ctxA = {
        athlete: p, assignment: coach && coach.status === "active" ? coach : null, enrollment: current,
        sessions: bySessions.get(id) || [], executions: byExec.get(id) || [], readiness: byReady.get(id) || [],
        activities: byAct.get(id) || [], messages: byMsg.get(id) || [], reviews: byRev.get(id) || [],
        checkins: byChk.get(id) || [], onboarding: byOnb.get(id) || [], raceResults: byRace.get(id) || [],
        breaks: byBreak.get(id) || [], appDays: (byOpen.get(id) || []).map(d => d.day), appDaysSince: opensSince, sessionsLoaded: sessions.ok,
        provider: provOf.get(id) || null, progressReviews: reviewRows.ok ? byReview.get(id) || [] : null,
        assessments: assessmentRows.ok ? byAssess.get(id) || [] : null,
        firstEnrollmentStart: history.map(e => e.period_start).filter(Boolean).sort()[0] || null
      };
      const evaluation = evaluateAthlete(ctxA, { now, settings });
      const billing = billingState({ account: billOf.get(id) || null, subscriptions: bySub.get(id) || [], enrollments: byEnr.get(id) || [], today, nowMs: Date.parse(now) || Date.now() });
      return {
        id, profile: p, coach_id: coach && coach.coach_id, coach_name: coach && coach.coach_name, assignment: coach,
        enrollment: current, history, payments: myPayments, evaluation, data: ctxA, billing
      };
    });
    await prepareAssessments(athletes, { now, settings });
    return { now, today, settings, schemaReady, warnings, athletes, actions: ACTIONS, checkins: C, payments, coachName, extraHeadings, extrasRead: providerRows.ok && reviewRows.ok, reviewsReady: reviewRows.ok, assessmentsRead: assessmentRows.ok };
  }

  /** New athletes who finished onboarding get their first assessment draft by itself. A failure leaves "no assessment yet" in the queue. */
  async function prepareAssessments(athletes, opts) {
    if (!prepareAssessment) return;
    const due = athletes.filter(a => a.coach_id && mayPrepareCoaching({ periods: a.history, assignedAt: a.assignment && a.assignment.assigned_at }) && a.evaluation.candidates.some(c => c.rule_key === "assessment_due")).slice(0, PREPARE_AT_ONCE);
    await Promise.all(due.map(async a => {
      const made = await prepareAssessment({ athleteId: a.id, coachId: a.coach_id }).catch(() => null);
      if (!made || !made.created) return;
      a.data.assessments = [made.row];
      a.evaluation = evaluateAthlete(a.data, opts);
    }));
  }

  // ── Priority action sync: insert new events, auto-clear resolved conditions ──
  async function syncActions(ctx, data) {
    if (!data.schemaReady) return data.actions || [];
    const existing = data.actions || [];
    const byKey = new Map(existing.map(a => [a.dedupe_key, a]));
    const candidates = data.athletes.flatMap(a => a.evaluation.candidates);
    const candidateKeys = new Set(candidates.map(c => c.dedupe_key));
    const fresh = candidates.filter(c => !byKey.has(c.dedupe_key));
    let inserted = [];
    if (fresh.length) {
      const rows = fresh.map(c => ({
        athlete_id: c.athlete_id, dedupe_key: c.dedupe_key, rule_key: c.rule_key, priority: c.priority,
        attention_level: c.attention_level, reason: String(c.reason).slice(0, 500),
        recommended_action: c.recommended_action ? String(c.recommended_action).slice(0, 500) : null,
        evidence: c.evidence || {}, event_date: c.event_date || null, detected_at: data.now
      }));
      const r = await sbWrite("coach_studio_actions?on_conflict=dedupe_key", "POST", rows,
        "resolution=ignore-duplicates,return=representation");
      inserted = r.ok ? r.rows : [];
      if (inserted.length) {
        await sbWrite("coach_studio_action_events", "POST", inserted.map(a => ({
          action_id: a.id, athlete_id: a.athlete_id, actor_id: null, event_type: "created", to_status: "open"
        })), "return=minimal");
      }
      // Rows another request inserted a moment earlier: read them so the queue is complete.
      if (r.ok && inserted.length < rows.length) {
        const missing = rows.filter(x => !inserted.some(i => i.dedupe_key === x.dedupe_key)).map(x => x.dedupe_key);
        const again = await readIn("coach_studio_actions", "dedupe_key", missing.map(k => `"${k.replace(/"/g, "")}"`), "select=*");
        inserted = inserted.concat(again.rows || []);
      }
    }
    // An alert about silence or an empty plan is only cleared by a complete read, never by a failed one.
    const sure = a => a.rule_key === "assessment_due" || a.rule_key === "assessment_review" ? data.assessmentsRead && !data.warnings.length
      : a.rule_key === "sync_problem" || a.rule_key === "progress_review_due" ? data.extrasRead && !data.warnings.length
      : a.rule_key === "gone_quiet" || a.rule_key === "app_away" ? !data.warnings.length && data.athletes.some(x => x.data.appDaysSince)
      : ["no_upcoming_training", "first_plan_due", "training_gap", "feedback_gap", "drafts_waiting", "plan_adjustment"].includes(a.rule_key) ? !data.warnings.length : true;
    const toClear = existing.filter(a => a.status !== "resolved" && AUTO_CLEAR_RULES.has(a.rule_key) && sure(a) &&
      !candidateKeys.has(a.dedupe_key) && data.athletes.some(x => x.id === String(a.athlete_id)));
    const cleared = [];
    for (const a of toClear) {
      const r = await sbWrite(`coach_studio_actions?id=eq.${enc(a.id)}&status=neq.resolved`, "PATCH", {
        status: "resolved", resolved_at: data.now, resolved_by: null, resolution: "condition_cleared",
        resolution_note: "The condition is no longer present in the data."
      });
      if (r.ok && r.rows.length) {
        cleared.push(r.rows[0]);
        await sbWrite("coach_studio_action_events", "POST", {
          action_id: a.id, athlete_id: a.athlete_id, actor_id: null, event_type: "condition_cleared",
          from_status: a.status, to_status: "resolved"
        }, "return=minimal");
      }
    }
    const clearedIds = new Set(cleared.map(c => c.id));
    const result = existing.map(a => clearedIds.has(a.id) ? cleared.find(c => c.id === a.id) : a).concat(inserted);
    // Keep the remembered copy in step, so the next page does not try the same inserts again.
    data.actions = result;
    return result;
  }

  // ── Shaping ────────────────────────────────────────────────────────────────
  function enrollmentView(e, ctx) {
    if (!e) return null;
    const out = {
      id: e.id, tier: e.tier, tier_label: (TIERS[e.tier] || {}).label || "Unknown", billing_period: e.billing_period,
      period_start: e.period_start, period_end: e.period_end, status: e.status, renewal_status: e.renewal_status,
      renewal_status_label: RENEWAL_STATUS_LABELS[e.renewal_status] || e.renewal_status,
      non_renewal_reason: e.non_renewal_reason || null, non_renewal_note: e.non_renewal_note || null,
      is_legacy_pricing: Boolean(e.is_legacy_pricing), inferred: Boolean(e.inferred), source: e.source,
      // Tier and price are kept apart: the tier is the coaching delivered; a legacy arrangement says
      // the athlete keeps an earlier price or a discontinued offer's terms. Coaches see that an
      // arrangement exists and what it includes, never the money.
      legacy_arrangement: e.legacy_arrangement || null,
      legacy_label: e.legacy_arrangement ? ((LEGACY_ARRANGEMENTS[e.legacy_arrangement] || {}).label || (e.legacy_arrangement === "unrecognised_product" ? "Unrecognised product" : e.legacy_arrangement)) : null,
      entitlements_note: e.entitlements_note || null
    };
    if (canSeeFinancial(ctx)) {
      out.price_cents = e.price_cents ?? null; out.currency = e.currency || "PHP"; out.product_id = e.product_id || null;
      out.list_price_cents = listPriceCents(e.tier, e.billing_period);
      out.discounted = Boolean(e.discounted);
    }
    return out;
  }

  function directoryRow(a, ctx) {
    const p = a.profile, ev = a.evaluation, f = ev.facts;
    return {
      id: a.id, name: p.full_name || "Unnamed athlete", email: ctx.role === "admin" ? p.email || null : undefined,
      location: p.location || null, primary_sport: p.primary_sport || null, created_at: p.created_at || null,
      coach_id: a.coach_id || null, coach_name: a.coach_name || null,
      assignment_status: a.assignment ? a.assignment.status : null,
      enrollment: enrollmentView(a.enrollment, ctx), enrollment_state: f.enrollment_state, days_to_expiry: f.days_to_expiry,
      plan_until: f.plan_until || null, plan_ends_soon: f.plan_ends_soon === true, plan_missing: f.plan_missing === true, membership: membershipOf(a.billing),
      objective: p.goal || null, next_race: f.next_race, last_report_at: f.last_report_at,
      last_coach_interaction_at: f.last_coach_interaction_at, attention: ev.attention,
      adherence: f.adherence, unreviewed_reports: f.unreviewed_reports, onboarding: { day: ev.onboarding.day, completed: ev.onboarding.completed, total: ev.onboarding.total, in_window: ev.onboarding.in_window },
      newly_enrolled: Boolean(a.history.length && daysBetween(a.history.map(e => e.period_start).sort()[0], f.today) < 30),
      can_write: canWrite(ctx, a.id),
      billing: billingView(a.billing, ctx)
    };
  }
  // Coaches see the state; administrators also see the Whop and renewal details.
  function billingView(b, ctx) {
    if (!b) return null;
    const out = { state: b.state, label: b.label, detail: b.detail };
    if (ctx.role === "admin") Object.assign(out, { method: b.method, renewal: b.renewal, subscription: b.subscription, manual_trial: b.manual_trial });
    return out;
  }

  function actionView(act, athletesById, coachName) {
    const a = athletesById.get(String(act.athlete_id));
    return {
      id: act.id, athlete_id: act.athlete_id, athlete_name: a ? a.profile.full_name || "Athlete" : "Athlete",
      coach_id: a ? a.coach_id || null : null, coach_name: a ? a.coach_name || "Unassigned" : null, tier: a && a.enrollment ? a.enrollment.tier : null,
      rule_key: act.rule_key, priority: act.priority, attention_level: act.attention_level, reason: act.reason,
      recommended_action: act.recommended_action, detected_at: act.detected_at, event_date: act.event_date,
      status: act.status, assigned_to: act.assigned_to, assigned_to_name: act.assigned_to ? coachName.get(String(act.assigned_to)) || null : null,
      follow_up_on: act.follow_up_on, resolved_at: act.resolved_at, resolution: act.resolution, resolution_note: act.resolution_note
    };
  }

  function sortActions(list, today) {
    const due = a => a.status === "snoozed" && a.follow_up_on && a.follow_up_on > today ? 1 : 0;
    return list.sort((x, y) =>
      (x.status === "resolved") - (y.status === "resolved") || due(x) - due(y) ||
      (PRIORITY_RANK[x.priority] ?? 9) - (PRIORITY_RANK[y.priority] ?? 9) ||
      String(y.detected_at).localeCompare(String(x.detected_at)));
  }

  // ── Operations ─────────────────────────────────────────────────────────────
  async function opBootstrap(ctx) {
    const { settings, schemaReady } = await loadSettings();
    let staff = [];
    if (ctx.role === "admin") {
      staff = ((await sbRead("profiles?role=in.(coach,admin)&select=id,full_name,role&order=full_name.asc")).rows || [])
        .map(s => ({ id: s.id, name: s.full_name || "Coach", role: s.role }));
    } else {
      staff = [{ id: ctx.userId, name: ctx.name, role: "coach" }];
    }
    return {
      version: COACH_STUDIO_VERSION, schema_ready: schemaReady,
      me: { id: ctx.userId, name: ctx.name, role: ctx.role, business: ctx.owner || undefined },
      staff, settings: ctx.role === "admin" ? settings : undefined,
      setting_defs: ctx.role === "admin" ? SETTING_DEFS : undefined,
      new_athlete_coach: ctx.role === "admin" ? await newCoach() : undefined,
      options: {
        tiers: TIER_KEYS.map(k => ({ key: k, label: TIERS[k].label, weekly_cents: ctx.role === "admin" ? TIERS[k].weeklyCents : undefined, monthly_cents: ctx.role === "admin" ? TIERS[k].monthlyCents : undefined, quarterly_cents: ctx.role === "admin" ? TIERS[k].quarterlyCents : undefined })),
        billing_periods: Object.values(BILLING_PERIODS).map(b => ({ key: b.key, label: b.label })),
        legacy_arrangements: Object.values(LEGACY_ARRANGEMENTS).map(l => ({ key: l.key, label: l.label, tier: l.tier, note: l.note })),
        renewal_statuses: RENEWAL_STATUSES.map(k => ({ key: k, label: RENEWAL_STATUS_LABELS[k] })),
        non_renewal_reasons: Object.entries(NON_RENEWAL_REASONS).map(([key, label]) => ({ key, label })),
        checkin_reasons: Object.entries(CHECKIN_REASONS).map(([key, label]) => ({ key, label })),
        checkin_channels: Object.entries(CHECKIN_CHANNELS).map(([key, label]) => ({ key, label })),
        onboarding_milestones: ONBOARDING_MILESTONES,
        renewal_buckets: RENEWAL_BUCKETS
      }
    };
  }

  async function opOverview(ctx) {
    const data = await loadData(ctx, await scopeAthleteIds(ctx));
    const actions = await syncActions(ctx, data);
    const byId = new Map(data.athletes.map(a => [a.id, a]));
    const metrics = buildBusinessMetrics({
      athletes: data.athletes, payments: data.payments, checkins: data.checkins, actions,
      today: data.today, settings: data.settings, includeFinancial: ctx.owner
    });
    if (ctx.role !== "admin") metrics.coach_distribution = { value: metrics.coach_distribution.value.filter(c => c.coach_id === ctx.userId) };
    const open = sortActions(actions.filter(a => a.status !== "resolved"), data.today).map(a => actionView(a, byId, data.coachName));
    return {
      today: data.today, schema_ready: data.schemaReady, data_warnings: data.warnings, metrics,
      queue: open.slice(0, 15), open_actions: open.length,
      attention_counts: ["red", "amber", "green", "gray"].reduce((o, l) => (o[l] = data.athletes.filter(a => a.evaluation.attention.level === l).length, o), {})
    };
  }

  async function opAthletes(ctx) {
    const data = await loadData(ctx, await scopeAthleteIds(ctx));
    return { today: data.today, schema_ready: data.schemaReady, data_warnings: data.warnings, athletes: data.athletes.map(a => directoryRow(a, ctx)) };
  }

  async function opAthlete(ctx, q) {
    const id = String(q.athlete_id || "");
    if (!isUuid(id)) return [400, { error: "athlete_id is required." }];
    if (!canView(ctx, id)) return [403, { error: "You are not assigned to this athlete." }];
    if (ctx.role === "admin") {
      const scope = await scopeAthleteIds(ctx);
      if (!scope.includes(id)) return [404, { error: "This athlete is not a coached athlete." }];
    }
    const data = await loadData(ctx, [id]);
    const a = data.athletes[0];
    if (!a) return [404, { error: "Athlete not found." }];
    const actions = await syncActions(ctx, data);
    const byId = new Map([[a.id, a]]);
    const [notesRes, eventsRes, msgRes] = await Promise.all([
      sbRead(`coach_notes?athlete_id=eq.${enc(id)}&select=id,author_user_id,body,pinned,created_at&order=pinned.desc,created_at.desc&limit=100`),
      actions.length ? readIn("coach_studio_action_events", "action_id", actions.map(x => x.id), "select=action_id,actor_id,event_type,from_status,to_status,note,created_at&order=created_at.desc&limit=500") : Promise.resolve({ ok: true, rows: [] }),
      sbRead(`coach_messages?athlete_id=eq.${enc(id)}&select=id,sender_role,body,created_at&order=created_at.desc&limit=20`)
    ]);
    const authorIds = [...new Set([...(notesRes.rows || []).map(n => n.author_user_id), ...(eventsRes.rows || []).map(e => e.actor_id)].filter(Boolean).map(String))];
    const authors = authorIds.length ? (await readIn("profiles", "id", authorIds, "select=id,full_name")).rows : [];
    const nameOf = new Map(authors.map(r => [String(r.id), r.full_name || "Coach"]));
    const p = a.profile, ev = a.evaluation, d = a.data;
    const sessionsById = new Map(d.sessions.map(s => [String(s.id), s]));
    const reports = d.executions.slice().sort((x, y) => String(y.updated_at).localeCompare(String(x.updated_at))).slice(0, 30).map(e => {
      const s = sessionsById.get(String(e.training_session_id)) || data.extraHeadings.get(String(e.training_session_id)) || {};
      return { training_session_id: e.training_session_id, date: s.session_date || dateKeyIn(e.completed_at || e.updated_at), title: s.title || "Workout", session_type: s.session_type || null,
        status: e.status, rpe: e.actual_rpe, feeling: e.overall_feeling, pain_present: e.pain_present === true, pain_severity: e.pain_severity, pain_location: e.pain_location,
        notes: e.athlete_notes, skip_reason: e.skip_reason, modification_reason: e.modification_reason, duration_minutes: e.actual_duration_minutes, distance_km: e.actual_distance_km,
        reviewed: (d.reviews || []).some(r => r.alert_key === "workout:" + e.training_session_id && String(r.reviewed_at) >= String(e.updated_at || e.completed_at)) };
    });
    // Weekly volume (completed reports + synced activities), last 5 weeks.
    const weeks = [];
    for (let i = 4; i >= 0; i--) {
      const end = addDays(data.today, -7 * i), start = addDays(end, -6);
      const km = d.activities.filter(x => { const k = dateKeyIn(x.start_date); return k >= start && k <= end; })
        .reduce((n, x) => n + (Number(x.distance_meters) || 0) / 1000, 0);
      const planned = d.sessions.filter(s => s.session_date >= start && s.session_date <= end && !s.coach_draft).length;
      const done = d.sessions.filter(s => s.session_date >= start && s.session_date <= end && d.executions.some(e => String(e.training_session_id) === String(s.id) && ["completed", "modified"].includes(e.status))).length;
      weeks.push({ start, end, km: Math.round(km * 10) / 10, planned, completed: done });
    }
    return {
      today: data.today, schema_ready: data.schemaReady, data_warnings: data.warnings,
      athlete: {
        ...directoryRow(a, ctx),
        profile: {
          goal: p.goal || null, target_race: p.target_race || null, race_date: p.race_date || null, race_type: p.race_type || null,
          primary_sport: p.primary_sport || null, experience_years: p.experience_years ?? null, weekly_distance: p.weekly_distance ?? null,
          training_days: p.training_days ?? null, location: p.location || null, age: p.age ?? null, onboarding_complete: p.onboarding_complete === true,
          target_time: p.target_time || null, work_schedule: p.work_schedule || null, preferred_training_time: p.preferred_training_time || null
        },
        assignment_permission: a.assignment ? a.assignment.permission_level : null,
        reviews_ready: data.reviewsReady, // false until the progress review table exists
        facts: ev.facts,
        onboarding: ev.onboarding,
        enrollment_history: a.history.map(e => enrollmentView(e, ctx)),
        payments: canSeeFinancial(ctx) ? a.payments.map(x => ({ id: x.id, product_id: x.product_id, amount_cents: x.amount_cents, paid_at: x.paid_at, paid_through: x.paid_through, status: x.status, livemode: x.livemode })) : undefined,
        upcoming_sessions: d.sessions.filter(s => s.session_date >= data.today && !s.coach_draft).slice(0, 10)
          .map(s => ({ id: s.id, date: s.session_date, title: s.title, session_type: s.session_type, duration_minutes: s.duration_minutes, distance_km: s.distance_km })),
        reports,
        readiness: d.readiness.slice(0, 14).map(r => ({ date: r.readiness_date, energy: r.energy, soreness: r.muscle_soreness, sleep: r.sleep_quality, stress: r.mental_stress, pain_present: r.pain_present === true, pain_severity: r.pain_severity, pain_location: r.pain_location, notes: r.notes })),
        weeks,
        checkins: d.checkins.map(c => ({ ...c, coach_name: c.coach_id ? nameOf.get(String(c.coach_id)) || data.coachName.get(String(c.coach_id)) || null : null })),
        notes: notesRes.ok ? (notesRes.rows || []).map(n => ({ id: n.id, body: n.body, pinned: n.pinned, created_at: n.created_at, author: nameOf.get(String(n.author_user_id)) || "Coach" })) : null,
        recent_messages: (msgRes.rows || []).map(m => ({ id: m.id, sender_role: m.sender_role, body: m.body, created_at: m.created_at })),
        actions: sortActions(actions.slice(), data.today).map(x => actionView(x, byId, data.coachName)),
        action_history: (eventsRes.rows || []).map(e => ({ ...e, actor: e.actor_id ? nameOf.get(String(e.actor_id)) || "Coach" : "System" }))
      }
    };
  }

  async function opActions(ctx, q) {
    const data = await loadData(ctx, await scopeAthleteIds(ctx));
    const actions = await syncActions(ctx, data);
    const byId = new Map(data.athletes.map(a => [a.id, a]));
    const status = String(q.status || "open");
    let list = actions;
    if (status === "open") list = actions.filter(a => a.status !== "resolved");
    else if (status === "resolved") list = actions.filter(a => a.status === "resolved");
    return { today: data.today, schema_ready: data.schemaReady, data_warnings: data.warnings, actions: sortActions(list.slice(), data.today).map(a => actionView(a, byId, data.coachName)) };
  }

  /** The same open alerts, one entry per athlete, with what is going on and words to start from. Sends nothing. */
  async function opQueue(ctx) {
    const data = await loadData(ctx, await scopeAthleteIds(ctx));
    const actions = (await syncActions(ctx, data)).filter(a => a.status !== "resolved");
    const byId = new Map(data.athletes.map(a => [a.id, a]));
    const out = buildQueue({
      today: data.today, coachName: ctx.name, actions: actions.filter(a => byId.has(String(a.athlete_id))).map(a => actionView(a, byId, data.coachName)),
      athletes: data.athletes.map(a => ({
        id: a.id, name: a.profile.full_name || "Athlete", coach_id: a.coach_id || null, coach_name: a.coach_name || null, tier: a.enrollment ? a.enrollment.tier : null,
        facts: a.evaluation.facts, can_write: canWrite(ctx, a.id), is_mine: a.coach_id === ctx.userId && Boolean(a.assignment && a.assignment.status === "active"), ...queueFacts(a.data, data.today)
      }))
    });
    return { today: data.today, schema_ready: data.schemaReady, data_warnings: data.warnings, groups: QUEUE_GROUPS, open_actions: actions.length, reviews_ready: data.reviewsReady, ...out };
  }

  async function loadAction(ctx, id) {
    if (!isUuid(String(id || ""))) return { error: [400, "action_id is required."] };
    const r = await sbRead(`coach_studio_actions?id=eq.${enc(id)}&select=*`);
    const act = (r.rows || [])[0];
    if (!act) return { error: [404, "Action not found."] };
    if (!canView(ctx, act.athlete_id)) return { error: [403, "You are not assigned to this athlete."] };
    if (!canWrite(ctx, act.athlete_id)) return { error: [403, "Your assignment to this athlete is read-only."] };
    return { act };
  }

  async function opActionUpdate(ctx, b) {
    const { act, error } = await loadAction(ctx, b.action_id);
    if (error) return [error[0], { error: error[1] }];
    const patch = {};
    const events = [];
    const note = text(b.note, 2000);
    const now = clock();
    if (b.status && b.status !== act.status) {
      if (!["open", "in_progress", "snoozed", "resolved"].includes(b.status)) return [400, { error: "Unknown status." }];
      patch.status = b.status;
      if (b.status === "resolved") {
        const res = ACTION_RESOLUTIONS.includes(b.resolution) ? b.resolution : "handled";
        Object.assign(patch, { resolved_at: now, resolved_by: ctx.userId, resolution: res, resolution_note: note });
        events.push({ event_type: "resolved", from_status: act.status, to_status: "resolved", note });
      } else {
        if (act.status === "resolved") Object.assign(patch, { resolved_at: null, resolved_by: null, resolution: null, resolution_note: null });
        events.push({ event_type: act.status === "resolved" ? "reopened" : "status_changed", from_status: act.status, to_status: b.status, note });
      }
    } else if (note) {
      events.push({ event_type: "note_added", note });
    }
    if (b.follow_up_on !== undefined) {
      const d = b.follow_up_on === null ? null : dateOnly(b.follow_up_on);
      if (b.follow_up_on !== null && !d) return [400, { error: "follow_up_on must be a date." }];
      patch.follow_up_on = d;
      if (d && !patch.status && act.status === "open") patch.status = "snoozed";
      events.push({ event_type: "follow_up_scheduled", note: d ? `Follow up on ${d}` : "Follow-up cleared" });
    }
    if (b.assigned_to !== undefined) {
      const to = b.assigned_to === null ? null : String(b.assigned_to);
      if (to !== null) {
        if (!isUuid(to)) return [400, { error: "assigned_to must be a staff member." }];
        const st = (await sbRead(`profiles?id=eq.${enc(to)}&select=id,role`)).rows[0];
        const staffRole = st && resolveStudioRole(st, to, env);
        if (!staffRole || staffRole === "none") return [400, { error: "Actions can only be assigned to coaches or administrators." }];
        if (ctx.role === "coach" && to !== ctx.userId && staffRole !== "admin") return [403, { error: "Coaches can assign actions to themselves or escalate to an administrator." }];
      }
      patch.assigned_to = to;
      events.push({ event_type: "assigned", note: to ? `Assigned` : "Unassigned" });
    }
    if (!Object.keys(patch).length && !events.length) return [400, { error: "Nothing to change." }];
    let updated = act;
    if (Object.keys(patch).length) {
      const r = await sbWrite(`coach_studio_actions?id=eq.${enc(act.id)}`, "PATCH", patch);
      if (!r.ok || !r.rows.length) return [500, { error: "The action could not be updated." }];
      updated = r.rows[0];
    }
    if (events.length) {
      await sbWrite("coach_studio_action_events", "POST", events.map(e => ({ action_id: act.id, athlete_id: act.athlete_id, actor_id: ctx.userId, ...e })), "return=minimal");
    }
    if (patch.status === "resolved" || patch.assigned_to !== undefined) {
      await audit(ctx, patch.status === "resolved" ? "action_resolved" : "action_assigned", "coach_studio_actions", act.id, act.athlete_id, { ...patch, rule_key: act.rule_key });
    }
    return [200, { action: updated }];
  }

  async function opReports(ctx, q) {
    const data = await loadData(ctx, await scopeAthleteIds(ctx));
    const nowMs = Date.parse(data.now);
    const items = [];
    for (const a of data.athletes) {
      const d = a.data;
      const sById = new Map(d.sessions.map(s => [String(s.id), s]));
      for (const e of d.executions) {
        const changed = Date.parse(e.updated_at || e.completed_at);
        if (!Number.isFinite(changed) || nowMs - changed > 14 * 86400000) continue;
        const s = sById.get(String(e.training_session_id)) || data.extraHeadings.get(String(e.training_session_id)) || {};
        const reviewed = d.reviews.some(r => r.alert_key === "workout:" + e.training_session_id && Date.parse(r.reviewed_at) >= changed);
        const concern = e.pain_present === true || e.skip_reason === "pain" || e.skip_reason === "illness" ||
          (Number(e.actual_rpe) >= data.settings.fatigue_rpe_threshold && /easy|recovery/i.test(String(s.session_type || ""))) || e.overall_feeling === "harder";
        items.push({
          athlete_id: a.id, athlete_name: a.profile.full_name || "Athlete", coach_id: a.coach_id || null, coach_name: a.coach_name || null,
          can_write: canWrite(ctx, a.id), is_my_athlete: a.coach_id === ctx.userId,
          training_session_id: e.training_session_id, date: s.session_date || dateKeyIn(e.completed_at || e.updated_at), title: s.title || "Workout",
          session_type: s.session_type || null, planned_minutes: s.duration_minutes ?? null, planned_km: s.distance_km ?? null,
          status: e.status, rpe: e.actual_rpe, feeling: e.overall_feeling, pain_present: e.pain_present === true, pain_severity: e.pain_severity,
          pain_location: e.pain_location, notes: e.athlete_notes, skip_reason: e.skip_reason, modification_reason: e.modification_reason,
          duration_minutes: e.actual_duration_minutes, distance_km: e.actual_distance_km, updated_at: e.updated_at || e.completed_at,
          reviewed, concern, priority: e.pain_present === true || e.skip_reason === "pain" ? 0 : concern ? 1 : 2
        });
      }
    }
    const filter = String(q.filter || "unreviewed");
    const list = items.filter(i => filter === "all" ? true : filter === "reviewed" ? i.reviewed : !i.reviewed)
      .sort((x, y) => (x.reviewed - y.reviewed) || (x.priority - y.priority) || String(y.updated_at).localeCompare(String(x.updated_at)));
    return { today: data.today, data_warnings: data.warnings, reports: list, counts: { unreviewed: items.filter(i => !i.reviewed).length, concerns: items.filter(i => !i.reviewed && i.concern).length } };
  }

  async function opReportReview(ctx, b) {
    const id = String(b.athlete_id || "");
    if (!isUuid(id) || !b.training_session_id) return [400, { error: "athlete_id and training_session_id are required." }];
    if (!canView(ctx, id)) return [403, { error: "You are not assigned to this athlete." }];
    if (!canWrite(ctx, id)) return [403, { error: "Your assignment to this athlete is read-only." }];
    const sess = await sbRead(`training_sessions?id=eq.${enc(b.training_session_id)}&user_id=eq.${enc(id)}&select=id`);
    if (!(sess.rows || []).length) {
      const extra = await sbRead(`workout_execution_records?id=eq.${enc(b.training_session_id)}&user_id=eq.${enc(id)}&training_session_id=is.null&imported_activity_id=not.is.null&select=id`);
      if (!(extra.rows || []).length) return [404, { error: "Workout not found for this athlete." }];
    }
    const r = await sbWrite("coach_attention_reviews?on_conflict=coach_id,athlete_id,alert_key", "POST", {
      coach_id: ctx.userId, athlete_id: id, alert_key: "workout:" + String(b.training_session_id), reviewed_at: clock()
    }, "resolution=merge-duplicates,return=representation");
    if (!r.ok) return [500, { error: "The report could not be marked as reviewed." }];
    const told = engagementOps ? await engagementOps.recordReview(ctx, id, String(b.training_session_id), b.ack || null) : {};
    return [200, { reviewed: true, acknowledged: Boolean(b.ack && told.recorded) }];
  }
  // One tap: the report is reviewed and the athlete sees which of the four phrases the coach chose.
  async function opReportAck(ctx, b) {
    if (!Object.hasOwn(ACKNOWLEDGMENTS, String(b.ack || ""))) return [400, { error: "Choose an acknowledgment." }];
    if (!engagementOps) return [503, { error: "Acknowledgments are not available yet." }];
    return opReportReview(ctx, b);
  }

  // Replies to workout reports go through the app's coaching_dashboard_report_respond endpoint
  // (lib/server/workoutReports.js), which Coach Studio's screens call directly.
  async function opCheckins(ctx) {
    const data = await loadData(ctx, await scopeAthleteIds(ctx));
    const byId = new Map(data.athletes.map(a => [a.id, a]));
    const due = [];
    for (const a of data.athletes) {
      const f = a.evaluation.facts;
      if (!f.checkin_due_on || ["paused", "ended", "expired"].includes(f.enrollment_state)) continue;
      const late = daysBetween(f.checkin_due_on, data.today);
      if (late < -3) continue;
      const contextual = a.evaluation.candidates.filter(c => ["fatigue", "skipped_sessions", "missing_reports", "pain_reported", "race_upcoming", "post_race", "milestone", "renewal_upcoming", "onboarding_incomplete", "declining_participation", "gone_quiet"].includes(c.rule_key));
      due.push({
        athlete_id: a.id, athlete_name: a.profile.full_name || "Athlete", coach_name: a.coach_name || null, tier: a.enrollment ? a.enrollment.tier : null,
        due_on: f.checkin_due_on, days_overdue: late, last_checkin_at: f.last_checkin_at, cadence_days: f.checkin_cadence_days,
        suggested_reason: suggestReason(contextual), context: contextual.slice(0, 3).map(c => c.reason), can_write: canWrite(ctx, a.id)
      });
    }
    const label = c => ({ ...c, athlete_name: (byId.get(String(c.athlete_id)) || { profile: {} }).profile.full_name || "Athlete", coach_name: c.coach_id ? data.coachName.get(String(c.coach_id)) || null : null, can_write: canWrite(ctx, c.athlete_id) });
    const scheduled = data.checkins.filter(c => c.status === "scheduled").sort((x, y) => String(x.due_on || "9").localeCompare(String(y.due_on || "9"))).map(label);
    const recent = data.checkins.filter(c => c.status === "completed").sort((x, y) => String(y.completed_at).localeCompare(String(x.completed_at))).slice(0, 50).map(label);
    return {
      today: data.today, schema_ready: data.schemaReady,
      due: due.sort((x, y) => y.days_overdue - x.days_overdue),
      scheduled, overdue: scheduled.filter(c => c.due_on && c.due_on < data.today), recent
    };
  }

  async function opCheckinSave(ctx, b) {
    const athleteId = String(b.athlete_id || "");
    if (!isUuid(athleteId)) return [400, { error: "athlete_id is required." }];
    if (!canView(ctx, athleteId)) return [403, { error: "You are not assigned to this athlete." }];
    if (!canWrite(ctx, athleteId)) return [403, { error: "Your assignment to this athlete is read-only." }];
    const now = clock();
    if (b.checkin_id) {
      if (!isUuid(String(b.checkin_id))) return [400, { error: "checkin_id is invalid." }];
      const cur = (await sbRead(`coach_studio_checkins?id=eq.${enc(b.checkin_id)}&athlete_id=eq.${enc(athleteId)}&select=*`)).rows[0];
      if (!cur) return [404, { error: "Check-in not found." }];
      const patch = {};
      if (b.status === "completed" && cur.status !== "completed") Object.assign(patch, { status: "completed", completed_at: now });
      if (b.status === "cancelled") Object.assign(patch, { status: "cancelled", completed_at: null });
      if (b.concern_resolved === true && cur.concern_level !== "none") patch.concern_resolved_at = now;
      for (const [k, max] of [["summary", 4000], ["internal_note", 4000], ["athlete_concern", 2000], ["draft_message", 4000]]) {
        if (b[k] !== undefined) patch[k] = text(b[k], max);
      }
      if (b.channel !== undefined) patch.channel = CHECKIN_CHANNELS[b.channel] ? b.channel : null;
      if (b.concern_level !== undefined) patch.concern_level = ["none", "minor", "serious"].includes(b.concern_level) ? b.concern_level : cur.concern_level;
      if (b.due_on !== undefined) patch.due_on = dateOnly(b.due_on);
      const r = await sbWrite(`coach_studio_checkins?id=eq.${enc(cur.id)}`, "PATCH", patch);
      if (!r.ok) return [500, { error: "The check-in could not be saved." }];
      return [200, { checkin: r.rows[0] }];
    }
    const kind = b.kind === "follow_up" ? "follow_up" : "check_in";
    const reason = CHECKIN_REASONS[b.reason] ? b.reason : null;
    if (!reason) return [400, { error: "Choose a reason for the check-in." }];
    const completed = b.status === "completed";
    const dueOn = dateOnly(b.due_on);
    if (!completed && !dueOn) return [400, { error: "A scheduled check-in or follow-up needs a due date." }];
    const row = {
      athlete_id: athleteId, coach_id: ctx.role === "coach" ? ctx.userId : (isUuid(String(b.coach_id || "")) ? b.coach_id : ctx.userId),
      created_by: ctx.userId, kind, reason, status: completed ? "completed" : "scheduled", due_on: dueOn,
      completed_at: completed ? now : null, channel: CHECKIN_CHANNELS[b.channel] ? b.channel : null,
      summary: text(b.summary, 4000), internal_note: text(b.internal_note, 4000), athlete_concern: text(b.athlete_concern, 2000),
      concern_level: ["none", "minor", "serious"].includes(b.concern_level) ? b.concern_level : "none",
      draft_message: text(b.draft_message, 4000), draft_source: b.draft_message ? "coach" : null,
      action_id: isUuid(String(b.action_id || "")) ? b.action_id : null
    };
    if (completed && !row.summary) return [400, { error: "Add a short summary of the check-in." }];
    const r = await sbWrite("coach_studio_checkins", "POST", row);
    if (!r.ok) return [500, { error: "The check-in could not be saved." }];
    const saved = r.rows[0];
    if (row.action_id) {
      const act = (await sbRead(`coach_studio_actions?id=eq.${enc(row.action_id)}&athlete_id=eq.${enc(athleteId)}&select=id,athlete_id`)).rows[0];
      if (act) await sbWrite("coach_studio_action_events", "POST", { action_id: act.id, athlete_id: athleteId, actor_id: ctx.userId, event_type: "check_in_recorded", note: row.summary || `Scheduled for ${dueOn}` }, "return=minimal");
    }
    // A follow-up date on a completed check-in creates the follow-up too.
    const followUp = dateOnly(b.follow_up_on);
    if (completed && followUp) {
      await sbWrite("coach_studio_checkins", "POST", { ...row, kind: "follow_up", status: "scheduled", due_on: followUp, completed_at: null,
        summary: text(b.follow_up_note, 4000) || `Follow up on: ${row.summary.slice(0, 200)}`, internal_note: null, athlete_concern: null, concern_level: "none", draft_message: null, draft_source: null });
    }
    return [200, { checkin: saved }];
  }

  async function opNoteAdd(ctx, b) {
    const id = String(b.athlete_id || "");
    if (!isUuid(id)) return [400, { error: "athlete_id is required." }];
    if (!canView(ctx, id)) return [403, { error: "You are not assigned to this athlete." }];
    if (!canWrite(ctx, id)) return [403, { error: "Your assignment to this athlete is read-only." }];
    const t = text(b.body, 4000);
    if (!t) return [400, { error: "The note is empty." }];
    const r = await sbWrite("coach_notes", "POST", { athlete_id: id, author_user_id: ctx.userId, body: t, pinned: false });
    if (!r.ok) return [500, { error: "The note could not be saved." }];
    return [200, { note: { id: r.rows[0].id, body: t, created_at: r.rows[0].created_at, author: ctx.name } }];
  }

  async function opRenewals(ctx) {
    const data = await loadData(ctx, await scopeAthleteIds(ctx));
    const groups = Object.fromEntries(RENEWAL_BUCKETS.map(b => [b.key, []]));
    const later = [], undecided = [];
    const OPEN = ["upcoming", "progress_review_completed", "renewal_discussed", "awaiting_payment"];
    for (const a of data.athletes) {
      if (!a.enrollment) continue;
      const f = a.evaluation.facts, r = f.renewal;
      const row = {
        athlete_id: a.id, athlete_name: a.profile.full_name || "Athlete", coach_name: a.coach_name || null,
        enrollment: enrollmentView(a.enrollment, ctx), days_to_expiry: r ? r.days_to_expiry : null,
        adherence: a.evaluation.facts.adherence, attention: a.evaluation.attention,
        last_interaction_at: a.evaluation.facts.last_coach_interaction_at,
        concerns: a.evaluation.attention.reasons.filter(x => x.level === "red" || x.level === "amber").map(x => x.text).slice(0, 3),
        last_payment: canSeeFinancial(ctx) && a.payments.length ? a.payments.slice().sort((x, y) => String(y.paid_at).localeCompare(String(x.paid_at))).map(p => ({ amount_cents: p.amount_cents, paid_at: p.paid_at, product_id: p.product_id, status: p.status }))[0] : undefined,
        can_write: canWrite(ctx, a.id), auto_renews: Boolean(r && r.auto_renews),
        is_mine: a.coach_id === ctx.userId && Boolean(a.assignment && a.assignment.status === "active"),
        review: f.review && f.review.state !== "none" ? f.review : null,
        follow_up_on: a.data.checkins.filter(c => c.status === "scheduled" && c.reason === "renewal" && c.due_on).map(c => String(c.due_on).slice(0, 10)).sort()[0] || null
      };
      row.next_step = renewalStep(row, r);
      if (row.is_mine && row.can_write) {
        const rules = a.evaluation.candidates.map(c => c.rule_key).filter(k => k === "pain_reported").concat(r && r.days_to_expiry < 0 ? "renewal_expired" : "renewal_upcoming");
        const situation = situationOf({ rules, facts: f }).key;
        row.draft = suggestDraft({ situation, rules, facts: f, name: row.athlete_name, coachName: ctx.name, race: null, painPlace: queueFacts(a.data, data.today).painPlace });
      }
      // Nobody falls off the end: a period that ended without a recorded decision stays here until someone records one.
      const ended = r && r.days_to_expiry != null && r.days_to_expiry < 0, status = a.enrollment.renewal_status;
      if (ended && !r.bucket && (OPEN.includes(status) || status === "paused" || status === "renewed")) {
        undecided.push({ ...row, why: status === "renewed" ? "Marked as renewed, but no new period is recorded." : status === "paused" ? "Paused. Ask when they would like to come back." : "The period ended and no decision is recorded." });
      } else if (r && r.bucket) groups[r.bucket].push(row);
      else if (r && r.days_to_expiry != null && r.days_to_expiry > 0 && r.days_to_expiry <= 45) later.push(row);
    }
    for (const k of Object.keys(groups)) groups[k].sort((x, y) => (x.days_to_expiry ?? 0) - (y.days_to_expiry ?? 0));
    return { today: data.today, schema_ready: data.schemaReady, groups, later: later.sort((x, y) => x.days_to_expiry - y.days_to_expiry), undecided: undecided.sort((x, y) => y.days_to_expiry - x.days_to_expiry), reviews_ready: data.reviewsReady, buckets: RENEWAL_BUCKETS, no_enrollment: data.athletes.filter(a => !a.enrollment).map(a => ({ athlete_id: a.id, athlete_name: a.profile.full_name || "Athlete", coach_name: a.coach_name || null })) };
  }

  /** The one next thing for this athlete's renewal, in the order a good conversation goes. */
  function renewalStep(row, r) {
    const s = row.enrollment.renewal_status, left = r ? r.days_to_expiry : null;
    if (s === "renewed" || s === "not_renewing") return null;
    if (s === "paused") return "Ask when they would like to come back";
    if (left != null && left < 0) return row.auto_renews ? "Check the payment in Trials & Billing" : "Ask about their decision and record it";
    if (row.review && row.review.state === "due") return "Write the progress review";
    if (row.review && row.review.state === "draft") return "Finish the progress review";
    if (row.auto_renews) return "Renews automatically";
    if (s === "upcoming" || s === "progress_review_completed") return "Talk about the next block";
    if (s === "renewal_discussed") return "Send the renewal options";
    return "Waiting for payment";
  }

  async function opEnrollmentSave(ctx, b) {
    const athleteId = String(b.athlete_id || "");
    if (!isUuid(athleteId)) return [400, { error: "athlete_id is required." }];
    if (!canView(ctx, athleteId)) return [403, { error: "You are not assigned to this athlete." }];
    if (!canWrite(ctx, athleteId)) return [403, { error: "Your assignment to this athlete is read-only." }];
    const now = clock();
    const renewalPatch = {};
    if (b.renewal_status !== undefined) {
      if (!RENEWAL_STATUSES.includes(b.renewal_status)) return [400, { error: "Unknown renewal status." }];
      renewalPatch.renewal_status = b.renewal_status;
      if (b.renewal_status === "not_renewing") {
        renewalPatch.non_renewal_reason = NON_RENEWAL_REASONS[b.non_renewal_reason] ? b.non_renewal_reason : "not_provided";
        renewalPatch.non_renewal_note = text(b.non_renewal_note, 2000);
      } else {
        renewalPatch.non_renewal_reason = null;
        renewalPatch.non_renewal_note = null;
      }
      if (b.renewal_status === "paused") renewalPatch.status = "paused";
    }
    const isCreate = !b.enrollment_id || String(b.enrollment_id).startsWith("signup:");
    if (!isCreate) {
      if (!isUuid(String(b.enrollment_id))) return [400, { error: "enrollment_id is invalid." }];
      const cur = (await sbRead(`coaching_enrollments?id=eq.${enc(b.enrollment_id)}&athlete_id=eq.${enc(athleteId)}&select=*`)).rows[0];
      if (!cur) return [404, { error: "Enrollment not found." }];
      const patch = { ...renewalPatch };
      const commercial = ["tier", "billing_period", "price_cents", "period_start", "period_end", "is_legacy_pricing", "legacy_arrangement", "entitlements_note", "status"];
      if (commercial.some(k => b[k] !== undefined)) {
        if (ctx.role !== "admin") return [403, { error: "Only an administrator can change tier, price or dates." }];
        const v = validateCommercial(b, cur);
        if (v.error) return [400, { error: v.error }];
        Object.assign(patch, v.values);
      }
      if (!Object.keys(patch).length) return [400, { error: "Nothing to change." }];
      const r = await sbWrite(`coaching_enrollments?id=eq.${enc(cur.id)}`, "PATCH", patch);
      if (!r.ok) return [500, { error: "The enrollment could not be saved.", detail: r.error || null }];
      await audit(ctx, "enrollment_updated", "coaching_enrollments", cur.id, athleteId, { before: pick(cur, Object.keys(patch)), after: patch });
      return [200, { enrollment: enrollmentView({ ...r.rows[0], inferred: false }, ctx) }];
    }
    // Creating a record (from scratch, or confirming a payment-inferred one): admin, or a coach
    // recording a renewal decision on a payment-inferred enrollment.
    let base = {};
    if (b.enrollment_id && String(b.enrollment_id).startsWith("signup:")) {
      const sid = String(b.enrollment_id).slice(7);
      if (!isUuid(sid)) return [400, { error: "enrollment_id is invalid." }];
      const prof = (await sbRead(`profiles?id=eq.${enc(athleteId)}&select=email`)).rows[0];
      const pay = (await sbRead(`plan_signups?id=eq.${enc(sid)}&select=*`)).rows[0];
      if (!pay || !prof || String(pay.customer_email || "").trim().toLowerCase() !== String(prof.email || "").trim().toLowerCase()) return [404, { error: "Payment not found for this athlete." }];
      const { inferEnrollmentFromSignup } = await import("./enrollments.js");
      const inf = inferEnrollmentFromSignup(pay, athleteId);
      if (!inf) return [400, { error: "This payment cannot be used as an enrollment." }];
      if (!inf.tier) return [400, { error: "This payment's product is not a known offer. Record the enrollment by hand." }];
      base = { tier: inf.tier, billing_period: inf.billing_period, price_cents: inf.price_cents, currency: inf.currency, is_legacy_pricing: inf.is_legacy_pricing,
        legacy_arrangement: inf.legacy_arrangement, entitlements_note: inf.entitlements_note,
        period_start: inf.period_start, period_end: inf.period_end, source: "plan_signup", source_ref: inf.source_ref };
    } else if (ctx.role !== "admin") {
      return [403, { error: "Only an administrator can record a new enrollment." }];
    }
    const v = validateCommercial(b, base);
    if (v.error) return [400, { error: v.error }];
    if (Object.keys(v.values).length && ctx.role !== "admin" && b.enrollment_id && String(b.enrollment_id).startsWith("signup:")) {
      const changed = Object.entries(v.values).some(([k, val]) => base[k] !== val);
      if (changed) return [403, { error: "Only an administrator can change tier, price or dates." }];
    }
    const row = {
      athlete_id: athleteId, currency: "PHP", source: "manual", ...base, ...v.values,
      status: renewalPatch.status || v.values.status || "active",
      renewal_status: renewalPatch.renewal_status || "upcoming",
      non_renewal_reason: renewalPatch.non_renewal_reason || null, non_renewal_note: renewalPatch.non_renewal_note || null,
      previous_enrollment_id: isUuid(String(b.previous_enrollment_id || "")) ? b.previous_enrollment_id : null,
      created_by: ctx.userId
    };
    for (const k of ["tier", "billing_period", "period_start", "period_end"]) if (!row[k]) return [400, { error: `${k.replace("_", " ")} is required.` }];
    const early = row.is_trial ? null : await cardChargesWithin(athleteId, row.period_end);
    if (early && early.refused) return early.refused;
    const billing = coachingBillingConfig(env);
    const whop = billing.apiKey ? deps.whop || makeWhopV1Client(billing) : null;
    // An unused renewal link would charge inside this period. Its page is closed first: while it is open, nothing is saved.
    if (early && early.link) {
      const page = whop ? await closeOpenCheckouts({ read: sbRead, write: sbWrite, whop, athleteId, kinds: "renewal" }) : { failed: 1 };
      if (page.failed) return [502, { error: "The client's earlier card link could not be closed, so nothing was saved. Try again in a few minutes.", state: "card_check" }];
      await sbWrite(`coaching_subscriptions?id=eq.${enc(early.link)}&status=eq.pending_checkout&renewal_authorized_at=is.null`, "PATCH", { status: "canceled", canceled_at: now, ended_at: now }, "return=minimal");
    }
    const r = await sbWrite("coaching_enrollments", "POST", row);
    if (!r.ok) return [r.status === 409 ? 409 : 500, { error: r.status === 409 ? "This payment is already recorded as an enrollment." : "The enrollment could not be saved.", detail: r.error || null }];
    // Recording the next period marks the previous one as renewed.
    if (row.previous_enrollment_id) {
      await sbWrite(`coaching_enrollments?id=eq.${enc(row.previous_enrollment_id)}&athlete_id=eq.${enc(athleteId)}`, "PATCH", { renewal_status: "renewed", non_renewal_reason: null, non_renewal_note: null });
    }
    await audit(ctx, "enrollment_created", "coaching_enrollments", r.rows[0].id, athleteId, { ...row, created_by: undefined, at: now });
    // Paid by hand: a card checkout they had already opened must not charge them a second time.
    // Closed only when Whop shows no charge, finished or pending. Otherwise the page stays and the payment watch decides later.
    if (whop && !row.is_trial && await cardChargeState({ cfg: billing, whop, db: { read: sbRead }, user: { id: athleteId } }) === "clear") await closeOpenCheckouts({ read: sbRead, write: sbWrite, whop, athleteId });
    if (!row.is_trial) await releaseOpenCheckout({ write: sbWrite, athleteId }).catch(e => console.error("[coach-studio]", e && e.message));
    if (deps.rpc) await placeQuietly({ read: sbRead, write: sbWrite, rpc: deps.rpc, athleteId, env, nowMs: Date.parse(now) });
    return [200, { enrollment: enrollmentView({ ...r.rows[0], inferred: false }, ctx) }];
  }

  /**
   * Would a card be charged inside a period that is now being recorded as paid by hand? Someone who already set up
   * automatic card payments would pay twice, so nothing is saved until that is settled in Whop. A renewal link that
   * was never used is withdrawn instead: its first charge was dated from the earlier period.
   */
  async function cardChargesWithin(athleteId, periodEnd) {
    const r = await sbRead(`coaching_subscriptions?athlete_id=eq.${enc(athleteId)}&status=in.(pending_checkout,trialing,active,past_due)&select=id,kind,status,first_paid_at,trial_ends_at,current_period_end,renewal_first_charge_at,renewal_authorized_at`);
    if (!r.ok) return { refused: [503, { error: "The client's card billing could not be checked, so nothing was saved. Try again." }] };
    for (const s of r.rows || []) {
      const waiting = s.kind === "renewal" && s.status === "pending_checkout";
      if (s.status === "pending_checkout" && !waiting) continue;                       // an unpaid card page: closed after saving
      const next = waiting ? s.renewal_first_charge_at : s.status === "trialing" ? s.trial_ends_at : s.current_period_end;
      const at = Date.parse(next || "");
      if (Number.isFinite(at) && new Date(at + 8 * 3600000).toISOString().slice(0, 10) > String(periodEnd)) continue;
      if (waiting && !s.renewal_authorized_at) return { link: s.id };
      const day = Number.isFinite(at) ? ` on ${new Date(at + 8 * 3600000).toISOString().slice(0, 10)}` : "";
      return { refused: [409, { error: `This client's card is charged automatically${day}, inside this period, so they would pay twice. Cancel the automatic payment in Whop first, or end this period before that day.`, state: "card_billing_active" }] };
    }
    return null;
  }

  function validateCommercial(b, cur) {
    const values = {};
    if (b.tier !== undefined) { if (!TIERS[b.tier]) return { error: "Unknown tier." }; values.tier = b.tier; }
    if (b.billing_period !== undefined) { if (!BILLING_PERIODS[b.billing_period]) return { error: "Unknown billing period." }; values.billing_period = b.billing_period; }
    if (b.price_cents !== undefined) {
      const p = b.price_cents === null || b.price_cents === "" ? null : Number(b.price_cents);
      if (p !== null && (!Number.isInteger(p) || p < 0 || p > 100000000)) return { error: "Price must be a whole number of centavos." };
      values.price_cents = p;
    }
    if (b.is_legacy_pricing !== undefined) values.is_legacy_pricing = b.is_legacy_pricing === true;
    if (b.legacy_arrangement !== undefined) {
      const l = b.legacy_arrangement === null ? "" : String(b.legacy_arrangement).trim();
      if (l.length > 80) return { error: "Legacy arrangement must be 80 characters or fewer." };
      values.legacy_arrangement = l || null;
      if (l) values.is_legacy_pricing = true; // a named arrangement is a legacy arrangement
    }
    if (b.entitlements_note !== undefined) {
      const n = b.entitlements_note === null ? "" : String(b.entitlements_note).trim();
      if (n.length > 1000) return { error: "Entitlements note must be 1,000 characters or fewer." };
      values.entitlements_note = n || null;
    }
    if (b.status !== undefined) { if (!["active", "paused", "ended"].includes(b.status)) return { error: "Unknown status." }; values.status = b.status; }
    for (const k of ["period_start", "period_end"]) if (b[k] !== undefined) { const d = dateOnly(b[k]); if (!d) return { error: `${k.replace("_", " ")} must be a date.` }; values[k] = d; }
    const start = values.period_start || cur.period_start, end = values.period_end || cur.period_end;
    if (start && end && end < start) return { error: "The period must end after it starts." };
    // Default price is today's list price for the tier/period (js/offerCatalog.js), only when none
    // is given and no legacy arrangement is named. Legacy arrangements keep whatever price is entered.
    const tier = values.tier || cur.tier, period = values.billing_period || cur.billing_period;
    const legacyNamed = values.legacy_arrangement || cur.legacy_arrangement;
    if (values.price_cents === undefined && cur.price_cents === undefined && !legacyNamed && listPriceCents(tier, period) !== null) {
      values.price_cents = listPriceCents(tier, period);
    }
    // A named catalog arrangement with no price given takes that arrangement's recorded price.
    if (values.price_cents === undefined && cur.price_cents === undefined && legacyNamed && LEGACY_ARRANGEMENTS[legacyNamed] &&
        LEGACY_ARRANGEMENTS[legacyNamed].period === period) {
      values.price_cents = LEGACY_ARRANGEMENTS[legacyNamed].cents;
    }
    return { values };
  }
  function pick(o, keys) { return Object.fromEntries(keys.map(k => [k, o[k]])); }

  async function opOnboarding(ctx) {
    const data = await loadData(ctx, await scopeAthleteIds(ctx));
    const rows = data.athletes.filter(a => a.evaluation.onboarding.in_window || !a.evaluation.onboarding.complete && a.evaluation.onboarding.day != null && a.evaluation.onboarding.day <= 30)
      .map(a => ({ athlete_id: a.id, athlete_name: a.profile.full_name || "Athlete", coach_name: a.coach_name || null, tier: a.enrollment ? a.enrollment.tier : null, onboarding: a.evaluation.onboarding, can_write: canWrite(ctx, a.id) }))
      .sort((x, y) => (x.onboarding.complete - y.onboarding.complete) || ((y.onboarding.day || 0) - (x.onboarding.day || 0)));
    return { today: data.today, schema_ready: data.schemaReady, athletes: rows };
  }

  async function opOnboardingMark(ctx, b) {
    const id = String(b.athlete_id || "");
    if (!isUuid(id) || !ONBOARDING_KEYS.includes(b.milestone_key)) return [400, { error: "athlete_id and a valid milestone are required." }];
    if (!canView(ctx, id)) return [403, { error: "You are not assigned to this athlete." }];
    if (!canWrite(ctx, id)) return [403, { error: "Your assignment to this athlete is read-only." }];
    if (b.done === false) {
      const r = await sbWrite(`coach_studio_onboarding?athlete_id=eq.${enc(id)}&milestone_key=eq.${enc(b.milestone_key)}`, "DELETE", null);
      if (!r.ok) return [500, { error: "Could not update the milestone." }];
      await audit(ctx, "onboarding_unmarked", "coach_studio_onboarding", b.milestone_key, id, {});
      return [200, { ok: true }];
    }
    const r = await sbWrite("coach_studio_onboarding?on_conflict=athlete_id,milestone_key", "POST", {
      athlete_id: id, milestone_key: b.milestone_key, completed_by: ctx.userId, completed_at: clock(), note: text(b.note, 1000)
    }, "resolution=merge-duplicates,return=representation");
    if (!r.ok) return [500, { error: "Could not update the milestone." }];
    return [200, { ok: true }];
  }

  async function opAnalytics(ctx) {
    const data = await loadData(ctx, await scopeAthleteIds(ctx));
    const actions = data.actions || [];
    const metrics = buildBusinessMetrics({ athletes: data.athletes, payments: data.payments, checkins: data.checkins, actions, today: data.today, settings: data.settings, includeFinancial: ctx.owner });
    // Coach performance indicators (admin sees all coaches, a coach sees their own line).
    const perCoach = metrics.coach_distribution.value.map(c => {
      const mine = data.athletes.filter(a => (a.coach_id || null) === c.coach_id);
      const ids = new Set(mine.map(a => a.id));
      const resolved = actions.filter(a => ids.has(String(a.athlete_id)) && a.status === "resolved" && a.resolution !== "condition_cleared" && a.resolved_at);
      const hours = resolved.map(a => (Date.parse(a.resolved_at) - Date.parse(a.detected_at)) / 3600000).filter(Number.isFinite).sort((x, y) => x - y);
      const reply = [];
      for (const a of mine) {
        const msgs = a.data.messages;
        for (let i = 0; i < msgs.length; i++) {
          if (msgs[i].sender_role !== "athlete" || (i > 0 && msgs[i - 1].sender_role === "athlete")) continue;
          const answer = msgs.slice(i + 1).find(m => m.sender_role === "coach");
          if (answer) reply.push((Date.parse(answer.created_at) - Date.parse(msgs[i].created_at)) / 3600000);
        }
      }
      reply.sort((x, y) => x - y);
      const median = arr => arr.length ? arr[Math.floor(arr.length / 2)] : null;
      const checkins30 = data.checkins.filter(x => ids.has(String(x.athlete_id)) && x.status === "completed" && daysBetween(dateKeyIn(x.completed_at), data.today) <= 30).length;
      return { ...c, median_reply_hours: median(reply), reply_sample: reply.length, median_action_resolution_hours: median(hours), resolved_actions_30d: resolved.filter(a => daysBetween(dateKeyIn(a.resolved_at), data.today) <= 30).length, checkins_30d: checkins30 };
    });
    const visible = ctx.role === "admin" ? perCoach : perCoach.filter(c => c.coach_id === ctx.userId);
    return { today: data.today, schema_ready: data.schemaReady, metrics, coach_performance: visible, financial: ctx.owner };
  }

  async function newCoach() {
    const r = await sbRead(`coach_studio_settings?key=eq.${NEW_COACH_KEY}&select=value&limit=1`), rule = parseRule(((r.rows || [])[0] || {}).value);
    return rule ? { coach_id: rule.coachId, since: new Date(rule.since).toISOString() } : null;
  }
  /** Who takes new athletes. Counts from now on: nobody already enrolled is moved. */
  async function opNewCoachSave(ctx, b) {
    if (ctx.role !== "admin") return [403, { error: "Only an administrator can change this." }];
    const id = String(b.coach_id || "");
    if (!isUuid(id)) return [400, { error: "Choose a coach." }];
    const c = ((await sbRead(`profiles?id=eq.${enc(id)}&select=id,role`)).rows || [])[0];
    if (!c || resolveStudioRole(c, id, env) === "none") return [400, { error: "That person is not a coach." }];
    const before = await newCoach();
    if (before && before.coach_id === id) return [200, { new_athlete_coach: before }];
    const value = { coach_id: id, since: new Date(clock()).toISOString() };
    const r = await sbWrite("coach_studio_settings?on_conflict=key", "POST", [{ key: NEW_COACH_KEY, value, updated_by: ctx.userId, updated_at: clock() }], "resolution=merge-duplicates,return=representation");
    if (!r.ok) return [500, { error: "The choice could not be saved." }];
    await audit(ctx, "new_athlete_coach_changed", "coach_studio_settings", NEW_COACH_KEY, null, { before, after: value });
    return [200, { new_athlete_coach: value }];
  }

  async function opSettingsSave(ctx, b) {
    if (ctx.role !== "admin") return [403, { error: "Only an administrator can change settings." }];
    const updates = b && typeof b.settings === "object" ? b.settings : {};
    const rows = [];
    for (const [k, v] of Object.entries(updates)) {
      const val = validSettingValue(k, v);
      if (val == null) return [400, { error: `Invalid value for ${k}.` }];
      rows.push({ key: k, value: val, updated_by: ctx.userId, updated_at: clock() });
    }
    if (!rows.length) return [400, { error: "Nothing to change." }];
    const before = resolveSettings((await sbRead("coach_studio_settings?select=key,value")).rows);
    const r = await sbWrite("coach_studio_settings?on_conflict=key", "POST", rows, "resolution=merge-duplicates,return=representation");
    if (!r.ok) return [500, { error: "Settings could not be saved." }];
    await audit(ctx, "settings_changed", "coach_studio_settings", null, null, { before: pick(before, rows.map(x => x.key)), after: Object.fromEntries(rows.map(x => [x.key, x.value])) });
    return [200, { settings: resolveSettings((await sbRead("coach_studio_settings?select=key,value")).rows) }];
  }

  async function opAudit(ctx) {
    if (ctx.role !== "admin") return [403, { error: "Only an administrator can view the audit log." }];
    const r = await sbRead("coach_studio_audit_log?select=id,actor_id,actor_role,action,entity,entity_id,athlete_id,details,created_at&order=created_at.desc&limit=200");
    const ids = [...new Set((r.rows || []).flatMap(x => [x.actor_id, x.athlete_id]).filter(Boolean).map(String))];
    const names = ids.length ? (await readIn("profiles", "id", ids, "select=id,full_name")).rows : [];
    const nm = new Map(names.map(n => [String(n.id), n.full_name || "—"]));
    return [200, { entries: (r.rows || []).map(x => ({ ...x, actor: nm.get(String(x.actor_id)) || "—", athlete: x.athlete_id ? nm.get(String(x.athlete_id)) || "—" : null })) }];
  }

  // ── Athlete management ─────────────────────────────────────────────────────
  // Profile fields a coach may maintain for an athlete they manage. These are the same columns the
  // athlete's own onboarding writes, so the app and the training engine read the coach's update.
  const PROFILE_FIELDS = {
    goal: v => text(v, 200),
    target_race: v => text(v, 160),
    race_date: v => (v === "" || v === null ? null : dateOnly(v)),
    target_time: v => text(v, 40),
    training_days: v => (v === "" || v === null ? null : (Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) <= 7 ? Number(v) : undefined)),
    weekly_distance: v => (v === "" || v === null ? null : (Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= 500 ? Math.round(Number(v) * 10) / 10 : undefined)),
    work_schedule: v => text(v, 400),
    preferred_training_time: v => text(v, 40)
  };

  async function opProfileSave(ctx, b) {
    const id = String(b.athlete_id || "");
    if (!isUuid(id)) return [400, { error: "athlete_id is required." }];
    if (!canView(ctx, id)) return [403, { error: "You are not assigned to this athlete." }];
    if (!canWrite(ctx, id)) return [403, { error: "Your assignment to this athlete is read-only." }];
    const input = b.profile && typeof b.profile === "object" ? b.profile : {};
    const patch = {};
    for (const [key, clean] of Object.entries(PROFILE_FIELDS)) {
      if (!(key in input)) continue;
      const value = clean(input[key]);
      if (value === undefined) return [400, { error: `${key.replace(/_/g, " ")} is not valid.` }];
      patch[key] = value;
    }
    if ("race_date" in input && input.race_date && !patch.race_date) return [400, { error: "Race date is not a valid date." }];
    if ("training_days" in patch) patch.available_days = patch.training_days;
    if (!Object.keys(patch).length) return [400, { error: "Nothing to save." }];
    const target = await sbRead(`profiles?id=eq.${enc(id)}&select=id,role`);
    const row = (target.rows || [])[0];
    if (!row || (row.role && row.role !== "athlete")) return [404, { error: "Athlete not found." }];
    let r = await sbWrite(`profiles?id=eq.${enc(id)}`, "PATCH", patch);
    if (!r.ok && ("available_days" in patch || "work_schedule" in patch || "preferred_training_time" in patch || "target_time" in patch)) {
      // Older databases may lack the newer onboarding columns: save what exists.
      const core = Object.fromEntries(Object.entries(patch).filter(([k]) => !["available_days", "work_schedule", "preferred_training_time", "target_time"].includes(k)));
      if (Object.keys(core).length) r = await sbWrite(`profiles?id=eq.${enc(id)}`, "PATCH", core);
    }
    if (!r.ok) return [500, { error: "The athlete's profile could not be saved." }];
    await audit(ctx, "profile_updated", "profile", id, id, { fields: Object.keys(patch) });
    return [200, { saved: Object.keys(patch) }];
  }

  // Admin only: who coaches an athlete. Reassigning ends the old assignment (kept for history) and
  // starts a new one, so there is never more than one active coach and nothing is deleted.
  async function opAssignmentSave(ctx, b) {
    if (ctx.role !== "admin") return [403, { error: "Only an administrator can assign coaches." }];
    const athleteId = String(b.athlete_id || "");
    if (!isUuid(athleteId)) return [400, { error: "athlete_id is required." }];
    const coachId = b.coach_id == null || b.coach_id === "" ? null : String(b.coach_id);
    if (coachId !== null && !isUuid(coachId)) return [400, { error: "Choose a coach." }];
    if (coachId === athleteId) return [400, { error: "An athlete cannot coach themselves." }];
    const level = b.permission_level === "read" ? "read" : "read_write";
    const ath = ((await sbRead(`profiles?id=eq.${enc(athleteId)}&select=id,role,full_name`)).rows || [])[0];
    if (!ath || (ath.role && ath.role !== "athlete")) return [404, { error: "Athlete not found." }];
    let coachName = null;
    if (coachId) {
      const c = ((await sbRead(`profiles?id=eq.${enc(coachId)}&select=id,role,full_name`)).rows || [])[0];
      const cr = c && resolveStudioRole(c, coachId, env);
      if (!cr || cr === "none") return [400, { error: "That person is not a coach." }];
      coachName = c.full_name || "Coach";
    }
    const live = await sbRead(`coach_athlete_assignments?athlete_id=eq.${enc(athleteId)}&status=in.(invited,active,paused)&select=id,coach_id,status,permission_level`);
    if (!live.ok) return [503, { error: "The athlete's coaching setup could not be read." }];
    const now = clock();
    let same = coachId && (live.rows || []).find(a => String(a.coach_id) === coachId && a.status === "active");
    // Choosing the coach the sign-up put them with is a decision too: stored as one, so enrolling does not move them.
    if (same && deps.rpc) {
      try { if (String(await deps.rpc("athlevo_signup_auto_assignment", { p_athlete: athleteId }) || "") === String(same.id)) same = null; }
      catch { return [503, { error: "The assignment could not be checked. Please try again." }]; }
    }
    const toEnd = (live.rows || []).filter(a => !same || a.id !== same.id);
    for (const a of toEnd) {
      const e = await sbWrite(`coach_athlete_assignments?id=eq.${enc(a.id)}`, "PATCH", { status: "ended", ended_at: now, updated_at: now });
      if (!e.ok) return [500, { error: "The previous assignment could not be ended." }];
    }
    let assignment = same || null;
    if (same && same.permission_level !== level) {
      const u = await sbWrite(`coach_athlete_assignments?id=eq.${enc(same.id)}`, "PATCH", { permission_level: level, updated_at: now });
      if (!u.ok) return [500, { error: "The assignment could not be updated." }];
      assignment = u.rows[0];
    } else if (coachId && !same) {
      const ins = await sbWrite("coach_athlete_assignments", "POST", {
        coach_id: coachId, athlete_id: athleteId, status: "active", permission_level: level,
        created_by: ctx.userId, assigned_at: now
      });
      if (!ins.ok || !ins.rows[0]) return [500, { error: "The coach could not be assigned." }];
      assignment = ins.rows[0];
    }
    if (assignment && toEnd.length) {
      try { await relinkSubscriptions({ write: sbWrite, athleteId, fromIds: toEnd.map(a => a.id), to: { id: assignment.id, coach_id: coachId } }); }
      catch (e) { return [500, { error: "The coach was changed, but the card subscription still names the previous one. Save again." }]; }
    }
    if (assignment && !same) {
      // Only someone who has not enrolled yet: a client paid by hand keeps the unused checkout apart.
      const enrolled = await sbRead(`coaching_enrollments?athlete_id=eq.${enc(athleteId)}&select=id&limit=1`);
      if (enrolled.ok && !(enrolled.rows || []).length) {
        try { await linkOpenCheckout({ write: sbWrite, athleteId, to: { id: assignment.id, coach_id: coachId } }); }
        catch (e) { return [500, { error: "The coach was changed, but the athlete's open card page could not be updated. Save again." }]; }
      }
    }
    await audit(ctx, coachId ? (toEnd.length ? "coach_reassigned" : "coach_assigned") : "coach_unassigned", "assignment",
      assignment ? assignment.id : null, athleteId,
      { coach_id: coachId, previous_coach_ids: toEnd.map(a => a.coach_id), permission_level: coachId ? level : null });
    return [200, { assignment: assignment ? { id: assignment.id, coach_id: coachId, coach_name: coachName, permission_level: level } : null, ended: toEnd.length }];
  }

  // Admin only: find an athlete account by name or email (to assign someone who has no coach yet).
  async function opAthleteSearch(ctx, q) {
    if (ctx.role !== "admin") return [403, { error: "Only an administrator can search all athletes." }];
    const term = text(q.q, 80);
    if (!term || term.length < 2) return [200, { results: [] }];
    const safe = term.replace(/[%*,()"\\]/g, " ").trim();
    if (!safe) return [200, { results: [] }];
    const r = await sbRead(`profiles?role=eq.athlete&or=(full_name.ilike.*${enc(safe)}*,email.ilike.*${enc(safe)}*)&select=id,full_name,email,created_at&order=full_name.asc&limit=20`);
    if (!r.ok) return [503, { error: "Search is unavailable right now." }];
    const ids = (r.rows || []).map(x => String(x.id));
    const asg = await readIn("coach_athlete_assignments", "athlete_id", ids, "status=eq.active&select=athlete_id,coach_id");
    const coachIds = [...new Set((asg.rows || []).map(a => String(a.coach_id)))];
    const names = await readIn("profiles", "id", coachIds, "select=id,full_name");
    const nm = new Map((names.rows || []).map(n => [String(n.id), n.full_name || "Coach"]));
    return [200, { results: (r.rows || []).map(x => {
      const a = (asg.rows || []).find(y => String(y.athlete_id) === String(x.id));
      return { id: x.id, name: x.full_name || "Unnamed athlete", email: x.email || null, joined: x.created_at || null,
        coach_id: a ? a.coach_id : null, coach_name: a ? nm.get(String(a.coach_id)) || "Coach" : null };
    }) }];
  }

  // A promise the coach made to the athlete ("send a race plan by Friday"). Stored as a Coach Studio
  // action so it sits in the same queue, never closes by itself, and keeps its history.
  async function opCommitmentAdd(ctx, b) {
    const id = String(b.athlete_id || "");
    if (!isUuid(id)) return [400, { error: "athlete_id is required." }];
    if (!canView(ctx, id)) return [403, { error: "You are not assigned to this athlete." }];
    if (!canWrite(ctx, id)) return [403, { error: "Your assignment to this athlete is read-only." }];
    const what = text(b.text, 500);
    if (!what) return [400, { error: "Describe the commitment." }];
    const due = b.due_on ? dateOnly(b.due_on) : null;
    if (b.due_on && !due) return [400, { error: "The due date is not valid." }];
    const key = `commitment:${id}:${Date.parse(clock())}:${Math.random().toString(36).slice(2, 10)}`;
    const r = await sbWrite("coach_studio_actions", "POST", {
      athlete_id: id, dedupe_key: key, rule_key: "commitment", priority: "medium", attention_level: "info",
      reason: what, recommended_action: "Follow through on what was promised to the athlete.",
      evidence: { created_by: ctx.userId }, event_date: due, detected_at: clock(),
      assigned_to: ctx.userId, follow_up_on: due
    });
    if (!r.ok || !r.rows[0]) return [500, { error: "The commitment could not be saved." }];
    await sbWrite("coach_studio_action_events", "POST", {
      action_id: r.rows[0].id, athlete_id: id, actor_id: ctx.userId, event_type: "created", to_status: "open", note: null
    }, "return=minimal");
    await audit(ctx, "commitment_added", "action", r.rows[0].id, id, { due_on: due });
    return [200, { action: r.rows[0] }];
  }

  // ── Messaging ────────────────────────────────────────────────────────────────
  // A thread is a coach/athlete pair. A coach sees and writes only threads with athletes they
  // ACTIVELY coach. An admin can also read every other coach's threads (read-only, nothing is
  // marked read) so a reassigned athlete's history is never lost. Only the thread's own coach,
  // with an active read_write assignment, can send; the database also requires the sender of a
  // coach message to be that thread's coach, so nobody can write as another coach.
  const msgStore = makeMessageStore({
    read: sbRead,
    write: sbWrite,
    storage: deps.storage !== undefined ? deps.storage
      : (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY
        ? makeMessageStorage({ url: env.SUPABASE_URL, key: env.SUPABASE_SERVICE_ROLE_KEY }) : null)
  });
  const unreadMarks = makeUnreadMarks({ read: sbRead, write: sbWrite });
  const myActive = (ctx, athleteId) => (ctx.assignments || []).find(a =>
    String(a.coach_id) === ctx.userId && String(a.athlete_id) === String(athleteId) && a.status === "active") || null;
  const preview = v => { const t = String(v || "").replace(/\s+/g, " ").trim(); return t.length > 140 ? t.slice(0, 139) + "…" : t; };

  async function messageRows(filter) {
    const tail = "&order=created_at.desc&limit=3000";
    const full = await sbRead(`coach_messages?${filter}select=coach_id,athlete_id,sender_role,body,created_at,read_at${tail}`);
    if (full.ok) return { ok: true, rows: full.rows || [], readState: true };
    const basic = await sbRead(`coach_messages?${filter}select=coach_id,athlete_id,sender_role,body,created_at${tail}`);
    return { ok: basic.ok, rows: basic.rows || [], readState: false };
  }

  // Newest message and unread count per conversation. The database function gives one row each;
  // without it (before the update) the same is worked out from the messages themselves.
  async function inboxRows(ctx) {
    const known = memoGet("no-inbox-fn", 60000);
    if (!known) {
      const r = await sbRead("rpc/coach_studio_inbox" + (ctx.role === "admin" ? "" : `?p_coach=${enc(ctx.userId)}`));
      if (r.ok) return { ok: true, readState: true, rows: r.rows };
      memoSet("no-inbox-fn", true);
    }
    const r = await messageRows(ctx.role === "admin" ? "" : `coach_id=eq.${enc(ctx.userId)}&`);
    const byPair = new Map();
    for (const m of r.rows) {
      const k = `${m.coach_id}:${m.athlete_id}`;
      if (!byPair.has(k)) byPair.set(k, { coach_id: m.coach_id, athlete_id: m.athlete_id, body: m.body, sender_role: m.sender_role, created_at: m.created_at, unread: 0 });
      if (r.readState && m.sender_role === "athlete" && !m.read_at) byPair.get(k).unread += 1;
    }
    return { ok: r.ok, readState: r.readState, rows: [...byPair.values()] };
  }

  async function opInbox(ctx) {
    const mine = new Set((ctx.assignments || []).filter(a => String(a.coach_id) === ctx.userId).map(a => String(a.athlete_id)));
    const [r, known, marked] = await Promise.all([inboxRows(ctx), readIn("profiles", "id", [...new Set([ctx.userId, ...mine])], "select=id,full_name"), unreadMarks.list(ctx.userId)]);
    if (!r.ok) return [503, { error: "Messages are unavailable right now." }];
    const names = new Map((known.rows || []).map(p => [String(p.id), p.full_name || ""]));
    const threads = new Map();
    for (const m of r.rows) {
      // A coach no longer assigned to an athlete stops seeing that conversation.
      if (ctx.role !== "admin" && !mine.has(String(m.athlete_id))) continue;
      threads.set(`${m.coach_id}:${m.athlete_id}`, { coach_id: String(m.coach_id), athlete_id: String(m.athlete_id),
        last: { body: preview(m.body), sender_role: m.sender_role, created_at: m.created_at }, unread: Number(m.unread) || 0 });
      if (m.coach_name) names.set(String(m.coach_id), m.coach_name);
      if (m.athlete_name) names.set(String(m.athlete_id), m.athlete_name);
    }
    for (const id of mine) {
      const k = `${ctx.userId}:${id}`;
      if (!threads.has(k)) threads.set(k, { coach_id: ctx.userId, athlete_id: id, last: null, unread: 0 });
    }
    const list = [...threads.values()];
    const people = [...new Set(list.flatMap(t => [t.coach_id, t.athlete_id]))].filter(id => !names.has(id));
    const nm = await readIn("profiles", "id", people, "select=id,full_name");
    for (const p of nm.rows || []) names.set(String(p.id), p.full_name || "");
    const out = list.map(t => {
      const isMine = t.coach_id === ctx.userId;
      const asg = isMine ? myActive(ctx, t.athlete_id) : null;
      return { ...t, athlete_name: names.get(t.athlete_id) || "Athlete", coach_name: names.get(t.coach_id) || "Coach",
        marked_unread: isMine && Boolean(asg) && marked.has(t.athlete_id), is_mine: isMine, active: Boolean(asg), can_send: Boolean(asg && asg.permission_level === "read_write") };
    }).sort((a, b) => {
      if (Boolean(b.last) !== Boolean(a.last)) return a.last ? -1 : 1;
      if (a.last && b.last) return String(b.last.created_at).localeCompare(String(a.last.created_at));
      return a.athlete_name.localeCompare(b.athlete_name);
    });
    return [200, { threads: out, unread: out.filter(t => t.is_mine).reduce((n, t) => n + (t.unread || (t.marked_unread ? 1 : 0)), 0), read_state: r.readState }];
  }

  async function opUnread(ctx) {
    const [counts, marked] = await Promise.all([msgStore.unread({ coachId: ctx.userId, toRole: "coach" }), unreadMarks.list(ctx.userId)]);
    const mine = new Set((ctx.assignments || []).filter(a => String(a.coach_id) === ctx.userId).map(a => String(a.athlete_id)));
    let total = 0;
    for (const [k, n] of Object.entries(counts.byPair)) if (mine.has(k.split(":")[1])) total += n;
    // A conversation marked as unread by hand counts as one. `messages` is only what really arrived.
    const messages = total;
    for (const id of marked) if (myActive(ctx, id) && !counts.byPair[`${ctx.userId}:${id}`]) total += 1;
    return [200, { unread: total, messages, read_state: counts.supported }];
  }

  function threadAccess(ctx, athleteId, coachId) {
    if (!isUuid(athleteId) || !isUuid(coachId)) return { error: [400, { error: "athlete_id is required." }] };
    if (coachId !== ctx.userId) {
      if (ctx.role !== "admin") return { error: [403, { error: "You can only open your own conversations." }] };
      return { viewerRole: null, canSend: false };
    }
    const asg = myActive(ctx, athleteId);
    if (!asg && ctx.role !== "admin") return { error: [403, { error: "You are not assigned to this athlete." }] };
    return { viewerRole: asg ? "coach" : null, canSend: Boolean(asg && asg.permission_level === "read_write") };
  }

  async function opThread(ctx, q) {
    const athleteId = String(q.athlete_id || "");
    const coachId = String(q.coach_id || ctx.userId);
    const access = threadAccess(ctx, athleteId, coachId);
    if (access.error) return access.error;
    // peek=1 reads without marking anything as read (a background refresh nobody is looking at).
    const people = msgStore.names([coachId, athleteId]);
    const thread = await msgStore.thread(coachId, athleteId, {
      canSend: access.canSend, viewerRole: q.peek === "1" ? null : access.viewerRole, limit: q.limit, before: q.before, people
    });
    const names = await people;
    if (!(athleteId in names)) return [404, { error: "That athlete was not found." }];
    return [200, threadView(ctx, coachId, athleteId, names, thread)];
  }
  function threadView(ctx, coachId, athleteId, names, thread) {
    return { thread, athlete: { id: athleteId, name: names[athleteId] || "Athlete" }, coach: { id: coachId, name: names[coachId] || "Coach", is_me: coachId === ctx.userId } };
  }

  // New links for one message's photos (the ones in a thread run out). Same access as the thread.
  async function opMessagePhotos(ctx, q) {
    const athleteId = String(q.athlete_id || "");
    const coachId = String(q.coach_id || ctx.userId);
    const access = threadAccess(ctx, athleteId, coachId);
    if (access.error) return access.error;
    const out = await msgStore.photoLinks(coachId, athleteId, String(q.message_id || ""));
    return out.ok ? [200, { photos: out.photos }] : [out.status, { error: out.error }];
  }

  // Several of the coach's own conversations at once, loaded ahead of time so opening one is
  // instant. Nothing is marked read and no photo links are made. Every id is checked on its own;
  // one the coach may not see is left out.
  async function opThreads(ctx, q) {
    const ids = [...new Set(String(q.athlete_ids || "").split(","))].slice(0, 10)
      .filter(id => isUuid(id) && !threadAccess(ctx, id, ctx.userId).error);
    if (!ids.length) return [200, { threads: [] }];
    const people = msgStore.names([ctx.userId, ...ids]);
    const load = limited(id => msgStore.thread(ctx.userId, id, {
      canSend: threadAccess(ctx, id, ctx.userId).canSend, limit: q.limit || 30, photos: false, people
    }), 3);
    const list = await Promise.all(ids.map(id => load(id).catch(() => null)));
    const names = await people;
    return [200, { threads: ids.map((id, i) => list[i] && id in names ? threadView(ctx, ctx.userId, id, names, list[i]) : null).filter(Boolean) }];
  }

  async function opMessageSend(ctx, b) {
    const athleteId = String(b.athlete_id || "");
    const access = threadAccess(ctx, athleteId, ctx.userId);
    if (access.error) return access.error;
    if (!access.canSend) return [403, { error: "You need an active assignment with edit access to message this athlete." }];
    const validated = validateCoachMessage({ body: b.body, attachments: b.attachments, client_id: b.client_id, reply_to: b.reply_to }, { coachId: ctx.userId, athleteId });
    if (!validated.ok) return [400, { error: validated.error }];
    const saved = await msgStore.send({ coachId: ctx.userId, athleteId, senderId: ctx.userId, senderRole: "coach", value: validated.value });
    if (!saved.ok) return [500, { error: saved.error }];
    // Answering a conversation settles it.
    const settled = unreadMarks.clear(ctx.userId, athleteId).catch(() => false);
    const told = deps.onMessageSent && !saved.duplicate ? deps.onMessageSent({ coachId: ctx.userId, athleteId, senderRole: "coach" }) : null;
    // brief: only the new message comes back; the screen already has the rest.
    const [answer] = await Promise.all([
      b.brief === true ? msgStore.message(saved.row, ctx.userId, athleteId).then(message => ({ message }))
        : msgStore.thread(ctx.userId, athleteId, { canSend: true, viewerRole: "coach" }).then(thread => ({ thread })),
      told, settled
    ]);
    return [200, { ...answer, sent_id: saved.id }];
  }

  // Marked as read or unread by hand. Only the coach's own conversations, and only the coach's own view:
  // marking as unread leaves every read receipt as the athlete already saw it.
  async function opMessageMark(ctx, b) {
    const athleteId = String(b.athlete_id || "");
    const access = threadAccess(ctx, athleteId, ctx.userId);
    if (access.error) return access.error;
    if (access.viewerRole !== "coach") return [403, { error: "You can only mark your own conversations." }];
    if (typeof b.unread !== "boolean") return [400, { error: "unread must be true or false." }];
    const failed = [503, { error: "That could not be saved. Try again." }];
    if (b.unread) return await unreadMarks.set(ctx.userId, athleteId, clock()) ? [200, { ok: true }] : failed;
    // Read up to what the coach had on screen: a message that arrives meanwhile stays unread.
    const upTo = b.up_to == null ? null : String(b.up_to);
    if (upTo && (upTo.length > 40 || !Number.isFinite(Date.parse(upTo)))) return [400, { error: "up_to must be a date." }];
    const [cleared, read] = await Promise.all([unreadMarks.clear(ctx.userId, athleteId), upTo ? msgStore.markRead(ctx.userId, athleteId, upTo) : true]);
    return cleared && read ? [200, { ok: true }] : failed;
  }

  async function opMessageReact(ctx, b) {
    const athleteId = String(b.athlete_id || "");
    const access = threadAccess(ctx, athleteId, ctx.userId);
    if (access.error) return access.error;
    if (!access.canSend) return [403, { error: "You need an active assignment with edit access to react to this athlete's messages." }];
    const out = await msgStore.react({ coachId: ctx.userId, athleteId, role: "coach", messageId: b.message_id, emoji: b.emoji == null ? null : String(b.emoji) });
    return out.ok ? [200, { ok: true }] : [out.status, { error: out.error }];
  }

  async function opMessageUpload(ctx, b) {
    const athleteId = String(b.athlete_id || "");
    const access = threadAccess(ctx, athleteId, ctx.userId);
    if (access.error) return access.error;
    if (!access.canSend) return [403, { error: "You need an active assignment with edit access to message this athlete." }];
    const link = await msgStore.uploadLink(ctx.userId, athleteId, b.type);
    return link.ok ? [200, link] : [link.status, { error: link.error }];
  }

  async function opMessageSearch(ctx, q) {
    const term = text(q.q, 80);
    if (!term || term.length < 2) return [200, { results: [] }];
    const safe = term.replace(/[%*,()"\\]/g, " ").trim();
    if (!safe) return [200, { results: [] }];
    const scope = ctx.role === "admin" ? "" : `coach_id=eq.${enc(ctx.userId)}&`;
    const r = await sbRead(`coach_messages?${scope}body=ilike.*${enc(safe)}*&select=id,coach_id,athlete_id,sender_role,body,created_at&order=created_at.desc&limit=100`);
    if (!r.ok) return [503, { error: "Search is unavailable right now." }];
    const mine = new Set((ctx.assignments || []).filter(a => String(a.coach_id) === ctx.userId).map(a => String(a.athlete_id)));
    const rows = (r.rows || []).filter(m => ctx.role === "admin" || mine.has(String(m.athlete_id))).slice(0, 50);
    const people = [...new Set(rows.flatMap(m => [String(m.coach_id), String(m.athlete_id)]))];
    const nm = await readIn("profiles", "id", people, "select=id,full_name");
    const names = new Map((nm.rows || []).map(p => [String(p.id), p.full_name || ""]));
    return [200, { results: rows.map(m => ({ id: String(m.id), athlete_id: String(m.athlete_id), coach_id: String(m.coach_id),
      athlete_name: names.get(String(m.athlete_id)) || "Athlete", coach_name: names.get(String(m.coach_id)) || "Coach",
      is_mine: String(m.coach_id) === ctx.userId, sender_role: m.sender_role, body: preview(m.body), created_at: m.created_at })) }];
  }

  const cardBilling = coachingBillingConfig(env);
  const trialOps = makeTrialOps({ sbRead, sbWrite, env, now: () => Date.parse(clock()), audit, rpc: deps.rpc || null,
    // Whop is asked before a client who once opened the card page gets a renewal link.
    card: { cfg: cardBilling, whop: deps.whop || (cardBilling.apiKey ? makeWhopV1Client(cardBilling) : null),
      emailOf: async id => { const r = await sbRead(`profiles?id=eq.${enc(id)}&select=email&limit=1`); if (!r.ok) throw new Error("profile could not be read"); return (r.rows[0] && r.rows[0].email) || null; } } });

  // Streaks, phases, breaks and the retention page (lib/server/engagement/endpoint.js).
  const engagementOps = deps.engagement ? deps.engagement.coachOps({ scopeAthleteIds, audit }) : null;
  const EG = engagementOps || {};
  const RV = makeReviewOps({ sbRead, sbWrite, audit, now: clock });

  const GET_OPS = { ...(engagementOps ? { engagement: EG.opEngagement, athlete_engagement: EG.opEngagementAthlete } : {}), trials: trialOps.opTrials, inbox: opInbox, unread: opUnread, thread: opThread, threads: opThreads, message_photos: opMessagePhotos, message_search: opMessageSearch, athlete_search: opAthleteSearch, bootstrap: opBootstrap, overview: opOverview, athletes: opAthletes, athlete: opAthlete, actions: opActions, queue: opQueue, progress_review: RV.opReview, reports: opReports, checkins: opCheckins, renewals: opRenewals, onboarding: opOnboarding, analytics: opAnalytics, audit: opAudit };
  const POST_OPS = { ...(engagementOps ? { phase_save: EG.opPhaseSave, phase_plan: EG.opPhasePlan, phase_delete: EG.opPhaseDelete, break_save: EG.opBreakSave, break_end: EG.opBreakEnd } : {}), progress_review_save: RV.opReviewSave, progress_review_withdraw: RV.opReviewWithdraw, report_ack: opReportAck, trial_invite_create: trialOps.opInviteCreate, trial_invite_revoke: trialOps.opInviteRevoke, renewal_link_create: trialOps.opRenewalCreate, renewal_link_revoke: trialOps.opRenewalRevoke, manual_trial_start: trialOps.opManualTrialStart, manual_trial_extend: trialOps.opManualTrialExtend, message_send: opMessageSend, message_react: opMessageReact, message_mark: opMessageMark, message_upload: opMessageUpload, profile_save: opProfileSave, assignment_save: opAssignmentSave, commitment_add: opCommitmentAdd, action_update: opActionUpdate, report_review: opReportReview, checkin_save: opCheckinSave, note_add: opNoteAdd, enrollment_save: opEnrollmentSave, onboarding_mark: opOnboardingMark, settings_save: opSettingsSave, new_coach_save: opNewCoachSave };
  const WRITE_NEEDS_SCHEMA = new Set(["commitment_add", "action_update", "checkin_save", "enrollment_save", "onboarding_mark", "settings_save", "new_coach_save"]);

  return async function coachStudioHandler(req, res) {
    const send = (code, payload) => {
      if (res.setHeader) res.setHeader("Cache-Control", "no-store");
      return res.status(code).json(payload);
    };
    const t0 = Date.now();
    const timed = (code, payload, tAuth) => {
      if (res.setHeader) res.setHeader("Server-Timing", `auth;dur=${tAuth - t0}, op;dur=${Date.now() - tAuth}`);
      return send(code, payload);
    };
    try {
      const auth = await authenticate(req);
      if (auth.error) return send(auth.error[0], { error: auth.error[1] });
      const tAuth = Date.now();
      const ctx = auth.ctx;
      const q = req.query || {};
      if (req.method === "GET") {
        const fn = GET_OPS[q.op];
        if (!fn) return send(400, { error: "Unknown operation." });
        ctx.fresh = q.fresh === "1";
        const out = await fn(ctx, q);
        return Array.isArray(out) ? timed(out[0], out[1], tAuth) : timed(200, out, tAuth);
      }
      if (req.method === "POST") {
        const b = body(req);
        const fn = POST_OPS[b.op];
        if (!fn) return send(400, { error: "Unknown operation." });
        // A photo link or a reaction changes nothing the other pages show: keep what they remember.
        const quiet = b.op === "message_upload" || b.op === "message_react" || b.op === "message_mark";
        if (!quiet) memoClear();
        ctx.fresh = true;
        if (WRITE_NEEDS_SCHEMA.has(b.op)) {
          const { schemaReady } = await loadSettings();
          if (!schemaReady) return send(503, { error: "Coach Studio's database update has not been applied yet." });
        }
        const out = await fn(ctx, b);
        if (!quiet) memoClear();
        return timed(out[0], out[1], tAuth);
      }
      return send(405, { error: "Method not allowed." });
    } catch (err) {
      if (err && err.busy) return send(BUSY[0], { error: BUSY[1] });
      return send(500, { error: "Coach Studio could not complete the request." });
    }
  };
}

function suggestReason(contextual) {
  const keys = contextual.map(c => c.rule_key);
  if (keys.includes("pain_reported")) return "discomfort";
  if (keys.includes("fatigue")) return "fatigue";
  if (keys.includes("onboarding_incomplete")) return "new_athlete";
  if (keys.includes("post_race")) return "post_race_recovery";
  if (keys.includes("race_upcoming")) return "race_preparation";
  if (keys.includes("milestone")) return "personal_record";
  if (keys.includes("skipped_sessions") || keys.includes("missing_reports")) return "training_inconsistency";
  if (keys.includes("declining_participation") || keys.includes("gone_quiet")) return "motivation";
  if (keys.includes("renewal_upcoming")) return "renewal";
  return "routine";
}
