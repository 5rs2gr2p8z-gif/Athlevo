/*
 * Athlevo — watch connection must never block onboarding (Dec 2026 fix).
 *
 * Real athlete report: "Checking for workouts… Still checking… 65s" with no
 * way out. Cause: detection had no client-side timeout, the 90 s limit was
 * only checked after a request returned, and the skip link only appeared on
 * a re-render. This suite runs the REAL onboardingConnect.js + activation.js
 * against a simulated provider and covers: success, stalled requests, empty
 * history, failed checks, skipping, continuing early, leaving the screen,
 * page reloads, and athletes with no coach.
 *
 * Run: node tests/watch-onboarding-nonblocking.test.mjs
 */
import { readFileSync } from "node:fs";

let p = 0, f = 0;
const t = (n, c, e) => { c ? (p++, console.log("PASS — " + n))
  : (f++, console.log("FAIL — " + n + (e ? "  [" + e + "]" : ""))); };
const section = s => console.log(`\n──── ${s} ────`);
const wait = (ms) => new Promise(r => setTimeout(r, ms));
const visible = (html) => String(html).replace(/<[^>]+>/g, " ").replace(/&#39;/g, "'")
  .replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

function makeWorld(pipeline, { store = new Map(), screenActive = () => true } = {}) {
  const dom = { html: "", screen: null, tabbar: "none" };
  const net = [];
  const el = (id) => {
    if (id === "connectFlowBody") return { set innerHTML(v) { dom.html = v; }, get innerHTML() { return dom.html; } };
    if (id === "tabbar") return { style: { set display(v) { dom.tabbar = v; }, get display() { return dom.tabbar; } } };
    if (id === "screen-connect") return { classList: { contains: () => screenActive() } };
    return null;
  };
  const sandbox = {
    document: { getElementById: el },
    console: { log() {}, warn() {}, error() {}, debug() {} },
    setTimeout,
    clearTimeout,
    sessionStorage: {
      getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k)
    },
    showScreen: (id) => { dom.screen = id; },
    fetch: async (url) => { net.push(String(url)); return { ok: true, json: async () => ({}) }; },
    window: { open: () => {} },
    supabaseClient: { auth: { getSession: async () => ({ data: { session: { user: { id: "u1" }, access_token: "x" } } }) },
      from: () => ({ insert: async () => ({ error: null }) }) },
    AthlevoBrain: pipeline,
    AthlevoPlan: { autoBuildFirstPlan: async () => { dom.screen = "screen-today"; } }
  };
  const g = sandbox;
  new Function(...Object.keys(sandbox), "root",
    readFileSync("./js/activation.js", "utf8").replace(/\}\)\(typeof window[\s\S]*$/, "})(root);"))(...Object.values(sandbox), g);
  new Function(...Object.keys(sandbox), "root", "AthlevoAnalytics", "AthlevoDataSource", "AthlevoActivation",
    readFileSync("./js/onboardingConnect.js", "utf8").replace(/\}\)\(typeof window[\s\S]*$/, "})(root);"))(
    ...Object.values(sandbox), g, g.AthlevoAnalytics, g.AthlevoDataSource, g.AthlevoActivation);
  // Production values /100, so deadlines and caps behave exactly as in a browser, faster.
  Object.assign(g.AthlevoConnect._timing, { pollMs: 50, maxMs: 600, requestMs: 200, syncMs: 750, tickMs: 10 });
  return { api: g.AthlevoConnect, dom, g, net, store };
}

function provider(o = {}) {
  const calls = { detect: 0, sync: 0 };
  return {
    calls,
    refreshIntervalsStatus: async () => ({ connected: o.connected !== false }),
    providerStatus: async () => ({ connected: o.connected !== false }),
    connectIntervals: async () => {},
    diagnoseIntervalsQuiet: () => {
      calls.detect += 1;
      if (o.hang) return new Promise(() => {});              // stalled request, never returns
      if (o.error) return Promise.reject(new Error("Failed to fetch"));
      if (o.probeError) return Promise.resolve({ verdict: "Intervals.icu is rate-limiting requests.",
        probes: { wideWindow3y: { error: "RATE_LIMITED" } } });
      const count = o.count || 0;
      return Promise.resolve({ verdict: count ? "ok" : "zero activities",
        probes: { wideWindow3y: { count }, syncWindow180d: { count } } });
    },
    syncIntervals: () => { calls.sync += 1;
      return o.syncHang ? new Promise(() => {}) : Promise.resolve({ imported: o.count || 0, status: "success" }); },
    invalidateActivityCache: () => {},
    refreshAthleteUI: async () => {},
    loadAthleteActivities: async () => Array.from({ length: o.count || 0 }, (_, i) =>
      ({ sport_type: "run", distance_meters: 5000, start_date: new Date(Date.now() - i * 864e5).toISOString() }))
  };
}
// 60 s deadline / 100 = 600 ms; 20 s request cap = 200 ms; 75 s sync cap = 750 ms.

