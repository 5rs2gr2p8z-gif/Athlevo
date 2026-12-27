/*
 * Plan-to-plan conversion, what athletes get from coaching, Whop payments from stored messages and the
 * monthly baseline. Made-up people on an in-memory PostgreSQL.
 *   PGLITE_DIR=/folder/with/node_modules node tests/business-baseline.test.mjs
 */
import assert from "node:assert/strict";
import { loadPGlite, openDb, postgrest } from "./fixtures/business-db.mjs";
import { makeBusinessHandler } from "../lib/server/business/endpoint.js";
import { baselineDay, buildJourney, purchases } from "../lib/server/business/journey.js";
import { buildService, median } from "../lib/server/business/service.js";
import { storedWhopPayments } from "../lib/server/business/whopSync.js";
import { recurringOn } from "../lib/server/business/metrics.js";

let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log("  ok  " + name); };
const S = (id, start, end, cents = 200000, months = 1, estimated = false) => ({ id, start, end, cents, months, estimated });

await test("a running or just-ended first plan is never counted as lost", () => {
  const plans = new Map([
    ["a", [S(1, "2026-10-01", "2026-10-28"), S(2, "2026-11-05", "2026-12-02"), S(3, "2026-12-03", "2026-12-30")]],
    ["b", [S(4, "2026-10-01", "2026-10-28")]],
    ["c", [S(5, "2026-12-01", "2026-12-28")]],                                            // still running
    ["d", [S(6, "2026-11-17", "2026-12-14")]],                                            // ended 13 days ago
    ["e", [S(7, "2026-11-20", "2026-12-17"), S(8, "2026-12-18", "2027-01-14")]],          // renewed early: also waits
    ["f", [S(9, "2026-08-01", "2026-08-28"), S(10, "2026-11-01", "2026-11-28")]],         // came back after two months
    ["old", [S(11, "2026-01-01", "2026-01-28")]]                                          // before clients can be told apart
  ]);
  const j = buildJourney({ plans, from: "2026-04-01", asOf: "2026-12-27" });
  assert.deepEqual([j.second.ended, j.second.on_time, j.second.ever, j.second.open], [3, 1, 2, 3]);
  assert.deepEqual([j.third.ended, j.third.on_time, j.third.open], [2, 1, 1]);
  assert.equal(j.second.enough, false);
  assert.equal(j.recent.to, "2026-12-06");
  assert.equal(j.recent.second.ended, 2, "the August plan is outside the window");
  // Asked as of an earlier day, later purchases do not exist yet.
  assert.equal(buildJourney({ plans, from: "2026-04-01", asOf: "2026-11-01" }).second.ended, 1);
  assert.equal(j.by_coach[0].label, null);
});

await test("several months paid at once are one purchase", () => {
  const list = new Map([["a", [S(1, "2026-10-01", "2026-10-28"), S(2, "2026-11-10", "2026-12-07"), S(3, "2026-12-08", "2027-01-04")]]]);
  const pay = { id: "p1" }, got = new Map([[1, { events: [pay] }], [2, { events: [pay] }], [3, { events: [{ id: "p2" }] }]]);
  const p = purchases(list, got).get("a");
  assert.deepEqual(p.map(x => [x.start, x.end, x.months]), [["2026-10-01", "2026-12-07", 2], ["2026-12-08", "2027-01-04", 1]]);
});

await test("workouts, starts and replies count only what was recorded", () => {
  const c = (id, first, joined, start, end) => ({ key: id ? "a:" + id : "n:x", athlete_id: id, joined, first_paid: first, periods: [{ start, end }] });
  const clients = [c("u1", "2026-12-01", "2026-12-03", "2026-12-05", "2027-01-01"), c("u2", "2026-12-10", "2026-12-10", "2027-01-04", "2027-01-31"), c(null, "2026-12-02", null, "2026-12-02", "2026-12-29")];
  const s = (id, day, x = {}) => ({ id, user_id: "u1", session_date: day, session_type: "easy", title: "Run", source: "human_coach", published_at: "2026-12-01", ...x });
  const r = buildService({ clients, from: "2026-12-01", to: "2026-12-27", now: "2026-12-27T04:00:00Z", tracked: "2026-12-26",
    sessions: [s(1, "2026-12-06"), s(2, "2026-12-07"), s(3, "2026-12-08"), s(4, "2026-12-09"), s(5, "2026-12-27"), s(6, "2026-12-10", { published_at: null }), s(7, "2026-12-11", { session_type: "rest" }), s(8, "2026-12-02")],
    reports: [{ user_id: "u1", training_session_id: 1, status: "completed", completed_at: "2026-12-06T10:00:00Z" }, { user_id: "u1", training_session_id: 2, status: "skipped", created_at: "2026-12-07T10:00:00Z" }],
    activities: [{ user_id: "u1", start_date: "2026-12-07T22:00:00Z" }], visits: [{ user_id: "u1", day: "2026-12-26" }],
    messages: [["athlete", "2026-12-07T00:00:00Z"], ["athlete", "2026-12-07T05:00:00Z"], ["coach", "2026-12-07T06:00:00Z"], ["coach", "2026-12-08T06:00:00Z"], ["athlete", "2026-12-26T00:00:00Z"]].map(([sender_role, created_at]) => ({ athlete_id: "u1", coach_id: "k", sender_role, created_at })) });
  assert.deepEqual([r.workouts.planned, r.workouts.reported, r.workouts.skipped, r.workouts.watch_only, r.workouts.unknown], [4, 1, 1, 1, 1], "today, drafts, rest days and days before the plan are left out");
  assert.deepEqual([r.start.clients, r.start.with_account, r.start.account_days, r.start.first_workout, r.start.first_workout_days, r.start.waiting, r.start.not_started], [3, 2, 1, 1, 5, 0, 1]);
  assert.deepEqual([r.messages.answered, r.messages.median_hours, r.messages.unanswered], [1, 6, 1], "the wait starts at the first unanswered message");
  assert.equal(r.app.whole_week, false); assert.equal(median([]), null); assert.equal(r.linked, 1);
});

