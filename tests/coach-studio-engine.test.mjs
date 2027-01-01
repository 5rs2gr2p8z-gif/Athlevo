// Coach Studio — attention / priority-action engine, enrollments and metrics (pure, no I/O).
// Run: node tests/coach-studio-engine.test.mjs
import assert from "node:assert/strict";
import { evaluateAthlete, renewalBucket, expectedSessions, dateKeyIn, addDays } from "../lib/server/coachStudio/engine.js";
import { resolveEnrollments, inferEnrollmentFromSignup, renewalCohort, buildBusinessMetrics } from "../lib/server/coachStudio/enrollments.js";
import { monthlyRecurringCents, resolveSettings, validSettingValue, defaultSettings } from "../lib/server/coachStudio/config.js";
import { resolveStudioRole, canView, canWrite, canSeeFinancial } from "../lib/server/coachStudio/access.js";

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log("  ✓ " + name); }
  catch (err) { failed++; console.log("  ✗ " + name + "\n      " + err.message); }
}

const NOW = "2026-12-16T02:00:00Z"; // 10:00 in Manila
const TODAY = "2026-12-16";
const A = "11111111-1111-4111-8111-111111111111";
const d = n => addDays(TODAY, n);
function base(extra) {
  return {
    athlete: { id: A, full_name: "Test Athlete", created_at: "2026-09-01T00:00:00Z", onboarding_complete: true, goal: "Sub-50 10k" },
    assignment: { coach_id: "c1", coach_name: "Coach", assigned_at: "2026-09-01T00:00:00Z" },
    enrollment: { id: "e1", athlete_id: A, tier: "guided", billing_period: "monthly", price_cents: 199800, period_start: "2026-12-01", period_end: "2027-01-01", status: "active", renewal_status: "upcoming" },
    sessions: [], executions: [], readiness: [], activities: [], messages: [], reviews: [],
    checkins: [{ id: "k1", status: "completed", reason: "routine", completed_at: d(-3) + "T03:00:00Z" }],
    onboarding: [], raceResults: [],
    ...extra
  };
}
const ev = (ctx, settings) => evaluateAthlete(ctx, { now: NOW, settings });
const keys = r => r.candidates.map(c => c.rule_key);

console.log("Coach Studio engine");

test("dates are Manila calendar dates", () => {
  assert.equal(dateKeyIn("2026-12-15T17:30:00Z"), "2026-12-16");
  assert.equal(dateKeyIn("2026-12-15T15:30:00Z"), "2026-12-15");
});

test("pain in a readiness check-in is red, urgent, never auto-cleared, and worded without diagnosis", () => {
  const r = ev(base({ readiness: [{ readiness_date: d(-1), pain_present: true, pain_severity: 6, pain_location: "left knee" }],
    sessions: [{ id: "s1", session_date: d(-2), title: "Easy" }], executions: [{ training_session_id: "s1", status: "completed", updated_at: d(-2) + "T10:00:00Z" }] }));
  assert.equal(r.attention.level, "red");
  const c = r.candidates.find(x => x.rule_key === "pain_reported");
  assert.equal(c.priority, "urgent");
  assert.equal(c.auto_clear, false);
  assert.match(c.reason, /Pain reported/);
  assert.doesNotMatch(c.reason + c.recommended_action, /injur(y|ed) detected|diagnos(is|ed) as|treat with|ice it|take (ibuprofen|painkillers)/i);
});

test("never heard from: flagged once planned sessions have passed, not in the first week", () => {
  const planned = [1, 2, 3].map(n => ({ id: "q" + n, session_date: d(-n), title: "Easy" }));
  const go = at => ev(base({ sessions: planned, appDays: [], appDaysSince: d(-40), assignment: { coach_id: "c1", coach_name: "Coach", assigned_at: at + "T03:00:00Z" } })).candidates.find(c => c.rule_key === "gone_quiet");
  assert.match(go(d(-12)).reason, /Not heard from yet/); assert.equal(go(d(-12)).dedupe_key, `quiet:${A}:never`); assert.equal(go(d(-3)), undefined);
});

