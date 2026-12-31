/*
 * Coach Studio conversations: the in-memory store and the server rules behind it.
 * No network, no database. Run: node tests/coach-message-store.test.mjs
 */
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { makeCoachStudioHandler } from "../lib/server/coachStudio/endpoint.js";
import { makeMessageStore, validateCoachMessage, REACTIONS } from "../lib/server/coachMessaging.js";

let passed = 0, failed = 0;
const t = (name, ok, extra) => { if (ok) passed += 1; else { failed += 1; console.error("FAIL " + name, extra ?? ""); } };
const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));
const read = p => readFileSync(new URL("../" + p, import.meta.url), "utf8");

/* ── the store ── */
const win = { crypto: globalThis.crypto, navigator: {}, setTimeout, clearTimeout };
vm.runInNewContext(read("js/coachStudioMessageStore.js"), { window: win, setTimeout, clearTimeout, Promise, Date, console });
const ME = "coach", at = n => new Date(Date.UTC(2026, 11, 1) + n * 60000).toISOString();
const msg = (who, n, more) => ({ id: `${who}-${String(n).padStart(4, "0")}`, sender_role: "athlete", body: `${who} ${n}`, created_at: at(n), read_at: null, ...more });
function make(history, more) {
  const calls = [], held = [];
  const srv = { history, hold: false, fail: null, unread: {} };
  const page = (who, before) => {
    const all = srv.history[who].filter(m => !before || m.created_at < before), list = all.slice(-30).map(m => ({ ...m }));
    return { athlete: { id: who, name: who }, coach: { id: ME, name: "Coach", is_me: true }, thread: { messages: list, can_send: true, replies_enabled: true, photos_enabled: true, has_more: all.length > 30, before: all.length > 30 ? list[0].created_at : null } };
  };
  const answer = (op, p) => {
    if (srv.fail) throw Object.assign(new Error("no"), { status: srv.fail });
    if (op === "inbox") return { unread: 0, threads: Object.keys(srv.history).map(who => ({ coach_id: ME, athlete_id: who, athlete_name: who, coach_name: "Coach", is_mine: true, active: true, can_send: true, unread: srv.unread[who] || 0, last: srv.history[who].length ? (({ body, sender_role, created_at }) => ({ body, sender_role, created_at }))(srv.history[who].at(-1)) : null })) };
    if (op === "threads") return { threads: p.athlete_ids.split(",").map(w => page(w)) };
    return page(p.athlete_id, p.before);
  };
  const api = (op, p) => { calls.push({ op, p }); const value = (() => { try { return { ok: answer(op, p) }; } catch (e) { return { e }; } })();
    return new Promise((res, rej) => { const go = () => value.e ? rej(value.e) : res(value.ok); if (srv.hold) held.push(go); else setTimeout(go, 0); }); };
  const posts = [];
  const post = async (op, p) => { posts.push({ op, p }); await tick(1); if (srv.fail) throw Object.assign(new Error("no"), { status: srv.fail });
    if (op === "message_send") { const m = msg(p.athlete_id, 5000 + posts.length, { id: p.client_id, sender_role: "coach", body: p.body }); if (!srv.history[p.athlete_id].some(x => x.id === m.id)) srv.history[p.athlete_id].push(m); return { message: { ...m } }; } return { ok: true }; };
  const badges = [];
  const store = win.AthlevoStudioMessageStore.create({ api, post, me: { id: ME }, onUnread: n => badges.push(n), ...more });
  return { srv, calls, held, posts, store, badges };
}
const many = (who, n) => Array.from({ length: n }, (_, i) => msg(who, i + 1));

