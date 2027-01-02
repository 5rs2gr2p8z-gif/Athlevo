import assert from "node:assert/strict";
import { makeAssessmentHandler, ASSESSMENT_ACTIONS } from "../lib/server/assessmentEndpoint.js";

let passed = 0;
async function check(name, fn) { await fn(); passed += 1; console.log("PASS " + name); }

const COACH = "11111111-1111-4111-8111-111111111111";
const OTHER_COACH = "22222222-2222-4222-8222-222222222222";
const ADMIN = "33333333-3333-4333-8333-333333333333";
const ATHLETE = "5a000000-0000-4000-8000-000000000005";
const ATHLETE2 = "5a000000-0000-4000-8000-000000000006";
const NOW = Date.parse("2026-12-12T10:00:00Z");

function makeDb() {
  const t = { athlete_assessments: [], athlete_consultations: [], activities: [], race_results: [], athlevo_score_history: [], profiles: [],
    coaching_enrollments: [], coach_athlete_assignments: [ATHLETE, ATHLETE2].map(a => ({ athlete_id: a, assigned_at: "2026-12-01T00:00:00Z" })) };
  let n = 0;
  const parse = path => {
    const [table, qs = ""] = path.split("?");
    const params = new URLSearchParams(qs);
    const filters = [];
    let order = null, limit = Infinity;
    for (const [k, v] of params) {
      if (k === "select") continue;
      if (k === "order") order = v.split(",").map(x => { const [c, d] = x.split("."); return { c, desc: d === "desc" }; });
      else if (k === "limit") limit = Number(v);
      else if (v.startsWith("eq.")) filters.push([k, v.slice(3)]);
    }
    return { table, filters, order, limit };
  };
  const match = (row, filters) => filters.every(([k, v]) => String(row[k]) === v);
  const read = path => {
    const q = parse(path);
    if (!t[q.table]) return { ok: false, status: 404, rows: [] };
    let rows = t[q.table].filter(r => match(r, q.filters)).map(r => JSON.parse(JSON.stringify(r)));
    if (q.order) rows.sort((a, b) => { for (const o of q.order) { const x = a[o.c], y = b[o.c]; if (x === y) continue; return (x > y ? 1 : -1) * (o.desc ? -1 : 1); } return 0; });
    return { ok: true, status: 200, rows: rows.slice(0, q.limit) };
  };
  const write = (path, method, body) => {
    const q = parse(path);
    const table = t[q.table];
    if (!table) return { ok: false, status: 404, rows: [] };
    if (method === "POST") {
      const row = { id: `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`, created_at: new Date(NOW).toISOString(), status: "draft", gen_count: 0, is_baseline: false, version_no: null, published_at: null, ...JSON.parse(JSON.stringify(body)) };
      if (q.table === "athlete_assessments" && row.status === "draft" && table.some(r => r.athlete_id === row.athlete_id && r.status === "draft")) return { ok: false, status: 409, rows: [], error: "duplicate draft" };
      table.push(row);
      return { ok: true, status: 201, rows: [JSON.parse(JSON.stringify(row))] };
    }
    if (method === "PATCH") {
      const rows = table.filter(r => match(r, q.filters));
      if (q.table === "athlete_assessments" && rows.some(r => r.status === "published")) return { ok: false, status: 400, rows: [], error: "Published assessments cannot be changed." };
      rows.forEach(r => Object.assign(r, JSON.parse(JSON.stringify(body))));
      return { ok: true, status: 200, rows: rows.map(r => JSON.parse(JSON.stringify(r))) };
    }
    return { ok: false, status: 405, rows: [] };
  };
  return { t, read: async p => read(p), write: async (p, m, b) => write(p, m, b) };
}

