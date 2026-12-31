/*
 * Athlevo Retention Engine: the rules (pure, no I/O, no clock of its own).
 *
 * Three promises every function here keeps:
 *   · A streak counts days the app was opened, rest days included. It never counts training, so
 *     there is never a reason to train to keep it. Breaks protect it.
 *   · A cup fills only with prescribed work that was done, and never past what was prescribed.
 *     Extra training does not fill it, and nothing here says how much is "left".
 *   · Completing the plan and what the body or watch measured are two different things. They are
 *     computed separately and never mixed (weekBalance vs measuredLoad).
 */
import { SW } from "../structuredWorkout.js";
import { addDays, daysBetween, expectedSessions } from "../coachStudio/engine.js";

export { addDays, daysBetween };
export const BREAK_KINDS = Object.freeze({ illness: "Illness", injury: "Injury", travel: "Travel", planned: "Planned break", life: "Life and work" });
export const PHASE_KINDS = Object.freeze({ base: "Base", build: "Build", peak: "Peak", taper: "Taper", race: "Race", recovery: "Recovery", break: "Training break", other: "Other" });
export const LEVELS = Object.freeze(["low", "high", "anaerobic"]);
// An athlete can protect up to 14 days themselves; a longer break is set by the coach.
export const ATHLETE_BREAK_MAX_DAYS = 14;
export const ATHLETE_BREAK_BACKDATE_DAYS = 3;

const round = n => Math.round(n);
const num = v => { const n = Number(v); return v !== null && v !== "" && Number.isFinite(n) ? n : null; };
const within = (day, r) => day >= r.starts_on && day <= r.ends_on;

/** The Monday of the week `day` is in. */
export function weekStart(day) {
  const dow = new Date(day + "T00:00:00Z").getUTCDay();
  return addDays(day, dow === 0 ? -6 : 1 - dow);
}

/** Every date range that protects a streak: breaks that were not cancelled, and break phases. */
export function protectedRanges(breaks, phases) {
  return [
    ...(breaks || []).filter(b => !b.cancelled_at),
    ...(phases || []).filter(p => p.kind === "break")
  ].map(r => ({ starts_on: String(r.starts_on).slice(0, 10), ends_on: String(r.ends_on).slice(0, 10), kind: r.kind }));
}

/* ─────────────────────────────── streak ─────────────────────────────── */

export const MILESTONES = Object.freeze([7, 14, 30, 60, 100, 200, 365]);

/**
 * The days an athlete was in touch: opened the app, checked in, reported a workout or wrote to their coach.
 * A report counts on the day it was sent, whatever it says: "skipped" is as good as "done", so training never moves a streak.
 */
export function engagedDays({ opened = [], checkins = [], messages = [], reports = [], dayOf }) {
  return [...new Set([
    ...opened.map(d => String(d).slice(0, 10)), ...checkins.map(d => String(d).slice(0, 10)),
    ...messages.filter(m => m.sender_role === "athlete").map(m => dayOf(m.created_at)).filter(Boolean),
    ...reports.map(r => dayOf(r.created_at)).filter(Boolean)
  ])];
}

export function computeStreak({ days, today, ranges = [] }) {
  const opened = new Set((days || []).map(d => String(d).slice(0, 10)).filter(d => d <= today));
  const isProtected = d => ranges.some(r => within(d, r));
  const first = [...opened].sort()[0] || null;
  let current = 0;
  if (first) {
    for (let d = today; d >= first; d = addDays(d, -1)) {
      if (opened.has(d)) current += 1;
      else if (d === today || isProtected(d)) continue; // today is not over; a break neither adds nor breaks
      else break;
    }
  }
  let best = 0, run = 0, from = null, last = null;
  const reached = new Map(), runs = [];
  const close = () => { if (run > 1) runs.push({ days: run, from, to: last }); };
  if (first) for (let d = first; d <= today; d = addDays(d, 1)) {
    if (opened.has(d)) {
      if (!run) from = d;
      run += 1; last = d; best = Math.max(best, run);
      if (MILESTONES.includes(run) && !reached.has(run)) reached.set(run, d);
    } else if (d !== today && !isProtected(d)) { close(); run = 0; }
  }
  const week = [];
  for (let i = 6; i >= 0; i -= 1) {
    const d = addDays(today, -i);
    week.push({ day: d, state: opened.has(d) ? "opened" : isProtected(d) ? "protected" : d === today ? "today" : first && d >= first ? "missed" : "before" });
  }
  return { current, best, opened_today: opened.has(today), protected_today: isProtected(today), week, milestones: MILESTONES.map(m => ({ days: m, on: reached.get(m) || null })), earlier: runs.slice(-3).reverse() };
}

