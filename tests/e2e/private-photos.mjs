/*
 * Private photos opened long after the page loaded, in a real browser with made-up data.
 * The real page scripts run here; the server is invented and its photo links truly run out: an
 * expired one answers 400 InvalidJWT, as Supabase Storage does. Nothing outside is contacted.
 *
 *   PLAYWRIGHT_FROM=<folder with playwright-core>/x.js EXE=<Chrome> node tests/e2e/private-photos.mjs
 *
 * Not part of the release tests (needs a browser). Who may get a link is tested in
 * coach-message-store, coach-athlete-messaging and workout-screenshots.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(process.env.PLAYWRIGHT_FROM || import.meta.url);
const { chromium } = require("playwright-core");
const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const FAILED = "This photo could not be opened";
const COACH = "5a000000-0000-4000-8000-000000000001", ATHLETE = "6b000000-0000-4000-8000-000000000001", MESSAGE = "7c000000-0000-4000-8000-000000000001", SESSION = "8d000000-0000-4000-8000-000000000001";
const picture = readFileSync("assets/pwa/icon-512.png");
const today = new Date(Date.now() + 8 * 36e5).toISOString().slice(0, 10);

const shift = (key, n) => new Date(Date.parse(key + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const monday = shift(today, -((new Date(today + "T00:00:00Z").getUTCDay() + 6) % 7)), sunday = shift(monday, 6);

let failed = 0;
const check = (name, ok, detail) => { if (!ok) failed += 1; console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || detail === undefined ? "" : "  " + JSON.stringify(detail)}`); };

/* The invented server. `live` holds the links that still work. */
const srv = { n: 0, live: new Set(), asked: [], served: [], breakNext: 0, denied: false, offline: false };
const link = name => { const token = "t" + (++srv.n); if (srv.breakNext > 0) srv.breakNext -= 1; else srv.live.add(token); return `https://files.test/private/${name}.png?token=${token}`; };
const attachments = () => [{ url: link("one"), type: "image/png" }, { url: link("two"), type: "image/png" }];
const thread = () => ({ messages: [{ id: MESSAGE, sender_role: "athlete", body: "Both screenshots", created_at: new Date(Date.now() - 864e5).toISOString(), read_at: null, attachments: attachments() }], can_send: true, replies_enabled: true, photos_enabled: true, has_more: false, before: null });
const shots = () => ({ screenshots: [{ url: link("one") }, { url: link("two") }] });

const css = /<style[^>]*>([\s\S]*?)<\/style>/g, indexCss = [...readFileSync("index.html", "utf8").matchAll(css)].map(m => m[1]).join("\n");
const scripts = list => list.map(s => `<script src="/js/${s}.js"></script>`).join("");
const head = '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">';
const auth = `<script>var supabaseClient={auth:{getSession:async()=>({data:{session:{access_token:"x",user:{id:"${COACH}"}}}}),onAuthStateChange(){return{data:{subscription:{unsubscribe(){}}}}}}};</script>`;
const pages = {
  "/athlete": `${head}<style>${indexCss}</style></head><body>${auth}<section class="screen active" id="screen-coachai"></section>${scripts(["photoViewer", "athleteMode"])}</body></html>`,
  "/studio": `${head}<link rel="stylesheet" href="/coach-studio.css"></head><body><div id="m"></div>${scripts(["photoViewer", "coachStudioMessageStore", "coachStudioMessages"])}
    <script>var api=async(op,p)=>{var u=new URLSearchParams({op});for(var k in p)if(p[k]!=null)u.set(k,p[k]);var r=await fetch("/studio-api?"+u);var b=await r.json();if(!r.ok)throw Object.assign(new Error(b.error),{status:r.status});return b};
    var store=AthlevoStudioMessageStore.create({api,post:api,me:{id:"${COACH}"},onUnread(){}});AthlevoStudioMessages.mount(document.getElementById("m"),{store,api,post:api,go(){},toast(){},athleteId:"${ATHLETE}",coachId:"${COACH}"});</script></body></html>`,
  "/training": `${head}<link rel="stylesheet" href="/coach-studio.css"></head><body><div id="m"></div>${scripts(["structuredWorkout", "strengthWorkout", "strengthText", "coachWorkoutBuilder", "coachStrengthBuilder", "coachPlanTools", "photoViewer", "coachStudioTraining"])}
    <script>var gateway=async(a,m,b,q)=>{var r=await fetch("/api/providers?"+new URLSearchParams({action:a,...(q||{})}));return r.json()};
    AthlevoStudioTraining.mount(document.getElementById("m"),{athleteId:"${ATHLETE}",athleteName:"Test Athlete",gateway,athletes:async()=>[]});</script></body></html>`,
  "/report": `${head}<style>${indexCss}</style></head><body>${auth}${scripts(["photoViewer", "coachMode"])}</body></html>`
};
const report = { session_id: SESSION, status: "completed", title: "Easy run", planned: {}, actual: { duration_minutes: 40 }, rpe: 4, reviewed: false };
const week = { assignment_permission: "read_write", today_key: today, screenshots_enabled: true, workout_reports: { [SESSION]: report },
  training_week: { week_start: monday, week_end: sunday, sessions: [{ id: SESSION, date: today, title: "Easy run", type: "easy", sport: "run", published: true }] } };

