/*
 * Athlevo — keeping the coaching checkout (/join, /trial) working, and saying so at once when it is not.
 *
 *   alertCheckout()        one email to the owner when a customer meets a payment problem, plus a red action in
 *                          Coach Studio when we know who they are. Never throws and never holds a request for long.
 *   paidDirectly()         has this person already paid Athlevo by GCash or bank transfer? Reads the company's own
 *                          payment records, for payments that no coaching period stands for yet.
 *   closeOpenCheckouts()   withdraws the unpaid Whop payment pages of someone who has paid another way.
 *   checkCheckout()        the daily self-test: plans, prices, permission to open checkouts, database, alerts.
 *
 * Environment: CHECKOUT_ALERT_EMAIL (up to five addresses, commas between), else SIGNUP_ALERT_EMAIL. Sent with
 * RESEND_API_KEY, like every other Athlevo email. Card details never reach Athlevo, so no alert can contain them.
 * Needs no database change.
 */
import { alertRecipients } from "./signupNotifications.js";
import { offersForInvite, moneyCents } from "./whopCoachingBilling.js";

const enc = v => encodeURIComponent(String(v));
const HOUR = 3600000, DAY = 86400000;
const line = (v, n = 200) => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const escapeHtml = v => String(v).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const manilaToday = ms => new Date(ms + 8 * HOUR).toISOString().slice(0, 10);
const PERIOD = { weekly: "Weekly", monthly: "Monthly", quarterly: "Every 3 months" };

/** What each problem is called and what to do about it. `per` is how often the same problem may be emailed. */
export const ALERTS = Object.freeze({
  start_failed:     { title: "Checkout failed", what: "The payment page could not open. Nothing was charged. The page offered GCash instead.", todo: "Message them now with the GCash details.", action: true },
  offer_failed:     { title: "Checkout page could not load", what: "The checkout page could not show the prices or check the account. The page offered GCash instead.", todo: "Open athlevo.org/join yourself. If it fails for you too, the checkout is down.", action: true },
  form_failed:      { title: "Payment form did not load", what: "Whop's payment form did not appear on the customer's screen. The page offered GCash instead.", todo: "Message them now with the GCash details.", action: true },
  payment_failed:   { title: "Card payment failed", what: "The card payment did not go through. Nothing was charged.", todo: "Message them: they can try another card, or pay by GCash." },
  gcash_requested:  { title: "Wants to pay by GCash", what: "The customer pressed \"pay by GCash\" on the checkout page and was sent to Messenger.", todo: "Send the GCash details. After the money arrives, record the enrollment in Coach Studio: that also closes their card checkout.", action: true },
  gcash_claimed:    { title: "Says they already paid by GCash", what: "The customer says they already paid Athlevo directly. The page told them not to pay again.", todo: "Check GCash, then record the enrollment and the payment in Coach Studio.", action: true },
  not_activated:    { title: "Paid, but coaching has not started", what: "The customer came back from the payment page and Athlevo had still not received the payment from Whop.", todo: "Check the payment in Whop and the webhook deliveries. If they were charged, activate them by hand today.", action: true },
  payment_unmatched:{ title: "Whop charged someone Athlevo could not activate", what: "Whop reported a successful payment, but it was not applied to the athlete's coaching.", todo: "They may have paid twice (for example by GCash as well). Check both, then refund one or activate them." },
  duplicate_payment:{ title: "Possible double payment", what: "This athlete already has paid coaching recorded by hand and has now also paid by card.", todo: "Check with them. If it was a mistake, refund the card payment and cancel the subscription in Whop." },
  webhook_failed:   { title: "A Whop payment message could not be processed", what: "Athlevo received a message from Whop but could not save it. Whop will send it again.", todo: "If this repeats, new payments are not activating coaching." },
  webhook_rejected: { title: "Whop messages are being rejected", what: "A payment message arrived with a signature that does not match the webhook secret.", todo: "If you did not expect this, compare the webhook secret in Whop and in Vercel. New payments may not activate coaching.", per: DAY },
  health:           { title: "The checkout self-test found a problem", what: "The daily test of the coaching checkout failed.", todo: "Customers may not be able to pay by card until this is fixed.", per: DAY }
});

/**
 * @param who { id, email, name } or null when the customer is not signed in.
 * @param detail short technical text (a Whop status, a reason), never payment details.
 * @returns "sent" | "failed" | "not_configured" | "no_recipient" | "unknown_alert"
 */