/* ───────────────────────── intensity of a session ───────────────────── */

const ZONE_LEVEL = { recovery: "low", easy: "low", marathon: "high", tempo: "high", threshold: "high", vo2: "high", repetition: "anaerobic" };
const ANAEROBIC_WORDS = /repetition|\bstrides?\b|hill sprint|sprint|surge|anaerobic|speed/i;
const HIGH_WORDS = /threshold|tempo|interval|vo2|marathon pace|race pace|\brace\b|time trial|cruise|fartlek|pressure|stability|progression|steady state|control|\btest\b|benchmark/i;
const LINE_REPS = /(\d{1,2})\s*[x×]\s*(\d+(?:\.\d+)?)\s*(minutes?|mins?|min|seconds?|secs?|sec|s|km|m)\b/gi;
const LINE_ONE = /(\d+(?:\.\d+)?)\s*(minutes?|mins?|min|km)\b/i;

/** What a workout without a structure mainly trains. */
export function sessionLevel(session) {
  const words = [session.session_type, session.title, session.intensity].filter(Boolean).join(" ");
  // "Easy run with strides" is an easy run: its own type decides before the title does.
  const type = String(session.session_type || "");
  if (/^(easy|recovery|long|long run|foundation|aerobic|base)\b/i.test(type)) return "low";
  if (ANAEROBIC_WORDS.test(words)) return "anaerobic";
  return HIGH_WORDS.test(words) ? "high" : "low";
}

function lineMinutes(value, unit) {
  const u = unit.toLowerCase();
  if (u.startsWith("min")) return value;
  if (u.startsWith("s")) return value / 60;
  if (u === "km") return value * 5;                     // an assumed 5:00 per km; always marked estimated
  return value >= 50 ? value / 1000 * 5 : value;        // "400 m" is metres, "3 m" is minutes
}

/** Minutes of hard work written in the main set, or null when the text does not say. */
export function writtenWorkMinutes(session) {
  // No main set: a title such as "Threshold 3 x 10 min" still says it.
  const lines = [].concat(session.main_set && session.main_set.length ? session.main_set : session.title || []).map(l => typeof l === "string" ? l : (l && (l.text || l.description)) || "").filter(Boolean);
  let total = 0;
  for (const line of lines) {
    let hit = false;
    for (const m of line.matchAll(LINE_REPS)) { total += Number(m[1]) * lineMinutes(Number(m[2]), m[3]); hit = true; }
    if (!hit && (HIGH_WORDS.test(line) || ANAEROBIC_WORDS.test(line))) {
      const one = LINE_ONE.exec(line);
      if (one) total += lineMinutes(Number(one[1]), one[2]);
    }
  }
  return total > 0 ? total : null;
}

const isStrength = s => Boolean(s.strength && Array.isArray(s.strength.exercises) && s.strength.exercises.length) ||
  /strength|gym|weights/i.test(String(s.sport || "")) || /^strength/i.test(String(s.session_type || ""));

/** Prescribed minutes of one session at each level. `estimated` when the coach did not spell it out. */
export function sessionMinutes(session) {
  const out = { low: 0, high: 0, anaerobic: 0, strength: 0, estimated: false };
  const planned = num(session.duration_minutes) || (num(session.distance_km) ? num(session.distance_km) * 6 : 0);
  if (isStrength(session)) { out.strength = round(num(session.duration_minutes) || 0); return out; }
  const resolved = session.structure ? SW.resolve(session.structure, null) : null;
  if (resolved && resolved.ok) {
    const main = sessionLevel(session);
    for (const s of resolved.steps) {
      const t = s.target || {};
      let level;
      if (t.kind === "zone") level = ZONE_LEVEL[t.zone];
      else if (t.kind === "rpe") { const r = (t.min + t.max) / 2; level = r <= 4.5 ? "low" : r <= 9 ? "high" : "anaerobic"; }
      else level = s.type === "work" ? (main === "low" ? "high" : main) : "low"; // a pace or heart rate alone has no level
      if (t.kind === "pace" || t.kind === "hr" || t.kind === "none") out.estimated = out.estimated || s.type === "work";
      out[level || "low"] += s.seconds / 60;
      if (s.estimated) out.estimated = true;
    }
  } else if (planned) {
    const level = sessionLevel(session);
    if (level === "low") out.low = planned;
    else {
      const work = writtenWorkMinutes(session);
      // Not written down: a quarter of a speed session or half of a harder one is the work itself.
      const hard = Math.min(planned, work == null ? planned * (level === "anaerobic" ? 0.25 : 0.5) : work);
      out[level] = hard; out.low = planned - hard; out.estimated = true;
    }
    if (!num(session.duration_minutes)) out.estimated = true;
  }
  for (const k of LEVELS) out[k] = Math.round(out[k] * 10) / 10;
  return out;
}

