/*
 * Athlevo — keeping the coaching checkout (/join, /trial) working, and saying so at once when it is not.
 *
 *   alertCheckout()        one email to the owner when a customer meets a payment problem, plus a red action in
 *                          Coach Studio when we know who they are. Never throws and never holds a request for long.
 *   paidDirectly()         has this person already paid Athlevo by GCash or bank transfer? Reads the company's own
 *                          payment records, for payments that no coaching period stands for yet.
 *   cardChargeState()      did a card charge go through, or is one still running? Asked before GCash is offered.
 *   closeOpenCheckouts()   withdraws the unpaid Whop payment pages of someone who has paid another way.
 *   checkCheckout()        the daily self-test: plans, prices, permission to open checkouts, database, alerts.
 *   watchPayments()        follows every card payment of the last hours through to coaching and the company records.
 *
 * Environment: CHECKOUT_ALERT_EMAIL (up to five addresses, commas between), else SIGNUP_ALERT_EMAIL. Sent with
 * RESEND_API_KEY, like every other Athlevo email. Card details never reach Athlevo, so no alert can contain them.
 * Needs no database change.
 */
import nodeCrypto from "node:crypto";
import { alertRecipients } from "./signupNotifications.js";
import { offersForInvite, offerFor, billingTerms, moneyCents, checkoutRefOf } from "./whopCoachingBilling.js";

const enc = v => encodeURIComponent(String(v));
const HOUR = 3600000, DAY = 86400000;
const line = (v, n = 200) => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const escapeHtml = v => String(v).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const manilaToday = ms => new Date(ms + 8 * HOUR).toISOString().slice(0, 10);
const PERIOD = { weekly: "Weekly", monthly: "Monthly", quarterly: "Every 3 months" };

