/**
 * Workout reporting (Dec 11): the coach sees the athlete's full report, a "New reports" inbox,
 * replies and one-tap acknowledgments on a specific workout, "reviewed" status, and the athlete
 * sees "Coach reviewed". One-tap Done on the athlete side. No database change.
 * Run: node tests/workout-reports.test.mjs
 */
import { readFileSync, readdirSync } from "node:fs";
import providerHandler from "../api/providers/index.js";
import {
  ACKNOWLEDGMENTS,
  REPORT_EXECUTION_COLUMNS,
  acknowledgmentText,
  buildReportInbox,
  buildWorkoutReport,
  isReportReviewed,
  reportAlertKey,
  reportDateLabel,
  reviewedWorkoutsForAthlete,
  sessionIdFromAlertKey,
  workoutReplyBody
} from "../lib/server/workoutReports.js";

let passed = 0, failed = 0;
const test = (name, condition, detail = "") => {
  if (condition) { passed += 1; console.log("PASS — " + name); }
  else { failed += 1; console.log("FAIL — " + name + (detail ? `  [${detail}]` : "")); }
};
const section = name => console.log(`\n──── ${name} ────`);
const read = f => readFileSync(f, "utf8");

const session = (o = {}) => ({ id: "s1", session_date: "2026-12-16", title: "Threshold 5 × 1 km", session_type: "Quality session", duration_minutes: 55, distance_km: 10, target_rpe: "7", ...o });
const execution = (o = {}) => ({
  training_session_id: "s1", status: "completed", completed_at: "2026-12-16T09:00:00Z", updated_at: "2026-12-16T09:00:00Z",
  actual_duration_minutes: 52, actual_distance_km: 10.2, actual_average_pace: "5:06/km", actual_average_hr: 162, actual_rpe: 7,
  overall_feeling: "harder", pain_present: false, pain_location: null, pain_severity: null,
  athlete_notes: "Last rep felt heavy.", modification_reason: null, skip_reason: null, adjust_remaining_week: false, as_prescribed: true, ...o
});

section("The full report a coach sees");
{
  const r = buildWorkoutReport(session(), execution());
  test("completed report carries the athlete's numbers, effort, feel and own words",
    r.status === "completed" && r.actual.distance_km === 10.2 && r.actual.duration_minutes === 52 && r.actual.pace === "5:06/km" &&
    r.actual.average_hr === 162 && r.rpe === 7 && r.feeling_label === "Harder than expected" && r.notes === "Last rep felt heavy.");
  test("report shows the plan next to what was done", r.planned.distance_km === 10 && r.planned.duration_minutes === 55 && r.planned.target_rpe === "7");
  test("date and workout name for the quoted header", r.date === "2026-12-16" && r.date_label === "Wed Dec 16" && r.title === "Threshold 5 × 1 km");
  test("a planned (unreported) workout has no report", buildWorkoutReport(session(), execution({ status: "planned" })) === null && buildWorkoutReport(session(), null) === null);
  const pain = buildWorkoutReport(session(), execution({ pain_present: true, pain_location: "left knee", pain_severity: 6 }));
  test("pain is reported with location and severity and marks a safety report", pain.pain.present && pain.pain.location === "left knee" && pain.pain.severity === 6 && pain.safety === true);
  const painSkip = buildWorkoutReport(session(), execution({ status: "skipped", skip_reason: "pain", pain_present: true }));
  test("a skip because of pain is a safety report", painSkip.safety === true && painSkip.skip_label === "Pain or injury");
  const skip = buildWorkoutReport(session(), execution({ status: "skipped", skip_reason: "schedule", adjust_remaining_week: true, pain_present: false }));
  test("skip shows the reason and the request to adjust the week", skip.skip_label === "Schedule" && skip.adjust_requested === true && skip.safety === false);
  const mod = buildWorkoutReport(session(), execution({ status: "modified", modification_reason: "legs heavy" }));
  test("modified shows why it changed", mod.modification_reason === "legs heavy" && mod.as_prescribed === false);
  test("pain severity without pain is not shown", buildWorkoutReport(session(), execution({ pain_present: false, pain_severity: 8 })).pain.present === false);
  test("athlete detail and inbox select every report field from the existing table",
    ["overall_feeling", "pain_present", "pain_location", "pain_severity", "athlete_notes", "actual_average_pace", "actual_average_hr", "updated_at", "as_prescribed", "adjust_remaining_week"]
      .every(c => REPORT_EXECUTION_COLUMNS.includes(c)));
  test("UTC date label never shifts the calendar day", reportDateLabel("2026-12-31") === "Thu Dec 31" && reportDateLabel("bad") === "");
}

