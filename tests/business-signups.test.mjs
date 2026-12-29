// Business: everyone who registered, what they paid and where they stand. No database, no network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeBusinessHandler } from "../lib/server/business/endpoint.js";
import { joinAccounts, makeAccountReader } from "../lib/server/business/accounts.js";
import { renewalsBetween } from "../lib/server/business/signups.js";
import { billingState } from "../lib/server/coachStudio/enrollments.js";
let passed = 0, seq = 0;
const test = async (n, f) => { await f(); passed++; console.log("  ok  " + n); };
const id = n => "00000000-0000-4000-8000-" + String(n).padStart(12, "0"), OWNER = id(1);
const prof = (n, full_name, x = {}) => ({ id: id(n), full_name, email: `u${n}@example.com`, role: n === 1 ? "admin" : "athlete", created_at: "2026-12-05T00:00:00Z", ...x });
const per = (n, name, cents, period_start, period_end, x = {}) => ({ id: id(1000 + ++seq), origin: "enrollment", client_key: n ? "a:" + id(n) : "n:" + name.toLowerCase(), client_name: name, tier: "coaching", billing_period: "monthly", price_cents: cents, period_start, period_end, is_trial: false, status: "active", renewal_status: null, voided_at: null, created_at: period_start + "T00:00:00Z", ...x });
const pay = (n, name, amount_cents, occurred_on, x = {}) => ({ id: id(1000 + ++seq), kind: "payment", client_key: n ? "a:" + id(n) : "n:" + name.toLowerCase(), client_name: name, amount_cents, occurred_on, category: "coaching", method: "gcash", fee_cents: null, tax_cents: null, reference: null, source: "manual", voided_at: null, created_at: occurred_on + "T00:00:00Z", ...x });
const sub = (n, status, x = {}) => ({ id: id(1000 + ++seq), athlete_id: id(n), status, kind: "trial", tier: "coaching", billing_period: "monthly", price_cents: 199900, created_at: "2026-12-28T13:00:00Z", first_paid_at: null, trial_started_at: null, cancel_at_period_end: false, ...x });

