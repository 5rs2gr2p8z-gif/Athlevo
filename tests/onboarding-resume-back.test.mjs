/* Sign-up questions: answers come back after leaving, and the phone's own Back button goes one question back. */
import { readFileSync } from "node:fs"; import vm from "node:vm";
let passed = 0, failed = 0;
const test = (name, ok, got) => { if (ok) { passed++; console.log("PASS — " + name); } else { failed++; console.log("FAIL — " + name, got === undefined ? "" : JSON.stringify(got)); } };
function load(native) {
  const on = {}, pushed = [], went = [];
  const el = { classList: { contains: () => true, toggle() {}, add() {}, remove() {} }, style: {}, addEventListener() {}, dataset: {}, querySelector: () => null, querySelectorAll: () => [] };
  const window = { addEventListener: (k, f) => { on[k] = f; }, AthlevoRuntime: { isNative: () => Boolean(native) }, matchMedia: () => ({ matches: true }) };
  const c = vm.createContext({ window, console, setTimeout, clearTimeout, localStorage: { getItem: () => null, setItem() {} },
    history: { pushState: s => pushed.push(s), go: n => went.push(n) },
    document: { readyState: "complete", getElementById: () => el, addEventListener() {}, querySelectorAll: () => [] } });
  vm.runInContext(readFileSync("./js/onboarding.js", "utf8"), c);
  vm.runInContext("obSetProgress = function () {}; obRenderStep = function () { obApplyChrome(obStepIndex); }; obCollectInputs = function () {};", c);
  return { run: x => vm.runInContext(x, c), on, pushed, went };
}
const a = load();
const answers = { distance: "5K", experience: 0, status: "Training for a race", birthday: "1995-05-05", sex: "Female", jogNonstop: "5.5 km. Slowly", longestRun: "10 km", longRun: "Wednesday", inclines: "Yes", safeRoads: "No", hearAbout: "Facebook/Instagram", notes: "Night shift. Two kids." };
a.run("obData = " + JSON.stringify(answers)); const first = a.run("obBuildUpdates().coach_notes");
const back = a.run(`obData = obPrefillFromProfile(${JSON.stringify({ coach_notes: first, goal: "5K", experience_years: 0, sex: "Female" })}); obData`);
for (const k of ["status", "birthday", "jogNonstop", "longestRun", "longRun", "inclines", "safeRoads", "hearAbout", "notes"]) test("returning keeps " + k, back[k] === answers[k], back[k]);
test("saving again changes nothing", a.run("obBuildUpdates().coach_notes") === first, a.run("obBuildUpdates().coach_notes"));
const old = a.run('obReadNotes("Level: Beginner. Preferred long run day: Wednesday. Birthday: 1995-05-05. Level: Training for a race. Longest run so far: 8 km. Level: Returning.")');
test("notes repeated by the earlier version are read once, newest first", old.status === "Beginner" && old.longRun === "Wednesday" && old.birthday === "1995-05-05" && old.longestRun === "8 km" && old.notes === undefined, old);
test("the older label still works", a.run('obReadNotes("Training status: Returning. Likes trails.")').status === "Returning");
test("a plain note stays a note", a.run('obReadNotes("Trains with a club.")').notes === "Trains with a club.");
a.run("obStepIndex = 0; obApplyChrome(0)"); test("the first question holds nothing", a.pushed.length === 0);
a.run("obStepIndex = 1; obApplyChrome(1); obStepIndex = 2; obApplyChrome(2); obApplyChrome(2)"); test("each question holds one step", a.pushed.length === 2);
a.on.popstate(); test("Back goes one question back", a.run("obStepIndex") === 1); a.on.popstate(); test("and again", a.run("obStepIndex") === 0);
test("no step is added while going back", a.pushed.length === 2);
a.on.popstate(); test("then Back is no longer held", a.run("obStepIndex") === 0);
a.run("obStepIndex = 1; obApplyChrome(1); obReleaseSystemBack()"); test("the steps are removed when the questions are done", a.went[0] === -1);
a.run("obStepIndex = 1"); a.on.popstate(); test("removing them does not move a question", a.run("obStepIndex") === 1);
const n = load(true); n.run("obStepIndex = 2; obApplyChrome(2)"); test("the Android app adds no history", n.pushed.length === 0);
const ev = () => { const e = { defaultPrevented: false, preventDefault() { e.defaultPrevented = true; } }; n.on["athlevo:native-back"](e); return e.defaultPrevented; };
test("the Android Back button goes one question back and keeps the app open", ev() && n.run("obStepIndex") === 1);
n.run("obStepIndex = 0"); test("on the first question Android Back leaves, as before", !ev());
console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
