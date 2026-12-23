/**
 * Fuel screens: portion scaling, visible uncertainty, and asking the server before opening.
 * Run: node tests/fuel-estimates-ui.test.mjs
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const src = readFileSync("js/fuel.js", "utf8");
const bare = {}; vm.runInNewContext(src, Object.assign(bare, { globalThis: bare }));
const T = bare.AthlevoFuel._test;
let passed = 0;
async function test(name, fn) { await fn(); passed += 1; console.log("PASS — " + name); }

const suggestion = () => ({ meal_name: "Adobo and rice", items: [
  { name: "Rice", quantity: 1, unit: "cup", estimated_grams: 160, calories: 200, carbs_g: 45, protein_g: 4, fat_g: 0, confidence: "medium", margin_pct: 35 },
  { name: "Chicken adobo", quantity: null, unit: null, estimated_grams: 150, calories: 300, carbs_g: 4, protein_g: 28, fat_g: 19, confidence: "low", margin_pct: 50 }
] });
const draft = () => T.draftFromSuggestion(suggestion(), "", "2026-12-23", new Date());
const change = (d, i, key, raw) => { T.setPath(d, `items.${i}.${key}`, raw); return T.rescaleItem(d.items[i], key); };

await test("changing the portion scales calories, macros and grams, without compounding while typing", () => {
  const d = draft();
  change(d, 0, "quantity", "2"); change(d, 0, "quantity", "2.5");
  assert.deepEqual([d.items[0].calories, d.items[0].carbs_g, d.items[0].grams], [500, 112.5, 400]);
  change(d, 0, "grams", "80");
  assert.deepEqual([d.items[0].calories, d.items[0].quantity], [100, 0.5]);
});
await test("a blank, zero or unreadable amount changes nothing else", () => {
  const d = draft();
  for (const raw of ["", "0", "abc", "-1"]) assert.equal(change(d, 0, "quantity", raw).length, 0);
  assert.equal(d.items[0].calories, 200);
  assert.equal(change(d, 1, "quantity", "3").length, 0, "no starting quantity to compare with");
});
await test("a number the athlete typed stands, and later portion changes scale from it", () => {
  const d = draft();
  change(d, 0, "calories", "240");
  assert.equal(d.items[0].carbs_g, 45);
  change(d, 0, "quantity", "2");
  assert.equal(d.items[0].calories, 480);
});
await test("a new unit stops quantity scaling; grams still work", () => {
  const d = draft();
  change(d, 0, "unit", "bowl");
  assert.equal(change(d, 0, "quantity", "3").length, 0);
  change(d, 0, "grams", "320");
  assert.equal(d.items[0].calories, 400);
});
await test("the range is wide, follows the portion, and leaves out figures the athlete typed", () => {
  const d = draft(), plain = r => ({ low: r.low, high: r.high });
  assert.deepEqual(plain(T.estimateRange(d)), { low: 280, high: 720 });
  change(d, 0, "calories", "200");
  assert.deepEqual(plain(T.estimateRange(d)), { low: 350, high: 650 });
  change(d, 1, "calories", "300");
  assert.equal(T.estimateRange(d), null);
});
await test("only what the server needs is sent; helper fields stay on the device", () => {
  assert.doesNotMatch(JSON.stringify(T.buildPayload(draft())), /base|margin|confidence/);
});
await test("a repeated photo meal is still marked as an estimate", () => {
  assert.equal(T.isEstimate({ source: "repeated", fuel_meal_items: [{ ai_estimated: true }] }), true);
  assert.equal(T.isEstimate({ source: "manual", fuel_meal_items: [{ ai_estimated: false }] }), false);
});
await test("the screens say it is an estimate, and weight loss is not offered as a focus", () => {
  assert.match(src, /This is an estimate, not a measurement\./);
  assert.match(src, /often off by a third or more/);
  assert.doesNotMatch(src, /Weight management/);
});

/* ── opening Fuel: the server decides ── */
function app(reply) {
  const calls = [], appended = [];
  const el = () => ({ hidden: false, classList: { toggle() {}, add() {}, remove() {}, contains: () => false }, setAttribute() {}, removeAttribute() {}, addEventListener() {}, querySelector: () => el(), innerHTML: "", style: {} });
  const els = { "screen-fuel": el(), homeFuelEntry: el(), fuelRoot: el() };
  const w = { ATHLEVO_FUEL_LOCKED: true, navigator: { onLine: true }, setTimeout, clearTimeout, AbortController, addEventListener() {},
    AthlevoFeatureFlags: { isEnabled: () => true }, shown: [], showScreen: id => w.shown.push(id),
    supabaseClient: { auth: { getSession: async () => ({ data: { session: { access_token: "t", user: { id: "u1" } } } }) }, from: () => { const q = new Proxy(function () {}, { get: (_, k) => k === "then" ? r => r({ data: [] }) : () => q }); return q; } },
    fetch: async (u, i) => { calls.push(i.method + " " + u); return reply(); },
    document: { readyState: "complete", getElementById: id => els[id] || null, querySelector: () => null, querySelectorAll: () => [], createElement: el, addEventListener() {}, body: { appendChild: n => appended.push(n) } } };
  w.window = w; w.globalThis = w; vm.runInNewContext(src, w);
  return { w, calls, appended, settle: () => new Promise(r => setTimeout(r, 20)) };
}
const ok = body => () => ({ ok: true, status: 200, json: async () => body });
await test("nothing is asked at start; on tap a granted account opens", async () => {
  const a = app(ok({ allowed: true, adult_confirmed: true, scans: { limit: 120, remaining: 100 } }));
  assert.equal(a.calls.length, 0);
  a.w.AthlevoFuel.open("home"); a.w.AthlevoFuel.open("home"); await a.settle();
  assert.deepEqual(a.calls, ["GET /api/fuel/status"]);
  assert.deepEqual(a.w.shown, ["screen-fuel"]);
});
await test("a refused account, an old server and a failed check all stay locked", async () => {
  for (const [reply, text] of [
    [ok({ allowed: false }), /Fuel is locked/],
    [() => ({ ok: false, status: 404, json: async () => ({}) }), /Fuel is locked/],
    [() => ({ ok: false, status: 503, json: async () => ({}) }), /couldn’t check your Fuel access/],
    [() => { throw new Error("net"); }, /couldn’t check your Fuel access/]
  ]) {
    const a = app(reply); a.w.AthlevoFuel.open("home"); await a.settle();
    assert.equal(a.w.shown.length, 0); assert.match(a.appended[0].innerHTML, text);
  }
});
await test("signing out while the check is running does not open Fuel, and access is forgotten", async () => {
  const a = app(ok({ allowed: true, adult_confirmed: true }));
  a.w.AthlevoFuel.open("home"); a.w.AthlevoFuel.clearOnLogout(); await a.settle();
  assert.equal(a.w.shown.length, 0);
  a.w.AthlevoFuel.open("home"); await a.settle(); assert.equal(a.w.shown.length, 1);
  a.w.AthlevoFuel.clearOnLogout();
  assert.equal(a.w.AthlevoFuel._test.runtime.state.access, null);
});
console.log(`\n${passed} passed`);
