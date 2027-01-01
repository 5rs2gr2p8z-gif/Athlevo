// Training Engine: drafts stay inside the Athlevo Method, whatever the athlete's record looks like.
import { draftTrainingPlan } from "../lib/server/trainingEngine.js";
import { sanitizeCoachWorkoutInput } from "../lib/server/coachTraining.js";
import { readFileSync } from "node:fs";
let pass = 0, fail = 0;
const check = (name, ok, note) => { ok ? pass++ : fail++; if (!ok || !/^sweep/.test(name)) console.log(`${ok ? "PASS" : "FAIL"} — ${name}${ok || !note ? "" : ": " + note}`); };
const today = "2027-01-02", startOn = "2027-01-04", plus = n => new Date(Date.parse(today) + n * 86400000).toISOString().slice(0, 10);
const runs = (perWeek, minutes, long) => Array.from({ length: 5 * perWeek }, (_, i) => ({ activity_type: "Run", start_date: `${plus(-1 - Math.floor(i / perWeek) * 7 - (i % perWeek))}T00:00:00Z`, moving_time_seconds: 60 * (i % perWeek ? minutes : long), distance_meters: 150 * (i % perWeek ? minutes : long) }));
const make = (profile, extra = {}) => draftTrainingPlan({ profile, today, ...extra, options: { startOn, ...(extra.options || {}) } });
const has = (list, key) => list.some(x => x.key === key), titles = d => d.sessions.map(s => s.title).join("|");

/* every combination: inside the limits, and accepted by the coach's own save code */
let drafts = 0; const faults = [], refused = [];
for (const experience_years of [null, 0, 1, 4, 8]) for (const load of [null, [1, 20, 25], [3, 25, 40], [4, 45, 80], [6, 60, 140]])
  for (const available_days of [null, 1, 2, 3, 4, 5, 6, 7]) for (const race of [null, 5, 12, 25, 50, 85]) for (const goal of ["5K", "Marathon"]) for (const weeks of [1, 4]) {
    const d = make({ goal, experience_years, available_days, weekly_distance: load ? null : 25, race_date: race ? plus(race) : null }, { activities: load ? runs(...load) : [], options: { weeks } });
    drafts++; if (d.problems.length) faults.push(JSON.stringify([experience_years, load, available_days, race, goal, d.problems]));
    d.sessions.forEach(s => { const r = sanitizeCoachWorkoutInput(s.input, {}); if (!r.ok) refused.push(s.title + " " + r.error); else if (s.kind !== "strength" && s.kind !== "race" && Math.abs(r.value.duration_minutes - s.minutes) > 3) refused.push(`${s.title}: shows ${s.minutes}, saves ${r.value.duration_minutes}`); });
  }
// and whichever days the coach picks
for (let bits = 1; bits < 128; bits++) for (const load of [[1, 20, 25], [4, 45, 80], [6, 60, 140]]) for (const race of [null, 12, 40, 85]) {
  const days = [1, 2, 3, 4, 5, 6, 7].filter(d => bits & (1 << (d - 1)));
  const d = make({ goal: "Marathon", experience_years: 8, race_date: race ? plus(race) : null }, { activities: runs(...load), options: { days } });
  drafts++; if (d.problems.length) faults.push(JSON.stringify([days, load, race, d.problems]));
}
check(`${drafts} drafts keep the Method's limits`, !faults.length, faults.length + " " + faults[0]);
check("every workout is accepted by the coach's save code, with the minutes shown", !refused.length, refused.length + " " + refused[0]);

