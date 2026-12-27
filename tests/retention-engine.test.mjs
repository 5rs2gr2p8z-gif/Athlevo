/* Retention Engine rules, and the promises the screens make. Pure: no database, no network. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as E from "../lib/server/engagement/engine.js";
const read = f => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const day = n => E.addDays("2026-12-16", n), today = day(0); // a Wednesday

/* streak: opening the app, rest days included */
const run = E.computeStreak({ days: [day(-3), day(-2), day(-1)], today });
assert.equal(run.current, 3, "today is not over, so it does not break a streak");
assert.equal(E.computeStreak({ days: [day(-3), day(-1), today], today }).current, 2);
const travel = [{ starts_on: day(-4), ends_on: day(-2) }];
const kept = E.computeStreak({ days: [day(-6), day(-5), day(-1), today], today, ranges: travel });
assert.deepEqual([kept.current, kept.best], [4, 4], "a break neither adds days nor ends the streak");
assert.deepEqual(kept.week.map(w => w.state), ["opened", "opened", "protected", "protected", "protected", "opened", "opened"]);
assert.equal(E.computeStreak({ days: [], today }).current, 0);
assert.equal(E.protectedRanges([{ starts_on: today, ends_on: today, cancelled_at: "x" }], [{ kind: "break", starts_on: today, ends_on: today }, { kind: "build", starts_on: today, ends_on: today }]).length, 1);

/* what keeps a streak: being in touch, never a workout; and the dates marks were reached */
const touch = E.engagedDays({ opened: [day(-3)], checkins: [day(-2), day(-2)], messages: [{ sender_role: "athlete", created_at: day(-1) + "T10:00:00Z" }, { sender_role: "coach", created_at: today + "T01:00:00Z" }], dayOf: t => t.slice(0, 10) });
assert.deepEqual(touch.slice().sort(), [day(-3), day(-2), day(-1)], "a coach's own message is not the athlete being in touch");
const marks = E.computeStreak({ days: [...Array(8)].map((_, i) => day(-20 + i)).concat([day(-1), today]), today });
assert.deepEqual([marks.current, marks.best, marks.milestones[0].on, marks.milestones[1].on], [2, 8, day(-14), null]);
assert.deepEqual(marks.earlier, [{ days: 8, from: day(-20), to: day(-13) }]);

/* older plans without a structure: the title and type still say what the session is */
assert.deepEqual(E.sessionMinutes({ session_type: "Tempo", title: "Threshold 3 x 10 min", duration_minutes: 59 }), { low: 29, high: 30, anaerobic: 0, strength: 0, estimated: true });
assert.equal(E.sessionLevel({ session_type: "Test", title: "3k benchmark" }), "high"); assert.equal(E.sessionLevel({ session_type: "Easy", title: "Shin test, then run-walk 36 min" }), "low");
assert.equal(E.sessionMinutes({ session_type: "Strength", sport: "run", title: "Home Strength (20 min)", duration_minutes: 20 }).low, 0);

/* clients: who counts, and as what */
assert.ok(E.isTestAccount({ id: "1", email: "a@example.com" }) && E.isTestAccount({ id: "1", email: "me+test@gmail.com" }) && E.isTestAccount({ id: "1", role: "coach" }) && E.isTestAccount({ id: "9", email: "a@b.co" }, ["9"]));
assert.ok(!E.isTestAccount({ id: "1", email: "protest@gmail.com", role: "athlete" }) && !E.isTestAccount({ id: "1", email: null }));
const period = x => ({ period_start: day(-5), period_end: day(20), status: "active", ...x });
assert.deepEqual([E.clientKind([period()], today), E.clientKind([period({ is_trial: true })], today), E.clientKind([period({ period_end: day(-1) })], today), E.clientKind([], today)], ["paying", "trial", "free", "free"]);
const answered = E.coachResponse([
  { assigned_at: day(-9) + "T00:00:00Z", acks: [], messages: [{ sender_role: "coach", created_at: day(-9) + "T06:00:00Z" }, { sender_role: "athlete", created_at: day(-3) + "T00:00:00Z" }, { sender_role: "athlete", created_at: day(-3) + "T01:00:00Z" }, { sender_role: "coach", created_at: day(-3) + "T04:00:00Z" }] },
  { assigned_at: day(-2) + "T00:00:00Z", acks: [], messages: [{ sender_role: "athlete", created_at: day(-1) + "T00:00:00Z" }] }], day(-27));