/** How much of a prescribed session was done, 0 to 1. Doing more than prescribed is still 1. */
export function doneShare(session, execution) {
  const status = execution ? execution.status : String(session.status || "").toLowerCase() === "completed" ? "completed" : null;
  // Counted from the watch, before a report: as much of the session as was recorded, never more.
  if (execution && execution.recorded) { const plan = num(session.duration_minutes), did = num(execution.actual_duration_minutes); return plan > 0 && did !== null ? Math.max(0, Math.min(1, did / plan)) : 1; }
  if (status === "completed") return 1;
  if (status !== "modified") return 0;
  const pairs = [[execution.actual_duration_minutes, session.duration_minutes], [execution.actual_distance_km, session.distance_km]];
  for (const [did, plan] of pairs) if (num(did) !== null && num(plan) > 0) return Math.max(0, Math.min(1, num(did) / num(plan)));
  return 1; // changed, without saying how much: taken at the athlete's word
}

const execMap = executions => new Map((executions || []).map(e => [String(e.training_session_id), e]));
const inWeek = (sessions, start) => expectedSessions(sessions).filter(s => {
  const d = String(s.session_date).slice(0, 10);
  return d >= start && d <= addDays(start, 6) && String(s.session_type || "").toLowerCase() !== "note" && String(s.sport || "").toLowerCase() !== "rest";
});

/**
 * A planned run the watch recorded but the athlete has not reported yet counts as done, once.
 * A report always wins: its own session is never matched again, and the activity behind it
 * (linked, or the closest one of that day) cannot fill a second session. Runs only, same day.
 */
export function withRecordedRuns({ sessions, executions, activities, dayOf }) {
  const by = execMap(executions), out = [...(executions || [])], days = new Map(), taken = new Set();
  const linked = new Set(out.map(e => e.imported_activity_id).filter(Boolean).map(String));
  for (const a of [...(activities || [])].sort((x, y) => (linked.has(String(y.id)) ? 1 : 0) - (linked.has(String(x.id)) ? 1 : 0))) {
    const d = dayOf(a.start_date), mins = (num(a.moving_time_seconds) || 0) / 60, at = Date.parse(a.start_date);
    if (!d || mins < 5 || !/run|jog/i.test(`${a.sport_type || ""} ${a.activity_type || ""}`)) continue;
    const list = days.get(d) || days.set(d, []).get(d);
    if (!list.some(x => Math.abs(x.at - at) < 180000)) list.push({ id: String(a.id), at, mins }); // two services, one run
  }
  const isRun = s => !isStrength(s) && /^(run|running|)$/i.test(String(s.sport || "")) && !/cross|bike|ride|cycl|swim|walk only|rest|note/i.test(String(s.session_type || ""));
  const closest = (s, d) => (days.get(d) || []).filter(x => !taken.has(x) && !linked.has(x.id))
    .sort((x, y) => Math.abs(x.mins - (num(s.duration_minutes) || x.mins)) - Math.abs(y.mins - (num(s.duration_minutes) || y.mins)))[0];
  const runs = expectedSessions(sessions).filter(isRun), dayKey = s => String(s.session_date).slice(0, 10);
  for (const s of runs) { const e = by.get(String(s.id)); if (e && e.status !== "skipped" && !e.imported_activity_id) { const x = closest(s, dayKey(s)); if (x) taken.add(x); } }
  for (const s of runs) {
    if (by.has(String(s.id)) || String(s.status || "").toLowerCase() === "completed") continue;
    const x = closest(s, dayKey(s));
    if (!x) continue;
    taken.add(x); out.push({ training_session_id: s.id, status: "completed", actual_duration_minutes: x.mins, recorded: true });
  }
  return out;
}

