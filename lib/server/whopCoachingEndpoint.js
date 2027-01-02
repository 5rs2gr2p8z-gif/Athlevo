/*
 * Athlevo — Whop coaching subscriptions: HTTP handlers.
 *
 *   handleCoachingWebhook()        called by api/whop/webhook.js AFTER the Standard Webhooks
 *                                  signature is verified. Returns null for anything that is not an
 *                                  Athlevo coaching membership, so the original handler keeps
 *                                  processing those exactly as before.
 *   makeCoachingBillingHandler()   /api/providers?action=coaching_billing
 *       GET  op=invite&code=       public: invitation preview, offers and the full disclosure
 *       GET  op=offer              the app paywall: Athlevo Coaching with the full disclosure, and
 *                                  (signed in) whether this athlete may start a free trial
 *       GET  op=offer&kind=direct  the /join page: the same service bought directly, without a trial
 *       POST op=start kind=direct  signed in: buy Athlevo Coaching now, without a trial
 *       POST op=start kind=trial   signed in: the free trial from the link Athlevo sends (/trial)
 *       POST op=start code=        signed in: redeem a personal trial invitation
 *                                  A start that names neither never opens a trial.
 *       GET  op=status             signed in: billing mode and subscription summary
 *       POST op=cancel | op=resume signed in: schedule / undo cancellation at period end
 *       GET  op=manage             signed in: Whop billing-portal link to manage the payment method
 *       POST op=report             the page tells us about a problem, or that someone needs help paying
 *       GET  op=charge_state       signed in: is there a card charge, finished or running? Asked before anyone is told to try again or pay another way
 *       GET|POST op=health         Bearer CRON_SECRET: self-test of the checkout (also runs with the reminders)
 *       GET  op=watch              public: { ok, checkout_open, activity }, no names or numbers. Checks recent card payments
 *       GET|POST op=reminders      Vercel Cron (Authorization: Bearer CRON_SECRET): 48-hour reminders
 *
 * Every database write goes through the SQL functions in
 * db/whop-billing/ (20261218000100, 20261221000100 and 20261221000200), which enforce legacy protection,
 * idempotency and entitlement sync atomically.
 */

import { coachForCheckout, placeQuietly, placeWaiting } from "./newAthleteCoach.js";
import nodeCrypto from "node:crypto";
import {
  coachingBillingConfig, checkoutOpenFor, makeWhopV1Client, buildCoachingEvent, checkoutDisclosure,
  athleteSubscriptionView, trialReminderEmail, billingTerms, validInviteCode, normalizeMembership, checkoutRefOf,
  offersForInvite, invitedTier, isSellable, variantFor, offerFor, offerForVariant, renewalDisclosure, renewalCheckoutBody, formatManilaDate,
  directDisclosure, directCheckoutBody, directOfferOf, agreedOffer, startNowQuote, startNowEmail, moneyCents
} from "./whopCoachingBilling.js";
import { alertCheckout, paidDirectly, cardChargeState, closeOpenCheckouts, paidPlanProblem, checkCheckout, watchPayments, paidByHand } from "./checkoutWatch.js";
import { checkAnonymousAiRateLimit } from "./rateLimit.js";
import { tendPayments } from "./whopInbox.js";

const enc = v => encodeURIComponent(String(v));

/* ── Supabase (service role) ───────────────────────────────────────────── */

