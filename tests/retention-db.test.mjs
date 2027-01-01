/* The Retention Engine against a real in-memory PostgreSQL. Needs PGLITE_DIR (see business-db.test.mjs); skipped without it. */
import assert from "node:assert/strict";
import { loadPGlite, openRetentionDb, service, RETENTION, CONTROLS } from "./fixtures/retention-db.mjs";
import { read } from "./fixtures/business-db.mjs";
import { makeEngagement } from "../lib/server/engagement/endpoint.js";
import { makeCoachStudioHandler } from "../lib/server/coachStudio/endpoint.js";

const PGlite = await loadPGlite();
if (!PGlite) { console.log("retention-db: skipped (set PGLITE_DIR to run)"); process.exit(0); }
const db = await openRetentionDb(PGlite);
await db.exec(read(CONTROLS + ".sql")); // applying it twice changes nothing
const svc = service(db);
let clock = "2026-12-16T02:00:00Z"; // Wednesday 10:00 in Manila
const pushed = [];
let pushEnabled = true;
const push = () => ({ config: { enabled: pushEnabled }, notify: async (id, app, n) => { pushed.push({ id, app, ...n }); return { sent: 1 }; } });
const getUser = async t => /^[0-9a-f-]{36}$/.test(t) ? { id: t } : null;
const eng = makeEngagement({ ...svc, getUser, push, now: () => clock });
const studio = makeCoachStudioHandler({ ...svc, getUser, now: () => clock, env: { ATHLEVO_ENV: "staging" }, engagement: eng });
const call = async (fn, method, token, data) => {
  let out; const res = { setHeader() {}, status(c) { this.c = c; return this; }, json(b) { out = [this.c, b]; return out; } };
  await fn({ method, headers: { authorization: token ? "Bearer " + token : "" }, query: method === "GET" ? data || {} : {}, body: method === "POST" ? data : undefined }, res);
  return out;
};
const person = async (name, role = "athlete") => {
  const id = (await db.query("insert into auth.users (email) values ($1) returning id", [name.toLowerCase() + "@example.test"])).rows[0].id;
  await db.query("insert into public.profiles (id, role, full_name, email) values ($1, $2, $3, $4)", [id, role, name, name.toLowerCase() + "@example.test"]);
  return id;
};
const coach = await person("Coach", "coach"), other = await person("Other", "coach"), viewer = await person("Viewer", "coach"), admin = await person("Admin", "admin");
const ana = await person("Ana"), ben = await person("Ben"), solo = await person("Solo");
await db.query("insert into public.coach_athlete_assignments (coach_id, athlete_id, status, permission_level) values ($1,$2,'active','read_write'),($1,$3,'active','read_write'),($4,$2,'active','read')", [coach, ana, ben, viewer]);
const session = async (user, date, type, extra = {}) => (await db.query("insert into public.training_sessions (user_id, session_date, title, session_type, sport, duration_minutes, structure, coach_draft, main_set) values ($1,$2,$3,$4,'run',$5,$6,$7,$8) returning id",
  [user, date, extra.title || type, type, extra.min ?? 40, extra.structure ? JSON.stringify(extra.structure) : null, extra.draft || false, extra.main ? JSON.stringify(extra.main) : null])).rows[0].id;
const report = (user, id, status = "completed", extra = {}) => db.query("insert into public.workout_execution_records (user_id, training_session_id, status, actual_duration_minutes, completed_at, updated_at) values ($1,$2,$3,$4,$5,$5)", [user, id, status, extra.min ?? null, extra.at || clock]);

// ── opening the app ────────────────────────────────────────────────
assert.equal((await call(eng.athlete, "GET", null))[0], 401);
let [code, home] = await call(eng.athlete, "POST", ana, { op: "open", tz: "Asia/Manila" });
assert.equal(code, 200); assert.equal(home.available, true); assert.equal(home.streak.current, 1); assert.equal(home.coached, true);
[, home] = await call(eng.athlete, "POST", ana, { op: "open", tz: "Asia/Manila" });
assert.equal(home.streak.current, 1, "a second open the same day is still one day");
assert.equal((await db.query("select opens from athlete_app_days where user_id=$1", [ana])).rows[0].opens, 2);
await db.query("insert into athlete_app_days (user_id, day) select $1::uuid, d::date from generate_series('2026-12-05'::date,'2026-12-10'::date,'1 day') d union all select $1::uuid, '2026-12-15'::date", [ana]);
[, home] = await call(eng.athlete, "GET", ana, { tz: "Not/AZone" });
assert.equal(home.streak.current, 2); assert.equal(home.timezone, "Asia/Manila");

