// The payment monitor (watchPayments): one Whop payment must stand for exactly one paid coaching period.
import { watchPayments } from "../lib/server/checkoutWatch.js";
let pass = 0, fail = 0;
const check = (name, ok) => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} — ${name}`); };
const DAY = 86400000, now = Date.parse("2027-01-02T00:00:00Z"), paidAt = now - 8 * 3600000, A = "5c000000-0000-4000-8000-000000000001";
async function run(periods) {
  const mail = [], log = [console.log, console.error];
  const rows = path => path.startsWith("coaching_enrollments") ? (path.includes("source=eq.whop") ? periods : [])
    : path.startsWith("coach_athlete_assignments") || path.startsWith("biz_ledger?dedupe_key") ? [{ id: "1" }]
    : path.startsWith("coaching_subscriptions?or=") ? [{ athlete_id: A, kind: "trial", status: "active", billing_period: "quarterly", whop_membership_id: "mem_new", current_period_end: new Date(paidAt + 90 * DAY).toISOString(), cancel_at_period_end: false, first_paid_at: new Date(paidAt).toISOString() }]
    : [];
  const db = { configured: true, read: async p => ({ ok: true, rows: rows(p) }), write: async () => ({ ok: true, rows: [] }), rpc: async () => null, adminUser: async () => ({ email: "athlete@example.com" }) };
  const whop = { listPayments: async () => ({ data: [{ id: "pay_1", status: "paid", substatus: "succeeded", total: 4599, paid_at: new Date(paidAt).toISOString(), membership_id: "mem_new" }], page_info: {} }) };
  console.log = console.error = () => {};
  try { const r = await watchPayments({ cfg: { apiKey: "k" }, whop, db, env: { SIGNUP_ALERT_EMAIL: "owner@example.com" }, sendEmail: async m => { mail.push(m.subject); return "sent"; }, nowMs: now }); return { ok: r.ok, mail }; }
  finally { [console.log, console.error] = log; }
}
const paid = { period_start: "2027-01-01", source_ref: "mem_new:2027-01-01" };
let r = await run([paid]);
check("one payment and one paid period: all is well", r.ok && /payment received and coaching started/.test(r.mail[0]));
r = await run([{ period_start: "2027-01-01", source_ref: "mem_old:trial" }, paid]);
check("a card trial paid on the day it began is not a second paid period", r.ok && r.mail.length === 1 && /coaching started/.test(r.mail[0]));
r = await run([paid, { ...paid, source_ref: "mem_new:again" }]);
check("the same paid period recorded twice is reported", !r.ok && /something is missing/.test(r.mail[0]));
r = await run([{ period_start: "2027-01-01", source_ref: "mem_old:trial" }]);
check("a payment with only the trial recorded is reported", !r.ok && /something is missing/.test(r.mail[0]));
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
