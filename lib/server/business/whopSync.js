/*
 * Athlevo Business workspace — reading payments from Whop.
 *
 * Read only: GET requests and nothing else, so this code can never charge, refund or cancel. The list of all
 * payments needs its own key, WHOP_REPORTING_API_KEY, and is off without it. The fee of one payment that is
 * already recorded is read with that key too, or with the coaching key, which can read payments.
 *
 * Whop adds tax on top of the agreed price, so total includes tax. Money arrives as
 * { amount: "2237.76", currency: "php" } in major units; older API versions sent a plain number.
 * The payment shape was checked against the payment messages stored on staging (December 2026).
 * A payment without the expected shape is counted as unreadable and left out, never guessed.
 */
import { coachingBillingConfig, moneyCents } from "../whopCoachingBilling.js";
import { daysBetween, manilaDay } from "./dates.js";
import { namesAlike } from "./review.js";

const PINNED_VERSION = "2026-12-23";   // used when the deployment names no version, so the shape cannot drift
const inPesos = v => !v || typeof v !== "object" || !v.currency || String(v.currency).toLowerCase() === "php";
const money = v => v === "" || (v && typeof v === "object" && (v.amount == null || v.amount === "")) || !inPesos(v) ? null : moneyCents(v);
// Whop lists the sales tax it passes on to the government among a payment's fees. It is tax, not a cost.
const TAX_LINES = new Set(["sales_tax_remittance", "sales_tax_remittance_reversal"]);
const taxOf = p => money(p.tax_amount ?? (p.tax && typeof p.tax === "object" && "behavior" in p.tax ? p.tax.amount : p.tax));
const iso = v => typeof v === "number" ? new Date(v < 1e12 ? v * 1000 : v).toISOString() : v;

export function whopReportingConfig(env = process.env) {
  const cfg = coachingBillingConfig(env);
  return { key: String(env.WHOP_REPORTING_API_KEY || "").trim(), account: cfg.accountId, base: cfg.apiBase, version: cfg.apiVersionDate || PINNED_VERSION, environment: cfg.whopEnvironment };
}
export const whopReportingReady = env => { const c = whopReportingConfig(env); return Boolean(c.key && c.account); };

/**
 * One Whop payment → ledger rows. `refunded` is what is already recorded as returned for it, so a
 * second partial refund adds only the difference.
 */
export function whopPaymentRows(p, { subsByMembership, refunded = 0, today }) {
  const id = p && typeof p.id === "string" ? p.id : null;
  const total = money(p && p.total);
  const day = manilaDay(iso(p && p.paid_at));
  if (!id) return { unreadable: true, rows: [] };
  if (!day) return { rows: [] };                                    // not paid: nothing was received
  if (total == null || String(p.currency || "").toLowerCase() !== "php") return { unreadable: true, rows: [] };
  if (total <= 0) return { rows: [] };                              // the ₱0 start of a free trial
  const membership = p.membership && p.membership.id || p.membership_id || null;
  const sub = membership ? subsByMembership.get(String(membership)) : null;
  const user = p.user || {};
  const given = [p.customer_email, user.email].find(e => typeof e === "string" && e.includes("@"));
  const email = given ? given.trim().toLowerCase() : null;
  const who = {
    client_key: sub ? "a:" + sub.athlete_id : email ? "e:" + email : "n:whop " + String(user.id || id).toLowerCase(),
    athlete_id: sub ? sub.athlete_id : null, client_name: user.name || user.username || email || "Whop customer", client_email: email,
    // Only a payment for a coaching subscription is coaching revenue. Old Athlevo Pro stays apart.
    category: sub ? "coaching" : "other", method: "whop", reference: id
  };
  const tax = taxOf(p);
  const rows = [{ ...who, kind: "payment", occurred_on: day, amount_cents: total, fee_cents: null, tax_cents: tax, dedupe_key: "payment:whop:" + id }];
  const back = money(p.refunded_amount) || 0;
  if (back > refunded) {
    const on = manilaDay(iso(p.refunded_at));
    rows.push({ ...who, kind: "refund", occurred_on: on || today, amount_cents: -(back - refunded), fee_cents: null, tax_cents: null,
      note: on ? null : "Whop gave no refund date: recorded on the day it was found", dedupe_key: `refund:whop:${id}:${back}` });
  }
  return { rows };
}

/**
 * A payment typed by hand that may be this Whop payment under another name, or without Whop's 12% tax.
 * Counting both would double the money, so the founder decides. Two different accounts are two people.
 */
export function whopLookalike(typed, r, used = new Set()) {
  const nets = [r.amount_cents, r.tax_cents == null ? Math.round(r.amount_cents / 1.12) : r.amount_cents - r.tax_cents];
  return typed.filter(e => {
    if (used.has(e.id) || e.kind !== "payment" || !nets.some(n => Math.abs(n - e.amount_cents) <= 100)) return false;
    const same = e.client_key === r.client_key;
    if (!same && e.client_key.startsWith("a:") && r.client_key.startsWith("a:")) return false;
    return Math.abs(daysBetween(e.occurred_on, r.occurred_on)) <= (same || namesAlike(e.client_name, r.client_name) ? 7 : 3);
  }).sort((a, b) => Math.abs(daysBetween(a.occurred_on, r.occurred_on)) - Math.abs(daysBetween(b.occurred_on, r.occurred_on)))[0] || null;
}

