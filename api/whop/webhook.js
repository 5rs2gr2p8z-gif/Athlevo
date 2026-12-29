import "../../lib/server/environmentGuard.js"; // keeps each deployment on its own database (see file)
/*
 * ══════════════════════════════════════════════════════════════════════
 *  Athlevo — Whop webhook endpoint  (server-side payment source of truth)
 * ══════════════════════════════════════════════════════════════════════
 *
 *  The ONLY place a subscription becomes active. The browser is never trusted:
 *  entitlement is granted exclusively from Whop's signed webhooks + the Whop
 *  server API.
 *
 *  Flow:
 *    1. Read the RAW request body (bodyParser disabled — HMAC needs exact bytes).
 *    2. Verify the Whop signature. Unverified → 401, nothing is written.
 *    3. Reconcile: re-fetch the membership from Whop's API so we act on the
 *       authoritative state, not the payload alone.
 *    4. Map the event → Athlevo's provider-agnostic subscriptions schema.
 *    5. Find the Supabase user by the checkout email.
 *    6. Idempotently record the audit event and upsert the subscription (service
 *       role). Duplicate deliveries are no-ops.
 *
 *  Always returns 2xx on a handled event so Whop stops retrying; 401 only for a
 *  bad signature, 5xx only for an unexpected server fault (so Whop retries).
 */

import {
  verifyWhopSignature, parseWhopEvent, mapWhopEvent, extractMembership
} from "../../lib/server/whopWebhook.js";
import { makeWhopClient } from "../../lib/server/whopClient.js";
import {
  captureServerEventBestEffort,
  paidActivationProperties
} from "../../lib/server/productAnalytics.js";
import { ACCESS_STATES, resolveEntitlement } from "../../lib/server/features.js";
import {
  logWhopPending,
  markPendingWhopClaimed,
  pendingRowFromMapped,
  upsertPendingWhopEntitlement
} from "../../lib/server/whopPending.js";
import paymongoWebhookHandler from "../../lib/server/paymongoWebhookEndpoint.js";
import { handleCors } from "../../lib/server/cors.js";
import { makeSupabaseService } from "../../lib/server/whopCoachingEndpoint.js";
import { sendEmail } from "../../lib/server/signupNotifications.js";
import { alertCheckout, watchPayments } from "../../lib/server/checkoutWatch.js";
import { coachingBillingConfig, makeWhopV1Client } from "../../lib/server/whopCoachingBilling.js";
import { canWorkAfterReply, replyThen } from "../../lib/server/afterReply.js";
import { receiveWhopMessage, tendPayments } from "../../lib/server/whopInbox.js";
import { isMoneyEvent, recordWhopPaymentsNow } from "../../lib/server/business/live.js";

// Disable Vercel's body parser so we receive the exact bytes Whop signed.
export const config = { api: { bodyParser: false } };
export const maxDuration = 60;   // Whop has its answer long before; this is for the work that follows it

const SUPABASE_URL = process.env.SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const WHOP_WEBHOOK_SECRET = process.env.WHOP_WEBHOOK_SECRET;

/** The owner hears at once when a card payment went all the way through. What is late is caught by the hourly look. */
async function confirmPayment(event, db, wait) {
  const id = event.data && event.data.id, cfg = coachingBillingConfig(process.env);
  if (String(event.type || event.action || event.event || "").toLowerCase() !== "payment.succeeded" || !id || !cfg.apiKey) return;
  let timer;
  const late = new Promise(resolve => { timer = setTimeout(resolve, wait); });
  await Promise.race([watchPayments({ cfg, whop: makeWhopV1Client(cfg), db, sendEmail, only: String(id) }), late]);
  clearTimeout(timer);
}

let PLAN_MAP = {};
try { PLAN_MAP = JSON.parse(process.env.WHOP_PLAN_MAP || "{}"); } catch (e) { PLAN_MAP = {}; }
const FALLBACK_PLAN = process.env.WHOP_FALLBACK_PLAN || "performance";

// The live webhook also sends the events coaching billing needs (failed payments, membership
// updates and so on). For a membership that is not a coaching one, only the events this handler
// received before coaching billing existed are acted on, so existing members are treated the same.
const PRE_COACHING_EVENTS = new Set([
  "membership.activated", "membership.deactivated", "payment.succeeded", "refund.created", "dispute.created",
  "membership.went_valid", "membership.went_invalid"
]);

function send(res, code, payload) { return res.status(code).json(payload); }
function enc(s) { return encodeURIComponent(String(s)); }

