/*
 * Athlevo Training Engine: a first draft of the next weeks for the coach. Pure, no I/O, no AI, no randomness.
 *
 * The rules come from the Athlevo Method (lib/server/athlevoMethod.js) and use its names: Foundation Run, Stability
 * Blocks (Control), Pressure Waves (Threshold), Surge Strides (Edge). The coach reads the reasons, the missing facts
 * and the warnings, changes what they want, and publishes. Nothing here reaches an athlete: the only thing that can be
 * saved from it is a coach draft (api/providers/index.js, coaching_dashboard_copy, mode "engine").
 *
 * A fact that is not on record is listed as missing. It is never guessed; where a number is assumed, the reasons say so.
 */
export const TRAINING_ENGINE_VERSION = "1.5.0";

const DAY = 86400000;
const num = v => (v === "" || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const key = v => (/^\d{4}-\d{2}-\d{2}/.test(String(v || "")) ? String(v).slice(0, 10) : null);
const addDays = (k, n) => new Date(Date.parse(k + "T00:00:00Z") + n * DAY).toISOString().slice(0, 10);
const between = (a, b) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / DAY);
const weekday = k => ((new Date(k + "T00:00:00Z").getUTCDay() + 6) % 7) + 1;   // 1 = Monday
const mondayOf = k => addDays(k, 1 - weekday(k));
const manilaDay = iso => (Number.isFinite(Date.parse(iso)) ? new Date(Date.parse(iso) + 8 * 3600000).toISOString().slice(0, 10) : null);
const to5 = v => Math.round(v / 5) * 5;
const DAY_NAME = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MIN_PER_KM = 7.5;   // only to turn a stated weekly distance into minutes, and said so in the reasons

export const LEVELS = Object.freeze({
  start: { label: "Starting out", long: 45 },
  base: { label: "Building a base", long: 90 },
  steady: { label: "Steady runner", long: 120 },
  strong: { label: "Experienced, high volume", long: 150 }
});
const PHASE_LABEL = { foundation: "Foundation", development: "Development", race: "Race preparation", taper: "Taper", recovery: "Recovery" };
// The coach's season plan in the engine's words. "other" says nothing about the training, so the race date decides there.
const SEASON = { base: "foundation", build: "development", peak: "race", taper: "taper", race: "taper", recovery: "recovery" };

/* ───────── what is on record ───────── */

function raceDistance(goal) {
  const t = String(goal || "").toLowerCase();
  if (/half|21\s?k/.test(t)) return 21.1;
  if (/marathon|42\s?k/.test(t)) return 42.2;
  const m = t.match(/(\d+(?:\.\d+)?)\s?k(?:m|\b)/);
  return m ? Number(m[1]) : null;
}
const noInjury = t => /^(none|no|nil|n\/?a|wala|-|(no|none|wala|without)( \w+){0,2} (injur(y|ies)|pains?|niggles?|issues?|problems?))( (so far|now|right now|at the moment|currently))?[.!]?$/i.test(String(t || "").trim());
const said = (v, max) => String(v || "").replace(/\s+/g, " ").trim().slice(0, max) || null;

/** Running in the last four full weeks. Duplicated uploads of one run are the caller's to remove. */
function recentRunning(activities, today) {
  const runs = (Array.isArray(activities) ? activities : [])
    .filter(a => a && /run|jog/i.test(String(a.activity_type || a.sport_type || "")))
    .map(a => ({ reported: a.reported === true, day: manilaDay(a.start_date), min: (num(a.moving_time_seconds) || 0) / 60, km: (num(a.distance_meters) || 0) / 1000 }))
    .filter(r => r.day && r.day <= today && r.min >= 5);
  const thisWeek = mondayOf(today), from = addDays(thisWeek, -28);
  const weeks = [0, 0, 0, 0];
  let count = 0, longest = 0, reported = 0;
  for (const r of runs) {
    if (r.day >= from) longest = Math.max(longest, r.min);
    if (r.day < from || r.day >= thisWeek) continue;
    weeks[Math.floor(between(from, r.day) / 7)] += r.min; count++;
    if (r.reported) reported++;
  }
  // Without a watch, a week without a report is a week nobody told us about, not a week without running.
  const told = runs.length > 0 && runs.every(r => r.reported), full = weeks.filter(Boolean);
  if (told) return { any: full.length > 0, told, reported, weeks: weeks.map(Math.round), minutes: full.length ? full.reduce((a, b) => a + b, 0) / full.length : 0, perWeek: full.length ? count / full.length : 0, longest: Math.round(longest) };
  return { told: false, reported, any: runs.length > 0, weeks: weeks.map(Math.round), minutes: weeks.reduce((a, b) => a + b, 0) / 4, perWeek: count / 4, longest: Math.round(longest) };
}

