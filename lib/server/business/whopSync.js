/*
 * Athlevo Business workspace — reading payments from Whop.
 *
 * Read only: two GET requests (payments, and the fees of one payment). It has its own key,
 * WHOP_REPORTING_API_KEY, created in Whop with permission to read payments and nothing else, so the
 * key that manages subscriptions is never used here and this code can never charge, refund or cancel.
 * Without the key the import is simply off.
 *
 * Whop adds tax on top of the agreed price, so total includes tax. Amounts arrive in pesos.
 * The field names follow Whop's documentation; a payment that does not have the expected shape is
 * counted as unreadable and left out, never recorded with a guessed amount.
 */
import { coachingBillingConfig } from "../whopCoachingBilling.js";
import { manilaDay } from "./dates.js";

const money = v => v == null || v === "" || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 100);
const iso = v => typeof v === "number" ? new Date(v < 1e12 ? v * 1000 : v).toISOString() : v;

export function whopReportingConfig(env = process.env) {
  const cfg = coachingBillingConfig(env);
  return { key: String(env.WHOP_REPORTING_API_KEY || "").trim(), account: cfg.accountId, base: cfg.apiBase, version: cfg.apiVersionDate, environment: cfg.whopEnvironment };
}
export const whopReportingReady = env => { const c = whopReportingConfig(env); return Boolean(c.key && c.account); };

/**
 * One Whop payment → ledger rows. `refunded` is what is already recorded as returned for it, so a
 * second partial refund adds only the difference.
 */
export function whopPaymentRows(p, { subsByMembership, refunded = 0, today }) {
  const id = p && typeof p.id === "string" ? p.id : null;
  const total = money(p && (p.total ?? p.amount_charged));
  const day = manilaDay(iso(p && p.paid_at));
  if (!id) return { unreadable: true, rows: [] };
  if (!day) return { rows: [] };                                    // not paid: nothing was received
  if (total == null || String(p.currency || "").toLowerCase() !== "php") return { unreadable: true, rows: [] };
  if (total <= 0) return { rows: [] };                              // the ₱0 start of a free trial
  const membership = p.membership && p.membership.id || p.membership_id || null;
  const sub = membership ? subsByMembership.get(String(membership)) : null;
  const user = p.user || {};
  const email = typeof user.email === "string" && user.email.includes("@") ? user.email.trim().toLowerCase() : null;
  const who = {
    client_key: sub ? "a:" + sub.athlete_id : email ? "e:" + email : "n:whop " + String(user.id || id).toLowerCase(),
    athlete_id: sub ? sub.athlete_id : null, client_name: user.name || user.username || email || "Whop customer", client_email: email,
    // Only a payment for a coaching subscription is coaching revenue. Old Athlevo Pro stays apart.
    category: sub ? "coaching" : "other", method: "whop", reference: id
  };
  const tax = money(p.tax_amount ?? (typeof p.tax === "object" ? null : p.tax));
  const rows = [{ ...who, kind: "payment", occurred_on: day, amount_cents: total, fee_cents: null, tax_cents: tax, dedupe_key: "payment:whop:" + id }];
  const back = money(p.refunded_amount) || 0;
  if (back > refunded) {
    const on = manilaDay(iso(p.refunded_at));
    rows.push({ ...who, kind: "refund", occurred_on: on || today, amount_cents: -(back - refunded), fee_cents: null, tax_cents: null,
      note: on ? null : "Whop gave no refund date: recorded on the day it was found", dedupe_key: `refund:whop:${id}:${back}` });
  }
  return { rows };
}

/** Total fee of one payment, or null when Whop has not reported any yet. */
export function whopFeeTotal(fees) {
  const list = Array.isArray(fees) ? fees : [];
  if (!list.length) return null;
  const cents = list.map(f => money(f && f.amount));
  if (cents.some(c => c == null) || list.some(f => f.currency && String(f.currency).toLowerCase() !== "php")) return null;
  return cents.reduce((a, b) => a + Math.abs(b), 0);
}

export function makeWhopReader(env = process.env, fetchImpl = globalThis.fetch) {
  const cfg = whopReportingConfig(env);
  async function get(path) {
    const headers = { Authorization: `Bearer ${cfg.key}`, Accept: "application/json" };
    if (cfg.version) headers["Api-Version-Date"] = cfg.version;
    const r = await fetchImpl(cfg.base + path, { method: "GET", headers });
    if (!r.ok) throw Object.assign(new Error("Whop answered " + r.status), { status: r.status });
    return r.json();
  }
  return {
    /** Every payment, newest pages first, up to `maxPages` of 100. `complete` says whether that was all. */
    async payments(maxPages = 10) {
      const out = [];
      let after = null;
      for (let i = 0; i < maxPages; i++) {
        const d = await get(`/payments?company_id=${encodeURIComponent(cfg.account)}&first=100${after ? "&after=" + encodeURIComponent(after) : ""}`);
        if (!d || !Array.isArray(d.data)) throw new Error("Whop's answer was not a list of payments");
        out.push(...d.data);
        const page = d.page_info || {};
        if (!page.has_next_page || !page.end_cursor) return { rows: out, complete: true };
        after = page.end_cursor;
      }
      return { rows: out, complete: false };
    },
    async fees(id) { const d = await get(`/payments/${encodeURIComponent(id)}/fees?first=100`); return d && d.data; }
  };
}