assert.deepEqual(answered, { first_contact_hours: 6, first_contact_athletes: 1, first_contact_waiting: 1, reply_hours: 4, replies: 1, unanswered: 1 });

/* cups: prescribed work only, never past the prescription */
const Z = (type, value, zone) => ({ type, duration: { unit: "min", value }, target: { kind: "zone", zone } });
const S = (id, n, minutes, type, steps) => ({ id, session_date: day(n), title: type, session_type: type, sport: "run", duration_minutes: minutes, source: "coach", coach_draft: false, structure: steps ? { v: 1, sport: "run", steps } : null });
const easy = S("a", -2, 40, "easy", [Z("steady", 40, "easy")]);
const thr = S("b", -1, 45, "threshold", [Z("warmup", 15, "easy"), Z("work", 20, "threshold"), Z("cooldown", 10, "easy")]);
const sessions = [easy, thr], start = E.weekStart(today), done = (id, more) => ({ training_session_id: id, status: "completed", ...more });
assert.deepEqual(E.sessionMinutes(thr), { low: 25, high: 20, anaerobic: 0, strength: 0, estimated: false });
const cup = (b, k) => b.cups.find(c => c.key === k);
const plain = E.weekBalance({ sessions, executions: [done("a")], start });
assert.deepEqual([cup(plain, "low").capacity, cup(plain, "low").filled, cup(plain, "high").filled, cup(plain, "anaerobic").in_plan], [65, 40, 0, false]);
const more = E.weekBalance({ sessions, executions: [done("a", { actual_duration_minutes: 200 })], start });
assert.equal(cup(more, "low").filled, 40, "running longer than prescribed does not fill the cup");
const phase = { low_minutes: 30, high_minutes: 0, anaerobic_minutes: null };
const coached = E.weekBalance({ sessions, executions: [done("a"), done("b")], phase, start });
assert.deepEqual([cup(coached, "low").capacity, cup(coached, "low").filled, cup(coached, "low").source, cup(coached, "high").in_plan], [30, 30, "coach", false], "the coach's phase target sets the cup");
assert.equal(E.doneShare(easy, { status: "modified", actual_duration_minutes: 20 }), 0.5);
assert.equal(E.doneShare(easy, { status: "skipped" }), 0);

/* a planned run the watch recorded counts before it is reported, and only once */
{
  const dk = v => String(v).slice(0, 10), rec = (id, n, min, more) => ({ id, start_date: day(n) + "T01:00:00Z", moving_time_seconds: min * 60, activity_type: "Run", sport_type: "run", ...more });
  const go = (executions, activities, list = sessions) => E.weekBalance({ sessions: list, executions: E.withRecordedRuns({ sessions: list, executions, activities, dayOf: dk }), start });
  const lowOf = b => cup(b, "low").filled;
  assert.deepEqual([lowOf(go([], [rec("x", -2, 40)])), go([], [rec("x", -2, 40)]).recorded], [40, 1]);
  assert.equal(lowOf(go([], [rec("x", -2, 20)])), 20, "half the session recorded is half the session");
  assert.equal(lowOf(go([], [rec("x", -2, 90)])), 40, "never past the prescription");
  assert.equal(lowOf(go([], [rec("x", -2, 40), rec("y", -2, 41, { start_date: day(-2) + "T01:01:00Z" })])), 40, "one run from two services");
  assert.deepEqual([lowOf(go([done("a")], [rec("x", -2, 40)])), go([done("a")], [rec("x", -2, 40)]).recorded], [40, 0], "a report wins");
  assert.equal(lowOf(go([{ training_session_id: "a", status: "skipped" }], [rec("x", -2, 40)])), 0, "a skipped report is respected");
  const second = S("a2", -2, 40, "easy", [Z("steady", 40, "easy")]);
  assert.equal(lowOf(go([done("a")], [rec("x", -2, 40)], [...sessions, second])), 40, "a reported run cannot also fill the second session of that day");
  assert.equal(lowOf(go([done("a", { imported_activity_id: "x" })], [rec("x", -2, 40)], [...sessions, second])), 40);
  assert.equal(lowOf(go([], [rec("x", -2, 40, { activity_type: "Ride", sport_type: "ride" })])), 0, "a ride does not fill a run");
}

