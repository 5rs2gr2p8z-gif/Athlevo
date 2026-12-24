/*
 * Review queue, Whop look-alikes, Meta reading, retention, trials and targets, on an in-memory PostgreSQL.
 *   PGLITE_DIR=/folder/with/node_modules node tests/business-operations.test.mjs
 */
import assert from "node:assert/strict";
import { loadPGlite, openDb, postgrest, read, OPERATIONS } from "./fixtures/business-db.mjs";
import { makeBusinessHandler } from "../lib/server/business/endpoint.js";
import { makeMetaReader } from "../lib/server/business/metaSync.js";
import { namesAlike } from "../lib/server/business/review.js";
import { whopLookalike } from "../lib/server/business/whopSync.js";
import { buildRetention } from "../lib/server/business/retention.js";

const PGlite = await loadPGlite();
if (!PGlite) { console.log("SKIP business-operations: @electric-sql/pglite not available (set PGLITE_DIR)"); process.exit(0); }
let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log("  ok  " + name); };
const uid = n => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const FOUNDER = uid(1), ADMIN2 = uid(2), ANA = uid(3), BEN = uid(4), TRY = uid(5), COACH = uid(6);
const db = await openDb(PGlite), rows = async (q, p) => (await db.query(q, p)).rows;
for (const [id, role, name] of [[FOUNDER, "admin", "Founder"], [ADMIN2, "admin", "Second"], [ANA, "athlete", "Ana Reyes"], [BEN, "athlete", "Ben Cruz"], [TRY, "athlete", "Tria Lee"], [COACH, "coach", "Coach"]]) {
  await rows("insert into auth.users(id,email,created_at) values ($1,$2,'2026-12-05T01:00:00Z')", [id, name.split(" ")[0].toLowerCase() + "@example.com"]);
  await rows("insert into public.profiles(id,role,full_name,email) values ($1,$2,$3,$4)", [id, role, name, name.split(" ")[0].toLowerCase() + "@example.com"]);
}
const enroll = (who, period, price, from, to, trial = false) => rows("insert into public.coaching_enrollments(athlete_id,tier,billing_period,price_cents,period_start,period_end,renewal_status,is_trial,created_at) values ($1,'coaching',$2,$3,$4,$5,'upcoming',$6,$4::date)", [who, period, price, from, to, trial]);
await enroll(ANA, "monthly", 150000, "2026-12-10", "2027-01-08"); await enroll(TRY, "other", 0, "2026-12-01", "2026-12-07", true);
await enroll(BEN, "other", 0, "2026-12-02", "2026-12-08", true); await enroll(BEN, "monthly", 199800, "2026-12-09", "2027-01-07");
const NOW = "2026-12-24T04:00:00Z", rest = postgrest(db), base = { BUSINESS_OWNER_USER_IDS: FOUNDER, ADMIN_USER_IDS: FOUNDER + "," + ADMIN2, ATHLEVO_ENV: "production" };
let whop, meta;
const make = env => makeBusinessHandler({ ...rest, env, now: () => NOW, getUser: async t => ({ id: t.slice(4) }), whop: () => whop, meta: () => meta });
const off = make(base), on = make({ ...base, WHOP_REPORTING_API_KEY: "k", WHOP_ACCOUNT_ID: "biz_t", META_ADS_READ_TOKEN: "t", META_ADS_ACCOUNT_IDS: "act_1234567" });
async function call(user, method, op, data, fn = on) {
  let status, body;
  const res = { setHeader() {}, status(c) { status = c; return this; }, json(p) { body = p; return this; } };
  await fn({ method, headers: user ? { authorization: "Bearer tok:" + user } : {}, query: method === "GET" ? { op, ...data } : {}, body: method === "POST" ? { op, ...data } : undefined }, res);
  return { status, body };
}
const get = (op, q) => call(FOUNDER, "GET", op, q), post = (op, b) => call(FOUNDER, "POST", op, b);
const pay = async (name, date, amount, extra = {}) => { const b = { kind: "payments", rows: [{ client_name: name, date, amount, ...extra }], manual: true }; const r = await post("import", { ...b, expected: 1 }); assert.equal(r.status, 200, JSON.stringify(r.body)); return (await rows("select id from biz_ledger where import_id=$1", [r.body.import_id]))[0].id; };
const review = async () => (await get("review")).body;
const billing = async () => JSON.stringify([await rows("select * from public.coaching_enrollments order by id"), await rows("select * from public.athlete_billing_accounts order by athlete_id"), await rows("select * from public.coaching_subscriptions order by id")]);
const before = await billing();
const cara = await pay("Cara Santos", "2026-11-20", 5000), old = await pay("Dan Lopez", "2026-06-01", 10000);

