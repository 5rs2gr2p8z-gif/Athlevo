/* Reports: "Open workout and screenshots" leads to the workout itself, not only to its week. */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const read = f => readFileSync("./" + f, "utf8"), src = read("js/coachStudioTraining.js");
const at = src.indexOf("function wantedWorkout("), wanted = new Function(src.slice(at, src.indexOf("\n  }\n", at) + 4) + "; return wantedWorkout;")();
const A = "5a000000-0000-4000-8000-000000000002", S = "11111111-2222-4333-8444-555555555555";
assert.deepEqual(wanted(`#/athlete/${A}/training/2027-01-01/${S}`, A), { date: "2027-01-01", id: S });
for (const h of [`#/athlete/${A}/training/2027-01-01`, `#/athlete/${A}/training`, `#/athlete/${A}/training/today/${S}`, `#/athlete/other/training/2027-01-01/${S}`, "", null]) assert.equal(wanted(h, A), null, String(h));
assert.match(src, /want = null;\n\s+if \(s\) openEditor/, "it opens once");
assert.match(src, /if \(!report && !fresh\) return;/, "an older copy of the week never hides the report");
for (const f of ["js/coachStudio.js", "js/coachStudioMobile.js"]) assert.match(read(f), /\/training\/?"[^\n]*r\.training_session_id \? "\/" \+ r\.training_session_id : ""/, f);
console.log("open-reported-workout: 10 passed");
