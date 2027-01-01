/*
 * Whop coaching billing: database behaviour, run against a real (in-memory) PostgreSQL.
 *
 * Applies the existing Coach Studio phase 1 migration and the new Whop billing migration to an
 * empty database with minimal Supabase stand-ins (tests/fixtures/whop-billing-db-stubs.sql), then
 * drives the SQL functions the webhook calls through every lifecycle the requirements name:
 * trial start, duplicates, retries, out-of-order delivery, 48-hour reminders, cancelling during the
 * trial, conversion, cancelling after payment, failed payments, refunds, and legacy protection.
 *
 * Needs PGlite (PostgreSQL compiled to WebAssembly). It is not a project dependency:
 *   PGLITE_DIR=/path/to/a/folder/with/node_modules/@electric-sql/pglite node tests/whop-coaching-billing-db.test.mjs
 * Without it the test reports SKIP and exits 0.
 */
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
let PGlite;
try {
  const base = process.env.PGLITE_DIR ? join(process.env.PGLITE_DIR, "package.json") : join(ROOT, "package.json");
  const req = createRequire(base);
  const entry = req.resolve("@electric-sql/pglite");
  ({ PGlite } = await import(pathToFileURL(entry).href));
} catch {
  console.log("SKIP whop-coaching-billing-db: @electric-sql/pglite not available (set PGLITE_DIR)");
  process.exit(0);
}

const db = new PGlite();
const sql = (q, p) => db.query(q, p);
const one = async (q, p) => (await db.query(q, p)).rows[0];
const read = f => readFileSync(join(ROOT, f), "utf8");

let passed = 0;
const failures = [];
async function test(name, fn) {
  try { await fn(); passed++; console.log("  ok  " + name); }
  catch (e) { failures.push(name); console.log("  FAIL " + name + "\n       " + (e && e.message)); }
}
async function rejects(q, p, pattern) {
  let err = null;
  try { await db.query(q, p); } catch (e) { err = e; }
  assert.ok(err, "expected an error");
  if (pattern) assert.match(String(err.message), pattern);
}

async function rejectsExec(text, pattern) {
  let err = null;
  try { await db.exec(text); } catch (e) { err = e; }
  await db.exec("rollback");
  assert.ok(err, "expected an error"); assert.match(String(err.message), pattern);
}

// ── Schema ──────────────────────────────────────────────────────────────────
await db.exec(read("tests/fixtures/whop-billing-db-stubs.sql"));
await db.exec(read("db/coach-studio/20261216000100_coach_studio_phase1.sql"));

// Accounts that exist BEFORE the billing migration (Athlevo's current athletes).
const L1 = "11111111-1111-4111-8111-111111111111"; // coached manually, Guided, Pro history
const L2 = "22222222-2222-4222-8222-222222222222"; // plain existing app user
const COACH = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
await sql(`insert into auth.users (id, email, created_at) values
  ($1, 'legacy1@test', now() - interval '200 days'),
  ($2, 'legacy2@test', now() - interval '30 days'),
  ($3, 'coach@test',   now() - interval '300 days')`, [L1, L2, COACH]);
await sql(`insert into public.profiles (id, role, full_name) values ($1,'athlete','Legacy One'),($2,'athlete','Legacy Two'),($3,'coach','Coach Dean')`, [L1, L2, COACH]);
await sql(`insert into public.coach_athlete_assignments (coach_id, athlete_id, status, permission_level) values ($1, $2, 'active', 'read_write')`, [COACH, L1]);
await sql(`insert into public.coaching_enrollments (athlete_id, tier, billing_period, price_cents, period_start, period_end, is_legacy_pricing, legacy_arrangement)
           values ($1, 'guided', 'monthly', 299700, current_date - 10, current_date + 20, true, 'guided_2997')`, [L1]);
await sql(`insert into public.subscriptions (user_id, plan_id, status, provider, provider_subscription_id) values ($1, 'performance', 'active', 'whop', 'mem_LEGACYPRO')`, [L1]);
await sql(`insert into public.payment_transactions (user_id, provider, amount_cents, status) values ($1, 'gcash_manual', 299700, 'paid')`, [L1]);

async function legacySnapshot() {
  const parts = await Promise.all([
    sql(`select * from public.subscriptions order by id`),
    sql(`select * from public.payment_transactions order by id`),
    sql(`select * from public.coaching_enrollments where athlete_id in ($1,$2) order by id`, [L1, L2]),
    sql(`select * from public.coach_athlete_assignments where athlete_id in ($1,$2) order by id`, [L1, L2]),
    sql(`select athlete_id, billing_mode, legacy_protected, source from public.athlete_billing_accounts where athlete_id in ($1,$2) order by athlete_id`, [L1, L2])
  ]);
  return JSON.stringify(parts.map(p => p.rows));
}

const MIGRATION = read("db/whop-billing/20261218000100_whop_coaching_billing.sql");
await db.exec(MIGRATION);
const SNAPSHOT_AFTER_MIGRATION = await legacySnapshot();

// Accounts created AFTER the migration (new Messenger leads).
const N = {};
for (const k of ["a", "b", "c", "d", "e", "f", "g", "h"]) {
  const r = await one(`insert into auth.users (email, created_at) values ($1, now() + interval '1 minute') returning id`, [`new-${k}@test`]);
  N[k] = r.id;
}

let inviteSeq = 0;
async function invite(tier = "plan", opts = {}) {
  inviteSeq++;
  const code = `TESTINVITECODE${String(inviteSeq).padStart(8, "0")}`;
  await sql(`insert into public.coaching_trial_invites (code, coach_id, created_by, recommended_tier, expires_at, status, revoked_at)
             values ($1, $2, $2, $3, $4, $5, $6)`,
    [code, COACH, tier, opts.expiresAt || new Date(Date.now() + 14 * 864e5).toISOString(), opts.status || "active", opts.status === "revoked" ? new Date().toISOString() : null]);
  return code;
}
const redeem = async (code, athlete, tier, now) =>
  (await one(`select public.athlevo_redeem_trial_invite($1, $2, $3, coalesce($4::timestamptz, now())) as r`, [code, athlete, tier, now || null])).r;

let hook = 0;
const T0 = Date.parse("2027-01-04T02:00:00Z"); // a fixed "now" for lifecycle tests
const iso = ms => new Date(ms).toISOString();
const DAY = 864e5;
async function apply(type, { membership, payment, id, now } = {}) {
  const webhook_id = id || `msg_test_${++hook}`;
  const ev = { webhook_id, event_type: type, membership: membership || null, payment: payment || null, payload: { type } };
  const r = await one(`select public.athlevo_apply_whop_coaching_event($1::jsonb, $2::timestamptz) as r`, [JSON.stringify(ev), iso(now || T0)]);
  return Object.assign({ webhook_id }, r.r);
}
const sub = async athlete => one(`select * from public.coaching_subscriptions where athlete_id = $1 order by created_at desc limit 1`, [athlete]);
const enrollments = async athlete => (await sql(`select * from public.coaching_enrollments where athlete_id = $1 order by period_start, created_at`, [athlete])).rows;
const assignment = async athlete => one(`select * from public.coach_athlete_assignments where athlete_id = $1 order by created_at desc limit 1`, [athlete]);
const actions = async athlete => (await sql(`select rule_key from public.coach_studio_actions where athlete_id = $1 order by rule_key`, [athlete])).rows.map(r => r.rule_key);

function trialMembership(ref, id, extra = {}) {
  return Object.assign({
    id, status: "trialing", cancel_at_period_end: false, checkout_ref: ref, variant_id: "plan_SANDBOXPLAN",
    current_period_start: iso(T0), current_period_end: iso(T0 + 7 * DAY), updated_at: iso(T0), user_id: "user_x", member_id: "mber_x"
  }, extra);
}
async function startTrial(athlete, tier = "plan", mid) {
  const code = await invite(tier);
  const r = await redeem(code, athlete, tier);
  assert.equal(r.state, "ok", "redeem " + JSON.stringify(r));
  const res = await apply("membership.activated", { membership: trialMembership(r.checkout_ref, mid) });
  assert.equal(res.status, "trialing");
  return r;
}

console.log("Whop coaching billing (database)");

// ── Legacy protection ───────────────────────────────────────────────────────
await test("every existing account is backfilled as legacy_manual and protected", async () => {
  const rows = (await sql(`select athlete_id, billing_mode, legacy_protected, source from public.athlete_billing_accounts order by athlete_id`)).rows;
  assert.equal(rows.length, 3);
  for (const r of rows) { assert.equal(r.billing_mode, "legacy_manual"); assert.equal(r.legacy_protected, true); assert.equal(r.source, "backfill"); }
});
await test("an account with no billing row reads as legacy_manual", async () => {
  assert.equal((await one(`select public.athlevo_billing_mode($1) as m`, [N.a])).m, "legacy_manual");
});
await test("a protected account can never be switched to Whop billing", async () => {
  await rejects(`update public.athlete_billing_accounts set billing_mode = 'whop_managed' where athlete_id = $1`, [L1], /legacy-protected|protected/);
});
await test("legacy protection cannot be lifted outside a deliberate migration", async () => {
  await rejects(`update public.athlete_billing_accounts set legacy_protected = false where athlete_id = $1`, [L2], /cannot be removed/);
});
await test("a Whop subscription row cannot be created for a legacy athlete", async () => {
  await rejects(`insert into public.coaching_subscriptions (athlete_id, tier, price_cents) values ($1, 'plan', 99900)`, [L2], /only for whop_managed/);
});
await test("a Whop enrollment cannot be created for a legacy athlete", async () => {
  await rejects(`insert into public.coaching_enrollments (athlete_id, tier, billing_period, period_start, period_end, source, source_ref)
                 values ($1, 'plan', 'monthly', current_date, current_date + 7, 'whop', 'mem_x:trial')`, [L1], /only for whop_managed/);
});
await test("existing athletes cannot redeem a trial invitation (no payment details are ever asked of them)", async () => {
  assert.equal((await redeem(await invite(), L1, "plan")).state, "legacy_account");
  assert.equal((await redeem(await invite(), L2, "guided")).state, "legacy_account");
});
await test("an account created before the cut-off without a billing row is still legacy", async () => {
  const r = await one(`insert into auth.users (email, created_at) values ('old-no-row@test', now() - interval '5 days') returning id`);
  assert.equal((await redeem(await invite(), r.id, "plan")).state, "legacy_account");
});
await test("a new account already coached manually is treated as legacy", async () => {
  await sql(`insert into public.coach_athlete_assignments (coach_id, athlete_id, status, permission_level) values ($1, $2, 'active', 'read')`, [COACH, N.f]);
  assert.equal((await redeem(await invite(), N.f, "plan")).state, "legacy_account");
});

