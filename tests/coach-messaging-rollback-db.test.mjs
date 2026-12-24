/*
 * The replies / reactions / live updates database change and its rollback, run against a real
 * (in-memory) PostgreSQL: existing messages must come through both unchanged.
 * Needs PGlite, like tests/whop-coaching-billing-db.test.mjs. Without it: SKIP, exit 0.
 *   PGLITE_DIR=/folder/with/node_modules/@electric-sql/pglite node tests/coach-messaging-rollback-db.test.mjs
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
} catch { console.log("SKIP coach-messaging-rollback-db: @electric-sql/pglite not available (set PGLITE_DIR)"); process.exit(0); }
const read = f => readFileSync(join(ROOT, f), "utf8");
const db = new PGlite();
const rows = async (q, p) => (await db.query(q, p)).rows;
const NAME = "db/coach-studio/20261223000300_message_replies_reactions_realtime";
const up = read(NAME + ".sql"), down = read(NAME + ".rollback.sql");

await db.exec(read("tests/fixtures/whop-billing-db-stubs.sql"));
// The messages table as it is in production before this change, and Supabase's live channel.
await db.exec(`
  create table public.coach_messages (
    id uuid primary key default gen_random_uuid(), coach_id uuid not null references auth.users(id) on delete cascade,
    athlete_id uuid not null references auth.users(id) on delete cascade, sender_user_id uuid not null references auth.users(id) on delete cascade,
    sender_role text not null check (sender_role in ('coach','athlete')), body text not null, created_at timestamptz not null default now(),
    read_at timestamptz, attachments jsonb not null default '[]');
  create index coach_messages_thread_created_idx on public.coach_messages (coach_id, athlete_id, created_at);
  create schema realtime; create table realtime.messages (id serial, topic text, extension text, payload jsonb); alter table realtime.messages enable row level security;
  create function realtime.topic() returns text language sql stable as $$ select null::text $$;
  create function realtime.send(p jsonb, event text, topic text, private boolean) returns void language sql as $$ insert into realtime.messages(topic, extension, payload) values (topic, 'broadcast', p) $$;
  create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;`);
const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc", A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
await rows("insert into auth.users(id,email) values ($1,'c'),($2,'a'),($3,'b')", [C, A, B]);
await rows("insert into public.profiles(id,role,full_name) values ($1,'coach','C'),($2,'athlete','A'),($3,'athlete','B')", [C, A, B]);
for (const [who, n] of [[A, 30], [B, 12]]) await rows(`insert into public.coach_messages(coach_id,athlete_id,sender_user_id,sender_role,body,created_at,read_at,attachments)
  select $1::uuid,$2::uuid,case when i%2=0 then $1::uuid else $2::uuid end,case when i%2=0 then 'coach' else 'athlete' end,'message '||i||' 👍',now()-i*interval '1 hour',case when i>4 then now() end,
  case when i%5=0 then '[{"path":"p","type":"image/jpeg"}]'::jsonb else '[]'::jsonb end from generate_series(1,$3::int) i`, [C, who, n]);

const print = async () => (await rows("select count(*)::int n, md5(string_agg(concat_ws('|',id,coach_id,athlete_id,sender_user_id,sender_role,body,created_at,read_at,attachments),',' order by id)) h from public.coach_messages"))[0];
const shape = async () => JSON.stringify([
  await rows("select column_name,data_type,is_nullable from information_schema.columns where table_name='coach_messages' and table_schema='public' order by 1"),
  await rows("select conname,pg_get_constraintdef(oid) d from pg_constraint where conrelid='public.coach_messages'::regclass order by 1"),
  await rows("select indexdef from pg_indexes where tablename='coach_messages' order by 1"),
  await rows("select tgname from pg_trigger where tgrelid='public.coach_messages'::regclass and not tgisinternal"),
  await rows("select policyname from pg_policies"), await rows("select proname from pg_proc where proname ~ 'coach_'")]);
let passed = 0; const ok = (name, a, b) => { assert.deepEqual(a, b, name); passed += 1; console.log("  ok  " + name); };

const data = await print(), before = await shape();
await db.exec(up); ok("applying keeps every message exactly", await print(), data);
await db.exec(up); ok("applying twice is safe", await print(), data);
const inbox = await rows("select athlete_id, unread::int from public.coach_studio_inbox($1) order by 1", [C]);
ok("the inbox counts unread athlete messages", inbox, [{ athlete_id: A, unread: 2 }, { athlete_id: B, unread: 2 }]);
const [m] = await rows("select id from public.coach_messages where athlete_id=$1 limit 1", [A]);
await assert.rejects(rows("insert into public.coach_messages(coach_id,athlete_id,sender_user_id,sender_role,body,reply_to) values ($1,$2,$1,'coach','x',$3)", [C, B, m.id])); passed += 1;
const [r] = await rows("insert into public.coach_messages(coach_id,athlete_id,sender_user_id,sender_role,body,reply_to) values ($1,$2,$1,'coach','a reply',$3) returning id", [C, A, m.id]);
await rows("update public.coach_messages set athlete_reaction='🔥' where id=$1", [r.id]);
ok("live notes go to both people and hold no message text", (await rows("select count(*)::int n, bool_or(payload::text like '%a reply%') leak from realtime.messages"))[0], { n: 4, leak: false });
const used = await print();
await db.exec(down); ok("rolling back keeps every message, including ones sent since", await print(), used);
ok("rolling back restores the table exactly as it was", await shape(), before);
await rows("insert into public.coach_messages(coach_id,athlete_id,sender_user_id,sender_role,body) values ($1,$2,$1,'coach','sent by the previous version')", [C, A]);
await db.exec(down); await db.exec(up); ok("it can be applied again after a rollback", (await print()).n, used.n + 1);
console.log(`coach-messaging-rollback-db: ${passed} passed`);