section("Reviewed status");
{
  const r = buildWorkoutReport(session(), execution());
  test("review key is per workout", reportAlertKey("s1") === "workout:s1" && sessionIdFromAlertKey("workout:s1") === "s1" && sessionIdFromAlertKey("pain:x") === null);
  test("not reviewed with no review row", isReportReviewed(r, []) === false);
  test("reviewed after the report was saved", isReportReviewed(r, [{ alert_key: "workout:s1", reviewed_at: "2026-12-16T10:00:00Z" }]) === true);
  test("an edit after the review makes it new again", isReportReviewed(buildWorkoutReport(session(), execution({ updated_at: "2026-12-16T11:00:00Z" })), [{ alert_key: "workout:s1", reviewed_at: "2026-12-16T10:00:00Z" }]) === false);
  test("another workout's review does not count", isReportReviewed(r, [{ alert_key: "workout:s2", reviewed_at: "2026-12-17T10:00:00Z" }]) === false);
}

section("New reports inbox");
{
  const now = "2026-12-17T12:00:00Z";
  const athletes = [
    { id: "a1", name: "Adi", sessions: [session(), session({ id: "s2", session_date: "2026-12-17", title: "Easy 8 km" }), session({ id: "old", session_date: "2026-11-01" })],
      executions: [execution(), execution({ training_session_id: "s2", updated_at: "2026-12-17T08:00:00Z" }), execution({ training_session_id: "old", updated_at: "2026-11-01T08:00:00Z" })] },
    { id: "a2", name: "Bea", sessions: [session({ id: "s3", session_date: "2026-12-15", title: "Long run" })],
      executions: [execution({ training_session_id: "s3", updated_at: "2026-12-15T08:00:00Z", pain_present: true, pain_location: "calf", pain_severity: 4 })] }
  ];
  const inbox = buildReportInbox({ athletes, reviews: [{ athlete_id: "a1", alert_key: "workout:s2", reviewed_at: "2026-12-17T09:00:00Z" }], now });
  test("reviewed and old reports are left out", inbox.total === 2 && !inbox.items.some(i => i.session_id === "s2" || i.session_id === "old"));
  test("pain reports come first, even when older", inbox.items[0].athlete_name === "Bea" && inbox.items[0].safety === true && inbox.safety_count === 1);
  test("each item names the athlete", inbox.items.every(i => i.athlete_id && i.athlete_name));
  const crossOwned = buildReportInbox({ athletes: [{ id: "a1", name: "Adi", sessions: [], executions: [execution()] }], reviews: [], now });
  test("an execution without its own athlete's session is never shown", crossOwned.total === 0);
  const otherCoachReview = buildReportInbox({ athletes, reviews: [{ athlete_id: "a2", alert_key: "workout:s1", reviewed_at: "2026-12-17T09:00:00Z" }], now });
  test("a review for a different athlete does not hide this athlete's report", otherCoachReview.items.some(i => i.athlete_id === "a1" && i.session_id === "s1"));
  const late = buildReportInbox({ athletes: [{ id: "a1", name: "Adi", sessions: [session({ session_date: "2026-11-20" })], executions: [execution({ updated_at: "2026-12-16T08:00:00Z" })] }], reviews: [], now });
  test("a late report on an older workout still reaches the coach", late.total === 1);
}

