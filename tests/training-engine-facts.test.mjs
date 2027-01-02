// Training Engine 1.1: reports count as running, breaks stay free, the coach's consultation is read, and the coach may swap or leave out a workout.
import { applySwaps, askMessage, draftTrainingPlan } from "../lib/server/trainingEngine.js";
import { reportedRuns, reviewTrainingWeek } from "../lib/server/trainingReview.js";
import { coachView } from "../lib/server/assessmentReport.js";
import { shapeLibraryRow, workoutInputFromTemplate } from "../lib/server/coachWorkoutLibrary.js";
import { sanitizeCoachWorkoutInput } from "../lib/server/coachTraining.js";
let pass = 0, fail = 0;
const check = (name, ok, note) => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} — ${name}${ok || note == null ? "" : ": " + JSON.stringify(note).slice(0, 600)}`); };
const today = "2027-01-02", startOn = "2027-01-04", plus = n => new Date(Date.parse(today) + n * 86400000).toISOString().slice(0, 10);
const has = (list, key) => list.some(x => x.key === key);

/* reports */
const sessions = [], executions = [];
for (let w = 1; w <= 4; w++) [[1, 45], [3, 45], [5, 45], [6, 80]].forEach(([d, m], i) => { const id = `s${w}${i}`; sessions.push({ id, session_date: plus(-5 - w * 7 + d), title: i === 3 ? "Long run" : "Easy run", session_type: i === 3 ? "Long run" : "Easy", sport: "run", duration_minutes: m, coach_draft: false });
  if (w !== 3) executions.push({ training_session_id: id, status: "completed", as_prescribed: true }); });
const told = reportedRuns({ sessions, executions, activities: [] });
const profile = { goal: "10K", experience_years: 4, available_days: 5, injury_history: "none" };
const make = (extra = {}, p = {}) => draftTrainingPlan({ profile: { ...profile, ...p }, today, activities: told, ...extra, options: { startOn, weeks: 4, ...(extra.options || {}) } });
check("a report done as planned counts with its planned minutes", told.length === 12 && told[0].moving_time_seconds === 2700);
let d = make();
check("a runner without a watch is not treated as a beginner", d.level === "steady" && !/Run-walk/.test(JSON.stringify(d.sessions)) && d.weeks[0].minutes > 170, [d.level, d.weeks[0].minutes]);
check("a week nobody reported is not read as a week without running", /215 minutes a week, from 12 workouts they reported/.test(d.reasons[0]), d.reasons[0]);
check("the coach is asked what was not reported", has(d.missing, "activities") && !d.problems.length);
const watch = [{ activity_type: "Run", start_date: sessions[0].session_date + "T00:00:00Z", moving_time_seconds: 3000, distance_meters: 8000 }];
check("a run that the watch already sent is not counted twice", reportedRuns({ sessions, executions, activities: watch }).length === 11);
check("skipped, strength, drafts and reports without any length are left out", !reportedRuns({ activities: [], sessions: [{ id: 1, session_date: plus(-3), title: "Easy run", duration_minutes: 40 }, { id: 2, session_date: plus(-3), title: "Gym", sport: "strength", duration_minutes: 40 }, { id: 3, session_date: plus(-3), title: "Easy run", duration_minutes: 40, coach_draft: true }, { id: 4, session_date: plus(-3), title: "Easy run", duration_minutes: 40 }],
  executions: [{ training_session_id: 1, status: "skipped" }, { training_session_id: 2, status: "completed" }, { training_session_id: 3, status: "completed" }, { training_session_id: 4, status: "modified" }] }).length);

/* breaks */
d = make({ breaks: [{ starts_on: plus(-1), ends_on: plus(8), kind: "illness" }] });
check("nothing is planned on a break, and the coach is told", d.sessions.length && !d.sessions.some(s => s.date <= plus(8)) && d.flags.find(f => f.key === "break").level === "check", d.sessions.map(s => s.date));
const firstFull = d.weeks.findIndex(w => w.sessions.length), hard = d.weeks.findIndex(w => w.sessions.some(s => s.kind === "hard"));
check("the first week after a break has no hard workout", hard === -1 || hard > firstFull, [firstFull, hard]);
d = make({ breaks: [{ starts_on: plus(-3), ends_on: plus(5), kind: "injury" }] });
check("an injury break: talk first, easy running only, no strength", d.flags.some(f => f.key === "break_injury" && f.level === "stop") && d.sessions.every(s => s.kind === "easy" || s.kind === "long"));
check("a break that is over changes nothing", JSON.stringify(make({ breaks: [{ starts_on: plus(-20), ends_on: plus(-5), kind: "illness" }] })) === JSON.stringify(make()));

/* consultation */
const consult = (answers, at = today) => ({ consultation: { answers, consulted_at: at + "T02:00:00Z" } });
d = make(consult({ injury_history: "Left Achilles, last June", training_windows: "Mon, Wed and Sat before 7", sleep: "6 hours" }), { injury_history: null, available_days: null });
check("an injury told in the consultation holds back hard workouts", has(d.flags, "injury") && !d.sessions.some(s => s.kind === "hard"));
check("what was told is not asked again", !["injury", "days", "life"].some(k => has(d.missing, k)) && d.reasons.some(r => /Mon, Wed and Sat before 7/.test(r)), d.missing);
check("'No injuries' means none", !has(make(consult({ injury_history: "No injuries" }), { injury_history: null }).flags, "injury") && !has(make({}, { injury_history: "No current pain." }).flags, "injury"));
check("'No, but my knee hurts' is not read as none", has(make({}, { injury_history: "No, but my knee hurts" }).flags, "injury"));
check("pain told this month stops, pain told long ago does not", has(make(consult({ current_pain: "Sore shin" })).flags, "pain_told") && !has(make(consult({ current_pain: "Sore shin" }, plus(-60))).flags, "pain_told"));

/* the coach's own choices */
const library = [{ id: "g1", name: "Coach gym A", sport: "strength", strength: { exercises: [{ name: "Back squat", sets: 3, reps: "6", load: { type: "kg", value: 40 } }] }, summary: { duration_minutes: 35 } },
  { id: "r1", name: "Coach progression", sport: "run", structure: { v: 1, sport: "run", steps: [{ type: "steady", duration: { unit: "min", value: 50 }, target: { kind: "rpe", min: 3, max: 4 } }] }, summary: { duration_minutes: 50 } }].map(shapeLibraryRow);
d = make({ options: { weeks: 1 } });
const gym = d.sessions.find(s => s.kind === "strength"), easy = d.sessions.find(s => s.kind === "easy"), count = d.sessions.length, key = s => `${s.date}|${s.kind}`;
let r = applySwaps(d, { [key(gym)]: "g1", [key(easy)]: "r1" }, library, workoutInputFromTemplate);
check("a saved workout takes the drafted one's place, on the same day", !r.refused.length && d.sessions.length === count && d.sessions.some(s => s.title === "Coach gym A" && s.date === gym.date) && d.sessions.some(s => s.title === "Coach progression" && s.minutes === 50));
check("the save code accepts the coach's workouts", d.sessions.every(s => sanitizeCoachWorkoutInput(s.input, {}).ok));
d = make({ options: { weeks: 1 } }); applySwaps(d, { [key(easy)]: "skip" }, library, workoutInputFromTemplate);
check("a workout can be left out", d.sessions.length === count - 1 && d.weeks[0].sessions.length === count - 1);
d = make({ options: { weeks: 1 } }); r = applySwaps(d, { [key(gym)]: "r1", [key(easy)]: "unknown" }, library, workoutInputFromTemplate);
check("a run cannot replace strength, and another coach's workout is refused", r.refused.length === 2 && d.sessions.some(s => s.title === gym.title));
d = make({ options: { weeks: 1 }, painReport: plus(-1) }); r = applySwaps(d, { [key(d.sessions[0])]: "r1" }, library, workoutInputFromTemplate);
check("while pain is open, an easy run is not replaced", r.refused.length === 1);

/* the review */
const rev = o => reviewTrainingWeek({ today, sessions: [], executions: [], activities: [], readiness: [], level: "base", ...o });
check("every review offers words to start from, and none asks to make up training", [rev({}), rev({ readiness: [{ readiness_date: plus(-1), pain_present: true, pain_location: "Calf" }] })].every(x => x.note && !/make up (?!\S*\?)/.test(x.note.replace("nothing to make up", ""))) && /calf/.test(rev({ readiness: [{ readiness_date: plus(-1), pain_present: true, pain_location: "Calf" }] }).note));
check("an empty week ahead is named, so the next one can be drafted", rev({}).next_empty === true);
check("reports alone show no trend", !rev({ activities: told }).trends.length);
check("reports alone are not compared with earlier weeks, which may not have been reported", !/three weeks before/.test(rev({ activities: told }).facts.join(" ")) && /three weeks before/.test(rev({ activities: told.map(a => ({ ...a, reported: undefined })) }).facts.join(" ")), rev({ activities: told }).facts);

/* the questions */
d = draftTrainingPlan({ profile: {}, today, activities: [], options: { startOn } });
check("open questions become one message in the athlete's words, at most six", d.ask && /injury or pain now/.test(d.ask) && /6\. /.test(d.ask) && !/7\. |the draft|they|their|undefined/i.test(d.ask), d.ask);
check("pain is asked about first", /1\. How is your pain/.test(make({ painReport: plus(-1) }).ask));
check("nothing open, no message", askMessage([], []) === null);
check("one question is not numbered", !/1\. /.test(askMessage([{ key: "goal" }], [])));
d = draftTrainingPlan({ profile: { weekly_distance: 5 }, today, activities: [], ...consult({ weekly_km: "about 30 km", experience_years: "4 years" }), options: { startOn } });
check("answers about distance and years reach the draft", d.level === "steady" && !["volume", "experience"].some(k => has(d.missing, k)) && /30 km a week/.test(d.reasons[0]), [d.level, d.reasons[0]]);
const view = coachView({ id: 1, evidence: { intake: { missing: [{ key: "goal" }], flags: [] } } });
check("an older assessment draft gets the message as well", /main goal/.test(view.intake.ask) && coachView({ id: 1, evidence: {} }).intake === null);
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