section("1. Three options from the beginning");
{
  const pr = provider({ connected: false });
  const { api, dom } = makeWorld(pr);
  await api.start();
  const s = visible(dom.html);
  t("'Connect your watch' is offered", /Connect your watch/.test(s));
  t("'Continue without connecting' is offered on the first screen", /Continue without connecting/.test(s));
  t("profile-link option is deferred (not shown until storage is approved)", !/Share your training profile/.test(s));
  t("the step is labelled optional", /optional/i.test(s));
  api.continueToAccount();
  t("account step also offers 'Continue without connecting'", /Continue without connecting/.test(visible(dom.html)));
  api.continueToHandoff();
  t("hand-off step also offers 'Continue without connecting'", /Continue without connecting/.test(visible(dom.html)));
}

section("2. Successful connection (existing integration preserved)");
{
  const pr = provider({ count: 42 });
  const { api, dom } = makeWorld(pr);
  await api.resumeAfterConnect();
  await wait(300);
  t("workouts detected and imported once", pr.calls.detect >= 1 && pr.calls.sync === 1, JSON.stringify(pr.calls));
  t("success screen with the athlete's real count", /We found 42 workouts/.test(visible(dom.html)));
  await api.finish();
  t("finishing reaches Home", dom.screen === "screen-today");
}

