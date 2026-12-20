/**
 * Tapping a recent activity on Home opens its details in the Calendar, however slowly the
 * calendar loads, and never an empty sheet. Run: node tests/home-activity-open.test.mjs
 */
import { readFileSync } from "node:fs";

const calendar = readFileSync("./js/trainCalendar.js", "utf8");
const home = readFileSync("./js/homeActivity.js", "utf8");
const html = readFileSync("./index.html", "utf8");
const studioCss = readFileSync("./coach-studio.css", "utf8");

let passed = 0, failed = 0;
const t = (name, ok, extra) => { ok ? passed++ : failed++; console.log((ok ? "PASS — " : "FAIL — ") + name + (ok || extra === undefined ? "" : "  [" + JSON.stringify(extra) + "]")); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const pad = n => String(n).padStart(2, "0");
const key = d => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
const noon = ago => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - ago); return d; };

// A calendar whose nth database load takes delays[n] ms, opened the way the app opens the tab.
function app({ delays = [0], planDelay = 0, rows, signedIn = true }) {
  const node = id => ({ id, innerHTML: "", style: {}, dataset: {}, offsetTop: 0, scrollTop: 0, active: true, classList: { contains: () => nodes[id].active }, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], contains: () => true });
  const nodes = {};
  ["trainCalendar", "trainDayPanel", "trainWeekProgress", "trainContext", "screen-train", "trainWorkoutModal", "trainWorkoutModalBody"].forEach(id => { nodes[id] = node(id); });
  const sheets = [];
  let loads = 0;
  const document = { hidden: false, readyState: "complete", visibilityState: "visible", addEventListener() {}, getElementById: id => nodes[id] || null, querySelector: sel => /screen-train/.test(sel) && /tab/.test(sel) ? { dataset: {} } : null };
  const table = name => {
    const q = { f: {} };
    ["select", "eq", "is", "in"].forEach(k => { q[k] = () => q; });
    q.gte = (c, v) => { q.f.from = v; return q; }; q.lte = (c, v) => { q.f.to = v; return q; };
    q.then = (ok, no) => wait(name === "activities" ? delays[Math.min(loads++, delays.length - 1)] : 0)
      .then(() => ({ data: name === "activities" ? rows.filter(r => r.start_date >= q.f.from && r.start_date <= q.f.to) : [] })).then(ok, no);
    return q;
  };
  const supabaseClient = { auth: { getUser: async () => ({ data: { user: signedIn ? { id: "u1" } : null } }) }, from: table };
  const window = {
    matchMedia: () => ({ matches: true }), addEventListener() {}, document,
    AthlevoCalendar: { resolveTimezone: () => Intl.DateTimeFormat().resolvedOptions().timeZone, localCivil: d => { const x = new Date(d); return { y: x.getFullYear(), m: x.getMonth() + 1, d: x.getDate() }; } },
    SportClassification: { canonicalSportOf: () => "run" },
    AthlevoSheet: { activeRoot: () => null, open() { sheets.push(nodes.trainWorkoutModalBody.innerHTML); } }
  };
  new Function("window", "document", "supabaseClient", calendar)(window, document, supabaseClient);
  new Function("window", "globalThis", "document", "supabaseClient", home)(window, window, document, supabaseClient);
  // Like go(): a server request, then the tab's own open(), which is not awaited.
  let visits = 0;
  window.go = async () => { await wait([].concat(planDelay)[Math.min(visits++, [].concat(planDelay).length - 1)]); window.AthlevoTrainCalendar.open({ hasPlan: true }); };
  return { window, nodes, sheets, TC: window.AthlevoTrainCalendar, tap: r => window.AthlevoHomeActivity.open(key(new Date(r.start_date)), r.id) };
}
const run = (id, ago) => ({ id, name: "Run " + id, sport_type: "Run", source: "strava", start_date: noon(ago).toISOString(), moving_time_seconds: 3000, distance_meters: 10000 });
const today = run("today", 0), older = run("older", 6);
const rows = [today, older];

