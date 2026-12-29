// Business workspace: the arithmetic, the file reader, and what each role is shown. No database.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { buildDashboard, mrrOn, groupBy, prepaidOn, reconcile, nameEvents } from "../lib/server/business/metrics.js";
import { attributedRoas, fullyRead, unreadAccounts } from "../lib/server/business/adsDaily.js";
import { parseDay, parseMoney } from "../lib/server/business/importer.js";
import { isBusinessOwner } from "../lib/server/business/access.js";
import { certainFee, messageFee, whopFeeKey, whopPaymentRows, whopFeeTotal, makeWhopReader } from "../lib/server/business/whopSync.js";
import { makeCoachStudioHandler } from "../lib/server/coachStudio/endpoint.js";
import { buildBusinessMetrics } from "../lib/server/coachStudio/enrollments.js";
await import("../js/businessSheet.js");
const sheet = globalThis.AthlevoBusinessSheet;
let passed = 0;
const test = async (n, f) => { await f(); passed++; console.log("  ok  " + n); };
const TODAY = "2026-12-24";
let seq = 0;
const P = (key, billing_period, price_cents, period_start, period_end, x = {}) => ({ id: "p" + ++seq, origin: "enrollment", client_key: key, client_name: key, tier: "coaching", billing_period, price_cents, period_start, period_end, is_trial: false, status: "active", renewal_status: null, created_at: period_start, ...x });
const E = (key, kind, amount_cents, occurred_on, x = {}) => ({ id: "e" + ++seq, client_key: key, client_name: key, kind, amount_cents, occurred_on, category: "coaching", fee_cents: 0, tax_cents: 0, source: "import", ...x });
const dash = (periods, events = [], x = {}) => buildDashboard({ periods, events, adSpend: [], today: TODAY, from: "2026-12-01", to: TODAY, ...x });
const mrr = (list, day = TODAY) => mrrOn(groupBy(list, "client_key"), day, TODAY).cents;