// ── Invitations ─────────────────────────────────────────────────────────────
await test("invites: single use, expiry, revocation, tier limited to Plan and Guided", async () => {
  const code = await invite("guided");
  assert.equal((await redeem(code, N.a, "performance")).state, "invalid_tier");
  const first = await redeem(code, N.a, "guided");
  assert.equal(first.state, "ok");
  const again = await redeem(code, N.a, "plan");               // same athlete, still choosing
  assert.equal(again.state, "ok"); assert.equal(again.checkout_ref, first.checkout_ref); assert.equal(again.reused, true);
  assert.equal((await sub(N.a)).price_cents, 99900);
  assert.equal((await redeem(code, N.b, "plan")).state, "used");
  assert.equal((await redeem(await invite("plan", { expiresAt: iso(Date.now() - 1000) }), N.b, "plan")).state, "expired");
  assert.equal((await redeem(await invite("plan", { status: "revoked" }), N.b, "plan")).state, "revoked");
  assert.equal((await redeem("NOSUCHCODE0000000000000", N.b, "plan")).state, "invalid");
  const acct = await one(`select billing_mode, legacy_protected, source from public.athlete_billing_accounts where athlete_id = $1`, [N.a]);
  assert.deepEqual(acct, { billing_mode: "whop_managed", legacy_protected: false, source: "trial_invite" });
});

// ── Trial activation ────────────────────────────────────────────────────────
let aRef;
await test("trial start: subscription, coach assignment and training period start together", async () => {
  aRef = (await sub(N.a)).checkout_ref;
  const res = await apply("membership.activated", { membership: trialMembership(aRef, "mem_A") });
  assert.equal(res.status, "trialing");
  const s = await sub(N.a);
  assert.equal(s.whop_membership_id, "mem_A");
  assert.equal(s.trial_started_at.toISOString(), iso(T0));
  assert.equal(s.trial_ends_at.toISOString(), iso(T0 + 7 * DAY));
  const e = await enrollments(N.a);
  assert.equal(e.length, 1);
  assert.equal(e[0].source, "whop"); assert.equal(e[0].source_ref, "mem_A:trial"); assert.equal(e[0].tier, "plan");
  assert.equal(e[0].period_start.toISOString().slice(0, 10), "2027-01-04");
  assert.equal(e[0].period_end.toISOString().slice(0, 10), "2027-01-11");
  const a = await assignment(N.a);
  assert.equal(a.status, "active"); assert.equal(a.coach_id, COACH); assert.equal(a.permission_level, "read_write");
  assert.equal(s.assignment_id, a.id);
  assert.deepEqual(await actions(N.a), ["trial_started"]);
});
await test("a trial athlete cannot start a second trial", async () => {
  assert.equal((await redeem(await invite(), N.a, "plan")).state, "already_subscribed");
});

// ── Duplicates, retries, ordering ───────────────────────────────────────────
await test("duplicate delivery (same webhook-id) changes nothing", async () => {
  const before = JSON.stringify([await sub(N.a), await enrollments(N.a), await actions(N.a)]);
  const r1 = await apply("membership.updated", { id: "msg_dup_1", membership: trialMembership(aRef, "mem_A", { updated_at: iso(T0 + 1000) }) });
  assert.equal(r1.ok, true);
  const mid = JSON.stringify([await sub(N.a), await enrollments(N.a), await actions(N.a)]);
  const r2 = await apply("membership.updated", { id: "msg_dup_1", membership: trialMembership(aRef, "mem_A", { status: "canceled", updated_at: iso(T0 + 2000) }) });
  assert.equal(r2.duplicate, true);
  assert.equal(JSON.stringify([await sub(N.a), await enrollments(N.a), await actions(N.a)]), mid);
  assert.notEqual(before.length, 0);
});
await test("a delivery that failed is processed on Whop's retry", async () => {
  await sql(`select public.athlevo_whop_event_failed('msg_retry_1', 'membership.updated', 'timeout talking to Whop')`);
  assert.equal((await one(`select status from public.whop_webhook_events where webhook_id = 'msg_retry_1'`)).status, "failed");
  const r = await apply("membership.updated", { id: "msg_retry_1", membership: trialMembership(aRef, "mem_A", { updated_at: iso(T0 + 3000) }) });
  assert.equal(r.ok, true); assert.ok(!r.duplicate);
  const row = await one(`select status, attempts from public.whop_webhook_events where webhook_id = 'msg_retry_1'`);
  assert.equal(row.status, "processed"); assert.equal(row.attempts, 2);
  assert.equal((await apply("membership.updated", { id: "msg_retry_1" })).duplicate, true);
});
await test("an older membership snapshot delivered late never overwrites a newer one", async () => {
  await apply("membership.updated", { membership: trialMembership(aRef, "mem_A", { cancel_at_period_end: true, updated_at: iso(T0 + 60000) }) });
  assert.equal((await sub(N.a)).status, "canceling");
  const late = await apply("membership.updated", { membership: trialMembership(aRef, "mem_A", { cancel_at_period_end: false, updated_at: iso(T0 + 30000) }) });
  assert.equal(late.outcome, "stale_membership_snapshot");
  assert.equal((await sub(N.a)).status, "canceling");
});

// ── Cancelling during the trial ─────────────────────────────────────────────
await test("cancelling during the trial: no reminder, access until trial end, never charged", async () => {
  const s = await sub(N.a);
  assert.equal(s.status, "canceling"); assert.equal(s.canceled_during_trial, true);
  assert.equal(s.access_ends_at.toISOString(), iso(T0 + 7 * DAY));
  assert.equal(s.first_paid_at, null);
  const claimed = (await sql(`select * from public.athlevo_claim_trial_reminders($1::timestamptz)`, [iso(T0 + 6 * DAY)])).rows;
  assert.ok(!claimed.some(r => r.athlete_id === N.a), "no first-charge reminder after cancelling");
  assert.equal((await enrollments(N.a))[0].renewal_status, "not_renewing");
  assert.equal((await assignment(N.a)).status, "active", "coaching continues until the trial ends");
  assert.ok((await actions(N.a)).includes("trial_canceled"));
});
await test("trial ends after cancellation: coaching closes, history and free app stay", async () => {
  await apply("membership.updated", { now: T0 + 7 * DAY + 60000, membership: trialMembership(aRef, "mem_A", { status: "canceled", cancel_at_period_end: true, updated_at: iso(T0 + 7 * DAY + 60000) }) });
  const s = await sub(N.a);
  assert.equal(s.status, "canceled"); assert.equal(s.first_paid_at, null); assert.ok(s.ended_at);
  const e = await enrollments(N.a);
  assert.equal(e.length, 1); assert.equal(e[0].status, "ended");
  assert.equal((await assignment(N.a)).status, "ended");
  assert.equal((await one(`select count(*)::int as n from public.payment_transactions where user_id = $1`, [N.a])).n, 0);
});

// ── Reminders ───────────────────────────────────────────────────────────────
await test("48-hour first-charge reminder is claimed once, inside the window only", async () => {
  await startTrial(N.b, "guided", "mem_B");
  const early = (await sql(`select athlete_id from public.athlevo_claim_trial_reminders($1::timestamptz)`, [iso(T0 + 7 * DAY - 50 * 3600e3)])).rows;
  assert.ok(!early.some(r => r.athlete_id === N.b), "not yet at 50 hours");
  const due = (await sql(`select athlete_id from public.athlevo_claim_trial_reminders($1::timestamptz)`, [iso(T0 + 7 * DAY - 47 * 3600e3)])).rows;
  assert.ok(due.some(r => r.athlete_id === N.b), "claimed at 47 hours");
  const twice = (await sql(`select athlete_id from public.athlevo_claim_trial_reminders($1::timestamptz)`, [iso(T0 + 7 * DAY - 47 * 3600e3 + 60e3)])).rows;
  assert.ok(!twice.some(r => r.athlete_id === N.b), "not claimed twice");
  await sql(`update public.coaching_subscriptions set first_charge_reminder_sent_at = now() where athlete_id = $1`, [N.b]);
  const later = (await sql(`select athlete_id from public.athlevo_claim_trial_reminders($1::timestamptz)`, [iso(T0 + 7 * DAY - 20 * 3600e3)])).rows;
  assert.ok(!later.some(r => r.athlete_id === N.b), "sent reminders are never repeated");
});

await test("the daily cron's 72-hour window still gives at least 48 hours' notice", async () => {
  await startTrial(N.e, "plan", "mem_E");
  const q = `select athlete_id, trial_ends_at from public.athlevo_claim_trial_reminders($1::timestamptz, 50, 72)`;
  const early = (await sql(q, [iso(T0 + 7 * DAY - 73 * 3600e3)])).rows;
  assert.ok(!early.some(r => r.athlete_id === N.e), "not before 72 hours");
  const due = (await sql(q, [iso(T0 + 7 * DAY - 70 * 3600e3)])).rows;
  assert.ok(due.some(r => r.athlete_id === N.e), "claimed at 70 hours");
  await sql(`update public.coaching_subscriptions set status = 'expired', ended_at = now() where athlete_id = $1`, [N.e]);
});