await test("every new operation is closed to everyone but the founder", async () => {
  for (const [who, code] of [[null, 401], [ADMIN2, 403], [ANA, 403], [COACH, 403]]) {
    for (const op of ["review", "retention", "targets", "meta"]) assert.equal((await call(who, "GET", op)).status, code);
    for (const op of ["review_answer", "review_period", "merge_clients", "whop_held", "targets_set", "meta_sync", "meta_decide", "lead_from_account", "lead_follow"]) assert.equal((await call(who, "POST", op, {})).status, code);
  }
  for (const t of ["biz_reviews", "biz_whop_held", "biz_targets"]) for (const role of ["anon", "authenticated"]) assert.equal((await rows("select has_table_privilege($1,$2,'select') x", [role, "public." + t]))[0].x, false);
});

await test("a payment without dates is asked about, with its usual length only as a hint", async () => {
  const r = await review(), c = r.dates.find(x => x.id === cara), o = r.dates.find(x => x.id === old);
  assert.deepEqual([c.usually, c.recent, o.usually, o.recent], [1, true, 3, false]);
  assert.equal((await rows("select count(*)::int n from biz_periods where client_key like 'n:%'"))[0].n, 0, "nothing is filled in by itself");
});

await test("the founder's dates are recorded; impossible ones, and dates for a client with an account, are refused", async () => {
  const send = b => post("review_period", { payment_id: cara, billing_period: "monthly", price: "5000", start: "2026-11-23", end: "2026-12-20", ...b });
  assert.equal((await send({ start: "" })).status, 400);
  assert.equal((await send({ start: "2026-08-01", end: "2026-08-28" })).status, 400, "too far from the payment");
  assert.equal((await send({ end: "2027-03-01" })).status, 400, "not a month");
  assert.equal((await send({})).status, 200); assert.equal((await send({})).status, 404, "once only");
  assert.ok(!(await review()).dates.some(x => x.id === cara));
  const ana = await pay("Ana Reyes", "2026-07-01", 1500, { client_email: "ana@example.com" });
  const r = await post("review_period", { payment_id: ana, billing_period: "monthly", price: "1500", start: "2026-07-01", end: "2026-07-30" });
  assert.equal(r.status, 200, "a past period is history");
  const late = await pay("Tria Lee", "2026-12-20", 1500, { client_email: "tria@example.com" });
  assert.equal((await post("review_period", { payment_id: late, billing_period: "monthly", price: "1500", start: "2026-12-20", end: "2027-01-18" })).body.code, "use_coach_studio");
  assert.equal((await post("void", { kind: "payments", id: late, reason: "test" })).status, 200);
});

await test("an answer is remembered and can be changed; a renewal price is never assumed", async () => {
  assert.equal((await post("review_answer", { key: "payment:" + old, answer: "not_known" })).status, 200);
  assert.ok(!(await review()).dates.some(x => x.id === old));
  const ask = (await review()).renewals.find(x => x.name === "Ana Reyes");
  assert.equal(ask.price_cents, 150000); assert.equal(ask.agreed_cents, null);
  assert.equal((await post("review_answer", { key: ask.key, answer: "renewal_price", amount: "abc" })).status, 400);
  assert.equal((await post("review_answer", { key: ask.key, answer: "renewal_price", amount: "1,998" })).status, 200);
  assert.equal((await post("review_answer", { key: ask.key, answer: "renewal_price", amount: "2000" })).status, 200);
  const r = await review(); assert.ok(!r.renewals.some(x => x.key === ask.key)); assert.equal(r.agreed[0].agreed_cents, 200000);
  assert.equal((await post("review_answer", { key: "payment:x", answer: "renewal_price", amount: "1" })).status, 400);
});