await test("each billing period becomes a monthly amount; each client's own price is used", () => {
  assert.equal(mrr([P("a", "weekly", 59900, "2026-12-20", "2026-12-26")]), Math.round(59900 * 52 / 12));
  assert.equal(mrr([P("a", "monthly", 123400, "2026-12-01", "2026-12-31")]), 123400);
  assert.equal(mrr([P("a", "quarterly", 459900, "2026-11-01", "2027-01-31")]), 153300);
});
await test("trials, paused, closed, expired and free periods are not revenue; a client with two periods counts once", () => {
  const live = ["2026-12-01", "2026-12-31"];
  assert.equal(mrr([P("a", "monthly", 199900, ...live, { is_trial: true }), P("b", "monthly", 1, ...live, { status: "paused" }), P("c", "monthly", 1, ...live, { renewal_status: "paused" }), P("d", "monthly", 1, ...live, { status: "ended" }),
    P("e", "monthly", 1, "2026-10-01", "2026-10-31", { renewal_status: "renewed" }), P("f", "monthly", 0, ...live)]), 0);
  assert.equal(mrr([P("a", "monthly", 100000, "2026-11-25", "2026-12-24"), P("a", "monthly", 120000, "2026-12-20", "2027-01-19")]), 120000);
});
await test("a period without a price is counted as a client and reported, never as zero revenue in silence", () => {
  const m = dash([P("a", "monthly", null, "2026-12-01", "2026-12-31")]).metrics;
  assert.equal(m.paying_users.value, 1); assert.equal(m.mrr.unpriced, 1);
});
await test("the change in MRR adds up: new, returning, higher, lower and left", () => {
  const m = dash([P("new", "monthly", 100, "2026-12-05", "2027-01-04"), P("back", "monthly", 200, "2026-08-01", "2026-08-31"), P("back", "monthly", 200, "2026-12-10", "2027-01-09"),
    P("up", "monthly", 100, "2026-11-10", "2026-12-09"), P("up", "monthly", 150, "2026-12-10", "2027-01-09"), P("gone", "monthly", 500, "2026-11-10", "2026-12-09")]).movement;
  // "gone" ended 15 days ago: too early to say they left.
  assert.deepEqual([m.start, m.new, m.returning, m.expansion, m.between, m.churned, m.open_clients, m.end], [600, 100, 200, 50, -500, 0, 1, 450]);
  assert.equal(m.start + m.new + m.returning + m.between + m.expansion + m.contraction + m.churned, m.end);
});
await test("a late renewal is not a client lost and won back; three weeks without one is", () => {
  const late = [P("late", "monthly", 100, "2026-10-01", "2026-10-28"), P("late", "monthly", 100, "2026-11-10", "2026-12-07")], gone = P("gone", "monthly", 300, "2026-10-01", "2026-10-28");
  const at = (from, to) => dash([...late, gone], [], { from, to }).movement;
  const oct = at("2026-10-15", "2026-10-31"), nov = at("2026-11-01", "2026-11-30");
  assert.deepEqual([oct.churned, oct.churned_clients, oct.between, oct.left[0].name], [-300, 1, -100, "gone"]);
  assert.deepEqual([nov.returning, nov.returning_clients, nov.new_clients, nov.between, nov.end], [0, 0, 0, 100, 100]);
  // Someone who said they will not continue has left at once.
  assert.equal(dash([P("no", "monthly", 100, "2026-11-20", "2026-12-20", { renewal_status: "not_renewing" })]).movement.churned_clients, 1);
});
await test("prepaid shrinks day by day, excludes tax, and a full refund clears it", () => {
  const p = groupBy([P("a", "quarterly", 90000, "2026-12-01", "2027-02-28")], "client_key"), pay = E("a", "payment", 100800, "2026-12-01", { tax_cents: 10800 });
  assert.equal(prepaidOn([pay], p, "2026-12-10").cents, 80000);
  assert.equal(prepaidOn([pay], p, "2027-02-28").cents, 0);
  assert.equal(prepaidOn([pay, E("a", "refund", -100800, "2026-12-05", { tax_cents: -10800 })], p, "2026-12-10").cents, 0);
});
await test("a refund counts in the month it was returned; growth without a start is not available", () => {
  const d = dash([P("a", "monthly", 100, "2026-12-02", "2027-01-01")], [E("a", "payment", 1000, "2026-11-20"), E("a", "refund", -400, "2026-12-03")]);
  assert.equal(d.metrics.refunds.value, 400); assert.equal(d.metrics.cash_collected.value, 0);
  assert.equal(d.metrics.mrr_growth.value, null); assert.ok(d.metrics.mrr_growth.reason);
});
await test("a month that is not over shows no churn rate, and a cost over several days is marked as an estimate when split", () => {
  const d = dash([P("a", "monthly", 100, "2026-11-01", "2026-11-30")], [], { from: "2026-11-01", adSpend: [{ spent_from: "2026-10-31", spent_to: "2026-11-01", amount_cents: 1000, purpose: "coaching" }] });
  assert.equal(d.trend.at(-1).churn_rate, null); assert.equal(d.metrics.ad_spend.basis, "estimated"); assert.equal(d.metrics.ad_spend.value, 500);
});
await test("upcoming renewals leave out clients who are leaving or already renewed", () => {
  const r = dash([P("due", "monthly", 100, "2026-11-28", "2026-12-28"), P("leaves", "monthly", 100, "2026-11-28", "2026-12-28", { renewal_status: "not_renewing" }), P("paid", "monthly", 100, "2026-11-28", "2026-12-28"), P("paid", "monthly", 100, "2026-12-29", "2027-01-28")]);
  assert.deepEqual(r.renewals[0].clients.map(c => c.name), ["due"]);
  assert.equal(dash([P("late", "monthly", 100, "2026-11-20", "2026-12-20")]).awaiting.length, 1);
});
await test("Whop's 12% on top of the price is recognised in reconciliation, not called an overpayment", () => {
  const r = reconcile({ periods: [P("a", "monthly", 199900, "2026-12-01", "2026-12-31")], events: [E("a", "payment", 223888, "2026-12-01", { tax_cents: null })], today: TODAY });
  assert.equal(r.rows[0].state, "matched_with_tax");
});

