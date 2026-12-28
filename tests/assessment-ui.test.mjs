// UI wiring test: the real endpoint handler is driven by the real coach and athlete scripts inside jsdom.
// A consultation is saved, a draft generated and edited, published, and the athlete then sees the card and the report.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { makeAssessmentHandler } from "../lib/server/assessmentEndpoint.js";
const require = createRequire(import.meta.url);
let JSDOM;
try { ({ JSDOM } = require("jsdom")); } catch (e) { ({ JSDOM } = require("/tmp/jsd/node_modules/jsdom")); }

let passed = 0;
async function check(name, fn) { await fn(); passed += 1; console.log("PASS " + name); }

const COACH = "11111111-1111-4111-8111-111111111111";
const OTHER_COACH = "22222222-2222-4222-8222-222222222222";
const ADMIN = "33333333-3333-4333-8333-333333333333";
const ATHLETE = "5a000000-0000-4000-8000-000000000005";
const ATHLETE2 = "5a000000-0000-4000-8000-000000000006";
const NOW = Date.parse("2026-12-12T10:00:00Z");

function makeDb() {
  const t = { athlete_assessments: [], athlete_consultations: [], activities: [], race_results: [], athlevo_score_history: [], profiles: [] };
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

const read = f => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const tick = (ms = 20) => new Promise(r => setTimeout(r, ms));
async function until(fn, label) { for (let i = 0; i < 100; i += 1) { if (fn()) return; await tick(15); } throw new Error("timed out: " + label); }

function browser({ call, token, confirmAnswer = true }) {
  const dom = new JSDOM(`<!doctype html><html><body><div id="homeAssessment" hidden></div><div id="host"></div></body></html>`, { url: "https://staging.test/", runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window;
  w.confirm = () => confirmAnswer;
  w.supabaseClient = { auth: { getSession: async () => ({ data: { session: { access_token: token } } }), getUser: async () => ({ data: { user: {} } }), onAuthStateChange() {} } };
  w.fetch = async (url, init = {}) => {
    const u = new URL(url, "https://staging.test");
    const query = Object.fromEntries(u.searchParams); const action = query.action; delete query.action;
    const res = await call(action, { token: (init.headers.Authorization || "").replace("Bearer ", ""), method: init.method || "GET", query, body: init.body ? JSON.parse(init.body) : {} });
    return { ok: res.code >= 200 && res.code < 300, status: res.code, json: async () => res.body };
  };
  for (const f of ["js/assessmentView.js", "js/coachAssessment.js", "js/athleteIntro.js", "js/athleteAssessment.js"]) w.eval(read(f));
  return w;
}
const click = (w, el) => el.dispatchEvent(new w.MouseEvent("click", { bubbles: true, cancelable: true }));
const text = el => (el ? el.textContent.replace(/\s+/g, " ").trim() : "");

const { call, db } = setup({ key: "k", ai: goodAi });

await check("the coach panel loads, saves a consultation and generates a draft", async () => {
  const w = browser({ call, token: "tok-coach" });
  const host = w.document.getElementById("host");
  w.AthlevoCoachAssessment.mount(host, ATHLETE);
  await until(() => host.querySelector("[data-act=save-consult]"), "panel");
  assert.match(text(host), /Synthetic Athlete/);
  assert.equal(host.querySelector("[data-act=generate]").disabled, true, "generate waits for the consultation");
  host.querySelector('[data-cf="goal_race"]').value = "Test Marathon";
  host.querySelector('[data-cf="sleep"]').value = "7 hours";
  click(w, host.querySelector("[data-act=save-consult]"));
  await until(() => host.querySelector("[data-act=generate]") && !host.querySelector("[data-act=generate]").disabled, "consultation saved");
  assert.equal(db.t.athlete_consultations.length, 1);
  click(w, host.querySelector("[data-act=generate]"));
  await until(() => host.querySelector("[data-act=save-draft]"), "draft");
  assert.match(text(host), /Edit draft/);
  assert.match(text(host), /Athlevo Score 61/);
  assert.equal(db.t.athlete_assessments.length, 1);
  host.__w = w;
});

await check("publishing is blocked until sections are reviewed, then goes live and is frozen", async () => {
  const w = browser({ call, token: "tok-coach" });
  const host = w.document.getElementById("host");
  w.AthlevoCoachAssessment.mount(host, ATHLETE);
  await until(() => host.querySelector("[data-act=publish]"), "draft panel");
  click(w, host.querySelector("[data-act=publish]"));
  await until(() => text(host.querySelector('[data-err="publish"]')).length > 0, "blockers");
  assert.match(text(host.querySelector('[data-err="publish"]')), /review|Review|phase|confirm/i);
  assert.equal(db.t.athlete_assessments[0].status, "draft");
  host.querySelectorAll("[data-rev]").forEach(c => { c.checked = true; });
  host.querySelector('[data-eng="phase"]').value = "build";
  host.querySelector('[data-eng="rpw_min"]').value = "5"; host.querySelector('[data-eng="rpw_max"]').value = "6";
  host.querySelector('[data-eng="km_min"]').value = "40"; host.querySelector('[data-eng="km_max"]').value = "50";
  host.querySelector("[data-eng-confirm]").checked = true;
  host.querySelector("[data-msg-text]").value = "Good base. Let's build it carefully.";
  click(w, host.querySelector("[data-act=publish]"));
  await until(() => db.t.athlete_assessments[0].status === "published", "published");
  const row = db.t.athlete_assessments[0];
  assert.equal(row.version_no, 1);
  assert.equal(row.is_baseline, true);
  await until(() => host.querySelector("[data-act=view]"), "versions list");
  assert.match(text(host), /Published v1/);
});

await check("the athlete is told on Home, walks through the introduction and can read the full report, without coach-only content", async () => {
  const w = browser({ call, token: "tok-athlete" });
  const card = w.document.getElementById("homeAssessment");
  w.AthlevoAthleteAssessment.init();
  await until(() => !card.hidden, "card");
  assert.match(text(card), /Your assessment is ready/);
  click(w, card.querySelector("[data-aa-open]"));
  const intro = w.document.getElementById("athleteIntro");
  assert.ok(intro);
  let told = text(intro);
  for (let i = 0; i < 12 && intro.querySelector('[data-ai="next"]'); i += 1) { click(w, intro.querySelector('[data-ai="next"]')); told += " " + text(intro); }
  assert.match(told, /Good base/); assert.match(told, /Test Marathon/); assert.match(told, /build phase/); assert.match(told, /Reach 50 km/);
  assert.ok(!/Unavailable|ev\.run|ev\.score/.test(told), "missing facts and evidence ids are left out");
  click(w, intro.querySelector('[data-ai="report"]'));
  const sheet = w.document.querySelector(".aa-sheet");
  assert.ok(sheet);
  const t = text(sheet);
  assert.match(t, /Athlevo Score/);
  assert.match(t, /61/);
  assert.match(t, /Good base/);
  assert.match(t, /Unavailable/);
  assert.ok(!/ev\.run|ev\.score|consultation record|generation/i.test(sheet.innerHTML), "no evidence ids or generation data reach the athlete");
  assert.ok(!/<script/i.test(sheet.innerHTML));
  assert.ok(!/VDOT/i.test(t), "no VDOT shown");
});

await check("another athlete sees no card", async () => {
  const w = browser({ call, token: "tok-athlete2" });
  const card = w.document.getElementById("homeAssessment");
  w.AthlevoAthleteAssessment.init();
  await tick(150);
  assert.equal(card.hidden, true);
});

await check("report text is escaped", async () => {
  const w = browser({ call, token: "tok-athlete" });
  const html = w.AthlevoAssessmentView.html({ sections: [{ key: "background", title: "<img src=x onerror=1>", items: [{ id: "a", kind: "text", label: "coach", text: "<script>alert(1)</script>" }] }], score: null, engine: null }, { athleteName: "<b>x</b>" });
  assert.ok(!/<script>|<img src=x|<b>x/.test(html));
});

console.log(`\n${passed} passed, 0 failed`);
