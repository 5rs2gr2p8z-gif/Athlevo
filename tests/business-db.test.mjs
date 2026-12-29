/*
 * The Business workspace end to end: the API, the importer and the database rules, on a real
 * (in-memory) PostgreSQL. Needs PGlite:
 *   PGLITE_DIR=/folder/with/node_modules node tests/business-db.test.mjs
 */
import assert from "node:assert/strict";
import { loadPGlite, openDb, postgrest, read, MIGRATION } from "./fixtures/business-db.mjs";
import { makeBusinessHandler } from "../lib/server/business/endpoint.js";

const PGlite = await loadPGlite();
if (!PGlite) { console.log("SKIP business-db: @electric-sql/pglite not available (set PGLITE_DIR)"); process.exit(0); }
let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log("  ok  " + name); };

const uid = n => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const FOUNDER = uid(1), ADMIN2 = uid(2), COACH = uid(3), ANA = uid(4), BEN = uid(5), CARL = uid(6), DINA = uid(7), EVE = uid(8);
const db = await openDb(PGlite);
const rows = async (q, p) => (await db.query(q, p)).rows;
await rows(`insert into auth.users(id,email) select x::uuid, x||'@t.example' from unnest($1::text[]) x`, [[FOUNDER, ADMIN2, COACH, ANA, BEN, CARL, DINA, EVE]]);
for (const [id, role, name] of [[FOUNDER, "admin", "Founder"], [ADMIN2, "admin", "Second Admin"], [COACH, "coach", "Coach"], [ANA, "athlete", "Ana Reyes"], [BEN, "athlete", "Ben Cruz"], [CARL, "athlete", "Carl Uy"], [DINA, "athlete", "Dina Lim"], [EVE, "athlete", "Eve Tan"]])
  await rows("insert into public.profiles(id,role,full_name,email) values ($1,$2,$3,$4)", [id, role, name, name.split(" ")[0].toLowerCase() + "@example.com"]);
for (const a of [ANA, BEN, CARL, DINA, EVE]) await rows("insert into public.coach_athlete_assignments(coach_id,athlete_id,status) values ($1,$2,'active') on conflict do nothing", [COACH, a]);
// Ana: weekly. Ben: a negotiated quarterly price. Carl: a Whop trial. Dina: ended and not renewing.
const enroll = (who, period, price, from, to, extra = {}) => rows(`insert into public.coaching_enrollments(athlete_id,tier,billing_period,price_cents,period_start,period_end,renewal_status,is_trial,created_at)
  values ($1,'coaching',$2,$3,$4,$5,$6,$7,$8)`, [who, period, price, from, to, extra.renewal || "upcoming", Boolean(extra.trial), extra.created || from + "T04:00:00Z"]);
await enroll(ANA, "weekly", 59900, "2026-12-20", "2026-12-26");
await enroll(BEN, "quarterly", 450000, "2026-11-01", "2027-01-31");
await enroll(CARL, "monthly", 0, "2026-12-15", "2026-12-29", { trial: true });
await enroll(DINA, "monthly", 199900, "2026-11-10", "2026-12-09", { renewal: "not_renewing" });
await rows(`insert into public.plan_signups(reference_number,provider,provider_payment_id,status,product_id,amount_cents,entitlement_days,payment_method_type,customer_name,customer_email,livemode,paid_at,paid_through)
  values ('ATH-1001','paymongo','pay_1001','paid','UNKNOWN',99900,30,'gcash','Web Buyer','buyer@example.com',true,'2026-12-10T03:00:00Z','2027-01-09T03:00:00Z')`);

