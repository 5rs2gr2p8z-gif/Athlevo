// Weekly review: honest about what is not known, few changes, and every change is one the coach's editor accepts.
import { reviewTrainingWeek, kindOf } from "../lib/server/trainingReview.js";
import { draftTrainingPlan } from "../lib/server/trainingEngine.js";
import { sanitizeCoachWorkoutInput } from "../lib/server/coachTraining.js";
let pass = 0, fail = 0; const check = (n, ok, note) => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} — ${n}${ok ? "" : ": " + JSON.stringify(note)}`); };
const today = "2027-02-08", day = n => new Date(Date.parse(today) + n * 86400000).toISOString().slice(0, 10);
const steady = m => ({ v: 1, sport: "run", steps: [{ type: "steady", duration: { unit: "min", value: m }, target: { kind: "rpe", min: 3, max: 4 } }] });
const blocks = { v: 1, sport: "run", steps: [{ type: "warmup", duration: { unit: "min", value: 12 }, target: { kind: "rpe", min: 3, max: 4 } }, { type: "repeat", reps: 4, steps: [{ type: "work", duration: { unit: "min", value: 8 }, target: { kind: "rpe", min: 5, max: 6 } }, { type: "recovery", duration: { unit: "min", value: 2 }, target: { kind: "none" } }] }] };
const S = (id, n, title, session_type, duration_minutes, extra = {}) => ({ id, session_date: day(n), title, session_type, sport: "run", duration_minutes, coach_draft: false, ...extra });
const past = [S("p1", -6, "Foundation Run", "Easy", 40, { target_rpe: "3-4" }), S("p2", -4, "Stability Blocks", "Tempo", 52, { target_rpe: "5-6" }), S("p3", -1, "Foundation Long Run", "Long run", 70, { target_rpe: "3-4" })];
const next = [S("n1", 1, "Foundation Run", "Easy", 40, { structure: steady(40), target_rpe: "3-4" }), S("n2", 3, "Stability Blocks", "Tempo", 52, { structure: blocks, target_rpe: "5-6", description: "4 x 8 min steady" }), S("n3", 6, "Foundation Long Run", "Long run", 70, { structure: steady(70), target_rpe: "3-4" })];
const done = (id, rpe, more = {}) => ({ training_session_id: id, status: "completed", actual_rpe: rpe, completed_at: day(-2) + "T08:00:00Z", ...more });
const run = (n, min) => ({ start_date: day(n) + "T00:00:00Z", moving_time_seconds: min * 60, activity_type: "Run" });
const history = [-27, -25, -22, -20, -18, -15, -13, -11, -8].map((n, i) => run(n, i % 3 === 2 ? 70 : 45));
const go = o => reviewTrainingWeek({ today, sessions: [...past, ...next], executions: [], activities: history, readiness: [], level: "steady", ...o });
const accepted = r => r.changes.every(c => !c.workout || sanitizeCoachWorkoutInput(c.workout, {}).ok);

let r = go({}); check("no reports are shown as no reports, not as missed", r.verdict === "silent" && /3 without a report/.test(r.facts[0]) && !r.changes.length, r);
r = go({ executions: [done("p1", 4), done("p2", 6), done("p3", 4)], activities: [...history, run(-6, 40), run(-4, 52), run(-1, 70)] });
check("a good week: one small step, on the long run only", r.verdict === "good" && r.changes.length === 1 && r.changes[0].session_id === "n3" && /75 min/.test(r.changes[0].after) && accepted(r) && sanitizeCoachWorkoutInput(r.changes[0].workout, {}).value.duration_minutes === 75, r);
r = go({ activities: [...history, run(-6, 40), run(-4, 52), run(-1, 70)] }); check("a run from the watch on the day counts as done", /3 done, 0 skipped/.test(r.facts[0]), r.facts);
r = go({ executions: [done("p1", 4), done("p2", 6, { pain_present: true, pain_location: "calf", pain_severity: 5 })] });
check("pain: the hard workout becomes easy, the long run shorter, talk first", r.verdict === "pain" && /calf/.test(r.headline) && r.changes.find(c => c.session_id === "n2").action === "easy" && r.changes.find(c => c.session_id === "n3").action === "shorter" && accepted(r) && !r.changes.some(c => c.action === "longer"), r);
r = go({ executions: [done("p1", 4)], readiness: [{ readiness_date: day(-1), pain_present: true, pain_severity: 3 }] }); check("pain from the daily check counts as well", r.verdict === "pain");
r = go({ executions: [done("p1", 4), { training_session_id: "p2", status: "skipped" }, { training_session_id: "p3", status: "skipped" }] }); check("skipped workouts: nothing is added", r.verdict === "missed" && r.changes.length === 2 && r.changes.every(c => c.action !== "longer") && accepted(r), r);
r = go({ executions: [done("p1", 7), done("p2", 6), done("p3", 4)] }); const cut = r.changes[0];
check("easy running felt hard: the next hard workout loses a repeat, and its old text goes", r.verdict === "hard" && r.changes.length === 1 && cut.session_id === "n2" && cut.workout.structure.steps[1].reps === 3 && cut.workout.description === null && accepted(r), r);
r = go({ sessions: [...past, ...next.map(s => ({ ...s, structure: null, description: s.id === "n2" ? "5 x 8 min, 2 min jog" : null }))], executions: [done("p1", 7), done("p2", 6)] });
check("a workout written as text is not rewritten: the coach opens it", r.changes[0].session_id === "n2" && r.changes[0].workout === null, r);
r = go({ sessions: [...past, ...next.map(s => ({ ...s, duration_minutes: s.duration_minutes * 2, structure: null }))], executions: [done("p1", 4), done("p2", 6), done("p3", 4)], activities: [run(-6, 40), run(-4, 52), run(-1, 70)] });
check("a jump in running time is pointed out", r.verdict === "jump" && r.changes.length === 1 && r.changes[0].action === "shorter", r);
r = go({ executions: [done("p1", 4), done("p2", 6), done("p3", 4)], activities: [...history, run(-6, 40), run(-4, 52), run(-1, 70)], raceDate: day(10) }); check("no step up close to a race", r.verdict === "good" && !r.changes.length);
r = go({ sessions: [...past, ...next.map(s => ({ ...s, coach_draft: true }))], executions: [done("p2", 8), done("p1", 7)] }); check("drafts ahead are reviewed and marked as not published", r.changes.length && r.changes.every(c => c.published === false));
r = go({ sessions: [] }); check("an empty calendar says so", /Nothing was planned/.test(r.facts[0]) && /still empty/.test(r.headline) && !r.changes.length);
check("kinds are read from the coach's words", kindOf({ title: "Home strength A", sport: "strength" }) === "strength" && kindOf({ title: "Run-walk", session_type: "easy" }) === "easy" && kindOf({ title: "Long run-walk", session_type: "Run" }) === "long" && kindOf({ title: "Threshold reps", session_type: "Run" }) === "hard" && kindOf({ title: "Rest", session_type: "Rest" }) === "other" && kindOf({ title: "Race: 10K", session_type: "Race" }) === "race");
// Drafts from the engine, reviewed after a week with pain: every suggestion can be saved.
let bad = 0; for (const lvl of [[1, 20], [4, 50], [6, 80]]) { const acts = Array.from({ length: 24 }, (_, i) => run(-1 - Math.floor(i * 7 / lvl[0]) % 28, lvl[1])), d = draftTrainingPlan({ profile: { goal: "10K", experience_years: 8, available_days: 5, race_date: day(50) }, activities: acts, today, options: { weeks: 2, startOn: day(0) } });
  const rows = d.sessions.map((s, i) => { const v = sanitizeCoachWorkoutInput(s.input, {}).value; return { ...v, id: "d" + i, coach_draft: false }; }); r = go({ sessions: rows, activities: acts, readiness: [{ readiness_date: day(-1), pain_present: true }] }); if (!accepted(r)) bad++; }
check("suggestions on engine plans can all be saved", bad === 0, bad);
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
