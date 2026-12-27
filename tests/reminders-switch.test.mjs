/* The scheduler's on and off scripts on a real in-memory PostgreSQL, with a stand-in for pg_cron. Needs PGLITE_DIR. */
import assert from "node:assert/strict";
import { loadPGlite, openRetentionDb } from "./fixtures/retention-db.mjs";
import { read } from "./fixtures/business-db.mjs";

const PGlite = await loadPGlite();
if (!PGlite) { console.log("reminders-switch: skipped (set PGLITE_DIR to run)"); process.exit(0); }
const db = await openRetentionDb(PGlite);
const on = read("db/retention/reminders-on.sql").replace(/^create extension.*$/gm, ""), off = read("db/retention/reminders-off.sql");
const url = async () => (await db.query("select url from public.engagement_dispatch_config")).rows[0].url;
const jobs = async () => (await db.query("select * from cron.job")).rows;

assert.equal(await url(), null, "a release leaves the scheduler without an address");
await db.exec(off); // works where pg_cron was never installed
await assert.rejects(db.exec(on)); await db.exec("rollback");
assert.equal(await url(), null, "a failed switch-on changes nothing");

await db.exec(`create schema cron; create table cron.job (jobid bigserial primary key, jobname text, schedule text, command text);
  create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job (jobname, schedule, command) values (n, s, c) returning jobid $$;
  create function cron.unschedule(i bigint) returns boolean language sql as $$ delete from cron.job where jobid = i returning true $$;
  insert into cron.job (jobname, schedule, command) values ('someone-else', '* * * * *', 'select 1');`);
await db.exec(on); await db.exec(on);
assert.equal(await url(), "https://athlevo.org/api/providers?action=engagement_dispatch");
assert.deepEqual((await jobs()).map(j => j.jobname).sort(), ["athlevo-engagement-dispatch", "someone-else"], "one timer, however often it is run");
await db.exec(off); await db.exec(off);
assert.equal(await url(), null);
assert.deepEqual((await jobs()).map(j => j.jobname), ["someone-else"], "only its own timer is removed");
console.log("reminders-switch: ok");
