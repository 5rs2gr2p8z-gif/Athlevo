/*
 * Coach Studio — trial invitations and Whop-managed subscriptions.
 *
 *   GET  op=trials               funnel, invitations, subscriptions, follow-ups, conversion rate and
 *                                (admins) the manual vs automatic billing split
 *   POST op=trial_invite_create  a unique, single-use trial link for one Messenger lead
 *   POST op=trial_invite_revoke  withdraw an unused link
 *
 * A coach sees and creates invitations for themself only; an admin sees all and may create them for
 * any coach. Nothing here charges, refunds or changes a Whop membership.
 */

import { placeQuietly, readRule } from "../newAthleteCoach.js";
import { newInviteCode, offerFor, offersForInvite, invitedTier, INVITE_TIERS } from "../whopCoachingBilling.js";
import { isUuid } from "./access.js";
import { cardChargeState, closeOpenCheckouts } from "../checkoutWatch.js";
import { listPriceCents } from "./config.js";

const enc = v => encodeURIComponent(String(v));
const DAY = 86400000;

function text(v, max) {
  if (typeof v !== "string") return null;
  const t = v.replace(/[\u0000-\u001F\u007F]/g, " ").trim();
  return t ? t.slice(0, max) : null;
}

/** Where one invitation is in the funnel (pure). */
export function inviteStage(inv, sub, nowMs) {
  if (inv.status === "revoked") return "revoked";
  if (!inv.redeemed_by) {
    if (Date.parse(inv.expires_at) <= nowMs) return "expired";
    return inv.opened_at ? "opened" : "invited";
  }
  if (!sub || sub.status === "pending_checkout") return "account_created";
  if (sub.first_paid_at) {
    if (sub.status === "canceled" || sub.status === "expired") return "ended";
    if (sub.status === "canceling") return "cancelled";
    return "converted";
  }
  if (sub.status === "trialing") return "trial_active";
  if (sub.status === "past_due") return "payment_failed";
  if (sub.status === "canceling" || sub.canceled_during_trial) return "cancelled";
  if (sub.status === "canceled" || sub.status === "expired") return "expired";
  return "trial_active";
}

/** The requirement's five buckets. */
export function funnelBucket(stage) {
  if (stage === "invited" || stage === "opened" || stage === "account_created") return "invited";
  if (stage === "trial_active" || stage === "payment_failed") return "activated";
  if (stage === "converted") return "converted";
  if (stage === "cancelled") return "cancelled";
  if (stage === "expired" || stage === "ended") return "expired";
  return null; // revoked
}

/** Reasons a coach should reach out personally (pure). */
export function followUps(inv, sub, nowMs) {
  const out = [];
  const stage = inviteStage(inv, sub, nowMs);
  if (stage === "opened" && inv.opened_at && nowMs - Date.parse(inv.opened_at) > 2 * DAY) out.push("Opened the link but has not started. Check in on Messenger.");
  if (stage === "invited" && Date.parse(inv.expires_at) - nowMs < 3 * DAY) out.push("Invitation expires soon and has not been opened.");
  if (stage === "account_created" && inv.redeemed_at && nowMs - Date.parse(inv.redeemed_at) > DAY) out.push(sub && sub.kind === "direct" ? "Opened the coaching checkout but did not pay. Check in on Messenger." : "Created an account but did not finish the trial sign-up.");
  if (sub) {
    if (sub.status === "trialing" && sub.trial_ends_at && Date.parse(sub.trial_ends_at) - nowMs <= 2 * DAY) out.push("Trial ends within 48 hours: a personal check-in before the first charge.");
    if (sub.status === "trialing" && sub.trial_started_at && nowMs - Date.parse(sub.trial_started_at) >= 2 * DAY && nowMs - Date.parse(sub.trial_started_at) < 3 * DAY) out.push("Day 3 of the trial: ask how the first sessions felt.");
    if (sub.status === "past_due") out.push("Payment failed. Ask them to update their payment method.");
    if (sub.status === "canceling" && sub.canceled_during_trial) out.push("Cancelled during the trial. Ask, personally, what did not fit.");
    if (sub.status === "canceling" && !sub.canceled_during_trial) out.push("Cancelled after paying. Coaching continues to the end of the period: understand the decision.");
    if (sub.refunded_at) out.push("A payment was refunded or disputed.");
  }
  return out;
}