test("no upcoming training: only for active coaching, after the first days, never on a break or on a failed read", () => {
  const find = x => ev(base(x)).candidates.find(c => c.rule_key === "no_upcoming_training"), s = (n, more) => ({ id: "s" + n, session_date: d(n), title: "Easy", ...more });
  assert.match(find({ sessions: [s(-3)] }).reason, /No training after/);
  assert.match(find({ sessions: [s(-3), s(2, { coach_draft: true })] }).reason, /draft is waiting/);
  for (const x of [{ sessions: [s(0)] }, { sessions: [s(9)] }, { enrollment: null }, { sessionsLoaded: false }, { breaks: [{ starts_on: d(-1), ends_on: d(4), kind: "travel" }] },
    { assignment: { coach_id: "c1", assigned_at: d(-1) + "T03:00:00Z" } }, { enrollment: { ...base().enrollment, period_end: d(1) } }, { enrollment: { ...base().enrollment, status: "paused" } }, { enrollment: { ...base().enrollment, period_start: d(-60), period_end: d(-20) } }]) assert.equal(find(x), undefined, JSON.stringify(x));
});

test("a new athlete without a first program is listed from the first day, once, and not as 'no upcoming training'", () => {
  const E = base().enrollment, go = x => ev(base(x)).candidates.filter(c => ["first_plan_due", "no_upcoming_training"].includes(c.rule_key)).map(c => c.rule_key + ":" + c.priority);
  assert.deepEqual(go({ enrollment: { ...E, period_start: d(0) } }), ["first_plan_due:high"]);
  assert.deepEqual(go({ enrollment: { ...E, period_start: d(2) } }), ["first_plan_due:high"], "paid, starting soon");
  assert.match(ev(base({ enrollment: { ...E, period_start: d(-4) }, sessions: [{ id: "s", session_date: d(1), title: "Easy", coach_draft: true }] })).candidates.find(c => c.rule_key === "first_plan_due").reason, /4 days ago.*draft/);
  assert.deepEqual(go({ enrollment: { ...E, period_start: d(0) }, sessions: [{ id: "s", session_date: d(1), title: "Easy" }] }), []);
  assert.deepEqual(go({ firstEnrollmentStart: "2026-06-01" }), ["no_upcoming_training:high"], "coached for months: not new");
  assert.deepEqual(go({ enrollment: null }), []);
});

test("not training lately: planned and nothing done, whether or not they are in touch", () => {
  const planned = [1, 3, 5].map(n => ({ id: "q" + n, session_date: d(-n), title: "Easy" })), old = { id: "o", session_date: d(-12), title: "Easy" };
  const go = x => ev(base({ sessions: [old, ...planned], executions: [{ training_session_id: "o", status: "completed", completed_at: d(-12) + "T03:00:00Z" }], appDays: [d(-1)], appDaysSince: d(-40), ...x })).candidates.find(c => c.rule_key === "training_gap");
  assert.match(go({}).reason, /No training recorded for 12 days, with 3 sessions planned/);
  assert.equal(go({ activities: [{ start_date: d(-3) + "T03:00:00Z" }] }), undefined, "a synced run is training");
  assert.equal(go({ sessions: [old] }), undefined, "nothing was planned"); assert.equal(go({ breaks: [{ starts_on: d(-5), ends_on: d(1), kind: "illness" }] }), undefined);
  assert.equal(go({ sessionsLoaded: false }), undefined); assert.equal(go({ appDays: [d(-12)] }), undefined, "gone quiet already says it");
});

test("no recent feedback: a message or check-in counts, a review mark does not, and only when there is something to answer", () => {
  const X = [{ training_session_id: "s", status: "completed", completed_at: d(-2) + "T03:00:00Z", updated_at: d(-2) + "T03:00:00Z" }], S = [{ id: "s", session_date: d(-2), title: "Easy" }];
  const go = x => ev(base({ sessions: S, executions: X, checkins: [], ...x })).candidates.find(c => c.rule_key === "feedback_gap"), msg = (n, who = "coach") => [{ id: "m", sender_role: who, created_at: d(n) + "T03:00:00Z" }];
  assert.ok(go({ reviews: [{ alert_key: "workout:s", reviewed_at: d(-1) + "T03:00:00Z" }] })); assert.match(go({ messages: msg(-14) }).reason, /for 14 days/);
  assert.equal(go({ messages: msg(-3) }), undefined); assert.ok(go({ messages: msg(-3, "athlete") })); assert.equal(go({ executions: [] }), undefined);
  assert.equal(go({ enrollment: { ...base().enrollment, period_start: d(-5) } }), undefined, "too early");
});

