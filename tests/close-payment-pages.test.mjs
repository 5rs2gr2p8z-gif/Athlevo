/*
 * Closing an unpaid card page can never touch a payment or a subscription.
 * A made-up Whop and database; nothing is contacted. Run: node tests/close-payment-pages.test.mjs
 */
import { readFileSync } from "node:fs";
import { closeOpenCheckouts, cardChargeState } from "../lib/server/checkoutWatch.js";

let passed = 0, failed = 0;
const t = (name, ok, extra) => { if (ok) passed += 1; else { failed += 1; console.error("FAIL " + name, extra ?? ""); } };
const A = "6b000000-0000-4000-8000-000000000001", ref = n => `7c000000-0000-4000-8000-00000000000${n}`;
const value = (q, k) => (new RegExp(`[?&]${k}=([^&]*)`).exec(q) || [])[1];

/* A small database that really applies the filters the code sends. */
function setup(rows, { payments = [], pages, deleteStatus, onRead } = {}) {
  const calls = [];
  const match = (q, r) => ["id", "athlete_id", "status", "kind", "whop_checkout_config_id", "whop_membership_id"].every(k => {
    const f = value(q, k); if (!f) return true; const v = decodeURIComponent(f);
    if (v === "is.null") return r[k] == null; if (v === "not.is.null") return r[k] != null;
    if (v.startsWith("in.(")) return v.slice(4, -1).split(",").includes(r[k]);
    return v === `eq.${r[k]}`;
  });
  const read = async q => ({ ok: true, rows: rows.filter(r => match(q, r)).map(r => ({ ...r })) });
  const write = async (q, method, body) => { calls.push([method, q]); rows.filter(r => match(q, r)).forEach(r => Object.assign(r, body)); return { ok: true, rows: [] }; };
  // Any other call on Whop (cancel, refund, update) would stop the test here: these are the only ones that exist.
  const whop = {
    getCheckoutConfiguration: async id => { calls.push(["GET", id]); if (onRead) onRead(rows); return { id, metadata: { athlevo_checkout_ref: (pages || Object.fromEntries(rows.map(r => [r.whop_checkout_config_id, r.checkout_ref])))[id] } }; },
    deleteCheckoutConfiguration: async id => { calls.push(["DELETE", id]); if (deleteStatus) throw Object.assign(new Error("no"), { status: deleteStatus }); },
    listPayments: async () => ({ data: payments, page_info: { has_next_page: false } })
  };
  return { rows, calls, read, write, whop, deleted: () => calls.filter(c => c[0] === "DELETE").map(c => c[1]) };
}
const row = (n, more) => ({ id: "row" + n, athlete_id: A, kind: "direct", status: "pending_checkout", checkout_ref: ref(n), whop_checkout_config_id: "ch_" + n, whop_membership_id: null, created_at: new Date().toISOString(), ...more });
const quiet = async fn => { const e = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = e; } };

{
  const paid = [row(2, { status: "active", whop_membership_id: "mem_2" }), row(3, { status: "trialing", kind: "trial", whop_membership_id: "mem_3" }), row(4, { status: "canceling", whop_membership_id: "mem_4" }), row(5, { status: "past_due", whop_membership_id: "mem_5" }), row(6, { kind: "renewal" }), row(7, { whop_membership_id: "mem_7" }), row(8, { athlete_id: "someone-else" })];
  const before = JSON.stringify(paid), s = setup([row(1), ...paid]);
  const out = await closeOpenCheckouts({ ...s, athleteId: A });
  t("only the unpaid page is closed", out.closed === 1 && s.deleted().join() === "ch_1", s.deleted());
  t("subscriptions, trials, renewal links and other athletes stay exactly as they were", JSON.stringify(s.rows.slice(1)) === before);
}
{
  const s = setup([row(1)], { pages: { ch_1: ref(9) } });
  await quiet(() => closeOpenCheckouts({ ...s, athleteId: A }));
  t("a page that is not this athlete's own is never deleted", !s.deleted().length && s.rows[0].whop_checkout_config_id === "ch_1");
}
{
  // The payment arrives in the very moment the page is being closed.
  const s = setup([row(1)], { onRead: rows => Object.assign(rows[0], { status: "active", whop_membership_id: "mem_1" }) });
  await closeOpenCheckouts({ ...s, athleteId: A });
  t("a payment arriving at the same moment keeps its record", s.rows[0].status === "active" && s.rows[0].whop_membership_id === "mem_1" && s.rows[0].whop_checkout_config_id === "ch_1");
}
{
  const s = setup([row(1)], { deleteStatus: 403 });
  const out = await quiet(() => closeOpenCheckouts({ ...s, athleteId: A }));
  t("without the permission nothing changes and it is counted as failed", out.failed === 1 && s.rows[0].whop_checkout_config_id === "ch_1");
}
{
  const cfg = { apiKey: "x" }, state = (rows, payments) => { const s = setup(rows, { payments }); return cardChargeState({ cfg, whop: s.whop, db: s, user: { id: A } }); };
  const pay = more => ({ id: "pay_1", created_at: new Date().toISOString(), paid_at: new Date().toISOString(), checkout_configuration_id: "ch_1", status: "paid", substatus: "succeeded", ...more });
  t("no charge: the page may be closed", await state([row(1)], []) === "clear");
  t("a finished charge stops it", await state([row(1)], [pay()]) === "paid");
  t("a pending charge stops it", ["pending", "unknown"].includes(await state([row(1)], [pay({ status: "open", substatus: "pending", paid_at: null })])));
  t("an active subscription stops it", await state([row(1), row(2, { status: "active", whop_membership_id: "mem_2" })], []) === "subscribed");
  const s = setup([row(1)]); s.whop.listPayments = async () => { throw new Error("down"); };
  t("Whop not answering stops it", await quiet(() => cardChargeState({ cfg, whop: s.whop, db: s, user: { id: A } })) === "unknown");
}
{
  const at = f => readFileSync(new URL("../lib/server/" + f, import.meta.url), "utf8").split("\n");
  const calls = ["whopCoachingEndpoint.js", "coachStudio/endpoint.js", "checkoutWatch.js"].flatMap(f => at(f).filter(l => /await closeOpenCheckouts\(/.test(l)));
  t("every place that closes pages asks Whop about charges first", calls.length === 3 && calls.every(l => /=== "clear"/.test(l)), calls);
}
console.log(`close-payment-pages: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
