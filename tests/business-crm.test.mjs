/*
 * The Sales CRM end to end on an in-memory PostgreSQL. Needs PGlite:
 *   PGLITE_DIR=/folder/with/node_modules node tests/business-crm.test.mjs
 */
import assert from "node:assert/strict";
import { loadPGlite, openDb, postgrest, read, CRM } from "./fixtures/business-db.mjs";
import { makeBusinessHandler } from "../lib/server/business/endpoint.js";
import { buildBusinessMetrics, resolveEnrollments } from "../lib/server/coachStudio/enrollments.js";
import { enrollmentState } from "../lib/server/coachStudio/engine.js";

const PGlite = await loadPGlite();
if (!PGlite) { console.log("SKIP business-crm: @electric-sql/pglite not available (set PGLITE_DIR)"); process.exit(0); }
let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log("  ok  " + name); };
const uid = n => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const FOUNDER = uid(1), LEA = uid(2), IMPOSTOR = uid(3), COACHED = uid(4), COACH = uid(5), WHOP = uid(6);
const db = await openDb(PGlite), rows = async (q, p) => (await db.query(q, p)).rows;
const account = async (id, role, name, email, confirmed = true) => {
  await rows("insert into auth.users(id,email,created_at,email_confirmed_at) values ($1,$2,'2026-12-23T18:00:00Z',$3)", [id, email, confirmed ? "2026-12-23T18:05:00Z" : null]);
  await rows("insert into public.profiles(id,role,full_name,email) values ($1,$2,$3,$4)", [id, role, name, email]);
};
await account(FOUNDER, "admin", "Founder", "f@example.com"); await account(COACH, "coach", "Coach", "coach@example.com");
const rest = postgrest(db), NOW = "2026-12-24T04:00:00Z", env = { BUSINESS_OWNER_USER_IDS: FOUNDER, ADMIN_USER_IDS: FOUNDER, ATHLEVO_ENV: "production" };
const handler = makeBusinessHandler({ ...rest, env, now: () => NOW, getUser: async t => ({ id: t.slice(4) }), whop: () => null });
async function call(method, op, data) {
  let status, body;
  const res = { setHeader() {}, status(c) { status = c; return this; }, json(p) { body = p; return this; } };
  await handler({ method, headers: { authorization: "Bearer tok:" + FOUNDER }, query: method === "GET" ? { op, ...data } : {}, body: method === "POST" ? { op, ...data } : undefined }, res);
  return { status, body };
}
const RANGE = { from: "2026-12-01", to: "2026-12-24" };
const leads = async () => (await call("GET", "leads", RANGE)).body, post = (op, b) => call("POST", op, b);
const find = async id => (await leads()).leads.find(l => l.id === id);
const PAID = { full_name: "Lea Paid", email: "LEA@example.com", source: "meta_ad", inquiry_on: "2026-12-10", paid: "1998" };
let lea;

await test("a client who paid before registering is pending onboarding, and what is unknown stays unknown", async () => {
  const r = await post("lead_save", PAID);
  assert.equal(r.status, 200, JSON.stringify(r.body)); lea = r.body.id;
  const l = await find(lea);
  assert.equal(l.stage, "pending_onboarding"); assert.equal(l.paid_cents, 199800);
  for (const k of ["paid_on", "billing_period", "tier", "coaching_start", "coaching_end", "athlete_id", "match"]) assert.equal(l[k], null, k);
  assert.equal((await rows("select count(*)::int n from biz_ledger"))[0].n, 0, "no cash record without a payment date");
  assert.equal((await post("lead_stage", { id: lea, stage: "lost" })).status, 400, "someone who paid is not lost");
  assert.equal((await post("lead_delete", { id: lea })).status, 400);
});

await test("unreadable details and a second lead with the same email are refused", async () => {
  for (const bad of [{ full_name: "" }, { email: "nope" }, { paid: "abc" }, { paid: "-5" }, { inquiry_on: "2027-01-01" }, { paid_on: "2027-01-01" }, { source: "x" }, { tier: "gold" }, { billing_period: "yearly" }, { source: "meta_ad", campaign_key: "id999" }, { coaching_start: "2027-02-30" }])
    assert.equal((await post("lead_save", { ...PAID, email: "other@example.com", ...bad })).status, 400, JSON.stringify(bad));
  assert.equal((await post("lead_save", PAID)).status, 409);
});