test("an ending trial has its own alert, says what happens next, and is not a second renewal alert", () => {
  const E = { ...base().enrollment, period_start: d(-5), period_end: d(2), source: "whop", source_ref: "x:trial" };
  const go = e => ev(base({ enrollment: { ...E, ...e } })).candidates.filter(c => /trial|renewal/.test(c.rule_key));
  assert.deepEqual(go({}).map(c => c.rule_key), ["trial_ending"]); assert.match(go({})[0].reason, /in 2 days.*starts on its own/);
  assert.match(go({ renewal_status: "not_renewing" })[0].reason, /chose not to continue/);
  assert.deepEqual(go({ source: "manual", source_ref: null, is_trial: true }).map(c => c.rule_key), ["trial_ending"]); assert.doesNotMatch(go({ source: "manual", source_ref: null, is_trial: true })[0].reason, /on its own/);
  assert.deepEqual(go({ period_end: d(6) }), []); assert.deepEqual(go({ source_ref: null }).map(c => c.rule_key), [], "a paid period that renews itself");
});

test("someone on the free app with a coach assigned automatically is not measured against coaching", () => {
  const planned = [1, 2, 3, 4, 5].map(n => ({ id: "q" + n, session_date: d(-n), title: "Easy", source: "ai" }));
  const free = { enrollment: null, checkins: [], assignment: { coach_id: "c1", assigned_at: d(-30) + "T03:00:00Z" }, sessions: planned, appDays: [], appDaysSince: d(-40) };
  assert.deepEqual(keys(ev(base(free))), []); assert.equal(ev(base(free)).facts.coached, false);
  assert.deepEqual(keys(ev(base({ ...free, readiness: [{ readiness_date: d(0), pain_present: true, pain_severity: 7 }], messages: [{ id: "m", sender_role: "athlete", created_at: d(-3) + "T03:00:00Z" }] }))).sort(), ["pain_reported", "unanswered_message"]);
  assert.equal(ev(base({ ...free, sessions: planned.map(s => ({ ...s, source: "coach" })) })).facts.coached, true, "a coach writes their training, recorded period or not");
});

test("gone quiet: only with planned sessions, never on a break or before opens were recorded", () => {
  const planned = [1, 2, 3, 4, 5].map(n => ({ id: "q" + n, session_date: d(-n), title: "Easy" }));
  const quiet = { sessions: planned, appDays: [d(-10)], appDaysSince: d(-40) };
  const hit = ev(base(quiet)).candidates.find(c => c.rule_key === "gone_quiet");
  assert.ok(hit); assert.match(hit.reason, /10 days/); assert.equal(hit.dedupe_key, ev(base(quiet)).candidates.find(c => c.rule_key === "gone_quiet").dedupe_key);
  const silent = x => !keys(ev(base({ ...quiet, ...x }))).includes("gone_quiet");
  assert.ok(silent({ appDays: [d(-2)] })); assert.ok(silent({ sessions: [] }), "a week with nothing planned");
  assert.ok(silent({ breaks: [{ starts_on: d(-6), ends_on: d(2), kind: "illness" }] })); assert.ok(silent({ appDaysSince: d(-3) })); assert.ok(silent({ appDaysSince: null }));
  assert.ok(silent({ readiness: [{ readiness_date: d(-1) }] })); assert.ok(silent({ messages: [{ sender_role: "athlete", created_at: d(-1) + "T03:00:00Z" }] }));
});

test("sessions inside a planned break are not missing or skipped", () => {
  const sessions = [1, 2, 3, 4, 5].map(n => ({ id: "b" + n, session_date: d(-n), title: "Easy" }));
  const rules = ["missing_reports", "skipped_sessions", "declining_participation"];
  assert.ok(keys(ev(base({ sessions }))).some(k => rules.includes(k)));
  const r = ev(base({ sessions, breaks: [{ starts_on: d(-7), ends_on: d(3), kind: "injury" }] }));
  assert.ok(!keys(r).some(k => rules.includes(k))); assert.equal(r.facts.on_break, true);
});

test("mild pain is amber/high, not red", () => {
  const r = ev(base({ readiness: [{ readiness_date: d(0), pain_present: true, pain_severity: 2 }] }));
  assert.equal(r.attention.level, "amber");
  assert.equal(r.candidates.find(x => x.rule_key === "pain_reported").priority, "high");
});