await test("automatic subscriptions: only paid ones not set to stop, as of a day", () => {
  const sub = x => ({ status: "active", billing_period: "monthly", price_cents: 199900, first_paid_at: "2026-12-10T00:00:00Z", canceled_at: null, ended_at: null, cancel_at_period_end: false, ...x });
  const at = (list, day = "2026-12-27") => recurringOn(list, day);
  assert.deepEqual([at([sub()]).value, at([sub()]).clients], [199900, 1]);
  assert.equal(at([sub({ first_paid_at: null, status: "trialing" }), sub({ status: "canceling", cancel_at_period_end: true })]).value, 0);
  assert.equal(at([sub()], "2026-12-01").value, 0);
  const left = sub({ status: "canceling", cancel_at_period_end: true, canceled_at: "2026-12-20T00:00:00Z" });
  assert.equal(at([left], "2026-12-15").value, 199900); assert.equal(at([left]).value, 0);
  assert.equal(at([sub({ canceled_at: "2026-12-20T00:00:00Z" })]).value, 199900, "a cancellation taken back");
});

await test("stored Whop messages: refunds add up, failed ones and unknown ones do not count", () => {
  const php = n => ({ amount: String(n), currency: "php" }), ev = (event_type, data, received_at) => ({ event_type, payload: { type: event_type, data }, received_at });
  const got = storedWhopPayments([ev("refund.created", { id: "r1", payment_id: "p1", amount: php(100), status: "pending" }, "2"), ev("refund.updated", { id: "r1", payment_id: "p1", amount: php(100), status: "succeeded" }, "3"),
    ev("refund.created", { id: "r2", payment: { id: "p1" }, amount: php(50), created_at: "2026-12-20T00:00:00Z" }, "4"), ev("refund.created", { id: "r3", payment_id: "p1", amount: php(5), status: "failed" }, "5"), ev("refund.created", { id: "r4", payment_id: "nope", amount: php(5) }, "6"),
    ev("payment.succeeded", { id: "p1", total: php(1000), refunded_amount: php(0) }, "1"), { event_type: "payment.succeeded", payload: {}, received_at: "7" }]);
  assert.equal(got.rows.length, 1); assert.equal(got.rows[0].refunded_amount, 150); assert.equal(got.unreadable, 2);
});
await test("a month is final only after it ends", () => {
  assert.deepEqual([baselineDay("2026-12", "2026-12-27"), baselineDay("2026-12", "2027-01-05")], [{ as_of: "2026-12-27", final: false }, { as_of: "2026-12-31", final: true }]);
});

const PGlite = await loadPGlite();
if (!PGlite) { console.log("business-baseline: " + passed + " passed, database part skipped (set PGLITE_DIR)"); process.exit(0); }
const uid = n => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const FOUNDER = uid(1), ADMIN2 = uid(2), ANA = uid(3), COACH = uid(6);
const db = await openDb(PGlite), rows = async (q, p) => (await db.query(q, p)).rows;
for (const [id, role, name] of [[FOUNDER, "admin", "Founder"], [ADMIN2, "admin", "Second"], [ANA, "athlete", "Ana Reyes"], [COACH, "coach", "Coach"]]) {
  await rows("insert into auth.users(id,email,created_at) values ($1,$2,'2026-12-05T01:00:00Z')", [id, name.split(" ")[0].toLowerCase() + "@example.com"]);
  await rows("insert into public.profiles(id,role,full_name,email) values ($1,$2,$3,$4)", [id, role, name, name.split(" ")[0].toLowerCase() + "@example.com"]);
}
let now = "2026-12-27T04:00:00Z";
const handler = makeBusinessHandler({ ...postgrest(db), env: { BUSINESS_OWNER_USER_IDS: FOUNDER, ADMIN_USER_IDS: FOUNDER + "," + ADMIN2, ATHLEVO_ENV: "production" }, now: () => now, getUser: async t => ({ id: t.slice(4) }) });
async function call(user, method, op, data) {
  let status, body;
  const res = { setHeader() {}, status(c) { status = c; return this; }, json(p) { body = p; return this; } };
  await handler({ method, headers: user ? { authorization: "Bearer tok:" + user } : {}, query: method === "GET" ? { op, ...data } : {}, body: method === "POST" ? { op, ...data } : undefined }, res);
  return { status, body };
}
const DEC = { from: "2026-12-01", to: "2026-12-27" }, dash = async () => (await call(FOUNDER, "GET", "dashboard", DEC)).body;
const message = (id, type, data) => rows("insert into public.whop_webhook_events(webhook_id,event_type,status,payload,received_at) values ($1,$2,'processed',$3,now())", [id, type, JSON.stringify({ type, data })]);
const php = n => ({ amount: n.toFixed(2), currency: "php", decimals: 2 });
const payment = (id, total, day, x = {}) => ({ id, total: php(total), tax: null, currency: "php", paid_at: day + "T03:00:00Z", refunded_amount: php(0), refunded_at: null, customer_email: "ana@example.com", user: { name: "Ana Reyes" }, ...x });
const cash = async () => Number((await rows("select coalesce(sum(amount_cents),0)::int s from biz_ledger where voided_at is null"))[0].s);

