/* A new athlete who answers the last REQUIRED onboarding question must be saved as onboarding
   complete: the screens after it are optional, so the app jumps to the payoff and nothing else
   would set the flag (the athlete would be shown onboarding again on the next launch). */
import { readFileSync } from "node:fs";
const src = readFileSync("./js/onboarding.js", "utf8");
let passed = 0, failed = 0;
const test = (name, ok) => { if (ok) { passed++; console.log("PASS — " + name); } else { failed++; console.log("FAIL — " + name); } };
const fn = src.slice(src.indexOf("async function obContinue"), src.indexOf("function obBack"));
test("the save before the payoff marks onboarding complete when only optional screens remain",
  /const finishing = lastStep \|\| obNextIncompleteStep\(obStepIndex \+ 1\) >= OB_SCREENS\.length;/.test(fn) && /await obSaveProgress\(finishing\);/.test(fn));
test("the optional screens really are all optional (so the jump to the payoff can happen)", (() => {
  const keys = ["primaryGoal", "goalWhy", "fallOff", "consistency", "injuries", "diet", "notes", "hearAbout"];
  return keys.every(k => { const line = src.split("\n").find(l => l.trimStart().startsWith(k + ":")); return line && /optional: true/.test(line) && !/required: true/.test(line); });
})());
console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