const rest = postgrest(db);
const NOW = "2026-12-24T04:00:00Z";
const env = { BUSINESS_OWNER_USER_IDS: FOUNDER, ADMIN_USER_IDS: FOUNDER + "," + ADMIN2, ATHLEVO_ENV: "production" };
let whop = null;
const make = (e = env, r = rest) => makeBusinessHandler({ ...r, env: e, now: () => NOW, getUser: async t => t.startsWith("tok:") ? { id: t.slice(4) } : null, whop: () => whop });
const handler = make();
async function call(user, method, op, data, fn = handler) {
  let status, payload; const head = {};
  const res = { setHeader(k, v) { head[k] = v; }, status(c) { status = c; return this; }, json(p) { payload = p; return this; } };
  await fn({ method, headers: user ? { authorization: "Bearer tok:" + user } : {}, query: method === "GET" ? { op, ...data } : {}, body: method === "POST" ? { op, ...data } : undefined }, res);
  return { status, body: payload, head };
}
const get = (op, q) => call(FOUNDER, "GET", op, q), post = (op, b) => call(FOUNDER, "POST", op, b);
const DEC = { from: "2026-12-01", to: "2026-12-24" };
async function importRows(kind, list, extra = {}) {
  const p = await post("preview", { kind, rows: list, ...extra });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  const expected = p.body.counts.new + (extra.keep || []).length;
  return { preview: p.body, done: await post("import", { kind, rows: list, expected, file_name: "past.csv", ...extra }) };
}
const billing = async () => JSON.stringify([await rows("select * from public.coaching_enrollments order by id"), await rows("select * from public.plan_signups order by id"), await rows("select * from public.athlete_billing_accounts order by athlete_id"), await rows("select * from public.coaching_subscriptions order by id")]);
const before = await billing();

await test("only the founder gets in: signed out, athletes, coaches and the other administrator are refused on every operation", async () => {
  const ops = [["GET", ["dashboard", "records", "reconcile", "imports", "leads", "lead"]], ["POST", ["preview", "import", "undo_import", "void", "link_client", "ad_purpose", "whop_sync", "export", "lead_save", "lead_stage", "lead_note", "lead_link", "lead_delete", "expense_add"]]];
  for (const [method, list] of ops) for (const op of list) {
    assert.equal((await call(null, method, op)).status, 401);
    for (const who of [ANA, COACH, ADMIN2]) { const r = await call(who, method, op); assert.equal(r.status, 403, who + " " + op); assert.deepEqual(Object.keys(r.body), ["error"]); }
  }
  for (const bad of [{ ...env, BUSINESS_OWNER_USER_IDS: "" }, { ADMIN_USER_IDS: FOUNDER }]) assert.equal((await call(FOUNDER, "GET", "dashboard", DEC, make(bad))).status, 403, "no founder set means nobody");
  assert.equal((await call(COACH, "GET", "dashboard", DEC, make({ BUSINESS_OWNER_USER_IDS: COACH }))).status, 403, "a listed coach is still not an administrator");
  assert.match((await get("dashboard", DEC)).head["Cache-Control"], /no-store/);
});

await test("the browser roles cannot read a single financial table", async () => {
  for (const t of ["biz_ledger", "biz_periods", "biz_ad_spend", "biz_ad_campaigns", "biz_imports", "biz_sync_runs", "biz_audit_log", "biz_leads", "biz_lead_events", "biz_expenses"]) for (const role of ["anon", "authenticated"]) {
    assert.equal((await rows("select has_table_privilege($1,$2,'select') or has_table_privilege($1,$2,'insert') p", [role, "public." + t]))[0].p, false, role + " " + t);
    assert.equal((await rows("select relrowsecurity s from pg_class where oid=$1::regclass", ["public." + t]))[0].s, true);
  }
  for (const f of ["athlevo_biz_import(text,text,text,uuid,jsonb,integer)", "athlevo_biz_undo_import(uuid,uuid)", "athlevo_biz_mirror_periods()", "athlevo_biz_link_client(text,uuid)", "athlevo_biz_decide_campaigns(jsonb,uuid)", "athlevo_biz_lead_matches()", "athlevo_biz_link_lead(uuid,uuid,uuid,boolean,text,text,date,date)"])
    assert.equal((await rows("select has_function_privilege('authenticated',$1,'execute') p", ["public." + f]))[0].p, false, f);
});