// ── breaks ─────────────────────────────────────────────────────────
const brk = b => call(eng.athlete, "POST", ana, { op: "break_start", tz: "Asia/Manila", kind: "illness", ...b });
assert.equal((await brk({ starts_on: "2026-12-11", ends_on: "2026-12-14" }))[0], 400, "too far back for the athlete");
assert.equal((await brk({ starts_on: "2026-12-16", ends_on: "2027-01-10" }))[0], 400, "longer than two weeks");
assert.equal((await brk({ starts_on: "2026-12-16", ends_on: "2026-02-30" }))[0], 400);
assert.equal((await brk({ kind: "constructor", starts_on: "2026-12-17", ends_on: "2026-12-18" }))[0], 400);
[code, home] = await brk({ starts_on: "2026-12-16", ends_on: "2026-12-18" });
assert.equal(code, 200); assert.equal(home.break.label, "Illness"); assert.equal(home.streak.protected_today, true);
assert.equal((await brk({ starts_on: "2026-12-18", ends_on: "2026-12-20" }))[0], 409);
assert.equal((await call(eng.athlete, "POST", ben, { op: "break_end", id: home.break.id }))[0], 404, "nobody else's break");
[, home] = await call(eng.athlete, "POST", ana, { op: "break_end", id: home.break.id });
assert.equal(home.break, null);
// The coach records the earlier illness: the streak joins up again.
let r = await call(studio, "POST", coach, { op: "break_save", athlete_id: ana, kind: "illness", starts_on: "2026-12-11", ends_on: "2026-12-14" });
assert.equal(r[0], 200);
[, home] = await call(eng.athlete, "GET", ana);
assert.equal(home.streak.current, 8, "six days, a protected gap, then two");

// ── phases ─────────────────────────────────────────────────────────
const phase = (who, b) => call(studio, "POST", who, { op: "phase_save", athlete_id: ana, kind: "build", starts_on: "2026-12-07", ends_on: "2027-01-03", name: "Build 1", low_minutes: 200, high_minutes: 40, anaerobic_minutes: 0, ...b });
assert.equal((await phase(viewer))[0], 403); assert.equal((await phase(other))[0], 403); assert.equal((await phase(ana))[0], 403);
r = await phase(coach, { focus: "Threshold" }); assert.equal(r[0], 200);
const phaseId = r[1].id;
assert.equal((await phase(coach, { starts_on: "2027-01-03", ends_on: "2027-01-20" }))[0], 409, "phases never overlap");
assert.equal((await phase(coach, { starts_on: "2027-01-04", ends_on: "2027-01-20", low_minutes: -1 }))[0], 400);
assert.equal((await phase(coach, { starts_on: "2027-01-04", ends_on: "2027-01-20", low_minutes: 1.5 }))[0], 400);
assert.equal((await phase(coach, { kind: "taper", name: "", starts_on: "2027-01-04", ends_on: "2027-01-20" }))[0], 200);
assert.equal((await phase(coach, { id: phaseId, high_minutes: 30 }))[0], 200, "editing its own dates is not an overlap");
assert.equal((await call(studio, "POST", admin, { op: "phase_save", athlete_id: solo, kind: "base", starts_on: "2027-01-01", ends_on: "2027-01-02" }))[0], 404, "an account that is not coached");
[, home] = await call(eng.athlete, "GET", ana);
assert.deepEqual(home.roadmap.phases.map(p => p.state), ["current", "upcoming"]);
assert.equal((await phase(coach, { id: phaseId, milestones: [{ date: "2027-02-01", title: "Too late" }] }))[0], 400, "a milestone stays inside its phase");
assert.equal((await phase(coach, { id: phaseId, high_minutes: 30, milestones: [{ date: "2026-12-20", title: "10 km test" }] }))[0], 200);
assert.equal(home.roadmap.current.week, 2); assert.equal(home.roadmap.next.name, "Taper");