function readFacts(input) {
  const p = input.profile || {}, today = input.today;
  const run = recentRunning(input.activities, today);
  const answers = (input.consultation && input.consultation.answers) || {}, count = (v, top) => { const n = num((String(v || "").match(/\d+(?:\.\d+)?/) || [])[0]); return n != null && n <= top ? n : null; };
  // The consultation is newer than sign-up, so its number counts.
  const statedKm = count(answers.weekly_km, 250) ?? num(p.weekly_distance), stated = statedKm == null ? null : statedKm * MIN_PER_KM;
  const birth = key(p.date_of_birth), age = birth ? Math.floor(between(birth, today) / 365.25) : num(p.age);
  const painDays = (Array.isArray(input.readiness) ? input.readiness : [])
    .filter(r => r && r.pain_present === true && key(r.readiness_date) && between(key(r.readiness_date), today) >= 0 && between(key(r.readiness_date), today) <= 14)
    .sort((a, b) => String(b.readiness_date).localeCompare(String(a.readiness_date)));
  // What they told the coach in the consultation fills what sign-up did not ask. Their words, never read as more than that.
  const told = input.consultation || {}, asked = manilaDay(told.consulted_at) || null;
  const raceDate = key(p.race_date) || key(answers.goal_date), goal = said(p.target_race || p.goal || answers.goal_race, 160);
  const painTold = said(answers.current_pain, 160), fresh = asked && between(asked, today) <= 30;
  return {
    today, run, statedKm, age, experience: count(answers.experience_years, 70) ?? num(p.experience_years), days: num(p.available_days) ?? num(p.training_days),
    minutes: run.any ? run.minutes : stated ?? 0, source: run.any ? (run.told ? "reported" : "recorded") : stated != null ? "stated" : "none",
    goal, distance: raceDistance(p.target_race) || raceDistance(p.goal) || raceDistance(answers.goal_race),
    raceDate: raceDate && raceDate >= today ? raceDate : null, racePast: Boolean(raceDate && raceDate < today),
    injury: [p.injury_history, answers.injury_history].map(t => said(t, 300)).sort((a, b) => Number(noInjury(a || "no")) - Number(noInjury(b || "no")) || Number(!a) - Number(!b))[0] || null,
    painTold: fresh && painTold && !noInjury(painTold) ? painTold : null, windows: said(answers.training_windows, 160), resultTold: Boolean(said(answers.last_race_result, 10)), lifeTold: Boolean(said(answers.sleep, 10) || said(answers.stress, 10)),
    breaks: (Array.isArray(input.breaks) ? input.breaks : []).map(b => ({ from: key(b.starts_on), to: key(b.ends_on), kind: b.kind || "break" })).filter(b => b.from && b.to && b.to >= today), season: (Array.isArray(input.phases) ? input.phases : []).map(p => ({ from: key(p.starts_on), to: key(p.ends_on), kind: p.kind, name: said(p.name, 60), focus: said(p.focus, 240), minutes: num(p.low_minutes) ? num(p.low_minutes) + (num(p.high_minutes) || 0) + (num(p.anaerobic_minutes) || 0) : null })).filter(p => p.from && p.to && p.to >= today).sort((a, b) => a.from.localeCompare(b.from)),
    pain: painDays[0] || null, painReport: input.painReport || null,
    equipment: equipmentOf(answers.strength_history), coached: coachedWeeks(input.coachedDays, run, today), verdict: (input.week && input.week.verdict) || null,
    sleep: num(p.sleep_hours), stress: String(p.stress_level || "").trim() || null, racePaces: input.paceSource === "confirmed_race"
  };
}

/** What they can train strength with, read from their own words. Unclear means none, and the coach can change it. */
export function equipmentOf(text) {
  const t = String(text || "").toLowerCase();
  const has = w => new RegExp(`\\b(${w})`).test(t) && !new RegExp(`\\b(no|not|without|wala\\w*|don'?t have|never)\\b[^.,;]{0,24}\\b(${w})`).test(t);
  return has("gym|barbell|squat rack|leg press|machines?") ? "gym" : has("dumb-?bells?|kettle-?bells?|dbs?\\b") ? "dumbbells" : "none";
}
/** How many of the last four full weeks had a published run from the coach, and running in it. */
function coachedWeeks(days, run, today) {
  const from = addDays(mondayOf(today), -28), seen = new Set();
  (Array.isArray(days) ? days : []).map(key).filter(d => d && d >= from && d < mondayOf(today)).forEach(d => seen.add(Math.floor(between(from, d) / 7)));
  return [...seen].filter(i => run.weeks[i] > 0).length;
}
/**
 * For an athlete already in coaching: where the next week stands, from how the last one went.
 * Null for someone new, after silence and while something hurts: the draft then starts carefully, as for a new athlete.
 */
function followOn(f) {
  if (f.coached < 2 || !f.verdict || f.verdict === "pain" || f.verdict === "silent") return null;
  const w = f.run.weeks, lastTwo = w.slice(-2).filter(Boolean);
  let built = 1;   // full weeks since the last clearly lighter one
  while (built < 4 && w[3 - built] > 0 && w[4 - built] >= w[3 - built] * 0.85) built++;
  // The fuller of the last two weeks, so a lighter week does not pull the plan down. Never above the month's average by
  // more than a tenth: one big week is not a new level.
  const level = Math.min(Math.max(0, ...lastTwo), f.minutes * 1.1) || f.minutes;
  return { level, built, hold: f.verdict !== "good", back: f.verdict === "missed" || f.verdict === "tired", softer: f.verdict === "hard" };
}
const FOLLOW_WORDS = {
  good: "They did the last week well, so this one takes a small step.", missed: "They missed much of the last week, so this one is about a tenth shorter and has no hard workout. Nothing is made up.",
  tired: "They sounded tired or unwell, so the first week is about a tenth shorter and has no hard workout.", hard: "The last week felt harder than planned, so the time stays the same and the hard workout is shorter.",
  jump: "The time stays the same this week, so their body can catch up.", steady: "The last week was not complete enough to build on, so the time stays the same."
};

/** The athlete's level alone, for the weekly review. */
export const trainingLevel = input => levelOf(readFacts(input));

function levelOf(f) {
  if (f.minutes < 60 || (!f.experience && f.minutes < 90)) return "start";
  if (f.minutes < 180) return "base";
  return f.minutes >= 330 && f.experience >= 4 ? "strong" : "steady";
}

