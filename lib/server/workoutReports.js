/*
 * Workout reports for coaches (Dec 11 reporting decision, W1–W2).
 *
 * An athlete's report is the workout_execution_records row they already save when they mark a
 * workout done, modified or skipped. Nothing new is stored for a report itself:
 *   · the coach sees it through the existing coach dashboard (service role, after the usual
 *     assignment check);
 *   · "reviewed" reuses coach_attention_reviews with alert_key "workout:<training_session_id>";
 *   · a reply is an ordinary coach_messages row whose body starts with "Re: <date> · <workout>".
 * A report counts as new until a coach reviews it, and becomes new again if the athlete edits it
 * after that review (updated_at later than reviewed_at), so a changed report is never missed.
 *
 * Pain is a safety signal: a report with pain is always listed first, whatever its date.
 */

import { COACH_MESSAGE_MAX_LENGTH } from "./coachMessaging.js";

export const WORKOUT_REVIEW_PREFIX = "workout:";
export const REPORT_INBOX_DAYS = 14;

// Columns the coach report needs. Kept in one place so the bundle query and the tests agree.
export const REPORT_EXECUTION_COLUMNS = [
  "training_session_id", "status", "completed_at", "updated_at",
  "actual_duration_minutes", "actual_distance_km", "actual_average_pace", "actual_average_hr", "actual_rpe",
  "overall_feeling", "pain_present", "pain_location", "pain_severity",
  "athlete_notes", "modification_reason", "skip_reason", "adjust_remaining_week", "as_prescribed"
];

// One-tap acknowledgments. Short, warm, and specific enough to read as a person, not a bot.
export const ACKNOWLEDGMENTS = Object.freeze({
  great_work: "Great work on this one.",
  well_paced: "Well paced. That's exactly the effort we wanted.",
  thanks_report: "Thanks for the report. Noted.",
  smart_call: "Smart call adjusting this. Listening to your body is part of the plan."
});

const FEELINGS = { easier: "Easier than expected", as_expected: "As expected", harder: "Harder than expected" };
// The same reasons the athlete picks from (lib/server/executionRecords.js SKIP_REASONS).
const SKIP_LABELS = {
  fatigue: "Fatigue", pain: "Pain or injury", illness: "Illness", schedule: "Schedule",
  weather: "Weather", travel: "Travel", motivation: "Motivation", other: "Other"
};

function text(value, max) {
  if (typeof value !== "string") return null;
  const clean = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
  return clean ? clean.slice(0, max) : null;
}

function num(value, min, max) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