/** What each problem is called and what to do about it. `per` is how often the same problem may be emailed. */
export const ALERTS = Object.freeze({
  start_failed:     { title: "Checkout failed", what: "The payment page could not open. Nothing was charged. The page asked them to try again or message you.", todo: "Check in Whop that nothing was charged or is pending, then message them now. You can offer GCash if they want it.", action: true },
  offer_failed:     { title: "Checkout page could not load", what: "The checkout page could not show the prices or check the account. The page asked them to try again or message you.", todo: "Open athlevo.org/join yourself. If it fails for you too, the checkout is down.", action: true },
  form_failed:      { title: "Payment form did not load", what: "Whop's payment form did not appear on the customer's screen. The page asked them to try again or message you.", todo: "Check in Whop that nothing was charged or is pending, then message them now. You can offer GCash if they want it.", action: true },
  payment_failed:   { title: "Card payment failed", what: "The card payment did not go through. Nothing was charged.", todo: "Message them: they can try another card. Before offering GCash, check in Whop that no other charge went through or is pending." },
  help_requested:   { title: "Needs help paying", what: "The customer asked for help on the checkout page. Whop showed no card charge, finished or pending, at that moment.", todo: "Message them now. If they cannot pay by card, send the GCash details, then record the enrollment in Coach Studio: that also closes their card checkout.", action: true },
  gcash_requested:  { title: "Wants to pay by GCash", what: "The customer chose GCash on the checkout page. Whop showed no card charge, finished or pending, at that moment.", todo: "Send the GCash details. After the money arrives, record the enrollment in Coach Studio: that also closes their card checkout.", action: true },
  gcash_claimed:    { title: "Says they already paid Athlevo", what: "The customer says they already paid Athlevo directly. The page told them not to pay again.", todo: "Check GCash, then record the enrollment and the payment in Coach Studio.", action: true },
  not_activated:    { title: "Paid, but coaching has not started", what: "The customer came back from the payment page and Athlevo had still not received the payment from Whop.", todo: "Check the payment in Whop and the webhook deliveries. If they were charged, activate them by hand today.", action: true },
  charge_unclear:   { title: "Wants another way to pay, but a card charge may exist", what: "The card payment did not finish cleanly and Athlevo could not confirm that nothing was charged. The page told them not to pay again yet.", todo: "Find their payment in Whop. If nothing was charged and nothing is pending, send the GCash details. If it was charged, activate them.", action: true },
  payment_unmatched:{ title: "Whop charged someone Athlevo could not activate", what: "Whop reported a successful payment, but it was not applied to the athlete's coaching.", todo: "They may have paid twice (for example by GCash as well). Check both, then refund one or activate them." },
  payment_no_account:{ title: "Someone paid, but has no Athlevo account yet", what: "A coaching payment arrived through a Whop link, and no confirmed Athlevo account has the payer's email. Nothing was activated.", todo: "Ask them to register in Athlevo with the same email and not to pay again. Coaching then starts by itself." },
  duplicate_payment:{ title: "Possible double payment", what: "This athlete already has paid coaching recorded by hand and has now also paid by card.", todo: "Check with them. If it was a mistake, refund the card payment and cancel the subscription in Whop." },
  paid_started_trial:{ title: "A paid checkout started a free trial", what: "Someone bought coaching on the paid page, but Whop started a free trial, so nothing was charged today.", todo: "Check the plan in Whop: a paid plan must have no trial days. Then agree with them how to start.", action: true },
  deleted_stopped:  { title: "A client with a card subscription deleted their account", what: "They deleted their Athlevo account. Whop confirmed that their card will not be charged again.", todo: "Nothing to stop in Whop. Message them if you want to know why they left." },
  deleted_billed:   { title: "Deleted account may still be charged", what: "Someone deleted their Athlevo account, and Athlevo could not confirm that their card subscription stopped.", todo: "Open Whop, find the subscription below, and cancel it before its next charge." },
  webhook_failed:   { title: "A Whop payment message could not be processed", what: "Athlevo received a message from Whop but could not save it yet. It is tried again automatically.", todo: "If this repeats, new payments are not activating coaching." },
  webhook_rejected: { title: "Whop messages are being rejected", what: "A payment message arrived with a signature that does not match the webhook secret.", todo: "If you did not expect this, compare the webhook secret in Whop and in Vercel. New payments may not activate coaching.", per: DAY },
  payment_ok:       { title: "Card payment received and coaching started", what: "A customer paid by card on Athlevo. The charge went through, their coaching started once, they have a coach, the payment is recorded once, and the next automatic charge has the right date unless they cancelled.", todo: "Nothing. Welcome them.", per: Infinity },
  payment_incomplete:{ title: "Card payment received, but something is missing", what: "Whop shows a successful card payment, but Athlevo's records for it are not complete.", todo: "Do not ask them to pay again. Open them in Coach Studio and fix what is missing under Details.", per: 6 * HOUR },
  trial_paid_by_hand:{ title: "Free trial will charge someone who already paid", what: "This athlete has paid coaching recorded by hand and also started a free trial with a card. Nothing was charged yet. The card will be charged when the trial ends.", todo: "Check with them. If they paid by GCash, cancel the trial subscription in Whop before that date.", per: DAY },
  withdrawn_link_used:{ title: "A client saved a card on a link that was already withdrawn", what: "Their card link was withdrawn, but they finished it at almost the same moment. Nothing was charged yet. Whop will charge the card on the date of the old link.", todo: "If they already paid by GCash for that period, cancel this subscription in Whop before that date, or they pay twice." },
  signup_email_again:{ title: "A customer did not get the confirmation email", what: "Someone signing up on the checkout page asked for the confirmation email again.", todo: "Look in Supabase, Authentication, Users for the newest account that is not confirmed. If they are still not confirmed after a few minutes, message them." },
  signup_email_failed:{ title: "Confirmation emails are not being sent", what: "Someone signing up on the checkout page could not be sent the confirmation email. New customers may not be able to register.", todo: "Check the email limits in Supabase and the email service now." },
  coach_missing:    { title: "An athlete in coaching does not have exactly one coach", what: "The daily check found an athlete whose coaching is running, but who has no coach, more than one, or could not be placed with the coach who takes new athletes.", todo: "Open them in Coach Studio and choose their coach. Their payment and their coaching dates are not affected.", per: DAY },
  health:           { title: "The checkout self-test found a problem", what: "The daily test of the coaching checkout failed.", todo: "Customers may not be able to pay by card until this is fixed.", per: DAY }
});

/**
 * @param who { id, email, name } or null when the customer is not signed in.
 * @param at when it happened. A repeat must be the same email word for word, or the email service refuses it.
 * @param detail short technical text (a Whop status, a reason), never payment details.
 * @returns "sent" | "failed" | "not_configured" | "no_recipient" | "unknown_alert"
 */