{
// A season from a template: saved together or not at all, and only by the athlete's own coach.
const count = async () => Number((await db.query("select count(*) n from public.coaching_phases where athlete_id = $1", [ana])).rows[0].n);
const ph = (kind, a, b, more) => ({ kind, name: kind, starts_on: a, ends_on: b, ...more });
const plan = (who, phases) => call(studio, "POST", who, { op: "phase_plan", athlete_id: ana, phases });
const season = [ph("base", "2027-02-01", "2027-02-28"), ph("taper", "2027-03-01", "2027-03-14", { milestones: [{ title: "Race", date: "2027-03-14" }] })];
const had = await count();
assert.equal((await plan(viewer, season))[0], 403); assert.equal((await plan(other, season))[0], 403); assert.equal((await plan(ana, season))[0], 403);
assert.equal((await plan(coach, []))[0], 400);
assert.equal((await plan(coach, [season[1], season[0]]))[0], 400, "phases in order");
assert.equal((await plan(coach, [...season, ph("base", "2027-01-10", "2027-01-12")]))[0], 400);
assert.equal((await plan(coach, [ph("base", "2027-01-15", "2027-02-10"), ph("build", "2027-02-11", "2027-02-20")]))[0], 409, "an existing phase is never overwritten");
assert.equal(await count(), had, "nothing is saved when one phase cannot be");
r = await plan(coach, season); assert.equal(r[0], 200); assert.equal(r[1].phases, 2); assert.equal(await count(), had + 2);
assert.equal((await plan(coach, season))[0], 409, "saving twice does not double the plan");
await db.query("delete from public.coaching_phases where athlete_id = $1 and starts_on >= '2027-02-01'", [ana]);
}

// ── cups ───────────────────────────────────────────────────────────
const easy = await session(ana, "2026-12-14", "easy", { min: 50 });
const thr = await session(ana, "2026-12-15", "Threshold", { min: 60, structure: { v: 1, sport: "run", steps: [{ type: "warmup", duration: { unit: "min", value: 15 }, target: { kind: "zone", zone: "easy" } }, { type: "repeat", reps: 4, steps: [{ type: "work", duration: { unit: "min", value: 6 }, target: { kind: "zone", zone: "threshold" } }, { type: "recovery", duration: { unit: "min", value: 2 }, target: { kind: "zone", zone: "recovery" } }] }, { type: "cooldown", duration: { unit: "min", value: 13 }, target: { kind: "zone", zone: "easy" } }] } });
await session(ana, "2026-12-17", "easy", { min: 45, draft: true });
await session(ana, "2026-12-19", "long", { min: 90 });
await report(ana, easy, "modified", { min: 200 }); // did four times as much
await report(ana, thr);
await db.query("insert into public.activities (user_id, start_date, moving_time_seconds, distance_meters, raw_data) values ($1,'2026-12-14T22:00:00Z',12000,30000,$2),($1,'2026-12-14T22:01:00Z',12000,30000,'{}')", [ana, JSON.stringify({ training_load: 90, provider_payload: { icu_hr_zone_times: [3000, 6000, 1800, 900, 300] } })]);
[, home] = await call(eng.athlete, "GET", ana);
const cup = k => home.balance.cups.find(c => c.key === k);
assert.equal(cup("low").capacity, 200); assert.equal(cup("low").filled, 50 + 36, "doing more than prescribed fills nothing extra");
assert.equal(cup("high").capacity, 30); assert.equal(cup("high").filled, 24); assert.equal(cup("anaerobic").in_plan, false);
assert.equal(home.adherence.planned, 3, "an unpublished draft is not shown");
assert.equal(home.measured.activities, 1, "the same run from two services counts once");
assert.deepEqual(home.measured.heart_rate, { low_minutes: 150, high_minutes: 50, activities: 1 });
assert.equal(home.measured.training_load, 90);

