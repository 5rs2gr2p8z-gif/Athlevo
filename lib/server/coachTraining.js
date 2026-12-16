/*
 * Coach-facing training helpers. Pure and deliberately separate from I/O so
 * authorization, response shaping, and workout-write validation can be tested
 * without a Supabase connection.
 */

import { SW } from "./structuredWorkout.js";
import { ST } from "./strengthWorkout.js";
import { canonicalSportOf, metricStyleForSport } from "./sportClassification.js";

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const TERMINAL_EXECUTION = new Set(["completed", "modified", "skipped"]);

function text(value, max) {
  if (value == null) return null;
  const cleaned = String(value).trim();
  return cleaned ? cleaned.slice(0, max) : null;
}

function number(value, min, max) {
  if (value === "" || value == null) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) return null;
  return parsed;
}

export function dateKey(value) {
  const candidate = String(value || "").slice(0, 10);
  if (!DATE_KEY.test(candidate)) return null;
  const parsed = Date.parse(candidate + "T00:00:00Z");
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === candidate
    ? candidate : null;
}

export function weekStartFor(value) {
  const key = dateKey(value);
  if (!key) return null;
  const d = new Date(key + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

export function addDateDays(value, amount) {
  const key = dateKey(value);
  if (!key) return null;
  const d = new Date(key + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + Number(amount || 0));
  return d.toISOString().slice(0, 10);
}

export function executionForSession(executions, sessionId) {
  return (Array.isArray(executions) ? executions : []).find(row =>
    row && String(row.training_session_id || "") === String(sessionId || "")
  ) || null;
}

export function coachSessionStatus(session, execution, todayValue) {
  const recorded = String((execution && execution.status) || "").toLowerCase();
  if (TERMINAL_EXECUTION.has(recorded)) return recorded;
  const sessionDate = dateKey(session && session.session_date);
  const today = dateKey(todayValue) || new Date().toISOString().slice(0, 10);
  if (sessionDate === today) return "pending";
  if (sessionDate && sessionDate > today) return "upcoming";
  return "planned";
}

export function canSafelyMutateCoachSession(session, execution, todayValue) {
  const today = dateKey(todayValue) || new Date().toISOString().slice(0, 10);
  const sessionDate = dateKey(session && session.session_date);
  const executionStatus = String((execution && execution.status) || "").toLowerCase();
  if (!sessionDate || sessionDate < today) return false;
  return !TERMINAL_EXECUTION.has(executionStatus);
}

// Summary fields derived from a structured workout so every existing screen
// (athlete calendar, Today, coach list) keeps working with no changes.
function deriveFromStructure(structure, paces) {
  const resolved = SW.resolve(structure, paces);
  if (!resolved.ok) return { ok: false, error: resolved.error };
  const lines = SW.toLines(resolved.structure, paces);
  const zones = [];
  resolved.steps.forEach(step => {
    if (step.type !== "work" || !step.target || step.target.kind !== "zone") return;
    if (zones.indexOf(step.target.zone) < 0) zones.push(step.target.zone);
  });
  const paceBits = zones.map(zone => {
    const pace = SW.fmtPace(paces && paces[zone] && paces[zone].secPerKm);
    return SW.zoneLabel(zone) + (pace ? " " + pace + " per km" : "");
  });
  return {
    ok: true,
    structure: resolved.structure,
    duration_minutes: resolved.totals.durationMinutes,
    distance_km: resolved.totals.distanceKm,
    warmup: lines.warmup,
    main_set: lines.main_set,
    cooldown: lines.cooldown,
    pace_guidance: paceBits.join(" · ") || null,
    intensity: zones.length ? SW.zoneLabel(zones[zones.length - 1]) : null,
    summary: SW.summaryLine(resolved)
  };
}

export function sanitizeCoachWorkoutInput(input, options = {}) {
  const raw = input && typeof input === "object" ? input : {};
  const sessionDate = dateKey(raw.session_date);
  const title = text(raw.title, 160);
  const sessionType = text(raw.session_type, 80);
  if (!sessionDate) return { ok: false, error: "Choose a valid workout date." };
  if (!title && !sessionType) return { ok: false, error: "Add a workout title or type." };

  const duration = number(raw.duration_minutes, 0, 1440);
  const distance = number(raw.distance_km, 0, 1000);
  if (raw.duration_minutes !== "" && raw.duration_minutes != null && duration == null) {
    return { ok: false, error: "Duration must be between 0 and 1,440 minutes." };
  }
  if (raw.distance_km !== "" && raw.distance_km != null && distance == null) {
    return { ok: false, error: "Distance must be between 0 and 1,000 km." };
  }

  const value = {
    session_date: sessionDate,
    day: new Date(sessionDate + "T00:00:00Z").toLocaleDateString("en", { weekday: "long", timeZone: "UTC" }),
    title: title || sessionType,
    session_type: sessionType || title,
    sport: text(raw.sport, 40),
    duration_minutes: duration,
    distance_km: distance,
    intensity: text(raw.intensity, 120),
    target_rpe: text(raw.target_rpe, 80),
    pace_guidance: text(raw.pace_guidance, 400),
    heart_rate_guidance: text(raw.heart_rate_guidance, 400),
    description: text(raw.description, 1200),
    notes: text(raw.notes, 1200),
    status: "planned",
    plan_week_start: weekStartFor(sessionDate)
  };

  // Strength programme: exercise-level, validated by the shared core, and mirrored into the
  // plain fields (title, duration, main set) so every existing screen still reads it.
  if (raw.strength != null && raw.structure != null) {
    return { ok: false, error: "A workout is either a run structure or a strength programme, not both." };
  }
  if (raw.strength != null) {
    const checked = ST.validate(raw.strength);
    if (!checked.ok) return { ok: false, error: checked.error };
    value.strength = checked.value;
    value.sport = "strength";
    value.session_type = "Strength";
    if (!value.duration_minutes) value.duration_minutes = ST.estimateMinutes(checked.value);
    value.distance_km = null;
    value.warmup = [];
    value.main_set = ST.toLines(checked.value);
    value.cooldown = [];
    if (!value.description && checked.value.focus) value.description = checked.value.focus;
    if (!value.notes && checked.value.notes) value.notes = checked.value.notes;
  } else if (raw.strength === null && raw.clear_strength === true) {
    value.strength = null;
  }

  // Structured workout: validated, resolved against THIS athlete's paces, and
  // mirrored into the plain fields/arrays the rest of the app already reads.
  if (raw.structure != null) {
    const derived = deriveFromStructure(raw.structure, options.paces || null);
    if (!derived.ok) return { ok: false, error: derived.error };
    value.structure = derived.structure;
    value.duration_minutes = derived.duration_minutes;
    value.distance_km = derived.distance_km;
    value.warmup = derived.warmup;
    value.main_set = derived.main_set;
    value.cooldown = derived.cooldown;
    value.sport = value.sport || "run";
    if (!value.pace_guidance) value.pace_guidance = derived.pace_guidance;
    if (!value.intensity) value.intensity = derived.intensity;
    if (!value.description) value.description = derived.summary;
  } else if (raw.structure === null && raw.clear_structure === true) {
    value.structure = null;
    value.warmup = [];
    value.main_set = [];
    value.cooldown = [];
  }

  return { ok: true, value };
}

// If the additive migration has not been applied yet, saving must still work.
export function withoutStructureColumn(row) {
  const { structure, ...rest } = row || {};
  return rest;
}

// Drop the draft/publish columns for a database that has not run the publishing
// migration yet. The workout still saves; it is just visible to the athlete at once.
export function withoutPublishColumns(row) {
  const { coach_draft, published_at, ...rest } = row || {};
  return rest;
}


// Imported (completed) activities for one week, bucketed by the athlete's LOCAL calendar day.
// The provider rows carry no timezone, so a day is read in Asia/Manila unless the row says
// otherwise: a 6am run there is the previous UTC day and would land on the wrong square.
const ACTIVITY_DEFAULT_TZ = "Asia/Manila";
const SPORT_TITLE = { run: "Run", ride: "Ride", cycle: "Ride", bike: "Ride", swim: "Swim", strength: "Strength", walk: "Walk", hike: "Hike", mobility: "Mobility", row: "Row" };

function localDateOf(iso, timeZone) {
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return null;
  let zone = ACTIVITY_DEFAULT_TZ;
  if (typeof timeZone === "string" && timeZone.trim()) {
    try { new Intl.DateTimeFormat("en-US", { timeZone: timeZone.trim() }); zone = timeZone.trim(); } catch (e) { zone = ACTIVITY_DEFAULT_TZ; }
  }
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(when);
  const v = {};
  parts.forEach(part => { v[part.type] = part.value; });
  return v.year + "-" + v.month + "-" + v.day;
}

export function buildCoachWeekActivities(activities, start, end) {
  const out = [];
  (Array.isArray(activities) ? activities : []).forEach(a => {
    if (!a) return;
    const date = localDateOf(a.start_date, a.timezone);
    if (!date || date < start || date > end) return;
    const sport = canonicalSportOf(a);
    const distanceM = number(a.distance_meters, 0, 1e7);
    const movingS = number(a.moving_time_seconds, 0, 86400 * 3);
    const style = metricStyleForSport(sport);
    const km = distanceM != null && distanceM > 0 ? Math.round(distanceM / 100) / 10 : null;
    out.push({
      date,
      sport,
      title: SPORT_TITLE[sport] || (sport ? sport.charAt(0).toUpperCase() + sport.slice(1) : "Activity"),
      duration_minutes: movingS != null ? Math.round(movingS / 60) : null,
      distance_km: sport === "strength" || sport === "mobility" ? null : km,
      pace_sec_per_km: style === "pace" && distanceM > 0 && movingS > 0 ? Math.round(movingS / (distanceM / 1000)) : null,
      avg_heart_rate: number(a.average_heartrate, 0, 260) != null ? Math.round(Number(a.average_heartrate)) : null,
      start_at: text(a.start_date, 40)
    });
  });
  return out.sort((x, y) => String(x.start_at).localeCompare(String(y.start_at)));
}

export function buildCoachTrainingWeek({ sessions, executions, weekStart, today, activities } = {}) {
  const fallback = dateKey(today) || new Date().toISOString().slice(0, 10);
  const start = weekStartFor(weekStart) || weekStartFor(fallback);
  const end = addDateDays(start, 6);
  const rows = (Array.isArray(sessions) ? sessions : [])
    .filter(session => {
      const key = dateKey(session && session.session_date);
      return key && key >= start && key <= end;
    })
    .sort((a, b) => String(a.session_date).localeCompare(String(b.session_date)) || (Number(a.slot) || 0) - (Number(b.slot) || 0))
    .map(session => {
      const execution = executionForSession(executions, session.id);
      const status = coachSessionStatus(session, execution, today);
      const mutable = canSafelyMutateCoachSession(session, execution, today);
      return {
        id: session.id == null ? null : String(session.id),
        date: dateKey(session.session_date),
        day: text(session.day, 20),
        sport: text(session.sport, 40),
        type: text(session.session_type, 80),
        title: text(session.title, 160) || text(session.session_type, 80) || "Workout",
        duration_minutes: number(session.duration_minutes, 0, 1440),
        distance_km: number(session.distance_km, 0, 1000),
        intensity: text(session.intensity, 120),
        target_rpe: text(session.target_rpe, 80),
        pace_guidance: text(session.pace_guidance, 400),
        heart_rate_guidance: text(session.heart_rate_guidance, 400),
        description: text(session.description, 1200),
        notes: text(session.notes, 1200),
        phase: text(session.phase, 80),
        week_focus: text(session.week_focus, 240),
        owner_type: text(session.owner_type, 40),
        structure: session.structure && SW.validate(session.structure).ok ? SW.validate(session.structure).value : null,
        strength: session.strength && ST.validate(session.strength).ok ? ST.validate(session.strength).value : null,
        slot: Number.isInteger(session.slot) ? session.slot : 0,
        published: session.coach_draft === true ? false : true,
        published_at: session.published_at || null,
        execution_status: status,
        actual_duration_minutes: number(execution && execution.actual_duration_minutes, 0, 1440),
        actual_distance_km: number(execution && execution.actual_distance_km, 0, 1000),
        can_edit: mutable,
        can_reschedule: mutable,
        can_remove: mutable
      };
    });

  return { week_start: start, week_end: end, sessions: rows, activities: buildCoachWeekActivities(activities, start, end) };
}

export function recentSkippedCount(sessions, executions, todayValue, days = 7) {
  const today = dateKey(todayValue) || new Date().toISOString().slice(0, 10);
  const since = addDateDays(today, -Math.max(1, Number(days || 7)));
  return (Array.isArray(sessions) ? sessions : []).reduce((count, session) => {
    const key = dateKey(session && session.session_date);
    const execution = executionForSession(executions, session && session.id);
    return key && key >= since && key <= today && execution && execution.status === "skipped"
      ? count + 1 : count;
  }, 0);
}


/* ─── several workouts per day ────────────────────────────────── */

export const MAX_WORKOUTS_PER_DAY = 10;

// First free slot (0-9) given the slots already used on that day, or null when the day is full.
export function nextFreeSlot(taken) {
  const used = new Set((Array.isArray(taken) ? taken : []).map(Number));
  for (let i = 0; i < MAX_WORKOUTS_PER_DAY; i += 1) if (!used.has(i)) return i;
  return null;
}

/* ─── duplicate a workout / copy a week ───────────────────────── */

// Turns a stored workout back into the input the coach form submits, so a copy goes through the
// same validation (and, for run structures, is re-resolved against the TARGET athlete's paces).
export function workoutInputFromRow(row, targetDate) {
  const r = row || {};
  const input = {
    session_date: targetDate,
    title: r.title,
    session_type: r.session_type,
    sport: r.sport,
    duration_minutes: r.duration_minutes,
    distance_km: r.distance_km,
    intensity: r.intensity,
    target_rpe: r.target_rpe,
    pace_guidance: r.pace_guidance,
    heart_rate_guidance: r.heart_rate_guidance,
    description: r.description,
    notes: r.notes
  };
  if (r.strength && typeof r.strength === "object") input.strength = r.strength;
  else if (r.structure && typeof r.structure === "object") input.structure = r.structure;
  return input;
}

// A calendar week of workouts mapped onto another week, weekday for weekday, in day-then-slot
// order. Workouts that would land before `todayValue` are counted and skipped, never created.
export function planWeekCopy({ sessions, sourceWeekStart, targetWeekStart, todayValue } = {}) {
  const from = weekStartFor(sourceWeekStart);
  const to = weekStartFor(targetWeekStart);
  if (!from || !to) return { ok: false, error: "Choose a valid week to copy." };
  const end = addDateDays(from, 6);
  const today = dateKey(todayValue) || new Date().toISOString().slice(0, 10);
  const offsetDays = Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86400000);
  const rows = (Array.isArray(sessions) ? sessions : [])
    .filter(s => {
      const key = dateKey(s && s.session_date);
      return key && key >= from && key <= end;
    })
    .sort((a, b) => String(a.session_date).localeCompare(String(b.session_date)) || (Number(a.slot) || 0) - (Number(b.slot) || 0));
  const items = [];
  let skippedPast = 0;
  rows.forEach(row => {
    const date = addDateDays(dateKey(row.session_date), offsetDays);
    if (!date || date < today) { skippedPast += 1; return; }
    items.push({ date, source_id: row.id == null ? null : String(row.id), input: workoutInputFromRow(row, date) });
  });
  return { ok: true, items, skipped_past: skippedPast, source_count: rows.length };
}

export const COACH_TRAINING_VERSION = "coach-training-v1";