export async function alertCheckout({ kind, who = null, period = null, detail = "", ref = "", env = process.env, db = null, sendEmail = null, nowMs = Date.now(), at = nowMs }) {
  const a = ALERTS[kind];
  if (!a) return "unknown_alert";
  try {
    const name = line(who && who.name, 80), email = line(who && who.email, 254), id = who && who.id ? String(who.id) : "";
    const option = PERIOD[period] || "", extra = line(detail, 300);
    // One problem, one email: the same person and problem at most once an hour, unknown visitors once an hour in all.
    const bucket = Math.floor(nowMs / (a.per || HOUR));
    console[kind === "payment_ok" ? "log" : "error"]("[checkout-alert]", kind, id || "signed-out", extra);
    const jobs = [];
    if (a.action && id && db && db.configured && db.rpc) {
      jobs.push(db.rpc("athlevo_whop_action", {
        p_athlete: id, p_key: `checkout_${kind}:${id}:${manilaToday(nowMs)}`, p_rule: `checkout_${kind}`.slice(0, 60), p_priority: "high", p_level: "red",
        p_reason: `${a.title}${option ? ` (${option})` : ""}. ${a.what}`, p_recommended: a.todo, p_evidence: { detail: extra, period: period || null }, p_now: new Date(nowMs).toISOString()
      }).catch(() => null));
    }
    const to = alertRecipients({ SIGNUP_ALERT_EMAIL: env.CHECKOUT_ALERT_EMAIL || env.SIGNUP_ALERT_EMAIL });
    let outcome = !to.length ? "no_recipient" : !sendEmail ? "not_configured" : null;
    if (!outcome) {
      const when = new Intl.DateTimeFormat("en-PH", { timeZone: "Asia/Manila", dateStyle: "medium", timeStyle: "short" }).format(new Date(at));
      const rows = [["Customer", name], ["Email", email], ["Option", option], ["When", `${when} (Manila)`], ["Details", extra]].filter(r => r[1]);
      if (!id && a.action) rows.unshift(["Customer", "Not signed in, so we don't know who"]);
      const link = id ? `${String(env.APP_URL || "https://athlevo.org").replace(/\/+$/, "")}/coach-studio.html#/athlete/${enc(id)}` : null;
      const text = [a.what, "", ...rows.map(r => `${r[0]}: ${r[1]}`), "", `What to do: ${a.todo}`, link ? `Open in Coach Studio: ${link}` : ""].join("\n").trim();
      const html = `<p>${escapeHtml(a.what)}</p><p>${rows.map(r => `<b>${escapeHtml(r[0])}:</b> ${escapeHtml(r[1])}`).join("<br>")}</p><p><b>What to do:</b> ${escapeHtml(a.todo)}</p>${link ? `<p><a href="${escapeHtml(link)}">Open in Coach Studio</a></p>` : ""}`;
      jobs.push(sendEmail({ to, subject: `${a.title}${name || email ? `: ${name || email}` : ""}`.slice(0, 150), text, html },
        { env, idempotencyKey: `checkout-${kind}-${id || line(ref, 60) || "all"}-${bucket}` }).then(r => { outcome = r; }));
    }
    await Promise.all(jobs);
    return outcome || "failed";
  } catch (e) {
    console.error("[checkout-alert] not sent:", kind, e && e.message);
    return "failed";
  }
}

/**
 * Paid by hand, with no coaching period recorded on the account yet (once it is, the database itself refuses the
 * checkout). Matched on the account or its own sign-in email, never on a name. Counts:
 *   a paid period in the company's records that has not ended, or
 *   money received directly in the last 14 days and not returned.
 * A read that fails never blocks a sale: the database rules still apply.
 */
export async function paidDirectly(db, user, nowMs = Date.now()) {
  try {
    if (!user || !user.id) return false;
    const today = manilaToday(nowMs), since = manilaToday(nowMs - 14 * DAY);
    const email = String(user.email || "").trim().toLowerCase();
    const mine = /^[^\s"\\(),]+@[^\s"\\(),]+$/.test(email) ? `or=${enc(`(athlete_id.eq.${user.id},client_email.eq."${email}")`)}` : `athlete_id=eq.${enc(user.id)}`;
    const [periods, money] = await Promise.all([
      db.read(`biz_periods?${mine}&origin=eq.import&is_trial=is.false&status=neq.ended&voided_at=is.null&period_end=gte.${today}&select=id&limit=1`),
      db.read(`biz_ledger?${mine}&category=eq.coaching&source=neq.whop&voided_at=is.null&occurred_on=gte.${since}&select=amount_cents,method`)
    ]);
    if (periods.rows.length) return true;
    return money.rows.filter(r => !/whop/i.test(r.method || "")).reduce((n, r) => n + (Number(r.amount_cents) || 0), 0) > 0;
  } catch (e) {
    console.error("[checkout] direct payments could not be read:", e && e.message);
    return false;
  }
}