// Collect the raw request body as a Buffer.
function readRawBody(req) {
  return new Promise((resolve, reject) => {
    if (Buffer.isBuffer(req.body)) return resolve(req.body);
    if (typeof req.body === "string") return resolve(Buffer.from(req.body));
    const chunks = [];
    req.on("data", c => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

// Service-role PostgREST helper. Returns parsed JSON; throws with .status.
async function sbRest(path, { method = "GET", body, prefer } = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: KEY, Authorization: `Bearer ${KEY}`,
      "Content-Type": "application/json",
      ...(prefer ? { Prefer: prefer } : {})
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  if (!res.ok) { const e = new Error(`supabase ${res.status}`); e.status = res.status; e.body = text; throw e; }
  return text ? JSON.parse(text) : [];
}

// Resolve the Supabase auth user id from the checkout email.
async function findUserIdByEmail(email) {
  if (!email) return null;
  // 1) A profiles.email column, if the project has one.
  try {
    const rows = await sbRest(`profiles?email=eq.${enc(email)}&select=id&limit=1`);
    if (Array.isArray(rows) && rows[0] && rows[0].id) return rows[0].id;
  } catch (e) { /* fall through */ }
  // 2) GoTrue admin — filtered, then a bounded scan as a fallback.
  try {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/admin/users?email=${enc(email)}`,
      { headers: { apikey: KEY, Authorization: `Bearer ${KEY}` } });
    if (r.ok) {
      const j = await r.json();
      const users = (j && j.users) || (Array.isArray(j) ? j : []);
      const hit = users.find(u => String(u.email || "").toLowerCase() === email);
      if (hit) return hit.id;
    }
  } catch (e) { /* not found */ }
  return null;
}

// Idempotent audit ledger write. Returns false if this event was already seen.
async function recordEventOnce(userId, subscriptionId, mapped, providerEventId) {
  try {
    await sbRest("subscription_events", {
      method: "POST", prefer: "return=minimal",
      body: {
        user_id: userId,
        subscription_id: subscriptionId || null,
        event_type: mapped.event_type,
        to_plan: mapped.planId,
        to_status: mapped.patch.status,
        provider: "whop",
        provider_event_id: providerEventId,
        metadata: mapped.patch.metadata || {}
      }
    });
    return true;
  } catch (e) {
    if (e.status === 409) return false;      // unique(provider, provider_event_id) → duplicate delivery
    throw e;
  }
}

// Upsert the single subscription row for the athlete (user_id is unique).
async function upsertSubscription(userId, patch) {
  const rows = await sbRest("subscriptions?on_conflict=user_id", {
    method: "POST",
    prefer: "resolution=merge-duplicates,return=representation",
    body: { user_id: userId, ...patch }
  });
  return Array.isArray(rows) ? rows[0] : rows;
}

async function loadSubscription(userId) {
  const rows = await sbRest(
    "subscriptions?user_id=eq." + enc(userId) +
      "&select=user_id,plan_id,status,provider,paid_until,current_period_end,trial_started_at,grace_until,is_founder&limit=1"
  );
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}

function isAuthoritativePaidActive(row) {
  if (!row) return false;
  try {
    const entitlement = resolveEntitlement(row);
    return entitlement.accessState === ACCESS_STATES.PAID_ACTIVE &&
      entitlement.isPerformanceTrial !== true;
  } catch (e) {
    return false;
  }
}

export default async function handler(req, res) {
  const startedAt = Date.now();
  if (handleCors(req, res)) return;
  if ((req.query && req.query.provider === "paymongo") || req.headers["paymongo-signature"]) {
    return paymongoWebhookHandler(req, res);
  }
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return send(res, 405, { error: "Method not allowed." }); }
  if (!SUPABASE_URL || !KEY) return send(res, 500, { error: "Server not configured." });

  // 1. Raw body.
  let raw;
  try { raw = await readRawBody(req); } catch (e) { return send(res, 400, { error: "Bad body." }); }

  // 2. Verify the signature (Standard Webhooks spec).
  //    Headers: webhook-id, webhook-timestamp, webhook-signature.
  if (!verifyWhopSignature(raw, req.headers, WHOP_WEBHOOK_SECRET)) {
    // Shaped like Whop's own message: a changed secret would silently stop every activation, so say it (once a day).
    if (req.headers["webhook-id"] && req.headers["webhook-signature"]) await alertCheckout({ kind: "webhook_rejected", sendEmail });
    return send(res, 401, { error: "Invalid signature." });
  }

  const event = parseWhopEvent(raw);
  if (!event) return send(res, 400, { error: "Unparseable event." });

  // Athlevo Plan / Guided subscriptions bought through a Coach Studio trial invitation are handled
  // by their own idempotent path (lib/server/whopCoachingEndpoint.js). Every other delivery returns
  // null there and continues below exactly as before.
  try {
    const db = makeSupabaseService();
    const { result: coaching, later } = await receiveWhopMessage({
      event,
      webhookId: String(req.headers["webhook-id"] || event.id || ""),
      db, sendEmail, startedAt, canContinue: canWorkAfterReply()
    });
    if (coaching) {
      const answer = () => send(res, coaching[0], coaching[1]);
      if (coaching[0] !== 200) return answer();
      // The coaching is saved, or at least the message is, so Whop gets its answer now. What is left of the work, the
      // company's cash and the owner's email follow at once; a problem there never changes the answer.
      return replyThen(answer, async answered => {
        const final = later ? await later : coaching;
        if (!final || final[0] !== 200) return;
        if (isMoneyEvent(event.type || event.action || event.event)) await recordWhopPaymentsNow(db, answered ? { wait: 20000 } : {});
        if (!final[1].duplicate) await confirmPayment(event, db, answered ? 15000 : 5000);
        if (answered) await tendPayments({ db, sendEmail });
      });
    }
  } catch (err) {
    console.error("[whop] coaching routing failed:", err && err.message);
    return send(res, 500, { error: "Processing failed." });
  }
  const type = String(event.type || event.action || event.event || "").toLowerCase();
  if (!PRE_COACHING_EVENTS.has(type)) return send(res, 200, { ok: true, ignored: true });

  try {
    // 3. Reconcile against Whop's authoritative API (best-effort).
    let authoritative = event;
    try {
      const membershipId = extractMembership(event).membershipId;
      const whop = makeWhopClient();
      if (membershipId && whop.isConfigured()) {
        const fresh = await whop.getMembership(membershipId);
        if (fresh) authoritative = { action: event.action || event.type, data: fresh };
      }
    } catch (e) { /* Whop unreachable → fall back to the signed payload */ }

    // 4. Map to Athlevo's subscription schema.
    const mapped = mapWhopEvent(authoritative, { planMap: PLAN_MAP, fallbackPlan: FALLBACK_PLAN });
    if (mapped.effect === "ignore") return send(res, 200, { ok: true, ignored: true });

    // The provider event id (stable per Whop delivery). The Standard Webhooks
    // `webhook-id` header is the authoritative dedup key (unchanged across
    // retries). Fall back to event.id or a compound key.
    const providerEventId = req.headers["webhook-id"] || event.id || `${mapped.membershipId}:${mapped.event_type}:${mapped.patch.current_period_end || ""}`;

    // 5. Find the athlete by checkout email.
    const userId = await findUserIdByEmail(mapped.email);
    if (!userId) {
      const pending = pendingRowFromMapped(mapped, providerEventId);
      if (pending) {
        await upsertPendingWhopEntitlement(sbRest, pending);
        logWhopPending("whop_pending_purchase_created", {
          reason: "no_matching_user",
          provider_event_id: providerEventId,
          provider_subscription_id: mapped.membershipId || null,
          checkout_email: mapped.email || null,
          webhook_action: String(event.action || event.type || event.event || "") || null
        });
        return send(res, 200, { ok: true, user_matched: false, pending: true });
      }
      logWhopPending("whop_unmatched_user", {
        reason: "no_matching_user",
        provider_event_id: providerEventId,
        provider_subscription_id: mapped.membershipId || null,
        checkout_email: mapped.email || null,
        webhook_action: String(event.action || event.type || event.event || "") || null
      });
      return send(res, 200, { ok: true, user_matched: false });
    }

    // 6. Idempotent audit + subscription upsert.
    const first = await recordEventOnce(userId, null, mapped, providerEventId);
    if (!first) return send(res, 200, { ok: true, duplicate: true });

    // Read current entitlement BEFORE the upsert so a renewal while already
    // paid_active is not counted as a first conversion. If the read fails,
    // treat as not-already-paid (existing capture behavior).
    let alreadyPaid = false;
    try { alreadyPaid = isAuthoritativePaidActive(await loadSubscription(userId)); }
    catch (e) { alreadyPaid = false; }

    await upsertSubscription(userId, mapped.patch);
    try { await markPendingWhopClaimed(sbRest, mapped.membershipId, userId); } catch (e) { /* non-fatal */ }

    // Paid activation is authoritative only after signature verification and
    // the idempotent subscription write above. Capture is fail-open.
    if (mapped.effect === "activate" && mapped.patch.status === "active" && !alreadyPaid) {
      captureServerEventBestEffort(
        userId,
        "subscription_activated",
        paidActivationProperties("whop_webhook", "whop")
      );
    }

    return send(res, 200, { ok: true, effect: mapped.effect, status: mapped.patch.status });
  } catch (err) {
    // Unexpected fault → 500 so Whop retries the delivery.
    console.error("[whop] webhook processing failed:", err && err.message);
    return send(res, 500, { error: "Processing failed." });
  }
}