const cases = [
  ["fast load", {}],
  ["load slower than the old 250 ms timer", { delays: [500] }],
  ["the tab's own load finishes last", { delays: [10, 400], planDelay: 5 }],
  ["the tab's own load starts late", { delays: [60, 120], planDelay: 30 }],
  ["the first load finishes after the second", { delays: [400, 20], planDelay: 5 }]
];
// Each case from a fresh app (Calendar never opened) and with the Calendar opened earlier.
const results = await Promise.all(cases.flatMap(([name, opts]) => [false, true].flatMap(visited => [today, older].map(async r => {
  const slow = Object.assign({ rows }, opts);
  if (visited) slow.delays = [0].concat(opts.delays || [0]);
  const a = app(slow);
  if (visited) { await a.window.go(); await wait(50); }
  a.tap(r); await wait(1000);
  return { name: name + (visited ? ", Calendar opened before" : ", Calendar not opened yet") + ": " + r.id, r, a };
}))));
for (const { name, r, a } of results) {
  t(name + " opens its own details, once", a.sheets.length === 1 && a.sheets[0].includes("Run " + r.id), a.sheets.map(x => x.slice(0, 80)));
  t(name + " stays the selected day and shows once", a.TC.getSelectedDate() === key(new Date(r.start_date)) && (a.nodes.trainDayPanel.innerHTML.match(new RegExp('data-activity-id="' + r.id + '"', "g")) || []).length === 1);
}
{
  const a = app({ rows: [] }); a.tap(today); await wait(200);
  t("activity missing: the day shows and no empty sheet opens", a.sheets.length === 0 && a.TC.getSelectedDate() === key(new Date(today.start_date)));
  const b = app({ rows, signedIn: false }); b.tap(today); await wait(200);
  t("nothing could be loaded: no empty sheet opens", b.sheets.length === 0);
  const c = app({ rows, delays: [300] }); c.tap(today); await wait(50); c.nodes["screen-train"].active = false; await wait(500);
  t("the athlete left the Calendar: no sheet opens over another screen", c.sheets.length === 0);
  const d = app({ rows }); d.tap(older); await wait(300); await d.window.go(); await wait(100);
  t("the next normal visit to the Calendar starts on today", d.TC.getSelectedDate() === key(new Date()));
}
// Quick taps: an earlier, slower visit to the Calendar must not pull the later one back to today.
for (const [name, planDelay, first] of [
  ["a second activity tapped while the first visit is still loading", [300, 350], a => a.tap(today)],
  ["the later visit finishes before the earlier one", [300, 50], a => a.tap(today)],
  ["an activity tapped right after a normal Calendar visit", [200, 250], a => { a.window.go(); }]
]) {
  const a = app({ rows, delays: [0, 10, 10, 400], planDelay: [0].concat(planDelay) });
  await a.window.go(); await wait(50); first(a); await wait(100); a.tap(older); await wait(1300);
  t(name + ": the tapped day stays and its details open", a.TC.getSelectedDate() === key(new Date(older.start_date)) && (a.sheets[a.sheets.length - 1] || "").includes("Run older"), [a.TC.getSelectedDate(), a.sheets.length]);
}
{
  const a = app({ rows, delays: [0, 300] });
  await a.window.go(); await wait(50);
  a.window.go(); await wait(50); a.TC.select(key(new Date(today.start_date)));
  t("reloading the week on screen keeps the day visible", a.nodes.trainDayPanel.innerHTML.includes('data-activity-id="today"'));
}
t("the week fills its card", /\.tc-week\{flex:0 0 100%;width:100%;/.test(html) && /\.tc-week-track--pair \.tc-week\{flex:0 0 50%;width:50%/.test(html));
t("all seven days fit the week strip on a phone", /\.tc-week\{[^}]*repeat\(7,minmax\(0,1fr\)\)/.test(html) && /\.tc-day\{[^}]*min-height:52px;min-width:0;/.test(html));
const phone = studioCss.slice(studioCss.indexOf("@media (max-width: 760px)"));
t("Coach Studio: the More menu spans the card on phones", /\.cs-action-tools \.cs-more \{ position: static; \}/.test(phone) && /\.cs-action-tools \.cs-more-menu \{ left: 0; right: 0;/.test(phone));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