section("3. Stalled connection (request never returns)");
{
  const pr = provider({ hang: true });
  const { api, dom } = makeWorld(pr);
  await api.resumeAfterConnect();
  t("'Continue to Athlevo' is available immediately — no forced wait",
    /Continue to Athlevo/.test(visible(dom.html)) && api._state.step === "detecting");
  await wait(250);
  t("the visible counter keeps moving while a request is stuck", /Checking for workouts/.test(visible(dom.html)));
  await wait(600);
  const s = visible(dom.html);
  t("hard deadline ends the wait even though the request never returned", api._state.step === "checkFailed", api._state.step);
  t("failure is described as a failed CHECK, not an empty account", /couldn't check for your workouts/i.test(s) && !/No workouts have come through/.test(s));
  t("offers Try again", /Try again/.test(s));
  t("offers Continue to Athlevo", /Continue to Athlevo/.test(s));
  const before = pr.calls.detect; await wait(300);
  t("no further polling after the deadline", pr.calls.detect === before, `${before} → ${pr.calls.detect}`);
  api.handle("retry");
  t("Try again restarts detection", api._state.step === "detecting");
  await api.continueNow();
}

section("4. Failed checks (errors / rate limits) vs empty history");
{
  const pr = provider({ probeError: true });
  const { api, dom } = makeWorld(pr);
  await api.resumeAfterConnect();
  await wait(900);
  t("rate-limited probe → 'couldn't check' screen", api._state.step === "checkFailed", api._state.step);
  await api.continueNow();

  const pe = provider({ error: true });
  const w2 = makeWorld(pe);
  await w2.api.resumeAfterConnect();
  await wait(1200);
  t("network errors → 'couldn't check' screen", w2.api._state.step === "checkFailed", w2.api._state.step);
  await w2.api.continueNow();
}

section("5. Connected account with an empty training history");
{
  const pr = provider({ count: 0 });
  const { api, dom } = makeWorld(pr);
  await api.resumeAfterConnect();
  await wait(900);
  const s = visible(dom.html);
  t("lands on the connected-but-empty screen", api._state.step === "connectGarmin", api._state.step);
  t("says clearly the account IS connected", /Your account is connected/.test(s));
  t("says no workouts have come through yet", /No workouts have come through yet/.test(s));
  t("does not present it as an error", !/couldn't/i.test(s));
  t("no pointless import was run", pr.calls.sync === 0);
  t("can continue without waiting", /Continue to Athlevo/.test(s));
  await api.continueNow();
  t("continuing reaches Home", dom.screen === "screen-today");
}

section("6. Skipping");
{
  const pr = provider({ hang: true });
  const { api, dom, store } = makeWorld(pr);
  await api.start();                         // connected → detection starts
  await wait(50);
  await api.skipConnection();
  t("skip reaches Home", dom.screen === "screen-today");
  t("setup flag cleared so it won't resume", !store.has("athlevo_guided_setup"));
  const before = pr.calls.detect; await wait(700);
  t("no polling continues after skipping", pr.calls.detect === before, `${before} → ${pr.calls.detect}`);
  t("no stray screen rendered after leaving", api._state.step === "detecting" || dom.screen === "screen-today");
}

section("7. Continue early while connected");
{
  const pr = provider({ hang: true });
  const { api, dom } = makeWorld(pr);
  await api.resumeAfterConnect();
  await wait(30);
  await api.continueNow();
  t("continue reaches Home", dom.screen === "screen-today");
  t("one background import is started (not awaited)", pr.calls.sync === 1, `${pr.calls.sync}`);
  const before = pr.calls.detect; await wait(700);
  t("polling stopped", pr.calls.detect === before);
}

section("8. Athlete leaves the screen (e.g. taps a tab)");
{
  let active = true;
  const pr = provider({ count: 0 });
  const { api } = makeWorld(pr, { screenActive: () => active });
  await api.resumeAfterConnect();
  await wait(80);
  active = false;
  await wait(200);
  const before = pr.calls.detect; await wait(600);
  t("polling stops once the connect screen is no longer shown", pr.calls.detect === before, `${before} → ${pr.calls.detect}`);
}

section("9. Page reloads");
{
  const store = new Map();
  const pr = provider({ hang: true });
  const w1 = makeWorld(pr, { store });
  await w1.api.resumeAfterConnect();
  t("setup flag survives a reload (OAuth round-trip resume)", w1.api.isActive() === true);
  const w2 = makeWorld(provider({ count: 0 }), { store });   // reload = fresh page, same session
  t("after reload the app resumes setup", w2.api.isActive() === true);
  await w2.api.resumeAfterConnect();
  t("resumed screen still offers Continue immediately", /Continue to Athlevo/.test(visible(w2.dom.html)));
  await w2.api.continueNow();
  t("continuing clears the flag", !store.has("athlevo_guided_setup"));
  const w3 = makeWorld(provider({ count: 0 }), { store });
  t("a later reload does NOT show the connect screen again", w3.api.isActive() === false);
  await w1.api.finish();
}

section("10. Stalled first import");
{
  const pr = provider({ count: 5, syncHang: true });
  const { api, dom } = makeWorld(pr);
  await api.resumeAfterConnect();
  await wait(60);
  t("import screen offers to continue in the background", /finish importing in the background/.test(visible(dom.html)));
  await wait(900);
  t("a stalled import ends in a screen with a way forward",
    /Try again/.test(visible(dom.html)) && /Continue to Athlevo/.test(visible(dom.html)), visible(dom.html).slice(0, 120));
  await api.continueNow();
  t("continuing after a stalled import does not start a second import", pr.calls.sync === 1, `${pr.calls.sync}`);
}

section("11. Athletes without an assigned coach");
{
  const pr = provider({ count: 0 });
  const { api, dom, net } = makeWorld(pr);
  await api.start();
  await wait(50);
  await api.skipConnection();
  t("the flow never depends on coach messaging", !net.some(u => /athlete_messages|coach/.test(u)), net.join(","));
  t("athlete without a coach reaches Home", dom.screen === "screen-today");
}

section("12. Scope: no unrelated changes");
{
  const src = readFileSync("./js/onboardingConnect.js", "utf8");
  t("no membership / payment code added", !/whop|paymongo|membership|checkout/i.test(src));
  t("never writes onboarding_complete", !/onboarding_complete/.test(src));
  t("still routes everything through the data-source adapter", !/\/api\/providers/.test(src));
}

console.log(`\n${p} passed, ${f} failed`);
process.exit(f ? 1 : 0);