test("a concerning training report (pain after a session) creates one keyed action per report", () => {
  const ctx = base({ sessions: [{ id: "s9", session_date: d(-1), title: "Tempo", session_type: "tempo" }],
    executions: [{ training_session_id: "s9", status: "completed", pain_present: true, pain_severity: 7, updated_at: d(-1) + "T12:00:00Z" }] });
  const r1 = ev(ctx), r2 = ev(ctx);
  const k1 = r1.candidates.filter(x => x.rule_key === "pain_reported").map(x => x.dedupe_key);
  assert.deepEqual(k1, [`pain:report:${A}:s9`]);
  assert.deepEqual(r2.candidates.map(x => x.dedupe_key).sort(), r1.candidates.map(x => x.dedupe_key).sort(), "deterministic keys → no duplicate alerts");
});

test("pain is surfaced even when the subscription has ended", () => {
  const r = ev(base({ enrollment: { ...base().enrollment, period_start: "2026-08-01", period_end: "2026-09-01", status: "ended" },
    readiness: [{ readiness_date: d(0), pain_present: true, pain_severity: 8 }] }));
  assert.ok(keys(r).includes("pain_reported"));
});

test("missing reports: only planned, published, non-rest sessions past the grace period count", () => {
  const sessions = [
    { id: "a", session_date: d(-5), title: "Easy" }, { id: "b", session_date: d(-4), title: "Intervals" },
    { id: "c", session_date: d(-3), title: "Rest day", session_type: "rest" }, { id: "dr", session_date: d(-3), title: "Draft", coach_draft: true },
    { id: "t", session_date: d(-1), title: "Too recent" }
  ];
  const r = ev(base({ sessions }));
  const c = r.candidates.find(x => x.rule_key === "missing_reports");
  assert.ok(c, "alert raised");
  assert.deepEqual(c.evidence.sessions.sort(), ["a", "b"]);
  assert.equal(expectedSessions(sessions).length, 3);
});

test("missing reports alert clears its key once the athlete reports (new key)", () => {
  const sessions = [{ id: "a", session_date: d(-5), title: "Easy" }, { id: "b", session_date: d(-4), title: "Run" }, { id: "e", session_date: d(-6), title: "Run" }];
  const before = ev(base({ sessions })).candidates.find(x => x.rule_key === "missing_reports");
  const after = ev(base({ sessions, executions: [{ training_session_id: "a", status: "completed", updated_at: d(-1) + "T01:00:00Z" }] })).candidates.find(x => x.rule_key === "missing_reports");
  assert.ok(before && after);
  assert.notEqual(before.dedupe_key, after.dedupe_key);
});

test("no planned sessions → no missing-report alert (missing data is not poor performance)", () => {
  const r = ev(base({ readiness: [{ readiness_date: d(-1), energy: 7 }] }));
  assert.ok(!keys(r).includes("missing_reports"));
  assert.equal(r.attention.level, "green");
  assert.match(r.attention.reasons[0].text, /does not mean the athlete is satisfied/);
});

test("no data at all → gray 'Insufficient data', not green", () => {
  const r = ev(base({ checkins: [{ id: "k1", status: "completed", reason: "routine", completed_at: d(-1) + "T03:00:00Z" }] }));
  assert.equal(r.attention.level, "gray");
  assert.equal(r.attention.label, "Insufficient data");
});

test("repeated skipped sessions → amber with the athlete's reasons", () => {
  const sessions = [{ id: "a", session_date: d(-3), title: "Run" }, { id: "b", session_date: d(-2), title: "Run" }];
  const executions = [{ training_session_id: "a", status: "skipped", skip_reason: "schedule", updated_at: d(-3) + "T10:00:00Z" },
    { training_session_id: "b", status: "skipped", skip_reason: "schedule", updated_at: d(-2) + "T10:00:00Z" }];
  const r = ev(base({ sessions, executions, reviews: [{ alert_key: "workout:a", reviewed_at: d(0) + "T00:00:00Z" }, { alert_key: "workout:b", reviewed_at: d(0) + "T00:00:00Z" }] }));
  assert.equal(r.attention.level, "amber");
  assert.match(r.candidates.find(x => x.rule_key === "skipped_sessions").reason, /schedule/);
});

test("fatigue: very hard RPE on an easy run", () => {
  const sessions = [{ id: "a", session_date: d(-1), title: "Easy run", session_type: "easy" }];
  const r = ev(base({ sessions, executions: [{ training_session_id: "a", status: "completed", actual_rpe: 9, updated_at: d(-1) + "T10:00:00Z" }] }));
  assert.ok(keys(r).includes("fatigue"));
});