await test("the payment goes to Payments once its date is known, once only", async () => {
  const r = await post("lead_save", { ...PAID, id: lea, paid_on: "2026-12-18", billing_period: "monthly", negotiated: true, record_payment: true });
  assert.equal(r.body.payment, "recorded", JSON.stringify(r.body));
  await post("lead_save", { ...PAID, id: lea, paid: "5", billing_period: "monthly", negotiated: true, record_payment: true });
  const l = await find(lea);
  assert.equal(l.paid_cents, 199800, "a recorded payment is not rewritten from the lead"); assert.equal(l.paid_on, "2026-12-18");
  assert.deepEqual(await rows("select amount_cents::int a, client_key k from biz_ledger"), [{ a: 199800, k: "e:lea@example.com" }]);
});

await test("the same name, an unverified email or an edited profile email is never offered as a match", async () => {
  await account(IMPOSTOR, "athlete", "Lea Paid", "someone@example.com");
  await rows("update public.profiles set email='lea@example.com' where id=$1", [IMPOSTOR]);
  assert.equal((await find(lea)).match, null);
  await account(LEA, "athlete", "Lea P", "lea@example.com", false);
  assert.equal((await find(lea)).match, null, "not verified yet");
  await rows("update auth.users set email_confirmed_at=now() where id=$1", [LEA]);
  assert.equal((await find(lea)).match.athlete_id, LEA);
  assert.equal((await find(lea)).athlete_id, null, "still not linked by itself");
});

await test("linking records the confirmed period, protects from the free trial, and leaves the renewal rate open", async () => {
  const base = { id: lea, athlete_id: LEA, record: true, tier: "coaching", billing_period: "monthly" };
  assert.equal((await post("lead_link", base)).status, 400, "dates are never guessed");
  assert.equal((await post("lead_link", { ...base, start: "2026-12-28", end: "2027-01-24", athlete_id: COACH })).body.code, "not_an_athlete");
  assert.equal((await rows("select count(*)::int n from coaching_enrollments"))[0].n, 0);
  assert.equal((await post("lead_link", { ...base, start: "2026-12-28", end: "2027-01-24" })).status, 200);
  const [e] = await rows("select price_cents::int p, source, entitlements_note n, renewal_status r, is_trial t, period_start::text s from coaching_enrollments where athlete_id=$1", [LEA]);
  assert.deepEqual([e.p, e.source, e.t, e.s], [199800, "manual", false, "2026-12-28"]); assert.match(e.n, /renewal rate is not agreed/); assert.doesNotMatch(e.n, /\d/, "coaches read this note: no amount");
  assert.equal((await rows("select legacy_protected p from athlete_billing_accounts where athlete_id=$1", [LEA]))[0].p, true);
  assert.equal((await rows("select client_key k from biz_ledger"))[0].k, "a:" + LEA, "the payment follows the account");
  const l = await find(lea);
  assert.deepEqual([l.stage, l.starts_later, l.registered_on], ["paid", true, "2026-12-24"]);
  const m = (await call("GET", "dashboard", RANGE)).body.metrics;
  assert.equal(m.cash_collected.value, 199800); assert.ok(!m.mrr.value, "not in MRR before it starts");
});

await test("a link is final, one account has one lead, and nothing is recorded twice", async () => {
  assert.equal((await post("lead_link", { id: lea, athlete_id: IMPOSTOR })).body.code, "already_linked");
  await assert.rejects(rows("update biz_leads set athlete_id=$1 where id=$2", [IMPOSTOR, lea]), /already belongs/);
  const two = (await post("lead_save", { full_name: "Second" })).body.id;
  assert.equal((await post("lead_link", { id: two, athlete_id: LEA })).body.code, "account_taken");
  assert.equal((await post("lead_link", { id: two, athlete_id: IMPOSTOR, record: true, tier: "coaching", billing_period: "monthly", start: "2026-12-28", end: "2027-01-24" })).body.code, "nothing_to_record");
  assert.equal((await rows("select count(*)::int n from coaching_enrollments"))[0].n, 1);
  assert.equal((await post("lead_delete", { id: two })).status, 200);
});

