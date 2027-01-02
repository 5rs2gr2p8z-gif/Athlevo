/*
 * Buying coaching directly (/join), next to the 7-day free trial (/trial): prices and terms shown,
 * what is sent to Whop, who is refused, how Whop's messages are read, and what Coach Studio counts.
 * The database rules are covered in tests/whop-coaching-billing-db.test.mjs.
 */
import { readFileSync } from "node:fs";
import { makeCoachingBillingHandler, handleCoachingWebhook } from "../lib/server/whopCoachingEndpoint.js";
import { directDisclosure, directCheckoutBody, coachingBillingConfig, normalizeMembership, directOfferOf } from "../lib/server/whopCoachingBilling.js";
import { makeTrialOps, conversionStats } from "../lib/server/coachStudio/trials.js";

let p = 0, f = 0;
const t = (n, c, e) => { c ? (p++, console.log("PASS — " + n)) : (f++, console.log("FAIL — " + n + (e ? "  [" + e + "]" : ""))); };
const NOW = Date.parse("2027-01-04T02:00:00Z"), DAY = 86400000;
const REF = "aaaaaaaa-1111-4111-8111-111111111111";
const PROD = {
  ATHLEVO_ENV: "production", SUPABASE_URL: "x", SUPABASE_SERVICE_ROLE_KEY: "x", WHOP_COACHING_API_KEY: "k", WHOP_COACHING_PRODUCT_ID: "prod_live",
  WHOP_COACHING_VARIANT_WEEKLY: "plan_TW", WHOP_COACHING_VARIANT_MONTHLY: "plan_TM", WHOP_COACHING_VARIANT_QUARTERLY: "plan_TQ", WHOP_COACHING_BILLING_ENABLED: "true"
};
// The fixed no-trial plans in the live Whop account, and the price each one charges.
const LIVE = { weekly: "plan_vBukrYXPwK1Ie", monthly: "plan_hDJUZKlOh47fW", quarterly: "plan_yqpGaomVihZNl" };
const LIVE_TRIAL = { weekly: "plan_PF6s7heN71fZs", monthly: "plan_4SCUei2zPhpzT", quarterly: "plan_juBNwQ8eBbTcu" };
const EXPECT = { weekly: [670.88, 7, "₱670.88", "₱670.88/week"], monthly: [2238.88, 30, "₱2,238.88", "₱2,238.88/month"], quarterly: [5150.88, 90, "₱5,150.88", "₱5,150.88/3 months"] };

function setup({ env = PROD, state = "eligible", role = "athlete", start, email = "new@test", whopError } = {}) {
  const log = [], whop = [];
  const db = {
    configured: true,
    async user(tok) { return tok === "tok" ? { id: "ath", email } : null; },
    async rpc(fn, a) {
      log.push([fn, a]);
      if (fn === "athlevo_direct_purchase_state") return state;
      if (fn === "athlevo_start_direct_purchase") return start || { state: "ok", checkout_ref: REF, subscription_id: "s1" };
      if (fn === "athlevo_start_self_serve_trial") return { state: "ok", checkout_ref: REF, subscription_id: "s1" };
      if (fn === "athlevo_self_serve_trial_state") return "eligible";
      return {};
    },
    async read(path) { return { ok: true, rows: path.startsWith("profiles") ? [{ role }] : [] }; },
    async write(...a) { log.push(["write", ...a]); return { ok: true, rows: [] }; }
  };
  const h = makeCoachingBillingHandler({ env, db, now: () => NOW, whopFor: () => ({ getPlan: async id => ({ id, trial_period_days: 0, renewal_price: EXPECT[Object.keys(LIVE).find(k => LIVE[k] === id)][0] }), createCheckoutConfiguration: async b => { whop.push(b); if (whopError) throw whopError; return { id: "ch_1", plan: { id: "plan_new" } }; } }) });
  return { log, whop, run: async (method, data, signedIn = true) => {
    const r = {}; r.status = c => (r.code = c, r); r.json = b => (r.body = b, r); r.setHeader = () => {};
    await h({ method, headers: signedIn ? { authorization: "Bearer tok" } : {}, query: method === "GET" ? data : {}, body: method === "POST" ? data : undefined }, r);
    return r;
  } };
}