{
  const { srv, held, store } = make({ ana: many("ana", 5), ben: many("ben", 5) });
  await store.loadInbox();
  srv.hold = true;
  const a = store.conv("ana"), b = store.conv("ben");
  store.open(a); store.close(a); store.open(b); store.close(b); store.open(a);
  held.reverse().forEach(f => f()); await tick(5);
  t("slow answers land in the conversation they were asked for", a.messages.every(m => m.body.startsWith("ana")) && b.messages.every(m => m.body.startsWith("ben")) && a.messages.length === 5 && b.messages.length === 5);
}
{
  const { srv, calls, store, badges } = make({ ana: many("ana", 75), ben: many("ben", 3) });
  srv.unread = { ana: 2 };
  await store.loadInbox(); await store.warm();
  t("loading ahead uses one request and never the call that marks as read", calls.filter(c => c.op === "threads").length === 1 && !calls.some(c => c.op === "thread"));
  t("the unread count is untouched by loading ahead", badges.at(-1) === 2);
  const a = store.conv("ana");
  t("opening finds the messages already here", a.messages.length === 30);
  await store.open(a);
  t("opening marks as read and clears the count at once", calls.at(-1).p.peek === null && badges.at(-1) === 0);
  await store.loadInbox();
  t("an older inbox answer cannot bring the count back", badges.at(-1) === 0);
  const n = calls.length; store.close(a); await store.open(a);
  t("opening again straight away asks nothing", calls.length === n);
  await store.older(a); await store.older(a);
  t("earlier pages join without gaps or repeats", a.messages.length === 75 && a.messages.every((m, i) => m.body === "ana " + (i + 1)) && a.before === null);
  t("earlier pages are read without marking", calls.at(-1).p.peek === 1);
  for (let i = 0; i < 80; i++) srv.history.ana.push(msg("ana", 100 + i));
  await store.refresh(a, { mark: true });
  t("far behind: starts again from the newest page instead of hiding a gap", a.messages.length === 30 && a.before !== null);
}
{
  const { srv, posts, store } = make({ ana: many("ana", 2) });
  await store.loadInbox(); const a = store.conv("ana"); await store.open(a);
  const one = store.send(a, "one"), two = store.send(a, "two");
  t("a sent message is on screen before the server answers", a.messages.slice(-2).map(m => m.local).join() === "sending,sending");
  await Promise.all([one, two]);
  t("messages are saved in the order written, once each", posts.map(p => p.p.body).join() === "one,two" && a.messages.length === 4 && !a.messages.some(m => m.local));
  srv.fail = 500; await store.send(a, "three");
  const lost = a.messages.at(-1); t("a failed message stays, marked not sent", lost.local === "failed" && lost.body === "three");
  srv.fail = null; const id = lost.id; store.retry(a, id); await tick(10);
  t("trying again reuses the same id, so it cannot be saved twice", posts.at(-1).p.client_id === id && posts.at(-2).p.client_id === id && a.messages.filter(m => m.body === "three").length === 1);
  await store.react(a, "ana-0001", "🔥"); t("reaction", store.find(a, "ana-0001").coach_reaction === "🔥");
  srv.fail = 500; await store.react(a, "ana-0001", "👍").catch(() => {}); t("a refused reaction goes back", store.find(a, "ana-0001").coach_reaction === "🔥");
  srv.fail = 500; await store.refresh(a, { mark: true }); t("a network problem keeps the messages", a.messages.length === 5 && a.error);
  srv.fail = 403; await store.refresh(a, { mark: true }); t("a conversation the server refuses is forgotten", a.messages.length === 0 && !a.loaded);
}
{
  const { srv, held, store } = make({ ana: many("ana", 3) });
  await store.loadInbox(); const a = store.conv("ana"); srv.hold = true; store.open(a);
  store.destroy(); held.forEach(f => f()); await tick(5);
  t("after sign-out nothing is kept and late answers are dropped", a.messages.length === 0 && store.threads().length === 0);
}
{
  const seenRunning = [], lane = win.AthlevoStudioMessageStore.lane(); let running = 0;
  const job = name => async () => { running += 1; seenRunning.push([name, running]); await tick(2); running -= 1; };
  lane.enter(); const all = ["a", "b", "c"].map(n => lane.run("row", job(n))).concat(lane.run(null, job("page")), lane.run(null, async () => { throw new Error("x"); }), lane.run(null, job("last")));
  await tick(5); t("loading ahead waits for what the coach asked for", seenRunning.length === 0);
  lane.leave(); await Promise.all(all);
  t("passing over many rows loads only the last one, one request at a time", seenRunning.map(x => x[0]).join() === "c,page,last" && seenRunning.every(x => x[1] === 1));
}
{
  let since = Date.now() - 1000;
  const { srv, calls, store } = make({ ana: many("ana", 3), ben: many("ben", 3) }, { liveSince: () => since });
  await store.loadInbox(); const a = store.conv("ana"); await store.open(a); store.close(a);
  a.at -= 5000; let n = calls.length; await store.open(a); store.close(a);
  t("with the live channel an unchanged conversation is not asked for again", calls.length === n);
  srv.hold = true; const late = store.refresh(a); store.changed({ kind: "reaction", by: "athlete", coach_id: ME, athlete_id: "ana" }, () => true); srv.hold = false;
  t("a change during an answer is not lost", a.changedAt > 0);
  await tick(400); a.at = 0; n = calls.length; await Promise.race([store.open(a), tick(20)]);
  t("after a change it is asked for again", a.at === 0 || calls.length > n); store.close(a);
  since = 0; const b = store.conv("ben"); await store.open(b); store.close(b); b.at -= 5000; n = calls.length; await store.open(b);
  t("without the live channel opening always asks", calls.length === n + 1);
  since = Date.now() + 5; await tick(10); b.at = Date.now() - 5000; store.close(b); n = calls.length; await store.open(b);
  t("after the channel was away, opening asks again", calls.length === n + 1);
}
{
  const src = read("js/coachStudioMessageStore.js") + read("js/coachStudioMessages.js");
  t("conversations are never written to the device", !/localStorage|sessionStorage|indexedDB|caches\./.test(src));
  t("message text is only ever set as text", !/innerHTML|insertAdjacentHTML/.test(src));
  const studio = read("js/coachStudio.js");
  t("signing out empties the store", /function resetForSignOut\(\) \{[^}]*stopMessages\(\)/.test(studio) && /event === "SIGNED_OUT"\) stopMessages\(\)/.test(studio));
}

