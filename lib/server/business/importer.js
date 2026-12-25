/*
 * Athlevo Business workspace — checking spreadsheet rows before anything is recorded (pure, no I/O).
 *
 * The page sends the rows of a file with their columns already named. Each row comes back as:
 *   new        will be recorded
 *   duplicate  already recorded (or repeated in the file): never recorded again
 *   possible   looks like a record that exists: recorded only if the founder ticks it
 *   conflict   contradicts a record that exists: not recorded, the file or the record must be corrected
 *   error      cannot be read: not recorded
 *   review     advertising for a campaign the founder has not confirmed yet: not recorded
 *   excluded   advertising for a campaign of another business: not recorded
 * The same function runs for the preview and again when the import is confirmed, against the records
 * as they are at that moment, and the database refuses a repeated dedupe_key on top of that.
 */
import { addDays, addMonths, daysBetween, isDay } from "./dates.js";

export const MAX_ROWS = 2000;
export const IMPORT_KINDS = Object.freeze(["payments", "periods", "ad_spend"]);
const NEAR_DAYS = 3;

const text = (v, max) => {
  if (v == null) return null;
  const t = String(v).replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : null;
};
export const normName = v => String(v || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
export const normEmail = v => { const e = String(v || "").trim().toLowerCase(); return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) && e.length <= 254 ? e : null; };
const normRef = v => String(v || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** "₱1,999.00", "1999", "(500)", "-500" → centavos. Anything else → null, never a guess. */
export function parseMoney(v) {
  if (typeof v === "number") return Number.isFinite(v) ? Math.round(v * 100) : null;
  let s = String(v == null ? "" : v).trim();
  if (!s) return null;
  let sign = 1;
  if (/^\(.*\)$/.test(s)) { sign = -1; s = s.slice(1, -1); }
  s = s.replace(/^(-?)\s*(?:₱|php|p)\s*/i, "$1").replace(/\s*php$/i, "").trim();
  if (s.startsWith("-")) { sign = -sign; s = s.slice(1).trim(); }
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(s)) return null;
  return sign * Math.round(Number(s.replace(/,/g, "")) * 100);
}

/**
 * A calendar day, or { ambiguous: true } for 03/04/2026 when nobody said which part is the month.
 * Also reads "Mar 4, 2026", "4 March 2026", a timestamp's day, and spreadsheet day numbers.
 */