/** What the coach should still ask. Each item is one question, in the order that changes the plan most. */
function missingFacts(f) {
  const out = [], ask = (k, text, effect) => out.push({ key: k, text, effect });
  if (!f.injury) ask("injury", "Any injury or pain now, or in the last 12 months?", "The draft assumes none.");
  if (f.source === "none") ask("volume", "How much do they run in a normal week now?", "Without it the draft starts at the lowest level.");
  else if (f.source === "stated") ask("activities", "No runs are recorded. Can they connect a watch, or tell you their last four weeks?", "The draft uses the weekly distance they typed at sign-up.");
  else if (f.source === "reported") ask("activities", "No watch is connected. Did they run more than they reported?", "The draft uses only the workouts they reported.");
  if (!f.days && !f.windows) ask("days", "How many days a week can they train, and which ones?", "The draft uses 3 days.");
  if (!f.goal) ask("goal", "What is their main goal?", "The draft builds general endurance.");
  if (f.racePast) ask("race_date", "Their race date has passed. What is the next race?", "The draft has no race in it.");
  else if (f.distance && !f.raceDate) ask("race_date", "Is there a race date?", "Without a date the draft stays in Foundation.");
  if (f.experience == null) ask("experience", "How long have they been running?", "The draft treats them as new.");
  if (!f.racePaces && !f.resultTold) ask("result", "A recent race or time trial result?", "Workouts use effort, not pace, until there is one.");
  if (f.age == null) ask("age", "Their date of birth?", "Needed to rule out a minor.");
  if (f.sleep == null && !f.stress && !f.lifeTold) ask("life", "How are sleep, work hours and stress?", "These draw on the same capacity as training.");
  return out;
}

/** The open questions in words for the athlete, as one message the coach edits and sends. Nothing is sent from here. */
const ASK_ATHLETE = {
  injury: "Do you have any injury or pain now, or have you had one in the last 12 months?", volume: "How many kilometers do you run in a normal week right now?", activities: "About how much did you run in each of the last four weeks? Runs you did not report count too.",
  days: "Which days can you train, and how much time do you have on each?", goal: "What is your main goal right now?", race_date: "What is your next race, and when is it?", experience: "How long have you been running?",
  result: "What is your most recent race or time trial result?", age: "What is your date of birth?", life: "How are your sleep, work hours and stress lately?", strength: "Have you done strength training before, and what equipment do you have?"
};
const MAX_QUESTIONS = 6; // a longer list does not get answered; the order is the one that changes the plan most
export function askMessage(missing, flags) {
  const hurt = (flags || []).some(f => /^(pain|pain_told|injury|break_injury)$/.test(f.key));
  const list = [hurt ? "How is your pain or injury today? Does it change how you walk or run?" : null, ...(missing || []).map(m => ASK_ATHLETE[m.key])].filter(Boolean).slice(0, MAX_QUESTIONS);
  return list.length ? `To get your next weeks right, could you help me with ${list.length === 1 ? "one question" : "a few questions"}?\n\n${list.map((q, i) => list.length === 1 ? q : `${i + 1}. ${q}`).join("\n")}\n\nShort answers are fine.` : null;
}

/** stop: read before anything else. check: decide on it. info: good to know. */
function riskFlags(f, level) {
  const out = [], flag = (k, lvl, text, effect) => out.push({ key: k, level: lvl, text, effect: effect || null });
  if (f.pain) {
    const s = num(f.pain.pain_severity);
    flag("pain", "stop", `Pain reported on ${key(f.pain.readiness_date)}${f.pain.pain_location ? `, ${String(f.pain.pain_location).slice(0, 60)}` : ""}${s != null ? `, ${s} of 10` : ""}.`, "Talk to them first. The draft has easy running only, less of it, and no strength.");
  } else if (f.painReport) flag("pain", "stop", `Pain mentioned in a workout report on ${f.painReport}.`, "Talk to them first. The draft has easy running only, less of it, and no strength.");
  if (f.injury && !noInjury(f.injury)) flag("injury", "stop", `Injury on record: "${f.injury.slice(0, 160)}".`, "The draft has no hard workouts until you add them.");
  if (f.painTold) flag("pain_told", "stop", `Pain or a limitation they told you about: "${f.painTold}".`, "Talk to them first. The draft has easy running only, less of it, and no strength.");
  const ends = addDays(f.today, 28);
  f.breaks.filter(b => b.from <= ends).forEach(b => {
    const hurt = b.kind === "injury", ill = b.kind === "illness", when = b.from <= f.today ? `until ${b.to}` : `from ${b.from} to ${b.to}`;
    flag(hurt ? "break_injury" : "break", hurt ? "stop" : ill ? "check" : "info", `${hurt ? "Injured, on a break" : ill ? "Unwell, on a break" : "On a break"} ${when}.`, "The draft leaves those days free, and starts again easily after them.");
  });
  if (f.age != null && f.age < 18) flag("minor", "stop", `They are ${f.age} years old.`, "Athlevo coaching is meant for adults. Decide with a parent or guardian.");
  if (f.age != null && f.age >= 60) flag("age", "check", `They are ${f.age} years old.`, "Ask about medical clearance before hard training.");
  if (f.source === "recorded" && f.statedKm >= 10 && f.minutes < f.statedKm * MIN_PER_KM * 0.5) flag("volume_gap", "check", `They said ${f.statedKm} km a week, but the last four weeks show about ${Math.round(f.minutes)} minutes a week.`, "The draft starts from what is recorded.");
  const [a, b, c, last] = f.run.weeks, before = (a + b + c) / 3;
  if (f.source === "recorded" && before >= 40 && last > before * 1.5) flag("load_jump", "check", `Last week was ${last} minutes, after about ${Math.round(before)} a week before it.`, "The draft does not build on that week.");
  if (f.raceDate && f.distance) {
    const weeks = Math.floor(between(f.today, f.raceDate) / 7), need = f.distance > 30 ? [16, 180] : f.distance > 15 ? [10, 110] : [6, 60];
    if (weeks < need[0] && f.minutes < need[1]) flag("race_close", "check", `${f.goal} is ${weeks} ${weeks === 1 ? "week" : "weeks"} away and they run about ${Math.round(f.minutes)} minutes a week.`, "Agree on a goal such as finishing well. The draft does not rush the build.");
  }
  if (f.days >= 7) flag("days", "info", "They chose 7 training days.", "The draft keeps at least one full rest day.");
  if (f.sleep != null && f.sleep < 6) flag("sleep", "check", `They sleep about ${f.sleep} hours.`, "Keep hard workouts few until this is better.");
  if (/high|very|mataas/i.test(f.stress || "")) flag("stress", "check", "They report high stress.", "Keep hard workouts few until this is better.");
  if (level === "start") flag("start", "info", "New to running, or coming back from very little.", "The draft uses run-walk.");
  return out;
}

