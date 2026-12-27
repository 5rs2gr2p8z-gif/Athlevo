/* Message notifications: separate from reminders, each athlete's choice, quiet hours, held once. Needs PGLITE_DIR. */
import assert from "node:assert/strict";
import { loadPGlite, openRetentionDb, service, CONTROLS, MILESTONES } from "./fixtures/retention-db.mjs";
import { read } from "./fixtures/business-db.mjs";
import { makeMessageNotify } from "../lib/server/messageNotify.js";
import { makeEngagement } from "../lib/server/engagement/endpoint.js";

const PGlite = await loadPGlite();
if (!PGlite) { console.log("message-notify: skipped (set PGLITE_DIR to run)"); process.exit(0); }
const db = await openRetentionDb(PGlite), svc = service(db);
let clock = "2026-12-16T02:00:00Z", messagesOn = true, remindersOn = false; // 10:00 in Manila
const pushed = [], push = () => ({ config: { enabled: true }, notify: async (id, app, n) => { pushed.push({ id, app, ...n }); return { sent: 1 }; } });
const msg = makeMessageNotify({ read: svc.sbRead, write: svc.sbWrite, push, on: () => messagesOn, now: () => clock });
const eng = makeEngagement({ ...svc, getUser: async t => ({ id: t }), push, messages: msg, notificationsOn: () => remindersOn, now: () => clock });
const person = async (name, role) => { const id = (await db.query("insert into auth.users (email) values ($1) returning id", [name + "@example.test"])).rows[0].id;
  await db.query("insert into public.profiles (id, role, full_name, email) values ($1,$2,$3,$4)", [id, role, name, name + "@example.test"]); return id; };
const coach = await person("Sam", "coach"), ana = await person("Ana", "athlete");
const write = role => db.query("insert into public.coach_messages (coach_id, athlete_id, sender_user_id, sender_role, body, created_at) values ($1,$2,$3,$4,'secret words',$5)", [coach, ana, role === "coach" ? coach : ana, role, clock]);
const send = async role => { await write(role); return msg.newMessage({ coachId: coach, athleteId: ana, senderRole: role }); };
const save = async b => { let out; await eng.athlete({ method: "POST", headers: { authorization: "Bearer " + ana }, body: { op: "preferences", tz: "Asia/Manila", ...b } }, { setHeader() {}, status(c) { this.c = c; return this; }, json(x) { out = [this.c, x]; } }); return out; };
const held = async () => (await db.query("select * from message_push_held")).rows.length;
const run = async () => { await db.query("update engagement_dispatch_config set last_run = null"); return eng.runDispatch(); };

// Reminders are off the whole time: messages still arrive, both ways.
assert.equal(await send("coach"), true); assert.deepEqual([pushed[0].id, pushed[0].app, pushed[0].body], [ana, "athlete", "New message from Coach Sam"]);
assert.equal(await send("athlete"), true); assert.deepEqual([pushed[1].id, pushed[1].app], [coach, "studio"]);
assert.ok(pushed.every(p => !/secret/.test(JSON.stringify(p))), "never the message itself");
messagesOn = false; assert.equal(await send("coach"), false); messagesOn = true;

// The athlete's own choice, saved without touching the others.
let [code, home] = await save({ messages_on: false });
assert.equal(code, 200); assert.equal(home.preferences.messages_on, false); assert.equal(home.preferences.reviews_on, true); assert.equal(home.message_alerts, true); assert.equal(home.reminders, false);
assert.equal(await send("coach"), false); await save({ messages_on: true });