// ── one-tap acknowledgment ─────────────────────────────────────────
const ack = (who, b) => call(studio, "POST", who, { op: "report_ack", athlete_id: ana, training_session_id: easy, ack: "great_work", ...b });
assert.equal((await ack(viewer))[0], 403); assert.equal((await ack(other))[0], 403); assert.equal((await ack(coach, { ack: "toString" }))[0], 400);
r = await ack(coach); assert.equal(r[0], 200); assert.equal(r[1].acknowledged, true);
assert.equal(pushed.length, 1); assert.equal(pushed[0].body, "Your coach reviewed your workout."); assert.equal(pushed[0].id, ana);
await ack(coach, { ack: "smart_call" });
assert.equal(pushed.length, 1, "changing the phrase does not notify again");
await call(studio, "POST", coach, { op: "report_review", athlete_id: ana, training_session_id: easy });
assert.equal((await db.query("select ack from workout_acknowledgments where training_session_id=$1", [easy])).rows[0].ack, "smart_call");
await ack(coach, { training_session_id: thr });
assert.equal(pushed.length, 1, "a second review minutes later waits, to be sent together");
[, home] = await call(eng.athlete, "GET", ana);
assert.equal(home.reviews.length, 2); assert.ok(home.reviews.every(x => x.new && x.coach_name === "Coach"));
// A workout that was not planned: the coach's answer reaches the athlete under the report's own id.
{
  const swim = (await db.query("insert into public.activities (user_id, source, sport_type, start_date, moving_time_seconds, raw_data) values ($1,'manual','Swim','2026-12-15T12:00:00Z',1800,$2) returning id", [ana, JSON.stringify({ manual: true, manual_day: "2026-12-15" })])).rows[0].id;
  const extra = (await db.query("insert into public.workout_execution_records (user_id, imported_activity_id, status, completed_at) values ($1,$2,'completed','2026-12-15T12:00:00Z') returning id", [ana, swim])).rows[0].id;
  assert.equal((await ack(other, { training_session_id: extra }))[0], 403);
  r = await ack(coach, { training_session_id: extra }); assert.equal(r[0], 200); assert.equal(r[1].acknowledged, true, "the coach is told it was recorded");
  const mine = (await call(eng.athlete, "GET", ana))[1].reviews.find(x => x.training_session_id === extra);
  assert.equal(mine.title, "Swim, not in the plan"); assert.equal(mine.date, "2026-12-15"); assert.ok(mine.text && mine.new);
  assert.equal((await ack(coach, { training_session_id: swim }))[0], 404, "an activity without a report cannot be reviewed");
  await db.query("delete from public.workout_acknowledgments where training_session_id=$1", [extra]); await db.query("delete from public.workout_execution_records where id=$1", [extra]); await db.query("delete from public.activities where id=$1", [swim]);
}
// A workout that was never reported cannot be "reviewed" for the athlete.
const unreported = await session(ana, "2026-12-16", "easy");
r = await ack(coach, { training_session_id: unreported }); assert.equal(r[1].acknowledged, false);

// ── scheduled run ──────────────────────────────────────────────────
clock = "2026-12-16T03:00:00Z";
assert.deepEqual(await eng.runDispatch(), { sent: 1 });
assert.equal(pushed.length, 2);
assert.deepEqual(await eng.runDispatch(), { skipped: "recent_run" });
const again = () => db.query("update engagement_dispatch_config set last_run = null");
const prefs = b => call(eng.athlete, "POST", ben, { op: "preferences", tz: "Asia/Manila", ...b });
assert.equal((await prefs({ workout_on: true, remind_at: "22:30" }))[0], 400, "never inside quiet hours");
assert.equal((await prefs({ remind_at: "25:00" }))[0], 400);
[code, home] = await prefs({ workout_on: true, checkin_on: true, remind_at: "12:00" });
assert.equal(code, 200); assert.equal(home.preferences.workout_on, true); assert.equal(home.preferences.quiet_from, "21:00");
await again(); clock = "2026-12-16T04:05:00Z"; // 12:05 in Manila
assert.deepEqual(await eng.runDispatch(), { sent: 0 }, "someone who has not opened the app lately is left alone");
await db.query("insert into athlete_app_days (user_id, day) values ($1,'2026-12-15')", [ben]);
await again(); assert.deepEqual(await eng.runDispatch(), { sent: 1 });
assert.match(pushed.at(-1).body, /check-in/);
await again(); assert.deepEqual(await eng.runDispatch(), { sent: 0 }, "one scheduled notification a day");
await db.query("delete from engagement_notifications where kind <> 'review'");
// Switched off again: nothing more is sent.
[code, home] = await prefs({ workout_on: false, checkin_on: false, weekly_on: false });
assert.equal(code, 200); await again(); assert.deepEqual(await eng.runDispatch(), { sent: 0 }, "opting out stops reminders at once");
await prefs({ workout_on: true, checkin_on: true });
// Two scheduled runs at the same moment: one reminder.
await again(); { const both = await Promise.all([eng.runDispatch(), eng.runDispatch()]); assert.equal(both.reduce((n, x) => n + (x.sent || 0), 0), 1, "never twice"); }
await db.query("delete from engagement_notifications where kind <> 'review'");
// The same hour in another country: this athlete's own clock decides.
await db.query("update engagement_preferences set timezone = 'Europe/London' where user_id = $1", [ben]);
await again(); assert.deepEqual(await eng.runDispatch(), { sent: 0 }, "12:05 in Manila is 04:05 in London");
await db.query("update engagement_preferences set timezone = 'Asia/Manila' where user_id = $1", [ben]);
// The master switch: off means nobody hears anything, whatever they chose.
pushEnabled = false; await again(); assert.deepEqual(await eng.runDispatch(), { skipped: "notifications_off" }); pushEnabled = true;
await call(studio, "POST", coach, { op: "break_save", athlete_id: ben, kind: "injury", starts_on: "2026-12-16", ends_on: "2027-02-16" });
await again(); assert.deepEqual(await eng.runDispatch(), { sent: 0 }, "silence during a break");
// Quiet hours hold back a review until morning.
clock = "2026-12-16T15:00:00Z"; // 23:00
const night = await session(ben, "2026-12-16", "easy"); await report(ben, night);
let before = pushed.length;
await call(studio, "POST", coach, { op: "report_ack", athlete_id: ben, training_session_id: night, ack: "great_work" });
assert.equal(pushed.length, before);
clock = "2026-12-16T23:05:00Z"; await again(); await eng.runDispatch();
assert.equal(pushed.length, before + 1, "sent once quiet hours are over");
// Already seen in the app: nothing left to announce.
const seen = await session(ben, "2026-12-16", "easy"); await report(ben, seen);
pushEnabled = false; await call(studio, "POST", coach, { op: "report_ack", athlete_id: ben, training_session_id: seen, ack: "well_paced" }); pushEnabled = true;
await call(eng.athlete, "POST", ben, { op: "reviews_seen" });
before = pushed.length; clock = "2026-12-17T02:00:00Z"; await again(); await eng.runDispatch(); assert.equal(pushed.length, before);
assert.ok(pushed.every(n => !/easy|threshold|injury|illness|Ana|Ben/i.test(n.body)), "no workout, health detail or name on a lock screen");