/** Planned / done / changed / skipped / not reported for one week, up to and including `today`. */
export function weekAdherence({ sessions, executions, start, today }) {
  const by = execMap(executions), out = { planned: 0, completed: 0, modified: 0, skipped: 0, unreported: 0, upcoming: 0 };
  for (const s of inWeek(sessions, start)) {
    out.planned += 1;
    const e = by.get(String(s.id)), st = e ? e.status : String(s.status || "").toLowerCase() === "completed" ? "completed" : null;
    if (st === "completed" || st === "modified" || st === "skipped") out[st] += 1;
    else if (String(s.session_date).slice(0, 10) >= today) out.upcoming += 1;
    else out.unreported += 1;
  }
  const due = out.planned - out.upcoming;
  out.due = due;
  out.pct = due ? round((out.completed + out.modified) / due * 100) : null;
  return out;
}

/* ────────────────────────────── roadmap ─────────────────────────────── */

export function roadmap({ phases, today, raceDate = null, raceName = null, goal = null }) {
  const list = (phases || []).map(p => {
    const starts_on = String(p.starts_on).slice(0, 10), ends_on = String(p.ends_on).slice(0, 10);
    const days = daysBetween(starts_on, ends_on) + 1;
    const state = ends_on < today ? "completed" : starts_on > today ? "upcoming" : "current";
    return {
      id: p.id, name: p.name, kind: p.kind, kind_label: PHASE_KINDS[p.kind] || "Other", focus: p.focus || null, starts_on, ends_on, state,
      weeks: Math.max(1, Math.ceil(days / 7)),
      week: state === "current" ? Math.floor(daysBetween(starts_on, today) / 7) + 1 : null,
      milestones: (Array.isArray(p.milestones) ? p.milestones : []).filter(m => m && m.title && m.date).map(m => ({ date: String(m.date).slice(0, 10), title: String(m.title), passed: String(m.date).slice(0, 10) < today })).sort((a, b) => a.date.localeCompare(b.date)),
      progress: state === "completed" ? 1 : state === "upcoming" ? 0 : (daysBetween(starts_on, today) + 1) / days,
      low_minutes: num(p.low_minutes), high_minutes: num(p.high_minutes), anaerobic_minutes: num(p.anaerobic_minutes)
    };
  }).sort((a, b) => a.starts_on.localeCompare(b.starts_on));
  const race = raceDate && String(raceDate).slice(0, 10) >= today
    ? { date: String(raceDate).slice(0, 10), name: raceName || null, days: daysBetween(today, String(raceDate).slice(0, 10)) } : null;
  return { phases: list, current: list.find(p => p.state === "current") || null, next: list.find(p => p.state === "upcoming") || null, race, goal: race ? null : (typeof goal === "string" && goal.trim().slice(0, 80)) || null };
}

/* ────────────────────────────── cups ────────────────────────────────── */

/**
 * The three cups for one week. Capacity is the coach's weekly target for the current phase, or the
 * minutes in the published week when the coach has not set one. Filled is prescribed work done.
 */
export function weekBalance({ sessions, executions, phase = null, start, today = null }) {
  const by = execMap(executions), week = inWeek(sessions, start);
  const planned = { low: 0, high: 0, anaerobic: 0 }, done = { low: 0, high: 0, anaerobic: 0 }, ahead = { low: 0, high: 0, anaerobic: 0 };
  let strengthPlanned = 0, strengthDone = 0, estimated = false, untimed = 0, recorded = 0;
  for (const s of week) {
    const m = sessionMinutes(s), share = doneShare(s, by.get(String(s.id)));
    if (isStrength(s)) { strengthPlanned += 1; if (share > 0) strengthDone += 1; continue; }
    if (!(m.low + m.high + m.anaerobic)) { untimed += 1; continue; }
    estimated = estimated || m.estimated;
    if ((by.get(String(s.id)) || {}).recorded) recorded += 1;
    const e = by.get(String(s.id)), open = today && String(s.session_date).slice(0, 10) === today && !share && !(e && e.status === "skipped");
    for (const k of LEVELS) { planned[k] += m[k]; done[k] += m[k] * share; if (open) ahead[k] += m[k]; }
  }
  const cups = LEVELS.map(k => {
    const target = phase ? num(phase[k + "_minutes"]) : null;
    const capacity = round(target != null ? target : planned[k]);
    const filled = Math.min(capacity, round(done[k]));
    return {
      key: k, capacity, filled,
      // Published sessions that go past the coach's weekly target: said in the detail view, never drawn past full.
      beyond: capacity ? Math.max(0, round(done[k]) - capacity) : 0, published: round(planned[k]), planned: Math.min(capacity || round(planned[k]), round(planned[k])), source: target != null ? "coach" : "week",
      share: capacity ? Math.min(1, filled / capacity) : 0, planned_share: capacity ? Math.min(1, planned[k] / capacity) : 0,
      // What today's workout would add, before it is done. Never past the week's capacity.
      today: round(ahead[k]), today_share: capacity ? Math.min(1, round(done[k] + ahead[k]) / capacity) : 0,
      in_plan: capacity > 0
    };
  });
  return { start, end: addDays(start, 6), cups, strength: { planned: strengthPlanned, done: strengthDone }, estimated, untimed, recorded, has_plan: week.length > 0 };
}

