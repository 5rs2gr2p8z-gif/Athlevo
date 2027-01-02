/* The first assessment draft, written by itself from sign-up answers and recorded runs, and its place in the coaching queue. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { intakeOf, applyIntake, INTAKE_TOPICS } from "../lib/server/intakeAssessment.js";
import { buildEvidence, buildDraft, emptyEngine, emptyContentFrom, coachView, athleteView, applyDraftEdits, publishBlockers } from "../lib/server/assessmentReport.js";
import { makeAssessmentHandler } from "../lib/server/assessmentEndpoint.js";
import { evaluateAthlete } from "../lib/server/coachStudio/engine.js";
import { buildQueue, groupOf, QUEUE_GROUPS } from "../lib/server/coachStudio/queue.js";

let n = 0; const check = async (name, fn) => { await fn(); n += 1; console.log("PASS " + name); };
const today = "2027-01-02", now = new Date("2027-01-02T02:00:00Z"), ago = d => new Date(now.getTime() - d * 86400000).toISOString();
const person = { full_name: "Test Person", primary_sport: "Running", experience_years: 3, age: 31, goal: "Half Marathon", target_race: "Half Marathon", race_date: "2027-04-18", available_days: 4, weekly_distance: 20, sleep_hours: 7, stress_level: "Moderate", work_schedule: "Office, weekdays", injury_history: "none" };
const runs = Array.from({ length: 16 }, (_, i) => ({ source: "intervals", external_activity_id: "r" + i, activity_type: "Run", sport_type: "Run", start_date: ago(3 + i * 2), distance_meters: 6000, moving_time_seconds: 2400 }));
function make(profile, more = {}) {
  const input = { profile, activities: more.activities || [], readiness: more.readiness || [], painReport: more.painReport || null, paceSource: null, today };
  const evidence = buildEvidence({ profile, activities: input.activities, raceResults: [], scoreRows: [], consultation: more.consultation || null, now }), draft = buildDraft(evidence), engine = emptyEngine();
  evidence.intake = intakeOf({ input, evidence });
  applyIntake({ draft, engine, evidence, intake: evidence.intake, profile });
  return { evidence, draft, engine, intake: evidence.intake, row: { id: "x", status: "draft", evidence, content: emptyContentFrom(draft), engine, generation: {} }, text: key => draft.sections.find(s => s.key === key).items.map(i => i.text || i.name).join(" | "), items: key => draft.sections.find(s => s.key === key).items };
}

await check("all eleven topics are covered, each in a section the coach can open", () => {
  const d = make(person, { activities: runs });
  assert.equal(INTAKE_TOPICS.length, 11); assert.equal(d.intake.topics.length, 11);
  INTAKE_TOPICS.filter(t => t.section).forEach(t => assert.ok(d.items(t.section).length, t.key));
  assert.match(d.text("background"), /Half Marathon, Apr 18, 2027/); assert.match(d.text("lifestyle"), /about 7 hours/); assert.match(d.text("lifestyle"), /4 days a week/);
  assert.equal((d.text("background").match(/Half Marathon/g) || []).length, 1, "the goal is written once");
});
await check("the strength advice fits the equipment they told the coach about", () => {
  const say = words => { const input = { profile: { ...person, experience_years: 0, weekly_distance: 0 }, activities: [], readiness: [], painReport: null, paceSource: null, today, consultation: { answers: { strength_history: words }, consulted_at: today } };
    const evidence = buildEvidence({ profile: input.profile, activities: [], raceResults: [], scoreRows: [], consultation: null, now }), draft = buildDraft(evidence), engine = emptyEngine();
    evidence.intake = intakeOf({ input, evidence }); applyIntake({ draft, engine, evidence, intake: evidence.intake, profile: input.profile }); return draft.sections.find(x => x.key === "strategy").items.map(i => i.text).join(" "); };
  assert.match(say("Full gym"), /hips, in the gym,/); assert.match(say("none"), /hips, at home,/);
});
await check("a healthy athlete gets suggestions the coach can edit, none of them confirmed", () => {
  const d = make(person, { activities: runs });
  for (const k of ["strategy", "phase", "workload", "first_week"]) assert.ok(d.items(k).every(i => i.label === "suggested"), k);
  assert.ok(d.engine.phase.value); assert.ok(d.engine.runs_per_week.min >= 2); assert.ok(d.engine.weekly_km.min > 0); assert.equal(d.engine.confirmed, false);
  assert.ok(publishBlockers(d.row.content, d.engine).length > 10, "nothing is ready to publish by itself");
  const out = applyDraftEdits(d.row.content, d.engine, { items: [{ section_key: "strategy", item_id: d.items("strategy")[0].id, text: "My own plan." }], remove: [{ section_key: "workload", item_id: d.items("workload")[0].id }] });
  assert.deepEqual(out.errors, []); assert.equal(out.content.sections.find(s => s.key === "strategy").items[0].label, "coach");
});
await check("pain, an injury or a minor: no training is suggested at all", () => {
  for (const [profile, more] of [[person, { readiness: [{ readiness_date: "2027-01-01", pain_present: true, pain_severity: 2 }] }], [person, { painReport: "2026-12-30" }], [{ ...person, injury_history: "Left knee, last month" }, {}], [{ ...person, age: 16 }, {}]]) {
    const d = make(profile, { activities: runs, ...more });
    assert.equal(d.intake.blocked, true); assert.equal(d.engine.phase.value, null); assert.equal(d.engine.runs_per_week.min, null); assert.equal(d.engine.weekly_km.min, null);
    for (const k of ["strategy", "phase", "workload", "first_week"]) assert.ok(d.items(k).every(i => i.label === "unavailable"), k);
    assert.ok(d.intake.topics.some(t => t.key === "approach" && !t.known));
  }
  assert.match(make({ ...person, injury_history: "Left knee, last month" }).text("lifestyle"), /in their words: "Left knee, last month"/);
});
await check("what is not known is asked, never filled in", () => {
  const d = make({ primary_sport: "Running" });
  const keys = d.intake.missing.map(m => m.key); for (const k of ["injury", "volume", "days", "goal", "experience", "age", "strength"]) assert.ok(keys.includes(k), k);
  assert.match(d.text("background"), /Current goal: Unavailable/); assert.equal(d.engine.weekly_km.min, null, "no distance without recorded runs");
  const asked = make(person, { consultation: { answers: { injury_history: "None", strength_history: "Gym twice a week" } } });
  assert.ok(!asked.intake.missing.some(m => m.key === "injury" || m.key === "strength"), "the consultation closes a question");
});
await check("the athlete never reads the questions, warnings or sign-up notes about the draft", () => {
  const d = make({ ...person, injury_history: "Left knee" }, { activities: runs });
  assert.ok(coachView(d.row).intake.flags.length); assert.equal(athleteView(d.row, "C"), null);
  const seen = JSON.stringify(athleteView({ ...d.row, status: "published", version_no: 1 }, "C")); assert.doesNotMatch(seen, /intake|"flags"|clear up/);
  assert.doesNotMatch(JSON.stringify(make(person, { activities: runs }).draft), /diagnos|—/);
});

/* ── written by itself, once ── */
const ATH = "5a000000-0000-4000-8000-000000000005", COACH = "11111111-1111-4111-8111-111111111111";
function endpoint({ profile = { ...person, onboarding_complete: true }, rows = [], engineInput, periods = [{ source: "whop", source_ref: "mem:pay", price_cents: 223888, period_start: "2027-01-05" }] } = {}) {
  const saved = rows.slice();
  const h = makeAssessmentHandler({
    sbRead: async p => p.startsWith("coaching_enrollments") ? { ok: true, rows: periods } : p.startsWith("coach_athlete_assignments") ? { ok: true, rows: [] } : p.startsWith("athlete_assessments") ? { ok: true, rows: saved.slice() } : p.startsWith("profiles") ? { ok: true, rows: [profile] } : { ok: true, rows: p.startsWith("activities") ? runs : [] },
    sbWrite: async (p, m, b) => { assert.equal(p, "athlete_assessments"); assert.equal(m, "POST"); if (saved.some(r => r.status === "draft")) return { ok: false, status: 409, rows: [] }; const r = { id: "d1", created_at: now.toISOString(), ...b }; saved.push(r); return { ok: true, rows: [r] }; },
    fetchImpl: async () => { throw new Error("the first draft never calls AI"); }, getAiKey: () => "key", requireAiConsent: async () => ({ allowed: true }), now: () => now,
    loadEngineInput: engineInput || (async () => ({ profile, activities: runs, readiness: [], painReport: null, paceSource: null, today }))
  });
  return { h, saved };
}
await check("the first draft is written once, without AI, for the athlete's coach", async () => {
  const { h, saved } = endpoint(), made = await h.prepare({ athleteId: ATH, coachId: COACH });
  assert.equal(made.created, true); assert.equal(saved.length, 1); assert.equal(saved[0].coach_id, COACH); assert.equal(saved[0].status, "draft"); assert.equal(saved[0].gen_count, 0, "the coach keeps all three AI tries"); assert.equal(saved[0].generation.ai_used, false);
  assert.equal((await h.prepare({ athleteId: ATH, coachId: COACH })).reason, "exists");
});
await check("no draft before onboarding is finished, over an older report, or when the record cannot be read", async () => {
  assert.equal((await endpoint({ profile: { ...person, onboarding_complete: false } }).h.prepare({ athleteId: ATH })).reason, "onboarding");
  assert.equal((await endpoint({ rows: [{ status: "published" }] }).h.prepare({ athleteId: ATH })).created, false);
  const broken = endpoint({ engineInput: async () => null }); assert.equal((await broken.h.prepare({ athleteId: ATH })).created, false); assert.equal(broken.saved.length, 0);
});