test("unanswered athlete message after the threshold; answered → no alert", () => {
  const msgs = [{ id: "m1", sender_role: "coach", created_at: d(-4) + "T00:00:00Z" }, { id: "m2", sender_role: "athlete", created_at: d(-2) + "T00:00:00Z" }];
  assert.ok(keys(ev(base({ messages: msgs }))).includes("unanswered_message"));
  assert.ok(!keys(ev(base({ messages: msgs.concat([{ id: "m3", sender_role: "coach", created_at: d(-1) + "T00:00:00Z" }]) }))).includes("unanswered_message"));
});

test("unreviewed report older than 48h; a review after the last edit clears it; an edit after review re-opens it", () => {
  const sessions = [{ id: "a", session_date: d(-3), title: "Run" }];
  const ex = { training_session_id: "a", status: "completed", updated_at: d(-3) + "T10:00:00Z" };
  assert.ok(keys(ev(base({ sessions, executions: [ex] }))).includes("unreviewed_reports"));
  assert.ok(!keys(ev(base({ sessions, executions: [ex], reviews: [{ alert_key: "workout:a", reviewed_at: d(-2) + "T00:00:00Z" }] }))).includes("unreviewed_reports"));
  const edited = { ...ex, updated_at: d(-1) + "T23:00:00Z" };
  assert.equal(ev(base({ sessions, executions: [edited], reviews: [{ alert_key: "workout:a", reviewed_at: d(-2) + "T00:00:00Z" }] })).facts.unreviewed_reports, 1);
});

test("renewal buckets follow the 14 / 7 / 3 / today / expired timeline", () => {
  assert.equal(renewalBucket(20), null);
  assert.equal(renewalBucket(14), "14");
  assert.equal(renewalBucket(7), "7");
  assert.equal(renewalBucket(3), "3");
  assert.equal(renewalBucket(0), "today");
  assert.equal(renewalBucket(-5), "expired");
  assert.equal(renewalBucket(-30), null);
});

test("athlete approaching renewal gets one action per timeline step", () => {
  const e = { ...base().enrollment, period_end: d(6) };
  const r = ev(base({ enrollment: e }));
  const c = r.candidates.find(x => x.rule_key === "renewal_upcoming");
  assert.equal(c.dedupe_key, "renewal:e1:7");
  assert.equal(c.priority, "medium");
  const renewed = ev(base({ enrollment: { ...e, renewal_status: "renewed" } }));
  assert.ok(!keys(renewed).includes("renewal_upcoming"), "no alert once renewed");
});

test("quarterly subscription: period end is the real quarter end and MRR is a third", () => {
  const q = { ...base().enrollment, billing_period: "quarterly", price_cents: 500000, period_start: "2026-10-01", period_end: "2027-01-01" };
  assert.equal(monthlyRecurringCents(q), 166667);
  const r = ev(base({ enrollment: q }));
  assert.equal(r.facts.days_to_expiry, 16);
  assert.ok(!keys(r).includes("renewal_upcoming"));
  assert.equal(ev(base({ enrollment: { ...q, period_end: d(13) } })).facts.renewal.bucket, "14");
});

test("a plan of another length is worth its price per 4-week month", () => {
  const o = (price_cents, period_start, period_end) => monthlyRecurringCents({ billing_period: "other", price_cents, period_start, period_end });
  assert.equal(o(100000, "2026-12-26", "2027-01-08"), 200000, "2 weeks");
  assert.equal(o(600000, "2026-12-06", "2027-01-16"), 400000, "6 weeks");
  assert.equal(o(1400000, "2026-10-29", "2027-02-24"), 329412, "17 weeks");
  assert.equal(o(100000, "2026-12-26", "2026-12-28"), null, "a few days is not recurring");
});

test("check-in cadence follows the tier commitment", () => {
  const old = [{ id: "k1", status: "completed", reason: "routine", completed_at: d(-10) + "T03:00:00Z" }];
  const g = ev(base({ checkins: old }));
  assert.ok(!keys(g).includes("checkin_overdue"), "guided: 14 days");
  const p = ev(base({ checkins: old, enrollment: { ...base().enrollment, tier: "performance" } }));
  assert.ok(keys(p).includes("checkin_overdue"), "performance: 7 days");
});

