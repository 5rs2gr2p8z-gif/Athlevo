/*
 * Athlevo — Whop-managed coaching subscriptions (server side).
 *
 * One public service, Athlevo Coaching, with a 7-day free trial and three billing options:
 *   ₱670.88/week, ₱2,238.88/month (the default), ₱5,150.88/3 months      (js/offerCatalog.js tier "coaching")
 * and two private alternatives a coach can offer, each only through its own invitation:
 *   ₱999/month    Personalized Training Plan  (tier "plan")
 *   ₱4,998/month  Dedicated 1-on-1 Coaching   (tier "performance")
 * Guided (tier "guided") can no longer be started; subscriptions already on it keep working.
 * Every subscription starts from a unique trial invitation generated in Coach Studio.
 *
 * Responsibilities, in this file:
 *   coachingBillingConfig(env)       which Whop environment and variants this deployment uses, and
 *                                    whether checkout is switched on. Staging can only use the
 *                                    Whop sandbox; production checkout stays off until
 *                                    WHOP_COACHING_BILLING_ENABLED=true is set after approval.
 *   makeWhopV1Client()               the Whop REST client (v1). Server-side key only.
 *   classifyWhopEvent() / buildCoachingEvent()
 *                                    turn a signature-verified delivery (plus Whop's own current
 *                                    membership, fetched from the API) into the input of
 *                                    athlevo_apply_whop_coaching_event(). Only memberships created
 *                                    by an Athlevo checkout (metadata athlevo_checkout_ref, or one of
 *                                    the coaching variants) are coaching events; everything else
 *                                    keeps going to the original handler untouched.
 *   handleCoachingWebhook()          verified delivery → one atomic, idempotent database call.
 *   makeCoachingBillingHandler()     the athlete endpoints (invite preview, redeem + checkout,
 *                                    status, cancel, resume, manage payment method) and the
 *                                    48-hour reminder sweep.
 *
 * Card data never reaches Athlevo: the athlete enters it in Whop's embedded checkout (an iframe
 * served by Whop) and manages it in Whop's billing portal. Payloads are stripped of payment-method
 * details, billing addresses and IP addresses before they are stored.
 */

import crypto from "node:crypto";
import "../../js/offerCatalog.js";

const OFFERS = globalThis.AthlevoOffers;
export const TRIAL_DAYS = 7;
export const PERIOD_DAYS = 30; // monthly; every period's length is in js/offerCatalog.js

/**
 * The trial and billing period customers are told about. Always 7 days + the period's own length
 * (7, 30 or 90 days) in production.
 * Staging only may shorten both (WHOP_COACHING_TEST_TRIAL_DAYS / WHOP_COACHING_TEST_PERIOD_DAYS) so a
 * full lifecycle (first charge, renewal, failure) can be tested in sandbox within days; the sandbox
 * test plans must be configured with the same lengths.
 */
export function billingTerms(env = process.env, period = "monthly") {
  const realDays = (OFFERS.periods[period] || OFFERS.periods.monthly).days;
  const deployment = String((env && env.ATHLEVO_ENV) || "production").trim().toLowerCase() || "production";
  const clampDays = (v, d) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n >= 1 && n <= 60 ? n : d; };
  const test = deployment !== "production";
  const trialDays = test ? clampDays(env && env.WHOP_COACHING_TEST_TRIAL_DAYS, TRIAL_DAYS) : TRIAL_DAYS;
  const periodDays = test ? clampDays(env && env.WHOP_COACHING_TEST_PERIOD_DAYS, realDays) : realDays;
  const testCycle = trialDays !== TRIAL_DAYS || periodDays !== realDays;
  const days = n => n === 1 ? "1 day" : `${n} days`;
  return {
    trialDays, periodDays, testCycle,
    trialLabel: days(trialDays),
    trialAdj: trialDays === 1 ? "1-day" : `${trialDays}-day`,
    periodPhrase: periodDays === 1 ? "every day" : `every ${periodDays} days`,
    periodNote: periodDays !== realDays ? "" : period === "weekly" ? " (weekly billing)" : period === "quarterly" ? " (3 months)" : " (one monthly coaching period)",
    periodName: `${periodDays}-day period`,
    reminderHours: testCycle ? Math.min(48, trialDays * 12) : 48
  };
}
/** Tiers a new trial invitation can be made for: the public service first, then the private ones. */
export const INVITE_TIERS = Object.freeze(["coaching", "plan", "performance"]);
export const WHOP_COACHING_VERSION = "whop-coaching-v1";

/**
 * Whop adds sales tax on top of the base price (owner decision, 2026-12-20). Whop works out and
 * remits the tax from the billing address; 12% is what it charges in the Philippines, and every
 * charge shown to an athlete uses it. Display only: the amount charged always comes from Whop.
 */
export const TAX_RATE_PERCENT = OFFERS.taxPercent;
/** What the athlete is told about tax. With no tax on top, only what Whop itself may add abroad. */
const TAX_TERM = TAX_RATE_PERCENT
  ? `Tax is ${TAX_RATE_PERCENT}% for billing addresses in the Philippines. Whop calculates it from your billing address, so it can differ if you live elsewhere.`
  : `${OFFERS.taxNote} Whop, our payment provider, works them out from your billing address.`;
/** The tax fields of a disclosure; null when nothing is added, so no page shows a ₱0 tax line. */
const taxFields = taxText => ({
  tax_display: TAX_RATE_PERCENT ? `${taxText} (${TAX_RATE_PERCENT}%)` : null,
  tax_note: OFFERS.taxNote,
  tax_phrase: TAX_RATE_PERCENT ? `${taxText} tax (${TAX_RATE_PERCENT}%)` : null
});
const ANY_TAX = TAX_RATE_PERCENT ? "" : " (plus any applicable taxes)";
/** " (₱1,999 plus ₱239.88 tax)" after a total, or nothing when the total is the price itself. */
const breakdown = (price, tax) => TAX_RATE_PERCENT ? ` (${price} plus ${tax} tax)` : "";
const pesoExact = OFFERS.pesoExact;

/** Can a new subscription start on this tier and billing period today? */
export function isSellable(tier, period = "monthly") {
  const t = OFFERS.byTier[tier];
  return Boolean(INVITE_TIERS.includes(tier) && t && t.selling && t.selling.includes(period));
}
/** The one service an invitation opens. Invitations made for Guided now open Athlevo Coaching. */
export function invitedTier(recommendedTier) {
  return recommendedTier === "guided" ? "coaching" : recommendedTier;
}

