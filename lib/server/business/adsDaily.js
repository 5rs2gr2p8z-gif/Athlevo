/*
 * Athlevo Business workspace — advertising per campaign and day, as Meta reports it. Pure functions.
 */
import { addDays, daysBetween } from "./dates.js";
import { AD_VAT } from "./importer.js";

const METRICS = ["net_cents", "spend_cents", "impressions", "clicks", "link_clicks", "chats", "leads", "purchases", "purchase_value_cents"];
const CHATS = "onsite_conversion.messaging_conversation_started_7d", LEADS = "lead", PURCHASES = "omni_purchase";

const whole = v => { const n = v == null ? 0 : Number(v); if (!Number.isFinite(n) || n < 0) throw new Error("Meta sent a number that cannot be read"); return Math.round(n); };
const cents = v => { const n = v == null ? 0 : Number(v); if (!Number.isFinite(n) || n < 0) throw new Error("Meta sent an amount that cannot be read"); return Math.round(n * 100); };
const action = (list, type) => { const a = (Array.isArray(list) ? list : []).find(x => x && x.action_type === type); return a ? a.value : 0; };

/** One line of Meta's report. Meta leaves out what did not happen; anything unreadable stops the sync. */
export function dailyRow(x) {
  if (!x || !/^\d{5,}$/.test(String(x.campaign_id || "")) || !/^\d{4}-\d\d-\d\d$/.test(x.date_start || "") || x.date_start !== x.date_stop || x.spend == null) throw new Error("Meta sent a line that cannot be read");
  const net = cents(x.spend);
  return { campaign_key: "id" + x.campaign_id, campaign: String(x.campaign_name || "Campaign " + x.campaign_id).slice(0, 300), day: x.date_start, net_cents: net, spend_cents: Math.round(net * (1 + AD_VAT)),
    impressions: whole(x.impressions), clicks: whole(x.clicks), link_clicks: whole(x.inline_link_clicks), chats: whole(action(x.actions, CHATS)), leads: whole(action(x.actions, LEADS)),
    purchases: whole(action(x.actions, PURCHASES)), purchase_value_cents: cents(action(x.action_values, PURCHASES)) };
}

/**
 * All ad spend, each peso once. For days Meta's daily figures cover, costs recorded earlier for the same
 * account are left out. They stay stored. A cost without an account is left out once every account is covered.
 */
export function combineSpend(recorded, daily, accounts, campaigns) {
  const purpose = new Map(campaigns.map(c => [c.campaign_key, c.purpose])), covered = accounts.filter(a => a.covered_from);
  const all = covered.length && covered.length === accounts.length ? { covered_from: covered.map(a => a.covered_from).sort().at(-1), covered_to: covered.map(a => a.covered_to).sort()[0] } : null;
  const kept = [];
  for (const r of recorded) {
    const c = r.platform !== "meta" ? null : r.account_ref ? covered.find(a => a.account_ref === String(r.account_ref).replace(/^act_/, "")) : all;
    if (!c || r.spent_to < c.covered_from || r.spent_from > c.covered_to) { kept.push(r); continue; }
    // The part outside the covered days still counts, by its share of the days.
    const days = daysBetween(r.spent_from, r.spent_to) + 1;
    const part = (from, to) => { if (from <= to) kept.push({ ...r, spent_from: from, spent_to: to, amount_cents: Math.round(r.amount_cents * (daysBetween(from, to) + 1) / days) }); };
    part(r.spent_from, addDays(c.covered_from, -1)); part(addDays(c.covered_to, 1), r.spent_to);
  }
  const live = daily.filter(d => ["coaching", "app"].includes(purpose.get(d.campaign_key))).map(d => {
    const n = Object.fromEntries(METRICS.map(k => [k, Number(d[k])]));
    return { ...d, ...n, spent_from: d.day, spent_to: d.day, amount_cents: n.spend_cents, purpose: purpose.get(d.campaign_key), platform: "meta", source: "meta", daily: true };
  });
  return [...kept, ...live];
}

/** Results per campaign and per day in a range, from Meta's daily figures only. Null when there are none. */
export function adResults(adSpend, accounts, range) {
  const covered = accounts.filter(a => a.covered_from);
  if (!covered.length || covered.every(a => a.covered_to < range.from || a.covered_from > range.to)) return null;
  const rows = adSpend.filter(a => a.daily && a.day >= range.from && a.day <= range.to);
  const sum = list => Object.fromEntries(METRICS.map(k => [k, list.reduce((n, r) => n + r[k], 0)]));
  const group = (list, key, head) => { const m = new Map(); for (const r of list) { if (!m.has(r[key])) m.set(r[key], []); m.get(r[key]).push(r); } return [...m.values()].map(l => ({ ...head(l.at(-1)), ...sum(l) })); };
  const coaching = rows.filter(r => r.purpose === "coaching");
  const from = covered.map(a => a.covered_from).sort().at(-1), to = covered.map(a => a.covered_to).sort()[0];
  return { from: from > range.from ? from : range.from, to: to < range.to ? to : range.to, total: sum(coaching),
    campaigns: group(rows, "campaign_key", r => ({ campaign: r.campaign, purpose: r.purpose })).sort((a, b) => b.spend_cents - a.spend_cents),
    days: group(coaching, "day", r => ({ day: r.day })).sort((a, b) => b.day.localeCompare(a.day)) };
}