for (const [period, [price, days, total, label]] of Object.entries(EXPECT)) {
  const d = directDisclosure("coaching", NOW, undefined, period);
  t(`${period}: price and total due today are shown`, d.price_display === label && d.due_today_display === total && d.total_display === total, JSON.stringify([d.price_display, d.total_display]));
  t(`${period}: the next charge is one billing period away`, Date.parse(d.next_billing_date) === NOW + days * DAY && d.period_phrase === `every ${days} days`);
  t(`${period}: the terms cover today's charge, renewal and cancelling, and never mention a trial`,
    /charged today/.test(d.terms[0]) && /renews automatically/.test(d.terms[1]) && /until you cancel/.test(d.terms[1]) && /Cancel any time/.test(d.terms[3]) && !/trial/i.test(d.terms.join(" ")));
  const s = setup();
  const r = await s.run("POST", { op: "start", kind: "direct", period, accepted_terms: true });
  const b = s.whop[0];
  t(`${period}: opens the fixed no-trial plan and never asks Whop to create one (the live key may not)`,
    r.code === 200 && b.variant_id === LIVE[period] && !b.variant && b.mode === "payment", JSON.stringify(b));
  t(`${period}: the page says what that plan charges`, r.body.disclosure.price_display === label && r.body.disclosure.due_today_display === total);
  t(`${period}: the plan is recorded with the checkout`, s.log.some(l => l[0] === "write" && l[3] && l[3].whop_plan_id === LIVE[period] && l[3].whop_checkout_config_id === "ch_1"), JSON.stringify(s.log));
  t(`${period}: tagged so the payment finds the athlete`, b.metadata.athlevo_checkout_ref === REF && b.metadata.athlevo_kind === "direct" && b.metadata.athlevo_period === period && b.redirect_url === `https://athlevo.org/join/complete?ref=${REF}`);
  const m = normalizeMembership({ id: "mem", status: "active", plan: { id: "plan_new" }, metadata: b.metadata });
  t(`${period}: what Whop sends back is read as the same option and price`, m.checkout_kind === "direct" && directOfferOf(m).period === period && directOfferOf(m).priceCents === Math.round(price * 100));
}