await test("one payment for several periods and an early deposit are matched, only when the amounts fit exactly", () => {
  const three = [P("a", "monthly", 1000, "2026-12-01", "2026-12-28"), P("a", "monthly", 1000, "2026-12-29", "2027-01-25"), P("a", "monthly", 1200, "2027-01-26", "2027-02-22")];
  const pay = [E("a", "payment", 3200, "2026-12-01")], by = groupBy(three, "client_key");
  assert.deepEqual(reconcile({ periods: three, events: pay, today: "2027-03-01" }).summary, { matched: 3 });
  assert.equal(prepaidOn(pay, by, "2026-12-14").cents, 500 + 2200);
  assert.deepEqual(reconcile({ periods: three, events: [E("a", "payment", 1700, "2026-12-01")], today: "2027-03-01" }).summary, { no_payment: 2, over: 1 });
  const dep = [P("b", "quarterly", 12000, "2026-11-30", "2027-02-21")], rest = E("b", "payment", 9500, "2026-11-27");
  assert.deepEqual(reconcile({ periods: dep, events: [E("b", "payment", 2500, "2026-08-27"), rest], today: TODAY }).summary, { matched: 1 });
  const odd = reconcile({ periods: dep, events: [E("b", "payment", 2000, "2026-08-27"), rest], today: TODAY });
  assert.deepEqual([odd.summary, odd.unmatched.length], [{ short: 1 }, 1]);
});
await test("payments without a name go to the recorded clients who paid them, or stay without a name when that is not certain", () => {
  const w = x => E("n:website customer", "payment", 1998, "2026-10-26", { signup_id: x, source: "website" }), list = [P("a", "monthly", 1998, "2026-10-26", "2026-11-22"), P("b", "monthly", 1998, "2026-10-28", "2026-11-29")];
  const got = nameEvents([w("1"), w("2")], list);
  assert.deepEqual(got.map(e => e.client_key).sort(), ["a", "b"]);
  assert.deepEqual(reconcile({ periods: list, events: got, today: TODAY }).summary, { matched: 2 });
  assert.equal(nameEvents([w("1")], list)[0].client_key, "n:website customer", "two could have paid it");
  assert.equal(nameEvents([w("1"), w("2")], [list[0]])[0].client_key, "n:website customer", "one payer is unknown");
  assert.equal(nameEvents([w("1"), E("a", "payment", 1998, "2026-10-26")], [list[0]])[0].client_key, "n:website customer", "that client already paid");
});
await test("an ad account that is not connected keeps its later days unknown, and Meta's ROAS is not shown without it", () => {
  const on = [{ account_ref: "1", covered_from: "2026-01-01", covered_to: "2026-12-27" }], row = to => ({ platform: "meta", account_ref: "act_2", purpose: "coaching", spent_from: "2026-12-01", spent_to: to, amount_cents: 1 });
  const open = unreadAccounts([row("2026-12-23"), row("2026-12-24")], on);
  assert.deepEqual(open, [{ account_ref: "2", recorded_to: "2026-12-24" }]);
  assert.equal(fullyRead(on, open, "2026-12-27")[0].spent_to, "2026-12-24");
  assert.equal(fullyRead(on, unreadAccounts([row("2026-10-01")], on), "2026-12-27")[0].spent_to, "2026-12-27", "stopped long ago");
  assert.deepEqual(unreadAccounts([{ ...row("2026-12-24"), account_ref: "1" }, { ...row("2026-12-24"), purpose: "not_athlevo" }], on), []);
  assert.deepEqual(fullyRead([...on, { account_ref: "2", covered_from: null }], [], "2026-12-27"), []);
  assert.match(attributedRoas({}, {}, open).reason, /ending in 2/);
});

await test("dates and amounts are read exactly or refused", () => {
  assert.equal(parseDay("12/31/2026"), "2026-12-31"); assert.equal(parseDay("31/12/2026"), "2026-12-31");
  assert.deepEqual(parseDay("03/04/2026"), { ambiguous: true });
  assert.equal(parseDay("03/04/2026", "mdy"), "2026-03-04"); assert.equal(parseDay("03/04/2026", "dmy"), "2026-04-03");
  assert.equal(parseDay("2026-02-30"), null); assert.equal(parseDay("4 March 2026"), "2026-03-04"); assert.equal(parseDay("46022"), "2025-12-31");
  assert.equal(parseMoney("₱1,999.00"), 199900); assert.equal(parseMoney("(500)"), -50000); assert.equal(parseMoney("PHP 45.5"), 4550);
  for (const bad of ["1.999,00", "12,34", "abc", "", "1e5", "$20"]) assert.equal(parseMoney(bad), null, bad);
});

