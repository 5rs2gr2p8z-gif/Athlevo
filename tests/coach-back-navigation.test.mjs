/*
 * Browser Back in the coach-led app.
 *   1. Signed-in people are never sent to sign-in / sign-up / landing by Back.
 *   2. Opening an athlete from My Athletes adds one history step; Back (and the
 *      "My Athletes" button) closes the athlete page and shows the roster.
 * Static checks, same style as tests/theme-default-and-logo.test.mjs.
 * Run: node tests/coach-back-navigation.test.mjs
 */
import { readFileSync } from "node:fs";
let p = 0, f = 0;
const t = (n, c) => { c ? (p++, console.log("PASS — " + n)) : (f++, console.log("FAIL — " + n)); };
const html = readFileSync("./index.html", "utf8");
const cm = readFileSync("./js/coachMode.js", "utf8");

t("renderNavState returns early for a signed-in person in the coach-led app",
  /function renderNavState\(state\) \{\s*var nav = [^\n]*\n[\s\S]{0,700}?if \(window\.ATHLEVO_COACH_LED === true && athlevoSessionUserId\) return;/.test(html));
t("the early return comes before any screen-welcome / landing rendering",
  html.indexOf("window.ATHLEVO_COACH_LED === true && athlevoSessionUserId) return;") <
  html.indexOf("showScreen('screen-welcome');", html.indexOf("function renderNavState")));
t("opening an athlete from the roster pushes a coach-athlete history entry",
  /pushState\(\{ athlevoNav: "coach-athlete" \}, ""\)/.test(cm));
t("popstate closes an open athlete page when the entry is no longer coach-athlete",
  /addEventListener\("popstate"[\s\S]{0,300}_athleteDetailId[\s\S]{0,120}closeAthletePage\(\)/.test(cm));
t("both My Athletes buttons go through requestCloseAthletePage (history first)",
  (cm.match(/addEventListener\("click", requestCloseAthletePage\)/g) || []).length === 2 &&
  !/cm-athlete-back"\)\.addEventListener\("click", closeAthletePage\)/.test(cm));
console.log(`\n${p} passed, ${f} failed`);
process.exit(f ? 1 : 0);
