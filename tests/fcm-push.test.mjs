/* Native Android push (Firebase Cloud Messaging): config, signing, message privacy, token clean-up. */
import crypto from "node:crypto";
import { fcmConfig, isFcmToken, fcmMessage, signedAssertion, makeFcmService, combinePush, ANDROID_CHANNEL_ID } from "../lib/server/fcmPush.js";

let passed = 0, failed = 0;
const test = (name, ok) => { if (ok) { passed += 1; console.log("PASS — " + name); } else { failed += 1; console.log("FAIL — " + name); } };

const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const account = { project_id: "athlevo-test", client_email: "push@athlevo-test.iam.gserviceaccount.com",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }) };
const env = { FCM_SERVICE_ACCOUNT_JSON: JSON.stringify(account) };

test("off without a service account", fcmConfig({}).enabled === false);
test("on with the JSON key", fcmConfig(env).enabled === true);
test("on with the key as base64", fcmConfig({ FCM_SERVICE_ACCOUNT_JSON: Buffer.from(JSON.stringify(account)).toString("base64") }).enabled === true);
test("a broken key is refused", fcmConfig({ FCM_SERVICE_ACCOUNT_JSON: "{nope" }).enabled === false);

const jwt = signedAssertion(fcmConfig(env), 1800000000);
const [h, c, sig] = jwt.split(".");
test("the Google token request is signed with the service account key",
  crypto.createVerify("RSA-SHA256").update(`${h}.${c}`).verify(publicKey, Buffer.from(sig, "base64url")));
const claims = JSON.parse(Buffer.from(c, "base64url").toString());
test("it asks only for the messaging scope", claims.scope === "https://www.googleapis.com/auth/firebase.messaging" && claims.exp - claims.iat === 3600);

const TOKEN = "f".repeat(20) + ":" + "A".repeat(140);
test("real-looking tokens pass", isFcmToken(TOKEN));
test("short or odd tokens fail", !isFcmToken("abc") && !isFcmToken(TOKEN + " <x>"));

const msg = fcmMessage(TOKEN, { title: "New message", body: "New message from Coach Dean", url: "/ai?open=coach", tag: "ath-msg", id: "n1" }).message;
test("the phone gets only the fixed title and line", msg.notification.title === "New message" && msg.notification.body === "New message from Coach Dean" && Object.keys(msg.notification).length === 2);
test("tapping opens the same place as web push", msg.data.url === "/ai?open=coach");
test("an outside link is never sent", fcmMessage(TOKEN, { url: "https://evil.example" }).message.data.url === "/ai?open=coach");
test("a repeat replaces instead of stacking", msg.android.collapse_key === "ath-msg" && msg.android.notification.tag === "ath-msg");
test("it uses the app's coach channel", msg.android.notification.channel_id === ANDROID_CHANNEL_ID);

// Sending: one good token, one Firebase says is gone.
const deleted = [];
const rows = [{ id: "t1", token: TOKEN }, { id: "t2", token: TOKEN.replace("A", "B") }];
const read = async () => ({ ok: true, rows });
const write = async (path, method) => { if (method === "DELETE") deleted.push(path); return { ok: true, rows: [] }; };
const calls = [];
const fakeFetch = async (url, init) => {
  calls.push(url);
  if (url.includes("oauth2")) return { ok: true, json: async () => ({ access_token: "ya29.test", expires_in: 3600 }) };
  const body = JSON.parse(init.body);
  if (body.message.token.includes("B")) return { ok: false, status: 404, json: async () => ({ error: { status: "NOT_FOUND", details: [{ errorCode: "UNREGISTERED" }] } }) };
  return { ok: true, status: 200, json: async () => ({ name: "projects/x/messages/1" }) };
};
const fcm = makeFcmService({ read, write, env, fetchImpl: fakeFetch });
const out = await fcm.notify("user-1", "athlete", { title: "Coach feedback", body: "Coach Dean replied to your workout report", url: "/ai?open=coach", tag: "ath-feedback" });
test("delivered to the live phone", out.sent === 1);
test("a phone Firebase no longer knows is removed", out.removed === 1 && deleted.some(p => p.includes("t2")));
test("messages go to the project's v1 endpoint", calls.some(u => u === "https://fcm.googleapis.com/v1/projects/athlevo-test/messages:send"));

const off = makeFcmService({ read, write, env: {}, fetchImpl: fakeFetch });
test("nothing is sent when not set up", (await off.notify("user-1", "athlete", {})).skipped === true);
test("registering is refused when not set up", (await off.register("u", "athlete", TOKEN, "android")).status === 503);
test("only the athlete app on Android can register", (await fcm.register("u", "studio", TOKEN, "android")).ok === false && (await fcm.register("u", "athlete", TOKEN, "ios")).ok === false);

const both = combinePush({ notify: async () => ({ sent: 1 }) }, { notify: async () => { throw new Error("x"); } }, { notify: async () => ({ sent: 2 }) });
test("web and app pushes add up, and one failing never stops the other", (await both.notify("u", "athlete", {})).sent === 3);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
