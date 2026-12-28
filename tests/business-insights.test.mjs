// Business dashboard: comparisons, missing records and the four answers. The figures themselves are in business-metrics.test.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildDashboard } from "../lib/server/business/metrics.js";
import { estimateClient, planMonths } from "../lib/server/business/estimates.js";
import { prepareImport } from "../lib/server/business/importer.js";
import { buildInsights, priorRange, coveredShare } from "../lib/server/business/insights.js";
let passed = 0;
const test = (n, f) => { f(); passed++; console.log("  ok  " + n); };
const TODAY = "2026-12-24";
let seq = 0;
const P = (key, cents, start, end, x = {}) => ({ id: "p" + ++seq, origin: "enrollment", client_key: key, client_name: key, tier: "coaching", billing_period: "monthly", price_cents: cents, period_start: start, period_end: end, is_trial: false, status: "active", renewal_status: null, created_at: start, ...x });
const E = (key, cents, day, x = {}) => ({ id: "e" + ++seq, client_key: key, client_name: key, kind: "payment", amount_cents: cents, occurred_on: day, category: "coaching", fee_cents: null, tax_cents: null, source: "import", ...x });
const AD = (cents, a, b, purpose = "coaching") => ({ spent_from: a, spent_to: b, amount_cents: cents, purpose });
function run({ periods = [], events = [], adSpend = [], expenses = [], leads = [], from = "2026-12-01", to = TODAY }) {
  const input = { periods, events, adSpend, expenses, today: TODAY }, dashboard = buildDashboard({ ...input, from, to }), before = JSON.stringify(dashboard);
  const out = buildInsights({ ...input, dashboard, leads });
  assert.equal(JSON.stringify(dashboard), before, "the recorded figures are never changed");
  return out;
}