// ── Declined card, then one that works (Whop opens a new membership per attempt) ──
const declined = (ref, mid) => ({
  membership: { id: mid, status: "drafted", checkout_ref: ref, updated_at: iso(T0 + 5000) },
  payment: { id: "pay_" + mid, status: "failed", total_cents: 0, membership_id: mid, checkout_ref: ref, failure_message: "Card declined" }
});
await test("a declined card followed by one that works starts the trial on the new membership", async () => {
  const r = await redeem(await invite("plan"), N.g, "plan");
  await apply("payment.failed", declined(r.checkout_ref, "mem_G1"));
  assert.equal((await sub(N.g)).status, "pending_checkout");
  assert.equal((await enrollments(N.g)).length, 0, "no coaching from a declined card");
  // updated_at is older than the failed attempt's: the new membership must not look stale.
  const ok = await apply("membership.activated", { membership: trialMembership(r.checkout_ref, "mem_G2") });
  assert.equal(ok.status, "trialing");
  const s = await sub(N.g);
  assert.equal(s.whop_membership_id, "mem_G2"); assert.equal(s.trial_ends_at.toISOString(), iso(T0 + 7 * DAY));
  assert.equal((await enrollments(N.g))[0].source_ref, "mem_G2:trial");
  assert.equal((await assignment(N.g)).status, "active");
  // Late news about the failed attempt changes nothing.
  const late = await apply("membership.updated", { membership: { id: "mem_G1", status: "expired", checkout_ref: r.checkout_ref, updated_at: iso(T0 + 9 * DAY) } });
  assert.equal(late.ignored, true); assert.equal((await sub(N.g)).status, "trialing");
});
await test("the failed attempt expiring first does not block the card that works", async () => {
  const r = await redeem(await invite("plan"), N.h, "plan");
  await apply("payment.failed", declined(r.checkout_ref, "mem_H1"));
  await apply("membership.deactivated", { membership: { id: "mem_H1", status: "expired", checkout_ref: r.checkout_ref, updated_at: iso(T0 + 6000) } });
  assert.equal((await sub(N.h)).status, "expired");
  await apply("membership.activated", { membership: trialMembership(r.checkout_ref, "mem_H2") });
  const s = await sub(N.h);
  assert.equal(s.status, "trialing"); assert.equal(s.ended_at, null); assert.equal(s.access_ends_at, null); assert.equal(s.canceled_during_trial, false);
});
await test("a second live membership from one checkout is flagged, never adopted", async () => {
  const ref = (await sub(N.h)).checkout_ref;
  const r = await apply("membership.activated", { membership: trialMembership(ref, "mem_H3") });
  assert.equal(r.outcome, "duplicate_membership");
  assert.equal((await sub(N.h)).whop_membership_id, "mem_H2");
  assert.ok((await actions(N.h)).includes("duplicate_subscription"));
});
await test("a delivery that matched nothing can be replayed from Whop", async () => {
  const id = "msg_replay_1";
  assert.equal((await apply("membership.updated", { id, membership: { id: "mem_UNKNOWN", status: "active" } })).ignored, true);
  const again = await apply("membership.updated", { id, membership: { id: "mem_UNKNOWN", status: "active" } });
  assert.ok(!again.duplicate); assert.equal(again.outcome, "not_an_athlevo_coaching_subscription");
});

// ── Conversion and renewal ──────────────────────────────────────────────────
let bRef;
await test("trial converts: first charge collected automatically, new paid period", async () => {
  bRef = (await sub(N.b)).checkout_ref;
  const P2 = T0 + 7 * DAY;
  await apply("payment.succeeded", {
    now: P2 + 1000,
    membership: trialMembership(bRef, "mem_B", { status: "active", current_period_start: iso(P2), current_period_end: iso(P2 + 30 * DAY), updated_at: iso(P2 + 500) }),
    payment: { id: "pay_B1", status: "succeeded", total_cents: 199800, membership_id: "mem_B", paid_at: iso(P2 + 400) }
  });
  const s = await sub(N.b);
  assert.equal(s.status, "active"); assert.equal(s.first_paid_at.toISOString(), iso(P2 + 400));
  const e = await enrollments(N.b);
  assert.equal(e.length, 2);
  assert.equal(e[0].source_ref, "mem_B:trial"); assert.equal(e[0].renewal_status, "renewed");
  assert.equal(e[1].source_ref, "mem_B:2027-01-11"); assert.equal(e[1].price_cents, 199800); assert.equal(e[1].previous_enrollment_id, e[0].id);
  assert.ok((await actions(N.b)).includes("trial_converted"));
});
await test("monthly renewal adds the next period; a duplicate renewal event adds nothing", async () => {
  const P3 = T0 + 37 * DAY;
  const evt = {
    now: P3 + 1000, id: "msg_renew_B",
    membership: trialMembership(bRef, "mem_B", { status: "active", current_period_start: iso(P3), current_period_end: iso(P3 + 30 * DAY), updated_at: iso(P3 + 500) }),
    payment: { id: "pay_B2", status: "succeeded", total_cents: 199800, membership_id: "mem_B", paid_at: iso(P3 + 400) }
  };
  await apply("payment.succeeded", evt);
  await apply("payment.succeeded", evt);
  const e = await enrollments(N.b);
  assert.equal(e.length, 3); assert.equal(e[1].renewal_status, "renewed"); assert.equal(e[2].renewal_status, "upcoming");
});
await test("cancelling after payment keeps access until the end of the paid period", async () => {
  const P3 = T0 + 37 * DAY;
  await apply("membership.updated", { now: P3 + 5 * DAY, membership: trialMembership(bRef, "mem_B", { status: "active", cancel_at_period_end: true, current_period_start: iso(P3), current_period_end: iso(P3 + 30 * DAY), updated_at: iso(P3 + 5 * DAY) }) });
  const s = await sub(N.b);
  assert.equal(s.status, "canceling"); assert.equal(s.canceled_during_trial, false);
  assert.equal(s.access_ends_at.toISOString(), iso(P3 + 30 * DAY));
  assert.equal((await assignment(N.b)).status, "active");
  const e = await enrollments(N.b);
  assert.equal(e[2].status, "active"); assert.equal(e[2].renewal_status, "not_renewing");
  // Undo the cancellation.
  await apply("membership.updated", { now: P3 + 6 * DAY, membership: trialMembership(bRef, "mem_B", { status: "active", cancel_at_period_end: false, current_period_start: iso(P3), current_period_end: iso(P3 + 30 * DAY), updated_at: iso(P3 + 6 * DAY) }) });
  assert.equal((await sub(N.b)).status, "active");
  assert.equal((await enrollments(N.b))[2].renewal_status, "upcoming");
  // Cancel again, then the period ends.
  await apply("membership.updated", { now: P3 + 7 * DAY, membership: trialMembership(bRef, "mem_B", { status: "active", cancel_at_period_end: true, current_period_start: iso(P3), current_period_end: iso(P3 + 30 * DAY), updated_at: iso(P3 + 7 * DAY) }) });
  await apply("membership.updated", { now: P3 + 30 * DAY + 1000, membership: trialMembership(bRef, "mem_B", { status: "expired", cancel_at_period_end: true, current_period_start: iso(P3), current_period_end: iso(P3 + 30 * DAY), updated_at: iso(P3 + 30 * DAY + 1000) }) });
  const done = await sub(N.b);
  assert.equal(done.status, "expired");
  assert.equal((await assignment(N.b)).status, "ended");
  assert.ok((await enrollments(N.b)).every(x => x.status === "ended"));
});

// ── Failed payments and refunds ─────────────────────────────────────────────
await test("failed first charge: past due, coach alerted, coaching kept during Whop's retries, then recovered", async () => {
  const r = await startTrial(N.c, "plan", "mem_C");
  const P2 = T0 + 7 * DAY;
  await apply("payment.failed", {
    now: P2 + 1000,
    membership: trialMembership(r.checkout_ref, "mem_C", { status: "past_due", current_period_start: iso(P2), current_period_end: iso(P2 + 30 * DAY), updated_at: iso(P2 + 900) }),
    payment: { id: "pay_C1", status: "failed", total_cents: 99900, membership_id: "mem_C", failure_message: "Card declined" }
  });
  let s = await sub(N.c);
  assert.equal(s.status, "past_due"); assert.equal(s.payment_failures, 1); assert.equal(s.last_failure_message, "Card declined");
  assert.equal(s.first_paid_at, null);
  assert.ok((await actions(N.c)).includes("payment_failed"));
  assert.equal((await assignment(N.c)).status, "active");
  assert.equal((await enrollments(N.c)).length, 1, "no paid period is opened without a payment");
  await apply("payment.succeeded", {
    now: P2 + DAY,
    membership: trialMembership(r.checkout_ref, "mem_C", { status: "active", current_period_start: iso(P2), current_period_end: iso(P2 + 30 * DAY), updated_at: iso(P2 + DAY) }),
    payment: { id: "pay_C2", status: "succeeded", total_cents: 99900, membership_id: "mem_C", paid_at: iso(P2 + DAY) }
  });
  s = await sub(N.c);
  assert.equal(s.status, "active"); assert.equal(s.last_failure_message, null);
  assert.equal((await enrollments(N.c)).length, 2);
});
await test("payment failure without a membership snapshot still marks the account past due", async () => {
  const r = await startTrial(N.d, "guided", "mem_D");
  await apply("payment.failed", { now: T0 + 7 * DAY + 1000, payment: { id: "pay_D1", status: "failed", total_cents: 199800, membership_id: "mem_D", checkout_ref: r.checkout_ref } });
  assert.equal((await sub(N.d)).status, "past_due");
});
await test("refund is recorded and flagged; Whop ending the membership ends coaching", async () => {
  await apply("refund.created", { now: T0 + 9 * DAY, payment: { id: "pay_C2", status: "succeeded", total_cents: 99900, refunded_cents: 99900, membership_id: "mem_C" } });
  let s = await sub(N.c);
  assert.ok(s.refunded_at); assert.equal(s.refunded_cents, 99900);
  assert.ok((await actions(N.c)).includes("payment_refunded"));
  await apply("membership.updated", { now: T0 + 9 * DAY + 1000, membership: { id: "mem_C", status: "canceled", cancel_at_period_end: false, updated_at: iso(T0 + 9 * DAY + 1000) } });
  s = await sub(N.c);
  assert.equal(s.status, "canceled");
  assert.equal((await assignment(N.c)).status, "ended");
});

// ── Not ours ────────────────────────────────────────────────────────────────
await test("events for memberships Athlevo did not create (e.g. the old Pro plan) are ignored", async () => {
  const r = await apply("membership.updated", { membership: { id: "mem_LEGACYPRO", status: "canceled", updated_at: iso(T0) } });
  assert.equal(r.ignored, true);
  const p = await apply("payment.succeeded", { payment: { id: "pay_legacy", status: "succeeded", total_cents: 59700, membership_id: "mem_LEGACYPRO" } });
  assert.equal(p.ignored, true);
});
await test("a forged checkout reference that does not exist matches nothing", async () => {
  const r = await apply("membership.activated", { membership: trialMembership("00000000-0000-4000-8000-000000000000", "mem_FORGED") });
  assert.equal(r.ignored, true);
});

// ── The final check ─────────────────────────────────────────────────────────
await test("legacy athletes' subscriptions, payments, enrollments, assignments and billing rows are byte-for-byte unchanged", async () => {
  assert.equal(await legacySnapshot(), SNAPSHOT_AFTER_MIGRATION);
});
await test("the migration is safe to run twice and keeps the original legacy cut-off", async () => {
  const before = (await one(`select value from public.athlevo_billing_settings where key = 'legacy_cutoff'`)).value;
  await db.exec(MIGRATION);
  assert.equal((await one(`select value from public.athlevo_billing_settings where key = 'legacy_cutoff'`)).value, before);
  assert.equal(await legacySnapshot(), SNAPSHOT_AFTER_MIGRATION);
});
// ── One public offer (20261221000100), applied over live data as it will be ─────
const OFFER = read("db/whop-billing/20261221000100_athlevo_coaching_offer.sql");
const OFFER_BACK = read("db/whop-billing/20261221000100_athlevo_coaching_offer.rollback.sql");
const X = {};
for (const k of ["w", "q", "p", "o", "g", "m", "s", "t", "z"]) {
  X[k] = (await one(`insert into auth.users (email, created_at) values ($1, now() + interval '1 minute') returning id`, [`offer-${k}@test`])).id;
}
const pick = async (code, athlete, tier, period) =>
  (await one(`select public.athlevo_redeem_trial_invite(p_code => $1, p_athlete => $2, p_tier => $3, p_period => $4) as r`, [code, athlete, tier, period])).r;
