/*
 * Athlevo Training Engine, part two: the last seven days and what they mean for the next seven. Pure, no I/O, no AI.
 *
 * It suggests the fewest changes that keep the plan honest, each with its reason. The coach applies them one by one
 * through the normal edit, or ignores them. Nothing is changed here.
 *
 * Most workouts are never reported. "No report" is shown as exactly that, and never counted as missed.
 */
import { LEVELS, foundation, runWalk } from "./trainingEngine.js";
import { workoutInputFromRow } from "./coachTraining.js";

const DAY = 86400000;
const num = v => (v === "" || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
const key = v => (/^\d{4}-\d{2}-\d{2}/.test(String(v || "")) ? String(v).slice(0, 10) : null);
const addDays = (k, n) => new Date(Date.parse(k + "T00:00:00Z") + n * DAY).toISOString().slice(0, 10);
const manilaDay = iso => (Number.isFinite(Date.parse(iso)) ? new Date(Date.parse(iso) + 8 * 3600000).toISOString().slice(0, 10) : null);
const to5 = v => Math.round(v / 5) * 5;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + "s"}`;

const words = s => `${s.session_type || ""} ${s.title || ""}`.toLowerCase();
/** rest, note, race, strength, hard, long or easy, from the coach's own words when there is no structure. */
export function kindOf(s) {
  const t = words(s), rpe = upperRpe(s.target_rpe);
  if (/^(rest|note)$/i.test(String(s.session_type || "").trim())) return "other";
  if (s.sport === "strength" || s.strength || /strength|core|mobility/.test(t)) return "strength";
  if (/\brace\b(?! pace| prep)/.test(t)) return "race";
  if (s.sport && !/run/.test(s.sport)) return "other";
  if (/\blong\b/.test(t)) return "long";
  if (/threshold|tempo|interval|pressure|stability|control|hill|vo2|speed|fartlek|time trial|reps?\b/.test(t) || rpe >= 6) return "hard";
  return "easy";
}
function upperRpe(v) { const m = String(v || "").match(/\d+(?:\.\d+)?/g); return m ? Math.max(...m.map(Number)) : null; }
const LOW_ENERGY = 3; // of 10, the same line Coach Studio draws
/** Two weeks against the two before. Numbers side by side, without calling either one better: heat and hills change both. */
function trendsOf(runs, today) {
  const span = (a, b) => runs.filter(r => r.day >= addDays(today, a) && r.day < addDays(today, b)), now = span(-14, 0), then = span(-28, -14), out = [];
  const total = (list, k) => list.reduce((t, r) => t + r[k], 0), clock = p => `${Math.floor(Math.round(p * 60) / 60)}:${String(Math.round(p * 60) % 60).padStart(2, "0")}`;
  if (now.length < 2 || then.length < 2) return out;
  out.push(`Running time: ${Math.round(total(now, "min"))} minutes in the last 14 days, ${Math.round(total(then, "min"))} in the 14 before.`);
  out.push(`Longest run: ${Math.round(Math.max(...now.map(r => r.min)))} minutes, ${Math.round(Math.max(...then.map(r => r.min)))} before.`);
  const paced = list => list.filter(r => r.km >= 1), a = paced(now), b = paced(then);
  if (a.length >= 3 && b.length >= 3) out.push(`Average pace over all runs: ${clock(total(a, "min") / total(a, "km"))} a km, ${clock(total(b, "min") / total(b, "km"))} before. Heat, hills and hard days change this too.`);
  return out;
}
/**
 * Runs the athlete reported on days without an uploaded run, in the shape of an activity. Most coached athletes have no
 * watch connected, and their reports are then the only record of what they do. The length is what they wrote, or the
 * planned one when they did it as planned; a report with neither is left out.
 */
export function reportedRuns({ sessions, executions, activities }) {
  const byId = new Map((executions || []).map(e => [String(e.training_session_id), e])), recorded = new Set((activities || []).map(a => manilaDay(a.start_date)));
  return (sessions || []).filter(s => s.coach_draft !== true && isRun(kindOf(s))).map(s => {
    const e = byId.get(String(s.id)), day = key(s.session_date), status = String((e && e.status) || "").toLowerCase();
    if (!day || recorded.has(day) || (status !== "completed" && status !== "modified")) return null;
    const minutes = num(e.actual_duration_minutes) || (status === "completed" && e.as_prescribed !== false ? num(s.duration_minutes) : null);
    return minutes ? { activity_type: "Run", reported: true, start_date: `${day}T04:00:00.000Z`, moving_time_seconds: minutes * 60, distance_meters: (num(e.actual_distance_km) || 0) * 1000 } : null;
  }).filter(Boolean);
}
/** The dates of published runs, past ones included: what the coach really gave them. */
export const coachedRunDays = sessions => (sessions || []).filter(s => s.coach_draft !== true && isRun(kindOf(s))).map(s => key(s.session_date)).filter(Boolean);
const isRun = k => k === "easy" || k === "long" || k === "hard" || k === "race";

/** A short message the coach can start from. It is never sent from here, and never asks for missed training to be made up. */
function noteFor(verdict, pain) {
  return {
    pain: `I saw you noted some pain${pain && pain.where ? ` (${String(pain.where).toLowerCase().slice(0, 40)})` : ""}. How is it today? Please leave the next run until we have talked. If it is sharp, getting worse or not settling, please see a doctor or physio.`,
    missed: "A few sessions did not fit this week. That happens, and there is nothing to make up. What got in the way, and what would a realistic week look like for you?",
    tired: "It looks like this week took a lot out of you. How have sleep and work been? I would rather make the next days lighter than push through it.",
    hard: "Some of this week felt harder than it should. How were the heat and your sleep? Keep the easy runs easy enough to talk.",
    jump: "Next week is a step up from what you have been doing, so I am looking at it again. How do your legs feel today?",
    good: "Good, steady week. Thank you for keeping me posted. How do you feel going into the next one?",
    silent: "How did this week go? One line is enough, even if training did not happen. It helps me get your next week right.",
    steady: "How did this week feel to you? Tell me which session went best and which one was hardest."
  }[verdict];
}

/** The workout at a new length, or null when its text names minutes the coach has to rewrite. */
function resized(row, factor) {
  const input = workoutInputFromRow(row, key(row.session_date)), steps = row.structure && row.structure.steps;
  if (Array.isArray(steps)) {
    const copy = JSON.parse(JSON.stringify(row.structure));
    const main = copy.steps.find(s => s.type === "repeat" && s.reps >= 3) || copy.steps.filter(s => s.duration && (s.type === "steady" || s.type === "work")).sort((a, b) => b.duration.value - a.duration.value)[0];
    if (!main) return null;
    if (main.type === "repeat") { const reps = Math.max(2, Math.round(main.reps * factor)); if (reps === main.reps) return null; main.reps = reps; }
    else { const v = main.duration.unit === "min" ? to5(main.duration.value * factor) : Math.round(main.duration.value * factor * 2) / 2; if (!v || v === main.duration.value) return null; main.duration.value = v; }
    // Words such as "5 x 8 min" in the description would no longer be true.
    return { ...input, structure: copy, duration_minutes: null, distance_km: null, description: /\d/.test(String(input.description || "")) ? null : input.description };
  }
  const minutes = num(row.duration_minutes);
  if (!minutes || num(row.distance_km) || /\d/.test([row.title, row.description, row.notes, row.main_set].map(x => String(x || "")).join(" "))) return null;
  const next = to5(minutes * factor);
  return next === minutes ? null : { ...input, duration_minutes: next };
}
function asEasy(row, minutes) {
  const { kind, zone, work, edge, minutes: length, ...fields } = /walk/.test(words(row)) ? runWalk(0, Math.min(minutes, 28), false) : foundation(to5(Math.max(20, minutes)), false);
  return { input: { session_date: key(row.session_date), sport: "run", ...fields }, minutes: length, title: fields.title };
}

/**
 * @param input today (Manila date), sessions (from 7 days back to 7 days ahead), executions, activities (deduplicated runs,
 *              35 days), readiness (14 days), level ("start" … "strong"), raceDate
 */
export function reviewTrainingWeek(input) {
  const today = input.today, from = addDays(today, -7), until = addDays(today, 7);
  const byId = new Map((input.executions || []).map(e => [String(e.training_session_id), e]));
  const runs = (input.activities || []).map(a => ({ reported: a.reported === true, day: manilaDay(a.start_date), min: (num(a.moving_time_seconds) || 0) / 60, km: (num(a.distance_meters) || 0) / 1000 })).filter(a => a.day && a.min >= 5);
  const all = (input.sessions || []).map(s => ({ row: s, day: key(s.session_date), kind: kindOf(s), min: num(s.duration_minutes) || 0, exec: byId.get(String(s.id)) || null })).filter(s => s.day && s.kind !== "other");

  const past = all.filter(s => s.day >= from && s.day < today && s.row.coach_draft !== true).map(s => {
    const status = String((s.exec && s.exec.status) || "").toLowerCase();
    const state = status === "completed" || status === "modified" ? "done" : status === "skipped" ? "skipped" : isRun(s.kind) && runs.some(a => a.day === s.day) ? "done" : "unknown";
    const rpe = s.exec ? num(s.exec.actual_rpe) : null, limit = upperRpe(s.row.target_rpe) ?? (s.kind === "hard" ? 7 : s.kind === "race" ? 10 : 4);
    return { ...s, state, rpe, hard: state === "done" && ((rpe != null && rpe >= limit + 2) || (s.exec && s.exec.overall_feeling === "harder")) };
  });
  const ahead = all.filter(s => s.day >= today && s.day <= until && !["completed", "modified", "skipped"].includes(String((s.exec && s.exec.status) || "").toLowerCase())).sort((a, b) => a.day.localeCompare(b.day));
  const count = st => past.filter(s => s.state === st).length;
  const done = count("done"), skipped = count("skipped"), unknown = count("unknown"), known = done + skipped;
  const sum = (a, b) => Math.round(runs.filter(r => r.day >= a && r.day < b).reduce((t, r) => t + r.min, 0));
  const reportedMin = past.filter(s => s.state === "done" && isRun(s.kind) && !runs.some(r => r.day === s.day)).reduce((t, s) => t + (num(s.exec && s.exec.actual_duration_minutes) || 0), 0);
  const ran = sum(from, today) + Math.round(reportedMin), before = Math.round(sum(addDays(today, -28), from) / 3);
  const aheadRuns = ahead.filter(s => isRun(s.kind) && s.kind !== "race"), aheadMin = aheadRuns.reduce((t, s) => t + s.min, 0);
  const tooHard = past.filter(s => s.hard);
  const pains = [
    ...(input.executions || []).filter(e => e.pain_present === true).map(e => ({ day: key(e.completed_at || e.updated_at), where: e.pain_location, level: num(e.pain_severity) })),
    ...(input.readiness || []).filter(r => r.pain_present === true).map(r => ({ day: key(r.readiness_date), where: r.pain_location, level: num(r.pain_severity) }))
  ].filter(p => p.day && p.day >= from && p.day <= today).sort((a, b) => b.day.localeCompare(a.day));

  // Tired: low energy in the daily check-in, or a workout skipped for tiredness or illness. Words from them, not a diagnosis.
  const low = (input.readiness || []).filter(r => { const d = key(r.readiness_date), e = num(r.energy); return d && d >= from && d <= today && e != null && e <= LOW_ENERGY; });
  const worn = past.filter(s => s.state === "skipped" && /^(fatigue|illness)$/.test(String(s.exec.skip_reason || "")));
  const tired = low.length + worn.length;

  const facts = [];
  if (!past.length) facts.push("Nothing was planned in the last 7 days.");
  else facts.push(`${plural(past.length, "workout")} planned: ${done} done, ${skipped} skipped${unknown ? `, ${unknown} without a report` : ""}.`);
  if (ran) facts.push(`About ${ran} minutes of running${before && runs.some(r => !r.reported) ? `, after about ${before} a week in the three weeks before` : ""}.`);
  else facts.push((input.activities || []).some(a => a.reported !== true) ? "No run was uploaded in the last 7 days." : runs.length ? "No run was reported in the last 7 days." : "No runs are recorded: no watch connected, or nothing uploaded.");
  const rated = past.filter(s => s.rpe != null);
  if (rated.length) facts.push(`Effort: ${rated.map(s => `${s.row.title} ${s.rpe} of 10`).slice(0, 5).join(", ")}.`);
  if (tired) facts.push([low.length ? `low energy in ${plural(low.length, "check-in")}` : "", worn.length ? `${plural(worn.length, "workout")} skipped for tiredness or illness` : ""].filter(Boolean).join(", ").replace(/^./, c => c.toUpperCase()) + ".");
  const trends = trendsOf(runs.filter(r => !r.reported), today); // reports come and go, so they show no trend
  if (ahead.length) facts.push(`Next 7 days: ${plural(ahead.length, "workout")}${aheadMin ? `, about ${aheadMin} minutes of running` : ""}.`);
  else facts.push("Nothing is planned for the next 7 days.");

  const changes = [], held = new Set();
  const suggest = (s, action, workout, after, reason) => {
    if (held.has(s.row.id)) return; held.add(s.row.id);
    changes.push({ session_id: s.row.id, date: s.day, title: s.row.title, published: s.row.coach_draft !== true, action, before: s.min ? `${s.row.title}, ${s.min} min` : s.row.title, after, reason, workout: workout || null });
  };
  const shrink = (s, factor, reason) => {
    const w = resized(s.row, factor), target = s.min ? to5(s.min * factor) : null;
    suggest(s, "shorter", w, target ? `${s.row.title}, about ${target} min` : `A shorter ${s.row.title}`, reason);
  };
  const ease = (s, reason) => { const e = asEasy(s.row, Math.min(s.min || 30, 40)); suggest(s, "easy", e.input, `${e.title}, ${e.minutes} min`, reason); };
  let headline, verdict;

  if (pains.length) {
    const p = pains[0]; verdict = "pain";
    headline = `Pain reported${p.where ? ` in ${String(p.where).slice(0, 60)}` : ""}${p.level != null ? `, ${p.level} of 10` : ""}. Talk to them before the next run.`;
    ahead.filter(s => s.kind === "hard").forEach(s => ease(s, "No hard running while something hurts."));
    ahead.filter(s => s.kind === "long" && s.min >= 40).forEach(s => shrink(s, 0.7, "Less time on their feet until the pain is understood."));
  } else if (past.length >= 2 && known >= 2 && skipped >= known / 2) {
    verdict = "missed"; headline = `They skipped ${skipped} of ${known} reported workouts. Ask what got in the way before you add anything.`;
    ahead.filter(s => s.kind === "hard").slice(0, 1).forEach(s => ease(s, "Come back with an easy run first."));
    ahead.filter(s => s.kind === "long" && s.min >= 40).slice(0, 1).forEach(s => shrink(s, 0.8, "Do not make up for missed training."));
  } else if (tired >= 2 || worn.length) {
    verdict = "tired"; headline = "They sound tired or unwell. Ask about sleep, work and how they feel before the next hard day.";
    ahead.filter(s => s.kind === "hard").slice(0, 1).forEach(s => ease(s, "Recover first, then return to the harder work."));
    if (!changes.length) ahead.filter(s => s.kind === "long" && s.min >= 40).slice(0, 1).forEach(s => shrink(s, 0.8, "Less time on their feet while they are tired."));
  } else if (tooHard.length >= 2 || tooHard.some(s => s.kind === "easy")) {
    verdict = "hard"; headline = `${tooHard.length === 1 ? "An easy workout" : plural(tooHard.length, "workout")} felt harder than planned. Check heat, sleep and pace first.`;
    ahead.filter(s => s.kind === "hard").slice(0, 1).forEach(s => shrink(s, 0.75, `${tooHard[0].row.title} felt harder than planned.`));
    if (!changes.length) ahead.filter(s => s.kind === "long" && s.min >= 40).slice(0, 1).forEach(s => shrink(s, 0.85, `${tooHard[0].row.title} felt harder than planned.`));
  } else if (ran >= 40 && aheadMin > Math.max(ran, before) * 1.35 + 10) {
    verdict = "jump"; headline = `The next 7 days plan ${aheadMin} minutes, and they ran about ${Math.max(ran, before)} in a week lately.`;
    aheadRuns.slice().sort((a, b) => b.min - a.min).slice(0, 1).forEach(s => shrink(s, 0.8, "A big jump in one week is where most injuries start."));
  } else if (past.length >= 2 && done >= 2 && done / past.length >= 0.8 && !tooHard.length) {
    verdict = "good"; headline = "A good week. Keep the plan.";
    const long = ahead.find(s => s.kind === "long"), longest = Math.max(0, ...runs.filter(r => r.day >= addDays(today, -28)).map(r => r.min));
    const cap = (LEVELS[input.level] || LEVELS.base).long, near = input.raceDate && input.raceDate >= today && input.raceDate <= addDays(today, 21);
    const grew = before && ran > before * 1.15;
    if (long && long.min >= 30 && !near && !grew && long.min + 5 <= cap && long.min <= longest + 2 && aheadMin <= ran * 1.1) {
      const w = resized(long.row, (long.min + 5) / long.min);
      if (w) { suggest(long, "longer", w, `${long.row.title}, ${long.min + 5} min`, "One small step, and only this one."); headline = "A good week. One small step is possible."; }
    }
  } else if (past.length && known === 0 && done === 0) {
    verdict = "silent"; headline = "No reports and no recorded runs. Ask how the week went before you change the plan.";
  } else {
    verdict = "steady"; headline = ahead.length ? "Nothing here asks for a change. Keep the plan." : "Nothing here asks for a change.";
  }
  if (!ahead.length && verdict !== "pain") headline += " The next 7 days are still empty.";
  changes.sort((a, b) => a.date.localeCompare(b.date));
  return { verdict, headline, facts, trends, attention: { pain: "now", missed: "soon", tired: "soon", hard: "soon", jump: "soon", silent: "soon" }[verdict] || null, changes, note: noteFor(verdict, pains[0]), next_empty: !ahead.length, from, to: addDays(today, -1) };
}
