/*
 * Athlevo — the app is for athletes only (Dec 2026).
 *
 * Every account, staff included, uses the app as an athlete. Coach tools live
 * outside the app (a separate web studio). The coach workspace code, server
 * endpoints and all coaching data are kept; one switch in js/appMode.js hides
 * the workspace, and every coach surface goes through canAccessCoachWorkspace().
 *
 * Run: node tests/athlete-only-app.test.mjs
 */
import { readFileSync } from "node:fs";

let p = 0, f = 0;
const t = (n, c) => { c ? (p++, console.log("PASS — " + n)) : (f++, console.log("FAIL — " + n)); };
const read = (x) => readFileSync(x, "utf8");
const appMode = read("./js/appMode.js");
const coach = read("./js/coachMode.js");
const onboarding = read("./js/onboarding.js");
const index = read("./index.html");

const slice = (src, a, b) => src.slice(src.indexOf(a), src.indexOf(b, src.indexOf(a) + a.length));

console.log("\n──── The switch ────");
t("appMode.js turns athlete-only ON", /root\.ATHLEVO_ATHLETE_ONLY = true;/.test(appMode));
t("appMode.js loads before coachMode.js",
  index.indexOf("js/appMode.js") > 0 && index.indexOf("js/appMode.js") < index.indexOf('src="js/coachMode.js'));

console.log("\n──── One gate closes every coach surface ────");
const gate = slice(coach, "function canAccessCoachWorkspace()", "function clearWorkspaceOnLogout()");
t("canAccessCoachWorkspace() returns false first when athlete-only", /if \(athleteOnlyApp\(\)\) return false;/.test(gate));
t("the explicit workspace activation checks that gate",
  /function activateCoachWorkspace\(\)[\s\S]{0,400}if \(!canAccessCoachWorkspace\(\)\)/.test(coach));
t("the 'You' screen switcher checks that gate",
  /function injectAthleteYouSwitcher\(\)[\s\S]{0,220}if \(!canAccessCoachWorkspace\(\)\)/.test(coach));
t("the public API reports no coach workspace through that gate",
  /isCoachWorkspace: function \(\) \{ return canAccessCoachWorkspace\(\)/.test(coach));

console.log("\n──── Start-up ────");
const init = slice(coach, "async function init(routeContext)", "/* ═══════════════════════ PUBLIC API");
t("start-up skips the server role lookup when athlete-only",
  init.indexOf("if (athleteOnlyApp())") >= 0 && init.indexOf("if (athleteOnlyApp())") < init.indexOf("await resolveMode("));
t("start-up forces the athlete workspace", /if \(athleteOnlyApp\(\)\) \{[\s\S]{0,200}enforceAthleteWorkspaceFallback\(\)/.test(init));

console.log("\n──── Onboarding ────");
t("no athlete/coach question", !/Are you an athlete or a coach\?/.test(onboarding) && !/id="obRoleCoach"/.test(onboarding));
t("coach sign-up stays switched off", /const COACH_PUBLIC_ACCESS_ENABLED = false;/.test(onboarding));

console.log("\n──── Kept for the future studio (nothing deleted) ────");
t("coach workspace code is still present", /function activateCoachWorkspace\(\)/.test(coach));
t("server coach endpoints are still present", /coaching_dashboard/.test(read("./api/providers/index.js")));

console.log(`\n${p} passed, ${f} failed`);
process.exit(f ? 1 : 0);