/** How a price is made up, for /join: the base rate and the pricing adjustment in it (not a tax). Display only. */
function priceParts(price) {
  if (!price.baseCents || price.baseCents >= price.cents) return {};
  const added = price.cents - price.baseCents;
  return { baseDisplay: OFFERS.peso(price.baseCents), adjustmentDisplay: pesoExact(added), adjustmentPercent: Math.round(added / price.baseCents * 100) };
}

/** One billing option of one service, for display. Includes options existing athletes are on. */
export function offerFor(tier, period = "monthly") {
  const t = OFFERS.byTier[tier];
  const price = t && t.prices && t.prices[period];
  if (!price) return null;
  const totalCents = OFFERS.withTax(price.cents);
  return Object.freeze({
    taxCents: totalCents - price.cents, totalCents, taxPercent: TAX_RATE_PERCENT,
    taxDisplay: pesoExact(totalCents - price.cents), totalDisplay: OFFERS.totalText(totalCents),
    tier, period, periodLabel: OFFERS.periods[period].label,
    name: t.privateName || t.name, tagline: t.privateTagline || t.tagline, includes: t.includes.slice(),
    priceCents: price.cents, currency: "PHP", display: OFFERS.peso(price.cents), per: OFFERS.periods[period].per,
    ...priceParts(price)
  });
}
/** Every billing option an invitation for this tier offers (Athlevo Coaching has three). */
export function offersForInvite(recommendedTier) {
  const tier = invitedTier(recommendedTier);
  const t = OFFERS.byTier[tier];
  return ((INVITE_TIERS.includes(tier) && t && t.selling) || []).map(period => offerFor(tier, period));
}

/* ── Configuration ─────────────────────────────────────────────────────── */

const SANDBOX_API = "https://sandbox-api.whop.com/api/v1";
const PRODUCTION_API = "https://api.whop.com/api/v1";

/**
 * A monthly price offered to one trial athlete when they start paying early, by subscription id:
 * {"<subscription id>":{"plan":"plan_…","cents":223888}}. It counts only once the athlete accepts it on their
 * Subscription page; until then, and if they never do, the subscription keeps the price it was sold at.
 */
function readAgreedPrices(text) {
  let all = null;
  try { all = JSON.parse(String(text || "").trim() || "{}"); } catch { console.error("[coaching-billing] WHOP_COACHING_AGREED_PRICES is not valid JSON"); }
  const out = {};
  for (const [id, x] of Object.entries(all && typeof all === "object" ? all : {})) {
    if (x && /^plan_[A-Za-z0-9_]+$/.test(x.plan) && Number.isInteger(x.cents) && x.cents > 0) out[id] = { plan: x.plan, cents: x.cents };
  }
  return out;
}

/**
 * The live Whop plans for today's prices (js/offerCatalog.js), made by hand in Whop, hidden, under Athlevo Coaching
 * Membership. Plan ids are public: they are in checkout links. A Whop plan keeps its price for everyone already on it,
 * so a new price always means new plans here; the plans they replace move to EARLIER_PLANS, which keeps recognising
 * them at the price they were sold at. `trial` plans start with 7 free days, `direct` plans charge at once.
 */
const COACHING_PLANS = Object.freeze({
  trial: { weekly: "plan_PF6s7heN71fZs", monthly: "plan_4SCUei2zPhpzT", quarterly: "plan_juBNwQ8eBbTcu" },
  direct: { weekly: "plan_vBukrYXPwK1Ie", monthly: "plan_hDJUZKlOh47fW", quarterly: "plan_yqpGaomVihZNl" }
});
const EARLIER_PLANS = Object.freeze({
  plan_4BUucrYMEk3sV: { period: "weekly", cents: 59900 },
  plan_3pGWMhZQ4tgao: { period: "monthly", cents: 199900 },
  plan_GVaCzhEaR6wbL: { period: "quarterly", cents: 459900 }
});
/** What the plans in WHOP_COACHING_VARIANT_WEEKLY/_MONTHLY/_QUARTERLY cost in production: they are the earlier trial plans. */
const EARLIER_TRIAL_CENTS = Object.freeze({ weekly: 59900, monthly: 199900, quarterly: 459900 });

// STAGING BRANCH ONLY, never on main: the Whop sandbox plans at today's prices (trials last 1 day there). The ids in
// the staging environment are the earlier test plans, recognised like the earlier live ones.
const SANDBOX_PLANS = Object.freeze({
  trial: { weekly: "plan_128ckYmu082Gu", monthly: "plan_EyEQzipgxnVhp", quarterly: "plan_qICUNxUeqFoiq" },
  direct: { weekly: "plan_wG4mNIgR9F1Y6", monthly: "plan_cgAvsS6jOzfSk", quarterly: "plan_wBlPmglE71E0b" }
});