function seed(db) {
  db.t.profiles.push({ id: ATHLETE, full_name: "Synthetic Athlete", role: "athlete", primary_sport: "Running", experience_years: "4", age: 24, sex: "Male", height: "175", weight: "70", goal: "Marathon", race_date: "2026-09-13" });
  db.t.profiles.push({ id: ATHLETE2, full_name: "Other Athlete", role: "athlete" });
  db.t.profiles.push({ id: COACH, full_name: "Coach One", role: "coach" });
  db.t.profiles.push({ id: ADMIN, full_name: "Admin Dean", role: "admin" });
  for (let d = 1; d <= 90; d += 1) if (d % 7) db.t.activities.push({ user_id: ATHLETE, source: "intervals", external_activity_id: `a${d}`, sport_type: "Run", activity_type: "Run", name: "Run", distance_meters: (d % 6 ? 8 : 18) * 1000, moving_time_seconds: 3000, average_heartrate: 146, start_date: new Date(NOW - d * 86400000).toISOString() });
  db.t.race_results.push({ user_id: ATHLETE, race_type: "official", race_date: "2026-10-17", distance_meters: 5000, duration_seconds: 1250 });
  db.t.athlevo_score_history.push({ user_id: ATHLETE, score_date: "2026-12-12", overall_score: 61, component_scores: { aerobic: 60, threshold: 45, speed: 45, consistency: 100, level: 43 }, component_statuses: { aerobic: "valid", threshold: "valid", speed: "valid", durability: "Building", consistency: "valid", level: "valid" }, data_coverage: "Strong data", model_version: "athlevo-score-v1" });
  db.t.athlevo_score_history.push({ user_id: ATHLETE2, score_date: "2026-12-12", overall_score: 99, component_scores: {}, component_statuses: {}, data_coverage: "x", model_version: "athlevo-score-v1" });
}