// Quiet hours: held, told once afterwards, only while unread.
const n = pushed.length; clock = "2026-12-16T15:00:00Z"; // 23:00
await send("coach"); await send("coach"); assert.equal(pushed.length, n); assert.equal(await held(), 1);
await run(); assert.equal(pushed.length, n, "still quiet"); assert.equal(await held(), 1);
clock = "2026-12-16T23:05:00Z"; // 07:05
await Promise.all([run(), run(), msg.deliverHeld()]); assert.equal(pushed.length, n + 1, "one notification for the night, even with runs at once"); assert.equal(await held(), 0);
clock = "2026-12-17T15:00:00Z"; await send("coach"); await db.query("update coach_messages set read_at = now()");
clock = "2026-12-17T23:05:00Z"; await run(); assert.equal(pushed.length, n + 1, "already read: nothing to say");
clock = "2026-12-18T15:00:00Z"; await send("coach"); await save({ messages_on: false });
clock = "2026-12-18T23:05:00Z"; await run(); assert.equal(pushed.length, n + 1, "switched off while waiting"); assert.equal(await held(), 0);

// Choices that cannot be read are not a yes; a failure never reaches the sender.
const broken = makeMessageNotify({ read: async () => ({ ok: false, rows: [] }), write: svc.sbWrite, push, on: () => true, now: () => clock });
assert.equal(await broken.newMessage({ coachId: coach, athleteId: ana, senderRole: "coach" }), false);
const throwing = makeMessageNotify({ read: async () => { throw new Error("down"); }, write: svc.sbWrite, push, on: () => true });
assert.equal(await throwing.newMessage({ coachId: coach, athleteId: ana, senderRole: "athlete" }), false);

// Scheduled kinds through the real run: rest day silent, recorded run counts, milestone once.
remindersOn = true; messagesOn = false; clock = "2026-12-22T23:10:00Z"; const today = "2026-12-23"; // Wednesday 07:10
await db.query("insert into athlete_app_days (user_id, day) values ($1,'2026-12-22')", [ana]);
const add = async (type, date = today) => (await db.query("insert into training_sessions (user_id, session_date, title, session_type, duration_minutes) values ($1,$2,'x',$3,40) returning id", [ana, date, type])).rows[0].id;
await save({ messages_on: true, workout_on: true }); let at = pushed.length;
await add("recovery"); await run(); assert.equal(pushed.length, at, "a recovery day is left alone");
await db.query("delete from training_sessions"); await add("easy");
await db.query("insert into activities (user_id, start_date, moving_time_seconds, distance_meters) values ($1,'2026-12-22T21:00:00Z',2400,6000)", [ana]);
await run(); assert.equal(pushed.length, at, "this morning's recorded run is already the workout");
await db.query("delete from activities"); await run(); assert.equal(pushed.length, at + 1); assert.match(pushed.at(-1).body, /workout planned today/);
await db.query("delete from engagement_notifications"); await save({ workout_on: false, weekly_on: false, milestones_on: true });
for (let i = 0; i < 10; i += 1) { const id = await add("easy", "2026-12-0" + (i % 9 + 1)); await db.query("insert into workout_execution_records (user_id, training_session_id, status, completed_at) values ($1,$2,'completed',$3)", [ana, id, i < 9 ? "2026-12-10T00:00:00Z" : "2026-12-22T10:00:00Z"]); }
at = pushed.length; await run(); assert.equal(pushed.length, at + 1); assert.match(pushed.at(-1).body, /10 workouts/);
clock = "2026-12-23T23:10:00Z"; await run(); assert.equal(pushed.length, at + 1, "the same milestone is not repeated the next day");

// The milestone switch: whoever had the combined one keeps both, and a second run changes nobody's choice.
const both = async () => (await db.query("select weekly_on, milestones_on from engagement_preferences")).rows;
await db.query("update engagement_preferences set weekly_on = true");
await db.exec(read(MILESTONES + ".rollback.sql")); await db.exec(read(MILESTONES + ".sql"));
assert.ok((await both()).length > 0 && (await both()).every(r => r.weekly_on && r.milestones_on));
await db.query("update engagement_preferences set milestones_on = false"); await db.exec(read(MILESTONES + ".sql"));
assert.ok((await both()).every(r => r.weekly_on && !r.milestones_on));
await db.exec(read(MILESTONES + ".rollback.sql"));
await db.exec(read(CONTROLS + ".rollback.sql")); await db.exec(read(CONTROLS + ".sql")); await db.exec(read(MILESTONES + ".sql"));
console.log("message-notify: all passed");