section("Replies and acknowledgments");
{
  const body = workoutReplyBody(session(), "  Good control on the last rep.  ");
  test("reply quotes the workout date and name", body.ok && body.body === "Re: Wed Dec 16 · Threshold 5 × 1 km\n\nGood control on the last rep.");
  test("empty reply is refused", workoutReplyBody(session(), "   ").ok === false);
  test("overlong reply is refused, not cut", workoutReplyBody(session(), "x".repeat(4000)).ok === false);
  test("four acknowledgments, plain and short", Object.keys(ACKNOWLEDGMENTS).length === 4 && Object.values(ACKNOWLEDGMENTS).every(t => t.length < 80 && !/[!]{2}|\p{Extended_Pictographic}/u.test(t)));
  test("unknown acknowledgment key is refused", acknowledgmentText("hack") === null && acknowledgmentText("__proto__") === null);
  const reviewed = reviewedWorkoutsForAthlete([
    { alert_key: "workout:s1", reviewed_at: "2026-12-16T10:00:00Z" },
    { alert_key: "workout:s1", reviewed_at: "2026-12-16T12:00:00Z" },
    { alert_key: "pain_reported", reviewed_at: "2026-12-16T12:00:00Z" }
  ]);
  test("athlete gets session ids and the latest review time only", reviewed.length === 1 && reviewed[0].session_id === "s1" && reviewed[0].reviewed_at === "2026-12-16T12:00:00.000Z" && !("coach_id" in reviewed[0]));
}

