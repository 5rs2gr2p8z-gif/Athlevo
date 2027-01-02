/*
 * The coaching prices of 2027-01-02, and what keeps them from changing by accident.
 * One price list (js/offerCatalog.js) decides what every page shows; the Whop plan decides what is charged. These tests
 * fail when the two could part, when a page calls part of the price a tax, or when an earlier subscriber would pay more.
 * Nothing is contacted. Run: node tests/coaching-prices.test.mjs
 */
import { readFileSync } from "node:fs";
import { makeCoachingBillingHandler, handleCoachingWebhook } from "../lib/server/whopCoachingEndpoint.js";
import { coachingBillingConfig, offerFor, offerForVariant, checkoutDisclosure, directDisclosure, trialReminderEmail } from "../lib/server/whopCoachingBilling.js";
import { checkCheckout } from "../lib/server/checkoutWatch.js";

let p = 0, f = 0;
const t = (n, c, e) => { if (c) p++; else { f++; console.log("FAIL — " + n, e === undefined ? "" : JSON.stringify(e)); } };
const NOW = Date.parse("2027-01-04T02:00:00Z"), REF = "aaaaaaaa-1111-4111-8111-111111111111";
const PRICE = { weekly: 67088, monthly: 223888, quarterly: 515088 }, WAS = { weekly: 59900, monthly: 199900, quarterly: 459900 };
const SHOWN = { weekly: "₱670.88", monthly: "₱2,238.88", quarterly: "₱5,150.88" }, DAYS = { weekly: 7, monthly: 30, quarterly: 90 };
// The plans in the live Whop account. A plan's price cannot be read here; the daily self-test on production compares it.
const TRIAL = { weekly: "plan_PF6s7heN71fZs", monthly: "plan_4SCUei2zPhpzT", quarterly: "plan_juBNwQ8eBbTcu" };
const DIRECT = { weekly: "plan_vBukrYXPwK1Ie", monthly: "plan_hDJUZKlOh47fW", quarterly: "plan_yqpGaomVihZNl" };
const OLD_TRIAL = { weekly: "plan_oldTW", monthly: "plan_oldTM", quarterly: "plan_oldTQ" };
const OLD_DIRECT = { weekly: "plan_4BUucrYMEk3sV", monthly: "plan_3pGWMhZQ4tgao", quarterly: "plan_GVaCzhEaR6wbL" };
const PROD = {
  ATHLEVO_ENV: "production", SUPABASE_URL: "x", SUPABASE_SERVICE_ROLE_KEY: "x", WHOP_COACHING_API_KEY: "k", WHOP_COACHING_PRODUCT_ID: "prod_live", WHOP_COACHING_BILLING_ENABLED: "true",
  WHOP_COACHING_VARIANT_WEEKLY: OLD_TRIAL.weekly, WHOP_COACHING_VARIANT_MONTHLY: OLD_TRIAL.monthly, WHOP_COACHING_VARIANT_QUARTERLY: OLD_TRIAL.quarterly
};
const cfg = coachingBillingConfig(PROD), periods = Object.keys(PRICE), quiet = async fn => { const e = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = e; } };
await import("../js/offerCatalog.js"); const O = globalThis.AthlevoOffers;

/* The price list */
t("the three prices", periods.every(k => O.byTier.coaching.prices[k].cents === PRICE[k]));
t("nothing is added to them", O.taxPercent === 0);
t("every price is shown to the centavo", periods.every(k => O.peso(PRICE[k]) === SHOWN[k]));

/* How /join shows a price: the base rate, the adjustment in it, and the total that is charged */
for (const k of periods) {
  const o = offerFor("coaching", k), c = O.byTier.coaching.prices[k];
  t(`${k}: the base rate plus exactly 12% is the price charged`, c.baseCents === WAS[k] && Math.round(c.baseCents * 1.12) === PRICE[k] && o.priceCents === PRICE[k] && o.totalCents === PRICE[k]);
  t(`${k}: the parts shown add up`, o.baseDisplay === O.peso(WAS[k]) && o.adjustmentPercent === 12 && o.adjustmentDisplay === O.pesoExact(PRICE[k] - WAS[k]) && o.totalDisplay === SHOWN[k], o);
}
t("a service without a base rate shows only its price", !("baseDisplay" in offerFor("plan", "monthly")));

