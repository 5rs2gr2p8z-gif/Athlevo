/**
 * Train calendar loading: a coach's draft never reaches the athlete, and a day tapped while its
 * week is still loading shows its workout when the week arrives.
 *
 * Run: node tests/train-calendar-loading.test.mjs
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

let passed = 0, failed = 0;
const test = (name, ok) => { ok ? passed++ : failed++; console.log(`${ok ? "PASS" : "FAIL"} — ${name}`); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const read = file => readFileSync(new URL(`../js/${file}`, import.meta.url), "utf8");
const key = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const now = new Date();
const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
const dayOf = n => key(new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + n));
const run = (id, date, title, extra) => ({ id, session_date: date, session_type: "easy", title, sport: "run", duration_minutes: 40, slot: 0, coach_draft: false, ...extra });
const rows = [
  run(1, dayOf(2), "Published this week"),
  run(2, dayOf(3), "Draft this week", { coach_draft: true }),
  run(3, dayOf(8), "Published next week"),
  run(4, dayOf(9), "Draft next week", { coach_draft: true })
];

const dom = new JSDOM(`<div id="screen-train" class="active"><div id="trainCalendar"></div><div id="trainDayPanel"></div></div>`, { runScripts: "outside-only", pretendToBeVisual: true });
const { window } = dom;
const { document } = window;
let delay = 0, broken = false;
window.matchMedia = () => ({ matches: false });
window.PointerEvent = window.MouseEvent;
window.AthlevoCalendar = { resolveTimezone: () => "UTC", localCivil: d => { const x = new Date(d); return { y: x.getFullYear(), m: x.getMonth() + 1, d: x.getDate() }; } };
window.supabaseClient = {
  auth: { getUser: async () => ({ data: { user: { id: "u" } } }) },
  from(table) {
    let from = "", to = "9";
    const q = {
      select: () => q, eq: () => q, is: () => q, in: () => q, order: () => q, limit: () => q,
      gte: (col, v) => { if (col === "session_date") from = v; return q; },
      lte: (col, v) => { if (col === "session_date") to = v; return q; },
      then: (ok, bad) => wait(delay).then(() => broken ? { data: null, error: { message: "offline" } }
        : { data: table === "training_sessions" ? rows.filter(r => r.session_date >= from && r.session_date <= to) : [] }).then(ok, bad)
    };
    return q;
  }
};
window.eval(read("activityStreams.js"));
window.eval(read("trainCalendar.js"));
const TC = window.AthlevoTrainCalendar;
const panel = () => document.getElementById("trainDayPanel").textContent;
/** A finger on a day: the touch first, then the click it turns into. */
const tap = date => {
  const el = document.querySelector(`.tc-day[data-date="${date}"]`);
  const down = new window.MouseEvent("pointerdown", { bubbles: true, clientX: 200, clientY: 50 });
  Object.defineProperty(down, "isPrimary", { value: true });
  el.dispatchEvent(down);
  el.dispatchEvent(new window.MouseEvent("pointerup", { bubbles: true, clientX: 200, clientY: 50 }));
  el.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
};

await TC.open({ hasPlan: true });
TC.select(dayOf(2));
test("a published workout shows on its day", /Published this week/.test(panel()));
TC.select(dayOf(3));
test("a draft does not show on its day", /No training scheduled/.test(panel()) && !/Draft/.test(panel()));

delay = 600;
let moving = TC.nextWeek();
await wait(80);
tap(dayOf(8));
test("a day tapped while its week loads says it is loading", /Loading your training/.test(panel()) && !/No training/.test(panel()));
await moving;
test("the workout appears once the week arrives (tapped during the slide)", TC.getSelectedDate() === dayOf(8) && /Published next week/.test(panel()));
test("one week is on screen afterwards", document.querySelectorAll(".tc-week").length === 1);
TC.select(dayOf(9));
test("a draft in the next week stays hidden", /No training scheduled/.test(panel()));

await TC.prevWeek();
moving = TC.nextWeek();
await wait(520);
tap(dayOf(8));
await moving;
test("the workout appears once the week arrives (tapped after the slide)", /Published next week/.test(panel()));

delay = 0; broken = true;
await TC.nextWeek();
test("a week that could not be read says so", /Could not load this week/.test(panel()));
broken = false;
await TC.goToday();
TC.select(dayOf(2));
test("the calendar recovers on the next load", /Published this week/.test(panel()));

for (const file of ["trainCalendar.js", "homeWorkouts.js", "homeActivity.js"]) {
  const src = read(file);
  test(`${file}: every read of the athlete's workouts leaves drafts out`,
    (src.match(/(?:from|base)\("training_sessions"\)/g) || []).length === (src.match(/coach_draft !== true/g) || []).length);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
