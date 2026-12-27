/**
 * The app is free: analytics are open to every account, whatever its subscription row says.
 * Run: node tests/performance-locks.test.mjs
 */

import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync("./index.html", "utf8");
const featuresSource = readFileSync("./js/features.js", "utf8");
const accessSource = readFileSync("./js/accessGuard.js", "utf8");
const scoreSource = readFileSync("./js/athlevoScore.js", "utf8");
const trendsSource = readFileSync("./js/trendsAnalytics.js", "utf8");
const registrySource = readFileSync("./js/analyticsRegistry.js", "utf8");
const providerSource = readFileSync("./api/providers/index.js", "utf8");

let passed = 0;
let failed = 0;
function test(name, condition) {
  if (condition) {
    passed += 1;
    console.log(`PASS — ${name}`);
  } else {
    failed += 1;
    console.log(`FAIL — ${name}`);
  }
}
const section = name => console.log(`\n──── ${name} ────`);

function classList() {
  const values = new Set();
  return {
    add(value) { values.add(value); },
    remove(value) { values.delete(value); },
    contains(value) { return values.has(value); }
  };
}

section("Server: sign-in is required, payment is not");
{
  const route = providerSource.slice(
    providerSource.indexOf("async function actionTrends"),
    providerSource.indexOf("ACTION: diagnose")
  );
  test("Trends verifies the signed-in athlete before any provider lookup",
    route.indexOf("const user = await requireUser(request)") >= 0 &&
    route.indexOf("UNAUTHENTICATED") > 0 &&
    route.indexOf("UNAUTHENTICATED") < route.indexOf("readProviderAccount(user.id"));
  test("Trends has no paid gate",
    !/requirePaidAccess|status\(402\)|PERFORMANCE_REQUIRED/.test(route));
  test("client-provided subscription or checkout state is never consulted",
    !/request\.body\.(?:entitlement|subscription|plan|paid|checkout)/.test(route));
}