const everyWhopRow = async () => JSON.stringify([
  (await sql(`select * from public.coaching_enrollments order by id`)).rows,
  (await sql(`select * from public.coaching_trial_invites order by id`)).rows,
  (await sql(`select * from public.coaching_subscriptions order by id`)).rows.map(({ billing_period, ...r }) => r)
]);
await test("the Athlevo Coaching update changes no existing row, and is safe to run twice", async () => {
  const before = await everyWhopRow();
  await db.exec(OFFER); await db.exec(OFFER);
  assert.equal(await everyWhopRow(), before);
  assert.equal(await legacySnapshot(), SNAPSHOT_AFTER_MIGRATION);
  assert.equal((await one(`select count(*)::int as n from public.coaching_subscriptions where billing_period <> 'monthly'`)).n, 0);
});
await test("database prices are js/offerCatalog.js's, and nothing else is for sale", async () => {
  // 20270102000100 waits for the verified backup in production; until then the server writes the catalog's price on a new row.
  const PRICES = read("db/whop-billing/20270102000100_coaching_prices.sql"), before = await everyWhopRow();
  await db.exec(PRICES); await db.exec(PRICES);
  assert.equal(await everyWhopRow(), before, "no existing subscription changes its price");
  const box = {}; box.globalThis = box;
  vm.runInNewContext(read("js/offerCatalog.js"), box);
  for (const tier of box.AthlevoOffers.tiers) for (const period of ["weekly", "monthly", "quarterly", "yearly"]) {
    const want = (tier.selling || []).includes(period) ? tier.prices[period].cents : null;
    assert.equal((await one(`select public.athlevo_coaching_price_cents($1, $2) as c`, [tier.key, period])).c, want, tier.key + ":" + period);
  }
  await db.exec(read("db/whop-billing/20270102000100_coaching_prices.rollback.sql"));
  assert.equal((await one(`select public.athlevo_coaching_price_cents('coaching', 'monthly') as c`)).c, 199900, "the undo brings the earlier price back");
});
await test("existing athletes still cannot redeem any invitation", async () => {
  for (const t of ["coaching", "plan", "performance"]) assert.equal((await pick(await invite(t), L1, t, "monthly")).state, "legacy_account");
});
await test("an invitation opens only its own service: private prices cannot be reached from a public one", async () => {
  const pub = await invite("coaching");
  for (const t of ["plan", "performance", "guided"]) assert.equal((await pick(pub, X.w, t, "monthly")).state, "invalid_tier");
  assert.equal((await pick(pub, X.w, "coaching", "yearly")).state, "invalid_tier");
  assert.equal((await pick(await invite("plan"), X.w, "coaching", "monthly")).state, "invalid_tier");
  assert.equal((await pick(await invite("plan"), X.w, "plan", "weekly")).state, "invalid_tier");
  assert.equal((await pick(await invite("guided"), X.g, "coaching", "monthly")).state, "ok", "an earlier Guided invitation opens Athlevo Coaching");
});
for (const [k, tier, period, cents, days] of [["w", "coaching", "weekly", 59900, 7], ["m", "coaching", "monthly", 199900, 30], ["q", "coaching", "quarterly", 459900, 90], ["p", "plan", "monthly", 99900, 30], ["o", "performance", "monthly", 499800, 30]]) {
  await test(`${tier} ${period}: 7-day trial, first charge, renewal, each with its own period and price`, async () => {
    const r = await pick(await invite(tier), X[k], tier, period), mid = "mem_OFFER_" + k;
    assert.equal(r.state, "ok"); assert.equal(r.billing_period, period);
    await apply("membership.activated", { membership: trialMembership(r.checkout_ref, mid) });
    for (let n = 0; n < 2; n++) {
      const from = T0 + 7 * DAY + n * days * DAY;
      await apply("payment.succeeded", { now: from + 1000,
        membership: trialMembership(r.checkout_ref, mid, { status: "active", current_period_start: iso(from), current_period_end: iso(from + days * DAY), updated_at: iso(from + 500) }),
        payment: { id: `pay_${mid}_${n}`, status: "succeeded", total_cents: Math.round(cents * 1.12), membership_id: mid, paid_at: iso(from + 400) } });
    }
    const e = await enrollments(X[k]);
    assert.deepEqual(e.map(x => [x.tier, x.billing_period, x.price_cents, Math.round((x.period_end - x.period_start) / DAY)]),
      [[tier, period, cents, 7], [tier, period, cents, days], [tier, period, cents, days]]);
    assert.equal((await sub(X[k])).status, "active");
    assert.equal((await assignment(X[k])).status, "active");
  });
}
await test("before paying, an athlete can change billing option or use a newer private invitation; the older link dies", async () => {
  const first = await invite("coaching"), second = await invite("plan");
  const a = await pick(first, X.s, "coaching", "weekly");
  const b = await pick(first, X.s, "coaching", "quarterly");
  assert.equal(b.checkout_ref, a.checkout_ref); assert.equal((await sub(X.s)).price_cents, 459900);
  const c = await pick(second, X.s, "plan", "monthly");
  assert.equal(c.state, "ok"); assert.equal(c.checkout_ref, a.checkout_ref);
  const s = await sub(X.s);
  assert.deepEqual([s.tier, s.billing_period, s.price_cents], ["plan", "monthly", 99900]);
  assert.equal((await pick(first, X.t, "coaching", "monthly")).state, "revoked");
  assert.equal((await pick(second, X.t, "plan", "monthly")).state, "used");
});
await test("if an older checkout tab is the one paid, the record follows the plan Whop really bills", async () => {
  const ref = (await sub(X.s)).checkout_ref;
  const align = async () => (await one(`select public.athlevo_align_subscription_offer($1, 'mem_OFFER_s', 'coaching', 'weekly', 59900) as x`, [ref])).x;
  assert.equal(await align(), true); assert.equal(await align(), false);
  await apply("membership.activated", { membership: trialMembership(ref, "mem_OFFER_s") });
  assert.deepEqual((await enrollments(X.s)).map(x => [x.tier, x.billing_period, x.price_cents]), [["coaching", "weekly", 59900]]);
});
await test("the earlier server code's four-argument call still works, as monthly", async () => {
  const r = (await one(`select public.athlevo_redeem_trial_invite(p_code => $1, p_athlete => $2, p_tier => 'plan', p_now => now()) as r`, [await invite("plan"), X.t])).r;
  assert.equal(r.state, "ok"); assert.equal((await sub(X.t)).billing_period, "monthly");
});
await test("browser roles cannot call the new functions", async () => {
  for (const f of ["athlevo_coaching_price_cents(text, text)", "athlevo_redeem_trial_invite(text, uuid, text, timestamptz, text)", "athlevo_align_subscription_offer(uuid, text, text, text, integer)"])
    for (const role of ["anon", "authenticated"]) assert.equal((await one(`select has_function_privilege('${role}', 'public.${f}', 'execute') as x`)).x, false, f);
});
await test("legacy athletes are still byte-for-byte unchanged after the new offer's whole lifecycle", async () => {
  assert.equal(await legacySnapshot(), SNAPSHOT_AFTER_MIGRATION);
});
// ── The app paywall: a self-serve Athlevo Coaching trial (20261221000200) ─────
const SELF = read("db/whop-billing/20261221000200_self_serve_trial.sql");
const SELF_BACK = read("db/whop-billing/20261221000200_self_serve_trial.rollback.sql");
for (const k of ["a1", "a2", "c1"]) X[k] = (await one(`insert into auth.users (email, created_at) values ($1, now() + interval '1 minute') returning id`, [`paywall-${k}@test`])).id;
const selfStart = async (athlete, tier, period, coach = null) =>
  (await one(`select public.athlevo_start_self_serve_trial(p_athlete => $1, p_tier => $2, p_period => $3, p_coach => $4) as r`, [athlete, tier, period, coach])).r;
