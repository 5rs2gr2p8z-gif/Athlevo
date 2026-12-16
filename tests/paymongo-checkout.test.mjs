// The Athlevo app is free: the old Athlevo Pro (₱597) checkout refuses every request and never
// reaches PayMongo or the database, whoever asks and whatever they send.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

process.env.SUPABASE_URL = "https://db.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-secret";
process.env.PAYMONGO_SECRET_KEY = "sk_live_secret";

const { default: handler, APP_IS_FREE } = await import("../lib/server/paymongoCheckoutEndpoint.js");

function response() {
  return {
    statusCode: 200, body: null, headers: {},
    setHeader(key, value) { this.headers[key] = value; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; }
  };
}

const calls = [];
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input) => { calls.push(String(input)); return new Response("{}", { status: 200 }); };

let n = 0;
for (const [label, req] of [
  ["signed-in athlete", { method: "POST", headers: { authorization: "Bearer athlete-token" }, body: {} }],
  ["anonymous", { method: "POST", headers: {}, body: { amount: 59700 } }],
  ["tampered body", { method: "POST", headers: { authorization: "Bearer x" }, body: { amount: 1, user_id: "attacker", product_id: "ATHLEVO_PRO_MONTHLY" } }]
]) {
  for (const env of ["production", "preview", undefined]) {
    if (env) process.env.VERCEL_ENV = env; else delete process.env.VERCEL_ENV;
    const res = response();
    await handler(req, res);
    assert.equal(res.statusCode, 410, `${label} (${env}) is refused`);
    assert.equal(res.body.code, "APP_IS_FREE");
    assert.ok(!("checkout_url" in res.body));
    n += 3;
  }
}
const get = response();
await handler({ method: "GET", headers: {} }, get);
assert.equal(get.statusCode, 405); n++;
assert.equal(calls.length, 0, "no Supabase or PayMongo call is ever made"); n++;
assert.match(APP_IS_FREE.error, /free/); n++;
globalThis.fetch = originalFetch;

const src = readFileSync("./lib/server/paymongoCheckoutEndpoint.js", "utf8");
assert.ok(!/createCheckoutSession|payment_transactions/.test(src.replace(/\/\*[\s\S]*?\*\//g, "")), "no checkout code remains"); n++;

// Paid coaching checkout is a different flow and stays.
const gateway = readFileSync("./api/providers/index.js", "utf8");
for (const action of ["plan_signup_checkout", "guided_signup_checkout", "coaching_signup_checkout"]) {
  assert.ok(gateway.includes(`action === "${action}"`), `${action} still routed`); n++;
}
console.log(`PayMongo checkout (app is free): ${n} assertions passed`);