section("No analytics lock is left in the page");
{
  test("no blurred preview, padlock, teaser or Pro card",
    !/trendsPerformancePreview|trends-preview-lock|trends-preview-chart/.test(html) &&
    !/direction-signal-lock|data-premium-state="locked"|todayPremiumInsightTeaser/.test(html) &&
    !/todayProUpgradeCard|setLockedSignal/.test(html) &&
    !/Unlock your performance trends|Unlock insights/.test(html));
  test("Training Load and Recovery are always painted from the athlete's own signals",
    /setSignal\(loadSignal, loadValue, loadNote, value\.signals\.load/.test(html) &&
    /\n    renderTodayRecoverySignal\(\n/.test(html));
  test("score and Trends never ask for an access state",
    !/accessState|renderLockedScoreCard|renderPerformancePreview/.test(scoreSource + trendsSource));
}

const FUTURE = new Date(Date.now() + 20 * 86400000).toISOString();
const PAST = new Date(Date.now() - 20 * 86400000).toISOString();
const ACCOUNTS = {
  "free, no subscription row": { row: null },
  "free trial": { row: { provider: "whop", plan_id: "performance", status: "trialing", current_period_end: FUTURE } },
  "manually prepaid (GCash)": { row: { provider: "gcash_manual", plan_id: "performance", status: "active", current_period_end: FUTURE } },
  "automatic subscription": { row: { provider: "whop", plan_id: "performance", status: "active", current_period_end: FUTURE } },
  "expired subscription": { row: { provider: "whop", plan_id: "performance", status: "expired", current_period_end: PAST } },
  "subscription could not be loaded": { fails: true }
};

/* The real features.js, accessGuard.js, trendsAnalytics.js and athlevoScore.js together. */
function appFor({ row = null, fails = false }, provider) {
  const nodes = new Map();
  const node = id => {
    if (!nodes.has(id)) {
      nodes.set(id, {
        id, hidden: false, innerHTML: "", textContent: "", style: {}, dataset: {},
        classList: classList(), setAttribute() {}, getAttribute() { return null; },
        appendChild() {}, querySelector() { return null; }, querySelectorAll() { return []; }
      });
    }
    return nodes.get(id);
  };
  const document = {
    getElementById: node, addEventListener() {}, querySelectorAll() { return []; },
    querySelector() { return null; }, createElement: () => node("created"), documentElement: node("html"), body: node("body")
  };
  const answer = async () => fails ? { data: null, error: { message: "network" } } : { data: row, error: null };
  const query = {
    select: () => query, eq: () => query, order: () => query, limit: async () => ({ data: [], error: null }),
    maybeSingle: answer, upsert: async () => ({ error: null }),
    then: (ok, bad) => Promise.resolve({ data: [], error: null }).then(ok, bad)
  };
  const supabaseClient = {
    auth: { async getUser() { return { data: { user: { id: "athlete-1" } }, error: null }; } },
    rpc: () => query, from: () => query
  };
  let providerCalls = 0;
  const quiet = { log() {}, warn() {}, error() {} };
  const root = {
    document, URL, location: { origin: "https://athlevo.org", pathname: "/" },
    AthlevoBrain: {
      async loadProviderTrends() { providerCalls += 1; return provider(); },
      async loadAthleteActivities() { return []; }
    }
  };
  root.window = root;
  const context = vm.createContext({ window: root, document, supabaseClient, URL, console: quiet, setTimeout, clearTimeout, setInterval, clearInterval });
  for (const source of [featuresSource, accessSource, scoreSource, trendsSource]) vm.runInContext(source, context);
  return { root, node, providerCalls: () => providerCalls };
}

function providerDays(count) {
  const days = [];
  for (let i = count - 1; i >= 0; i--) {
    days.push({
      date: new Date(Date.now() - i * 86400000).toISOString().slice(0, 10),
      fitness: 40, fatigue: 35, form: 5, completedLoad: 50, plannedLoad: null
    });
  }
  return { range: "3m", oldest: days[0].date, newest: days[days.length - 1].date, days };
}
const refused = code => () => { const e = new Error(code); e.code = code; throw e; };

for (const [name, account] of Object.entries(ACCOUNTS)) {
  section(`Account: ${name}`);
  {
    const app = appFor(account, () => providerDays(30));
    await app.root.AthlevoPlan.load();
    await app.root.AthlevoTrendsAnalytics.refresh();
    test("Training Status and trends show the athlete's own charts",
      app.providerCalls() === 1 &&
      app.node("trendsContent").hidden === false &&
      app.node("trendRangeControls").hidden === false &&
      app.node("trendsState").innerHTML === "");
    await app.root.AthlevoScore.refresh([], {});
    const score = app.node("youScoreCard").innerHTML;
    test("Athlevo Score is open, and says there is no data yet instead of a lock",
      /AthlevoScore\.openDetails\(\)/.test(score) && /Building baseline/.test(score) &&
      !/locked|Unlock|Pro\b|openPaywall|••/.test(score));
    test("the app never treats this account as locked",
      app.root.AthlevoAccessGuard.cachedAccessState() === "paid_active" &&
      await app.root.AthlevoAccessGuard.accessState() === "paid_active");
  }
  {
    const app = appFor(account, refused("NOT_CONNECTED"));
    await app.root.AthlevoTrendsAnalytics.refresh();
    test("no watch connected: asks to connect training data",
      /Connect training data/.test(app.node("trendsState").innerHTML) &&
      app.node("trendsContent").hidden === true &&
      !/Unlock|Pro\b|₱/.test(app.node("trendsState").innerHTML));
  }
}

section("Empty and error states");
{
  const few = appFor({}, () => providerDays(3));
  await few.root.AthlevoTrendsAnalytics.refresh();
  test("a few days of data: charts plus the still-forming note",
    few.node("trendsContent").hidden === false && few.node("trendHistoryNotice").hidden === false);
  const old = appFor({}, refused("PERFORMANCE_REQUIRED"));
  await old.root.AthlevoTrendsAnalytics.refresh();
  test("an old server's paid answer reads as a temporary problem with a retry, never a paywall",
    /temporarily unavailable/.test(old.node("trendsState").innerHTML) && /Retry/.test(old.node("trendsState").innerHTML));
  const broken = appFor({}, () => providerDays(30));
  broken.root.AthleteModel = { getFitness: async () => { throw new Error("offline"); } };
  await broken.root.AthlevoScore.refresh([], {});
  test("a score that cannot load says so instead of loading forever",
    /could not load right now/.test(broken.node("youScoreCard").innerHTML));
}

section("Reusable upgrade sheet, focus, and checkout");
{
  const primary = { hidden: false, focus() { document.activeElement = primary; } };
  const secondary = { hidden: false, focus() { document.activeElement = secondary; } };
  const trigger = { focused: false, focus() { this.focused = true; document.activeElement = trigger; } };
  const modal = {
    dataset: {},
    attrs: {},
    classList: classList(),
    handlers: {},
    hidden: false,
    setAttribute(key, value) { this.attrs[key] = value; },
    getAttribute(key) { return this.attrs[key] ?? null; },
    addEventListener(name, handler) { this.handlers[name] = handler; },
    querySelectorAll() { return [primary, secondary]; }
  };
  const document = {
    activeElement: trigger,
    visibilityState: "visible",
    getElementById(id) {
      return id === "performanceUpgradeModal" ? modal : null;
    }
  };
  const events = [];
  const opened = [];
  const root = {
    document,
    AthlevoAnalytics: {
      track(name, props) { events.push({ name, props }); }
    },
    AthlevoPlan: {
      isLoaded: () => true,
      entitlement: () => ({ accessState: "free", tier: 0 })
    },
    location: { origin: "https://preview.vercel.app", pathname: "/app" },
    open(url) { opened.push(url); return { closed: false }; },
    URL
  };
  root.window = root;
  const supabaseClient = {
    auth: {
      async getUser() {
        return { data: { user: { id: "verified-user" } }, error: null };
      }
    }
  };
  vm.runInNewContext(accessSource, {
    window: root, document, supabaseClient, URL, console
  });

  root.AthlevoAccessGuard.showUpgradeSheet("recovery", "today");
  await new Promise(resolve => setTimeout(resolve, 0));
  test("a feature click opens no upgrade sheet: the app is free",
    !modal.classList.contains("show") && opened.length === 0);
  test("opening the sheet does not synthesize a premium feature impression",
    !events.some(event => event.name === "premium_feature_viewed"));
  test("no upgrade sheet impression is recorded",
    !events.some(event => event.name === "upgrade_sheet_viewed"));

  // The sheet never opens (the app is free), so its focus trap and checkout events are not reachable.
  document.activeElement = trigger;
  root.AthlevoAccessGuard.showUpgradeSheet("trends", "trends");
  root.AthlevoAccessGuard.checkoutFromUpgrade();
  test("the sheet's primary action opens nothing (no Whop)", opened.length === 0);
  test("no checkout is reported as started",
    !events.some(event => event.name === "checkout_started"));
  test("checkout opening does not alter entitlement",
    root.AthlevoPlan.entitlement().accessState === "free");

  const sheetCount = (html.match(/id="performanceUpgradeModal"/g) || []).length;
  test("one reusable accessible upgrade sheet exists",
    sheetCount === 1 &&
    /role="dialog"[\s\S]*?aria-modal="true"/.test(html) &&
    /Unlock Athlevo Pro/.test(html) &&
    /Not now/.test(html));
}

section("Analytics privacy and responsive styling");
{
  const module = { exports: {} };
  vm.runInNewContext(registrySource, { module, console });
  const registry = module.exports;
  const safe = registry.sanitizeProps("premium_feature_viewed", {
    feature: "recovery",
    surface: "today",
    score: 88,
    readiness: 72,
    pain: "reported",
    email: "athlete@example.com"
  });
  test("premium analytics registry allows only feature and surface",
    registry.isKnown("premium_feature_viewed") &&
    JSON.stringify(safe) === JSON.stringify({
      feature: "recovery",
      surface: "today"
    }));
  test("global reduced-motion protection remains active",
    /@media \(prefers-reduced-motion: reduce\)[\s\S]*?animation-duration:\.001ms!important/.test(html));
  const newUi = [
    html.slice(html.indexOf("performance-upgrade-back"), html.indexOf("/* Real-only seven-day context")),
    scoreSource
  ].join("\n");
  test("new Performance UI contains no timed-trial language",
    !/free trial|start trial|no card|required after trial|₱0 today|trial ends/i.test(newUi));
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