// ── the coach's own words on Home: only their latest, only from the athlete's own coach, never marked as read ──
await db.query("insert into public.coach_messages (coach_id, athlete_id, sender_user_id, sender_role, body, created_at) values ($1,$2,$1,'coach','Keep it relaxed today.','2026-12-16T02:00:00Z'), ($1,$2,$2,'athlete','Will do','2026-12-16T03:00:00Z')", [coach, ben]);
r = await call(eng.athlete, "POST", ben, { op: "open" });
assert.equal(r[1].coach_note.text, "Keep it relaxed today."); assert.equal(r[1].coach_note.new, true);
assert.equal((await db.query("select count(*) n from public.coach_messages where athlete_id = $1 and read_at is not null", [ben])).rows[0].n, 0);
assert.ok(!r[1].coach_note.text.includes("Will do"));

// ── coach pages ────────────────────────────────────────────────────
r = await call(studio, "GET", coach, { op: "engagement" });
assert.equal(r[0], 200); assert.equal(r[1].athletes, 2); assert.equal(r[1].now.acknowledged, 4);
assert.ok(!JSON.stringify(r[1]).includes("price"), "no money on this page");
assert.equal((await call(studio, "GET", other, { op: "engagement" }))[1].athletes, 0, "a coach sees only their own athletes");
assert.equal((await call(studio, "GET", other, { op: "athlete_engagement", athlete_id: ana }))[0], 403);
r = await call(studio, "GET", viewer, { op: "athlete_engagement", athlete_id: ana });
assert.equal(r[0], 200); assert.equal(r[1].can_write, false);
assert.equal((await call(studio, "POST", coach, { op: "phase_delete", athlete_id: ben, id: phaseId }))[0], 404, "the phase belongs to another athlete");
assert.equal((await call(studio, "POST", coach, { op: "phase_delete", athlete_id: ana, id: phaseId }))[0], 200);

// ── browser roles cannot reach the tables; the rollback removes only its own ──
for (const t of ["athlete_app_days", "athlete_breaks", "coaching_phases", "workout_acknowledgments", "engagement_preferences", "engagement_notifications", "engagement_dispatch_config"])
  for (const role of ["anon", "authenticated"]) assert.equal((await db.query("select has_table_privilege($1, $2, 'select') p", [role, "public." + t])).rows[0].p, false);
for (const f of ["athlevo_record_app_day(uuid,date)", "athlevo_engagement_claim_run()", "athlevo_engagement_kick()"]) assert.equal((await db.query("select has_function_privilege('authenticated', $1, 'execute') p", ["public." + f])).rows[0].p, false);
const count = async () => Number((await db.query("select count(*) n from public.training_sessions")).rows[0].n);
const had = await count();
await db.exec(read(RETENTION + ".rollback.sql"));
assert.equal(await count(), had);
[code, home] = await call(eng.athlete, "POST", ana, { op: "open" });
assert.equal(code, 200); assert.equal(home.available, false, "without the update the app simply shows nothing new");
assert.equal((await call(studio, "POST", coach, { op: "report_review", athlete_id: ana, training_session_id: thr }))[0], 200, "reviewing works without the update");
assert.equal((await call(studio, "GET", coach, { op: "engagement" }))[1].available, false);
console.log("retention-db: all passed");
