/*
 * Business dashboard: today's standing, money paid ahead, instant Whop payments and freshness, on an
 * in-memory PostgreSQL. The people are invented; the situation is the one of December 27, 2026.
 *   PGLITE_DIR=/folder/with/node_modules node tests/business-live.test.mjs
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { loadPGlite, openDb, postgrest, read } from "./fixtures/business-db.mjs";
import { makeBusinessHandler } from "../lib/server/business/endpoint.js";
import { recordWhopPaymentsNow, isMoneyEvent } from "../lib/server/business/live.js";

const PGlite = await loadPGlite();
if (!PGlite) { console.log("SKIP business-live: @electric-sql/pglite not available (set PGLITE_DIR)"); process.exit(0); }
let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log("  ok  " + name); };
const uid = n => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const FOUNDER = uid(1), COACH = uid(2), OLA = uid(3), STARTS = uid(4), CHECKOUT = uid(5), TRIAL = uid(6), LOOKER = uid(7), ENDS = uid(8), WHOP = uid(9), BOOKED = uid("a");
const db = await openDb(PGlite), rows = async (q, p) => (await db.query(q, p)).rows;
for (const [id, role, name] of [[FOUNDER, "admin", "Founder"], [COACH, "coach", "Coach"], [OLA, "athlete", "Ola Active"], [STARTS, "athlete", "Sam Starts"], [CHECKOUT, "athlete", "Cy Checkout"], [TRIAL, "athlete", "Tria Trial"], [LOOKER, "athlete", "Lou Looker"], [ENDS, "athlete", "Eda Ends"], [WHOP, "athlete", "Wim Whop"], [BOOKED, "athlete", "Bo Booked"]]) {
  await rows("insert into auth.users(id,email) values ($1,$2)", [id, id + "@t.example"]);
  await rows("insert into public.profiles(id,role,full_name,email) values ($1,$2,$3,$4)", [id, role, name, name.split(" ")[0].toLowerCase() + "@example.com"]);
}
const enroll = (who, period, price, from, to, trial = false) => rows(`insert into public.coaching_enrollments(athlete_id,tier,billing_period,price_cents,period_start,period_end,is_trial,created_at) values ($1,'coaching',$2,$3,$4,$5,$6,now())`, [who, period, price, from, to, trial]);
await enroll(OLA, "quarterly", 450000, "2026-12-01", "2027-02-22"); await enroll(OLA, "quarterly", 450000, "2027-02-23", "2027-05-17");
await enroll(STARTS, "monthly", 199900, "2026-12-28", "2027-01-24"); await enroll(ENDS, "monthly", 200000, "2026-11-30", "2026-12-27");
await enroll(TRIAL, "monthly", 0, "2026-12-23", "2026-12-29", true); await enroll(BOOKED, "monthly", 199900, "2027-01-04", "2027-01-31");

const rest = postgrest(db);
let NOW = "2026-12-27T14:50:00Z";
const env = { BUSINESS_OWNER_USER_IDS: FOUNDER, ADMIN_USER_IDS: FOUNDER, ATHLEVO_ENV: "production", CRON_SECRET: "s3" };
const make = (e = env, r = rest) => makeBusinessHandler({ ...r, env: e, now: () => NOW, getUser: async t => ({ id: t }) });
async function call(method, op, data, fn = make(), token = FOUNDER) {
  let status, body; const res = { setHeader() {}, status(c) { status = c; return this; }, json(p) { body = p; return this; } };
  await fn({ method, headers: { authorization: "Bearer " + token }, query: method === "GET" ? { op, ...data } : {}, body: method === "POST" ? { op, ...data } : undefined }, res);
  return { status, body };
}
const board = async e => { const r = await call("GET", "dashboard", {}, make(e)); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const pay = async (client_name, amount, date, email) => { const list = [{ client_name, client_email: email, amount, date, method: "GCash" }]; const r = await call("POST", "import", { kind: "payments", rows: list, expected: 1, manual: true }); assert.equal(r.status, 200, JSON.stringify(r.body)); };
await pay("Ola Active", "9000", "2026-12-01", "ola@example.com"); await pay("Eda Ends", "2000", "2026-11-30", "eda@example.com");

await test("a payment today for coaching that starts tomorrow is cash at once, and not yet MRR or a paying athlete", async () => {
  const a = await board(); await pay("Sam Starts", "1999", "2026-12-27", "sam@example.com"); const b = await board();
  assert.equal(b.metrics.cash_collected.value - a.metrics.cash_collected.value, 199900);
  assert.equal(b.metrics.mrr.value, a.metrics.mrr.value); assert.equal(b.metrics.paying_users.value, 2);
  const w = b.status.waiting; assert.equal(w.count, 1); assert.equal(w.tomorrow, 1); assert.equal(w.received_cents, 199900); assert.equal(w.monthly_cents, 199900); assert.equal(w.clients[0].name, "Sam Starts");
});
await test("everyone is in one group; a checkout without a payment and a start date without a payment are not paid", async () => {
  await rows("insert into public.athlete_billing_accounts(athlete_id,billing_mode,source) values ($1,'whop_managed','app_paywall') on conflict (athlete_id) do update set billing_mode='whop_managed'", [CHECKOUT]);
  await rows("insert into public.coaching_subscriptions(athlete_id,tier,billing_period,price_cents,status) values ($1,'coaching','monthly',199900,'pending_checkout')", [CHECKOUT]);
  const s = (await board()).status;
  assert.equal(s.active, 2); assert.equal(s.trials, 1); assert.deepEqual(s.not_paid.clients.map(c => c.name), ["Bo Booked"]);
  assert.deepEqual(s.free.clients.map(c => c.name).sort(), ["Cy Checkout", "Lou Looker", "Wim Whop"]); assert.equal(s.free.checkout, 1);
  assert.equal(s.active + s.waiting.count + s.not_paid.count + s.trials + s.free.count, 8);
  assert.deepEqual(s.ending_today.names, ["Eda Ends"]);
});
await test("money paid ahead covers new and current athletes, and is part of cash, never added to it", async () => {
  const b = await board();
  assert.deepEqual(b.status.ahead, { cents: 450000 + 199900, periods: 2, clients: 2 });
  assert.equal(b.metrics.cash_collected.value, 900000 + 199900);
});
await test("the Manila midnight moves an athlete from waiting to paying without anyone touching a record", async () => {
  NOW = "2026-12-27T16:00:01Z"; const b = await board(); NOW = "2026-12-27T14:50:00Z";
  assert.equal(b.range.today, "2026-12-28"); assert.equal(b.status.waiting.count, 0); assert.equal(b.metrics.paying_users.value, 2);
  assert.equal(b.metrics.mrr.value, 150000 + 199900); assert.equal(b.metrics.cash_collected.value, 1099900);
});

const event = (id, type, data) => rows("insert into public.whop_webhook_events(webhook_id,event_type,status,payload,received_at) values ($1,$2,'processed',$3,'2026-12-27T14:40:00Z')", [id, type, JSON.stringify({ type, data })]);
const live = { ...rest, configured: true, read: rest.sbRead, write: rest.sbWrite };
await test("a Whop payment is recorded when its message arrives, once, with nobody signed in", async () => {
  await event("w1", "payment.succeeded", { id: "pay_live1", currency: "php", total: 2238.88, tax_amount: 239.88, paid_at: "2026-12-27T14:39:00Z", user: { id: "user_1", name: "stony123", email: "wim@example.com" } });
  const out = await recordWhopPaymentsNow(live, { env, now: () => NOW }); assert.equal(out.added, 1, JSON.stringify(out));
  const [row] = await rows("select amount_cents::int, occurred_on::text, source, athlete_id, created_by from public.biz_ledger where reference='pay_live1'");
  assert.deepEqual(row, { amount_cents: 223888, occurred_on: "2026-12-27", source: "whop", athlete_id: WHOP, created_by: null });
  assert.equal((await recordWhopPaymentsNow(live, { env, now: () => NOW })).added, 0);
  await Promise.all([recordWhopPaymentsNow(live, { env, now: () => NOW }), board()]);
  assert.equal((await rows("select 1 from public.biz_ledger where reference='pay_live1'")).length, 1);
});
await test("the messages are read with a reporting key too, so adding the key cannot stop payments", async () => {
  await event("w2", "payment.succeeded", { id: "pay_live2", currency: "php", total: 1000, paid_at: "2026-12-27T14:41:00Z", user: { id: "user_2", name: "Key Person", email: "key@example.com" } });
  const a = (await board({ ...env, WHOP_REPORTING_API_KEY: "k", WHOP_COMPANY_ID: "biz_1", WHOP_ACCOUNT_ID: "biz_1" })).metrics.cash_collected.value;
  assert.equal(a, 1099900 + 223888 + 100000);
});
await test("the fee of a card payment is filled in by itself, once, and only when it is certain", async () => {
  const quiet = console.error; console.error = () => {};
  try {
    await event("w9", "payment.succeeded", { id: "pay_fee1", currency: "php", total: 1899, tax_amount: 0, amount_after_fees: 1745.18, paid_at: "2026-12-27T14:44:00Z", user: { id: "user_9", name: "Fee Person", email: "fee@example.com" } });
    const h = whop => makeBusinessHandler({ ...rest, env, now: () => NOW, getUser: async t => ({ id: t }), whop: () => whop }), feeOf = async () => (await rows("select fee_cents::int f, amount_cents::int a from public.biz_ledger where reference='pay_fee1'"))[0];
    let lines = []; const asked = [], whop = { payment: async id => { asked.push(id); return { id, currency: "php", total: 1899, amount_after_fees: 1745.18 }; }, fees: async id => id === "pay_fee1" ? lines : [] };
    assert.equal((await h(whop).recordStored()).added, 1); assert.deepEqual(await feeOf(), { f: null, a: 189900 }, "Whop has no fee yet");
    lines = [{ origin: "payment_processing_percentage_fee", amount: 100 }]; await h(whop).recordStored(); assert.equal((await feeOf()).f, null, "only part of the fee");
    lines.push({ origin: "payment_processing_fixed_fee", amount: 53.82 }); assert.equal((await h(whop).recordStored()).fees.filled, 1); assert.deepEqual(await feeOf(), { f: 15382, a: 189900 }, "cash stays the full payment");
    const n = asked.filter(x => x === "pay_fee1").length; lines = [{ origin: "x", amount: 1 }]; await h(whop).recordStored(); assert.equal(asked.filter(x => x === "pay_fee1").length, n, "a recorded fee is never asked for again"); assert.equal((await feeOf()).f, 15382);
    const list = (await call("GET", "behind", { figure: "fees", from: "2026-12-01", to: "2026-12-27" })).body, own = await board();
    assert.equal(list.total, own.metrics.fees.value); assert.equal(list.groups[0].cents, list.total, "the list adds up to the figure"); assert.ok(list.groups[0].rows.some(x => x.amount_cents === 15382));
    const seen = JSON.stringify((await call("GET", "behind", { figure: "cash", from: "2026-12-01", to: "2026-12-27" })).body); assert.ok(seen.includes("Wim Whop") && !seen.includes("stony123"), "the athlete's own name, not the name on Whop");
    await event("w10", "payment.succeeded", { id: "pay_fee2", currency: "php", total: 599, tax_amount: 0, amount_after_fees: 550, paid_at: "2026-12-27T14:45:00Z", user: { id: "user_9", name: "Fee Person", email: "fee@example.com" } });
    const refused = await h({ payment: async () => { throw Object.assign(new Error("no"), { status: 403 }); }, fees: async () => [] }).recordStored(); assert.match(refused.fees.error, /refused/);
    assert.equal((await rows("select fee_cents::int f from public.biz_ledger where reference='pay_fee2'"))[0].f, 4900, "worked out from the payment message instead");
    await event("w11", "payment.succeeded", { id: "pay_fee3", currency: "php", total: 649, paid_at: "2026-12-27T14:46:00Z", user: { id: "user_9", name: "Fee Person", email: "fee@example.com" } });
    let calls = 0; const stuck = () => ({ payment: () => { calls++; return new Promise(() => {}); }, fees: async () => [] });
    assert.equal((await recordWhopPaymentsNow(live, { env, now: () => NOW, whop: stuck })).added, 1); assert.equal(calls, 0, "Whop is never kept waiting for a fee");
    const later = await recordWhopPaymentsNow(live, { env, now: () => NOW, wait: 6500, whop: stuck }); assert.ok(calls > 0); assert.equal(later.error, null, "a late fee is not a late payment");
    await rows("update public.biz_ledger set voided_at=now(), void_reason='test' where reference in ('pay_fee1','pay_fee2','pay_fee3')");
  } finally { console.error = quiet; }
});
await test("a failure while recording never throws and never holds the webhook", async () => {
  const quiet = console.error; console.error = () => {};
  try {
    assert.ok((await recordWhopPaymentsNow({ ...live, read: async () => ({ ok: false, status: 500, rows: [] }) }, { env })).error);
    const began = Date.now(); assert.equal((await recordWhopPaymentsNow({ ...live, read: () => new Promise(() => {}) }, { env, wait: 50 })).error, "timeout"); assert.ok(Date.now() - began < 2000);
  } finally { console.error = quiet; }
  assert.ok(isMoneyEvent("payment.succeeded") && isMoneyEvent("refund.created") && !isMoneyEvent("membership.updated"));
});
await test("the daily schedule also records payments, and refuses anyone without its secret", async () => {
  await event("w3", "payment.succeeded", { id: "pay_live3", currency: "php", total: 500, paid_at: "2026-12-27T14:42:00Z", user: { id: "user_3", name: "Day Person", email: "day@example.com" } });
  assert.equal((await call("GET", "ads_cron", {}, make(), "wrong")).status, 401);
  const r = await call("GET", "ads_cron", {}, make(), "s3"); assert.equal(r.status, 200); assert.equal(r.body.payments.added, 1);
});
await test("freshness says when each source last spoke, and shows a message that was not processed", async () => {
  let f = (await board()).freshness;
  assert.equal(f.calculated_at, NOW); assert.equal(f.last_payment_on, "2026-12-27"); assert.ok(f.last_payment_recorded_at); assert.equal(Date.parse(f.whop.last_message_at), Date.parse("2026-12-27T14:40:00Z")); assert.equal(f.whop.failed, 0); assert.equal(f.meta, null);
  await rows("update public.whop_webhook_events set status='failed' where webhook_id='w3'"); assert.equal((await board()).freshness.whop.failed, 1);
});
await test("end to end: a signed Whop payment for an open checkout reaches cash, MRR and paying athletes with nobody on the page", async () => {
  for (const m of ["20261224000200_paid_before_registering", "20261225000100_trial_never_replaces_manual_billing", "20261227000100_direct_checkout"]) await db.exec(read("db/whop-billing/" + m + ".sql"));
  const [{ checkout_ref }] = await rows("select checkout_ref from public.coaching_subscriptions where athlete_id=$1", [CHECKOUT]);
  await rows("update public.coaching_subscriptions set kind='direct' where athlete_id=$1", [CHECKOUT]);
  const url = "https://qozxrczcnicegqcvsgyl.supabase.co", secret = "test-secret", real = globalThis.fetch, keep = { ...process.env };
  Object.assign(process.env, { ATHLEVO_ENV: "staging", SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: "k", WHOP_WEBHOOK_SECRET: secret, BUSINESS_OWNER_USER_IDS: FOUNDER });
  delete process.env.WHOP_API_KEY;
  globalThis.fetch = async (u, o = {}) => {
    const path = decodeURIComponent(String(u)).replace(url + "/rest/v1/", ""), body = o.body ? JSON.parse(o.body) : undefined;
    if (path.startsWith("rpc/")) { try { return Response.json(await rest.rpc(path.slice(4), body)); } catch (e) { return Response.json({ message: e.message }, { status: 400 }); } }
    const r = !o.method || o.method === "GET" ? await rest.sbRead(path) : await rest.sbWrite(path, o.method, body);
    return Response.json(r.rows, { status: r.status });
  };
  try {
    const { default: webhook } = await import("../api/whop/webhook.js");
    const at = new Date().toISOString(), end = new Date(Date.now() + 30 * 864e5).toISOString(); NOW = at; const before = await board();
    const body = JSON.stringify({ type: "payment.succeeded", data: { id: "pay_e2e", status: "paid", currency: "php", total: 2238.88, tax_amount: 239.88, paid_at: at, metadata: { athlevo_checkout_ref: checkout_ref }, user: { id: "user_e2e", name: "Cy Checkout", email: "cy@example.com" },
      membership: { id: "mem_e2e", status: "active", metadata: { athlevo_checkout_ref: checkout_ref }, renewal_period_start: at, renewal_period_end: end } } });
    const membership = JSON.stringify({ type: "membership.activated", data: { id: "mem_e2e", status: "active", metadata: { athlevo_checkout_ref: checkout_ref }, user: { id: "user_e2e", email: "cy@example.com" }, created_at: at, updated_at: at, renewal_period_start: at, renewal_period_end: end } });
    const send = async (body, id = "msg_e2e") => {
      const ts = String(Math.floor(Date.now() / 1000)), signature = "v1," + createHmac("sha256", secret).update(`${id}.${ts}.${body}`).digest("base64");
      let status, out; const res = { setHeader() {}, status(c) { status = c; return this; }, json(p) { out = p; return this; } };
      await webhook({ method: "POST", query: {}, headers: { "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": signature }, body }, res);
      return { status, out };
    };
    assert.equal((await send(membership, "msg_e2e_m")).status, 200);
    const first = await send(body); assert.equal(first.status, 200, JSON.stringify(first.out)); assert.equal(first.out.coaching, true);
    const inLedger = () => rows("select amount_cents::int, client_key, category from public.biz_ledger where reference='pay_e2e'");
    assert.deepEqual(await inLedger(), [{ amount_cents: 223888, client_key: "a:" + CHECKOUT, category: "coaching" }]);
    await send(body); assert.equal((await inLedger()).length, 1);
    const b = await board();
    assert.ok(!b.status.free.clients.some(c => c.name === "Cy Checkout")); assert.equal(b.status.free.checkout, 0);
    assert.equal(b.metrics.cash_collected.value - before.metrics.cash_collected.value, 223888);
    assert.equal(b.status.active, before.status.active + 1);
  } finally { globalThis.fetch = real; for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k]; Object.assign(process.env, keep); }
});
console.log("business-live: " + passed + " passed");
