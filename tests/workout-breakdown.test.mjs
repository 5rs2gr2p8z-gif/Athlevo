/*
 * Workout breakdown: Stability Blocks / Pressure Waves read clearly, from the
 * coach's own data only. Run: node tests/workout-breakdown.test.mjs
 */
import { readFileSync } from "node:fs";
import vm from "node:vm";

let passed = 0, failed = 0;
const t = (name, ok) => { if (ok) { passed++; console.log("PASS — " + name); } else { failed++; console.log("FAIL — " + name); } };
const section = n => console.log("\n── " + n);

const ctx = { window: {} };
vm.runInNewContext(readFileSync(new URL("../js/workoutBreakdown.js", import.meta.url), "utf8"), ctx);
const B = ctx.window.AthlevoWorkoutBreakdown;
const byKey = (rows, k) => rows.filter(r => r.key === k).map(r => r.value);
const allText = rows => rows.map(r => r.value).join(" | ");

section("Stability Blocks (AI plan wording)");
{
  const s = { title: "Stability Blocks", session_type: "Tempo", duration_minutes: 70,
    warmup: ["15 min easy Ground"], main_set: ["5 × 8 minutes at Control with 2 minutes of Ground between efforts"],
    cooldown: ["10 min easy"], pace_guidance: "5:05–5:20/km" };
  const d = B.describe(s);
  t("plain-language name", d.plainName === "Control-effort intervals");
  t("subtitle names reps and recovery", B.subtitle(s) === "Control-effort intervals · 5 × 8 minutes, 2 minutes recovery");
  t("order: warm-up, reps, pace, recovery, cool-down, total", d.rows.map(r => r.key).join(",") === "warmup,reps,pace,recovery,cooldown,total");
  t("warm-up is the coach's line", byKey(d.rows, "warmup")[0] === "15 min easy Ground");
  t("reps keep the effort", byKey(d.rows, "reps")[0] === "5 × 8 minutes at Control");
  t("target pace is the prescribed pace", byKey(d.rows, "pace")[0] === "5:05–5:20/km");
  t("recovery is the coach's words", byKey(d.rows, "recovery")[0] === "2 minutes of Ground between efforts");
  t("total from duration", byKey(d.rows, "total")[0] === "70 min");
}

section("Pressure Waves (Coach Studio builder wording)");
{
  const s = { title: "Pressure Waves", session_type: "Threshold", duration_minutes: 60, distance_km: 11.2,
    warmup: ["Warm up 15 min easy at 6:10 per km"], main_set: ["5 × 5 min threshold at 4:30 per km / 1.5 min recovery"],
    cooldown: ["Cool down 10 min easy at 6:10 per km"], pace_guidance: "Threshold 4:30 per km" };
  const d = B.describe(s);
  t("plain-language name", d.plainName === "Threshold intervals");
  t("warm-up prefix removed, pace kept", byKey(d.rows, "warmup")[0] === "15 min easy at 6:10 per km");
  t("reps without the pace repeated", byKey(d.rows, "reps")[0] === "5 × 5 min threshold");
  t("pace from the rep line", byKey(d.rows, "pace")[0] === "4:30 /km");
  t("recovery says between reps", byKey(d.rows, "recovery")[0] === "1.5 min recovery between reps");
  t("cool-down", byKey(d.rows, "cooldown")[0] === "10 min easy at 6:10 per km");
  t("total with distance", byKey(d.rows, "total")[0] === "60 min · ≈ 11.2 km");
}

section("never invents anything");
{
  const easy = B.describe({ title: "Easy run", session_type: "Easy", duration_minutes: 45, warmup: [], main_set: [], cooldown: [] });
  t("no steps → no rows (no default warm-up or pace)", easy.rows.length === 0);
  const ladder = { title: "Pressure Ladder", main_set: ["6 min at Threshold", "5 min at Threshold", "90 sec jog between"] };
  const d = B.describe(ladder);
  t("unparsed lines kept word for word", allText(d.rows) === "6 min at Threshold | 5 min at Threshold | 90 sec jog between");
  t("no pace row when none prescribed", byKey(d.rows, "pace").length === 0);
  const two = B.describe({ main_set: ["3 × 1 km at 4:10 per km / 2 min jog", "4 × 200 m fast / 200 m walk"] });
  t("several repeat lines stay whole", byKey(two.rows, "reps").join(" | ") === "3 × 1 km at 4:10 per km / 2 min jog | 4 × 200 m fast / 200 m walk");
  const unknown = B.describe({ title: "Saturday session", main_set: ["40 min steady"] });
  t("no plain name for coach's own titles", unknown.plainName === "");
  const html = B.rowsHtml({ main_set: ["<b>x</b>"] }, "wb");
  t("rows are escaped", html.includes("&lt;b&gt;") && !html.includes("<b>x"));
}

section("every prescribed word is still shown");
{
  const s = { warmup: ["Warm up 2 km easy"], main_set: ["6 × 3 min hard at 4:00 to 4:10 per km / 2 min jog"], cooldown: ["Cool down 1 km easy"] };
  const text = allText(B.describe(s).rows);
  ["2 km easy", "6 × 3 min hard", "4:00–4:10 /km", "2 min jog", "1 km easy"].forEach(w => t("shows " + w, text.includes(w)));
}

section("wired into the athlete screens");
{
  const cal = readFileSync(new URL("../js/trainCalendar.js", import.meta.url), "utf8");
  const home = readFileSync(new URL("../js/homeWorkouts.js", import.meta.url), "utf8");
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  t("calendar card shows rows without opening", /strip \+ breakdown \+/.test(cal));
  t("workout detail uses the breakdown", /The workout<\/div>' \+ rowsD/.test(cal));
  t("Home card shows rows", /statusChip\(it\.execution\) \+ '<\/div>' \+ rows \+/.test(home));
  t("script loaded before calendar and Home", html.indexOf("js/workoutBreakdown.js") > 0 && html.indexOf("js/workoutBreakdown.js") < html.indexOf("js/trainCalendar.js"));
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