export function coachingBillingConfig(env = process.env) {
  const deployment = String(env.ATHLEVO_ENV || "production").trim().toLowerCase() || "production";
  const isProduction = deployment === "production";
  const whopEnv = String(env.WHOP_ENVIRONMENT || (isProduction ? "production" : "sandbox")).trim().toLowerCase();
  const problems = [];
  if (!isProduction && whopEnv !== "sandbox") problems.push("non-production deployments must use the Whop sandbox");
  if (isProduction && whopEnv !== "production") problems.push("production must use Whop production");
  const apiBase = whopEnv === "sandbox" ? SANDBOX_API : PRODUCTION_API;
  const variant = name => String(env[`WHOP_COACHING_VARIANT_${name}`] || "").trim() || null;
  // Production uses today's plans from the code, so a release changes the price shown and the price charged together.
  // The ids in the environment only say that coaching billing is set up here; their plans are the earlier ones.
  const setUp = Object.keys(COACHING_PLANS.trial).some(p => variant(p.toUpperCase()));
  const onStaging = deployment === "staging";
  const trial = p => onStaging ? SANDBOX_PLANS.trial[p] : (isProduction ? (setUp ? COACHING_PLANS.trial[p] : null) : variant(p.toUpperCase())) || null;
  // "tier:period" → Whop plan id. Guided is kept so existing subscriptions on it are still recognised.
  const planIds = {
    "coaching:weekly": trial("weekly"),
    "coaching:monthly": trial("monthly"),
    "coaching:quarterly": trial("quarterly"),
    "plan:monthly": variant("PLAN"),
    "performance:monthly": variant("ONE_ON_ONE"),
    "guided:monthly": variant("GUIDED")
  };
  // Fixed plans without a trial for /join. Kept apart from planIds: those are the trial plans.
  const direct = p => onStaging ? SANDBOX_PLANS.direct[p] : variant(`DIRECT_${p.toUpperCase()}`) || (isProduction ? COACHING_PLANS.direct[p] : null) || null;
  const directPlanIds = { weekly: direct("weekly"), monthly: direct("monthly"), quarterly: direct("quarterly") };
  const earlierPlans = { ...EARLIER_PLANS };
  if (isProduction || onStaging) for (const [period, cents] of Object.entries(EARLIER_TRIAL_CENTS)) {
    const old = onStaging && variant(`DIRECT_${period.toUpperCase()}`); if (old) earlierPlans[old] = { period, cents };
    const id = variant(period.toUpperCase());
    if (id && !Object.values(planIds).includes(id) && !Object.values(directPlanIds).includes(id)) earlierPlans[id] = { period, cents };
  }
  const agreedPrices = readAgreedPrices(env.WHOP_COACHING_AGREED_PRICES || (env.ATHLEVO_ENV === "staging" ? '{"519cec42-0dd6-447f-8f08-ce0b5bd39c31":{"plan":"plan_PBPiQt8yp9tzC","cents":223888},"2e5214e7-9ae5-4bbd-9ef5-d2ab4f1712df":{"plan":"plan_PBPiQt8yp9tzC","cents":223888}}' : ""));
  const apiKey = String(env.WHOP_COACHING_API_KEY || env.WHOP_API_KEY || "").trim();
  // Renewal links for clients who paid by GCash need a payment plan each. In production only a separate, restricted key
  // may create one (WHOP_RENEWAL_API_KEY); the key that runs the checkout cannot. Without it no renewal link is made.
  const renewalApiKey = String(env.WHOP_RENEWAL_API_KEY || "").trim() || (isProduction ? "" : apiKey);
  // "true" opens checkout to everyone. "testers" opens it only to the sign-ins listed (by email) in
  // WHOP_COACHING_BILLING_TESTERS: a controlled first run in production before checkout goes public.
  const switchMode = String(env.WHOP_COACHING_BILLING_ENABLED || "").trim().toLowerCase();
  const switchedOn = switchMode === "true";
  const testerEmails = switchMode === "testers"
    ? String(env.WHOP_COACHING_BILLING_TESTERS || "").split(",").map(e => e.trim().toLowerCase()).filter(e => /^[^@\s]+@[^@\s]+$/.test(e))
    : [];
  if (!apiKey) problems.push("WHOP_COACHING_API_KEY is not set");
  if (["weekly", "monthly", "quarterly"].some(p => !planIds[`coaching:${p}`])) problems.push("the three Athlevo Coaching variant ids are not set");
  const appUrl = String(env.APP_URL || (isProduction ? "https://athlevo.org" : "")).replace(/\/+$/, "");
  return {
    deployment, isProduction, whopEnvironment: whopEnv, apiBase, apiKey, renewalApiKey, planIds, directPlanIds, earlierPlans, agreedPrices,
    // /join opens only when every option has its own plan, and none of them is a trial plan.
    directReady: Object.values(directPlanIds).every(Boolean) && new Set(Object.values(directPlanIds)).size === 3
      && !Object.values(directPlanIds).some(id => Object.values(planIds).includes(id)),
    accountId: String(env.WHOP_ACCOUNT_ID || "").trim() || null,
    // The Whop product renewals are billed under (Athlevo Coaching). Without it, no renewal link opens.
    productId: String(env.WHOP_COACHING_PRODUCT_ID || "").trim() || null,
    apiVersionDate: String(env.WHOP_API_VERSION_DATE || "").trim() || null,
    appUrl,
    configured: problems.length === 0,
    checkoutEnabled: switchedOn && problems.length === 0,
    testerEmails: problems.length === 0 ? testerEmails : [],
    problems
  };
}

/** Whether checkout is open for this signed-in user: open to everyone, or this user is a listed tester. */
export function checkoutOpenFor(cfg, user) {
  if (cfg.checkoutEnabled) return true;
  const email = user && typeof user.email === "string" ? user.email.trim().toLowerCase() : "";
  return Boolean(email) && Array.isArray(cfg.testerEmails) && cfg.testerEmails.includes(email);
}

/** The Whop plan id for one option, or null when this deployment has none for it. */
export function variantFor(cfg, tier, period) { return cfg.planIds[`${tier}:${period}`] || null; }
/** The option a Whop plan id stands for, or null when it is not one of ours. */
export function offerForVariant(cfg, variantId) {
  if (!variantId) return null;
  const key = Object.keys(cfg.planIds).find(k => cfg.planIds[k] === variantId);
  if (!key) return earlierOffer(cfg, variantId) || agreedOffer(cfg, variantId);
  const [tier, period] = key.split(":");
  return offerFor(tier, period);
}

/** Athlevo Coaching, monthly, at a price one athlete accepted (see readAgreedPrices). */
export function agreedOffer(cfg, variantId) {
  const found = variantId && Object.values(cfg.agreedPrices || {}).find(x => x.plan === variantId);
  return found ? offerAt("coaching", "monthly", found.cents) : null;
}
/** Athlevo Coaching on a plan sold at an earlier price: its subscribers keep that price. */
function earlierOffer(cfg, variantId) {
  const found = (cfg.earlierPlans || {})[variantId];
  return found ? offerAt("coaching", found.period, found.cents) : null;
}
function offerAt(tier, period, cents) {
  const offer = offerFor(tier, period);
  return offer && offer.priceCents !== cents ? { ...offer, priceCents: cents, display: OFFERS.peso(cents), ...totalsOf(cents) } : offer;
}
function totalsOf(cents) {
  const total = OFFERS.withTax(cents);
  return { taxCents: total - cents, totalCents: total, taxDisplay: pesoExact(total - cents), totalDisplay: OFFERS.totalText(total) };
}

/* ── Whop REST client (v1) ─────────────────────────────────────────────── */

