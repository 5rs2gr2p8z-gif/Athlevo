// Business dashboard: every figure equals the records shown behind it, and one person is counted once. No database.
import assert from "node:assert/strict";
import { makeBusinessHandler, sameNames } from "../lib/server/business/endpoint.js";
let passed = 0;
const test = async (n, f) => { await f(); passed++; console.log("  ok  " + n); };
const id = n => "00000000-0000-4000-8000-" + String(n).padStart(12, "0"), OWNER = id(1);
let seq = 0;
const acct = (n, full_name) => ({ id: id(n), full_name, email: `u${n}@example.com`, role: n === 1 ? "admin" : "athlete", created_at: "2026-06-01T00:00:00Z" });
const per = (client_key, client_name, cents, period_start, period_end, x = {}) => ({ id: id(1000 + ++seq), origin: "import", client_key, client_name, tier: "coaching", billing_period: "monthly", price_cents: cents, period_start, period_end, is_trial: false, status: "active", renewal_status: null, dedupe_key: "p" + seq, voided_at: null, created_at: period_start + "T00:00:00Z", ...x });
const pay = (client_key, client_name, amount_cents, occurred_on, x = {}) => ({ id: id(1000 + ++seq), kind: "payment", client_key, client_name, amount_cents, occurred_on, category: "coaching", method: "gcash", fee_cents: null, tax_cents: null, reference: null, source: "manual", dedupe_key: "l" + seq, voided_at: null, created_at: occurred_on + "T00:00:00Z", ...x });
const ad = (key, name, day, cents) => ({ id: id(1000 + ++seq), account_ref: "11111", campaign_key: key, campaign: name, day, net_cents: cents, spend_cents: cents, impressions: 0, clicks: 0, link_clicks: 0, chats: 0, leads: 0, purchases: 0, purchase_value_cents: 0 });

function tables() {
  const a = "a:" + id(2), late = "a:" + id(3), next = "a:" + id(4);
  return {
    profiles: [acct(1, "Founder"), acct(2, "Ana Reyes"), acct(3, "Ben Cruz"), acct(4, "Carla Uy"), acct(5, "Dino Tan"), acct(6, "Sam Lee"), acct(7, "Sam Lee")],
    biz_periods: [per("n:ana reyes", "Ana Reyes", 199800, "2026-11-01", "2026-11-28"), per(a, "Ana Reyes", 199900, "2026-12-01", "2026-12-28", { origin: "enrollment", origin_id: id(900) }),
      per(late, "Ben Cruz", 200000, "2026-10-20", "2026-11-25"), per(late, "Ben Cruz", 200000, "2026-12-10", "2027-01-06"), per("n:gone one", "Gone One", 300000, "2026-10-20", "2026-11-16"),
      per(next, "Carla Uy", 450000, "2027-01-04", "2027-03-28", { billing_period: "quarterly" }), per("n:no money", "No Money", 150000, "2026-12-05", "2027-01-01"), per("n:between now", "Between Now", 250000, "2026-11-23", "2026-12-20")],
    biz_ledger: [pay("n:ana reyes", "Ana Reyes", 199800, "2026-11-01"), pay(a, "Ana Reyes", 199900, "2026-12-01"), pay(late, "Ben Cruz", 200000, "2026-10-20"), pay(late, "Ben Cruz", 200000, "2026-12-10"), pay("n:gone one", "Gone One", 300000, "2026-10-20"),
      pay(next, "Carla Uy", 450000, "2026-12-22"), pay("n:between now", "Between Now", 250000, "2026-11-23"), pay("n:old one", "Old One", 100000, "2026-07-01")],
    biz_ad_campaigns: [{ id: id(800), campaign_key: "id1", campaign: "Coaching", account_ref: "11111", purpose: "coaching" }], biz_ad_spend: [], biz_ad_daily: [ad("id1", "Coaching", "2026-12-03", 1000000), ad("id1", "Coaching", "2026-12-20", 200000)],
    biz_ad_accounts: [{ id: id(801), account_ref: "11111", covered_from: "2026-01-01", covered_to: "2026-12-28", last_ok_at: "2026-12-28T00:00:00Z", waiting: [{ campaign_key: "id9", campaign: "New", account_ref: "11111", amount_cents: 12000 }] }],
    biz_expenses: [{ id: id(802), spent_on: "2026-12-01", category: "software", description: "Tools", amount_cents: 90000, voided_at: null }], biz_reviews: [], biz_targets: [], biz_leads: [], biz_sync_runs: [], biz_imports: [], biz_whop_held: [],
    plan_signups: [], payment_transactions: [], coaching_subscriptions: [], coaching_enrollments: [], coach_athlete_assignments: [{ id: id(803), athlete_id: id(4), coach_id: OWNER, status: "active" }], whop_webhook_events: []
  };
}
function open(T) {
  const sbRead = async path => {
    const [table, qs = ""] = path.split("?"), p = new URLSearchParams(qs);
    let rows = T[table];
    for (const [k, v] of p) { if (["select", "order", "limit", "offset"].includes(k)) continue; const [, op, x] = /^(eq|in|is)\.(.*)$/s.exec(v), list = op === "in" ? x.slice(1, -1).split(",") : [x]; rows = rows.filter(r => op === "is" ? r[k] == null : list.includes(String(r[k]))); }
    const at = Number(p.get("offset") || 0);
    return { ok: true, status: 200, rows: structuredClone(rows.slice(at, at + Number(p.get("limit") || 1e6))) };
  };
  const env = { BUSINESS_OWNER_USER_IDS: OWNER, ADMIN_USER_IDS: OWNER, ATHLEVO_ENV: "production", META_ADS_ACCESS_TOKEN: "t", META_AD_ACCOUNT_IDS: "11111" };
  const h = makeBusinessHandler({ env, now: () => "2026-12-28T04:00:00Z", getUser: async t => ({ id: t }), sbRead, sbWrite: async () => ({ ok: true, status: 200, rows: [{}] }), rpc: async () => 0, meta: () => ({ accounts: ["11111"] }) });
  return async (op, q = {}, token = OWNER) => { let code, body; await h({ method: "GET", headers: { authorization: "Bearer " + token }, query: { op, ...q } }, { setHeader() {}, status(c) { code = c; return this; }, json(b) { body = b; } }); return { code, body }; };
}
const DEC = { from: "2026-12-01", to: "2026-12-28" };

