import assert from "node:assert/strict";
import { sendEmail } from "../lib/server/signupNotifications.js";

// A slow email service gets one more try, and that can never become two emails.
const env = { RESEND_API_KEY: "re_test" }, msg = { to: ["a@example.com"], subject: "s", html: "h", text: "t" };
const real = globalThis.fetch, quiet = console.error; let calls = [];
const run = async answers => { calls = []; globalThis.fetch = async (url, o) => { calls.push(o); const a = answers[calls.length - 1]; if (a instanceof Error) throw a; return { ok: a < 300, status: a }; };
  console.error = () => {}; try { return await sendEmail(msg, { env, idempotencyKey: "k1" }); } finally { globalThis.fetch = real; console.error = quiet; } };
const slow = Object.assign(new Error("slow"), { name: "AbortError" });
assert.deepEqual([await run([200]), calls.length], ["sent", 1]);
assert.deepEqual([await run([slow, 200]), calls.length], ["sent", 2]);
assert.equal(calls[0].body, calls[1].body); assert.deepEqual(calls.map(c => c.headers["Idempotency-Key"]), ["k1", "k1"]);
assert.deepEqual([await run([503, 200]), calls.length], ["sent", 2]);
assert.deepEqual([await run([slow, slow, 200]), calls.length], ["failed", 2], "never a third try");
assert.deepEqual([await run([422, 200]), calls.length], ["failed", 1], "a refusal is not repeated");
assert.equal(await sendEmail(msg, { env: {}, idempotencyKey: "k" }), "not_configured");
console.log("6 passed");