const LIVE = ["trialing", "active", "past_due", "canceling"];
const NO_MONEY = new Set(["failed", "blocked", "canceled", "cancelled", "price_too_low", "uncollectible", "void", "refunded", "auto_refunded"]);
const UNSENT = new Set(["drafted", "incomplete"]), UNSENT_MS = 30 * 60000;   // a bank check still open: Whop itself gives up after about 15 minutes
const PAID = new Set(["paid", "succeeded", "partially_refunded"]);
/** One Whop payment: "clear" (no money moved or it went back), "paid" or "pending". Anything unfamiliar is pending. */
export function chargeOf(p, nowMs) {
  const status = String(p.status || "").toLowerCase(), sub = String(p.substatus || "").toLowerCase();
  if (NO_MONEY.has(sub) || NO_MONEY.has(status)) return "clear";
  if (PAID.has(sub) || PAID.has(status)) return moneyCents(p.total ?? p.amount_charged ?? p.final_amount) === 0 ? "clear" : "paid";
  if (UNSENT.has(sub || status)) {
    const at = typeof p.created_at === "number" ? p.created_at * (p.created_at < 1e12 ? 1000 : 1) : Date.parse(p.created_at);
    return nowMs - at > UNSENT_MS ? "clear" : "pending";
  }
  return "pending";
}

/**
 * Before anyone is asked to pay another way: is there a card charge, finished or still running, for this athlete?
 * Whop is asked directly, because a message about a charge can be late. "clear" is only ever said after Whop
 * answered in full; a missing answer is "unknown".
 * @returns "clear" | "pending" | "paid" | "subscribed" | "unknown"
 */
export async function cardChargeState({ cfg, whop, db, user, nowMs = Date.now() }) {
  try {
    const r = await db.read(`coaching_subscriptions?athlete_id=eq.${enc(user.id)}&select=status,checkout_ref,whop_checkout_config_id,whop_membership_id,created_at&order=created_at.asc&limit=50`);
    if (!r.ok) return "unknown";
    if (r.rows.some(s => LIVE.includes(s.status))) return "subscribed";
    if (!r.rows.length) return "clear";                                    // never opened a payment page
    if (!cfg.apiKey) return "unknown";
    const refs = new Set(r.rows.map(s => s.checkout_ref).filter(Boolean)), pages = new Set(r.rows.map(s => s.whop_checkout_config_id).filter(Boolean));
    const ended = new Set(r.rows.map(s => s.whop_membership_id).filter(Boolean));   // none is live: coaching they had before
    const email = String(user.email || "").trim().toLowerCase();
    // A payment page is not used weeks after it was opened, and an old finished purchase is not this one.
    const since = new Date(Math.max(Date.parse(r.rows[0].created_at) - HOUR, nowMs - 14 * DAY)).toISOString();
    let after = null, found = "clear";
    for (let page = 0; ; page++) {
      if (page === 5) return "unknown";
      const d = await whop.listPayments(Object.assign({ first: "100", created_after: since }, cfg.accountId ? { account_id: cfg.accountId } : {}, after ? { after } : {}));
      if (!d || !Array.isArray(d.data)) return "unknown";
      for (const p of d.data) {
        const ref = checkoutRefOf(p), config = p.checkout_configuration_id, mail = String(p.customer_email || (p.user && p.user.email) || "").trim().toLowerCase();
        const mine = (ref && refs.has(ref)) || (config && pages.has(config)) || (email && mail === email);
        const state = chargeOf(p, nowMs);
        if (state === "paid" && ended.has(p.membership_id || (p.membership && p.membership.id))) continue;
        if (mine && state === "paid") return "paid";
        if (mine && state === "pending") found = "pending";
        else if (!mine && !ref && !config && !mail && state !== "clear" && found !== "unknown") {
          // Nothing on the charge says whose it is (a personal payment link, and every renewal after it). Its membership may.
          const member = p.membership_id || (p.membership && p.membership.id);
          const owner = member ? await db.read(`coaching_subscriptions?whop_membership_id=eq.${enc(member)}&select=athlete_id&limit=1`) : null;
          if (!owner || !owner.ok || !owner.rows[0]) { if (found === "clear") found = "unknown"; }
          else if (String(owner.rows[0].athlete_id) === String(user.id)) return state === "paid" ? "paid" : "pending";
        }
      }
      if (!d.page_info || !d.page_info.has_next_page) return found;
      after = d.page_info.end_cursor;
      if (!after) return "unknown";
    }
  } catch (e) {
    console.error("[checkout] card charges could not be checked:", (e && e.status) || (e && e.message));
    return "unknown";
  }
}