/** What was recorded this week, kept apart from the plan. Heart rate zones only when a watch sent them. */
export function measuredLoad(activities, start, dayOf) {
  const end = addDays(start, 6);
  let minutes = 0, count = 0, km = 0, load = 0, loadCount = 0, low = 0, high = 0, zoneCount = 0;
  const seen = [];
  for (const a of activities || []) {
    const d = dayOf(a.start_date);
    if (!d || d < start || d > end) continue;
    // The same workout can arrive from two services: same start (within 3 minutes) counts once.
    const at = Date.parse(a.start_date);
    if (seen.some(t => Math.abs(t - at) < 180000)) continue;
    seen.push(at);
    count += 1; minutes += (num(a.moving_time_seconds) || 0) / 60; km += (num(a.distance_meters) || 0) / 1000;
    if (num(a.training_load) !== null) { load += num(a.training_load); loadCount += 1; }
    const z = Array.isArray(a.zones) ? a.zones.map(num) : null;
    if (z && z.length >= 3 && z.some(v => v > 0)) { zoneCount += 1; low += ((z[0] || 0) + (z[1] || 0)) / 60; high += z.slice(2).reduce((n, v) => n + (v || 0), 0) / 60; }
  }
  return {
    activities: count, minutes: round(minutes), km: Math.round(km * 10) / 10,
    training_load: loadCount ? round(load) : null, load_activities: loadCount,
    heart_rate: zoneCount ? { low_minutes: round(low), high_minutes: round(high), activities: zoneCount } : null
  };
}

/* ─────────────────────────── weekly summary ─────────────────────────── */

export function weeklySummary({ sessions, executions, activities, readiness, days, acknowledgments, ranges = [], start, dayOf }) {
  const end = addDays(start, 6), has = d => d && d >= start && d <= end;
  const a = weekAdherence({ sessions, executions, start, today: addDays(end, 1) });
  const plannedDays = new Set(inWeek(sessions, start).map(s => String(s.session_date).slice(0, 10)));
  const m = measuredLoad(activities, start, dayOf);
  const activeDays = new Set((activities || []).map(x => dayOf(x.start_date)).filter(has));
  let rest = 0, restKept = 0;
  for (let i = 0; i < 7; i += 1) {
    const d = addDays(start, i);
    if (plannedDays.size && !plannedDays.has(d)) { rest += 1; if (!activeDays.has(d)) restKept += 1; }
  }
  const out = {
    start, end, sessions: a, recorded: { activities: m.activities, minutes: m.minutes, km: m.km },
    checkins: new Set((readiness || []).map(r => String(r.readiness_date).slice(0, 10)).filter(has)).size,
    app_days: new Set((days || []).map(d => String(d).slice(0, 10)).filter(has)).size,
    rest_days: { planned: rest, kept: restKept },
    coach_reviews: (acknowledgments || []).filter(r => has(dayOf(r.created_at))).length,
    on_break: ranges.some(r => r.starts_on <= end && r.ends_on >= start)
  };
  out.has_data = Boolean(a.planned || m.activities || out.checkins || out.coach_reviews);
  out.headline = headline(out);
  return out;
}
function headline(s) {
  const done = s.sessions.completed + s.sessions.modified;
  if (s.on_break) return "A week that included a break. Recovery counts.";
  if (!s.sessions.planned) return s.recorded.activities ? "No sessions were planned. Here is what was recorded." : "A quiet week.";
  if (done === s.sessions.planned) return "Every planned session done.";
  if (done) return `${done} of ${s.sessions.planned} planned sessions done.`;
  if (s.sessions.skipped) return "A lighter week than planned. Your coach can adjust from here.";
  return "No sessions were reported this week.";
}