await test("MRR: weekly, negotiated quarterly and a website payment; the trial and the client who left are out", async () => {
  const m = (await get("dashboard", DEC)).body.metrics;
  assert.equal(m.mrr.value, Math.round(59900 * 52 / 12) + 150000 + 99900);
  assert.equal(m.arr.value, m.mrr.value * 12);
  assert.equal(m.paying_users.value, 3);
  assert.equal(m.active_trials.value, 1);
  assert.equal(m.cancellations.value, 1);
  assert.equal(m.cash_collected.value, 99900, "only money actually recorded as received");
  const nov = (await get("dashboard", { from: "2026-11-01", to: "2026-11-30" })).body.metrics.mrr;
  assert.equal(nov.value, 150000 + 199900); assert.equal(nov.basis, "actual", "recorded in Coach Studio at the time");
  assert.equal(m.fees.value, null); assert.match(m.fees.reason, /fee/);
  assert.equal(m.net_cash.value, null, "net cash is not guessed without fees");
  assert.equal(m.cac.value, null); assert.equal(m.ltv.value, null);
});

const PAY = [
  { date: "2026-11-01", client_name: "Ben Cruz", client_email: "BEN@example.com", amount: "₱4,500.00", fee: "0", reference: "GC-900001", method: "GCash" },
  { date: "Dec 20, 2026", client_name: "Ana Reyes", client_email: "ana@example.com", amount: "599" },
  { date: "2026-12-10", client_name: "Web Buyer", client_email: "buyer@example.com", amount: "999" },
  { date: "2026-12-05", client_name: "Old Client", amount: "1,999", reference: "BPI-777001" },
  { date: "2026-12-08", client_name: "Old Client", amount: "-500", type: "refund" },
  { date: "someday", client_name: "Broken", amount: "abc" }];

await test("importing past payments: website money is recognised, a bad row is refused, prepaid cash stays out of MRR", async () => {
  const mrr = (await get("dashboard", DEC)).body.metrics.mrr.value;
  const { preview, done } = await importRows("payments", PAY);
  assert.deepEqual(preview.results.map(r => r.status), ["new", "new", "duplicate", "new", "new", "error"]);
  assert.equal(done.body.added, 4);
  const d = (await get("dashboard", { from: "2026-11-01", to: "2026-12-24" })).body;
  assert.equal(d.metrics.mrr.value, mrr, "cash never changes MRR");
  assert.equal(d.metrics.cash_collected.value, 450000 + 59900 + 99900 + 199900);
  assert.equal(d.metrics.refunds.value, 50000);
  // Ben paid 92 days and 38 are left after Dec 24; Ana 7 and 2; the buyer 31 and 16.
  assert.equal(d.metrics.prepaid.value, Math.round(450000 * 38 / 92) + Math.round(59900 * 2 / 7) + Math.round(99900 * 16 / 31));
  assert.equal(d.metrics.prepaid.unallocated, 1, "money with no period is reported, not spread");
});

await test("the same file twice, or renamed and reordered, adds nothing", async () => {
  const again = await importRows("payments", PAY);
  assert.equal(again.preview.counts.new, 0); assert.equal(again.done.status, 400);
  const mixed = await post("preview", { kind: "payments", rows: [...PAY].reverse() });
  assert.equal(mixed.body.counts.new, 0);
  assert.equal((await rows("select count(*)::int n from biz_ledger"))[0].n, 4);
  // Even two confirmations sent at the same moment.
  const one = [{ date: "2026-12-11", client_name: "Twice", amount: "100", reference: "RACE-0001" }];
  const [a, b] = await Promise.all([post("import", { kind: "payments", rows: one, expected: 1 }), post("import", { kind: "payments", rows: one, expected: 1 })]);
  assert.equal([a, b].filter(r => r.body.added === 1).length, 1);
  assert.equal((await rows("select count(*)::int n from biz_ledger where reference='RACE-0001'"))[0].n, 1);
});

