/*
 * Athlevo is light-only: no dark mode, no theme switcher, no theme storage.
 * Run: node tests/light-only.test.mjs
 */
import { readFileSync } from "node:fs";
let p = 0, f = 0;
const t = (n, c) => { c ? (p++, console.log("PASS — " + n)) : (f++, console.log("FAIL — " + n)); };
const html = readFileSync("./index.html", "utf8");
const coach = readFileSync("./js/coachMode.js", "utf8");
const runtime = readFileSync("./js/runtimeEnvironment.js", "utf8");

t("the page declares a light-only color scheme", /<meta name="color-scheme" content="light">/.test(html));
t("theme-color meta stays white", /<meta name="theme-color" content="#ffffff">/.test(html));
t("the head script stamps data-theme=light before first paint",
  /setAttribute\('data-theme','light'\)/.test(html));
t("a theme choice saved by an older version is cleared", /removeItem\('athlevo_theme'\)/.test(html));
t("no theme setter/getter or live theme listener remains",
  !/setAthlevoTheme|getAthlevoTheme|syncThemeControl|isDark\(/.test(html + coach));
t("no dark styles keyed on data-theme or the OS dark preference",
  !/data-theme="(dark|system)"/.test(html) && !/prefers-color-scheme/.test(html + runtime));
t("no Appearance control in the athlete You screen or the coach You screen",
  !/id="themeSeg"|coachThemeSeg|data-theme-choice/.test(html + coach));
t("the native status bar is always styled for a light app, except over the welcome photos, with no theme observer",
  /classList\.contains\("active"\) \? "DARK" : "LIGHT"/.test(runtime) && !/watchAppearance|attributeFilter/.test(runtime));
console.log(`\n${p} passed, ${f} failed`);
process.exit(f ? 1 : 0);