/* measured load is separate, and a run sent by two services counts once */
const act = (at, load) => ({ start_date: at, moving_time_seconds: 3600, distance_meters: 10000, training_load: load, zones: null });
const m = E.measuredLoad([act(day(-1) + "T01:00:00Z", 60), act(day(-1) + "T01:01:00Z", 61), act(today + "T01:00:00Z", null)], start, d => d.slice(0, 10));
assert.deepEqual([m.activities, m.minutes, m.training_load, m.heart_rate], [2, 120, 60, null]);

/* roadmap */
const road = E.roadmap({ today, raceDate: day(30), phases: [{ id: 2, name: "Build", kind: "build", starts_on: day(-9), ends_on: day(18) }, { id: 1, name: "Base", kind: "base", starts_on: day(-40), ends_on: day(-10) }, { id: 3, name: "Taper", kind: "taper", starts_on: day(19), ends_on: day(29) }] });
assert.deepEqual(road.phases.map(p => p.state), ["completed", "current", "upcoming"]);
assert.deepEqual([road.current.week, road.current.weeks, road.race.days], [2, 4, 30]);

/* adherence: a session still to come is not a miss */
const ad = E.weekAdherence({ sessions: [easy, thr, S("c", 2, 60, "long")], executions: [done("a")], start, today });
assert.deepEqual([ad.planned, ad.completed, ad.unreported, ad.upcoming, ad.pct], [3, 1, 1, 1, 50]);

/* reminders: one a day, quiet hours, silence on a break */
assert.equal(E.pushLifetime(12 * 60, { quiet_from: "21:00", quiet_to: "07:00" }, 3), 3 * 3600); assert.equal(E.pushLifetime(20 * 60 + 30, { quiet_from: "21:00", quiet_to: "07:00" }, 3), 1800, "never delivered into quiet hours"); assert.equal(E.pushLifetime(23 * 60, { quiet_from: "01:00", quiet_to: "06:00" }, 3), 7200);
assert.equal(E.inQuietHours(23 * 60, "21:00", "07:00"), true); assert.equal(E.inQuietHours(7 * 60, "21:00", "07:00"), false);
const prefs = { workout_on: true, checkin_on: true, milestones_on: true, weekly_on: true, remind_at: "07:00", quiet_from: "21:00", quiet_to: "07:00" };
const due = (over, clock = { day: today, minute: 425 }) => E.dueNotification({ prefs, clock, checkedIn: false, workout: true, onBreak: false, lastOpenDay: day(-1), ...over });
assert.equal(due().kind, "checkin"); assert.equal(due({ checkedIn: true }).kind, "workout"); assert.match(due().body, /workout planned today\. Check in/, "both due: one notification, not two");
assert.equal(due({ checkedIn: true, workout: false }), null, "nothing on a rest day"); assert.match(due({ workout: false }).body, /How are you feeling/);
assert.equal(due({ milestone: 25 }).kind, "milestone"); assert.equal(due({ milestone: 25, prefs: { ...prefs, milestones_on: false } }).kind, "checkin"); assert.equal(due({ milestone: 25, prefs: { ...prefs, weekly_on: false } }).kind, "milestone", "milestones do not need the weekly summary");
assert.equal(E.reachedMilestone({ total: 25, recent: 1 }), 25); assert.equal(E.reachedMilestone({ total: 26, recent: 1 }), null); assert.equal(E.reachedMilestone({ total: 9, recent: 9 }), null);
{ const s = (session_type, id = "w") => ({ id, session_date: today, session_type }), w = (sessions, executions = []) => E.workoutWaiting({ sessions, executions, day: today });
  assert.equal(w([s("easy")]), true); assert.equal(w([s("rest")]), false); assert.equal(w([s("recovery")]), false); assert.equal(w([s("easy")], [{ training_session_id: "w", status: "completed", updated_at: today }]), false); assert.equal(w([]), false); }
assert.equal(due({}, { day: E.weekStart(today), minute: 425 }).kind, "weekly");
assert.equal(due({ onBreak: true }), null); assert.equal(due({ lastOpenDay: day(-20) }), null); assert.equal(due({}, { day: today, minute: 800 }), null);
assert.equal(due({ prefs: { ...prefs, quiet_from: "06:00", quiet_to: "09:00" } }), null, "quiet hours win over the reminder time");