await test("a preview that is out of date is not recorded", async () => {
  const r = await post("import", { kind: "payments", rows: [{ date: "2026-12-12", client_name: "Late", amount: "100" }], expected: 2 });
  assert.equal(r.status, 409);
});

await test("past periods keep negotiated prices; an overlap with Coach Studio is a conflict and changes nothing there", async () => {
  const list = [
    { client_name: "Ben Cruz", client_email: "ben@example.com", billing_period: "quarterly", price: "4500", period_start: "2026-11-01", period_end: "2027-01-31" },
    { client_name: "Ben Cruz", client_email: "ben@example.com", billing_period: "quarterly", price: "5000", period_start: "2026-11-15", period_end: "2027-02-14" },
    { client_name: "Ben Cruz", client_email: "ben@example.com", billing_period: "quarterly", price: "3900", period_start: "2026-08-01", period_end: "2026-10-31" },
    { client_name: "Old Client", billing_period: "monthly", price: "1999", period_start: "2026-12-05" },
    { client_name: "Yearly", billing_period: "monthly", price: "12000", period_start: "2026-01-01", period_end: "2026-12-31" }];
  const { preview, done } = await importRows("periods", list);
  assert.deepEqual(preview.results.map(r => r.status), ["duplicate", "conflict", "new", "new", "error"]);
  assert.equal(done.body.added, 2);
  const oct = (await get("dashboard", { from: "2026-08-01", to: "2026-10-31" })).body.metrics.mrr;
  assert.equal(oct.value, 130000); assert.equal(oct.basis, "historical", "entered after the fact, and says so");
  assert.equal(await billing(), before, "no existing client, price or billing record changed");
});

await test("reconciliation compares agreed prices with money received", async () => {
  const r = (await get("reconcile")).body, of = (n, s) => r.rows.find(x => x.name === n && x.period_start === s);
  assert.equal(of("Ben Cruz", "2026-11-01").state, "matched");
  assert.equal(of("Ben Cruz", "2026-08-01").state, "no_payment");
  assert.equal(of("Old Client", "2026-12-05").state, "short");
  assert.equal(of("Old Client", "2026-12-05").difference_cents, -50000);
  assert.ok(r.unlinked.some(u => u.name === "Old Client" && u.linkable));
});

await test("a client is linked to an account only by hand, and future rows follow", async () => {
  assert.equal((await post("link_client", { client_key: "n:old client", athlete_id: EVE })).body.linked, 3);
  const p = await post("preview", { kind: "payments", rows: [{ date: "2026-12-20", client_name: "Old Client", amount: "50" }] });
  assert.equal(p.body.results[0].matched, true);
});

