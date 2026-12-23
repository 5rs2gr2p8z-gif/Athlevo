/*
 * Coach Studio on a phone: navigation, the training week, caching rules, install and offline.
 * Source-level checks plus the service worker run in a sandbox. No network, no accounts.
 */
import fs from "node:fs";
import vm from "node:vm";
const read = p => fs.readFileSync(new URL("../" + p, import.meta.url), "utf8");
let failed = 0, passed = 0;
const t = (name, ok) => { if (ok) passed += 1; else { failed += 1; console.error("FAIL " + name); } };

const studio = read("js/coachStudio.js"), mobile = read("js/coachStudioMobile.js"), training = read("js/coachStudioTraining.js");
const messages = read("js/coachStudioMessages.js"), html = read("coach-studio.html"), css = read("coach-studio.css"), sw = read("service-worker.js");

const bottom = studio.slice(studio.indexOf("var BOTTOM = ["), studio.indexOf("];", studio.indexOf("var BOTTOM = [")));
t("five tabs, in the order the coach asked for", [...bottom.matchAll(/label: "(\w+)"/g)].map(m => m[1]).join() === "Home,Athletes,Messages,Reports,More");
t("the phone pages load before the workspace", html.indexOf("coachStudioMobile.js") > 0 && html.indexOf("coachStudioMobile.js") < html.indexOf("/js/coachStudio.js"));
t("wide screens never use the phone pages", /ui = phone \? mobileUi\(\) : null/.test(studio) && /\(max-width: 760px\)/.test(studio));
t("the sidebar is gone only on phones", /@media \(max-width: 760px\) \{[\s\S]*\.cs-sidebar, \.cs-menu, \.cs-scrim \{ display: none !important; \}/.test(css));
for (const page of ["overview", "athletes", "athlete", "reports", "checkins", "actions", "onboarding", "more"]) t("phone page: " + page, new RegExp("pages: \\{[^}]*\\b" + page + ": page").test(mobile));
for (const page of ["renewals", "trials", "analytics", "settings"]) t("reachable from More: " + page, mobile.includes('row("' + page + '"'));

// Privacy: only the "card was closed" flag may stay on the device.
const stored = [...mobile.matchAll(/localStorage\.(\w+)\((\w+|"[^"]*")/g)].map(m => m[2]);
t("nothing private is stored on the phone", stored.length === 2 && stored.every(k => k === "DISMISS") && !/sessionStorage|indexedDB/.test(mobile + training));
t("training weeks live in the page cache, emptied by writes and sign-out", /weekCache: function \(\) \{ return pageCache\.map; \}/.test(studio) && /function resetForSignOut\(\) \{[^}]*clearPageCache\(\)[\s\S]{0,200}state\.trainingView = null/.test(studio));
t("a week that arrives after a write cannot refill the emptied cache", /readWeek\(gw, weeks\(\), st\.athleteId, w\)/.test(training) && /var cache = weeks, key[\s\S]{0,900}cache\[key\] = hit/.test(training));

// Saving and moving keep every part of a workout.
const move = training.slice(training.indexOf("function moveSheet"), training.indexOf("function duplicate"));
for (const f of ["title", "session_type", "sport", "duration_minutes", "distance_km", "intensity", "target_rpe", "pace_guidance", "heart_rate_guidance", "description", "notes", "strength", "structure"]) t("moving keeps " + f, new RegExp("\\b" + f + "(:| =)").test(move));
t("moving never publishes a draft", /workout: w, publish: false/.test(move));
const submit = training.slice(training.indexOf("async function submit("), training.indexOf("function readOnlyFacts"));
t("editing keeps heart rate and pace guidance", /heart_rate_guidance: s\.heart_rate_guidance/.test(submit) && /else w\.pace_guidance = s\.pace_guidance/.test(submit));
t("move and delete only where the server allows it", /s\.can_edit \? \{ label: "Move/.test(training) && /s\.can_remove \? \{ label: "Delete"/.test(training));
t("deleting always asks first", /function removeWorkout[\s\S]{0,80}ask\(/.test(training) && /if \(!phone\) \{ if \(root\.confirm\(question\)\) run\(\); return; \}/.test(training));
t("desktop keeps its seven-column week", /grid = h\("div", \{ class: "cst-week" \}\)/.test(training) && /if \(phone\) return loadPhone/.test(training));

t("a conversation always has a way back on a phone", /p\.head = h\("div", \{ class: "csm-head" \}, backButton\(\)\)/.test(messages) && /clear\(p\.head\)\.appendChild\(backButton\(\)\);\s+if \(!data\) return;/.test(messages));
t("messages are never in the page cache", !/CACHEABLE = \{[^}]*(inbox|thread|message)/.test(studio));

// Install
const manifest = JSON.parse(read("coach-studio.webmanifest")), app = JSON.parse(read("manifest.webmanifest"));
t("installs as its own app", manifest.id !== app.id && manifest.display === "standalone" && manifest.start_url === "/athlevo-coach-studio" && manifest.scope === "/athlevo-coach-studio");
t("the page links its manifest and icon", html.includes('href="/coach-studio.webmanifest"') && html.includes("/assets/pwa/studio-180.png"));
for (const i of manifest.icons) {
  const png = fs.readFileSync(new URL(".." + i.src, import.meta.url));
  t("icon " + i.src, png.readUInt32BE(16) + "x" + png.readUInt32BE(20) === i.sizes);
}

// Offline: the Studio's own page comes back, never the athlete app, and nothing from /api is kept.
const stores = {}, handlers = {};
let online = true;
const ctx = vm.createContext({
  URL, Promise, console, Response: { error: () => ({ type: "error" }) },
  fetch: async r => { if (!online) throw new Error("offline"); return { ok: true, status: 200, type: "basic", from: r.url, clone() { return this; } }; },
  caches: { open: async n => { const m = stores[n] = stores[n] || {}; return { put: async (k, v) => { m[k.url || k] = v; }, match: async k => m[k.url || k], add: async () => {} }; }, keys: async () => [], delete: async () => true },
  self: { addEventListener: (n, f) => { handlers[n] = f; }, location: { origin: "https://x.test" }, skipWaiting() {}, clients: {} }
});
vm.runInContext(sw, ctx);
const visit = async (path, mode = "navigate") => {
  let out; const waits = [];
  handlers.fetch({ request: { method: "GET", url: "https://x.test" + path, mode }, respondWith: p => { out = p; }, waitUntil: p => waits.push(p) });
  const r = await out; await Promise.all(waits); return r;
};
await visit("/athlevo-coach-studio");
await visit("/");
t("api answers never touch the cache", (await visit("/api/coach-studio?op=athletes", "cors")) === undefined);
online = false;
t("offline, Coach Studio opens its own page", (await visit("/athlevo-coach-studio")).from === "https://x.test/athlevo-coach-studio");
t("offline, the athlete app still opens its own", (await visit("/")).from === "https://x.test/");
t("no athlete data was kept", !JSON.stringify(Object.values(stores).map(s => Object.keys(s))).includes("/api/"));

console.log(`coach-studio-mobile: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
