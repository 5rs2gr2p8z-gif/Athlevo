/*
 * Athlevo — a coaching payment made on a plain Whop link.
 *
 * The checkout on /join writes its own reference into every payment. A Whop link someone was simply sent has none, so
 * the payment arrives without saying whose it is. It is linked here only when nothing is open to doubt: a plan that is
 * sold as paid coaching, its exact price in pesos, a first payment that Whop still shows as paid, and exactly one
 * account whose own confirmed sign-in email is the payer's, with no coaching now or before. Anything else is left for
 * the owner, who is told why. A payment is never guessed onto an account.
 *
 * Someone who pays before they register is linked as soon as that account exists (linkWaiting in whopInbox.js).
 */
import { moneyCents, normalizeMembership, plainOfferOf } from "./whopCoachingBilling.js";
import { chargeOf, closeOpenCheckouts, paidByHand } from "./checkoutWatch.js";
import { coachForCheckout } from "./newAthleteCoach.js";

const enc = v => encodeURIComponent(String(v));
const EMAIL = /^[^\s"\\(),]+@[^\s"\\(),]+$/;
const SANDBOX_TAX = 1.12;                       // Whop's sandbox adds it by itself; the live plans charge their price

export const WHY = Object.freeze({
  no_account: "No confirmed Athlevo account has this email yet. Ask them to register with the same email: coaching then starts by itself",
  amount: "The amount or currency is not the price of this plan",
  not_first: "This is not the first payment of the subscription",
  had_coaching: "Their account already has coaching or had it before",
  by_hand: "They already paid by hand, so they may have paid twice",
  staff: "The account belongs to a coach or administrator",
  not_paid: "Whop does not show this payment as paid, or the subscription is not running",
  refused: "The account may not start coaching by card",
  open_page: "They also have an open payment page that could not be closed"
});

/** What a plain payment says about itself, or null when it is not one: another event, no money, or not one of our paid plans. */
export function plainPaymentOf(event, cfg) {
  const d = (event && event.data) || {}, type = String((event && (event.type || event.action || event.event)) || "").toLowerCase();
  const plan = d.plan_id || (d.plan && d.plan.id), offer = plainOfferOf(cfg, plan), cents = moneyCents(d.total);
  if (type !== "payment.succeeded" || !offer || !(cents > 0)) return null;
  const email = String((d.user && d.user.email) || d.customer_email || "").trim().toLowerCase();
  return { id: d.id, plan, offer, cents, currency: String(d.currency || "").toLowerCase(), reason: d.billing_reason || null,
    membership: d.membership_id || (d.membership && d.membership.id) || null, email: EMAIL.test(email) ? email : null };
}

/** The one account whose own confirmed sign-in email this is. profiles only finds it; the sign-in itself decides. */
async function accountOf(db, email) {
  if (!email) return null;
  const found = await db.read(`profiles?email=eq.${enc(email)}&select=id,role&limit=5`);
  if (!found.ok) throw new Error("accounts could not be read");
  const real = [];
  for (const p of found.rows) {
    const u = await db.adminUser(p.id);
    if (!u) throw new Error("an account could not be read");
    if (String(u.email || "").toLowerCase() === email && u.email_confirmed_at) real.push({ id: p.id, role: p.role, email });
  }
  return real.length === 1 ? real[0] : null;
}

/** @returns { why } or { user }. Reads only Athlevo's own records. */
export async function whoPaid({ paid, cfg, db, nowMs = Date.now() }) {
  const right = cfg.whopEnvironment === "sandbox" ? [paid.offer.priceCents, Math.round(paid.offer.priceCents * SANDBOX_TAX)] : [paid.offer.priceCents];
  if (paid.currency !== "php" || !right.includes(paid.cents)) return { why: "amount" };
  if (paid.reason !== "subscription_create" || !paid.membership) return { why: "not_first" };
  const user = await accountOf(db, paid.email);
  if (!user) return { why: "no_account" };
  if (user.role === "coach" || user.role === "admin") return { why: "staff", user };
  if (await paidByHand(db, user, nowMs)) return { why: "by_hand", user };
  const [subs, periods] = await Promise.all([
    db.read(`coaching_subscriptions?athlete_id=eq.${enc(user.id)}&or=${enc("(status.neq.pending_checkout,whop_membership_id.not.is.null,kind.eq.renewal)")}&select=id,status&limit=5`),
    db.read(`coaching_enrollments?athlete_id=eq.${enc(user.id)}&select=id&limit=1`)
  ]);
  if (!subs.ok || !periods.ok) throw new Error("their coaching could not be read");
  // A checkout page that ran out unpaid is not coaching they had.
  if (periods.rows.length || subs.rows.some(s => s.status !== "expired")) return { why: "had_coaching", user };
  return { user };
}

/**
 * Gives the payment's subscription to its athlete, so that the normal path can activate it.
 * Throws when something could not be read: the message is then tried again.
 * @returns { linked: true, user } | { why, user? }
 */
export async function linkPlainPayment({ event, cfg, db, whop, env = process.env, nowMs = Date.now() }) {
  const paid = plainPaymentOf(event, cfg);
  if (!paid) return { why: null };
  const who = await whoPaid({ paid, cfg, db, nowMs });
  if (who.why) return who;
  if (!whop) return { why: "not_paid", user: who.user };
  // Whop is asked again: the message can be old, and the money may have gone back since.
  const [now, mem] = await Promise.all([whop.getPayment(paid.id), whop.getMembership(paid.membership)]), m = normalizeMembership(mem);
  if (!now || !m || chargeOf(now, nowMs) !== "paid" || moneyCents(now.refunded_amount) > 0 || m.id !== paid.membership || m.status !== "active" || m.variant_id !== paid.plan) return { why: "not_paid", user: who.user };
  const athleteId = who.user.id;
  // A page they opened in Athlevo but did not pay would charge a second time.
  if ((await closeOpenCheckouts({ read: db.read, write: db.write, whop, athleteId })).failed) return { why: "open_page", user: who.user };
  const fallback = /^[0-9a-f-]{36}$/i.test(String(env.WHOP_COACHING_DEFAULT_COACH_ID || "").trim()) ? String(env.WHOP_COACHING_DEFAULT_COACH_ID).trim() : null;
  const made = await db.rpc("athlevo_start_direct_purchase", { p_athlete: athleteId, p_tier: paid.offer.tier, p_period: paid.offer.period, p_now: new Date(nowMs).toISOString(),
    p_coach: await coachForCheckout({ read: db.read, rpc: db.rpc, athleteId, fallback }) });
  if (!made || made.state !== "ok") return { why: made && made.state === "already_subscribed" ? "had_coaching" : "refused", user: who.user };
  const w = await db.write(`coaching_subscriptions?id=eq.${enc(made.subscription_id)}&athlete_id=eq.${enc(athleteId)}&status=eq.pending_checkout&whop_membership_id=is.null`, "PATCH",
    { whop_membership_id: paid.membership, whop_plan_id: paid.plan, price_cents: paid.offer.priceCents, whop_user_id: m.user_id, whop_member_id: m.member_id }, "return=representation");
  if (!w.ok || w.rows.length !== 1) throw new Error("the payment could not be linked");
  console.log("[plain-payment] linked", paid.id, athleteId);
  return { linked: true, user: who.user };
}
