/*
 * Athlevo — Whop-managed coaching subscriptions (server side).
 *
 * Two offers only, both monthly with a 7-day free trial, sold only through unique trial invitations
 * generated in Coach Studio:
 *   Athlevo Plan    ₱999/month    (js/offerCatalog.js tier "plan")
 *   Athlevo Guided  ₱1,998/month  (tier "guided")
 * Athlevo Performance stays privately sold and manually managed.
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
 *                                    the two coaching variants) are coaching events; everything else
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
export const PERIOD_DAYS = 30;

/**
 * The trial and billing period customers are told about. Always 7 days + every 30 days in production.
 * Staging only may shorten both (WHOP_COACHING_TEST_TRIAL_DAYS / WHOP_COACHING_TEST_PERIOD_DAYS) so a
 * full lifecycle (first charge, renewal, failure) can be tested in sandbox within days; the sandbox
 * test plans must be configured with the same lengths.
 */
export function billingTerms(env = process.env) {
  const deployment = String((env && env.ATHLEVO_ENV) || "production").trim().toLowerCase() || "production";
  const clampDays = (v, d) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n >= 1 && n <= 60 ? n : d; };
  const test = deployment !== "production";
  const trialDays = test ? clampDays(env && env.WHOP_COACHING_TEST_TRIAL_DAYS, TRIAL_DAYS) : TRIAL_DAYS;
  const periodDays = test ? clampDays(env && env.WHOP_COACHING_TEST_PERIOD_DAYS, PERIOD_DAYS) : PERIOD_DAYS;
  const testCycle = trialDays !== TRIAL_DAYS || periodDays !== PERIOD_DAYS;
  const days = n => n === 1 ? "1 day" : `${n} days`;
  return {
    trialDays, periodDays, testCycle,
    trialLabel: days(trialDays),
    trialAdj: trialDays === 1 ? "1-day" : `${trialDays}-day`,
    periodPhrase: periodDays === 1 ? "every day" : `every ${periodDays} days`,
    periodName: periodDays === PERIOD_DAYS ? "30-day period" : (periodDays === 1 ? "1-day period" : `${periodDays}-day period`),
    reminderHours: testCycle ? Math.min(48, trialDays * 12) : 48
  };
}
export const COACHING_TIERS = Object.freeze(["plan", "guided"]);
export const WHOP_COACHING_VERSION = "whop-coaching-v1";

/**
 * Whop adds sales tax on top of the base price (owner decision, 2026-12-20). Whop works out and
 * remits the tax from the billing address; 12% is what it charges in the Philippines, and every
 * charge shown to an athlete uses it. Display only: the amount charged always comes from Whop.
 */