section("Endpoints (mocked Supabase)");
{
  const originalFetch = globalThis.fetch;
  const originalUrl = process.env.SUPABASE_URL;
  const originalKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.SUPABASE_URL = "https://supabase.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
  const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

  async function call(action, { method = "GET", body = {}, query = {}, assignment = "read_write", role = "coach", sessionRows = [session()], reviewFails = false, user = "coach-1", athleteAssignments } = {}) {
    const calls = [];
    globalThis.fetch = async (input, init = {}) => {
      const url = decodeURIComponent(String(input));
      const m = init.method || "GET";
      calls.push({ url, method: m, body: init.body ? JSON.parse(init.body) : null });
      if (url.includes("/auth/v1/user")) return json({ id: user });
      if (url.includes(`profiles?id=eq.${user}`)) return json([{ id: user, role, full_name: "Dean" }]);
      if (url.includes("coach_athlete_assignments?coach_id")) return json(assignment ? [{ coach_id: "coach-1", athlete_id: "athlete-1", status: "active", permission_level: assignment }] : []);
      if (url.includes("coach_athlete_assignments?athlete_id")) return json(athleteAssignments || [{ id: "as1", coach_id: "coach-1", athlete_id: user, status: "active", permission_level: "read_write", assigned_at: "2026-12-01T00:00:00Z" }]);
      if (url.includes("coach_assignment_backfill_20261216?")) return json([]); // assigned by a person
      if (url.includes("training_sessions?id=")) return json(sessionRows.map(r => ({ ...r, user_id: "athlete-1" })));
      if (url.includes("workout_execution_records?user_id=in.")) return json([{ user_id: "athlete-1", ...execution({ updated_at: new Date().toISOString() }) }]);
      if (url.includes("profiles?id=in.")) return json([{ id: "athlete-1", full_name: "Adi Reyes" }]);
      if (url.includes("profiles?id=eq.coach-1&select=full_name")) return json([{ full_name: "Dean" }]);
      if (url.includes("coaching_transitions")) return json([]);
      if (url.includes("coach_attention_reviews?on_conflict")) return reviewFails ? json({ message: "fail" }, 500) : new Response(null, { status: 201 });
      if (url.includes("coach_attention_reviews?")) return json([{ athlete_id: "athlete-1", alert_key: "workout:s9", reviewed_at: "2026-12-10T00:00:00Z" }]);
      if (url.endsWith("/rest/v1/coach_messages") && m === "POST") return json([{ id: "m1" }]);
      throw new Error(`Unexpected fetch: ${m} ${url}`);
    };
    const result = { statusCode: null, body: null };
    const response = { setHeader() {}, status(c) { result.statusCode = c; return this; }, json(v) { result.body = v; return v; } };
    await providerHandler({ method, query: { action, ...query }, headers: { authorization: "Bearer jwt" }, body }, response);
    return { ...result, calls };
  }
  const writes = r => r.calls.filter(c => c.method !== "GET");
  const messageWrites = r => r.calls.filter(c => c.method === "POST" && c.url.endsWith("/coach_messages"));
  const reviewWrites = r => r.calls.filter(c => c.url.includes("coach_attention_reviews?on_conflict"));

  const inbox = await call("coaching_dashboard_reports");
  test("inbox lists the assigned athlete's report", inbox.statusCode === 200 && inbox.body.items.length === 1 && inbox.body.items[0].athlete_name === "Adi Reyes");
  test("inbox is read-only", writes(inbox).length === 0);
  test("inbox reads only this coach's reviews", inbox.calls.some(c => c.url.includes("coach_attention_reviews?coach_id=eq.coach-1")));
  const inboxPost = await call("coaching_dashboard_reports", { method: "POST" });
  test("inbox rejects POST", inboxPost.statusCode === 405);
  const athleteRole = await call("coaching_dashboard_reports", { role: "athlete" });
  test("athletes cannot open the coach inbox", athleteRole.statusCode === 403);
  const noAthletes = await call("coaching_dashboard_reports", { assignment: null });
  test("a coach with no athletes gets an empty inbox and no reads of other athletes", noAthletes.statusCode === 200 && noAthletes.body.total === 0 && !noAthletes.calls.some(c => c.url.includes("workout_execution_records")));

  const reply = await call("coaching_dashboard_report_respond", { method: "POST", body: { athlete_id: "athlete-1", session_id: "s1", reply: "Nice control." } });
  test("reply posts one message with the workout quoted and marks reviewed",
    reply.statusCode === 200 && reply.body.sent && reply.body.reviewed && messageWrites(reply).length === 1 &&
    messageWrites(reply)[0].body.body.startsWith("Re: Wed Dec 16 · Threshold 5 × 1 km\n\n") && reviewWrites(reply)[0].body.alert_key === "workout:s1");
  test("server stamps the coach identity on the reply", messageWrites(reply)[0].body.sender_role === "coach" && messageWrites(reply)[0].body.coach_id === "coach-1" && messageWrites(reply)[0].body.sender_user_id === "coach-1");
  const ack = await call("coaching_dashboard_report_respond", { method: "POST", body: { athlete_id: "athlete-1", session_id: "s1", ack: "great_work" } });
  test("acknowledgment sends the preset text", ack.statusCode === 200 && messageWrites(ack)[0].body.body.endsWith(ACKNOWLEDGMENTS.great_work));
  const badAck = await call("coaching_dashboard_report_respond", { method: "POST", body: { athlete_id: "athlete-1", session_id: "s1", ack: "custom" } });
  test("unknown acknowledgment writes nothing", badAck.statusCode === 400 && writes(badAck).length === 0);
  const onlyReview = await call("coaching_dashboard_report_respond", { method: "POST", body: { athlete_id: "athlete-1", session_id: "s1" } });
  test("mark reviewed alone sends no message", onlyReview.statusCode === 200 && onlyReview.body.reviewed && messageWrites(onlyReview).length === 0 && reviewWrites(onlyReview).length === 1);
  const viewOnlyReply = await call("coaching_dashboard_report_respond", { method: "POST", assignment: "read", body: { athlete_id: "athlete-1", session_id: "s1", reply: "hi" } });
  test("view-only assignment cannot reply", viewOnlyReply.statusCode === 403 && writes(viewOnlyReply).length === 0);
  const viewOnlyReview = await call("coaching_dashboard_report_respond", { method: "POST", assignment: "read", body: { athlete_id: "athlete-1", session_id: "s1" } });
  test("view-only assignment can still mark reviewed (same as existing alerts)", viewOnlyReview.statusCode === 200 && messageWrites(viewOnlyReview).length === 0);
  const otherAthlete = await call("coaching_dashboard_report_respond", { method: "POST", body: { athlete_id: "athlete-2", session_id: "s1", reply: "hi" } });
  test("unassigned athlete fails closed", otherAthlete.statusCode === 403 && writes(otherAthlete).length === 0);
  const notTheirs = await call("coaching_dashboard_report_respond", { method: "POST", sessionRows: [], body: { athlete_id: "athlete-1", session_id: "someone-elses", reply: "hi" } });
  test("a workout that is not this athlete's is refused", notTheirs.statusCode === 404 && writes(notTheirs).length === 0);
  test("the workout lookup is scoped to the athlete", notTheirs.calls.some(c => c.url.includes("training_sessions?id=eq.someone-elses&user_id=eq.athlete-1")));
  const partial = await call("coaching_dashboard_report_respond", { method: "POST", reviewFails: true, body: { athlete_id: "athlete-1", session_id: "s1", reply: "hi" } });
  test("reply sent but review failed is reported honestly", partial.statusCode === 207 && partial.body.sent === true && partial.body.reviewed === false);
  const getRespond = await call("coaching_dashboard_report_respond", { method: "GET" });
  test("respond rejects GET", getRespond.statusCode === 405);

  const mode = await call("athlete_coaching_mode", { user: "athlete-1" });
  test("athlete gets their reviewed workouts with no coach identity per review",
    mode.statusCode === 200 && Array.isArray(mode.body.reviewed_workouts) && mode.body.reviewed_workouts[0].session_id === "s9" &&
    Object.keys(mode.body.reviewed_workouts[0]).sort().join(",") === "reviewed_at,session_id");
  test("athlete review lookup is scoped to the athlete", mode.calls.some(c => c.url.includes("coach_attention_reviews?athlete_id=eq.athlete-1")));
  const selfGuided = await call("athlete_coaching_mode", { user: "athlete-1", athleteAssignments: [] });
  test("self-guided athletes get no review lookup", selfGuided.statusCode === 200 && selfGuided.body.reviewed_workouts.length === 0 && !selfGuided.calls.some(c => c.url.includes("coach_attention_reviews")));

  globalThis.fetch = originalFetch;
  if (originalUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = originalUrl;
  if (originalKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = originalKey;
}

section("No database change, no new function");
{
  const api = read("./api/providers/index.js");
  test("roster alerts leave workout reviews out", /alert_key=not\.like\.\$\{enc\(WORKOUT_REVIEW_PREFIX \+ "\*"\)\}/.test(api));
  test("no migration added for reporting", !readdirSync("./migrations").some(f => /report/i.test(f) && f >= "2026-12-11"));
  test("reports run through the existing gateway (no new api file)", !readdirSync("./api").includes("reports.js") && /coaching_dashboard_reports/.test(api));
}

section("Coach screens");
{
  const coach = read("./js/coachMode.js");
  test("Today shows New Reports above the roster", /renderReportInbox\(\) \+ renderRosterTable\(sorted\)/.test(coach));
  test("roster refresh loads reports alongside invites", /Promise\.all\(\[loadInvites\(false\), loadReports\(context\)\]\)/.test(coach));
  test("a reported workout opens on the report with the prescription one tap away", /if \(report\) openReportSheet\(report/.test(coach) && /Workout details/.test(coach));
  test("quick acknowledgments, reply box, mark reviewed", /data-report-ack/.test(coach) && /cmReportReply/.test(coach) && /Mark reviewed/.test(coach));
  test("pain is shown in words, not colour alone", /Pain reported/.test(coach) && /role="note"/.test(coach));
  test("report text is escaped", /esc\(report\.notes\)/.test(coach) && /esc\(item\.athlete_name\)/.test(coach));
  test("reply refreshes the cached message thread", /delete _messageThreadCache\[String\(athleteId\)\]/.test(coach));
}

section("Athlete: one-tap Done and Coach reviewed");
{
  const train = read("./js/train.js");
  const html = read("./index.html");
  test("Done needs nothing typed: details sit behind Add details", /<details class="fb-more"/.test(train) && /Everything below is optional\./.test(train));
  test("effort, feel and pain stay structured", /buildRpeScale\(feedbackDraft\.actual_rpe\)/.test(train) && /buildPainBlock\(record\)/.test(train));
  test("coached athletes see a message-to-coach field", /Message to your coach/.test(train));
  test("synced numbers shown at a glance", /From your watch/.test(train));
  test("chips announce their state to screen readers", /aria-pressed/.test(train));
  test("Coach reviewed shows only when the review is newer than the saved report", /Coach reviewed/.test(train) && /Date\.parse\(reviewedAt\) < savedAt/.test(train));
  // At least the versions this change shipped with (later changes may raise them further).
  const v = name => Number((html.match(new RegExp(`js/${name}\\.js\\?v=(\\d+)`)) || [])[1] || 0);
  test("script versions bumped", v("train") >= 85 && v("athleteMode") >= 85 && v("coachMode") >= 37);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
