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

/** An ad account Athlevo spend was typed in for this recently is taken to be still running. */
const RUNNING_DAYS = 30;
/**
 * Accounts with Athlevo spend that Meta is not read for, and the last day recorded for each. After that day
 * the spend is unknown, not zero, for as long as the account may still be running.
 */
export function unreadAccounts(adSpend, accounts) {
  const read = new Set(accounts.filter(a => a.covered_from).map(a => a.account_ref)), out = new Map();
  for (const r of adSpend) {
    const ref = r.platform === "meta" && !r.daily && r.account_ref && ["coaching", "app"].includes(r.purpose) ? String(r.account_ref).replace(/^act_/, "") : null;
    if (ref && !read.has(ref) && !(out.get(ref) >= r.spent_to)) out.set(ref, r.spent_to);
  }
  return [...out].map(([account_ref, recorded_to]) => ({ account_ref, recorded_to }));
}
/**
 * What those accounts may have spent after their last recorded day: their daily average over the last month or the
 * last three days, whichever is higher, so an ad that was just scaled up is not understated. The spend is still
 * unknown: this only says whether it could matter.
 */
export function openSpend(adSpend, unread, range) {
  return unread.filter(u => u.recorded_to < range.to && daysBetween(u.recorded_to, range.to) <= RUNNING_DAYS).map(u => {
    const next = addDays(u.recorded_to, 1), days = daysBetween(next > range.from ? next : range.from, range.to) + 1;
    const rows = adSpend.filter(r => !r.daily && r.purpose === "coaching" && String(r.account_ref || "").replace(/^act_/, "") === u.account_ref), first = rows.map(r => r.spent_from).sort()[0];
    const daily = over => {
      const since = addDays(u.recorded_to, 1 - over), start = first > since ? first : since;
      const spent = rows.filter(r => r.spent_to >= start).reduce((n, r) => n + r.amount_cents * (daysBetween(r.spent_from > start ? r.spent_from : start, r.spent_to) + 1) / (daysBetween(r.spent_from, r.spent_to) + 1), 0);
      return spent / (daysBetween(start, u.recorded_to) + 1);
    };
    return { ...u, days, cents: rows.length ? Math.round(Math.max(daily(RUNNING_DAYS), daily(3)) * days) : 0 };
  }).filter(u => u.cents > 0);
}
/** The days whose spend is known in full from Meta, or none. */
export function fullyRead(accounts, unread, to) {
  if (!accounts.length || accounts.some(a => !a.covered_from)) return [];
  const running = unread.filter(u => u.recorded_to < to && daysBetween(u.recorded_to, to) <= RUNNING_DAYS).map(u => u.recorded_to);
  const run = { spent_from: accounts.map(a => a.covered_from).sort().at(-1), spent_to: [...accounts.map(a => a.covered_to), ...running].sort()[0] };
  return run.spent_from <= run.spent_to ? [run] : [];
}

/** Results per campaign and per day in a range, from Meta's daily figures only. Null when there are none. */
export function adResults(adSpend, accounts, range) {
  const covered = accounts.filter(a => a.covered_from);
  if (!covered.length || covered.every(a => a.covered_to < range.from || a.covered_from > range.to)) return null;
  const rows = adSpend.filter(a => a.daily && a.day >= range.from && a.day <= range.to);
  // Purchases on days Meta gave no value for: with any of them, the value and the ROAS are a minimum.
  const sum = list => ({ ...Object.fromEntries(METRICS.map(k => [k, list.reduce((n, r) => n + r[k], 0)])), unpriced: list.reduce((n, r) => n + (r.purchase_value_cents ? 0 : r.purchases), 0) });
  const group = (list, key, head) => { const m = new Map(); for (const r of list) { if (!m.has(r[key])) m.set(r[key], []); m.get(r[key]).push(r); } return [...m.values()].map(l => ({ ...head(l.at(-1)), ...sum(l) })); };
  const coaching = rows.filter(r => r.purpose === "coaching");
  const from = covered.map(a => a.covered_from).sort().at(-1), to = covered.map(a => a.covered_to).sort()[0];
  return { from: from > range.from ? from : range.from, to: to < range.to ? to : range.to, total: sum(coaching),
    campaigns: group(rows, "campaign_key", r => ({ campaign: r.campaign, purpose: r.purpose })).sort((a, b) => b.spend_cents - a.spend_cents),
    days: group(coaching, "day", r => ({ day: r.day })).sort((a, b) => b.day.localeCompare(a.day)) };
}

/** Ad-attributed ROAS as Ads Manager shows it: purchase value Meta traced to coaching ads ÷ spend before VAT. */
export function attributedRoas(results, range, unread = []) {
  const none = reason => ({ value: null, basis: "unavailable", reason });
  if (unread.length) return none("The ad account ending in " + unread.map(u => u.account_ref.slice(-4)).join(" and ") + " also ran Athlevo ads in these dates and is not connected yet.");
  if (!results) return none("Needs Meta's daily figures for these dates.");
  if (results.from !== range.from || results.to !== range.to) return none("Meta was read only from " + results.from + " to " + results.to + ".");
  const t = results.total;
  if (!t.net_cents) return none("Nothing was spent on coaching ads in these dates.");
  if (!t.purchases) return none("Meta traced no purchase to an ad in these dates.");
  if (!t.purchase_value_cents) return none("Meta traced " + t.purchases + (t.purchases === 1 ? " purchase" : " purchases") + " but has no value for them.");
  return { value: t.purchase_value_cents / t.net_cents, basis: "actual", at_least: t.unpriced > 0, purchases: t.purchases, unpriced: t.unpriced, cents: t.purchase_value_cents };
}