/* ───────────────────────── notifications ────────────────────────────── */

export const minutesOf = t => { const m = /^(\d{2}):(\d{2})/.exec(String(t || "")); return m && +m[1] < 24 && +m[2] < 60 ? +m[1] * 60 + +m[2] : null; };
export function inQuietHours(minute, from, to) {
  const a = minutesOf(from), b = minutesOf(to);
  if (a === null || b === null || a === b) return false;
  return a < b ? minute >= a && minute < b : minute >= a || minute < b;
}
/** Seconds a reminder may still be delivered: at most `hours`, and never into quiet hours. */
export function pushLifetime(minute, prefs, hours) {
  const q = minutesOf(prefs.quiet_from), left = q === null || prefs.quiet_from === prefs.quiet_to ? 1440 : (q - minute + 1440) % 1440 || 1440;
  return Math.max(60, Math.min(hours * 3600, left * 60));
}
export function validTimezone(tz) {
  if (typeof tz !== "string" || !tz || tz.length > 64) return null;
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return tz; } catch { return null; }
}
export function localClock(nowIso, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
    .formatToParts(new Date(nowIso)).map(x => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) };
}

/** Workouts reported as done that are worth a word, highest first. */
export const WORKOUT_MILESTONES = Object.freeze([1000, 750, 500, 400, 300, 200, 150, 100, 75, 50, 25, 10]);
/** The milestone reached by workouts reported in the last two days, or null. An old one is never announced late. */
export function reachedMilestone({ total, recent }) {
  return WORKOUT_MILESTONES.find(m => total >= m && total - recent < m) || null;
}
/** Today's planned work still to do. Rest and recovery days are not something to be reminded of. */
export function workoutWaiting({ sessions, executions, day }) {
  const training = (sessions || []).filter(s => String(s.session_date).slice(0, 10) === day && !/rest|recovery/i.test(String(s.session_type || "")));
  return weekAdherence({ sessions: training, executions, start: weekStart(day), today: day }).upcoming > 0;
}

/**
 * The scheduled notification due now for one athlete, or null. At most one a day.
 * Fixed wording: seen on a lock screen, so never a workout's details, a health detail or a name.
 */
export function dueNotification({ prefs, clock, checkedIn, workout, milestone = null, onBreak, lastOpenDay }) {
  if (inQuietHours(clock.minute, prefs.quiet_from, prefs.quiet_to)) return null;
  const since = clock.minute - (minutesOf(prefs.remind_at) ?? 420);
  if (since < 0 || since >= 60) return null;
  if (onBreak) return null;                                                        // a break is left in peace
  if (!lastOpenDay || daysBetween(lastOpenDay, clock.day) > 14) return null;       // gone two weeks: stop, do not nag
  const note = (kind, body) => ({ kind, title: "Athlevo", body, url: `/ai?screen=home&note=${kind}`, tag: "engage-daily" });
  if (prefs.weekly_on && weekStart(clock.day) === clock.day) return note("weekly", "Your week in review is ready.");
  if (prefs.milestones_on && milestone) return note("milestone", `You have completed ${milestone} workouts. Well earned.`);
  const checkin = prefs.checkin_on && !checkedIn, train = prefs.workout_on && workout;
  if (checkin && train) return note("checkin", "You have a workout planned today. Check in first, it takes 20 seconds.");
  if (checkin) return note("checkin", "How are you feeling today? Your check-in takes 20 seconds.");
  if (train) return note("workout", "You have a workout planned today. It is ready when you are.");
  return null;
}
export function reviewNotification(count) {
  return { kind: "review", title: "Athlevo", body: count > 1 ? `Your coach reviewed ${count} of your workouts.` : "Your coach reviewed your workout.", url: "/ai?screen=home&note=review", tag: "coach-review" };
}

/* ───────────────────────── retention report ─────────────────────────── */

export const MIN_GROUP = 5;
const pctOf = (n, d) => d ? round(n / d * 100) : null;