await test("an overlap or a Whop subscription stops the record; linking alone still protects a payer", async () => {
  await account(COACHED, "athlete", "Coached", "c@example.com");
  await rows("insert into coaching_enrollments(athlete_id,tier,billing_period,price_cents,period_start,period_end) values ($1,'coaching','monthly',150000,'2026-12-20','2027-01-16')", [COACHED]);
  const a = (await post("lead_save", { full_name: "Coached", paid: "1500" })).body.id, rec = { record: true, tier: "coaching", billing_period: "monthly", start: "2026-12-21", end: "2027-01-17" };
  assert.equal((await post("lead_link", { id: a, athlete_id: COACHED, ...rec })).body.code, "period_overlaps");
  assert.equal((await post("lead_link", { id: a, athlete_id: COACHED })).status, 200);
  assert.equal((await rows("select legacy_protected p from athlete_billing_accounts where athlete_id=$1", [COACHED]))[0].p, true);
  await account(WHOP, "athlete", "Whop", "w@example.com");
  await rows("insert into athlete_billing_accounts(athlete_id,billing_mode) values ($1,'whop_managed') on conflict (athlete_id) do update set billing_mode='whop_managed'", [WHOP]);
  const w = (await post("lead_save", { full_name: "Whop", paid: "1500" })).body.id;
  assert.equal((await post("lead_link", { id: w, athlete_id: WHOP, ...rec })).body.code, "whop_subscription");
  assert.equal((await post("lead_link", { id: w, athlete_id: WHOP })).status, 200);
  assert.equal((await rows("select billing_mode m from athlete_billing_accounts where athlete_id=$1", [WHOP]))[0].m, "whop_managed", "Whop billing is untouched");
});

await test("stages, notes and follow-ups are kept in the lead's history", async () => {
  const id = (await post("lead_save", { full_name: "Mark", source: "referral", inquiry_on: "2026-12-20", follow_up_on: "2026-12-24", follow_up_note: "Send prices" })).body.id;
  assert.equal((await post("lead_stage", { id, stage: "paid" })).status, 400, "paid comes from records, not a click");
  assert.equal((await post("lead_stage", { id, stage: "contacted" })).status, 200);
  assert.equal((await post("lead_note", { id, body: "Called", done: true })).status, 200);
  assert.equal((await find(id)).follow_up_on, null);
  assert.equal((await post("lead_stage", { id, stage: "lost", reason: "Too busy" })).status, 200);
  assert.equal((await find(id)).stage, "lost");
  assert.deepEqual((await call("GET", "lead", { id })).body.events.map(e => e.kind).sort(), ["created", "follow_up", "note", "stage", "stage"]);
  const f = (await leads()).funnel, ref = f.by_source.find(s => s.source === "referral");
  assert.deepEqual([ref.inquiries, ref.registered, ref.paid, ref.lost], [1, 0, 0, 1]);
  assert.equal(f.by_source.find(s => s.source === "meta_ad").paid, 1);
});

await test("deleting the account forgets the person and keeps the amount", async () => {
  await rows("delete from auth.users where id=$1", [LEA]);
  const [l] = await rows("select full_name, email, athlete_id, paid_cents::int p from biz_leads where id=$1", [lea]);
  assert.deepEqual([l.full_name, l.email, l.athlete_id, l.p], ["Deleted account", null, null, 199800]);
  assert.notEqual((await find(lea)).stage, "pending_onboarding", "they are not shown as waiting again");
});

await test("Coach Studio: a paid period that has not started is upcoming, not active", async () => {
  const e = { period_start: "2027-01-04", period_end: "2027-03-28", status: "active" }, s = {};
  assert.equal(enrollmentState(e, "2026-12-24", s).state, "upcoming");
  assert.equal(enrollmentState(e, "2027-01-04", s).state, "active");
  assert.equal(enrollmentState({ ...e, status: "ended" }, "2026-12-24", s).state, "ended");
  const person = (id, ...list) => { const { current, history } = resolveEnrollments(list.map((x, i) => ({ id: id + i, athlete_id: id, tier: "coaching", billing_period: "monthly", price_cents: 100000, renewal_status: "upcoming", status: "active", ...x })), [], id, "2026-12-24");
    return { id, enrollment: current, history, evaluation: { attention: { level: "green" }, candidates: [], facts: {} } }; };
  const now = { period_start: "2026-12-20", period_end: "2027-01-03" };
  const m = buildBusinessMetrics({ athletes: [person("a", now, e), person("b", e), person("c", now)], today: "2026-12-24", includeFinancial: true });
  assert.equal(m.active_athletes.value, 2, "a client with a current period and a recorded next one is still active; one who starts in January is not");
  assert.equal(m.mrr.value_cents, 200000);
});

await test("applying twice is safe, and the rollback leaves payments and periods alone", async () => {
  await db.exec(read(CRM + ".sql"));
  const n = async () => JSON.stringify([await rows("select count(*)::int from biz_ledger"), await rows("select count(*)::int from coaching_enrollments")]), was = await n();
  await db.exec(read(CRM + ".rollback.sql"));
  assert.equal(await n(), was);
  assert.equal((await call("GET", "leads", RANGE)).body.code, "not_ready"); assert.equal((await call("GET", "dashboard", RANGE)).status, 200);
});
console.log(`business-crm: ${passed} passed`);
