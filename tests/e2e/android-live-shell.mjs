/*
 * Signed-in check of the Google Play app with made-up data. The app opens https://athlevo.org, but
 * every page file comes from this checkout and every database and /api answer is invented here, so
 * no real account or production data is touched.
 *
 *   node tests/e2e/android-live-shell.mjs                    simulated app in Chromium
 *   ADB=<adb> SERIAL=<emulator> node tests/e2e/android-live-shell.mjs   the installed DEBUG app on an emulator
 *
 * Needs `playwright` (npm install --no-save playwright). Not part of the release tests.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { extname, join } from "node:path";

const require = createRequire(process.env.PLAYWRIGHT_FROM || import.meta.url);
const pw = require("playwright");
const { ADB, SERIAL, EXE } = process.env;
const APP = "org.athlevo.app";
const SHOTS = process.env.SHOTS || "shots";
mkdirSync(SHOTS, { recursive: true });
const wait = ms => new Promise(r => setTimeout(r, ms));
const adb = (...a) => execFileSync(ADB, ["-s", SERIAL, ...a], { encoding: "utf8" });

const uid = "11111111-1111-4111-8111-111111111111";
const b64 = o => Buffer.from(JSON.stringify(o)).toString("base64url");
const exp = Math.floor(Date.now() / 1000) + 86400;
const past = new Date(Date.now() - 20 * 864e5).toISOString();
const day = k => new Date(Date.now() + 8 * 36e5 + k * 864e5).toISOString().slice(0, 10);
const user = { id: uid, aud: "authenticated", role: "authenticated", email: "synthetic@test.invalid", created_at: past, app_metadata: { provider: "google" }, user_metadata: {} };
const session = { access_token: `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: uid, exp, aud: "authenticated", role: "authenticated" })}.x`, refresh_token: "r", token_type: "bearer", expires_in: 86400, expires_at: exp, user };
const profile = { id: uid, user_id: uid, full_name: "Test Athlete", first_name: "Test", onboarding_complete: true, onboarding_completed: true, role: "athlete", timezone: "Asia/Manila", created_at: past };
const workout = (n, k, title, draft) => ({ id: `22222222-2222-4222-8222-22222222222${n}`, user_id: uid, session_date: day(k), title, workout_name: title, session_type: "easy", sport: "run", source: "coach", status: "planned", coach_draft: draft, distance_km: 8, duration_minutes: 50, notes: title, main_set: title });
const workouts = [workout(1, 0, "PUBLISHED RUN", false), workout(2, 0, "SECRET DRAFT", true), workout(3, 2, "PUBLISHED LATER", false), workout(4, 3, "SECRET LATER", true)];
const trend = Array.from({ length: 85 }, (_, i) => ({ date: day(i - 84), fitness: 30 + i / 4, fatigue: 34 + i / 4, form: -4, completedLoad: 40, plannedLoad: null }));
const types = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".webmanifest": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".css": "text/css", ".svg": "image/svg+xml", ".ico": "image/x-icon" };

const seen = { tokenGrant: null, api: [], outside: new Set() };
async function answer(route) {
  const q = route.request(), u = new URL(q.url());
  const json = (status, body) => route.fulfill({ status, contentType: "application/json", headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" }, body: JSON.stringify(body) });
  const file = f => route.fulfill({ contentType: types[extname(f)] || "application/octet-stream", body: readFileSync(f) });
  if (u.href.includes("supabase-js")) return file("node_modules/@supabase/supabase-js/dist/umd/supabase.js");
  if (u.hostname.endsWith("supabase.co")) {
    if (q.method() === "OPTIONS") return json(200, {});
    if (u.pathname === "/auth/v1/token") { seen.tokenGrant = u.searchParams.get("grant_type"); return json(200, session); }
    if (u.pathname.startsWith("/auth/v1/user")) return json(200, user);
    if (u.pathname.startsWith("/auth/")) return json(200, {});
    const one = (q.headers().accept || "").includes("pgrst.object");
    if (/subscriptions|ensure_free_trial/.test(u.pathname)) return json(200, one ? null : []);
    if (u.pathname.endsWith("/profiles")) return json(200, one ? profile : [profile]);
    if (u.pathname.endsWith("/training_sessions")) return json(200, one ? workouts[0] : workouts);
    return one ? json(406, { code: "PGRST116", details: "0 rows", message: "none" }) : json(200, []);
  }
  if (u.hostname !== "athlevo.org") { seen.outside.add(u.hostname); return route.abort(); }
  if (u.pathname.startsWith("/api/")) {
    let body = {}; try { body = q.postDataJSON() || {}; } catch { /* no body */ }
    const action = u.searchParams.get("action") || u.pathname;
    seen.api.push({ action, body });
    if (action === "trends") return json(200, { range: "3m", oldest: trend[0].date, newest: trend.at(-1).date, formMode: "absolute", days: trend });
    if (action === "connect" || u.pathname === "/api/strava/connect") return json(200, { authorizationUrl: u.pathname.includes("strava") ? "https://www.strava.com/oauth/authorize?x=1" : "https://intervals.icu/oauth/authorize?x=1" });
    if (action === "finalize") return json(200, { ok: true, connected: true });
    return json(200, {});
  }
  let f = join(".", u.pathname);
  if (!existsSync(f) || statSync(f).isDirectory()) f = "index.html";
  return file(f);
}

