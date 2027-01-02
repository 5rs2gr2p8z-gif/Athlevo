/* The daily queue and progress reviews against a real in-memory PostgreSQL. Needs PGLITE_DIR; skipped without it. */
import assert from "node:assert/strict";
import { loadPGlite, openRetentionDb, service, REVIEWS } from "./fixtures/retention-db.mjs";
import { read } from "./fixtures/business-db.mjs";
import { makeEngagement } from "../lib/server/engagement/endpoint.js";
import { makeCoachStudioHandler } from "../lib/server/coachStudio/endpoint.js";

const PGlite = await loadPGlite();
if (!PGlite) { console.log("coaching-queue-db: skipped (set PGLITE_DIR to run)"); process.exit(0); }
const db = await openRetentionDb(PGlite);
await db.exec(read(REVIEWS + ".sql")); // twice changes nothing
const svc = service(db), now = "2026-12-16T02:00:00Z", pushed = [];
const getUser = async t => /^[0-9a-f-]{36}$/.test(t) ? { id: t } : null;
const eng = makeEngagement({ ...svc, getUser, now: () => now, push: () => ({ config: { enabled: true }, notify: async (...a) => { pushed.push(a); return { sent: 1 }; } }) });
const studioAt = () => makeCoachStudioHandler({ ...svc, getUser, now: () => now, env: { ATHLEVO_ENV: "staging" }, engagement: eng });
let studio = studioAt();
const call = async (fn, method, token, data) => { let out; const res = { setHeader() {}, status(c) { this.c = c; return this; }, json(b) { out = [this.c, b]; return out; } };
  await fn({ method, headers: { authorization: "Bearer " + token }, query: method === "GET" ? data || {} : {}, body: method === "POST" ? data : undefined }, res); return out; };
const one = async (sql, a) => (await db.query(sql, a)).rows[0];
const person = async (name, role = "athlete") => { const id = (await one("insert into auth.users (email) values ($1) returning id", [name.toLowerCase() + "@example.test"])).id;
  await db.query("insert into public.profiles (id, role, full_name, email, created_at) values ($1,$2,$3,$4,'2026-10-01')", [id, role, name, name.toLowerCase() + "@example.test"]); return id; };
const coach = await person("Coach", "coach"), other = await person("Other", "coach"), viewer = await person("Viewer", "coach");
const ana = await person("Ana"), ben = await person("Ben"), gil = await person("Gil");
await db.query("insert into public.coach_athlete_assignments (coach_id, athlete_id, status, permission_level, assigned_at) values ($1,$2,'active','read_write','2026-10-01'),($1,$3,'active','read_write','2026-10-01'),($1,$5,'active','read_write','2026-09-01'),($4,$2,'active','read','2026-10-01')", [coach, ana, ben, viewer, gil]);
const period = (who, a, b, st = "upcoming") => db.query("insert into public.coaching_enrollments (athlete_id, tier, billing_period, period_start, period_end, status, renewal_status) values ($1,'guided','monthly',$2,$3,'active',$4)", [who, a, b, st]);
await period(ana, "2026-11-20", "2026-12-20"); await period(ben, "2026-12-01", "2027-02-01"); await period(gil, "2026-10-10", "2026-11-10");
for (let i = 1; i < 60; i += 3) { const s = (await one("insert into public.training_sessions (user_id, session_date, title, session_type, sport, duration_minutes) values ($1, date '2026-12-16' - $2::int, 'Easy', 'easy', 'run', 40) returning id", [ana, i])).id;
  if (i % 2) await db.query("insert into public.workout_execution_records (user_id, training_session_id, status, completed_at, updated_at) values ($1,$2,'completed', timestamptz '2026-12-16 02:00Z' - $3 * interval '1 day', timestamptz '2026-12-16 02:00Z' - $3 * interval '1 day')", [ana, s, i]); }
await db.query("insert into public.daily_readiness (user_id, readiness_date, sleep_quality, energy, muscle_soreness, mental_stress, pain_present, pain_location) values ($1,'2026-12-15',3,5,5,3,true,'Achilles')", [ben]);