await test("Meta spend: nothing is recorded for a campaign until it is confirmed; other businesses stay out", async () => {
  const list = [
    { date: "2026-12-19", campaign: "Athlevo Messages Campaign", campaign_id: "120001", amount: "1000" },
    { date: "2026-12-20", campaign: "Athlevo Messages Campaign", campaign_id: "120001", amount: "1500.50" },
    { date: "2026-12-20", campaign: "Fun Run Event", campaign_id: "120002", amount: "9000" },
    { date: "2026-12-20", campaign: "Condo Listing", campaign_id: "120003", amount: "7000" }];
  const first = await post("preview", { kind: "ad_spend", rows: list });
  assert.equal(first.body.counts.review, 4); assert.equal(first.body.counts.new, 0);
  assert.equal(first.body.campaigns.length, 3);
  const decisions = { id120001: "coaching", id120002: "not_athlevo" };
  const { preview, done } = await importRows("ad_spend", list, { decisions });
  assert.deepEqual(preview.results.map(r => r.status), ["new", "new", "excluded", "review"]);
  assert.equal(done.body.added, 2);
  assert.equal((await get("dashboard", DEC)).body.metrics.ad_spend.value, 250050);
  assert.equal((await rows("select count(*)::int n from biz_ad_spend where campaign <> 'Athlevo Messages Campaign'"))[0].n, 0);
  const next = await post("preview", { kind: "ad_spend", rows: list });
  assert.deepEqual(next.body.results.map(r => r.status), ["duplicate", "duplicate", "excluded", "review"], "decisions are remembered");
  // The database refuses an unconfirmed campaign even if the server asked.
  const row = { spent_from: "2026-12-01", spent_to: "2026-12-01", campaign: "Condo Listing", campaign_key: "id120003", amount_cents: 100, dedupe_key: "ad:id120003:x" };
  assert.equal((await rest.rpc("athlevo_biz_import", { p_kind: "ad_spend", p_origin: "file", p_file: null, p_actor: FOUNDER, p_rows: [row], p_row_count: 1 })).added, 0);
  assert.equal((await post("ad_purpose", { campaign_key: "id120001", purpose: "not_athlevo" })).status, 200);
  assert.equal((await get("dashboard", DEC)).body.metrics.ad_spend.value, 0, "excluding a campaign later stops counting it");
  await post("ad_purpose", { campaign_key: "id120001", purpose: "coaching" });
});

await test("Whop: read once, not again; money already entered by hand is not doubled; refunds and fees follow", async () => {
  assert.equal((await post("whop_sync")).body.code, "whop_off");
  const e = { ...env, WHOP_REPORTING_API_KEY: "test-reporting", WHOP_ACCOUNT_ID: "biz_test" }, h = make(e);
  await rows(`insert into public.athlete_billing_accounts(athlete_id,billing_mode) values ($1,'whop_managed') on conflict (athlete_id) do nothing`, [EVE]).catch(() => {});
  const pay = (id, total, extra = {}) => ({ id, total, tax_amount: null, currency: "php", paid_at: "2026-12-20T03:00:00Z", refunded_amount: 0, user: { email: "ana@example.com", name: "Ana" }, ...extra });
  const list = [pay("pay_A1", 599), pay("pay_B2", 2238.88, { paid_at: "2026-12-22T17:30:00Z", user: { email: "new@example.com", name: "New" } }), pay("pay_trial", 0), pay("pay_open", 599, { paid_at: null }), pay("pay_usd", 50, { currency: "usd" })];
  whop = { payments: async () => ({ rows: list, complete: true }), payment: async id => ({ id, currency: "php", total: 2238.88, amount_after_fees: 2171.38 }), fees: async id => id === "pay_B2" ? [{ amount: 60.5, currency: "php" }, { amount: 7, currency: "php" }] : [] };
  const sync = () => call(FOUNDER, "POST", "whop_sync", {}, h);
  const one = (await sync()).body;
  assert.deepEqual([one.added, one.already, one.unreadable, one.fees], [1, 1, 1, 1]);
  const b2 = (await rows("select *, occurred_on::text d from biz_ledger where reference='pay_B2'"))[0];
  assert.equal(b2.d, "2026-12-23", "a payment at 1:30 AM Manila belongs to that Manila day");
  assert.equal(Number(b2.fee_cents), 6750);
  assert.equal((await sync()).body.added, 0);
  list[1].refunded_amount = 1000; assert.equal((await sync()).body.added, 1);
  list[1].refunded_amount = 2238.88; assert.equal((await sync()).body.added, 1); assert.equal((await sync()).body.added, 0);
  assert.equal(Number((await rows("select sum(amount_cents)::int s from biz_ledger where reference='pay_B2'"))[0].s), 0, "two part refunds add up to the payment");
  whop = { payments: async () => { throw Object.assign(new Error("x"), { status: 401 }); } };
  const n = (await rows("select count(*)::int n from biz_ledger"))[0].n;
  assert.equal((await sync()).status, 502); assert.equal((await rows("select count(*)::int n from biz_ledger"))[0].n, n);
});