/* Which plan is sold */
t("production sells the plans made for these prices", periods.every(k => cfg.planIds["coaching:" + k] === TRIAL[k] && cfg.directPlanIds[k] === DIRECT[k]));
t("six different plans, none of them an earlier one", new Set([...Object.values(TRIAL), ...Object.values(DIRECT)]).size === 6 && ![...Object.values(TRIAL), ...Object.values(DIRECT)].some(id => cfg.earlierPlans[id]));
t("the checkout is ready with them", cfg.configured && cfg.directReady && cfg.checkoutEnabled, cfg.problems);
t("an old trial plan left in the settings can never be sold again", !Object.values(cfg.planIds).some(id => Object.values(OLD_TRIAL).includes(id)));
t("staging never gets a live plan", !JSON.stringify((c => [c.planIds, c.directPlanIds])(coachingBillingConfig({ ...PROD, ATHLEVO_ENV: "staging", WHOP_ENVIRONMENT: "sandbox" }))).match(new RegExp([...Object.values(TRIAL), ...Object.values(DIRECT)].join("|"))));

/* What the customer reads before paying */
for (const k of periods) {
  const now = directDisclosure("coaching", NOW, undefined, k), later = checkoutDisclosure("coaching", NOW, undefined, k);
  t(`${k}, paid now: due today and the recurring price are the full price`, now.due_today_display === SHOWN[k] && now.total_display === SHOWN[k] && now.terms.join(" ").includes(SHOWN[k]), now);
  t(`${k}, free trial: nothing today, then the full price`, later.total_display === SHOWN[k] && later.terms.join(" ").includes(SHOWN[k]), later);
  t(`${k}: no part of the price is called a tax`, !/VAT|12\s?%|incl\w* tax/i.test(JSON.stringify([now, later])));
}

/* People who subscribed before keep their price */
t("earlier plans are still recognised, at the price they were sold at", periods.every(k => [OLD_TRIAL[k], OLD_DIRECT[k]].every(id => { const o = offerForVariant(cfg, id); return o && o.period === k && o.priceCents === WAS[k]; })));
t("new plans are recognised at the new price", periods.every(k => offerForVariant(cfg, TRIAL[k]).priceCents === PRICE[k]));
for (const [what, plan, metadata, cents] of [
  ["a renewal on an earlier plan keeps the earlier price", OLD_TRIAL.monthly, {}, WAS.monthly],
  ["a page opened before the change records what it really charged", "plan_x", { athlevo_checkout_ref: REF, athlevo_kind: "direct", athlevo_period: "quarterly", athlevo_price_cents: "459900" }, WAS.quarterly],
  ["a new trial is recorded at the new price", TRIAL.monthly, { athlevo_checkout_ref: REF, athlevo_kind: "trial", athlevo_period: "monthly" }, PRICE.monthly]
]) {
  const calls = [];
  await handleCoachingWebhook({ event: { type: "membership.activated", data: { id: "mem_1", status: "active", plan: { id: plan }, metadata } }, webhookId: "w1", env: PROD,
    db: { configured: true, rpc: async (fn, a) => { calls.push([fn, a]); return {}; } }, whop: { getMembership: async () => { throw new Error("offline"); } } });
  const al = calls.find(c => c[0] === "athlevo_align_subscription_offer");
  t(what, al && al[1].p_price_cents === cents, al);
}
const mail = cents => trialReminderEmail({ to: "a@test", name: "A", tier: "coaching", period: "monthly", priceCents: cents, trialEndsAt: "2027-01-10T02:00:00Z", appUrl: "https://x" }).text;
t("the reminder before the first charge names that trial's own price", /₱1,999/.test(mail(WAS.monthly)) && !/2,238/.test(mail(WAS.monthly)) && /₱2,238\.88/.test(mail(PRICE.monthly)));

