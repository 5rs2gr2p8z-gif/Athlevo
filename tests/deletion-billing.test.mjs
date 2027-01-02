/** Deleting an account stops the card. Run: node tests/deletion-billing.test.mjs */
import { readFileSync } from "node:fs";
import { stopCoachingCharges } from "../lib/server/deletionBilling.js";
let p = 0, f = 0; const t = (n, c, x) => { c ? p++ : f++; if (!c) console.log("FAIL — " + n, JSON.stringify(x)); };
const err = status => Object.assign(new Error("whop " + status), { status });
console.error = () => {};
async function run({ subs = [], ok = true, open = [], patch, get }) {
  const calls = [];
  const db = { read: async q => { calls.push(q); return q.includes("whop_membership_id=not.is.null") ? { ok, rows: subs.map(whop_membership_id => ({ id: "s", whop_membership_id })) } : { ok: true, rows: open }; }, write: async () => ({ ok: true, rows: [] }) };
  const whop = { setCancelAtPeriodEnd: async (m, v) => { calls.push(["cancel", m, v]); return patch(m); }, getMembership: async m => get(m), getCheckoutConfiguration: async () => { throw err(500); }, deleteCheckoutConfiguration: async () => {} };
  return { ...(await stopCoachingCharges({ db, whop, athleteId: "a1" })), calls };
}
const cancels = r => r.calls.filter(c => c[0] === "cancel");
let r = await run({ subs: ["mem_1"], patch: id => ({ id, status: "trialing", cancel_at_period_end: true }) });
t("a running trial is stopped before its first charge", r.stopped.join() === "mem_1" && !r.failed.length && cancels(r)[0][2] === true, r);
t("only this athlete's subscriptions are read, ended ones left out", r.calls[0].includes("athlete_id=eq.a1&") && /status=not\.in\.\(canceled,expired\)/.test(r.calls[0]), r.calls[0]);
r = await run({ subs: ["mem_1", "mem_2"], patch: id => ({ id, status: "active", cancel_at_period_end: true }) });
t("every subscription is stopped", r.stopped.length === 2, r);
r = await run({ subs: ["mem_1"], patch: id => ({ id, status: "active", cancel_at_period_end: false }) });
t("an answer that does not confirm the cancellation is not trusted", r.failed.join() === "mem_1", r);
r = await run({ subs: ["mem_1"], patch: () => { throw err(500); } });
t("Whop down: tried twice, then reported with the subscription's id", r.failed.join() === "mem_1" && cancels(r).length === 2, r);
r = await run({ subs: ["mem_1"], patch: () => { throw err(422); }, get: id => ({ id, status: "canceled" }) });
t("already ended in Whop counts as stopped", r.stopped.join() === "mem_1", r);
r = await run({ subs: ["mem_1"], patch: () => { throw err(422); }, get: id => ({ id, status: "active", cancel_at_period_end: false }) });
t("refused while still active is reported", r.failed.join() === "mem_1", r);
r = await run({ ok: false, patch: () => null });
t("an unreadable record is never taken as 'no subscription'", r.failed.length === 1 && !r.stopped.length, r);
r = await run({ patch: () => null });
t("no subscription: nothing is called or reported", !r.failed.length && !r.stopped.length && !cancels(r).length, r);
r = await run({ open: [{ id: "x", whop_checkout_config_id: "ch_1", checkout_ref: "r" }], patch: () => null });
t("a payment page that could not be closed is reported", r.failed.length === 1, r);
const api = readFileSync("api/providers/index.js", "utf8"), del = api.slice(api.indexOf("async function actionDeleteAccount"), api.indexOf("export default async function handler"));
t("the card is stopped before any row is deleted", del.indexOf("stopCoachingCharges(") > 0 && del.indexOf("stopCoachingCharges(") < del.indexOf('await deleteFrom("coach_athlete_assignments"'));
t("the athlete is warned and the owner is told when it is not confirmed", /stop\.failed\.length \? "deleted_billed"/.test(del) && /if \(stop\.failed\.length\) \{\s*billingWarning/.test(del));
console.log(`deletion-billing: ${p} passed, ${f} failed`); if (f) process.exit(1);