export const STORED_EVENTS = Object.freeze(["payment.succeeded", "refund.created", "refund.updated"]);
/**
 * Payments from the messages Whop already sent and Athlevo verified and kept, in the shape the Whop list
 * has. Used while there is no reporting key. A refund arrives as its own message, so the refunds of one
 * payment are added up here. One that names no known payment or amount is counted as unreadable.
 */
export function storedWhopPayments(events) {
  const pays = new Map(), refunds = new Map();
  let unreadable = 0;
  for (const e of [...events].sort((a, b) => String(a.received_at).localeCompare(String(b.received_at)))) {
    const x = e.payload && e.payload.data;
    if (!x || typeof x !== "object" || !x.id) { unreadable++; continue; }
    if (e.event_type === "payment.succeeded") pays.set(String(x.id), x);
    else refunds.set(String(x.id), x);      // a later message about the same refund replaces the earlier one
  }
  const back = new Map();
  for (const r of refunds.values()) {
    if (/fail|cancel|reject|pending|requires/i.test(String(r.status || ""))) continue;    // no money went back, or not yet
    const id = String(r.payment_id || (r.payment && r.payment.id) || ""), cents = r.currency && String(r.currency).toLowerCase() !== "php" ? null : money(r.amount);
    if (!pays.has(id) || cents == null) { unreadable++; continue; }
    const b = back.get(id) || { cents: 0, at: null };
    b.cents += cents; b.at = r.created_at || b.at;
    back.set(id, b);
  }
  const rows = [...pays].map(([id, p]) => { const b = back.get(id); return b && b.cents > (money(p.refunded_amount) || 0) ? { ...p, refunded_amount: b.cents / 100, refunded_at: b.at } : p; });
  return { rows, unreadable };
}

/** Total fee of one payment in pesos without the tax lines, or null when Whop has not reported any yet. */
export function whopFeeTotal(fees) {
  const list = (Array.isArray(fees) ? fees : []).filter(f => !TAX_LINES.has(f && f.origin));
  if (!list.length) return null;
  const cents = list.map(f => f && f.currency && String(f.currency).toLowerCase() !== "php" ? null : money(f && (f.settlement_amount ?? f.amount)));
  if (cents.some(c => c == null)) return null;
  return Math.abs(cents.reduce((a, b) => a + b, 0));
}

/**
 * What Whop kept from one payment, in centavos, or null while that is not certain. It can be written down only
 * once, so the fee lines have to explain the whole difference between what was paid and what is left. When Whop
 * does not say what is left, or it does not add up, the lines count after two days.
 */
export function certainFee(payment, lines, days) {
  const fee = whopFeeTotal(lines), total = money(payment && payment.total), left = money(payment && payment.amount_after_fees);
  if (fee == null) return null;
  if (total != null && left != null && !(money(payment.refunded_amount) > 0)) {
    const kept = total - left, tax = taxOf(payment) || 0;
    if (Math.abs(kept - fee) <= 1 || (tax && Math.abs(kept - tax - fee) <= 1)) return fee;
  }
  return days >= 2 ? fee : null;
}
/** The same from the stored payment message alone, for when Whop refuses the question: paid, minus tax, minus what is left. */
export function messageFee(p) {
  const total = money(p && p.total), left = money(p && p.amount_after_fees), tax = taxOf(p || {});
  if (total == null || left == null || tax == null || String(p.currency || "").toLowerCase() !== "php") return null;
  const fee = total - left - tax;
  return fee > 0 && fee < total / 4 ? fee : null;
}

/** The key that may read the fee of a recorded payment. */
export const whopFeeKey = env => whopReportingConfig(env).key || coachingBillingConfig(env).apiKey || "";

export function makeWhopReader(env = process.env, fetchImpl = globalThis.fetch, key = whopReportingConfig(env).key) {
  const cfg = { ...whopReportingConfig(env), key };
  async function get(path) {
    const headers = { Authorization: `Bearer ${cfg.key}`, Accept: "application/json" };
    if (cfg.version) headers["Api-Version-Date"] = cfg.version;
    const r = await fetchImpl(cfg.base + path, { method: "GET", headers, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw Object.assign(new Error("Whop answered " + r.status), { status: r.status });
    return r.json();
  }
  return {
    /** Every payment, newest pages first, up to `maxPages` of 100. `complete` says whether that was all. */
    async payments(maxPages = 10) {
      const out = [];
      let after = null;
      for (let i = 0; i < maxPages; i++) {
        const d = await get(`/payments?account_id=${encodeURIComponent(cfg.account)}&first=100${after ? "&after=" + encodeURIComponent(after) : ""}`);
        if (!d || !Array.isArray(d.data)) throw new Error("Whop's answer was not a list of payments");
        // Another account's payment never counts, even if Whop ever ignores the filter.
        out.push(...d.data.filter(p => !(p && p.account_id) || p.account_id === cfg.account));
        const page = d.page_info || {};
        if (!page.has_next_page || !page.end_cursor) return { rows: out, complete: true };
        after = page.end_cursor;
      }
      return { rows: out, complete: false };
    },
    async payment(id) { return get(`/payments/${encodeURIComponent(id)}`); },
    async fees(id) { const d = await get(`/payments/${encodeURIComponent(id)}/fees?first=100`); return d && d.data; }
  };
}