function dateKey(value) {
  const key = String(value || "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(key) ? key : null;
}

function iso(value) {
  const t = Date.parse(value);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

export function reportAlertKey(sessionId) {
  return sessionId == null || sessionId === "" ? null : WORKOUT_REVIEW_PREFIX + String(sessionId);
}

export function sessionIdFromAlertKey(alertKey) {
  const key = String(alertKey || "");
  return key.startsWith(WORKOUT_REVIEW_PREFIX) ? key.slice(WORKOUT_REVIEW_PREFIX.length) || null : null;
}

/** "Tue Dec 16" for a YYYY-MM-DD date, in the calendar date itself (no timezone shift). */
export function reportDateLabel(value) {
  const key = dateKey(value);
  if (!key) return "";
  const d = new Date(key + "T12:00:00Z");
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${days[d.getUTCDay()]} ${months[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

/** What the coach sees for one workout: the prescription's name and the athlete's report. */
export function buildWorkoutReport(session, execution) {
  if (!session || !execution || !execution.status || execution.status === "planned") return null;
  const status = ["completed", "modified", "skipped"].includes(execution.status) ? execution.status : null;
  if (!status) return null;
  const pain = execution.pain_present === true;
  const severity = pain ? num(execution.pain_severity, 1, 10) : null;
  return {
    session_id: session.id == null ? null : String(session.id),
    date: dateKey(session.session_date),
    date_label: reportDateLabel(session.session_date),
    title: text(session.title, 160) || text(session.session_type, 80) || "Workout",
    status,
    as_prescribed: status === "completed" ? execution.as_prescribed !== false : status === "modified" ? false : null,
    completed_at: iso(execution.completed_at),
    reported_at: iso(execution.updated_at) || iso(execution.completed_at),
    actual: {
      duration_minutes: num(execution.actual_duration_minutes, 0, 1440),
      distance_km: num(execution.actual_distance_km, 0, 1000),
      pace: text(execution.actual_average_pace, 20),
      average_hr: num(execution.actual_average_hr, 20, 260)
    },
    planned: {
      duration_minutes: num(session.duration_minutes, 0, 1440),
      distance_km: num(session.distance_km, 0, 1000),
      target_rpe: text(session.target_rpe, 80)
    },
    rpe: num(execution.actual_rpe, 1, 10),
    feeling: FEELINGS[execution.overall_feeling] ? execution.overall_feeling : null,
    feeling_label: FEELINGS[execution.overall_feeling] || null,
    pain: pain ? { present: true, location: text(execution.pain_location, 200), severity } : { present: false },
    notes: text(execution.athlete_notes, 2000),
    modification_reason: status === "modified" ? text(execution.modification_reason, 1000) : null,
    skip_reason: status === "skipped" ? (execution.skip_reason || "other") : null,
    skip_label: status === "skipped" ? (SKIP_LABELS[execution.skip_reason] || "Other") : null,
    adjust_requested: status === "skipped" && execution.adjust_remaining_week === true,
    // A safety report: pain, or a skip because of pain. Listed first and marked clearly.
    safety: pain || (status === "skipped" && execution.skip_reason === "pain")
  };
}

/** The latest review of this workout by any coach in `reviews` ({ alert_key, reviewed_at }). */
export function latestReview(reviews, sessionId) {
  const key = reportAlertKey(sessionId);
  let latest = null;
  for (const row of Array.isArray(reviews) ? reviews : []) {
    if (!row || row.alert_key !== key) continue;
    const at = iso(row.reviewed_at);
    if (at && (!latest || at > latest)) latest = at;
  }
  return latest;
}

/** Reviewed means a review at or after the athlete's last change to the report. */
export function isReportReviewed(report, reviews) {
  if (!report) return false;
  const reviewedAt = latestReview(reviews, report.session_id);
  if (!reviewedAt) return false;
  return !report.reported_at || reviewedAt >= report.reported_at;
}

/**
 * The coach's "New reports" list across their athletes: every report from the last
 * REPORT_INBOX_DAYS days that this coach has not reviewed since it last changed.
 * Safety reports first, then newest first. `athletes` is [{ id, name, sessions, executions }].
 */
export function buildReportInbox({ athletes, reviews, now, days = REPORT_INBOX_DAYS, limit = 50 } = {}) {
  const nowMs = Date.parse(now || new Date().toISOString());
  const sinceKey = new Date(nowMs - days * 86400000).toISOString().slice(0, 10);
  const items = [];
  for (const athlete of Array.isArray(athletes) ? athletes : []) {
    if (!athlete || !athlete.id) continue;
    const mine = (Array.isArray(reviews) ? reviews : []).filter(r => r && String(r.athlete_id) === String(athlete.id));
    const byId = new Map((athlete.sessions || []).filter(s => s && s.id != null).map(s => [String(s.id), s]));
    for (const execution of athlete.executions || []) {
      const session = execution && byId.get(String(execution.training_session_id));
      const report = buildWorkoutReport(session, execution);
      // Recent by when the athlete reported (or edited) it, so a late report on an older
      // workout still reaches the coach.
      if (!report || String(report.reported_at || report.date).slice(0, 10) < sinceKey) continue;
      if (isReportReviewed(report, mine)) continue;
      items.push({ athlete_id: String(athlete.id), athlete_name: text(athlete.name, 120) || "Athlete", ...report });
    }
  }
  items.sort((a, b) => {
    if (a.safety !== b.safety) return a.safety ? -1 : 1;
    return String(b.reported_at || b.date).localeCompare(String(a.reported_at || a.date));
  });
  return { items: items.slice(0, limit), total: items.length, safety_count: items.filter(i => i.safety).length };
}

/** The message body for a reply on one workout: a quoted header, a blank line, then the reply. */
export function workoutReplyBody(session, reply) {
  const message = typeof reply === "string" ? reply.trim() : "";
  if (!message) return { ok: false, error: "Write a reply before sending." };
  const title = text(session && session.title, 160) || text(session && session.session_type, 80) || "Workout";
  const header = `Re: ${reportDateLabel(session && session.session_date) || "Workout"} · ${title}`;
  const body = `${header}\n\n${message}`;
  if (body.length > COACH_MESSAGE_MAX_LENGTH) {
    return { ok: false, error: `Replies can be up to ${COACH_MESSAGE_MAX_LENGTH - header.length - 2} characters.` };
  }
  return { ok: true, body };
}

/** The reply text for a one-tap acknowledgment, or null for an unknown key. */
export function acknowledgmentText(key) {
  return Object.prototype.hasOwnProperty.call(ACKNOWLEDGMENTS, key) ? ACKNOWLEDGMENTS[key] : null;
}

/** For the athlete: [{ session_id, reviewed_at }] from review rows of any of their coaches. */
export function reviewedWorkoutsForAthlete(reviews) {
  const latest = new Map();
  for (const row of Array.isArray(reviews) ? reviews : []) {
    const sessionId = sessionIdFromAlertKey(row && row.alert_key);
    const at = iso(row && row.reviewed_at);
    if (!sessionId || !at) continue;
    if (!latest.has(sessionId) || at > latest.get(sessionId)) latest.set(sessionId, at);
  }
  return [...latest].map(([session_id, reviewed_at]) => ({ session_id, reviewed_at }));
}