/* Starting a checkout */
function shop({ sub, payments = [] }) {
  const made = [], closed = [], wrote = [];
  const read = async q => ({ ok: true, rows: q.startsWith("profiles") ? [{ role: "athlete" }] : q.startsWith("coaching_subscriptions") && sub && !(/whop_checkout_config_id=not\.is\.null/.test(q) && !sub.whop_checkout_config_id) ? [{ ...sub }] : [] });
  const write = async (q, m, body) => { wrote.push(body); if (sub && q.startsWith("coaching_subscriptions")) Object.assign(sub, body); return { ok: true, rows: [] }; };
  const db = { configured: true, user: async () => ({ id: "ath", email: "a@test" }), read, write, rpc: async fn => /start/.test(fn) ? { state: "ok", checkout_ref: REF, subscription_id: "s1" } : "eligible" };
  const whop = { getPlan: async id => ({ id, trial_period_days: 0, renewal_price: PRICE[periods.find(k => DIRECT[k] === id)] / 100 }),
    createCheckoutConfiguration: async b => { made.push(b.variant_id); return { id: "ch_new" }; }, deleteCheckoutConfiguration: async id => { closed.push(id); },
    getCheckoutConfiguration: async id => ({ id, metadata: { athlevo_checkout_ref: REF } }), listPayments: async () => ({ data: payments, page_info: { has_next_page: false } })
  };
  const h = makeCoachingBillingHandler({ env: PROD, db, now: () => NOW, whopFor: () => whop });
  return { made, closed, wrote, sub, start: body => quiet(async () => {
    const r = {}; r.status = c => (r.code = c, r); r.json = b => (r.body = b, r); r.setHeader = () => {};
    await h({ method: "POST", headers: { authorization: "Bearer t" }, query: {}, body: { op: "start", accepted_terms: true, ...body } }, r); return r;
  }) };
}
const row = more => ({ id: "s1", athlete_id: "ath", kind: "trial", status: "pending_checkout", checkout_ref: REF, whop_checkout_config_id: null, whop_membership_id: null, whop_plan_id: null, price_cents: WAS.monthly, created_at: new Date(NOW).toISOString(), ...more });
for (const k of periods) {
  const b = shop({ sub: row({ kind: "direct" }) }), rb = await b.start({ kind: "direct", period: k });
  t(`${k} paid now: the new plan and the new price`, rb.code === 200 && b.made.join() === DIRECT[k] && b.sub.price_cents === PRICE[k], [rb.body, b.made, b.sub]);
}
/* The daily self-test on production compares every plan in Whop with the price list */
const plans = change => async id => {
  for (const [set, trial] of [[TRIAL, 7], [DIRECT, 0]]) for (const k of periods) if (set[k] === id) return { renewal_price: PRICE[k] / 100, initial_price: 0, currency: "php", billing_period: DAYS[k], trial_period_days: trial, visibility: trial ? "archived" : "hidden", ...change(id) };
  throw Object.assign(new Error("no"), { status: 404 });
};
const selfTest = change => checkCheckout({ cfg, env: { ...PROD, SIGNUP_ALERT_EMAIL: "o@test.ph", RESEND_API_KEY: "k" }, nowMs: NOW, whop: { getPlan: plans(change), createCheckoutConfiguration: async () => ({ id: "ch" }), deleteCheckoutConfiguration: async () => {} },
  db: { rpc: async () => "eligible", read: async () => ({ ok: true, rows: [] }) } });
t("three paid plans right, three trial plans closed: nothing to report", (await selfTest(() => ({}))).ok);
for (const [what, id, wrong] of [["a trial plan Whop still sells", TRIAL.monthly, { visibility: "hidden" }], ["a paid plan at the earlier price", DIRECT.quarterly, { renewal_price: 4599 }], ["a trial plan put back on sale to everyone", TRIAL.weekly, { visibility: "visible" }], ["a paid plan with a free trial", DIRECT.weekly, { trial_period_days: 7 }], ["a wrong billing period", DIRECT.monthly, { billing_period: 90 }]]) {
  const r = await selfTest(x => x === id ? wrong : {});
  t(`the daily self-test reports ${what}`, !r.ok && r.checks.filter(c => !c.ok).length === 1, r.checks.filter(c => !c.ok));
}

/* The database file says the same, for when it may be applied */
const sql = readFileSync("db/whop-billing/20270102000100_coaching_prices.sql", "utf8");
t("the prepared database prices are the same", periods.every(k => sql.includes(`when 'coaching:${k}' then ${PRICE[k]}`)));
t("it changes no stored subscription", !/\b(update|delete|insert|alter table)\b/i.test(sql.replace(/--.*/g, "")));

console.log(`coaching-prices: ${p} passed, ${f} failed`);
process.exit(f ? 1 : 0);
