/**
 * Daily AI request cap: counts every hour of the day, every AI endpoint, and
 * keeps working through the legacy path. Fuel photo analysis fails closed.
 * Run: node tests/ai-daily-limit.test.mjs
 */
import assert from "node:assert/strict";

process.env.SUPABASE_URL = "https://example.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test";
const { checkAiRateLimit, dailyRequestLimit, rateLimitResponse } = await import("../lib/server/rateLimit.js");

let passed = 0;
async function test(name, fn) { await fn(); passed += 1; console.log("PASS — " + name); }

const realNow = Date.now;
const at = iso => { Date.now = () => Date.parse(iso); };
const json = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

/* A tiny ai_rate_limits table: the RPC and, when rpc is off, the legacy PostgREST path. */
function database({ rpc = true, down = false, readOnly = false } = {}) {
  const rows = new Map();
  globalThis.fetch = async (input, init = {}) => {
    if (down) throw new Error("down");
    const url = new URL(String(input));
    if (url.pathname.endsWith("/rpc/increment_rate_limit")) {
      if (!rpc) return json(404, {});
      const b = JSON.parse(init.body);
      const key = [b.p_user_id, b.p_endpoint, b.p_window_start].join("|");
      rows.set(key, (rows.get(key) || 0) + 1);
      return json(200, { allowed: rows.get(key) <= b.p_limit, current_count: rows.get(key) });
    }
    if (String(init.method || "GET") === "POST") {
      if (readOnly) return json(500, {});
      const b = JSON.parse(init.body);
      rows.set([b.user_id, b.endpoint, b.window_start].join("|"), b.request_count);
      return json(201, null);
    }
    const q = k => url.searchParams.get(k).replace(/^eq\./, "");
    const n = rows.get([q("user_id"), q("endpoint"), q("window_start")].join("|"));
    return json(200, n === undefined ? [] : [{ request_count: n }]);
  };
  return rows;
}
const hour = h => `2026-12-23T${String(h).padStart(2, "0")}:30:00Z`;

for (const rpc of [true, false]) {
  await test(`the 201st request of a day is refused, spread over many hours (${rpc ? "atomic" : "legacy"} path)`, async () => {
    database({ rpc });
    let allowed = 0, refused = null;
    for (let h = 5; h < 23 && !refused; h += 1) {
      at(hour(h));
      for (let i = 0; i < 20 && !refused; i += 1) {
        const r = await checkAiRateLimit("u1", "coach");
        if (r.allowed) allowed += 1; else refused = r;
      }
    }
    assert.equal(allowed, 200);
    assert.equal(refused.dailyCapHit, true);
    assert.ok(refused.retryAfterSeconds > 3600, "waits until the next UTC day");
  });
}

await test("requests to different AI endpoints share the one daily cap", async () => {
  database();
  process.env.AI_DAILY_REQUEST_LIMIT = "6";
  at(hour(9));
  for (const e of ["coach", "daily-brief", "memory-extract"]) {
    assert.equal((await checkAiRateLimit("u1", e)).allowed, true);
    assert.equal((await checkAiRateLimit("u1", e)).allowed, true);
  }
  assert.equal((await checkAiRateLimit("u1", "weekly-analysis")).dailyCapHit, true);
  assert.equal((await checkAiRateLimit("u2", "coach")).allowed, true, "another athlete is unaffected");
  at("2026-12-24T00:10:00Z");
  assert.equal((await checkAiRateLimit("u1", "coach")).allowed, true, "resets the next day");
  delete process.env.AI_DAILY_REQUEST_LIMIT;
});

await test("monthly allowance rows and non-AI rows are not counted towards the day", async () => {
  const rows = database();
  at("2026-12-23T00:20:00Z");
  rows.set("u1|free:coach_message|2026-12-23T00:00:00.000Z", 5000);
  assert.equal((await checkAiRateLimit("u1", "coach")).allowed, true);
});

await test("the hourly limit still applies first and does not use up the day", async () => {
  const rows = database();
  at(hour(9));
  for (let i = 0; i < 5; i += 1) assert.equal((await checkAiRateLimit("u1", "generate-plan")).allowed, true);
  const r = await checkAiRateLimit("u1", "generate-plan");
  assert.equal(r.allowed, false);
  assert.equal(r.dailyCapHit, undefined);
  assert.equal(rows.get("u1|daily:all-ai|2026-12-23T00:00:00.000Z"), 5);
});

await test("an invalid setting falls back to 200", async () => {
  for (const v of ["", "abc", "0", "-5", "10001", "1.5"]) assert.equal(dailyRequestLimit({ AI_DAILY_REQUEST_LIMIT: v }), 200);
  assert.equal(dailyRequestLimit({ AI_DAILY_REQUEST_LIMIT: "50" }), 50);
});

await test("counter down: existing AI features stay open, Fuel photo analysis fails closed", async () => {
  at(hour(9));
  database({ down: true });
  assert.equal((await checkAiRateLimit("u1", "coach")).allowed, true);
  const f = await checkAiRateLimit("u1", "fuel-analyze");
  assert.equal(f.allowed, false);
  assert.equal(f.unavailable, true);
  database({ rpc: false, readOnly: true });
  assert.equal((await checkAiRateLimit("u1", "fuel-analyze")).unavailable, true, "a count that cannot be saved is not a count");
  assert.equal((await checkAiRateLimit("u1", "coach")).allowed, true);
});

await test("long waits are described in hours", async () => {
  const res = { setHeader() {}, status() { return this; }, json(b) { this.body = b; return this; } };
  rateLimitResponse(res, { retryAfterSeconds: 7 * 3600 });
  assert.match(res.body.error, /about 7 hours/);
  rateLimitResponse(res, { retryAfterSeconds: 60 });
  assert.match(res.body.error, /about 1 minute\./);
});

Date.now = realNow;
console.log(`\n${passed} passed`);