async function answer(route) {
  const u = new URL(route.request().url());
  const json = (status, body) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  if (srv.offline) return route.abort("internetdisconnected");
  if (u.hostname === "files.test") {
    const ok = srv.live.has(u.searchParams.get("token"));
    srv.served.push({ ok, file: u.pathname });
    return ok ? route.fulfill({ contentType: "image/png", body: picture }) : json(400, { statusCode: "400", error: "InvalidJWT", message: '"exp" claim timestamp check failed' });
  }
  if (u.hostname !== "app.test") return route.abort();
  if (pages[u.pathname]) return route.fulfill({ contentType: "text/html", body: pages[u.pathname] });
  const q = Object.fromEntries(u.searchParams), what = q.op || q.action;
  if (what) {
    srv.asked.push({ what, ...q });
    if (srv.denied) return json(403, { error: "no" });
    if (what === "athlete_coaching_mode") return json(200, { coaching_mode: "human_coached", coach: { display_name: "Test Coach" } });
    if (what === "athlete_messages") return json(200, q.photo ? { photos: attachments().map(a => a.url) } : q.unread ? { unread: 0 } : { thread: thread() });
    if (what === "message_photos") return json(200, { photos: attachments().map(a => a.url) });
    if (what === "inbox") return json(200, { unread: 0, threads: [{ coach_id: COACH, athlete_id: ATHLETE, athlete_name: "Test Athlete", coach_name: "Coach", is_mine: true, active: true, can_send: true, unread: 0, last: { body: "x", at: new Date().toISOString() } }] });
    if (what === "thread") return json(200, { thread: thread(), athlete: { id: ATHLETE, name: "Test Athlete" }, coach: { id: COACH, name: "Coach", is_me: true } });
    if (what === "threads") return json(200, { threads: [] });
    if (what.endsWith("report_screenshots")) return json(200, shots());
    if (what.startsWith("coaching_dashboard_")) return json(200, week);
    return json(200, {});
  }
  if (u.pathname === "/js/coachMode.js") {
    // The report sheet has no way in from outside: the test opens it directly.
    return route.fulfill({ contentType: "text/javascript", body: readFileSync("js/coachMode.js", "utf8").replace("function openReportSheet(report, opts) {", "window.__openReport = function (r, o) { ensureCoachCommandStyles(); _screenshotsEnabled = true; openReportSheet(r, o); };\n  function openReportSheet(report, opts) {") });
  }
  try { return route.fulfill({ contentType: u.pathname.endsWith(".css") ? "text/css" : "text/javascript", body: readFileSync("." + u.pathname) }); } catch { return route.fulfill({ status: 404, body: "" }); }
}

const browser = await chromium.launch({ executablePath: process.env.EXE });
const devices = { phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, computer: { viewport: { width: 1280, height: 800 } } };
const screens = [
  { name: "athlete chat", path: "/athlete", on: ["phone", "computer"], photo: "[data-am-photo]", ask: a => a.what === "athlete_messages" && a.photo === MESSAGE,
    start: page => page.evaluate(async () => { await AthlevoAthleteMode.fetchMode(true); AthlevoAthleteMode.renderCoachTab(); await AthlevoAthleteMode.loadHumanMessages(); }) },
  { name: "Coach Studio messages", path: "/studio", on: ["phone", "computer"], photo: ".csm-photos .apv-open", ask: a => a.what === "message_photos" && a.message_id === MESSAGE, start: async () => {} },
  { name: "Coach Studio report", path: "/training", on: ["phone", "computer"], photo: ".cst-shots .apv-open", ask: a => a.what === "coaching_dashboard_report_screenshots",
    start: async page => { await page.getByText("Easy run").first().click(); await page.getByText("Show screenshots").click(); } },
  { name: "coach report in the app", path: "/report", on: ["phone"], photo: ".cm-report-shot", ask: a => a.what === "coaching_dashboard_report_screenshots",
    start: page => page.evaluate(([r, id]) => window.__openReport(r, { athleteId: id, athleteName: "Test Athlete", canReply: true }), [report, ATHLETE]) }
];