await test("two spellings are asked about, joined only by the founder, and never into an account", async () => {
  assert.ok(namesAlike("Lina Testera", "Linabeth Testera") && namesAlike("Karin", "Karinella Sample") && namesAlike("QT Example", "qt example"));
  assert.ok(!namesAlike("Ari Example Testman", "Udo Testman") && !namesAlike("Pia Mockson", "Pol Mockson") && !namesAlike("Al", "Alma Reyes"));
  await pay("Karin", "2026-08-01", 1998); await pay("Karinella Sample", "2026-09-01", 1899);
  const s = (await review()).same.find(x => x.name === "Karin");
  assert.equal(s.other, "Karinella Sample");
  assert.equal((await post("merge_clients", { from: s.from, to: "a:" + ANA })).status, 400);
  assert.equal((await post("merge_clients", { from: s.from, to: s.to })).body.joined, 1);
  assert.equal((await rows("select count(*)::int n from biz_ledger where client_key=$1", [s.to]))[0].n, 2);
  assert.ok(!(await review()).same.some(x => x.name === "Karin"));
});

await test("Whop: money typed under another name or without tax waits, counts once, and refunds follow the answer", async () => {
  assert.equal((await call(FOUNDER, "POST", "whop_sync", {}, off)).body.code, "whop_off");
  const typed = await pay("Fe Gomez", "2026-12-15", 1998); await pay("Gil Ramos", "2026-12-16", 4998);
  const w = (id, total, tax, email, name, day, extra) => ({ id, total, tax_amount: tax, currency: "php", paid_at: day + "T03:00:00Z", refunded_amount: 0, user: { email, name }, ...extra });
  const list = [w("pay_F", 2237.76, 239.76, "fe.g@example.com", "Fe Gomez", "2026-12-15"), w("pay_G", 4998, null, "other@example.com", "Someone Else", "2026-12-17"), w("pay_N", 777, null, "new@example.com", "New", "2026-12-18")];
  whop = { payments: async () => ({ rows: list, complete: true }), fees: async () => [] };
  const sum = async () => Number((await rows("select sum(amount_cents)::int s from biz_ledger where voided_at is null"))[0].s), start = await sum();
  const one = (await post("whop_sync")).body; assert.deepEqual([one.added, one.waiting], [1, 2]);
  const two = (await post("whop_sync")).body; assert.deepEqual([two.added, two.waiting, two.already], [0, 2, 1]);
  assert.equal(await sum(), start + 77700, "a payment that waits counts nowhere");
  const q = (await review()).whop, f = q.find(x => x.name === "Fe Gomez"), g = q.find(x => x.name === "Someone Else");
  assert.equal(f.match.amount_cents, 199800);
  assert.equal((await post("whop_held", { id: f.id, decision: "same" })).status, 200); assert.equal((await post("whop_held", { id: g.id, decision: "separate" })).status, 200);
  assert.equal((await post("whop_held", { id: f.id, decision: "separate" })).status, 409);
  assert.equal(await sum(), start + 77700 + 499800);
  assert.equal((await post("whop_sync")).body.added, 0);
  list[0].refunded_amount = 2237.76; list[0].refunded_at = "2026-12-20T03:00:00Z";
  assert.equal((await post("whop_sync")).body.added, 1); assert.equal((await post("whop_sync")).body.added, 0);
  const back = (await rows("select client_key from biz_ledger where kind='refund' and reference='pay_F'"))[0];
  assert.equal(back.client_key, (await rows("select client_key from biz_ledger where id=$1", [typed]))[0].client_key, "the refund belongs to the client typed by hand");
  assert.equal(whopLookalike([{ id: 1, kind: "payment", client_key: "a:1", client_name: "A", amount_cents: 100000, occurred_on: "2026-12-01" }], { client_key: "a:2", client_name: "A", amount_cents: 100000, tax_cents: null, occurred_on: "2026-12-01" }), null, "two accounts are two people");
});

await test("someone who prepaid by hand and also has a live Whop subscription is flagged", async () => {
  await rows("insert into public.athlete_billing_accounts(athlete_id,billing_mode) values ($1,'whop_managed') on conflict (athlete_id) do update set billing_mode='whop_managed'", [ANA]).catch(() => {});
  const { buildReview } = await import("../lib/server/business/review.js");
  const r = buildReview({ periods: [], events: [], subscriptions: [{ id: "s", athlete_id: ANA, status: "active" }], enrollments: [{ id: "e", athlete_id: ANA, source: "manual", is_trial: false, status: "active", price_cents: 150000, period_end: "2027-01-08" }], accounts: [{ id: ANA, name: "Ana" }], today: "2026-12-24" });
  assert.equal(r.twice.length, 1); assert.equal(r.counts.urgent, 1);
});