export async function alertCheckout({ kind, who = null, period = null, detail = "", ref = "", env = process.env, db = null, sendEmail = null, nowMs = Date.now() }) {
  const a = ALERTS[kind];
  if (!a) return "unknown_alert";
  try {
    const name = line(who && who.name, 80), email = line(who && who.email, 254), id = who && who.id ? String(who.id) : "";
    const option = PERIOD[period] || "", extra = line(detail, 300);
    // One problem, one email: the same person and problem at most once an hour, unknown visitors once an hour in all.
    const bucket = Math.floor(nowMs / (a.per || HOUR));
    console.error("[checkout-alert]", kind, id || "signed-out", extra);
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
      const when = new Intl.DateTimeFormat("en-PH", { timeZone: "Asia/Manila", dateStyle: "medium", timeStyle: "short" }).format(new Date(nowMs));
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

/** Closes an athlete's payment pages that were opened but never paid. A renewal link is an agreement and stays. */
export async function closeOpenCheckouts({ read, write, whop, athleteId }) {
  const out = { closed: 0, failed: 0 };
  try {
    const open = await read(`coaching_subscriptions?athlete_id=eq.${enc(athleteId)}&status=eq.pending_checkout&kind=in.(direct,trial)&whop_checkout_config_id=not.is.null&whop_membership_id=is.null&select=id,whop_checkout_config_id`);
    for (const s of open.rows) {
      try { await whop.deleteCheckoutConfiguration(s.whop_checkout_config_id); }
      catch (e) { if (!e || e.status !== 404) { out.failed++; console.error("[checkout] an open payment page could not be closed:", e && e.status); continue; } }
      await write(`coaching_subscriptions?id=eq.${enc(s.id)}&status=eq.pending_checkout&whop_checkout_config_id=eq.${enc(s.whop_checkout_config_id)}`, "PATCH", { whop_checkout_config_id: null }, "return=minimal");
      out.closed++;
    }
  } catch (e) { out.failed++; console.error("[checkout] open payment pages could not be read:", e && e.message); }
  return out;
}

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
    const bad = await db.read(`whop_webhook_events?status=eq.failed&received_at=gte.${enc(since)}&select=event_type&limit=20`);
    add("payment messages of the last day", bad.ok && !bad.rows.length, bad.ok ? `${bad.rows.length} not processed` : "could not be read");
  } catch (e) { add("payment messages of the last day", false, e && e.message); }
  let leftOpen = false;   // the key may not close pages: then open one a day, not three
  if (cfg.apiKey) for (const offer of offersForInvite("coaching")) {
    const id = cfg.directPlanIds[offer.period];
    if (!id) { add(`${offer.period} plan`, false, "no plan id"); continue; }
    try {
      const p = await whop.getPlan(id), wrong = [];
      if (moneyCents(p.renewal_price) !== offer.priceCents) wrong.push(`price ${JSON.stringify(p.renewal_price)}`);
      if (moneyCents(p.initial_price)) wrong.push(`first-payment extra ${JSON.stringify(p.initial_price)}`);
      if (String(p.currency || "").toLowerCase() !== "php") wrong.push(`currency ${p.currency}`);
      if (cfg.isProduction && Number(p.billing_period) !== { weekly: 7, monthly: 30, quarterly: 90 }[offer.period]) wrong.push(`billed every ${p.billing_period} days`);
      if (Number(p.trial_period_days) > 0) wrong.push("has a free trial");
      if (p.visibility === "archived") wrong.push("archived");
      add(`${offer.period} plan`, !wrong.length, wrong.join(", "));
    } catch (e) { add(`${offer.period} plan`, false, `Whop answered ${(e && e.status) || "nothing"}`); }
    if (leftOpen) continue;
    try {
      const c = await whop.createCheckoutConfiguration(Object.assign({ variant_id: id, mode: "payment", redirect_url: `${cfg.appUrl}/join`, metadata: { athlevo_kind: "self_test", athlevo_env: cfg.deployment } }, cfg.accountId ? { account_id: cfg.accountId } : {}));
      add(`${offer.period} payment page opens`, c && c.id);
      if (c && c.id) await whop.deleteCheckoutConfiguration(c.id).catch(() => { leftOpen = true; });
    } catch (e) { add(`${offer.period} payment page opens`, false, `Whop answered ${(e && e.status) || "nothing"}`); }
  }
  return { ok: checks.every(c => c.ok), checks };
}
