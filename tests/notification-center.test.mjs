/*
 * Notification center: privacy of the wording, who may be told, duplicate protection, retries
 * and athlete Settings. Uses an in-memory stand-in for the PostgREST calls the server makes.
 * Run: node tests/notification-center.test.mjs
 */
import { readFileSync } from "node:fs";
import {
  notificationFor, recipientsFor, dedupeKeyFor, athleteWantsPush, firstName, coachLabel,
  makeNotificationCenter, NOTIFICATION_KINDS
} from "../lib/server/notificationCenter.js";

let passed = 0, failed = 0;
const test = (name, ok) => { if (ok) { passed += 1; console.log("PASS — " + name); } else { failed += 1; console.log("FAIL — " + name); } };

const ATH = "11111111-1111-4111-8111-111111111111";
const COACH = "22222222-2222-4222-8222-222222222222";
const OTHER_COACH = "33333333-3333-4333-8333-333333333333";
const ADMIN = "44444444-4444-4444-8444-444444444444";
const FORMER_COACH = "55555555-5555-4555-8555-555555555555";

/* ── wording ─────────────────────────────────────────────────────────── */
for (const kind of NOTIFICATION_KINDS) {
  const n = notificationFor(kind, { athleteId: ATH, athleteName: "Maria Santos Reyes", coachName: "Dean Castro", ref: "2026-12-21" });
  test(`${kind}: has a title, body, same-site url and tag`, n && n.title && n.body && n.url.startsWith("/") && !n.url.startsWith("//") && n.tag);
  test(`${kind}: first names only (no surname on a lock screen)`, !/Santos|Reyes|Castro/.test(n.title + n.body));
}
const src = readFileSync("./lib/server/notificationCenter.js", "utf8");
test("the wording takes no message body, pain or health field", !/\b(message_body|pain|athlete_notes|rpe|body:\s*ev\.)/i.test(src.slice(src.indexOf("export function notificationFor"), src.indexOf("export function dedupeKeyFor"))));
test("coach message opens the conversation", notificationFor("coach_message", {}).url === "/ai?open=coach");
test("plan change opens the calendar on the day", notificationFor("plan_updated", { ref: "2026-12-21" }).url === "/ai?open=calendar&date=2026-12-21");
test("a bad date is not put in the link", notificationFor("plan_updated", { ref: "x&evil=1" }).url === "/ai?open=calendar");
test("athlete message opens that thread in Coach Studio", notificationFor("athlete_message", { athleteId: ATH }).url === `/athlevo-coach-studio#/messages/${ATH}`);
test("registration opens the athlete profile", notificationFor("athlete_registered", { athleteId: ATH }).url === `/athlevo-coach-studio#/athlete/${ATH}`);
test("workout report opens the athlete's training", notificationFor("workout_report", { athleteId: ATH }).url.endsWith(`/athlete/${ATH}/training`));
test("coach label", coachLabel("Dean Castro") === "Coach Dean" && coachLabel("Coach Dean") === "Coach Dean" && coachLabel("") === "Your coach");
test("first name strips control characters", firstName("Ana\u0000\nLopez") === "Ana");

/* ── recipients ──────────────────────────────────────────────────────── */
const profiles = {
  [ATH]: { role: "athlete" }, [COACH]: { role: "coach" }, [OTHER_COACH]: { role: "coach" },
  [ADMIN]: { role: "admin" }, [FORMER_COACH]: { role: "athlete" }
};
const coaches = [
  { coach_id: COACH, athlete_id: ATH, status: "active" },
  { coach_id: FORMER_COACH, athlete_id: ATH, status: "active" } // demoted: no longer a coach
];
const ids = list => list.map(r => r.userId).sort();
test("athlete message goes only to the assigned thread coach",
  JSON.stringify(ids(recipientsFor({ kind: "athlete_message", athlete_id: ATH, coach_id: COACH }, { coaches, profiles }))) === JSON.stringify([COACH]));
test("athlete message to an unassigned coach goes nowhere",
  recipientsFor({ kind: "athlete_message", athlete_id: ATH, coach_id: OTHER_COACH }, { coaches, profiles }).length === 0);
test("workout report goes to active coaches whose role is still coach",
  JSON.stringify(ids(recipientsFor({ kind: "workout_report", athlete_id: ATH }, { coaches, profiles }))) === JSON.stringify([COACH]));
