/*
 * ═════════════════════════════════════════════════════════════════════════════
 *  Athlevo Athlete Assessment Report — pure core (no I/O)
 * ═════════════════════════════════════════════════════════════════════════════
 *
 *  The API loads rows with the service role and passes them in here. Nothing in
 *  this file reads a database, calls a model or trusts a client-supplied number.
 *
 *  Rules this file enforces:
 *   • The Athlevo Score is COPIED from the stored athlevo_score_history snapshot.
 *     Nothing here (and nothing the AI returns) computes, adjusts or invents it.
 *   • Every statement carries one label: measured · reported · estimated · coach · ai · suggested · unavailable.
 *   • Missing information is "unavailable", never filled in.
 *   • AI text is checked: it must cite evidence ids and may not contain a number
 *     that is not in that evidence (or in the coach-confirmable recommendation).
 *   • A report is only publishable when the coach has reviewed every section.
 */

import { isRunRow, isStrengthRow } from "./sportClassification.js";
import { askMessage } from "./trainingEngine.js";

export const ASSESSMENT_SCHEMA_VERSION = 1;
export const SCORE_STALE_DAYS = 7;
export const MAX_GENERATIONS_PER_DAY = 3;
export const ASSESSMENT_TZ_OFFSET_MIN = 8 * 60; // Asia/Manila (the app's activity timezone)

export const LABELS = Object.freeze({
  measured: "Measured",
  reported: "Athlete's answer",
  estimated: "Estimated",
  coach: "Coach observation",
  ai: "AI-assisted",
  suggested: "Suggested",
  unavailable: "Unavailable"
});

export const SECTIONS = Object.freeze([
  { key: "background", title: "Athlete background and goals" },
  { key: "score", title: "Current Athlevo Score" },
  { key: "history", title: "Performance history" },
  { key: "fitness", title: "Current fitness level" },
  { key: "load", title: "Training volume, frequency and consistency" },
  { key: "endurance", title: "Aerobic and endurance development" },
  { key: "strengths", title: "Strengths and areas for improvement" },
  { key: "lifestyle", title: "Recovery, injury and lifestyle" },
  { key: "phase", title: "Recommended training phase" },
  { key: "strategy", title: "Individualized training strategy" },
  { key: "workload", title: "Recommended training frequency and workload" },
  { key: "milestones", title: "Progression milestones" },
  { key: "first_week", title: "First week's objectives" },
  { key: "message", title: "Coach's personalized message" }
]);

export const PHASES = Object.freeze({
  base: "Base",
  build: "Build",
  specific: "Race-specific",
  peak: "Peak",
  taper: "Taper",
  recovery: "Recovery",
  maintenance: "Maintenance",
  return: "Return to training"
});

export const MILESTONE_METRICS = Object.freeze({
  score_overall: "Athlevo Score",
  weekly_km_avg: "Average weekly distance (km)",
  longest_run_km: "Longest run (km)",
  runs_per_week: "Runs per week"
});

const COMPONENT_LABELS = Object.freeze({
  aerobic: "Aerobic Base",
  threshold: "Threshold Capacity",
  speed: "Speed / Top-End",
  durability: "Durability",
  consistency: "Consistency",
  level: "Current Running Level"
});
const COMPONENT_ORDER = ["aerobic", "threshold", "durability", "consistency", "speed", "level"];

/* Consultation fields (schema v1). Every field is optional; blank = unavailable. */
export const CONSULTATION_FIELDS = Object.freeze([
  { key: "goal_race", label: "Next target race", group: "Goals", max: 160 },
  { key: "goal_date", label: "Target race date", group: "Goals", max: 10, kind: "date" },
  { key: "goal_time", label: "Target time", group: "Goals", max: 40 },
  { key: "goal_notes", label: "Goal and priorities", group: "Goals", max: 600, long: true },
  { key: "motivation", label: "Why this goal matters to them", group: "Goals", max: 600, long: true },
  { key: "last_race_result", label: "Most recent race and how it went", group: "Goals", max: 600, long: true },
  { key: "injury_history", label: "Injury and niggle history", group: "Recovery and health", max: 600, long: true },
  { key: "current_pain", label: "Current pain or limitations", group: "Recovery and health", max: 400, long: true },
  { key: "sleep", label: "Typical sleep", group: "Recovery and health", max: 120 },
  { key: "stress", label: "Typical stress level", group: "Recovery and health", max: 120 },
  { key: "work_schedule", label: "Work or study schedule", group: "Lifestyle", max: 300, long: true },
  { key: "training_windows", label: "Available training windows", group: "Lifestyle", max: 300, long: true },
  { key: "nutrition", label: "Nutrition and fueling", group: "Lifestyle", max: 400, long: true },
  { key: "body_weight_change", label: "Recent weight or body-composition change", group: "Lifestyle", max: 300, long: true },
  { key: "conditions", label: "Terrain, heat and shoes", group: "Lifestyle", max: 300, long: true },
  { key: "weekly_km", label: "Running in a normal week now (km)", group: "Training history", max: 20 },
  { key: "experience_years", label: "Years of running", group: "Training history", max: 20 },
  { key: "volume_change", label: "Reason for recent volume changes", group: "Training history", max: 600, long: true },
  { key: "run_structure", label: "How runs are structured (doubles, easy running)", group: "Training history", max: 400, long: true },
  { key: "strength_history", label: "Strength and mobility history", group: "Training history", max: 400, long: true },
  { key: "max_hr", label: "Known max heart rate", group: "Testing", max: 20 },
  { key: "resting_hr", label: "Known resting heart rate", group: "Testing", max: 20 },
  { key: "testing_notes", label: "Lab, lactate or field testing", group: "Testing", max: 400, long: true },
  { key: "obs_technique", label: "Technique", group: "Coach observations", max: 600, long: true },
  { key: "obs_pacing", label: "Pacing discipline", group: "Coach observations", max: 600, long: true },
  { key: "obs_response", label: "Response to hard sessions", group: "Coach observations", max: 600, long: true },
  { key: "first_week", label: "What the first week is for", group: "First week", max: 600, long: true }
]);

/* ───────────────────────────── small helpers ──────────────────────────────── */

const num = v => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const round1 = n => Math.round(n * 10) / 10;
const clean = (v, max) => {
  if (typeof v !== "string") return null;
  const t = v.replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : null;
};

