import assert from "node:assert/strict";
import { buildCoachTrainingWeek } from "../lib/server/coachTraining.js";

let passed = 0;
function check(name, fn) { fn(); passed += 1; console.log("PASS " + name); }

const acts = [
  { start_date: "2026-12-10T10:12:50+00:00", timezone: null, sport_type: "run", activity_type: "Run", distance_meters: "2873.47", moving_time_seconds: 1494, average_heartrate: "134", access_token: "must-not-leak", raw_data: { token: "x" } },
  // 22:56 UTC on the 7th is 06:56 on the 8th in Manila: it belongs to Tuesday.
  { start_date: "2026-12-07T22:56:29+00:00", timezone: null, sport_type: "strength", activity_type: "WeightTraining", distance_meters: null, moving_time_seconds: 3877 },
  // 01:30 Manila on the 14th: next week.
  { start_date: "2026-12-13T17:30:00+00:00", timezone: "Not/AZone", sport_type: "run", activity_type: "Run", distance_meters: "10000", moving_time_seconds: 3000 }
];
const week = buildCoachTrainingWeek({ sessions: [], executions: [], weekStart: "2026-12-07", today: "2026-12-12", activities: acts });

check("completed activities are returned for the viewed week only", () => {
  assert.equal(week.activities.length, 2);
});
check("a day is read in the athlete's local time, not UTC", () => {
  assert.deepEqual(week.activities.map(a => a.date), ["2026-12-08", "2026-12-10"]);
});
check("runs carry distance, time and pace; strength carries no distance", () => {
  const run = week.activities.find(a => a.sport === "run");
  assert.equal(run.distance_km, 2.9);
  assert.equal(run.duration_minutes, 25);
  assert.equal(run.pace_sec_per_km, 520);
  const strength = week.activities.find(a => a.sport === "strength");
  assert.equal(strength.distance_km, null);
  assert.equal(strength.title, "Strength");
});
check("no tokens or raw provider data reach the coach", () => {
  assert.ok(!JSON.stringify(week).includes("must-not-leak"));
  assert.ok(!("raw_data" in week.activities[0]));
});
check("no activities given still returns an empty list", () => {
  const empty = buildCoachTrainingWeek({ sessions: [], executions: [], weekStart: "2026-12-07", today: "2026-12-12" });
  assert.deepEqual(empty.activities, []);
});
console.log(passed + " passed");
