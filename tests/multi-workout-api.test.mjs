/**
 * Several workouts on one day, strength programmes, duplicate and copy-week — through the real
 * coach API handler with an in-memory database (no network).
 * Run: node tests/multi-workout-api.test.mjs
 */
let passed = 0, failed = 0;
const test = (name, condition, detail = "") => {
  if (condition) { passed += 1; console.log("PASS — " + name); }
  else { failed += 1; console.log("FAIL — " + name + (detail ? `  [${detail}]` : "")); }
};

process.env.SUPABASE_URL = "https://db.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service";
process.env.APP_URL = "https://athlevo.org";

function makeDatabase({ legacy = false } = {}) {
  const state = { library: [], plans: [{ id: "plan1", user_id: "a1", week_start: "x" }, { id: "plan2", user_id: "a2", week_start: "x" }], sessions: [] };
  const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });
  const matches = (row, u) => {
    for (const [k, v] of u.searchParams.entries()) {
      if (["select", "order", "limit"].includes(k)) continue;
      const m = /^(eq|neq|gte|lte|in)\.(.*)$/.exec(v);
      if (!m) continue;
      const val = String(row[k] ?? "");
      if (m[1] === "eq" && val !== m[2]) return false;
      if (m[1] === "neq" && val === m[2]) return false;
      if (m[1] === "gte" && !(val >= m[2])) return false;
      if (m[1] === "lte" && !(val <= m[2])) return false;
    }
    return true;
  };
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url); const path = u.pathname; const method = init.method || "GET";
    const body = init.body ? JSON.parse(init.body) : null;
    if (path === "/auth/v1/user") return (init.headers.Authorization || "") === "Bearer tok-coach" ? json({ id: "c1", email: "coach@x.com" }) : json({}, 401);
    if (path === "/rest/v1/profiles") return json([{ id: "c1", role: "coach", full_name: "Coach" }]);
    if (path === "/rest/v1/coach_athlete_assignments") return json([
      { id: "as1", coach_id: "c1", athlete_id: "a1", status: "active", permission_level: "read_write" },
      { id: "as2", coach_id: "c1", athlete_id: "a2", status: "active", permission_level: "read_write" }
    ]);
    if (path === "/rest/v1/coach_workout_library") return json(state.library.filter(t => matches(t, u)));
    if (path === "/rest/v1/training_plans") {
      if (method === "GET") return json(state.plans.filter(p => matches(p, u)));
      const row = { id: "plan" + (state.plans.length + 1), ...body }; state.plans.push(row); return json([row], 201);
    }
    if (path === "/rest/v1/training_sessions") {
      const select = u.searchParams.get("select") || "";
      if (legacy && /slot|strength/.test(select)) return json({ message: "column does not exist" }, 400);
      if (method === "GET") return json(state.sessions.filter(s => matches(s, u)));
      if (method === "POST") {
        if (legacy && ("slot" in body || "strength" in body)) return json({ message: "column does not exist" }, 400);
        const slot = body.slot ?? 0;
        if (state.sessions.some(s => s.user_id === body.user_id && s.session_date === body.session_date && (legacy ? true : (s.slot ?? 0) === slot))) {
          return json({ message: "duplicate key value violates unique constraint" }, 409);
        }
        const row = { id: "s" + (state.sessions.length + 1), ...body }; state.sessions.push(row); return json([row], 201);
      }
      if (method === "PATCH") {
        const rows = state.sessions.filter(s => matches(s, u)); rows.forEach(r => Object.assign(r, body)); return json(rows);
      }
    }
    if (path === "/rest/v1/workout_execution_records") return json([]);
    return json([], 200);
  };
  return state;
}

const handler = (await import("../api/providers/index.js")).default;
function call(action, body, method = "POST") {
  return new Promise(resolve => {
    const res = { code: 0, body: null, headers: {}, setHeader(k, v) { res.headers[k] = v; }, status(c) { res.code = c; return res; }, json(b) { res.body = b; resolve(res); return res; }, end() { resolve(res); } };
    handler({ method, query: { action }, headers: { authorization: "Bearer tok-coach", origin: "https://athlevo.org" }, body }, res);
  });
}
const day = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const monday = d => { const x = new Date(d + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); return x.toISOString().slice(0, 10); };
const run = { session_date: day(3), title: "Easy run", session_type: "Easy run", sport: "run", distance_km: 8 };
const gym = { session_date: day(3), title: "Lower body", strength: { exercises: [
  { name: "Back squat", sets: 4, reps: "6", load: { type: "kg", value: 80 }, rest_seconds: 120, notes: "Brace first" },
  { name: "Plank", sets: 3, reps: "45s", load: { type: "bodyweight" } }] } };