/* Chromium stand-in for the native bridge. */
function fakeBridge() {
  const calls = (window.__calls = []);
  const on = (window.__on = {});
  const plugin = name => new Proxy({}, { get: (_, m) => m === "then" ? undefined : (...a) => {
    calls.push({ name: `${name}.${String(m)}`, arg: typeof a[0] === "function" ? null : a[0] });
    if (m === "addListener") on[a[0]] = a[1];
    if (m === "getStatus") return Promise.resolve({ connected: true });
    if (/Permissions$/.test(String(m))) return Promise.resolve({ display: "granted" });
    if (m === "getPending") return Promise.resolve({ notifications: calls.filter(c => c.name === "LocalNotifications.schedule").flatMap(c => c.arg.notifications) });
    return Promise.resolve({});
  } });
  window.Capacitor = { isNativePlatform: () => true, getPlatform: () => "android", Plugins: Object.fromEntries(["App", "Browser", "Network", "Keyboard", "SplashScreen", "StatusBar", "LocalNotifications"].map(n => [n, plugin(n)])) };
}

let page, close;
const init = () => {
  // The page file is served from this checkout; the live service worker must not answer instead.
  try { navigator.serviceWorker.register = () => Promise.reject(new Error("off in this check")); } catch (e) { /* none */ }
};
if (ADB) {
  // Never leave the invented session running without the invented answers.
  process.on("exit", () => { try { adb("shell", "am", "force-stop", APP); adb("shell", "pm", "clear", APP); } catch { /* emulator gone */ } });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1));
  adb("shell", "pm", "clear", APP);
  try { adb("shell", "pm", "grant", APP, "android.permission.POST_NOTIFICATIONS"); } catch { /* before Android 13 */ }
  adb("shell", "svc", "wifi", "disable"); adb("shell", "svc", "data", "disable"); // nothing real loads before the answers are in place
  await wait(1500);
  adb("shell", "monkey", "-p", APP, "-c", "android.intent.category.LAUNCHER", "1");
  const device = (await pw._android.devices()).find(d => d.serial() === SERIAL);
  const view = await device.webView({ pkg: APP }, { timeout: 30000 });
  page = await view.page();
  await wait(2500);
  close = () => device.close();
} else {
  const browser = await pw.chromium.launch({ executablePath: EXE, args: ["--no-sandbox"] });
  const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, serviceWorkers: "block", userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 8; wv) Chrome/140 Mobile" });
  await ctx.addInitScript(fakeBridge);
  page = await ctx.newPage();
  close = () => browser.close();
}
await page.addInitScript(init);
await page.route("**/*", answer);
const errors = new Set();
page.on("pageerror", e => errors.add(e.message));
if (ADB) { adb("shell", "svc", "wifi", "enable"); adb("shell", "svc", "data", "enable"); await wait(5000); }
await page.goto("https://athlevo.org/", { waitUntil: "domcontentloaded" });
await wait(5000);