/** Staff and test accounts never count as clients. `ids`: accounts the owner listed. */
export function isTestAccount({ id, email, role }, ids = []) {
  if (role && role !== "athlete") return true;
  if (ids.includes(String(id))) return true;
  const [name = "", domain = ""] = String(email || "").trim().toLowerCase().split("@");
  return /(^|\.)(test|example|invalid|localhost)$|^example\.(com|org|net)$/.test(domain) || /\+(test|qa|demo|staging)/.test(name);
}

/** What kind of client someone is today, from their coaching periods alone. */
export function clientKind(enrollments, today) {
  const now = (enrollments || []).filter(e => String(e.period_start).slice(0, 10) <= today && String(e.period_end).slice(0, 10) >= today && e.status !== "ended");
  return now.some(e => e.is_trial !== true) ? "paying" : now.length ? "trial" : "free";
}

const median = list => { const s = list.slice().sort((a, b) => a - b), i = s.length >> 1; return s.length ? (s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2) : null; };
const hours = (a, b) => (Date.parse(b) - Date.parse(a)) / 3600000;

/**
 * How soon coaching felt personal: from being given a coach to that coach's first message or review
 * (people assigned since `from`), and from an athlete's message to the reply.
 */
export function coachResponse(athletes, from) {
  const first = [], replies = []; let waiting = 0, unanswered = 0;
  for (const a of athletes) {
    const msgs = a.messages.slice().sort((x, y) => String(x.created_at).localeCompare(String(y.created_at)));
    if (a.assigned_at && String(a.assigned_at).slice(0, 10) >= from) {
      const hit = [...msgs.filter(m => m.sender_role === "coach"), ...a.acks].map(x => x.created_at).filter(t => Date.parse(t) >= Date.parse(a.assigned_at)).sort((x, y) => Date.parse(x) - Date.parse(y))[0];
      if (hit) first.push(hours(a.assigned_at, hit)); else waiting += 1;
    }
    let asked = null;
    for (const m of msgs) {
      if (m.sender_role === "athlete") asked = asked || m.created_at;
      else if (asked) { if (asked.slice(0, 10) >= from) replies.push(hours(asked, m.created_at)); asked = null; }
    }
    if (asked && asked.slice(0, 10) >= from) unanswered += 1;
  }
  const h = v => v === null ? null : Math.round(v * 10) / 10;
  return { first_contact_hours: h(median(first)), first_contact_athletes: first.length, first_contact_waiting: waiting, reply_hours: h(median(replies)), replies: replies.length, unanswered };
}

/**
 * Engagement over the last `span` days for a set of athletes, and how it lined up with renewals.
 * A comparison, never proof: groups under MIN_GROUP people show no rate.
 */