/**
 * Closes an athlete's payment pages that were opened but never paid. A renewal link is an agreement and stays,
 * unless the caller names that kind (a next period was paid by hand, so the link's first charge would come too early).
 * Whop's permission covers every checkout page of the account, so each page is read first: only one that carries this
 * athlete's own checkout reference is deleted, never a shared page. Plans and subscriptions are not touched.
 */
export async function closeOpenCheckouts({ read, write, whop, athleteId, kinds = "direct,trial" }) {
  const out = { closed: 0, failed: 0 };
  try {
    const open = await read(`coaching_subscriptions?athlete_id=eq.${enc(athleteId)}&status=eq.pending_checkout&kind=in.(${kinds})&whop_checkout_config_id=not.is.null&whop_membership_id=is.null&select=id,checkout_ref,whop_checkout_config_id`);
    for (const s of open.rows) {
      try {
        const page = await whop.getCheckoutConfiguration(s.whop_checkout_config_id), ref = checkoutRefOf(page);
        if (!ref || ref !== String(s.checkout_ref).toLowerCase()) { out.failed++; console.error("[checkout] a payment page was not closed: it is not this athlete's own"); continue; }
        await whop.deleteCheckoutConfiguration(s.whop_checkout_config_id);
      }
      catch (e) { if (!e || e.status !== 404) { out.failed++; console.error("[checkout] an open payment page could not be closed:", e && e.status); continue; } }
      await write(`coaching_subscriptions?id=eq.${enc(s.id)}&status=eq.pending_checkout&whop_checkout_config_id=eq.${enc(s.whop_checkout_config_id)}`, "PATCH", { whop_checkout_config_id: null }, "return=minimal");
      out.closed++;
    }
  } catch (e) { out.failed++; console.error("[checkout] open payment pages could not be read:", e && e.message); }
  return out;
}

/**
 * What is wrong with the plan paid coaching is about to open, or null. Whop is asked every time, because the plan can
 * be edited there: one with free days would give a trial to someone who chose to pay. No answer also counts as wrong.
 */
export async function paidPlanProblem({ cfg, whop, period }) {
  const id = cfg.directPlanIds[period], offer = offerFor("coaching", period);
  if (!id || !offer) return "no plan";
  if (Object.values(cfg.planIds).includes(id)) return "it is a free trial plan";
  let plan = null;
  for (let i = 0; i < 2 && !plan; i++) { try { plan = await whop.getPlan(id); } catch (e) { if (e && e.status && e.status < 500) break; } }
  if (!plan) return "Whop did not show the plan";
  if (Number(plan.trial_period_days) > 0) return `it starts with ${Number(plan.trial_period_days)} free days`;
  if (moneyCents(plan.renewal_price) !== offer.priceCents) return `it charges ${moneyCents(plan.renewal_price) / 100}, the page says ${offer.display}`;
  return null;
}

/** Does this person have paid coaching recorded by hand, or money they paid directly? A read that fails is an error. */
export async function paidByHand(db, user, nowMs = Date.now()) {
  const r = await db.read(`coaching_enrollments?athlete_id=eq.${enc(user.id)}&source=neq.whop&is_trial=is.false&status=neq.ended&period_end=gte.${manilaToday(nowMs)}&select=id&limit=1`);
  if (!r.ok) throw new Error("records could not be read");
  return r.rows.length > 0 || paidDirectly(db, user, nowMs);
}

const WATCH_MS = 20 * HOUR, SETTLE_MS = 10 * 60000;   // under a day: the email service remembers a sent message for 24 hours
const timeOf = v => typeof v === "number" ? v * (v < 1e12 ? 1000 : 1) : Date.parse(v);
/**
 * Follows each recent card payment to the end: the charge, coaching started once with a coach, one payment in the
 * company's records. The owner gets one email when all of it is right, and one when something is missing after ten
 * minutes. Whop is asked directly, so a payment whose message never arrived is found too. The only thing it changes:
 * the unpaid card page of someone who has paid by hand is closed.
 *
 * @param only a payment id: look at that one, right after its message (what is missing may still be on its way).
 * @returns { ok, activity } where activity is a code that changes when anything about payments or checkouts does.
 *          Neither says who, how many or how much, so the answer may be public.
 */
