import { readFileSync } from "node:fs";
let pass = 0, fail = 0;
const test = (n, ok) => { if (ok) { pass++; console.log("PASS —", n); } else { fail++; console.log("FAIL —", n); } };
const js = readFileSync("./js/onboarding.js", "utf8");
const html = readFileSync("./index.html", "utf8");

test("the ending no longer says 'Build my training plan' or 'Your profile is ready'",
  !/Build my training plan/.test(js) && !/Your profile is ready/.test(js));
test("the final button is 'Let's get to work' and keeps the existing hand-off (obPayoffContinue)",
  /id="obBuildPlan">Let\\u2019s get to work</.test(js) && /addEventListener\("click", obPayoffContinue\)/.test(js)
  && /async function obPayoffContinue\(\)[\s\S]{0,900}await obFinish\(\)/.test(js));
test("the welcome is Dean's text without a named coach (Dean, 2027-01-02: athletes of another coach read it as theirs)", [
  "Welcome to Athlevo.",
  "You\\u2019ve taken the first step toward becoming a better athlete.",
  "Here, we\\u2019re not just chasing faster times. We\\u2019re building discipline, consistency, confidence and a healthier relationship with training.",
  "Whatever your starting point is, what matters is what we do moving forward.",
  "We\\u2019re looking forward to being part of your journey.",
  "Let\\u2019s get to work."
].every(l => js.includes(l)) && /ob2-wl-sign">The Athlevo team</.test(js) && !/Coach Dean|Coach Ian/.test(js));
test("an athlete card with the athlete's own answers and a share button exists",
  /id="obAthCard"/.test(js) && /id="obShareCard"/.test(js) && /obCardStats\(model\)/.test(js) && /Officially started/.test(js));
test("sharing uses the phone share sheet when it can and downloads a PNG otherwise (no uploads)",
  /navigator\.canShare[\s\S]{0,200}navigator\.share/.test(js) && /athlevo-athlete-card\.png/.test(js) && !/fetch\(|XMLHttpRequest|supabaseClient[\s\S]{0,40}storage/.test(
    js.slice(js.indexOf("async function obShareCard"), js.indexOf("// Editorial summary row"))));
test("milestones come from the athlete's answers (days, race date, goal), not fixed claims",
  /model\.days/.test(js) && /model\.raceDate/.test(js) && /Halfway to race day/.test(js) && /Race day/.test(js) && /hasRaceGoal/.test(js));
test("no new analytics event names are introduced (the database only accepts known names)",
  !/track\(["']onboarding_(card|share|finale)/.test(js));
test("reduced motion shows everything immediately", /prefers-reduced-motion:reduce\)\{\s*\.ob2-reveal,\.ob2-ms\{opacity:1/.test(html) && /obReducedMotion\(\)/.test(js));
test("the onboarding completion safeguard code path is untouched (obFinish still writes the race then completes)",
  /async function obFinish\(\) \{\s*await obWriteOnboardingRace\(\);/.test(js));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