test("paused athletes: no training or check-in alerts, gray 'Paused'", () => {
  const r = ev(base({ enrollment: { ...base().enrollment, status: "paused", renewal_status: "paused" },
    sessions: [{ id: "a", session_date: d(-5), title: "Run" }, { id: "b", session_date: d(-4), title: "Run" }], checkins: [] }));
  assert.equal(r.attention.label, "Paused");
  assert.ok(!keys(r).some(k => ["missing_reports", "checkin_overdue", "skipped_sessions"].includes(k)));
});

test("new athlete onboarding: auto milestones from data, welcome needs the coach", () => {
  const ctx = base({ athlete: { id: A, created_at: d(-4) + "T00:00:00Z", onboarding_complete: true, goal: "10k" },
    assignment: { coach_id: "c1", assigned_at: d(-4) + "T00:00:00Z" },
    enrollment: { ...base().enrollment, period_start: d(-4), period_end: d(26) },
    sessions: [{ id: "a", session_date: d(-2), title: "Run", published_at: d(-3) + "T00:00:00Z" }],
    executions: [{ training_session_id: "a", status: "completed", completed_at: d(-2) + "T10:00:00Z", updated_at: d(-2) + "T10:00:00Z" }], checkins: [] });
  const r = ev(ctx);
  const m = Object.fromEntries(r.onboarding.milestones.map(x => [x.key, x.done]));
  assert.equal(m.account_created && m.subscription_confirmed && m.profile_completed && m.goals_submitted && m.coach_assigned && m.plan_delivered && m.first_workout_completed, true);
  assert.equal(m.welcome_completed, false);
  assert.equal(r.onboarding.day, 5);
  assert.ok(keys(r).includes("onboarding_incomplete"));
  const done = ev({ ...ctx, onboarding: ["welcome_completed", "feedback_reviewed", "first_week_checkin"].map(k => ({ milestone_key: k, completed_at: NOW })) });
  assert.equal(done.onboarding.complete, true);
  assert.ok(!keys(done).includes("onboarding_incomplete"));
});

test("upcoming race is informational; post-race and race results are positive", () => {
  const r = ev(base({ athlete: { ...base().athlete, race_date: d(5), target_race: "City 10k" } }));
  const c = r.candidates.find(x => x.rule_key === "race_upcoming");
  assert.equal(c.attention_level, "info");
  const post = ev(base({ athlete: { ...base().athlete, race_date: d(-2) } }));
  assert.equal(post.candidates.find(x => x.rule_key === "post_race").attention_level, "positive");
  const pr = ev(base({ raceResults: [{ id: "r1", race_type: "official", race_date: d(-1) }] }));
  assert.ok(keys(pr).includes("milestone"));
});

test("serious concern recorded in a check-in is red until resolved", () => {
  const ck = [{ id: "k9", status: "completed", reason: "routine", completed_at: d(-1) + "T00:00:00Z", concern_level: "serious", athlete_concern: "Unhappy with plan" }];
  assert.equal(ev(base({ checkins: ck })).attention.level, "red");
  assert.notEqual(ev(base({ checkins: [{ ...ck[0], concern_resolved_at: NOW }] })).attention.level, "red");
});

test("settings: admin overrides are bounded; invalid values are ignored", () => {
  const s = resolveSettings([{ key: "pain_urgent_severity", value: 7 }, { key: "missed_sessions_threshold", value: 0 }, { key: "nope", value: 3 }]);
  assert.equal(s.pain_urgent_severity, 7);
  assert.equal(s.missed_sessions_threshold, defaultSettings().missed_sessions_threshold);
  assert.equal(validSettingValue("pain_lookback_days", 99), null);
});

console.log("Enrollments and metrics");

test("a paid checkout is read as an inferred enrollment; refunds are ignored", () => {
  const inf = inferEnrollmentFromSignup({ id: "p1", status: "paid", product_id: "ATHLEVO_PLAN_MONTHLY", amount_cents: 299700, entitlement_days: 30, paid_at: "2026-12-01T02:00:00Z", paid_through: "2026-12-31T02:00:00Z" }, A);
  assert.equal(inf.tier, "guided");
  assert.equal(inf.billing_period, "monthly");
  assert.equal(inf.inferred, true);
  assert.equal(inferEnrollmentFromSignup({ id: "p2", status: "refunded", paid_at: NOW, paid_through: NOW }, A), null);
});

