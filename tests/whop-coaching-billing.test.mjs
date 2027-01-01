/*
 * Athlevo — Whop coaching subscriptions (Plan / Guided): server logic.
 *
 * Drives the REAL webhook endpoint (api/whop/webhook.js), the REAL coaching handlers
 * (lib/server/whopCoachingEndpoint.js) and the REAL environment guard, with an in-memory
 * Supabase and a fake Whop. The database rules themselves (legacy protection, idempotency,
 * entitlement sync) are tested against real Postgres in whop-coaching-billing-db.test.mjs.
 *
 * Run: node tests/whop-coaching-billing.test.mjs
 */

import crypto from "node:crypto";
import {
  coachingBillingConfig, checkoutDisclosure, buildCoachingEvent, sanitizePayload, athleteSubscriptionView, startNowQuote, earliestChargeAt, offerForVariant,
  trialReminderEmail, newInviteCode, validInviteCode, moneyCents, billingTerms, checkoutOpenFor, renewalDisclosure, renewalCheckoutBody, makeWhopV1Client
} from "../lib/server/whopCoachingBilling.js";
import { handleCoachingWebhook, makeCoachingBillingHandler } from "../lib/server/whopCoachingEndpoint.js";
import { inviteStage, funnelBucket, followUps, conversionStats } from "../lib/server/coachStudio/trials.js";
import { billingState } from "../lib/server/coachStudio/enrollments.js";
import { guardedFetch } from "../lib/server/environmentGuard.js";

let p = 0, f = 0;
const t = (n, c, e) => { c ? (p++, console.log("PASS — " + n)) : (f++, console.log("FAIL — " + n + (e ? "  [" + e + "]" : ""))); };
const section = s => console.log(`\n──── ${s} ────`);
const DAY = 86400000;
const NOW = Date.parse("2026-12-18T02:00:00Z"); // 10:00 Manila
const REF = "6f1c2d3e-4b5a-4c7d-8e9f-0a1b2c3d4e5f";

const STAGING = {
  ATHLEVO_ENV: "staging", WHOP_ENVIRONMENT: "sandbox", WHOP_COACHING_API_KEY: "test_key",
  WHOP_COACHING_VARIANT_PLAN: "plan_sbx_PLAN", WHOP_COACHING_VARIANT_GUIDED: "plan_sbx_GUIDED",
  WHOP_COACHING_VARIANT_WEEKLY: "plan_sbx_WEEK", WHOP_COACHING_VARIANT_MONTHLY: "plan_sbx_MONTH", WHOP_COACHING_VARIANT_QUARTERLY: "plan_sbx_QUARTER", WHOP_COACHING_VARIANT_ONE_ON_ONE: "plan_sbx_ONE",
  WHOP_COACHING_BILLING_ENABLED: "true", APP_URL: "https://staging.athlevo.test", CRON_SECRET: "cron_test_secret",
  SUPABASE_URL: "https://db.test", SUPABASE_SERVICE_ROLE_KEY: "svc"
};

/* ══════ Configuration: staging is sandbox-only, production is off ══════ */
section("Configuration");
{
  const c = coachingBillingConfig(STAGING);
  t("staging uses the Whop sandbox API", c.apiBase === "https://sandbox-api.whop.com/api/v1");
  t("staging with everything set can open checkout", c.checkoutEnabled === true);
  const live = coachingBillingConfig({ ...STAGING, WHOP_ENVIRONMENT: "production" });
  t("staging pointed at live Whop is refused", !live.configured && !live.checkoutEnabled);
  const prod = coachingBillingConfig({ ATHLEVO_ENV: "production" });
  t("production with no coaching settings: checkout is off", prod.checkoutEnabled === false);
  const prodSwitchOff = coachingBillingConfig({ ...STAGING, ATHLEVO_ENV: "production", WHOP_ENVIRONMENT: "production", WHOP_COACHING_BILLING_ENABLED: "" });
  t("production fully configured but switch unset: checkout stays off", prodSwitchOff.configured && !prodSwitchOff.checkoutEnabled);
  const prodSandbox = coachingBillingConfig({ ...STAGING, ATHLEVO_ENV: "production" });
  t("production pointed at the sandbox is refused", !prodSandbox.configured);

  // Controlled first run: "testers" opens checkout only for the listed sign-ins.
  const PROD = { ...STAGING, ATHLEVO_ENV: "production", WHOP_ENVIRONMENT: "production" };
  const testers = coachingBillingConfig({ ...PROD, WHOP_COACHING_BILLING_ENABLED: "testers", WHOP_COACHING_BILLING_TESTERS: " Tester@Example.com ,second@example.com" });
  t("testers mode keeps checkout closed to everyone else", testers.configured && testers.checkoutEnabled === false &&
    checkoutOpenFor(testers, null) === false && checkoutOpenFor(testers, { id: "x", email: "someone@example.com" }) === false &&
    checkoutOpenFor(testers, { id: "x" }) === false);
  t("testers mode opens checkout for a listed sign-in (email case and spaces ignored)",
    checkoutOpenFor(testers, { id: "x", email: "tester@example.com" }) === true && checkoutOpenFor(testers, { id: "y", email: "SECOND@example.com" }) === true);
  const testersUnconfigured = coachingBillingConfig({ ...PROD, WHOP_COACHING_API_KEY: "", WHOP_API_KEY: "", WHOP_COACHING_BILLING_ENABLED: "testers", WHOP_COACHING_BILLING_TESTERS: "tester@example.com" });
  t("testers mode never opens checkout when billing is not fully configured", checkoutOpenFor(testersUnconfigured, { id: "x", email: "tester@example.com" }) === false);
  const testersOff = coachingBillingConfig({ ...PROD, WHOP_COACHING_BILLING_ENABLED: "", WHOP_COACHING_BILLING_TESTERS: "tester@example.com" });
  t("a tester list alone does not open checkout: the switch must say testers", checkoutOpenFor(testersOff, { id: "x", email: "tester@example.com" }) === false);
  t("switched on for everyone: every sign-in may check out", checkoutOpenFor(coachingBillingConfig(PROD), { id: "z", email: "anyone@example.com" }) === true);
}