await test("CSV: quotes, commas, semicolons, blank lines and a title above the header", () => {
  const t = sheet.table(sheet.parseCsv('\uFEFFMy report\r\n\r\nDate,Client name,Amount\r\n2026-12-01,"Reyes, ""Ana""","1,999"\r\n\r\n2026-12-02,Ben,5\r\n'));
  assert.deepEqual(t.headers, ["Date", "Client name", "Amount"]); assert.deepEqual(t.rows.map(r => r.cells), [["2026-12-01", 'Reyes, "Ana"', "1,999"], ["2026-12-02", "Ben", "5"]]);
  assert.equal(t.rows[1].line, 6);
  assert.deepEqual(sheet.parseCsv("a;b\n1,5;2"), [["a", "b"], ["1,5", "2"]]);
});
await test("Meta's own export matches the columns, and its currency is carried", () => {
  const heads = ["Reporting starts", "Reporting ends", "Campaign name", "Campaign ID", "Amount spent (USD)", "Results"], m = sheet.guess("ad_spend", heads);
  assert.deepEqual([m.date, m.date_to, m.campaign, m.campaign_id, m.amount], [0, 1, 2, 3, 4]);
  assert.equal(sheet.toRows("ad_spend", { rows: [{ cells: ["2026-12-01", "2026-12-01", "X", "1", "5", ""] }] }, m)[0].currency, "USD");
});
function zip(files) {
  const out = [], dir = []; let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const n = Buffer.from(name), raw = Buffer.from(text), z = deflateRawSync(raw), l = Buffer.alloc(30), c = Buffer.alloc(46);
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(8, 8); l.writeUInt32LE(z.length, 18); l.writeUInt32LE(raw.length, 22); l.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(z.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    out.push(l, n, z); dir.push(c, n); at += 30 + n.length + z.length;
  }
  const d = Buffer.concat(dir), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(Object.keys(files).length, 8); e.writeUInt16LE(Object.keys(files).length, 10); e.writeUInt32LE(d.length, 12); e.writeUInt32LE(at, 16);
  const b = Buffer.concat([...out, d, e]); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
}
await test("Excel: shared text, date cells, gaps between columns, the first visible sheet", async () => {
  const rows = await sheet.parseXlsx(zip({
    "xl/workbook.xml": '<workbook><sheets><sheet name="old" sheetId="1" state="hidden" r:id="rId1"/><sheet name="Pay" sheetId="2" r:id="rId2"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>',
    "xl/sharedStrings.xml": "<sst><si><t>Date</t></si><si><t>Client &amp; co</t></si><si><r><t>Am</t></r><r><t>ount</t></r></si></sst>",
    "xl/styles.xml": '<styleSheet><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>',
    "xl/worksheets/sheet1.xml": "<worksheet/>",
    "xl/worksheets/sheet2.xml": '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="D1" t="s"><v>2</v></c></row><row r="9" hidden="1"/><row r="2"><c r="A2" s="1"><v>46380</v></c><c r="B2" t="inlineStr"><is><t>Ana</t></is></c><c r="C2"/><c r="D2"><f>1+1</f><v>1999.5</v></c></row></sheetData></worksheet>'
  }));
  assert.deepEqual(rows, [["Date", "Client & co", "", "Amount"], [], ["2026-12-24", "Ana", "", "1999.5"]]);
  await assert.rejects(sheet.parseXlsx(new ArrayBuffer(40)), /not an Excel/);
});

