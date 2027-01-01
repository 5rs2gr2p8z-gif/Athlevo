/*
 * Closing an unpaid card page can never touch a payment or a subscription.
 * A made-up Whop and database; nothing is contacted. Run: node tests/close-payment-pages.test.mjs
 */
import { readFileSync } from "node:fs";
import { closeOpenCheckouts, cardChargeState } from "../lib/server/checkoutWatch.js";
import { handleCoachingWebhook } from "../lib/server/whopCoachingEndpoint.js";
import { makeCoachStudioHandler } from "../lib/server/coachStudio/endpoint.js";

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
  // A personal payment link carries no Athlevo reference and Whop leaves the email out: the membership says whose it is.
  const B = "6b000000-0000-4000-8000-000000000002", bare = { checkout_configuration_id: null, metadata: {}, membership: { id: "mem_b" } };
  t("another athlete's charge from a personal link does not keep this page open", await state([row(1), row(8, { athlete_id: B, status: "active", whop_membership_id: "mem_b" })], [pay(bare)]) === "clear");
  t("a charge nobody can be matched to still stops it", await state([row(1)], [pay(bare)]) === "unknown");
  t("another athlete's charge does not hide this athlete's own", await state([row(1), row(8, { athlete_id: B, status: "active", whop_membership_id: "mem_b" })], [pay(bare), pay({ id: "pay_2" })]) === "paid");
  const s = setup([row(1)]); s.whop.listPayments = async () => { throw new Error("down"); };
  t("Whop not answering stops it", await quiet(() => cardChargeState({ cfg, whop: s.whop, db: s, user: { id: A } })) === "unknown");
}
{
  const at = f => readFileSync(new URL("../lib/server/" + f, import.meta.url), "utf8").split("\n");
  const all = ["whopCoachingEndpoint.js", "coachStudio/endpoint.js", "coachStudio/trials.js", "checkoutWatch.js"].flatMap(f => at(f).filter(l => /await closeOpenCheckouts\(/.test(l)));
  // An unused renewal link is withdrawn on purpose, and only if the page really closed. All others ask Whop first.
  const renewal = all.filter(l => /kinds: "renewal"/.test(l)), others = all.filter(l => !renewal.includes(l) && !/card\.whop/.test(l)), trials = at("coachStudio/trials.js").join("\n");
  t("every place that closes pages asks Whop about charges first", others.length === 3 && others.every(l => /=== "clear"/.test(l)), others);
  t("making a renewal link stops unless Whop is clear", trials.indexOf('if (charge !== "clear") return') > 0 && trials.indexOf('if (charge !== "clear") return') < trials.indexOf("await closeOpenCheckouts("));
}
{
  // An administrator records a payment made by hand, through the real handler.
  const DAY = "2026-12-31", run = async (sub, { deleteStatus } = {}) => {
    const log = [], done = [], rows = sub ? [{ id: "s1", athlete_id: A, checkout_ref: ref(1), whop_checkout_config_id: "ch_1", whop_membership_id: null, created_at: new Date().toISOString(), ...sub }] : [];
    const sbRead = async q => {
      if (q.startsWith("profiles?")) return { ok: true, rows: [{ id: "admin", role: "admin", full_name: "Admin", email: "admin@example.test" }] };
      if (!q.startsWith("coaching_subscriptions?")) return { ok: true, rows: [] };
      return { ok: true, rows: rows.filter(r => (!/kind=in\.\(([^)]*)\)/.test(q) || /kind=in\.\(([^)]*)\)/.exec(q)[1].split(",").includes(r.kind)) && (!/whop_membership_id=is\.null/.test(q) || !r.whop_membership_id) && (!/status=eq\.pending_checkout/.test(q) || r.status === "pending_checkout")) };
    };
    const sbWrite = async (q, m, body) => { log.push([q.split("?")[0], m, body]); return { ok: true, rows: [{ id: "new", ...body }] }; };
    const whop = { listPayments: async () => ({ data: [], page_info: {} }), getCheckoutConfiguration: async () => ({ metadata: { athlevo_checkout_ref: ref(1) } }),
      deleteCheckoutConfiguration: async c => { if (deleteStatus) { const e = new Error("x"); e.status = deleteStatus; throw e; } done.push(c); } };
    const h = makeCoachStudioHandler({ sbRead, sbWrite, whop, getUser: async () => ({ id: "admin" }), env: { ATHLEVO_ENV: "staging", WHOP_COACHING_API_KEY: "x" } });
    const res = { code: 0, setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, end() { return this; } };
    await quiet(() => h({ method: "POST", headers: { authorization: "Bearer t" }, query: {}, body: { op: "enrollment_save", athlete_id: A, tier: "coaching", billing_period: "monthly", price_cents: 199900, period_start: DAY, period_end: "2027-01-30" } }, res));
    return { code: res.code, body: res.body, closed: done, saved: log.some(l => l[0] === "coaching_enrollments" && l[1] === "POST"), canceled: log.some(l => l[0] === "coaching_subscriptions" && l[2].status === "canceled") };
  };
  const link = { kind: "renewal", status: "pending_checkout", renewal_first_charge_at: "2027-01-10T00:00:00Z", renewal_authorized_at: null };
  let r = await run(link); t("an unused renewal link is withdrawn and the payment saved", r.code === 200 && r.saved && r.canceled && r.closed.length === 1, r);
  r = await run(link, { deleteStatus: 500 }); t("if the link's page stays open, nothing is saved and the link is not marked withdrawn", r.code === 502 && !r.saved && !r.canceled, r);
  r = await run({ ...link, renewal_authorized_at: "2026-12-30T00:00:00Z", whop_membership_id: "mem_1" }); t("a client who saved a card is refused, and nothing is closed", r.code === 409 && !r.saved && !r.closed.length, r);
  r = await run({ kind: "direct", status: "active", whop_membership_id: "mem_1", current_period_end: "2027-01-10T00:00:00Z" }); t("an active subscription charging inside the period is refused, and nothing is closed", r.code === 409 && !r.saved && !r.closed.length, r);
  r = await run({ kind: "direct", status: "active", whop_membership_id: "mem_1", current_period_end: "2027-03-01T00:00:00Z" }); t("an active subscription charging later is left alone", r.code === 200 && r.saved && !r.closed.length && !r.canceled, r);
  r = await run({ kind: "direct", status: "pending_checkout" }); t("an unpaid card page is closed after the payment is saved", r.code === 200 && r.saved && r.closed.length === 1, r);
}
{
  // Whop says a card was saved for a renewal link. Was that link withdrawn a moment ago?
  const run = async (sub, m = {}) => {
    const mails = [], db = { configured: true, adminUser: async () => ({ email: "a@example.test" }), write: async () => ({ ok: true, rows: [{}] }), rpc: async () => ({ ok: true }),
      read: async q => ({ ok: true, rows: /^coaching_subscriptions\?checkout_ref=/.test(q) && ["status", "kind"].every(k => !new RegExp(`${k}=eq\\.`).test(q) || value(q, k) === "eq." + sub[k]) && (!/renewal_authorized_at=is\.null/.test(q) || !sub.renewal_authorized_at) && (!/first_paid_at=is\.null/.test(q) || !sub.first_paid_at) ? [sub] : [] }) };
    const membership = { id: "mem_9", status: "trialing", cancel_at_period_end: false, metadata: { athlevo_checkout_ref: ref(1) }, ...m };
    const r = await quiet(() => handleCoachingWebhook({ event: { type: "membership.activated", data: membership }, webhookId: "w1", db, whop: { getMembership: async () => membership },
      env: { ATHLEVO_ENV: "staging", WHOP_COACHING_API_KEY: "x", RESEND_API_KEY: "x", CHECKOUT_ALERT_EMAIL: "owner@example.test" }, sendEmail: async x => { mails.push(JSON.stringify(x)); return { ok: true }; } }));
    return { code: r && r[0], mails };
  };
  const gone = { id: "s1", athlete_id: A, kind: "renewal", status: "canceled", billing_period: "monthly", renewal_first_charge_at: "2027-01-10T00:00:00Z", renewal_authorized_at: null, first_paid_at: null };
  let r = await run(gone); t("a card saved on a withdrawn link alerts the owner, with the charge date", r.code === 200 && r.mails.length === 1 && /already withdrawn/.test(r.mails[0]) && /2027-01-10/.test(r.mails[0]), r);
  r = await run({ ...gone, status: "pending_checkout" }); t("a card saved on an open link is normal: no alert", r.code === 200 && !r.mails.length, r);
  r = await run({ ...gone, renewal_authorized_at: "2026-12-30T00:00:00Z" }); t("a client who cancelled by themself: no alert", !r.mails.length, r);
  r = await run(gone, { status: "canceled" }); t("a membership that has ended: no alert", !r.mails.length, r);
}
console.log(`close-payment-pages: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
