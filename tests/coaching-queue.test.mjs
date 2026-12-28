/* The daily queue, its message drafts and the facts in a progress review (pure). */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildQueue, situationOf, suggestDraft, queueFacts, groupOf } from "../lib/server/coachStudio/queue.js";
import { reviewFacts, comparableResults, athleteReview } from "../lib/server/coachStudio/progressReview.js";
import { syncState, reviewState } from "../lib/server/coachStudio/engine.js";
import { engagedDays } from "../lib/server/engagement/engine.js";

const today = "2026-12-16", say = (rules, facts = {}, more = {}) => { const s = situationOf({ rules, facts }).key; return { s, d: suggestDraft({ situation: s, rules, facts, name: "Ana Cruz", coachName: "Dean C", race: null, ...more }) }; };

// Rest, injury, a fault and silence are told apart.
assert.equal(say(["gone_quiet", "missing_reports"]).s, "quiet");
assert.equal(say(["gone_quiet", "missing_reports", "sync_problem"]).s, "sync");
assert.equal(say(["missing_reports"], { trained_unreported: 2 }).s, "unreported");
assert.equal(say(["missing_reports"]).s, "behind");
assert.equal(say(["gone_quiet"], { break: { kind: "travel", to: "2026-12-20" } }).s, "break");
assert.equal(say(["gone_quiet"], { break: { kind: "injury", to: "2026-12-20" } }).s, "injury");
assert.equal(say(["skipped_sessions"], { enrollment_state: "paused" }).s, "paused");
assert.equal(say([], { day_off: true }).s, "rest"); assert.equal(say([]).s, "on_track");
assert.equal(say(["app_away"]).s, "app_away");
assert.equal(say(["serious_concern", "missing_reports"]).s, "concern");