/* ───────── workouts ───────── */

const min = value => ({ unit: "min", value }), rpe = (lo, hi) => ({ kind: "rpe", min: lo, max: hi });
const step = (type, duration, target, note) => ({ type, duration, target, ...(note ? { note } : {}) });
const TALK = "You can speak in full sentences. In the heat, slow down and keep the effort.";

export function foundation(minutes, strides) {
  const steps = [step("steady", min(minutes - (strides ? 8 : 0)), rpe(3, 4))];
  if (strides) steps.push({ type: "repeat", reps: 6, steps: [step("work", { unit: "m", value: 80 }, rpe(8, 9), "Fast and relaxed, never a sprint"), step("recovery", min(1), { kind: "none" }, "Walk or jog")] });
  return { kind: "easy", edge: strides ? 2 : 0, title: strides ? "Foundation Run + Surge Strides" : "Foundation Run", session_type: "Easy", intensity: "Ground · talk test", target_rpe: "3-4", minutes,
    description: strides ? "Easy aerobic running, then short relaxed strides for leg speed and form." : "Easy running that builds your aerobic base.", notes: TALK, structure: { steps } };
}
function longRun(minutes) {
  return { kind: "long", title: "Foundation Long Run", session_type: "Long run", intensity: "Ground · talk test", target_rpe: "3-4", minutes,
    description: "Your longest run of the week. It builds endurance, so finish feeling you could do more.", notes: minutes >= 75 ? TALK + " Bring water, and take some carbohydrate every 30 to 40 minutes." : TALK, structure: { steps: [step("steady", min(minutes), rpe(3, 4))] } };
}
const WALK = [[1, 2], [2, 2], [3, 2], [4, 2], [5, 1]];
export function runWalk(stage, minutes, long) {
  const [r, w] = WALK[clamp(stage, 0, WALK.length - 1)], reps = clamp(Math.round((minutes - 8) / (r + w)), 3, 20);
  return { kind: long ? "long" : "easy", title: long ? "Long run-walk" : "Run-walk", session_type: long ? "Long run" : "Easy", intensity: "Easy run-walk", target_rpe: "3-4", minutes: 8 + reps * (r + w),
    description: `Run ${r} min, walk ${w} min, ${reps} times. Builds the habit and lets your legs adapt.`, notes: "Run slowly enough to talk. If anything hurts, walk, and tell your coach.",
    structure: { steps: [step("warmup", min(5), { kind: "none" }, "Brisk walk"), { type: "repeat", reps, steps: [step("work", min(r), rpe(3, 4), "Easy run"), step("recovery", min(w), { kind: "none" }, "Walk")] }, step("cooldown", min(3), { kind: "none" }, "Easy walk")] } };
}
function intervals(kind, work, racePaces) {
  const control = kind === "control", each = control ? (work >= 24 ? 8 : 6) : (work >= 20 ? 5 : 4), rest = control ? 2 : 1.5;
  const reps = clamp(Math.round(work / each), 3, control ? 5 : 6);
  const target = control ? rpe(5, 6) : racePaces ? { kind: "zone", zone: "threshold" } : rpe(6, 7);
  return { kind: "hard", zone: kind, work: reps * each, title: control ? "Stability Blocks" : "Pressure Waves", session_type: control ? "Tempo" : "Threshold",
    intensity: control ? "Control (steady) · RPE 5-6" : "Threshold · comfortably hard", target_rpe: control ? "5-6" : "6-7", minutes: Math.round(20 + reps * (each + rest)),
    description: control ? `${reps} x ${each} min steady, ${rest} min easy between. Teaches you to hold rhythm when you get tired.` : `${reps} x ${each} min at threshold, 90 s easy between. Raises the pace you can hold for a long time.`,
    notes: control ? "Short phrases only, but never a fight. If the last block is a struggle, the first was too fast." : "Controlled, not raced. Stop early if your form falls apart or you cannot hold the effort.",
    structure: { steps: [step("warmup", min(12), rpe(3, 4)), { type: "repeat", reps, steps: [step("work", min(each), target), step("recovery", min(rest), rpe(2, 3), "Easy jog")] }, step("cooldown", min(8), rpe(2, 3))] } };
}
const ex = (name, sets, reps, notes) => ({ name, sets, reps, load: { type: "bodyweight" }, rest_seconds: 45, ...(notes ? { notes } : {}) });
const STRENGTH = {
  easy: [[ex("Bodyweight squat", 2, "10"), ex("Glute bridge", 2, "12"), ex("Calf raise", 2, "12"), ex("Side plank", 2, "20s", "Each side"), ex("Dead bug", 2, "8", "Each side")],
    [ex("Reverse lunge", 2, "8", "Each leg"), ex("Glute bridge", 2, "12"), ex("Push-up", 2, "8", "On your knees or a wall if needed"), ex("Calf raise", 2, "15"), ex("Plank", 2, "20s")]],
  full: [[ex("Split squat", 3, "8", "Each leg"), ex("Single-leg Romanian deadlift", 3, "8", "Each leg"), ex("Single-leg calf raise", 3, "10", "Each leg"), ex("Side plank", 2, "30s", "Each side"), ex("Dead bug", 2, "10", "Each side")],
    [ex("Step-up", 3, "8", "Each leg"), ex("Single-leg glute bridge", 3, "10", "Each leg"), ex("Push-up", 3, "8"), ex("Calf raise", 3, "15"), ex("Plank", 2, "40s")]]
};
// With weights the effort decides the load: nobody's kilos are guessed. Two or more repetitions always stay in reserve.
const wx = (name, sets, reps, effort, notes) => ({ name, sets, reps, load: { type: "rpe", value: effort }, rest_seconds: 90, ...(notes ? { notes } : {}) });
const WEIGHTS = {
  dumbbells: e => [[wx("Goblet squat", 3, "8", e), wx("Dumbbell Romanian deadlift", 3, "8", e), wx("One-arm dumbbell row", 2, "10", e, "Each side"), ex("Single-leg calf raise", 3, "10", "Each leg"), ex("Side plank", 2, "30s", "Each side")],
    [wx("Dumbbell split squat", 3, "8", e, "Each leg"), wx("Dumbbell hip thrust", 3, "10", e), wx("Dumbbell floor press", 2, "8", e), wx("Dumbbell calf raise", 3, "12", e), ex("Dead bug", 2, "10", "Each side")]],
  gym: e => [[wx("Back squat", 3, "6", e), wx("Romanian deadlift", 3, "8", e), wx("Seated cable row", 2, "10", e), wx("Standing calf raise", 3, "10", e), ex("Side plank", 2, "30s", "Each side")],
    [wx("Leg press", 3, "8", e), wx("Hip thrust", 3, "8", e), wx("Dumbbell bench press", 2, "8", e), wx("Seated calf raise", 3, "12", e), ex("Dead bug", 2, "10", "Each side")]]
};
export const EQUIPMENT = Object.freeze({ none: "no equipment", dumbbells: "dumbbells", gym: "gym" });
function strength(level, n, kit) {
  const newer = level === "start" || level === "base", letter = n % 2 ? "B" : "A", weighted = WEIGHTS[kit];
  const set = weighted ? weighted(newer ? 6 : 7)[n % 2] : (newer ? STRENGTH.easy : STRENGTH.full)[n % 2];
  return { kind: "strength", title: `${kit === "gym" ? "Gym" : kit === "dumbbells" ? "Dumbbell" : "Home"} strength ${letter}`, session_type: "Strength", sport: "strength", minutes: 0, strength: { v: 1, focus: `Strength for runners, ${EQUIPMENT[weighted ? kit : "none"]}`, exercises: set } };
}

