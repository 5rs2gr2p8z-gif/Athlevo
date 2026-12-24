// Coach Studio — end-to-end API scenarios against a real Postgres + PostgREST.
//
// Not part of the plain `node tests/*.test.mjs` run because it needs a database. To run:
//   1. A local Postgres with the Supabase-style stub, the existing coach migrations, the Coach Studio
//      migration, db/coach-studio/staging-seed-coach-studio.sql, and PostgREST in front of it; or
//   2. Athlevo Staging (then set the URL/key to staging and use real access tokens).
//   CS_REST_URL=http://127.0.0.1:3901 CS_JWT_SECRET=... node tests/coach-studio-api.integration.mjs
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { makeCoachStudioHandler } from "../lib/server/coachStudio/endpoint.js";

const REST = process.env.CS_REST_URL;
const SECRET = process.env.CS_JWT_SECRET;
if (!REST || !SECRET) { console.log("skipped: set CS_REST_URL and CS_JWT_SECRET"); process.exit(0); }

const ID = {
  dean: "5a000000-0000-4000-8000-000000000001", paolo: "5a000000-0000-4000-8000-000000000002",
  gia: "5a000000-0000-4000-8000-000000000003", pia: "5a000000-0000-4000-8000-000000000004",
  nico: "5a000000-0000-4000-8000-000000000005", second: "5a000000-0000-4000-8000-000000000006",
  free: "5a000000-0000-4000-8000-000000000099", lonely: "5a000000-0000-4000-8000-000000000007"
};

function jwt(payload) {
  const b = o => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = b({ alg: "HS256", typ: "JWT" }), body = b({ exp: Math.floor(Date.now() / 1000) + 3600, ...payload });
  const sig = crypto.createHmac("sha256", SECRET).update(head + "." + body).digest("base64url");
  return `${head}.${body}.${sig}`;
}
const SERVICE = jwt({ role: "service_role" });