await test("records are never edited or deleted, only removed with a reason", async () => {
  await assert.rejects(rows("update biz_ledger set amount_cents = 1 where kind='payment'"), /cannot be edited/);
  await assert.rejects(rows("delete from biz_ledger"), /voided, not deleted/);
  await assert.rejects(rows("update biz_imports set added_count = 99"), /cannot be edited/);
  await assert.rejects(rows("delete from biz_audit_log"), /voided, not deleted/);
  const id = (await rows("select id from biz_ledger where reference='RACE-0001'"))[0].id;
  assert.equal((await post("void", { kind: "payments", id })).status, 400, "a reason is needed");
  assert.equal((await post("void", { kind: "payments", id, reason: "Test row" })).status, 200);
  assert.equal((await post("void", { kind: "payments", id, reason: "again" })).status, 404);
  await assert.rejects(rows("update biz_ledger set voided_at = null where id=$1", [id]), /cannot be restored/);
  const enr = (await rows("select id from biz_periods where origin='enrollment' limit 1"))[0].id;
  assert.equal((await post("void", { kind: "periods", id: enr, reason: "no" })).status, 404, "a Coach Studio period is not removed from here");
});

await test("undoing an import removes only its own rows, and the file can be imported again", async () => {
  const imp = (await get("imports")).body.imports.find(i => i.kind === "periods");
  assert.equal((await post("undo_import", { import_id: imp.id })).body.voided, 2);
  assert.equal((await post("undo_import", { import_id: imp.id })).status, 409);
  assert.equal((await rows("select count(*)::int n from biz_ledger where voided_at is null and source='import'"))[0].n, 4);
  const p = await post("preview", { kind: "periods", rows: [{ client_name: "Ben Cruz", client_email: "ben@example.com", billing_period: "quarterly", price: "3900", period_start: "2026-08-01", period_end: "2026-10-31" }] });
  assert.equal(p.body.counts.new, 1);
});

await test("an export cannot run as a formula, and is logged", async () => {
  await importRows("payments", [{ date: "2026-12-01", client_name: '=HYPERLINK("x")', amount: "10" }]);
  const r = (await post("export", { kind: "payments", ...DEC })).body;
  assert.ok(r.csv.includes(`"'=HYPERLINK(""x"")"`)); assert.ok(r.csv.includes(",-500.00,"));
  for (const kind of ["summary", "periods", "ad_spend"]) assert.equal((await post("export", { kind, ...DEC })).status, 200);
  assert.ok((await rows("select count(*)::int n from biz_audit_log where action='export'"))[0].n >= 4);
});

await test("a read that fails shows no numbers at all", async () => {
  const h = make(env, { ...rest, sbRead: async p => p.startsWith("plan_signups") ? { ok: false, status: 500, rows: [] } : rest.sbRead(p) });
  const r = await call(FOUNDER, "GET", "dashboard", DEC, h);
  assert.equal(r.status, 503); assert.equal(r.body.metrics, undefined);
});