/* ───────── the weeks ───────── */

const USUAL_DAYS = { 2: [3, 7], 3: [2, 4, 7], 4: [2, 4, 6, 7], 5: [2, 3, 4, 6, 7], 6: [2, 3, 4, 5, 6, 7] };
const apart = (a, b) => Math.min(Math.abs(a - b), 7 - Math.abs(a - b));

/** Long run on the weekend when there is one; hard days never next to it or to each other. */
function layDays(days, hardWanted) {
  const long = days.includes(7) ? 7 : days.includes(6) ? 6 : days[days.length - 1], hard = [];
  while (hard.length < hardWanted) {
    const next = days.filter(d => d !== long && !hard.includes(d) && [long, ...hard].every(x => apart(x, d) > 1))
      .sort((a, b) => (hard.length ? 0 : Math.abs(a - 4) - Math.abs(b - 4)) || apart(b, long) - apart(a, long) || a - b)[0];
    if (!next) break;
    hard.push(next);
  }
  return { long, hard };
}

/** The coach's own phase for a week: the one that holds race day, or else its Thursday, so most of the week. */
function seasonOf(monday, f) {
  const mid = f.raceDate && f.raceDate >= monday && f.raceDate <= addDays(monday, 6) ? f.raceDate : addDays(monday, 3), p = f.season.find(s => s.from <= mid && s.to >= mid);
  return p && SEASON[p.kind] ? p : null;
}
function phaseFor(monday, f) {
  const own = seasonOf(monday, f);
  return own ? SEASON[own.kind] : phaseByRace(monday, f);
}
function phaseByRace(monday, f) {
  if (!f.raceDate) return "foundation";
  const weeks = Math.floor(between(monday, f.raceDate) / 7);
  if (weeks <= (f.distance > 15 ? 2 : 1)) return "taper";
  return weeks <= 6 ? "race" : weeks <= 12 ? "development" : "foundation";
}
/** What came from the coach's season plan, one line for each phase the draft touches. */
function seasonWords(weeks, f) {
  const seen = [];
  for (const w of weeks) { const p = seasonOf(w.start, f); if (p && !seen.includes(p)) seen.push(p); }
  return seen.map(p => `Follows your season plan: ${p.name || PHASE_LABEL[SEASON[p.kind]]}, ${p.from} to ${p.to}${p.focus ? `, "${p.focus}"` : ""}.${p.minutes ? ` Never above your ${p.minutes} minutes a week; it gets there step by step.` : ""}`);
}
/** Weeks where the plan and the race date say different things. The plan is followed, and the coach is told. */
function seasonFlag(weeks, f) {
  if (!f.raceDate) return null;
  // Coaches taper one to three weeks, so only race week without a taper, or a taper long before the race, is worth a word.
  const w = weeks.find(x => { const to = Math.floor(between(x.start, f.raceDate) / 7); return seasonOf(x.start, f) && x.phase !== "recovery" && (x.phase === "taper" ? to > 3 : to === 0); });
  return w ? { key: "season_race", level: "check", text: `Your season plan has ${PHASE_LABEL[w.phase]} in the week of ${w.start}, but the race is on ${f.raceDate}.`, effect: "The draft follows your plan. Change the plan or the race date if one of them is old." } : null;
}
/** A race between 3 and 60 weeks away and no season plan: the coach can make one from a template (js/coachStudioRetention.js). */
function seasonOffer(f, flags) {
  if (!f.raceDate || f.season.length || flags.some(x => x.level === "stop")) return null;
  const weeks = Math.floor(between(mondayOf(f.today), f.raceDate) / 7);
  return weeks >= 3 && weeks < 60 ? { race: f.goal, race_date: f.raceDate, weeks } : null;
}
function hardFor(level, phase, week, runs, easyOnly) {
  if (easyOnly || phase === "recovery" || level === "start" || runs < 3 || week === 0) return [];   // a new athlete's first week is for getting to know them
  if (level === "base") return phase === "foundation" || phase === "taper" ? [] : ["control"];
  if (phase === "foundation") return ["control"];
  if (phase === "taper") return ["threshold"];
  return level === "strong" && runs >= 5 ? ["threshold", "control"] : phase === "race" && week % 2 ? ["control"] : ["threshold"];
}