const tables = () => ({
  profiles: [prof(1, "Founder"), prof(2, "Eva Example"), prof(3, "geraldine"), prof(4, "Card Payer"), prof(5, "Trial Person"), prof(6, "Quarter Payer"), prof(7, "Old Client"), prof(8, "Test Account"), prof(9, "Old Visitor"), prof(10, "Closed Page")],
  biz_periods: [per(2, "Eva Example", 199900, "2026-12-30", "2027-01-29"), per(4, "Card Payer", 199900, "2026-12-10", "2027-01-09"), per(5, "Trial Person", 0, "2026-12-25", "2026-12-31", { is_trial: true }),
    per(6, "Quarter Payer", 459900, "2026-12-01", "2027-02-28", { billing_period: "quarterly" }), per(7, "Old Client", 200000, "2026-08-01", "2026-08-31"), per(0, "No Account", 250000, "2026-12-15", "2027-01-14", { origin: "import" }), per(0, "No Account", 250000, "2026-11-15", "2026-12-14", { origin: "import" })],
  biz_ledger: [pay(2, "Eva Example", 199900, "2026-12-28"), pay(4, "Card Payer", 223888, "2026-12-10", { method: "card", tax_cents: 23988, source: "whop" }), pay(6, "Quarter Payer", 459900, "2026-12-01"), pay(7, "Old Client", 200000, "2026-08-01"), pay(0, "No Account", 250000, "2026-12-14"), pay(0, "No Account", 250000, "2026-11-15")],
  coaching_subscriptions: [sub(2, "pending_checkout"), sub(3, "pending_checkout", { created_at: "2026-12-29T01:18:00Z" }), sub(4, "active", { kind: "direct", first_paid_at: "2026-12-10T03:00:00Z", current_period_end: "2027-01-10T03:00:00Z" }), sub(9, "pending_checkout", { created_at: "2026-09-01T00:00:00Z" }), sub(10, "expired", { created_at: "2026-12-27T00:00:00Z", ended_at: "2026-12-28T00:00:00Z" })],
  coach_athlete_assignments: [{ id: id(900), athlete_id: id(2), coach_id: OWNER, status: "active", assigned_at: "2026-12-28T14:00:00Z" }], biz_reviews: [{ id: id(901), item_key: "account:" + id(8), answer: "not_a_client" }],
  biz_ad_spend: [], biz_ad_campaigns: [], biz_ad_daily: [], biz_ad_accounts: [], biz_expenses: [], biz_targets: [], biz_leads: [], biz_lead_events: [], biz_sync_runs: [], biz_imports: [], biz_whop_held: [], plan_signups: [], payment_transactions: [], coaching_enrollments: [], whop_webhook_events: []
});
const LOGINS = [...tables().profiles.map(p => ({ id: p.id, email: p.email, name: null, created_at: p.id === id(3) ? "2026-12-29T01:08:00Z" : p.id === id(2) ? "2026-12-28T12:55:00Z" : p.created_at, confirmed: true })), { id: id(20), email: "new@example.com", name: "Never Opened", created_at: "2026-12-29T02:00:00Z", confirmed: false }];
function open(T = tables(), accounts = async () => LOGINS) {
  const writes = [];
  const sbRead = async path => {
    const [table, qs = ""] = path.split("?"), p = new URLSearchParams(qs);
    let rows = T[table]; assert.ok(rows, "unexpected table " + table);
    for (const [k, v] of p) { if (["select", "order", "limit", "offset"].includes(k)) continue; const [, op, x] = /^(eq|in|is)\.(.*)$/s.exec(v), list = op === "in" ? x.slice(1, -1).split(",") : [x]; rows = rows.filter(r => op === "is" ? r[k] == null : list.includes(String(r[k]))); }
    const at = Number(p.get("offset") || 0);
    return { ok: true, status: 200, rows: structuredClone(rows.slice(at, at + Number(p.get("limit") || 1e6))) };
  };
  const h = makeBusinessHandler({ env: { BUSINESS_OWNER_USER_IDS: OWNER, ADMIN_USER_IDS: OWNER, ATHLEVO_ENV: "production" }, now: () => "2026-12-29T04:00:00Z", getUser: async t => ({ id: t }), sbRead, sbWrite: async (...a) => { writes.push(a); return { ok: true, status: 200, rows: [{}] }; }, rpc: async () => 0, meta: () => null, accounts, logins: async () => new Map(LOGINS.map(a => [a.id, a.email])) });
  const get = async (op, q = {}, token = OWNER) => { let code, body; await h({ method: "GET", headers: { authorization: "Bearer " + token }, query: { op, ...q } }, { setHeader() {}, status(c) { code = c; return this; }, json(b) { body = b; } }); return { code, body }; };
  return Object.assign(get, { writes });
}
const DEC = { from: "2026-12-01", to: "2026-12-29" };
const rowsOf = async get => { const r = (await get("signups")).body; return { r, by: n => r.rows.find(x => x.id === id(n)) }; };

