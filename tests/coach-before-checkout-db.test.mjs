/*
 * A coach chosen by hand before checkout was opened must not stop a card payment; clients who pay by hand stay protected.
 *   PGLITE_DIR=/folder/with/node_modules node tests/coach-before-checkout-db.test.mjs
 */
import assert from "node:assert/strict";
import { loadPGlite, openDb, read } from "./fixtures/business-db.mjs";
const PGlite = await loadPGlite();
if (!PGlite) { console.log("SKIP coach-before-checkout-db: @electric-sql/pglite not available (set PGLITE_DIR)"); process.exit(0); }
const db = await openDb(PGlite), rows = async (q, p) => (await db.query(q, p)).rows, F = "db/whop-billing/20270101000100_coach_before_checkout";
let n = 0; const ok = (name, a, b) => { assert.deepEqual(a, b, name); n++; console.log("  ok  " + name); };
const id = i => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, COACH = id(1);
const person = async (i, role = "athlete") => { await rows("insert into auth.users(id,email,created_at) values($1,$2,now())", [id(i), i + "@example.com"]); await rows("insert into public.profiles(id,role,full_name) values($1,$2,$3)", [id(i), role, "P" + i]); };
const assign = (i, at = "now()") => rows(`insert into public.coach_athlete_assignments(coach_id,athlete_id,status,permission_level,created_at) values($1,$2,'active','read_write',${at})`, [COACH, id(i)]);
const legacy = async i => (await rows("select public.athlevo_is_legacy_account($1) l", [id(i)]))[0].l;
const fn = async () => (await rows("select md5(prosrc) h from pg_proc where proname='athlevo_is_legacy_account'"))[0].h;
await rows("update public.athlevo_billing_settings set value = to_jsonb(now() - interval '30 days') where key='legacy_cutoff'");
await person(1, "coach"); for (let i = 2; i <= 8; i++) await person(i);
// Current rules, as production has them.
for (const f of ["20261224000200_paid_before_registering", "20261225000100_trial_never_replaces_manual_billing", "20261227000100_direct_checkout"]) await db.exec(read("db/whop-billing/" + f + ".sql"));
await assign(2, "now() - interval '2 days'"); await assign(4, "now() - interval '1 day'");
await rows("insert into public.coaching_enrollments(athlete_id,tier,billing_period,price_cents,period_start,period_end,source) values($1,'coaching','monthly',199900,current_date,current_date+27,'manual')", [id(4)]);
const before = [await legacy(2), await legacy(3), await legacy(4)], was = await fn();
ok("the problem: a coach chosen by hand made the athlete a hand-paying client", before, [true, false, true]);
await db.exec(read(F + ".sql")); const until = await rows("select value from public.athlevo_billing_settings where key='hand_assignment_is_client_until'");
ok("nobody's standing changes when it is applied", [await legacy(2), await legacy(3), await legacy(4)], before);
await new Promise(r => setTimeout(r, 20));
for (const i of [5, 6, 7, 8]) await assign(i);
ok("a coach chosen from now on leaves card payment open", await legacy(5), false);
ok("and checkout agrees", (await rows("select public.athlevo_direct_purchase_state($1)::text s", [id(5)]))[0].s.includes("legacy_account"), false);
await rows("insert into public.coaching_enrollments(athlete_id,tier,billing_period,price_cents,period_start,period_end,source) values($1,'coaching','monthly',199900,current_date,current_date+27,'manual')", [id(6)]);
ok("a recorded hand-paid period still protects", await legacy(6), true);
const pay = (i, extra = {}) => { const r = { kind: "payment", occurred_on: "2027-01-01", amount_cents: 199900, category: "coaching", method: "gcash", client_key: "a:" + id(i), athlete_id: id(i), client_name: "P" + i, source: "manual", dedupe_key: "test:hand-payment:" + i, ...extra }, k = Object.keys(r); return rows(`insert into public.biz_ledger(${k.join(",")}) values(${k.map((_, x) => "$" + (x + 1)).join(",")})`, Object.values(r)); };
await pay(7); ok("a GCash payment without dates yet protects too", await legacy(7), true);
await rows("update public.biz_ledger set voided_at=now(), void_reason='test' where athlete_id=$1", [id(7)]); ok("a removed payment does not", await legacy(7), false);
await rows("insert into public.athlete_billing_accounts(athlete_id,billing_mode,legacy_protected) values($1,'legacy_manual',true) on conflict (athlete_id) do update set legacy_protected=true", [id(8)]); ok("a protected account stays protected", await legacy(8), true);
await db.exec(read(F + ".sql")); ok("running it twice keeps the first date", await rows("select value from public.athlevo_billing_settings where key='hand_assignment_is_client_until'"), until);
await db.exec(read(F + ".rollback.sql")); ok("undo restores the exact old rule", [await fn(), await legacy(5)], [was, true]);
console.log(`coach-before-checkout-db: ${n} passed`);
