/*
 * Athlevo Business workspace — Sales CRM operations. Mounted by endpoint.js, which has already checked
 * that the caller is the founder. Writes biz_leads and biz_lead_events; the one change outside biz_* is
 * the paid period recorded when the founder links a paid lead (athlevo_biz_link_lead).
 */
import { groupBy } from "./metrics.js";
import { rowsToRecord } from "./importer.js";
import { readLead, progressOf, funnel, trialResults, LEAD_SOURCES, LEAD_STAGES } from "./leads.js";
import { TIERS } from "../coachStudio/config.js";
import { isDay } from "./dates.js";
import { placeQuietly } from "../newAthleteCoach.js";

const enc = v => encodeURIComponent(String(v));
const bad = message => [400, { error: message }];
const LINK_ERRORS = {
  not_found: [404, "That lead was not found."], already_linked: [409, "This lead is already linked to an account."],
  not_an_athlete: [400, "Choose an athlete's account."], account_taken: [409, "That account is already linked to another lead."],
  nothing_to_record: [409, "There is no unrecorded payment on this lead."], needs_dates: [400, "Enter the plan, how long they paid for, the coaching start and the last paid day."],
  whop_subscription: [409, "This account already has a Whop subscription or checkout. Sort that out in Trials & Billing first, or link without recording the period."],
  period_overlaps: [409, "Coach Studio already has a subscription for these dates. Link without recording the period."]
};