async function sbRead(path) {
  const r = await fetch(`${REST}/${path}`, { headers: { Authorization: `Bearer ${SERVICE}` } });
  if (!r.ok) return { ok: false, status: r.status, rows: [] };
  const data = await r.json();
  return { ok: true, status: r.status, rows: Array.isArray(data) ? data : [] };
}
async function sbWrite(path, method, body, prefer) {
  const r = await fetch(`${REST}/${path}`, { method, headers: { Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json", Prefer: prefer || "return=representation" }, body: body == null ? undefined : JSON.stringify(body) });
  if (!r.ok) { const d = await r.json().catch(() => null); return { ok: false, status: r.status, rows: [], error: d && d.message }; }
  const d = await r.json().catch(() => []);
  return { ok: true, status: r.status, rows: Array.isArray(d) ? d : [] };
}
// Stand-in for Supabase Auth: a token is "tok:<user id>".
async function getUser(token) { return token.startsWith("tok:") ? { id: token.slice(4), email: null } : null; }

// Storage stand-in: signs any path it is given, so the tests can see WHICH paths the server signs.
const storage = {
  signDownloads: async paths => Object.fromEntries(paths.map(p => [p, "https://signed.test/" + p])),
  signUpload: async p => "https://upload.test/" + p,
  remove: async () => ({ ok: true })
};
const handler = makeCoachStudioHandler({ sbRead, sbWrite, getUser, storage, env: { ADMIN_USER_IDS: ID.dean, BUSINESS_OWNER_USER_IDS: ID.dean, ATHLEVO_ENV: "staging" } });
async function call(user, method, op, data) {
  let status = 0, payload = null;
  const res = { setHeader() {}, status(c) { status = c; return this; }, json(p) { payload = p; return this; } };
  const req = method === "GET"
    ? { method, headers: user ? { authorization: "Bearer tok:" + user } : {}, query: { action: "coach_studio", op, ...(data || {}) } }
    : { method, headers: user ? { authorization: "Bearer tok:" + user } : {}, query: { action: "coach_studio" }, body: { op, ...(data || {}) } };
  await handler(req, res);
  return { status, body: payload };
}

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log("  ✓ " + name); }
  catch (err) { failed++; console.log("  ✗ " + name + "\n      " + (err.stack || err.message).split("\n").slice(0, 3).join("\n      ")); }
}

console.log("Coach Studio API (real Postgres + PostgREST)");

await test("no token → 401; athlete token → 403 on every operation", async () => {
  assert.equal((await call(null, "GET", "bootstrap")).status, 401);
  for (const op of ["bootstrap", "overview", "athletes", "actions", "reports", "renewals", "analytics"]) {
    const r = await call(ID.paolo, "GET", op);
    assert.equal(r.status, 403, op);
    assert.equal(r.body.athletes, undefined);
  }
  assert.equal((await call(ID.paolo, "POST", "note_add", { athlete_id: ID.paolo, body: "x" })).status, 403);
});

await test("athlete cannot read Coach Studio tables directly with their own token (database level)", async () => {
  const tok = jwt({ role: "authenticated", sub: ID.paolo });
  for (const t of ["coaching_enrollments", "coach_studio_actions", "coach_studio_checkins", "coach_studio_audit_log", "coach_studio_settings"]) {
    const r = await fetch(`${REST}/${t}?select=*`, { headers: { Authorization: `Bearer ${tok}` } });
    assert.ok(r.status === 401 || r.status === 403, `${t} returned ${r.status}`);
  }
  const w = await fetch(`${REST}/coach_studio_actions`, { method: "POST", headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" }, body: JSON.stringify({ athlete_id: ID.paolo, dedupe_key: "x", rule_key: "x", priority: "low", attention_level: "info", reason: "x" }) });
  assert.ok(w.status === 401 || w.status === 403);
});

let overview;
await test("administrator sees every coached athlete and only coached athletes", async () => {
  const r = await call(ID.dean, "GET", "athletes");
  assert.equal(r.status, 200);
  const ids = r.body.athletes.map(a => a.id).sort();
  assert.deepEqual(ids, [ID.paolo, ID.gia, ID.pia, ID.nico].sort());
  assert.ok(!ids.includes(ID.free), "a non-coached app user is not listed");
  overview = await call(ID.dean, "GET", "overview");
  assert.equal(overview.status, 200);
  assert.equal(overview.body.schema_ready, true);
});

await test("coach sees assigned athletes only; unassigned athlete → 403 with no data", async () => {
  const r = await call(ID.second, "GET", "athletes");
  assert.deepEqual(r.body.athletes.map(a => a.id), [ID.nico]);
  const denied = await call(ID.second, "GET", "athlete", { athlete_id: ID.paolo });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.athlete, undefined);
  const q = await call(ID.second, "GET", "actions");
  assert.ok(q.body.actions.every(a => a.athlete_id === ID.nico));
});

await test("concerning training report: pain surfaces as red + urgent action for a human", async () => {
  const r = await call(ID.dean, "GET", "athlete", { athlete_id: ID.paolo });
  assert.equal(r.status, 200);
  assert.equal(r.body.athlete.attention.level, "red");
  const pain = r.body.athlete.actions.filter(a => a.rule_key === "pain_reported");
  assert.ok(pain.length >= 1);
  assert.equal(pain.find(a => a.priority === "urgent").attention_level, "red");
});

await test("missing expected reports and unanswered message are detected", async () => {
  const r = await call(ID.dean, "GET", "athlete", { athlete_id: ID.gia });
  const rules = r.body.athlete.actions.map(a => a.rule_key);
  assert.ok(rules.includes("missing_reports"), rules.join(","));
  assert.ok(rules.includes("unanswered_message"));
  assert.equal(r.body.athlete.attention.level, "amber");
});

await test("renewal pipeline: monthly in the 7-day column, quarterly in the 3-day column", async () => {
  const r = await call(ID.dean, "GET", "renewals");
  assert.equal(r.status, 200);
  assert.ok(r.body.groups["7"].some(x => x.athlete_id === ID.paolo));
  const gia = r.body.groups["3"].find(x => x.athlete_id === ID.gia);
  assert.ok(gia);
  assert.equal(gia.enrollment.billing_period, "quarterly");
  assert.equal(gia.enrollment.price_cents, 500000, "admin sees price");
});

await test("quarterly MRR is normalised; coaches never receive financial figures", async () => {
  const m = overview.body.metrics;
  assert.equal(m.mrr.value_cents, 99900 + 166667 + 799800 + 199800);
  assert.equal(m.legacy_arrangements.count, 1, "Pia's VIP arrangement is counted as legacy");
  assert.equal(m.legacy_arrangements.list_price_mrr_cents, 99900 + 166667 + 499800 + 199800, "list-price comparison uses today's catalog");
  const c = await call(ID.second, "GET", "overview");
  assert.equal(c.body.metrics.mrr, undefined);
  assert.equal(c.body.metrics.cash_collected, undefined);
  const prof = await call(ID.second, "GET", "athlete", { athlete_id: ID.nico });
  assert.equal(prof.body.athlete.enrollment.price_cents, undefined);
  assert.equal(prof.body.athlete.payments, undefined);
});

await test("healthy athlete with reviewed reports and a recent check-in is green", async () => {
  const r = await call(ID.dean, "GET", "athlete", { athlete_id: ID.pia });
  assert.equal(r.body.athlete.attention.level, "green", JSON.stringify(r.body.athlete.attention.reasons));
});

await test("duplicate alert prevention: concurrent loads create each action once", async () => {
  const before = (await sbRead("coach_studio_actions?select=dedupe_key")).rows.length;
  await Promise.all([call(ID.dean, "GET", "overview"), call(ID.dean, "GET", "actions"), call(ID.dean, "GET", "overview"), call(ID.second, "GET", "actions")]);
  const rows = (await sbRead("coach_studio_actions?select=dedupe_key")).rows;
  assert.equal(rows.length, before);
  assert.equal(new Set(rows.map(r => r.dedupe_key)).size, rows.length);
  const created = (await sbRead("coach_studio_action_events?event_type=eq.created&select=action_id")).rows;
  assert.equal(new Set(created.map(r => r.action_id)).size, created.length, "one 'created' event per action");
});

await test("new athlete onboarding: coach confirms the welcome; coach of another athlete cannot", async () => {
  const r = await call(ID.second, "GET", "onboarding");
  const nico = r.body.athletes.find(a => a.athlete_id === ID.nico);
  assert.ok(nico && nico.onboarding.in_window);
  const welcome = nico.onboarding.milestones.find(m => m.key === "welcome_completed");
  assert.equal(welcome.done, false);
  assert.equal((await call(ID.second, "POST", "onboarding_mark", { athlete_id: ID.nico, milestone_key: "welcome_completed" })).status, 200);
  const again = (await call(ID.second, "GET", "onboarding")).body.athletes.find(a => a.athlete_id === ID.nico);
  assert.equal(again.onboarding.milestones.find(m => m.key === "welcome_completed").done, true);
  assert.equal((await call(ID.second, "POST", "onboarding_mark", { athlete_id: ID.paolo, milestone_key: "welcome_completed" })).status, 403);
});

await test("coach completes a check-in (and schedules a follow-up); not for someone else's athlete", async () => {
  const ok = await call(ID.second, "POST", "checkin_save", { athlete_id: ID.nico, reason: "new_athlete", status: "completed", channel: "call", summary: "Welcome call, explained the plan.", follow_up_on: new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10) });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const list = await call(ID.second, "GET", "checkins");
  assert.ok(list.body.recent.some(c => c.athlete_id === ID.nico));
  assert.ok(list.body.scheduled.some(c => c.athlete_id === ID.nico && c.kind === "follow_up"));
  assert.equal((await call(ID.second, "POST", "checkin_save", { athlete_id: ID.gia, reason: "routine", status: "completed", summary: "x" })).status, 403);
  assert.equal((await call(ID.second, "POST", "checkin_save", { athlete_id: ID.nico, reason: "routine", status: "completed" })).status, 400, "summary required");
});

await test("coach resolves a priority action; history and audit are kept", async () => {
  const q = await call(ID.dean, "GET", "actions");
  const act = q.body.actions.find(a => a.athlete_id === ID.paolo && a.rule_key === "pain_reported");
  const r = await call(ID.dean, "POST", "action_update", { action_id: act.id, status: "resolved", resolution: "handled", note: "Called Paolo; easy week, physio if not better." });
  assert.equal(r.status, 200);
  assert.equal(r.body.action.status, "resolved");
  const ev = (await sbRead(`coach_studio_action_events?action_id=eq.${act.id}&select=event_type,note`)).rows.map(e => e.event_type);
  assert.deepEqual(ev.sort(), ["created", "resolved"]);
  const audit = (await sbRead(`coach_studio_audit_log?entity_id=eq.${act.id}&select=action`)).rows;
  assert.equal(audit[0].action, "action_resolved");
  // A resolved pain alert does not come back for the same report on the next load.
  const again = await call(ID.dean, "GET", "actions");
  assert.ok(!again.body.actions.some(a => a.id === act.id));
});

await test("a coach cannot act on another coach's athlete's action, or assign it to another coach", async () => {
  const q = await call(ID.dean, "GET", "actions");
  const giaAct = q.body.actions.find(a => a.athlete_id === ID.gia);
  assert.equal((await call(ID.second, "POST", "action_update", { action_id: giaAct.id, status: "resolved" })).status, 403);
  const mine = (await call(ID.second, "GET", "actions")).body.actions[0];
  assert.ok(mine, "second coach has an action for Nico");
  assert.equal((await call(ID.second, "POST", "action_update", { action_id: mine.id, assigned_to: ID.lonely })).status, 403, "coach → another coach");
  assert.equal((await call(ID.second, "POST", "action_update", { action_id: mine.id, assigned_to: ID.free })).status, 400, "not staff");
  assert.equal((await call(ID.second, "POST", "action_update", { action_id: mine.id, assigned_to: ID.dean })).status, 200, "escalate to admin");
});

await test("an action whose condition disappears closes itself (message answered)", async () => {
  const before = (await call(ID.dean, "GET", "actions")).body.actions.find(a => a.athlete_id === ID.gia && a.rule_key === "unanswered_message");
  assert.ok(before);
  await sbWrite("coach_messages", "POST", { coach_id: ID.dean, athlete_id: ID.gia, sender_user_id: ID.dean, sender_role: "coach", body: "[cs-seed] Let's adjust, call tomorrow?" });
  await call(ID.dean, "GET", "overview");
  const row = (await sbRead(`coach_studio_actions?id=eq.${before.id}&select=status,resolution`)).rows[0];
  assert.deepEqual(row, { status: "resolved", resolution: "condition_cleared" });
});

await test("coach records a non-renewal reason but cannot change price; admin can record an enrollment", async () => {
  const nico = (await call(ID.second, "GET", "athlete", { athlete_id: ID.nico })).body.athlete;
  assert.equal((await call(ID.second, "POST", "enrollment_save", { athlete_id: ID.nico, enrollment_id: nico.enrollment.id, price_cents: 1 })).status, 403);
  const r = await call(ID.second, "POST", "enrollment_save", { athlete_id: ID.nico, enrollment_id: nico.enrollment.id, renewal_status: "not_renewing", non_renewal_reason: "schedule" });
  assert.equal(r.status, 200);
  assert.equal(r.body.enrollment.non_renewal_reason, "schedule");
  const adm = await call(ID.dean, "POST", "enrollment_save", { athlete_id: ID.free, tier: "plan", billing_period: "quarterly", period_start: "2026-12-10", period_end: "2027-03-10" });
  assert.equal(adm.status, 200, JSON.stringify(adm.body));
  assert.equal(adm.body.enrollment.price_cents, 250000, "published quarterly price used when none given");
  assert.equal((await sbRead(`coach_studio_audit_log?action=eq.enrollment_created&athlete_id=eq.${ID.free}&select=id`)).rows.length, 1);
});

await test("missing or incomplete historical data: no training data is never read as poor performance", async () => {
  const r = await call(ID.dean, "GET", "athlete", { athlete_id: ID.free });
  assert.equal(r.status, 200);
  const a = r.body.athlete;
  assert.equal(a.coach_name, null);
  assert.equal(a.facts.adherence.planned, 0);
  const keys = a.attention.reasons.map(x => x.key);
  assert.ok(!keys.some(k => ["missing_reports", "skipped_sessions", "declining_participation", "fatigue"].includes(k)), keys.join(","));
  assert.ok(keys.includes("onboarding_incomplete"), "a newly enrolled athlete with nothing set up needs onboarding, which is correct");
});

await test("empty dashboard: a coach with no athletes gets zeros and empty lists, not errors", async () => {
  for (const op of ["overview", "athletes", "actions", "reports", "checkins", "renewals", "onboarding", "analytics"]) {
    const r = await call(ID.lonely, "GET", op);
    assert.equal(r.status, 200, op + " " + JSON.stringify(r.body));
  }
  const o = (await call(ID.lonely, "GET", "overview")).body;
  assert.equal(o.metrics.active_athletes.value, 0);
  assert.deepEqual(o.queue, []);
  assert.equal(o.metrics.renewal_rate.value, null);
});

await test("training report review: marking reviewed removes it from the unreviewed inbox", async () => {
  const r = await call(ID.dean, "GET", "reports");
  const item = r.body.reports.find(x => x.athlete_id === ID.paolo);
  assert.ok(item, "Paolo has unreviewed reports");
  assert.equal(r.body.reports[0].pain_present || r.body.reports[0].concern, true, "concerns listed first");
  const before = r.body.counts.unreviewed;
  assert.equal((await call(ID.dean, "POST", "report_review", { athlete_id: ID.paolo, training_session_id: item.training_session_id })).status, 200);
  assert.equal((await call(ID.dean, "GET", "reports")).body.counts.unreviewed, before - 1);
  assert.equal((await call(ID.second, "POST", "report_review", { athlete_id: ID.paolo, training_session_id: item.training_session_id })).status, 403);
});

await test("settings: admin only, validated, audited", async () => {
  assert.equal((await call(ID.second, "POST", "settings_save", { settings: { pain_urgent_severity: 5 } })).status, 403);
  assert.equal((await call(ID.dean, "POST", "settings_save", { settings: { pain_urgent_severity: 50 } })).status, 400);
  const ok = await call(ID.dean, "POST", "settings_save", { settings: { pain_urgent_severity: 5 } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.settings.pain_urgent_severity, 5);
  assert.equal((await call(ID.dean, "GET", "audit")).body.entries.some(e => e.action === "settings_changed"), true);
  assert.equal((await call(ID.second, "GET", "audit")).status, 403);
});

await test("analytics: retention from cohorts, coach performance scoped by role", async () => {
  const a = await call(ID.dean, "GET", "analytics");
  assert.equal(a.status, 200);
  assert.equal(a.body.financial, true);
  assert.ok(a.body.coach_performance.length >= 2);
  const c = await call(ID.second, "GET", "analytics");
  assert.equal(c.body.financial, false);
  assert.deepEqual(c.body.coach_performance.map(x => x.coach_id), [ID.second]);
  assert.equal(c.body.metrics.lifetime_value.value, null);
});

await test("tier and price are separate: a legacy VIP arrangement shows as Performance, at its own price, with its benefits", async () => {
  const a = await call(ID.dean, "GET", "athlete", { athlete_id: ID.pia });
  const e = a.body.athlete.enrollment;
  assert.equal(e.tier, "performance");
  assert.equal(e.price_cents, 799800, "admin sees the agreed price");
  assert.equal(e.list_price_cents, 499800, "and today's list price, separately");
  assert.equal(e.is_legacy_pricing, true);
  assert.equal(e.legacy_label, "VIP Coaching (discontinued)");
  assert.match(e.entitlements_note, /priority responses/);
  const boot = await call(ID.dean, "GET", "bootstrap");
  assert.deepEqual(boot.body.options.tiers.map(t => [t.key, t.monthly_cents, t.quarterly_cents]),
    [["plan", 99900, 250000], ["guided", 199800, 500000], ["performance", 499800, 1200000]], "tiers and prices come from js/offerCatalog.js");
  assert.ok(boot.body.options.legacy_arrangements.some(l => l.key === "guided_2997"));
});

await test("a tier called 'legacy' is refused: legacy is an arrangement, not a tier", async () => {
  const r = await call(ID.dean, "POST", "enrollment_save", { athlete_id: ID.lonely, tier: "legacy", billing_period: "monthly", period_start: "2026-12-01", period_end: "2026-12-31" });
  assert.equal(r.status, 400);
});

await test("recording a legacy Guided ₱2,997 arrangement keeps its price; a plain one takes the list price", async () => {
  const leg = await call(ID.dean, "POST", "enrollment_save", { athlete_id: ID.free, tier: "guided", billing_period: "monthly", legacy_arrangement: "guided_2997", period_start: "2026-12-01", period_end: "2026-12-31" });
  assert.equal(leg.status, 200, JSON.stringify(leg.body));
  assert.equal(leg.body.enrollment.price_cents, 299700);
  assert.equal(leg.body.enrollment.is_legacy_pricing, true);
  assert.equal(leg.body.enrollment.list_price_cents, 199800);
  const coachView = await call(ID.second, "POST", "enrollment_save", { athlete_id: ID.nico, enrollment_id: "x", legacy_arrangement: "vip_7998" });
  assert.equal(coachView.status === 403 || coachView.status === 400, true, "coaches cannot set arrangements");
});

// ── Athlete management ──────────────────────────────────────────────────────
await test("profile_save: the assigned coach updates goals, race and schedule; others are refused", async () => {
  const ok = await call(ID.dean, "POST", "profile_save", { athlete_id: ID.paolo, profile: { goal: "Sub-2 half", target_race: "Manila Half", race_date: "2027-03-14", target_time: "1:59:00", training_days: 5, weekly_distance: 42.5, work_schedule: "Office 9-6, free weekends", preferred_training_time: "Early morning" } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const row = (await sbRead(`profiles?id=eq.${ID.paolo}&select=goal,target_race,race_date,target_time,training_days,available_days,weekly_distance,work_schedule,preferred_training_time`)).rows[0];
  assert.equal(row.goal, "Sub-2 half"); assert.equal(row.race_date, "2027-03-14"); assert.equal(row.training_days, 5); assert.equal(row.available_days, 5);
  assert.equal(Number(row.weekly_distance), 42.5); assert.equal(row.preferred_training_time, "Early morning");
  const view = await call(ID.dean, "GET", "athlete", { athlete_id: ID.paolo });
  assert.equal(view.body.athlete.profile.target_time, "1:59:00");
  assert.equal((await call(ID.second, "POST", "profile_save", { athlete_id: ID.paolo, profile: { goal: "x" } })).status, 403, "unassigned coach");
  assert.equal((await call(ID.paolo, "POST", "profile_save", { athlete_id: ID.paolo, profile: { goal: "x" } })).status, 403, "athlete");
  assert.equal((await call(ID.dean, "POST", "profile_save", { athlete_id: ID.paolo, profile: { training_days: 9 } })).status, 400);
  assert.equal((await call(ID.dean, "POST", "profile_save", { athlete_id: ID.paolo, profile: { race_date: "2027-02-30" } })).status, 400);
  assert.equal((await call(ID.dean, "POST", "profile_save", { athlete_id: ID.second, profile: { goal: "x" } })).status, 404, "a coach's own profile is not an athlete profile");
  const unknown = await call(ID.dean, "POST", "profile_save", { athlete_id: ID.paolo, profile: { role: "admin", full_name: "Hacked" } });
  assert.equal(unknown.status, 400, "only the listed fields can be written");
  assert.equal((await sbRead(`profiles?id=eq.${ID.paolo}&select=role`)).rows[0].role, "athlete");
});

await test("assignment_save: only an admin assigns; reassigning ends the old row and keeps exactly one active coach", async () => {
  assert.equal((await call(ID.second, "POST", "assignment_save", { athlete_id: ID.free, coach_id: ID.second })).status, 403, "coach cannot assign");
  assert.equal((await call(ID.dean, "POST", "assignment_save", { athlete_id: ID.free, coach_id: ID.paolo })).status, 400, "an athlete is not a coach");
  const a1 = await call(ID.dean, "POST", "assignment_save", { athlete_id: ID.free, coach_id: ID.second });
  assert.equal(a1.status, 200, JSON.stringify(a1.body));
  assert.equal((await call(ID.second, "GET", "athlete", { athlete_id: ID.free })).status, 200, "new coach can open the athlete");
  const a2 = await call(ID.dean, "POST", "assignment_save", { athlete_id: ID.free, coach_id: ID.lonely, permission_level: "read" });
  assert.equal(a2.status, 200); assert.equal(a2.body.ended, 1);
  const rows = (await sbRead(`coach_athlete_assignments?athlete_id=eq.${ID.free}&select=coach_id,status,permission_level,ended_at`)).rows;
  assert.equal(rows.filter(r => r.status === "active").length, 1);
  assert.equal(rows.find(r => r.status === "active").coach_id, ID.lonely);
  assert.ok(rows.some(r => r.coach_id === ID.second && r.status === "ended" && r.ended_at), "old assignment kept as ended");
  assert.equal((await call(ID.second, "GET", "athlete", { athlete_id: ID.free })).status, 403, "previous coach loses access at once");
  assert.equal((await call(ID.lonely, "POST", "note_add", { athlete_id: ID.free, body: "x" })).status, 403, "view-only coach cannot write");
  const off = await call(ID.dean, "POST", "assignment_save", { athlete_id: ID.free, coach_id: null });
  assert.equal(off.status, 200);
  assert.equal((await sbRead(`coach_athlete_assignments?athlete_id=eq.${ID.free}&status=eq.active&select=id`)).rows.length, 0);
  const log = (await sbRead(`coach_studio_audit_log?athlete_id=eq.${ID.free}&action=in.(coach_assigned,coach_reassigned,coach_unassigned)&select=action`)).rows.map(r => r.action);
  assert.deepEqual(log.sort(), ["coach_assigned", "coach_reassigned", "coach_unassigned"]);
});

await test("athlete_search: admin only, finds accounts without a coach, survives odd characters", async () => {
  assert.equal((await call(ID.second, "GET", "athlete_search", { q: "free" })).status, 403);
  const r = await call(ID.dean, "GET", "athlete_search", { q: "Free App" });
  assert.equal(r.status, 200);
  assert.ok(r.body.results.some(x => x.id === ID.free && x.coach_name === null));
  assert.ok(!r.body.results.some(x => x.id === ID.second), "coaches are not listed as athletes");
  assert.equal((await call(ID.dean, "GET", "athlete_search", { q: "a,b)(*\\\"" })).status, 200);
});

await test("commitment_add: a coach's promise stays open in the queue until resolved", async () => {
  const c = await call(ID.dean, "POST", "commitment_add", { athlete_id: ID.paolo, text: "Send race-week plan", due_on: "2027-03-07" });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  await call(ID.dean, "GET", "overview");
  const view = await call(ID.dean, "GET", "athlete", { athlete_id: ID.paolo });
  const act = view.body.athlete.actions.find(x => x.id === c.body.action.id);
  assert.ok(act && act.status === "open" && act.rule_key === "commitment", "still open after a refresh");
  assert.equal((await call(ID.second, "POST", "commitment_add", { athlete_id: ID.paolo, text: "x" })).status, 403);
  assert.equal((await call(ID.dean, "POST", "commitment_add", { athlete_id: ID.paolo, text: "  " })).status, 400);
});

console.log("\nMessaging");

await test("inbox: a coach sees only their own athletes; an admin also sees other coaches' threads read-only", async () => {
  const dean = await call(ID.dean, "GET", "inbox");
  assert.equal(dean.status, 200, JSON.stringify(dean.body));
  const gia = dean.body.threads.find(t => t.athlete_id === ID.gia && t.coach_id === ID.dean);
  assert.ok(gia && gia.is_mine && gia.can_send && gia.unread >= 1 && gia.last, JSON.stringify(gia));
  assert.ok(dean.body.threads.some(t => t.athlete_id === ID.paolo && t.last === null), "assigned athlete without messages is listed");
  const second = await call(ID.second, "GET", "inbox");
  assert.equal(second.status, 200);
  assert.ok(second.body.threads.every(t => t.coach_id === ID.second && t.athlete_id === ID.nico), JSON.stringify(second.body.threads));
  const lonely = await call(ID.lonely, "GET", "inbox");
  assert.deepEqual(lonely.body.threads, []);
  assert.equal((await call(ID.paolo, "GET", "inbox")).status, 403, "athletes cannot use the Studio inbox");
  assert.equal((await call(null, "GET", "inbox")).status, 401);
});

await test("thread privacy: other coaches and athletes cannot open a conversation", async () => {
  assert.equal((await call(ID.second, "GET", "thread", { athlete_id: ID.gia })).status, 403);
  assert.equal((await call(ID.second, "GET", "thread", { athlete_id: ID.gia, coach_id: ID.dean })).status, 403);
  assert.equal((await call(ID.lonely, "GET", "thread", { athlete_id: ID.paolo })).status, 403);
  assert.equal((await call(ID.gia, "GET", "thread", { athlete_id: ID.gia })).status, 403);
  assert.equal((await call(ID.second, "POST", "message_send", { athlete_id: ID.paolo, body: "hi" })).status, 403);
  assert.equal((await call(ID.lonely, "POST", "message_upload", { athlete_id: ID.paolo, type: "image/jpeg" })).status, 403);
  const s = await call(ID.second, "GET", "message_search", { q: "cs-seed" });
  assert.equal(s.status, 200);
  assert.ok(s.body.results.every(m => m.coach_id === ID.second), "search never returns another coach's messages");
});

await test("read state: opening a thread marks the athlete's messages read; an admin peeking at another coach's thread does not", async () => {
  const before = await call(ID.dean, "GET", "unread");
  assert.ok(before.body.read_state === true && before.body.unread >= 1, JSON.stringify(before.body));
  const t = await call(ID.dean, "GET", "thread", { athlete_id: ID.gia });
  assert.equal(t.status, 200);
  assert.ok(t.body.thread.unread >= 1, "reports how many were unread before opening");
  const fromGia = t.body.thread.messages.filter(m => m.sender_role === "athlete");
  assert.ok(fromGia.length && fromGia.every(m => m.read_at), "athlete messages now read");
  assert.ok(t.body.thread.messages.filter(m => m.sender_role === "coach").every(m => m.sender_name), "the responding coach is named");
  const giaInbox = (await call(ID.dean, "GET", "inbox")).body.threads.find(t2 => t2.athlete_id === ID.gia && t2.coach_id === ID.dean);
  assert.equal(giaInbox.unread, 0);
  // Nico writes to his coach; the admin looks at that thread; it must stay unread for the coach.
  await sbWrite("coach_messages", "POST", { coach_id: ID.second, athlete_id: ID.nico, sender_user_id: ID.nico, sender_role: "athlete", body: "[cs-test] question for my coach" });
  const peek = await call(ID.dean, "GET", "thread", { athlete_id: ID.nico, coach_id: ID.second });
  assert.equal(peek.status, 200);
  assert.equal(peek.body.thread.can_send, false, "an admin cannot write as another coach");
  assert.equal((await call(ID.second, "GET", "unread")).body.unread >= 1, true, "still unread for the real coach");
});

await test("send with photos: only paths in the thread's own folder are accepted and signed", async () => {
  const up = await call(ID.dean, "POST", "message_upload", { athlete_id: ID.paolo, type: "image/jpeg" });
  assert.equal(up.status, 200, JSON.stringify(up.body));
  assert.ok(up.body.path.startsWith(`${ID.dean}/${ID.paolo}/`) && up.body.upload_url.includes(up.body.path));
  assert.equal((await call(ID.dean, "POST", "message_upload", { athlete_id: ID.paolo, type: "image/gif" })).status, 400);
  const sent = await call(ID.dean, "POST", "message_send", { athlete_id: ID.paolo, body: "", attachments: [{ path: up.body.path, bytes: 1000 }] });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const last = sent.body.thread.messages[sent.body.thread.messages.length - 1];
  assert.equal(last.body, "Photo");
  assert.equal(last.photo_only, true);
  assert.equal(last.attachments[0].url, "https://signed.test/" + up.body.path);
  assert.equal(last.read_at, null, "not read by the athlete yet");
  // Another thread's file, path tricks, too many photos: all refused before the database.
  for (const attachments of [
    [{ path: `${ID.second}/${ID.nico}/abcdefgh12.jpg` }],
    [{ path: `${ID.dean}/${ID.paolo}/../x/abcdefgh12.jpg` }],
    [1, 2, 3, 4, 5].map(i => ({ path: `${ID.dean}/${ID.paolo}/abcdefgh1${i}.jpg` }))
  ]) {
    assert.equal((await call(ID.dean, "POST", "message_send", { athlete_id: ID.paolo, body: "x", attachments })).status, 400, JSON.stringify(attachments));
  }
  // Even a direct database write with another thread's path is refused by the check constraint.
  const raw = await sbWrite("coach_messages", "POST", { coach_id: ID.dean, athlete_id: ID.paolo, sender_user_id: ID.dean, sender_role: "coach", body: "x", attachments: [{ path: `${ID.second}/${ID.nico}/abcdefgh12.jpg`, type: "image/jpeg" }] });
  assert.equal(raw.ok, false);
});

await test("message_search finds text across the caller's own threads", async () => {
  await call(ID.dean, "POST", "message_send", { athlete_id: ID.pia, body: "Tempo on Thursday, keep it controlled" });
  const r = await call(ID.dean, "GET", "message_search", { q: "tempo on thursday" });
  assert.equal(r.status, 200);
  assert.ok(r.body.results.some(m => m.athlete_id === ID.pia && m.is_mine && m.athlete_name));
  assert.equal((await call(ID.dean, "GET", "message_search", { q: "a,b)(*" })).status, 200);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
