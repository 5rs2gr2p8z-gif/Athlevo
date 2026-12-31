/*
 * Reporting a workout that was not in the plan. A made-up database; nothing is contacted.
 * Run: node tests/extra-workouts.test.mjs
 */
process.env.SUPABASE_URL = "https://db.test"; process.env.SUPABASE_SERVICE_ROLE_KEY = "k";
import { activityDay, readExtraWorkout, isSameWorkout, manualActivityRow, readableExtraReports, saveExtraWorkout, removeExtraWorkout, absorbTypedEntries } from "../lib/server/extraWorkouts.js";
import { buildExecutionRow } from "../lib/server/executionRecords.js";
import { buildReportInbox } from "../lib/server/workoutReports.js";
import { makeEngagement } from "../lib/server/engagement/endpoint.js";

let passed = 0, failed = 0;
const t = (name, ok, extra) => { if (ok) passed += 1; else { failed += 1; console.error("FAIL " + name, extra ?? ""); } };
const U = "11111111-1111-4111-8111-111111111111", OTHER = "22222222-2222-4222-8222-222222222222", TODAY = "2026-12-30";
const uid = n => `aaaaaaaa-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;

let db;
globalThis.fetch = async (url, o = {}) => {
  const [table, qs] = String(url).split("/rest/v1/")[1].split("?"), q = [...new URLSearchParams(qs)];
  const hit = r => q.every(([k, v]) => {
    if (["select", "order", "limit", "on_conflict"].includes(k)) return true;
    const x = r[k];
    if (v === "is.null") return x == null; if (v === "not.is.null") return x != null; if (v === "is.false") return x === false || x === undefined;
    if (v.startsWith("eq.")) return String(x) === v.slice(3); if (v.startsWith("in.(")) return v.slice(4, -1).split(",").includes(String(x));
    if (v.startsWith("gte.")) return String(x) >= v.slice(4); if (v.startsWith("lt.")) return String(x) < v.slice(3);
    throw new Error("filter not known: " + k + "=" + v);
  });
  const rows = db[table], method = o.method || "GET", body = o.body && JSON.parse(o.body), reply = d => ({ ok: true, status: 200, text: async () => JSON.stringify(d) });
  if (method === "GET") return reply(rows.filter(hit));
  if (method === "PATCH") { const m = rows.filter(hit); m.forEach(r => Object.assign(r, body)); return reply(m); }
  if (method === "DELETE") { db[table] = rows.filter(r => !hit(r)); return reply([]); }
  if (rows.some(r => r.id === body.id)) return { ok: false, status: 409, text: async () => "" };
  rows.push(body); return reply([body]);
};
const fresh = more => { db = { training_sessions: [{ id: "rest1", user_id: U, session_date: "2026-12-29", session_type: "Rest day", coach_draft: false }], activities: [], workout_execution_records: [], ...more }; };
const save = (more, user = U, shots) => {
  const body = { id: uid(1), date: "2026-12-29", sport: "run", actual_duration_minutes: 40, actual_distance_km: 6.5, actual_rpe: 5, athlete_notes: "Felt good", ...more };
  return saveExtraWorkout({ userId: user, body, row: buildExecutionRow({ body: { ...body, training_session_id: null, status: "completed" }, userId: user, session: null }).row, todayKey: TODAY, screenshots: shots });
};

{
  fresh(); const before = JSON.stringify(db.training_sessions);
  const [code, out] = await save({});
  const a = db.activities[0], r = db.workout_execution_records[0];
  t("a run on a rest day is saved as an activity with a report", code === 200 && out.success && a.source === "manual" && a.distance_meters === 6500 && r.imported_activity_id === a.id && r.actual_rpe === 5 && r.athlete_notes === "Felt good");
  t("the rest day is not changed and no planned workout is linked", JSON.stringify(db.training_sessions) === before && r.training_session_id === null);
  t("it counts on its own day", activityDay(a) === "2026-12-29");
  await save({});
  t("sending it twice keeps one", db.activities.length === 1 && db.workout_execution_records.length === 1);
  await save({ actual_duration_minutes: 50, actual_rpe: 7 });
  t("editing changes both the activity and the report", db.activities[0].moving_time_seconds === 3000 && db.workout_execution_records[0].actual_duration_minutes === 50 && db.workout_execution_records[0].actual_rpe === 7);
  t("someone else cannot change it", (await save({ actual_rpe: 1 }, OTHER).catch(() => [500]))[0] !== 200 && db.workout_execution_records[0].actual_rpe === 7);
  t("someone else cannot remove it", (await removeExtraWorkout({ userId: OTHER, id: uid(1) }))[0] === 404 && db.activities.length === 1);
  t("the athlete can take it back", (await removeExtraWorkout({ userId: U, id: uid(1) }))[0] === 200 && !db.activities.length && !db.workout_execution_records.length);
}
{
  fresh({ training_sessions: [{ id: "s1", user_id: U, session_date: "2026-12-29", session_type: "Easy run", coach_draft: false }] });
  t("a day with a planned workout asks for that report instead", (await save({}))[0] === 409 && !db.activities.length);
  fresh({ training_sessions: [] });
  t("a day with nothing planned works", (await save({}))[0] === 200);
}
const watch = (n, more) => ({ id: uid(n), user_id: U, source: "intervals", external_activity_id: "i" + n, sport_type: "Run", activity_type: "Run", distance_meters: 6600, moving_time_seconds: 2450, start_date: "2026-12-28T22:10:00Z", raw_data: {}, ...more });
{
  fresh({ activities: [watch(9)] });
  const [, out] = await save({});
  t("a run the watch already sent is not added again: the report goes on it", out.linked_to_recorded && db.activities.length === 1 && db.workout_execution_records[0].imported_activity_id === uid(9));
  await save({ actual_duration_minutes: 45 });
  t("editing never changes what the watch recorded", db.activities[0].moving_time_seconds === 2450 && db.workout_execution_records.length === 1);
  await removeExtraWorkout({ userId: U, id: uid(1) });
  t("removing the report keeps the watch's activity", db.activities.length === 1 && !db.workout_execution_records.length);
}
{
  fresh(); await save({}); db.activities.push(watch(9));
  const n = await absorbTypedEntries(U, [watch(9)]);
  const typed = db.activities.find(a => a.source === "manual");
  t("the watch arriving later takes the place of the typed run", n === 1 && typed.raw_data.superseded === true && db.workout_execution_records[0].imported_activity_id === uid(9) && db.workout_execution_records[0].id === uid(1));
  t("a second sync changes nothing", (await absorbTypedEntries(U, [watch(9)])) === 0);
  fresh(); await save({}); db.activities.push(watch(9, { distance_meters: 15000, moving_time_seconds: 5400 }), watch(8, { sport_type: "Ride", activity_type: "Ride" }));
  t("a clearly different workout is left alone", (await absorbTypedEntries(U, [watch(9)])) === 0 && !db.activities[0].raw_data.superseded);
  fresh(); await save({}); db.activities.push(watch(9)); db.workout_execution_records.push({ id: "x", user_id: U, training_session_id: "s", imported_activity_id: uid(9) });
  t("a recording already used for a planned workout is not taken", (await absorbTypedEntries(U, [watch(9)])) === 0);
}
{
  const bad = more => readExtraWorkout({ id: uid(1), date: "2026-12-29", sport: "run", actual_duration_minutes: 30, ...more }, TODAY).ok;
  t("what is refused: future, too old, no sport, no time, no id", !bad({ date: "2027-01-02" }) && !bad({ date: "2026-12-01" }) && !bad({ sport: "chess" }) && !bad({ actual_duration_minutes: "" }) && !bad({ id: "1" }) && bad({}) && bad({ date: TODAY }));
  const s = manualActivityRow(U, { id: uid(3), day: "2026-12-29", sport: "strength", minutes: 45, km: null });
  t("strength without distance is compared by time", isSameWorkout(s, watch(4, { sport_type: "WeightTraining", activity_type: "WeightTraining", distance_meters: null, moving_time_seconds: 2700 })));
}
{
  fresh(); await save({ pain_present: true, pain_location: "Calf", pain_severity: 4 });
  const planned = { id: "s9", session_date: "2026-12-28", title: "Tempo" }, plannedReport = { id: "e9", user_id: U, training_session_id: "s9", status: "completed", updated_at: "2026-12-28T10:00:00Z" };
  const { executions, headings } = readableExtraReports([...db.workout_execution_records, plannedReport, { id: "loose", user_id: U, status: "completed" }], db.activities);
  const inbox = buildReportInbox({ athletes: [{ id: U, name: "Ana", sessions: [planned, ...headings.values()], executions }], reviews: [], now: "2026-12-30T10:00:00Z" });
  const mine = inbox.items.find(i => i.session_id === uid(1));
  t("the coach sees it, named as not in the plan, with pain first", mine && inbox.items[0] === mine && mine.title === "Run, not in the plan" && mine.date === "2026-12-29" && mine.safety && inbox.total === 2, inbox.items);
  t("it is never in the list of planned workouts", headings.size === 1 && !db.training_sessions.some(s => s.id === uid(1)));
}
// The coach's one-tap answer reaches the athlete, as it does for a planned workout.
{
  fresh({ workout_acknowledgments: [], coach_athlete_assignments: [{ coach_id: OTHER, athlete_id: U, status: "active" }], profiles: [{ id: OTHER, full_name: "Coach" }, { id: U }] }); await save({});
  const rows = path => { const [table, qs] = path.split("?"); return (db[table] || []).filter(r => [...new URLSearchParams(qs)].every(([k, v]) =>
    v === "is.null" ? r[k] == null : v === "not.is.null" ? r[k] != null : v.startsWith("eq.") ? String(r[k]) === v.slice(3) : v.startsWith("in.(") ? v.slice(4, -1).split(",").includes(String(r[k])) : true)); };
  const eng = makeEngagement({ now: () => "2026-12-30T10:00:00Z", rpc: async () => null, getUser: async id => ({ id }),
    sbRead: async path => ({ ok: true, rows: /offset=[1-9]/.test(path) ? [] : rows(path) }),
    sbWrite: async (path, method, row) => { if (method === "POST") db[path.split("?")[0]].push({ id: "a1", created_at: row.updated_at, seen_at: null, ...row }); return { ok: true, rows: [row] }; } });
  const { recordReview } = eng.coachOps({ scopeAthleteIds: async () => [U], audit: async () => {} });
  t("a review of an unplanned report is recorded", (await recordReview({ userId: OTHER }, U, uid(1), "great_work")).recorded === true && db.workout_acknowledgments.length === 1);
  t("not for another athlete, and not without a report", !(await recordReview({ userId: U }, OTHER, uid(1), "great_work")).recorded && !(await recordReview({ userId: OTHER }, U, uid(7), "great_work")).recorded && db.workout_acknowledgments.length === 1);
  let home; await eng.athlete({ method: "GET", headers: { authorization: "Bearer " + U }, query: {} }, { setHeader() {}, status() { return this; }, json(b) { home = b; } });
  const seen = home && home.reviews && home.reviews[0];
  t("the athlete sees which workout it was and the coach's words", Boolean(seen && seen.title === "Run, not in the plan" && seen.date === "2026-12-29" && seen.text && seen.new && seen.coach_name === "Coach"), home && home.reviews || home);
}
console.log(`extra-workouts: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