export function conversionStats(rows) {
  const started = rows.filter(r => r.sub && r.sub.trial_started_at);
  const converted = started.filter(r => r.sub.first_paid_at);
  const decided = started.filter(r => r.sub.first_paid_at || ["canceled", "expired"].includes(r.sub.status) || r.sub.canceled_during_trial);
  return {
    trials_started: started.length,
    converted: converted.length,
    decided: decided.length,
    // Of the trials that reached their decision point, how many became paying.
    conversion_rate: decided.length ? Math.round((converted.length / decided.length) * 1000) / 10 : null,
    // Of every trial started, including those still running.
    conversion_rate_all: started.length ? Math.round((converted.length / started.length) * 1000) / 10 : null
  };
}

export function makeTrialOps({ sbRead, sbWrite, env = process.env, now = () => Date.now(), audit, rpc, card = null }) {
  function appUrl() {
    return String(env.APP_URL || (String(env.ATHLEVO_ENV || "production") === "production" ? "https://athlevo.org" : "")).replace(/\/+$/, "");
  }

  async function opTrials(ctx) {
    const nowMs = now();
    const scope = ctx.role === "admin" ? "" : `&coach_id=eq.${enc(ctx.userId)}`;
    const inv = await sbRead(`coaching_trial_invites?select=*&order=created_at.desc&limit=500${scope}`);
    if (!inv.ok) return [503, { error: "The trial invitation database update has not been applied yet." }];
    const subs = await sbRead(`coaching_subscriptions?select=*&order=created_at.desc&limit=1000${scope}`);
    const subByInvite = new Map();
    for (const s of subs.rows || []) if (s.invite_id && !subByInvite.has(String(s.invite_id))) subByInvite.set(String(s.invite_id), s);

    // Trials started from the app's Athlevo Coaching offer have no invitation. Each one is listed
    // like a redeemed invitation (source "app"), so coaches see every new trial athlete in one place.
    // Purchases without a trial (/join) are listed the same way (source "direct").
    const appRows = (subs.rows || []).filter(s => !s.invite_id && ["trial", "direct"].includes(s.kind || "trial")).map(s => ({
      id: "app-" + s.id, source: s.kind === "direct" ? "direct" : "app", code: null, status: "active",
      coach_id: s.coach_id, recommended_tier: s.tier || "coaching",
      invitee_name: null, invitee_contact: null, note: null,
      created_at: s.created_at, expires_at: null, opened_at: s.created_at,
      redeemed_by: s.athlete_id, redeemed_at: s.created_at, _sub: s
    }));
    const allInv = [...inv.rows, ...appRows].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    const people = new Set();
    for (const i of allInv) { if (i.coach_id) people.add(String(i.coach_id)); if (i.redeemed_by) people.add(String(i.redeemed_by)); }
    const ids = [...people].filter(isUuid);
    const prof = ids.length ? await sbRead(`profiles?id=in.(${ids.map(enc).join(",")})&select=id,full_name`) : { rows: [] };
    const name = new Map((prof.rows || []).map(p => [String(p.id), p.full_name || null]));

    const subFor = i => (i._sub || subByInvite.get(String(i.id)) || null);
    const rows = allInv.map(i => {
      const sub = subFor(i);
      const stage = inviteStage(i, sub, nowMs);
      const offer = sub ? offerFor(sub.tier, sub.billing_period || "monthly") : offerFor(invitedTier(i.recommended_tier));
      return {
        id: i.id,
        source: i.source || "invite",
        link: i.code ? `${appUrl()}/trial?invite=${i.code}` : null,
        invitee_name: i.invitee_name, invitee_contact: i.invitee_contact, note: i.note,
        recommended_tier: i.recommended_tier,
        offer_name: offer ? offer.name : i.recommended_tier,
        coach_id: i.coach_id, coach_name: i.coach_id ? (name.get(String(i.coach_id)) || "Coach") : "Not assigned yet",
        created_at: i.created_at, expires_at: i.expires_at, opened_at: i.opened_at, redeemed_at: i.redeemed_at,
        athlete_id: i.redeemed_by, athlete_name: i.redeemed_by ? (name.get(String(i.redeemed_by)) || "Athlete") : null,
        stage, bucket: funnelBucket(stage),
        sub: sub ? {
          id: sub.id, kind: sub.kind || "trial", tier: sub.tier, tier_name: offer ? offer.name : sub.tier, price: offer ? offer.display + offer.per : null, status: sub.status,
          trial_started_at: sub.trial_started_at, trial_ends_at: sub.trial_ends_at,
          next_billing_at: ["trialing", "active"].includes(sub.status) && !sub.cancel_at_period_end ? (sub.first_paid_at ? sub.current_period_end : sub.trial_ends_at) : null,
          access_ends_at: sub.access_ends_at, first_paid_at: sub.first_paid_at, canceled_during_trial: sub.canceled_during_trial,
          payment_failures: sub.payment_failures, last_failure_message: sub.last_failure_message, refunded_at: sub.refunded_at,
          cancel_at_period_end: sub.cancel_at_period_end, status_label: sub.status
        } : null,
        follow_ups: followUps(i, sub, nowMs)
      };
    });

    const counts = { invited: 0, activated: 0, converted: 0, cancelled: 0, expired: 0 };
    // The five trial buckets count trials only; purchases without a trial have their own number.
    let paidDirect = 0;
    for (const r of rows) {
      if (r.sub && r.sub.kind === "direct") { if (r.sub.first_paid_at && ["active", "past_due", "canceling"].includes(r.sub.status)) paidDirect++; }
      else if (r.bucket) counts[r.bucket]++;
    }
    const byId = new Map(allInv.map(i => [String(i.id), i]));
    const stats = conversionStats(rows.map(r => ({ sub: subFor(byId.get(String(r.id))) })));

    let billing = null;
    if (ctx.role === "admin") {
      const [whop, coached] = await Promise.all([
        sbRead(`coaching_subscriptions?status=in.(trialing,active,past_due,canceling)&select=athlete_id`),
        sbRead(`coach_athlete_assignments?status=in.(active,paused)&select=athlete_id`)
      ]);
      const whopIds = new Set((whop.rows || []).map(r => String(r.athlete_id)));
      const coachedIds = new Set((coached.rows || []).map(r => String(r.athlete_id)));
      billing = {
        automatic: whopIds.size,
        manual_coached: [...coachedIds].filter(id => !whopIds.has(id)).length,
        note: "Manual: coaching and payments handled personally by Athlevo (every athlete who existed before automated billing). Automatic: a running Whop subscription, after a 7-day free trial or straight away from the coaching checkout."
      };
    }

    return [200, {
      counts, stats, billing, paid_direct: paidDirect,
      offers: INVITE_TIERS.map(t => {
        const options = offersForInvite(t);
        return { tier: t, name: options[0].name, private: t !== "coaching", prices: options.map(o => o.display + o.per) };
      }),
      invites: rows,
      follow_up_count: rows.filter(r => r.follow_ups.length).length
    }];
  }

  async function inviteCoach(own) {
    try { const rule = await readRule(sbRead); return rule ? rule.coachId : own; } catch { return own; }
  }
  async function opInviteCreate(ctx, b) {
    const tier = String(b.recommended_tier || "");
    if (!INVITE_TIERS.includes(tier)) return [400, { error: "Choose the coaching this invitation is for." }];
    let coachId = ctx.userId;
    // An administrator's invitation without a chosen coach goes to the coach who takes new athletes.
    if (!b.coach_id && ctx.role === "admin") coachId = await inviteCoach(ctx.userId);
    if (b.coach_id && ctx.role === "admin") {
      if (!isUuid(b.coach_id)) return [400, { error: "Choose a coach." }];
      const c = await sbRead(`profiles?id=eq.${enc(b.coach_id)}&select=id,role`);
      const role = c.rows[0] && c.rows[0].role;
      if (role !== "coach" && role !== "admin") return [400, { error: "That account is not a coach." }];
      coachId = b.coach_id;
    }
    const days = Math.max(1, Math.min(30, Number(b.expires_in_days) || 14));
    const row = {
      code: newInviteCode(), coach_id: coachId, created_by: ctx.userId, recommended_tier: tier,
      invitee_name: text(b.invitee_name, 120), invitee_contact: text(b.invitee_contact, 200), note: text(b.note, 1000),
      expires_at: new Date(now() + days * DAY).toISOString()
    };
    const w = await sbWrite("coaching_trial_invites", "POST", row);
    if (!w.ok || !w.rows[0]) return [503, { error: "The invitation could not be created." }];
    if (audit) await audit(ctx, "trial_invite_created", "coaching_trial_invites", w.rows[0].id, null, { recommended_tier: tier, coach_id: coachId });
    return [200, { ok: true, id: w.rows[0].id, link: `${appUrl()}/trial?invite=${row.code}`, expires_at: row.expires_at }];
  }

  async function opInviteRevoke(ctx, b) {
    if (!isUuid(b.invite_id)) return [400, { error: "Unknown invitation." }];
    const scope = ctx.role === "admin" ? "" : `&coach_id=eq.${enc(ctx.userId)}`;
    const w = await sbWrite(`coaching_trial_invites?id=eq.${enc(b.invite_id)}&status=eq.active${scope}`, "PATCH",
      { status: "revoked", revoked_at: new Date(now()).toISOString(), updated_at: new Date(now()).toISOString() });
    if (!w.ok || !w.rows.length) return [409, { error: "Only an unused invitation can be withdrawn." }];
    if (audit) await audit(ctx, "trial_invite_revoked", "coaching_trial_invites", b.invite_id, null, {});
    return [200, { ok: true }];
  }

  // ── Renewal links for manually billed clients (administrators only) ──
  // The client keeps their agreed price and billing duration, gets no free trial, and Whop charges
  // nothing before their recorded paid period ends (athlevo_create_renewal enforces both).
  const RENEWAL_STATES = {
    invalid: [400, "Choose the client, tier, billing and price."],
    invalid_tier: [400, "Choose a coaching tier and weekly, monthly or 3-month billing."],
    invalid_price: [400, "Enter the agreed price in pesos."],
    already_automated: [409, "This client is already billed through Whop."],
    no_manual_period: [409, "Record this client's current paid period first (Record enrollment), so the renewal starts after it."],
    already_subscribed: [409, "This client already has a Whop subscription or an authorised renewal."]
  };
  /**
   * Someone who opened the card page on /join and then paid by GCash is marked as billed through Whop although nothing
   * ever started there, so no renewal link could be made for them. Once Whop confirms that no card was charged and the
   * unpaid page is closed, they are a client managed by hand again. Anyone with real Whop billing is left as they are.
   * @returns null when the link can be made (or the database decides), else the refusal.
   */
  async function releaseUnpaidCheckout(athleteId) {
    const wait = error => [409, { error, state: "card_check" }];
    const read = async q => { const r = await sbRead(q); if (!r.ok) throw new Error("billing records could not be read"); return r.rows; };
    try {
      const mode = (await read(`athlete_billing_accounts?athlete_id=eq.${enc(athleteId)}&select=billing_mode&limit=1`))[0];
      if (!mode || mode.billing_mode !== "whop_managed") return null;
      const subs = await read(`coaching_subscriptions?athlete_id=eq.${enc(athleteId)}&select=id,kind,status,first_paid_at,trial_started_at`);
      if (subs.some(s => s.first_paid_at || s.trial_started_at || s.kind === "renewal" || !["pending_checkout", "canceled", "expired"].includes(s.status))) return null;
      if (!(await read(`coaching_enrollments?athlete_id=eq.${enc(athleteId)}&source=neq.whop&is_trial=is.false&select=id&limit=1`)).length) return null;
      const billing = card.cfg, email = await card.emailOf(athleteId);
      const charge = await cardChargeState({ cfg: billing, whop: card.whop, db: { read: sbRead }, user: { id: athleteId, email }, nowMs: now() });
      if (charge === "paid" || charge === "subscribed") return wait("Whop shows a card payment from this client. Check it before making a renewal link, so they are not charged twice.");
      if (charge !== "clear") return wait("A card payment may still be running, or Whop could not be asked. Try again in a few minutes.");
      if ((await closeOpenCheckouts({ read: sbRead, write: sbWrite, whop: card.whop, athleteId })).failed) return wait("This client's old card page could not be closed yet, so no second one was made. Try again in a few minutes.");
      const at = new Date(now()).toISOString();
      const ended = await sbWrite(`coaching_subscriptions?athlete_id=eq.${enc(athleteId)}&status=eq.pending_checkout&kind=in.(direct,trial)&first_paid_at=is.null&trial_started_at=is.null`, "PATCH", { status: "canceled", canceled_at: at, ended_at: at }, "return=minimal");
      if (ended && ended.ok === false) throw new Error("the unpaid checkout could not be ended");
      // A payment that landed in the meantime made the subscription live: then nothing is changed back.
      if ((await read(`coaching_subscriptions?athlete_id=eq.${enc(athleteId)}&select=status`)).some(s => !["canceled", "expired"].includes(s.status))) return wait("A card payment has just arrived for this client. Check it before making a renewal link.");
      const back = await sbWrite(`athlete_billing_accounts?athlete_id=eq.${enc(athleteId)}&billing_mode=eq.whop_managed`, "PATCH", { billing_mode: "legacy_manual", source: "admin" }, "return=minimal");
      if (back && back.ok === false) throw new Error("the billing method could not be changed");
      return null;
    } catch (e) {
      console.error("[coach-studio] renewal check failed:", e && e.message);
      return [502, { error: "The client's card payments could not be checked, so no renewal link was made. Try again.", state: "card_check" }];
    }
  }
  /** The page a client already opened from an earlier link carries the old terms: it is closed before new ones are made. */
  async function closeRenewalPage(athleteId) {
    if (!card || !card.whop) return null;
    return (await closeOpenCheckouts({ read: sbRead, write: sbWrite, whop: card.whop, athleteId, kinds: "renewal" })).failed
      ? [502, { error: "The client's earlier payment page could not be closed, so nothing was changed. Try again in a few minutes.", state: "card_check" }] : null;
  }
  async function opRenewalCreate(ctx, b) {
    if (ctx.role !== "admin") return [403, { error: "Only an administrator can create a renewal link." }];
    if (!rpc) return [503, { error: "Renewal links are not available here." }];
    const athleteId = String(b.athlete_id || "");
    if (!isUuid(athleteId)) return [400, { error: "athlete_id is required." }];
    // "Athlete chooses": Athlevo Coaching at the published price of whichever duration they pick.
    const choose = b.athlete_chooses === true;
    if (choose) { b = { ...b, tier: "coaching", billing_period: "monthly", price_cents: listPriceCents("coaching", "monthly") }; }
    const price = Number(b.price_cents);
    const first = b.first_charge_date && /^\d{4}-\d{2}-\d{2}$/.test(String(b.first_charge_date))
      ? new Date(`${b.first_charge_date}T08:00:00+08:00`).toISOString() : null;
    // Never on the day the link is made, also when the paid period has already ended: tomorrow 8:00 AM Manila at the earliest.
    const tomorrow = new Date(`${new Date(now() + 32 * 3600000).toISOString().slice(0, 10)}T08:00:00+08:00`).toISOString();
    if (card) {
      if (!card.cfg.renewalApiKey) return [503, { error: "Renewal links are not switched on yet: the restricted Whop key for payment plans is missing.", state: "no_renewal_key" }];
      const refused = await releaseUnpaidCheckout(athleteId) || await closeRenewalPage(athleteId);
      if (refused) return refused;
    }
    const r = await rpc("athlevo_create_renewal", {
      p_athlete: athleteId, p_admin: ctx.userId, p_tier: String(b.tier || ""), p_period: String(b.billing_period || ""),
      p_price_cents: Number.isInteger(price) ? price : null, p_first_charge_at: first && first > tomorrow ? first : tomorrow, p_now: new Date(now()).toISOString()
    });
    if (!r || r.state !== "ok") {
      const [code, error] = RENEWAL_STATES[(r && r.state) || "invalid"] || [400, "The renewal link could not be created."];
      return [code, { error, state: r && r.state }];
    }
    const c = await rpc("athlevo_set_renewal_choice", { p_sub: r.subscription_id, p_choice: choose });
    if (choose && (!c || c.state !== "ok")) return [409, { error: "The link was created but the athlete's choice of duration could not be enabled. Try again." }];
    if (audit) await audit(ctx, "renewal_link_created", "coaching_subscriptions", r.subscription_id, athleteId,
      { tier: b.tier, billing_period: choose ? "athlete_chooses" : b.billing_period, price_cents: choose ? null : price, first_charge_at: r.first_charge_at });
    return [200, { ok: true, link: `${appUrl()}/trial?renew=${r.checkout_ref}`, first_charge_at: r.first_charge_at, paid_until: r.paid_until, replaced: Boolean(r.replaced) }];
  }
  async function opRenewalRevoke(ctx, b) {
    if (ctx.role !== "admin") return [403, { error: "Only an administrator can withdraw a renewal link." }];
    if (!rpc) return [503, { error: "Renewal links are not available here." }];
    if (!isUuid(String(b.athlete_id || ""))) return [400, { error: "athlete_id is required." }];
    const open = await closeRenewalPage(String(b.athlete_id)); if (open) return open;
    const r = await rpc("athlevo_revoke_renewal", { p_athlete: b.athlete_id, p_now: new Date(now()).toISOString() });
    if (!r || r.state !== "ok") return [409, { error: "Only a renewal the client has not authorised yet can be withdrawn." }];
    if (audit) await audit(ctx, "renewal_link_revoked", "coaching_subscriptions", null, b.athlete_id, {});
    return [200, { ok: true }];
  }

  // Manual trials: an administrator starts, extends or (via a Whop link) converts a free trial.
  const MANUAL_TRIAL_STATES = {
    invalid: [400, "Choose the athlete and the trial dates."],
    invalid_dates: [400, "Choose valid dates: the trial ends on or after it starts, lasts at most 30 days (60 with extensions) and is not in the past."],
    already_subscribed: [409, "This athlete already has a Whop subscription."],
    already_trialed: [409, "This athlete has already had a manual trial. Extend it instead."],
    already_paid: [409, "This athlete has a paid coaching period running."],
    no_trial: [409, "This athlete has no manual trial to extend."],
    renewal_authorized: [409, "The athlete has already authorised billing after the trial, so the trial end cannot move. Withdrawing needs the athlete to cancel in Whop first."]
  };
  const dateOk = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ""));
  async function opManualTrialStart(ctx, b) {
    if (ctx.role !== "admin") return [403, { error: "Only an administrator can start a manual trial." }];
    if (!rpc) return [503, { error: "Manual trials are not available here." }];
    if (!isUuid(String(b.athlete_id || "")) || !dateOk(b.start_date) || !dateOk(b.end_date)) return [400, { error: MANUAL_TRIAL_STATES.invalid[1] }];
    const r = await rpc("athlevo_start_manual_trial", { p_athlete: b.athlete_id, p_admin: ctx.userId, p_start: b.start_date, p_end: b.end_date, p_now: new Date(now()).toISOString() });
    if (!r || r.state !== "ok") { const [code, error] = MANUAL_TRIAL_STATES[(r && r.state) || "invalid"] || [400, "The trial could not be started."]; return [code, { error, state: r && r.state }]; }
    if (audit) await audit(ctx, "manual_trial_started", "coaching_enrollments", r.enrollment_id, b.athlete_id, { start: b.start_date, end: b.end_date });
    await placeQuietly({ read: sbRead, write: sbWrite, rpc, athleteId: b.athlete_id, env, nowMs: now() });
    return [200, { ok: true, period_start: r.period_start, period_end: r.period_end }];
  }
  async function opManualTrialExtend(ctx, b) {
    if (ctx.role !== "admin") return [403, { error: "Only an administrator can change a manual trial." }];
    if (!rpc) return [503, { error: "Manual trials are not available here." }];
    if (!isUuid(String(b.athlete_id || "")) || !dateOk(b.end_date)) return [400, { error: MANUAL_TRIAL_STATES.invalid[1] }];
    const r = await rpc("athlevo_extend_manual_trial", { p_athlete: b.athlete_id, p_end: b.end_date, p_now: new Date(now()).toISOString() });
    if (!r || r.state !== "ok") { const [code, error] = MANUAL_TRIAL_STATES[(r && r.state) || "invalid"] || [400, "The trial could not be changed."]; return [code, { error, state: r && r.state }]; }
    if (audit) await audit(ctx, "manual_trial_extended", "coaching_enrollments", null, b.athlete_id, { end: b.end_date });
    return [200, { ok: true, period_end: r.period_end }];
  }

  return { opTrials, opInviteCreate, opInviteRevoke, opRenewalCreate, opRenewalRevoke, opManualTrialStart, opManualTrialExtend };
}