// Pain comes before everything, a waiting message is read first, a concern is never answered with a template.
let r = say(["renewal_upcoming", "pain_reported", "unanswered_message"], {}, { painPlace: "left knee" });
assert.equal(r.d.key, "pain"); assert.match(r.d.text, /^Hi Ana, .*left knee.*don't train through it.*doctor or physio/s); assert.doesNotMatch(r.d.text, /period|continu/i);
assert.equal(say(["unanswered_message", "missing_reports"]).d, null); assert.equal(say(["serious_concern"]).d, null); assert.equal(say(["no_upcoming_training"]).d, null);
assert.match(say(["renewal_upcoming"], { renewal: { period_end: "2026-12-28" } }).d.text, /ends on December 28/);
assert.match(say(["onboarding_incomplete"]).d.text, /I'm Dean/);
assert.match(suggestDraft({ situation: "quiet", rules: ["gone_quiet"], facts: {}, name: "Unnamed", race: null }).text, /^Hi, /);

// No draft asks for more training, for missed training to be made up, or talks about money.
const rules = ["pain_reported", "fatigue", "gone_quiet", "skipped_sessions", "declining_participation", "missing_reports", "onboarding_incomplete", "post_race", "milestone", "race_upcoming", "renewal_upcoming", "renewal_expired", "progress_review_due", "app_away", "checkin_overdue", "sync_problem", "training_gap", "feedback_gap", "first_plan_due", "trial_ending"];
const all = rules.map(k => say([k], { sync: { problem: "empty" } }, { race: { name: "Manila Half", days: 5 } }).d).concat(say(["gone_quiet"], { break: { kind: "illness", to: "2026-12-20" } }).d, say(["gone_quiet"], { break: { kind: "travel", to: "2026-12-20" } }).d);
for (const d of all) {
  assert.ok(d && d.text.length > 60, JSON.stringify(d)); assert.ok(d.text.length < 420);
  assert.doesNotMatch(d.text, /\b(streak|price|pay|discount|catch up on your|harder|extra|push yourself|PHP|₱)\b|—/i);
  assert.doesNotMatch(d.text.replace(/no need to make (up )?anything( up)?/gi, ""), /make up/i, d.text);
}

// Order: urgency, then those not contacted today, then who has waited longest. The tier plays no part.
const person = (id, over = {}) => ({ id, name: id, coach_id: "c", coach_name: "C", tier: "plan", facts: { last_coach_interaction_at: null }, can_write: true, is_mine: true, ...over });
const alert = (id, rule, priority, at, over = {}) => ({ id: id + rule, athlete_id: id, rule_key: rule, priority, attention_level: "amber", status: "open", detected_at: at, reason: rule, ...over });
const people = [person("rich", { tier: "performance" }), person("old"), person("hurt"), person("told", { facts: { last_coach_interaction_at: today + "T01:00:00Z" } }), person("wait"), person("fine"), person("theirs", { is_mine: false })];
const acts = [alert("rich", "missing_reports", "high", "2026-12-15T00:00:00Z"), alert("old", "missing_reports", "high", "2026-12-10T00:00:00Z"), alert("told", "missing_reports", "high", "2026-12-01T00:00:00Z"), alert("hurt", "pain_reported", "urgent", "2026-12-16T00:00:00Z"), alert("hurt", "missing_reports", "high", "2026-12-14T00:00:00Z"),
  alert("wait", "checkin_overdue", "medium", "2026-12-14T00:00:00Z", { status: "snoozed", follow_up_on: "2026-12-19" }), alert("theirs", "app_away", "low", "2026-12-01T00:00:00Z")];
let q = buildQueue({ athletes: people, actions: acts, today: "2026-12-16", coachName: "Dean" });
assert.deepEqual(q.now.map(x => x.athlete_id), ["hurt", "old", "rich", "told", "theirs"]);
assert.equal(q.now[0].reasons.length, 2, "one entry with every reason"); assert.deepEqual(q.now[0].groups, ["health", "training"]);
assert.deepEqual(q.later.map(x => [x.athlete_id, x.follow_up_on]), [["wait", "2026-12-19"]]); assert.deepEqual(q.clear.map(x => x.athlete_id), ["fine"]);
assert.equal(q.now[4].draft, null, "only the athlete's own coach is offered words");
const swapped = buildQueue({ athletes: people.map(p => ({ ...p, tier: p.tier === "plan" ? "performance" : "plan" })), actions: acts, today: "2026-12-16" });
assert.deepEqual(swapped.now.map(x => x.athlete_id), q.now.map(x => x.athlete_id));
// Something new for an athlete set for later brings them back at once.
q = buildQueue({ athletes: people, actions: [...acts, alert("wait", "pain_reported", "urgent", "2026-12-16T01:00:00Z")], today: "2026-12-16" });
assert.ok(q.now.some(x => x.athlete_id === "wait" && x.reasons.length === 1)); assert.equal(q.later.length, 0);
assert.equal(groupOf("payment_failed"), "other");
// Free app users stay out, unless they are hurt or write.
q = buildQueue({ athletes: [person("free", { facts: { coached: false } }), person("freehurt", { facts: { coached: false } }), person("client", { facts: { coached: true } })], actions: [alert("free", "checkin_overdue", "medium", today), alert("freehurt", "checkin_overdue", "medium", today), alert("freehurt", "pain_reported", "urgent", today), alert("client", "checkin_overdue", "medium", today)], today });
assert.deepEqual(q.now.map(x => [x.athlete_id, x.reasons.length]), [["freehurt", 1], ["client", 1]]); assert.equal(q.free_app, 1);
assert.equal(say(["first_plan_due", "onboarding_incomplete"]).s, "first_plan"); assert.equal(say(["training_gap", "missing_reports"]).s, "stopped"); assert.equal(say(["training_gap", "sync_problem"]).s, "sync"); assert.equal(say(["trial_ending"], { renewal: { period_end: "2026-12-18" } }).s, "trial");
const qf = queueFacts({ sessions: [{ id: "1", session_date: "2026-12-14", session_type: "easy" }, { id: "2", session_date: "2026-12-15", session_type: "easy" }, { id: "3", session_date: "2026-12-16", session_type: "rest" }], executions: [{ training_session_id: "2" }], activities: [{ start_date: "2026-12-13T22:00:00Z" }], readiness: [{ readiness_date: "2026-12-15", pain_present: true, pain_location: "Left  Knee" }] }, today);
assert.deepEqual(qf, { painPlace: "left knee", trained_unreported: 1, day_off: true });

// A quiet connection is not a fault by itself.
const acc = o => ({ provider: "intervals", status: "connected", last_sync_status: "success", last_sync_at: "2026-12-01T00:00:00Z", connected_at: "2026-11-01T00:00:00Z", ...o });
assert.equal(syncState(null, { today, activityDays: [], dueLately: 3 }).problem, null);
assert.equal(syncState(acc(), { today, activityDays: ["2026-12-14"], dueLately: 3 }).problem, null);
assert.equal(syncState(acc({ status: "reconnect_required" }), { today, activityDays: [], dueLately: 3 }).problem, "reconnect");

// When a review is due.
const en = { period_start: "2026-11-28", period_end: "2026-12-28", status: "active", renewal_status: "upcoming" }, st = o => reviewState({ enrollment: en, daysToExpiry: 12, active: true, startedOn: "2026-10-01", reviews: [], today, ...o });
assert.equal(st().state, "due"); assert.equal(st({ daysToExpiry: 20 }).state, "none"); assert.equal(st({ startedOn: "2026-12-10" }).state, "none", "nothing to look back on yet"); assert.equal(st({ reviews: null }).state, "none", "before the update");
assert.equal(st({ reviews: [{ id: "a", status: "shared", shared_at: "2026-12-14T00:00:00Z" }] }).state, "shared"); assert.equal(st({ reviews: [{ id: "a", status: "shared", shared_at: "2026-11-14T00:00:00Z" }] }).state, "due", "last period's review does not count");
assert.equal(st({ reviews: [{ id: "b", status: "draft" }] }).state, "draft");

// Facts: breaks do not count against anyone, and nothing is claimed that the records cannot show.
const S = [], X = [], A = [];
for (let i = 0; i < 28; i += 2) { const d = new Date(Date.parse("2026-11-16") + i * 864e5).toISOString().slice(0, 10); S.push({ id: "s" + i, session_date: d, session_type: "easy", sport: "run", duration_minutes: 40 }); if (i < 14) X.push({ training_session_id: "s" + i, status: "completed" }); }
A.push({ start_date: "2026-11-20T00:00:00Z", moving_time_seconds: 3600, distance_meters: 10000, sport_type: "Run" }, { start_date: "2026-11-20T00:00:30Z", moving_time_seconds: 3590, distance_meters: 9990, sport_type: "Run" });
let f = reviewFacts({ since: "2026-11-16", today, sessions: S, executions: X, activities: A, breaks: [{ starts_on: "2026-11-30", ends_on: "2026-12-06", kind: "illness" }] });
assert.deepEqual(f.facts.sessions, { planned: 10, done: 7, pct: 70 }); assert.equal(f.facts.volume.activities, 1, "one run from two services");
assert.equal(f.facts.longest_run, undefined, "too few runs to name a longest"); assert.equal(f.facts.results, undefined); assert.ok(f.left_out.some(t => /fitness gain/.test(t)));
f = reviewFacts({ since: "2026-12-10", today, sessions: S.slice(-2) }); assert.equal(f.facts.sessions, undefined); assert.equal(f.left_out.length, 3);
const race = (date, seconds, m = 10000, race_type = "official") => ({ race_type, race_date: date, distance_meters: m, duration_seconds: seconds });
assert.equal(comparableResults([race("2026-10-01", 3000), race("2026-12-01", 2900)])[0].faster_by, 100);
assert.equal(comparableResults([race("2026-10-01", 2900), race("2026-12-01", 3000)]).length, 0); assert.equal(comparableResults([race("2026-10-01", 3000), race("2026-12-01", 2900, 10900)]).length, 0);
assert.equal(comparableResults([race("2026-10-01", 3000, 10000, "training"), race("2026-12-01", 2900)]).length, 0, "a training run is not a race");

// What an athlete may see.
const row = { id: "r", status: "shared", facts: { since: "x", sessions: {}, volume: {} }, hidden_facts: ["volume"], observations: "o", next_phase: "n", internal_note: "secret", shared_at: "t" };
assert.deepEqual(Object.keys(athleteReview(row).facts), ["since", "sessions"]); assert.ok(!JSON.stringify(athleteReview(row)).includes("secret")); assert.equal(athleteReview({ ...row, status: "draft" }), null);

// A report counts for the streak whatever it says.
assert.deepEqual([...engagedDays({ reports: [{ created_at: "2026-12-14T02:00:00Z" }], dayOf: v => v.slice(0, 10) })], ["2026-12-14"]);

// Nothing here can send: the studio only fills the composer.
const ui = readFileSync("js/coachStudioQueue.js", "utf8");
assert.doesNotMatch(ui, /message_send|store\.send|\.send\(/); assert.match(ui, /Nothing is sent yet/);
assert.doesNotMatch(readFileSync("lib/server/coachStudio/queue.js", "utf8") + readFileSync("lib/server/coachStudio/progressReview.js", "utf8"), /coach_messages|notify\(/);
console.log("coaching-queue: ok");