await test("Whop reader only ever sends GET requests, with its own key", async () => {
  const seen = [], env = { WHOP_REPORTING_API_KEY: "read-only", WHOP_COACHING_API_KEY: "billing", WHOP_ACCOUNT_ID: "biz_1", ATHLEVO_ENV: "production" };
  const r = makeWhopReader(env, async (url, init) => { seen.push([init.method, init.headers.Authorization, url]); return { ok: true, json: async () => ({ data: [], page_info: {} }) }; });
  await r.payments(); await r.fees("pay_1");
  assert.ok(seen.every(s => s[0] === "GET" && s[1] === "Bearer read-only"));
  assert.equal(whopPaymentRows({ id: "pay_1", paid_at: "2026-12-01", currency: "php" }, { subsByMembership: new Map(), today: TODAY }).unreadable, true);
  assert.equal(whopFeeTotal([]), null, "a missing fee is unknown, not free");
  assert.ok(seen[0][2].includes("/payments?account_id=biz_1&"));
  const mixed = makeWhopReader(env, async () => ({ ok: true, json: async () => ({ data: [{ id: "a", account_id: "biz_1" }, { id: "b", account_id: "biz_2" }], page_info: {} }) }));
  assert.deepEqual((await mixed.payments()).rows.map(p => p.id), ["a"], "another account's payments are never read in");
});
await test("a Whop payment in the format Whop really sends", () => {
  const php = amount => ({ amount, currency: "php", decimals: 2, display_decimals: 2 });
  const p = { id: "pay_x", account_id: "biz_1", currency: "php", status: "paid", paid_at: "2026-12-23T16:00:05.335Z", membership_id: "mem_1", total: php("2237.76"), subtotal: php("1998.00"), amount_after_fees: php("1784.01"),
    tax: { amount: php("239.76"), behavior: "exclusive", breakdown: [], charged_amount: php("239.76") }, refunded_amount: php("0.00"), refunded_at: null, customer_email: "Tester@Example.com", user: { id: "user_1", name: "Tester", username: "t" } };
  const ctx = { subsByMembership: new Map([["mem_1", { athlete_id: "ath" }]]), today: TODAY }, [row, ...more] = whopPaymentRows(p, ctx).rows;
  assert.equal(more.length, 0);
  assert.deepEqual([row.amount_cents, row.tax_cents, row.occurred_on, row.client_key, row.client_email, row.category], [223776, 23976, "2026-12-24", "a:ath", "tester@example.com", "coaching"]);
  assert.equal(whopPaymentRows({ ...p, refunded_amount: php("1000.00"), refunded_at: "2026-12-24T03:00:00Z" }, ctx).rows[1].amount_cents, -100000);
  assert.deepEqual(whopPaymentRows({ ...p, total: php("0.00") }, ctx), { rows: [] }, "a free trial start is not a payment");
  assert.equal(whopPaymentRows({ ...p, total: { amount: "34.84", currency: "usd" } }, ctx).unreadable, true, "never read dollars as pesos");
  assert.equal(whopPaymentRows({ ...p, total: null }, ctx).unreadable, true);
  const fee = (origin, amount) => ({ type: "x", origin, amount: { amount: "1", currency: "usd" }, settlement_amount: php(amount) });
  assert.equal(whopFeeTotal([fee("whop_processing_fee", "200.00"), fee("billing_percentage_fee", "13.99"), fee("sales_tax_remittance", "239.76")]), 21399, "tax passed on is not a fee");
  assert.equal(whopFeeTotal([fee("sales_tax_remittance", "239.76")]), null);
  const lines = [fee("whop_processing_fee", "200.00"), fee("billing_percentage_fee", "13.99")], tax = fee("sales_tax_remittance", "239.76");
  assert.equal(certainFee(p, [...lines, tax], 0), 21399, "the lines and the tax explain what is missing"); assert.equal(certainFee(p, lines, 0), 21399);
  assert.equal(certainFee(p, [lines[0]], 0), null, "a line is still missing: wait"); assert.equal(certainFee({ ...p, amount_after_fees: null }, lines, 1), null); assert.equal(certainFee({ ...p, amount_after_fees: null }, lines, 2), 21399);
  assert.equal(certainFee(p, [], 30), null, "no line is unknown, not free");
  const kc = { currency: "php", total: php("1999.00"), tax: { amount: php("0.00"), behavior: "inclusive" }, amount_after_fees: php("1845.18") };
  assert.equal(certainFee(kc, [fee("payment_processing_percentage_fee", "153.82")], 0), 15382); assert.equal(messageFee(kc), 15382); assert.equal(messageFee(p), 21399);
  for (const bad of [{ amount_after_fees: null }, { amount_after_fees: php("1999.00") }, { amount_after_fees: php("0.00") }, { tax: null }, { currency: "usd" }]) assert.equal(messageFee({ ...kc, ...bad }), null, JSON.stringify(bad));
  assert.equal(whopFeeKey({ WHOP_COACHING_API_KEY: "c" }), "c"); assert.equal(whopFeeKey({ WHOP_COACHING_API_KEY: "c", WHOP_REPORTING_API_KEY: "r" }), "r"); assert.equal(whopFeeKey({}), "");
});