/**
 * @param input profile, activities, readiness, painReport (date), paceSource ("confirmed_race" or not), today (Manila date)
 * @param input.phases the coach's season plan (coaching_phases). It decides the phase; the race date does where there is none
 * @param input.coachedDays dates of their published runs, and input.week what reviewTrainingWeek says of the last seven days:
 *        with both, the draft continues from there instead of starting over
 * @param input.options equipment none, dumbbells or gym; weeks 1-4, startOn (date), days [1..7] (1 = Monday), strength 0-2 a week
 * @returns {{ level, phase, missing, flags, reasons, weeks: Array<{ start, phase, minutes, sessions }>, sessions: Array }}
 *          `sessions[].input` is what the coach's save code accepts, unchanged.
 */
export function draftTrainingPlan(input) {
  const o = input.options || {}, f = readFacts(input), level = levelOf(f);
  const missing = missingFacts(f), flags = riskFlags(f, level);
  const inPain = Boolean(f.pain || f.painReport || f.painTold || f.breaks.some(b => b.kind === "injury")), easyOnly = inPain || Boolean(f.injury && !noInjury(f.injury));
  const weeksWanted = clamp(Math.round(num(o.weeks) || 4), 1, 4);
  const startOn = key(o.startOn) && key(o.startOn) >= f.today ? key(o.startOn) : f.today;
  const first = mondayOf(startOn);

  // Days: the coach's choice, or the number the athlete gave. Fewer when there is too little running to spread out.
  let days = Array.from(new Set((Array.isArray(o.days) ? o.days : []).map(Number).filter(d => d >= 1 && d <= 7))).sort((a, b) => a - b);
  const chosen = days.length >= 2;
  const given = clamp(Math.round(f.days || 3), 2, 6);
  if (!chosen) days = USUAL_DAYS[level === "start" ? Math.min(given, 3) : clamp(Math.min(given, Math.floor((f.minutes * 1.1) / 25)), 2, 6)];
  if (days.length === 7) days = days.filter(d => d !== 1);
  const runs = days.length;

  const follow = easyOnly ? null : followOn(f), kit = EQUIPMENT[o.equipment] ? o.equipment : f.equipment;
  let base = level === "start" ? runs * 28 : Math.max(follow ? follow.level * (follow.back ? 0.9 : 1) : f.minutes, runs * 20);
  if (inPain && level !== "start") base *= 0.8;
  const perWeek = inPain ? 0 : clamp(o.strength == null ? 2 : Math.round(num(o.strength) || 0), 0, 2);

  let asked = null;   // what the first full week would have been without the limits on single runs
  const weeks = [], sessions = [], away = date => f.breaks.some(b => date >= b.from && date <= b.to);
  // n: full training weeks so far. A week with a break in it does not count as one. Someone already in coaching starts further on.
  const STEP = i => [1, 1.06, 1.12, 0.9][i % 4] * Math.pow(1.06, Math.floor(i / 4)), started = follow ? Math.min(3, follow.built) : 0;
  let previous = null, n = started, held = Boolean(follow && follow.hold);
  for (let w = 0; w < weeksWanted; w++) {
    const monday = addDays(first, w * 7);
    if (f.raceDate && monday > f.raceDate) break;
    const phase = phaseFor(monday, f), toRace = f.raceDate ? Math.floor(between(monday, f.raceDate) / 7) : null;
    const own = seasonOf(monday, f), rest = phase === "recovery", hold = held && !(n % 4 === 3), lighter = n % 4 === 3 && phase !== "taper" && !rest && !easyOnly && !(follow && level === "start");
    let total = base * (easyOnly || hold ? 1 : follow ? STEP(n) / STEP(started - 1) : STEP(n));
    if (phase === "taper") total = base * (toRace === 0 ? 0.5 : toRace === 1 ? 0.65 : 0.8);
    if (rest) total = base * 0.6;
    if (own && own.minutes) total = Math.min(total, own.minutes);   // the coach's weekly minutes are a ceiling, never a reason to jump
    const wanted = held && follow.back ? [] : hardFor(level, phase, n, runs, easyOnly), { long, hard } = layDays(days, wanted.length);
    const plan = new Map();
    const quality = hard.map((d, i) => {
      const control = wanted[i] === "control", share = clamp(total * (control ? 0.14 : 0.08), 12, control ? 40 : 30);
      const s = intervals(wanted[i], share * (lighter || phase === "taper" ? 0.7 : held && follow.softer ? 0.75 : 1), f.racePaces);
      plan.set(d, s); return s.minutes;
    }).reduce((a, b) => a + b, 0);
    if (level === "start") {
      const stage = (f.minutes >= 30 ? 1 : 0) + (easyOnly || rest ? 0 : follow ? f.coached - (follow.hold ? 1 : 0) + w : lighter ? 1 : n);
      days.forEach(d => plan.set(d, runWalk(stage, 28, false)));
      if (!easyOnly && !rest && n > 0 && !lighter && !(held && follow.back)) plan.set(long, runWalk(stage, 34, true));
    } else {
      const share = { 2: 0.55, 3: 0.42, 4: 0.35, 5: 0.3, 6: 0.27 }[runs];
      const room = f.run.longest ? f.run.longest * 1.1 + 5 + (n - started) * 5 : 60 + n * 5;   // never far beyond what they have done lately
      const longMin = to5(clamp(total * share, 30, Math.max(30, Math.min(LEVELS[level].long, room))));
      plan.set(long, longRun(longMin));
      const easyDays = days.filter(d => !plan.has(d)), each = to5(clamp((total - longMin - quality) / Math.max(1, easyDays.length), 20, Math.min(75, longMin)));
      // Strides: one easy day, from the second week, not the day before the long run when another day is free.
      const stride = !easyOnly && !rest && !(held && follow.back) && n > 0 && each >= 25 ? easyDays.filter(d => apart(d, long) > 1)[0] || easyDays[0] : null;
      easyDays.forEach(d => plan.set(d, foundation(each, d === stride)));
    }
    // Strength goes on easy days, so a rest day stays a rest day.
    const lifts = phase === "taper" ? (toRace === 0 ? 0 : Math.min(1, perWeek)) : rest ? Math.min(1, perWeek) : perWeek;
    const isHard = d => plan.has(d) && plan.get(d).kind !== "easy", tomorrow = d => (d % 7) + 1;
    const liftDays = days.filter(d => !isHard(d)).sort((a, b) => Number(isHard(tomorrow(a))) - Number(isHard(tomorrow(b))) || a - b).slice(0, lifts).sort((a, b) => a - b);
    const week = { start: monday, phase, phase_label: PHASE_LABEL[phase], lighter, sessions: [] };
    const put = (date, s, race) => {
      const { kind, zone, work, edge, minutes, ...fields } = s;
      const row = { date, day: DAY_NAME[weekday(date)], kind, zone: zone || (kind === "strength" ? null : "ground"), work: work || 0, edge: edge || 0, minutes, title: s.title, input: { session_date: date, sport: "run", ...fields, ...(race ? { duration_minutes: null } : {}) } };
      week.sessions.push(row); sessions.push(row);
    };
    for (let d = 1; d <= 7; d++) {
      const date = addDays(monday, d - 1);
      if (date < startOn || (away(date) && date !== f.raceDate)) continue;
      if (f.raceDate && date > f.raceDate) break;
      if (date === f.raceDate) {
        put(date, { kind: "race", title: `Race: ${f.goal || "race day"}`.slice(0, 150), session_type: "Race", minutes: 0, description: "Race day. Your coach adds the race plan here.", intensity: "Race" }, true); break;
      }
      const s = plan.get(d);
      // The two days before a race stay short or free.
      if (s && !(f.raceDate && between(date, f.raceDate) === 1) && !(f.raceDate && between(date, f.raceDate) <= 3 && s.kind !== "easy")) put(date, f.raceDate && between(date, f.raceDate) <= 3 && level !== "start" ? foundation(20, false) : s);
      if (liftDays.includes(d) && !(f.raceDate && between(date, f.raceDate) <= 4)) put(date, strength(level, liftDays.indexOf(d), kit));
    }
    week.minutes = week.sessions.reduce((a, s) => a + s.minutes, 0);
    week.change = previous ? Math.round((week.minutes / previous - 1) * 100) : null;
    previous = week.minutes || previous;
    if (w === 0 && level !== "start" && startOn === monday && phase !== "taper" && !f.breaks.length) asked = total;
    weeks.push(week);
    if (week.sessions.length && ![1, 2, 3, 4, 5, 6, 7].some(d => away(addDays(monday, d - 1)))) { if (!hold) n++; held = false; }
  }

  if (asked && weeks[0].minutes < asked * 0.85) flags.push({ key: "few_days", level: "info", text: `On ${runs} days this week comes to ${weeks[0].minutes} minutes, below the ${Math.round(asked)} it could be.`, effect: "Single runs have a longest length. Add a day, or make a run longer yourself." });
  const clash = seasonFlag(weeks, f);
  if (clash) flags.push(clash);
  const reasons = [
    f.source === "recorded" ? `Starts from about ${Math.round(f.minutes)} minutes a week, the average of the last four full weeks${f.run.longest ? `. Longest recent run: ${f.run.longest} minutes` : ""}.`
      : f.source === "reported" ? `Starts from about ${Math.round(f.minutes)} minutes a week, from ${f.run.reported} ${f.run.reported === 1 ? "workout" : "workouts"} they reported in the last four full weeks. Weeks without a report are left out.`
      : f.source === "stated" ? `Starts from the ${f.statedKm} km a week they told you, read as about ${Math.round(f.minutes)} minutes (at 7:30 a km, an assumption).` : "No running on record, so it starts at the lowest level.",
    `Level: ${LEVELS[level].label}.`,
    ...seasonWords(weeks, f),
    f.raceDate && weeks.length && seasonOf(weeks[0].start, f) ? `${f.goal || "The race"} is on ${f.raceDate}.`
      : !f.raceDate && weeks.length && seasonOf(weeks[0].start, f) ? null
      : f.raceDate ? `${f.goal || "The race"} is on ${f.raceDate}. First week: ${PHASE_LABEL[weeks.length ? weeks[0].phase : phaseFor(first, f)]}.` : "No race date, so it stays in Foundation: easy volume first.",
    chosen ? `Runs on ${days.map(d => DAY_NAME[d]).join(", ")}, as you chose.` : `Runs on ${days.map(d => DAY_NAME[d]).join(", ")}${runs < given ? `. They offered ${given} days, but there is too little running for more than ${runs} yet` : ". Change the days if theirs are different"}.`,
    f.windows ? `They told you when they can train: "${f.windows}". Choose the days to match.` : null,
    follow ? `Continues from their last weeks with you. ${FOLLOW_WORDS[f.verdict] || FOLLOW_WORDS.steady}` : null,
    level !== "start" && !easyOnly && !follow ? "No hard workout in the first week. That week shows you how they respond." : null,
    weeks.some(w => w.lighter) ? (follow ? "After three weeks of building, one week is lighter, so the work can settle." : "The fourth week is lighter, so the work can settle.") : null,
    perWeek ? `Strength sits on easy days, to keep the rest days free. It uses ${{ none: "no equipment", dumbbells: "dumbbells", gym: "gym machines and weights" }[kit]}${o.equipment ? ", as you chose" : f.equipment !== "none" ? ", from what they told you" : ""}.` : null
  ].filter(Boolean);

  // The tests allow none of these. If one ever slips through, the coach sees it before anything else.
  const problems = checkDraft(weeks);
  problems.forEach(p => flags.unshift({ key: "limits", level: "stop", text: `This draft breaks a training rule: ${p}.`, effect: "Correct it before you publish." }));

  return { version: TRAINING_ENGINE_VERSION, level, level_label: LEVELS[level].label, options: { weeks: weeksWanted, start_on: startOn, days, strength: perWeek, equipment: kit }, continues: Boolean(follow), race_paces: f.racePaces, missing, ask: askMessage(missing, flags), season_offer: seasonOffer(f, flags), flags, reasons, weeks, sessions, problems };
}