test("registration goes to founders and assigned coaches",
  JSON.stringify(ids(recipientsFor({ kind: "athlete_registered", athlete_id: ATH }, { coaches, profiles }))) === JSON.stringify([COACH, ADMIN].sort()));
test("founder list from ADMIN_USER_IDS is included",
  ids(recipientsFor({ kind: "onboarding_completed", athlete_id: ATH }, { coaches: [], profiles: {}, admins: [OTHER_COACH] })).includes(OTHER_COACH));
test("an unrelated coach is never told about an athlete",
  !ids(recipientsFor({ kind: "trial_started", athlete_id: ATH }, { coaches, profiles })).includes(OTHER_COACH));
test("athlete-facing kinds go to the athlete only, in the athlete app",
  JSON.stringify(recipientsFor({ kind: "plan_updated", athlete_id: ATH }, { coaches, profiles })) === JSON.stringify([{ userId: ATH, app: "athlete" }]));
test("nobody is told about their own action",
  !ids(recipientsFor({ kind: "athlete_registered", athlete_id: ADMIN }, { coaches: [], profiles })).includes(ADMIN));

/* ── dedupe keys and preferences ─────────────────────────────────────── */
test("a message is keyed by its id", dedupeKeyFor("coach_message", { messageId: "m1" }) === "msg:m1");
test("a burst of plan edits in 10 minutes shares one key",
  dedupeKeyFor("plan_updated", { athleteId: ATH, nowMs: 600000 * 5 + 1000 }) === dedupeKeyFor("plan_updated", { athleteId: ATH, nowMs: 600000 * 5 + 590000 }));
test("a review is keyed by workout, once", dedupeKeyFor("report_reviewed", { athleteId: ATH, messageId: "s1" }) === `reviewed:${ATH}:s1`);
test("a review opens the calendar on the workout's day", notificationFor("report_reviewed", { ref: "2026-12-19" }).url === "/ai?open=calendar&date=2026-12-19");
test("Settings' workout feedback switch also covers reviews", athleteWantsPush("report_reviewed", { push_report_feedback: false }) === false);
test("a workout report is keyed by workout", dedupeKeyFor("workout_report", { athleteId: ATH, ref: "s1" }) === `report:${ATH}:s1`);
test("Settings can silence plan pushes", athleteWantsPush("plan_published", { push_plan_updates: false }) === false);
test("defaults allow push", athleteWantsPush("coach_message", null) === true);

/* ── the dispatcher against an in-memory database ───────────────────── */
function fakeDb() {
  const t = { notification_events: [], notifications: [], profiles: Object.entries(profiles).map(([id, p]) => ({ id, full_name: id === ATH ? "Maria Santos" : "Dean Castro", ...p })),
    coach_athlete_assignments: coaches.map(c => ({ ...c })), notification_preferences: [] };
  let seq = 0;
  const parse = path => {
    const [table, qs] = path.split("?");
    const params = new URLSearchParams(qs || "");
    return { table, params };
  };
  const match = (row, params) => {
    for (const [k, v] of params) {
      if (["select", "order", "limit", "on_conflict", "or"].includes(k)) continue;
      const [op, ...rest] = v.split("."); const val = rest.join(".");
      const cell = row[k];
      if (op === "eq" && String(cell) !== val) return false;
      if (op === "is" && val === "null" && cell != null) return false;
      if (op === "lt" && !(Number(cell) < Number(val))) return false;
      if (op === "gt" && !(String(cell) > val)) return false;
      if (op === "in") { const set = val.replace(/^\(|\)$/g, "").split(","); if (!set.includes(String(cell))) return false; }
    }
    return true;
  };
  const read = async path => {
    const { table, params } = parse(path);
    let rows = (t[table] || []).filter(r => match(r, params));
    if (params.get("limit")) rows = rows.slice(0, Number(params.get("limit")));
    return { ok: true, rows: rows.map(r => ({ ...r })) };
  };
  const write = async (path, method, body, prefer = "") => {
    const { table, params } = parse(path);
    if (!t[table]) t[table] = [];
    if (method === "POST") {
      const list = Array.isArray(body) ? body : [body];
      const conflict = (params.get("on_conflict") || "").split(",").filter(Boolean);
      const out = [];
      for (const b of list) {
        const existing = conflict.length ? t[table].find(r => conflict.every(c => String(r[c]) === String(b[c]))) : null;
        if (existing) { if (/merge-duplicates/.test(prefer)) Object.assign(existing, b); continue; }
        const row = { id: `id-${++seq}`, created_at: new Date().toISOString(), attempts: 0, processed_at: null, claimed_at: null, read_at: null, ...b };
        t[table].push(row); out.push({ ...row });
      }
      return { ok: true, rows: out };
    }
    if (method === "PATCH") {
      const rows = t[table].filter(r => match(r, params));
      rows.forEach(r => Object.assign(r, body));
      return { ok: true, rows: rows.map(r => ({ ...r })) };
    }
    return { ok: true, rows: [] };
  };
  return { t, read, write };
}

