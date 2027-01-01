/*
 * The app tour. A made-up page; nothing is contacted. Run: node tests/app-tour.test.mjs
 */
import { readFileSync } from "node:fs";
let passed = 0, failed = 0;
const t = (name, ok, extra) => { if (ok) passed += 1; else { failed += 1; console.error("FAIL " + name, extra ?? ""); } };
const src = readFileSync("js/appTour.js", "utf8"), train = readFileSync("js/train.js", "utf8"), index = readFileSync("index.html", "utf8");
await import("data:text/javascript," + encodeURIComponent(src));
const T = globalThis.AthlevoAppTour, coached = T.steps({ coached: true, first: "Coach Test" }), solo = T.steps({});

t("nine steps with a coach, eight without", coached.length === 9 && solo.length === 8);
t("without a coach no step speaks of one", !solo.some(s => /coach/i.test(s.title + s.text)), solo.filter(s => /coach/i.test(s.title + s.text)));
t("the coach is named", coached.some(s => s.title === "Talk to Coach Test"));
t("the Coach tab is shown, never opened: opening it marks messages as read", coached.every(s => s.screen !== "screen-coachai" && !(s.press && /coachai/.test(String(s.at)))));
t("one step uses a real button, one the practice report", coached.filter(s => s.press).length === 1 && coached.filter(s => s.practice).length === 1);
t("the tour itself sends and stores nothing but its own two notes", !/fetch\(|supabase|\/api\/|XMLHttpRequest|sendBeacon/i.test(src) && (src.match(/setItem\(/g) || []).length === 1 && src.includes('"athlevo.tour."'));
const submit = train.slice(train.indexOf("async function submitFeedback()"), train.indexOf("/* Rest day marked complete"));
const guard = submit.indexOf("session.practice === true"), out = submit.indexOf("return;", guard);
t("a practice report stops before anything is read or sent", guard > 0 && guard < submit.indexOf("training_session_id: session.id") && out < submit.indexOf("readValue(") && out < submit.indexOf("fetch("));
t("no screenshots can be picked in practice", train.includes("screenshotsAllowed() && session.practice !== true"));
t("only the tour can open a practice report", (src.match(/practice: true/g) || []).length === 2 && !/practice:\s*true/.test(train));
t("it can be taken again from the settings", index.includes("AthlevoAppTour.start({ fromStart: true })") && index.indexOf('src="js/appTour.js') > 0 && index.indexOf('src="js/appTour.js') < index.indexOf('src="js/athleteAssessment.js'));
t("the Android Back button goes one step back instead of closing the app", /function phoneBack[\s\S]{0,200}ev\.preventDefault\(\);\s*if \(state\.i\) show\(state\.i - 1\); else close\(false\);/.test(readFileSync("./js/appTour.js", "utf8")));
t("the morning check-in waits while the tour runs", index.includes("!(window.AthlevoAppTour && window.AthlevoAppTour.isOpen())"));
console.log(`app-tour: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