let d = make({});
check("nothing known: run-walk, and the coach is told what to ask", d.level === "start" && /Run-walk/.test(titles(d)) && ["injury", "volume", "days", "goal", "experience", "age"].every(k => has(d.missing, k)));
d = make({ goal: "10K", experience_years: 4, available_days: 5, injury_history: "none", date_of_birth: "1990-01-01" }, { activities: runs(5, 45, 80) });
check("a steady runner gets a hard workout, but not in the first week", d.level === "steady" && !d.weeks[0].sessions.some(s => s.kind === "hard") && d.weeks[1].sessions.some(s => s.kind === "hard"));
check("no race result: workouts are by effort", !JSON.stringify(d.sessions).includes('"zone":"threshold","') || !JSON.stringify(d.sessions).includes('"kind":"zone"'));
check("known facts are not asked again", !["injury", "days", "goal", "experience", "age", "volume", "activities"].some(k => has(d.missing, k)) && has(d.missing, "result") && has(d.missing, "race_date"));
d = make({ goal: "10K", experience_years: 4, available_days: 5 }, { activities: runs(5, 45, 80), readiness: [{ pain_present: true, readiness_date: plus(-3), pain_location: "knee", pain_severity: 4 }] });
check("pain: warning first, easy running only, less of it, no strength", d.flags[0].key === "pain" && d.flags[0].level === "stop" && d.sessions.every(s => s.kind === "easy" || s.kind === "long") && !/Strides/.test(titles(d)) && d.weeks[0].minutes < 260 * 0.9);
d = make({ goal: "10K", experience_years: 4, available_days: 5 }, { activities: runs(5, 45, 80), readiness: [{ pain_present: true, readiness_date: plus(-40) }] });
check("pain long ago is not today's pain", !has(d.flags, "pain"));
d = make({ goal: "10K", experience_years: 4, available_days: 5, injury_history: "Stress reaction, left shin" }, { activities: runs(5, 45, 80) });
check("an injury on record: no hard workouts", has(d.flags, "injury") && !d.sessions.some(s => s.kind === "hard"));
d = make({ goal: "Marathon", experience_years: 1, available_days: 4, race_date: plus(50), age: 17 }, { activities: runs(3, 25, 40) });
check("a marathon too soon and a minor are flagged", has(d.flags, "race_close") && d.flags.find(x => x.key === "minor").level === "stop");
d = make({ goal: "10K", experience_years: 1, weekly_distance: 50 }, { activities: runs(3, 25, 40) });
check("what they said and what is recorded disagree: recorded counts", has(d.flags, "volume_gap") && d.weeks[0].minutes < 150);
d = make({ goal: "10K", experience_years: 4, available_days: 5, race_date: plus(15) }, { activities: runs(5, 45, 80) });
check("race week: the race is the last session, nothing the day before", d.sessions.at(-1).kind === "race" && d.sessions.at(-1).date === plus(15) && !d.sessions.some(s => s.date === plus(14)));
d = make({ goal: "10K", experience_years: 1, race_date: plus(-30), weekly_distance: 20 });
check("a race in the past is asked about, not planned for", has(d.missing, "race_date") && !d.sessions.some(s => s.kind === "race"));
d = make({ goal: "10K", experience_years: 4 }, { activities: runs(5, 45, 80), options: { days: [1, 3, 5, 6], strength: 0, weeks: 2 } });
check("the coach's days, weeks and strength are followed", d.weeks.length === 2 && !/strength/i.test(titles(d)) && d.sessions.every(s => ["Mon", "Wed", "Fri", "Sat"].includes(s.day)));
check("a start in the middle of a week leaves the days before it empty", make({ weekly_distance: 20, experience_years: 1 }, { options: { startOn: "2027-01-07" } }).sessions.every(s => s.date >= "2027-01-07"));
check("the same record gives the same draft", JSON.stringify(make({ goal: "10K" })) === JSON.stringify(make({ goal: "10K" })));
const paced = draftTrainingPlan({ profile: { goal: "10K", experience_years: 8, available_days: 5, race_date: plus(60) }, activities: runs(5, 60, 90), paceSource: "confirmed_race", today, options: { startOn } });
check("with a race result, threshold work uses their threshold pace", paced.sessions.some(s => s.title === "Pressure Waves" && JSON.stringify(s.input.structure).includes('"zone":"threshold"')));

const api = readFileSync(new URL("../api/providers/index.js", import.meta.url), "utf8");
check("the engine can only save drafts", /const publishNow = fromTemplate && body\.publish === true;/.test(api) && /coach_draft: !publishNow/.test(api) && /body\.mode === "engine"/.test(api));
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