/**
 * The coach's own choices on a draft before it is saved: a workout left out, or one of their saved workouts in its place.
 * `swaps`: { "<date>|<kind>": "skip", "easy", "control", "threshold" or a library id }. The last three are for a hard workout. `library`: that coach's own saved workouts. Changes the draft in place.
 * While something has to be cleared up first, a run can be left out but not replaced: the draft is easy on purpose.
 */
export function applySwaps(draft, swaps, library, toInput) {
  const want = swaps && typeof swaps === "object" ? swaps : {}, byId = new Map((library || []).map(x => [String(x.id), x])), held = draft.flags.some(f => f.level === "stop"), refused = [];
  const pick = row => {
    const choice = want[`${row.date}|${row.kind}`];
    if (choice == null || choice === "") return row;
    if (choice === "skip") return null;
    if (choice === "easy" || choice === "control" || choice === "threshold") {
      if (choice === row.zone) return row;
      if (row.kind !== "hard") { refused.push(row.title); return row; }
      const made = choice === "easy" ? foundation(to5(row.minutes), false) : intervals(choice, row.work, draft.race_paces), { kind, zone, work, edge, minutes, ...fields } = made;
      return { ...row, from: row.kind, kind, zone: zone || "ground", work: work || 0, edge: edge || 0, minutes, title: fields.title, input: { session_date: row.date, sport: "run", ...fields } };
    }
    const item = byId.get(String(choice)), strength = row.kind === "strength";
    if (!item || row.kind === "race" || (item.sport === "strength") !== strength || held) { refused.push(row.title); return row; }
    return { ...row, zone: null, work: 0, edge: 0, own: true, minutes: strength ? 0 : Math.round(num(item.summary && item.summary.duration_minutes) || row.minutes), title: item.name, input: toInput(item, row.date) };
  };
  let previous = null;
  draft.weeks.forEach(w => {
    w.sessions = w.sessions.map(pick).filter(Boolean);
    w.minutes = w.sessions.reduce((a, s) => a + s.minutes, 0);
    w.change = previous ? Math.round((w.minutes / previous - 1) * 100) : null; previous = w.minutes || previous;
  });
  draft.sessions = draft.weeks.flatMap(w => w.sessions);
  // The coach may go past the engine's limits on purpose, so this is a remark and not a stop.
  if (draft.sessions.some(s => s.own && s.kind !== "strength")) checkDraft(draft.weeks).forEach(p => draft.flags.push({ key: "own_choice", level: "check", text: `With your workout: ${p}.`, effect: null }));
  return { draft, refused };
}

