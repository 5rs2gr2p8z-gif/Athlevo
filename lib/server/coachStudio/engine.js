/*
 * Athlevo Coach Studio — attention and priority-action engine (pure, deterministic, no I/O).
 *
 * evaluateAthlete(ctx, { now, settings }) turns one athlete's already-loaded data into:
 *   · attention   { level: red | amber | green | gray, label, reasons[] }  — every reason is a
 *                 plain sentence a coach can check against the data it came from;
 *   · candidates  the priority actions this data supports, each with a deterministic dedupe key
 *                 (the database enforces uniqueness on it, so an event can never alert twice);
 *   · facts       last report, last interaction, adherence, next race… for the directory;
 *   · onboarding  the first-seven-days milestones, with how each was determined.
 *
 * Rules of the road:
 *   · Coaching language only. Pain and illness are surfaced for a human to assess; nothing here
 *     diagnoses, labels an athlete injured or healthy, or suggests treatment.
 *   · Missing data is never read as poor performance. Report checks only consider sessions that
 *     were actually planned and published (rest days are not sessions), and an athlete with no
 *     data at all is "insufficient data" (gray), not "on track".
 *   · Green means "no outstanding concerns detected", never "satisfied".
 */

import {
  defaultSettings, checkinCadenceDays, ONBOARDING_MILESTONES, TIERS
} from "./config.js";
import { isRunRow } from "../sportClassification.js";
import { reportedRuns, reviewTrainingWeek } from "../trainingReview.js";

const DAY = 86400000;
const ASSESSMENT_WINDOW_DAYS = 14; // "new" for the first assessment; later ones are the coach's choice
export const STUDIO_TIMEZONE = "Asia/Manila";

// ─── date helpers (calendar dates are compared as YYYY-MM-DD in Manila time) ───
export function dateKeyIn(value, timeZone = STUDIO_TIMEZONE) {
  const t = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(t)) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(new Date(t));
  const get = type => parts.find(p => p.type === type).value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}