let failed = 0;
const check = (name, ok, detail) => { if (!ok) failed += 1; console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail === undefined ? "" : "  " + JSON.stringify(detail)}`); };
const shot = name => page.screenshot({ path: join(SHOTS, `${name}.png`) }).catch(() => {});
const deepLink = async url => {
  if (ADB) adb("shell", `am start -a android.intent.action.VIEW -d '${url}' ${APP}`);
  else await page.evaluate(u => { window.__on.appUrlOpen({ url: u }); }, url);
  await wait(7000);
};
const active = () => page.evaluate(() => document.querySelector(".screen.active")?.id);
const text = () => page.evaluate(() => document.body.innerText);
const tab = async id => { await page.evaluate(async id => { await Promise.race([go(document.querySelector(`.tab[data-screen="${id}"]`)), new Promise(r => setTimeout(r, 8000))]); }, id); await wait(2500); };

check("app opens the live site as the native app", await page.evaluate(() => AthlevoRuntime.isLiveShell() && AthlevoDeploy.name === "production"));
check("signed out: welcome screen", await active() === "screen-welcome", await active());
const statusBar = () => page.evaluate(() => (window.__calls || []).filter(c => c.name === "StatusBar.setStyle").at(-1)?.arg.style);
if (ADB) await shot("welcome"); else check("white status icons over the welcome photos", await statusBar() === "DARK", await statusBar());

// Google sign-in: a real PKCE start (verifier stored on the device), then the app's own callback link.
await page.evaluate(async () => { const o = AthlevoRuntime.openOAuth; AthlevoRuntime.openOAuth = async url => { window.__oauthUrl = url; return { ok: true }; }; await AthlevoSocialAuth.signInWithGoogle(); AthlevoRuntime.openOAuth = o; });
const oauth = new URL(await page.evaluate(() => window.__oauthUrl));
check("Google sign-in returns to the app", oauth.searchParams.get("redirect_to") === "athlevo://auth/callback" && Boolean(oauth.searchParams.get("code_challenge")));
await deepLink("athlevo://auth/callback?code=TEST-CODE");
check("callback signs the athlete in", seen.tokenGrant === "pkce" && await active() === "screen-today", { grant: seen.tokenGrant, screen: await active() });
await shot("home");
if (!ADB) check("dark status icons inside the light app", await statusBar() === "LIGHT", await statusBar());
check("Home shows the published workout, not the draft", /PUBLISHED RUN/.test(await text()) && !/SECRET/.test(await text()));

await page.reload({ waitUntil: "domcontentloaded" }); await wait(5000);
check("stays signed in after reopening", await active() === "screen-today", await active());

await tab("screen-train"); await shot("calendar");
check("Calendar shows the published workout, not the draft", await active() === "screen-train" && /PUBLISHED RUN/.test(await text()) && !/SECRET/.test(await text()));

await tab("screen-trends"); await shot("analytics");
const analytics = await page.evaluate(() => { const v = e => e && e.getClientRects().length > 0; return { charts: Boolean(v(document.getElementById("trendsContent"))), locks: [...document.querySelectorAll(".trends-preview-lock,.asc-radar-summary--locked,.direction-signal[data-premium-state=locked]")].filter(v).length, words: /unlock|athlevo pro/i.test(document.body.innerText) }; });
check("training analytics are open", analytics.charts && analytics.locks === 0 && !analytics.words, analytics);

// Watch and Strava connections.
const started = await page.evaluate(async () => { const urls = []; const o = AthlevoRuntime.startOAuth; AthlevoRuntime.startOAuth = async u => { urls.push(u); return { ok: true }; }; await AthlevoBrain.connectIntervals().catch(e => urls.push("ERR " + e.message)); await connectStrava(); AthlevoRuntime.startOAuth = o; return urls; });
const connects = seen.api.filter(a => a.action === "connect" || a.action === "/api/strava/connect");
check("connections open the provider and ask to return to the app", started.length === 2 && started.every(u => u.startsWith("https://")) && connects.every(c => c.body.return_target === "ios"), { started, connects });
await deepLink(`athlevo://provider/callback?provider=intervals&result=pending&completion=${"A".repeat(43)}`);
check("watch connection finishes after returning", seen.api.some(a => a.action === "finalize" && a.body.completion === "A".repeat(43)), [...new Set(seen.api.map(a => a.action))]);
const before = seen.api.length;
await deepLink("athlevo://provider/callback?provider=strava&result=connected");
check("Strava return refreshes activities", await active() !== "screen-welcome" && seen.api.length > before, [...new Set(seen.api.slice(before).map(a => a.action))]);

// Training reminders: the app's own scheduler, then one real notification.
const reminders = await page.evaluate(async () => { const N = window.AthlevoNotifications; const r = await N.setMasterEnabled(true); const p = await Capacitor.Plugins.LocalNotifications.getPending(); return { granted: r && r.granted, days: p.notifications.map(n => n.id).sort(), asksForExactAlarms: (window.__calls || []).some(c => c.name === "LocalNotifications.schedule" && c.arg.notifications.some(n => n.isExactNotification !== false)) }; });
check("training reminders are scheduled, none for a draft-only day", reminders.granted === true && reminders.days.length > 0 && !reminders.days.includes(Number(day(3).replaceAll("-", ""))), reminders);
check("reminders never ask for the exact alarm permission", !reminders.asksForExactAlarms && (!ADB || !/com\.android\.settings/.test(adb("shell", "dumpsys activity activities | grep -m1 -i ResumedActivity"))));
if (ADB) {
  await page.evaluate(() => Capacitor.Plugins.LocalNotifications.schedule({ notifications: [{ id: 77, title: "Athlevo check", body: "Reminder check", isExactNotification: false, schedule: { at: new Date(Date.now() + 4000), allowWhileIdle: true } }] }));
  // Android may deliver an inexact alarm a little late.
  let shown = false;
  for (let i = 0; i < 30 && !shown; i += 1) { await wait(4000); shown = adb("shell", "dumpsys", "notification", "--noredact").includes("Athlevo check"); }
  check("a reminder appears on the phone", shown);
}
check("no page errors", errors.size === 0, [...errors].slice(0, 5));
console.log("blocked outside hosts:", [...seen.outside].join(", ") || "none");
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
await close();
process.exit(failed ? 1 : 0);