function setup({ key = "", consent = true, ai = null } = {}) {
  const db = makeDb(); seed(db);
  const assignments = [
    { coach_id: COACH, athlete_id: ATHLETE, status: "active", permission_level: "read_write" },
    { coach_id: OTHER_COACH, athlete_id: ATHLETE, status: "active", permission_level: "read" }
  ];
  const users = { "tok-coach": COACH, "tok-other": OTHER_COACH, "tok-admin": ADMIN, "tok-athlete": ATHLETE, "tok-athlete2": ATHLETE2 };
  const profileOf = id => db.t.profiles.find(p => p.id === id) || ((id === OTHER_COACH) ? { id, role: "coach" } : null);
  const aiCalls = [];
  const handler = makeAssessmentHandler({
    sbRead: db.read, sbWrite: db.write,
    sendJson: (res, code, body) => { res.code = code; res.body = body; return res; },
    bearer: req => (req.headers.authorization || "").replace("Bearer ", "") || null,
    getUser: async tok => (users[tok] ? { id: users[tok] } : null),
    loadProfile: async id => profileOf(id),
    loadAssignments: async id => assignments.filter(a => a.coach_id === id),
    canAccess: (as, c, a) => as.some(x => x.coach_id === c && x.athlete_id === a && x.status === "active"),
    canManage: (as, c, a) => as.some(x => x.coach_id === c && x.athlete_id === a && x.permission_level === "read_write"),
    isAdminProfile: p => p && p.role === "admin",
    canUseCoachWorkspace: p => Boolean(p && (p.role === "coach" || p.role === "admin")),
    getAiKey: () => key,
    requireAiConsent: async () => ({ allowed: consent }),
    fetchImpl: async (url, init) => { aiCalls.push(JSON.parse(init.body)); if (ai instanceof Error) throw ai; return { ok: true, json: async () => ({ output_text: JSON.stringify(ai) }) }; },
    now: () => new Date(NOW)
  });
  const call = async (action, { token = "tok-coach", method = "GET", query = {}, body = {} } = {}) => {
    const res = { code: null, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
    await handler(action, { method, query, body, headers: { authorization: `Bearer ${token}` } }, res);
    return res;
  };
  return { db, call, aiCalls };
}

const goodAi = {
  sections: { endurance: [{ text: "Your longest run in the last 8 weeks was 18 km.", evidence: ["ev.run.longest_run_km_8w"] }], strategy: [{ text: "Hold weekly distance steady and add a second quality session.", evidence: ["ev.run.avg_weekly_km_4w"] }, { text: "You ran 99 km last week.", evidence: ["ev.run.avg_weekly_km_4w"] }] },
  phase: "build", workload: { runs_per_week: { min: 5, max: 6 }, weekly_km: { min: 40, max: 50 }, strength_sessions: { min: 1, max: 2 }, long_run_km: 20 },
  milestones: [{ text: "Reach 50 km per week on average.", metric: "weekly_km_avg", target: 50, target_date: "2027-02-01", evidence: ["ev.run.avg_weekly_km_4w"] }],
  coach_message_draft: "Steady work. Keep it going."
};

const saveConsult = (call, token = "tok-coach", athlete = ATHLETE) => call("coaching_assessment_consultation", { token, method: "POST", body: { athlete_id: athlete, answers: { goal_race: "Test Marathon", sleep: "7 hours" } } });
const gen = (call, extra = {}, token = "tok-coach") => call("coaching_assessment_generate", { token, method: "POST", body: { athlete_id: ATHLETE, ...extra } });

await check("the routes this feature adds are all listed for the gateway", () => {
  assert.deepEqual(ASSESSMENT_ACTIONS.sort(), ["athlete_assessment", "coaching_assessment", "coaching_assessment_consultation", "coaching_assessment_draft", "coaching_assessment_generate", "coaching_assessment_publish", "coaching_assessment_version"]);
});

await check("access: signed-out is 401, an unassigned coach 403, a read-only coach can view but not change, an admin can assess themselves only", async () => {
  const { call } = setup();
  assert.equal((await call("coaching_assessment", { token: "bad", query: { athlete_id: ATHLETE } })).code, 401);
  assert.equal((await call("coaching_assessment", { token: "tok-athlete", query: { athlete_id: ATHLETE } })).code, 403);
  const stranger = await call("coaching_assessment", { token: "tok-admin", query: { athlete_id: ATHLETE } });
  assert.equal(stranger.code, 403, "an admin is not automatically allowed on another athlete");
  assert.equal((await call("coaching_assessment", { token: "tok-other", query: { athlete_id: ATHLETE } })).code, 200);
  assert.equal((await saveConsult(call, "tok-other")).code, 403);
  assert.equal((await gen(call, {}, "tok-other")).code, 403);
  assert.equal((await call("coaching_assessment", { token: "tok-admin", query: { athlete_id: ADMIN } })).code, 200);
  assert.equal((await call("coaching_assessment", { token: "tok-coach", query: { athlete_id: ATHLETE2 } })).code, 403);
});

await check("overview lists the missing consultation fields and the stored score preview", async () => {
  const { call } = setup();
  const r = await call("coaching_assessment", { query: { athlete_id: ATHLETE } });
  assert.equal(r.body.consultation, null);
  assert.ok(r.body.missing.length >= 20);
  assert.equal(r.body.score_preview.overall, 61);
  assert.equal(r.body.score_preview.snapshot_date, "2026-12-12");
  assert.equal(r.body.generations_max, 3);
});

await check("generating needs a saved consultation first", async () => {
  const { call } = setup();
  const r = await gen(call);
  assert.equal(r.code, 409);
  assert.equal(r.body.code, "consultation_required");
});

await check("generate without an AI key makes a deterministic draft with a clear notice", async () => {
  const { call, aiCalls } = setup({ key: "" });
  await saveConsult(call);
  const r = await gen(call);
  assert.equal(r.code, 200);
  assert.equal(r.body.draft.generation.ai_used, false);
  assert.ok(r.body.draft.generation.notices.some(n => /not configured/.test(n)));
  assert.equal(r.body.draft.content.score.overall, 61);
  assert.equal(aiCalls.length, 0);
});

await check("generate with AI keeps checked statements, removes unsupported ones and sets engine fields", async () => {
  const { call, aiCalls } = setup({ key: "k", ai: goodAi });
  await saveConsult(call);
  const r = await gen(call);
  assert.equal(r.body.draft.generation.ai_used, true);
  assert.equal(r.body.draft.generation.rejected_count, 1);
  const strategy = r.body.draft.content.sections.find(s => s.key === "strategy").items;
  assert.ok(strategy.every(i => !/99 km/.test(i.text)));
  assert.equal(r.body.draft.engine.phase.value, "build");
  assert.equal(aiCalls.length, 1);
  const sent = JSON.stringify(aiCalls[0]);
  assert.ok(!sent.includes("Synthetic Athlete") && !sent.includes(ATHLETE), "no name or id is sent to the model");
  assert.equal(aiCalls[0].model, "gpt-5.5");
});

await check("without the athlete's AI consent no model is called", async () => {
  const { call, aiCalls } = setup({ key: "k", consent: false, ai: goodAi });
  await saveConsult(call);
  const r = await gen(call);
  assert.equal(aiCalls.length, 0);
  assert.ok(r.body.draft.generation.notices.some(n => /not turned on AI/.test(n)));
});

await check("an AI failure still returns a usable deterministic draft", async () => {
  const { call } = setup({ key: "k", ai: new Error("boom") });
  await saveConsult(call);
  const r = await gen(call);
  assert.equal(r.code, 200);
  assert.equal(r.body.draft.generation.ai_used, false);
  assert.ok(r.body.draft.generation.notices.some(n => /could not be created/.test(n)));
});

await check("regenerating asks first, replaces the draft in place, and the daily cap is 3", async () => {
  const { call, db } = setup();
  await saveConsult(call);
  assert.equal((await gen(call)).code, 200);
  const again = await gen(call);
  assert.equal(again.code, 409);
  assert.equal(again.body.needs_confirm, true);
  assert.equal((await gen(call, { confirm_replace: true })).code, 200);
  assert.equal((await gen(call, { confirm_replace: true })).code, 200);
  const fourth = await gen(call, { confirm_replace: true });
  assert.equal(fourth.code, 429);
  assert.equal(db.t.athlete_assessments.length, 1, "one draft row, replaced in place");
});

await check("edit, review and the publish gate: blockers, confirmation, then version 1 is the baseline", async () => {
  const { call } = setup({ key: "k", ai: goodAi });
  await saveConsult(call);
  const g = await gen(call);
  const blocked = await call("coaching_assessment_publish", { method: "POST", body: { athlete_id: ATHLETE, confirm_publish: true } });
  assert.equal(blocked.code, 409);
  assert.ok(blocked.body.blockers.length > 5);
  const ai = g.body.draft.content.sections.find(s => s.key === "endurance").items.find(i => i.label === "ai");
  const edited = await call("coaching_assessment_draft", { method: "PATCH", body: { athlete_id: ATHLETE, items: [{ section_key: "endurance", item_id: ai.id, text: "Aerobic base is sound." }], message: "Proud of the work.", reviewed: g.body.draft.content.sections.map(s => ({ section_key: s.key, reviewed: true })), engine: { confirmed: true } } });
  assert.equal(edited.code, 200, JSON.stringify(edited.body));
  const reviewedAgain = await call("coaching_assessment_draft", { method: "PATCH", body: { athlete_id: ATHLETE, reviewed: g.body.draft.content.sections.map(s => ({ section_key: s.key, reviewed: true })), engine: { confirmed: true } } });
  assert.equal(reviewedAgain.body.draft.engine.confirmed, true);
  const needs = await call("coaching_assessment_publish", { method: "POST", body: { athlete_id: ATHLETE } });
  assert.equal(needs.code, 409);
  assert.equal(needs.body.needs_confirm, true);
  const pub = await call("coaching_assessment_publish", { method: "POST", body: { athlete_id: ATHLETE, confirm_publish: true } });
  assert.equal(pub.code, 200, JSON.stringify(pub.body));
  assert.equal(pub.body.published.version_no, 1);
  assert.equal(pub.body.published.is_baseline, true);
});

await check("a published version cannot be edited, and a new generation starts a new draft that becomes version 2 with progress", async () => {
  const { call, db } = setup({ key: "k", ai: goodAi });
  await saveConsult(call);
  async function makePublished() {
    const g = await gen(call);
    await call("coaching_assessment_draft", { method: "PATCH", body: { athlete_id: ATHLETE, message: "Proud of the work.", reviewed: g.body.draft.content.sections.map(s => ({ section_key: s.key, reviewed: true })), engine: { confirmed: true } } });
    return call("coaching_assessment_publish", { method: "POST", body: { athlete_id: ATHLETE, confirm_publish: true } });
  }
  const v1 = await makePublished();
  assert.equal(v1.body.published.version_no, 1);
  const nothing = await call("coaching_assessment_draft", { method: "PATCH", body: { athlete_id: ATHLETE, message: "changed" } });
  assert.equal(nothing.code, 404, "no draft left to edit; the published row is untouched");
  const direct = await db.write(`athlete_assessments?id=eq.${v1.body.published.id}`, "PATCH", { content: {} });
  assert.equal(direct.ok, false);
  db.t.athlevo_score_history.unshift({ user_id: ATHLETE, score_date: "2026-12-13", overall_score: 66, component_scores: { aerobic: 66 }, component_statuses: { aerobic: "valid" }, data_coverage: "Strong data", model_version: "athlevo-score-v1" });
  db.t.athlete_assessments.forEach(r => { r.gen_day = "2026-12-01"; });
  const v2 = await makePublished();
  assert.equal(v2.body.published.version_no, 2);
  assert.equal(v2.body.published.is_baseline, false);
  assert.equal(v2.body.published.progress.baseline_version, 1);
  assert.equal(v2.body.published.progress.score.from, 61);
  assert.equal(v2.body.published.progress.score.to, 66);
  assert.equal(db.t.athlete_assessments.filter(r => r.is_baseline).length, 1);
});

await check("the athlete sees only their own published reports, sanitized; drafts and other athletes are invisible", async () => {
  const { call, db } = setup({ key: "k", ai: goodAi });
  await saveConsult(call);
  const g = await gen(call);
  const before = await call("athlete_assessment", { token: "tok-athlete" });
  assert.equal(before.body.assessment, null, "a draft is never visible to the athlete");
  await call("coaching_assessment_draft", { method: "PATCH", body: { athlete_id: ATHLETE, message: "Proud of the work.", reviewed: g.body.draft.content.sections.map(s => ({ section_key: s.key, reviewed: true })), engine: { confirmed: true } } });
  await call("coaching_assessment_publish", { method: "POST", body: { athlete_id: ATHLETE, confirm_publish: true } });
  const mine = await call("athlete_assessment", { token: "tok-athlete" });
  assert.equal(mine.body.assessment.version_no, 1);
  assert.equal(mine.body.assessment.score.overall, 61);
  assert.equal(mine.body.assessment.coach_name, "Coach One");
  const json = JSON.stringify(mine.body);
  assert.ok(!/ev\.run|ev\.consult|"generation"|"evidence"|"answers"|free_notes|consultation/i.test(json), "no consultation record, evidence ids or generation record");
  assert.ok(/Test Marathon/.test(json), "what the coach kept in the report is visible to the athlete");
  const other = await call("athlete_assessment", { token: "tok-athlete2" });
  assert.equal(other.body.assessment, null);
  const fetchOtherId = await call("athlete_assessment", { token: "tok-athlete2", query: { id: db.t.athlete_assessments[0].id } });
  assert.equal(fetchOtherId.body.assessment, null);
});

await check("if the database update is not applied, the coach sees a clear setup message instead of an error", async () => {
  const { call, db } = setup();
  delete db.t.athlete_assessments;
  const r = await call("coaching_assessment", { query: { athlete_id: ATHLETE } });
  assert.equal(r.code, 200);
  assert.equal(r.body.setup_needed, true);
  assert.equal((await gen(call)).code, 503);
});

await check("a client cannot choose another athlete's data by passing a different id", async () => {
  const { call } = setup();
  const r = await call("coaching_assessment_consultation", { method: "POST", body: { athlete_id: ATHLETE2, answers: { sleep: "x" } } });
  assert.equal(r.code, 403);
  const bad = await call("coaching_assessment", { query: { athlete_id: "not-a-uuid" } });
  assert.equal(bad.code, 400);
});

console.log(`\n${passed} assessment API checks passed`);