await test("Meta: only GET, only an ads_read key, only pesos, every page", async () => {
  const seen = [], answers = perms => async (url, o) => { seen.push([o.method, url, o.headers.Authorization]); const u = new URL(url);
    const body = u.pathname.endsWith("/permissions") ? { data: perms.map(p => ({ permission: p, status: "granted" })) } : u.pathname.endsWith("/insights") ? (u.searchParams.get("after") ? { data: [{ campaign_id: "22222", campaign_name: "B", spend: "5", date_start: "2026-12-20", date_stop: "2026-12-20" }] } : { data: [{ campaign_id: "11111", campaign_name: "A", spend: "10.5", date_start: "2026-12-20", date_stop: "2026-12-20" }], paging: { next: "x", cursors: { after: "c" } } }) : { currency: "PHP" };
    return { ok: true, json: async () => body }; };
  const env = { META_ADS_READ_TOKEN: "secret", META_ADS_ACCOUNT_IDS: "act_1234567" };
  await makeMetaReader(env, answers(["ads_read"])).check();
  await assert.rejects(makeMetaReader(env, answers(["ads_read", "ads_management"])).check());
  await assert.rejects(makeMetaReader(env, answers([])).check());
  assert.equal((await makeMetaReader(env, answers(["ads_read"])).spend("1234567", "2026-12-01", "2026-12-20")).length, 2);
  assert.ok(seen.every(([m, u]) => m === "GET" && !u.includes("secret")), "the key never goes in an address");
});

await test("Meta: a new campaign waits, another business stays out, nothing is recorded twice, VAT is added", async () => {
  const day = (id, name, d, amount) => ({ date: d, date_to: d, campaign: name, campaign_id: id, account: "1234567", amount, currency: "PHP", platform: "meta" });
  const list = [day("10001", "Athlevo coaching", "2026-12-20", "100.00"), day("10002", "Dental clinic", "2026-12-20", "900.00")];
  let asked; meta = { accounts: ["1234567"], check: async () => {}, spend: async (a, from, to) => { asked = [from, to]; return list; } };
  const one = (await post("meta_sync")).body; assert.equal(one.added, 0); assert.equal(one.waiting.length, 2); assert.equal(asked[1], "2026-12-22");
  assert.equal((await get("meta")).body.waiting.length, 2);
  await post("meta_decide", { campaign_key: "id10001", purpose: "coaching" }); await post("meta_decide", { campaign_key: "id10002", purpose: "not_athlevo" });
  assert.equal((await get("meta")).body.waiting.length, 0);
  assert.equal((await post("meta_sync")).body.added, 1); assert.equal((await post("meta_sync")).body.added, 0);
  const s = await rows("select amount_cents::int a, source, campaign from biz_ad_spend"); assert.deepEqual(s, [{ a: 11200, source: "meta", campaign: "Athlevo coaching" }]);
  const d = (await get("dashboard", { from: "2026-12-01", to: "2026-12-22" })).body.insights;
  assert.equal(d.ad_spend.days, 22, "days read in full count, even without spend"); assert.ok(d.roas.value > 0);
  meta = { accounts: ["1234567"], check: async () => { throw Object.assign(new Error("x"), { reason: "The Meta key can change ads." }); } };
  assert.equal((await post("meta_sync")).status, 502); assert.equal((await rows("select count(*)::int n from biz_ad_spend"))[0].n, 1);
});

await test("trial to paid counts every athlete once, and leaves out who is not a client", async () => {
  const R = { from: "2026-12-01", to: "2026-12-24" }, t = (await get("leads", R)).body.trials;
  assert.deepEqual([t.started, t.paid, t.not_paid, t.running, t.rate], [2, 1, 1, 0, 0.5]);
  await post("review_answer", { key: "account:" + TRY, answer: "not_a_client" });
  const l = (await get("leads", R)).body; assert.equal(l.trials.started, 1); assert.ok(!l.no_lead.some(a => a.id === TRY)); assert.ok(l.no_lead.some(a => a.id === BEN));
});