const selfState = async athlete => (await one(`select public.athlevo_self_serve_trial_state($1) as s`, [athlete])).s;
await test("the paywall update changes no existing row, and is safe to run twice", async () => {
  const before = await everyWhopRow();
  await db.exec(SELF); await db.exec(SELF);
  assert.equal(await everyWhopRow(), before);
  assert.equal(await legacySnapshot(), SNAPSHOT_AFTER_MIGRATION);
});
await test("existing and manually managed athletes are never offered or given a self-serve trial", async () => {
  assert.equal(await selfState(L1), "legacy_account");
  for (const period of ["weekly", "monthly", "quarterly"]) assert.equal((await selfStart(L1, "coaching", period)).state, "legacy_account");
  assert.equal(await legacySnapshot(), SNAPSHOT_AFTER_MIGRATION);
});
await test("only the public Athlevo Coaching offer can be started without an invitation", async () => {
  assert.equal(await selfState(X.a1), "eligible");
  for (const [tier, period] of [["plan", "monthly"], ["performance", "monthly"], ["guided", "monthly"], ["coaching", "yearly"]])
    assert.equal((await selfStart(X.a1, tier, period)).state, "invalid_tier", tier + ":" + period);
  assert.equal((await one(`select count(*)::int as n from public.coaching_subscriptions where athlete_id = $1`, [X.a1])).n, 0);
});
await test("a self-serve trial: switch option before paying, then 7-day trial with the default coach", async () => {
  const a = await selfStart(X.a1, "coaching", "monthly", X.c1);
  assert.equal(a.state, "ok");
  const b = await selfStart(X.a1, "coaching", "quarterly", X.c1);
  assert.equal(b.checkout_ref, a.checkout_ref); assert.equal(b.reused, true);
  const s = await sub(X.a1);
  assert.deepEqual([s.tier, s.billing_period, s.price_cents, s.invite_id, s.coach_id], ["coaching", "quarterly", 459900, null, X.c1]);
  assert.equal((await one(`select source, billing_mode from public.athlete_billing_accounts where athlete_id = $1`, [X.a1])).source, "app_paywall");
  await apply("membership.activated", { membership: trialMembership(a.checkout_ref, "mem_PAYWALL_a1") });
  assert.equal((await sub(X.a1)).status, "trialing");
  assert.equal((await assignment(X.a1)).status, "active");
  assert.deepEqual((await enrollments(X.a1)).map(x => [x.tier, x.billing_period, Math.round((x.period_end - x.period_start) / DAY)]), [["coaching", "quarterly", 7]]);
  assert.equal(await selfState(X.a1), "already_subscribed");
  assert.equal((await selfStart(X.a1, "coaching", "weekly")).state, "already_subscribed");
});
await test("without a default coach the trial still starts, waiting for a coach", async () => {
  const r = await selfStart(X.a2, "coaching", "weekly");
  assert.equal(r.state, "ok"); assert.equal((await sub(X.a2)).coach_id, null);
});
await test("browser roles cannot call the paywall functions", async () => {
  for (const f of ["athlevo_self_serve_trial_state(uuid)", "athlevo_start_self_serve_trial(uuid, text, text, timestamptz, uuid)"])
    for (const role of ["anon", "authenticated"]) assert.equal((await one(`select has_function_privilege('${role}', 'public.${f}', 'execute') as x`)).x, false, f);
});
await test("the paywall rollback removes only its two functions", async () => {
  const before = await everyWhopRow();
  await db.exec(SELF_BACK);
  assert.equal(await everyWhopRow(), before);
  assert.equal((await one(`select to_regproc('public.athlevo_start_self_serve_trial') as f`)).f, null);
  await db.exec(SELF);
});
// Production's sign-up rule (Dec 16) puts every new athlete on the coach's roster and logs it.
const SIGNUP = read("db/whop-billing/20261223000100_signup_auto_assignment.sql");
await sql(`create table if not exists public.coach_assignment_backfill_20261216 (athlete_id uuid primary key, logged_at timestamptz not null default now())`);
async function signUpWithRule(k, created = "now() + interval '2 minutes'") {
  X[k] = (await one(`insert into auth.users (email, created_at) values ($1, ${created}) returning id`, [`signup-${k}@test`])).id;
  await sql(`insert into public.coach_athlete_assignments (coach_id, athlete_id, status, permission_level, created_by) values ($1, $2, 'active', 'read_write', $1)`, [COACH, X[k]]);
  await sql(`insert into public.coach_assignment_backfill_20261216 (athlete_id) values ($1)`, [X[k]]);
  return X[k];
}
await test("before the sign-up fix, an account auto-assigned at sign-up is wrongly refused a trial", async () => {
  await signUpWithRule("s1");
  assert.equal(await selfState(X.s1), "legacy_account");
});
await test("the sign-up fix changes no existing row, is safe to run twice, and keeps manual clients protected", async () => {
  const before = await everyWhopRow();
  await db.exec(SIGNUP); await db.exec(SIGNUP);
  assert.equal(await everyWhopRow(), before);
  assert.equal(await legacySnapshot(), SNAPSHOT_AFTER_MIGRATION);
  assert.equal(await selfState(L1), "legacy_account");
  assert.equal(await selfState(L2), "legacy_account");
});
await test("an account auto-assigned at sign-up can start a trial, keeping that one coach assignment", async () => {
  assert.equal(await selfState(X.s1), "eligible");
  const auto = await assignment(X.s1);
  const r = await selfStart(X.s1, "coaching", "monthly", COACH);
  assert.equal(r.state, "ok");
  assert.equal((await sub(X.s1)).assignment_id, auto.id);
  await apply("membership.activated", { membership: trialMembership(r.checkout_ref, "mem_SIGNUP_s1") });
  assert.equal((await sub(X.s1)).status, "trialing");
  assert.equal((await one(`select count(*)::int as n from public.coach_athlete_assignments where athlete_id = $1 and status = 'active'`, [X.s1])).n, 1);
  assert.equal((await enrollments(X.s1)).length, 1);
  await apply("membership.deactivated", { membership: { id: "mem_SIGNUP_s1", status: "expired", checkout_ref: r.checkout_ref, updated_at: iso(T0 + 7 * DAY) }, now: T0 + 7 * DAY });
  assert.equal((await sub(X.s1)).status, "expired");
  assert.equal((await one(`select status from public.coach_athlete_assignments where id = $1`, [auto.id])).status, "ended");
});
await test("a coach assignment made by hand after sign-up still marks the account as manually coached", async () => {
  await signUpWithRule("s2");
  await sql(`update public.coach_athlete_assignments set status = 'ended' where athlete_id = $1`, [X.s2]);
  await sql(`insert into public.coach_athlete_assignments (coach_id, athlete_id, status, permission_level, created_by, created_at) values ($1, $2, 'active', 'read_write', $1, now() + interval '3 days')`, [COACH, X.s2]);
  assert.equal(await selfState(X.s2), "legacy_account");
  await signUpWithRule("s3", "now() - interval '400 days'");
  assert.equal(await selfState(X.s3), "legacy_account");
});
await test("the sign-up fix rollback restores the previous check and keeps every row", async () => {
  await signUpWithRule("s4");
  assert.equal(await selfState(X.s4), "eligible");
  const before = await everyWhopRow();
  await db.exec(read("db/whop-billing/20261223000100_signup_auto_assignment.rollback.sql"));
  assert.equal(await everyWhopRow(), before);
  assert.equal(await selfState(X.s4), "legacy_account");
  assert.equal((await one(`select to_regproc('public.athlevo_signup_auto_assignment') as f`)).f, null);
  await db.exec(SIGNUP);
  assert.equal(await selfState(X.s4), "eligible");
});
const PAID_FIRST = read("db/whop-billing/20261224000200_paid_before_registering.sql");
await test("a client who paid before registering is never offered a trial; everyone else is unchanged", async () => {
  const before = await everyWhopRow();
  await db.exec(PAID_FIRST); await db.exec(PAID_FIRST);
  assert.equal(await everyWhopRow(), before);
  await sql(`insert into public.coaching_paid_unregistered (email, full_name) values ('signup-p1@test', 'Paid First')`);
  await rejects(`insert into public.coaching_paid_unregistered (email) values ('Upper@Test')`, [], /check/);
  await signUpWithRule("p1"); await signUpWithRule("p2");
  await sql(`update auth.users set email = 'Signup-P1@Test' where id = $1`, [X.p1]);
  assert.equal(await selfState(X.p1), "legacy_account");
  assert.equal((await selfStart(X.p1, "coaching", "monthly", COACH)).state, "legacy_account");
  assert.equal(await sub(X.p1), undefined);
  assert.equal(await selfState(X.p2), "eligible");
  assert.equal(await selfState(L1), "legacy_account");
  for (const role of ["anon", "authenticated"]) for (const p of ["select", "insert"])
    assert.equal((await one(`select has_table_privilege('${role}', 'public.coaching_paid_unregistered', '${p}') as x`)).x, false);
});
await test("an unlinked paid client in the Sales CRM is not offered a trial; linked, settled and unpaid ones are not held back by it", async () => {
  await db.exec(`create table public.biz_leads (email text unique, paid_cents integer, athlete_id uuid, settled_at timestamptz)`);
  await sql(`insert into public.biz_leads values ('signup-p2@test', 199800, null, null)`);
  assert.equal(await selfState(X.p2), "legacy_account");
  for (const set of ["paid_cents = null", "paid_cents = 1, athlete_id = gen_random_uuid()", "athlete_id = null, settled_at = now()"]) {
    await sql(`update public.biz_leads set ${set}`);
    assert.equal(await selfState(X.p2), "eligible", set);
  }
  await db.exec(`drop table public.biz_leads`);
  assert.equal(await selfState(X.p2), "eligible");
});
await test("the paid-before-registering rollback restores the previous check", async () => {
  await db.exec(read("db/whop-billing/20261224000200_paid_before_registering.rollback.sql"));
  assert.equal((await one(`select to_regclass('public.coaching_paid_unregistered') as t`)).t, null);
  assert.equal(await selfState(X.p2), "eligible");
  assert.equal(await selfState(X.p1), "eligible");
  await db.exec(PAID_FIRST);
});
await test("the offer rollback refuses while the new offer is in use, and works once it is not", async () => {
  await rejectsExec(OFFER_BACK, /keep this migration/);
  await sql(`delete from public.coaching_enrollments where athlete_id = any($1)`, [Object.values(X)]);
  await sql(`delete from public.coaching_subscriptions where athlete_id = any($1)`, [Object.values(X)]);
  await sql(`delete from public.coaching_trial_invites where recommended_tier in ('coaching', 'performance')`);
  const before = await everyWhopRow();
  await db.exec(OFFER_BACK);
  assert.equal(await everyWhopRow(), before);
  assert.equal((await redeem(await invite("plan"), X.z, "plan")).state, "ok");
  await sql(`delete from public.coaching_subscriptions where athlete_id = $1`, [X.z]);
});

// ── Manual clients renewing through Whop (no free trial) ─────────────────────
const RENEW = read("db/whop-billing/20261223000200_manual_renewals.sql");
const RENEW_BACK = read("db/whop-billing/20261223000200_manual_renewals.rollback.sql");
const ADMIN = COACH;
async function manualClient(k, paidUntilDays = 20, price = 199800) {
  X[k] = (await one(`insert into auth.users (email, created_at) values ($1, now() - interval '90 days') returning id`, [`manual-${k}@test`])).id;
  await sql(`insert into public.athlete_billing_accounts (athlete_id, billing_mode, legacy_protected, source) values ($1, 'legacy_manual', true, 'backfill')`, [X[k]]);
  await sql(`insert into public.coach_athlete_assignments (coach_id, athlete_id, status, permission_level) values ($1, $2, 'active', 'read_write')`, [COACH, X[k]]);
  await sql(`insert into public.coaching_enrollments (athlete_id, tier, billing_period, price_cents, period_start, period_end, is_legacy_pricing, legacy_arrangement)
             values ($1, 'guided', 'monthly', $2, current_date - 10, current_date + $3::int, true, 'guided_1998')`, [X[k], price, paidUntilDays]);
  return X[k];
}
const createRenewal = async (athlete, opts = {}) => (await one(
  `select public.athlevo_create_renewal($1, $2, $3, $4, $5, $6::timestamptz, coalesce($7::timestamptz, now())) as r`,
  [athlete, ADMIN, opts.tier || "guided", opts.period || "monthly", opts.price ?? 199800, opts.first || null, opts.now || null])).r;
const mode = async a => (await one(`select billing_mode, legacy_protected from public.athlete_billing_accounts where athlete_id = $1`, [a]));
const activeAssignments = async a => (await one(`select count(*)::int as n from public.coach_athlete_assignments where athlete_id = $1 and status = 'active'`, [a])).n;
const manualSnapshot = async a => JSON.stringify((await sql(`select id, tier, billing_period, price_cents, period_start, period_end, status, source from public.coaching_enrollments where athlete_id = $1 and source <> 'whop' order by period_start`, [a])).rows);