await test("each figure equals what its own records add up to", async () => {
  const get = open(tables()), d = (await get("dashboard", DEC)).body, m = d.metrics, x = d.insights;
  const want = { mrr: m.mrr.value, paying: m.paying_users.value, cash: m.cash_collected.value, starting: d.status.waiting.count, renewals: d.renewals.at(-1).count, between: d.awaiting.length, new_clients: x.new_clients.value, churn: x.churn.value, trials: m.active_trials.value,
    ad_spend: x.ad_spend.value, cac: x.cac.value, expenses: x.expenses.value, prepaid: m.prepaid.value, result: x.result.value };
  for (const [figure, value] of Object.entries(want)) {
    const r = await get("behind", { figure, ...DEC }); assert.equal(r.code, 200, figure);
    assert.equal(r.body.total, value, figure); assert.notEqual(value, undefined, figure);
    const cents = r.body.groups.reduce((n, g) => n + g.cents, 0), rows = r.body.groups.reduce((n, g) => n + g.rows.length, 0);
    if (["mrr", "cash", "ad_spend", "expenses", "prepaid", "result"].includes(figure)) assert.equal(cents, value, figure + " adds up");
    if (["paying", "renewals", "between", "new_clients", "trials"].includes(figure)) assert.equal(rows, value, figure + " adds up");
  }
  assert.equal(x.result.value, 199900 + 200000 + 450000 - 1200000 - 90000);
  assert.equal((await get("behind", { figure: "nothing" })).code, 400); assert.equal((await get("behind", { figure: "mrr" }, id(2))).code, 403);
});
await test("a plan without money, a paid plan that starts later and an ended plan are each kept apart", async () => {
  const d = (await open(tables())("dashboard", DEC)).body;
  assert.deepEqual(d.insights.actions.current_unpaid.map(y => y.name), ["No Money"]); assert.equal(d.metrics.paying_users.unpaid, 1); assert.equal(d.metrics.mrr.unpaid_cents, 150000);
  assert.deepEqual(d.insights.actions.starting.map(y => y.name), ["Carla Uy"]); assert.deepEqual(d.awaiting.map(y => y.name), ["Between Now"]);
  assert.ok(!d.coverage.without_terms.some(y => y.name === "Carla Uy"), "someone who paid for January has a price");
});
await test("churn counts the one who left, not the late renewal or the name that became an account", async () => {
  const get = open(tables()), c = (await get("dashboard", DEC)).body.insights.churn;
  assert.deepEqual([c.month, c.left, c.base], ["2026-11", 1, 2]);
  assert.deepEqual((await get("behind", { figure: "churn", ...DEC })).body.groups[0].rows.map(r => r.name), ["Gone One"]);
});
await test("a few undecided ad pesos are named and do not hide the cost figures; a larger sum does", async () => {
  const x = (await open(tables())("dashboard", DEC)).body.insights;
  assert.deepEqual(x.ad_spend.undecided, { campaigns: 1, cents: 12000 }); assert.equal(x.cac.value, 1200000 / x.new_clients.value);
  const T = tables(); T.biz_ad_accounts[0].waiting[0].amount_cents = 500000;
  const y = (await open(T)("dashboard", DEC)).body.insights; assert.equal(y.cac.value, null); assert.match(y.cac.reason, /1 campaign with ₱5,000 of spend/);
});
await test("an ad account that is not connected is named, and hides the cost figures only when it could change them", async () => {
  const typed = cents => { const T = tables(); T.biz_ad_accounts[0].waiting = []; T.biz_ad_campaigns.push({ id: id(804), campaign_key: "id2", campaign: "Other account", account_ref: "22222", purpose: "coaching" });
    T.biz_ad_spend.push({ id: id(805), spent_from: "2026-12-16", spent_to: "2026-12-25", platform: "meta", account_ref: "22222", campaign: "Other account", campaign_key: "id2", amount_cents: cents, purpose: "coaching", source: "import", voided_at: null }); return T; };
  const x = (await open(typed(50000))("dashboard", DEC)).body.insights;
  assert.deepEqual(x.ad_spend.unrecorded, [{ account_ref: "22222", recorded_to: "2026-12-25", days: 3, cents: 15000 }]); assert.equal(x.result.value, 849900 - 1250000 - 90000);
  // Scaled up on its last day: the recent rate counts, not the month's average.
  const T = typed(50000); T.biz_ad_spend[0].spent_to = "2026-12-24"; T.biz_ad_spend.push({ ...T.biz_ad_spend[0], id: id(806), spent_from: "2026-12-25", spent_to: "2026-12-25", amount_cents: 150000 });
  assert.equal((await open(T)("dashboard", DEC)).body.insights.ad_spend.unrecorded[0].cents, Math.round(150000 + 2 * 50000 / 9));
  const y = (await open(typed(1000000))("dashboard", DEC)).body.insights;
  assert.equal(y.cac.value, null); assert.match(y.cac.reason, /ending in 2222 has spend recorded only to 2026-12-25/); assert.match(y.result.reason, /ending in 2222 since 2026-12-25/);
});
await test("a name is joined to an account only when both are the only ones, and not after the founder said no", () => {
  const people = tables().profiles, rec = (client_key, client_name) => ({ client_key, client_name });
  assert.deepEqual([...sameNames([rec("n:ana reyes", "Ana  Reyes")], people).values()].map(j => j.athlete_id), [id(2)]);
  assert.equal(sameNames([rec("n:sam lee", "Sam Lee"), rec("n:ana", "Ana"), rec("a:" + id(2), "Ana Reyes")], people).size, 0);
  assert.equal(sameNames([rec("n:ana reyes", "Ana Reyes"), rec("e:other@example.com", "Ana Reyes")], people).size, 0);
  assert.equal(sameNames([rec("n:ana reyes", "Ana Reyes")], people, new Set([`same:n:ana reyes|a:${id(2)}`])).size, 0);
});
console.log("business-behind: " + passed + " passed");