export async function watchPayments({ cfg, whop, db, env = process.env, sendEmail = null, nowMs = Date.now(), only = null }) {
  const seen = [];
  let ok = true;
  const rowsOf = async path => { const r = await db.read(path); if (!r.ok) throw new Error("records could not be read"); return r.rows; };
  try {
    const paid = [], trials = new Map();
    let after = null;
    for (let page = 0; ; page++) {
      if (page === 5) throw new Error("too many payments to read");
      const d = await whop.listPayments(Object.assign({ first: "100", created_after: new Date(nowMs - WATCH_MS - 14 * DAY).toISOString() }, cfg.accountId ? { account_id: cfg.accountId } : {}, after ? { after } : {}));
      if (!d || !Array.isArray(d.data)) throw new Error("Whop's payments could not be read");
      for (const p of d.data) {
        const state = chargeOf(p, nowMs), at = timeOf(p.paid_at || p.created_at);
        seen.push(`${p.id}:${p.status}:${p.substatus}`);
        // A free trial that began is a successful payment of nothing.
        if (state === "clear" && [p.status, p.substatus].some(s => PAID.has(String(s || "").toLowerCase())) && !NO_MONEY.has(String(p.substatus || "").toLowerCase()))
          for (const key of [checkoutRefOf(p), checkoutRefOf(p.membership), p.checkout_configuration_id]) if (key) trials.set(key, at);
        if (state === "paid" && p.id && (only ? p.id === only : nowMs - at < WATCH_MS)) paid.push({ id: String(p.id), at, ref: checkoutRefOf(p) || checkoutRefOf(p.membership), membership: p.membership_id || (p.membership && p.membership.id) || null });
      }
      if (!d.page_info || !d.page_info.has_next_page) break;
      after = d.page_info.end_cursor;
      if (!after) throw new Error("Whop's payments could not be read");
    }
    for (const p of paid) {
      const by = [p.membership && `whop_membership_id.eq."${p.membership}"`, p.ref && `checkout_ref.eq.${p.ref}`].filter(Boolean);
      const sub = by.length ? (await rowsOf(`coaching_subscriptions?or=${enc(`(${by.join(",")})`)}&select=athlete_id,kind,status,billing_period,whop_membership_id,current_period_end,cancel_at_period_end,first_paid_at&order=whop_membership_id.desc.nullslast&limit=1`))[0] : null;
      if (!sub && !p.ref) continue;                                        // not coaching: an old Athlevo Pro purchase
      const missing = [], today = manilaToday(nowMs);
      if (!sub) missing.push("no Athlevo account is linked to it");
      else {
        const who = enc(sub.athlete_id);
        const [running, coaches, money] = await Promise.all([
          rowsOf(`coaching_enrollments?athlete_id=eq.${who}&source=eq.whop&is_trial=is.false&status=neq.ended&period_end=gte.${today}&select=period_start,source_ref&limit=5`),
          rowsOf(`coach_athlete_assignments?athlete_id=eq.${who}&status=eq.active&select=id&limit=5`),
          rowsOf(`biz_ledger?dedupe_key=eq.${enc(`payment:whop:${p.id}`)}&voided_at=is.null&select=id&limit=5`)
        ]);
        // A card trial keeps its own row ("<membership>:trial"). Paid on the day it began, it starts with the paid period.
        const periods = running.filter(e => !/:trial$/.test(e.source_ref || ""));
        if (!["active", "canceling"].includes(sub.status)) missing.push(`the subscription is "${sub.status}"`);
        // On a renewal day the old period and the new one both count today. The same start twice is a duplicate.
        if (!periods.length) missing.push("coaching has not started");
        else if (new Set(periods.map(e => e.period_start)).size < periods.length) missing.push("the coaching period is there twice");
        // The next automatic charge: one billing period after this one. A cancelled subscription has none, and a renewal link its own date.
        // Only a first payment must be exactly one period before it: a later one may have been collected some days late.
        if (sub.status === "active" && !sub.cancel_at_period_end) {
          const next = Date.parse(sub.current_period_end || ""), due = p.at + billingTerms(env, sub.billing_period).periodDays * DAY;
          const first = !sub.first_paid_at || Math.abs(Date.parse(sub.first_paid_at) - p.at) < DAY;
          if (!(next > p.at) || (first && sub.kind !== "renewal" && Math.abs(next - due) > 2 * DAY)) missing.push("the next automatic charge has no date or a wrong one");
        }
        if (!coaches.length) missing.push("no coach is assigned");
        if (money.length !== 1) missing.push("the payment is not in the Business records");
      }
      if (missing.length && (only || nowMs - p.at < SETTLE_MS)) continue;  // give Whop's messages time to arrive
      let who = null;
      if (sub) {
        const [u, prof] = await Promise.all([db.adminUser(sub.athlete_id).catch(() => null), rowsOf(`profiles?id=eq.${enc(sub.athlete_id)}&select=full_name&limit=1`).catch(() => [])]);
        who = { id: sub.athlete_id, email: u && u.email, name: prof[0] && prof[0].full_name };
      }
      if (missing.length) ok = false;
      // Paid by hand as well: "Possible double payment" was sent when the charge arrived. This must not say all is well.
      // A renewal link is different: a client billed by hand is meant to pay it.
      else if (sub.kind !== "renewal" && await paidByHand(db, who, nowMs)) { ok = false; continue; }
      await alertCheckout({ kind: missing.length ? "payment_incomplete" : "payment_ok", who, period: sub && sub.billing_period, ref: p.id, detail: [missing.join(", "), `Whop payment ${p.id}`].filter(Boolean).join(" · "), env, db, sendEmail, nowMs, at: p.at });
    }
    if (only) return { ok, activity: null };
    // A free trial charges the card when it ends. Someone who has meanwhile paid by hand would pay twice.
    for (const s of await rowsOf("coaching_subscriptions?status=eq.trialing&kind=eq.trial&cancel_at_period_end=is.false&select=athlete_id,billing_period,trial_started_at,trial_ends_at&limit=200")) {
      const u = await db.adminUser(s.athlete_id).catch(() => null), who = { id: s.athlete_id, email: u && u.email };
      if (!(await paidByHand(db, who, nowMs))) continue;
      ok = false;
      who.name = ((await rowsOf(`profiles?id=eq.${enc(s.athlete_id)}&select=full_name&limit=1`).catch(() => []))[0] || {}).full_name;
      await alertCheckout({ kind: "trial_paid_by_hand", who, period: s.billing_period, detail: s.trial_ends_at ? `First card charge on ${manilaToday(timeOf(s.trial_ends_at))}` : "", env, db, sendEmail, nowMs, at: timeOf(s.trial_started_at) || nowMs });
    }
    // A trial that Whop started and Athlevo never heard of is not an unpaid page: it will charge.
    // Someone who has paid by hand no longer needs the card page they once opened. Closed only when Whop shows no charge.
    const open = await rowsOf(`coaching_subscriptions?status=eq.pending_checkout&kind=in.(direct,trial)&whop_membership_id=is.null&created_at=gte.${new Date(nowMs - 60 * DAY).toISOString()}&select=athlete_id,checkout_ref,whop_checkout_config_id,billing_period&limit=100`);
    for (const id of new Set(open.map(s => s.athlete_id))) {
      const u = await db.adminUser(id).catch(() => null), user = { id, email: u && u.email };
      const byHand = await paidByHand(db, user, nowMs), began = open.find(s => s.athlete_id === id && (trials.has(s.checkout_ref) || trials.has(s.whop_checkout_config_id)));
      if (began) {
        const at = trials.get(began.checkout_ref) || trials.get(began.whop_checkout_config_id);
        if (nowMs - at < SETTLE_MS) continue;
        ok = false;
        if (!byHand) continue;
        user.name = ((await rowsOf(`profiles?id=eq.${enc(id)}&select=full_name&limit=1`).catch(() => []))[0] || {}).full_name;
        await alertCheckout({ kind: "trial_paid_by_hand", who: user, period: began.billing_period, detail: "Whop started the trial, but Athlevo has not received its message", env, db, sendEmail, nowMs, at });
      } else if (byHand && open.some(s => s.athlete_id === id && s.whop_checkout_config_id) && await cardChargeState({ cfg, whop, db, user, nowMs }) === "clear") await closeOpenCheckouts({ read: db.read, write: db.write, whop, athleteId: id });
    }
    const [subs, messages] = await Promise.all([
      rowsOf("coaching_subscriptions?select=id,status,updated_at&order=updated_at.desc&limit=5"),
      rowsOf("whop_webhook_events?select=webhook_id,status&order=received_at.desc&limit=5")
    ]);
    const old = await rowsOf(`whop_webhook_events?status=in.(received,failed)&received_at=gte.${new Date(nowMs - 7 * DAY).toISOString()}&received_at=lte.${new Date(nowMs - SETTLE_MS).toISOString()}&select=webhook_id&limit=1`);
    if (old.length || messages.some(m => m.status === "failed")) ok = false;
    const activity = nodeCrypto.createHmac("sha256", String(env.CRON_SECRET || env.SUPABASE_SERVICE_ROLE_KEY || "")).update(JSON.stringify([seen.sort(), subs, messages])).digest("hex").slice(0, 12);
    return { ok, activity };
  } catch (e) {
    console.error("[checkout] payments could not be watched:", (e && e.status) || (e && e.message));
    return { ok: false, activity: null };
  }
}

