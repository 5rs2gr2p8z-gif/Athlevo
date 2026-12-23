/**
 * AI cost log and spending limits: prices, settings, reserve/settle, refusal, and that every
 * AI call in the server goes through it.
 * Run: node tests/ai-usage-limits.test.mjs
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

process.env.SUPABASE_URL = "https://example.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test";
const A = await import("../lib/server/aiUsage.js");

let passed = 0;
async function test(name, fn) { await fn(); passed += 1; console.log("PASS — " + name); }
const json = (status, body) => ({ ok: status < 300, status, json: async () => body });
const realWarn = console.warn; let logs = []; console.warn = m => logs.push(String(m));

function ledger({ reserve = { allowed: true, id: "e1", spent: {} }, openai = () => json(200, { output_text: "hi", usage: { input_tokens: 1000, input_tokens_details: { cached_tokens: 200 }, output_tokens: 100 } }), down = false } = {}) {
  const calls = { reserve: [], settle: [], openai: 0 };
  globalThis.fetch = async (input, init) => {
    const u = String(input);
    if (u.includes("api.openai.com")) { calls.openai += 1; return openai(); }
    if (down) throw new Error("down");
    const kind = u.endsWith("ai_usage_reserve") ? "reserve" : "settle";
    calls[kind].push(JSON.parse(init.body));
    return json(200, kind === "reserve" ? reserve : true);
  };
  return calls;
}
const init = { method: "POST", body: JSON.stringify({ model: "gpt-5.5", input: "SECRET QUESTION" }) };

await test("cost uses input, cached input and output prices", () => {
  assert.equal(A.costMicros("gpt-5.5", { input: 1000, cached: 200, output: 100 }), 800 * 5 + 200 * 0.5 + 100 * 30);
  assert.ok(A.costMicros("some-new-model", { input: 1000, output: 1000 }) >= A.costMicros("gpt-5.5", { input: 1000, output: 1000 }), "an unlisted model is never treated as free");
});

await test("limits come from settings; Fuel has safe defaults and 0 stops spending", () => {
  assert.deepEqual(A.spendLimits("coach", {}), {});
  assert.deepEqual(A.spendLimits("fuel-analyze", {}), { feature_day: 3e6, feature_month: 25e6 });
  assert.deepEqual(A.spendLimits("fuel-analyze", { FUEL_AI_BUDGET_DAY_USD: "0", FUEL_AI_BUDGET_MONTH_USD: "abc", AI_BUDGET_MONTH_USD: "50" }),
    { global_month: 50e6, feature_day: 0, feature_month: 25e6 });
});

await test("a call reserves first, then records the real cost and tokens, and nothing about the content", async () => {
  const c = ledger();
  const r = await A.meteredOpenAI({ feature: "daily-brief", userId: "u1" }, init);
  assert.equal((await r.json()).output_text, "hi");
  assert.equal(c.reserve[0].p_user_id, "u1");
  assert.equal(c.settle[0].p_status, "ok");
  assert.equal(c.settle[0].p_cost_micros, 7100);
  assert.doesNotMatch(JSON.stringify([c.reserve, c.settle, logs]), /SECRET/);
});

await test("over a limit: the provider is never called", async () => {
  const c = ledger({ reserve: { allowed: false, blocked_by: "global_month", spent: {} } });
  await assert.rejects(A.meteredOpenAI({ feature: "coach" }, init), e => e instanceof A.AiBudgetError && e.status === 503);
  assert.equal(c.openai, 0);
});

await test("log unreachable: existing features carry on, a required call (Fuel) is refused", async () => {
  const c = ledger({ down: true });
  assert.equal((await A.meteredOpenAI({ feature: "coach" }, init)).ok, true);
  assert.equal(c.openai, 1);
  const f = await A.beginAiCall({ feature: "fuel-analyze", model: "gpt-5.5", required: true });
  assert.deepEqual([f.allowed, f.reason], [false, "unavailable"]);
});

await test("a refused request costs nothing; a timeout keeps the estimate", async () => {
  let c = ledger({ openai: () => json(500, { error: {} }) });
  assert.equal((await A.meteredOpenAI({ feature: "coach" }, init)).status, 500);
  assert.deepEqual([c.settle[0].p_status, c.settle[0].p_cost_micros], ["failed", 0]);
  c = ledger({ openai: () => { throw Object.assign(new Error("t"), { name: "AbortError" }); } });
  await assert.rejects(A.meteredOpenAI({ feature: "coach" }, init), { name: "AbortError" });
  assert.equal(c.settle[0].p_cost_micros, c.reserve[0].p_estimate_micros);
});

await test("a warning is logged from 80% of a shared limit", async () => {
  logs = []; process.env.AI_BUDGET_MONTH_USD = "10";
  ledger({ reserve: { allowed: true, id: "e1", spent: { global_month: 8.1e6 } } });
  await A.beginAiCall({ feature: "coach", model: "gpt-5.5" });
  delete process.env.AI_BUDGET_MONTH_USD;
  assert.ok(logs.some(l => /ai_budget_80_percent/.test(l)));
});

await test("the cost report is staff only and shows no account ids", async () => {
  process.env.ADMIN_USER_IDS = "boss";
  globalThis.fetch = async () => json(200, [{ day: "2026-12-23", app: "athlevo", feature: "coach", provider: "openai", model: "gpt-5.5", calls: 2, failed: 0, users: 1, input_tokens: 1, cached_input_tokens: 0, output_tokens: 1, cost_micros: 2500000, max_user_micros: 2500000, avg_latency_ms: 900 }]);
  const run = async id => { const r = { setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } }; await A.aiUsageReportHandler({ method: "GET", query: {} }, r, { authenticate: async () => id && { id } }); return r; };
  assert.equal((await run(null)).code, 401);
  assert.equal((await run("athlete")).code, 403);
  const ok = await run("boss");
  assert.equal(ok.body.total_usd, 2.5);
  assert.equal(ok.body.by_feature.coach.calls, 2);
  assert.doesNotMatch(JSON.stringify(ok.body), /user_id/);
});

await test("every AI provider call in the server is metered", () => {
  const files = []; const walk = d => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith(".js")) files.push(p); } };
  walk("api"); walk("lib/server");
  const direct = files.filter(f => /api\.openai\.com|api\.anthropic\.com|generativelanguage\.googleapis/.test(readFileSync(f, "utf8")));
  // fuelVision.js only builds the request; its one caller in the server records the cost.
  for (const f of direct.filter(x => !x.endsWith("fuelVision.js"))) assert.match(readFileSync(f, "utf8"), /beginAiCall/, f + " calls an AI provider without the usage log");
  const callers = files.filter(f => /requestMealEstimate/.test(readFileSync(f, "utf8")) && !f.endsWith("fuelVision.js"));
  assert.deepEqual(callers.map(f => f.split("/").pop()), ["fuelEndpoint.js"]);
  assert.match(readFileSync("lib/server/fuelEndpoint.js", "utf8"), /beginAiCall/);
});

console.warn = realWarn;
console.log(`\n${passed} passed`);