export const TAX_RATE_PERCENT = 12;
function pesoExact(cents) {
  return "₱" + (cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function offerFor(tier) {
  if (!COACHING_TIERS.includes(tier)) return null;
  const t = OFFERS.byTier[tier];
  const monthly = t && t.prices && t.prices.monthly;
  if (!monthly) return null;
  const taxCents = Math.round(monthly.cents * TAX_RATE_PERCENT / 100);
  return Object.freeze({
    taxCents, totalCents: monthly.cents + taxCents, taxPercent: TAX_RATE_PERCENT,
    taxDisplay: pesoExact(taxCents), totalDisplay: pesoExact(monthly.cents + taxCents),
    tier, name: t.name, tagline: t.tagline, includes: t.includes.slice(),
    priceCents: monthly.cents, currency: "PHP", display: OFFERS.peso(monthly.cents), per: "/month"
  });
}

/* ── Configuration ─────────────────────────────────────────────────────── */

const SANDBOX_API = "https://sandbox-api.whop.com/api/v1";
const PRODUCTION_API = "https://api.whop.com/api/v1";

export function coachingBillingConfig(env = process.env) {
  const deployment = String(env.ATHLEVO_ENV || "production").trim().toLowerCase() || "production";
  const isProduction = deployment === "production";
  const whopEnv = String(env.WHOP_ENVIRONMENT || (isProduction ? "production" : "sandbox")).trim().toLowerCase();
  const problems = [];
  if (!isProduction && whopEnv !== "sandbox") problems.push("non-production deployments must use the Whop sandbox");
  if (isProduction && whopEnv !== "production") problems.push("production must use Whop production");
  const apiBase = whopEnv === "sandbox" ? SANDBOX_API : PRODUCTION_API;
  const planIds = {
    plan: String(env.WHOP_COACHING_VARIANT_PLAN || "").trim() || null,
    guided: String(env.WHOP_COACHING_VARIANT_GUIDED || "").trim() || null
  };
  const apiKey = String(env.WHOP_COACHING_API_KEY || env.WHOP_API_KEY || "").trim();
  const switchedOn = String(env.WHOP_COACHING_BILLING_ENABLED || "").trim().toLowerCase() === "true";
  if (!apiKey) problems.push("WHOP_COACHING_API_KEY is not set");
  if (!planIds.plan || !planIds.guided) problems.push("the two coaching variant ids are not set");
  const appUrl = String(env.APP_URL || (isProduction ? "https://athlevo.org" : "")).replace(/\/+$/, "");
  return {
    deployment, isProduction, whopEnvironment: whopEnv, apiBase, apiKey, planIds,
    accountId: String(env.WHOP_ACCOUNT_ID || "").trim() || null,
    apiVersionDate: String(env.WHOP_API_VERSION_DATE || "").trim() || null,
    appUrl,
    configured: problems.length === 0,
    checkoutEnabled: switchedOn && problems.length === 0,
    problems
  };
}

/* ── Whop REST client (v1) ─────────────────────────────────────────────── */

export function makeWhopV1Client(cfg, fetchImpl = globalThis.fetch) {
  async function request(path, { method = "GET", body } = {}) {
    if (!cfg.apiKey) { const e = new Error("Whop is not configured"); e.status = 503; throw e; }
    const headers = { Authorization: `Bearer ${cfg.apiKey}`, Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (cfg.apiVersionDate) headers["Api-Version-Date"] = cfg.apiVersionDate;
    const res = await fetchImpl(`${cfg.apiBase}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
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
    getPlan: vid => request(`/plans/${id(vid)}`),
    createCheckoutConfiguration: body => request(`/checkout_configurations`, { method: "POST", body }),
    // Schedules (true) or undoes (false) a cancellation at the end of the current period. During the
    // trial that is the trial end, so the first charge never happens.
    setCancelAtPeriodEnd: (mid, value) => request(`/memberships/${id(mid)}`, { method: "PATCH", body: { cancel_at_period_end: Boolean(value) } })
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
    user_id: pick(m, ["user_id"]) || (m.user && m.user.id) || null,
    member_id: pick(m, ["member_id"]) || (m.member && m.member.id) || null,
    checkout_ref: checkoutRefOf(m)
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
  const ids = [cfg.planIds.plan, cfg.planIds.guided].filter(Boolean);
  return Boolean(m.variant_id && ids.includes(m.variant_id));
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
        membership = fresh;
      }
    } catch { /* signed payload only */ }
  }
  if (!membership && membershipId) membership = { id: membershipId, checkout_ref: (payment && payment.checkout_ref) || null };

  const coaching = Boolean(
    (membership && isCoachingMembership(membership, cfg)) ||
    (payment && payment.checkout_ref) ||
    (refs.variantId && [cfg.planIds.plan, cfg.planIds.guided].includes(refs.variantId))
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
export function checkoutDisclosure(tier, nowMs = Date.now(), terms = billingTerms({ ATHLEVO_ENV: "production" })) {
  const offer = offerFor(tier);
  if (!offer) return null;
  const firstCharge = nowMs + terms.trialDays * 86400000;
  const reminder = firstCharge - terms.reminderHours * 3600000;
  return {
    tier, offer_name: offer.name, price_cents: offer.priceCents, currency: "PHP",
    price_display: `${offer.display}/month`,
    tax_cents: offer.taxCents, tax_display: `${offer.taxDisplay} (${offer.taxPercent}%)`,
    tax_phrase: `${offer.taxDisplay} tax (${offer.taxPercent}%)`,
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
        ? `Unless you cancel, ${offer.totalDisplay} (${offer.display} plus ${offer.taxDisplay} tax) is charged automatically on ${formatManilaDate(firstCharge)}, then ${terms.periodPhrase} (staging test cycle).`
        : `Unless you cancel, ${offer.totalDisplay} (${offer.display} plus ${offer.taxDisplay} tax) is charged automatically on ${formatManilaDate(firstCharge)}, then every 30 days (one monthly coaching period).`,
      terms.testCycle
        ? `We will remind you by email before your first charge.`
        : `We will remind you by email at least 48 hours before your first charge.`,
      `Tax is ${offer.taxPercent}% for billing addresses in the Philippines. Whop calculates it from your billing address, so it can differ if you live elsewhere.`,
      `Cancel any time from Subscription in the Athlevo app (or Whop's billing page). Cancel during the trial and you are never charged. Cancel after paying and your coaching continues until the end of the ${terms.periodName} you paid for.`,
      `Your payment details are collected and stored by Whop, our payment provider. Athlevo never sees or stores your card.`
    ]
  };
}

/* ── 48-hour reminder email (pure) ─────────────────────────────────────── */

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

export function trialReminderEmail({ to, name, tier, trialEndsAt, manageUrl, appUrl, terms = billingTerms({ ATHLEVO_ENV: "production" }) }) {
  const offer = offerFor(tier);
  if (!offer || !to) return null;
  const when = formatManilaDate(Date.parse(trialEndsAt));
  const subUrl = `${appUrl || "https://athlevo.org"}/subscription`;
  const greeting = name ? `Hi ${esc(String(name).split(" ")[0])},` : "Hi,";
  const text = [
    name ? `Hi ${String(name).split(" ")[0]},` : "Hi,",
    "",
    `Your Athlevo free trial ends soon. On ${when}, ${offer.totalDisplay} for ${offer.name} (${offer.display} plus ${offer.taxPercent}% tax) will be charged automatically, then ${terms.periodPhrase}.`,
    "",
    `Nothing to do if you want to keep training with us. To cancel before the first charge, open ${subUrl} and tap Cancel subscription. You will not be charged.`,
    manageUrl ? `Update your payment method: ${manageUrl}` : "",
    "",
    "Your coach, Athlevo"
  ].filter(l => l !== null).join("\n");
  const html = `<p>${greeting}</p>
<p>Your Athlevo free trial ends soon. On <b>${esc(when)}</b>, <b>${esc(offer.totalDisplay)}</b> for ${esc(offer.name)} (${esc(offer.display)} plus ${offer.taxPercent}% tax) will be charged automatically, then ${esc(terms.periodPhrase)}.</p>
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

export function athleteSubscriptionView(sub, nowMs = Date.now()) {
  if (!sub) return null;
  const offer = offerFor(sub.tier);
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
    tier: sub.tier, tier_name: offer ? offer.name : sub.tier, price_display: offer ? `${offer.display}/month` : null,
    tax_display: offer ? `${offer.taxDisplay} (${offer.taxPercent}%)` : null, total_display: offer ? offer.totalDisplay : null,
    status: sub.status, status_label: labels[sub.status] || sub.status,
    in_trial: Boolean(inTrial), live,
    trial_ends_at: sub.trial_ends_at || null,
    next_billing_at: nextBillingAt || null,
    access_ends_at: sub.access_ends_at || null,
    cancel_at_period_end: Boolean(sub.cancel_at_period_end),
    can_cancel: live && !sub.cancel_at_period_end,
    can_resume: live && Boolean(sub.cancel_at_period_end) && sub.status === "canceling" && (!sub.access_ends_at || Date.parse(sub.access_ends_at) > nowMs),
    payment_problem: sub.status === "past_due" ? (sub.last_failure_message || "Your last payment did not go through.") : null
  };
}