/** Whop no longer sells this plan to anybody: archived, or its stock set to 0 ("Out of stock"). People already on it keep their subscription. */
export const planIsClosed = p => Boolean(p && (p.visibility === "archived" || (p.unlimited_stock === false && Number(p.stock) <= 0)));

/**
 * The self-test. Opens one unused payment page per plan, which is exactly what failed on 2026-12-27, and closes it
 * again. Nobody sees those pages, no card is involved and nothing can be charged.
 */
export async function checkCheckout({ cfg, whop, db, env = process.env, nowMs = Date.now() }) {
  const checks = [];
  const add = (name, ok, detail = "") => checks.push({ name, ok: Boolean(ok), detail: line(detail, 200) });
  add("settings", cfg.configured && cfg.directReady, cfg.problems.concat(cfg.directReady ? [] : ["the /join plans are not ready"]).join("; "));
  add("checkout is open to everyone", cfg.checkoutEnabled, cfg.checkoutEnabled ? "" : "switched off or limited to testers");
  add("alerts have a recipient", alertRecipients({ SIGNUP_ALERT_EMAIL: env.CHECKOUT_ALERT_EMAIL || env.SIGNUP_ALERT_EMAIL }).length && env.RESEND_API_KEY, "CHECKOUT_ALERT_EMAIL or RESEND_API_KEY is missing");
  try {
    const st = await db.rpc("athlevo_direct_purchase_state", { p_athlete: "00000000-0000-4000-8000-000000000000" });
    add("database", typeof st === "string", "");
  } catch (e) { add("database", false, e && e.message); }
  try {
    const since = new Date(nowMs - DAY).toISOString();
    const bad = await db.read(`whop_webhook_events?status=in.(received,failed)&received_at=gte.${enc(since)}&select=event_type&limit=20`);
    add("payment messages of the last day", bad.ok && !bad.rows.length, bad.ok ? `${bad.rows.length} not processed` : "could not be read");
  } catch (e) { add("payment messages of the last day", false, e && e.message); }
  let leftOpen = false;   // the key may not close pages: then open one a day, not three
  if (cfg.apiKey) for (const offer of offersForInvite("coaching")) {
    const days = { weekly: 7, monthly: 30, quarterly: 90 }[offer.period];
    // What Whop would charge must be what the pages say.
    const checkPlan = async (name, id) => {
      if (!id) { add(name, false, "no plan id"); return false; }
      try {
        const p = await whop.getPlan(id), wrong = [];
        if (moneyCents(p.renewal_price) !== offer.priceCents) wrong.push(`price ${JSON.stringify(p.renewal_price)}, the pages say ${offer.display}`);
        if (moneyCents(p.initial_price)) wrong.push(`first-payment extra ${JSON.stringify(p.initial_price)}`);
        if (String(p.currency || "").toLowerCase() !== "php") wrong.push(`currency ${p.currency}`);
        if (cfg.isProduction && Number(p.billing_period) !== days) wrong.push(`billed every ${p.billing_period} days`);
        if (Number(p.trial_period_days) > 0) wrong.push("has a free trial");
        if (p.visibility === "archived") wrong.push("archived");
        add(name, !wrong.length, wrong.join(", "));
      } catch (e) { add(name, false, `Whop answered ${(e && e.status) || "nothing"}`); }
      return true;
    };
    const id = cfg.directPlanIds[offer.period];
    // Free trials ended on 2027-01-02: nobody may still be able to buy the trial plan through an old Whop link.
    const trialId = cfg.planIds[`coaching:${offer.period}`];
    if (trialId) {
      try { const p = await whop.getPlan(trialId); add(`${offer.period} free trial plan is closed`, planIsClosed(p), planIsClosed(p) ? "" : "Whop still sells it"); }
      catch (e) { add(`${offer.period} free trial plan is closed`, e && e.status === 404, `Whop answered ${(e && e.status) || "nothing"}`); }
    }
    if (!await checkPlan(`${offer.period} plan`, id) || leftOpen) continue;
    try {
      const c = await whop.createCheckoutConfiguration(Object.assign({ variant_id: id, mode: "payment", redirect_url: `${cfg.appUrl}/join`, metadata: { athlevo_kind: "self_test", athlevo_env: cfg.deployment } }, cfg.accountId ? { account_id: cfg.accountId } : {}));
      add(`${offer.period} payment page opens`, c && c.id);
      if (c && c.id) await whop.deleteCheckoutConfiguration(c.id).catch(() => { leftOpen = true; });
    } catch (e) { add(`${offer.period} payment page opens`, false, `Whop answered ${(e && e.status) || "nothing"}`); }
  }
  return { ok: checks.every(c => c.ok), checks };
}