section("Environment guard");
{
  const calls = [];
  const base = async (u) => { calls.push(String(u)); return { ok: true, status: 200, text: async () => "{}" }; };
  const stagingEnv = { ATHLEVO_ENV: "staging", SUPABASE_URL: "https://qozxrczcnicegqcvsgyl.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "x" };
  const prodEnv = { ATHLEVO_ENV: "production", SUPABASE_URL: "https://hqwdehqsllyvrcnlcytj.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "x" };
  const quiet = { warn() {}, error() {}, log() {}, info() {} };
  const gs = guardedFetch(base, stagingEnv, quiet);
  const gp = guardedFetch(base, prodEnv, quiet);
  let ok = true; try { await gs("https://sandbox-api.whop.com/api/v1/memberships/mem_1"); } catch { ok = false; }
  t("staging may call the Whop sandbox", ok);
  let blockedLive = false; try { await gs("https://api.whop.com/api/v1/memberships/mem_1"); } catch { blockedLive = true; }
  t("staging can never call live Whop", blockedLive);
  let blockedSbx = false; try { await gp("https://sandbox-api.whop.com/api/v1/memberships/mem_1"); } catch { blockedSbx = true; }
  t("production can never call the Whop sandbox", blockedSbx);
}

/* ══════ Disclosure shown before authorization ══════ */
section("Disclosure before payment authorization");
{
  const d = checkoutDisclosure("plan", NOW);
  t("Plan is ₱999/month", d.price_cents === 99900 && /999/.test(d.price_display) && /month/.test(d.price_display));
  t("Guided is ₱1,998/month", checkoutDisclosure("guided", NOW).price_cents === 199800);
  const g = checkoutDisclosure("guided", NOW);
  t("tax and total match what Whop charged on staging", d.tax_cents === 11988 && d.total_display === "₱1,118.88" && g.tax_cents === 23976 && g.total_display === "₱2,237.76");
  t("terms state the total, the base price and the tax", /₱1,118\.88 \(₱999 plus ₱119\.88 tax\) is charged automatically/.test(d.terms.join(" ")));
  t("the three Athlevo Coaching options disclose their own price, tax, total and period",
    [["weekly", 59900, "₱670.88", /every 7 days/], ["monthly", 199900, "₱2,238.88", /every 30 days/], ["quarterly", 459900, "₱5,150.88", /every 90 days/]].every(([p, c, total, every]) => {
      const x = checkoutDisclosure("coaching", NOW, undefined, p);
      return x && x.price_cents === c && x.total_display === total && every.test(x.terms.join(" ")) && x.first_billing_date === new Date(NOW + 7 * DAY).toISOString();
    }));
  t("the private 1-on-1 option is ₱4,998/month, ₱5,597.76 with tax", checkoutDisclosure("performance", NOW).total_display === "₱5,597.76");
  t("a period that is not sold has no disclosure", checkoutDisclosure("performance", NOW, undefined, "weekly") === null && checkoutDisclosure("coaching", NOW, undefined, "yearly") === null);
  {
    const prodT = billingTerms({ ATHLEVO_ENV: "production", WHOP_COACHING_TEST_TRIAL_DAYS: "1", WHOP_COACHING_TEST_PERIOD_DAYS: "1" });
    t("production ignores test-cycle overrides", prodT.trialDays === 7 && prodT.periodDays === 30 && !prodT.testCycle);
    const stgT = billingTerms({ ATHLEVO_ENV: "staging", WHOP_COACHING_TEST_TRIAL_DAYS: "1", WHOP_COACHING_TEST_PERIOD_DAYS: "1" });
    t("staging honours a 1-day test cycle", stgT.trialDays === 1 && stgT.periodDays === 1 && stgT.testCycle);
    const dd = checkoutDisclosure("plan", NOW, stgT);
    t("test-cycle disclosure says 1 day and every day", dd.trial_label === "1 day" && dd.period_phrase === "every day" && dd.terms.some(x => /every day \(staging test cycle\)/.test(x)));
    t("test-cycle first charge is 1 day out", Date.parse(dd.first_billing_date) - NOW === 86400000);
    t("staging without overrides keeps 7/30", billingTerms({ ATHLEVO_ENV: "staging" }).trialDays === 7 && billingTerms({ ATHLEVO_ENV: "staging", WHOP_COACHING_TEST_TRIAL_DAYS: "0" }).trialDays === 7);
  }
  t("first billing date is 7 days after today", d.first_billing_date === new Date(NOW + 7 * DAY).toISOString());
  const text = d.terms.join(" ");
  t("states the first billing date (Manila)", text.includes(d.first_billing_date_display) && /December 25, 2026/.test(d.first_billing_date_display), d.first_billing_date_display);
  t("states automatic monthly renewal", /charged automatically/.test(text) && /every 30 days/.test(text));
  t("states nothing is charged during the trial", /pay nothing during the trial/.test(text));
  t("states how to cancel, and what cancelling does", /Cancel any time from Subscription/.test(text) && /never charged/.test(text) && /end of the 30-day period you paid for/.test(text));
  t("states that Whop, not Athlevo, holds the card", /Athlevo never sees or stores your card/.test(text));
  const mail = trialReminderEmail({ to: "a@test", name: "Ana Reyes", tier: "guided", trialEndsAt: d.trial_ends_at, appUrl: "https://staging.athlevo.test" });
  t("reminder email names the charge, the date and how to cancel", /1,998/.test(mail.text) && /2,237\.76/.test(mail.text) && /2,237\.76/.test(mail.html) && mail.text.includes(d.first_billing_date_display) && /Cancel subscription/.test(mail.text));
  t("reminder email escapes names", !trialReminderEmail({ to: "a@test", name: "<b>x</b>", tier: "plan", trialEndsAt: d.trial_ends_at }).html.includes("<b>x</b>"));
}

section("Invitation codes");
{
  const codes = new Set(Array.from({ length: 200 }, newInviteCode));
  t("codes are unique and well-formed", codes.size === 200 && [...codes].every(validInviteCode));
  t("junk codes are rejected before any database read", !validInviteCode("abc") && !validInviteCode("x'; drop table--aaaaaaaaaa") && !validInviteCode(null));
}

/* ══════ Payload handling ══════ */
section("Payloads: no card data is kept");
{
  const s = sanitizePayload({ id: "pay_1", payment_method_details: { card: { last4: "4242", brand: "visa" } }, card: { number: "4242" }, billing_address: { line1: "x" }, ip_address: "1.2.3.4", total: { amount: "999.00", currency: "php" }, nested: { card_last4: "4242", ok: 1 } });
  const j = JSON.stringify(s);
  t("card, address and IP fields are stripped", !/4242/.test(j) && !/line1/.test(j) && !/1\.2\.3\.4/.test(j));
  t("amounts survive", /999\.00/.test(j));
  t("money parses to centavos", moneyCents({ amount: "1998.00", currency: "php" }) === 199800 && moneyCents(999) === 99900);
}

/* ══════ Webhook routing through the real endpoint ══════ */
process.env.SUPABASE_URL = "https://db.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "svc-secret";
process.env.WHOP_WEBHOOK_SECRET = "ws_test_secret_123";
delete process.env.WHOP_API_KEY;
delete process.env.WHOP_COACHING_API_KEY;
delete process.env.WHOP_COACHING_VARIANT_PLAN;
delete process.env.WHOP_COACHING_VARIANT_GUIDED;

function headersFor(raw, id) {
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = crypto.createHmac("sha256", process.env.WHOP_WEBHOOK_SECRET).update(`${id}.${ts}.${raw}`).digest("base64");
  return { "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": `v1,${sig}` };
}
function resObj() { const r = { code: null, body: null }; r.status = c => (r.code = c, r); r.json = b => (r.body = b, r); r.setHeader = () => {}; r.end = () => r; return r; }
async function callWebhook(handler, event, id) {
  const raw = JSON.stringify(event);
  const r = resObj();
  await handler({ method: "POST", headers: headersFor(raw, id), body: Buffer.from(raw) }, r);
  return r;
}
function fakeSupabase(opts = {}) {
  const log = { rpc: [], rest: [] };
  globalThis.fetch = async (u, i = {}) => {
    const s = String(u), m = (i.method || "GET").toUpperCase();
    const J = (code, body) => ({ ok: code >= 200 && code < 300, status: code, json: async () => body, text: async () => JSON.stringify(body) });
    if (s.includes("whop.com")) { log.rest.push(["WHOP", m, s]); return J(200, null); }
    const rpc = s.match(/\/rest\/v1\/rpc\/([a-z_]+)/);
    if (rpc) {
      log.rpc.push([rpc[1], JSON.parse(i.body || "{}")]);
      if (opts.failApply && rpc[1] === "athlevo_apply_whop_coaching_event") return J(500, { message: "boom" });
      return J(200, { status: "trialing" });
    }
    log.rest.push([m, s]);
    if (s.includes("/auth/v1/admin/users")) return J(200, { users: [] });
    return J(200, []);
  };
  return log;
}

section("Webhook routing");
{
  const handler = (await import("../api/whop/webhook.js")).default;

  const bad = resObj();
  const raw = JSON.stringify({ type: "membership.activated", data: { id: "mem_x" } });
  fakeSupabase();
  await handler({ method: "POST", headers: { "webhook-id": "msg_bad", "webhook-timestamp": String(Math.floor(Date.now() / 1000)), "webhook-signature": "v1,AAAA" }, body: Buffer.from(raw) }, bad);
  t("a bad signature is rejected 401", bad.code === 401);

  // A coaching trial: the membership carries the checkout reference Athlevo put in metadata.
  const log1 = fakeSupabase();
  const coachingEvent = { type: "membership.activated", data: { id: "mem_C1", status: "trialing", metadata: { athlevo_checkout_ref: REF }, plan: { id: "plan_sbx_PLAN" }, current_period_start: "2026-12-18T02:00:00Z", current_period_end: "2026-12-25T02:00:00Z", payment_method: { card: { last4: "4242" } } } };
  const r1 = await callWebhook(handler, coachingEvent, "msg_coach_1");
  const applied = log1.rpc.find(x => x[0] === "athlevo_apply_whop_coaching_event");
  t("a coaching delivery goes to the coaching path", r1.code === 200 && r1.body.coaching === true && Boolean(applied), JSON.stringify(r1.body));
  t("the ledger key is Whop's webhook-id (retries dedupe)", applied && applied[1].p_event.webhook_id === "msg_coach_1");
  t("the checkout reference is passed through", applied && applied[1].p_event.membership.checkout_ref === REF);
  t("no card data reaches the database", applied && !JSON.stringify(applied[1]).includes("4242"));
  t("the legacy Pro tables are not touched", !log1.rest.some(x => /(^|\/)subscriptions\?|subscription_events|pending_whop/.test(x[1] || "")));

  // An old Pro-plan event: no Athlevo reference, no coaching variants configured.
  const log2 = fakeSupabase();
  const legacyEvent = { type: "membership.activated", data: { id: "mem_P1", email: "pro@example.com", plan_id: "plan_pro_old", status: "active", valid: true } };
  const r2 = await callWebhook(handler, legacyEvent, "msg_legacy_1");
  t("a legacy Pro delivery skips the coaching path entirely", !log2.rpc.some(x => /whop_coaching|whop_event_failed/.test(x[0])));
  t("...and is handled by the original code as before", r2.code === 200 && log2.rest.some(x => /subscription_events|pending_whop|profiles/.test(x[1] || "")), JSON.stringify(r2.body));
  t("...with no Whop API call", !log2.rest.some(x => x[0] === "WHOP"));

  // Events added to the live webhook for coaching must not change an existing Pro member.
  for (const type of ["payment.failed", "payment.pending", "payment.created", "membership.updated", "membership.cancel_at_period_end_changed", "refund.updated", "dispute.updated"]) {
    const log = fakeSupabase();
    const r = await callWebhook(handler, { type, data: { id: "x_P1", membership_id: "mem_P1", email: "pro@example.com", plan_id: "plan_pro_old", status: "past_due" } }, "msg_legacy_" + type);
    t(`${type} for an existing Pro member changes nothing`, r.code === 200 && r.body.ignored === true && !log.rest.length && !log.rpc.length, JSON.stringify([r.body, log]));
  }

  // A processing error returns 500 so Whop retries, and is recorded.
  const log3 = fakeSupabase({ failApply: true });
  const r3 = await callWebhook(handler, coachingEvent, "msg_coach_2");
  t("a processing failure returns 500 so Whop retries", r3.code === 500);
  t("...and the failure is recorded in the ledger", log3.rpc.some(x => x[0] === "athlevo_whop_event_failed" && x[1].p_webhook_id === "msg_coach_2"));
}

section("Coaching event building");
{
  const cfg = coachingBillingConfig(STAGING);
  const whop = {
    getMembership: async id => ({ id, status: "active", plan: { id: "plan_sbx_GUIDED" }, metadata: {}, current_period_start: "2026-12-25T02:00:00Z", current_period_end: "2027-01-24T02:00:00Z", updated_at: "2026-12-25T02:00:05Z" }),
    getPayment: async id => ({ id, status: "succeeded", membership_id: "mem_G", total: { amount: "1998.00" }, metadata: { athlevo_checkout_ref: REF } })
  };
  const paid = await buildCoachingEvent({ type: "payment.succeeded", data: { id: "pay_1", membership_id: "mem_G", total: { amount: "1998.00", currency: "php" }, metadata: { athlevo_checkout_ref: REF } } }, "msg_p1", cfg, whop);
  t("a renewal payment is coaching and carries Whop's fresh membership state", paid.coaching && paid.input.membership.status === "active" && paid.input.payment.total_cents === 199800);
  t("the payload's checkout reference is kept when the API read has no metadata", paid.input.membership.checkout_ref === REF);
  const refund = await buildCoachingEvent({ type: "refund.created", data: { id: "rf_1", payment_id: "pay_1", amount: { amount: "1998.00" } } }, "msg_r1", cfg, whop);
  t("a refund is matched through its payment", refund.coaching && refund.input.payment.id === "pay_1" && refund.input.payment.refunded_cents === 199800);
  const other = await buildCoachingEvent({ type: "membership.updated", data: { id: "mem_O", plan: { id: "plan_other" }, status: "active" } }, "msg_o", cfg, { getMembership: async id => ({ id, status: "active", plan: { id: "plan_other" } }) });
  t("a membership on another product is not coaching", other.coaching === false);
  const slow = await buildCoachingEvent(coachingEventOf("mem_S"), "msg_s", cfg, { getMembership: async () => { throw new Error("timeout"); } });
  t("if Whop's API is down the signed payload is still used", slow.coaching && slow.input.membership.status === "trialing");
}
function coachingEventOf(id) { return { type: "membership.activated", data: { id, status: "trialing", metadata: { athlevo_checkout_ref: REF } } }; }

section("When Whop is slow or down");
{
  const cfg = coachingBillingConfig(STAGING);
  const answers = list => { let n = 0; const f = async () => { const a = list[n++]; if (a instanceof Error) throw a; return new Response(JSON.stringify(a.body), { status: a.status }); }; f.count = () => n; return f; };
  const fault = answers([{ status: 502, body: {} }, { status: 200, body: { id: "ch_2" } }]);
  t("a payment page is asked for again after a fault at Whop", (await makeWhopV1Client(cfg, fault).createCheckoutConfiguration({})).id === "ch_2" && fault.count() === 2);
  const refused = answers([{ status: 400, body: {} }, { status: 200, body: { id: "ch_3" } }]);
  t("...but not after Whop refuses it", await makeWhopV1Client(cfg, refused).createCheckoutConfiguration({}).then(() => false, e => e.status === 400) && refused.count() === 1);
  const hang = (url, o) => new Promise((_, reject) => o.signal.addEventListener("abort", () => reject(o.signal.reason)));
  const keepAlive = setTimeout(() => {}, 5000);
  t("a Whop call that never answers ends by itself", await makeWhopV1Client(cfg, hang, { timeoutMs: 20 }).getMembership("mem_1").then(() => false, () => true));
  clearTimeout(keepAlive);

  const renewal = { type: "payment.succeeded", data: { id: "pay_r2", membership_id: "mem_known", total: { amount: "2238.88", currency: "php" } } };
  const down = { getMembership: async () => { throw new Error("timeout"); } };
  const dbWith = read => { const applied = []; return { applied, configured: true, read, rpc: async (fn, a) => { applied.push([fn, a]); return {}; } }; };
  const known = dbWith(async () => ({ ok: true, rows: [{ id: "sub_1" }] }));
  const r = await handleCoachingWebhook({ event: renewal, webhookId: "m1", env: STAGING, db: known, whop: down });
  t("a renewal charge that names only its membership is kept while Whop is down", r && r[0] === 200 && known.applied.some(([fn, a]) => fn === "athlevo_apply_whop_coaching_event" && a.p_event.payment.id === "pay_r2"));
  const stranger = dbWith(async () => ({ ok: true, rows: [] }));
  t("a membership Athlevo does not know still goes to the original handler", await handleCoachingWebhook({ event: renewal, webhookId: "m2", env: STAGING, db: stranger, whop: down }) === null && !stranger.applied.length);
  const unread = dbWith(async () => ({ ok: false, rows: [] }));
  t("if that cannot be checked, Whop is told to send it again", await handleCoachingWebhook({ event: renewal, webhookId: "m3", env: STAGING, db: unread, whop: down }).then(() => false, () => true));

  const res = resObj();
  await makeCoachingBillingHandler({ env: STAGING, now: () => NOW, db: mockDb({ users: { tok: { id: "ath_new" } }, mode: "whop_managed", redeem: { state: "ok", subscription_id: "sub_1", checkout_ref: REF }, sub: { id: "sub_1", status: "pending_checkout" } }),
    whopFor: () => ({ createCheckoutConfiguration: async () => { throw new Error("timeout"); } }) })({ method: "POST", headers: { authorization: "Bearer tok" }, query: {}, body: { op: "start", code: newInviteCode(), tier: "coaching", accepted_terms: true } }, res);
  t("a trial whose payment page cannot be made says nothing was charged", res.code === 502 && /Nothing was charged/.test(res.body.error), JSON.stringify(res.body));
}

section("Webhook handler without a database");
{
  const r = await handleCoachingWebhook({ event: coachingEventOf("mem_Z"), webhookId: "m", env: STAGING, db: { configured: false }, whop: null });
  t("a coaching event with no database configured is 500 (retried later)", r && r[0] === 500);
  const n = await handleCoachingWebhook({ event: { type: "payment.succeeded", data: { id: "pay_old" } }, webhookId: "m", env: { ATHLEVO_ENV: "production" }, db: { configured: false } });
  t("production with coaching unconfigured never claims a delivery", n === null);
}

/* ══════ Athlete endpoint ══════ */
function mockDb(state) {
  const calls = [];
  return {
    calls, configured: true,
    async user(tok) { return state.users[tok] || null; },
    async adminUser(id) { return { id, email: `${id}@test` }; },
    async rpc(fn, args) {
      calls.push([fn, args]);
      if (fn === "athlevo_redeem_trial_invite") return state.redeem;
      if (fn === "athlevo_claim_trial_reminders") return state.due || [];
      if (fn === "athlevo_apply_whop_coaching_event") { if (state.sub) Object.assign(state.sub, { status: args.p_event.membership.cancel_at_period_end ? "canceling" : state.sub.first_paid_at ? "active" : "trialing", cancel_at_period_end: args.p_event.membership.cancel_at_period_end }); return { ok: true }; }
      return null;
    },
    async read(path) {
      calls.push(["read", path]);
      if (path.startsWith("athlete_billing_accounts")) return { ok: true, rows: [{ billing_mode: state.mode || "legacy_manual" }] };
      if (path.startsWith("coaching_subscriptions")) return { ok: true, rows: state.sub ? [state.sub] : [] };
      if (path.startsWith("coaching_trial_invites")) return { ok: true, rows: state.invite ? [state.invite] : [] };
      if (path.startsWith("profiles")) return { ok: true, rows: [{ full_name: "Coach Dean" }] };
      return { ok: true, rows: [] };
    },
    async write(path, method, body) { calls.push(["write", path, method, body]); return { ok: true, rows: [] }; }
  };
}
function mockWhop(log, over = {}) {
  return () => ({
    createCheckoutConfiguration: async b => { log.push(["checkout", b]); return { id: "ch_test_1" }; },
    setCancelAtPeriodEnd: async (id, v) => { log.push(["cancel", id, v]); return { id, status: v ? "canceling" : "trialing", cancel_at_period_end: v, updated_at: new Date(NOW).toISOString() }; },
    getMembership: async id => over.membership || { id, manage_url: "https://whop.com/billing/manage/abc" }
  });
}
async function run(handler, req) { const r = resObj(); await handler(Object.assign({ headers: {}, query: {} }, req), r); return r; }
const CODE = newInviteCode();

section("Athlete endpoint: starting a trial");
{
  const state = { users: { tok: { id: "ath_new" } }, mode: "whop_managed", redeem: { state: "ok", subscription_id: "sub_1", checkout_ref: REF }, sub: { id: "sub_1", status: "pending_checkout" } };
  const whopLog = [];
  const db = mockDb(state);
  const off = makeCoachingBillingHandler({ env: { ...STAGING, WHOP_COACHING_BILLING_ENABLED: "" }, db, now: () => NOW, whopFor: mockWhop(whopLog) });
  const r0 = await run(off, { method: "POST", headers: { authorization: "Bearer tok" }, body: { op: "start", code: CODE, tier: "coaching", accepted_terms: true } });
  t("with the switch off, no checkout can start (503)", r0.code === 503 && whopLog.length === 0);

  const on = makeCoachingBillingHandler({ env: STAGING, db, now: () => NOW, whopFor: mockWhop(whopLog) });
  const anon = await run(on, { method: "POST", body: { op: "start", code: CODE, tier: "coaching", accepted_terms: true } });
  t("starting requires sign-in", anon.code === 401);
  const noTerms = await run(on, { method: "POST", headers: { authorization: "Bearer tok" }, body: { op: "start", code: CODE, tier: "coaching" } });
  t("starting requires the terms to be confirmed", noTerms.code === 400 && whopLog.length === 0);
  const r1 = await run(on, { method: "POST", headers: { authorization: "Bearer tok" }, body: { op: "start", code: CODE, tier: "coaching", period: "quarterly", accepted_terms: true } });
  const ck = whopLog.find(x => x[0] === "checkout");
  t("a valid start creates one Whop checkout configuration", r1.code === 200 && r1.body.checkout_configuration_id === "ch_test_1" && Boolean(ck), JSON.stringify(r1.body));
  t("...for the chosen billing option's sandbox plan", ck && ck[1].variant_id === "plan_sbx_QUARTER" && ck[1].metadata.athlevo_period === "quarterly");
  t("...and the database is told the billing period", db.calls.some(x => x[0] === "athlevo_redeem_trial_invite" && x[1].p_tier === "coaching" && x[1].p_period === "quarterly"));
  t("...tagged with the Athlevo checkout reference", ck && ck[1].metadata.athlevo_checkout_ref === REF);
  t("...returning to /trial/complete", ck && ck[1].redirect_url === `https://staging.athlevo.test/trial/complete?ref=${REF}`);
  t("the response carries the disclosure", r1.body.disclosure && r1.body.disclosure.first_billing_date === new Date(NOW + 7 * DAY).toISOString());

  state.sub.whop_checkout_config_id = "ch_test_1";
  whopLog.length = 0;
  const again = await run(on, { method: "POST", headers: { authorization: "Bearer tok" }, body: { op: "start", code: CODE, tier: "coaching", period: "quarterly", accepted_terms: true } });
  t("a double-click reuses the same checkout", again.code === 200 && again.body.checkout_configuration_id === "ch_test_1" && whopLog.length === 0);

  for (const [st, code] of [["legacy_account", 409], ["used", 409], ["expired", 410], ["revoked", 410], ["trial_used", 409], ["already_subscribed", 409]]) {
    state.redeem = { state: st };
    const r = await run(on, { method: "POST", headers: { authorization: "Bearer tok" }, body: { op: "start", code: CODE, tier: "coaching", accepted_terms: true } });
    t(`redeem state "${st}" is refused with ${code} and no checkout`, r.code === code && !whopLog.length, `${r.code}`);
  }
}

section("Athlete endpoint: legacy athletes see nothing to pay");
{
  const state = { users: { tok: { id: "ath_legacy" } }, mode: "legacy_manual", sub: null };
  const whopLog = [];
  const h = makeCoachingBillingHandler({ env: STAGING, db: mockDb(state), now: () => NOW, whopFor: mockWhop(whopLog) });
  const s = await run(h, { method: "GET", headers: { authorization: "Bearer tok" }, query: { op: "status" } });
  t("status says the coaching is managed by the team", s.code === 200 && s.body.billing_mode === "legacy_manual" && !s.body.subscription);
  const c = await run(h, { method: "POST", headers: { authorization: "Bearer tok" }, body: { op: "cancel" } });
  const m = await run(h, { method: "GET", headers: { authorization: "Bearer tok" }, query: { op: "manage" } });
  t("legacy athletes cannot cancel or be sent to Whop", c.code === 409 && m.code === 409 && whopLog.length === 0);
}

section("A hand-paid client who saved a card stops it before the first charge");
{
  const sub = over => ({ id: "sub_r", athlete_id: "ath_g", kind: "renewal", status: "pending_checkout", tier: "coaching", billing_period: "monthly", price_cents: 150000, whop_membership_id: "mem_R",
    renewal_authorized_at: new Date(NOW).toISOString(), renewal_first_charge_at: new Date(NOW + 3 * DAY).toISOString(), first_paid_at: null, checkout_ref: REF, ...over });
  const go = async (s, body, over) => { const log = [], db = mockDb({ users: { tok: { id: "ath_g" } }, mode: "legacy_manual", sub: s });
    const h = makeCoachingBillingHandler({ env: STAGING, db, now: () => NOW, whopFor: over || mockWhop(log) }), head = { authorization: "Bearer tok" };
    return { log, db, r: await run(h, body ? { method: "POST", headers: head, body } : { method: "GET", headers: head, query: { op: "status" } }) }; };
  const st = await go(sub());
  t("the subscription page offers it and names the first charge date", st.r.code === 200 && Boolean(st.r.body.cancel_before_first_charge && st.r.body.cancel_before_first_charge.first_charge_display) && st.r.body.message.includes(st.r.body.cancel_before_first_charge.first_charge_display), JSON.stringify(st.r.body));
  const c = await go(sub(), { op: "cancel" });
  t("cancelling is sent to Whop once and recorded at once", c.r.code === 200 && c.log.length === 1 && c.log[0][1] === "mem_R" && c.log[0][2] === true && c.db.calls.some(x => x[0] === "athlevo_apply_whop_coaching_event" && x[1].p_event.membership.cancel_at_period_end === true));
  t("...and the recorded coaching period is not written to", !c.db.calls.some(x => x[0] === "write"));
  const open = await go(sub({ renewal_authorized_at: null, whop_membership_id: null }), { op: "cancel" });
  const gone = await go(sub({ status: "canceled" }), { op: "cancel" }), back = await go(sub(), { op: "resume" });
  t("nothing saved, already cancelled, or undoing: refused without asking Whop", [open, gone, back].every(x => x.r.code === 409 && !x.log.length));
  const unsure = await go(sub(), { op: "cancel" }, () => ({ setCancelAtPeriodEnd: async id => ({ id, status: "scheduled", cancel_at_period_end: false }) }));
  t("if Whop does not confirm, the client is told and nothing is recorded", unsure.r.code === 502 && !unsure.db.calls.some(x => x[0] === "athlevo_apply_whop_coaching_event"));
}

section("Athlete endpoint: cancel, resume, manage");
{
  const state = { users: { tok: { id: "ath_w" } }, mode: "whop_managed", sub: { id: "sub_w", tier: "plan", status: "trialing", whop_membership_id: "mem_W", trial_ends_at: new Date(NOW + 5 * DAY).toISOString(), first_paid_at: null } };
  const whopLog = [];
  const db = mockDb(state);
  const h = makeCoachingBillingHandler({ env: STAGING, db, now: () => NOW, whopFor: mockWhop(whopLog) });
  const c = await run(h, { method: "POST", headers: { authorization: "Bearer tok" }, body: { op: "cancel" } });
  t("cancel during the trial schedules cancellation at the trial end on Whop", c.code === 200 && whopLog.some(x => x[0] === "cancel" && x[1] === "mem_W" && x[2] === true));
  t("...Whop's answer is applied at once through the same SQL function", db.calls.some(x => x[0] === "athlevo_apply_whop_coaching_event" && x[1].p_event.membership.cancel_at_period_end === true));
  t("...the athlete sees no next billing date", c.body.subscription.next_billing_at === null && c.body.subscription.can_resume === true);
  const r = await run(h, { method: "POST", headers: { authorization: "Bearer tok" }, body: { op: "resume" } });
  t("resume undoes the cancellation", r.code === 200 && whopLog.some(x => x[0] === "cancel" && x[2] === false));
  const m = await run(h, { method: "GET", headers: { authorization: "Bearer tok" }, query: { op: "manage" } });
  t("manage returns Whop's billing page", m.code === 200 && m.body.url === "https://whop.com/billing/manage/abc");
  const evil = makeCoachingBillingHandler({ env: STAGING, db, now: () => NOW, whopFor: mockWhop([], { membership: { manage_url: "https://evil.example/whop.com/x" } }) });
  const em = await run(evil, { method: "GET", headers: { authorization: "Bearer tok" }, query: { op: "manage" } });
  t("a manage link that is not on whop.com is never returned", em.code === 502);
}

section("Start paid coaching now");
{
  const trial = o => Object.assign({ id: "sub_n", athlete_id: "ath_n", kind: "trial", tier: "coaching", billing_period: "monthly", price_cents: 199900, status: "trialing", whop_membership_id: "mem_N", trial_ends_at: new Date(NOW + 5 * DAY).toISOString(), first_paid_at: null, cancel_at_period_end: false }, o);
  const AT = "2026-12-19T00:00:00.000Z";
  const go = async (sub, body, over = {}, extra = {}) => {
    const log = [], sent = [], db = mockDb({ users: { tok: { id: "ath_n", email: "n@test" } }, mode: "whop_managed", sub, ...extra });
    let end = sub.trial_ends_at;
    const whop = { getMembership: async id => ({ id, status: "trialing", plan: { id: "plan_sbx_MONTH" }, current_period_end: end, cancel_at_period_end: false }), getPlan: async () => ({ renewal_price: 1999 }),
      setNextCharge: async (id, iso) => { log.push([id, iso]); end = iso; return { id, status: "trialing", current_period_end: iso }; }, ...over };
    if (extra.manual) { const read = db.read; db.read = async p => p.startsWith("coaching_enrollments") ? { ok: true, rows: [{ id: 1 }] } : read(p); }
    const h = makeCoachingBillingHandler({ env: STAGING, db, now: () => NOW, whopFor: () => whop, sendEmail: async m => { sent.push(m); return "sent"; } });
    return { r: await run(h, { method: "POST", headers: { authorization: "Bearer tok" }, body: { op: "start_now", ...body } }), log, sent, db };
  };
  const q = startNowQuote(trial(), NOW), yes = { accepted_terms: true, first_charge_at: q.first_charge_at, total_cents: q.total_cents };
  t("the first charge is the next 8:00 AM in the Philippines", q.first_charge_at === AT && /December 19, 2026/.test(q.first_charge_display) && /8:00/.test(q.first_charge_display), q.first_charge_display);
  t("never less than an hour away", new Date(earliestChargeAt(Date.parse("2026-12-18T23:30:00Z"))).toISOString() === "2026-12-20T00:00:00.000Z");
  t("the amount is the one this subscription was sold for", startNowQuote(trial({ price_cents: 223888 }), NOW).total_cents === 223888 && q.total_cents === 199900);
  t("only for a running free trial", [{ status: "active", first_paid_at: AT }, { status: "canceling", cancel_at_period_end: true }, { kind: "direct" }, { kind: "renewal" }, { whop_membership_id: null }, { trial_ends_at: AT }].every(o => startNowQuote(trial(o), NOW) === null));
  const ok = await go(trial(), yes);
  const events = ok.db.calls.filter(x => x[0] === "athlevo_apply_whop_coaching_event").map(x => x[1].p_event);
  t("the same subscription is moved, once", ok.r.code === 200 && ok.log.length === 1 && ok.log[0][0] === "mem_N" && ok.log[0][1] === AT, JSON.stringify(ok.r.body));
  t("...what was agreed is on record first, with no payment", events.length === 2 && events[0].payload.step === "agreed" && events[0].payload.agreed.total_cents === 199900 && events.every(e => e.payment === null));
  t("...the new trial end is saved, and one email names amount, date and how to cancel", ok.db.calls.some(x => x[0] === "write" && x[3].trial_ends_at === AT && x[3].first_charge_reminder_sent_at) && ok.sent.length === 1 && /1,999/.test(ok.sent[0].text) && /December 19/.test(ok.sent[0].text) && /subscription/.test(ok.sent[0].text));
  const bad = [await go(trial(), { ...yes, accepted_terms: false }), await go(trial(), { ...yes, total_cents: 223888 }), await go(trial(), { ...yes, first_charge_at: "2026-12-20T00:00:00.000Z" }),
    await go(trial({ status: "active", first_paid_at: AT }), yes), await go(trial(), yes, {}, { mode: "legacy_manual" }), await go(trial(), yes, {}, { manual: true }),
    await go(trial(), yes, { getPlan: async () => ({ renewal_price: 2238.88 }) }), await go(trial(), yes, { getMembership: async id => ({ id, status: "active", plan: { id: "p" } }) })];
  t("no agreement, other amount or date, already paying, paid by hand, or Whop disagrees: nothing moves", bad.every(x => x.r.code >= 400 && !x.log.length && !x.sent.length), bad.map(x => x.r.code).join());
  // One athlete accepts another monthly price, on the same subscription.
  const AG = { ...STAGING, WHOP_COACHING_AGREED_PRICES: JSON.stringify({ sub_n: { plan: "plan_sbx_AGREED", cents: 223888 }, sub_bad: { plan: "x", cents: 5 } }) };
  const deal = coachingBillingConfig(AG).agreedPrices.sub_n, aq = startNowQuote(trial(), NOW, undefined, deal), ayes = { accepted_terms: true, first_charge_at: aq.first_charge_at, total_cents: aq.total_cents };
  const goA = async (sub, body, over = {}) => {
    const log = [], sent = [], db = mockDb({ users: { tok: { id: "ath_n", email: "n@test" } }, mode: "whop_managed", sub }); let end = sub.trial_ends_at, sched = null;
    const whop = { getMembership: async id => ({ id, status: "trialing", plan: { id: "plan_sbx_MONTH" }, current_period_end: end, scheduled_variant_id: sched }), getPlan: async id => ({ renewal_price: id === "plan_sbx_AGREED" ? 2238.88 : 1999, billing_period: 30, currency: "php" }),
      setNextCharge: async (id, iso) => { log.push(["date", iso]); end = iso; return { id, status: "trialing", current_period_end: iso }; }, schedulePlan: async (id, plan) => { log.push(["plan", plan]); sched = plan; }, ...over };
    const h = makeCoachingBillingHandler({ env: AG, db, now: () => NOW, whopFor: () => whop, sendEmail: async m => { sent.push(m); return "sent"; } });
    return { r: await run(h, { method: "POST", headers: { authorization: "Bearer tok" }, body: { op: "start_now", ...body } }), log, sent, db };
  };
  t("an agreed price is offered only to its own subscription, and broken entries are dropped", aq.total_cents === 223888 && /1,999/.test(aq.was_total_display) && !q.was_total_display && !coachingBillingConfig(AG).agreedPrices.sub_bad);
  t("...with more than a full day's notice", Date.parse(aq.first_charge_at) - NOW > 86400000, aq.first_charge_at);
  t("...and not again once accepted", startNowQuote(trial({ price_cents: 223888 }), NOW, undefined, deal) === null);
  t("until it is accepted, the athlete's page shows the price they have", /1,999/.test(athleteSubscriptionView(trial(), NOW, undefined, deal).price_display) && /2,238\.88/.test(athleteSubscriptionView(trial({ price_cents: 223888 }), NOW, undefined, deal).price_display));
  const a = await goA(trial(), ayes);
  t("accepted: first the date, then the price, on the same subscription", a.r.code === 200 && a.log.map(x => x[0]).join() === "date,plan" && a.db.calls.some(x => x[0] === "write" && x[3].price_cents === 223888 && x[3].trial_ends_at === aq.first_charge_at), JSON.stringify([a.r, a.log]));
  t("...the email names the new and the earlier terms, and never calls it a tax", a.sent.length === 1 && /2,238\.88/.test(a.sent[0].text) && /1,999/.test(a.sent[0].text) && !/VAT|tax/i.test(a.sent[0].text));
  const back = await goA(trial(), ayes, { schedulePlan: async () => { const e = new Error("x"); e.status = 400; throw e; } });
  t("if Whop refuses the price, the date is put back and nothing is saved", back.r.code === 502 && back.log.length === 2 && back.log[1][1] === new Date(trial().trial_ends_at).toISOString() && !back.sent.length && !back.db.calls.some(x => x[0] === "write"));
  const badA = [await goA(trial(), { ...ayes, total_cents: 199900 }), await goA(trial(), ayes, { getPlan: async () => ({ renewal_price: 1999, billing_period: 30, currency: "php" }) })];
  t("the old amount, or a plan with another price, moves nothing", badA.every(x => x.r.code === 409 && !x.log.length));
  t("Whop's messages keep the agreed price", offerForVariant(coachingBillingConfig(AG), "plan_sbx_AGREED").priceCents === 223888 && offerForVariant(coachingBillingConfig(STAGING), "plan_sbx_AGREED") === null);
  const no = await go(trial(), yes, { setNextCharge: async () => { const e = new Error("x"); e.status = 403; throw e; } });
  t("if Whop refuses, the trial continues and the athlete is told so", no.r.code === 502 && /trial continues/.test(no.r.body.error) && !no.sent.length && !no.db.calls.some(x => x[0] === "write"));
  let held = null;
  const lost = await go(trial(), yes, { setNextCharge: async (id, iso) => { held = iso; throw new Error("timeout"); }, getMembership: async id => ({ id, status: "trialing", plan: { id: "p" }, current_period_end: held || trial().trial_ends_at }) });
  t("if the answer is lost but Whop did move it, that is what is recorded", lost.r.code === 200 && lost.sent.length === 1);
}

section("Subscription view: cancellation timing");
{
  const trialCancel = athleteSubscriptionView({ tier: "plan", status: "canceling", cancel_at_period_end: true, trial_ends_at: "2026-12-25T02:00:00Z", access_ends_at: "2026-12-25T02:00:00Z", first_paid_at: null }, NOW);
  t("cancelled in trial: no billing date, access to trial end", trialCancel.in_trial && trialCancel.next_billing_at === null && trialCancel.access_ends_at === "2026-12-25T02:00:00Z");
  const paidCancel = athleteSubscriptionView({ tier: "guided", status: "canceling", cancel_at_period_end: true, current_period_end: "2027-01-24T02:00:00Z", access_ends_at: "2027-01-24T02:00:00Z", first_paid_at: "2026-12-25T02:00:00Z" }, NOW);
  t("cancelled after paying: access kept to the period end", !paidCancel.in_trial && paidCancel.access_ends_at === "2027-01-24T02:00:00Z" && /period ends/.test(paidCancel.status_label));
  const active = athleteSubscriptionView({ tier: "guided", status: "active", current_period_end: "2027-01-24T02:00:00Z", first_paid_at: "2026-12-25T02:00:00Z" }, NOW);
  t("active: next billing is the period end", active.next_billing_at === "2027-01-24T02:00:00Z" && active.can_cancel);
  const failed = athleteSubscriptionView({ tier: "plan", status: "past_due", last_failure_message: "Card declined" }, NOW);
  t("failed payment is shown with a reason", failed.payment_problem === "Card declined");
}

section("Reminder cron");
{
  const sent = [];
  const state = { users: {}, due: [{ id: "sub_r", athlete_id: "ath_r", tier: "plan", trial_ends_at: new Date(NOW + 60 * 3600e3).toISOString(), whop_membership_id: "mem_R" }] };
  const db = mockDb(state);
  const h = makeCoachingBillingHandler({ env: STAGING, db, now: () => NOW, whopFor: mockWhop([]), sendEmail: async (msg, o) => { sent.push([msg, o]); return "sent"; } });
  const no = await run(h, { method: "GET", query: { op: "reminders" } });
  const wrong = await run(h, { method: "GET", headers: { authorization: "Bearer nope" }, query: { op: "reminders" } });
  t("the cron needs CRON_SECRET", no.code === 401 && wrong.code === 401 && !sent.length);
  const ok = await run(h, { method: "GET", headers: { authorization: "Bearer cron_test_secret" }, query: { op: "reminders" } });
  t("due reminders are emailed once with an idempotency key", ok.code === 200 && ok.body.sent === 1 && sent[0][1].idempotencyKey === "trial-reminder-sub_r");
  const claim = db.calls.find(x => x[0] === "athlevo_claim_trial_reminders");
  t("the daily run claims a 72-hour window (always ≥ 48 hours' notice)", claim && claim[1].p_window_hours === 72);
  t("the sent time is recorded", db.calls.some(x => x[0] === "write" && /coaching_subscriptions/.test(x[1]) && x[3].first_charge_reminder_sent_at));
  const fail = makeCoachingBillingHandler({ env: STAGING, db: mockDb(state), now: () => NOW, whopFor: mockWhop([]), sendEmail: async () => "error" });
  const fr = await run(fail, { method: "GET", headers: { authorization: "Bearer cron_test_secret" }, query: { op: "reminders" } });
  t("a failed send is not marked sent (retried next run)", fr.body.failed === 1 && fr.body.sent === 0);
  const prodDb = mockDb(state);
  const prod = makeCoachingBillingHandler({ env: { ATHLEVO_ENV: "production", CRON_SECRET: "cron_test_secret" }, db: prodDb, now: () => NOW, sendEmail: async () => "sent" });
  const pr = await run(prod, { method: "GET", headers: { authorization: "Bearer cron_test_secret" }, query: { op: "reminders" } });
  t("in production (not configured) the cron does nothing", pr.code === 200 && pr.body.skipped && !prodDb.calls.length);
}

/* ══════ Coach Studio funnel ══════ */
section("Coach Studio funnel");
{
  const inv = (o = {}) => Object.assign({ status: "active", expires_at: new Date(NOW + 10 * DAY).toISOString(), opened_at: null, redeemed_by: null }, o);
  const red = { status: "redeemed", redeemed_by: "a", redeemed_at: new Date(NOW - DAY).toISOString(), expires_at: new Date(NOW + DAY).toISOString() };
  const cases = [
    [inv(), null, "invited", "invited"],
    [inv({ opened_at: new Date(NOW - 3 * DAY).toISOString() }), null, "opened", "invited"],
    [inv({ expires_at: new Date(NOW - DAY).toISOString() }), null, "expired", "expired"],
    [inv(red), { status: "trialing", trial_started_at: new Date(NOW - DAY).toISOString() }, "trial_active", "activated"],
    [inv(red), { status: "active", first_paid_at: new Date(NOW).toISOString(), trial_started_at: "x" }, "converted", "converted"],
    [inv(red), { status: "canceling", canceled_during_trial: true, trial_started_at: "x" }, "cancelled", "cancelled"],
    [inv(red), { status: "canceled", canceled_during_trial: true, trial_started_at: "x" }, "cancelled", "cancelled"],
    [inv(red), { status: "expired", trial_started_at: "x" }, "expired", "expired"]
  ];
  for (const [i, s, stage, bucket] of cases) {
    const st = inviteStage(i, s, NOW);
    t(`stage ${stage} → bucket ${bucket}`, st === stage && funnelBucket(st) === bucket, `${st}/${funnelBucket(st)}`);
  }
  const fu = followUps(inv(red), { status: "trialing", trial_ends_at: new Date(NOW + 30 * 3600e3).toISOString(), trial_started_at: new Date(NOW - 5 * DAY).toISOString() }, NOW);
  t("a trial ending within 48 hours asks for a personal check-in", fu.some(x => /48 hours/.test(x)));
  t("a failed payment asks for follow-up", followUps(inv(red), { status: "past_due" }, NOW).length > 0);
  const stats = conversionStats([
    { sub: { trial_started_at: "x", first_paid_at: "y", status: "active" } },
    { sub: { trial_started_at: "x", status: "canceled", canceled_during_trial: true } },
    { sub: { trial_started_at: "x", status: "trialing" } },
    { sub: null }
  ]);
  t("trial-to-paid counts only decided trials", stats.conversion_rate === 50 && stats.conversion_rate_all === 33.3 && stats.decided === 2, JSON.stringify(stats));
}

section("Coach Studio page functions");
{
  const src = (await import("node:fs")).readFileSync(new URL("../js/coachStudio.js", import.meta.url), "utf8");
  const names = [...src.matchAll(/^  (?:async )?function (\w+)/gm)].map(m => m[1]);
  const dupes = names.filter((n, i) => names.indexOf(n) !== i);
  t("no two page functions share a name (a later one silently replaces the first)", names.length > 50 && !dupes.length, dupes.join(", "));
}

/* ══════ Manual clients: billing state and renewal terms ══════ */
section("Billing state and renewals");
{
  const today = "2026-12-23";
  const enr = (extra = {}) => ({ source: "manual", status: "active", period_start: "2026-12-10", period_end: "2027-01-09", ...extra });
  t("a roster entry alone is unpaid (free app)", billingState({ account: null, subscriptions: [], enrollments: [], today }).state === "unpaid");
  t("a running manual period is a manual subscription", billingState({ account: { billing_mode: "legacy_manual" }, enrollments: [enr()], today }).state === "manual");
  t("an ended manual period is expired", billingState({ account: { billing_mode: "legacy_manual" }, enrollments: [enr({ period_end: "2026-12-01", period_start: "2026-11-01" })], today }).state === "expired");
  t("a Whop trial is a free trial", billingState({ account: { billing_mode: "whop_managed" }, subscriptions: [{ status: "trialing", trial_ends_at: "2026-12-30T00:00:00Z", created_at: "x" }], today }).state === "trial");
  t("a paid Whop subscription is a Whop subscription", billingState({ account: { billing_mode: "whop_managed" }, subscriptions: [{ status: "active", first_paid_at: "x", current_period_end: "2027-01-20T00:00:00Z", created_at: "x" }], today }).state === "whop");
  const pend = billingState({ account: { billing_mode: "legacy_manual" }, enrollments: [enr()], subscriptions: [{ kind: "renewal", status: "pending_checkout", renewal_authorized_at: "x", renewal_first_charge_at: "2027-01-10T00:00:00+08:00", created_at: "x" }], today });
  t("an authorised renewal keeps the client on the manual state until it is paid", pend.state === "manual" && pend.renewal.authorized && /first charge/.test(pend.detail));
  const late = billingState({ account: { billing_mode: "whop_managed" }, subscriptions: [{ status: "active", first_paid_at: "x", current_period_end: "2026-12-23T16:00:00Z", created_at: "x" }], today });
  t("a protected client with nothing recorded is shown as manual, not unpaid", billingState({ account: { billing_mode: "legacy_manual", legacy_protected: true }, enrollments: [], today }).state === "manual_pending");
  t("a prepaid period that starts later shows its start date", /Starts 2027-01-04 · paid until 2027-04-03/.test(billingState({ account: { billing_mode: "legacy_manual", legacy_protected: true }, enrollments: [enr({ period_start: "2027-01-04", period_end: "2027-04-03" })], today }).detail));
  const mt = billingState({ account: { billing_mode: "legacy_manual", legacy_protected: true }, enrollments: [enr({ is_trial: true, price_cents: 0, period_start: "2026-12-23", period_end: "2026-12-29" })], today });
  t("a manual trial is shown as a free trial with its end date", mt.state === "trial" && /Ends 2026-12-29/.test(mt.detail) && mt.manual_trial.running);
  const mtEnd = billingState({ account: { billing_mode: "legacy_manual", legacy_protected: true }, enrollments: [enr({ is_trial: true, price_cents: 0, period_start: "2026-12-01", period_end: "2026-12-07" })], today });
  t("an ended manual trial is shown as trial ended, not as a paid client", mtEnd.label === "Trial ended");
  const ad = renewalDisclosure({ tier: "coaching", period: "quarterly", priceCents: 459900, firstChargeAt: "2026-12-29T16:00:00Z", paidUntil: "2026-12-29", afterTrial: true, nowMs: Date.parse("2026-12-23T08:00:00Z") });
  t("after a manual trial: no additional trial, nothing today, trial unchanged", ad.after_trial && ad.due_today_cents === 0 && ad.terms.some(x => /no additional free trial/i.test(x)) && /Free trial until/.test(ad.paid_until_label) && /Dec.*30/.test(ad.first_billing_date_display));
  t("Coach Studio shows Whop dates on the Manila calendar", /2026-12-24/.test(late.detail));
  const d = renewalDisclosure({ tier: "guided", period: "monthly", priceCents: 199800, firstChargeAt: "2027-01-09T16:00:00Z", paidUntil: "2027-01-09" });
  t("renewal terms: agreed price plus 12% tax, no trial, first charge after the paid period",
    d.total_cents === 223776 && d.terms.some(x => /no free trial/i.test(x)) && /Jan/.test(d.first_billing_date_display) && /paid until/i.test(d.terms[0]));
  const body = renewalCheckoutBody({ cfg: { productId: "prod_X", deployment: "staging", accountId: null }, terms: { periodDays: 30 },
    sub: { price_cents: 199800, tier: "guided", billing_period: "monthly", checkout_ref: REF, renewal_first_charge_at: "2027-01-09T16:00:00Z" }, returnUrl: "https://x/trial/complete", nowMs: Date.parse("2026-12-23T03:00:00Z") });
  t("renewal checkout: nothing due today, hidden plan at the agreed price, no trial, starting on the first charge date, linked by reference",
    body.variant.initial_price === 0 && body.variant.renewal_price === 1998 && body.variant.trial_period_days === 0 && body.variant.visibility === "hidden" &&
    body.variant.metadata.subscription_starts_at === "2027-01-09T16:00:00.000Z" && body.metadata.athlevo_checkout_ref === REF && body.metadata.athlevo_kind === "renewal");
}

{
  const late = renewalCheckoutBody({ cfg: { productId: "prod_X", deployment: "staging" }, terms: { periodDays: 30 },
    sub: { price_cents: 199800, tier: "guided", billing_period: "monthly", checkout_ref: REF, renewal_first_charge_at: "2026-12-23T02:55:00Z" }, returnUrl: "x", nowMs: Date.parse("2026-12-23T03:00:00Z") });
  t("renewal checkout after the paid period ended: first period charged at checkout, no scheduled start", late.variant.initial_price === 0 && late.variant.renewal_price === 1998 && !late.variant.metadata);
}

console.log(`\n${p} passed, ${f} failed`);
process.exit(f ? 1 : 0);
