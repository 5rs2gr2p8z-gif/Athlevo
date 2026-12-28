/*
 * The Google Play app opens the live site (scripts/android-live-shell.mjs) and the site behaves
 * correctly inside it (js/runtimeEnvironment.js, js/appEnvironment.js, js/coachingPaywall.js).
 *
 * Run: node tests/android-live-shell.test.mjs
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";

let passed = 0;
async function test(name, fn) { await fn(); passed += 1; console.log(`✓ ${name}`); }

/* ── the page inside the shell ── */
function world(href, { native = true } = {}) {
  const url = new URL(href);
  const app = {};
  const fetched = [];
  let updates = 0;
  let now = 1_000_000;
  const element = () => ({ classList: { add() {}, remove() {} }, setAttribute() {}, addEventListener() {}, querySelector: () => null, appendChild() {} });
  const plugin = { addListener() {}, hide: async () => {}, getStatus: async () => ({ connected: true }) };
  const root = {
    URL, Date: class extends Date { static now() { return now; } },
    setTimeout() {}, console, addEventListener() {}, dispatchEvent() {},
    location: { href: url.href, origin: url.origin, protocol: url.protocol, hostname: url.hostname, pathname: url.pathname },
    document: { documentElement: element(), head: element(), body: element(), createElement: element, getElementById: () => null, addEventListener() {} },
    navigator: { userAgent: "Mozilla/5.0 (Linux; Android 15; wv) Chrome/140", onLine: true, serviceWorker: { getRegistration: async () => ({ update() { updates += 1; } }) } },
    fetch: async input => { fetched.push(input); return { ok: true, status: 200 }; },
    ATHLEVO_COACHING_PAYWALL: true
  };
  if (native) root.Capacitor = {
    isNativePlatform: () => true, getPlatform: () => "android",
    Plugins: { ...Object.fromEntries(["Browser", "Network", "Keyboard", "SplashScreen", "StatusBar"].map(n => [n, plugin])), App: { ...plugin, addListener(n, fn) { app[n] = fn; } } }
  };
  root.window = root;
  vm.createContext(root);
  for (const file of ["js/appEnvironment.js", "js/runtimeEnvironment.js", "js/coachingPaywall.js"]) vm.runInContext(readFileSync(file, "utf8"), root);
  return { root, rt: root.AthlevoRuntime, app, fetched, updates: () => updates, advance: ms => { now += ms; } };
}
const live = () => world("https://athlevo.org/ai");
const bundled = () => world("https://localhost/index.html");
const web = () => world("https://athlevo.org/ai", { native: false });

await test("only the app opening the live site counts as the live shell", () => {
  assert.equal(live().rt.isLiveShell(), true);
  assert.equal(bundled().rt.isLiveShell(), false);
  assert.equal(web().rt.isLiveShell(), false);
});
await test("live shell calls its own origin's /api; bundled builds still call athlevo.org", async () => {
  const l = live(); await l.root.fetch("/api/providers");
  const b = bundled(); await b.root.fetch("/api/providers");
  assert.deepEqual(l.fetched, ["/api/providers"]);
  assert.deepEqual(b.fetched, ["https://athlevo.org/api/providers"]);
});
await test("service worker runs in the live shell and on the web, never in a bundled build", () => {
  assert.equal(live().rt.shouldRegisterServiceWorker(), true);
  assert.equal(web().rt.shouldRegisterServiceWorker(), true);
  assert.equal(bundled().rt.shouldRegisterServiceWorker(), false);
});
await test("payment, sales and staff pages leave the app; app routes stay in it", () => {
  const { rt } = live();
  for (const path of ["/trial?period=monthly", "/join", "/subscription", "/trial.html", "/programs/athlevo-coaching", "/athlevo-coach-studio", "/coach-studio.html", "/download", "/landing"]) {
    assert.equal(rt.classifyNavigation(`https://athlevo.org${path}`).kind, "external", path);
  }
  for (const path of ["/", "/ai", "/signup", "/privacy", "/terms", "/delete-account", "/reset-password"]) {
    assert.equal(rt.classifyNavigation(`https://athlevo.org${path}`).kind, "internal", path);
  }
});
await test("sign-in still returns through the app's own callback", () => {
  assert.equal(live().rt.authRedirectUrl(), "athlevo://auth/callback");
  assert.equal(web().rt.authRedirectUrl(), null);
});
await test("a long-suspended app looks for a newer release when it comes back", async () => {
  const l = live(); l.rt.initializeNative(null);
  await l.app.appStateChange({ isActive: true });
  await new Promise(r => setImmediate(r));
  assert.equal(l.updates(), 0, "not on a quick switch");
  l.advance(31 * 60 * 1000);
  await l.app.appStateChange({ isActive: true });
  await new Promise(r => setImmediate(r));
  assert.equal(l.updates(), 1);
});
await test("the coaching checkout offer never shows in the store app", () => {
  assert.equal(live().root.AthlevoCoachingOffer.isOn(), false);
  assert.equal(bundled().root.AthlevoCoachingOffer.isOn(), false);
  assert.equal(web().root.AthlevoCoachingOffer.isOn(), true);
});
await test("live shell uses production; a test build on a staging host uses staging", () => {
  assert.equal(live().root.AthlevoDeploy.name, "production");
  assert.equal(world("https://athlevo-staging.vercel.app/").root.AthlevoDeploy.name, "staging");
  assert.equal(world("https://athlevo-staging.vercel.app.evil.com/").root.AthlevoDeploy.name, "production");
});

