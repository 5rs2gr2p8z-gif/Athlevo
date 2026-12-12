import assert from "node:assert/strict";
import fs from "node:fs";
import { ST } from "../lib/server/strengthWorkout.js";
import { sanitizeCoachWorkoutInput, buildCoachTrainingWeek, planWeekCopy, workoutInputFromRow, nextFreeSlot, MAX_WORKOUTS_PER_DAY } from "../lib/server/coachTraining.js";
import { sanitizeLibraryItem, shapeLibraryRow } from "../lib/server/coachWorkoutLibrary.js";
import { matchActivitiesToSessions } from "../lib/server/executionRecords.js";

let passed = 0;
function check(name, fn) { fn(); passed += 1; console.log("PASS " + name); }

const squat = { name: "Back squat", sets: 4, reps: "6", load: { type: "kg", value: 80 }, rest_seconds: 120, notes: "Brace first" };
const strength = { focus: "Lower body", exercises: [squat, { name: "Romanian deadlift", sets: 3, reps: "8-10", load: { type: "rpe", value: 7 }, rest_seconds: 90 }] };

/* strength programme */
check("a strength programme validates and gets stable exercise ids and keys", () => {
  const r = ST.validate(strength);
  assert.equal(r.ok, true);
  assert.equal(r.value.exercises[0].key, "back_squat");
  assert.ok(r.value.exercises[0].id);
});
check("a programme needs at least one exercise, and sets/reps/load are checked", () => {
  assert.equal(ST.validate({ exercises: [] }).ok, false);
  assert.equal(ST.validate({ exercises: [{ name: "Squat", sets: 0, reps: "5" }] }).ok, false);
  assert.equal(ST.validate({ exercises: [{ name: "Squat", sets: 3, reps: "5", load: { type: "kg", value: -5 } }] }).ok, false);
  assert.equal(ST.validate({ exercises: Array.from({ length: 31 }, () => ({ name: "Squat", sets: 1, reps: "5" })) }).ok, false);
});
check("the coach input accepts strength and mirrors it into the plain fields", () => {
  const r = sanitizeCoachWorkoutInput({ session_date: "2026-12-15", title: "Lower body", strength });
  assert.equal(r.ok, true);
  assert.equal(r.value.sport, "strength");
  assert.equal(r.value.session_type, "Strength");
  assert.equal(r.value.distance_km, null);
  assert.match(r.value.main_set[0], /Back squat — 4 × 6 · 80 kg · rest 2 min/);
  assert.ok(r.value.duration_minutes > 0);
});
check("a workout cannot be both a run structure and a strength programme", () => {
  const r = sanitizeCoachWorkoutInput({ session_date: "2026-12-15", title: "x", strength, structure: { v: 1, steps: [] } });
  assert.equal(r.ok, false);
});

/* slots */
check("the next free slot fills gaps and stops at the daily maximum", () => {
  assert.equal(nextFreeSlot([]), 0);
  assert.equal(nextFreeSlot([0, 1, 3]), 2);
  assert.equal(nextFreeSlot(Array.from({ length: MAX_WORKOUTS_PER_DAY }, (_, i) => i)), null);
});
check("a coach week lists a day's workouts in slot order", () => {
  const week = buildCoachTrainingWeek({
    sessions: [
      { id: "b", session_date: "2026-12-15", slot: 1, title: "Gym", sport: "strength", session_type: "Strength", strength: ST.validate(strength).value },
      { id: "a", session_date: "2026-12-15", slot: 0, title: "Easy run", sport: "run", session_type: "Easy run" }
    ], executions: [], weekStart: "2026-12-14", today: "2026-12-12"
  });
  assert.deepEqual(week.sessions.map(s => [s.id, s.slot]), [["a", 0], ["b", 1]]);
  assert.ok(week.sessions[1].strength.exercises.length === 2);
});

