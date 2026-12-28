/** Pasting a whole strength session: js/strengthText.js, and the paste mode of the strength editor. */
import assert from "node:assert/strict";
import fs from "node:fs";
import { ST } from "../lib/server/strengthWorkout.js";
import "../js/strengthText.js";
const T = globalThis.AthlevoStrengthText;

let passed = 0;
function check(name, fn) { fn(); passed += 1; console.log("PASS " + name); }
const rows = text => T.parse(text).strength.exercises.map(e => [e.name, e.sets, String(e.reps)]);

check("a plain list becomes exercises with load, rest and tempo", () => {
  const r = T.parse("Back squat 4x6 @ 60kg, rest 2 min\nRomanian deadlift 3x8 @ RPE 7\nSplit squat 3x10 each leg");
  const [squat, rdl, split] = r.strength.exercises;
  assert.deepEqual([squat.name, squat.sets, String(squat.reps), squat.load, squat.rest_seconds], ["Back squat", 4, "6", { type: "kg", value: 60 }, 120]);
  assert.deepEqual(rdl.load, { type: "rpe", value: 7 });
  assert.match(String(split.reps), /10/);
  assert.equal(ST.validate(r.strength).ok, true);
});
check("sets and reps are read in the ways coaches write them", () => {
  for (const line of ["Squat 5x5", "5x5 Squat", "Squat 5 x 5", "Squat: 5 sets of 5", "Squat 5×5"]) assert.deepEqual(rows(line), [["Squat", 5, "5"]], line);
  assert.deepEqual(rows("Plank 3x30s"), [["Plank", 3, "30s"]]);
});
check("a table copied from a spreadsheet works", () => {
  const r = T.parse("Exercise\tSets\tReps\tLoad\tRest\nBack squat\t4\t6\t60kg\t120\nBench\t3\t8-10\t40\t90s");
  assert.deepEqual(r.strength.exercises.map(e => [e.name, e.sets, String(e.reps), e.rest_seconds]), [["Back squat", 4, "6", 120], ["Bench", 3, "8-10", 90]]);
});
check("headings and supersets are kept", () => {
  const r = T.parse("Warm-up\nGlute bridge 2x12\n\nSuperset:\nDumbbell row 3x10\nPush-up 3x12");
  assert.equal(r.strength.exercises[0].section, "Warm-up");
  assert.deepEqual(r.strength.exercises.slice(1).map(e => e.group), ["A1", "A2"]);
  const saved = ST.validate(r.strength);
  assert.equal(saved.value.exercises[0].section, "Warm-up", "the heading survives validation");
});
check("nothing is dropped silently, and two sessions in one paste are reported", () => {
  assert.equal(T.parse("Day 1\nSquat 3x5\nDay 2\nBench 3x5").sessions, 2);
  const r = T.parse("Squat 3x5\nTake your time and breathe");
  assert.match(JSON.stringify([r.asNotes, r.strength]), /Take your time and breathe/);
  assert.equal(ST.validate(T.parse("hello there").strength).ok, false);
});
check("a programme turned to text and read again is the same programme", () => {
  const first = ST.validate(T.parse("Lower body\n\nWarm-up\nGlute bridge 2x12\n\nMain\nBack squat 4x6 @ 60kg, rest 2 min, tempo 3-1-1\nRDL 3x8 @ RPE 7\n\nSuperset:\nRow 3x10 @ 20kg\nPush-up 3x12").strength).value;
  const again = ST.validate(T.parse(T.format(first)).strength).value;
  const same = v => v.exercises.map(e => [e.name, e.sets, e.reps, e.load, e.rest_seconds, e.tempo, e.group, e.section, e.notes]);
  assert.deepEqual(same(again), same(first));
});
check("the athlete sees sets, reps, load and headings, escaped", () => {
  const html = ST.renderHtml(ST.validate({ exercises: [
    { name: "<b>Squat</b>", sets: 3, reps: "8 each", load: { type: "kg", value: 20 }, section: "Main" },
    { name: "Row", sets: 3, reps: "10", group: "A1" }, { name: "Plank", sets: 3, reps: "30s", group: "A2" }] }).value);
  assert.match(html, /3 × 8 each side/); assert.match(html, /20 kg/); assert.match(html, /st-section">Main/);
  assert.match(html, /back to back/); assert.doesNotMatch(html, /<b>Squat/);
  assert.match(ST.previewHtml({ exercises: Array.from({ length: 7 }, (_, i) => ({ name: "E" + i, sets: 3, reps: "5" })) }, 4), /\+ 3 more/);
});
check("both pages load the parser before the editor", () => {
  for (const page of ["index.html", "coach-studio.html"]) {
    const html = fs.readFileSync(page, "utf8");
    assert.ok(html.indexOf("js/strengthText.js") > 0 && html.indexOf("js/strengthText.js") < html.indexOf("js/coachStrengthBuilder.js"), page);
  }
});
console.log(`\n${passed} passed`);
