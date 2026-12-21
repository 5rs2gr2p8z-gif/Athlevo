/*
 * Athlete notification UI (js/athleteNotifications.js) and its wiring: the opt-in can never block
 * onboarding, deep links only accept known destinations, and the screens are wired in.
 * Run: node tests/athlete-notifications-ui.test.mjs
 */
import { readFileSync } from "node:fs";
import vm from "node:vm";

let passed = 0, failed = 0;
const test = (name, ok) => { if (ok) { passed += 1; console.log("PASS — " + name); } else { failed += 1; console.log("FAIL — " + name); } };

function load(extra = {}) {
  const listeners = {};
  const document = {
    readyState: "complete", hidden: false, body: { appendChild() {} },
    getElementById: () => null, querySelector: () => null, createElement: () => ({ addEventListener() {}, querySelector: () => null, remove() {} }),
    addEventListener: (t, f) => { listeners[t] = f; }
  };
  const window = { document, location: { origin: "https://athlevo.org", href: "https://athlevo.org/ai", pathname: "/ai", hash: "" },
    history: { replaceState() {} }, navigator: {}, URL, setTimeout: () => 0, setInterval: () => 0, fetch: async () => ({ ok: false, json: async () => ({}) }),
    Promise, ...extra };
  window.window = window; window.globalThis = window;
  vm.runInNewContext(readFileSync("./js/athleteNotifications.js", "utf8"), window);
  return window.AthlevoAthleteNotifications;
}

const n = load();
test("coach deep link", JSON.stringify(n.parseOpen("/ai?open=coach")) === JSON.stringify({ open: "coach", date: null }));
test("calendar deep link keeps a valid date", n.parseOpen("/ai?open=calendar&date=2026-12-21").date === "2026-12-21");
test("unknown destinations are ignored", n.parseOpen("/ai?open=billing") === null);
test("other sites are ignored", n.parseOpen("https://evil.example/ai?open=coach") === null);
test("a bad date is dropped", n.parseOpen("/ai?open=calendar&date=<script>").date === null);

