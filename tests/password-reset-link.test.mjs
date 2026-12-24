/**
 * A reset link must end on the new password form. Supabase usually fires PASSWORD_RECOVERY while
 * restoreSession() is still validating the session, so the form can already be open (Handled = true)
 * when restoreSession() reaches its recovery check. It must stop there, not route into the app.
 */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const start = html.indexOf("  // ── Password recovery intercept ──");
const end = html.indexOf("  // Authenticated → into the app, in BOTH browser", start);
assert.ok(start > 0 && end > start, "recovery intercept found in index.html");
const run = new Function("session", "window", "document", "setTimeout", "console",
  html.slice(start, end) + "\nreturn 'routes into the app';");

function visit({ session = { user: { id: "u" } }, intent, handled }) {
  const shown = {};
  const el = (id) => (shown[id] ||= { style: {}, textContent: "" });
  const timers = [];
  const win = { __athlevoRecoveryIntent: intent, __athlevoRecoveryHandled: handled };
  const result = run(session, win, { getElementById: el }, (f) => timers.push(f), { log() {} });
  return { result, shown, timers };
}

test("form already open: stay on it", () => {
  const v = visit({ intent: true, handled: true });
  assert.equal(v.result, false);
  assert.deepEqual(v.shown, {}, "the open form is not touched");
  assert.equal(v.timers.length, 0);
});

test("event still to come: wait for it, outside the app", () => {
  const v = visit({ intent: true, handled: false });
  assert.equal(v.result, false);
  assert.equal(v.shown.authModal.style.display, "flex");
  assert.equal(v.timers.length, 1);
});

test("an ordinary signed-in visit still opens the app", () => {
  assert.equal(visit({ intent: false, handled: false }).result, "routes into the app");
});

test("a finished reset lets the next login route into the app", () => {
  const done = html.slice(html.indexOf("async function doResetPassword()"), html.indexOf("Password updated. You can now log in."));
  assert.match(done, /window\.__athlevoRecoveryIntent = false;/);
});