export function makeSupabaseService(env = process.env, fetchImpl = globalThis.fetch) {
  const url = env.SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  const headers = extra => Object.assign({ apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, extra || {});
  async function call(path, init) {
    const res = await fetchImpl(`${url}${path}`, init);
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    return { ok: res.ok, status: res.status, data };
  }
  return {
    configured: Boolean(url && key),
    async rpc(fn, args) {
      const r = await call(`/rest/v1/rpc/${fn}`, { method: "POST", headers: headers(), body: JSON.stringify(args || {}) });
      if (!r.ok) { const e = new Error(`rpc ${fn} ${r.status}`); e.status = r.status; e.body = r.data; throw e; }
      return r.data;
    },
    async read(path) {
      const r = await call(`/rest/v1/${path}`, { headers: headers() });
      return { ok: r.ok, status: r.status, rows: Array.isArray(r.data) ? r.data : [] };
    },
    async write(path, method, body, prefer) {
      const r = await call(`/rest/v1/${path}`, { method, headers: headers(prefer ? { Prefer: prefer } : null), body: body === undefined ? undefined : JSON.stringify(body) });
      return { ok: r.ok, status: r.status, rows: Array.isArray(r.data) ? r.data : (r.data ? [r.data] : []) };
    },
    async user(accessToken) {
      const r = await call(`/auth/v1/user`, { headers: { apikey: key, Authorization: `Bearer ${accessToken}` } });
      return r.ok ? r.data : null;
    },
    async adminUser(id) {
      const r = await call(`/auth/v1/admin/users/${enc(id)}`, { headers: headers() });
      return r.ok ? r.data : null;
    }
  };
}

/* ── Webhook ───────────────────────────────────────────────────────────── */

async function isKnownMembership(db, membership) {
  if (!membership || !membership.id || !db || !db.configured || !db.read) return false;
  const known = await db.read(`coaching_subscriptions?whop_membership_id=eq.${enc(membership.id)}&select=id&limit=1`);
  if (!known.ok) throw new Error("coaching memberships could not be read"); // Whop sends the message again
  return known.rows.length > 0;
}

/**
 * @returns null when the delivery is not an Athlevo coaching event (the caller continues with the
 *          original handler), else [httpStatus, body].
 */
export async function handleCoachingWebhook({ event, webhookId, env = process.env, db, whop, now, sendEmail = null }) {
  const nowMs = now ? Number(new Date(now())) : Date.now();
  const cfg = coachingBillingConfig(env);
  // The coaching path needs at least one coaching variant configured, or a checkout reference in
  // the payload. Without either, nothing here can be ours: return at once, with no API call, so the
  // original handler sees exactly the deliveries it saw before.
  const d = (event && event.data) || {};
  const payloadRef = checkoutRefOf(d) || checkoutRefOf(d.membership) || checkoutRefOf(d.payment);
  if (!payloadRef && !Object.values(cfg.planIds).some(Boolean)) return null;
  const client = whop || (cfg.apiKey ? makeWhopV1Client(cfg) : null);
  const built = await buildCoachingEvent(event, webhookId, cfg, client);
  // Whop could not be asked and the message names neither the checkout nor the plan (a renewal charge can look
  // like this): a membership Athlevo already has on file is still a coaching one, so its payment is not lost.
  if (!built.coaching && !(await isKnownMembership(db, built.input.membership))) return null;
  if (!db || !db.configured) return [500, { error: "Server not configured." }];
  try {
    // Whop's plan is the truth about what is billed (see athlevo_align_subscription_offer).
    const m = built.input.membership;
    const billed = m && m.variant_id ? (agreedOffer(cfg, m.scheduled_variant_id) || offerForVariant(cfg, m.variant_id) || directOfferOf(m)) : null;
    if (billed) {
      await db.rpc("athlevo_align_subscription_offer", {
        p_checkout_ref: m.checkout_ref || null, p_membership_id: m.id, p_tier: billed.tier, p_period: billed.period, p_price_cents: billed.priceCents
      });
    }
    const result = await db.rpc("athlevo_apply_whop_coaching_event", {
      p_event: built.input, p_now: new Date(nowMs).toISOString()
    });
    await alertPaymentProblem({ result, input: built.input, webhookId, env, db, sendEmail, nowMs });
    // Bought on the paid page, yet Whop started a free trial: the owner hears it at once, not from the customer.
    if (m && m.checkout_kind === "direct" && m.status === "trialing" && !(result && result.duplicate)) {
      const s = db.read ? (await db.read(`coaching_subscriptions?whop_membership_id=eq.${enc(m.id)}&select=athlete_id&limit=1`).catch(() => ({ rows: [] }))).rows[0] : null;
      await alertCheckout({ kind: "paid_started_trial", who: s ? { id: s.athlete_id } : null, ref: m.id, detail: `Plan ${m.variant_id || "unknown"}`, env, db, sendEmail, nowMs });
    }
    if (db.write) await placeSubscriber({ membershipId: (built.input.membership || {}).id || (built.input.payment || {}).membership_id, env, db, nowMs });
    return [200, { ok: true, coaching: true, ...(result || {}) }];
  } catch (err) {
    try { await db.rpc("athlevo_whop_event_failed", { p_webhook_id: webhookId, p_event_type: built.input.event_type, p_error: String(err && err.message || "error") }); } catch { /* best effort */ }
    console.error("[whop-coaching] processing failed:", err && err.message);
    await alertCheckout({ kind: "webhook_failed", ref: webhookId, detail: `${built.input.event_type}: ${err && err.message}`, env, db, sendEmail, nowMs });
    return [500, { error: "Processing failed." }]; // Whop retries (same webhook-id)
  }
}

/** A subscription that has just begun may be a new athlete: they go to the coach who takes new athletes. */
async function placeSubscriber({ membershipId, env, db, nowMs }) {
  if (!membershipId) return;
  try {
    const s = (await db.read(`coaching_subscriptions?whop_membership_id=eq.${enc(membershipId)}&status=in.(trialing,active)&select=athlete_id&limit=1`)).rows[0];
    if (s) await placeQuietly({ read: db.read, write: db.write, rpc: db.rpc, athleteId: s.athlete_id, env, nowMs });
  } catch (e) { console.error("[whop-coaching] coach placement:", e && e.message); }
}

/** After a payment message is saved: a declined card, a charge nobody was activated for, or a second payment. */
async function alertPaymentProblem({ result, input, webhookId, env, db, sendEmail, nowMs }) {
  try {
    const r = result || {}, pay = input.payment || {}, type = input.event_type;
    if (r.duplicate) return;                                           // the same message again: already reported
    const paid = type === "payment.succeeded" && pay.total_cents > 0;
    const m = input.membership || {}, mid = m.id || pay.membership_id, ref = m.checkout_ref || pay.checkout_ref;
    if (type !== "payment.failed" && !paid) {
      // A card saved in the moment its renewal link was withdrawn: Athlevo calls the link ended, but Whop will charge it.
      if (!ref || !mid || m.cancel_at_period_end || !m.status || ["canceled", "expired", "completed"].includes(String(m.status).toLowerCase())) return;
      const late = (await db.read(`coaching_subscriptions?checkout_ref=eq.${enc(ref)}&kind=eq.renewal&status=eq.canceled&renewal_authorized_at=is.null&first_paid_at=is.null&select=id,athlete_id,billing_period,renewal_first_charge_at&limit=1`)).rows[0];
      if (late) await alertCheckout({ kind: "withdrawn_link_used", who: await whoIs(db, late.athlete_id), period: late.billing_period, ref: mid,
        detail: [late.renewal_first_charge_at ? `First card charge on ${String(late.renewal_first_charge_at).slice(0, 10)}` : null, `Whop membership ${mid}`].filter(Boolean).join(" · "), env, db, sendEmail, nowMs });
      return;
    }
    const by = mid ? `whop_membership_id=eq.${enc(mid)}` : ref ? `checkout_ref=eq.${enc(ref)}` : null;
    let sub = by ? (await db.read(`coaching_subscriptions?${by}&select=id,athlete_id,billing_period,kind&limit=1`)).rows[0] : null;
    if (!sub && ref) sub = (await db.read(`coaching_subscriptions?checkout_ref=eq.${enc(ref)}&select=id,athlete_id,billing_period,kind&limit=1`)).rows[0];
    let kind = type === "payment.failed" ? "payment_failed" : r.ignored ? "payment_unmatched" : null;
    if (paid && !kind && sub && sub.kind !== "renewal") {
      const twice = await paidByHand(db, { id: sub.athlete_id }, nowMs);
      if (twice) kind = "duplicate_payment";
    }
    if (!kind) return;
    await alertCheckout({ kind, who: sub ? await whoIs(db, sub.athlete_id) : null, period: sub && sub.billing_period, ref: pay.id || webhookId,
      detail: [pay.failure_message, r.ignored ? r.outcome : null, pay.id ? `Whop payment ${pay.id}` : null].filter(Boolean).join(" · "), env, db, sendEmail, nowMs });
  } catch (e) { console.error("[whop-coaching] alert failed:", e && e.message); }   // never makes Whop send it again
}
async function whoIs(db, id, user = null) {
  const [u, p] = await Promise.all([user || (db.adminUser ? db.adminUser(id).catch(() => null) : null), db.read(`profiles?id=eq.${enc(id)}&select=full_name&limit=1`).catch(() => ({ rows: [] }))]);
  return { id, email: u && u.email, name: p.rows[0] && p.rows[0].full_name };
}

/* ── Athlete + cron endpoint ───────────────────────────────────────────── */

function bearer(req) {
  const h = (req.headers && (req.headers.authorization || req.headers.Authorization)) || "";
  return h.startsWith("Bearer ") ? h.slice(7).trim() : null;
}
function body(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") { try { return JSON.parse(req.body); } catch { return {}; } }
  return {};
}
function timingSafeEqual(a, b) {
  const x = Buffer.from(String(a || "")); const y = Buffer.from(String(b || ""));
  if (!x.length || x.length !== y.length) return false;
  try { return nodeCrypto.timingSafeEqual(x, y); } catch { return false; }
}

const CARD_UNAVAILABLE = "Card payment could not open. Nothing was charged.";
const REDEEM_MESSAGES = {
  invalid: [404, "This invitation link is not valid."],
  revoked: [410, "This invitation was withdrawn. Ask your coach for a new link."],
  expired: [410, "This invitation has expired. Ask your coach for a new link."],
  used: [409, "This invitation has already been used by another account."],
  invalid_tier: [400, "This invitation is for a different coaching option. Open your link again, or ask your coach for a new one."],
  legacy_account: [409, "Your account's coaching is managed personally by the Athlevo team, so there is nothing to pay here. Message your coach if you want to change your coaching."],
  already_subscribed: [409, "You already have an Athlevo subscription. Open Subscription to see it."],
  trial_used: [409, "You have already used your free trial. You can restart coaching without a trial, or message your coach."],
  past_member: [409, "The free trial is for new athletes. You can restart coaching without a trial, or message your coach."],
  paid_directly: [409, "We already have a payment from you, so please don't pay again. Your coach is setting up your coaching. Message us if something looks wrong."],
  private_offer: [409, "Your coach made you a personal offer. Open the link they sent you to continue."]
};

export function makeCoachingBillingHandler(deps = {}) {
  const env = deps.env || process.env;
  const db = deps.db || makeSupabaseService(env);
  const clock = deps.now || (() => Date.now());
  const whopFor = deps.whopFor || (cfg => makeWhopV1Client(cfg));
  const sendEmail = deps.sendEmail || null;
  const rateLimit = deps.rateLimit || checkAnonymousAiRateLimit;

  async function authed(req) {
    const token = bearer(req);
    if (!token) return null;
    const user = await db.user(token);
    return user && user.id ? user : null;
  }

  async function latestSub(athleteId) {
    const r = await db.read(`coaching_subscriptions?athlete_id=eq.${enc(athleteId)}&order=created_at.desc&limit=1`);
    return r.rows[0] || null;
  }
  async function billingMode(athleteId) {
    const r = await db.read(`athlete_billing_accounts?athlete_id=eq.${enc(athleteId)}&select=billing_mode,legacy_protected&limit=1`);
    const row = r.rows[0];
    return row && row.billing_mode === "whop_managed" ? "whop_managed" : "legacy_manual";
  }

  async function opInvite(q) {
    const cfg = coachingBillingConfig(env);
    const code = String(q.code || "");
    if (!validInviteCode(code)) return [404, { valid: false, state: "invalid", error: REDEEM_MESSAGES.invalid[1] }];
    const r = await db.read(`coaching_trial_invites?code=eq.${enc(code)}&select=id,coach_id,recommended_tier,status,expires_at,opened_at,invitee_name&limit=1`);
    const inv = r.rows[0];
    if (!inv) return [404, { valid: false, state: "invalid", error: REDEEM_MESSAGES.invalid[1] }];
    const now = clock();
    let state = inv.status === "revoked" ? "revoked" : inv.status === "redeemed" ? "redeemed" : Date.parse(inv.expires_at) <= now ? "expired" : "active";
    if (state === "active" && !inv.opened_at) {
      await db.write(`coaching_trial_invites?id=eq.${enc(inv.id)}&opened_at=is.null`, "PATCH", { opened_at: new Date(now).toISOString() }, "return=minimal");
    }
    const coach = (await db.read(`profiles?id=eq.${enc(inv.coach_id)}&select=full_name&limit=1`)).rows[0];
    return [200, {
      valid: state === "active" || state === "redeemed", state,
      coach_name: (coach && coach.full_name) || "Your Athlevo coach",
      invitee_first_name: inv.invitee_name ? String(inv.invitee_name).split(" ")[0] : null,
      recommended_tier: invitedTier(inv.recommended_tier),
      default_period: "monthly",
      expires_at: inv.expires_at,
      // Only the service this invitation is for: a private alternative is never listed on another link.
      offers: offersForInvite(inv.recommended_tier).map(o => ({ ...o, disclosure: checkoutDisclosure(o.tier, now, billingTerms(env, o.period), o.period) })),
      checkout_enabled: cfg.checkoutEnabled,
      payments_environment: cfg.whopEnvironment
    }];
  }

  async function opStart(user, b) {
    const cfg = coachingBillingConfig(env);
    if (!checkoutOpenFor(cfg, user)) return [503, { error: "Subscriptions are not open yet. Your coach will let you know." }];
    if (b.kind === "direct") return opDirectStart(cfg, user, b);
    const code = String(b.code || "");
    // No invitation: the free trial link (/trial), which only ever starts the public Athlevo Coaching offer. The page
    // has to say it is a trial: a page or app version from before 2027-01-02, when public pages offered both, does not.
    const selfServe = code === "";
    if (selfServe && b.kind !== "trial") return [409, { error: "This page is out of date. Nothing was charged. Please open athlevo.org/join to start coaching.", state: "paid_only" }];
    const tier = selfServe ? "coaching" : String(b.tier || "");
    const period = String(b.period || "monthly");
    if (!selfServe && !validInviteCode(code)) return [404, { error: REDEEM_MESSAGES.invalid[1] }];
    if (b.accepted_terms !== true) return [400, { error: "Please confirm the subscription terms first." }];
    if (!isSellable(tier, period)) return [REDEEM_MESSAGES.invalid_tier[0], { error: REDEEM_MESSAGES.invalid_tier[1], state: "invalid_tier" }];
    const variantId = variantFor(cfg, tier, period);
    if (!variantId) return [503, { error: "This option is not open yet. Your coach will let you know." }];
    if (selfServe && await isStaff(user.id)) return [409, { error: "Coach and admin accounts cannot start a trial." }];
    if (selfServe && await paidDirectly(db, user, clock())) return [REDEEM_MESSAGES.paid_directly[0], { error: REDEEM_MESSAGES.paid_directly[1], state: "paid_directly" }];
    const nowIso = new Date(clock()).toISOString();
    const res = selfServe
      ? await db.rpc("athlevo_start_self_serve_trial", { p_athlete: user.id, p_tier: tier, p_period: period, p_now: nowIso, p_coach: await coachForCheckout({ read: db.read, rpc: db.rpc, athleteId: user.id, fallback: defaultCoach() }) })
      : await db.rpc("athlevo_redeem_trial_invite", { p_code: code, p_athlete: user.id, p_tier: tier, p_period: period, p_now: nowIso });
    if (!res || res.state !== "ok") {
      const [status, message] = REDEEM_MESSAGES[(res && res.state) || "invalid"] || [400, "This invitation cannot be used."];
      return [status, { error: message, state: res && res.state }];
    }
    const sub = (await db.read(`coaching_subscriptions?id=eq.${enc(res.subscription_id)}&limit=1`)).rows[0];
    let configId = sub && sub.whop_checkout_config_id;
    // A page opened before a price change still charges the earlier price: close it and open one at today's.
    if (configId && sub.whop_plan_id && sub.whop_plan_id !== variantId) {
      const whop = whopFor(cfg);
      const old = await cardChargeState({ cfg, whop, db, user, nowMs: clock() }) === "clear" && await closeOpenCheckouts({ read: db.read, write: db.write, whop, athleteId: user.id, kinds: "trial" });
      if (!old || old.failed) {
        await startFailed(user, period, "Free trial. Their earlier payment page, at the earlier price, could not be closed");
        return [502, { error: "The payment page could not be prepared. Nothing was charged. Try again in a moment." }];
      }
      configId = null;
    }
    const priceCents = offerFor(tier, period).priceCents;
    if (!configId) {
      const whop = whopFor(cfg);
      const returnUrl = `${cfg.appUrl}/trial/complete?ref=${enc(res.checkout_ref)}`;
      let created;
      try { created = await whop.createCheckoutConfiguration(Object.assign({
        variant_id: variantId,
        mode: "payment",
        redirect_url: returnUrl,
        metadata: { athlevo_checkout_ref: String(res.checkout_ref), athlevo_tier: tier, athlevo_period: period, athlevo_kind: "trial", athlevo_env: cfg.deployment }
      }, cfg.accountId ? { account_id: cfg.accountId } : {})); }
      catch (e) {
        console.error("[coaching-billing] trial checkout failed:", e && e.status, JSON.stringify((e && e.body) || null).slice(0, 400));
        await startFailed(user, period, `Free trial. Whop answered ${(e && e.status) || "nothing"}`);
        return [502, { error: "The payment page could not be prepared. Nothing was charged. Try again in a moment." }];
      }
      configId = created && created.id;
      if (!configId) {
        await startFailed(user, period, "Free trial. Whop gave no payment page");
        return [502, { error: "The payment page could not be prepared. Try again in a moment." }];
      }
      await db.write(`coaching_subscriptions?id=eq.${enc(res.subscription_id)}&status=eq.pending_checkout`, "PATCH",
        { whop_checkout_config_id: configId, whop_plan_id: variantId, price_cents: priceCents }, "return=minimal");
    } else if (sub.price_cents !== priceCents) {
      // The database function still writes the price it was made with; today's price is the catalog's.
      await db.write(`coaching_subscriptions?id=eq.${enc(res.subscription_id)}&status=eq.pending_checkout`, "PATCH", { price_cents: priceCents }, "return=minimal");
    }
    return [200, {
      ok: true, checkout_configuration_id: configId, checkout_ref: res.checkout_ref,
      payments_environment: cfg.whopEnvironment, return_url: `${cfg.appUrl}/trial/complete?ref=${enc(res.checkout_ref)}`,
      disclosure: checkoutDisclosure(tier, clock(), billingTerms(env, period), period)
    }];
  }

  // A customer could not open the payment page: tell the owner now, while they can still be helped.
  async function startFailed(user, period, detail) {
    await alertCheckout({ kind: "start_failed", who: await whoIs(db, user.id, user), period, detail, env, db, sendEmail, nowMs: clock() });
  }

  // The page reports what only the customer's screen can know. Anyone can call this, so it takes a fixed list of
  // problems, writes nothing a visitor typed, and is limited per person and per address.
  const REPORTS = { offer_failed: false, signup_email_again: false, signup_email_failed: false, form_failed: true, payment_failed: true, not_activated: true, help_requested: true, gcash_requested: true, gcash_claimed: true, start_failed: true };
  async function opReport(req, b) {
    const kind = String(b.kind || "");
    if (!Object.prototype.hasOwnProperty.call(REPORTS, kind)) return [400, { error: "Unknown report." }];
    const user = await authed(req).catch(() => null);
    if (REPORTS[kind] && !user) return [401, { error: "Please sign in." }];
    const fwd = req.headers && (req.headers["x-forwarded-for"] || req.headers["x-real-ip"]);
    const from = user ? user.id : String(Array.isArray(fwd) ? fwd[0] : fwd || "").split(",")[0].trim();
    const limit = await rateLimit(from || "unknown", "checkout-report");
    if (!limit.allowed) return [429, { error: "Too many reports." }];
    const detail = /^[a-z0-9 _.:-]{1,80}$/i.test(String(b.code || "")) ? String(b.code) : "";
    const period = ["weekly", "monthly", "quarterly"].includes(b.period) ? b.period : null;
    await alertCheckout({ kind, who: user ? await whoIs(db, user.id, user) : null, period, detail: detail && `Reported by the page: ${detail}`, env, db, sendEmail, nowMs: clock() });
    return [200, { ok: true }];
  }

  // The page says "not charged, try again" only on "clear". Everything else reaches the owner, who can look in Whop.
  async function opChargeState(user) {
    const cfg = coachingBillingConfig(env), whop = whopFor(cfg);
    const limit = await rateLimit(user.id, "checkout-check");
    const state = limit.allowed ? await cardChargeState({ cfg, whop, db, user, nowMs: clock() }) : "unknown";
    // They are about to pay another way, so an open card page (in another tab) must not charge them too.
    if (state === "clear" && cfg.apiKey) await closeOpenCheckouts({ read: db.read, write: db.write, whop, athleteId: user.id });
    if (state === "paid") await alertCheckout({ kind: "not_activated", who: await whoIs(db, user.id, user), detail: "Whop shows a successful payment", env, db, sendEmail, nowMs: clock() });
    if (state === "pending" || state === "unknown") await alertCheckout({ kind: "charge_unclear", who: await whoIs(db, user.id, user), detail: state === "pending" ? "Whop shows a payment still running" : "Whop could not be checked", env, db, sendEmail, nowMs: clock() });
    return [200, { state }];
  }

  async function opHealth(req) {
    const secret = String(env.CRON_SECRET || "");
    if (!secret || !timingSafeEqual(bearer(req), secret)) return [401, { error: "Unauthorized." }];
    return [200, await runHealth()];
  }
  // Asked every hour from outside, so a payment is followed up even when its message from Whop never came. Anyone may
  // ask: it answers yes or no and a code that means nothing on its own, and it is limited per address.
  async function opWatch(req) {
    const fwd = req.headers && (req.headers["x-forwarded-for"] || req.headers["x-real-ip"]);
    const limit = await rateLimit(String(Array.isArray(fwd) ? fwd[0] : fwd || "").split(",")[0].trim() || "unknown", "checkout-watch");
    if (!limit.allowed) return [429, { error: "Too many requests." }];
    const cfg = coachingBillingConfig(env), open = Boolean(cfg.configured && cfg.directReady && cfg.checkoutEnabled);
    if (!cfg.apiKey) return [200, { ok: false, checkout_open: open, activity: null }];
    await tendPayments({ db, env, sendEmail, nowMs: clock() });
    const r = await watchPayments({ cfg, whop: whopFor(cfg), db, env, sendEmail, nowMs: clock() });
    return [200, { ok: r.ok && open, checkout_open: open, activity: r.activity }];
  }
  async function runHealth() {
    const cfg = coachingBillingConfig(env);
    const r = await checkCheckout({ cfg, whop: whopFor(cfg), db, env, nowMs: clock() });
    if (!r.ok) await alertCheckout({ kind: "health", detail: r.checks.filter(c => !c.ok).map(c => `${c.name}${c.detail ? `: ${c.detail}` : ""}`).join(" · "), env, db, sendEmail, nowMs: clock() });
    return r;
  }

  // ── Buying coaching directly, without a free trial (/join) ──
  async function opDirectStart(cfg, user, b) {
    if (!cfg.directReady) {
      await startFailed(user, String(b.period || ""), "The /join plans are not set up");
      return [503, { error: CARD_UNAVAILABLE, state: "payment_unavailable" }];
    }
    if (b.accepted_terms !== true) return [400, { error: "Please confirm the subscription terms first." }];
    const tier = "coaching";
    const period = String(b.period || "monthly");
    if (!isSellable(tier, period)) return [400, { error: "Choose weekly, monthly or 3-month billing.", state: "invalid_tier" }];
    if (await isStaff(user.id)) return [409, { error: "Coach and admin accounts cannot buy coaching.", state: "staff" }];
    if (await paidDirectly(db, user, clock())) return [REDEEM_MESSAGES.paid_directly[0], { error: REDEEM_MESSAGES.paid_directly[1], state: "paid_directly" }];
    // A card payment Whop has taken but Athlevo has not heard about yet: a new page would charge a second time.
    const whop = whopFor(cfg), charge = await cardChargeState({ cfg, whop, db, user, nowMs: clock() });
    if (charge === "paid") {
      await alertCheckout({ kind: "not_activated", who: await whoIs(db, user.id, user), period, detail: "Whop shows a successful payment", env, db, sendEmail, nowMs: clock() });
      return [REDEEM_MESSAGES.paid_directly[0], { error: REDEEM_MESSAGES.paid_directly[1], state: "paid_directly" }];
    }
    // Paid coaching never opens a plan that starts free or charges another price, whoever changed it in Whop.
    const wrong = await paidPlanProblem({ cfg, whop, period });
    if (wrong) {
      await startFailed(user, period, `The paid plan was refused: ${wrong}`);
      return [502, { error: CARD_UNAVAILABLE, state: "payment_unavailable" }];
    }
    // A free-trial page they opened earlier, perhaps in another tab, must not start a trial next to this payment.
    if (charge === "clear") await closeOpenCheckouts({ read: db.read, write: db.write, whop, athleteId: user.id, kinds: "trial" });
    const res = await db.rpc("athlevo_start_direct_purchase", { p_athlete: user.id, p_tier: tier, p_period: period, p_now: new Date(clock()).toISOString(), p_coach: await coachForCheckout({ read: db.read, rpc: db.rpc, athleteId: user.id, fallback: defaultCoach() }) });
    if (!res || res.state !== "ok") {
      const [status, message] = REDEEM_MESSAGES[(res && res.state) || ""] || [400, "Coaching cannot be started from this account. Message your coach."];
      return [status, { error: message, state: (res && res.state) || null }];
    }
    const terms = billingTerms(env, period);
    const returnUrl = `${cfg.appUrl}/join/complete?ref=${enc(res.checkout_ref)}`;
    let created;
    try { created = await whop.createCheckoutConfiguration(directCheckoutBody({ cfg, checkoutRef: res.checkout_ref, tier, period, returnUrl })); }
    catch (e) {
      console.error("[coaching-billing] direct checkout failed:", e && e.status, JSON.stringify((e && e.body) || null).slice(0, 400));
      await startFailed(user, period, `Whop answered ${(e && e.status) || "nothing"}`);
      return [502, { error: CARD_UNAVAILABLE, state: "payment_unavailable" }];
    }
    const configId = created && created.id;
    if (!configId) {
      await startFailed(user, period, "Whop gave no payment page");
      return [502, { error: CARD_UNAVAILABLE, state: "payment_unavailable" }];
    }
    await db.write(`coaching_subscriptions?id=eq.${enc(res.subscription_id)}&status=eq.pending_checkout`, "PATCH",
      { whop_checkout_config_id: configId, whop_plan_id: cfg.directPlanIds[period], price_cents: offerFor(tier, period).priceCents }, "return=minimal");
    return [200, { ok: true, checkout_configuration_id: configId, checkout_ref: res.checkout_ref,
      payments_environment: cfg.whopEnvironment, return_url: returnUrl, disclosure: directDisclosure(tier, clock(), terms, period) }];
  }
  async function opDirectOffer(user) {
    const cfg = coachingBillingConfig(env);
    const now = clock();
    let state = "signed_out";
    if (user) {
      try {
        state = (await isStaff(user.id)) ? "staff"
          : String(await db.rpc("athlevo_direct_purchase_state", { p_athlete: user.id }) || "legacy_account");
        if (state === "eligible" && await paidDirectly(db, user, now)) state = "paid_directly";
      } catch (e) {
        state = "unavailable";
        await alertCheckout({ kind: "offer_failed", who: { id: user.id, email: user.email }, detail: e && e.message, env, db, sendEmail, nowMs: now });
      }
    }
    return [200, {
      default_period: "monthly",
      offers: offersForInvite("coaching").map(o => ({ ...o, disclosure: directDisclosure(o.tier, now, billingTerms(env, o.period), o.period) })),
      eligible: state === "eligible", purchase_state: state,
      checkout_enabled: checkoutOpenFor(cfg, user) && cfg.directReady,
      payments_environment: cfg.whopEnvironment
    }];
  }

  // ── Renewal of a manually billed client (link created by an administrator in Coach Studio) ──
  async function renewalFor(user, ref) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(ref || ""))) return null;
    const sub = (await db.read(`coaching_subscriptions?checkout_ref=eq.${enc(ref)}&kind=eq.renewal&limit=1`)).rows[0];
    // Only the client it was made for can open it; to anyone else the link does not exist.
    return sub && sub.athlete_id === user.id ? sub : null;
  }
  async function prior(sub) {
    if (!sub.renewal_of_enrollment) return { paidUntil: null, afterTrial: false };
    const e = (await db.read(`coaching_enrollments?id=eq.${enc(sub.renewal_of_enrollment)}&select=period_end,is_trial&limit=1`)).rows[0];
    return { paidUntil: e ? e.period_end : null, afterTrial: Boolean(e && e.is_trial) };
  }
  async function disclosureFor(sub, period = sub.billing_period, priceCents = sub.price_cents) {
    const p = await prior(sub);
    return renewalDisclosure({ tier: sub.tier, period, priceCents, firstChargeAt: sub.renewal_first_charge_at,
      paidUntil: p.paidUntil, afterTrial: p.afterTrial, terms: billingTerms(env, period), nowMs: clock() });
  }
  // A link that lets the athlete choose: Athlevo Coaching at the published price of each duration.
  const choicePrice = period => {
    const o = offersForInvite("coaching").find(x => x.period === period);
    return o ? o.priceCents : null;
  };
  function renewalState(sub) {
    if (sub.first_paid_at) return "paid";
    if (sub.status === "canceled" || sub.status === "expired") return "withdrawn";
    if (sub.renewal_authorized_at) return "authorized";
    return "open";
  }
  async function opRenewal(user, q) {
    const cfg = coachingBillingConfig(env);
    const sub = await renewalFor(user, q.ref);
    if (!sub) return [404, { error: "This renewal link is not for this account. Sign in with the account your coach made it for, or ask for a new link." }];
    const choices = sub.renewal_period_choice && renewalState(sub) === "open"
      ? await Promise.all(["weekly", "monthly", "quarterly"].map(async period => ({ period, disclosure: await disclosureFor(sub, period, choicePrice(period)) })))
      : null;
    return [200, {
      state: renewalState(sub),
      disclosure: await disclosureFor(sub),
      choices, selected_period: sub.billing_period,
      checkout_enabled: checkoutOpenFor(cfg, user) && Boolean(cfg.productId && cfg.renewalApiKey),
      payments_environment: cfg.whopEnvironment
    }];
  }
  async function opRenewalStart(user, b) {
    const cfg = coachingBillingConfig(env);
    if (!checkoutOpenFor(cfg, user) || !cfg.productId || !cfg.renewalApiKey) return [503, { error: "Renewals are not open yet. Your coach will let you know." }];
    if (b.accepted_terms !== true) return [400, { error: "Please confirm the renewal terms first." }];
    const sub = await renewalFor(user, b.ref);
    if (!sub) return [404, { error: "This renewal link is not for this account." }];
    if (renewalState(sub) !== "open" || sub.status !== "pending_checkout") return [409, { error: "This renewal is already set up. Open Subscription to see it, or ask your coach for a new link." }];
    // Nothing is ever charged at the moment a card is entered: a link whose first charge date has passed is not used.
    if (!(Date.parse(sub.renewal_first_charge_at) > clock() + 15 * 60 * 1000)) return [409, { error: "The first billing date of this link has passed. Nothing was charged. Ask your coach for a new link." }];
    const closePage = async id => { try { await whopFor(cfg).deleteCheckoutConfiguration(id); return true; } catch (e) { if (e && e.status === 404) return true; console.error("[coaching-billing] an earlier renewal page could not be closed:", e && e.status); return false; } };
    if (sub.renewal_period_choice) {
      const period = String(b.period || "");
      const price = choicePrice(period);
      if (!price) return [400, { error: "Choose weekly, monthly or 3-month billing." }];
      if (period !== sub.billing_period || price !== sub.price_cents) {
        // The page made for the earlier choice goes first, so only one plan can ever be authorised.
        if (sub.whop_checkout_config_id && !(await closePage(sub.whop_checkout_config_id))) return [502, { error: "Your choice could not be changed just now. Try again in a moment." }];
        const c = await db.rpc("athlevo_choose_renewal_period", { p_sub: sub.id, p_period: period, p_price_cents: price });
        if (!c || c.state !== "ok") return [409, { error: "This link can no longer be changed. Ask your coach for a new one." }];
        Object.assign(sub, { billing_period: period, price_cents: price, whop_checkout_config_id: null });
      }
    }
    const terms = billingTerms(env, sub.billing_period);
    const returnUrl = `${cfg.appUrl}/trial/complete?renew=${enc(sub.checkout_ref)}`;
    let configId = sub.whop_checkout_config_id;
    if (!configId) {
      let created;
      try { created = await whopFor({ ...cfg, apiKey: cfg.renewalApiKey }).createCheckoutConfiguration(renewalCheckoutBody({ cfg, sub, terms, returnUrl, acceptedAt: new Date(clock()).toISOString(), nowMs: clock() })); }
      catch (e) {
        console.error("[coaching-billing] renewal checkout failed:", e && e.status, JSON.stringify((e && e.body) || null).slice(0, 400));
        return [502, Object.assign({ error: "The payment page could not be prepared. Try again in a moment." },
          cfg.isProduction ? {} : { detail: (e && e.body) || null })];
      }
      configId = created && created.id;
      if (!configId) return [502, { error: "The payment page could not be prepared. Try again in a moment." }];
      const plan = (created && (created.plan || created.variant)) || {};
      // Two taps at once make two pages: the first one saved is used, the other is closed again.
      await db.write(`coaching_subscriptions?id=eq.${enc(sub.id)}&status=eq.pending_checkout&whop_checkout_config_id=is.null&billing_period=eq.${enc(sub.billing_period)}&price_cents=eq.${enc(sub.price_cents)}`, "PATCH",
        { whop_checkout_config_id: configId, whop_plan_id: plan.id || null }, "return=minimal");
      const saved = (await db.read(`coaching_subscriptions?id=eq.${enc(sub.id)}&select=status,whop_checkout_config_id,billing_period,price_cents`)).rows[0];
      if (!saved || saved.whop_checkout_config_id !== configId) {
        await closePage(configId);
        if (!saved || saved.status !== "pending_checkout" || !saved.whop_checkout_config_id || saved.billing_period !== sub.billing_period || saved.price_cents !== sub.price_cents) return [409, { error: "This renewal changed while the page was opening. Nothing was charged. Open your link again." }];
        configId = saved.whop_checkout_config_id;
      }
    }
    const disclosure = await disclosureFor(sub);
    return [200, { ok: true, checkout_configuration_id: configId, checkout_ref: sub.checkout_ref,
      payments_environment: cfg.whopEnvironment, return_url: returnUrl, disclosure }];
  }

  async function isStaff(userId) {
    const p = (await db.read(`profiles?id=eq.${enc(userId)}&select=role&limit=1`)).rows[0];
    return Boolean(p && (p.role === "coach" || p.role === "admin"));
  }

  // Self-serve trials go to this coach (Vercel: WHOP_COACHING_DEFAULT_COACH_ID). Optional.
  function defaultCoach() {
    const id = String(env.WHOP_COACHING_DEFAULT_COACH_ID || "").trim();
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id : null;
  }

  // The app paywall. Public offer details for anyone; with a sign-in, whether this athlete may start
  // a free trial. Manually managed, older and coached accounts are never eligible.
  async function opOffer(user) {
    const cfg = coachingBillingConfig(env);
    const now = clock();
    let trialState = "signed_out";
    if (user) {
      try {
        trialState = (await isStaff(user.id)) ? "staff"
          : String(await db.rpc("athlevo_self_serve_trial_state", { p_athlete: user.id }) || "legacy_account");
        if (trialState === "eligible" && await paidDirectly(db, user, now)) trialState = "paid_directly";
      } catch { trialState = "unavailable"; }
    }
    return [200, {
      default_period: "monthly",
      offers: offersForInvite("coaching").map(o => ({ ...o, disclosure: checkoutDisclosure(o.tier, now, billingTerms(env, o.period), o.period) })),
      eligible: trialState === "eligible",
      trial_state: trialState,
      checkout_enabled: checkoutOpenFor(cfg, user),
      payments_environment: cfg.whopEnvironment
    }];
  }

  async function opStatus(user) {
    const mode = await billingMode(user.id);
    // Opening a payment page already marks the account as billed by Whop. An unpaid page is not a subscription: someone who
    // then paid by GCash must not read that theirs has ended.
    const begun = mode === "whop_managed" ? (await db.read(`coaching_subscriptions?athlete_id=eq.${enc(user.id)}&status=neq.pending_checkout&order=created_at.desc&limit=1`)).rows[0] || null : null;
    if (!begun) {
      // A manual client who authorised a Whop renewal: say when it starts and how to stop it.
      const sub = await latestSub(user.id);
      if (sub && sub.kind === "renewal" && renewalState(sub) === "authorized") {
        const d = await disclosureFor(sub);
        return [200, { billing_mode: "legacy_manual", title: d.after_trial ? "Automatic billing set up" : "Automatic renewal set up",
          message: `${d.after_trial ? "Your free coaching trial runs until" : "Your current coaching is paid until"} ${d.paid_until_display || "the end of your current period"}. From ${d.first_billing_date_display}, Whop charges ${d.total_display}${d.tax_phrase ? ` (${d.price_display} plus ${d.tax_phrase})` : " plus any applicable taxes"} ${d.period_phrase} until you cancel. Cancel before then and you are never charged; to change it, message your coach.`,
          cancel_before_first_charge: { first_charge_display: d.first_billing_date_display, paid_until_display: d.paid_until_display || null, after_trial: Boolean(d.after_trial) } }];
      }
      // An athlete who never paid for coaching (a coach roster entry alone is not paid coaching).
      let trialState = null;
      try { trialState = String(await db.rpc("athlevo_self_serve_trial_state", { p_athlete: user.id }) || ""); } catch { /* fall through */ }
      // A manual trial given by the coach.
      const tr = (await db.read(`coaching_enrollments?athlete_id=eq.${enc(user.id)}&is_trial=eq.true&select=period_end&order=period_end.desc&limit=1`)).rows[0];
      const todayManila = new Date(clock() + 8 * 3600 * 1000).toISOString().slice(0, 10);
      if (tr && String(tr.period_end) >= todayManila) {
        return [200, { billing_mode: "legacy_manual", title: "Free coaching trial",
          message: `Your free coaching trial runs until ${formatManilaDate(Date.parse(`${String(tr.period_end).slice(0, 10)}T12:00:00+08:00`))}. Your coach will send you a link if you want to continue with automatic billing.` }];
      }
      if (trialState === "eligible") {
        return [200, { billing_mode: "none", title: "Free Athlevo app", can_start: true,
          message: "You are using the free Athlevo app. You can start Athlevo Coaching any time." }];
      }
      return [200, { billing_mode: "legacy_manual", message: "Your coaching is managed personally by the Athlevo team. There is nothing to pay or manage here." }];
    }
    return [200, { billing_mode: "whop_managed", subscription: athleteSubscriptionView(begun, clock(), termsOf(begun), agreedFor(begun)) }];
  }

  async function setCancel(user, value) {
    const cfg = coachingBillingConfig(env);
    if (!cfg.configured) return [503, { error: "Subscription changes are not available right now." }];
    const managed = (await billingMode(user.id)) === "whop_managed";
    const sub = await latestSub(user.id);
    // A client who pays by hand and saved a card for later may stop it before the first charge, on their own.
    const before = !managed && value && sub && sub.kind === "renewal" && sub.status === "pending_checkout" && sub.whop_membership_id && renewalState(sub) === "authorized";
    if (!managed && !before) return [409, { error: "Your coaching is managed personally by the Athlevo team. Message your coach." }];
    if (before) {
      const m = normalizeMembership(await whopFor(cfg).setCancelAtPeriodEnd(sub.whop_membership_id, true));
      if (!m || !m.id || !m.cancel_at_period_end) return [502, { error: "The cancellation could not be confirmed. Try again, or message your coach." }];
      await db.rpc("athlevo_apply_whop_coaching_event", {
        p_event: { webhook_id: `athlevo_cancel_${sub.id}_${clock()}`, event_type: "membership.updated", membership: m, payment: null, payload: { source: "athlete_request" } },
        p_now: new Date(clock()).toISOString()
      });
      return [200, { ok: true, canceled_before_first_charge: true }];
    }
    if (!sub || !sub.whop_membership_id || !["trialing", "active", "past_due", "canceling"].includes(sub.status)) {
      return [409, { error: "There is no active subscription to change." }];
    }
    const whop = whopFor(cfg);
    const updated = normalizeMembership(await whop.setCancelAtPeriodEnd(sub.whop_membership_id, value));
    // Record Whop's answer at once; the webhook that follows is applied idempotently.
    if (updated && updated.id && updated.status) {
      await db.rpc("athlevo_apply_whop_coaching_event", {
        p_event: { webhook_id: `athlevo_${value ? "cancel" : "resume"}_${sub.id}_${clock()}`, event_type: "membership.updated", membership: updated, payment: null, payload: { source: "athlete_request" } },
        p_now: new Date(clock()).toISOString()
      });
    }
    const now = await latestSub(user.id);
    return [200, { ok: true, subscription: athleteSubscriptionView(now, clock(), termsOf(now), agreedFor(now)) }];
  }

  const agreedFor = sub => (sub && coachingBillingConfig(env).agreedPrices[sub.id]) || null;
  const termsOf = sub => billingTerms(env, (sub && sub.billing_period) || "monthly");

  // A trial athlete asks to start paying early. The first charge of the SAME Whop subscription moves forward, so there
  // is no second subscription and no second charge. They send back the amount and time they saw; anything else is refused.
  async function opStartNow(user, b) {
    const cfg = coachingBillingConfig(env);
    if (!cfg.configured) return [503, { error: "Subscription changes are not available right now." }];
    if (b.accepted_terms !== true) return [400, { error: "Please confirm the charge first." }];
    const sub = (await billingMode(user.id)) === "whop_managed" ? await latestSub(user.id) : null;
    const agreed = agreedFor(sub), quote = startNowQuote(sub, clock(), termsOf(sub), agreed);
    if (!quote) return [409, { error: "There is no free trial to end early. Refresh this page to see your subscription." }];
    if (b.first_charge_at !== quote.first_charge_at || Number(b.total_cents) !== quote.total_cents) return [409, { error: "The charge details changed. Please check them and confirm again.", state: "changed", start_now: quote }];
    if (await paidByHand(db, user, clock())) return [409, { error: "We already have a payment from you, so your card was not moved forward. Please message your coach." }];
    const whop = whopFor(cfg), stop = [502, { error: "This could not be confirmed with Whop. Your free trial continues as before. Please try again later." }];
    let raw, plan, next = null;
    try { raw = await whop.getMembership(sub.whop_membership_id); plan = await whop.getPlan(normalizeMembership(raw).variant_id || sub.whop_plan_id); if (agreed) next = await whop.getPlan(agreed.plan); }
    catch (e) { console.error("[coaching-billing] start now, reading Whop failed:", e && e.status); return stop; }
    const fresh = normalizeMembership(raw);
    if (!fresh || fresh.status !== "trialing" || fresh.cancel_at_period_end || moneyCents(plan && plan.renewal_price) !== sub.price_cents
      || (agreed && (moneyCents(next && next.renewal_price) !== agreed.cents || next.billing_period !== plan.billing_period || next.currency !== plan.currency))) {
      console.error("[coaching-billing] start now refused: Whop shows", fresh && fresh.status, JSON.stringify(plan && plan.renewal_price));
      return [409, { error: "Your subscription could not be changed here. Nothing was changed. Please message your coach." }];
    }
    const record = (step, membership) => db.rpc("athlevo_apply_whop_coaching_event", {
      p_event: { webhook_id: `athlevo_start_now_${step}_${sub.id}_${clock()}`, event_type: "membership.updated", membership, payment: null,
        payload: { source: "athlete_request", request: "start_paid_now", step, agreed: { total_cents: quote.total_cents, first_charge_at: quote.first_charge_at, then: quote.period_phrase, instead_of: { total_cents: sub.price_cents, first_charge_at: sub.trial_ends_at }, agreed_at: new Date(clock()).toISOString() } } },
      p_now: new Date(clock()).toISOString()
    });
    await record("agreed", fresh);   // the agreement is on record before anything moves
    let moved;
    try { moved = normalizeMembership(await whop.setNextCharge(sub.whop_membership_id, quote.first_charge_at)); }
    catch (e) { console.error("[coaching-billing] start now failed:", e && e.status, JSON.stringify((e && e.body) || null).slice(0, 300)); moved = null; }
    // No clear answer is not a no: ask Whop what it holds before telling the athlete anything.
    if (!moved || moved.current_period_end !== quote.first_charge_at) moved = normalizeMembership(await whop.getMembership(sub.whop_membership_id).catch(() => null));
    if (!moved || moved.current_period_end !== quote.first_charge_at) return stop;
    if (agreed) {
      // The date first, then the price: Whop counts the notice for a new price back from the next charge.
      try { await whop.schedulePlan(sub.whop_membership_id, agreed.plan); }
      catch (e) { console.error("[coaching-billing] start now, new price failed:", e && e.status, JSON.stringify((e && e.body) || null).slice(0, 300)); }
      moved = normalizeMembership(await whop.getMembership(sub.whop_membership_id).catch(() => null));
      if (!moved || moved.scheduled_variant_id !== agreed.plan) {
        // Without the agreed price the agreed date does not stand either: back to the trial as it was.
        await whop.setNextCharge(sub.whop_membership_id, new Date(Date.parse(sub.trial_ends_at)).toISOString()).catch(e => console.error("[coaching-billing] start now, the date was NOT put back:", sub.id, e && e.status));
        return stop;
      }
    }
    await record("moved", moved);
    // The trial end is written only when a trial starts, so it is moved here. The email below replaces the reminder.
    await db.write(`coaching_subscriptions?id=eq.${enc(sub.id)}&status=eq.trialing`, "PATCH", { ...(agreed ? { price_cents: agreed.cents } : {}), trial_ends_at: quote.first_charge_at, first_charge_reminder_sent_at: new Date(clock()).toISOString() }, "return=minimal");
    if (sendEmail) {
      const prof = (await db.read(`profiles?id=eq.${enc(user.id)}&select=full_name&limit=1`)).rows[0];
      await Promise.resolve(sendEmail(startNowEmail({ to: user.email, name: prof && prof.full_name, quote, appUrl: cfg.appUrl }), { env, idempotencyKey: `start-now-${sub.id}-${quote.first_charge_at}` })).catch(() => null);
    }
    return [200, { ok: true, first_charge_display: quote.first_charge_display, total_display: quote.total_display, subscription: athleteSubscriptionView(await latestSub(user.id), clock(), termsOf(sub), agreedFor(sub)) }];
  }

  // STAGING BRANCH ONLY, never on main: what Whop holds for one of the three test athletes. Reads only.
  async function opPriceProbe(user) {
    const cfg = coachingBillingConfig(env);
    if (env.ATHLEVO_ENV !== "staging" || cfg.whopEnvironment !== "sandbox" || !/^now\.[abc]@athlevo-staging\.test$/.test(user.email)) return [404, { error: "Unknown operation." }];
    const sub = await latestSub(user.id), m = await whopFor(cfg).getMembership(sub.whop_membership_id);
    return [200, { out: [{ id: m.id, status: m.status, variant: m.variant_id, scheduled: m.scheduled_variant_id, end: m.current_period_end, price: m.renewal_price }] }];
  }

  async function opManage(user) {
    const cfg = coachingBillingConfig(env);
    if ((await billingMode(user.id)) !== "whop_managed") return [409, { error: "Your coaching is managed personally by the Athlevo team." }];
    const sub = await latestSub(user.id);
    if (!sub || !sub.whop_membership_id) return [409, { error: "There is no subscription to manage yet." }];
    const m = await whopFor(cfg).getMembership(sub.whop_membership_id);
    const url = m && m.manage_url;
    if (!url || !/^https:\/\/(?:[a-z0-9-]+\.)*whop\.com\//i.test(url)) return [502, { error: "Whop's billing page is not available right now." }];
    return [200, { url }];
  }

  async function opReminders(req) {
    const secret = String(env.CRON_SECRET || "");
    if (!secret || !timingSafeEqual(bearer(req), secret)) return [401, { error: "Unauthorized." }];
    const cfg = coachingBillingConfig(env);
    // Production has coaching billing unconfigured until approved: the daily cron is then a no-op.
    if (!cfg.configured) return [200, { skipped: "coaching billing is not configured here" }];
    const health = await runHealth().catch(e => ({ ok: false, error: String(e && e.message || "error") }));
    const placing = await placeWaiting({ read: db.read, write: db.write, rpc: db.rpc, env, nowMs: clock() });
    for (const x of placing.problems.slice(0, 10)) {
      const who = x.athleteId ? (await db.read(`profiles?id=eq.${enc(x.athleteId)}&select=full_name&limit=1`).catch(() => ({ rows: [] }))).rows[0] : null;
      await alertCheckout({ kind: "coach_missing", who: x.athleteId ? { id: x.athleteId, name: who && who.full_name } : null, ref: "placing", detail: x.why, env, db, sendEmail, nowMs: clock() });
    }
    if (cfg.apiKey) await tendPayments({ db, env, sendEmail, nowMs: clock() });
    if (cfg.apiKey) await watchPayments({ cfg, whop: whopFor(cfg), db, env, sendEmail, nowMs: clock() });
    const windowHours = Math.max(48, Math.min(168, Number(env.TRIAL_REMINDER_WINDOW_HOURS) || 72));
    const due = await db.rpc("athlevo_claim_trial_reminders", { p_now: new Date(clock()).toISOString(), p_limit: 50, p_window_hours: windowHours });
    const out = { claimed: 0, sent: 0, failed: 0, checkout_ok: health.ok };
    for (const sub of Array.isArray(due) ? due : []) {
      out.claimed++;
      const u = await db.adminUser(sub.athlete_id);
      const prof = (await db.read(`profiles?id=eq.${enc(sub.athlete_id)}&select=full_name&limit=1`)).rows[0];
      let manageUrl = null;
      try { if (sub.whop_membership_id && cfg.configured) manageUrl = (await whopFor(cfg).getMembership(sub.whop_membership_id)).manage_url || null; } catch { manageUrl = null; }
      const msg = trialReminderEmail({ to: u && u.email, name: prof && prof.full_name, tier: sub.tier, period: sub.billing_period || "monthly", priceCents: sub.price_cents, trialEndsAt: sub.trial_ends_at, manageUrl, appUrl: cfg.appUrl, terms: billingTerms(env, sub.billing_period || "monthly") });
      const status = msg && sendEmail ? await sendEmail(msg, { env, idempotencyKey: `trial-reminder-${sub.id}` }) : "not_configured";
      if (status === "sent") {
        await db.write(`coaching_subscriptions?id=eq.${enc(sub.id)}`, "PATCH", { first_charge_reminder_sent_at: new Date(clock()).toISOString() }, "return=minimal");
        out.sent++;
      } else {
        out.failed++; // the claim expires after 15 minutes and the next run retries
      }
    }
    return [200, out];
  }

  return async function coachingBillingHandler(req, res) {
    const send = (code, payload) => { if (res.setHeader) res.setHeader("Cache-Control", "no-store"); return res.status(code).json(payload); };
    try {
      if (!db.configured) return send(500, { error: "Server not configured." });
      const q = req.query || {};
      const op = String((req.method === "POST" ? body(req).op : q.op) || q.op || "");
      if (op === "invite" && req.method === "GET") { const [c, p] = await opInvite(q); return send(c, p); }
      if (op === "reminders") { const [c, p] = await opReminders(req); return send(c, p); }
      if (op === "offer" && req.method === "GET") { const [c, p] = await (q.kind === "direct" ? opDirectOffer : opOffer)(await authed(req)); return send(c, p); }
      if (op === "health") { const [c, p] = await opHealth(req); return send(c, p); }
      if (op === "watch" && req.method === "GET") { const [c, p] = await opWatch(req); return send(c, p); }
      if (op === "report" && req.method === "POST") { const [c, p] = await opReport(req, body(req)); return send(c, p); }
      const user = await authed(req);
      if (!user) return send(401, { error: "Please sign in." });
      if (req.method === "GET" && op === "status") { const [c, p] = await opStatus(user); return send(c, p); }
      if (req.method === "GET" && op === "manage") { const [c, p] = await opManage(user); return send(c, p); }
      if (req.method === "GET" && op === "charge_state") { const [c, p] = await opChargeState(user); return send(c, p); }
      if (req.method === "POST" && op === "start") {
        try { const [c, p] = await opStart(user, body(req)); return send(c, p); }
        catch (e) { await startFailed(user, String(body(req).period || "monthly"), e && e.message).catch(() => null); throw e; }
      }
      if (req.method === "GET" && op === "renewal") { const [c, p] = await opRenewal(user, q); return send(c, p); }
      if (req.method === "POST" && op === "renewal_start") { const [c, p] = await opRenewalStart(user, body(req)); return send(c, p); }
      if (req.method === "POST" && op === "cancel") { const [c, p] = await setCancel(user, true); return send(c, p); }
      if (req.method === "POST" && op === "price_probe") { const [c, p] = await opPriceProbe(user); return send(c, p); }
      if (req.method === "POST" && op === "start_now") { const [c, p] = await opStartNow(user, body(req)); return send(c, p); }
      if (req.method === "POST" && op === "resume") { const [c, p] = await setCancel(user, false); return send(c, p); }
      return send(400, { error: "Unknown operation." });
    } catch (err) {
      console.error("[coaching-billing] failed:", err && err.message);
      return send(500, { error: "Something went wrong. Please try again." });
    }
  };
}