await test("everyone who registered is listed at once, paid or not, also before they open the app", async () => {
  const { r, by } = await rowsOf(open());
  assert.equal(r.complete, true); assert.deepEqual(r.rows.slice(0, 3).map(x => x.name), ["Never Opened", "geraldine", "Eva Example"]);
  assert.equal(by(20).status, "registered"); assert.equal(by(20).profile, false); assert.equal(by(20).payment, "none"); assert.equal(by(20).confirmed, false);
  assert.equal(by(1), undefined, "staff are not sign-ups"); assert.equal(by(8), undefined, "marked as not a client");
  assert.deepEqual(r.no_account.map(x => x.name), ["No Account"]);
});
await test("a GCash payer with an unfinished card page: the payment decides, the page is only listed", async () => {
  const { by } = await rowsOf(open()), e = by(2);
  assert.deepEqual([e.status, e.payment, e.paid_cents, e.paid_on, e.method, e.starts, e.ends, e.coach, e.mrr_cents, e.later_mrr_cents], ["scheduled", "paid", 199900, "2026-12-28", "gcash", "2026-12-30", "2027-01-29", "Founder", 0, 199900]);
  assert.equal(e.subscription.kind, "manual"); assert.equal(e.checkout.open, true); assert.equal(e.program.from, "plan");
});
await test("registered with an opened checkout and no payment: awaiting payment, no cash and no MRR", async () => {
  const get = open(), { by } = await rowsOf(get), l = by(3);
  assert.deepEqual([l.status, l.payment, l.paid_cents, l.mrr_cents, l.later_mrr_cents, l.registered_on, l.subscription], ["checkout", "awaiting", null, 0, 0, "2026-12-29", null]);
  assert.equal(l.program.from, "checkout");
  for (const figure of ["mrr", "cash", "paying", "starting", "sources"]) assert.ok(!JSON.stringify((await get("behind", { figure, ...DEC })).body).includes(id(3)), figure);
  assert.equal(by(9).status, "registered", "a page opened months ago is not someone about to pay"); assert.equal(by(10).payment, "awaiting", "closing the page does not make them paid");
});
await test("card, trial, quarterly and ended clients each show what they are", async () => {
  const { by } = await rowsOf(open());
  assert.deepEqual([by(4).status, by(4).subscription.kind, by(4).subscription.on, by(4).method], ["active", "automatic", "2027-01-10", "card"]);
  assert.deepEqual([by(5).status, by(5).payment, by(5).mrr_cents], ["trial", "trial", 0]);
  assert.deepEqual([by(6).status, by(6).paid_cents, by(6).mrr_cents, by(6).subscription.kind], ["active", 459900, 153300, "manual"]); assert.equal(by(7).status, "ended");
});
await test("one person's page holds every record and only their own", async () => {
  const get = open(), e = (await get("person", { id: id(2) })).body;
  assert.equal(e.payments.length, 1); assert.equal(e.periods.length, 1); assert.equal(e.periods[0].state, "scheduled");
  assert.deepEqual(e.timeline.map(t => t.kind), ["registered", "checkout", "coach", "paid", "scheduled", "expires"]);
  assert.equal((await get("person", { id: id(20) })).body.timeline.length, 1); assert.equal((await get("person", { id: id(99) })).code, 404); assert.equal((await get("person", { id: "x" })).code, 400);
  for (const op of ["signups", "person"]) assert.equal((await get(op, { id: id(2) }, id(2))).code, 403, op);
  assert.equal(get.writes.length, 0, "reading changes nothing");
});
await test("without the account list the page still works and says it is incomplete", async () => {
  const { r, by } = await rowsOf(open(tables(), async () => { throw new Error("down"); }));
  assert.equal(r.complete, false); assert.equal(by(20), undefined); assert.ok(by(2));
});
await test("automatic and by-hand revenue add up to MRR, athlete by athlete", async () => {
  const get = open(), d = (await get("dashboard", DEC)).body, s = d.split.renewal;
  assert.equal(s.automatic_cents, 199900); assert.equal(s.automatic_clients, 1); assert.equal(s.automatic_cents + s.manual_cents, d.metrics.mrr.value); assert.equal(s.automatic_clients + s.manual_clients, d.metrics.paying_users.value);
  const g = (await get("behind", { figure: "mrr", ...DEC })).body.groups; assert.equal(g[0].cents, s.automatic_cents); assert.equal(g[1].cents, s.manual_cents);
});
await test("the new record lists equal their figures", async () => {
  const get = open(), d = (await get("dashboard", DEC)).body, see = async (figure, q = DEC) => (await get("behind", { figure, ...q })).body, cents = r => r.groups.reduce((n, g) => n + g.cents, 0);
  const s = await see("sources"); assert.equal(s.total, d.metrics.cash_collected.value); assert.equal(cents(s), s.total); assert.equal(d.sources.reduce((n, g) => n + g.cents, 0), s.total);
  const m = await see("movement"); assert.equal(m.total, d.movement.end - d.movement.start); assert.equal(cents(m), m.total); assert.equal(d.movement.end, d.metrics.mrr.value);
  const r = await see("renewed"); assert.equal(r.total, 1); assert.equal(d.renewed.count, 1);
  const a = await see("ahead"); assert.equal(a.total, d.status.ahead.cents); assert.equal(cents(a), a.total);
  const g = await see("growth"); assert.equal(g.total, d.insights.cash_growth.value); assert.equal(g.groups[0].cents, d.metrics.cash_collected.value);
  assert.equal(d.insights.detail, undefined, "names behind averages are sent only when asked for");
});
await test("today at a glance", async () => {
  const p = (await open()("dashboard", DEC)).body.pulse;
  assert.deepEqual(p.registered, { today: 2, week: 3 }); assert.deepEqual([p.paid.today, p.paid.week, p.paid.week_cents], [0, 1, 199900]);
  assert.equal(p.starting.count, 1); assert.equal(p.awaiting.count, 2); assert.equal(p.renewed.count, 0);
});
await test("a renewal is a next paid plan within three weeks, once for each payment", () => {
  const a = per(1, "A", 200000, "2026-10-01", "2026-10-31"), b = per(1, "A", 200000, "2026-11-10", "2026-12-09"), c = per(2, "B", 100000, "2026-08-01", "2026-08-31"), d = per(2, "B", 100000, "2026-11-01", "2026-11-30");
  const q = [per(3, "C", 200000, "2026-10-01", "2026-10-28"), per(3, "C", 200000, "2026-10-29", "2026-11-25"), per(3, "C", 200000, "2026-11-26", "2026-12-23")];
  const events = [pay(1, "A", 200000, "2026-10-01"), pay(1, "A", 200000, "2026-11-08"), pay(2, "B", 100000, "2026-08-01"), pay(2, "B", 100000, "2026-11-01"), pay(3, "C", 600000, "2026-10-01")];
  const r = renewalsBetween({ periods: [a, b, c, d, ...q], events }, "2026-10-01", "2026-12-31");
  assert.deepEqual(r.map(x => [x.name, x.on, x.renewed]), [["A", "2026-11-08", true], ["B", "2026-11-01", false]]);
});
await test("two payments near one start: each pays its own plan, and both renewals count", async () => {
  const T = tables(), own = [per(9, "Old Visitor", 600000, "2026-11-08", "2026-12-07"), per(9, "Old Visitor", 600000, "2026-12-08", "2027-01-06"), per(9, "Old Visitor", 600000, "2027-01-07", "2027-02-05")];
  T.biz_periods.push(...own); T.biz_ledger.push(pay(9, "Old Visitor", 600000, "2026-11-08"), pay(9, "Old Visitor", 600000, "2026-12-06"), pay(9, "Old Visitor", 600000, "2026-12-20"));
  const get = open(T), r = (await rowsOf(get)).by(9); assert.deepEqual([r.paid_cents, r.paid_on, r.payments], [600000, "2026-12-06", 3]);
  const g = (await get("behind", { figure: "renewed", ...DEC })).body.groups[0].rows.filter(x => x.name === "Old Visitor"); assert.deepEqual(g.map(x => [x.date, x.amount_cents]), [["2026-12-20", 600000], ["2026-12-06", 600000]]);
  const s = (await get("behind", { figure: "repeat", ...DEC })).body, d = (await get("dashboard", DEC)).body; assert.equal(s.total, d.insights.returning_cash.value);
  if (s.total != null) assert.ok(Math.abs(s.groups[0].cents / (s.groups[0].cents + s.groups[1].cents) - s.total) < 1e-9);
});
await test("a part payment and a larger one later: the first payment is never taken for the next plan", () => {
  const periods = [per(1, "D", 1000000, "2026-01-26", "2026-04-19"), per(1, "D", 500000, "2026-04-20", "2026-05-17")], events = [pay(1, "D", 500000, "2026-01-26"), pay(1, "D", 1000000, "2026-03-02")];
  assert.deepEqual(renewalsBetween({ periods, events }, "2026-01-01", "2026-02-28"), []);
});
await test("a card client: the account's name, not the Whop username, and nobody is asked for a price Whop already charges", async () => {
  const T = tables(), p = T.biz_ledger.find(e => e.source === "whop"); p.client_name = "stony123"; T.biz_whop_held = [];
  const get = open(T), cash = JSON.stringify((await get("behind", { figure: "cash", ...DEC })).body); assert.ok(cash.includes("Card Payer")); assert.ok(!cash.includes("stony123"));
  const asks = (await get("review")).body.renewals.map(x => x.name); assert.ok(!asks.includes("Card Payer")); assert.ok(asks.includes("No Account"));
});
await test("Coach Studio's billing method comes from what is confirmed, not from an opened checkout", () => {
  const today = "2026-12-29", account = { billing_mode: "whop_managed" }, open_ = sub(2, "pending_checkout"), eva = { source: "manual", status: "active", period_start: "2026-12-30", period_end: "2027-01-29" };
  const e = billingState({ account, subscriptions: [open_], enrollments: [eva], today }); assert.equal(e.method, "manual"); assert.equal(e.state, "manual"); assert.equal(e.checkout.opened_on, "2026-12-28"); assert.equal(e.whop_mode, true);
  const l = billingState({ account, subscriptions: [open_], enrollments: [], today }); assert.equal(l.method, "none"); assert.equal(l.state, "unpaid");
  assert.equal(billingState({ account, subscriptions: [sub(4, "active", { first_paid_at: "2026-12-10T00:00:00Z" })], today }).method, "whop");
  assert.equal(billingState({ account, subscriptions: [sub(4, "expired", { first_paid_at: "2026-10-10T00:00:00Z" })], today }).method, "whop", "an ended paid subscription was still a card");
  assert.equal(billingState({ account: { billing_mode: "legacy_manual", legacy_protected: true }, today }).method, "manual");
  const js = readFileSync(new URL("../js/coachStudio.js", import.meta.url), "utf8"); assert.match(js, /b\.method === "manual" && !b\.whop_mode/, "the database refuses a renewal link while the account is in Whop mode");
});
await test("accounts are read page by page, and a broken answer is an error, not a short list", async () => {
  const asked = [], page = n => Array.from({ length: n }, (_, i) => ({ id: "u" + asked.length + "-" + i, email: "e", created_at: "2026-12-01T00:00:00Z" }));
  const reader = makeAccountReader(() => ({ url: "https://x", key: "k" }), { fetcher: async url => { asked.push(url); return { ok: true, json: async () => ({ users: page(asked.length === 1 ? 1000 : 3) }) }; } });
  assert.equal((await reader()).length, 1003); await reader(); assert.equal(asked.length, 2, "kept for a minute");
  await assert.rejects(makeAccountReader(() => ({ url: "https://x", key: "k" }), { fetcher: async () => ({ ok: false, status: 500 }) })());
  await assert.rejects(makeAccountReader(() => ({ url: "https://x", key: "k" }), { fetcher: async () => ({ ok: true, json: async () => ({}) }) })());
  assert.equal(joinAccounts([prof(2, "Ann")], [{ id: id(2), email: "a", name: null, created_at: "2026-12-01T05:00:00Z", confirmed: true }])[0].registered_at, "2026-12-01T05:00:00Z", "the day of the account, not of the profile");
});
console.log("business-signups: " + passed + " passed");