// An alert tapped while the app was closed: the app's start-up routing opens it (after landing
// on Home), on Calendar at the alert's day, held through the tab switch.
{
  const calls = [];
  const fakeTab = { tag: "tab" };
  const doc = { querySelector: (sel) => (/screen-train/.test(sel) ? fakeTab : null) };
  const w = { document: { ...doc, readyState: "complete", hidden: false, body: { appendChild() {} }, getElementById: () => null, createElement: () => ({ addEventListener() {}, querySelector: () => null, remove() {} }), addEventListener() {} },
    location: { origin: "https://athlevo.org", href: "https://athlevo.org/ai?open=calendar&date=2026-12-22", pathname: "/ai", hash: "" },
    history: { state: null, replaceState: (s, t, url) => { calls.push("address " + url); w.location.href = "https://athlevo.org" + url; } }, navigator: {}, URL, setTimeout: () => 0, setInterval: () => 0,
    fetch: async () => ({ ok: false, json: async () => ({}) }), Promise,
    go: async () => { calls.push("go"); },
    AthlevoTrainCalendar: { openActivity: async (day, id, arrived) => { calls.push("day " + day + " " + id + " " + (typeof (arrived && arrived.then) === "function")); return false; } } };
  w.window = w; w.globalThis = w;
  vm.runInNewContext(readFileSync("./js/athleteNotifications.js", "utf8"), w);
  const opened = await w.AthlevoAthleteNotifications.openPending();
  test("a start-up alert link opens Calendar on its day", opened === true && calls.includes("go") && calls.includes("day 2026-12-22 null true"));
  test("the link is taken out of the address", calls.some(c => c === "address /ai"));
  test("a second start-up pass opens nothing", (await w.AthlevoAthleteNotifications.openPending()) === false);
}
const nsrc = readFileSync("./js/athleteNotifications.js", "utf8");
const ofa = nsrc.slice(nsrc.indexOf("function openFromAddress"), nsrc.indexOf("function openPending"));
test("signing in only takes the link; it does not race the Home landing", ofa.length > 0 && !/open\(/.test(ofa));
const idx = readFileSync("./index.html", "utf8");
const adl = idx.slice(idx.indexOf("async function applyAppDeepLink"), idx.indexOf("async function applyAppDeepLink") + 600);
test("the start-up routing opens a pending alert link after landing", /AthlevoAthleteNotifications[\s\S]*openPending\(\)/.test(adl) && adl.indexOf("openPending") < adl.indexOf('params.get("screen")'));

// Push unavailable (Play Store app until the native update): resolves at once, no screen.
const native = load({ AthlevoRuntime: { isNative: () => true } });
test("opt-in resolves immediately in the native app", await native.optIn() === "native");
// No push module at all (old browser): resolves, never throws.
test("opt-in resolves when the browser has no push", await n.optIn() === "unsupported");
// A push module that throws: still resolves.
const broken = load({ AthlevoMessagePush: { state: () => Promise.reject(new Error("boom")) } });
test("opt-in resolves when push errors", typeof (await broken.optIn()) === "string");

const onboarding = readFileSync("./js/onboarding.js", "utf8");
const payoff = onboarding.slice(onboarding.indexOf("async function obPayoffContinue"), onboarding.indexOf("async function obPayoffContinue") + 1200);
test("onboarding asks after the finale and before finishing", payoff.indexOf("optIn()") > 0 && payoff.indexOf("optIn()") < payoff.indexOf("await obFinish()"));
test("onboarding catches any opt-in failure", /try \{\s*if \(window\.AthlevoAthleteNotifications\) await window\.AthlevoAthleteNotifications\.optIn\(\);\s*\} catch/.test(payoff));
const src = readFileSync("./js/athleteNotifications.js", "utf8");
test("the opt-in shows the benefits above its buttons", src.indexOf("Your coach, in your pocket.") > 0 && src.indexOf("Workout feedback</span>") < src.indexOf("+ actions +") && /Maybe later/.test(src));
test("iPhone browser: Add to Home Screen opens the visual guide, Maybe later never blocks", /data-optin="guide">Add to Home Screen/.test(src) && /what === "guide"/.test(src) && /Tap the Share button/.test(src) && /Add to Home Screen\\u201d/.test(src));
test("the guide is saved as 'unavailable' so the installed app asks later", /what === "done"\) \{ done\("install-guide", "unavailable"\)/.test(src) && /answer === "unavailable" && st === "off"/.test(src));
test("the installed app asks once, never over onboarding", /function askInInstalledApp/.test(src) && /isStandalone\(\)/.test(src) && /screen-onboard/.test(src) && (src.match(/askInInstalledApp\(\)/g) || []).length >= 2);
test("Settings shows the guide on an iPhone browser", /data-notif-guide>Show me how/.test(src) && /guideOnly: true, noSave: true/.test(src));
test("the system prompt is only requested from the Enable tap", (src.match(/AthlevoMessagePush\.enable\(/g) || []).length === 2 && !/requestPermission\(/.test(src));
test("one unread badge on the Coach tab (the existing count), no second dot", !/screen-coachai[^\n]*has-notif/.test(src) && !/co\.classList\.toggle\("has-notif"/.test(src));
const html = readFileSync("./index.html", "utf8");
test("Settings has the coach alerts block", html.includes('id="athNotifSettings"') && html.includes("AthlevoAthleteNotifications.renderSettings()"));
test("the app loads the module", /<script src="js\/athleteNotifications\.js\?v=\d+"><\/script>/.test(html));
const studio = readFileSync("./coach-studio.html", "utf8");
test("Coach Studio loads the bell before the app script", studio.indexOf("studioNotifications.js") > 0 && studio.indexOf("studioNotifications.js") < studio.indexOf("/js/coachStudio.js"));
const sw = readFileSync("./service-worker.js", "utf8");
test("tapping a notification routes an open app without reloading", sw.includes('type: "athlevo:open"') && sw.includes("openWindow(target)"));

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