await test("operating expenses are typed in once, counted on their day, and removed only with a reason", async () => {
  assert.equal((await get("dashboard", DEC)).body.metrics.expenses.value, null, "not shown as zero before the first one");
  const x = { spent_on: "2026-12-15", category: "software", description: "TrainingPeaks", amount: "\u20b11,250.50" };
  for (const bad of [{ spent_on: "2027-01-01" }, { spent_on: "" }, { category: "ads" }, { description: " " }, { amount: "0" }, { amount: "-5" }, { amount: "abc" }]) assert.equal((await post("expense_add", { ...x, ...bad })).status, 400, JSON.stringify(bad));
  const was = (await get("dashboard", DEC)).body.metrics;
  const id = (await post("expense_add", x)).body.id;
  assert.equal((await post("expense_add", x)).body.code, "possible_duplicate");
  assert.equal((await post("expense_add", { ...x, separate: true })).status, 200);
  await post("expense_add", { ...x, spent_on: "2026-11-30", amount: "99" });
  const m = (await get("dashboard", DEC)).body.metrics;
  assert.equal(m.expenses.value, 250100); assert.equal(m.mrr.value, was.mrr.value); assert.equal(m.cash_collected.value, was.cash_collected.value); assert.equal(m.ad_spend.value, was.ad_spend.value);
  assert.equal((await get("records", { kind: "expenses", ...DEC })).body.total, 2);
  assert.equal((await post("export", { kind: "expenses", ...DEC })).status, 200);
  await assert.rejects(rows("update biz_expenses set amount_cents = 1"), /cannot be edited/); await assert.rejects(rows("delete from biz_expenses"), /voided, not deleted/);
  assert.equal((await post("void", { kind: "expenses", id })).status, 400);
  assert.equal((await post("void", { kind: "expenses", id, reason: "Twice" })).status, 200);
  assert.equal((await get("dashboard", DEC)).body.metrics.expenses.value, 125050);
});

await test("more than one page of records is counted in full", async () => {
  const big = Array.from({ length: 1500 }, (_, i) => ({ date: "2025-06-15", client_name: "Bulk " + i, amount: "1", reference: "BULK-" + String(i).padStart(6, "0") }));
  assert.equal((await importRows("payments", big)).done.body.added, 1500);
  assert.equal((await get("dashboard", { from: "2025-06-01", to: "2025-06-30" })).body.metrics.cash_collected.value, 150000);
});

await test("deleting an account keeps the money and forgets the person", async () => {
  const money = () => rows("select sum(amount_cents)::int s, count(*)::int n from biz_ledger where voided_at is null").then(r => r[0]);
  const had = await money(), mrr = (await get("dashboard", DEC)).body.metrics.mrr.value;
  await rows("delete from auth.users where id=$1", [ANA]);
  assert.deepEqual(await money(), had);
  assert.equal((await get("dashboard", DEC)).body.metrics.mrr.value, mrr, "her period still counts in history");
  assert.equal((await rows("select count(*)::int n from biz_ledger where client_email ilike 'ana@%' or client_name ilike 'ana%'"))[0].n, 0);
  assert.equal((await rows("select count(*)::int n from biz_periods where client_name ilike 'ana%'"))[0].n, 0);
});

await test("before the update is applied the page says so; applying twice is safe; the rollback removes only Business tables", async () => {
  const empty = await openDb(PGlite, { business: false }), r = postgrest(empty);
  await empty.query("insert into auth.users(id,email) values ($1,'f@t')", [FOUNDER]); await empty.query("insert into public.profiles(id,role) values ($1,'admin')", [FOUNDER]);
  assert.equal((await call(FOUNDER, "GET", "dashboard", DEC, make(env, r))).body.code, "not_ready");
  const shape = async () => JSON.stringify([(await empty.query("select table_name,column_name from information_schema.columns where table_schema='public' order by 1,2")).rows, (await empty.query("select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' order by 1")).rows]);
  const was = await shape();
  await empty.exec(read(MIGRATION + ".sql")); await empty.exec(read(MIGRATION + ".sql"));
  const m = (await call(FOUNDER, "GET", "dashboard", DEC, make(env, r))).body.metrics;
  for (const k of ["mrr", "arr", "cash_collected", "paying_users", "ad_spend", "prepaid"]) { assert.equal(m[k].value, null, k + " is not shown as zero"); assert.ok(m[k].reason); }
  await empty.exec(read(MIGRATION + ".rollback.sql"));
  assert.equal(await shape(), was);
});
console.log(`business-db: ${passed} passed`);