/* nothing the athlete reads pushes extra training or counts what is missing */
const texts = []; for (const over of [{}, { workout: false }, { checkedIn: true }, { milestone: 50 }]) texts.push(due(over).body);
const pushy = /\b(don't lose|lose your streak|keep your streak|more to go|left to fill|only \d+ left|catch up|make up|extra|push harder|burn|missing out)\b/i;
for (const t of texts) assert.doesNotMatch(t, pushy);
const ui = read("js/retention.js").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
assert.doesNotMatch(ui, pushy);
assert.match(ui, /Training more than planned does not fill them, and a rest day never empties them/);
assert.match(ui, /Plan completed/); assert.match(ui, /Recorded by your devices/);

/* the vessels are drawn from the server's numbers, their volume in proportion to capacity */
const body = (name, src = ui) => { const at = src.indexOf("function " + name + "("); let d = 0, i = src.indexOf("{", at); for (;; i += 1) { if (src[i] === "{") d += 1; if (src[i] === "}" && !(d -= 1)) return src.slice(at, i + 1); } };
const vesselSize = new Function(/var VESSEL = \{[^}]*\};/.exec(ui)[0] + body("vesselSize") + "return vesselSize;")();
const low = vesselSize(240, 240), high = vesselSize(60, 240), sharp = vesselSize(5, 240), vol = z => z.h * z.w * z.w;
assert.ok(low.h > high.h && high.h > sharp.h); assert.ok(Math.abs(vol(low) / vol(high) - 4) < 0.25, "four times the minutes, four times the volume"); assert.ok(Math.abs(vol(low) / vol(sharp) / 48 - 1) < 0.1);
assert.equal(vesselSize(0, 0).h, vesselSize(0, 240).h); assert.match(ui, /level\(c\.share\)/); assert.doesNotMatch(ui, /c\.filled \/|c\.capacity \*/, "no second calculation in the page");

/* what today adds is shown apart, and never changes what is done */
{
  const plan = [{ id: "t", session_date: start, session_type: "easy", title: "Easy run", duration_minutes: 40, status: "planned" }];
  const low = (o = {}) => E.weekBalance({ sessions: plan, executions: [], start, today: start, ...o }).cups[0];
  assert.deepEqual([low().filled, low().today, low().today_share], [0, 40, 1]);
  assert.equal(low({ today: null }).today, 0);
  assert.equal(low({ executions: [{ training_session_id: "t", status: "completed" }] }).today, 0, "once done it is no longer ahead");
  assert.equal(low({ executions: [{ training_session_id: "t", status: "skipped" }] }).today, 0, "a skipped workout adds nothing");
}
assert.match(ui, /not a prediction of your race result/);

/* renewal comparison refuses small groups */
const enrol = i => ({ id: "p" + i, days: Array.from({ length: 60 }, (_, d) => day(-d)), enrollments: [{ period_start: day(-60), period_end: day(-31) }, { period_start: day(-30), period_end: day(5) }] });
assert.equal(E.renewalOutcomes([1, 2, 3].map(enrol), today, 90).all.rate, null);
assert.equal(E.renewalOutcomes([1, 2, 3, 4, 5].map(enrol), today, 90).all.rate, 100);

/* wiring */
const html = read("index.html"), studio = read("coach-studio.html"), registry = read("js/analyticsRegistry.js");
assert.match(html, /id="homeRetention" hidden/); assert.ok(html.indexOf('id="homeTodayWorkouts"') < html.indexOf('id="homeRetention"'), "today's workout stays first");
assert.ok(studio.indexOf("coachStudioRetention.js") > 0 && studio.indexOf("coachStudioRetention.js") < studio.indexOf("/js/coachStudio.js"));
for (const [, name] of ui.matchAll(/track\("([a-z_]+)"/g)) assert.match(registry, new RegExp("\\b" + name + ":"), name + " is registered");
assert.match(ui, /if \(!data \|\| !data\.available\) \{ host\.hidden = true/, "nothing appears before the database update");
const work = read("js/homeWorkouts.js"), score = read("js/athlevoScore.js"), entry = read("api/providers/index.js");
assert.match(work, /Not reviewed yet/); assert.match(work, /if \(c && c\.review\)/, "reviewed is said only when a review exists");
assert.match(entry, /ATHLEVO_ENGAGEMENT_PUSH === "on"/, "optional notifications are off unless switched on");
assert.match(score, /known >= 4/); assert.doesNotMatch(score, /missing \? neutral/, "the radar never fills in a missing ability");
console.log("retention-engine: all passed");