/* duplicate and copy week */
const source = [
  { id: "1", session_date: "2026-12-14", slot: 0, title: "Easy run", session_type: "Easy run", sport: "run", duration_minutes: 40 },
  { id: "2", session_date: "2026-12-14", slot: 1, title: "Gym", session_type: "Strength", sport: "strength", strength: ST.validate(strength).value },
  { id: "3", session_date: "2026-12-17", slot: 0, title: "Tempo", session_type: "Quality session", sport: "run", duration_minutes: 55 }
];
check("copying a week keeps weekday, order and both workouts of a day", () => {
  const r = planWeekCopy({ sessions: source, sourceWeekStart: "2026-12-14", targetWeekStart: "2026-12-28", todayValue: "2026-12-12" });
  assert.equal(r.ok, true);
  assert.deepEqual(r.items.map(i => [i.date, i.input.title]), [["2026-12-28", "Easy run"], ["2026-12-28", "Gym"], ["2026-12-31", "Tempo"]]);
  assert.ok(r.items[1].input.strength.exercises.length === 2);
  assert.equal(r.skipped_past, 0);
});
check("copies landing in the past are skipped and counted, never created", () => {
  const r = planWeekCopy({ sessions: source, sourceWeekStart: "2026-12-14", targetWeekStart: "2026-12-07", todayValue: "2026-12-12" });
  // 14th -> 7th and 17th -> 10th are both before "today" (12th): nothing is created.
  assert.equal(r.items.length, 0);
  assert.equal(r.skipped_past, 3);
});
check("a duplicated strength workout goes back through the same validation", () => {
  const input = workoutInputFromRow(source[1], "2026-12-20");
  assert.equal(input.session_date, "2026-12-20");
  assert.equal(sanitizeCoachWorkoutInput(input).ok, true);
});

/* library */
check("strength workouts can be saved to the library and read back", () => {
  const saved = sanitizeLibraryItem({ name: "Lower body A", strength });
  assert.equal(saved.ok, true);
  assert.equal(saved.value.sport, "strength");
  assert.equal(saved.value.structure, null);
  const shaped = shapeLibraryRow({ id: "x", name: "Lower body A", sport: "strength", strength: saved.value.strength, updated_at: "2026-12-12T00:00:00Z" });
  assert.equal(shaped.sport, "strength");
  assert.ok(shaped.strength.exercises.length === 2);
});

/* activity matching with a run and a strength workout on the same day */
check("a run and a strength workout on one day each get their own activity", () => {
  const sessions = [
    { id: "run", session_date: "2026-12-10", session_type: "Easy run", sport: "run", duration_minutes: 40 },
    { id: "gym", session_date: "2026-12-10", session_type: "Strength", sport: "strength", duration_minutes: 45 }
  ];
  const activities = [
    { id: "a1", start_date: "2026-12-10T01:00:00+00:00", sport_type: "strength", activity_type: "WeightTraining", moving_time_seconds: 2700 },
    { id: "a2", start_date: "2026-12-10T10:00:00+00:00", sport_type: "run", activity_type: "Run", distance_meters: 7000, moving_time_seconds: 2400 }
  ];
  const m = matchActivitiesToSessions(sessions, activities);
  assert.equal(m.run.id, "a2");
  assert.equal(m.gym.id, "a1");
});
check("one activity is never counted for two workouts", () => {
  const sessions = [
    { id: "r1", session_date: "2026-12-10", session_type: "Easy run", sport: "run", duration_minutes: 40 },
    { id: "r2", session_date: "2026-12-10", session_type: "Easy run", sport: "run", duration_minutes: 30 }
  ];
  const activities = [{ id: "a1", start_date: "2026-12-10T01:00:00+00:00", sport_type: "run", activity_type: "Run", distance_meters: 6000, moving_time_seconds: 2000 }];
  const m = matchActivitiesToSessions(sessions, activities);
  assert.equal(Object.keys(m).length, 1);
});

/* database update */
check("the database update is idempotent, reversible and keeps existing data", () => {
  const up = fs.readFileSync("security/003-multiple-workouts-and-strength.sql", "utf8");
  const down = fs.readFileSync("security/003-multiple-workouts-and-strength-rollback.sql", "utf8");
  assert.match(up, /add column if not exists slot/i);
  assert.match(up, /unique \(user_id, session_date, slot\)/i);
  assert.doesNotMatch(up, /delete from|truncate|drop table/i);
  assert.match(down, /slot > 0/);
});
check("the AI planner writes slot 0 and falls back to one-per-day before the update", () => {
  const src = fs.readFileSync("api/training/generate-plan.js", "utf8");
  assert.match(src, /on_conflict=user_id,session_date,slot/);
  assert.match(src, /on_conflict=user_id,session_date"/);
});

console.log(`\n${passed} passed`);