export function plainDate(value) {
  const key = String(value || "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(key) ? key : null;
}
function dayNumber(key) {
  const t = Date.parse(key + "T00:00:00Z");
  return Number.isFinite(t) ? Math.round(t / DAY) : null;
}
export function daysBetween(fromKey, toKey) {
  const a = dayNumber(fromKey), b = dayNumber(toKey);
  return a == null || b == null ? null : b - a;
}
export function addDays(key, n) {
  const d = dayNumber(key);
  return d == null ? null : new Date((d + n) * DAY).toISOString().slice(0, 10);
}
function isoWeekKey(key) {
  const d = new Date(key + "T00:00:00Z");
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  d.setUTCDate(d.getUTCDate() - day + 3);
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((d - firstThursday) / DAY - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}
function ts(value) {
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : null;
}
function num(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function plural(n, one, many) { return `${n} ${n === 1 ? one : (many || one + "s")}`; }
function dayLabel(key) {
  const d = new Date(key + "T12:00:00Z");
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
}

const EASY_TYPES = /easy|recovery|aerobic|base|shakeout|rest/i;
const REST_TYPES = /^rest$|rest day/i;

/** Sessions the athlete can actually see and is expected to do. Drafts and rest days are excluded. */
export function expectedSessions(sessions) {
  return (Array.isArray(sessions) ? sessions : []).filter(s => {
    if (!s || !plainDate(s.session_date)) return false;
    if (s.coach_draft === true) return false;
    if (REST_TYPES.test(String(s.session_type || "")) || REST_TYPES.test(String(s.title || ""))) return false;
    if (String(s.status || "").toLowerCase() === "cancelled") return false;
    return true;
  });
}

function executionMap(executions) {
  const map = new Map();
  for (const e of Array.isArray(executions) ? executions : []) {
    if (e && e.training_session_id != null) map.set(String(e.training_session_id), e);
  }
  return map;
}

function reportReviewed(execution, reviews) {
  const key = "workout:" + String(execution.training_session_id);
  const changed = ts(execution.updated_at) || ts(execution.completed_at) || 0;
  return (Array.isArray(reviews) ? reviews : []).some(r =>
    r && r.alert_key === key && (ts(r.reviewed_at) || 0) >= changed);
}

/** Current enrollment state relative to today. */
export function enrollmentState(enrollment, today, settings) {
  const s = settings || defaultSettings();
  if (!enrollment) return { state: "none", daysToExpiry: null };
  const end = plainDate(enrollment.period_end);
  const left = end ? daysBetween(today, end) : null;
  if (enrollment.status === "paused" || enrollment.renewal_status === "paused") return { state: "paused", daysToExpiry: left };
  if (enrollment.status === "ended") return { state: "ended", daysToExpiry: left };
  if (left == null) return { state: "unknown", daysToExpiry: null };
  const start = plainDate(enrollment.period_start);
  if (start && start > today) return { state: "upcoming", daysToExpiry: left }; // paid, coaching not started
  if (left >= 0) return { state: "active", daysToExpiry: left };
  if (enrollment.renewal_status === "renewed") return { state: "active", daysToExpiry: left };
  if (-left <= s.recently_expired_days) return { state: "recently_expired", daysToExpiry: left };
  return { state: "expired", daysToExpiry: left };
}

/** Which renewal pipeline column an enrollment is in today (null when outside the pipeline). */
export function renewalBucket(daysToExpiry, settings) {
  const s = settings || defaultSettings();
  if (daysToExpiry == null) return null;
  if (daysToExpiry < 0) return -daysToExpiry <= s.recently_expired_days ? "expired" : null;
  if (daysToExpiry === 0) return "today";
  if (daysToExpiry <= 3) return "3";
  if (daysToExpiry <= 7) return "7";
  if (daysToExpiry <= s.renewal_window_days) return "14";
  return null;
}

const RENEWAL_STEP = {
  "14": { priority: "low", text: "Review progress and satisfaction before the renewal conversation." },
  "7": { priority: "medium", text: "Discuss the next training block with the athlete." },
  "3": { priority: "high", text: "Send renewal options personally." },
  today: { priority: "high", text: "Send a courteous reminder that the subscription ends today." },
  expired: { priority: "high", text: "Understand their decision, if appropriate, and record the outcome." }
};
const AUTO_RENEWAL_MISSED = { priority: "high", text: "Check the payment in Trials & Billing before contacting the athlete." };
const RENEWAL_OPEN = new Set(["upcoming", "progress_review_completed", "renewal_discussed", "awaiting_payment"]);

/**
 * Onboarding milestones: derived from existing data where it is reliable, otherwise taken from
 * the coach's confirmation in coach_studio_onboarding. Each milestone says how it was determined.
 */
export function onboardingStatus(ctx, today, settings) {
  const s = settings || defaultSettings();
  const athlete = ctx.athlete || {};
  const manual = new Map((ctx.onboarding || []).map(r => [r.milestone_key, r]));
  const sessions = expectedSessions(ctx.sessions).filter(x => x.published_at || x.source !== "human_coach");
  const execs = Array.isArray(ctx.executions) ? ctx.executions : [];
  const firstDone = execs
    .filter(e => e && (e.status === "completed" || e.status === "modified"))
    .map(e => e.completed_at || e.updated_at).filter(Boolean).sort()[0] || null;
  const reviewedAny = (ctx.reviews || []).find(r => String(r.alert_key || "").startsWith("workout:"));
  const welcomeCheckin = (ctx.checkins || []).find(c => c.status === "completed" && c.reason === "new_athlete");
  const enrollment = ctx.enrollment || null;
  // Onboarding starts when coaching first started: the earliest enrollment period or the first
  // assignment, whichever came first, never a later renewal period.
  const starts = [
    plainDate(ctx.firstEnrollmentStart),
    plainDate(enrollment && enrollment.period_start),
    ctx.assignment && dateKeyIn(ctx.assignment.assigned_at)
  ].filter(Boolean).sort();
  const start = starts[0] || dateKeyIn(athlete.created_at);
  const auto = {
    account_created: athlete.created_at ? { date: athlete.created_at, source: "Account record" } : null,
    subscription_confirmed: enrollment ? { date: enrollment.period_start, source: enrollment.inferred ? "Payment record" : "Enrollment" } : null,
    profile_completed: athlete.onboarding_complete === true ? { date: null, source: "App onboarding finished" } : null,
    goals_submitted: (athlete.goal || athlete.target_race) ? { date: null, source: "Goal on profile" } : null,
    coach_assigned: ctx.assignment ? { date: ctx.assignment.assigned_at, source: "Coach assignment" } : null,
    plan_delivered: sessions.length ? { date: null, source: "Published workouts" } : null,
    welcome_completed: null,
    first_workout_completed: firstDone ? { date: firstDone, source: "Workout report" } : null,
    feedback_reviewed: reviewedAny ? { date: reviewedAny.reviewed_at, source: "Report reviewed" } : null,
    first_week_checkin: welcomeCheckin ? { date: welcomeCheckin.completed_at, source: "Check-in recorded" } : null
  };
  const milestones = ONBOARDING_MILESTONES.map(m => {
    const man = manual.get(m.key);
    const a = auto[m.key];
    if (man) return { key: m.key, label: m.label, done: true, date: man.completed_at, source: "Confirmed by coach" };
    if (a) return { key: m.key, label: m.label, done: true, date: a.date, source: a.source };
    return { key: m.key, label: m.label, done: false, date: null, source: m.auto ? "Not seen in app data yet" : "Needs coach confirmation" };
  });
  const doneCount = milestones.filter(m => m.done).length;
  const dayNumberSinceStart = start ? daysBetween(start, today) : null;
  return {
    start_date: start,
    day: dayNumberSinceStart == null ? null : dayNumberSinceStart + 1,
    in_window: dayNumberSinceStart != null && dayNumberSinceStart >= 0 && dayNumberSinceStart < s.onboarding_window_days * 2,
    milestones,
    completed: doneCount,
    total: milestones.length,
    complete: doneCount === milestones.length
  };
}

const PROVIDERS = { intervals: "Intervals.icu", strava: "Strava" };
/**
 * Whether activities can be trusted to arrive, from the connection row alone.
 *   reconnect  the service refused the saved permission
 *   failed     the last sync ended in an error
 *   empty      connected and answering, but nothing has arrived while sessions were planned
 * A sync that is only old is not a fault: syncing happens when the athlete opens the app.
 */
export function syncState(account, { today, activityDays, dueLately }) {
  if (!account) return { provider: null, problem: null };
  const name = PROVIDERS[account.provider] || "The activity service", at = dateKeyIn(account.updated_at), out = { provider: name, problem: null, since: at };
  if (account.status === "reconnect_required") return { ...out, problem: "reconnect", text: `${name} needs to be connected again. Until then no new activities arrive.`, next: "Ask the athlete to reconnect it in the app. Do not read missing activities as missed training." };
  if (account.last_sync_status === "failed") return { ...out, problem: "failed", text: `The last sync with ${name} failed${at ? ` on ${dayLabel(at)}` : ""}.`, next: "Ask the athlete to open the app and sync once. If it fails again, tell the founder." };
  const connected = dateKeyIn(account.connected_at), quiet = addDays(today, -14);
  if (dueLately >= 2 && connected && daysBetween(connected, today) >= 3 && at && at >= addDays(today, -7) && ![...activityDays].some(d => d >= quiet && d >= connected)) {
    const last = [...activityDays].sort().pop() || null;
    return { ...out, problem: "empty", text: `${name} is connected and answering, but no activity has arrived ${last ? `since ${dayLabel(last)}` : daysBetween(connected, today) < 35 ? "yet" : "in the last five weeks"}. The watch may not be sending to it.`, next: "Ask whether the watch shows up in their activity service before treating these days as missed." };
  }
  return out;
}

export const REVIEW_WINDOW_DAYS = 14;
/** One progress review for each period that ends, and for short periods no more than one every three weeks. */
export function reviewState({ enrollment, daysToExpiry, active, startedOn, reviews, today }) {
  if (!Array.isArray(reviews) || !enrollment) return { state: "none" }; // no table yet, or no period
  const end = plainDate(enrollment.period_end);
  const draft = reviews.find(r => r.status === "draft") || null;
  const shared = reviews.filter(r => r.status === "shared").sort((a, b) => String(b.shared_at).localeCompare(String(a.shared_at)))[0] || null;
  const sharedOn = shared ? dateKeyIn(shared.shared_at) : null;
  const done = Boolean(sharedOn && end && sharedOn >= addDays(end, -21));
  const wanted = Boolean(active && !done && daysToExpiry != null && daysToExpiry >= 0 && daysToExpiry <= REVIEW_WINDOW_DAYS && startedOn && daysBetween(startedOn, today) >= 14);
  return { state: draft ? "draft" : done ? "shared" : wanted ? "due" : "none", wanted, review_id: (draft || shared || {}).id || null, shared_on: sharedOn, seen: Boolean(shared && shared.seen_at) };
}

/** A free trial: a manual one, or the unpaid first period of a Whop subscription. */
export function isTrialEnrollment(e) {
  return Boolean(e && (e.is_trial || (e.source === "whop" && /:trial$/.test(String(e.source_ref || "")))));
}

/** Whether somebody really coaches this athlete. An automatic assignment alone does not say so. */
export function isCoached(ctx) {
  return Boolean(ctx.enrollment || ctx.firstEnrollmentStart
    || (ctx.sessions || []).some(x => x && /^(human_)?coach$/i.test(String(x.source || "")))
    || (ctx.messages || []).some(m => m.sender_role === "coach") || (ctx.checkins || []).length);
}

/**
 * The main evaluation. `ctx`:
 *   athlete { id, full_name, created_at, onboarding_complete, goal, target_race, race_date }
 *   assignment { coach_id, coach_name, assigned_at } | null
 *   enrollment (resolved: stored or inferred) | null
 *   sessions, executions, readiness, activities, messages (asc), reviews, checkins, onboarding,
 *   raceResults
 */
export function evaluateAthlete(ctx, opts = {}) {
  const s = { ...defaultSettings(), ...(opts.settings || {}) };
  const nowMs = opts.now ? Date.parse(opts.now) : Date.now();
  const today = dateKeyIn(nowMs);
  const athlete = ctx.athlete || {};
  const aid = String(athlete.id || "");
  const reasons = [];
  const candidates = [];
  const reason = (key, level, text, date) => reasons.push({ key, level, text, date: date || null });
  const candidate = c => candidates.push({ athlete_id: aid, auto_clear: true, evidence: {}, ...c });

  const enrollment = ctx.enrollment || null;
  const tier = enrollment ? enrollment.tier : null;
  const enr = enrollmentState(enrollment, today, s);
  const paused = enr.state === "paused";
  const inactive = enr.state === "ended" || enr.state === "expired";
  // Every app user has a coach assigned, also those on the free app. What coaching promises (reviews,
  // check-ins, onboarding, a plan) is only expected for someone who is coached: a recorded or paid period,
  // workouts a coach wrote, a coach's message or a check-in. Pain and messages count for everyone.
  const coached = isCoached(ctx);
  const trainingRulesApply = coached && !paused && !inactive;

  // A planned break, illness or a break phase: those days ask nothing of the athlete, so their
  // sessions are never counted as skipped, missing or declining.
  const breaks = (ctx.breaks || []).map(r => ({ from: plainDate(r.starts_on), to: plainDate(r.ends_on), kind: r.kind })).filter(r => r.from && r.to);
  const onBreak = d => breaks.some(r => d >= r.from && d <= r.to);
  const sessions = expectedSessions(ctx.sessions).filter(x => !onBreak(plainDate(x.session_date)));
  const execMap = executionMap(ctx.executions);
  const executions = Array.isArray(ctx.executions) ? ctx.executions : [];
  const readiness = (Array.isArray(ctx.readiness) ? ctx.readiness : [])
    .filter(r => plainDate(r.readiness_date))
    .sort((a, b) => String(b.readiness_date).localeCompare(String(a.readiness_date)));
  const activityDays = new Set((ctx.activities || []).map(a => dateKeyIn(a.start_date)).filter(Boolean));
  const sessionById = new Map(sessions.map(x => [String(x.id), x]));

  // ── Safety first: pain (always surfaced, whatever the subscription state) ──
  for (const r of readiness) {
    const age = daysBetween(r.readiness_date, today);
    if (age == null || age < 0 || age > s.pain_lookback_days || r.pain_present !== true) continue;
    const sev = num(r.pain_severity);
    const urgent = sev == null || sev >= s.pain_urgent_severity;
    const where = r.pain_location ? ` (${String(r.pain_location).slice(0, 60)})` : "";
    const text = `Pain reported in the ${dayLabel(r.readiness_date)} check-in${where}${sev != null ? `, severity ${sev}/10` : ""}.`;
    reason("pain_reported", urgent ? "red" : "amber", text, r.readiness_date);
    candidate({
      rule_key: "pain_reported", dedupe_key: `pain:readiness:${aid}:${r.readiness_date}`,
      priority: urgent ? "urgent" : "high", attention_level: urgent ? "red" : "amber",
      reason: text,
      recommended_action: "Contact the athlete personally to understand the discomfort and decide on training adjustments. Refer to a qualified professional if it sounds serious.",
      event_date: r.readiness_date, auto_clear: false,
      evidence: { source: "daily_readiness", date: r.readiness_date, severity: sev }
    });
  }
  for (const e of executions) {
    const session = sessionById.get(String(e.training_session_id)) || {};
    const date = plainDate(session.session_date) || dateKeyIn(e.completed_at || e.updated_at);
    const age = date ? daysBetween(date, today) : null;
    const painSkip = e.status === "skipped" && e.skip_reason === "pain";
    if (age == null || age < 0 || age > s.pain_lookback_days || !(e.pain_present === true || painSkip)) continue;
    const sev = num(e.pain_severity);
    const urgent = sev == null || sev >= s.pain_urgent_severity || painSkip;
    const where = e.pain_location ? ` (${String(e.pain_location).slice(0, 60)})` : "";
    const what = session.title ? `"${String(session.title).slice(0, 60)}"` : "a workout";
    const text = painSkip
      ? `Skipped ${what} on ${dayLabel(date)} because of pain${where}.`
      : `Pain reported after ${what} on ${dayLabel(date)}${where}${sev != null ? `, severity ${sev}/10` : ""}.`;
    reason("pain_reported", urgent ? "red" : "amber", text, date);
    candidate({
      rule_key: "pain_reported", dedupe_key: `pain:report:${aid}:${e.training_session_id}`,
      priority: urgent ? "urgent" : "high", attention_level: urgent ? "red" : "amber",
      reason: text,
      recommended_action: "Review the report and contact the athlete before their next session. Do not progress training until you have spoken. Refer to a qualified professional if it sounds serious.",
      event_date: date, auto_clear: false,
      evidence: { source: "workout_report", training_session_id: e.training_session_id, severity: sev }
    });
  }

  // ── Serious concerns recorded by a coach ──
  for (const c of ctx.checkins || []) {
    if (c.concern_level !== "serious" || c.concern_resolved_at) continue;
    const date = dateKeyIn(c.completed_at || c.created_at);
    const text = `Unresolved serious concern recorded on ${date ? dayLabel(date) : "a check-in"}${c.athlete_concern ? `: ${String(c.athlete_concern).slice(0, 140)}` : "."}`;
    reason("serious_concern", "red", text, date);
    candidate({
      rule_key: "serious_concern", dedupe_key: `concern:${c.id}`, priority: "urgent", attention_level: "red",
      reason: text, recommended_action: "Follow up personally and record how the concern was resolved. Escalate to the founder if needed.",
      event_date: date, evidence: { source: "check_in", checkin_id: c.id }
    });
  }

  // ── Unanswered athlete message ──
  const msgs = (ctx.messages || []).slice().sort((a, b) => (ts(a.created_at) || 0) - (ts(b.created_at) || 0));
  const lastMsg = msgs[msgs.length - 1] || null;
  const lastCoachMsg = msgs.filter(m => m.sender_role === "coach").pop() || null;
  let unansweredSince = null;
  if (lastMsg && lastMsg.sender_role === "athlete") {
    const firstUnanswered = msgs.filter(m => m.sender_role === "athlete" &&
      (!lastCoachMsg || ts(m.created_at) > ts(lastCoachMsg.created_at)))[0];
    unansweredSince = firstUnanswered ? firstUnanswered.created_at : lastMsg.created_at;
    const hours = (nowMs - ts(unansweredSince)) / 3600000;
    if (hours >= s.unanswered_message_hours) {
      const text = `Athlete message unanswered for ${hours >= 48 ? plural(Math.floor(hours / 24), "day") : plural(Math.floor(hours), "hour")}.`;
      reason("unanswered_message", "amber", text, dateKeyIn(unansweredSince));
      candidate({
        rule_key: "unanswered_message", dedupe_key: `message:${lastMsg.id}`, priority: "high", attention_level: "amber",
        reason: text, recommended_action: "Reply to the athlete in Messages.",
        event_date: dateKeyIn(unansweredSince), evidence: { source: "coach_messages", message_id: lastMsg.id }
      });
    }
  }

  // ── Training adherence, reports and fatigue (only while coaching is active) ──
  const windowStart = addDays(today, -s.missed_sessions_window_days);
  const recent = sessions.filter(x => {
    const d = plainDate(x.session_date);
    return d >= windowStart && d < today;
  });
  const skipped = recent.filter(x => (execMap.get(String(x.id)) || {}).status === "skipped");
  const completed = recent.filter(x => ["completed", "modified"].includes((execMap.get(String(x.id)) || {}).status));
  const reportDue = sessions.filter(x => {
    const d = plainDate(x.session_date);
    const age = daysBetween(d, today);
    return age >= s.missing_reports_grace_days && age <= s.missed_sessions_window_days + s.missing_reports_grace_days;
  });
  const unreported = reportDue.filter(x => !execMap.has(String(x.id)));
  const reportDates = executions.map(e => e.completed_at || e.updated_at).filter(Boolean).sort();
  const lastReportAt = reportDates[reportDates.length - 1] || null;

  if (trainingRulesApply) {
    if (skipped.length >= s.missed_sessions_threshold) {
      const latest = skipped.map(x => x.session_date).sort().pop();
      const text = `${plural(skipped.length, "planned session")} skipped in the last ${s.missed_sessions_window_days} days.`;
      reason("skipped_sessions", "amber", text, latest);
      const why = [...new Set(skipped.map(x => (execMap.get(String(x.id)) || {}).skip_reason).filter(Boolean))];
      candidate({
        rule_key: "skipped_sessions", dedupe_key: `skipped:${aid}:${isoWeekKey(latest)}`, priority: "medium", attention_level: "amber",
        reason: text + (why.length ? ` Reasons given: ${why.join(", ")}.` : ""),
        recommended_action: "Check in about what is getting in the way and whether the plan needs adjusting.",
        event_date: latest, auto_clear: false, evidence: { sessions: skipped.map(x => x.id), reasons: why }
      });
    }
    if (unreported.length >= s.missing_reports_threshold) {
      const oldest = unreported.map(x => x.session_date).sort()[0];
      const trainedAnyway = unreported.filter(x => activityDays.has(plainDate(x.session_date))).length;
      const text = `No report for ${plural(unreported.length, "planned session")} since ${dayLabel(oldest)}` +
        (trainedAnyway ? ` (a synced activity exists on ${plural(trainedAnyway, "of those days", "of those days")}).` : ".");
      reason("missing_reports", "amber", text, oldest);
      candidate({
        rule_key: "missing_reports",
        dedupe_key: `reports_missing:${aid}:${lastReportAt ? String(lastReportAt).slice(0, 19) : "none"}`,
        priority: "medium", attention_level: "amber", reason: text,
        recommended_action: "Send a personal check-in: ask how training is going rather than asking for reports.",
        event_date: oldest, evidence: { sessions: unreported.map(x => x.id) }
      });
    }

    // Fatigue / concerning feedback
    const fatigueSignals = [];
    for (const e of executions) {
      const session = sessionById.get(String(e.training_session_id)) || {};
      const date = plainDate(session.session_date) || dateKeyIn(e.completed_at || e.updated_at);
      const age = date ? daysBetween(date, today) : null;
      if (age == null || age < 0 || age > s.missed_sessions_window_days) continue;
      const rpe = num(e.actual_rpe);
      const easy = EASY_TYPES.test(String(session.session_type || session.title || ""));
      if (easy && rpe != null && rpe >= s.fatigue_rpe_threshold) fatigueSignals.push({ date, text: `RPE ${rpe} on an easy session (${dayLabel(date)})` });
      if (e.status === "skipped" && (e.skip_reason === "fatigue" || e.skip_reason === "illness")) {
        fatigueSignals.push({ date, text: `skipped ${dayLabel(date)} because of ${e.skip_reason}` });
      }
    }
    for (const r of readiness) {
      const age = daysBetween(r.readiness_date, today);
      if (age == null || age < 0 || age > s.pain_lookback_days) continue;
      const energy = num(r.energy);
      if (energy != null && energy <= s.fatigue_energy_threshold) fatigueSignals.push({ date: r.readiness_date, text: `energy ${energy}/10 in the ${dayLabel(r.readiness_date)} check-in` });
    }
    if (fatigueSignals.length) {
      fatigueSignals.sort((a, b) => a.date.localeCompare(b.date));
      const latest = fatigueSignals[fatigueSignals.length - 1].date;
      const text = "Fatigue signals: " + fatigueSignals.slice(-3).map(f => f.text).join("; ") + ".";
      reason("fatigue", "amber", text, latest);
      candidate({
        rule_key: "fatigue", dedupe_key: `fatigue:${aid}:${isoWeekKey(latest)}`, priority: "high", attention_level: "amber",
        reason: text, recommended_action: "Ask about sleep, work and life load, and review whether the coming sessions should be adjusted.",
        event_date: latest, auto_clear: false, evidence: { signals: fatigueSignals.slice(-5) }
      });
    }

    // Declining participation: completion rate in the last 14 days vs the 14 before.
    const rate = (from, to) => {
      const set = sessions.filter(x => x.session_date >= from && x.session_date < to);
      if (set.length < 4) return null;
      const done = set.filter(x => ["completed", "modified"].includes((execMap.get(String(x.id)) || {}).status)).length;
      return { pct: Math.round((done / set.length) * 100), n: set.length };
    };
    const nowRate = rate(addDays(today, -14), today);
    const prevRate = rate(addDays(today, -28), addDays(today, -14));
    if (nowRate && prevRate && prevRate.pct - nowRate.pct >= 30) {
      const text = `Completed sessions fell from ${prevRate.pct}% to ${nowRate.pct}% over the last two weeks.`;
      reason("declining_participation", "amber", text, today);
      candidate({
        rule_key: "declining_participation", dedupe_key: `declining:${aid}:${isoWeekKey(today)}`, priority: "medium", attention_level: "amber",
        reason: text, recommended_action: "Have a personal conversation about motivation and schedule before it becomes disengagement.",
        event_date: today, auto_clear: false, evidence: { previous: prevRate, current: nowRate }
      });
    }
  }

  // ── Gone quiet: training was planned, and nothing at all has been heard ──
  // Never on a break, never when nothing was planned (a recovery week, or a plan that is not written
  // yet), and never when opens have not been recorded long enough to know.
  const quietFrom = addDays(today, -s.quiet_days), opens = (ctx.appDays || []).map(plainDate).filter(Boolean).sort();
  if (trainingRulesApply && ctx.appDaysSince && ctx.appDaysSince <= quietFrom && !breaks.some(r => r.to >= quietFrom && r.from <= today)) {
    const dueLately = sessions.filter(x => x.session_date >= quietFrom && x.session_date < today).length;
    const lastSeen = [opens[opens.length - 1], readiness[0] && readiness[0].readiness_date, lastReportAt && dateKeyIn(lastReportAt), [...activityDays].sort().pop(),
      ...msgs.filter(m => m.sender_role === "athlete").map(m => dateKeyIn(m.created_at))].filter(Boolean).sort().pop() || null;
    // Never heard from at all: counted from the day they got their coach, once that is long enough ago.
    const since = lastSeen || (ctx.assignment && ctx.assignment.assigned_at ? dateKeyIn(ctx.assignment.assigned_at) : null);
    if (dueLately && since && since < quietFrom) {
      const text = lastSeen
        ? `Nothing from this athlete for ${plural(daysBetween(lastSeen, today), "day")}: no app visit, report, check-in, message or synced activity.`
        : "Not heard from yet: planned sessions have passed with no app visit, report, check-in, message or synced activity.";
      reason("gone_quiet", "amber", text, since);
      candidate({
        rule_key: "gone_quiet", dedupe_key: `quiet:${aid}:${lastSeen || "never"}`, priority: "high", attention_level: "amber",
        reason: text, recommended_action: "Send a short personal message. Ask how they are, not where the reports are.",
        event_date: since, evidence: { last_seen: lastSeen, planned: dueLately }
      });
    }
  }

  // ── Has not trained lately: sessions were planned, and none was done and no activity arrived ──
  // In touch or not is a different question; when nothing at all is heard, "gone quiet" says it already.
  const didSomething = [...sessions.filter(x => ["completed", "modified"].includes((execMap.get(String(x.id)) || {}).status)).map(x => plainDate(x.session_date)),
    ...executions.filter(e => ["completed", "modified"].includes(e.status)).map(e => dateKeyIn(e.completed_at || e.updated_at)), ...activityDays].filter(Boolean).sort().pop() || null;
  const missedPlan = sessions.filter(x => x.session_date >= quietFrom && x.session_date < today).length;
  const trainingSince = didSomething || [plainDate(ctx.firstEnrollmentStart), enrollment && plainDate(enrollment.period_start), sessions.map(x => plainDate(x.session_date)).sort()[0]].filter(Boolean).sort().pop() || null;
  if (trainingRulesApply && ctx.sessionsLoaded !== false && missedPlan >= 2 && trainingSince && trainingSince < quietFrom
      && !breaks.some(r => r.to >= quietFrom && r.from <= today) && !candidates.some(c => c.rule_key === "gone_quiet")) {
    const text = `${didSomething ? `No training recorded for ${plural(daysBetween(didSomething, today), "day")}` : "No training recorded yet"}, with ${plural(missedPlan, "session")} planned in the last ${s.quiet_days} days.`;
    reason("training_gap", "amber", text, trainingSince);
    candidate({
      rule_key: "training_gap", dedupe_key: `training_gap:${aid}:${didSomething || "never"}`, priority: "high", attention_level: "amber",
      reason: text, recommended_action: "Ask what is getting in the way, and offer a smaller week.", event_date: trainingSince, evidence: { last_trained: didSomething, planned: missedPlan }
    });
  }

  // ── Trains or reports, but has not opened the app: plan changes and coach notes go unread ──
  // Not disengagement, so it never colours the athlete's status.
  const lastOpen = opens[opens.length - 1] || null;
  const heardElsewhere = [lastReportAt && dateKeyIn(lastReportAt), [...activityDays].sort().pop(), ...msgs.filter(m => m.sender_role === "athlete").map(m => dateKeyIn(m.created_at))].filter(Boolean).sort().pop() || null;
  if (trainingRulesApply && ctx.appDaysSince && ctx.appDaysSince <= quietFrom && !breaks.some(r => r.to >= quietFrom && r.from <= today)
      && heardElsewhere && heardElsewhere >= quietFrom && (!lastOpen || lastOpen < quietFrom)) {
    candidate({
      rule_key: "app_away", dedupe_key: `app_away:${aid}:${lastOpen || "never"}`, priority: "low", attention_level: "info",
      reason: `Active on ${dayLabel(heardElsewhere)}, but ${lastOpen ? `has not opened the app for ${plural(daysBetween(lastOpen, today), "day")}` : "has not opened the app since visits are recorded"}.`,
      recommended_action: "Training is still happening. Ask whether something in the app gets in the way.",
      event_date: lastOpen || quietFrom, evidence: { last_open: lastOpen, last_heard: heardElsewhere }
    });
  }

  // ── Activity data: is something wrong with the connection, rather than with the athlete? ──
  const sync = syncState(ctx.provider, { today, activityDays, dueLately: sessions.filter(x => x.session_date >= addDays(today, -7) && x.session_date < today).length });
  if (sync.problem && trainingRulesApply && !onBreak(today)) {
    candidate({
      rule_key: "sync_problem", dedupe_key: `sync:${aid}:${sync.problem}`, priority: "medium", attention_level: "info",
      reason: sync.text, recommended_action: sync.next, event_date: sync.since || today, evidence: { provider: sync.provider, problem: sync.problem }
    });
  }

  // ── New to coaching and still without a first program: from the first day, because they are waiting ──
  const everPlanned = sessions.length > 0 || (ctx.executions || []).length > 0;
  const beganOn = [plainDate(ctx.firstEnrollmentStart), enrollment && plainDate(enrollment.period_start)].filter(Boolean).sort()[0] || null;
  const awaitingFirst = Boolean((enr.state === "active" || enr.state === "upcoming") && ctx.sessionsLoaded !== false && beganOn && daysBetween(beganOn, today) <= 30 && !everPlanned && !onBreak(today));
  if (awaitingFirst) {
    const waited = Math.max(0, daysBetween(beganOn, today)), draft = (ctx.sessions || []).some(x => x.coach_draft === true && plainDate(x.session_date) >= today);
    const text = `${beganOn > today ? `Coaching starts ${dayLabel(beganOn)}` : waited ? `Started coaching ${plural(waited, "day")} ago` : "Started coaching today"} and has no training program yet.${draft ? " A draft is waiting to be published." : ""}`;
    // A task for the coach, so it leaves the athlete's status colour alone.
    candidate({
      rule_key: "first_plan_due", dedupe_key: `first_plan:${aid}:${beganOn}`, priority: "high", attention_level: "amber",
      reason: text, recommended_action: draft ? "Check the draft and publish it." : "Write their first week, and tell them when it will be ready.", event_date: beganOn, evidence: { started: beganOn, draft }
    });
  }

  // ── New athlete: the first assessment, from the day onboarding is finished ──
  // `assessments` is null when it could not be read: then nothing is claimed about it.
  const newHere = Boolean((enr.state === "active" || enr.state === "upcoming") && beganOn && daysBetween(beganOn, today) <= ASSESSMENT_WINDOW_DAYS);
  if (newHere && athlete.onboarding_complete === true && Array.isArray(ctx.assessments) && !ctx.assessments.some(a => a.status === "published")) {
    const draft = ctx.assessments.find(a => a.status === "draft"), soon = awaitingFirst ? "high" : "medium";
    if (draft) candidate({
      rule_key: "assessment_review", dedupe_key: `assessment_review:${aid}:${draft.id}`, priority: soon, attention_level: "info",
      reason: "A first assessment is drafted from their sign-up answers and runs.", recommended_action: "Check what is missing, correct it, and write your own words before you share it.", event_date: today, evidence: { assessment: draft.id }
    });
    else candidate({
      rule_key: "assessment_due", dedupe_key: `assessment_due:${aid}`, priority: soon, attention_level: "info",
      reason: "They finished onboarding and have no assessment yet.", recommended_action: "Open Assessment and prepare the draft.", event_date: beganOn, evidence: { started: beganOn }
    });
  }

  // ── Workouts written as drafts: the athlete sees none of them until the coach publishes ──
  const drafts = (ctx.sessions || []).filter(x => x.coach_draft === true && plainDate(x.session_date) >= today && daysBetween(today, x.session_date) <= 14);
  if (drafts.length && !inactive) {
    const first = drafts.map(x => plainDate(x.session_date)).sort()[0], near = daysBetween(today, first) <= 2;
    candidate({
      rule_key: "drafts_waiting", dedupe_key: `drafts:${aid}:${first}`, priority: near ? "high" : "medium", attention_level: "info",
      reason: `${plural(drafts.length, "draft workout")} waiting for your approval, the first on ${dayLabel(first)}.`, recommended_action: "Check them and publish, or delete what you do not want.", event_date: first, evidence: { count: drafts.length }
    });
  }

  // ── The coming week no longer fits the last one ──
  // The same rules as "Review the week". Only when a planned workout would change; what it says is a suggestion.
  if (trainingRulesApply && ctx.sessionsLoaded !== false && !onBreak(today)) {
    const week = reviewTrainingWeek({ today, sessions: (ctx.sessions || []).filter(x => !onBreak(plainDate(x.session_date))), executions, activities: [...(ctx.activities || []).filter(isRunRow), ...reportedRuns({ sessions: ctx.sessions, executions, activities: (ctx.activities || []).filter(isRunRow) })], readiness, level: "base", raceDate: plainDate(athlete.race_date) });
    const ease = week.changes.filter(c => c.action !== "longer");
    if (ease.length) candidate({
      rule_key: "plan_adjustment", dedupe_key: `adjust:${aid}:${isoWeekKey(today)}:${week.verdict}`, priority: week.verdict === "pain" ? "high" : "medium", attention_level: "amber",
      reason: week.headline, recommended_action: `${plural(ease.length, "planned workout")} in the next 7 days may need to change. Open Training and review the week.`, event_date: today, evidence: { verdict: week.verdict, sessions: ease.map(c => c.session_id) }
    });
  }

  const lastPlanned = sessions.map(x => plainDate(x.session_date)).filter(Boolean).sort().pop() || null;

  // ── Paid for coaching, with nothing published from today on ──
  // Not in the first two days (the plan is being written), not on a break, not when the period is
  // about to end anyway, and not when the plan could not be read.
  const settled = [enrollment && plainDate(enrollment.period_start), ctx.assignment && ctx.assignment.assigned_at && dateKeyIn(ctx.assignment.assigned_at)].filter(Boolean).sort().pop();
  if (!awaitingFirst && enr.state === "active" && enr.daysToExpiry > 1 && ctx.sessionsLoaded !== false && settled && daysBetween(settled, today) >= 2 && !onBreak(today)
      && !sessions.some(x => plainDate(x.session_date) >= today)) {
    const last = sessions.map(x => plainDate(x.session_date)).filter(Boolean).sort().pop() || null;
    const draft = (ctx.sessions || []).some(x => x.coach_draft === true && plainDate(x.session_date) >= today);
    const text = (last ? `No training after ${dayLabel(last)}` : "No training in the app yet") + (draft ? ". A draft is waiting to be published." : ", and coaching is active.");
    // A task for the coach, not a sign about the athlete: their status colour stays as it is.
    candidate({
      rule_key: "no_upcoming_training", dedupe_key: `noplan:${aid}:${last || "none"}`, priority: "high", attention_level: "amber",
      reason: text, recommended_action: draft ? "Check the draft and publish it." : "Write the next week, or set a break if the athlete is resting.",
      event_date: today, evidence: { last_session: last, draft }
    });
  }

  // ── Unreviewed training reports ──
  const unreviewed = executions.filter(e => {
    const changed = ts(e.updated_at) || ts(e.completed_at);
    if (!changed || nowMs - changed > 14 * DAY) return false;
    return !reportReviewed(e, ctx.reviews);
  });
  const overdueUnreviewed = unreviewed.filter(e => nowMs - (ts(e.updated_at) || ts(e.completed_at)) >= s.unreviewed_report_hours * 3600000);
  if (overdueUnreviewed.length && coached) {
    const oldest = overdueUnreviewed.slice().sort((a, b) => (ts(a.updated_at) || 0) - (ts(b.updated_at) || 0))[0];
    const text = `${plural(overdueUnreviewed.length, "training report")} waiting for review for more than ${s.unreviewed_report_hours} hours.`;
    reason("unreviewed_reports", "amber", text, dateKeyIn(oldest.updated_at || oldest.completed_at));
    candidate({
      rule_key: "unreviewed_reports", dedupe_key: `unreviewed:${aid}:${oldest.training_session_id}`, priority: "medium", attention_level: "amber",
      reason: text, recommended_action: "Open Training Reports, review the feedback and reply where useful.",
      event_date: dateKeyIn(oldest.updated_at || oldest.completed_at),
      evidence: { sessions: overdueUnreviewed.map(e => e.training_session_id) }
    });
  }

  // ── Onboarding ──
  const onboarding = onboardingStatus(ctx, today, s);
  if (onboarding.in_window && !onboarding.complete && !inactive && coached) {
    const missing = onboarding.milestones.filter(m => !m.done);
    const text = `Day ${onboarding.day} of onboarding: ${plural(missing.length, "step")} outstanding (${missing.slice(0, 3).map(m => m.label.toLowerCase()).join(", ")}${missing.length > 3 ? "…" : ""}).`;
    const behind = onboarding.day >= 3;
    if (behind) reason("onboarding_incomplete", "amber", text, onboarding.start_date);
    candidate({
      rule_key: "onboarding_incomplete", dedupe_key: `onboarding:${aid}:${onboarding.start_date}`,
      priority: behind ? "medium" : "low", attention_level: behind ? "amber" : "info",
      reason: text, recommended_action: missing.some(m => m.key === "welcome_completed")
        ? "Send the athlete a personal welcome and explain how their coaching works."
        : "Complete the outstanding onboarding steps in Onboarding.",
      event_date: onboarding.start_date, evidence: { missing: missing.map(m => m.key) }
    });
  } else if (coached && !athlete.onboarding_complete && athlete.created_at && daysBetween(dateKeyIn(athlete.created_at), today) >= 3 && !inactive) {
    reason("onboarding_incomplete", "amber", "The athlete has not finished app onboarding.", dateKeyIn(athlete.created_at));
  }

  // ── Renewals ──
  let renewal = null;
  const onTrial = isTrialEnrollment(enrollment);
  if (onTrial && enr.state === "active" && enr.daysToExpiry >= 0 && enr.daysToExpiry <= s.trial_ending_days) {
    const stops = !RENEWAL_OPEN.has(enrollment.renewal_status), left = enr.daysToExpiry;
    const text = `Trial ends ${left === 0 ? "today" : `in ${plural(left, "day")}`} (${dayLabel(enrollment.period_end)}).${stops ? " They chose not to continue." : enrollment.source === "whop" ? " Paid coaching then starts on its own." : ""}`;
    reason("trial_ending", "amber", text, enrollment.period_end);
    candidate({
      rule_key: "trial_ending", dedupe_key: `trial_ending:${enrollment.id}`, priority: left <= 1 ? "high" : "medium", attention_level: "amber", reason: text,
      recommended_action: stops ? "Ask what was missing for them, and thank them for trying it." : "Ask how the trial has felt and answer open questions before it ends.", event_date: enrollment.period_end, evidence: { enrollment_id: enrollment.id }
    });
  }
  if (enrollment) {
    // Whop charges these athletes automatically, so there is no renewal for the coach to sell: they
    // stay out of the renewal timeline unless they cancelled, or the period ended with no payment.
    const timeline = renewalBucket(enr.daysToExpiry, s);
    const autoRenews = enrollment.source === "whop" && RENEWAL_OPEN.has(enrollment.renewal_status);
    const bucket = autoRenews && timeline !== "expired" ? null : timeline;
    renewal = { bucket, days_to_expiry: enr.daysToExpiry, status: enrollment.renewal_status, period_end: enrollment.period_end, auto_renews: autoRenews };
    if (bucket && !(onTrial && enr.daysToExpiry >= 0) && RENEWAL_OPEN.has(enrollment.renewal_status) && enr.state !== "paused" && enrollment.status !== "ended") {
      const step = autoRenews ? AUTO_RENEWAL_MISSED : RENEWAL_STEP[bucket];
      const text = autoRenews
        ? `The automatic payment due ${dayLabel(enrollment.period_end)} has not been recorded.`
        : bucket === "expired"
        ? `Subscription ended ${plural(-enr.daysToExpiry, "day")} ago (${dayLabel(enrollment.period_end)}) with no renewal recorded.`
        : bucket === "today" ? "Subscription ends today."
        : `Subscription ends in ${plural(enr.daysToExpiry, "day")} (${dayLabel(enrollment.period_end)}).`;
      reason("renewal_" + (bucket === "expired" ? "expired" : "upcoming"), "amber", text, enrollment.period_end);
      candidate({
        rule_key: bucket === "expired" ? "renewal_expired" : "renewal_upcoming",
        dedupe_key: `renewal:${enrollment.id}:${bucket}`, priority: step.priority, attention_level: "amber",
        reason: text, recommended_action: step.text, event_date: enrollment.period_end,
        evidence: { enrollment_id: enrollment.id, inferred: Boolean(enrollment.inferred), bucket }
      });
    }
  }

  // ── Progress review before the period ends (js: Renewals). Also for athletes who renew automatically. ──
  const review = reviewState({ enrollment, daysToExpiry: enr.daysToExpiry, active: trainingRulesApply, startedOn: [plainDate(ctx.firstEnrollmentStart), enrollment && plainDate(enrollment.period_start)].filter(Boolean).sort()[0] || null, reviews: ctx.progressReviews, today });
  if (review.state === "due" || (review.state === "draft" && review.wanted)) {
    candidate({
      rule_key: "progress_review_due", dedupe_key: `progress_review:${aid}:${plainDate(enrollment.period_end)}`, priority: enr.daysToExpiry <= 7 ? "high" : "medium", attention_level: "info",
      reason: `Coaching period ends ${enr.daysToExpiry === 0 ? "today" : `in ${plural(enr.daysToExpiry, "day")}`} (${dayLabel(enrollment.period_end)}), and ${review.state === "draft" ? "the progress review is still a draft" : "no progress review has been shared"}.`,
      recommended_action: "Write the progress review: what they did, what you saw, and what comes next.", event_date: enrollment.period_end
    });
  }

  // ── They train and report, and nobody has said a personal word about it ──
  // A message or a completed check-in counts. A quick acknowledgment or "reviewed" does not.
  const spokeOn = [lastCoachMsg && dateKeyIn(lastCoachMsg.created_at), ...(ctx.checkins || []).filter(c => c.status === "completed").map(c => dateKeyIn(c.completed_at))].filter(Boolean).sort().pop() || null;
  const feedbackFrom = addDays(today, -s.feedback_days), startedOn = [plainDate(ctx.firstEnrollmentStart), enrollment && plainDate(enrollment.period_start)].filter(Boolean).sort()[0] || null;
  const reported = executions.filter(e => dateKeyIn(e.completed_at || e.updated_at) >= feedbackFrom).length;
  if (trainingRulesApply && reported && startedOn && startedOn <= feedbackFrom && (!spokeOn || spokeOn < feedbackFrom)) {
    const text = `${spokeOn ? `No personal feedback for ${plural(daysBetween(spokeOn, today), "day")}` : "No personal feedback recorded in the last two months"}, and ${plural(reported, "workout report")} since ${dayLabel(feedbackFrom)}.`;
    reason("feedback_gap", "amber", text, spokeOn);
    candidate({
      rule_key: "feedback_gap", dedupe_key: `feedback:${aid}:${spokeOn || "none"}`, priority: "medium", attention_level: "amber", reason: text,
      recommended_action: "Read their latest reports and tell them one specific thing you noticed.", event_date: spokeOn || feedbackFrom, evidence: { last_feedback: spokeOn, reports: reported }
    });
  }

  // ── Personal check-ins and follow-ups ──
  const checkins = ctx.checkins || [];
  const completedCheckins = checkins.filter(c => c.status === "completed").sort((a, b) => (ts(b.completed_at) || 0) - (ts(a.completed_at) || 0));
  const lastCheckin = completedCheckins[0] || null;
  const cadence = checkinCadenceDays(s, tier);
  const relationshipStart = [plainDate(ctx.firstEnrollmentStart), enrollment && plainDate(enrollment.period_start),
    ctx.assignment && dateKeyIn(ctx.assignment.assigned_at)].filter(Boolean).sort()[0] || null;
  let checkinDueOn = null;
  if (trainingRulesApply && (enrollment || ctx.assignment)) {
    const base = lastCheckin ? dateKeyIn(lastCheckin.completed_at) : relationshipStart;
    if (base) {
      checkinDueOn = addDays(base, cadence);
      const overdueBy = daysBetween(checkinDueOn, today);
      if (overdueBy != null && overdueBy > 0) {
        const text = lastCheckin
          ? `Last personal check-in was ${plural(daysBetween(base, today), "day")} ago (${TIERS[tier] ? TIERS[tier].label : "this"} tier commitment: every ${cadence} days).`
          : `No personal check-in recorded since coaching started ${plural(daysBetween(base, today), "day")} ago.`;
        reason("checkin_overdue", "amber", text, checkinDueOn);
        candidate({
          rule_key: "checkin_overdue", dedupe_key: `checkin_due:${aid}:${lastCheckin ? lastCheckin.id : "none"}`,
          priority: "medium", attention_level: "amber", reason: text,
          recommended_action: "Record a personal check-in: ask about training, life load and how they feel about their progress.",
          event_date: checkinDueOn
        });
      }
    }
  }
  for (const c of checkins) {
    if (c.status !== "scheduled" || !plainDate(c.due_on)) continue;
    const late = daysBetween(c.due_on, today);
    if (late > 0) {
      const text = `${c.kind === "follow_up" ? "Follow-up" : "Scheduled check-in"} was due ${dayLabel(c.due_on)}${c.summary ? `: ${String(c.summary).slice(0, 120)}` : "."}`;
      reason("followup_overdue", "amber", text, c.due_on);
      candidate({
        rule_key: "followup_overdue", dedupe_key: `followup:${c.id}`, priority: "medium", attention_level: "amber",
        reason: text, recommended_action: "Complete the follow-up or reschedule it.", event_date: c.due_on,
        evidence: { checkin_id: c.id }
      });
    }
  }

  // ── Races and milestones (informational / positive) ──
  const raceDate = plainDate(athlete.race_date);
  let nextRace = null;
  if (raceDate) {
    const until = daysBetween(today, raceDate);
    if (until >= 0) nextRace = { name: athlete.target_race || "Target race", date: raceDate, days: until };
    if (until >= 0 && until <= s.race_upcoming_days && trainingRulesApply) {
      const text = `${athlete.target_race ? `"${String(athlete.target_race).slice(0, 60)}"` : "Target race"} in ${plural(until, "day")} (${dayLabel(raceDate)}).`;
      candidate({
        rule_key: "race_upcoming", dedupe_key: `race:${aid}:${raceDate}`, priority: until <= 3 ? "medium" : "low", attention_level: "info",
        reason: text, recommended_action: "Confirm the taper, race-day pacing, fueling and logistics with the athlete.", event_date: raceDate
      });
    }
    if (until < 0 && -until <= s.post_race_days) {
      candidate({
        rule_key: "post_race", dedupe_key: `post_race:${aid}:${raceDate}`, priority: "medium", attention_level: "positive",
        reason: `Raced ${plural(-until, "day")} ago (${dayLabel(raceDate)}).`,
        recommended_action: "Congratulate them personally, ask how it went, and plan recovery before the next block.", event_date: raceDate
      });
    }
  }
  for (const rr of ctx.raceResults || []) {
    if (!["official", "time_trial"].includes(rr.race_type)) continue;
    const date = plainDate(rr.race_date) || dateKeyIn(rr.created_at);
    const age = date ? daysBetween(date, today) : null;
    if (age == null || age < 0 || age > 7) continue;
    candidate({
      rule_key: "milestone", dedupe_key: `milestone:race_result:${rr.id}`, priority: "low", attention_level: "positive",
      reason: `New ${rr.race_type === "official" ? "race result" : "time trial"} recorded on ${dayLabel(date)}.`,
      recommended_action: "Acknowledge the result personally and connect it to their long-term goal.", event_date: date
    });
  }

  // ── Roll up ──
  const windowFrom = addDays(today, -s.insufficient_data_days);
  const hasRecentData =
    sessions.some(x => x.session_date >= windowFrom) ||
    executions.some(e => dateKeyIn(e.updated_at || e.completed_at) >= windowFrom) ||
    readiness.some(r => r.readiness_date >= windowFrom) ||
    [...activityDays].some(d => d >= windowFrom);

  let level;
  if (reasons.some(r => r.level === "red")) level = "red";
  else if (reasons.some(r => r.level === "amber")) level = "amber";
  else if (paused) level = "gray";
  else if (inactive) level = "gray";
  else if (!hasRecentData) level = "gray";
  else level = "green";

  let label;
  if (level === "red") label = "Urgent attention";
  else if (level === "amber") label = "Needs attention";
  else if (paused) label = "Paused";
  else if (inactive) label = "Inactive subscription";
  else if (onBreak(today)) label = "On a planned break";
  else if (level === "gray") label = "Insufficient data";
  else label = "No outstanding concerns detected";

  if (level === "gray" && !paused && !inactive) {
    reasons.push({ key: "insufficient_data", level: "gray",
      text: `No planned sessions, reports, check-ins or synced activities in the last ${s.insufficient_data_days} days, so status cannot be judged.`, date: null });
  }
  if (level === "green") {
    reasons.push({ key: "no_concerns", level: "green",
      text: "Checked: pain and fatigue reports, skipped sessions, missing and unreviewed reports, messages, check-in cadence, onboarding and renewal. Nothing outstanding. This does not mean the athlete is satisfied.", date: null });
  }
  const order = { red: 0, amber: 1, gray: 2, green: 3 };
  reasons.sort((a, b) => (order[a.level] ?? 9) - (order[b.level] ?? 9));

  const adherencePlanned = recent.length;
  const lastInteraction = [lastCoachMsg && lastCoachMsg.created_at, lastCheckin && lastCheckin.completed_at]
    .filter(Boolean).sort().pop() || null;

  return {
    athlete_id: aid,
    attention: { level, label, reasons },
    candidates,
    onboarding,
    facts: {
      today,
      enrollment_state: enr.state,
      coached,
      on_break: onBreak(today),
      break: (r => r ? { kind: r.kind || "break", from: r.from, to: r.to } : null)(breaks.find(r => today >= r.from && today <= r.to)),
      last_open_on: lastOpen,
      opens_recorded_since: ctx.appDaysSince || null,
      last_activity_on: [...activityDays].sort().pop() || null,
      last_athlete_message_at: (msgs.filter(m => m.sender_role === "athlete").pop() || {}).created_at || null,
      last_coach_message_at: lastCoachMsg ? lastCoachMsg.created_at : null,
      sync: { provider: sync.provider, problem: sync.problem || null, text: sync.text || null },
      next_session: (x => x ? { date: plainDate(x.session_date), title: x.title || "Workout" } : null)(sessions.filter(x => plainDate(x.session_date) >= today).sort((a, b) => String(a.session_date).localeCompare(String(b.session_date)))[0]),
      // Last day with published training, and whether someone who is being coached runs out of it within three days.
      plan_until: lastPlanned,
      // In paid coaching or a trial, and nothing published for today or later.
      plan_missing: enr.state === "active" && ctx.sessionsLoaded !== false && !onBreak(today) && (!lastPlanned || lastPlanned < today),
      plan_ends_soon: enr.state === "active" && enr.daysToExpiry > 3 && ctx.sessionsLoaded !== false && !onBreak(today) && (!lastPlanned || daysBetween(today, lastPlanned) <= 3),
      review,
      days_to_expiry: enr.daysToExpiry,
      renewal,
      last_report_at: lastReportAt,
      last_coach_interaction_at: lastInteraction,
      last_checkin_at: lastCheckin ? lastCheckin.completed_at : null,
      checkin_due_on: checkinDueOn,
      checkin_cadence_days: cadence,
      unanswered_since: unansweredSince,
      unreviewed_reports: unreviewed.length,
      next_race: nextRace,
      adherence: {
        window_days: s.missed_sessions_window_days,
        planned: adherencePlanned,
        completed: completed.length,
        skipped: skipped.length,
        unreported: recent.filter(x => !execMap.has(String(x.id))).length,
        pct: adherencePlanned ? Math.round((completed.length / adherencePlanned) * 100) : null
      }
    }
  };
}

export const ENGINE_VERSION = "coach-studio-engine-v1";