function localDay(ts, offsetMin = ASSESSMENT_TZ_OFFSET_MIN) {
  const ms = typeof ts === "number" ? ts : Date.parse(ts);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms + offsetMin * 60000).toISOString().slice(0, 10);
}
function weekStartOf(dayKey) {
  const d = new Date(dayKey + "T00:00:00Z");
  const offset = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - offset);
  return d.toISOString().slice(0, 10);
}
function addDays(dayKey, n) {
  const d = new Date(dayKey + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function daysBetween(a, b) {
  return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000);
}
function fmtDate(dayKey) {
  if (!dayKey) return null;
  const d = new Date(String(dayKey).slice(0, 10) + "T00:00:00Z");
  if (Number.isNaN(d.getTime())) return String(dayKey);
  return d.toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}
function fmtDuration(seconds) {
  const s = Math.round(num(seconds) || 0);
  if (!s) return null;
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const mm = String(m).padStart(h ? 2 : 1, "0"), ss = String(r).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}
function fmtPace(secPerKm) {
  if (!(secPerKm > 0)) return null;
  const t = Math.round(secPerKm);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}/km`;
}
function raceDistanceLabel(meters) {
  const m = num(meters);
  if (!m) return "Race";
  const near = (x, tol) => Math.abs(m - x) <= tol;
  if (near(5000, 250)) return "5K";
  if (near(10000, 400)) return "10K";
  if (near(21097, 600)) return "Half marathon";
  if (near(42195, 900)) return "Marathon";
  return `${round1(m / 1000)} km`;
}

/* ─────────────────── activity de-duplication (mirrors js/trends.js) ───────── */

function near(x, y, tol) {
  x = Number(x); y = Number(y);
  if (!(x > 0) || !(y > 0)) return false;
  return Math.abs(x - y) / Math.max(x, y) <= tol;
}
function sameActivity(a, b) {
  if (a.providerKey && b.providerKey && a.providerKey === b.providerKey) return true;
  if (!Number.isFinite(a.t) || !Number.isFinite(b.t)) return false;
  const distOk = near(a.km, b.km, 0.05);
  const durOk = !(a.min > 0 && b.min > 0) || near(a.min, b.min, 0.12);
  return Math.abs(a.t - b.t) <= 15 * 60000 && distOk && durOk;
}
const SOURCE_RANK = { intervals: 0, garmin: 1, coros: 1, polar: 1, suunto: 1, strava: 2 };

export function dedupeActivities(rows) {
  const items = (Array.isArray(rows) ? rows : []).map(r => {
    const t = Date.parse(r.start_date);
    return {
      t,
      day: localDay(t),
      km: (num(r.distance_meters) || 0) / 1000,
      min: (num(r.moving_time_seconds) || 0) / 60,
      hr: num(r.average_heartrate),
      source: String(r.source || ""),
      providerKey: r.source && r.external_activity_id ? `${r.source}:${r.external_activity_id}` : null,
      isRun: isRunRow(r),
      isStrength: isStrengthRow(r)
    };
  }).filter(i => Number.isFinite(i.t));
  items.sort((x, y) => (SOURCE_RANK[x.source] ?? 3) - (SOURCE_RANK[y.source] ?? 3) || x.t - y.t);
  const kept = [];
  items.forEach(it => { if (!kept.some(k => sameActivity(it, k))) kept.push(it); });
  return kept.sort((x, y) => x.t - y.t);
}

/* ───────────────────────────── evidence builder ───────────────────────────── */

function emptyFacts() {
  const facts = {};
  const add = (id, label, name, value, extra = {}) => {
    if (value === null || value === undefined || value === "") return;
    facts[id] = { id, label, name, value, ...extra };
  };
  return { facts, add };
}

export function missingConsultation(answers) {
  const a = answers && typeof answers === "object" ? answers : {};
  return CONSULTATION_FIELDS.filter(f => !clean(a[f.key], f.max)).map(f => ({ key: f.key, label: f.label, group: f.group }));
}

export function sanitizeConsultationInput(input) {
  const body = input && typeof input === "object" ? input : {};
  const src = body.answers && typeof body.answers === "object" ? body.answers : {};
  const answers = {};
  for (const f of CONSULTATION_FIELDS) {
    const v = clean(src[f.key], f.max);
    if (!v) continue;
    if (f.kind === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(v)) continue;
    answers[f.key] = v;
  }
  const rawNotes = typeof body.free_notes === "string" ? body.free_notes.trim().slice(0, 4000) : "";
  const consulted = typeof body.consulted_at === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.consulted_at)
    ? body.consulted_at : null;
  return { answers, free_notes: rawNotes || null, consulted_at: consulted };
}

/*
 * Build the evidence packet. Inputs are plain rows:
 *   profile, consultation {answers, free_notes, consulted_at}, activities[], raceResults[], scoreRows[] (any order), now
 */
export function buildEvidence({ profile, consultation, activities, raceResults, scoreRows, now } = {}) {
  const nowMs = now instanceof Date ? now.getTime() : (typeof now === "number" ? now : Date.now());
  const today = localDay(nowMs);
  const { facts, add } = emptyFacts();
  const p = profile && typeof profile === "object" ? profile : {};

  /* — onboarding (athlete reported) — */
  add("ev.profile.sport", "measured", "Primary sport", clean(p.primary_sport, 40), { source: "onboarding" });
  add("ev.profile.experience_years", "measured", "Years of experience", num(p.experience_years), { unit: "years", source: "onboarding" });
  add("ev.profile.age", "measured", "Age", num(p.age), { source: "onboarding" });
  add("ev.profile.sex", "measured", "Sex", clean(p.sex, 20), { source: "onboarding" });
  add("ev.profile.height_cm", "measured", "Height", num(p.height), { unit: "cm", source: "onboarding" });
  add("ev.profile.weight_kg", "measured", "Weight", num(p.weight), { unit: "kg", source: "onboarding" });
  add("ev.profile.goal", "measured", "Onboarding goal", clean(p.goal, 160), { source: "onboarding" });
  add("ev.profile.target_race", "measured", "Onboarding target race", clean(p.target_race, 160), { source: "onboarding" });
  add("ev.profile.race_date", "measured", "Onboarding race date", clean(p.race_date, 10), { source: "onboarding" });
  add("ev.profile.target_time", "measured", "Onboarding target time", clean(p.target_time, 40), { source: "onboarding" });
  add("ev.profile.weekly_distance_km", "measured", "Reported weekly distance", num(p.weekly_distance), { unit: "km", source: "onboarding" });
  add("ev.profile.weekly_hours", "measured", "Reported weekly hours", num(p.weekly_hours), { unit: "h", source: "onboarding" });
  add("ev.profile.available_days", "measured", "Days available to train", num(p.available_days), { source: "onboarding" });
  add("ev.profile.injury_history", "measured", "Reported injury history", clean(p.injury_history, 300), { source: "onboarding" });
  add("ev.profile.preferred_time", "measured", "Preferred training time", clean(p.preferred_training_time, 60), { source: "onboarding" });
  const raceDate = clean(p.race_date, 10);
  const raceInPast = Boolean(raceDate && /^\d{4}-\d{2}-\d{2}$/.test(raceDate) && raceDate < today);

  /* — consultation (coach) — */
  const answers = consultation && consultation.answers && typeof consultation.answers === "object" ? consultation.answers : {};
  const filled = [];
  for (const f of CONSULTATION_FIELDS) {
    const v = clean(answers[f.key], f.max);
    if (v) { filled.push(f.key); add(`ev.consult.${f.key}`, "coach", f.label, v, { source: "consultation" }); }
  }
  const freeNotes = consultation && typeof consultation.free_notes === "string" ? consultation.free_notes.trim().slice(0, 4000) : "";
  if (freeNotes) add("ev.consult.free_notes", "coach", "Consultation notes", freeNotes, { source: "consultation" });

  /* — Athlevo Score: the STORED snapshot, never recomputed — */
  const rows = (Array.isArray(scoreRows) ? scoreRows : []).filter(r => r && r.score_date)
    .sort((a, b) => String(b.score_date).localeCompare(String(a.score_date)));
  const latestRow = rows[0] || null;
  const latestValid = rows.find(r => num(r.overall_score) != null) || null;
  let score;
  if (!latestRow) {
    score = { status: "unavailable", reason: "No Athlevo Score snapshot has been saved yet. The score is saved when the athlete opens the app." };
  } else {
    const snap = latestValid || latestRow;
    const snapDay = String(snap.score_date).slice(0, 10);
    const ageDays = Math.max(0, daysBetween(snapDay, today));
    const cs = snap.component_scores && typeof snap.component_scores === "object" ? snap.component_scores : {};
    const st = snap.component_statuses && typeof snap.component_statuses === "object" ? snap.component_statuses : {};
    const components = COMPONENT_ORDER.map(k => {
      const valid = st[k] === "valid" && num(cs[k]) != null;
      return { key: k, label: COMPONENT_LABELS[k], score: valid ? num(cs[k]) : null, status: valid ? "valid" : "building" };
    });
    const valids = rows.filter(r => num(r.overall_score) != null);
    const firstValid = valids.length ? valids[valids.length - 1] : null;
    const monthly = {};
    valids.forEach(r => {
      const m = String(r.score_date).slice(0, 7);
      (monthly[m] = monthly[m] || []).push(num(r.overall_score));
    });
    score = {
      status: latestValid ? "valid" : "building",
      overall: latestValid ? num(latestValid.overall_score) : null,
      data_coverage: snap.data_coverage || null,
      snapshot_date: snapDay,
      age_days: ageDays,
      stale: ageDays > SCORE_STALE_DAYS,
      model_version: snap.model_version || null,
      change_from_previous: num(snap.change_from_previous),
      components,
      first_valid: firstValid ? { date: String(firstValid.score_date).slice(0, 10), score: num(firstValid.overall_score) } : null,
      monthly: Object.keys(monthly).sort().map(m => ({ month: m, avg: Math.round(monthly[m].reduce((a, b) => a + b, 0) / monthly[m].length), snapshots: monthly[m].length })),
      snapshots: valids.length
    };
    if (latestValid) add("ev.score.overall", "estimated", "Athlevo Score", score.overall, { source: "athlevo_score_history", date: snapDay });
    components.forEach(c => { if (c.score != null) add(`ev.score.${c.key}`, "estimated", c.label, c.score, { source: "athlevo_score_history", date: snapDay }); });
  }

  /* — activities (measured, de-duplicated) — */
  const items = dedupeActivities(activities);
  const runs = items.filter(i => i.isRun && i.km > 0);
  const strength = items.filter(i => i.isStrength);
  const thisWeek = weekStartOf(today);
  const weekRows = [];
  for (let i = 12; i >= 1; i -= 1) {
    const start = addDays(thisWeek, -7 * i), end = addDays(start, 6);
    const inWeek = runs.filter(r => r.day >= start && r.day <= end);
    const str = strength.filter(r => r.day >= start && r.day <= end);
    weekRows.push({ week_start: start, km: round1(inWeek.reduce((s, r) => s + r.km, 0)), runs: inWeek.length, strength: str.length });
  }
  const last4 = weekRows.slice(-4), last8 = weekRows.slice(-8);
  const sum = (arr, f) => arr.reduce((s, x) => s + f(x), 0);
  const eightStart = addDays(thisWeek, -56);
  const runs8 = runs.filter(r => r.day >= eightStart && r.day < thisWeek);
  const hasRecent = runs.some(r => r.day >= addDays(thisWeek, -84));
  const running = {
    has_recent_runs: hasRecent,
    first_activity: items.length ? items[0].day : null,
    last_activity: items.length ? items[items.length - 1].day : null,
    total_runs_recorded: runs.length,
    weeks: weekRows,
    avg_weekly_km_4w: round1(sum(last4, w => w.km) / 4),
    avg_runs_per_week_4w: round1(sum(last4, w => w.runs) / 4),
    peak_week_km_12w: weekRows.reduce((m, w) => Math.max(m, w.km), 0),
    peak_week_start: (weekRows.slice().sort((a, b) => b.km - a.km)[0] || {}).week_start || null,
    weeks_with_running_12w: weekRows.filter(w => w.runs > 0).length,
    weeks_with_3plus_runs_12w: weekRows.filter(w => w.runs >= 3).length,
    longest_run_km_8w: runs8.length ? round1(Math.max(...runs8.map(r => r.km))) : 0,
    long_runs_16k_8w: runs8.filter(r => r.km >= 16).length,
    strength_per_week_8w: round1(sum(last8, w => w.strength) / 8),
    hr_coverage_8w: runs8.length ? Math.round((runs8.filter(r => r.hr != null).length / runs8.length) * 100) : null,
    avg_run_hr_8w: (() => { const h = runs8.filter(r => r.hr != null); return h.length ? Math.round(h.reduce((s, r) => s + r.hr, 0) / h.length) : null; })()
  };
  if (hasRecent) {
    add("ev.run.avg_weekly_km_4w", "measured", "Average weekly distance (last 4 full weeks)", running.avg_weekly_km_4w, { unit: "km" });
    add("ev.run.avg_runs_per_week_4w", "measured", "Runs per week (last 4 full weeks)", running.avg_runs_per_week_4w);
    add("ev.run.peak_week_km_12w", "measured", "Highest week in the last 12 (distance)", running.peak_week_km_12w, { unit: "km", date: running.peak_week_start });
    add("ev.run.weeks_with_running_12w", "measured", "Weeks with running (last 12)", running.weeks_with_running_12w, { unit: "of 12" });
    add("ev.run.weeks_with_3plus_runs_12w", "measured", "Weeks with 3 or more runs (last 12)", running.weeks_with_3plus_runs_12w, { unit: "of 12" });
    add("ev.run.longest_run_km_8w", "measured", "Longest run (last 8 weeks)", running.longest_run_km_8w, { unit: "km" });
    add("ev.run.long_runs_16k_8w", "measured", "Runs of 16 km or more (last 8 weeks)", running.long_runs_16k_8w);
    add("ev.run.strength_per_week_8w", "measured", "Strength sessions per week (last 8 weeks)", running.strength_per_week_8w);
    if (running.hr_coverage_8w != null) add("ev.run.hr_coverage_8w", "measured", "Runs with heart-rate data (last 8 weeks)", running.hr_coverage_8w, { unit: "%" });
    if (running.avg_run_hr_8w != null) add("ev.run.avg_run_hr_8w", "measured", "Average run heart rate (last 8 weeks)", running.avg_run_hr_8w, { unit: "bpm" });
  }
  add("ev.run.total_runs", "measured", "Runs recorded", running.total_runs_recorded);
  add("ev.run.first_activity", "measured", "First recorded activity", running.first_activity);

  /* — races (measured) — */
  const races = (Array.isArray(raceResults) ? raceResults : [])
    .filter(r => r && r.race_date && num(r.distance_meters) && num(r.duration_seconds))
    .sort((a, b) => String(b.race_date).localeCompare(String(a.race_date)))
    .slice(0, 6)
    .map((r, i) => {
      const meters = num(r.distance_meters), secs = num(r.duration_seconds);
      return {
        id: `ev.race.${i + 1}`,
        date: String(r.race_date).slice(0, 10),
        type: r.race_type || null,
        distance_label: raceDistanceLabel(meters),
        time: fmtDuration(secs),
        pace: fmtPace(secs / (meters / 1000))
      };
    });
  races.forEach(r => add(r.id, "measured", `${r.distance_label} race, ${fmtDate(r.date)}`, r.time, { pace: r.pace, date: r.date }));

  return {
    schema_version: ASSESSMENT_SCHEMA_VERSION,
    generated_at: new Date(nowMs).toISOString(),
    today,
    facts,
    score,
    running,
    races,
    profile_flags: { race_in_past: raceInPast, race_date: raceDate || null },
    consultation: {
      consulted_at: consultation && consultation.consulted_at ? String(consultation.consulted_at).slice(0, 10) : null,
      filled,
      missing: missingConsultation(answers)
    }
  };
}

/* ───────────────────────────── deterministic draft ────────────────────────── */

let _seq = 0;
const itemId = (section, n) => `${section}.${n}`;

function text(section, n, label, textValue, evidence = []) {
  return { id: itemId(section, n), kind: "text", label, text: textValue, evidence };
}
function stat(section, n, label, name, value, unit, evidence = [], sub) {
  const s = { id: itemId(section, n), kind: "stat", label, name, value, unit: unit || null, evidence };
  if (sub) s.sub = sub;
  return s;
}
function unavailable(section, n, what, hint) {
  // The hint is for the coach only; the athlete view strips it.
  return { id: itemId(section, n), kind: "text", label: "unavailable", text: `${what}: Unavailable.`, hint: hint || null, evidence: [] };
}

export function emptyEngine() {
  return {
    schema_version: 1,
    phase: { value: null, label: null },
    runs_per_week: { min: null, max: null },
    weekly_km: { min: null, max: null },
    strength_sessions: { min: null, max: null },
    long_run_km: null,
    milestones: [],
    confirmed: false
  };
}

export function buildDraft(evidence) {
  const ev = evidence;
  const f = ev.facts;
  const c = ev.consultation;
  const sections = SECTIONS.map(s => ({ key: s.key, title: s.title, reviewed: false, items: [] }));
  const by = key => sections.find(s => s.key === key);

  /* background */
  {
    const s = by("background").items;
    let n = 1;
    const bits = [];
    if (f["ev.profile.age"]) bits.push(`${f["ev.profile.age"].value} years old`);
    if (f["ev.profile.sex"]) bits.push(String(f["ev.profile.sex"].value).toLowerCase());
    if (bits.length) s.push(text("background", n++, "reported", `Athlete profile: ${bits.join(", ")}.`, ["ev.profile.age", "ev.profile.sex"].filter(i => f[i])));
    if (f["ev.profile.experience_years"]) s.push(stat("background", n++, "reported", "Running experience", f["ev.profile.experience_years"].value, "years", ["ev.profile.experience_years"]));
    if (f["ev.profile.height_cm"] && f["ev.profile.weight_kg"]) s.push(text("background", n++, "reported", `Height ${f["ev.profile.height_cm"].value} cm, weight ${f["ev.profile.weight_kg"].value} kg (onboarding).`, ["ev.profile.height_cm", "ev.profile.weight_kg"]));
    if (c.filled.includes("goal_race") || c.filled.includes("goal_notes")) {
      const parts = [f["ev.consult.goal_race"] && f["ev.consult.goal_race"].value,
        f["ev.consult.goal_date"] && fmtDate(f["ev.consult.goal_date"].value),
        f["ev.consult.goal_time"] && `target ${f["ev.consult.goal_time"].value}`].filter(Boolean);
      if (parts.length) s.push(text("background", n++, "coach", `Current goal: ${parts.join(", ")}.`, ["ev.consult.goal_race", "ev.consult.goal_date", "ev.consult.goal_time"].filter(i => f[i])));
      if (f["ev.consult.goal_notes"]) s.push(text("background", n++, "coach", f["ev.consult.goal_notes"].value, ["ev.consult.goal_notes"]));
    } else {
      s.push(unavailable("background", n++, "Current goal", "record it in the consultation"));
    }
    if (f["ev.consult.motivation"]) s.push(text("background", n++, "coach", `Why it matters: ${f["ev.consult.motivation"].value}`, ["ev.consult.motivation"]));
    if (f["ev.profile.goal"]) {
      const past = ev.profile_flags.race_in_past;
      s.push(text("background", n++, "reported", `Onboarding goal: ${f["ev.profile.goal"].value}${f["ev.profile.race_date"] ? `, race date ${fmtDate(f["ev.profile.race_date"].value)}${past ? " (this date has passed)" : ""}` : ""}.`,
        ["ev.profile.goal", "ev.profile.race_date"].filter(i => f[i])));
    }
  }

  /* history */
  {
    const s = by("history").items;
    let n = 1;
    if (ev.races.length) {
      ev.races.slice(0, 4).forEach(r => s.push(stat("history", n++, "measured", `${r.distance_label} race`, r.time, null, [r.id], `${fmtDate(r.date)}${r.pace ? ` · ${r.pace}` : ""}`)));
    } else s.push(unavailable("history", n++, "Race results", "no confirmed races"));
    if (f["ev.consult.last_race_result"]) s.push(text("history", n++, "coach", f["ev.consult.last_race_result"].value, ["ev.consult.last_race_result"]));
    if (ev.score.first_valid && ev.score.status === "valid") {
      const fv = ev.score.first_valid;
      s.push(text("history", n++, "estimated", `Athlevo Score history: first score ${fv.score} on ${fmtDate(fv.date)}, latest ${ev.score.overall} on ${fmtDate(ev.score.snapshot_date)} across ${ev.score.snapshots} saved snapshots.`, ["ev.score.overall"]));
      if (ev.score.monthly.length > 1) s.push({ id: itemId("history", n++), kind: "series", label: "estimated", name: "Athlevo Score by month (average)", unit: null, points: ev.score.monthly.map(m => ({ label: m.month.slice(5) + "/" + m.month.slice(2, 4), value: m.avg })), evidence: ["ev.score.overall"] });
    } else s.push(unavailable("history", n++, "Athlevo Score history", "no valid score snapshot yet"));
    if (f["ev.run.first_activity"]) s.push(text("history", n++, "measured", `Training data recorded since ${fmtDate(f["ev.run.first_activity"].value)}; ${f["ev.run.total_runs"] ? f["ev.run.total_runs"].value : 0} runs after removing duplicates.`, ["ev.run.first_activity", "ev.run.total_runs"].filter(i => f[i])));
  }

  /* fitness */
  {
    const s = by("fitness").items;
    let n = 1;
    const level = ev.score.components && ev.score.components.find(x => x.key === "level");
    if (level && level.score != null) s.push(stat("fitness", n++, "estimated", "Current Running Level", level.score, "of 100", ["ev.score.level"], "From the Athlevo Score model"));
    else s.push(unavailable("fitness", n++, "Current Running Level", "needs a recent race or time trial"));
    if (f["ev.consult.max_hr"]) s.push(text("fitness", n++, "coach", `Max heart rate: ${f["ev.consult.max_hr"].value}${f["ev.consult.resting_hr"] ? `, resting ${f["ev.consult.resting_hr"].value}` : ""}.`, ["ev.consult.max_hr", "ev.consult.resting_hr"].filter(i => f[i])));
    if (f["ev.consult.testing_notes"]) s.push(text("fitness", n++, "coach", f["ev.consult.testing_notes"].value, ["ev.consult.testing_notes"]));
    s.push(unavailable("fitness", n++, "Training paces", "not stored with the Athlevo Score"));
  }

  /* load */
  {
    const s = by("load").items;
    let n = 1;
    if (ev.running.has_recent_runs) {
      s.push(stat("load", n++, "measured", "Weekly distance (last 4 full weeks)", ev.running.avg_weekly_km_4w, "km", ["ev.run.avg_weekly_km_4w"], "Average"));
      s.push(stat("load", n++, "measured", "Runs per week (last 4 full weeks)", ev.running.avg_runs_per_week_4w, null, ["ev.run.avg_runs_per_week_4w"], "Average"));
      s.push(stat("load", n++, "measured", "Highest week (last 12)", ev.running.peak_week_km_12w, "km", ["ev.run.peak_week_km_12w"], fmtDate(ev.running.peak_week_start) ? `Week of ${fmtDate(ev.running.peak_week_start)}` : null));
      s.push(stat("load", n++, "measured", "Consistency (last 12 weeks)", ev.running.weeks_with_3plus_runs_12w, "of 12 weeks", ["ev.run.weeks_with_3plus_runs_12w"], "Weeks with 3 or more runs"));
      s.push(stat("load", n++, "measured", "Strength sessions per week", ev.running.strength_per_week_8w, null, ["ev.run.strength_per_week_8w"], "Last 8 weeks"));
      s.push({ id: itemId("load", n++), kind: "series", label: "measured", name: "Weekly distance, last 12 full weeks", unit: "km", points: ev.running.weeks.map(w => ({ label: w.week_start.slice(5), value: w.km })), evidence: ["ev.run.avg_weekly_km_4w"] });
      if (f["ev.consult.volume_change"]) s.push(text("load", n++, "coach", `Reason for recent changes: ${f["ev.consult.volume_change"].value}`, ["ev.consult.volume_change"]));
      else s.push(unavailable("load", n++, "Reason for recent volume changes", "record it in the consultation"));
    } else {
      s.push(unavailable("load", n++, "Training volume", "no runs recorded in the last 12 weeks"));
    }
  }

  /* endurance */
  {
    const s = by("endurance").items;
    let n = 1;
    const aer = ev.score.components && ev.score.components.find(x => x.key === "aerobic");
    if (aer && aer.score != null) s.push(stat("endurance", n++, "estimated", "Aerobic Base", aer.score, "of 100", ["ev.score.aerobic"], "From the Athlevo Score model"));
    else s.push(unavailable("endurance", n++, "Aerobic Base", "needs a few weeks of easy running"));
    const dur = ev.score.components && ev.score.components.find(x => x.key === "durability");
    if (dur && dur.score != null) s.push(stat("endurance", n++, "estimated", "Durability", dur.score, "of 100", ["ev.score.durability"], "From the Athlevo Score model"));
    else s.push(unavailable("endurance", n++, "Durability", "the score model needs more long-run evidence"));
    if (ev.running.has_recent_runs) {
      s.push(stat("endurance", n++, "measured", "Longest run (last 8 weeks)", ev.running.longest_run_km_8w, "km", ["ev.run.longest_run_km_8w"]));
      s.push(stat("endurance", n++, "measured", "Runs of 16 km or more (last 8 weeks)", ev.running.long_runs_16k_8w, null, ["ev.run.long_runs_16k_8w"]));
      if (ev.running.hr_coverage_8w != null) s.push(stat("endurance", n++, "measured", "Runs with heart-rate data", ev.running.hr_coverage_8w, "%", ["ev.run.hr_coverage_8w"], ev.running.avg_run_hr_8w != null ? `Average ${ev.running.avg_run_hr_8w} bpm` : null));
    }
  }

  /* strengths */
  {
    const s = by("strengths").items;
    let n = 1;
    const valid = (ev.score.components || []).filter(x => x.score != null).sort((a, b) => b.score - a.score);
    if (valid.length >= 2) {
      const top = valid.slice(0, 2), low = valid.slice(-2).reverse();
      s.push(text("strengths", n++, "estimated", `Highest scoring qualities: ${top.map(x => `${x.label} (${x.score})`).join(" and ")}.`, top.map(x => `ev.score.${x.key}`)));
      s.push(text("strengths", n++, "estimated", `Lowest scoring qualities: ${low.map(x => `${x.label} (${x.score})`).join(" and ")}.`, low.map(x => `ev.score.${x.key}`)));
    } else s.push(unavailable("strengths", n++, "Strengths and limiters", "the Athlevo Score does not have enough valid components yet"));
    (ev.score.components || []).filter(x => x.status === "building").forEach(x => s.push(text("strengths", n++, "estimated", `${x.label} is still Building: the score model does not have enough data to rate it.`, [])));
    ["obs_technique", "obs_pacing", "obs_response"].forEach(k => { if (f[`ev.consult.${k}`]) s.push(text("strengths", n++, "coach", `${f[`ev.consult.${k}`].name}: ${f[`ev.consult.${k}`].value}`, [`ev.consult.${k}`])); });
  }

  /* lifestyle */
  {
    const s = by("lifestyle").items;
    let n = 1;
    const rows = [
      ["injury_history", "Injury and niggle history"], ["current_pain", "Current pain or limitations"], ["sleep", "Sleep"], ["stress", "Stress"],
      ["work_schedule", "Work or study schedule"], ["training_windows", "Training windows"], ["nutrition", "Nutrition and fueling"],
      ["body_weight_change", "Weight or body-composition change"], ["conditions", "Terrain, heat and shoes"], ["strength_history", "Strength and mobility"], ["run_structure", "How runs are structured"]
    ];
    rows.forEach(([k, label]) => {
      if (f[`ev.consult.${k}`]) s.push(text("lifestyle", n++, "coach", `${label}: ${f[`ev.consult.${k}`].value}`, [`ev.consult.${k}`]));
      else s.push(unavailable("lifestyle", n++, label, "record it in the consultation"));
    });
    if (f["ev.profile.injury_history"]) s.push(text("lifestyle", n++, "reported", `Reported at onboarding: injury history "${f["ev.profile.injury_history"].value}".`, ["ev.profile.injury_history"]));
  }

  /* phase, strategy, workload, milestones, message: coach/AI fill; placeholders until then */
  by("phase").items.push(unavailable("phase", 1, "Recommended training phase", "the coach sets this"));
  by("strategy").items.push(unavailable("strategy", 1, "Individualized training strategy", "the coach writes this or accepts an AI draft"));
  by("workload").items.push(unavailable("workload", 1, "Recommended frequency and workload", "the coach sets this"));
  by("milestones").items.push(unavailable("milestones", 1, "Progression milestones", "the coach adds them"));
  if (f["ev.consult.first_week"]) by("first_week").items.push(text("first_week", 1, "coach", f["ev.consult.first_week"].value, ["ev.consult.first_week"]));
  else by("first_week").items.push(unavailable("first_week", 1, "First week's objectives", "the coach writes this"));
  by("message").items.push(unavailable("message", 1, "Coach's message", "the coach writes this"));
  // the score section is rendered from content.score, but keeps a review checkbox
  return { sections, score: ev.score };
}

/* ───────────────────────────── AI request + checks ────────────────────────── */

export const AI_PROMPT_VERSION = "assessment-v1";
export const AI_SECTIONS = ["endurance", "strengths", "strategy", "phase", "workload", "milestones"];

export function aiEvidenceView(evidence) {
  const facts = Object.values(evidence.facts).map(x => ({ id: x.id, label: x.label, name: x.name, value: x.value, unit: x.unit || undefined, date: x.date || undefined }));
  return {
    today: evidence.today,
    facts,
    score: evidence.score.status === "unavailable" ? { status: "unavailable" } : {
      status: evidence.score.status, overall: evidence.score.overall, snapshot_date: evidence.score.snapshot_date, stale: evidence.score.stale,
      components: evidence.score.components.map(c => ({ key: c.key, label: c.label, score: c.score, status: c.status }))
    },
    weekly_km_last_12_full_weeks: evidence.running.weeks.map(w => ({ week_start: w.week_start, km: w.km, runs: w.runs })),
    consultation_missing: evidence.consultation.missing.map(m => m.label)
  };
}

export function buildAiMessages(evidence) {
  const system = [
    "You draft interpretation text for a running coach's athlete assessment. The coach will review and edit everything.",
    "RULES:",
    "1. Use ONLY the evidence provided. Cite the fact ids you use in each statement's \"evidence\" array.",
    "2. NEVER state, compute, adjust or estimate an Athlevo Score or any fitness number. Scores are fixed in the evidence; you may only refer to them.",
    "3. Never invent injuries, sleep, stress, lifestyle, race results, paces or dates. If something is missing, do not mention it; the report already marks it Unavailable.",
    "4. Do not diagnose or name medical conditions. Do not give medical advice.",
    "5. Numbers in your statements must be numbers that appear in the cited facts, or the numbers in your own recommendation fields.",
    "6. Plain, specific, professional language. No hype, no emoji, no generic motivation. Each statement is one or two sentences.",
    "Return ONLY JSON with this shape:",
    '{"sections":{"endurance":[{"text":"","evidence":["ev.x"]}],"strengths":[...],"strategy":[...],"phase":[...],"workload":[...],"milestones":[...]},',
    '"phase":"base|build|specific|peak|taper|recovery|maintenance|return",',
    '"workload":{"runs_per_week":{"min":0,"max":0},"weekly_km":{"min":0,"max":0},"strength_sessions":{"min":0,"max":0},"long_run_km":0},',
    '"milestones":[{"text":"","metric":"score_overall|weekly_km_avg|longest_run_km|runs_per_week","target":0,"target_date":"YYYY-MM-DD","evidence":["ev.x"]}],',
    '"coach_message_draft":""}',
    "At most 3 statements per section and at most 4 milestones. The coach message draft is a short, personal note in the coach's voice that refers only to the evidence."
  ].join("\n");
  const user = JSON.stringify(aiEvidenceView(evidence));
  return { system, user };
}

const BANNED_MEDICAL = /\b(diagnos\w*|stress fracture|tendinopathy|tendonitis|plantar fasciitis|shin splints?|iliotibial|it band|patellofemoral|runner'?s knee|rhabdo\w*|anemi\w*|overtraining syndrome|medical advice)\b/i;

function numbersIn(value) {
  const out = new Set();
  const visit = v => {
    if (v == null) return;
    if (typeof v === "number" && Number.isFinite(v)) {
      out.add(String(v)); out.add(String(Math.round(v))); out.add(String(round1(v)));
    } else if (typeof v === "string") {
      (v.match(/\d+(?:[.,]\d+)?/g) || []).forEach(t => { out.add(t.replace(",", ".")); out.add(String(Number(t.replace(",", ".")))); });
    } else if (Array.isArray(v)) v.forEach(visit);
    else if (typeof v === "object") Object.values(v).forEach(visit);
  };
  visit(value);
  return out;
}
function tokens(textValue) {
  return (String(textValue || "").match(/\d+(?:[.,]\d+)?/g) || []).map(t => String(Number(t.replace(",", "."))));
}

export function checkAiStatement(stmt, evidence, recommendedNumbers) {
  if (!stmt || typeof stmt.text !== "string") return { ok: false, reason: "empty" };
  const t = stmt.text.replace(/\s+/g, " ").trim();
  if (!t || t.length > 500) return { ok: false, reason: "length" };
  const ids = Array.isArray(stmt.evidence) ? stmt.evidence.filter(i => typeof i === "string") : [];
  if (!ids.length) return { ok: false, reason: "no_evidence" };
  const unknown = ids.filter(i => !evidence.facts[i] && !/^ev\.score\./.test(i));
  if (unknown.length) return { ok: false, reason: "unknown_evidence" };
  if (BANNED_MEDICAL.test(t)) {
    const corpus = JSON.stringify(evidence.facts).toLowerCase();
    const hit = t.match(BANNED_MEDICAL)[0].toLowerCase();
    if (!corpus.includes(hit)) return { ok: false, reason: "medical" };
  }
  if (/\bathlevo score\b[^.]*\b\d/i.test(t) || /\bscore (of|is|was|will)\b[^.]*\d/i.test(t)) {
    // a score number is allowed only if it is the stored overall/component number
    const stored = numbersIn(Object.values(evidence.facts).filter(x => x.id.startsWith("ev.score.")).map(x => x.value));
    const bad = tokens(t).filter(n => !stored.has(n));
    if (bad.length) return { ok: false, reason: "score_number" };
  }
  const allowed = numbersIn(ids.map(i => evidence.facts[i] && evidence.facts[i].value));
  // numbers in a cited fact's own name, unit or date (for example "last 4 full weeks") are part of that fact
  ids.forEach(i => { const fct = evidence.facts[i]; if (fct) numbersIn([fct.unit, fct.name, fct.date]).forEach(n => allowed.add(n)); });
  (recommendedNumbers || new Set()).forEach(n => allowed.add(n));
  const stray = tokens(t).filter(n => !allowed.has(n));
  if (stray.length) return { ok: false, reason: "number_not_in_evidence" };
  return { ok: true, text: t, evidence: ids };
}

function rangeOk(r, lo, hi) {
  if (!r || typeof r !== "object") return null;
  let min = num(r.min), max = num(r.max);
  if (min == null || max == null) return null;
  min = Math.round(min * 10) / 10; max = Math.round(max * 10) / 10;
  if (min < lo || max > hi || min > max) return null;
  return { min, max };
}

export function validateAiOutput(raw, evidence) {
  const rejected = [];
  const out = { sections: {}, phase: null, workload: null, milestones: [], coach_message_draft: null, rejected };
  if (!raw || typeof raw !== "object") return { ...out, error: "AI output was not valid JSON." };

  /* recommendation numbers first (they are coach-confirmable and bounded) */
  const peak = evidence.running.peak_week_km_12w || 0;
  const longest = evidence.running.longest_run_km_8w || 0;
  const w = raw.workload && typeof raw.workload === "object" ? raw.workload : null;
  if (w) {
    const maxKm = Math.max(peak * 1.1, 30);
    const rpw = rangeOk(w.runs_per_week, 1, 14), km = rangeOk(w.weekly_km, 0, maxKm), st = rangeOk(w.strength_sessions, 0, 7);
    let lr = num(w.long_run_km);
    if (lr != null && (lr < 0 || lr > Math.max(longest * 1.15, 12))) { rejected.push({ field: "long_run_km", reason: "out_of_range" }); lr = null; }
    if (!rpw) rejected.push({ field: "runs_per_week", reason: "out_of_range" });
    if (!km) rejected.push({ field: "weekly_km", reason: "out_of_range" });
    if (!st) rejected.push({ field: "strength_sessions", reason: "out_of_range" });
    out.workload = { runs_per_week: rpw, weekly_km: km, strength_sessions: st, long_run_km: lr };
  }
  if (typeof raw.phase === "string" && Object.prototype.hasOwnProperty.call(PHASES, raw.phase)) out.phase = raw.phase;
  else if (raw.phase != null) rejected.push({ field: "phase", reason: "not_allowed" });

  const rec = new Set();
  if (out.workload) numbersIn(out.workload).forEach(n => rec.add(n));
  const ms = Array.isArray(raw.milestones) ? raw.milestones.slice(0, 4) : [];
  ms.forEach(m => {
    const target = num(m && m.target);
    const metricOk = m && Object.prototype.hasOwnProperty.call(MILESTONE_METRICS, m.metric);
    const textStmt = m ? checkAiStatement({ text: m.text, evidence: m.evidence }, evidence, new Set([...rec, ...numbersIn(m.target), ...numbersIn(m.target_date)])) : { ok: false, reason: "empty" };
    if (!textStmt.ok || !metricOk || target == null || !(target >= 0)) { rejected.push({ field: "milestone", reason: textStmt.ok ? "bad_metric_or_target" : textStmt.reason, text: m && m.text }); return; }
    const date = typeof m.target_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(m.target_date) && m.target_date >= evidence.today ? m.target_date : null;
    out.milestones.push({ text: textStmt.text, metric: m.metric, target, target_date: date, evidence: textStmt.evidence });
  });
  out.milestones.forEach(m => numbersIn(m.target).forEach(n => rec.add(n)));

  const secs = raw.sections && typeof raw.sections === "object" ? raw.sections : {};
  AI_SECTIONS.forEach(key => {
    const list = Array.isArray(secs[key]) ? secs[key].slice(0, 3) : [];
    list.forEach(stmt => {
      const r = checkAiStatement(stmt, evidence, rec);
      if (r.ok) (out.sections[key] = out.sections[key] || []).push({ text: r.text, evidence: r.evidence });
      else rejected.push({ field: key, reason: r.reason, text: stmt && typeof stmt.text === "string" ? stmt.text.slice(0, 160) : null });
    });
  });
  if (typeof raw.coach_message_draft === "string") {
    const m = raw.coach_message_draft.replace(/\s+/g, " ").trim().slice(0, 900);
    const stray = tokens(m).filter(n => !numbersIn(Object.values(evidence.facts).map(x => x.value)).has(n) && !rec.has(n));
    if (m && !stray.length && !BANNED_MEDICAL.test(m)) out.coach_message_draft = m;
    else if (m) rejected.push({ field: "coach_message_draft", reason: stray.length ? "number_not_in_evidence" : "medical" });
  }
  return out;
}

/* Merge validated AI output into a draft + engine. Nothing here touches the score. */
export function applyAiToDraft(draft, ai) {
  const engine = emptyEngine();
  const by = key => draft.sections.find(s => s.key === key);
  const dropPlaceholder = sec => { sec.items = sec.items.filter(i => i.label !== "unavailable"); };
  let nextId = key => `${key}.ai${Date.now().toString(36)}${(++_seq).toString(36)}`;

  Object.keys(ai.sections || {}).forEach(key => {
    const sec = by(key);
    if (!sec) return;
    if (["strategy", "phase", "workload", "milestones"].includes(key)) dropPlaceholder(sec);
    ai.sections[key].forEach(st => sec.items.push({ id: nextId(key), kind: "text", label: "ai", text: st.text, evidence: st.evidence }));
  });
  if (ai.phase) engine.phase = { value: ai.phase, label: PHASES[ai.phase] };
  if (ai.workload) {
    if (ai.workload.runs_per_week) engine.runs_per_week = ai.workload.runs_per_week;
    if (ai.workload.weekly_km) engine.weekly_km = ai.workload.weekly_km;
    if (ai.workload.strength_sessions) engine.strength_sessions = ai.workload.strength_sessions;
    if (ai.workload.long_run_km != null) engine.long_run_km = ai.workload.long_run_km;
  }
  engine.milestones = (ai.milestones || []).map((m, i) => ({ id: `m${i + 1}`, text: m.text, metric: m.metric, target: m.target, target_date: m.target_date, label: "ai" }));
  if (ai.coach_message_draft) {
    const sec = by("message");
    dropPlaceholder(sec);
    sec.items.push({ id: nextId("message"), kind: "text", label: "ai", text: ai.coach_message_draft, evidence: [] });
  }
  return engine;
}

/* ───────────────────────────── editing a draft ────────────────────────────── */

const EDITABLE_LABELS = new Set(["ai", "coach", "suggested", "unavailable"]);
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

export function applyDraftEdits(content, engine, edits) {
  const next = JSON.parse(JSON.stringify(content));
  const eng = JSON.parse(JSON.stringify(engine || emptyEngine()));
  const e = edits && typeof edits === "object" ? edits : {};
  const errors = [];
  const secOf = key => next.sections.find(s => s.key === key);

  (Array.isArray(e.items) ? e.items : []).slice(0, 60).forEach(ed => {
    const sec = secOf(ed && ed.section_key);
    if (!sec) { errors.push("Unknown section."); return; }
    const t = clean(ed.text, 900);
    const item = sec.items.find(i => i.id === ed.item_id);
    if (!item) { errors.push("That item no longer exists."); return; }
    if (item.kind !== "text" || !EDITABLE_LABELS.has(item.label)) { errors.push("Measured and estimated figures cannot be edited."); return; }
    if (!t) { errors.push("Text cannot be empty. Remove the item instead."); return; }
    item.text = t; item.label = "coach"; item.edited = true; item.evidence = [];
    sec.reviewed = false;
  });
  (Array.isArray(e.add) ? e.add : []).slice(0, 20).forEach(ad => {
    const sec = secOf(ad && ad.section_key);
    const t = clean(ad && ad.text, 900);
    if (!sec || !t || sec.key === "score") { errors.push("The new item could not be added."); return; }
    sec.items = sec.items.filter(i => i.label !== "unavailable" || ["background", "history", "fitness", "load", "endurance", "strengths", "lifestyle"].includes(sec.key));
    sec.items.push({ id: `${sec.key}.c${Date.now().toString(36)}${(++_seq).toString(36)}`, kind: "text", label: "coach", text: t, evidence: [], edited: true });
    sec.reviewed = false;
  });
  (Array.isArray(e.remove) ? e.remove : []).slice(0, 40).forEach(rm => {
    const sec = secOf(rm && rm.section_key);
    const item = sec && sec.items.find(i => i.id === rm.item_id);
    if (!item) return;
    if (item.kind === "text" && EDITABLE_LABELS.has(item.label)) { sec.items = sec.items.filter(i => i !== item); sec.reviewed = false; }
    else errors.push("Measured and estimated figures cannot be removed.");
  });
  if (typeof e.message === "string") {
    const t = clean(e.message, 2000);
    const sec = secOf("message");
    sec.items = t ? [{ id: "message.1", kind: "text", label: "coach", text: t, evidence: [], edited: true }] : [{ id: "message.1", kind: "text", label: "unavailable", text: "Coach's message: Unavailable.", hint: "the coach writes this", evidence: [] }];
    sec.reviewed = false;
  }
  (Array.isArray(e.reviewed) ? e.reviewed : []).slice(0, 20).forEach(r => {
    const sec = secOf(r && r.section_key);
    if (sec) sec.reviewed = r.reviewed === true;
  });

  if (e.engine && typeof e.engine === "object") {
    const g = e.engine;
    if (g.phase !== undefined) {
      if (g.phase === null || g.phase === "") eng.phase = { value: null, label: null };
      else if (Object.prototype.hasOwnProperty.call(PHASES, g.phase)) eng.phase = { value: g.phase, label: PHASES[g.phase] };
      else errors.push("Choose a training phase from the list.");
      eng.confirmed = false;
    }
    const setRange = (key, lo, hi) => {
      if (g[key] === undefined) return;
      if (g[key] === null) { eng[key] = { min: null, max: null }; return; }
      const r = rangeOk(g[key], lo, hi);
      if (r) eng[key] = r; else errors.push(`${key.replace(/_/g, " ")} must be a valid range.`);
    };
    setRange("runs_per_week", 0, 14); setRange("weekly_km", 0, 250); setRange("strength_sessions", 0, 7);
    if (g.long_run_km !== undefined) {
      const v = g.long_run_km === null ? null : num(g.long_run_km);
      if (v === null || (v >= 0 && v <= 60)) eng.long_run_km = v; else errors.push("Long run must be between 0 and 60 km.");
    }
    if (Array.isArray(g.milestones)) {
      eng.milestones = g.milestones.slice(0, 8).map((m, i) => {
        const t = clean(m && m.text, 300);
        if (!t) return null;
        const metric = m.metric && Object.prototype.hasOwnProperty.call(MILESTONE_METRICS, m.metric) ? m.metric : null;
        const target = metric ? num(m.target) : null;
        const date = typeof m.target_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(m.target_date) ? m.target_date : null;
        const prev = (engine.milestones || []).find(x => x.id === m.id);
        const edited = !prev || prev.text !== t || prev.target !== target || prev.metric !== metric;
        return { id: m.id && /^m\d+$/.test(m.id) ? m.id : `m${i + 1}`, text: t, metric, target: target != null && target >= 0 ? target : null, target_date: date, label: edited ? "coach" : (prev.label || "coach") };
      }).filter(Boolean);
      eng.confirmed = false;
    }
    if (g.confirmed === true || g.confirmed === false) eng.confirmed = g.confirmed;
  }

  return { content: next, engine: eng, errors };
}

/* ───────────────────────────── publish gate ───────────────────────────────── */

export function publishBlockers(content, engine) {
  const blockers = [];
  const eng = engine || emptyEngine();
  (content.sections || []).forEach(s => { if (!s.reviewed) blockers.push(`Review "${s.title}".`); });
  if (!eng.phase || !eng.phase.value) blockers.push("Choose the recommended training phase.");
  if (!eng.runs_per_week || eng.runs_per_week.min == null) blockers.push("Set the recommended runs per week.");
  if (!eng.weekly_km || eng.weekly_km.min == null) blockers.push("Set the recommended weekly distance.");
  if (!eng.confirmed) blockers.push("Confirm the training phase, workload and milestones.");
  const msg = (content.sections || []).find(s => s.key === "message");
  if (!msg || !msg.items.some(i => i.label === "coach" || i.label === "ai") ) blockers.push("Write the coach's message.");
  return blockers;
}

/* ───────────────────────────── baseline progress ──────────────────────────── */

function metricValue(evidence, metric) {
  if (!evidence) return null;
  if (metric === "score_overall") return evidence.score && evidence.score.status === "valid" ? evidence.score.overall : null;
  if (metric === "weekly_km_avg") return evidence.running && evidence.running.has_recent_runs ? evidence.running.avg_weekly_km_4w : null;
  if (metric === "longest_run_km") return evidence.running && evidence.running.has_recent_runs ? evidence.running.longest_run_km_8w : null;
  if (metric === "runs_per_week") return evidence.running && evidence.running.has_recent_runs ? evidence.running.avg_runs_per_week_4w : null;
  return null;
}

/* Deterministic. The AI never writes these numbers. */
export function computeProgress(baseline, current) {
  if (!baseline || !baseline.evidence || !current || !current.evidence) return null;
  const b = baseline.evidence, c = current.evidence;
  const diff = (x, y) => (x == null || y == null ? null : round1(y - x));
  const comps = COMPONENT_ORDER.map(k => {
    const from = b.score && b.score.components ? (b.score.components.find(x => x.key === k) || {}).score ?? null : null;
    const to = c.score && c.score.components ? (c.score.components.find(x => x.key === k) || {}).score ?? null : null;
    return { key: k, label: COMPONENT_LABELS[k], from, to, change: diff(from, to) };
  });
  const prior = baseline.engine && Array.isArray(baseline.engine.milestones) ? baseline.engine.milestones : [];
  const milestones = prior.map(m => {
    const now = m.metric ? metricValue(c, m.metric) : null;
    return { text: m.text, metric: m.metric || null, target: m.target ?? null, target_date: m.target_date || null, current: now, met: m.metric && m.target != null && now != null ? now >= m.target : null };
  });
  return {
    baseline_version: baseline.version_no || 1,
    baseline_date: baseline.published_at ? String(baseline.published_at).slice(0, 10) : null,
    score: { from: b.score && b.score.overall != null ? b.score.overall : null, to: c.score && c.score.overall != null ? c.score.overall : null, change: diff(b.score && b.score.overall, c.score && c.score.overall) },
    components: comps,
    weekly_km_avg: { from: b.running && b.running.has_recent_runs ? b.running.avg_weekly_km_4w : null, to: c.running && c.running.has_recent_runs ? c.running.avg_weekly_km_4w : null },
    runs_per_week: { from: b.running && b.running.has_recent_runs ? b.running.avg_runs_per_week_4w : null, to: c.running && c.running.has_recent_runs ? c.running.avg_runs_per_week_4w : null },
    longest_run_km: { from: b.running && b.running.has_recent_runs ? b.running.longest_run_km_8w : null, to: c.running && c.running.has_recent_runs ? c.running.longest_run_km_8w : null },
    milestones
  };
}

/* ───────────────────────────── what each viewer sees ──────────────────────── */

const stripItem = i => {
  const o = { ...i };
  delete o.evidence;
  delete o.hint;
  return o;
};

/** Drafts written before the ready message existed get it from the questions they already hold. */
const withAsk = intake => (!intake ? null : "ask" in intake ? intake : { ...intake, ask: askMessage(intake.missing, intake.flags) });

export function coachView(row) {
  if (!row) return null;
  return {
    id: row.id, status: row.status, version_no: row.version_no || null, is_baseline: row.is_baseline === true,
    created_at: row.created_at, updated_at: row.updated_at, published_at: row.published_at || null,
    content: row.content, engine: row.engine, progress: row.progress || null,
    generation: row.generation ? { mode: row.generation.mode || null, model: row.generation.model || null, ai_used: row.generation.ai_used === true, notices: row.generation.notices || [], rejected_count: Array.isArray(row.generation.rejected) ? row.generation.rejected.length : 0 } : null,
    score_stale: Boolean(row.evidence && row.evidence.score && row.evidence.score.stale),
    missing: row.evidence && row.evidence.consultation ? row.evidence.consultation.missing : [],
    // Coach only: what to clear up and ask. athleteView never carries it.
    intake: withAsk(row.evidence && row.evidence.intake)
  };
}

/* The athlete never sees consultation answers, evidence ids, the AI generation record or coach-only notes. */
export function athleteView(row, coachName) {
  if (!row || row.status !== "published") return null;
  const content = row.content || {};
  return {
    id: row.id, version_no: row.version_no, is_baseline: row.is_baseline === true, published_at: row.published_at,
    coach_name: coachName || null,
    sections: (content.sections || []).map(s => ({ key: s.key, title: s.title, items: (s.items || []).map(stripItem) })),
    score: content.score || null,
    engine: row.engine ? { phase: row.engine.phase, runs_per_week: row.engine.runs_per_week, weekly_km: row.engine.weekly_km, strength_sessions: row.engine.strength_sessions, long_run_km: row.engine.long_run_km, milestones: row.engine.milestones } : null,
    progress: row.progress || null
  };
}

export function emptyContentFrom(draft) {
  return { schema_version: ASSESSMENT_SCHEMA_VERSION, sections: draft.sections, score: draft.score };
}