await check("no draft for someone new before their payment is confirmed", async () => {
  for (const periods of [[], [{ source: "whop", source_ref: "mem:trial", price_cents: 223888, period_start: "2027-01-05" }]]) {
    const x = endpoint({ periods }); assert.equal((await x.h.prepare({ athleteId: ATH, coachId: COACH })).reason, "unpaid"); assert.equal(x.saved.length, 0);
  }
});

/* ── the queue ── */
const base = (over = {}) => ({ athlete: { id: ATH, onboarding_complete: true, created_at: ago(5) }, assignment: { coach_id: COACH, assigned_at: ago(2) }, enrollment: { id: "e", tier: "coaching", billing_period: "monthly", period_start: "2026-12-31", period_end: "2027-01-30", status: "active", renewal_status: "upcoming" }, firstEnrollmentStart: "2026-12-31", sessions: [], executions: [], readiness: [], activities: [], messages: [], assessments: [], ...over });
const rulesOf = c => evaluateAthlete(c, { now: now.toISOString() }).candidates, has = (c, k) => rulesOf(c).find(x => x.rule_key === k);
await check("a new athlete waits for an assessment, then the coach has one to review, then neither", () => {
  assert.ok(has(base(), "assessment_due")); const r = has(base({ assessments: [{ id: "d1", status: "draft" }] }), "assessment_review"); assert.ok(r); assert.equal(r.priority, "high");
  for (const c of [base({ assessments: [{ id: "p", status: "published" }] }), base({ assessments: null }), base({ athlete: { id: ATH, onboarding_complete: false } }), base({ firstEnrollmentStart: "2026-11-01", enrollment: { ...base().enrollment, period_start: "2026-12-01" } })]) assert.ok(!has(c, "assessment_due") && !has(c, "assessment_review"));
});
const s = (id, date, more = {}) => ({ id, session_date: date, title: "Easy Run", session_type: "Foundation", duration_minutes: 40, target_rpe: "3-4", status: "planned", ...more });
await check("drafts wait for approval until they are published, and only from today on", () => {
  assert.match(has(base({ sessions: [s("a", "2027-01-04", { coach_draft: true }), s("b", "2027-01-06", { coach_draft: true })] }), "drafts_waiting").reason, /^2 draft workouts/);
  assert.ok(!has(base({ sessions: [s("a", "2027-01-04"), s("b", "2026-12-30", { coach_draft: true })] }), "drafts_waiting"));
});
await check("training to adjust: only when a planned workout would change, and never on a break", () => {
  const hard = s("h", "2027-01-05", { title: "Threshold", session_type: "Threshold", duration_minutes: 50, target_rpe: "7" }), hurt = { readiness: [{ readiness_date: "2027-01-01", pain_present: true, energy: 6 }] };
  assert.equal(has(base({ sessions: [hard], ...hurt }), "plan_adjustment").priority, "high"); assert.ok(!has(base({ sessions: [s("e", "2027-01-05", { duration_minutes: 30 })], ...hurt }), "plan_adjustment"));
  assert.ok(!has(base({ sessions: [hard], ...hurt, breaks: [{ starts_on: "2027-01-01", ends_on: "2027-01-08", kind: "injury" }] }), "plan_adjustment"));
});
await check("each kind of work has its own group, and every athlete appears once", () => {
  for (const [r, g] of [["assessment_due", "assessment"], ["assessment_review", "assessment"], ["drafts_waiting", "drafts"], ["plan_adjustment", "adjust"], ["unreviewed_reports", "review"], ["unanswered_message", "reply"]]) { assert.equal(groupOf(r), g); assert.ok(QUEUE_GROUPS.some(x => x.key === g)); }
  const act = k => ({ id: k, athlete_id: ATH, rule_key: k, priority: "medium", status: "open", detected_at: now.toISOString(), reason: k });
  const q = buildQueue({ today, athletes: [{ id: ATH, name: "T", facts: { coached: true }, can_write: true, is_mine: true }], actions: ["assessment_review", "drafts_waiting", "plan_adjustment"].map(act) });
  assert.equal(q.now.length, 1); assert.deepEqual(q.now[0].groups.sort(), ["adjust", "assessment", "drafts", "onboarding"]); assert.equal(q.now[0].situation.key, "adjust");
});
await check("saving a draft plan asks for the coach's word on every open warning, and keeps it on record", () => {
  const src = readFileSync(new URL("../api/providers/index.js", import.meta.url), "utf8"), at = src.indexOf("needs_clearance: true"), save = src.indexOf("plan = { items: draft.sessions.map");
  assert.ok(at > 0 && at < save); assert.ok(src.slice(at, save).includes("plan_draft_cleared"));
});
console.log(`intake-assessment: ${n} checks passed`);
