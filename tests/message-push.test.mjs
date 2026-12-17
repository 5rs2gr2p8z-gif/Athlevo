/* Message notifications (Web Push): privacy, endpoint safety, encryption and clean-up. */
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import webpush from "web-push";
import ece from "http_ece";
import { cleanSubscription, isPushEndpoint, messageNotification, makePushService, pushConfig } from "../lib/server/pushNotifications.js";

let passed = 0, failed = 0;
const test = (name, condition) => {
  if (condition) { passed += 1; console.log(`PASS — ${name}`); }
  else { failed += 1; console.log(`FAIL — ${name}`); }
};

// A browser's key pair, as a real PushSubscription would hold it.
const ua = crypto.createECDH("prime256v1"); ua.generateKeys();
const uaAuth = crypto.randomBytes(16);
const keys = { p256dh: ua.getPublicKey().toString("base64url"), auth: uaAuth.toString("base64url") };
const vapid = webpush.generateVAPIDKeys();
const env = { VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey, VAPID_SUBJECT: "mailto:test@example.com" };

console.log("\n──── Endpoints and subscriptions ────");
test("FCM, Mozilla, Apple and Windows push services are accepted",
  ["https://fcm.googleapis.com/fcm/send/abc", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://web.push.apple.com/QK", "https://wns2-par02p.notify.windows.com/w/?token=x"].every(e => isPushEndpoint(e)));
test("any other address is refused (the server must not call arbitrary URLs)",
  ["http://fcm.googleapis.com/x", "https://evil.example.com/fcm.googleapis.com", "https://fcm.googleapis.com.evil.com/x", "https://127.0.0.1/x", "https://user:pw@fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x", "javascript:alert(1)"].every(e => !isPushEndpoint(e)));
test("a subscription with bad keys is refused", cleanSubscription({ endpoint: "https://fcm.googleapis.com/fcm/send/a", keys: { p256dh: "<script>", auth: "x" } }) === null);
test("a good subscription is kept as endpoint + keys only",
  JSON.stringify(Object.keys(cleanSubscription({ endpoint: "https://fcm.googleapis.com/fcm/send/a", keys, extra: 1 }))) === '["endpoint","p256dh","auth"]');

console.log("\n──── What the phone shows ────");
const toAthlete = messageNotification({ toApp: "athlete", fromName: "Coach Dean" });
const toCoach = messageNotification({ toApp: "studio", fromName: "Gia Guided", athleteId: "5a000000-0000-4000-8000-000000000003" });
test("athlete notification names the coach and opens the Coach tab", toAthlete.body === "New message from Coach Dean" && toAthlete.url === "/ai?screen=coach");
test("coach notification names the athlete and opens that conversation in Studio", toCoach.body === "New message from Gia Guided" && toCoach.url === "/athlevo-coach-studio#/messages/5a000000-0000-4000-8000-000000000003");
test("the notification builder has no way to include message text", !/body:\s*(message|text|value)/.test(readFileSync("./lib/server/pushNotifications.js", "utf8")) && messageNotification.length === 1);

console.log("\n──── Sending ────");
test("off unless both VAPID keys are set", pushConfig({}).enabled === false && pushConfig(env).enabled === true);
// The real encryption and VAPID signature: decrypt what web-push would send, as the browser does.
const details = webpush.generateRequestDetails({ endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys },
  JSON.stringify(toAthlete), { vapidDetails: { subject: env.VAPID_SUBJECT, publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY }, TTL: 60 });
const plain = ece.decrypt(details.body, { version: "aes128gcm", privateKey: ua, authSecret: uaAuth.toString("base64url") });
test("the payload decrypts on the device to the fixed notification", JSON.parse(plain.toString()).body === "New message from Coach Dean");
test("requests are signed with the VAPID key", /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=/.test(details.headers.Authorization));

const db = { rows: [
  { id: "s1", user_id: "u1", app: "athlete", endpoint: "https://fcm.googleapis.com/fcm/send/live", p256dh: keys.p256dh, auth: keys.auth },
  { id: "s2", user_id: "u1", app: "athlete", endpoint: "https://fcm.googleapis.com/fcm/send/gone", p256dh: keys.p256dh, auth: keys.auth },
  { id: "s3", user_id: "u1", app: "studio", endpoint: "https://fcm.googleapis.com/fcm/send/studio", p256dh: keys.p256dh, auth: keys.auth }
], deleted: [], posts: [] };
const read = async path => {
  const user = /user_id=eq\.([^&]+)/.exec(path)[1], app = (/app=eq\.([^&]+)/.exec(path) || [])[1];
  return { ok: true, rows: db.rows.filter(r => r.user_id === user && (!app || r.app === app)) };
};
const write = async (path, method, body) => {
  if (method === "DELETE") db.deleted.push(path);
  if (method === "POST") db.posts.push({ path, body });
  return { ok: true, rows: [] };
};
const sent = [];
const send = async (sub, body) => {
  sent.push({ endpoint: sub.endpoint, body: JSON.parse(body) });
  if (sub.endpoint.endsWith("/gone")) { const e = new Error("gone"); e.statusCode = 410; throw e; }
  return { statusCode: 201 };
};
const svc = makePushService({ read, write, env, send });
const out = await svc.notify("u1", "athlete", toAthlete);
test("each of the athlete's devices gets one notification; Studio devices get none", sent.length === 2 && sent.every(s => s.endpoint.includes("/fcm/send/") && !s.endpoint.endsWith("studio")) && out.sent === 1);
test("a device the push service reports gone (410) is removed", out.removed === 1 && db.deleted.some(p => p.includes("s2")));
const off = await makePushService({ read, write, env: {}, send }).notify("u1", "athlete", toAthlete);
test("nothing is sent when notifications are not set up", off.skipped === true && sent.length === 2);
const thrown = await makePushService({ read: async () => { throw new Error("db down"); }, write, env, send }).notify("u1", "athlete", toAthlete);
test("a database error never throws into the message send", thrown.sent === 0);
const bad = await svc.save("u1", "athlete", { endpoint: "https://evil.example.com/x", keys }, "UA");
test("saving a subscription to a non-push address is refused", bad.ok === false && bad.status === 400);
const good = await svc.save("u1", "studio", { endpoint: "https://fcm.googleapis.com/fcm/send/new", keys }, "UA");
test("saving a valid subscription upserts one row per device and app", good.ok && db.posts.at(-1).path.startsWith("push_subscriptions?on_conflict=endpoint,app") && db.posts.at(-1).body.user_id === "u1");

console.log("\n──── Wiring ────");
const api = readFileSync("./api/providers/index.js", "utf8");
const sw = readFileSync("./service-worker.js", "utf8");
test("athlete, app-coach, report-reply and Studio sends each trigger a notification",
  (api.match(/await notifyNewMessage\(/g) || []).length === 3 && /onMessageSent: notifyNewMessage/.test(api) && /deps\.onMessageSent/.test(readFileSync("./lib/server/coachStudio/endpoint.js", "utf8")));
test("only coaches and admins can register Studio notifications", /app === "studio"[\s\S]{0,200}canAccessCoachDashboard/.test(api));
test("the service worker opens only same-site links from a notification", /charAt\(0\) === "\/" && value\.charAt\(1\) !== "\/"/.test(sw));
test("signing out of the app or Studio stops this device's notifications",
  /AthlevoMessagePush\.disable/.test(readFileSync("./js/athleteMode.js", "utf8")) && /AthlevoMessagePush\.disable/.test(readFileSync("./js/coachStudio.js", "utf8")));

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