/* ── packaging and the release gate ── */
const script = join(process.cwd(), "scripts", "android-live-shell.mjs");
const run = (root, command, env = {}) => {
  try { return { code: 0, out: execFileSync("node", [script, command, "--root", root], { encoding: "utf8", stdio: "pipe", env: { ...process.env, ATHLEVO_SHELL_TEST_ORIGIN: "", ...env } }) }; }
  catch (e) { return { code: e.status, out: String(e.stderr) }; }
};
function packaged(env) {
  const root = mkdtempSync(join(tmpdir(), "live-shell-"));
  for (const f of ["capacitor.config.json", "native-shell/offline.html"]) cpSync(f, join(root, f));
  const assets = join(root, "android/app/src/main/assets");
  mkdirSync(assets, { recursive: true });
  assert.equal(run(root, "build").code, 0);
  cpSync(join(root, "dist"), join(assets, "public"), { recursive: true }); // what `cap sync` does
  cpSync("capacitor.config.json", join(assets, "capacitor.config.json"));
  return { root, assets, configured: run(root, "config", env) };
}
await test("release gate passes a clean live build", () => {
  const p = packaged();
  const config = JSON.parse(readFileSync(join(p.assets, "capacitor.config.json"), "utf8"));
  assert.equal(config.server.url, "https://athlevo.org");
  assert.equal(config.server.cleartext, undefined);
  assert.equal(config.server.allowNavigation, undefined);
  assert.equal(run(p.root, "check").code, 0, run(p.root, "check").out);
  rmSync(p.root, { recursive: true });
});
await test("release gate refuses a staging build, a skipped config step and an old bundled copy", () => {
  const staging = packaged({ ATHLEVO_SHELL_TEST_ORIGIN: "https://athlevo-staging.vercel.app" });
  assert.match(run(staging.root, "check").out, /does not open https:\/\/athlevo\.org/);
  const other = packaged({ ATHLEVO_SHELL_TEST_ORIGIN: "https://evil.example" });
  assert.notEqual(other.configured.code, 0);
  assert.notEqual(run(other.root, "check").code, 0);
  const old = packaged();
  mkdirSync(join(old.assets, "public/js"));
  writeFileSync(join(old.assets, "public/js/a.js"), "");
  assert.match(run(old.root, "check").out, /unexpected packaged file: js/);
  for (const p of [staging, other, old]) rmSync(p.root, { recursive: true });
});
await test("the offline page needs nothing from the network", () => {
  const page = readFileSync("native-shell/offline.html", "utf8");
  for (const [, url] of page.matchAll(/(?:src|href)="([^"]*)"/g)) assert.match(url, /^data:/, url.slice(0, 60));
});
await test("only a server failure shows the offline page, not the host's browser check (403)", () => {
  const activity = readFileSync("android/app/src/main/java/org/athlevo/app/MainActivity.java", "utf8");
  assert.match(activity, /isForMainFrame\(\) && response\.getStatusCode\(\) < 500\) return;\s+super\.onReceivedHttpError/);
});
await test("closing Google sign-in or a failed return brings the Google button back", async () => {
  const html = readFileSync("index.html", "utf8");
  const start = html.indexOf("async function continueWithGoogle()");
  const source = html.slice(start, html.indexOf("async function continueWithApple()", start));
  for (const event of ["athlevo:native-oauth-cancelled", "athlevo:native-link-failed"]) {
    const btn = { disabled: false, innerHTML: "<b>G</b> Continue with Google", set textContent(v) { this.innerHTML = v; } };
    const on = {};
    const ctx = { document: { getElementById: () => btn }, AthlevoSocialAuth: { signInWithGoogle: async () => ({ ok: true }) } };
    ctx.window = { addEventListener: (n, fn) => { on[n] = fn; } };
    vm.createContext(ctx);
    await vm.runInContext(`${source}\ncontinueWithGoogle()`, ctx);
    assert.equal(btn.disabled, true);
    on[event]();
    assert.equal(btn.disabled, false);
    assert.equal(btn.innerHTML, "<b>G</b> Continue with Google");
  }
});
await test("the Play bundle command always runs the gate, and iOS config is untouched", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  assert.match(pkg.scripts["android:bundle"], /android:prepare.*android-live-shell\.mjs check.*bundleRelease/);
  assert.equal("server" in JSON.parse(readFileSync("capacitor.config.json", "utf8")), false);
});
console.log(`\n${passed} Android live shell tests passed.`);
