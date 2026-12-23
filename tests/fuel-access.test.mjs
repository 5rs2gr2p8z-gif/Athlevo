/**
 * Fuel access: who gets in, how many photo scans, and that every guard refuses before any AI spend.
 * Run: node tests/fuel-access.test.mjs
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

process.env.SUPABASE_URL = "https://example.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test";
process.env.OPENAI_API_KEY = "openai-test";
const { resolveFuelAccess, takeFuelScan, fuelMode } = await import("../lib/server/fuelAccess.js");
const { createFuelHandlers } = await import("../lib/server/fuelEndpoint.js");
const { requestMealEstimate, liveFuelModel, VISION_MODELS } = await import("../lib/server/fuelVision.js");
const { AI_PRICES } = await import("../lib/server/aiUsage.js");

let passed = 0;
async function test(name, fn) { await fn(); passed += 1; console.log("PASS — " + name); }
console.warn = () => {};
const json = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => "" });
const NOW = new Date("2026-12-23T03:00:00Z");
const DAY = 86400000, iso = ms => new Date(NOW.getTime() + ms).toISOString();
const grant = (source, extra = {}) => ({ source, monthly_scans: null, starts_at: iso(-DAY), ends_at: null, ...extra });

function world({ grants = [], adult = true, used = 0, enrolled = [], subs = [], down = "" } = {}) {
  const w = { count: used, reads: [] };
  globalThis.fetch = async (input, init = {}) => {
    const u = String(input); w.reads.push(u);
    if (down && u.includes(down)) return json(500, {});
    if (u.includes("/fuel_entitlements")) return json(200, grants);
    if (u.includes("/fuel_preferences")) return json(200, adult ? [{ adult_confirmed_at: iso(-DAY) }] : []);
    if (u.includes("/coaching_enrollments")) return json(200, enrolled);
    if (u.includes("/coaching_subscriptions")) return json(200, subs);
    if (u.includes("/rpc/increment_rate_limit")) { w.count += 1; return json(200, { allowed: w.count <= JSON.parse(init.body).p_limit, current_count: w.count }); }
    if (u.includes("/ai_rate_limits")) {
      if (init.method === "PATCH") { w.count = JSON.parse(init.body).request_count; return json(200, [{}]); }
      return json(200, [{ request_count: w.count }]);
    }
    throw new Error("unexpected " + u);
  };
  return w;
}
const access = () => resolveFuelAccess("u1", { now: NOW });

await test("off is the default, whatever the account has, and reads nothing", async () => {
  delete process.env.FUEL_MODE;
  const w = world({ grants: [grant("pilot")] });
  assert.equal((await access()).allowed, false);
  assert.equal(w.reads.length, 0);
  assert.equal(fuelMode({ FUEL_MODE: "yes please" }), "off");
});

await test("pilot: only pilot accounts, not coaching members or paid plans", async () => {
  process.env.FUEL_MODE = "pilot";
  world({ grants: [grant("pilot")], used: 7 });
  const a = await access();
  assert.deepEqual([a.allowed, a.source, a.scans.limit, a.scans.remaining], [true, "pilot", 120, 113]);
  assert.equal(a.scans.resetsAt, "2026-12-31T16:00:00.000Z", "resets at midnight in the Philippines");
  world({ grants: [grant("plan")], enrolled: [{ id: 1 }] });
  assert.equal((await access()).reason, "not_included");
  world({ grants: [grant("pilot", { ends_at: iso(-1000) })] });
  assert.equal((await access()).allowed, false, "an ended grant gives nothing");
  world({ grants: [grant("pilot", { starts_at: iso(DAY) })] });
  assert.equal((await access()).allowed, false, "a future grant gives nothing yet");
});

await test("open: free, coaching and paid plan each get their own allowance, and they do not add up", async () => {
  process.env.FUEL_MODE = "open";
  world(); assert.deepEqual([(await access()).source, (await access()).scans.limit], ["free", 5]);
  world({ enrolled: [{ id: 1 }] }); assert.deepEqual([(await access()).source, (await access()).scans.limit], ["coaching", 120]);
  world({ subs: [{ id: 1 }], grants: [grant("plan")] }); assert.equal((await access()).scans.limit, 120);
  world({ grants: [grant("comp", { monthly_scans: 10 })] }); assert.equal((await access()).scans.limit, 10);
  process.env.FUEL_SCANS_FREE = "3"; world(); assert.equal((await access()).scans.limit, 3); delete process.env.FUEL_SCANS_FREE;
  const w = world(); await access();
  assert.ok(w.reads.some(u => /coaching_enrollments.*tier=in\.\(guided,coaching,performance\)/.test(u)), "the plan-only tier is not coaching");
});

await test("a failed read never opens Fuel", async () => {
  for (const down of ["/fuel_entitlements", "/fuel_preferences", "/ai_rate_limits", "/coaching_enrollments"]) {
    world({ grants: [grant("pilot")], down });
    assert.deepEqual([(await access()).allowed, (await access()).reason], [false, "unavailable"], down);
  }
});

await test("scans stop at the allowance, a refused scan is not counted, a released one comes back", async () => {
  const w = world({ used: 4 });
  const s = await takeFuelScan("u1", 5, { now: NOW });
  assert.deepEqual([s.allowed, s.scans.remaining], [true, 0]);
  const over = await takeFuelScan("u1", 5, { now: NOW });
  assert.equal(over.allowed, false); assert.equal(w.count, 5);
  await s.release(); assert.equal(w.count, 4);
  world({ down: "/rpc/" });
  assert.equal((await takeFuelScan("u1", 5, { now: NOW })).unavailable, true);
});

/* ── the endpoint: each guard refuses before the AI is called ── */
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 0x11, 8, 3, 0xc0, 5, 0, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]), Buffer.alloc(64, 1)]).toString("base64");
const answer = { is_food_photo: true, meal_name: "Adobo", items: [{ name: "Chicken adobo", quantity: 1, unit: "cup", estimated_grams: 200, calories: 400, carbs_g: 5, protein_g: 35, fat_g: 26, confidence: "low" }], assumptions: [], uncertainties: [] };
async function analyze(over = {}) {
  const log = { ai: 0, released: 0, finish: [] };
  const ok = { allowed: true, source: "pilot", adultConfirmed: true, scans: { used: 0, limit: 120 } };
  const h = createFuelHandlers({
    now: () => NOW, verifyToken: async () => ({ ok: true, user: { id: "u1" } }),
    requireAiConsent: async () => ({ allowed: true }), checkAiRateLimit: async () => ({ allowed: true }),
    resolveAccess: async () => ({ ...ok, ...over.access }),
    takeScan: async () => ({ allowed: true, scans: { remaining: 9 }, release: async () => { log.released += 1; }, ...over.scan }),
    beginAiCall: async a => { log.begin = a; return { allowed: true, finish: async o => log.finish.push(o), ...over.budget }; },
    callOpenAI: async a => { log.ai += 1; log.args = a; return over.ai ? over.ai() : { output_text: JSON.stringify(answer), usage: { input_tokens: 10, output_tokens: 5 } }; },
    ...over.deps
  });
  const r = { setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await h.analyzeMeal({ method: "POST", headers: { authorization: "Bearer t" }, body: { image: { mime: "image/jpeg", data: jpeg } } }, r);
  return { r, log };
}
for (const [name, over, code, status] of [
  ["no access", { access: { allowed: false, reason: "not_included" } }, "FUEL_LOCKED", 403],
  ["access check down", { access: { allowed: false, reason: "unavailable" } }, "FUEL_ACCESS_UNAVAILABLE", 503],
  ["18+ not confirmed", { access: { adultConfirmed: false } }, "FUEL_ADULT_REQUIRED", 403],
  ["request counter down", { deps: { checkAiRateLimit: async () => ({ allowed: false, unavailable: true }) } }, "ANALYSIS_PAUSED", 503],
  ["no scans left", { scan: { allowed: false } }, "FUEL_SCANS_USED", 429],
  ["scan counter down", { scan: { allowed: false, unavailable: true } }, "ANALYSIS_PAUSED", 503],
  ["spending limit reached", { budget: { allowed: false } }, "ANALYSIS_PAUSED", 503]
]) {
  await test(`${name}: refused as ${code}, no AI call`, async () => {
    const { r, log } = await analyze(over);
    assert.deepEqual([r.code, r.body.code, log.ai], [status, code, 0]);
    assert.equal(log.released, name === "spending limit reached" ? 1 : 0);
  });
}
await test("a good scan is counted, costed as required, and says how far off it may be", async () => {
  const { r, log } = await analyze();
  assert.equal(r.code, 200);
  assert.deepEqual([r.body.estimate, r.body.scans.remaining, log.released], [true, 9, 0]);
  assert.deepEqual([log.begin.required, log.begin.userId, log.begin.app], [true, "u1", "fuel"]);
  assert.equal(log.finish[0].usage.input_tokens, 10);
  assert.equal(r.body.suggestion.items[0].margin_pct, 50);
});
await test("a scan with no answer is given back; a cut-off answer still counts as money spent", async () => {
  let x = await analyze({ ai: () => { throw Object.assign(new Error("x"), { status: 500 }); } });
  assert.deepEqual([x.log.released, x.log.finish[0].charged], [1, false]);
  x = await analyze({ ai: () => { throw Object.assign(new Error("x"), { name: "AbortError" }); } });
  assert.deepEqual([x.log.released, x.log.finish[0].charged], [1, true]);
  x = await analyze({ ai: () => ({ output_text: "nope", usage: { input_tokens: 9, output_tokens: 9 } }) });
  assert.deepEqual([x.log.released, x.log.finish.length, x.r.body.code], [1, 1, "ANALYSIS_INVALID"]);
});

/* ── meals and status ── */
const run = async (handler, method, body, deps = {}) => {
  const h = createFuelHandlers({ now: () => NOW, verifyToken: async () => ({ ok: true, user: { id: "u1" } }),
    db: { rpcSaveMeal: async () => "m1", readMeal: async () => ({ id: "m1" }), deleteMeal: async () => true }, ...deps });
  const r = { setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await h[handler]({ method, headers: { authorization: "Bearer t" }, body, query: {} }, r); return r;
};
const locked = { resolveAccess: async () => ({ allowed: false, reason: "not_included", adultConfirmed: false, source: null, scans: null }) };
const open = { resolveAccess: async () => ({ allowed: true, source: "pilot", adultConfirmed: true, scans: {} }) };
const id = "11111111-1111-4111-8111-111111111111";
const meal = { source: "manual", meal_name: "Rice", calories: 200, carbs_g: 44, protein_g: 4, fat_g: 0 };
await test("without access you cannot add or change meals, but you can always delete your own", async () => {
  assert.equal((await run("meals", "POST", { ...meal, local_date: "2026-12-23" }, locked)).body.code, "FUEL_LOCKED");
  assert.equal((await run("meals", "PATCH", { ...meal, id, local_date: "2026-12-23" }, locked)).body.code, "FUEL_LOCKED");
  assert.equal((await run("meals", "DELETE", { id }, locked)).code, 200);
});
await test("an old meal can be corrected; a new meal still has to be from the last week", async () => {
  assert.equal((await run("meals", "PATCH", { ...meal, id, local_date: "2026-10-01" }, open)).code, 200);
  assert.equal((await run("meals", "POST", { ...meal, local_date: "2026-10-01" }, open)).code, 400);
});
await test("status reports access, and 18+ is saved only on an explicit confirmation", async () => {
  assert.deepEqual((await run("status", "GET", null, locked)).body, { allowed: false, source: null, adult_confirmed: false, scans: null });
  let saved = 0;
  const minor = { resolveAccess: async () => ({ allowed: true, source: "pilot", adultConfirmed: false, scans: {} }), confirmAdult: async () => { saved += 1; return true; } };
  assert.equal((await run("status", "POST", {}, minor)).code, 400);
  assert.equal(saved, 0);
  assert.equal((await run("status", "POST", { confirm_adult: true }, minor)).body.adult_confirmed, true);
  assert.equal(saved, 1);
  await run("status", "POST", { confirm_adult: true }, { ...locked, confirmAdult: minor.confirmAdult });
  assert.equal(saved, 1, "a locked account saves nothing");
});

/* ── AI adapter ── */
await test("each provider gets its own request format and answers come back in one shape", async () => {
  const text = JSON.stringify(answer);
  const replies = {
    openai: { output_text: text, usage: { input_tokens: 10, input_tokens_details: { cached_tokens: 2 }, output_tokens: 5 } },
    anthropic: { content: [{ type: "thinking" }, { type: "text", text }], usage: { input_tokens: 8, cache_read_input_tokens: 2, output_tokens: 5 } },
    google: { steps: [{ type: "thought" }, { type: "model_output", content: [{ type: "text", text }] }], usage: { total_input_tokens: 10, total_cached_tokens: 2, total_output_tokens: 3, total_thought_tokens: 2 } }
  };
  for (const [model, provider] of Object.entries(VISION_MODELS)) {
    let sent;
    const out = await requestMealEstimate({ apiKey: "KEY", model, instructions: "RULES", note: "two cups", mime: "image/jpeg", base64: "QUJD", timeoutMs: 1000,
      fetchImpl: async (u, i) => { sent = i.body; assert.match(JSON.stringify(i.headers), /KEY/); assert.doesNotMatch(u, /KEY/); return json(200, replies[provider]); } });
    assert.equal(out.output_text, text, model);
    assert.deepEqual([out.usage.input_tokens, out.usage.input_tokens_details.cached_tokens, out.usage.output_tokens], [10, 2, 5], model);
    for (const part of ["RULES", "two cups", "QUJD", "is_food_photo", model]) assert.ok(sent.includes(part), `${model} request has ${part}`);
    assert.ok(AI_PRICES[model], model + " has a price");
  }
});
await test("the live app only uses OpenAI models, matching the consent text", () => {
  assert.equal(liveFuelModel({}), "gpt-5.5");
  assert.equal(liveFuelModel({ FUEL_ANALYSIS_MODEL: "gpt-6.1-terra" }), "gpt-6.1-terra");
  assert.equal(liveFuelModel({ FUEL_ANALYSIS_MODEL: "claude-haiku-5-5" }), "gpt-5.5");
});
await test("status is routed through the gateway, and nothing in Fuel writes to billing or coaching", () => {
  assert.match(readFileSync("vercel.json", "utf8"), /"\/api\/fuel\/status",\s*"destination": "\/api\/providers\?action=fuel_status"/);
  assert.match(readFileSync("api/providers/index.js", "utf8"), /action === "fuel_status"/);
  const src = readFileSync("lib/server/fuelAccess.js", "utf8");
  assert.doesNotMatch(src, /(coaching_\w+|subscriptions)[^\n]*method: "(POST|PATCH|DELETE)"/);
});
console.log(`\n${passed} passed`);