/* ── the server ── */
const D = "5a000000-0000-4000-8000-000000000001", E = "5a000000-0000-4000-8000-000000000002", MINE = "6b000000-0000-4000-8000-000000000001", THEIRS = "6b000000-0000-4000-8000-000000000002", M1 = "7c000000-0000-4000-8000-000000000001";
let writes = [], paths = [], rich = true, signs = 0;
const handler = makeCoachStudioHandler({
  sbRead: async p => {
    paths.push(p);
    if (p.startsWith("rpc/")) return { ok: false, rows: [] };
    if (p.startsWith("profiles?id=eq.")) return { ok: true, rows: [{ id: D, role: "coach", full_name: "Coach" }] };
    if (p.startsWith("coach_athlete_assignments?coach_id")) return { ok: true, rows: [{ coach_id: D, athlete_id: MINE, status: "active", permission_level: "read_write" }] };
    if (p.startsWith("profiles?id=in")) return { ok: true, rows: [D, MINE, THEIRS].filter(id => p.includes(id)).map(id => ({ id, full_name: "N" })) };
    if (p.startsWith("coach_messages") && p.includes("coach_reaction") && !rich) return { ok: false, rows: [] };
    if (p.startsWith("coach_messages")) return { ok: true, rows: [{ id: M1, coach_id: D, athlete_id: MINE, sender_user_id: MINE, sender_role: "athlete", body: "hi", created_at: "2026-12-01T00:00:00.123456+00:00", read_at: null, attachments: [{ path: `${D}/${MINE}/photo_000001.jpg`, type: "image/jpeg" }] }] };
    return { ok: true, rows: [] };
  },
  sbWrite: async (p, method, body) => { writes.push({ p, method, body }); return { ok: true, rows: [{ id: M1, coach_id: D, athlete_id: MINE, sender_role: "coach", sender_user_id: D, body: "x", created_at: "2026-12-01T00:00:00Z", ...body }] }; },
  getUser: async () => ({ id: D }), storage: { signDownloads: async l => { signs += l.length; return Object.fromEntries(l.map(p => [p, "https://s/" + p])); } }, env: {}
});
async function call(method, data) {
  let out; await handler({ method, headers: { authorization: "Bearer x" }, query: method === "GET" ? data : {}, body: method === "POST" ? data : {} }, { setHeader() {}, status: c => ({ json: b => { out = { status: c, body: b }; } }) }); return out;
}
let r = await call("GET", { op: "threads", athlete_ids: `${MINE},${THEIRS},nonsense` });
t("loading ahead leaves out athletes the coach may not see", r.body.threads.length === 1 && r.body.threads[0].athlete.id === MINE && !paths.some(p => p.startsWith("coach_messages") && p.includes(THEIRS)));
t("loading ahead marks nothing read and makes no photo links", writes.length === 0 && signs === 0 && r.body.threads[0].thread.messages[0].attachments[0].deferred === true);
r = await call("GET", { op: "thread", athlete_id: MINE, peek: "1" }); t("peek marks nothing read", writes.length === 0 && r.body.thread.messages.length === 1);
r = await call("GET", { op: "thread", athlete_id: MINE }); t("opening marks read, only up to what was shown", writes.length === 1 && writes[0].p.includes("created_at=lte.") && writes[0].body.read_at);
t("another coach's athlete is refused", (await call("GET", { op: "thread", athlete_id: THEIRS })).status === 403 && (await call("GET", { op: "thread", athlete_id: MINE, coach_id: E })).status === 403);
writes = [];
t("reacting to another coach's athlete is refused", (await call("POST", { op: "message_react", athlete_id: THEIRS, message_id: M1, emoji: "🔥" })).status === 403 && !writes.length);
t("only the six reactions are accepted", (await call("POST", { op: "message_react", athlete_id: MINE, message_id: M1, emoji: "<b>" })).status === 400 && !writes.length);
await call("POST", { op: "message_react", athlete_id: MINE, message_id: M1, emoji: "🔥" });
t("a reaction changes only the coach's own column in the coach's own conversation", JSON.stringify(writes[0].body) === '{"coach_reaction":"🔥"}' && writes[0].p.includes(`coach_id=eq.${D}`) && writes[0].p.includes(`athlete_id=eq.${MINE}`));
paths = []; await call("GET", { op: "thread", athlete_id: MINE, before: "2026-12-01T00:00:00Z_x),or=(id.not.is.null" });
t("a made-up page marker is ignored", !paths.some(p => p.includes("not.is.null")));
rich = false; r = await call("GET", { op: "thread", athlete_id: MINE });
t("before the database update: messages load, replies stay hidden", r.status === 200 && r.body.thread.messages.length === 1 && r.body.thread.replies_enabled === false);
{
  const saved = { id: M1, body: "x" }, st = makeMessageStore({ read: async p => ({ ok: true, rows: p.includes(M1) ? [saved] : [] }), write: async () => ({ ok: false, rows: [] }), storage: null });
  const again = await st.send({ coachId: D, athleteId: MINE, senderId: D, senderRole: "coach", value: { body: "x", id: M1 } });
  t("a message saved earlier is recognised, not sent (or announced) twice", again.ok && again.duplicate === true);
}
t("ids from the browser must be real ids", !validateCoachMessage({ body: "x", client_id: "1" }, { coachId: D, athleteId: MINE }).ok && !validateCoachMessage({ body: "x", reply_to: "1" }, { coachId: D, athleteId: MINE }).ok);
const sql = read("db/coach-studio/20261223000300_message_replies_reactions_realtime.sql"), athlete = read("js/athleteMode.js"), studioMsgs = read("js/coachStudioMessages.js");
t("server, database, Studio and app agree on the reactions", REACTIONS.every(e => sql.split(`'${e}'`).length === 3 && athlete.includes(`"${e}"`) && studioMsgs.includes(`"${e}"`)));
t("live notes never carry message text", !/jsonb_build_object\([^;]*body/.test(sql));

{
  let auth = 0, busy = false, down = false, now = 0, most = 0;
  const h2 = makeCoachStudioHandler({ sbWrite: async () => ({ ok: true, rows: [] }), env: {}, storage: null,
    getUser: async () => { auth += 1; await tick(3); if (busy) throw Object.assign(new Error("x"), { busy: true }); return { id: D }; },
    sbRead: async p => { now += 1; most = Math.max(most, now); await tick(2); now -= 1; if (down) return { ok: false, rows: [] };
      if (p.startsWith("profiles?id=eq.")) return { ok: true, rows: [{ id: D, role: "coach" }] };
      if (p.startsWith("coach_athlete_assignments?coach_id")) return { ok: true, rows: [{ coach_id: D, athlete_id: MINE, status: "active", permission_level: "read_write" }] };
      if (p.startsWith("profiles?id=in")) return { ok: true, rows: [{ id: MINE, full_name: "N" }] };
      return { ok: true, rows: [] }; } });
  const ask = (tok, q) => new Promise(done => h2({ method: "GET", headers: { authorization: "Bearer " + tok }, query: q }, { setHeader() {}, status: c => ({ json: b => done({ status: c, body: b }) }) }));
  const many12 = await Promise.all(Array.from({ length: 12 }, () => ask("t1", { op: "thread", athlete_id: MINE })));
  t("twelve requests at once check the sign-in once", auth === 1 && many12.every(x => x.status === 200));
  await ask("t1", { op: "overview", fresh: "1" }); t("one server never reads more than eight things at once", most <= 8, most);
  down = true; t("a database that does not answer is not reported as no access", (await ask("t1", { op: "inbox" })).status === 503); down = false;
  busy = true; t("a busy sign-in service does not sign the coach out", (await ask("t2", { op: "inbox" })).status === 503);
}

/* ── a new link for a photo that is opened later ── */
{
  const A = "5a000000-0000-4000-8000-0000000000aa", GONE = "6b000000-0000-4000-8000-000000000003", M2 = "7c000000-0000-4000-8000-000000000002";
  const file = (who, n) => ({ path: `${D}/${who}/photo_00000${n}.jpg`, type: "image/jpeg" });
  const rows = [
    { id: M1, coach_id: D, athlete_id: MINE, attachments: [file(MINE, 1), file(MINE, 2), file(THEIRS, 3)] },
    { id: M2, coach_id: E, athlete_id: THEIRS, attachments: [{ path: `${E}/${THEIRS}/photo_000009.jpg`, type: "image/jpeg" }] }
  ];
  let who = D, wrote = 0, signed = [];
  const h3 = makeCoachStudioHandler({ env: {}, getUser: async () => ({ id: who }), sbWrite: async () => { wrote += 1; return { ok: true, rows: [] }; },
    storage: { signDownloads: async list => { signed.push(...list); return Object.fromEntries(list.filter(p => !p.includes("photo_000002")).map(p => [p, "https://s/" + p + "?token=new"])); } },
    sbRead: async p => {
      if (p.startsWith("profiles?id=eq.")) return { ok: true, rows: [{ id: who, role: who === A ? "admin" : "coach" }] };
      if (p.startsWith("coach_athlete_assignments")) return { ok: true, rows: [
        { coach_id: D, athlete_id: MINE, status: "active", permission_level: "read_write" },
        { coach_id: E, athlete_id: THEIRS, status: "active", permission_level: "read_write" },
        { coach_id: D, athlete_id: GONE, status: "ended", permission_level: "read_write" }
      ].filter(r => (!/coach_id=eq\./.test(p) || p.includes(`coach_id=eq.${r.coach_id}`)) && (!p.includes("status=eq.active") || r.status === "active")) };
      if (p.startsWith("profiles?")) return { ok: true, rows: [D, E, MINE, THEIRS].map(id => ({ id, full_name: "N" })) };
      if (p.startsWith("coach_messages?id=eq.")) return { ok: true, rows: rows.filter(r => p.includes(`id=eq.${r.id}`) && p.includes(`coach_id=eq.${r.coach_id}`) && p.includes(`athlete_id=eq.${r.athlete_id}`)) };
      return { ok: true, rows: [] };
    } });
  const ask = q => new Promise(done => h3({ method: "GET", headers: { authorization: "Bearer " + who }, query: { op: "message_photos", ...q } }, { setHeader() {}, status: c => ({ json: b => done({ status: c, body: b }) }) }));
  const good = await ask({ athlete_id: MINE, message_id: M1 });
  t("the assigned coach gets new links, in the order the message shows them", good.status === 200 && good.body.photos.length === 3 && good.body.photos[0].includes("photo_000001"), good);
  t("a missing file, and a file outside this conversation, give no link", good.body.photos[1] === null && good.body.photos[2] === null && !signed.some(p => p.includes(THEIRS)));
  t("opening a photo marks nothing as read", wrote === 0);
  signed = [];
  const refused = [await ask({ athlete_id: THEIRS, message_id: M2 }), await ask({ athlete_id: THEIRS, coach_id: E, message_id: M2 }), await ask({ athlete_id: GONE, message_id: M1 })];
  t("another coach's athlete and an ended assignment are refused", refused.every(r => r.status === 403), refused);
  t("a message id from another conversation is not found", (await ask({ athlete_id: MINE, message_id: M2 })).status === 404 && (await ask({ athlete_id: MINE, message_id: "x),or=(id.not.is.null" })).status === 400);
  t("a refused request never makes a link", signed.length === 0);
  who = A;
  const byAdmin = await ask({ athlete_id: THEIRS, coach_id: E, message_id: M2 });
  t("an admin can open a photo in a coach's conversation", byAdmin.body.photos?.[0]?.includes("photo_000009"), byAdmin);
}

console.log(`coach-message-store: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