export function leadOps({ UUID, all, load, rangeOf, sbRead, sbWrite, rpc, audit, checkRows, env, clock }) {
  const event = (ctx, lead, kind, body) => sbWrite("biz_lead_events", "POST", { lead_id: lead, kind, body: body || null, actor_id: ctx.userId }, "return=minimal");
  const one = async id => UUID.test(String(id || "")) ? (await all(`biz_leads?id=eq.${enc(id)}&select=*`))[0] || null : null;
  const missing = [404, { error: "That lead was not found." }];

  async function opLeads(ctx, q) {
    const d = await load();
    const range = rangeOf(q, d.today);
    if (range.error) return bad(range.error);
    const [rows, matches, answers] = await Promise.all([all("biz_leads?select=*"), rpc("athlevo_biz_lead_matches", {}), all("biz_reviews?answer=eq.not_a_client&select=id,item_key", { optional: true })]);
    const skip = new Set(answers.map(a => a.item_key.replace(/^account:/, "a:")));
    const periods = groupBy(d.periods, "client_key"), campaign = new Map(d.campaigns.map(c => [c.campaign_key, c.campaign]));
    const matched = new Map((Array.isArray(matches) ? matches : matches ? [matches] : []).map(m => [m.lead_id, m.athlete_id]));
    const leads = rows.map(l => ({ ...l, paid_cents: l.paid_cents == null ? null : Number(l.paid_cents), progress: progressOf(l, periods.get("a:" + l.athlete_id) || [], d.today) }));
    const view = l => ({ id: l.id, name: l.full_name, email: l.email, phone: l.phone, handle: l.handle, source: l.source, campaign_key: l.campaign_key, campaign: campaign.get(l.campaign_key) || null, inquiry_on: l.inquiry_on,
      manual_stage: l.stage, lost_reason: l.lost_reason, follow_up_on: l.follow_up_on, follow_up_note: l.follow_up_note, paid_cents: l.paid_cents, paid_on: l.paid_on, negotiated: l.negotiated, tier: l.tier, billing_period: l.billing_period,
      coaching_start: l.coaching_start, coaching_end: l.coaching_end, payment_recorded: Boolean(l.payment_key), athlete_id: l.athlete_id, athlete: l.athlete_id ? d.nameOf.get(String(l.athlete_id)) || null : null,
      match: matched.has(l.id) ? { athlete_id: matched.get(l.id), name: d.nameOf.get(String(matched.get(l.id))) || "Athlete" } : null, ...l.progress });
    const taken = new Set(rows.map(l => l.athlete_id).filter(Boolean).map(String));
    // What each Athlevo campaign spent in the range next to the people it brought.
    const spent = new Map();
    for (const a of d.adSpend) if (a.purpose === "coaching" && a.spent_from >= range.from && a.spent_to <= range.to) spent.set(a.campaign_key, (spent.get(a.campaign_key) || 0) + a.amount_cents);
    const fromAds = groupBy(leads.filter(l => l.campaign_key && l.inquiry_on >= range.from && l.inquiry_on <= range.to), "campaign_key");
    const by_campaign = [...fromAds].map(([key, list]) => ({ campaign: campaign.get(key) || "Campaign", inquiries: list.length, paid: list.filter(l => l.progress.has_paid).length, spend_cents: spent.get(key) ?? null })).sort((a, b) => b.inquiries - a.inquiries);
    return [200, { today: d.today, range, funnel: funnel(leads, range), by_campaign, trials: trialResults(periods, { ...range, today: d.today, skip }),
      no_lead: d.athletes.filter(a => !taken.has(a.id) && !skip.has("a:" + a.id)).map(a => ({ id: a.id, name: a.name, joined: a.joined })).sort((a, b) => String(b.joined).localeCompare(String(a.joined))), leads: leads.map(view).sort((a, b) => b.inquiry_on.localeCompare(a.inquiry_on) || a.name.localeCompare(b.name)),
      sources: LEAD_SOURCES, stages: LEAD_STAGES, tiers: Object.values(TIERS).map(t => ({ key: t.key, label: t.label })), campaigns: d.campaigns.filter(c => c.purpose !== "not_athlevo").map(c => ({ key: c.campaign_key, label: c.campaign })),
      athletes: d.athletes.filter(a => !taken.has(a.id)) }];
  }
  async function opLead(ctx, q) {
    const l = await one(q.id);
    if (!l) return missing;
    const r = await sbRead(`biz_lead_events?lead_id=eq.${enc(l.id)}&select=id,kind,body,created_at&order=created_at.desc&limit=200`);
    if (!r.ok) return [503, { error: "The history could not be read. Try again in a moment." }];
    return [200, { id: l.id, events: r.rows }];
  }

  async function opSave(ctx, b) {
    const d = await load();
    const { value, error } = readLead(b, { today: d.today, campaigns: d.campaigns });
    if (error) return bad(error);
    const old = b.id ? await one(b.id) : null;
    if (b.id && !old) return missing;
    if (old && old.settled_at) for (const k of ["paid_cents", "paid_on", "negotiated", "tier", "billing_period", "coaching_start", "coaching_end"]) delete value[k]; // recorded: corrected in Coach Studio
    else if (old && old.payment_key) { value.paid_cents = Number(old.paid_cents); value.paid_on = old.paid_on; }
    const r = old ? await sbWrite(`biz_leads?id=eq.${enc(old.id)}`, "PATCH", value) : await sbWrite("biz_leads", "POST", { ...value, created_by: ctx.userId });
    if (!r.ok) return r.status === 409 || /unique/i.test(r.error || "") ? [409, { error: "Another lead already has this email." }] : [500, { error: "The lead could not be saved." }];
    const lead = r.rows[0];
    if (!lead) return missing;
    if (!old) await event(ctx, lead.id, "created");
    if (value.follow_up_on && (!old || old.follow_up_on !== value.follow_up_on)) await event(ctx, lead.id, "follow_up", `Follow up on ${value.follow_up_on}${value.follow_up_note ? ": " + value.follow_up_note : ""}`);
    if (value.paid_cents && (!old || Number(old.paid_cents) !== value.paid_cents)) await event(ctx, lead.id, "payment", "Payment noted, pending onboarding");
    await audit(ctx, old ? "lead_updated" : "lead_created", { lead_id: lead.id });
    // The money itself goes to Payments, through the same duplicate checks as any other payment.
    let payment = null;
    if (b.record_payment === true && value.paid_cents && !lead.payment_key) {
      if (!value.paid_on) payment = "needs_date";
      else {
        const { checked, error: refused } = await checkRows({ kind: "payments", rows: [{ date: value.paid_on, client_name: value.full_name, client_email: value.email || "", amount: value.paid_cents / 100, method: b.method || "" }] });
        const row = !refused && checked.results[0];
        if (row && row.status === "new") {
          const list = rowsToRecord(checked.results, []);
          const out = await rpc("athlevo_biz_import", { p_kind: "payments", p_origin: "manual", p_file: null, p_actor: ctx.userId, p_rows: list, p_row_count: 1 });
          payment = out.added ? "recorded" : "duplicate";
          if (out.added) await sbWrite(`biz_leads?id=eq.${enc(lead.id)}`, "PATCH", { payment_key: list[0].client_key });
        } else payment = row && row.status === "error" ? "unreadable" : "duplicate";
      }
    }
    return [200, { id: lead.id, payment }];
  }
  /** Someone who has an account but was never added here: the lead starts on the day they registered. */
  async function opFromAccount(ctx, b) {
    const d = await load(), a = d.athletes.find(x => x.id === String(b.athlete_id || ""));
    if (!a) return bad("Choose an athlete's account.");
    if (!a.joined) return bad("The day this account registered is not known. Add the lead by hand.");
    if ((await all(`biz_leads?athlete_id=eq.${enc(a.id)}&select=id`)).length) return [409, { error: "This account already has a lead." }];
    const { value, error } = readLead({ full_name: a.name, source: b.source || "unknown", inquiry_on: a.joined }, { today: d.today });
    if (error) return bad(error);
    const r = await sbWrite("biz_leads", "POST", { ...value, created_by: ctx.userId });
    if (!r.ok || !r.rows[0]) return [500, { error: "The lead could not be saved." }];
    await event(ctx, r.rows[0].id, "created", "Added from their account. First contact is the day they registered.");
    const out = await rpc("athlevo_biz_link_lead", { p_lead: r.rows[0].id, p_athlete: a.id, p_actor: ctx.userId, p_record: false });
    if (out.state !== "ok") { const [code, message] = LINK_ERRORS[out.state] || [500, "The account could not be linked."]; return [code, { error: message }]; }
    await audit(ctx, "lead_from_account", { lead_id: r.rows[0].id, athlete_id: a.id });
    return [200, { id: r.rows[0].id }];
  }
  /** Moves a reminder to another day, or clears it. */
  async function opFollow(ctx, b) {
    const l = await one(b.id), on = b.on ? String(b.on) : null;
    if (!l) return missing;
    if (on && !isDay(on)) return bad("Choose a date.");
    const r = await sbWrite(`biz_leads?id=eq.${enc(l.id)}`, "PATCH", { follow_up_on: on, ...(on ? {} : { follow_up_note: null }) });
    if (!r.ok) return [500, { error: "The reminder could not be saved." }];
    await event(ctx, l.id, "follow_up", on ? `Follow up on ${on}` : "Follow-up done");
    return [200, { ok: true }];
  }
  async function opStage(ctx, b) {
    const l = await one(b.id);
    if (!l) return missing;
    if (!["inquiry", "contacted", "lost"].includes(b.stage)) return bad("Choose a stage.");
    if (b.stage === "lost" && l.paid_cents != null && !l.settled_at) return bad("They have paid and are waiting to start, so they cannot be marked as lost.");
    const reason = b.stage === "lost" ? String(b.reason || "").trim().slice(0, 300) || null : null;
    const r = await sbWrite(`biz_leads?id=eq.${enc(l.id)}`, "PATCH", { stage: b.stage, lost_reason: reason, ...(b.stage === "lost" ? { follow_up_on: null, follow_up_note: null } : {}) });
    if (!r.ok) return [500, { error: "The stage could not be saved." }];
    await event(ctx, l.id, "stage", LEAD_STAGES[b.stage] + (reason ? ": " + reason : ""));
    return [200, { ok: true }];
  }
  async function opNote(ctx, b) {
    const l = await one(b.id), body = String(b.body || "").trim();
    if (!l) return missing;
    if (!body) return bad("Write a note first.");
    if (body.length > 2000) return bad("Keep the note under 2,000 characters.");
    const r = await event(ctx, l.id, "note", body);
    if (!r.ok) return [500, { error: "The note could not be saved." }];
    if (b.done === true) await sbWrite(`biz_leads?id=eq.${enc(l.id)}`, "PATCH", { follow_up_on: null, follow_up_note: null });
    return [200, { ok: true }];
  }
  async function opLinkLead(ctx, b) {
    if (!UUID.test(String(b.id || "")) || !UUID.test(String(b.athlete_id || ""))) return bad("Choose the account.");
    const record = b.record === true;
    if (record && (!TIERS[b.tier] || !["weekly", "monthly", "quarterly", "other"].includes(b.billing_period) || !isDay(b.start) || !isDay(b.end))) return [LINK_ERRORS.needs_dates[0], { error: LINK_ERRORS.needs_dates[1] }];
    const out = await rpc("athlevo_biz_link_lead", { p_lead: b.id, p_athlete: b.athlete_id, p_actor: ctx.userId, p_record: record, ...(record ? { p_tier: b.tier, p_period: b.billing_period, p_start: b.start, p_end: b.end } : {}) });
    if (out.state !== "ok") { const [code, message] = LINK_ERRORS[out.state] || [500, "The lead could not be linked."]; return [code, { error: message, code: out.state }]; }
    await audit(ctx, "lead_linked", { lead_id: b.id, athlete_id: b.athlete_id, enrollment_id: out.enrollment_id });
    if (out.enrollment_id) await placeQuietly({ read: sbRead, write: sbWrite, rpc, athleteId: b.athlete_id, env, nowMs: Date.parse(clock()) });
    return [200, { ok: true, recorded: Boolean(out.enrollment_id) }];
  }
  async function opDelete(ctx, b) {
    const l = await one(b.id);
    if (!l) return missing;
    if (l.athlete_id || l.paid_cents != null) return bad("A lead who paid or has an account is kept.");
    const r = await sbWrite(`biz_leads?id=eq.${enc(l.id)}&athlete_id=is.null&paid_cents=is.null`, "DELETE");
    if (!r.ok) return [500, { error: "The lead could not be deleted." }];
    await audit(ctx, "lead_deleted", { lead_id: l.id });
    return [200, { ok: true }];
  }
  return { GET: { leads: opLeads, lead: opLead }, POST: { lead_save: opSave, lead_stage: opStage, lead_note: opNote, lead_link: opLinkLead, lead_from_account: opFromAccount, lead_follow: opFollow, lead_delete: opDelete } };
}