/** The Method's limits, checked on the finished draft. Anything listed here is a fault of the engine. */
export function checkDraft(weeks) {
  const out = [], hardDates = [];
  weeks.forEach((w, i) => {
    const runs = w.sessions.filter(s => s.kind !== "strength" && s.kind !== "race"), total = runs.reduce((a, s) => a + s.minutes, 0);
    const sum = z => runs.filter(s => s.zone === z).reduce((a, s) => a + s.work, 0);
    if (new Set(w.sessions.map(s => s.date)).size > 6) out.push(`week ${i + 1}: no rest day`);
    if (total && (sum("control") + sum("threshold")) / total > 0.35) out.push(`week ${i + 1}: too little easy running`);
    if (runs.filter(s => s.zone === "threshold").length > 2) out.push(`week ${i + 1}: too many threshold sessions`);
    runs.filter(s => s.kind === "hard" || s.kind === "long").forEach(s => hardDates.push(s.date));
  });
  hardDates.sort().forEach((d, i) => { if (i && between(hardDates[i - 1], d) < 2) out.push(`hard days next to each other: ${hardDates[i - 1]} and ${d}`); });
  const totals = weeks.filter(w => w.phase !== "taper" && w.phase !== "recovery").map(w => w.minutes);
  totals.forEach((t, i) => { const top = Math.max(0, ...totals.slice(0, i)); if (i > 1 && top && t > top * 1.15 + 10) out.push(`week ${i + 1}: grows too fast`); });
  return out;
}
