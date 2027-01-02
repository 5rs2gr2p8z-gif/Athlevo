/*
 * Athlevo Training Engine, part three: the first assessment draft, written from what an athlete gave at sign-up and
 * from their recorded runs. Pure, no I/O, no AI.
 *
 *   intakeOf()     what the draft stands on: level, starting week, what is missing, what has to be cleared up first
 *   applyIntake()  puts it into the assessment draft as "suggested" text the coach can change, keep or remove
 *
 * It only replaces what would otherwise read "Unavailable". It never overwrites the coach's or a measured line, never
 * names a condition, and suggests no training at all while a pain report, an injury or an age question is open.
 * What is missing and what to clear up stays with the coach: it is never part of what the athlete reads.
 */
import { askMessage, draftTrainingPlan } from "./trainingEngine.js";
import { PHASES } from "./assessmentReport.js";

const num = v => (v === "" || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
const clean = (v, max) => (typeof v === "string" || typeof v === "number") ? String(v).replace(/\s+/g, " ").trim().slice(0, max) || null : null;
const PHASE_OF = { foundation: "base", development: "build", race: "specific", taper: "taper" };
const day = k => new Date(k + "T00:00:00Z").toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
/** Minutes a kilometre over their recorded runs, or null. */
function usualPace(runs) {
  const r = (runs || []).filter(a => num(a.distance_meters) >= 1000 && num(a.moving_time_seconds) > 0);
  const pace = r.length >= 3 ? r.reduce((t, a) => t + a.moving_time_seconds / 60, 0) / r.reduce((t, a) => t + a.distance_meters / 1000, 0) : null;
  return pace >= 3 && pace <= 15 ? pace : null;
}

/** The topics Athlevo promises to cover, and where the coach finds each one in the draft. */
export const INTAKE_TOPICS = Object.freeze([
  { key: "background", label: "Background and experience", section: "background" }, { key: "fitness", label: "Current fitness and recent races", section: "history" },
  { key: "consistency", label: "Training history and consistency", section: "load" }, { key: "goals", label: "Goals and upcoming races", section: "background" },
  { key: "schedule", label: "Weekly availability and schedule", section: "lifestyle" }, { key: "volume", label: "Current training volume", section: "load" },
  { key: "strength", label: "Strength experience", section: "lifestyle" }, { key: "injury", label: "Injury history and limitations", section: "lifestyle" },
  { key: "priorities", label: "Training priorities", section: "strategy" }, { key: "missing", label: "Information still missing", section: null },
  { key: "approach", label: "Recommended first approach", section: "workload" }
]);

/**
 * @param input    what loadEngineInput returns: profile, activities, readiness, painReport, paceSource, today
 * @param evidence buildEvidence() of the same athlete
 */
export function intakeOf({ input, evidence }) {
  const plan = draftTrainingPlan({ ...input, options: { weeks: 1, strength: 2 } });
  const stops = plan.flags.filter(f => f.level === "stop"), has = k => Boolean(evidence.facts[k]);
  const missing = plan.missing.slice(), answered = evidence.consultation.filled;
  // The coach may have asked already: an answer in the consultation closes the question.
  const ANSWERED_BY = { injury: "injury_history", days: "training_windows", goal: "goal_race", race_date: "goal_date", result: "last_race_result", life: "sleep", volume: "weekly_km", experience: "experience_years" };
  const open = missing.filter(m => !answered.includes(ANSWERED_BY[m.key]));
  if (!(evidence.running.strength_per_week_8w > 0) && !answered.includes("strength_history")) {
    open.push({ key: "strength", text: "Have they done strength training before, and what equipment do they have?", effect: "The draft uses short home sessions without equipment." });
  }
  const first = plan.weeks[0] || null, runs = first ? first.sessions.filter(s => s.kind !== "strength" && s.kind !== "race") : [];
  return {
    version: 1, level: plan.level, level_label: plan.level_label, blocked: stops.length > 0,
    flags: plan.flags, missing: open, ask: askMessage(open, plan.flags), reasons: plan.reasons,
    first_week: first ? { phase: first.phase, equipment: plan.options.equipment, runs: runs.length, minutes: first.minutes, pace: usualPace(input.activities), strength: first.sessions.filter(s => s.kind === "strength").length, longest: Math.max(0, ...runs.map(s => s.minutes)), walk: plan.level === "start", days: [...new Set(runs.map(s => s.day))] } : null,
    topics: INTAKE_TOPICS.map(t => ({ ...t, known: t.key === "missing" ? open.length === 0 : t.key === "approach" ? stops.length === 0
      : t.key === "priorities" ? stops.length === 0
      : t.key === "background" ? has("ev.profile.experience_years") : t.key === "fitness" ? evidence.races.length > 0 || answered.includes("last_race_result") || evidence.score.status === "valid"
      : t.key === "consistency" || t.key === "volume" ? evidence.running.has_recent_runs || (t.key === "volume" && has("ev.profile.weekly_distance_km"))
      : t.key === "goals" ? has("ev.profile.goal") || has("ev.profile.target_race") || answered.includes("goal_race")
      : t.key === "schedule" ? num(input.profile.available_days ?? input.profile.training_days) != null || answered.includes("training_windows")
      : t.key === "strength" ? evidence.running.strength_per_week_8w > 0 || answered.includes("strength_history")
      : t.key === "injury" ? has("ev.profile.injury_history") || answered.includes("injury_history") : false }))
  };
}

/** Fills the gaps of a draft from buildDraft(), and the engine fields nobody set yet. Changes both in place. */
export function applyIntake({ draft, engine, evidence, intake, profile }) {
  const sec = key => draft.sections.find(s => s.key === key), p = profile || {};
  const line = (key, id, text, label = "suggested") => ({ id: `${key}.${id}`, kind: "text", label, text, evidence: [] });
  /** Puts lines in place of the "Unavailable" line that starts with `what`; without one, at the end. */
  const fill = (key, what, lines) => {
    const s = sec(key); if (!s || !lines.length) return;
    const at = what ? s.items.findIndex(i => i.label === "unavailable" && i.text.startsWith(what)) : -1;
    if (at >= 0) s.items.splice(at, 1, ...lines); else if (!what) s.items.push(...lines);
  };
  /* What they typed at sign-up is a fact about what they said, never something measured. */
  const said = (key, what, id, text) => fill(key, what, [line(key, id, text, "reported")]);

  const goal = clean(p.target_race, 160) || clean(p.goal, 160), raceDate = /^\d{4}-\d{2}-\d{2}/.test(String(p.race_date || "")) ? String(p.race_date).slice(0, 10) : null;
  if (goal) said("background", "Current goal", "in1", `Goal given at sign-up: ${goal}${raceDate ? `, ${day(raceDate)}${raceDate < evidence.today ? " (this date has passed)" : ""}` : ", no race date"}${clean(p.target_time, 40) ? `, target ${clean(p.target_time, 40)}` : ""}.`);
  // Each answer is shown once: the plain sign-up line gives way to the fuller one.
  const once = (key, start) => { const s = sec(key); if (s.items.some(i => i.id.startsWith(`${key}.in`))) s.items = s.items.filter(i => !i.text || !i.text.startsWith(start)); };
  const sleep = num(p.sleep_hours);
  if (sleep != null) said("lifestyle", "Sleep", "in1", `Sleep: about ${sleep} hours (sign-up).`);
  if (clean(p.stress_level, 60)) said("lifestyle", "Stress", "in2", `Stress: ${clean(p.stress_level, 60)} (sign-up).`);
  if (clean(p.work_schedule, 200)) said("lifestyle", "Work or study schedule", "in3", `Work or study: ${clean(p.work_schedule, 200)} (sign-up).`);
  const days = num(p.available_days) ?? num(p.training_days);
  if (days != null) said("lifestyle", "Training windows", "in4", `Can train ${days} ${days === 1 ? "day" : "days"} a week${clean(p.preferred_training_time, 60) ? `, usually ${clean(p.preferred_training_time, 60)}` : ""} (sign-up).`);
  if (clean(p.injury_history, 300)) said("lifestyle", "Injury and niggle history", "in5", `Injury history in their words: "${clean(p.injury_history, 300)}".`);
  if (evidence.running.strength_per_week_8w > 0) said("lifestyle", "Strength and mobility", "in6", `Strength: ${evidence.running.strength_per_week_8w} sessions a week on record in the last 8 weeks.`);
  const km = num(p.weekly_distance);
  if (!evidence.running.has_recent_runs && km != null) said("load", "Training volume", "in1", `Says they run about ${km} km a week. No runs are recorded to check it.`);

  if (goal) once("background", "Onboarding goal:");
  if (clean(p.injury_history, 300)) once("lifestyle", "Reported at onboarding: injury history");

  if (intake.blocked) {
    // Nothing about training is suggested before the coach has talked to them.
    const why = "first clear up what is listed above the draft";
    ["phase", "strategy", "workload", "first_week"].forEach(k => sec(k).items.filter(i => i.label === "unavailable").forEach(i => { i.hint = why; }));
    return { draft, engine };
  }

  const w = intake.first_week, start = intake.level === "start";
  if (!w) return { draft, engine };
  const dated = raceDate && raceDate >= evidence.today;
  fill("strategy", "Individualized training strategy", [
    line("strategy", "in1", start ? "First priority: a steady habit. Short run-walk sessions, easy enough to talk, on the days that suit their week."
      : "First priority: regular easy running. Most of the time on feet stays at an effort where they can speak in full sentences."),
    line("strategy", "in2", start ? `Second priority: strength for the legs and hips, ${{ gym: "in the gym", dumbbells: "with dumbbells" }[w.equipment] || "at home"}, so running feels easier week by week.`
      : intake.level === "base" ? "Second priority: a long run that grows in small steps. Controlled harder work follows once the easy weeks are steady." : "Second priority: controlled work near threshold, added only after the first week shows how they respond."),
    ...(goal ? [line("strategy", "in3", dated ? `Work toward ${goal}. The plan follows the weeks left until the race, not a fixed template.` : `Work toward ${goal}. Agree on a race date, so the later phases can be planned.`)] : [])
  ]);
  const phase = PHASE_OF[w.phase] || "base";
  fill("phase", "Recommended training phase", [line("phase", "in1", `${PHASES[phase]}: ${phase === "base" ? "build easy volume and consistency first." : phase === "build" ? "raise the training step by step." : phase === "specific" ? "prepare for what the race asks." : "less training, so they arrive fresh."}`)]);
  fill("workload", "Recommended frequency and workload", [line("workload", "in1",
    `First week: ${w.runs} ${w.walk ? "run-walk sessions" : w.runs === 1 ? "run" : "runs"}, about ${w.minutes} minutes in all, the longest about ${w.longest} minutes${w.strength ? `, and ${w.strength} short strength ${w.strength === 1 ? "session" : "sessions"}` : ""}.`)]);
  fill("first_week", "First week's objectives", [line("first_week", "in1", start ? "Finish each session feeling you could do a little more. Tell your coach how each one felt." : "Keep every run easy, and report how each one felt. The next weeks are built on those answers.")]);

  if (!engine.phase || !engine.phase.value) engine.phase = { value: phase, label: PHASES[phase] };
  if (engine.runs_per_week.min == null && w.runs) engine.runs_per_week = { min: w.runs, max: w.runs };
  if (engine.strength_sessions.min == null) engine.strength_sessions = { min: w.strength, max: w.strength };
  // A distance only where their own recorded pace gives one. Otherwise minutes stay minutes and the coach fills it in.
  if (engine.weekly_km.min == null && w.minutes && w.pace && !start) { const at = w.minutes / w.pace; engine.weekly_km = { min: Math.round(at * 0.9), max: Math.round(at * 1.1) }; }
  engine.confirmed = false;
  return { draft, engine };
}