test("recorded enrollments win over payments; a referenced payment is not duplicated", () => {
  const stored = [{ id: "e1", athlete_id: A, tier: "guided", billing_period: "monthly", period_start: "2026-12-01", period_end: "2027-01-01", source: "plan_signup", source_ref: "p1", renewal_status: "upcoming", status: "active" }];
  const pays = [{ id: "p1", status: "paid", product_id: "ATHLEVO_PLAN_MONTHLY", amount_cents: 299700, entitlement_days: 30, paid_at: "2026-12-01T02:00:00Z", paid_through: "2026-12-31T02:00:00Z" }];
  const { current, history } = resolveEnrollments(stored, pays, A, TODAY);
  assert.equal(current.id, "e1");
  assert.equal(history.length, 1);
});

test("renewal cohort uses actual periods; pending decisions are excluded", () => {
  const rows = [
    { athlete_id: "x", period_start: "2026-11-01", period_end: "2026-12-01", renewal_status: "renewed" },
    { athlete_id: "y", period_start: "2026-09-01", period_end: "2026-12-01", renewal_status: "not_renewing", non_renewal_reason: "financial" },
    { athlete_id: "z", period_start: "2026-11-10", period_end: "2026-12-10", renewal_status: "upcoming" },
    { athlete_id: "w", period_start: "2026-11-05", period_end: "2026-12-05", renewal_status: "upcoming" },
    { athlete_id: "w", period_start: "2026-12-05", period_end: "2027-01-05", renewal_status: "upcoming" }
  ];
  const c = renewalCohort(rows, "2026-12-01", "2026-12-31", TODAY);
  assert.equal(c.renewed, 2, "explicitly renewed + implied by a later period");
  assert.equal(c.not_renewed, 1);
  assert.equal(c.pending, 1);
  assert.equal(c.reasons.financial, 1);
  assert.equal(Math.round(c.rate * 100), 67);
});

test("metrics: no history → unavailable, never a made-up number; MRR is admin-only", () => {
  const m = buildBusinessMetrics({ athletes: [], payments: [], checkins: [], actions: [], today: TODAY, includeFinancial: false });
  assert.equal(m.renewal_rate.value, null);
  assert.ok(m.renewal_rate.unavailable);
  assert.equal(m.lifetime_value.value, null);
  assert.equal(m.mrr, undefined);
  assert.equal(m.cash_collected, undefined);
});

test("metrics: MRR normalises quarterly; cash collected is separate", () => {
  const mk = (id, enr) => ({ id, enrollment: enr, history: [enr], evaluation: ev(base({ enrollment: enr })) });
  const athletes = [
    mk("a", { id: "e1", athlete_id: "a", tier: "guided", billing_period: "quarterly", price_cents: 500000, period_start: "2026-12-01", period_end: "2027-03-01", status: "active", renewal_status: "upcoming" }),
    mk("b", { id: "e2", athlete_id: "b", tier: "plan", billing_period: "monthly", price_cents: 99900, period_start: "2026-12-01", period_end: "2027-01-01", status: "active", renewal_status: "upcoming" })
  ];
  const m = buildBusinessMetrics({ athletes, payments: [{ status: "paid", amount_cents: 500000, paid_at: "2026-12-02T00:00:00Z" }], checkins: [], actions: [], today: TODAY, includeFinancial: true });
  assert.equal(m.mrr.value_cents, 166667 + 99900);
  assert.equal(m.cash_collected.value_cents, 500000);
  assert.equal(m.active_athletes.value, 2);
});

console.log("Access");

test("roles come from the profile (or the founder allowlist), never the request", () => {
  assert.equal(resolveStudioRole({ role: "athlete" }, "u1", {}), "none");
  assert.equal(resolveStudioRole({ role: "coach" }, "u1", {}), "coach");
  assert.equal(resolveStudioRole({ role: "admin" }, "u1", {}), "admin");
  assert.equal(resolveStudioRole({ role: "athlete" }, "u1", { ADMIN_USER_IDS: "u0, u1" }), "admin");
  assert.equal(resolveStudioRole(null, "u2", {}), "none");
});

test("coach sees only ACTIVE assignments; writes need read_write", () => {
  const ctx = { role: "coach", userId: "c1", assignments: [
    { coach_id: "c1", athlete_id: "a1", status: "active", permission_level: "read_write" },
    { coach_id: "c1", athlete_id: "a2", status: "active", permission_level: "read" },
    { coach_id: "c1", athlete_id: "a3", status: "ended", permission_level: "read_write" },
    { coach_id: "c2", athlete_id: "a4", status: "active", permission_level: "read_write" }] };
  assert.equal(canView(ctx, "a1"), true);
  assert.equal(canWrite(ctx, "a1"), true);
  assert.equal(canView(ctx, "a2"), true);
  assert.equal(canWrite(ctx, "a2"), false);
  assert.equal(canView(ctx, "a3"), false);
  assert.equal(canView(ctx, "a4"), false);
  assert.equal(canSeeFinancial(ctx), false);
  assert.equal(canView({ role: "none", userId: "x", assignments: [] }, "a1"), false);
});