export function parseDay(v, order) {
  if (v == null || v === "") return null;
  if (typeof v === "number" || /^\d{5}(\.\d+)?$/.test(String(v).trim())) {
    const n = Math.floor(Number(v));
    return n > 30000 && n < 80000 ? new Date(Date.UTC(1899, 11, 30) + n * 86400000).toISOString().slice(0, 10) : null;
  }
  const s = String(v).trim();
  const make = (y, m, d) => { const k = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`; return isDay(k) ? k : null; };
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ].*)?$/.exec(s);
  if (m) return make(m[1], +m[2], +m[3]);
  m = /^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})/.exec(s);
  if (m && MONTHS.includes(m[1].slice(0, 3).toLowerCase())) return make(m[3], MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1, +m[2]);
  m = /^(\d{1,2})[\s-]+([A-Za-z]{3,9})\.?,?[\s-]+(\d{4})/.exec(s);
  if (m && MONTHS.includes(m[2].slice(0, 3).toLowerCase())) return make(m[3], MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1, +m[1]);
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?:\s.*)?$/.exec(s);
  if (m) {
    const a = +m[1], b = +m[2];
    if (a === b) return make(m[3], a, b);
    if (a > 12) return make(m[3], b, a);
    if (b > 12) return make(m[3], a, b);
    if (order === "mdy") return make(m[3], a, b);
    if (order === "dmy") return make(m[3], b, a);
    return { ambiguous: true };
  }
  return null;
}

const BILLING = { weekly: "weekly", week: "weekly", "1 week": "weekly", "7 days": "weekly", monthly: "monthly", month: "monthly", "1 month": "monthly", "30 days": "monthly",
  quarterly: "quarterly", quarter: "quarterly", "3 months": "quarterly", "3 month": "quarterly", "90 days": "quarterly", other: "other", custom: "other" };
const yes = v => /^(y|yes|true|1|trial|free)$/i.test(String(v || "").trim());

/**
 * Who a row is about. An account is matched by exact email, or by a name the founder has already
 * linked by hand. A name alone never picks an account.
 */
export function makeClientResolver({ athletesByEmail = new Map(), linkedNames = new Map(), rows = [] }) {
  const emailsOfName = new Map();
  for (const r of rows) {
    const e = normEmail(r.client_email), n = normName(r.client_name);
    if (e && n) { if (!emailsOfName.has(n)) emailsOfName.set(n, new Set()); emailsOfName.get(n).add(e); }
  }
  return (name, email) => {
    const e = normEmail(email), n = normName(name);
    if (!e && !n) return null;
    // The same file gives this name's email on another row.
    const known = !e && emailsOfName.has(n) && emailsOfName.get(n).size === 1 ? [...emailsOfName.get(n)][0] : e;
    const athlete = known && athletesByEmail.get(known) || (!known && linkedNames.get(n)) || null;
    return { ident: e || n, client_key: athlete ? "a:" + athlete : known ? "e:" + known : "n:" + n, athlete_id: athlete, client_name: text(name, 160) || known, client_email: known };
  };
}

function amountOf(row, field, errors, label, { required = true, positive = true } = {}) {
  if (row[field] == null || String(row[field]).trim() === "") { if (required) errors.push(label + " is missing"); return null; }
  const c = parseMoney(row[field]);
  if (c == null) { errors.push(`${label} "${text(row[field], 40)}" is not an amount`); return null; }
  if (Math.abs(c) > 100000000) { errors.push(label + " is above ₱1,000,000: check it"); return null; }
  if (positive && c < 0) { errors.push(label + " is negative"); return null; }
  return c;
}
function dayOf(row, field, order, errors, label, required = true) {
  if (row[field] == null || String(row[field]).trim() === "") { if (required) errors.push(label + " is missing"); return null; }
  const d = parseDay(row[field], order);
  if (d && d.ambiguous) { errors.push(`${label} "${text(row[field], 40)}" could be day/month or month/day: choose the date format`); return null; }
  if (!d) { errors.push(`${label} "${text(row[field], 40)}" is not a date`); return null; }
  return d;
}
function currencyOk(row, errors) {
  const c = String(row.currency || "").trim().toUpperCase();
  if (c && c !== "PHP" && c !== "₱") errors.push(`Currency ${text(c, 10)} is not supported: convert it to PHP first`);
}
const sameName = (record, who) => Boolean(normName(who.client_name)) && normName(record.client_name) === normName(who.client_name);
const near = (a, b) => Math.abs(daysBetween(a, b)) <= NEAR_DAYS;

/* ── Payments ────────────────────────────────────────────────────────────── */

function preparePayments(rows, { order, today, resolve, known }) {
  const keys = new Set(known.keys);
  const seen = known.events.map(e => ({ ...e, refs: (e.refs || [e.reference]).filter(Boolean).map(normRef).filter(r => r.length >= 6) }));
  const count = new Map();
  return rows.map((row, i) => {
    const errors = [], notes = [];
    const who = resolve(row.client_name, row.client_email);
    if (!who) errors.push("No client name or email");
    if (row.client_email && String(row.client_email).trim() && !normEmail(row.client_email)) errors.push("The email is not valid");
    currencyOk(row, errors);
    const day = dayOf(row, "date", order, errors, "Date");
    if (day && day > today) errors.push("The date is in the future");
    const raw = amountOf(row, "amount", errors, "Amount", { positive: false });
    const type = String(row.type || "").trim().toLowerCase();
    if (type && !/^(payment|paid|refund|refunded)$/.test(type)) errors.push(`Type "${text(type, 30)}" must be payment or refund`);
    if (raw === 0) errors.push("The amount is zero");
    const kind = /^refund/.test(type) || (!type && raw < 0) ? "refund" : "payment";
    if (/^pa/.test(type) && raw < 0) errors.push("A payment cannot be negative: mark it as a refund");
    const fee = amountOf(row, "fee", errors, "Fee", { required: false });
    const tax = amountOf(row, "tax", errors, "Tax", { required: false });
    if (raw != null && tax != null && tax >= Math.abs(raw) && raw !== 0) errors.push("The tax is as large as the payment");
    const cat = String(row.category || "coaching").trim().toLowerCase();
    const category = /^(coaching|plan)$/.test(cat) ? "coaching" : /pro|app/.test(cat) ? "app_pro" : "other";
    if (errors.length) return { row: i, status: "error", messages: errors };

    const amount = kind === "refund" ? -Math.abs(raw) : raw;
    const reference = text(row.reference, 160), ref = normRef(reference);
    const strong = ref.length >= 6;
    const value = { kind, occurred_on: day, amount_cents: amount, fee_cents: fee, tax_cents: tax == null ? null : kind === "refund" ? -tax : tax, category, method: text(row.method, 40), reference, note: text(row.note, 500),
      client_key: who.client_key, athlete_id: who.athlete_id, client_name: who.client_name, client_email: who.client_email };
    const base = strong ? `${kind}:ref:${ref}:${who.ident}` : `${kind}:${day}:${amount}:${who.ident}`;
    const n = (count.get(base) || 0) + 1;
    count.set(base, n);
    value.dedupe_key = base + (n > 1 ? "#" + n : "");
    let status = "new";
    const same = seen.filter(e => e.kind === kind);
    const byRef = strong ? same.filter(e => e.refs.includes(ref)) : [];
    if (keys.has(value.dedupe_key)) { status = "duplicate"; notes.push("Already recorded"); }
    else if (byRef.some(e => e.amount_cents === amount)) { status = "duplicate"; notes.push("This reference is already recorded with the same amount"); }
    else if (byRef.some(e => e.client_key === who.client_key)) { status = "conflict"; notes.push("This reference is recorded for the same client with a different amount"); }
    else if (byRef.length) { status = "possible"; notes.push("This reference is recorded for another client"); }
    else {
      const close = same.filter(e => e.amount_cents === amount && near(e.occurred_on, day));
      const twin = close.find(e => e.client_key === who.client_key);
      const named = !twin && close.find(e => sameName(e, who));
      // Two references that differ are two payments, unless one record came without a reference.
      if (twin && twin.source === "website") { status = "duplicate"; notes.push("Already recorded from the website on " + twin.occurred_on); }
      else if (twin && !(strong && twin.refs.length)) { status = "possible"; notes.push(`Same client and amount as a payment on ${twin.occurred_on}`); }
      else if (named && !(strong && named.refs.length)) { status = "possible"; notes.push(`Same name and amount as a payment on ${named.occurred_on}`); }
    }
    if (!who.athlete_id) notes.push("No athlete account with this email");
    seen.push({ ...value, refs: strong ? [ref] : [], source: "file" });
    return { row: i, status, messages: notes, value };
  });
}

/* ── Subscription periods ────────────────────────────────────────────────── */

function preparePeriods(rows, { order, resolve, known }) {
  const keys = new Set(known.keys);
  const seen = known.periods.slice();
  return rows.map((row, i) => {
    const errors = [], notes = [];
    const who = resolve(row.client_name, row.client_email);
    if (!who) errors.push("No client name or email");
    if (row.client_email && String(row.client_email).trim() && !normEmail(row.client_email)) errors.push("The email is not valid");
    currencyOk(row, errors);
    const billing = BILLING[String(row.billing_period || "").trim().toLowerCase()];
    if (!billing) errors.push(row.billing_period ? `Billing period "${text(row.billing_period, 30)}" must be weekly, monthly, quarterly or other` : "Billing period is missing");
    const trial = yes(row.trial);
    const price = amountOf(row, "price", errors, "Agreed price", { required: !trial });
    if (!trial && price === 0) errors.push("A paid period needs its agreed price. Mark it as a trial if it was free");
    const start = dayOf(row, "period_start", order, errors, "Start date");
    let end = dayOf(row, "period_end", order, errors, "End date", billing === "other");
    if (errors.length) return { row: i, status: "error", messages: errors };
    if (!end) {
      end = billing === "weekly" ? addDays(start, 6) : addDays(addMonths(start, billing === "monthly" ? 1 : 3), -1);
      notes.push("End date worked out from the billing period: " + end);
    }
    if (end < start) return { row: i, status: "error", messages: ["The end date is before the start date"] };
    const days = daysBetween(start, end) + 1;
    const usual = { weekly: [6, 9], monthly: [27, 33], quarterly: [84, 96] }[billing];
    if (!trial && usual && (days < usual[0] || days > usual[1])) return { row: i, status: "error", messages: [`${days} days is not a ${billing} period. Use "other", or one row per billing period`] };
    const cancelled = /^(cancel|not[ _]renew|stopped|ended|left)/i.test(String(row.outcome || "").trim());
    const value = { client_key: who.client_key, athlete_id: who.athlete_id, client_name: who.client_name, client_email: who.client_email,
      tier: text(row.plan, 40), billing_period: billing, price_cents: trial ? 0 : price, period_start: start, period_end: end, is_trial: trial,
      renewal_status: cancelled ? "not_renewing" : null, non_renewal_reason: cancelled ? text(row.reason, 60) : null, note: text(row.note, 500),
      dedupe_key: `period:${who.ident}:${start}:${end}:${trial ? "trial" : "paid"}` };
    let status = "new";
    const overlapping = seen.filter(p => Boolean(p.is_trial) === trial && p.period_start <= end && p.period_end >= start &&
      daysBetween(p.period_start > start ? p.period_start : start, p.period_end < end ? p.period_end : end) + 1 > NEAR_DAYS);
    const clash = overlapping.find(p => p.client_key === who.client_key), named = !clash && overlapping.find(p => sameName(p, who));
    if (keys.has(value.dedupe_key)) { status = "duplicate"; notes.push("Already recorded"); }
    else if (clash && near(clash.period_start, start) && near(clash.period_end, end) && Number(clash.price_cents) === value.price_cents) {
      status = "duplicate"; notes.push(clash.origin === "enrollment" ? "Already recorded in Coach Studio" : clash.origin === "file" ? "Repeated in this file" : "Already recorded");
    } else if (clash) { status = "conflict"; notes.push(`Overlaps ${clash.period_start} to ${clash.period_end}${clash.origin === "enrollment" ? " recorded in Coach Studio, which is kept" : ""}`); }
    else if (named) { status = "possible"; notes.push(`Someone with the same name is recorded for ${named.period_start} to ${named.period_end}`); }
    if (!who.athlete_id) notes.push("No athlete account with this email");
    if (status === "new" || status === "possible") seen.push({ ...value, origin: "file" });
    return { row: i, status, messages: notes, value };
  });
}

/* ── Advertising spend ───────────────────────────────────────────────────── */

/** Meta reports spend before the 12% VAT it charges in the Philippines. */
export const AD_VAT = 0.12;
function prepareAdSpend(rows, { order, today, known, decisions = new Map(), vat = false }) {
  const keys = new Set(known.keys);
  const seen = known.spend.map(s => ({ ...s, id_: s.campaign_key }));
  const count = new Map();
  return rows.map((row, i) => {
    const errors = [], notes = [];
    currencyOk(row, errors);
    const campaign = text(row.campaign, 300);
    if (!campaign) errors.push("No campaign name (a totals row is left out on purpose)");
    const from = dayOf(row, "date", order, errors, "Date");
    const to = dayOf(row, "date_to", order, errors, "End date", false) || from;
    const shown = amountOf(row, "amount", errors, "Amount spent"), amount = vat && shown ? Math.round(shown * (1 + AD_VAT)) : shown;
    if (from && to < from) errors.push("The end date is before the start date");
    if (to && to > today) errors.push("The date is in the future: export finished days only");
    if (errors.length) return { row: i, status: "error", messages: errors };
    if (amount === 0) return { row: i, status: "duplicate", messages: ["No spend on this row"] };
    // Meta ids are digits. A spreadsheet may have rounded a long one (5.25E+13): then the name is used.
    const rawRef = text(row.campaign_id, 60), campaign_ref = rawRef && /^\d{5,}$/.test(rawRef) ? rawRef : null;
    const account_ref = text(row.account, 60);
    const id_ = campaignId(campaign_ref, account_ref, campaign), purpose = decisions.get(id_);
    const who = { campaign_key: id_, campaign, account_ref, amount_cents: amount };
    if (purpose === "not_athlevo") return { row: i, status: "excluded", messages: ["Another business: left out"], campaign: who };
    if (!purpose) return { row: i, status: "review", messages: ["Confirm this campaign first"], campaign: who };
    const base = `ad:${id_}:${from}:${to}`.slice(0, 560);
    const n = (count.get(base) || 0) + 1;
    count.set(base, n);
    const value = { spent_from: from, spent_to: to, platform: (text(row.platform, 40) || "meta").toLowerCase(), account_ref, campaign, campaign_key: id_, campaign_ref, amount_cents: amount, dedupe_key: base + (n > 1 ? "#" + n : "") };
    let status = "new";
    const exact = seen.filter(s => s.id_ === id_ && s.spent_from === from && s.spent_to === to);
    if (keys.has(value.dedupe_key)) {
      const prior = exact.find(s => s.dedupe_key === value.dedupe_key);
      if (prior && Number(prior.amount_cents) !== amount) { status = "conflict"; notes.push("Recorded before with a different amount. Undo that import first if this one is right"); }
      else { status = "duplicate"; notes.push("Already recorded"); }
    } else if (exact.length) {
      if (campaign_ref) { status = "duplicate"; notes.push("Repeated in this file"); }
      else { status = "possible"; notes.push("Another campaign with the same name and dates. Tick it only if they are two campaigns"); }
    } else {
      const clash = seen.find(s => s.id_ === id_ && s.spent_from <= to && s.spent_to >= from);
      if (clash) { status = "conflict"; notes.push(`This campaign's spend is already recorded for ${clash.spent_from} to ${clash.spent_to}`); }
    }
    if (status === "new" || status === "possible") seen.push({ ...value, id_ });
    return { row: i, status, messages: notes, value, campaign: who };
  });
}
/** One campaign: Meta's id when the file has it, otherwise the ad account and the exact name. */
function campaignId(ref, account, name) { return ref ? "id" + ref : (normName(account) || "-") + "/" + String(name || "").trim().toLowerCase(); }