/* ── database with the update applied ── */
let db = makeDatabase();
let r = await call("coaching_dashboard_workout", { athlete_id: "a1", workout: run });
test("first workout of the day saves in slot 0", r.code === 201 && db.sessions[0].slot === 0, JSON.stringify(r.body));
r = await call("coaching_dashboard_workout", { athlete_id: "a1", workout: gym });
test("a strength workout can share the day (slot 1) with its exercises stored", r.code === 201 && db.sessions[1].slot === 1 && db.sessions[1].strength.exercises.length === 2, JSON.stringify(r.body));
test("the strength workout is a draft with plain-text lines mirrored for older screens", db.sessions[1].coach_draft === true && /Back squat — 4 × 6 · 80 kg/.test(db.sessions[1].main_set[0]) && db.sessions[1].sport === "strength");
r = await call("coaching_dashboard_workout", { athlete_id: "a1", workout: { ...run, title: "Shakeout" } });
test("a third workout takes the next free slot", r.code === 201 && db.sessions[2].slot === 2);

/* move onto a busy day */
const moved = db.sessions[2];
r = await call("coaching_dashboard_workout", { athlete_id: "a1", session_id: moved.id, workout: { ...run, session_date: day(5), title: "Shakeout" } }, "PATCH");
test("moving a workout to an empty day resets it to slot 0", r.code === 200 && moved.session_date === day(5) && moved.slot === 0, JSON.stringify([r.code, r.body, moved.slot]));
r = await call("coaching_dashboard_workout", { athlete_id: "a1", session_id: moved.id, workout: { ...run, session_date: day(3), title: "Shakeout" } }, "PATCH");
test("moving a workout onto a day that already has two gives it the next slot", r.code === 200 && moved.slot === 2, JSON.stringify([r.code, r.body, moved.slot]));

/* duplicate a workout */
r = await call("coaching_dashboard_copy", { mode: "workout", athlete_id: "a1", session_id: db.sessions[1].id, target_dates: [day(4), day(6)], target_athlete_ids: ["a1", "a2"] });
test("duplicating a strength workout to two days for two athletes creates four drafts", r.code === 200 && r.body.created === 4, JSON.stringify(r.body));
const copies = db.sessions.filter(s => s.title === "Lower body" && s.id !== db.sessions[1].id);
test("copies are drafts, keep their exercises and belong to the right athletes", copies.length === 4 && copies.every(c => c.coach_draft === true && c.published_at == null && c.strength.exercises.length === 2) && copies.filter(c => c.user_id === "a2").length === 2);
r = await call("coaching_dashboard_copy", { mode: "workout", athlete_id: "a1", session_id: db.sessions[1].id, target_dates: [day(-3)] });
test("a date in the past is skipped, not created", r.code === 200 && r.body.created === 0 && r.body.skipped_past === 1, JSON.stringify(r.body));

/* copy a whole week */
db = makeDatabase();
const srcMonday = monday(day(7));
const dMon = srcMonday, dWed = new Date(Date.parse(srcMonday + "T00:00:00Z") + 2 * 86400000).toISOString().slice(0, 10);
await call("coaching_dashboard_workout", { athlete_id: "a1", workout: { ...run, session_date: dMon, title: "Mon run" } });
await call("coaching_dashboard_workout", { athlete_id: "a1", workout: { ...gym, session_date: dMon, title: "Mon gym" } });
await call("coaching_dashboard_workout", { athlete_id: "a1", workout: { ...run, session_date: dWed, title: "Wed run" } });
const nextMonday = new Date(Date.parse(srcMonday + "T00:00:00Z") + 7 * 86400000).toISOString().slice(0, 10);
const before = db.sessions.length;
r = await call("coaching_dashboard_copy", { mode: "week", athlete_id: "a1", source_week_start: srcMonday, target_week_starts: [nextMonday], target_athlete_ids: ["a1", "a2"] });
test("copying a week creates every workout for every athlete as drafts", r.code === 200 && r.body.created === 6 && db.sessions.length === before + 6, JSON.stringify(r.body));
const a2 = db.sessions.filter(s => s.user_id === "a2");
test("both workouts of a day land on the same weekday, in separate slots", a2.filter(s => s.session_date === nextMonday).map(s => s.slot).sort().join() === "0,1" && a2.every(s => s.coach_draft === true));
r = await call("coaching_dashboard_copy", { mode: "week", athlete_id: "a1", source_week_start: srcMonday, target_week_starts: [nextMonday], target_athlete_ids: ["a1"] });
test("copying onto days that already have workouts asks first", r.code === 409 && r.body.needs_confirm === true && db.sessions.length === before + 6, JSON.stringify(r.body));
r = await call("coaching_dashboard_copy", { mode: "week", athlete_id: "a1", source_week_start: srcMonday, target_week_starts: [nextMonday], target_athlete_ids: ["a1"], confirm_append: true });
test("after confirming, the copies are added alongside the existing workouts", r.code === 200 && r.body.created === 3, JSON.stringify(r.body));
r = await call("coaching_dashboard_copy", { mode: "week", athlete_id: "a1", source_week_start: srcMonday, target_week_starts: [nextMonday], target_athlete_ids: ["a9"] });
test("an athlete the coach is not assigned to is refused", r.code === 403, JSON.stringify(r.body));
r = await call("coaching_dashboard_copy", { mode: "week", athlete_id: "a1", source_week_start: day(-60), target_week_starts: [nextMonday], target_athlete_ids: ["a1"] });
test("an empty week cannot be copied", r.code === 409, JSON.stringify(r.body));