const db = fakeDb();
const sent = [];
const push = { notify: async (userId, app, n) => { sent.push({ userId, app, ...n }); return { sent: 1 }; } };
const center = makeNotificationCenter({ read: db.read, write: db.write, push, env: {} });

const first = await center.emit({ kind: "athlete_message", athleteId: ATH, coachId: COACH, messageId: "m-1" });
test("an athlete message reaches the coach once", first.recipients === 1 && sent.length === 1 && sent[0].userId === COACH && sent[0].app === "studio");
test("the push says who wrote, not what", sent[0].body === "New message from Maria");
const again = await center.emit({ kind: "athlete_message", athleteId: ATH, coachId: COACH, messageId: "m-1" });
test("the same message id is never queued or pushed twice", again.duplicate === true && sent.length === 1);

// A crash after the inbox write: the retry writes nothing new and pushes nothing new.
const ev = db.t.notification_events[0];
ev.processed_at = null; ev.claimed_at = null;
await center.dispatch(ev.id);
test("a retried event does not push again", sent.length === 1 && db.t.notifications.length === 1);

// Two servers dispatching the same new event: only one claims it.
const q = await center.enqueue({ kind: "workout_report", athleteId: ATH, ref: "session-9" });
const [a, b] = await Promise.all([center.dispatch(q.id), center.dispatch(q.id)]);
test("only one dispatcher handles an event", [a, b].filter(x => x.skipped).length === 1 && sent.length === 2);

// Athlete muted plan pushes: the in-app list still gets it, the phone does not.
db.t.notification_preferences.push({ user_id: ATH, push_plan_updates: false });
await center.emit({ kind: "plan_updated", athleteId: ATH, coachId: COACH, ref: "2026-12-22" });
test("muted kinds stay in the in-app list", db.t.notifications.some(n => n.kind === "plan_updated" && n.recipient_id === ATH));
test("muted kinds are not pushed", !sent.some(s => s.userId === ATH));
await center.emit({ kind: "coach_message", athleteId: ATH, coachId: COACH, messageId: "m-2" });
test("other kinds still push to the athlete", sent.some(s => s.userId === ATH && s.body === "New message from Coach Dean"));

// Inbox and read state, only for the caller.
const inbox = await center.list(ATH, "athlete");
test("the athlete sees their own two notifications", inbox.ok && inbox.items.length === 2 && inbox.unread === 2);
await center.markRead(ATH, "athlete", { kinds: ["coach_message"] });
test("opening the conversation marks messages read", (await center.list(ATH, "athlete")).unread === 1);
const coachInbox = await center.list(COACH, "studio");
test("the coach's list is separate", coachInbox.items.length === 2 && coachInbox.items.every(n => n.recipient_id === undefined || n.recipient_id === COACH));

// Drain picks up events queued by database triggers.
db.t.notification_events.push({ id: "trig-1", kind: "athlete_registered", athlete_id: ATH, coach_id: null, ref: null,
  dedupe_key: "registered:" + ATH, attempts: 0, processed_at: null, claimed_at: null, created_at: new Date().toISOString() });
const drained = await center.drain();
test("drain delivers a trigger-queued registration to founders", drained.dispatched === 1 && sent.some(s => s.userId === ADMIN && s.title === "New athlete"));
test("drain does not deliver it twice", (await center.drain()).dispatched === 0);

test("unknown kinds are refused", (await center.enqueue({ kind: "payment_due", athleteId: ATH })).ok === false);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
