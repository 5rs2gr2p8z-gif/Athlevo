/*
 * The athlete sees, and writes to, the coach they are assigned to.
 * 2027-01-02: the Coach tab asked for a profile column that does not exist, the database refused the whole
 * read, and the app filled the gap with "Coach Dean" for an athlete of another coach.
 * The stand-in database here refuses unknown columns, as the real one does.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { personalCoach } from "../lib/server/personalCoach.js";
import providerHandler from "../api/providers/index.js";

let passed = 0, failed = 0;
const test = (name, ok) => { ok ? passed++ : failed++; console.log(`${ok ? "ok" : "FAIL"} - ${name}`); };

// The columns of public.profiles in production on 2027-01-02.
const COLUMNS = new Set("id,email,full_name,created_at,goal,race_type,injury_history,training_days,device,updated_at,onboarding_complete,onboarding_step,date_of_birth,location,primary_sport,experience_years,weekly_distance,weekly_hours,target_race,race_date,target_time,available_days,preferred_training_time,work_schedule,sleep_hours,stress_level,diet,allergies,coach_notes,garmin_connected,strava_connected,age,sex,height,weight,role,free_tier_started_at".split(","));

const am = readFileSync("js/athleteMode.js", "utf8");
const identityOf = new Function(`${am.match(/var COACH_PHOTOS = \{[\s\S]*?\};/)[0]}\n${am.match(/function identityOf\(name, url\) \{[\s\S]*?\n {2}\}/)[0]}\nreturn identityOf;`)();

const ATHLETE = "5a000000-0000-4000-8000-0000000000a1", DEAN = "5a000000-0000-4000-8000-0000000000c1", IAN = "5a000000-0000-4000-8000-0000000000c2";
const NAMES = { [DEAN]: "Dean Castro", [IAN]: "Coach Ian" };
const row = (id, coach_id, status, assigned_at) => ({ id, coach_id, athlete_id: ATHLETE, status, permission_level: "read_write", assigned_at });
// Registered with the first coach, moved by the payment: the older row is ended.
const converted = [row("a1", DEAN, "ended", "2027-01-01T14:30:34Z"), row("a2", IAN, "active", "2027-01-01T14:36:37Z")];

process.env.SUPABASE_URL = "https://supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

async function call(action, { method = "GET", body = {}, assignments = converted, profilesDown = false } = {}) {
  const calls = [], errors = [], log = console.error;
  console.error = (...a) => errors.push(a.join(" "));
  globalThis.fetch = async (input, init = {}) => {
    const url = decodeURIComponent(String(input)), m = init.method || "GET";
    calls.push({ url, m, body: init.body ? JSON.parse(init.body) : null });
    if (url.includes("/auth/v1/user")) return json({ id: ATHLETE });
    if (url.includes("/profiles?")) {
      const wanted = (/select=([^&]+)/.exec(url) || [])[1] || "*";
      if (profilesDown) return json({ message: "down" }, 500);
      if (wanted !== "*" && wanted.split(",").some(c => !COLUMNS.has(c))) return json({ code: "42703", message: "column does not exist" }, 400);
      return json(Object.keys(NAMES).filter(id => url.includes(id)).map(id => ({ id, full_name: NAMES[id], role: "coach" })));
    }
    if (url.includes("/coach_athlete_assignments?")) return json(assignments);
    if (url.includes("/coach_messages") && m === "POST") return json([{ id: "5a000000-0000-4000-8000-0000000000e1", ...JSON.parse(init.body), created_at: "2027-01-02T00:00:00Z" }], 201);
    return json([]);
  };
  const out = {};
  const response = { setHeader() {}, status(c) { out.status = c; return this; }, json(v) { out.body = v; return v; } };
  try { await providerHandler({ method, query: { action }, headers: { authorization: "Bearer jwt" }, body }, response); } finally { console.error = log; }
  return { ...out, calls, errors };
}
const shown = r => identityOf(r.body.coach && r.body.coach.display_name, r.body.coach && r.body.coach.photo_url);

const ian = shown(await call("athlete_coaching_mode"));
test("after a trial is converted the Coach tab shows the coach who was assigned, with their own photo", ian.label === "Coach Ian" && /christian/.test(ian.photo));
const dean = shown(await call("athlete_coaching_mode", { assignments: [row("a1", DEAN, "active", "2027-01-01T07:15:00Z")] }));
test("an athlete kept with Coach Dean still sees Coach Dean", dean.label === "Coach Dean" && /coach-dean/.test(dean.photo));
const down = await call("athlete_coaching_mode", { profilesDown: true }), lost = shown(down);
test("a refused read is written to the error log with the table only, no ids", down.errors.some(x => /^\[db\] read refused: profiles 500/.test(x)) && !down.errors.some(x => x.includes(IAN) || x.includes(ATHLETE)));
test("a name that did not arrive is 'Your coach' without a photo, never another coach", lost.label === "Your coach" && lost.photo === null);
test("no name, an empty name and a bare title are all 'Your coach'", [null, "", "  ", "Your coach", "Coach"].every(n => identityOf(n).label === "Your coach"));
test("no coach is written into the app as the default", !/["']Dean["']/.test(am));

const sent = await call("athlete_messages", { method: "POST", body: { coach_id: DEAN, message: { body: "Hello", coach_id: DEAN } } });
const posts = sent.calls.filter(c => c.m === "POST" && c.url.includes("/coach_messages"));
test("a message goes to the assigned coach, whatever the app asks for", sent.status === 200 && posts.length === 1 && posts[0].body.coach_id === IAN && posts[0].body.athlete_id === ATHLETE);
test("the conversation that is read is the one with the assigned coach", sent.calls.filter(c => c.m === "GET" && c.url.includes("/coach_messages?")).every(c => c.url.includes(IAN) && !c.url.includes(DEAN)));

// ── The automatic sign-up list is not a coach ──
// The database puts every new account on the founder's list. A free account must not see a coach, and someone who
// paid must never see the founder while the payment is being linked (Joy's 2 h 40 min on 2027-01-02).
const T = "2027-01-02T01:59:00.123Z", RULE = { coach_id: IAN, since: "2026-12-31T08:37:55Z" };
const BLANK = { coaching_enrollments: [], coaching_subscriptions: [], biz_ledger: [], training_sessions: [], coach_messages: [] };
function world({ coach = DEAN, made = T, by = DEAN, logged = T, rule = RULE, down = null, ...data } = {}) {
  const db = { assignments: [{ ...row("auto", coach, "active", made), created_at: made, created_by: by }], writes: [], ...BLANK, ...data };
  const none = { ok: true, status: 200, rows: [] }, answer = rows => ({ ok: true, status: 200, rows });
  return {
    db,
    read: async path => {
      const table = path.split("?")[0];
      if (table === down) return { ok: false, status: 500, rows: [] };
      if (table === "coach_athlete_assignments") return answer(db.assignments.filter(a => !/status=/.test(path) || a.status === "active").map(a => ({ ...a })));
      if (table === "coach_assignment_backfill_20261216") return answer(logged ? [{ logged_at: logged }] : []);
      if (table === "coach_studio_settings") return answer(rule ? [{ value: rule }] : []);
      if (table === "profiles") return answer([{ id: IAN, role: "coach" }]);
      if (table === "biz_ledger" && /occurred_on=lt/.test(path)) return none;
      if (table === "coaching_subscriptions" && /or=\(first_paid_at/.test(path)) return answer(db.coaching_subscriptions.filter(x => x.first_paid_at || x.trial_started_at));
      return db[table] ? answer(db[table]) : none;
    },
    write: async (path, method, body) => {
      db.writes.push({ path, method, body });
      if (path === "coach_athlete_assignments" && method === "POST") { const a = { id: "new", ...body }; db.assignments.push(a); return { ok: true, status: 201, rows: [a] }; }
      const id = (/id=eq\.([^&]+)/.exec(path) || [])[1];
      if (path.startsWith("coach_athlete_assignments?")) for (const a of db.assignments) if (a.id === id) Object.assign(a, body);
      return { ok: true, status: 200, rows: [] };
    },
    rpc: async () => { const a = db.assignments.find(x => x.id === "auto"); return a && Math.abs(Date.parse(a.created_at) - Date.parse(logged)) < 60000 ? "auto" : null; }
  };
}
const who = async opts => { const w = world(opts), r = await personalCoach({ ...w, athleteId: ATHLETE, env: {} }); return { ...r, coach: r.resolved.coachId, mode: r.resolved.mode, db: w.db }; };
const period = { id: "e1", status: "active", created_at: "2027-01-02T04:38:00Z", period_start: "2027-01-02" };

const free = await who();
test("a free account on the automatic list has no personal coach, and nothing is changed", free.ok && free.mode === "self_guided" && free.coach === null && !free.db.writes.length);
const open = await who({ coaching_subscriptions: [{ id: "s", status: "pending_checkout" }] });
test("an open, unpaid card page is not coaching", open.coach === null);
const late = await who({ coaching_enrollments: [period] });
test("someone who paid and was not placed yet is placed first: the first coach they ever see is Coach Ian", late.coach === IAN && late.db.assignments.filter(a => a.status === "active").length === 1);
const older = await who({ coaching_enrollments: [{ ...period, created_at: "2026-12-20T00:00:00Z", period_start: "2026-12-20" }] });
test("a client from before the rule keeps Coach Dean", older.coach === DEAN && !older.db.writes.length);
const chosen = await who({ made: "2027-01-02T05:00:00Z", coaching_enrollments: [period] });
test("a coach chosen by hand is shown and kept, also when it is Coach Dean", chosen.coach === DEAN && !chosen.db.writes.length);
test("a coach chosen by hand for a free account is shown", (await who({ made: "2027-01-02T05:00:00Z" })).coach === DEAN);
test("an existing conversation or a published plan keeps the coach", (await who({ coach_messages: [{ id: "m" }] })).coach === DEAN && (await who({ training_sessions: [{ id: "t" }] })).coach === DEAN);
for (const t of ["coach_athlete_assignments", "coach_assignment_backfill_20261216", "coaching_enrollments"]) {
  const r = await who({ down: t });
  test(`when ${t} cannot be read nobody is named`, r.ok === false && r.coach === null);
}
test("the welcome after the questions names no coach", !/Coach (Dean|Ian)/.test(readFileSync("js/onboarding.js", "utf8")));
test("without a coach the coach-led app does not ask for the unseen AI brief", /async function loadDailyBrief[\s\S]{0,260}window\.ATHLEVO_COACH_LED === true \|\|/.test(readFileSync("js/dailyBrief.js", "utf8")));
test("no endpoint decides the athlete's coach on its own", !/resolveCoachingMode\(/.test(readFileSync("api/providers/index.js", "utf8")));

// No other read may ask for a profile column that does not exist. The engagement photo read has a second read behind it.
const files = [];
const walk = dir => { for (const f of readdirSync(dir)) { const p = join(dir, f); if (statSync(p).isDirectory()) walk(p); else if (/\.js$/.test(f)) files.push(p); } };
walk("api"); walk("lib");
const unknown = [];
for (const f of files) for (const m of readFileSync(f, "utf8").matchAll(/profiles(?:\?[^`"']*?|["'][^;\n]*?["'`])select=([a-z_,]+)/g)) {
  for (const c of m[1].split(",")) if (c && !COLUMNS.has(c)) unknown.push(`${f}:${c}`);
}
test(`every profile read asks only for columns that exist${unknown.length ? ` (${unknown.join("; ")})` : ""}`, unknown.every(u => u === "lib/server/engagement/endpoint.js:profile_photo_url"));

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