test("each quick range is compared with the same days before it", () => {
  assert.deepEqual(priorRange("2026-12-01", "2026-12-24"), { from: "2026-11-01", to: "2026-11-24" });
  assert.deepEqual(priorRange("2026-11-01", "2026-11-30"), { from: "2026-10-01", to: "2026-10-31" });
  assert.deepEqual(priorRange("2026-10-01", "2026-12-24"), { from: "2026-07-01", to: "2026-09-24" });
  assert.deepEqual(priorRange("2026-01-01", "2026-12-24"), { from: "2025-01-01", to: "2025-12-24" });
  assert.deepEqual(priorRange("2026-12-10", "2026-12-16"), { from: "2026-12-03", to: "2026-12-09" });
});
test("cash growth needs complete earlier records", () => {
  const events = [E("a", 100, "2026-10-20"), E("a", 1000, "2026-11-05"), E("b", 9000, "2026-11-28"), E("a", 1500, "2026-12-05")];
  const x = run({ events });
  assert.equal(x.cash_growth.value, 0.5); assert.equal(x.answers.growing.state, "up");
  const early = run({ events: events.slice(1) });
  assert.equal(early.cash_growth.value, null); assert.equal(early.answers.growing.state, "unknown"); assert.equal(early.prior.comparable, false);
});
test("a client who paid without coaching dates makes MRR incomplete, and no MRR growth or churn is claimed", () => {
  const periods = [P("a", 200000, "2026-10-01", "2026-12-31")], events = [E("a", 1, "2026-09-30"), E("b", 300000, "2026-12-10")];
  const x = run({ periods, events });
  assert.deepEqual(x.recorded_only, { clients: 1, cents: 300000 }); assert.equal(x.mrr_change.value, null); assert.equal(x.paying_change.value, null);
  assert.equal(x.history.at(-1).unrecorded, 1); assert.equal(x.actions.no_dates[0].name, "b"); assert.equal(x.gaps["2026-12"], 1);
  assert.equal(run({ periods, events: [...events, E("b", 300000, "2026-10-31")] }).churn.value, null);
  const whole = run({ periods: [...periods, P("c", 100000, "2026-10-05", "2026-11-04")], events: events.slice(0, 1) });
  assert.equal(whole.recorded_only, null); assert.equal(whole.mrr_change.value, 0); assert.equal(whole.churn.value, 0.5); assert.equal(whole.answers.retaining.state, "known");
  assert.equal(whole.churn.basis, "actual");
  const rule = run({ periods: periods.map(p => ({ ...p, note: "Assumed 1 month." })), events: events.filter(e => e.client_key !== "b") }); assert.equal(rule.churn.basis, "estimated"); assert.ok(rule.churn.assumed > 0);
});
test("a month with no coaching dates is empty, not zero", () => {
  const h = run({ events: [E("a", 1, "2026-09-01")] }).history;
  assert.equal(h.length, 12); assert.equal(h.at(-1).mrr_cents, null); assert.equal(h[0].cash_cents, null); assert.equal(h.at(-2).cash_cents, 0);
});
test("missing advertising or expenses are never zero and never give a profit", () => {
  const events = [E("a", 100000, "2026-11-01"), E("a", 100000, "2026-12-02")];
  let x = run({ events });
  for (const k of ["ad_spend", "expenses", "cac", "result", "ltv", "ltv_cac"]) { assert.equal(x[k].value, null, k); assert.ok(x[k].reason, k); }
  assert.deepEqual(x.answers.profitable, { state: "unknown", lacking: ["advertising", "operating expenses"] });
  // Costs recorded for other dates only, or for the app, do not make these dates look free.
  x = run({ events, adSpend: [AD(5000, "2026-10-01", "2026-10-31"), AD(5000, "2026-12-01", "2026-12-24", "app")], expenses: [{ spent_on: "2026-10-03", amount_cents: 9 }] });
  assert.equal(x.ad_spend.value, null); assert.equal(x.expenses.value, null); assert.equal(x.result.value, null);
  x = run({ events, adSpend: [AD(5000, "2026-12-01", "2026-12-03")], expenses: [{ spent_on: "2026-12-03", amount_cents: 20000 }] });
  assert.equal(x.ad_spend.value, 5000); assert.equal(x.ad_spend.days, 3); assert.equal(x.result.value, null); assert.equal(x.cac.value, null);
  x = run({ events, adSpend: [AD(5000, "2026-12-01", "2026-12-24")], expenses: [{ spent_on: "2026-12-03", amount_cents: 20000 }] });
  assert.equal(x.result.value, 75000); assert.equal(x.result.basis, "estimated"); assert.equal(x.answers.profitable.state, "up");
  assert.equal(coveredShare([AD(1, "2026-11-20", "2026-12-06"), AD(1, "2026-12-05", "2026-12-12")], "2026-12-01", "2026-12-24"), 0.5);
});
test("new clients: first payment only, not in the first 90 days, nameless payments left out", () => {
  const events = [E("old", 1, "2026-01-01"), E("old", 1, "2026-12-01"), E("a", 1, "2026-12-02"), E("b", 1, "2026-11-02"), E("n:website customer", 1, "2026-12-03"), E("n:unidentified 2026 10 26", 1, "2026-12-04")];
  const x = run({ events, adSpend: [AD(5000, "2026-12-01", "2026-12-24")] });
  assert.deepEqual([x.new_clients.value, x.new_clients.prior, x.new_clients.nameless], [1, 1, 2]); assert.equal(x.cac.value, 5000);
  assert.equal(run({ events, from: "2026-02-01", to: "2026-02-28" }).new_clients.value, null);
});
test("second payment is counted within 100 days, for a large enough group", () => {
  const events = [E("start", 1, "2026-01-01")];
  for (let i = 0; i < 10; i++) events.push(E("c" + i, 1, "2026-06-01"));
  events.push(E("c0", 1, "2026-07-01"), E("c1", 1, "2026-12-01"));
  assert.deepEqual([run({ events }).second_payment.returned, run({ events }).second_payment.value], [1, 0.1]);
  assert.equal(run({ events: events.slice(0, 9) }).second_payment.value, null);
});
test("the action list: starting later, paid without an account", () => {
  const x = run({ periods: [P("jan", 1, "2027-01-04", "2027-02-03"), P("dates only", 1, "2027-01-04", "2027-02-03"), P("now", 1, "2026-12-01", "2026-12-31"), P("now", 1, "2027-01-01", "2027-01-31"), P("trial", 0, "2027-01-04", "2027-01-10", { is_trial: true })], events: [E("jan", 1, "2026-12-20")], leads: [{ id: "1", full_name: "L", paid_cents: 5, settled_at: null }, { id: "2", full_name: "M", paid_cents: null, settled_at: null }] });
  assert.deepEqual(x.actions.starting.map(p => p.name), ["jan"]); assert.deepEqual(x.actions.starting_unpaid.map(p => p.name), ["dates only"]); assert.deepEqual(x.actions.unlinked.map(l => l.name), ["L"]);
});
test("an amount maps to the plan length it usually bought", () => {
  assert.deepEqual([150000, 199800, 400000, 499800, 500000, 600000, 800000, 300000, 450000, 1000000].map(c => planMonths(c).months), [1, 1, 1, 1, 1, 1, 1, 3, 3, 3]);
  assert.equal(planMonths(1200000).sure, false); assert.equal(planMonths(400000).sure, true);
});
test("payments without dates: a part payment is one plan, a late payment keeps the client, the next payment ends the last", () => {
  const part = estimateClient([E("a", 200000, "2026-05-01"), E("a", 200000, "2026-05-10")]);
  assert.deepEqual(part.map(x => [x.start, x.end, x.monthly]), [["2026-05-01", "2026-05-28", 400000]]);
  const late = estimateClient([E("a", 150000, "2026-05-01"), E("a", 150000, "2026-06-10")]);
  assert.deepEqual(late.map(x => x.end), ["2026-06-09", "2026-07-07"]);
  const early = estimateClient([E("a", 1000000, "2026-04-27"), E("a", 1000000, "2026-06-01")]);
  assert.equal(early[0].end, "2026-05-31"); assert.equal(early[0].monthly, 1000000);
});
test("estimates stand beside the recorded figures and are marked, recorded dates win", () => {
  const events = [E("old", 100, "2026-01-01"), E("a", 1, "2026-11-30"), E("b", 200000, "2026-12-10")];
  const x = run({ periods: [P("a", 200000, "2026-12-01", "2026-12-31")], events });
  assert.equal(x.mrr_estimate.value, 400000); assert.equal(x.mrr_estimate.estimated_clients, 1); assert.equal(x.history.at(-1).mrr_cents, 200000); assert.equal(x.history.at(-1).estimate.value, 400000);
  assert.equal(run({ periods: [P("a", 200000, "2026-12-01", "2026-12-31")], events: events.slice(0, 2) }).mrr_estimate, null);
});
test("churn and client value are estimates, and need enough clients", () => {
  const events = [E("old", 100, "2026-01-01")];
  for (let i = 0; i < 20; i++) { events.push(E("c" + i, 150000, "2026-05-20")); if (i < 10) events.push(E("c" + i, 150000, "2026-06-20")); }
  const x = run({ events, adSpend: [AD(5000, "2026-12-01", "2026-12-24")] });
  assert.equal(x.ltv.value, 225000); assert.equal(x.ltv.basis, "estimated"); assert.equal(x.ltv_cac.value, null);
  const few = run({ events: events.slice(0, 9) }); assert.equal(few.ltv.value, null); assert.equal(few.churn.value, null); assert.ok(few.churn.reason);
  const july = run({ events, from: "2026-07-01", to: "2026-07-31" }); assert.equal(july.churn.basis, "estimated"); assert.deepEqual([july.churn.left, july.churn.open], [20, 30]);
});
test("Meta spend can be recorded with its 12% VAT", () => {
  const row = [{ campaign: "A", campaign_id: "123456", date: "2026-12-01", amount: "100.00" }], ctx = { order: null, today: TODAY, athletesByEmail: new Map(), linkedNames: new Map(), known: { keys: [], events: [], periods: [], spend: [] }, decisions: new Map([["id123456", "coaching"]]) };
  assert.equal(prepareImport("ad_spend", row, { ...ctx, vat: true }).results[0].value.amount_cents, 11200);
  assert.equal(prepareImport("ad_spend", row, ctx).results[0].value.amount_cents, 10000);
});
test("the page opens on this month and keeps the long tables in Reports", () => {
  const src = readFileSync(new URL("../js/coachStudioBusiness.js", import.meta.url), "utf8");
  assert.match(src, /range \? range\.key : "month"/); const page = src.slice(src.indexOf("async function pageDashboard"), src.indexOf("async function pageReports"));
  assert.ok(!page.includes("tableOf(")); assert.ok(page.includes("Recorded MRR") && page.includes("Cash collected"));
});
test("a bar shows its exact value on a click, a tap or the keyboard", () => {
  const src = readFileSync(new URL("../js/coachStudioBusiness.js", import.meta.url), "utf8"), part = src.slice(src.indexOf("function columns("), src.indexOf("function group("));
  for (const needed of ['addEventListener("click"', '"Enter"', "show(v)"]) assert.ok(part.includes(needed), needed);
  assert.ok(src.includes('"Cash collection growth"') && !src.includes('"Revenue growth"'));
});
console.log(passed + " passed");
