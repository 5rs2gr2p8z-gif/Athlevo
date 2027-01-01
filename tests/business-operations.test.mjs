/*
 * Review queue, Whop look-alikes, Meta reading, retention, trials and targets, on an in-memory PostgreSQL.
 *   PGLITE_DIR=/folder/with/node_modules node tests/business-operations.test.mjs
 */
import assert from "node:assert/strict";
import { loadPGlite, openDb, postgrest, read, OPERATIONS, ADS } from "./fixtures/business-db.mjs";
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
    for (const op of ["review", "retention", "renewals", "coaches", "targets", "meta"]) assert.equal((await call(who, "GET", op)).status, code);
    for (const op of ["review_answer", "review_period", "merge_clients", "whop_held", "targets_set", "commission_set", "commission_settle", "meta_sync", "meta_decide", "lead_from_account", "lead_follow"]) assert.equal((await call(who, "POST", op, {})).status, code);
  }
  for (const t of ["biz_reviews", "biz_whop_held", "biz_targets"]) for (const role of ["anon", "authenticated"]) assert.equal((await rows("select has_table_privilege($1,$2,'select') x", [role, "public." + t]))[0].x, false);
});

await test("a payment without dates is asked about, with its usual length only as a hint", async () => {
  const r = await review(), c = r.dates.find(x => x.id === cara), o = r.dates.find(x => x.id === old);
  assert.deepEqual([c.usually, c.recent, o.usually, o.recent], [1, true, 3, false]);
  assert.equal((await rows("select count(*)::int n from biz_periods where client_key like 'n:%'"))[0].n, 0, "nothing is filled in by itself");
});

