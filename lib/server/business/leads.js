/*
 * Athlevo Business workspace — the Sales CRM's rules (pure, no I/O).
 *
 * How far a lead got is read from records, not typed: an account that was linked, a trial that started,
 * a period that was paid. Only "contacted" and "lost" are the founder's own judgement.
 */
import { isDay } from "./dates.js";
import { normEmail, parseMoney } from "./importer.js";
import { TIERS } from "../coachStudio/config.js";

export const LEAD_SOURCES = Object.freeze({ meta_ad: "Meta ad", facebook: "Facebook", instagram: "Instagram", tiktok: "TikTok", referral: "Referral", website: "Website", event: "Event", other: "Other", unknown: "Not known" });
export const LEAD_STAGES = Object.freeze({ inquiry: "Inquiry", contacted: "Contacted", pending_onboarding: "Paid, pending onboarding", registered: "Registered", trial: "Free trial", paid: "Paid client", lost: "Lost" });
const PERIODS = ["weekly", "monthly", "quarterly", "other"];

const text = (v, max) => { const t = String(v == null ? "" : v).replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim(); return t ? t.slice(0, max) : null; };

/** A lead as typed → { value } ready to store, or { error }. A field left empty is stored as unknown. */
export function readLead(b, { today, campaigns = [] }) {
  const v = { full_name: text(b.full_name, 160), phone: text(b.phone, 40), handle: text(b.handle, 120), follow_up_note: text(b.follow_up_note, 300), negotiated: b.negotiated === true };
  if (!v.full_name) return { error: "Enter the person's name." };
  v.email = null;
  if (text(b.email, 254)) { v.email = normEmail(b.email); if (!v.email) return { error: "The email is not valid." }; }
  v.source = b.source || "unknown";
  if (!Object.hasOwn(LEAD_SOURCES, v.source)) return { error: "Choose where they came from." };
  v.campaign_key = v.source === "meta_ad" && b.campaign_key ? String(b.campaign_key) : null;
  if (v.campaign_key && !campaigns.some(c => c.campaign_key === v.campaign_key && c.purpose !== "not_athlevo")) return { error: "Choose one of Athlevo's confirmed campaigns." };
  for (const [k, label] of [["inquiry_on", "inquiry date"], ["follow_up_on", "follow-up date"], ["paid_on", "payment date"], ["coaching_start", "coaching start"], ["coaching_end", "last paid day"]]) {
    v[k] = b[k] ? String(b[k]) : null;
    if (v[k] && !isDay(v[k])) return { error: `The ${label} is not a date.` };
  }
  v.inquiry_on = v.inquiry_on || today;
  if (v.inquiry_on > today) return { error: "The inquiry date cannot be in the future." };
  if (v.paid_on && v.paid_on > today) return { error: "The payment date cannot be in the future." };
  if (v.coaching_start && v.coaching_end && v.coaching_end < v.coaching_start) return { error: "The last paid day is before the coaching start." };
  v.paid_cents = null;
  if (b.paid != null && String(b.paid).trim() !== "") {
    v.paid_cents = parseMoney(b.paid);
    if (v.paid_cents == null || v.paid_cents <= 0 || v.paid_cents > 100000000) return { error: "The amount paid is not valid." };
  }
  v.billing_period = b.billing_period || null;
  if (v.billing_period && !PERIODS.includes(v.billing_period)) return { error: "Choose how long they paid for." };
  v.tier = b.tier || null;
  if (v.tier && !TIERS[v.tier]) return { error: "Choose a plan." };
  if (!v.paid_cents) { if (v.paid_on || v.coaching_end) return { error: "Enter the amount they paid." }; v.negotiated = false; v.billing_period = null; v.tier = null; v.coaching_start = null; }
  return { value: v };
}

/** When a linked person first tried and first paid, from the recorded periods. */
export function progressOf(lead, periods, today) {
  const mine = lead.athlete_id ? periods : [];
  const first = list => list.map(p => p.period_start).sort()[0] || null;
  const trial = first(mine.filter(p => p.is_trial && p.period_start <= today));
  const paid = first(mine.filter(p => !p.is_trial && p.price_cents !== 0));
  const pending = lead.paid_cents != null && !lead.settled_at;
  let stage = lead.stage;
  if (paid) stage = "paid";
  else if (pending) stage = "pending_onboarding";
  else if (lead.stage === "lost") stage = "lost";
  else if (trial) stage = "trial";
  else if (lead.athlete_id) stage = "registered";
  return { stage, registered_on: lead.athlete_id ? lead.registered_on : null, trial_on: trial, paid_from: paid, has_paid: Boolean(paid) || lead.paid_cents != null, starts_later: Boolean(paid && paid > today) };
}

/**
 * Every free trial that started in [from, to], from the records of all athletes, with or without a lead.
 * A trial still running has no result yet, so it is left out of the rate.
 */
export function trialResults(byClient, { from, to, today, skip = new Set() }) {
  const rows = [];
  for (const [key, list] of byClient) {
    const trial = list.filter(p => p.is_trial).sort((a, b) => a.period_start.localeCompare(b.period_start))[0];
    if (!trial || trial.period_start < from || trial.period_start > to || skip.has(key)) continue;
    const paid = list.filter(p => !p.is_trial && p.price_cents !== 0 && p.period_end >= trial.period_start).sort((a, b) => a.period_start.localeCompare(b.period_start))[0];
    rows.push({ client_key: key, name: trial.client_name, started: trial.period_start, ends: trial.period_end, paid_from: paid ? paid.period_start : null, state: paid ? "paid" : trial.period_end >= today && trial.status !== "ended" ? "running" : "not_paid" });
  }
  const n = s => rows.filter(r => r.state === s).length, done = n("paid") + n("not_paid");
  return { started: rows.length, paid: n("paid"), not_paid: n("not_paid"), running: n("running"), rate: done ? n("paid") / done : null, rows: rows.sort((a, b) => b.started.localeCompare(a.started)) };
}

/** Of the people who asked in [from, to], how many registered, tried and paid so far. */
export function funnel(leads, { from, to }) {
  const cohort = leads.filter(l => l.inquiry_on >= from && l.inquiry_on <= to);
  const count = list => ({ inquiries: list.length, registered: list.filter(l => l.progress.registered_on).length, trial: list.filter(l => l.progress.trial_on).length, paid: list.filter(l => l.progress.has_paid).length, lost: list.filter(l => l.progress.stage === "lost").length });
  const by = new Map();
  for (const l of cohort) { const k = l.source; if (!by.has(k)) by.set(k, []); by.get(k).push(l); }
  return { ...count(cohort), by_source: [...by].map(([source, list]) => ({ source, label: LEAD_SOURCES[source], ...count(list) })).sort((a, b) => b.inquiries - a.inquiries) };
}