const only = process.env.ONLY; // one screen, so that several can run side by side
for (const s of screens.filter(x => !only || x.path === "/" + only)) for (const device of s.on) {
  const at = `${s.name}, ${device}: `;
  Object.assign(srv, { asked: [], served: [], breakNext: 0, denied: false, offline: false }); srv.live.clear();
  const ctx = await browser.newContext({ ...devices[device], deviceScaleFactor: 1, serviceWorkers: "block" });
  const page = await ctx.newPage(), errors = [], logs = [];
  page.setDefaultTimeout(6000);
  page.on("pageerror", e => errors.push(e.message)); page.on("console", m => { if (m.type() !== "error") logs.push(m.text()); });
  await page.route("**/*", answer);
  try {
    await page.goto("https://app.test" + s.path); await s.start(page);
    const photo = page.locator(s.photo), big = page.locator(".apv-stage img"), viewer = page.locator(".apv");
    await photo.nth(1).waitFor();
    await page.waitForFunction(sel => [...document.querySelectorAll(sel + " img")].every(i => i.complete && i.naturalWidth), s.photo);
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `${s.path.slice(1)}-${device}.png`) });
    const address = page.url();

    srv.live.clear(); srv.served = []; srv.asked = []; // ten minutes later
    await photo.nth(1).click(); await big.waitFor();
    check(at + "a photo opens after its first link expired", await big.evaluate(i => i.naturalWidth > 0) && srv.served.every(x => x.ok));
    check(at + "one new link was asked for, and the photo tapped is the one shown", srv.asked.filter(s.ask).length === 1 && srv.served.at(-1).file.includes("two"), srv);
    check(at + "it stays in the app", page.url() === address && ctx.pages().length === 1);
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `${s.path.slice(1)}-${device}-open.png`) });
    await page.keyboard.press("Escape");
    check(at + "Escape closes only the photo and returns to it", await viewer.count() === 0 && await photo.nth(1).evaluate(b => document.activeElement === b));

    srv.live.clear(); srv.asked = []; srv.breakNext = 2; // this answer's links are already dead
    await photo.nth(0).click(); await big.waitFor();
    check(at + "a link that fails is replaced once, by itself", srv.asked.filter(s.ask).length === 2);
    await page.locator(".apv-bar button").click();

    srv.live.clear(); srv.asked = []; srv.breakNext = 99;
    await photo.nth(0).click(); await page.getByText(FAILED).waitFor();
    check(at + "after two failures it says so and stops asking", srv.asked.filter(s.ask).length === 2 && !(await viewer.innerText()).match(/JWT|token|http/i));
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `${s.path.slice(1)}-${device}-failed.png`) });
    srv.breakNext = 0; await page.getByRole("button", { name: "Try again" }).click(); await big.waitFor();
    check(at + "Try again opens it", await big.isVisible());
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("athlevo:native-back", { cancelable: true })));
    check(at + "Android back closes the photo", await viewer.count() === 0);

    srv.offline = true; await photo.nth(0).click(); await page.getByText(FAILED).waitFor(); srv.offline = false;
    check(at + "no connection gives the same clear message", true);
    await page.keyboard.press("Escape");
    srv.denied = true; srv.served = []; await photo.nth(0).click(); await page.getByText(FAILED).waitFor();
    check(at + "access taken away: no photo is shown", srv.served.length === 0);
    await page.keyboard.press("Escape");
    check(at + "no page errors and no links in the log", !errors.length && !logs.some(l => /files\.test|token=/.test(l)), { errors, logs });
  } catch (e) { console.log(await page.evaluate(() => [innerWidth, document.documentElement.scrollWidth, visualViewport.scale, ...[...document.querySelectorAll(".apv, .apv-bar button, .apv-stage, .apv-stage img")].map(e => [e.className || e.tagName, ...Object.values(e.getBoundingClientRect().toJSON()).map(Math.round)].join())])); check(at + "ran to the end", false, e.message.slice(0, 400)); if (SHOTS) await page.screenshot({ path: join(SHOTS, `${s.path.slice(1)}-${device}-stuck.png`) }).catch(() => {}); console.log(errors.slice(0, 3)); }
  await ctx.close();
}
await browser.close();
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
