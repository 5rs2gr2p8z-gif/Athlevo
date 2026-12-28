/**
 * The app is free, so nothing is a locked feature and no "premium feature viewed" event is ever sent.
 * Run: node tests/premium-impressions.test.mjs
 */

import { readFileSync } from "node:fs";
import vm from "node:vm";

const accessSource = readFileSync("./js/accessGuard.js", "utf8");
const indexSource = readFileSync("./index.html", "utf8");
const scoreSource = readFileSync("./js/athlevoScore.js", "utf8");
const trendsSource = readFileSync("./js/trendsAnalytics.js", "utf8");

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

function makeClassList(initial = []) {
  const values = new Set(initial);
  return {
    add(...items) { items.forEach(item => values.add(item)); },
    remove(...items) { items.forEach(item => values.delete(item)); },
    contains(item) { return values.has(item); }
  };
}

function makeNode(id, initialClasses = []) {
  const attributes = new Map();
  return {
    id,
    hidden: false,
    isConnected: true,
    style: { display: "" },
    classList: makeClassList(initialClasses),
    dataset: {},
    setAttribute(name, value) { attributes.set(name, String(value)); },
    getAttribute(name) { return attributes.get(name) || null; },
    closest() { return null; },
    getBoundingClientRect() {
      return { top: 20, left: 20, right: 120, bottom: 100, width: 100, height: 80 };
    }
  };
}

function storageWith(seed) {
  const values = seed || new Map();
  return {
    values,
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); }
  };
}

function runtime(options = {}) {
  let accessState = options.accessState ?? "free";
  let loaded = options.loaded ?? true;
  let userId = Object.prototype.hasOwnProperty.call(options, "userId")
    ? options.userId
    : "user-123";
  const events = [];
  const nodes = {
    "screen-landing": makeNode("screen-landing"),
    "screen-welcome": makeNode("screen-welcome"),
    "screen-today": makeNode("screen-today"),
    "screen-trends": makeNode("screen-trends"),
    authModal: makeNode("authModal"),
    performanceUpgradeModal: makeNode("performanceUpgradeModal")
  };
  nodes.authModal.style.display = "none";
  nodes.authModal.setAttribute("aria-hidden", "true");
  nodes.performanceUpgradeModal.setAttribute("aria-hidden", "true");
  nodes[options.activeScreen || "screen-today"].classList.add("active");

  const targets = {
    trainingLoad: makeNode("todayLoadSignal"),
    recovery: makeNode("todayRecoverySignal"),
    score: makeNode("athlevoScoreCard"),
    trends: makeNode("trendsPerformancePreview")
  };
  const visibilityListeners = [];
  const document = {
    visibilityState: options.documentVisibility || "visible",
    documentElement: { clientWidth: 390, clientHeight: 844 },
    activeElement: null,
    getElementById(id) { return nodes[id] || null; },
    addEventListener(name, handler) {
      if (name === "visibilitychange") visibilityListeners.push(handler);
    }
  };
  const sessionStorage = storageWith(options.sessionValues);
  const observers = [];
  class MockIntersectionObserver {
    constructor(callback) {
      this.callback = callback;
      this.targets = new Set();
      observers.push(this);
    }
    observe(target) { this.targets.add(target); }
    unobserve(target) { this.targets.delete(target); }
  }
  const root = {
    document,
    sessionStorage,
    innerWidth: 390,
    innerHeight: 844,
    requestAnimationFrame(callback) { callback(); return 1; },
    setTimeout(callback) { callback(); return 1; },
    IntersectionObserver: MockIntersectionObserver,
    getComputedStyle(target) {
      return target.computedStyle || {
        display: "block",
        visibility: "visible",
        opacity: "1"
      };
    },
    AthlevoPlan: {
      isLoaded: () => loaded,
      entitlement: () => ({ accessState })
    },
    AthlevoProductAnalytics: {
      trackAthlevoEvent(name, props) { events.push({ name, props }); }
    },
    location: { origin: "https://athlevo.org", pathname: "/" },
    open() {},
    URL
  };
  root.window = root;
  const supabaseClient = {
    auth: {
      async getUser() {
        return { data: { user: userId ? { id: userId } : null }, error: null };
      }
    }
  };
  vm.runInNewContext(accessSource, {
    window: root,
    document,
    sessionStorage,
    supabaseClient,
    URL,
    Promise,
    console
  });

  return {
    root,
    nodes,
    targets,
    events,
    sessionStorage,
    observers,
    setAccessState(value) { accessState = value; },
    setLoaded(value) { loaded = value; },
    setUserId(value) { userId = value; },
    activate(screenId) {
      Object.values(nodes).forEach(node => node.classList.remove("active"));
      nodes[screenId].classList.add("active");
    },
    openAuth() {
      nodes.authModal.style.display = "flex";
      nodes.authModal.setAttribute("aria-hidden", "false");
    },
    async settle() {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    }
  };
}