await test("Whop payments are recorded once from stored messages; the free start of a trial is not money", async () => {
  await message("w0", "payment.succeeded", payment("pay_0", 0, "2026-12-20"));
  assert.deepEqual([(await dash()).whop.stored.error, await cash()], [null, 0]);
  await message("w1", "payment.succeeded", payment("pay_1", 2238.88, "2026-12-26"));
  const d = await dash(); assert.equal(d.metrics.cash_collected.value, 223888);
  await Promise.all([dash(), dash()]); assert.equal(await cash(), 223888, "opening the page again adds nothing");
  const row = (await rows("select client_key, source, reference from biz_ledger"))[0]; assert.deepEqual([row.client_key, row.source, row.reference], ["a:" + ANA, "whop", "pay_1"]);
  await message("w2", "refund.created", { id: "ref_1", payment_id: "pay_1", amount: php(1000), currency: "php", status: "succeeded", created_at: "2026-12-27T01:00:00Z" });
  await dash(); await dash(); assert.equal(await cash(), 123888);
});

await test("one removed by the founder stays removed, and one typed by hand waits for an answer", async () => {
  await message("w3", "payment.succeeded", payment("pay_3", 700, "2026-12-26", { customer_email: "new@example.com", user: { name: "New Person" } })); await dash();
  const id = (await rows("select id from biz_ledger where reference='pay_3'"))[0].id, before = await cash();
  assert.equal((await call(FOUNDER, "POST", "void", { kind: "payments", id, reason: "Test" })).status, 200);
  await dash(); assert.equal(await cash(), before - 70000);
  assert.equal((await call(FOUNDER, "POST", "import", { kind: "payments", rows: [{ client_name: "Fe Gomez", date: "2026-12-24", amount: 1999 }], manual: true, expected: 1 })).status, 200);
  await message("w4", "payment.succeeded", payment("pay_4", 2238.88, "2026-12-25", { customer_email: "fe@example.com", user: { name: "Fe Gomez" } }));
  const held = await cash(), d = await dash(); assert.equal(d.whop.stored.waiting, 1); assert.equal(await cash(), held);
});

await test("the baseline is private, honest about gaps, and shows the month beside a later one", async () => {
  for (const [who, code] of [[null, 401], [ADMIN2, 403], [ANA, 403], [COACH, 403]]) assert.equal((await call(who, "GET", "baseline")).status, code);
  await rows("insert into public.coaching_enrollments(athlete_id,tier,billing_period,price_cents,period_start,period_end,renewal_status,is_trial,created_at) values ($1,'coaching','monthly',199900,'2026-12-26','2027-01-22','upcoming',false,'2026-12-26')", [ANA]);
  const b = (await call(FOUNDER, "GET", "baseline")).body; assert.equal(b.baseline.final, false); assert.equal(b.current, null);
  assert.equal(b.baseline.mrr.value, 199900); assert.equal(b.baseline.recurring.value, 0); assert.equal(b.baseline.ad_spend.value, null, "unknown ad spend is not zero"); assert.equal(b.baseline.contribution.value, null);
  assert.equal(b.baseline.service.linked, 1);
  assert.equal((await call(FOUNDER, "GET", "baseline", { month: "2027-03" })).status, 400);
  now = "2027-01-10T04:00:00Z";
  const later = (await call(FOUNDER, "GET", "baseline")).body; assert.equal(later.baseline.final, true); assert.equal(later.baseline.as_of, "2026-12-31"); assert.equal(later.baseline.cash.value, b.baseline.cash.value); assert.equal(later.current.month, "2027-01"); assert.equal(later.current.cash.value, 0);
  assert.equal((await call(FOUNDER, "GET", "retention")).status, 200);
});
console.log("business-baseline: " + passed + " passed");
