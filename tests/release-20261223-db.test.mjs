/*
 * The four database updates of the 2026-12-23 release, applied together in release order to a real
 * (in-memory) PostgreSQL that starts as production does, then undone in reverse order.
 * Existing clients' agreed prices, prepaid periods, manual billing, roster and messages must come
 * through both unchanged. Needs PGlite, like tests/whop-coaching-billing-db.test.mjs.
 *   PGLITE_DIR=/folder/with/node_modules/@electric-sql/pglite node tests/release-20261223-db.test.mjs
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
let PGlite;
try {
  const req = createRequire(join(process.env.PGLITE_DIR || ROOT, "package.json"));
  ({ PGlite } = await import(pathToFileURL(req.resolve("@electric-sql/pglite")).href));
} catch { console.log("SKIP release-20261223-db: @electric-sql/pglite not available (set PGLITE_DIR)"); process.exit(0); }
const read = f => readFileSync(join(ROOT, f), "utf8");
const db = new PGlite();
const rows = async (q, p) => (await db.query(q, p)).rows;
const W = "db/whop-billing/", M = "db/coach-studio/20261223000300_message_replies_reactions_realtime";
const RELEASE = [W + "20261223000100_signup_auto_assignment", W + "20261223000200_manual_renewals", W + "20261223000300_manual_trials", M];

await db.exec(read("tests/fixtures/whop-billing-db-stubs.sql"));
await db.exec(read("db/coach-studio/20261216000100_coach_studio_phase1.sql"));
await db.exec(`
  create table public.coach_messages (
    id uuid primary key default gen_random_uuid(), coach_id uuid not null references auth.users(id) on delete cascade,
    athlete_id uuid not null references auth.users(id) on delete cascade, sender_user_id uuid not null references auth.users(id) on delete cascade,
    sender_role text not null check (sender_role in ('coach','athlete')), body text not null, created_at timestamptz not null default now(),
    read_at timestamptz, attachments jsonb not null default '[]');
  create schema if not exists realtime; create table realtime.messages (id serial, topic text, extension text, payload jsonb); alter table realtime.messages enable row level security;
  create function realtime.topic() returns text language sql stable as $$ select null::text $$;
  create function realtime.send(p jsonb, event text, topic text, private boolean) returns void language sql as $$ insert into realtime.messages(topic, extension, payload) values (topic, 'broadcast', p) $$;
  create or replace function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;`);

// Existing clients: one on an older agreed price, one prepaid for 3 months, one app-only account.
const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc", L1 = "11111111-1111-4111-8111-111111111111", L2 = "22222222-2222-4222-8222-222222222222", L3 = "33333333-3333-4333-8333-333333333333";
await rows("insert into auth.users(id,email,created_at) values ($1,'c@t',now()-interval '300 days'),($2,'1@t',now()-interval '200 days'),($3,'2@t',now()-interval '90 days'),($4,'3@t',now()-interval '30 days')", [C, L1, L2, L3]);
await rows("insert into public.profiles(id,role,full_name) values ($1,'coach','C'),($2,'athlete','A'),($3,'athlete','B'),($4,'athlete','D')", [C, L1, L2, L3]);
await rows("insert into public.coach_athlete_assignments(coach_id,athlete_id,status,permission_level) values ($1,$2,'active','read_write'),($1,$3,'active','read_write')", [C, L1, L2]);
await rows(`insert into public.coaching_enrollments(athlete_id,tier,billing_period,price_cents,period_start,period_end,is_legacy_pricing,legacy_arrangement) values
  ($1,'guided','monthly',299700,current_date-10,current_date+20,true,'guided_2997'),($2,'guided','quarterly',450000,current_date-40,current_date+50,true,'agreed')`, [L1, L2]);
await rows("insert into public.subscriptions(user_id,plan_id,status,provider,provider_subscription_id) values ($1,'performance','active','whop','mem_OLD')", [L1]);
await rows("insert into public.payment_transactions(user_id,provider,amount_cents,status) values ($1,'gcash_manual',299700,'paid')", [L1]);
await rows(`insert into public.coach_messages(coach_id,athlete_id,sender_user_id,sender_role,body,created_at) select $1::uuid,$2::uuid,$2::uuid,'athlete','message '||i,now()-i*interval '1 hour' from generate_series(1,20) i`, [C, L1]);

// Production before this release.
for (const f of ["20261218000100_whop_coaching_billing", "20261221000100_athlevo_coaching_offer", "20261221000200_self_serve_trial"]) await db.exec(read(W + f + ".sql"));

const TABLES = ["coaching_enrollments", "athlete_billing_accounts", "coach_athlete_assignments", "subscriptions", "payment_transactions", "coach_messages", "coaching_subscriptions"];
const ADDED = ["is_trial", "renewal_period_choice", "kind", "renewal_of_enrollment", "renewal_first_charge_at", "renewal_authorized_at", "renewal_created_by", "billing_switched_at", "reply_to", "coach_reaction", "athlete_reaction"];
const snap = async () => { const o = {}; for (const t of TABLES) o[t] = (await rows(`select (to_jsonb(x) - $1::text[])::text r from public.${t} x order by 1`, [ADDED])).map(r => r.r); return o; };
const standing = async () => rows("select id, public.athlevo_billing_mode(id) billing, public.athlevo_is_legacy_account(id) manual, public.athlevo_self_serve_trial_state(id)::text trial from public.profiles where role='athlete' order by id");
const fns = async () => JSON.stringify(await rows("select p.proname, md5(pg_get_functiondef(p.oid)) h from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind='f' order by 1,2"));
const cols = async () => JSON.stringify(await rows("select table_name,column_name,data_type from information_schema.columns where table_schema='public' and table_name = any($1) order by 1,2", [TABLES]));
let passed = 0; const ok = (name, a, b) => { assert.deepEqual(a, b, name); passed += 1; console.log("  ok  " + name); };

const data = await snap(), who = await standing(), code = await fns(), shape = await cols();
if (process.env.SHOW_HASHES) console.log(JSON.parse(code).filter(f => /legacy_account|apply_whop|subscriptions_guard|billing_mode|enrollment_guard|self_serve/.test(f.proname)));
for (const f of RELEASE) { await db.exec(read(f + ".sql")); ok("existing records unchanged after " + f.split("/").pop(), await snap(), data); }
ok("every existing client keeps the same billing standing", await standing(), who);
for (const f of RELEASE) await db.exec(read(f + ".sql"));
ok("applying the release twice changes nothing", await snap(), data);
for (const f of [...RELEASE].reverse()) { await db.exec(read(f + ".rollback.sql")); ok("existing records unchanged after undoing " + f.split("/").pop(), await snap(), data); }
ok("every client's billing standing is as before after the rollback", await standing(), who);
ok("the rollback restores every function", await fns(), code);
ok("the rollback restores the table columns", await cols(), shape);
for (const f of RELEASE) await db.exec(read(f + ".sql"));
ok("the release can be applied again after a rollback", await snap(), data);
console.log(`release-20261223-db: ${passed} passed`);
