/*
 * Athlevo — Whop messages are written down before Whop gets its answer.
 *
 * Whop waits five seconds and counts anything slower as a failed delivery; after 72 hours of failures it switches the
 * webhook off. So a message about coaching is first stored as `received` in whop_webhook_events (the ledger that already
 * stops duplicates), then processed. Finished in time: Whop hears the real result, and a 500 makes it send again.
 * Not finished in time: Whop hears "received" and the work goes on here. A stored message that is still not processed
 * is tried again right away, with the next message, with every payment watch and once a day (retryStored).
 * Whop is never told 200 for a message that is neither stored nor processed.
 */
import { handleCoachingWebhook } from "./whopCoachingEndpoint.js";
import { checkoutRefOf, coachingBillingConfig, eventRefs, offerForVariant, sanitizePayload } from "./whopCoachingBilling.js";
import { alertCheckout } from "./checkoutWatch.js";
import { recordWhopPaymentsNow } from "./business/live.js";

const enc = v => encodeURIComponent(String(v));
const ANSWER_WITHIN_MS = 2500, STUCK_AFTER_MS = 2 * 60000, KEEP_TRYING_MS = 7 * 86400000, MAX_ATTEMPTS = 40;
const LATER = Symbol("later");
const NOT_OURS = "not_an_athlevo_coaching_subscription";
const pause = ms => new Promise(r => setTimeout(r, ms));

/** Surely a coaching message? Only those are stored here; every other one keeps its old path untouched. */
async function isOurs(event, db, cfg) {
  const d = (event && event.data) || {}, refs = eventRefs(event);
  if (checkoutRefOf(d) || checkoutRefOf(d.membership) || checkoutRefOf(d.payment)) return refs.type.startsWith("membership.") || refs.type.startsWith("payment.");
  if (!Object.values(cfg.planIds).some(Boolean)) return false;      // as in handleCoachingWebhook: nothing else can be ours
  if (offerForVariant(cfg, refs.variantId)) return true;
  // A renewal charge names only the membership; a refund or dispute only the payment.
  const known = refs.membershipId ? await db.read(`coaching_subscriptions?whop_membership_id=eq.${enc(refs.membershipId)}&select=id&limit=1`)
    : refs.paymentId ? await db.read(`whop_webhook_events?payment_id=eq.${enc(refs.paymentId)}&status=eq.processed&select=webhook_id&limit=1`) : null;
  return Boolean(known && known.ok && known.rows.length);
}

/** @returns "stored" | { duplicate, outcome } when it was handled before | null when it could not be stored. */
async function store({ event, webhookId, db }) {
  const refs = eventRefs(event), at = `whop_webhook_events?webhook_id=eq.${enc(webhookId)}`;
  const row = { webhook_id: webhookId, event_type: refs.type, status: "received", membership_id: refs.membershipId, payment_id: refs.paymentId, payload: sanitizePayload({ type: refs.type, data: event.data }) };
  const w = await db.write("whop_webhook_events?on_conflict=webhook_id", "POST", row, "resolution=ignore-duplicates,return=representation");
  if (!w.ok) return null;
  if (w.rows.length) return "stored";
  const now = await db.read(`${at}&select=status,outcome&limit=1`), saved = now.ok && now.rows[0];
  if (!saved) return null;
  const done = saved.status === "processed" || (saved.status === "ignored" && saved.outcome !== NOT_OURS);
  return done ? { duplicate: true, outcome: saved.outcome } : "stored";
}

/**
 * @returns { result, later } where result is null (not a coaching message: the old path continues) or [status, body],
 *          and later is a promise of the final result while the work is still going on after an early answer.
 * @param canContinue true when the function keeps running after its answer (see afterReply.js).
 */
export async function receiveWhopMessage({ event, webhookId, db, env = process.env, sendEmail = null, canContinue = false, startedAt = Date.now(), within = ANSWER_WITHIN_MS, waits = [2000, 8000] }) {
  const cfg = coachingBillingConfig(env);
  const process1 = () => handleCoachingWebhook({ event, webhookId, env, db, sendEmail });
  let stored = null;
  try { if (webhookId && db && db.configured && await isOurs(event, db, cfg)) stored = await store({ event, webhookId, db }); }
  catch (e) { console.error("[whop-inbox] a message was not stored first:", e && e.message); }
  if (stored && stored.duplicate) return { result: [200, { ok: true, coaching: true, duplicate: true, outcome: stored.outcome }], later: null };
  const work = process1();
  if (!stored) return { result: await work, later: null };
  work.catch(() => null);                                 // its failure is read below, by whoever waits for it
  let timer;
  const late = new Promise(r => { if (canContinue) timer = setTimeout(() => r(LATER), Math.max(0, startedAt + within - Date.now())); });
  const first = await Promise.race([work, late]);
  clearTimeout(timer);
  if (first !== LATER) {
    // Not a coaching message after all: closed here (the ledger never deletes), and it continues on its old path.
    if (!first) await db.write(`whop_webhook_events?webhook_id=eq.${enc(webhookId)}&status=eq.received`, "PATCH", { status: "ignored", outcome: NOT_OURS }, "return=minimal").catch(() => null);
    return { result: first, later: null };
  }
  // Whop will not send this one again, so it is ours to finish.
  const finish = async () => {
    let r = await work.catch(e => [500, { error: e && e.message }]);
    for (const ms of waits) { if (r && r[0] === 200) return r; await pause(ms); r = await process1().catch(e => [500, { error: e && e.message }]); }
    if (!r || r[0] !== 200) await alertCheckout({ kind: "webhook_failed", ref: webhookId, detail: "Whop was already answered. Athlevo keeps trying by itself.", env, db, sendEmail });
    return r;
  };
  return { result: [200, { ok: true, coaching: true, received: true }], later: finish() };
}

/** Stored messages that are not processed yet, oldest first. Safe to run at any time and more than once. */
export async function retryStored({ db, env = process.env, sendEmail = null, nowMs = Date.now(), limit = 5 }) {
  const out = { waiting: 0, done: 0 };
  const since = new Date(nowMs - KEEP_TRYING_MS).toISOString(), before = new Date(nowMs - STUCK_AFTER_MS).toISOString();
  const r = await db.read(`whop_webhook_events?status=in.(received,failed)&received_at=gte.${enc(since)}&received_at=lte.${enc(before)}&attempts=lt.${MAX_ATTEMPTS}&select=webhook_id,payload&order=received_at.asc&limit=${limit}`);
  if (!r.ok) throw new Error("stored messages could not be read");
  for (const m of r.rows) {
    out.waiting++;
    if (!m.payload || !m.payload.type) continue;
    const got = await handleCoachingWebhook({ event: m.payload, webhookId: m.webhook_id, env, db, sendEmail }).catch(() => null);
    if (got && got[0] === 200) out.done++;
  }
  return out;
}

/** Stored messages first, then the company's cash for what they brought. Never throws. */
export async function tendPayments({ db, env = process.env, sendEmail = null, nowMs = Date.now() }) {
  const retried = await retryStored({ db, env, sendEmail, nowMs }).catch(e => { console.error("[whop-inbox] stored messages were not retried:", e && e.message); return { waiting: 0, done: 0 }; });
  if (retried.done) await recordWhopPaymentsNow(db, { env, wait: 20000 });
  return retried;
}