export function engagementReport({ athletes, today, span = 28, periodDays = 90 }) {
  const from = addDays(today, -(span - 1)), week = addDays(today, -6), n = athletes.length;
  const keys = (rows, f) => new Set(rows.map(f).filter(Boolean).map(d => String(d).slice(0, 10)));
  const daily = [];
  const per = athletes.map(a => ({ a, open: keys(a.days, d => d), touch: keys(a.engaged || a.days, d => d), check: keys(a.readiness, r => r.readiness_date) }));
  for (let d = from; d <= today; d = addDays(d, 1)) daily.push({ day: d, active: per.filter(p => p.open.has(d)).length, checkins: per.filter(p => p.check.has(d)).length });
  const total = { due: 0, done: 0, reports: 0, reviewed: 0, acks: 0, seen: 0, messages: 0 };
  const rows = per.map(({ a, open, check, touch }) => {
    const active = [...open].filter(d => d >= from && d <= today).length, checks = [...check].filter(d => d >= from && d <= today).length;
    let due = 0, done = 0;
    for (let s = weekStart(from); s <= today; s = addDays(s, 7)) {
      const w = weekAdherence({ sessions: a.sessions.filter(x => String(x.session_date).slice(0, 10) >= from), executions: a.executions, start: s, today });
      due += w.due; done += w.completed + w.modified;
    }
    const acks = a.acks.filter(x => String(x.created_at).slice(0, 10) >= from);
    const reports = a.executions.filter(x => String(x.updated_at || x.completed_at).slice(0, 10) >= from);
    const messages = a.messages.filter(m => m.sender_role === "coach" && String(m.created_at).slice(0, 10) >= from).length;
    const reviewed = reports.filter(r => a.reviewed.has(String(r.training_session_id || r.id))).length;
    total.due += due; total.done += done; total.acks += acks.filter(x => x.ack).length; total.seen += acks.filter(x => x.seen_at).length;
    total.reports += reports.length; total.reviewed += reviewed; total.messages += messages;
    const last = [...open].sort().pop() || null;
    return { id: a.id, name: a.name, active_days: active, checkins: checks, adherence: pctOf(done, due), due, done, reports: reports.length, reviewed, coach_messages: messages, last_open: last, on_break: a.ranges.some(r => within(today, r)), streak: computeStreak({ days: [...touch], today, ranges: a.ranges }).current, kind: clientKind(a.enrollments, today) };
  });
  const ackTotal = athletes.reduce((k, a) => k + a.acks.filter(x => String(x.created_at).slice(0, 10) >= from).length, 0);
  return {
    today, span, athletes: n, daily,
    now: {
      daily_active: daily[daily.length - 1].active, weekly_active: per.filter(p => [...p.open].some(d => d >= week && d <= today)).length,
      average_daily: n ? Math.round(daily.slice(-7).reduce((k, d) => k + d.active, 0) / 7 * 10) / 10 : 0,
      checkin_athletes: per.filter(p => [...p.check].some(d => d >= week && d <= today)).length,
      adherence: pctOf(total.done, total.due), sessions_due: total.due, sessions_done: total.done,
      reports: total.reports, reviewed: total.reviewed, acknowledged: total.acks, reviews_seen: total.seen, reviews: ackTotal, coach_messages: total.messages
    },
    // Who they are: a trial or a free account that opens the app is not a client who stayed.
    kinds: ["paying", "trial", "free"].map(k => { const g = rows.filter(r => r.kind === k), d = g.reduce((n, r) => n + r.due, 0); return { kind: k, athletes: g.length, active: g.filter(r => r.last_open && r.last_open >= week).length, checked_in: g.filter(r => r.checkins).length, adherence: pctOf(g.reduce((n, r) => n + r.done, 0), d) }; }),
    contact: coachResponse(athletes, from),
    rows: rows.sort((x, y) => x.active_days - y.active_days || x.name.localeCompare(y.name)),
    renewals: renewalOutcomes(athletes, today, periodDays)
  };
}

/** Coaching periods that ended recently: did another begin, by how engaged the athlete was at the end? */
export function renewalOutcomes(athletes, today, periodDays) {
  const since = addDays(today, -periodDays), out = [];
  for (const a of athletes) {
    const list = (a.enrollments || []).filter(e => e.period_start && e.period_end && e.is_trial !== true).sort((x, y) => String(x.period_start).localeCompare(String(y.period_start)));
    const firstDay = [...a.days].map(d => String(d).slice(0, 10)).sort()[0] || null;
    list.forEach((e, i) => {
      const end = String(e.period_end).slice(0, 10), start = String(e.period_start).slice(0, 10);
      if (end < since || end >= today) return;
      const renewed = Boolean(list[i + 1]) || e.renewal_status === "renewed";
      // Still inside the two weeks in which people normally pay late: too early to call.
      if (!renewed && e.renewal_status !== "not_renewing" && daysBetween(end, today) < 14) return;
      const from = [addDays(end, -27), start].sort().pop();
      // Opens were only recorded from some day on; a period mostly before that says nothing.
      if (!firstDay || firstDay > addDays(from, 7)) { out.push({ renewed, first: i === 0, perWeek: null }); return; }
      const len = daysBetween(from, end) + 1, open = new Set(a.days.map(d => String(d).slice(0, 10)).filter(d => d >= from && d <= end)).size;
      out.push({ renewed, first: i === 0, perWeek: open / len * 7 });
    });
  }
  const group = rows => ({ periods: rows.length, renewed: rows.filter(r => r.renewed).length, rate: rows.length >= MIN_GROUP ? pctOf(rows.filter(r => r.renewed).length, rows.length) : null });
  return {
    since, minimum: MIN_GROUP, all: group(out), first_to_second: group(out.filter(r => r.first)), later: group(out.filter(r => !r.first)),
    engaged: group(out.filter(r => r.perWeek !== null && r.perWeek >= 4)), less_engaged: group(out.filter(r => r.perWeek !== null && r.perWeek < 4)),
    not_measured: out.filter(r => r.perWeek === null).length
  };
}