await test("Coach Studio's own totals: a trial is neither revenue nor a lost client", () => {
  const ev = { attention: { level: "green" }, facts: {}, candidates: [], onboarding: null }, base = { tier: "coaching", billing_period: "monthly", status: "active", price_cents: 199900 };
  const mk = (id, e) => ({ id, enrollment: { athlete_id: id, ...base, ...e }, history: [{ athlete_id: id, ...base, ...e }], evaluation: ev });
  const m = buildBusinessMetrics({ athletes: [mk("t", { source: "whop", source_ref: "mem_1:trial", period_start: "2026-12-15", period_end: "2026-12-29" }), mk("u", { is_trial: true, period_start: "2026-11-20", period_end: "2026-12-04", renewal_status: "not_renewing" }),
    mk("p", { period_start: "2026-12-01", period_end: "2026-12-31" }), mk("r", { period_start: "2026-07-01", period_end: "2026-07-31", renewal_status: "renewed" })], payments: [], checkins: [], actions: [], today: TODAY, includeFinancial: true });
  assert.equal(m.mrr.value_cents, 199900); assert.equal(m.mrr.renewed_without_period, 1); assert.equal(m.churn_rate.value, null);
});

await test("the other administrator keeps Coach Studio and its billing details, without company totals or the Business page", async () => {
  const env = { BUSINESS_OWNER_USER_IDS: "founder", ATHLEVO_ENV: "production" };
  const today = new Date().toISOString().slice(0, 10), later = new Date(Date.now() + 20 * 864e5).toISOString().slice(0, 10);
  const role = { founder: "admin", other: "admin", coach: "coach" };
  const sbRead = async p => {
    const id = (/^profiles\?id=eq\.([a-z]+)&/.exec(p) || [])[1];
    if (id) return { ok: true, rows: [{ id, role: role[id], full_name: id }] };
    if (p.startsWith("coach_athlete_assignments")) return { ok: true, rows: [{ id: "x", coach_id: "coach", athlete_id: "ath", status: "active", permission_level: "read_write" }] };
    if (p.startsWith("profiles")) return { ok: true, rows: [{ id: "ath", role: "athlete", full_name: "Ath", email: "a@x.example" }] };
    if (p.startsWith("coaching_enrollments")) return { ok: true, rows: [{ id: "en", athlete_id: "ath", tier: "coaching", billing_period: "monthly", price_cents: 199900, status: "active", renewal_status: "upcoming", period_start: today, period_end: later, source: "manual" }] };
    return { ok: true, rows: [] };
  };
  const h = makeCoachStudioHandler({ sbRead, sbWrite: async () => ({ ok: true, rows: [] }), getUser: async t => ({ id: t }), env });
  const ask = async (who, op) => { let out; await h({ method: "GET", headers: { authorization: "Bearer " + who }, query: { op } }, { setHeader() {}, status() { return this; }, json(p) { out = p; } }); return out; };
  assert.equal((await ask("founder", "bootstrap")).me.business, true);
  assert.equal((await ask("other", "bootstrap")).me.business, undefined);
  assert.equal((await ask("other", "bootstrap")).me.role, "admin");
  for (const op of ["overview", "analytics"]) {
    assert.equal((await ask("founder", op)).metrics.mrr.value_cents, 199900);
    for (const who of ["other", "coach"]) for (const k of ["mrr", "cash_collected", "revenue_by_tier", "legacy_arrangements"]) assert.equal((await ask(who, op)).metrics[k], undefined, who + " " + op + " " + k);
  }
  assert.equal((await ask("other", "athletes")).athletes[0].enrollment.price_cents, 199900, "a client's own price stays visible to administrators");
  assert.equal((await ask("coach", "athletes")).athletes[0].enrollment.price_cents, undefined);
  assert.equal(isBusinessOwner("admin", "", { BUSINESS_OWNER_USER_IDS: "" }), false);
});
await test("the browser hides the page unless the server names the founder, and never caches it", () => {
  const src = readFileSync(new URL("../js/coachStudio.js", import.meta.url), "utf8"), biz = readFileSync(new URL("../js/coachStudioBusiness.js", import.meta.url), "utf8");
  assert.match(src, /n\.founder && !\(state\.boot && state\.boot\.me\.business\)/);
  assert.doesNotMatch(/var CACHEABLE = \{[^}]*\}/.exec(src)[0], /business/);
  assert.doesNotMatch(biz, /innerHTML|localStorage|sessionStorage/);
});
console.log(`business-metrics: ${passed} passed`);