/* ── Entry point ─────────────────────────────────────────────────────────── */

export function prepareImport(kind, rows, ctx) {
  const list = Array.isArray(rows) ? rows.map(r => r && typeof r === "object" ? r : {}) : [];
  const run = { payments: preparePayments, periods: preparePeriods, ad_spend: prepareAdSpend }[kind];
  if (!run) throw new Error("unknown import kind");
  const resolve = ctx.resolve || makeClientResolver({ athletesByEmail: ctx.athletesByEmail, linkedNames: ctx.linkedNames, rows: list });
  const results = run(list, { ...ctx, resolve });
  const counts = { new: 0, duplicate: 0, possible: 0, conflict: 0, error: 0, review: 0, excluded: 0 };
  const cents = { new: 0, duplicate: 0, possible: 0, conflict: 0, review: 0, excluded: 0 };
  for (const r of results) {
    counts[r.status]++;
    if (r.value) cents[r.status] += r.value.amount_cents ?? r.value.price_cents ?? 0;
    else if (r.campaign) cents[r.status] += r.campaign.amount_cents;
  }
  // Every campaign in the file with its spend, for the founder to confirm or leave out.
  const campaigns = new Map();
  for (const { campaign: c } of results) if (c) {
    if (!campaigns.has(c.campaign_key)) campaigns.set(c.campaign_key, { ...c, amount_cents: 0, purpose: (ctx.decisions && ctx.decisions.get(c.campaign_key)) || null });
    campaigns.get(c.campaign_key).amount_cents += c.amount_cents;
  }
  return { results, counts, cents, total: list.length, campaigns: [...campaigns.values()] };
}

/** The rows to record: everything new, plus the "possible" rows the founder ticked. */
export function rowsToRecord(results, keep) {
  const ticked = new Set((Array.isArray(keep) ? keep : []).map(Number));
  return results.filter(r => r.status === "new" || (r.status === "possible" && ticked.has(r.row))).map(r => r.value);
}