{ // the trial link still uses the trial plans
  const s = setup();
  await s.run("POST", { op: "start", kind: "trial", tier: "coaching", period: "monthly", accepted_terms: true });
  t("the free trial still opens the trial plan", s.whop[0].variant_id === LIVE_TRIAL.monthly && !s.whop[0].variant && s.whop[0].metadata.athlevo_kind === "trial");
}
{
  const s = setup(), r = await s.run("POST", { op: "start", kind: "direct", accepted_terms: true });
  t("monthly is the default", r.body.disclosure.billing_period === "monthly");
  const o = await s.run("GET", { op: "offer", kind: "direct" }, false);
  t("signed out: three options with monthly first choice, no trial terms", o.body.default_period === "monthly" && o.body.offers.map(x => x.period).join() === "weekly,monthly,quarterly" && !/trial/i.test(JSON.stringify(o.body.offers.map(x => x.disclosure))));
  t("starting needs a sign-in", (await s.run("POST", { op: "start", kind: "direct", accepted_terms: true }, false)).code === 401);
  t("starting needs the terms confirmed", (await setup().run("POST", { op: "start", kind: "direct" })).code === 400);
  t("an unknown billing period is refused", (await setup().run("POST", { op: "start", kind: "direct", period: "yearly", accepted_terms: true })).code === 400);
}
for (const st of ["already_subscribed", "legacy_account", "private_offer"]) {
  const s = setup({ state: st, start: { state: st } });
  const o = await s.run("GET", { op: "offer", kind: "direct" }), r = await s.run("POST", { op: "start", kind: "direct", accepted_terms: true });
  t(`${st}: not eligible, refused, and Whop is never called`, o.body.eligible === false && r.code === 409 && r.body.state === st && s.whop.length === 0);
}
{
  const s = setup({ role: "coach" }), r = await s.run("POST", { op: "start", kind: "direct", accepted_terms: true });
  t("coaches cannot buy coaching", r.code === 409 && s.whop.length === 0);
}
for (const [name, env, email, open] of [
  ["checkout off: closed", { ...PROD, WHOP_COACHING_BILLING_ENABLED: "" }, "new@test", false],
  ["testers only: closed to others", { ...PROD, WHOP_COACHING_BILLING_ENABLED: "testers", WHOP_COACHING_BILLING_TESTERS: "me@test" }, "new@test", false],
  ["testers only: open to a tester", { ...PROD, WHOP_COACHING_BILLING_ENABLED: "testers", WHOP_COACHING_BILLING_TESTERS: "me@test" }, "me@test", true],
  ["a trial plan set as a paid plan: closed, never a surprise trial", { ...PROD, WHOP_COACHING_VARIANT_DIRECT_MONTHLY: LIVE_TRIAL.monthly }, "new@test", false],
  ["the same plan set twice: closed", { ...PROD, WHOP_COACHING_VARIANT_DIRECT_MONTHLY: LIVE.weekly }, "new@test", false]
]) {
  const s = setup({ env, email }), r = await s.run("POST", { op: "start", kind: "direct", accepted_terms: true }), o = await s.run("GET", { op: "offer", kind: "direct" });
  t(name, r.code === (open ? 200 : 503) && s.whop.length === (open ? 1 : 0) && o.body.checkout_enabled === open);
}
{ // the live plan ids never leak into staging, which has its own Whop
  const c = coachingBillingConfig({ ...PROD, ATHLEVO_ENV: "staging", WHOP_ENVIRONMENT: "sandbox" });
  t("staging never uses the live plans", !c.directReady && Object.values(c.directPlanIds).every(v => v === null));
}
{ // Whop refuses (2026-12-27: 403 on every paid checkout): the buyer is told nothing was charged and offered GCash
  const s = setup({ whopError: Object.assign(new Error("no"), { status: 403, body: { error: { type: "forbidden" } } }) });
  const err = console.error; console.error = () => {};
  const r = await s.run("POST", { op: "start", kind: "direct", accepted_terms: true }); console.error = err;
  t("Whop refusing says nothing was charged", r.code === 502 && r.body.state === "payment_unavailable" && /Nothing was charged/.test(r.body.error) && !s.log.some(l => l[0] === "write"));
  const js = readFileSync("js/coachingBilling.js", "utf8"), card = js.slice(js.indexOf("function gcashCard"), js.indexOf("async function chooseOffer"));
  t("...and the page offers GCash with the same account, once", /don't need to register again/.test(card) && /pay only once/.test(card) && /Message us to pay by GCash/.test(card) && /m\.me\/61574957235305/.test(js));
}
{ // webhook: price and option from the checkout metadata
  const calls = [];
  const md = directCheckoutBody({ cfg: coachingBillingConfig(PROD), checkoutRef: REF, tier: "coaching", period: "weekly", returnUrl: "x" }).metadata;
  await handleCoachingWebhook({ event: { type: "membership.activated", data: { id: "mem_1", status: "active", plan: { id: "plan_new" }, metadata: md } }, webhookId: "w1", env: PROD,
    db: { configured: true, rpc: async (fn, a) => { calls.push([fn, a]); return {}; } }, whop: { getMembership: async () => { throw new Error("offline"); } } });
  const al = calls.find(c => c[0] === "athlevo_align_subscription_offer");
  t("the option paid for is the one recorded, even from an older tab", al && al[1].p_period === "weekly" && al[1].p_price_cents === 67088 && al[1].p_checkout_ref === REF);
  t("the database is told it was a direct purchase", calls.find(c => c[0] === "athlevo_apply_whop_coaching_event")[1].p_event.membership.checkout_kind === "direct");
  t("a trial membership is never read as a direct purchase", directOfferOf(normalizeMembership({ id: "m", metadata: { athlevo_kind: "trial", athlevo_period: "weekly", athlevo_price_cents: "59900" } })) === null);
}
{ // Coach Studio: direct purchases are listed, but never counted as trials
  const base = { invite_id: null, coach_id: null, tier: "coaching", billing_period: "monthly", created_at: new Date(NOW - 3 * DAY).toISOString() };
  const subs = [
    { ...base, id: "1", athlete_id: "a", kind: "direct", status: "active", first_paid_at: base.created_at },
    { ...base, id: "2", athlete_id: "b", kind: "direct", status: "pending_checkout" },
    { ...base, id: "3", athlete_id: "c", kind: "trial", status: "active", trial_started_at: base.created_at, first_paid_at: base.created_at },
    { ...base, id: "4", athlete_id: "d", kind: "renewal", status: "pending_checkout" }];
  const ops = makeTrialOps({ sbRead: async q => ({ ok: true, rows: q.startsWith("coaching_subscriptions") ? subs : [] }), env: PROD, now: () => NOW });
  const [, b] = await ops.opTrials({ role: "admin", userId: "x" });
  t("one paid without a trial, one converted trial", b.paid_direct === 1 && b.counts.converted === 1 && b.counts.invited === 0, JSON.stringify([b.paid_direct, b.counts]));
  t("the trial-to-paid rate ignores direct purchases", b.stats.trials_started === 1 && conversionStats([{ sub: subs[0] }]).trials_started === 0);
  t("an unfinished checkout is a follow-up for the coach", b.invites.find(i => i.id === "app-2").follow_ups.join() === "Opened the coaching checkout but did not pay. Check in on Messenger.");
  t("renewals stay out of this list", b.invites.length === 3);
}
{
  const routes = JSON.parse(readFileSync("vercel.json", "utf8")).rewrites, to = s => (routes.find(r => r.source === s) || {}).destination;
  t("/join and /trial are separate pages", to("/join") === "/join.html" && to("/join/complete") === "/join.html" && to("/trial") === "/trial.html" && to("/trial/complete") === "/trial.html");
  const join = readFileSync("join.html", "utf8"), trial = readFileSync("trial.html", "utf8");
  t("the coaching link's page and preview never mention a trial", !/trial/i.test(join) && /free trial/i.test(trial));
  const v = x => x.match(/coachingBilling\.js\?v=(\d+)/)[1];
  t("both load the same script version", v(join) === v(trial) && v(join) === v(readFileSync("subscription.html", "utf8")));
}
console.log(`\n${p} passed, ${f} failed`);
if (f) process.exit(1);
