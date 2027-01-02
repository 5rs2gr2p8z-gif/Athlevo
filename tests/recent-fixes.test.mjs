// Fixes of 30 December to 2 January that had no test of their own.
import { readFileSync } from "node:fs";
import { reviewTrainingWeek } from "../lib/server/trainingReview.js";
let pass = 0, fail = 0;
const check = (name, ok, note) => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} — ${name}${ok || note == null ? "" : ": " + note}`); };
const read = f => readFileSync(new URL("../" + f, import.meta.url), "utf8");

/* Analytics: the real filter from the page, run on made-up events. */
const page = read("index.html"), from = page.indexOf("before_send: function (ev)"), end = page.indexOf("return ev;", from);
const source = page.slice(from + "before_send: ".length, page.indexOf("}", end) + 1);
const filter = new Function(`return (${source});`)();
const sent = filter({ properties: { $current_url: "https://athlevo.org/?code=SECRET&utm_source=fb#access_token=TOKEN", $referrer: "https://athlevo.org/auth?token_hash=SECRET", plan: "monthly",
  $set_once: { $initial_current_url: "https://athlevo.org/join?code=SECRET&fbclid=abc" } }, $set: { page: "https://athlevo.org/?refresh_token=SECRET" } });
check("no sign-in code or token leaves in an address", !/SECRET|TOKEN/.test(JSON.stringify(sent)), JSON.stringify(sent));
check("campaign names and other facts stay", sent.properties.$current_url === "https://athlevo.org/?utm_source=fb" && /fbclid=abc/.test(sent.properties.$set_once.$initial_current_url) && sent.properties.plan === "monthly");
const health = filter({ properties: { injury_reported: true, question_id: "injury_history", answer_id: "knee", answer_type: "text", primary_limiter: "pain" } });
check("no answer about an injury leaves", !("injury_reported" in health.properties) && !("answer_id" in health.properties) && !("primary_limiter" in health.properties));
check("an address it cannot read is never sent as it is", filter({ properties: { u: "https://[broken?code=SECRET" } }) === null);
check("the screen is not recorded", /disable_session_recording:\s*true/.test(page));

/* The app is free: a limit is never an offer to buy. */
const brief = read("js/dailyBrief.js");
check("the Daily Brief limit sells nothing", /renderDailyBriefLimitReached/.test(brief) && !/Athlevo Performance|renderDailyBriefUpgrade/.test(brief));

/* Reports of workouts that were not planned have only their own id. */
const engagement = read("lib/server/engagement/engine.js"), endpoint = read("lib/server/engagement/endpoint.js");
check("an extra workout counts as its own report", /training_session_id \|\| r\.id/.test(engagement) && /training_session_id \|\| x\.id/.test(endpoint) && /select=id,training_session_id&/.test(endpoint) && /select=id,user_id,training_session_id/.test(endpoint));

/* The weekly review lists its changes in date order, whatever order the rules found them in. */
const s = (id, session_date, title, session_type, duration_minutes) => ({ id, session_date, title, session_type, duration_minutes, sport: "run" });
const review = reviewTrainingWeek({ today: "2027-01-04", level: "steady", activities: [], readiness: [{ readiness_date: "2027-01-03", pain_present: true, pain_location: "knee", pain_severity: 4 }], executions: [],
  sessions: [s("a", "2027-01-06", "Long run", "Long run", 80), s("b", "2027-01-08", "Threshold", "Threshold", 50)] });
check("changes come in date order", review.changes.length === 2 && review.changes[0].date < review.changes[1].date, JSON.stringify(review.changes.map(c => c.date)));

console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