await db.exec(OFFER); await db.exec(SELF); await db.exec(SIGNUP);
await test("the renewal update keeps every existing subscription a trial, and is safe to run twice", async () => {
  const subsBefore = (await one(`select count(*)::int as n from public.coaching_subscriptions`)).n;
  await db.exec(RENEW);
  const before = await everyWhopRow();
  await db.exec(RENEW);
  assert.equal(await everyWhopRow(), before);
  assert.equal((await one(`select count(*)::int as n from public.coaching_subscriptions where kind = 'trial'`)).n, subsBefore);
  assert.equal(await legacySnapshot(), SNAPSHOT_AFTER_MIGRATION);
});
await test("a renewal link is only for a manual client with a recorded paid period, never before it ends", async () => {
  await manualClient("r1");
  const r = await createRenewal(X.r1, { first: new Date(Date.now() + 2 * DAY).toISOString() });
  assert.equal(r.state, "ok");
  const s = await sub(X.r1);
  assert.equal(s.kind, "renewal"); assert.equal(s.status, "pending_checkout"); assert.equal(s.price_cents, 199800);
  const paidEnd = (await one(`select period_end from public.coaching_enrollments where athlete_id = $1`, [X.r1])).period_end;
  assert.ok(Date.parse(s.renewal_first_charge_at) >= Date.parse(paidEnd) + DAY - 9 * 3600e3, "first charge after the paid period");
  assert.equal((await mode(X.r1)).billing_mode, "legacy_manual");
  assert.equal(await selfState(X.r1), "legacy_account");
  // Changing the terms before the client authorises replaces the same link.
  const again = await createRenewal(X.r1, { period: "quarterly", price: 499800 });
  assert.equal(again.checkout_ref, r.checkout_ref); assert.equal(again.replaced, true);
  assert.equal((await sub(X.r1)).billing_period, "quarterly");
  X.r1ref = r.checkout_ref;
  // No record of a paid period, or already billed by Whop: refused.
  X.r9 = (await one(`insert into auth.users (email, created_at) values ('manual-r9@test', now() - interval '90 days') returning id`)).id;
  assert.equal((await createRenewal(X.r9)).state, "no_manual_period");
  assert.equal((await createRenewal(X.a1)).state, "already_automated");
  assert.equal((await createRenewal(X.r1, { price: 0 })).state, "invalid_price");
});
await test("before the first renewal charge, Whop's events never change billing, entitlements or the roster", async () => {
  const before = await manualSnapshot(X.r1);
  const m = { id: "mem_RENEW_r1", status: "scheduled", checkout_ref: X.r1ref, cancel_at_period_end: false, updated_at: iso(T0) };
  const r = await apply("membership.activated", { membership: m });
  assert.equal(r.outcome, "athlete_not_whop_managed");
  const s = await sub(X.r1);
  assert.equal(s.whop_membership_id, "mem_RENEW_r1"); assert.ok(s.renewal_authorized_at); assert.equal(s.status, "pending_checkout");
  const failed = { id: "pay_RENEW_f1", status: "failed", total_cents: 0, membership_id: "mem_RENEW_r1", checkout_ref: X.r1ref, failure_message: "Card declined" };
  await apply("payment.failed", { payment: failed, id: "msg_renew_fail" });
  await apply("payment.failed", { payment: failed, id: "msg_renew_fail" }); // duplicate delivery
  assert.equal((await sub(X.r1)).payment_failures, 1);
  assert.equal((await mode(X.r1)).billing_mode, "legacy_manual");
  assert.equal((await mode(X.r1)).legacy_protected, true);
  assert.equal(await manualSnapshot(X.r1), before);
  assert.equal((await enrollments(X.r1)).filter(e => e.source === "whop").length, 0);
  assert.equal(await activeAssignments(X.r1), 1);
  // Authorised: the link cannot be replaced and no second subscription can start.
  assert.equal((await createRenewal(X.r1)).state, "already_subscribed");
  assert.equal(await selfState(X.r1), "legacy_account");
});
await test("the first renewal charge moves the client to Whop billing, keeping history, coach and records", async () => {
  const before = await manualSnapshot(X.r1);
  const start = T0 + 20 * DAY;
  const m = { id: "mem_RENEW_r1", status: "active", checkout_ref: X.r1ref, cancel_at_period_end: false,
              current_period_start: iso(start), current_period_end: iso(start + 90 * DAY), updated_at: iso(start) };
  const pay = { id: "pay_RENEW_1", status: "succeeded", total_cents: 559776, membership_id: "mem_RENEW_r1", checkout_ref: X.r1ref, paid_at: iso(start) };
  const r = await apply("payment.succeeded", { membership: m, payment: pay, now: start, id: "msg_renew_paid" });
  assert.equal(r.status, "active");
  const md = await mode(X.r1);
  assert.equal(md.billing_mode, "whop_managed"); assert.equal(md.legacy_protected, false);
  const s = await sub(X.r1);
  assert.equal(s.status, "active"); assert.ok(s.first_paid_at); assert.ok(s.billing_switched_at); assert.equal(s.trial_started_at, null);
  const manual = JSON.parse(await manualSnapshot(X.r1));
  assert.deepEqual(manual.map(e => [e.period_start, e.period_end, e.price_cents]), JSON.parse(before).map(e => [e.period_start, e.period_end, e.price_cents]));
  assert.equal((await one(`select renewal_status from public.coaching_enrollments where athlete_id = $1 and source <> 'whop'`, [X.r1])).renewal_status, "renewed");
  const whop = (await enrollments(X.r1)).filter(e => e.source === "whop");
  assert.equal(whop.length, 1);
  assert.equal(whop[0].billing_period, "quarterly"); assert.equal(whop[0].price_cents, 499800);
  assert.ok(whop[0].period_start >= JSON.parse(before)[0].period_end || String(whop[0].period_start) >= String(JSON.parse(before)[0].period_end), "Whop period starts after the manual one");
  assert.equal(await activeAssignments(X.r1), 1);
  // The same delivery again changes nothing; later renewals follow the normal Whop handling.
  const again = await apply("payment.succeeded", { membership: m, payment: pay, now: start, id: "msg_renew_paid" });
  assert.equal(again.duplicate, true);
  assert.equal((await enrollments(X.r1)).filter(e => e.source === "whop").length, 1);
});
await test("a client who withdraws before the first charge stays on manual billing", async () => {
  await manualClient("r2");
  const r = await createRenewal(X.r2);
  await apply("membership.activated", { membership: { id: "mem_RENEW_r2", status: "scheduled", checkout_ref: r.checkout_ref, updated_at: iso(T0) } });
  await apply("membership.updated", { membership: { id: "mem_RENEW_r2", status: "canceled", checkout_ref: r.checkout_ref, updated_at: iso(T0 + 1000) } });
  assert.equal((await sub(X.r2)).status, "canceled");
  assert.equal((await mode(X.r2)).billing_mode, "legacy_manual");
  assert.equal(await activeAssignments(X.r2), 1);
  // A new link can then be created.
  assert.equal((await createRenewal(X.r2)).state, "ok");
  assert.equal((await one(`select public.athlevo_revoke_renewal($1) as r`, [X.r2])).r.state, "ok");
});
await test("trial subscriptions are handled exactly as before the renewal update", async () => {
  await manualClient("r3");
  await rejects(`insert into public.coaching_subscriptions (athlete_id, tier, price_cents) values ($1, 'coaching', 199900)`, [X.r3], /only for whop_managed/);
});
await test("browser roles cannot call the renewal functions", async () => {
  for (const f of ["athlevo_create_renewal(uuid, uuid, text, text, integer, timestamptz, timestamptz)", "athlevo_revoke_renewal(uuid, timestamptz)", "athlevo_switch_to_whop_billing(uuid, timestamptz)", "athlevo_apply_whop_coaching_event(jsonb, timestamptz)"])
    for (const role of ["anon", "authenticated"]) assert.equal((await one(`select has_function_privilege('${role}', 'public.${f}', 'execute') as x`)).x, false, f);
});
// ── Coach Studio manual trials (start, extend, convert with no extra trial) ───
const MTRIAL = read("db/whop-billing/20261223000300_manual_trials.sql");
const MTRIAL_BACK = read("db/whop-billing/20261223000300_manual_trials.rollback.sql");
const mt = async (fn, args) => (await one(`select public.${fn} as r`, args)).r;
async function newAthlete(k) {
  X[k] = (await one(`insert into auth.users (email, created_at) values ($1, now()) returning id`, [`mt-${k}@test`])).id;
  await sql(`insert into public.profiles (id, role, full_name) values ($1, 'athlete', $2) on conflict (id) do nothing`, [X[k], k]);
  return X[k];
}
await test("the manual-trial update changes no existing row and is safe to run twice", async () => {
  const enr = await manualSnapshot(X.r2);
  await db.exec(MTRIAL);
  const before = await everyWhopRow();
  await db.exec(MTRIAL);
  assert.equal(await everyWhopRow(), before);
  assert.equal(await manualSnapshot(X.r2), enr);
  assert.equal((await one(`select count(*)::int as n from public.coaching_enrollments where is_trial`)).n, 0);
});
await test("a manual trial is recorded at ₱0, blocks the public trial, and is given once", async () => {
  const a = await newAthlete("t1");
  assert.equal(await selfState(a), "eligible");
  const today = (await one(`select (now() at time zone 'Asia/Manila')::date::text as d`)).d;
  const end = (await one(`select ((now() at time zone 'Asia/Manila')::date + 6)::text as d`)).d;
  const r = await mt("athlevo_start_manual_trial($1, $2, $3::date, $4::date)", [a, ADMIN, today, end]);
  assert.equal(r.state, "ok");
  const e = (await enrollments(a))[0];
  assert.equal(e.is_trial, true); assert.equal(e.price_cents, 0); assert.equal(e.tier, "coaching");
  assert.equal(await selfState(a), "legacy_account");
  assert.equal((await mt("athlevo_start_manual_trial($1, $2, $3::date, $4::date)", [a, ADMIN, today, end])).state, "already_trialed");
  // Paying clients and Whop subscribers cannot be given one.
  await sql(`insert into public.profiles (id, role, full_name) values ($1, 'athlete', 'r2'), ($2, 'athlete', 'a1') on conflict (id) do nothing`, [X.r2, X.a1]);
  assert.equal((await mt("athlevo_start_manual_trial($1, $2, $3::date, $4::date)", [X.r2, ADMIN, today, end])).state, "already_paid");
  assert.equal((await mt("athlevo_start_manual_trial($1, $2, $3::date, $4::date)", [X.a1, ADMIN, today, end])).state, "already_subscribed");
  assert.equal((await mt("athlevo_start_manual_trial($1, $2, $3::date, $4::date)", [await newAthlete("t0"), ADMIN, end, today])).state, "invalid_dates");
});
await test("extending a manual trial moves an unauthorised Whop link's first charge with it", async () => {
  const a = X.t1;
  const r = await createRenewal(a, { tier: "coaching", price: 199900 });
  assert.equal(r.state, "ok");
  const first0 = Date.parse((await sub(a)).renewal_first_charge_at);
  const newEnd = (await one(`select ((now() at time zone 'Asia/Manila')::date + 9)::text as d`)).d;
  assert.equal((await mt("athlevo_extend_manual_trial($1, $2::date)", [a, newEnd])).state, "ok");
  assert.equal(Date.parse((await sub(a)).renewal_first_charge_at) - first0, 3 * DAY);
  // The athlete chooses the duration: price follows; refused when the link does not allow a choice.
  assert.equal((await mt("athlevo_choose_renewal_period($1, 'weekly', 59900)", [(await sub(a)).id])).state, "not_open");
  assert.equal((await mt("athlevo_set_renewal_choice($1, true)", [(await sub(a)).id])).state, "ok");
  assert.equal((await mt("athlevo_choose_renewal_period($1, 'quarterly', 459900)", [(await sub(a)).id])).state, "ok");
  const s = await sub(a);
  assert.equal(s.billing_period, "quarterly"); assert.equal(s.price_cents, 459900); assert.equal(s.trial_started_at, null);
  // Once authorised, neither the trial end nor the duration can move.
  await apply("membership.activated", { membership: { id: "mem_MT_t1", status: "scheduled", checkout_ref: s.checkout_ref, updated_at: iso(T0) } });
  assert.equal((await mt("athlevo_extend_manual_trial($1, $2::date)", [a, newEnd])).state, "renewal_authorized");
  assert.equal((await mt("athlevo_choose_renewal_period($1, 'weekly', 59900)", [s.id])).state, "not_open");
  assert.equal((await mode(a)).billing_mode, "legacy_manual");
});
await test("the first charge after a manual trial moves the athlete to Whop billing, keeping the coach", async () => {
  const a = X.t1;
  await sql(`insert into public.coach_athlete_assignments (coach_id, athlete_id, status, permission_level) values ($1, $2, 'active', 'read_write')`, [COACH, a]);
  const s = await sub(a);
  const start = Date.parse(s.renewal_first_charge_at);
  const m = { id: "mem_MT_t1", status: "active", checkout_ref: s.checkout_ref, cancel_at_period_end: false,
              current_period_start: iso(start), current_period_end: iso(start + 90 * DAY), updated_at: iso(start) };
  const pay = { id: "pay_MT_1", status: "succeeded", total_cents: 514888, membership_id: "mem_MT_t1", checkout_ref: s.checkout_ref, paid_at: iso(start) };
  assert.equal((await apply("payment.succeeded", { membership: m, payment: pay, now: start, id: "msg_mt_paid" })).status, "active");
  assert.equal((await mode(a)).billing_mode, "whop_managed");
  assert.equal(await activeAssignments(a), 1);
  assert.equal((await enrollments(a)).filter(e => e.is_trial).length, 1);
});
await test("browser roles cannot call the manual-trial functions, and the rollback refuses while trials exist", async () => {
  for (const f of ["athlevo_start_manual_trial(uuid, uuid, date, date, timestamptz)", "athlevo_extend_manual_trial(uuid, date, timestamptz)", "athlevo_set_renewal_choice(uuid, boolean)", "athlevo_choose_renewal_period(uuid, text, integer)"])
    for (const role of ["anon", "authenticated"]) assert.equal((await one(`select has_function_privilege('${role}', 'public.${f}', 'execute') as x`)).x, false, f);
  await rejectsExec(MTRIAL_BACK, /manual trials/);
  await sql(`delete from public.coaching_enrollments where athlete_id = $1`, [X.t1]);
  await sql(`delete from public.coaching_subscriptions where athlete_id = $1`, [X.t1]);
  await db.exec(MTRIAL_BACK);
  assert.equal((await one(`select to_regproc('public.athlevo_start_manual_trial') as f`)).f, null);
  await db.exec(MTRIAL);
});
const KEEP = read("db/whop-billing/20261225000100_trial_never_replaces_manual_billing.sql");
const KEEP_BACK = read("db/whop-billing/20261225000100_trial_never_replaces_manual_billing.rollback.sql");
const tryTrial = async (a, p = "monthly") => (await one(`select public.athlevo_start_self_serve_trial($1, 'coaching', $2, now(), $3) as r`, [a, p, COACH])).r;
await test("a prepaid client with an unused renewal link can never turn it into a public trial", async () => {
  await db.exec(KEEP); await db.exec(KEEP);
  await manualClient("keep1");
  assert.equal((await createRenewal(X.keep1, { price: 199800 })).state, "ok");
  const row = async () => JSON.stringify(await sub(X.keep1));
  const before = await row();
  for (const p of ["weekly", "monthly", "quarterly"]) assert.equal((await tryTrial(X.keep1, p)).state, "legacy_account");
  assert.equal(await row(), before);
  // The undo brings back the old behaviour, which is exactly the gap this update closes.
  await db.exec(KEEP_BACK);
  await sql("begin"); assert.equal((await tryTrial(X.keep1)).state, "ok"); await sql("rollback");
  await db.exec(KEEP);
  assert.equal(await row(), before);
});
await test("a new athlete can still change the billing option, until a manual payment is recorded", async () => {
  X.keep2 = (await one(`insert into auth.users (email) values ('keep2@test') returning id`)).id;
  const first = await tryTrial(X.keep2, "monthly");
  assert.equal(first.state, "ok");
  const again = await tryTrial(X.keep2, "weekly");
  assert.equal(again.state, "ok"); assert.equal(again.checkout_ref, first.checkout_ref); assert.equal(again.billing_period, "weekly");
  await sql(`insert into public.coaching_enrollments (athlete_id, tier, billing_period, price_cents, period_start, period_end)
             values ($1, 'guided', 'monthly', 199800, current_date, current_date + 30)`, [X.keep2]);
  assert.equal((await tryTrial(X.keep2)).state, "legacy_account");
  await sql(`delete from public.coaching_enrollments where athlete_id = $1`, [X.keep2]);
  await sql(`delete from public.coaching_subscriptions where athlete_id = $1`, [X.keep2]);
});
// ── Buying coaching directly, without a free trial (/join) ──────────────────
const DIRECT = read("db/whop-billing/20261227000100_direct_checkout.sql");
const DIRECT_BACK = read("db/whop-billing/20261227000100_direct_checkout.rollback.sql");
const allSubs = async () => JSON.stringify((await sql(`select * from public.coaching_subscriptions order by id`)).rows);
const buy = async (a, p = "monthly") => (await one(`select public.athlevo_start_direct_purchase($1, 'coaching', $2, now(), $3) as r`, [a, p, COACH])).r;
const buyState = async a => (await one(`select public.athlevo_direct_purchase_state($1) as r`, [a])).r;
const lead = async k => (X[k] = (await one(`insert into auth.users (email) values ($1) returning id`, [k + "@test"])).id);
const PAID = { weekly: [67088, 7], monthly: [223888, 30], quarterly: [515088, 90] };
function directMembership(ref, id, period, extra = {}) {
  return Object.assign({ id, status: "active", cancel_at_period_end: false, checkout_ref: ref, checkout_kind: "direct", variant_id: "plan_inline_" + id,
    current_period_start: iso(T0), current_period_end: iso(T0 + PAID[period][1] * DAY), updated_at: iso(T0) }, extra);
}
const directPayment = (ref, id, mid, period, extra = {}) => Object.assign({ id, status: "succeeded", total_cents: PAID[period][0], membership_id: mid, checkout_ref: ref, paid_at: iso(T0) }, extra);