function premiumEvents(value) {
  return value.events.filter(event => event.name === "premium_feature_viewed");
}

console.log("\n──── Public, auth, and hidden-shell guards ────");
test("no screen registers a locked element any more",
  !/trackPremiumView\(/.test(indexSource + scoreSource + trendsSource));
{
  const value = runtime({ activeScreen: "screen-landing" });
  value.root.AthlevoProductAnalytics.trackAthlevoEvent("landing_viewed", {});
  value.root.AthlevoAccessGuard.trackPremiumView(
    "training_load", "today", value.targets.trainingLoad
  );
  await value.settle();
  test("landing load emits landing_viewed but no premium impression",
    value.events.some(event => event.name === "landing_viewed") &&
    premiumEvents(value).length === 0);
  test("landing rendering does not consume a session deduplication key",
    value.sessionStorage.values.size === 0);
  test("production landing routing emits only after visible-screen confirmation",
    /id==='screen-landing'[\s\S]{0,240}trackScreenWhenVisible\([\s\S]{0,120}'landing_viewed'/.test(indexSource) &&
    /trackVisibleScreenView/.test(indexSource));
  test("hidden Today shell is registered but cannot emit",
    value.observers.some(observer => observer.targets.has(value.targets.trainingLoad)) &&
    premiumEvents(value).length === 0);
}
{
  const value = runtime({ userId: null });
  value.root.AthlevoAccessGuard.trackPremiumView(
    "recovery", "today", value.targets.recovery
  );
  await value.settle();
  test("anonymous visitors never emit", premiumEvents(value).length === 0);
}
{
  const value = runtime();
  value.openAuth();
  value.root.AthlevoAccessGuard.trackPremiumView(
    "training_load", "today", value.targets.trainingLoad
  );
  await value.settle();
  test("open auth modal blocks premium impressions", premiumEvents(value).length === 0);
}
{
  const value = runtime({ activeScreen: "screen-welcome" });
  value.root.AthlevoAccessGuard.trackPremiumView(
    "training_load", "today", value.targets.trainingLoad
  );
  await value.settle();
  test("auth entry screen blocks premium impressions", premiumEvents(value).length === 0);
}
{
  const value = runtime({ activeScreen: "screen-today" });
  value.root.AthlevoAccessGuard.trackPremiumView(
    "trends", "trends", value.targets.trends
  );
  await value.settle();
  test("hidden Trends rendering does not emit", premiumEvents(value).length === 0);
}
{
  const value = runtime();
  value.targets.trainingLoad.getBoundingClientRect = () => ({
    top: 900,
    left: 20,
    right: 120,
    bottom: 980,
    width: 100,
    height: 80
  });
  value.root.AthlevoAccessGuard.trackPremiumView(
    "training_load", "today", value.targets.trainingLoad
  );
  await value.settle();
  test("locked markup outside the viewport does not emit",
    premiumEvents(value).length === 0);
  value.targets.trainingLoad.getBoundingClientRect = () => ({
    top: 20,
    left: 20,
    right: 120,
    bottom: 100,
    width: 100,
    height: 80
  });
  value.observers[0].callback([{
    target: value.targets.trainingLoad,
    isIntersecting: true,
    intersectionRatio: 1
  }]);
  await value.settle();
  test("entering the view emits nothing either",
    premiumEvents(value).length === 0);
}

console.log("\n──── Entitlement and document gates ────");
{
  const unknown = runtime({ loaded: false });
  unknown.root.AthlevoAccessGuard.trackPremiumView(
    "training_load", "today", unknown.targets.trainingLoad
  );
  await unknown.settle();
  test("unknown/loading entitlement does not emit", premiumEvents(unknown).length === 0);

  const paid = runtime({ accessState: "paid_active" });
  paid.root.AthlevoAccessGuard.trackPremiumView(
    "training_load", "today", paid.targets.trainingLoad
  );
  await paid.settle();
  test("paid_active does not emit", premiumEvents(paid).length === 0);

  const hiddenDocument = runtime({ documentVisibility: "hidden" });
  hiddenDocument.root.AthlevoAccessGuard.trackPremiumView(
    "recovery", "today", hiddenDocument.targets.recovery
  );
  await hiddenDocument.settle();
  test("hidden document does not emit", premiumEvents(hiddenDocument).length === 0);
}

console.log("\n──── Every account, visible on screen ────");
for (const accessState of ["free", "paid_inactive", "paid_active"]) {
  const value = runtime({ accessState });
  value.root.AthlevoAccessGuard.trackPremiumView("training_load", "today", value.targets.trainingLoad);
  value.root.AthlevoAccessGuard.trackPremiumView("recovery", "today", value.targets.recovery);
  value.root.AthlevoAccessGuard.trackPremiumView("athlevo_score", "today", value.targets.score);
  value.root.AthlevoAccessGuard.refreshPremiumViews();
  await value.settle();
  test(`${accessState}: a visible feature is never reported as locked`, premiumEvents(value).length === 0);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
