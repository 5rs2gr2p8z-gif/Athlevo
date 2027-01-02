// Training Engine 1.5: the next week builds on the last one, strength fits the equipment, a hard workout can be swapped,
// new drafts can replace old ones, and the first assessment is written when onboarding is done.
import { readFileSync } from "node:fs";
import { applySwaps, draftTrainingPlan, equipmentOf } from "../lib/server/trainingEngine.js";
import { coachedRunDays } from "../lib/server/trainingReview.js";
import { sanitizeCoachWorkoutInput } from "../lib/server/coachTraining.js";
import { buildQueue } from "../lib/server/coachStudio/queue.js";
let pass = 0, fail = 0;
const check = (name, ok, note) => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} — ${name}${ok || note == null ? "" : ": " + JSON.stringify(note).slice(0, 700)}`); };
const today = "2027-01-02", startOn = "2027-01-04", add = (k, n) => new Date(Date.parse(k) + n * 86400000).toISOString().slice(0, 10);
const weekStart = i => add("2026-11-30", i * 7); // the four full weeks before Dec 28
const profile = { goal: "10K", experience_years: 4, available_days: 5, injury_history: "none" };
/** weeks: minutes in each of the last four full weeks, on five days. */
function make(weeks, verdict, extra = {}, p = {}) {
  const runs = weeks.flatMap((m, i) => m ? [0, 1, 3, 5, 6].map((d, j) => ({ activity_type: "Run", start_date: add(weekStart(i), d) + "T00:00:00Z", moving_time_seconds: m * [0.17, 0.17, 0.17, 0.17, 0.32][j] * 60, distance_meters: 6000 })) : []);
  return draftTrainingPlan({ profile: { ...profile, ...p }, today, activities: runs, coachedDays: runs.map(r => r.start_date.slice(0, 10)), week: verdict ? { verdict } : null, ...extra, options: { startOn, weeks: 1, ...(extra.options || {}) } });
}
/** The same, with the runs of earlier drafts as they were planned. */
const replay = (weeks, verdict, p) => { const runs = weeks.flatMap((w, i) => w.map(([d, m]) => ({ activity_type: "Run", start_date: add(weekStart(i), d) + "T00:00:00Z", moving_time_seconds: m * 60, distance_meters: 6000 })));
  return draftTrainingPlan({ profile: { ...profile, ...p }, today, activities: runs, coachedDays: runs.map(r => r.start_date.slice(0, 10)), week: { verdict }, options: { startOn, weeks: 1 } }); };
const hard = w => w.sessions.filter(s => s.kind === "hard"), first = d => d.weeks[0];
const fresh = make([250, 250, 250, 250], null), good = make([180, 250, 250, 250], "good"), steady = make([250, 250, 250, 250].map((m, i) => i ? m : 180), "steady");
check("a new athlete starts as before: no hard workout in the first week", !fresh.continues && !hard(first(fresh)).length);
check("after a good week the next one takes a small step and keeps its hard workout", good.continues && hard(first(make([180, 250, 250, 250].reverse().map((m, i) => i === 2 ? 180 : 250), "good"))).length === 1);
const after = (v, w = [250, 250, 190, 250]) => make(w, v), g = after("good"), s = after("steady"), m = after("missed"), t = after("tired"), h = after("hard");
check("order of load: missed and tired below steady, steady below good", first(m).minutes < first(s).minutes && first(t).minutes < first(s).minutes && first(s).minutes < first(g).minutes, [m, t, s, h, g].map(x => first(x).minutes));
check("the small step stays small", first(g).minutes <= 250 * 1.12 && first(g).minutes >= 225, first(g).minutes);
check("after a missed or tired week there is no hard workout, and nothing is made up", !hard(first(m)).length && !hard(first(t)).length && m.reasons.some(r => /Nothing is made up/.test(r)));
check("after a week that felt too hard the hard workout is shorter", hard(first(h)).length === 1 && hard(first(h))[0].work < hard(first(s))[0].work, [hard(first(h))[0], hard(first(s))[0]].map(x => x && x.work));
const light = make([220, 235, 250, 262], "good");
check("after three weeks of building, a lighter one", first(light).lighter && first(light).minutes < 230, first(light).minutes);
check("and the week after a lighter one builds again", !first(make([235, 250, 262, 205], "good")).lighter);
check("one big week is not a new level", first(make([150, 150, 150, 320], "good")).minutes <= 192 * 1.1 * 1.07 + 12, first(make([150, 150, 150, 320], "good")).minutes);
check("silence, pain and no published plan start carefully again", ["silent", "pain"].every(v => !make([250, 250, 250, 250], v).continues) && !make([250, 250, 250, 250], "good", { coachedDays: [] }).continues);
const hurt = make([250, 250, 250, 250], "good", { painReport: add(today, -1) });
check("pain always wins over a good week", !hurt.continues && !hurt.sessions.some(x => x.kind === "hard" || x.kind === "strength") && hurt.flags.some(f => f.level === "stop"));
const walkers = [1, 2, 3].map(n => make([0, 0, 0, 0].map((_, i) => i >= 4 - n ? 45 : 0), "good", {}, { experience_years: 0, available_days: 3 }));
check("a run-walker goes on from where they are, not from the first week", /Run 3 min|Run 4 min|Run 5 min/.test(first(walkers[1]).sessions[0].input.description) && walkers[1].level === "start", first(walkers[1]).sessions[0].input.description);

/* Twelve weeks, each drafted from the one before, for many kinds of runner. */
let broken = [], lighterSeen = 0, told = 0;
for (const start of [70, 120, 200, 300, 420]) for (const days of [3, 4, 5, 6]) for (const plan of [() => "good", i => i % 4 === 2 ? "missed" : "good", i => i % 3 ? "steady" : "hard"]) {
  const even = Array.from({ length: days }, (_, j) => [[0, 1, 3, 4, 5, 6].slice(-days)[j], start / (days + 0.5) * (j === days - 1 ? 1.5 : 1)]), weeks = [even, even, even, even], sum = w => w.reduce((a, x) => a + x[1], 0);
  for (let i = 0; i < 12; i++) {
    const last = weeks.slice(-4), d = replay(last, plan(i), { available_days: days }), w = first(d), top = Math.max(...last.map(sum));
    if (d.problems.length) broken.push([start, days, i, d.problems]);
    if (w.lighter) lighterSeen++;
    if (d.flags.some(f => f.key === "few_days")) told++;
    if (w.minutes > top * 1.15 + 10 && d.level !== "start") broken.push([start, days, i, "jump", last.map(sum), w.minutes]);
    if (!w.sessions.every(x => sanitizeCoachWorkoutInput(x.input, {}).ok)) broken.push([start, days, i, "not savable"]);
    weeks.push(w.sessions.filter(x => x.kind !== "strength").map(x => [(Date.parse(x.date) - Date.parse(startOn)) / 86400000, x.minutes]));
  }
  const capped = replay([even, even, even, even], "good", { available_days: days }).flags.some(f => f.key === "few_days");
  const all = weeks.map(sum).map(Math.round);
  if (!capped && plan(2) === "good" && Math.max(...all.slice(-4)) < start * 0.9) broken.push([start, days, "shrinks", all]);
  if (Math.max(...all) > start * 2 + 40) broken.push([start, days, "runs away", all]);
}
check("twelve weeks in a row stay inside the limits for every runner", !broken.length, broken.slice(0, 4));
check("a runner with more minutes than their days can hold is pointed out to the coach", told > 0 && !make([150, 150, 150, 150], "steady").flags.some(f => f.key === "few_days"));
check("lighter weeks come by themselves", lighterSeen > 20, lighterSeen);

/* equipment */
const kit = { "Full gym near the office, squats twice a week": "gym", "Two dumbbells at home": "dumbbells", "No gym, only kettlebells": "dumbbells", "Bodyweight only": "none", "I don't have a gym": "none", "walang gym": "none", "": "none", "Never lifted": "none" };
check("equipment is read from their words, and unclear means none", Object.entries(kit).every(([k, v]) => equipmentOf(k) === v), Object.keys(kit).map(k => [k, equipmentOf(k)]));
const lifts = o => make([250, 250, 250, 250], null, { options: o }).sessions.filter(x => x.kind === "strength"), gym = lifts({ equipment: "gym" });
check("gym strength names no kilos, keeps two in reserve and can be saved", gym.length === 2 && /Gym/.test(gym[0].title) && gym.every(x => sanitizeCoachWorkoutInput(x.input, {}).ok && x.input.strength.exercises.every(e => e.load.type !== "kg" && !(e.load.type === "rpe" && e.load.value > 8))));
check("told in the consultation, used without choosing", /Dumbbell/.test(make([250, 250, 250, 250], null, { consultation: { answers: { strength_history: "Dumbbells at home" }, consulted_at: today } }).sessions.find(x => x.kind === "strength").title) && /Home/.test(lifts({})[0].title));
check("a made-up choice is ignored", /Home/.test(lifts({ equipment: "<b>" })[0].title));

/* swaps */
const swap = c => { const d = after("good"), x = hard(first(d))[0], r = applySwaps(d, { [`${x.date}|hard`]: c }, [], null); return { d, r, was: x, now: first(d).sessions.find(y => y.date === x.date && y.kind !== "strength") }; };
const e = swap("easy"), th = swap(hard(first(after("good")))[0].zone === "control" ? "threshold" : "control");
check("a hard workout can become an easy run of about the same length", e.now.kind === "easy" && Math.abs(e.now.minutes - e.was.minutes) <= 5 && e.now.from === "hard" && sanitizeCoachWorkoutInput(e.now.input, {}).ok);
check("or the other kind of hard workout", th.now.kind === "hard" && th.now.zone !== th.was.zone && !th.r.refused.length && sanitizeCoachWorkoutInput(th.now.input, {}).ok);
const d2 = after("good"), ez = first(d2).sessions.find(x => x.kind === "easy"), r2 = applySwaps(d2, { [`${ez.date}|easy`]: "threshold" }, [], null);
check("an easy day is never made hard from here", r2.refused.length === 1 && first(d2).sessions.some(x => x.date === ez.date && x.kind === "easy"));

/* what counts as coached, the queue, and the server's own guards */
check("only published runs count as coached", coachedRunDays([{ session_date: today, title: "Easy run" }, { session_date: today, title: "Easy run", coach_draft: true }, { session_date: today, title: "Gym", sport: "strength" }, { session_date: today, session_type: "Rest" }]).length === 1);
const q = buildQueue({ today, coachName: "C", athletes: [{ id: "a", name: "A", coach_id: "c", facts: {}, can_write: true, is_mine: true }], actions: [{ id: 1, athlete_id: "a", rule_key: "assessment_review", priority: "high", detected_at: today }] });
check("an assessment to review is also listed under new athletes", q.now[0].groups.includes("assessment") && q.now[0].groups.includes("onboarding"));
const api = readFileSync("api/providers/index.js", "utf8"), copy = api.slice(api.indexOf("async function actionCoachingDashboardCopy"), api.indexOf("async function actionCoachingDashboardPublish"));
check("replacing removes only drafts, of this athlete, in these weeks", /DELETE/.test(copy) && copy.split("\n").filter(l => /"DELETE"/.test(l)).every(l => /user_id=eq/.test(l) && /session_date=gte/.test(l) && /session_date=lte/.test(l) && /coach_draft=is\.true/.test(l)) && /Boolean\(plan\.span\) && body\.replace_drafts === true/.test(copy));
const mode = api.slice(api.indexOf("async function actionAthleteCoachingMode"), api.indexOf("async function actionAthleteCoachingMode") + 4200);
check("the assessment is prepared after the answer, for someone new to a coach only", /replyThen\(answer, \(\) => handleAssessmentAction\.prepare\(/.test(mode) && /14 \* 86400000/.test(mode));
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