// ── the queue ──────────────────────────────────────────────────────
let r = await call(studio, "GET", coach, { op: "queue" });
assert.equal(r[0], 200); assert.equal(r[1].reviews_ready, true);
{ const one = await call(studio, "GET", coach, { op: "athlete", athlete_id: ben }); assert.equal(one[1].athlete.reviews_ready, true, "the athlete page offers the review"); }
const entry = (id, q = r[1]) => q.now.find(x => x.athlete_id === id);
assert.equal(r[1].now[0].athlete_id, ben, "pain first"); assert.match(entry(ben).draft.text, /achilles/); assert.equal(entry(ben).situation.key, "injury");
assert.ok(entry(ana).reasons.some(x => x.rule_key === "progress_review_due")); assert.equal(entry(ana).review.state, "due"); assert.equal(entry(ana).context.period_end, "2026-12-20");
assert.equal(new Set(r[1].now.map(x => x.athlete_id)).size, r[1].now.length, "nobody appears twice");
r = await call(studio, "GET", viewer, { op: "queue" });
assert.ok(r[1].now.every(x => x.athlete_id === ana && !x.can_write && !x.draft), "a viewer sees their athlete and gets no words");
assert.equal((await call(studio, "GET", other, { op: "queue" }))[1].now.length, 0);
assert.equal((await one("select count(*)::int n from public.coach_messages")).n, 0, "the queue sends nothing");

// ── renewals: nobody falls off the end ─────────────────────────────
r = await call(studio, "GET", coach, { op: "renewals" });
assert.deepEqual(r[1].undecided.map(x => x.athlete_id), [gil]); assert.match(r[1].undecided[0].why, /no decision/); assert.equal(r[1].undecided[0].draft.key, "ended");
const board = Object.values(r[1].groups).flat().find(x => x.athlete_id === ana);
assert.equal(board.next_step, "Write the progress review"); assert.equal(board.draft.key, "renewal");

// ── the review ─────────────────────────────────────────────────────
const get = who => call(studio, "GET", who, { op: "progress_review", athlete_id: ana }), save = (who, b) => call(studio, "POST", who, { op: "progress_review_save", athlete_id: ana, ...b });
assert.equal((await get(other))[0], 403); assert.equal((await get(ana))[0], 403, "an athlete cannot open the coach's side"); assert.equal((await save(viewer, { observations: "x" }))[0], 403);
r = await get(coach);
assert.equal(r[0], 200); assert.equal(r[1].joined, "2026-10-01"); assert.equal(r[1].facts.sessions.planned, 20); assert.equal(r[1].facts.sessions.done, 10); assert.equal(r[1].is_mine, true);
const words = { observations: "Your easy runs became easy, and that is why the long run stopped hurting your week.", next_phase: "Four weeks of steady building.", next_goal: "A calm first half marathon.", internal_note: "Watch the left calf", hidden_facts: ["consistency", "nonsense"] };
assert.equal((await save(coach, { ...words, observations: "Good job", share: true }))[0], 400, "a real assessment is required"); assert.equal((await save(coach, { ...words, next_phase: " ", share: true }))[0], 400);
r = await save(coach, words); assert.equal(r[0], 200); assert.deepEqual(r[1].review.hidden_facts, ["consistency"]);
const first = r[1].review.updated_at;
let home = (await call(eng.athlete, "GET", ana))[1];
assert.equal(home.progress_review, null, "a draft is not visible to the athlete");
assert.equal((await save(coach, { ...words, updated_at: "2026-12-01T00:00:00Z" }))[0], 409, "older text never replaces newer");
r = await save(coach, { ...words, updated_at: first, share: true }); assert.equal(r[0], 200); assert.equal(r[1].shared, true);
assert.equal((await one("select renewal_status s from public.coaching_enrollments where athlete_id=$1", [ana])).s, "progress_review_completed");
assert.equal(pushed.length, 0, "sharing notifies nobody"); assert.equal((await one("select count(*)::int n from public.coach_messages")).n, 0);
home = (await call(eng.athlete, "GET", ana))[1];
assert.equal(home.progress_review.new, true); assert.equal(home.progress_review.coach_name, "Coach"); assert.equal(home.progress_review.facts.sessions.done, 10); assert.equal(home.progress_review.facts.consistency, undefined);
assert.ok(!JSON.stringify(home).includes("left calf"), "the private note never leaves the coach's side");
// The snapshot does not move when the records do.
await db.query("delete from public.workout_execution_records where user_id=$1", [ana]);
home = (await call(eng.athlete, "GET", ana))[1]; assert.equal(home.progress_review.facts.sessions.done, 10);
studio = studioAt();
r = await call(studio, "GET", coach, { op: "queue" });
assert.ok(!entry(ana) || !entry(ana).reasons.some(x => x.rule_key === "progress_review_due"), "sharing closes the alert");
// Taken back before it is read, then shared again and read.
const id = home.progress_review.id;
assert.equal((await call(studio, "POST", other, { op: "progress_review_withdraw", athlete_id: ana, id }))[0], 403);
assert.equal((await call(studio, "POST", coach, { op: "progress_review_withdraw", athlete_id: ben, id }))[0], 404);
assert.equal((await call(studio, "POST", coach, { op: "progress_review_withdraw", athlete_id: ana, id }))[0], 200);
assert.equal((await call(eng.athlete, "GET", ana))[1].progress_review, null);
r = await save(coach, { ...words, share: true }); assert.equal(r[0], 200);
await call(eng.athlete, "POST", ben, { op: "progress_review_seen", id });
assert.equal((await call(eng.athlete, "GET", ana))[1].progress_review.new, true, "nobody else can mark it as read");
assert.equal((await call(eng.athlete, "POST", ana, { op: "progress_review_seen", id }))[1].progress_review.new, false);
await assert.rejects(db.query("insert into public.coaching_progress_reviews (athlete_id, status) values ($1,'draft'),($1,'draft')", [ana]), /one_draft/);
await assert.rejects(db.query("insert into public.coaching_progress_reviews (athlete_id, status) values ($1,'shared')", [ana]), /shared/);
for (const role of ["anon", "authenticated"]) assert.equal((await one("select has_table_privilege($1, 'public.coaching_progress_reviews', 'select') p", [role])).p, false);