test("free app users, trial athletes and paying athletes are told apart, per coach too", async () => {
  const { membershipOf, billingState, buildBusinessMetrics } = await import("../lib/server/coachStudio/enrollments.js");
  const today = d(0), sub = extra => ({ id: "s", created_at: "2026-01-01T00:00:00Z", price_cents: 223888, billing_period: "monthly", ...extra });
  const group = x => membershipOf(billingState({ today, ...x }));
  assert.equal(group({ subscriptions: [sub({ status: "trialing", trial_ends_at: d(3) })] }), "trial");
  assert.equal(group({ subscriptions: [sub({ status: "active", first_paid_at: d(-3) })] }), "paying");
  assert.equal(group({ enrollments: [{ source: "gcash", status: "active", period_start: d(-3), period_end: d(20) }] }), "paying");
  assert.equal(group({ enrollments: [{ source: "gcash", status: "active", is_trial: true, period_start: d(-3), period_end: d(4) }] }), "trial");
  assert.equal(group({ enrollments: [{ source: "gcash", status: "active", period_start: d(-40), period_end: d(-10) }] }), "ended");
  assert.equal(group({}), "free");
  assert.equal(group({ subscriptions: [sub({ status: "pending_checkout" })] }), "free", "an opened card page is not a trial");
  assert.equal(membershipOf(null), null);
  const person = (id, billing, missing) => ({ id, coach_id: "c1", coach_name: "Coach", enrollment: null, history: [], payments: [], billing, data: { messages: [] },
    evaluation: { attention: { level: "green" }, candidates: [], onboarding: {}, facts: { plan_missing: missing, enrollment_state: "none" } } });
  const m = buildBusinessMetrics({ athletes: [person("a", { state: "whop" }, true), person("b", { state: "trial" }, false), person("c", { state: "unpaid" }, false)], payments: [], checkins: [], actions: [], today, settings: {} });
  const row = m.coach_distribution.value[0];
  assert.deepEqual([row.athletes, row.paying, row.trial, row.free, row.without_plan], [3, 1, 1, 1, 1]);
});

test("someone in coaching with nothing published for today or later has no plan", () => {
  const session = n => ({ id: "x" + n, session_date: d(n), title: "Easy run", workout_type: "easy" });
  assert.equal(ev(base({ sessions: [] })).facts.plan_missing, true);
  assert.equal(ev(base({ sessions: [session(-2)] })).facts.plan_missing, true);
  assert.equal(ev(base({ sessions: [session(0)] })).facts.plan_missing, false);
  assert.equal(ev(base({ sessions: [], sessionsLoaded: false })).facts.plan_missing, false, "a failed read never accuses a coach");
  assert.equal(ev(base({ sessions: [], enrollment: null })).facts.plan_missing, false);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);

test("athletes billed automatically by Whop raise no renewal action unless a payment is missing", () => {
  const e = { ...base().enrollment, source: "whop" };
  for (const n of [0, 1, 3, 7, 14]) {
    const r = ev(base({ enrollment: { ...e, period_end: d(n) } }));
    assert.ok(!keys(r).includes("renewal_upcoming"), `no renewal prompt ${n} days out`);
    assert.equal(r.facts.renewal.bucket, null);
    assert.ok(r.facts.renewal.auto_renews);
  }
  const missed = ev(base({ enrollment: { ...e, period_end: d(-1) } }));
  const c = missed.candidates.find(x => x.rule_key === "renewal_expired");
  assert.match(c.reason, /automatic payment due .* has not been recorded/);
  const cancelled = ev(base({ enrollment: { ...e, period_end: d(3), renewal_status: "not_renewing" } }));
  assert.equal(cancelled.facts.renewal.bucket, "3", "a cancelled subscription still shows its end date");
  const manual = ev(base({ enrollment: { ...base().enrollment, period_end: d(3) } }));
  assert.ok(keys(manual).includes("renewal_upcoming"), "manually managed athletes are unchanged");
});