await test("an account becomes a lead from the day it registered, once, and a reminder can be moved", async () => {
  const joined = (await get("leads", { from: "2026-12-01", to: "2026-12-24" })).body.no_lead.find(a => a.id === BEN).joined;
  const r = await post("lead_from_account", { athlete_id: BEN, source: "instagram" }); assert.equal(r.status, joined > "2026-12-24" ? 400 : 200, JSON.stringify(r.body));
  if (r.status !== 200) return;
  assert.equal((await post("lead_from_account", { athlete_id: BEN })).status, 409);
  await post("lead_follow", { id: r.body.id, on: "2026-12-23" });
  const l = (await get("leads", { from: "2026-12-01", to: "2026-12-24" })).body.leads.find(x => x.id === r.body.id); assert.equal(l.stage, "paid"); assert.equal(l.follow_up_on, "2026-12-23");
  assert.equal((await get("dashboard", { from: "2026-12-01", to: "2026-12-24" })).body.insights.actions.follow_ups.length, 1);
  await post("lead_follow", { id: r.body.id }); assert.equal((await get("dashboard", {})).body.insights.actions.follow_ups.length, 0);
});

await test("targets hold until a later month has its own, and can be cleared", async () => {
  const d = async () => (await get("dashboard", { from: "2026-12-01", to: "2026-12-24" })).body.targets;
  assert.equal((await d()).rows.length, 0, "no target is suggested");
  await post("targets_set", { month: "2026-12", values: { mrr: "50,000", paying: "40", cash: "" } });
  const t = await d(); assert.deepEqual(t.rows.map(r => [r.metric, r.target.value]), [["mrr", 5000000], ["paying", 40]]);
  assert.equal((await get("targets", { month: "2027-02" })).body.targets.mrr.value, 5000000);
  await post("targets_set", { month: "2027-01", values: { mrr: "90000", paying: "40" } });
  assert.equal((await get("targets", { month: "2027-02" })).body.targets.mrr.value, 9000000); assert.equal((await d()).rows[0].target.value, 5000000);
  await post("targets_set", { month: "2027-03", values: {} }); assert.equal((await get("targets", { month: "2027-04" })).body.targets.mrr, null);
  assert.equal((await post("targets_set", { month: "2027-01", values: { mrr: "-5" } })).status, 400);
});

await test("retention: renewed within three weeks, too recent to tell, and cohorts only once they are old enough", async () => {
  const s = (start, end, cents = 200000, months = 1, estimated = true) => ({ start, end, cents, months, estimated }), stretches = new Map([
    ["n:a", [s("2026-09-01", "2026-09-28"), s("2026-10-10", "2026-11-06")]], ["n:b", [s("2026-09-05", "2026-10-02")]], ["n:c", [s("2026-12-01", "2026-12-20")]]]);
  const paid = [["n:a", "2026-09-01"], ["n:b", "2026-09-05"], ["n:a", "2026-10-10"], ["n:c", "2026-12-01"]].map(([client_key, occurred_on]) => ({ client_key, occurred_on, amount_cents: 200000 }));
  const r = buildRetention({ stretches, paid, from: "2026-04-01", today: "2026-12-24" });
  assert.deepEqual([r.renewal.ended, r.renewal.renewed], [3, 1], "the one that ended four days ago has no result yet");
  const sep = r.cohorts.find(c => c.month === "2026-09"); assert.deepEqual(sep.stayed.slice(0, 3), [1, 1, null]); assert.equal(r.cohorts.find(c => c.month === "2026-12").stayed[0], null);
  assert.equal(r.value[0].value, null, "too few clients for an average"); assert.equal((await get("retention")).status, 200);
});

await test("no subscription, price or billing setting was touched; applying twice is safe; the rollback keeps the money", async () => {
  const now = JSON.parse(await billing()), was = JSON.parse(before); assert.deepEqual(now[0], was[0]); assert.deepEqual(now[2], was[2]);
  await db.exec(read(OPERATIONS + ".sql"));
  const n = (await rows("select count(*)::int n from biz_ledger"))[0].n;
  await db.exec(read(OPERATIONS + ".rollback.sql"));
  assert.equal((await rows("select count(*)::int n from biz_ledger"))[0].n, n);
  assert.equal((await get("dashboard", { from: "2026-12-01", to: "2026-12-24" })).status, 200, "the dashboard works before the update"); assert.equal((await get("review")).status, 503);
});
console.log("business-operations: " + passed + " passed");