await test("renewals: answers are kept without changing anyone's billing", async () => {
  const at = async () => { const x = await get("renewals"); assert.equal(x.status, 200, JSON.stringify(x.body)); return x.body; }, r = await at(), ana = r.groups.expiring.find(x => x.name === "Ana Reyes") || r.groups.later.find(x => x.name === "Ana Reyes");
  assert.ok(ana, JSON.stringify(r.counts)); assert.ok(!Object.values(r.groups).flat().some(x => x.name === "Tria Lee"), "a trial is no renewal");
  const key = "contact:" + ana.key.slice(8);
  assert.equal((await post("review_answer", { key, answer: "renewal_price" })).status, 400);
  assert.equal((await post("review_answer", { key, answer: "correct" })).status, 200);
  assert.ok(Object.values((await at()).groups).flat().find(x => x.key === ana.key).contacted_on);
  assert.equal((await post("review_answer", { key, answer: "not_known" })).status, 200);
  assert.equal(Object.values((await at()).groups).flat().find(x => x.key === ana.key).contacted_on, null);
  assert.equal(await billing(), before);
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

const ACC = "1234567", ACC2 = "7654321";
await test("Meta: only GET, only an ads_read key, only pesos, every page, one key per account when needed", async () => {
  const seen = [], line = (id, day, spend, more = {}) => ({ campaign_id: id, campaign_name: "C" + id, spend, impressions: "100", clicks: "9", inline_link_clicks: "4", date_start: day, date_stop: day, ...more });
  const answers = (perms, currency = "PHP") => async (url, o) => { seen.push([o.method, url, o.headers.Authorization]); const u = new URL(url);
    const body = u.pathname.endsWith("/permissions") ? { data: perms.map(p => ({ permission: p, status: "granted" })) } : u.pathname.endsWith("/insights") ? (u.searchParams.get("after") ? { data: [line("22222", "2026-12-20", "5")] }
      : { data: [line("11111", "2026-12-20", "10.5", { actions: [{ action_type: "omni_purchase", value: "2" }, { action_type: "lead", value: "3" }, { action_type: "onsite_conversion.messaging_conversation_started_7d", value: "7" }], action_values: [{ action_type: "omni_purchase", value: "1998" }] })], paging: { next: "x", cursors: { after: "p2" } } }) : { currency, timezone_name: "Asia/Manila" };
    return { ok: true, json: async () => body }; };
  const env = { META_ADS_READ_TOKEN: "secret", META_ADS_READ_TOKEN_7654321: "other", META_ADS_ACCOUNT_IDS: "act_1234567,7654321" };
  const days = ["2026-12-01", "2026-12-20"];
  await assert.rejects(makeMetaReader(env, answers(["ads_read", "ads_management"])).daily(ACC, ...days)); await assert.rejects(makeMetaReader(env, answers([])).daily(ACC, ...days));
  await assert.rejects(makeMetaReader(env, answers(["ads_read"], "USD")).daily(ACC, ...days));
  const { rows: got } = await makeMetaReader(env, answers(["ads_read"])).daily(ACC, ...days);
  assert.equal(got.length, 2); assert.deepEqual([got[0].net_cents, got[0].spend_cents, got[0].chats, got[0].leads, got[0].purchases, got[0].purchase_value_cents, got[1].purchases], [1050, 1176, 7, 3, 2, 199800, 0]);
  assert.ok(seen.every(([m, u, k]) => m === "GET" && !u.includes("secret") && k === "Bearer secret"), "the key never goes in an address");
  seen.length = 0; await makeMetaReader(env, answers(["ads_read"])).daily(ACC2, "2026-01-01", "2026-12-20"); assert.ok(seen.every(x => x[2] === "Bearer other"));
  assert.equal(seen.filter(x => x[1].includes("insights") && !x[1].includes("after")).length, 12, "a year is read in parts");
});

const row = (id, day, net, more = {}) => ({ campaign_key: "id" + id, campaign: "Campaign " + id, day, net_cents: net, spend_cents: Math.round(net * 1.12), impressions: 100, clicks: 9, link_clicks: 4, chats: 2, leads: 1, purchases: 0, purchase_value_cents: 0, ...more });
const spendOf = async (from, to) => (await get("dashboard", { from, to })).body;
let asked = [], list = [];
await test("Meta: a new campaign waits, another business stays out, and a day is never counted twice", async () => {
  list = [row("10001", "2026-11-05", 10000), row("10001", "2026-12-20", 10000), row("10002", "2026-12-20", 90000)];
  meta = { accounts: [ACC], daily: async (a, from, to) => { asked = [from, to]; return { rows: list.filter(r => r.day >= from && r.day <= to), timezone: "Asia/Manila" }; } };
  // The same days were typed in before, as a monthly total.
  await rows("select athlevo_biz_decide_campaigns($1::jsonb,$2)", [JSON.stringify([{ campaign_key: "id10001", campaign: "Campaign 10001", account_ref: ACC, purpose: "coaching" }]), FOUNDER]);
  await rows("select athlevo_biz_import('ad_spend','file',null,$1,$2::jsonb,1)", [FOUNDER, JSON.stringify([{ spent_from: "2026-12-01", spent_to: "2026-12-20", platform: "meta", account_ref: ACC, campaign: "Campaign 10001", campaign_key: "id10001", campaign_ref: "10001", amount_cents: 99900, purpose: "coaching", dedupe_key: "ad:id10001:2026-12-01:2026-12-20" }])]);
  assert.equal((await spendOf("2026-12-01", "2026-12-24")).insights.ad_spend.value, 99900);
  const one = await post("meta_sync"); assert.equal(one.status, 200, JSON.stringify(one.body)); assert.deepEqual([one.body.stored, one.body.waiting], [2, 1]); assert.deepEqual(asked, ["2026-01-01", "2026-12-24"]);
  assert.equal((await rows("select count(*)::int n from biz_ad_daily where campaign_key='id10002'"))[0].n, 0, "an unreviewed campaign is not stored");
  let d = await spendOf("2026-12-01", "2026-12-24"); assert.equal(d.insights.ad_spend.value, 11200); assert.equal(d.ads.waiting, 1); assert.equal(d.insights.cac.value, null, "not complete while a campaign waits");
  assert.equal((await rows("select count(*)::int n from biz_ad_spend where voided_at is null"))[0].n, 1, "the earlier entry stays stored");
  await post("meta_decide", { campaign_key: "id10002", purpose: "not_athlevo" }); assert.equal((await get("meta")).body.waiting.length, 0);
  await post("meta_sync"); assert.equal(asked[0], "2026-11-26", "recent days are read again"); await post("meta_sync");
  d = await spendOf("2026-12-01", "2026-12-24"); assert.equal(d.insights.ad_spend.value, 11200); assert.equal(d.insights.ad_spend.days, 24); assert.ok(d.insights.roas.value > 0); assert.equal(d.ads.waiting, 0);
  assert.equal((await spendOf("2026-11-01", "2026-11-30")).insights.ad_spend.value, 11200);
});
await test("Meta: corrected days replace the old ones, and a campaign confirmed later gets its whole past", async () => {
  list[1] = row("10001", "2026-12-20", 12000); list.push(row("10003", "2026-03-02", 5000), row("10003", "2026-12-22", 5000));
  await post("meta_sync"); assert.equal((await spendOf("2026-12-01", "2026-12-24")).insights.ad_spend.value, 13440);
  await post("meta_decide", { campaign_key: "id10003", purpose: "coaching" }); await post("meta_sync"); assert.equal(asked[0], "2026-01-01");
  assert.equal((await spendOf("2026-03-01", "2026-03-31")).insights.ad_spend.value, 5600);
  const r = (await get("records", { kind: "ad_spend", from: "2026-12-01", to: "2026-12-24" })).body;
  assert.equal(r.rows.length, 0); assert.deepEqual([r.results.total.spend_cents, r.results.total.chats, r.results.campaigns.length, r.results.days[0].day], [19040, 4, 2, "2026-12-22"]);
  await post("ad_purpose", { campaign_key: "id10003", purpose: "not_athlevo" }); assert.equal((await spendOf("2026-12-01", "2026-12-24")).insights.ad_spend.value, 13440);
});
await test("ROAS from ads is Meta's own value over spend before VAT, a minimum when a value is unknown, and apart from revenue over ad spend", async () => {
  const day = (d, more) => row("10001", d, 10000, more), roas = async () => (await spendOf("2026-12-01", "2026-12-24")).insights;
  const was = list; list = [day("2026-12-10", {})]; await post("meta_sync"); assert.match((await roas()).meta_roas.reason, /no purchase/);
  list = [day("2026-12-10", { purchases: 1 })]; await post("meta_sync"); assert.match((await roas()).meta_roas.reason, /no value/);
  list = [day("2026-12-10", { purchases: 1, purchase_value_cents: 25000 })]; await post("meta_sync");
  let i = await roas(); assert.equal(i.meta_roas.value, 2.5); assert.equal(i.meta_roas.at_least, false); assert.notEqual(i.roas.value, i.meta_roas.value);
  list.push(day("2026-12-11", { purchases: 1 })); await post("meta_sync"); i = await roas(); assert.equal(i.meta_roas.value, 1.25); assert.equal(i.meta_roas.at_least, true); assert.equal(i.meta_roas.unpriced, 1);
  assert.equal((await spendOf("2025-11-01", "2025-11-30")).insights.meta_roas.value, null);
  list = was; await post("meta_sync");
});
await test("missing ad spend is never shown as zero, and a day read without spend is a real zero", async () => {
  assert.equal((await spendOf("2025-11-01", "2025-11-30")).insights.ad_spend.value, null);
  const d = await spendOf("2026-05-01", "2026-05-31"); assert.equal(d.insights.ad_spend.value, 0); assert.equal(d.insights.roas.value, null);
});
await test("Meta: a failure or a suspicious empty answer changes nothing, is reported, and one account does not stop the other", async () => {
  const kept = await rows("select campaign_key, day, spend_cents from biz_ad_daily order by 1,2"), fine = meta;
  meta = { accounts: [ACC], daily: async () => ({ rows: [], timezone: "Asia/Manila" }) }; assert.equal((await post("meta_sync")).status, 502);
  meta = { accounts: [ACC], daily: async () => { throw Object.assign(new Error("x"), { reason: "The Meta key can change ads." }); } };
  const bad = await post("meta_sync"); assert.equal(bad.status, 502); assert.match(bad.body.error, /4567: The Meta key can change ads/);
  assert.deepEqual(await rows("select campaign_key, day, spend_cents from biz_ad_daily order by 1,2"), kept);
  assert.match((await spendOf("2026-12-01", "2026-12-24")).ads.error, /can change ads/);
  meta = { accounts: [ACC, ACC2], daily: async (a, ...r) => { if (a === ACC2) throw Object.assign(new Error("x"), { status: 403 }); return fine.daily(a, ...r); } };
  assert.equal((await post("meta_sync")).status, 502);
  const acc = await rows("select account_ref, last_error, covered_to::text from biz_ad_accounts order by 1"); assert.equal(acc[0].last_error, null); assert.match(acc[1].last_error, /refused the key/); assert.equal(acc[1].covered_to, null);
  await rows("delete from biz_ad_accounts where account_ref=$1", [ACC2]); meta = fine; assert.equal((await post("meta_sync")).status, 200); assert.equal((await spendOf("2026-12-01", "2026-12-24")).ads.error, null);
});
await test("Meta: a new campaign whose ads are clear is sorted by itself with its whole past; an unclear one, or ads that cannot be read, wait", async () => {
  const fine = meta, was = list, ad = (key, text, id) => ({ campaign_key: key, page: "777", post: "777_" + id, text, buttons: ["MESSAGE_PAGE"], links: [] });
  list = [...was, row("10005", "2026-02-02", 10000), row("10005", "2026-12-23", 10000), row("10006", "2026-12-23", 20000)];
  meta = { ...fine, ads: async () => { throw new Error("down"); } }; const quiet = console.error; console.error = () => {};
  const held = await post("meta_sync"); console.error = quiet; assert.equal(held.status, 200, "the spend is still read"); assert.deepEqual([held.body.waiting, held.body.sorted], [2, 0]);
  meta = { ...fine, ads: async () => [ad("id10001", "Coaching. Message us", 1), ad("id10005", "Personalized coaching. Send us a message", 2), ad("id10006", "Congratulations to our finishers", 3)] };
  const before = (await spendOf("2026-12-01", "2026-12-24")).insights.ad_spend.value, r = await post("meta_sync"); assert.deepEqual([r.body.waiting, r.body.sorted], [1, 1]);
  let d = await spendOf("2026-12-01", "2026-12-24"); assert.equal(d.insights.ad_spend.value, before + 11200); assert.equal(d.ads.waiting, 1);
  await post("meta_sync"); assert.equal(asked[0], "2026-01-01"); assert.equal((await spendOf("2026-02-01", "2026-02-28")).insights.ad_spend.value, 11200);
  assert.deepEqual((await rows("select campaign_key, purpose, decided_by from biz_ad_campaigns where campaign_key in ('id10005','id10006')")), [{ campaign_key: "id10005", purpose: "coaching", decided_by: null }]);
  assert.match((await rows("select details->'decided'->0->>'why' w from biz_audit_log where details->>'by'='rule'"))[0].w, /offers coaching/);
  // The founder's own answer replaces the rule's and stays.
  await post("ad_purpose", { campaign_key: "id10005", purpose: "app" }); await post("meta_sync");
  assert.equal((await rows("select purpose from biz_ad_campaigns where campaign_key='id10005'"))[0].purpose, "app");
  await post("ad_purpose", { campaign_key: "id10005", purpose: "not_athlevo" }); await post("meta_decide", { campaign_key: "id10006", purpose: "not_athlevo" }); list = was; meta = fine; await post("meta_sync");
});
await test("the daily schedule needs its secret, starts only the Meta reading and returns no amounts", async () => {
  const cron = async (fn, secret) => { let status, body; await fn({ method: "GET", headers: secret ? { authorization: "Bearer " + secret } : {}, query: { op: "ads_cron" } }, { setHeader() {}, status(c) { status = c; return this; }, json(p) { body = p; return this; } }); return { status, body }; };
  const withCron = make({ ...base, META_ADS_READ_TOKEN: "t", META_ADS_ACCOUNT_IDS: ACC, CRON_SECRET: "s3" });
  for (const [fn, s] of [[withCron, null], [withCron, "wrong"], [on, ""], [on, "undefined"], [withCron, "tok:" + FOUNDER]]) assert.equal((await cron(fn, s)).status, 401);
  const r = await cron(withCron, "s3"); assert.equal(r.status, 200); assert.deepEqual(Object.keys(r.body).sort(), ["failed", "payments", "read", "stored"]);
  assert.ok((await cron(make({ ...base, CRON_SECRET: "s3" }), "s3")).body.skipped);
  assert.equal((await rows("select details->>'by' b from biz_audit_log where action='meta_sync' order by created_at desc, id limit 1"))[0].b, "schedule");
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

await test("commission: only a clear rate for a real coach is kept, old rates stay, and nobody is billed or paid", async () => {
  const was = await billing(), good = { coach_id: COACH, percent: "20", from: "2026-12-31" }, rates = async () => { const r = await get("coaches", { from: "2026-12-01", to: "2026-12-24" }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.rates; };
  assert.deepEqual(await rates(), [], "no rate is suggested");
  for (const b of [{ percent: "" }, { percent: "-5" }, { percent: "101" }, { percent: "20%" }, { from: "2026-12-30" }, { from: "" }, { from: "2029-01-01" }, { coach_id: ANA }, { coach_id: "x" }]) assert.equal((await post("commission_set", { ...good, ...b })).status, 400, JSON.stringify(b));
  assert.deepEqual(await rates(), []);
  for (const b of [good, { ...good, percent: "12.5", from: "2027-02-01", after_fees: true }, { ...good, percent: "25" }]) { const r = await post("commission_set", b); assert.equal(r.status, 200, JSON.stringify(r.body)); }
  assert.deepEqual((await rates()).map(r => [r.percent_bp, r.from, r.after_fees]), [[2500, "2026-12-31", false], [1250, "2027-02-01", true]]);
  assert.equal(await billing(), was); assert.equal((await rows("select count(*)::int n from biz_audit_log where action='commission_rate_set'"))[0].n, 3);
});

await test("commission: a month is approved and marked as paid only as it stands, each step is logged, and no payment changes", async () => {
  const D = uid(7); await rows("insert into auth.users(id,email) values ($1,'dina@example.com')", [D]); await rows("insert into public.profiles(id,role,full_name,email) values ($1,'athlete','Dina Roa','dina@example.com')", [D]);
  await rows("insert into public.coach_athlete_assignments(athlete_id,coach_id,status,assigned_at) values ($1,$2,'active','2027-01-01T00:00:00Z')", [D, COACH]).catch(e => { if (!/duplicate/.test(e.message)) throw e; });
  await rows("update public.coach_athlete_assignments set coach_id=$2 where athlete_id=$1", [D, COACH]);
  await enroll(D, "monthly", 199900, "2027-01-05", "2027-02-04"); await enroll(D, "monthly", 199900, "2027-02-04", "2027-03-06");
  let at = "2027-03-02T04:00:00Z"; const later = makeBusinessHandler({ ...rest, env: base, now: () => at, getUser: async t => ({ id: t.slice(4) }), whop: () => whop, meta: () => meta });
  const ask = (m, op, b) => call(FOUNDER, m, op, b, later), settleIt = b => ask("POST", "commission_settle", { coach_id: COACH, month: "2027-02", ...b });
  for (const on of ["2027-01-05", "2027-02-04"]) { const r = await ask("POST", "import", { kind: "payments", rows: [{ client_name: "Dina Roa", client_email: "dina@example.com", date: on, amount: 1999 }], manual: true, expected: 1 }); assert.equal(r.status, 200, JSON.stringify(r.body)); }
  assert.equal((await ask("POST", "commission_set", { coach_id: COACH, percent: "20", from: "2027-01-01" })).status, 200);
  const was = await billing(), ledger = JSON.stringify(await rows("select * from public.biz_ledger order by id")), page = async () => { const r = await ask("GET", "coaches", { from: "2027-01-01", to: "2027-02-28" }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.statements.find(s => s.month === "2027-02" && s.coach_id === COACH); };
  const s = await page(); assert.ok(s && s.open_cents > 0, JSON.stringify(s)); assert.equal(s.approved_cents, 0);
  assert.equal((await settleIt({ action: "approve", cents: s.open_cents + 1 })).status, 409); assert.equal((await settleIt({ action: "approve", cents: s.open_cents, month: "2027-03" })).status, 400);
  assert.equal((await settleIt({ action: "approve", cents: s.open_cents })).status, 200); assert.equal((await settleIt({ action: "approve", cents: s.open_cents })).status, 400, "not twice");
  const a = await page(); assert.deepEqual([a.open_cents, a.approved_cents, a.paid_cents], [0, s.open_cents, 0]); at = "2027-03-03T04:00:00Z";
  assert.equal((await settleIt({ action: "paid", settlement_id: a.settlements[0].id, paid_on: "2027-03-03" })).status, 200); const p = await page(); assert.deepEqual([p.approved_cents, p.paid_cents, p.earned_cents], [0, s.open_cents, s.earned_cents]);
  assert.equal(await billing(), was); assert.equal(JSON.stringify(await rows("select * from public.biz_ledger order by id")), ledger);
  assert.deepEqual((await rows("select action from biz_audit_log where action in ('commission_approve','commission_paid') order by action")).map(r => r.action), ["commission_approve", "commission_paid"]);
  await rows("update public.coach_studio_settings set value='{\"settlements\":[{\"id\":\"x\"}]}' where key='coach_commission_settled'"); assert.ok((await ask("GET", "coaches", { from: "2027-01-01", to: "2027-02-28" })).status >= 500, "an unreadable record stops, it is never forgotten"); await rows("delete from public.coach_studio_settings where key='coach_commission_settled'");
  for (const t of ["coaching_enrollments", "coach_athlete_assignments"]) await rows(`delete from public.${t} where athlete_id=$1`, [D]);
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
  await db.exec(read(ADS + ".sql"));
  const typed = (await rows("select count(*)::int n, sum(amount_cents)::bigint c from biz_ad_spend"))[0];
  await db.exec(read(ADS + ".rollback.sql"));
  assert.deepEqual((await rows("select count(*)::int n, sum(amount_cents)::bigint c from biz_ad_spend"))[0], typed, "costs recorded earlier stay");
  assert.equal((await spendOf("2026-12-01", "2026-12-24")).insights.ad_spend.value, 99900, "and count again"); assert.equal((await get("review")).status, 200); assert.equal((await get("meta")).status, 503);
  await db.exec(read(OPERATIONS + ".rollback.sql"));
  assert.equal((await rows("select count(*)::int n from biz_ledger"))[0].n, n);
  assert.equal((await get("dashboard", { from: "2026-12-01", to: "2026-12-24" })).status, 200, "the dashboard works before the update"); assert.equal((await get("review")).status, 503);
});
console.log("business-operations: " + passed + " passed");