// ── a new athlete's first assessment draft, for their own coach only ──
await db.exec(read("security/004-athlete-assessments.sql"));
await db.exec("create table if not exists public.athlevo_score_history (user_id uuid, score_date date, overall_score numeric, component_scores jsonb, component_statuses jsonb, data_coverage text, model_version text, change_from_previous numeric)");
const { makeAssessmentHandler } = await import("../lib/server/assessmentEndpoint.js");
const assess = makeAssessmentHandler({ ...svc, now: () => new Date(now), loadEngineInput: async who => ({ profile: (await one("select * from public.profiles where id=$1", [who])), activities: [], readiness: [], painReport: null, paceSource: null, today: "2026-12-16" }) });
const nia = await person("Nia"); await db.query("update public.profiles set onboarding_complete = true where id = $1", [nia]);
await db.query("insert into public.coach_athlete_assignments (coach_id, athlete_id, status, permission_level, assigned_at) values ($1,$2,'active','read_write','2026-12-15')", [coach, nia]); await period(nia, "2026-12-15", "2027-01-14");
const withDraft = () => makeCoachStudioHandler({ ...svc, getUser, now: () => now, env: { ATHLEVO_ENV: "staging" }, engagement: eng, prepareAssessment: assess.prepare });
assert.equal((await call(withDraft(), "GET", other, { op: "queue" }))[1].now.length, 0, "another coach sees and starts nothing");
assert.equal((await one("select count(*)::int n from public.athlete_assessments")).n, 0);
r = await call(withDraft(), "GET", coach, { op: "queue" });
assert.ok(entry(nia).reasons.some(x => x.rule_key === "assessment_review"), JSON.stringify(entry(nia) || r[1].data_warnings)); assert.ok(entry(nia).groups.includes("assessment"));
await call(withDraft(), "GET", coach, { op: "queue" });
{ const a = (await db.query("select athlete_id, coach_id, status, gen_count from public.athlete_assessments")).rows; assert.equal(a.length, 1, "once, however often the page opens"); assert.equal(a[0].athlete_id, nia); assert.equal(a[0].coach_id, coach); assert.equal(a[0].status, "draft"); }
await db.query("delete from public.athlete_assessments"); await db.query("delete from public.coach_athlete_assignments where athlete_id = $1", [nia]);

// ── without the update, everything else works ──────────────────────
await db.exec(read(REVIEWS + ".rollback.sql")); studio = studioAt();
r = await call(studio, "GET", coach, { op: "queue" }); assert.equal(r[0], 200); assert.equal(r[1].reviews_ready, false); assert.ok(entry(ben)); assert.ok(r[1].now.every(x => !x.review));
{ const one = await call(studio, "GET", coach, { op: "athlete", athlete_id: ben }); assert.equal(one[0], 200); assert.equal(one[1].athlete.reviews_ready, false, "no button that can only fail"); }
assert.equal((await get(coach))[0], 503); assert.equal((await call(studio, "GET", coach, { op: "renewals" }))[0], 200);
home = (await call(eng.athlete, "GET", ana))[1]; assert.equal(home.available, true); assert.equal(home.progress_review, null);
console.log("coaching-queue-db: all passed");