/* ── assign a saved template ── */
db = makeDatabase();
db.library.push({ id: "t1", coach_id: "c1", name: "Lower body A", sport: "strength", strength: gym.strength, notes: "Move well" }, { id: "t2", coach_id: "other", name: "Not yours", sport: "strength", strength: gym.strength });
r = await call("coaching_dashboard_copy", { mode: "template", library_id: "t1", target_dates: [day(2), day(4)], target_athlete_ids: ["a1", "a2"] });
test("a template goes to every chosen athlete and day as drafts", r.code === 200 && r.body.created === 4 && db.sessions.every(s => s.coach_draft === true && s.published_at === null && s.title === "Lower body A" && s.strength.exercises.length === 2 && s.session_type === "Strength"), JSON.stringify(r.body));
r = await call("coaching_dashboard_copy", { mode: "template", library_id: "t1", target_dates: [day(5)], target_athlete_ids: ["a1"], publish: true });
test("assign and publish makes the workout visible at once", r.code === 200 && r.body.published === true && db.sessions[4].coach_draft === false && Boolean(db.sessions[4].published_at), JSON.stringify(r.body));
r = await call("coaching_dashboard_copy", { mode: "template", library_id: "t1", target_dates: [day(5)], target_athlete_ids: ["a1"] });
test("a day that already has a workout asks first", r.code === 409 && r.body.needs_confirm === true && db.sessions.length === 5, JSON.stringify(r.body));
r = await call("coaching_dashboard_copy", { mode: "template", library_id: "t2", target_dates: [day(6)], target_athlete_ids: ["a1"] });
test("another coach's template cannot be used", r.code === 404 && db.sessions.length === 5, JSON.stringify(r.body));
r = await call("coaching_dashboard_copy", { mode: "template", library_id: "t1", target_dates: [day(6)], target_athlete_ids: ["a1", "a9"] });
test("one unassigned athlete refuses the whole assignment", r.code === 403 && db.sessions.length === 5, JSON.stringify(r.body));
r = await call("coaching_dashboard_copy", { mode: "template", library_id: "t1", target_dates: [day(6)] });
test("a template needs at least one athlete", r.code === 400 && db.sessions.length === 5, JSON.stringify(r.body));
r = await call("coaching_dashboard_copy", { mode: "workout", athlete_id: "a1", session_id: db.sessions[0].id, target_dates: [day(7)], publish: true });
test("ordinary duplicates stay drafts even if publish is sent", r.code === 200 && db.sessions[5].coach_draft === true, JSON.stringify(r.body));

/* ── database without the update (before Package F is applied) ── */
// The app remembers whether the update is present for a minute; let that minute pass.
const realNow = Date.now; Date.now = () => realNow() + 120000;
db = makeDatabase({ legacy: true });
r = await call("coaching_dashboard_workout", { athlete_id: "a1", workout: run });
test("before the update, a normal run still saves as before", r.code === 201 && db.sessions.length === 1 && !("slot" in db.sessions[0]), JSON.stringify(r.body));
r = await call("coaching_dashboard_workout", { athlete_id: "a1", workout: { ...run, title: "Second" } });
test("before the update, a second workout on the same day is still refused clearly", r.code === 409 && /already scheduled/.test(r.body.error), JSON.stringify(r.body));
r = await call("coaching_dashboard_workout", { athlete_id: "a1", workout: { ...gym, session_date: day(4) } });
test("before the update, strength says what is needed instead of failing silently", r.code === 409 && /database update/.test(r.body.error) && db.sessions.length === 1, JSON.stringify(r.body));

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