await test("direct checkout: the update changes no existing subscription and can run twice", async () => {
  const before = await allSubs();
  await db.exec(DIRECT); await db.exec(DIRECT);
  assert.equal(await allSubs(), before);
});
for (const period of ["weekly", "monthly", "quarterly"]) {
  await test(`direct checkout: ${period} is paid today, active at once, with no trial anywhere`, async () => {
    const a = await lead("dir_" + period);
    assert.equal(await buyState(a), "eligible");
    const r = await buy(a, period);
    assert.equal(r.state, "ok");
    assert.equal((await sub(a)).kind, "direct");
    const mid = "mem_D_" + period;
    const m = directMembership(r.checkout_ref, mid, period);
    await apply("membership.activated", { membership: m });
    assert.equal((await enrollments(a)).length, 0, "nothing is recorded as paid before the payment");
    const paid = { membership: m, payment: directPayment(r.checkout_ref, "pay_D_" + period, mid, period), id: "msg_D_" + period };
    assert.equal((await apply("payment.succeeded", paid)).status, "active");
    assert.equal((await apply("payment.succeeded", paid)).duplicate, true);
    const s = await sub(a), e = await enrollments(a);
    assert.equal(s.trial_started_at, null); assert.equal(s.trial_ends_at, null); assert.equal(s.billing_period, period);
    assert.equal(e.length, 1); assert.equal(e[0].billing_period, period); assert.equal(e[0].source, "whop");
    assert.equal(e[0].price_cents, { weekly: 59900, monthly: 199900, quarterly: 459900 }[period]);
    assert.equal((await assignment(a)).coach_id, COACH); assert.equal((await assignment(a)).status, "active");
    assert.deepEqual(await actions(a), ["subscription_started"]);
    // Neither link works a second time.
    assert.equal(await buyState(a), "already_subscribed");
    assert.equal((await buy(a)).state, "already_subscribed"); assert.equal((await tryTrial(a)).state, "already_subscribed");
  });
}
await test("direct checkout: the order of Whop's messages does not matter", async () => {
  const a = await lead("dir_order"), r = await buy(a), m = directMembership(r.checkout_ref, "mem_D_o", "monthly");
  await apply("payment.succeeded", { membership: m, payment: directPayment(r.checkout_ref, "pay_D_o", "mem_D_o", "monthly") });
  await apply("membership.activated", { membership: m });
  assert.equal((await sub(a)).status, "active"); assert.equal((await enrollments(a)).length, 1);
  assert.deepEqual(await actions(a), ["subscription_started"]);
});
await test("direct checkout: renewal, cancellation, end, and a later restart without a trial", async () => {
  const a = X.dir_monthly, mid = "mem_D_monthly", ref = (await sub(a)).checkout_ref, t1 = T0 + 30 * DAY;
  const m2 = directMembership(ref, mid, "monthly", { current_period_start: iso(t1), current_period_end: iso(t1 + 30 * DAY), updated_at: iso(t1) });
  await apply("payment.succeeded", { membership: m2, payment: directPayment(ref, "pay_D_m2", mid, "monthly", { paid_at: iso(t1) }), now: t1 });
  assert.equal((await enrollments(a)).length, 2);
  const c = await apply("membership.updated", { membership: { ...m2, cancel_at_period_end: true, updated_at: iso(t1 + DAY) }, now: t1 + DAY });
  assert.equal(c.status, "canceling");
  const s = await sub(a);
  assert.equal(s.canceled_during_trial, false); assert.equal(Date.parse(s.access_ends_at), t1 + 30 * DAY);
  assert.ok(!(await actions(a)).includes("trial_canceled"));
  await apply("membership.deactivated", { membership: { ...m2, status: "canceled", cancel_at_period_end: true, updated_at: iso(t1 + 30 * DAY) }, now: t1 + 30 * DAY });
  assert.equal((await sub(a)).status, "canceled");
  assert.equal(await selfState(a), "past_member"); assert.equal((await tryTrial(a)).state, "past_member");
  assert.equal(await buyState(a), "eligible");
  assert.equal((await buy(a)).state, "ok");
  assert.equal((await tryTrial(a)).state, "past_member", "an unfinished purchase never becomes a free trial");
  assert.equal((await sub(a)).kind, "direct");
});
await test("direct checkout: one checkout for both links, and the finished one is what is recorded", async () => {
  const a = await lead("dir_switch");
  const t = await tryTrial(a, "monthly"), d = await buy(a, "weekly");
  assert.equal(d.checkout_ref, t.checkout_ref); assert.equal((await sub(a)).kind, "direct");
  // They go back and finish the older free-trial tab.
  const res = await apply("membership.activated", { membership: trialMembership(t.checkout_ref, "mem_D_sw", { checkout_kind: "trial" }) });
  assert.equal(res.status, "trialing");
  assert.equal((await sub(a)).kind, "trial"); assert.ok((await actions(a)).includes("trial_started"));
  assert.equal(await buyState(a), "already_subscribed");
  // Then also pay in the other tab: reported to a person, never applied to the athlete.
  const before = JSON.stringify(await sub(a));
  assert.equal((await apply("membership.activated", { membership: directMembership(t.checkout_ref, "mem_D_sw2", "weekly") })).outcome, "duplicate_membership");
  assert.equal(JSON.stringify(await sub(a)), before);
  assert.ok((await actions(a)).includes("duplicate_subscription"));
  // The other way round: chose the trial last, but paid in the older direct tab.
  const b = await lead("dir_switch2"), d2 = await buy(b, "monthly"); await tryTrial(b, "monthly");
  assert.equal((await sub(b)).kind, "trial");
  const m = directMembership(d2.checkout_ref, "mem_D_sw3", "monthly");
  await apply("payment.succeeded", { membership: m, payment: directPayment(d2.checkout_ref, "pay_D_sw3", "mem_D_sw3", "monthly") });
  assert.equal((await sub(b)).kind, "direct"); assert.equal((await sub(b)).status, "active");
  await rejects(`update public.coaching_subscriptions set kind = 'trial' where athlete_id = $1`, [b], /kind cannot change/);
});
await test("direct checkout: a declined card starts nothing and the next card works", async () => {
  const a = await lead("dir_declined"), r = await buy(a);
  await apply("payment.failed", { membership: directMembership(r.checkout_ref, "mem_D_f1", "monthly", { status: "past_due" }),
    payment: { id: "pay_D_f1", status: "failed", total_cents: 223888, membership_id: "mem_D_f1", checkout_ref: r.checkout_ref, failure_message: "Card declined" } });
  assert.equal((await sub(a)).status, "pending_checkout"); assert.equal((await enrollments(a)).length, 0);
  const act = await one(`select reason, recommended_action from public.coach_studio_actions where athlete_id = $1`, [a]);
  assert.match(act.reason, /while paying for coaching: Card declined/); assert.doesNotMatch(act.reason + act.recommended_action, /trial|invitation/);
  assert.equal(await buyState(a), "eligible");
  const m = directMembership(r.checkout_ref, "mem_D_f2", "monthly");
  await apply("payment.succeeded", { membership: m, payment: directPayment(r.checkout_ref, "pay_D_f2", "mem_D_f2", "monthly") });
  assert.equal((await sub(a)).status, "active"); assert.equal((await sub(a)).whop_membership_id, "mem_D_f2");
});
await test("direct checkout: someone who used their trial can buy, and never gets a second trial that way", async () => {
  const a = await lead("dir_after"), t = await tryTrial(a), m = trialMembership(t.checkout_ref, "mem_D_af");
  await apply("membership.activated", { membership: m });
  assert.equal(await buyState(a), "already_subscribed", "a running trial is not paid for twice");
  await apply("membership.deactivated", { membership: { ...m, status: "canceled", updated_at: iso(T0 + 7 * DAY) }, now: T0 + 7 * DAY });
  assert.equal(await buyState(a), "eligible");
  const r = await buy(a, "quarterly");
  assert.equal(r.state, "ok");
  assert.equal((await tryTrial(a)).state, "trial_used");
  const code = await invite("coaching");
  assert.equal((await redeem(code, a, "coaching")).state, "trial_used");
});
await test("direct checkout: clients who paid by hand, prepaid or have a renewal link cannot start it, and nothing of theirs changes", async () => {
  await manualClient("dir_manual");
  const snap = async a => (await manualSnapshot(a)) + JSON.stringify(await sub(a) || null);
  const s0 = await snap(X.dir_manual);
  for (const p of ["weekly", "monthly", "quarterly"]) assert.equal((await buy(X.dir_manual, p)).state, "legacy_account");
  assert.equal(await snap(X.dir_manual), s0);
  assert.equal((await createRenewal(X.dir_manual, { price: 199800 })).state, "ok");
  const s1 = await snap(X.dir_manual);
  assert.equal(await buyState(X.dir_manual), "legacy_account"); assert.equal((await buy(X.dir_manual)).state, "legacy_account");
  assert.equal(await snap(X.dir_manual), s1);
  assert.equal(await buyState(L1), "legacy_account"); assert.equal(await buyState(L2), "legacy_account");
  // Opened the checkout first, then paid by hand: the checkout closes for them.
  const a = await lead("dir_then_manual");
  assert.equal((await buy(a)).state, "ok");
  await sql(`insert into public.coaching_enrollments (athlete_id, tier, billing_period, price_cents, period_start, period_end)
             values ($1, 'coaching', 'monthly', 199800, $2::date, $2::date + 27)`, [a, iso(T0)]);
  assert.equal((await buy(a)).state, "legacy_account");
  // And if they still pay in a tab left open, a person is told at once.
  const ref = (await sub(a)).checkout_ref, m = directMembership(ref, "mem_D_ov", "monthly");
  await apply("payment.succeeded", { membership: m, payment: directPayment(ref, "pay_D_ov", "mem_D_ov", "monthly") });
  assert.deepEqual(await actions(a), ["duplicate_subscription", "subscription_started"]);
});
await test("direct checkout: a private offer stays private, and only the published prices can be bought", async () => {
  const a = await lead("dir_private"), code = await invite("performance");
  assert.equal((await redeem(code, a, "performance")).state, "ok");
  assert.equal(await buyState(a), "private_offer"); assert.equal((await buy(a)).state, "private_offer");
  assert.equal((await sub(a)).tier, "performance");
  const b = await lead("dir_bad");
  assert.equal((await buy(b, "yearly")).state, "invalid_tier");
  assert.equal((await one(`select public.athlevo_start_direct_purchase($1, 'performance', 'monthly') as r`, [b])).r.state, "invalid_tier");
});
await test("direct checkout: browser roles cannot call it; the undo refuses while purchases exist, then restores everything", async () => {
  for (const f of ["athlevo_start_direct_purchase(uuid, text, text, timestamptz, uuid)", "athlevo_direct_purchase_state(uuid)", "athlevo_apply_whop_event_trial_renewal(jsonb, timestamptz)", "athlevo_apply_whop_coaching_event(jsonb, timestamptz)"])
    for (const role of ["anon", "authenticated"]) assert.equal((await one(`select has_function_privilege('${role}', 'public.${f}', 'execute') as x`)).x, false, f);
  await rejectsExec(DIRECT_BACK, /keep this migration/);
  await sql(`delete from public.coaching_subscriptions where kind = 'direct' and whop_membership_id is not null`);
  await db.exec(DIRECT_BACK);
  assert.equal((await one(`select count(*)::int as n from public.coaching_subscriptions where kind = 'direct'`)).n, 0);
  assert.equal((await one(`select to_regproc('public.athlevo_start_direct_purchase') as f`)).f, null);
  await db.exec(DIRECT); await db.exec(DIRECT_BACK);
});
await test("the renewal rollback refuses while renewals exist, and restores the handler once they are gone", async () => {
  await rejectsExec(RENEW_BACK, /keep this migration/);
  await sql(`delete from public.coaching_enrollments where athlete_id = any($1) and source = 'whop'`, [[X.r1]]);
  await sql(`delete from public.coaching_subscriptions where kind = 'renewal'`);
  await db.exec(RENEW_BACK);
  assert.equal((await one(`select to_regproc('public.athlevo_apply_whop_coaching_event_core') as f`)).f, null);
  assert.ok((await one(`select to_regproc('public.athlevo_apply_whop_coaching_event') as f`)).f);
  await db.exec(RENEW);
});
await test("the browser roles have no access to any billing table", async () => {
  for (const t of ["athlete_billing_accounts", "coaching_trial_invites", "coaching_subscriptions", "whop_webhook_events", "athlevo_billing_settings"]) {
    const r = await one(`select has_table_privilege('authenticated', 'public.${t}', 'select') as a, has_table_privilege('anon', 'public.${t}', 'select') as b`);
    assert.equal(r.a, false, t); assert.equal(r.b, false, t);
  }
  const f = await one(`select has_function_privilege('authenticated', 'public.athlevo_apply_whop_coaching_event(jsonb, timestamptz)', 'execute') as x`);
  assert.equal(f.x, false);
});
await test("rollback removes the billing objects and keeps everyone's coaching history", async () => {
  const before = (await one(`select count(*)::int as n from public.coaching_enrollments`)).n;
  await db.exec(read("db/whop-billing/20261218000100_whop_coaching_billing.rollback.sql"));
  assert.equal((await one(`select to_regclass('public.coaching_subscriptions') as t`)).t, null);
  assert.equal((await one(`select count(*)::int as n from public.coaching_enrollments`)).n, before);
  await db.exec(MIGRATION); // re-apply cleanly after rollback
});

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