const WHOP_TIMEOUT_MS = 8000;
export function makeWhopV1Client(cfg, fetchImpl = globalThis.fetch, { timeoutMs = WHOP_TIMEOUT_MS } = {}) {
  async function request(path, { method = "GET", body } = {}) {
    if (!cfg.apiKey) { const e = new Error("Whop is not configured"); e.status = 503; throw e; }
    const headers = { Authorization: `Bearer ${cfg.apiKey}`, Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (cfg.apiVersionDate) headers["Api-Version-Date"] = cfg.apiVersionDate;
    const res = await fetchImpl(`${cfg.apiBase}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!res.ok) { const e = new Error(`Whop API ${res.status}`); e.status = res.status; e.body = data; throw e; }
    return data;
  }
  const id = v => encodeURIComponent(String(v));
  return {
    request,
    getMembership: mid => request(`/memberships/${id(mid)}`),
    getPayment: pid => request(`/payments/${id(pid)}`),
    listPayments: params => request(`/payments?${new URLSearchParams(params)}`),
    getPlan: vid => request(`/plans/${id(vid)}`),
    // One more try when Whop did not answer or had a fault of its own. A payment page nobody opens charges nothing,
    // so a second one is harmless. An answer that refuses the request (4xx) is final.
    async createCheckoutConfiguration(body) {
      const create = () => request(`/checkout_configurations`, { method: "POST", body });
      try { return await create(); } catch (e) { if (e && e.status && e.status < 500) throw e; return create(); }
    },
    getCheckoutConfiguration: cid => request(`/checkout_configurations/${id(cid)}`),
    // Stops an unpaid payment page from being used.
    deleteCheckoutConfiguration: cid => request(`/checkout_configurations/${id(cid)}`, { method: "DELETE" }),
    // Schedules (true) or undoes (false) a cancellation at the end of the current period. During the
    // trial that is the trial end, so the first charge never happens.
    setCancelAtPeriodEnd: (mid, value) => request(`/memberships/${id(mid)}`, { method: "PATCH", body: { cancel_at_period_end: Boolean(value) } }),
    // Moves the next automatic charge of this same membership. Whop accepts only a time after today in UTC.
    setNextCharge: (mid, iso) => request(`/memberships/${id(mid)}`, { method: "PATCH", body: { current_period_end: iso } }),
    // Moves the SAME membership to another plan from its next charge on. Whop tells the buyer the new price.
    schedulePlan: (mid, planId) => request(`/memberships/${id(mid)}`, { method: "PATCH", body: { scheduled_variant_id: planId } })
  };
}

/* ── Payload helpers (pure) ────────────────────────────────────────────── */

function pick(obj, keys) {
  for (const k of keys) if (obj && obj[k] != null && obj[k] !== "") return obj[k];
  return null;
}
function toIso(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number") return new Date(v < 1e12 ? v * 1000 : v).toISOString();
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}
/** Money is { amount: "999.00", currency } on the current API, a plain number of major units before. */
export function moneyCents(v) {
  if (v == null) return null;
  if (typeof v === "object") {
    const n = Number(v.amount);
    return Number.isFinite(n) ? Math.round(n * 100) : null;
  }
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function checkoutRefOf(obj) {
  const md = obj && obj.metadata;
  const ref = md && typeof md === "object" ? md.athlevo_checkout_ref : null;
  return typeof ref === "string" && UUID.test(ref) ? ref.toLowerCase() : null;
}

/** Which Athlevo checkout a membership came from, as our server wrote it into the checkout metadata. */
function checkoutKindOf(obj) {
  const kind = obj && obj.metadata && typeof obj.metadata === "object" ? obj.metadata.athlevo_kind : null;
  return ["trial", "direct", "renewal"].includes(kind) ? kind : null;
}
/**
 * A direct purchase has its own Whop plan, not one of the configured ones: the option and the price it
 * was sold at come from the metadata our server wrote, so a later price change never rewrites it.
 */
export function directOfferOf(m) {
  if (!m || m.checkout_kind !== "direct") return null;
  const offer = offerFor("coaching", m.checkout_period);
  const sold = Number(m.checkout_price_cents);
  return offer && Number.isInteger(sold) && sold > 0 ? { tier: "coaching", period: m.checkout_period, priceCents: sold } : null;
}

const SENSITIVE_KEYS = new Set([
  "payment_method_details", "payment_instrument", "billing_address", "shipping_address", "ip_address",
  "user_agent", "client_secret", "card", "risk_analysis", "risk_signals", "verification_checks", "evidence",
  "phone_number", "customer_phone", "license_key"
]);
// Any key that names a card or payment-instrument detail, whatever Whop nests it under.
const SENSITIVE_PATTERN = /card|last_?4|\bbin\b|cvc|cvv|exp_(month|year)|fingerprint|payment_method|wallet|iban|account_number/i;
/** A copy safe to store: no payment instrument, address, IP, phone or secret fields, bounded size. */
export function sanitizePayload(value, depth = 0) {
  if (depth > 6) return null;
  if (Array.isArray(value)) return value.slice(0, 20).map(v => sanitizePayload(v, depth + 1));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEYS.has(k) || SENSITIVE_PATTERN.test(k)) continue;
      out[k] = sanitizePayload(v, depth + 1);
    }
    return out;
  }
  if (typeof value === "string") return value.slice(0, 500);
  return value;
}

export function eventType(event) {
  return String((event && (event.type || event.action || event.event)) || "").toLowerCase();
}

/** Which ids a delivery refers to, whatever the resource. */
export function eventRefs(event) {
  const d = (event && event.data) || {};
  const type = eventType(event);
  const out = { type, membershipId: null, paymentId: null, checkoutRef: null, variantId: null };
  if (type.startsWith("membership.")) {
    out.membershipId = pick(d, ["id"]);
    out.variantId = pick(d, ["variant_id", "plan_id"]) || (d.plan && d.plan.id) || null;
    out.checkoutRef = checkoutRefOf(d);
  } else if (type.startsWith("payment.")) {
    out.paymentId = pick(d, ["id"]);
    out.membershipId = pick(d, ["membership_id"]) || (d.membership && d.membership.id) || null;
    out.variantId = pick(d, ["variant_id", "plan_id"]) || (d.plan && d.plan.id) || null;
    out.checkoutRef = checkoutRefOf(d);
  } else if (type.startsWith("refund.")) {
    out.paymentId = pick(d, ["payment_id"]) || (d.payment && d.payment.id) || null;
  } else if (type.startsWith("dispute.")) {
    out.paymentId = (d.payment && d.payment.id) || pick(d, ["payment_id"]);
    out.variantId = pick(d, ["variant_id"]);
  }
  return out;
}

export function normalizeMembership(m) {
  if (!m || typeof m !== "object") return null;
  return {
    id: pick(m, ["id"]),
    status: String(pick(m, ["status"]) || "").toLowerCase() || null,
    cancel_at_period_end: m.cancel_at_period_end === true,
    current_period_start: toIso(pick(m, ["current_period_start", "renewal_period_start"])),
    current_period_end: toIso(pick(m, ["current_period_end", "renewal_period_end", "expires_at"])),
    canceled_at: toIso(pick(m, ["canceled_at"])),
    updated_at: toIso(pick(m, ["updated_at"])),
    variant_id: pick(m, ["variant_id", "plan_id"]) || (m.plan && m.plan.id) || null,
    scheduled_variant_id: pick(m, ["scheduled_variant_id"]) || null,
    user_id: pick(m, ["user_id"]) || (m.user && m.user.id) || null,
    member_id: pick(m, ["member_id"]) || (m.member && m.member.id) || null,
    checkout_ref: checkoutRefOf(m),
    checkout_kind: checkoutKindOf(m),
    checkout_period: (m.metadata && typeof m.metadata === "object" && m.metadata.athlevo_period) || null,
    checkout_price_cents: (m.metadata && typeof m.metadata === "object" && Number(m.metadata.athlevo_price_cents)) || null
  };
}

export function normalizePayment(p, type) {
  if (!p || typeof p !== "object") return null;
  const isRefund = String(type || "").startsWith("refund.");
  return {
    id: isRefund ? pick(p, ["payment_id"]) || pick(p, ["id"]) : pick(p, ["id"]),
    status: String(pick(p, ["status", "substatus"]) || "").toLowerCase() || null,
    total_cents: moneyCents(pick(p, ["total", "amount_charged", "final_amount", "amount"])),
    refunded_cents: moneyCents(isRefund ? pick(p, ["amount"]) : pick(p, ["refunded_amount"])),
    membership_id: pick(p, ["membership_id"]) || (p.membership && p.membership.id) || null,
    checkout_ref: checkoutRefOf(p),
    failure_message: pick(p, ["failure_message", "decline_code"]),
    paid_at: toIso(pick(p, ["paid_at", "created_at"])),
    billing_reason: pick(p, ["billing_reason"])
  };
}

/** True when a membership was sold through an Athlevo coaching checkout. */
export function isCoachingMembership(m, cfg) {
  if (!m) return false;
  if (m.checkout_ref) return true;
  return Boolean(offerForVariant(cfg, m.variant_id));
}

/**
 * Gather everything Athlevo needs about a verified delivery: the payment (for refunds and
 * disputes, fetched by id) and Whop's CURRENT membership (fetched by id). Fetch failures fall back
 * to the signed payload. Returns { coaching, input } where input is the SQL function's argument.
 */
export async function buildCoachingEvent(event, webhookId, cfg, whop) {
  const type = eventType(event);
  const refs = eventRefs(event);
  const data = (event && event.data) || {};
  let payment = null;
  let membership = null;

  if (type.startsWith("payment.")) payment = normalizePayment(data, type);
  if (type.startsWith("refund.") || type.startsWith("dispute.")) {
    let raw = type.startsWith("dispute.") ? data.payment : null;
    if (refs.paymentId && whop) { try { raw = await whop.getPayment(refs.paymentId); } catch { /* payload only */ } }
    payment = normalizePayment(raw || {}, "payment.x") || {};
    payment.id = payment.id || refs.paymentId;
    if (type.startsWith("refund.")) payment.refunded_cents = Math.max(payment.refunded_cents || 0, moneyCents(data.amount) || 0);
  }
  if (type.startsWith("membership.")) membership = normalizeMembership(data);

  const membershipId = refs.membershipId || (payment && payment.membership_id) || null;
  if (membershipId && whop) {
    try {
      const fresh = normalizeMembership(await whop.getMembership(membershipId));
      if (fresh && fresh.id) {
        // Keep the checkout reference the payload carried if the API read omits metadata.
        fresh.checkout_ref = fresh.checkout_ref || (membership && membership.checkout_ref) || (payment && payment.checkout_ref) || null;
        fresh.checkout_kind = fresh.checkout_kind || (membership && membership.checkout_kind) || null;
        fresh.checkout_period = fresh.checkout_period || (membership && membership.checkout_period) || null;
        fresh.checkout_price_cents = fresh.checkout_price_cents || (membership && membership.checkout_price_cents) || null;
        membership = fresh;
      }
    } catch { /* signed payload only */ }
  }
  if (!membership && membershipId) membership = { id: membershipId, checkout_ref: (payment && payment.checkout_ref) || null };

  const coaching = Boolean(
    (membership && isCoachingMembership(membership, cfg)) ||
    (payment && payment.checkout_ref) ||
    offerForVariant(cfg, refs.variantId)
  );

  // A membership object with no status is only an id carrier: drop the state part.
  const membershipInput = membership && membership.status ? membership : (membership ? { id: membership.id, checkout_ref: membership.checkout_ref } : null);
  return {
    coaching,
    input: {
      webhook_id: webhookId,
      event_type: type,
      membership: membershipInput,
      payment,
      payload: sanitizePayload({ type, data })
    }
  };
}

/* ── Disclosure shown before authorization (pure) ──────────────────────── */

const MANILA = "Asia/Manila";
export function formatManilaDate(ms) {
  return new Intl.DateTimeFormat("en-PH", { timeZone: MANILA, weekday: "short", month: "long", day: "numeric", year: "numeric" }).format(new Date(ms));
}

/** Everything the athlete must see before authorizing recurring payment. */
export function checkoutDisclosure(tier, nowMs = Date.now(), terms, period = "monthly") {
  const offer = offerFor(tier, period);
  terms = terms || billingTerms({ ATHLEVO_ENV: "production" }, period);
  if (!offer) return null;
  const firstCharge = nowMs + terms.trialDays * 86400000;
  const reminder = firstCharge - terms.reminderHours * 3600000;
  return {
    tier, billing_period: period, offer_name: offer.name, price_cents: offer.priceCents, currency: "PHP",
    price_display: `${offer.display}${offer.per}`, per: offer.per,
    tax_cents: offer.taxCents, ...taxFields(offer.taxDisplay),
    total_cents: offer.totalCents, total_display: offer.totalDisplay,
    trial_days: terms.trialDays,
    period_days: terms.periodDays,
    trial_label: terms.trialLabel,
    period_phrase: terms.periodPhrase,
    test_cycle: terms.testCycle,
    trial_ends_at: new Date(firstCharge).toISOString(),
    first_billing_date: new Date(firstCharge).toISOString(),
    first_billing_date_display: formatManilaDate(firstCharge),
    reminder_at: new Date(reminder).toISOString(),
    terms: [
      `Your ${terms.trialAdj} free trial starts today. You pay nothing during the trial.`,
      terms.testCycle
        ? `Unless you cancel, ${offer.totalDisplay}${ANY_TAX}${breakdown(offer.display, offer.taxDisplay)} is charged automatically on ${formatManilaDate(firstCharge)}, then ${terms.periodPhrase} (staging test cycle).`
        : `Unless you cancel, ${offer.totalDisplay}${ANY_TAX}${breakdown(offer.display, offer.taxDisplay)} is charged automatically on ${formatManilaDate(firstCharge)}, then ${terms.periodPhrase}${terms.periodNote}.`,
      terms.testCycle
        ? `We will remind you by email before your first charge.`
        : `We will remind you by email at least 48 hours before your first charge.`,
      TAX_TERM,
      `Cancel any time from Subscription in the Athlevo app (or Whop's billing page). Cancel during the trial and you are never charged. Cancel after paying and your coaching continues until the end of the ${terms.periodName} you paid for.`,
      `Your payment details are collected and stored by Whop, our payment provider. Athlevo never sees or stores your card.`
    ]
  };
}

/**
 * Everything the athlete must see before buying coaching directly (/join): charged today, then every
 * billing period until they cancel. Same prices, tax and cancellation rules as after a trial.
 */
export function directDisclosure(tier, nowMs = Date.now(), terms, period = "monthly") {
  const offer = offerFor(tier, period);
  if (!offer) return null;
  terms = terms || billingTerms({ ATHLEVO_ENV: "production" }, period);
  const next = nowMs + terms.periodDays * 86400000;
  const nextDisplay = formatManilaDate(next);
  return {
    kind: "direct", tier, billing_period: period, offer_name: offer.name, price_cents: offer.priceCents, currency: "PHP",
    price_display: `${offer.display}${offer.per}`, per: offer.per,
    tax_cents: offer.taxCents, ...taxFields(offer.taxDisplay),
    total_cents: offer.totalCents, total_display: offer.totalDisplay,
    due_today_cents: offer.totalCents, due_today_display: offer.totalDisplay,
    period_days: terms.periodDays, period_phrase: terms.periodPhrase, test_cycle: terms.testCycle,
    next_billing_date: new Date(next).toISOString(), next_billing_date_display: nextDisplay,
    terms: [
      `${offer.totalDisplay}${ANY_TAX}${breakdown(offer.display, offer.taxDisplay)} is charged today and your coaching starts right away.`,
      `Your subscription renews automatically: the same amount is charged on ${nextDisplay}, then ${terms.periodPhrase}${terms.testCycle ? " (staging test cycle)" : terms.periodNote}, until you cancel.`,
      TAX_TERM,
      `Cancel any time from Subscription in the Athlevo app (or Whop's billing page). You are not charged again, and your coaching continues until the end of the ${terms.periodName} you paid for.`,
      `Your payment details are collected and stored by Whop, our payment provider. Athlevo never sees or stores your card.`
    ]
  };
}

/**
 * Whop's checkout body for a direct purchase: a fixed plan at the published price, charged now and every
 * period, no trial. The plan is made once in Whop, like the trial plans, because the live key may open
 * checkouts but not create plans (Whop answered 403 to every inline plan, 2026-12-27).
 */
export function directCheckoutBody({ cfg, checkoutRef, tier, period, returnUrl }) {
  const offer = offerFor(tier, period);
  const planId = cfg.directReady ? cfg.directPlanIds[period] : null;
  if (!offer || !isSellable(tier, period) || !planId) return null;
  return Object.assign({
    variant_id: planId,
    mode: "payment",
    redirect_url: returnUrl,
    metadata: {
      athlevo_checkout_ref: String(checkoutRef), athlevo_tier: tier, athlevo_period: period,
      athlevo_kind: "direct", athlevo_price_cents: String(offer.priceCents), athlevo_env: cfg.deployment
    }
  }, cfg.accountId ? { account_id: cfg.accountId } : {});
}
/** The coaching tier's name, whatever its pricing (manual clients keep their agreed price). */
export function tierName(tier) {
  const t = OFFERS.byTier[tier];
  return t ? (t.privateName || t.name) : "Athlevo Coaching";
}

/**
 * What a manually billed client sees before authorising an automatic renewal: their agreed price
 * and billing duration, no free trial, and the first charge only after their paid period ends.
 */
export function renewalDisclosure({ tier, period = "monthly", priceCents, firstChargeAt, paidUntil, afterTrial = false, terms, nowMs = Date.now() }) {
  if (!Number.isInteger(priceCents) || priceCents <= 0) return null;
  terms = terms || billingTerms({ ATHLEVO_ENV: "production" }, period);
  const per = (OFFERS.periods[period] || OFFERS.periods.monthly).per;
  const totalCents = OFFERS.withTax(priceCents);
  const first = Date.parse(firstChargeAt);
  const paidUntilDisplay = paidUntil ? formatManilaDate(Date.parse(`${String(paidUntil).slice(0, 10)}T12:00:00+08:00`)) : null;
  // Same rule as renewalCheckoutBody: a start within 10 minutes is charged at checkout.
  const chargeNow = !(first > nowMs + 10 * 60 * 1000);
  const firstDisplay = chargeNow ? "today" : formatManilaDate(first);
  return {
    kind: "renewal", tier, tier_name: tierName(tier), billing_period: period, currency: "PHP",
    price_cents: priceCents, price_display: `${OFFERS.peso(priceCents)}${per}`, per,
    tax_cents: totalCents - priceCents, ...taxFields(pesoExact(totalCents - priceCents)),
    total_cents: totalCents, total_display: OFFERS.totalText(totalCents),
    period_days: terms.periodDays, period_phrase: terms.periodPhrase, test_cycle: terms.testCycle,
    paid_until: paidUntil || null, paid_until_display: paidUntilDisplay, after_trial: Boolean(afterTrial),
    paid_until_label: afterTrial ? "Free trial until" : "Paid until",
    title: afterTrial ? "Continue your coaching" : "Renew your coaching",
    first_billing_date: new Date(chargeNow ? nowMs : first).toISOString(), first_billing_date_display: firstDisplay,
    due_today_cents: chargeNow ? totalCents : 0, due_today_display: chargeNow ? OFFERS.totalText(totalCents) : "₱0",
    terms: [
      chargeNow
        ? `Your paid period has ended, so the first ${OFFERS.totalText(totalCents)}${ANY_TAX} is charged today.`
        : paidUntilDisplay
          ? (afterTrial
            ? `Your free trial runs until ${paidUntilDisplay}. Nothing is charged today and your trial is unchanged.`
            : `Your current coaching is paid until ${paidUntilDisplay}. Nothing is charged today and nothing changes before then.`)
          : `Nothing is charged today.`,
      afterTrial ? `This continues your coaching after your trial. There is no additional free trial.`
        : `This renews your coaching at your agreed price. There is no free trial.`,
      `${OFFERS.totalText(totalCents)}${ANY_TAX}${breakdown(OFFERS.peso(priceCents), pesoExact(totalCents - priceCents))} is charged automatically on ${firstDisplay}, then ${terms.periodPhrase}${terms.testCycle ? " (staging test cycle)" : terms.periodNote}, until you cancel.`,
      TAX_TERM,
      chargeNow ? `Cancel any time; your coaching continues until the end of the period you paid for.` : `Cancel any time before ${firstDisplay} and you are never charged. Cancel later and your coaching continues until the end of the period you paid for.`,
      `To cancel, open Subscription in the Athlevo app or message your coach.`,
      `Your payment details are collected and stored by Whop, our payment provider. Athlevo never sees or stores your card.`
    ]
  };
}

/** Whop's checkout body for a renewal: a hidden plan at the agreed price, billed from the first charge date. */
// Whop's scheduled start ("preorder") still charges initial_price at checkout, so the amount due
// today is 0 and the agreed price recurs from the start date. Only when the paid period has already
// ended (start within 10 minutes) is the first period, renewal_price, charged at checkout.
export function renewalCheckoutBody({ cfg, sub, terms, returnUrl, acceptedAt = null, nowMs = Date.now() }) {
  const price = Math.round(sub.price_cents) / 100;
  const startMs = Date.parse(sub.renewal_first_charge_at);
  const scheduled = Number.isFinite(startMs) && startMs > nowMs + 10 * 60 * 1000;
  return Object.assign({
    mode: "payment",
    variant: Object.assign({
      product_id: cfg.productId,
      currency: "php",
      billing_type: "renewal",
      initial_price: 0, // added on top of renewal_price on the first charge, so always 0 (see directCheckoutBody)
      renewal_price: price,
      billing_period: terms.periodDays,
      trial_period_days: 0,
      title: `${tierName(sub.tier)} renewal`.slice(0, 80),
      visibility: "hidden"
    }, scheduled ? { metadata: { subscription_starts_at: new Date(startMs).toISOString() } } : {}),
    redirect_url: returnUrl,
    metadata: {
      athlevo_checkout_ref: String(sub.checkout_ref), athlevo_tier: sub.tier, athlevo_period: sub.billing_period,
      athlevo_kind: "renewal", athlevo_env: cfg.deployment,
      ...(acceptedAt ? { athlevo_terms_accepted_at: acceptedAt, athlevo_price_cents: String(sub.price_cents) } : {})
    }
  }, cfg.accountId ? { account_id: cfg.accountId } : {});
}

/* ── 48-hour reminder email (pure) ─────────────────────────────────────── */

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

export function trialReminderEmail({ to, name, tier, period = "monthly", priceCents = null, trialEndsAt, manageUrl, appUrl, terms = billingTerms({ ATHLEVO_ENV: "production" }, period) }) {
  const offer = priceCents > 0 ? offerAt(tier, period, priceCents) : offerFor(tier, period);   // the price this trial was sold at
  if (!offer || !to) return null;
  const when = formatManilaDate(Date.parse(trialEndsAt));
  const subUrl = `${appUrl || "https://athlevo.org"}/subscription`;
  const greeting = name ? `Hi ${esc(String(name).split(" ")[0])},` : "Hi,";
  const text = [
    name ? `Hi ${String(name).split(" ")[0]},` : "Hi,",
    "",
    `Your Athlevo free trial ends soon. On ${when}, ${offer.totalDisplay} for ${offer.name}${ANY_TAX}${TAX_RATE_PERCENT ? ` (${offer.display} plus ${offer.taxPercent}% tax)` : ""} will be charged automatically, then ${terms.periodPhrase}.`,
    "",
    `Nothing to do if you want to keep training with us. To cancel before the first charge, open ${subUrl} and tap Cancel subscription. You will not be charged.`,
    manageUrl ? `Update your payment method: ${manageUrl}` : "",
    "",
    "Your coach, Athlevo"
  ].filter(l => l !== null).join("\n");
  const html = `<p>${greeting}</p>
<p>Your Athlevo free trial ends soon. On <b>${esc(when)}</b>, <b>${esc(offer.totalDisplay)}</b> for ${esc(offer.name)}${ANY_TAX}${TAX_RATE_PERCENT ? ` (${esc(offer.display)} plus ${offer.taxPercent}% tax)` : ""} will be charged automatically, then ${esc(terms.periodPhrase)}.</p>
<p>Nothing to do if you want to keep training with us. To cancel before the first charge, open <a href="${esc(subUrl)}">your Subscription page</a> and tap <b>Cancel subscription</b>. You will not be charged.</p>
${manageUrl ? `<p><a href="${esc(manageUrl)}">Update your payment method</a></p>` : ""}
<p>Your coach, Athlevo</p>`;
  return { to: [to], subject: `Your free trial ends ${when}`, text, html };
}

/* ── Invitation codes ──────────────────────────────────────────────────── */

export function newInviteCode() {
  return crypto.randomBytes(18).toString("base64url"); // 24 chars, 144 bits
}
export function validInviteCode(code) {
  return typeof code === "string" && /^[A-Za-z0-9_-]{20,64}$/.test(code);
}

/* ── Athlete-facing summary (pure) ─────────────────────────────────────── */

function renewalOffer(sub) {
  const period = sub.billing_period || "monthly";
  const p = OFFERS.periods[period] || OFFERS.periods.monthly;
  const totalCents = OFFERS.withTax(sub.price_cents);
  return { name: tierName(sub.tier), display: OFFERS.peso(sub.price_cents), per: p.per, taxDisplay: pesoExact(totalCents - sub.price_cents), taxPercent: TAX_RATE_PERCENT, totalDisplay: OFFERS.totalText(totalCents) };
}
// "Start paid coaching now". Whop cannot end a trial on the spot: it can only move the first charge, and to the next
// day in UTC at the earliest, which is 8:00 AM in the Philippines. Under an hour away is too close to agree to.
const DAY_MS = 86400000, START_NOW_LEAD_MS = 3600000;
// A price the athlete has not paid before needs a full day's notice at Whop, plus that hour.
export function earliestChargeAt(nowMs = Date.now(), leadMs = START_NOW_LEAD_MS) {
  let next = (Math.floor(nowMs / DAY_MS) + 1) * DAY_MS;
  while (next - nowMs < leadMs) next += DAY_MS;
  return next;
}
/** What a trial athlete agrees to when they start paying early, or null when there is nothing to bring forward. */
export function startNowQuote(sub, nowMs = Date.now(), terms, agreed = null) {
  if (!sub || sub.kind !== "trial" || sub.status !== "trialing" || sub.cancel_at_period_end || sub.first_paid_at || !sub.whop_membership_id) return null;
  const repriced = Boolean(agreed && sub.tier === "coaching" && (sub.billing_period || "monthly") === "monthly");
  if (repriced && sub.price_cents === agreed.cents) return null;   // accepted already
  const at = earliestChargeAt(nowMs, repriced ? DAY_MS + START_NOW_LEAD_MS : START_NOW_LEAD_MS), ends = Date.parse(sub.trial_ends_at || "");
  if (!Number.isFinite(ends) || ends <= at || !(sub.price_cents > 0)) return null;
  const period = sub.billing_period || "monthly", total = OFFERS.withTax(repriced ? agreed.cents : sub.price_cents);
  terms = terms || billingTerms({ ATHLEVO_ENV: "production" }, period);
  return {
    first_charge_at: new Date(at).toISOString(),
    first_charge_display: `${formatManilaDate(at)}, ${new Intl.DateTimeFormat("en-PH", { timeZone: MANILA, hour: "numeric", minute: "2-digit" }).format(new Date(at))} (Philippine time)`,
    was_display: formatManilaDate(ends),
    total_cents: total, total_display: OFFERS.totalText(total),
    was_total_display: repriced ? OFFERS.totalText(OFFERS.withTax(sub.price_cents)) : null,
    // Once its date is moved, Whop renews a 30 or 90 day plan on that same day of the month.
    period_phrase: terms.testCycle ? terms.periodPhrase : ({ monthly: "every month", quarterly: "every 3 months" }[period] || terms.periodPhrase)
  };
}
export function startNowEmail({ to, name, quote, appUrl }) {
  if (!to || !quote) return null;
  const hi = name ? `Hi ${String(name).split(" ")[0]},` : "Hi,", url = `${appUrl || "https://athlevo.org"}/subscription`;
  const lines = [
    `You chose to start paid coaching early. ${quote.total_display} will be charged to your card on ${quote.first_charge_display}, then ${quote.period_phrase} until you cancel.`,
    `This replaces ${quote.was_total_display ? `your plan of ${quote.was_total_display} ${quote.period_phrase}, with its first charge` : "the charge"} planned for ${quote.was_display}. You have one subscription and will not be charged twice.`
  ];
  const change = "Changed your mind? Cancel before that time and you will not be charged:";
  return {
    to: [to], subject: `Your paid coaching starts ${formatManilaDate(Date.parse(quote.first_charge_at))}`,
    text: [hi, "", lines[0], "", lines[1], "", `${change} ${url}`, "", "Your coach, Athlevo"].join("\n"),
    html: `<p>${esc(hi)}</p><p>${esc(lines[0])}</p><p>${esc(lines[1])}</p><p>${change} <a href="${esc(url)}">your Subscription page</a>.</p><p>Your coach, Athlevo</p>`
  };
}

export function athleteSubscriptionView(sub, nowMs = Date.now(), terms, agreed = null) {
  if (!sub) return null;
  // What this athlete pays is the price on their own subscription, whatever new customers are offered today.
  const listed = offerFor(sub.tier, sub.billing_period || "monthly");
  const offer = sub.kind === "renewal" || (listed && sub.price_cents > 0 && sub.price_cents !== listed.priceCents) ? renewalOffer(sub) : listed;
  const inTrial = sub.status === "trialing" || (sub.status === "canceling" && !sub.first_paid_at && sub.trial_ends_at);
  const live = ["trialing", "active", "past_due", "canceling"].includes(sub.status);
  const nextBillingAt = live && !sub.cancel_at_period_end && sub.status !== "past_due"
    ? (inTrial ? sub.trial_ends_at : sub.current_period_end) : null;
  const labels = {
    pending_checkout: "Waiting for payment authorization", trialing: "Free trial", active: "Active",
    past_due: "Payment failed", canceling: inTrial ? "Cancelled · trial continues until it ends" : "Cancelled · active until the period ends",
    canceled: "Ended", expired: "Ended"
  };
  return {
    tier: sub.tier, tier_name: offer ? offer.name : sub.tier, billing_period: sub.billing_period || "monthly",
    price_display: offer ? `${offer.display}${offer.per}` : null, per: offer ? offer.per : "",
    tax_display: offer ? taxFields(offer.taxDisplay).tax_display : null, total_display: offer ? offer.totalDisplay : null,
    status: sub.status, status_label: labels[sub.status] || sub.status,
    in_trial: Boolean(inTrial), live,
    trial_ends_at: sub.trial_ends_at || null,
    next_billing_at: nextBillingAt || null,
    access_ends_at: sub.access_ends_at || null,
    cancel_at_period_end: Boolean(sub.cancel_at_period_end),
    kind: sub.kind || "trial",
    start_now: startNowQuote(sub, nowMs, terms, agreed),
    can_cancel: live && !sub.cancel_at_period_end,
    can_resume: live && Boolean(sub.cancel_at_period_end) && sub.status === "canceling" && (!sub.access_ends_at || Date.parse(sub.access_ends_at) > nowMs),
    payment_problem: sub.status === "past_due" ? (sub.last_failure_message || "Your last payment did not go through.") : null
  };
}
