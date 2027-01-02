import assert from "node:assert/strict";
import {
  buildEvidence, buildDraft, emptyContentFrom, emptyEngine, validateAiOutput, applyAiToDraft, applyDraftEdits,
  publishBlockers, computeProgress, coachView, athleteView, dedupeActivities, sanitizeConsultationInput, missingConsultation,
  checkAiStatement, SECTIONS, MAX_GENERATIONS_PER_DAY
} from "../lib/server/assessmentReport.js";

let passed = 0;
function check(name, fn) { fn(); passed += 1; console.log("PASS " + name); }

const NOW = Date.parse("2026-12-12T10:00:00Z");
const MANILA = 8 * 3600000;
function run(dayOffset, km, { source = "intervals", hr = 145, hour = 6 } = {}) {
  const t = NOW - dayOffset * 86400000 - 4 * 3600000 + hour * 0; // keeps local date stable
  return { source, external_activity_id: `${source}-${dayOffset}-${km}-${hour}`, sport_type: "Run", activity_type: "Run", name: "Run", trainer: false,
    distance_meters: km * 1000, moving_time_seconds: km * 330, average_heartrate: hr, start_date: new Date(t - hour * 3600000).toISOString() };
}
function strengthSession(dayOffset) {
  return { source: "intervals", external_activity_id: `st-${dayOffset}`, sport_type: "WeightTraining", activity_type: "WeightTraining", name: "Gym", trainer: false,
    distance_meters: 0, moving_time_seconds: 3000, average_heartrate: null, start_date: new Date(NOW - dayOffset * 86400000).toISOString() };
}
const activities = [];
for (let d = 1; d <= 100; d += 1) { if (d % 7 !== 0) activities.push(run(d, d % 6 === 0 ? 20 : 8)); }
for (let d = 3; d <= 60; d += 9) activities.push(strengthSession(d));
// the same run also arrives from Strava a minute later with no HR (must not be double counted)
activities.push({ ...run(2, 8, { source: "strava", hr: null }), start_date: new Date(Date.parse(run(2, 8).start_date) + 60000).toISOString(), external_activity_id: "dup" });

const scoreRows = [
  { score_date: "2026-12-12", overall_score: 61, component_scores: { aerobic: 60, threshold: 45, speed: 45, durability: null, consistency: 100, level: 43 }, component_statuses: { aerobic: "valid", threshold: "valid", speed: "valid", durability: "Building", consistency: "valid", level: "valid" }, data_coverage: "Strong data", model_version: "athlevo-score-v1", change_from_previous: 0 },
  { score_date: "2026-10-01", overall_score: 63, component_scores: { aerobic: 62 }, component_statuses: { aerobic: "valid" }, data_coverage: "Developing", model_version: "athlevo-score-v1" },
  { score_date: "2026-07-16", overall_score: 77, component_scores: {}, component_statuses: {}, data_coverage: "Developing", model_version: "athlevo-score-v1" }
];
const profile = { primary_sport: "Running", experience_years: "4", age: 20, sex: "Male", height: "175", weight: "79", goal: "Marathon in sub 3:45", target_race: "Marathon", race_date: "2026-09-13", weekly_distance: "70", injury_history: "none" };
const races = [{ id: "r1", race_type: "official", race_date: "2026-10-17", distance_meters: 5013.45, duration_seconds: 1233, source: "strava" }];
const consultation = { answers: { goal_race: "Clark Marathon", goal_date: "2027-03-14", goal_time: "3:30", injury_history: "No injuries in 2026" }, free_notes: "", consulted_at: "2026-12-12" };

/* ─────────────── evidence ─────────────── */
check("duplicate activities from two sources count once, and the richer source wins", () => {
  const items = dedupeActivities(activities);
  const day2 = items.filter(i => i.isRun && i.day === new Date(NOW - 2 * 86400000 + MANILA).toISOString().slice(0, 10));
  assert.equal(day2.length, 1);
  assert.equal(day2[0].source, "intervals");
});
check("the Athlevo Score is copied from the latest stored snapshot, with date, model and stale flag", () => {
  const ev = buildEvidence({ profile, consultation, activities, raceResults: races, scoreRows, now: NOW });
  assert.equal(ev.score.status, "valid");
  assert.equal(ev.score.overall, 61);
  assert.equal(ev.score.snapshot_date, "2026-12-12");
  assert.equal(ev.score.model_version, "athlevo-score-v1");
  assert.equal(ev.score.stale, false);
  assert.equal(ev.score.first_valid.score, 77);
  assert.equal(ev.score.components.find(c => c.key === "durability").status, "building");
  assert.equal(ev.score.components.find(c => c.key === "durability").score, null);
});
check("an old snapshot is flagged stale, and no snapshot is Unavailable, never a made-up number", () => {
  const old = buildEvidence({ profile, consultation, activities, raceResults: races, scoreRows: [{ ...scoreRows[0], score_date: "2026-11-20" }], now: NOW });
  assert.equal(old.score.stale, true);
  assert.equal(old.score.age_days, 22);
  const none = buildEvidence({ profile, consultation, activities, raceResults: races, scoreRows: [], now: NOW });
  assert.equal(none.score.status, "unavailable");
  assert.equal(none.facts["ev.score.overall"], undefined);
});
check("a score that is still Building has no overall number", () => {
  const ev = buildEvidence({ profile, consultation, activities, scoreRows: [{ score_date: "2026-12-11", overall_score: null, component_scores: {}, component_statuses: {}, data_coverage: "Limited data", model_version: "athlevo-score-v1" }], now: NOW });
  assert.equal(ev.score.status, "building");
  assert.equal(ev.score.overall, null);
});
check("running figures come from de-duplicated activities and use full Manila weeks", () => {
  const ev = buildEvidence({ profile, consultation, activities, raceResults: races, scoreRows, now: NOW });
  assert.equal(ev.running.weeks.length, 12);
  assert.ok(ev.running.avg_weekly_km_4w > 30 && ev.running.avg_weekly_km_4w < 80);
  assert.equal(ev.running.longest_run_km_8w, 20);
  assert.ok(ev.running.avg_runs_per_week_4w <= 7);
  assert.ok(ev.facts["ev.run.avg_weekly_km_4w"].label === "measured");
});
check("a stale onboarding race date is flagged, and the consultation goal is kept separate", () => {
  const ev = buildEvidence({ profile, consultation, activities, raceResults: races, scoreRows, now: NOW });
  assert.equal(ev.profile_flags.race_in_past, true);
  assert.equal(ev.facts["ev.consult.goal_race"].label, "coach");
});
check("races become measured facts with distance, time and pace", () => {
  const ev = buildEvidence({ profile, consultation, activities, raceResults: races, scoreRows, now: NOW });
  assert.equal(ev.races[0].distance_label, "5K");
  assert.equal(ev.races[0].time, "20:33");
  assert.equal(ev.races[0].pace, "4:06/km");
});
check("missing consultation fields are listed, and blank fields are never filled in", () => {
  const missing = missingConsultation({ goal_race: "x" });
  assert.ok(missing.some(m => m.key === "sleep"));
  assert.ok(!missing.some(m => m.key === "goal_race"));
  const ev = buildEvidence({ profile, consultation: { answers: {} }, activities, scoreRows, now: NOW });
  assert.equal(ev.facts["ev.consult.sleep"], undefined);
  assert.ok(ev.consultation.missing.length >= 20);
});
check("consultation input is trimmed, length-limited and drops unknown fields and bad dates", () => {
  const r = sanitizeConsultationInput({ answers: { goal_race: "  Race  ", goal_date: "tomorrow", hacker: "x", sleep: "y".repeat(500) }, free_notes: "n".repeat(5000) });
  assert.equal(r.answers.goal_race, "Race");
  assert.equal(r.answers.goal_date, undefined);
  assert.equal(r.answers.hacker, undefined);
  assert.equal(r.answers.sleep.length, 120);
  assert.equal(r.free_notes.length, 4000);
});

/* ─────────────── deterministic draft ─────────────── */
const ev = buildEvidence({ profile, consultation, activities, raceResults: races, scoreRows, now: NOW });
check("the draft has every section, nothing reviewed, and the score block equals the stored snapshot", () => {
  const d = buildDraft(ev);
  assert.deepEqual(d.sections.map(s => s.key), SECTIONS.map(s => s.key));
  assert.ok(d.sections.every(s => s.reviewed === false));
  assert.equal(d.score.overall, 61);
});
check("without AI, missing information is marked Unavailable and nothing is invented", () => {
  const d = buildDraft(ev);
  const life = d.sections.find(s => s.key === "lifestyle").items;
  assert.ok(life.some(i => i.label === "unavailable" && /Sleep/.test(i.text)));
  assert.ok(life.some(i => i.label === "coach" && /No injuries in 2026/.test(i.text)));
  ["phase", "strategy", "workload", "milestones", "message"].forEach(k => assert.equal(d.sections.find(s => s.key === k).items[0].label, "unavailable"));
  assert.ok(d.sections.find(s => s.key === "fitness").items.some(i => i.label === "unavailable" && /Training paces/.test(i.text)));
});
check("every item carries a known label, and sign-up answers are never called measured", () => {
  const d = buildDraft(ev);
  const ok = new Set(["measured", "reported", "estimated", "coach", "ai", "unavailable"]);
  d.sections.forEach(s => s.items.filter(i => (i.evidence || []).length && i.evidence.every(e => e.startsWith("ev.profile."))).forEach(i => assert.notEqual(i.label, "measured", i.id)));
  d.sections.forEach(s => s.items.forEach(i => assert.ok(ok.has(i.label), `${s.key}:${i.id}`)));
});
check("a Building score is described as Building, never as a low number", () => {
  const e = buildEvidence({ profile, consultation, activities, scoreRows, now: NOW });
  const d = buildDraft(e);
  assert.ok(d.sections.find(s => s.key === "strengths").items.some(i => /Durability is still Building/.test(i.text)));
});

/* ─────────────── AI checks ─────────────── */
const goodAi = {
  sections: {
    endurance: [{ text: "Your longest run in the last 8 weeks was 20 km, which supports a steady aerobic base.", evidence: ["ev.run.longest_run_km_8w"] }],
    strategy: [{ text: "Build weekly distance gradually toward 70 km while keeping most runs easy.", evidence: ["ev.run.avg_weekly_km_4w"] }]
  },
  phase: "build",
  workload: { runs_per_week: { min: 5, max: 6 }, weekly_km: { min: 60, max: 70 }, strength_sessions: { min: 1, max: 2 }, long_run_km: 22 },
  milestones: [{ text: "Reach an average of 70 km per week.", metric: "weekly_km_avg", target: 70, target_date: "2027-02-01", evidence: ["ev.run.avg_weekly_km_4w"] }],
  coach_message_draft: "Good consistency over the last 12 weeks. Let us keep it steady."
};
check("good AI output passes and is labelled AI-assisted", () => {
  const v = validateAiOutput(goodAi, ev);
  assert.equal(v.rejected.length, 0, JSON.stringify(v.rejected));
  const d = buildDraft(ev);
  const eng = applyAiToDraft(d, v);
  assert.equal(eng.phase.value, "build");
  assert.deepEqual(eng.weekly_km, { min: 60, max: 70 });
  assert.equal(eng.milestones[0].label, "ai");
  assert.ok(d.sections.find(s => s.key === "endurance").items.some(i => i.label === "ai"));
  assert.ok(!d.sections.find(s => s.key === "strategy").items.some(i => i.label === "unavailable"));
});
check("AI text with a number that is not in the cited evidence is rejected", () => {
  const bad = { sections: { endurance: [{ text: "You ran 37 km last week.", evidence: ["ev.run.longest_run_km_8w"] }] } };
  const v = validateAiOutput(bad, ev);
  assert.equal(v.sections.endurance, undefined);
  assert.equal(v.rejected[0].reason, "number_not_in_evidence");
});
check("AI text without evidence ids, or citing unknown ids, is rejected", () => {
  assert.equal(checkAiStatement({ text: "Solid base.", evidence: [] }, ev).reason, "no_evidence");
  assert.equal(checkAiStatement({ text: "Solid base.", evidence: ["ev.made.up"] }, ev).reason, "unknown_evidence");
});
check("the AI cannot state or change a score", () => {
  const r = checkAiStatement({ text: "Your Athlevo Score should be 75 after this block.", evidence: ["ev.score.overall"] }, ev);
  assert.equal(r.ok, false);
  const ok = checkAiStatement({ text: "Your Athlevo Score is 61, held back by threshold work.", evidence: ["ev.score.overall"] }, ev);
  assert.equal(ok.ok, true);
});
check("medical diagnoses are rejected unless the coach already recorded the term", () => {
  assert.equal(checkAiStatement({ text: "This looks like plantar fasciitis.", evidence: ["ev.run.longest_run_km_8w"] }, ev).ok, false);
});
check("recommended ranges outside safe bounds are dropped, not clamped", () => {
  const v = validateAiOutput({ workload: { runs_per_week: { min: 5, max: 20 }, weekly_km: { min: 60, max: 200 }, strength_sessions: { min: 1, max: 2 }, long_run_km: 80 }, phase: "invented" }, ev);
  assert.equal(v.workload.runs_per_week, null);
  assert.equal(v.workload.weekly_km, null);
  assert.deepEqual(v.workload.strength_sessions, { min: 1, max: 2 });
  assert.equal(v.workload.long_run_km, null);
  assert.equal(v.phase, null);
  assert.ok(v.rejected.length >= 4);
});
check("non-JSON AI output is an error, not a draft", () => {
  assert.ok(validateAiOutput("nope", ev).error);
});

/* ─────────────── editing and publishing ─────────────── */
function aiDraft() {
  const d = buildDraft(ev);
  const eng = applyAiToDraft(d, validateAiOutput(goodAi, ev));
  return { content: emptyContentFrom(d), engine: eng };
}
check("coach edits turn AI text into a coach observation, and measured figures cannot be edited", () => {
  const { content, engine } = aiDraft();
  const ai = content.sections.find(s => s.key === "endurance").items.find(i => i.label === "ai");
  const r = applyDraftEdits(content, engine, { items: [{ section_key: "endurance", item_id: ai.id, text: "Aerobic base is solid." }] });
  assert.equal(r.errors.length, 0);
  const edited = r.content.sections.find(s => s.key === "endurance").items.find(i => i.id === ai.id);
  assert.equal(edited.label, "coach");
  const stat = content.sections.find(s => s.key === "load").items.find(i => i.kind === "stat");
  const bad = applyDraftEdits(content, engine, { items: [{ section_key: "load", item_id: stat.id, text: "999" }] });
  assert.ok(bad.errors.length);
});
check("the report cannot be published until every section is reviewed and the plan is confirmed", () => {
  const { content, engine } = aiDraft();
  assert.ok(publishBlockers(content, engine).length > 5);
  const all = applyDraftEdits(content, engine, { reviewed: content.sections.map(s => ({ section_key: s.key, reviewed: true })), engine: { confirmed: true } });
  assert.equal(publishBlockers(all.content, all.engine).length, 0, JSON.stringify(publishBlockers(all.content, all.engine)));
});
check("editing a section after review sends it back to unreviewed", () => {
  const { content, engine } = aiDraft();
  const r1 = applyDraftEdits(content, engine, { reviewed: content.sections.map(s => ({ section_key: s.key, reviewed: true })) });
  const r2 = applyDraftEdits(r1.content, r1.engine, { add: [{ section_key: "strategy", text: "Keep easy days easy." }] });
  assert.equal(r2.content.sections.find(s => s.key === "strategy").reviewed, false);
  assert.equal(r2.content.sections.find(s => s.key === "load").reviewed, true);
});
check("engine fields are validated: phase list, ranges and milestone metrics", () => {
  const { content, engine } = aiDraft();
  const r = applyDraftEdits(content, engine, { engine: { phase: "nonsense", runs_per_week: { min: 7, max: 3 }, long_run_km: 99 } });
  assert.equal(r.errors.length, 3);
  const ok = applyDraftEdits(content, engine, { engine: { phase: "base", runs_per_week: { min: 4, max: 5 }, milestones: [{ text: "Run 25 km", metric: "longest_run_km", target: 25, target_date: "2027-01-31" }] } });
  assert.equal(ok.errors.length, 0);
  assert.equal(ok.engine.phase.label, "Base");
  assert.equal(ok.engine.confirmed, false);
  assert.equal(ok.engine.milestones[0].label, "coach");
});
check("the coach message is coach-written and replaces the placeholder", () => {
  const { content, engine } = aiDraft();
  const r = applyDraftEdits(content, engine, { message: "Proud of the work. Let us build." });
  assert.equal(r.content.sections.find(s => s.key === "message").items[0].label, "coach");
});

/* ─────────────── baseline progress and viewers ─────────────── */
check("progress against the baseline is computed deterministically and checks milestones", () => {
  const baseline = { version_no: 1, published_at: "2026-12-12T10:00:00Z", evidence: ev, engine: { milestones: [{ text: "70 km per week", metric: "weekly_km_avg", target: 30, target_date: null }, { text: "Score 90", metric: "score_overall", target: 90 }] } };
  const later = buildEvidence({ profile, consultation, activities, raceResults: races, scoreRows: [{ ...scoreRows[0], score_date: "2027-02-01", overall_score: 66 }, ...scoreRows], now: Date.parse("2027-02-01T10:00:00Z") });
  const p = computeProgress(baseline, { evidence: later });
  assert.equal(p.score.from, 61);
  assert.equal(p.score.to, 66);
  assert.equal(p.score.change, 5);
  assert.equal(p.milestones[1].met, false);
  assert.equal(computeProgress(null, { evidence: later }), null);
});
check("the athlete view hides the evidence, consultation answers, generation record and evidence ids", () => {
  const { content, engine } = aiDraft();
  const row = { id: "a1", status: "published", version_no: 1, is_baseline: true, published_at: "2026-12-12T00:00:00Z", content, engine, evidence: ev, generation: { ai_used: true }, progress: null };
  const view = athleteView(row, "Coach Dean");
  const json = JSON.stringify(view);
  assert.ok(!json.includes("consult"), "no consultation keys");
  assert.ok(!json.includes("ev.run"), "no evidence ids");
  assert.ok(!("evidence" in view) && !("generation" in view));
  assert.equal(view.score.overall, 61);
  assert.equal(athleteView({ ...row, status: "draft" }), null);
});
check("the coach view carries notices but not the raw evidence", () => {
  const { content, engine } = aiDraft();
  const v = coachView({ id: "d1", status: "draft", content, engine, evidence: ev, generation: { mode: "ai", ai_used: true, notices: ["x"], rejected: [1, 2] } });
  assert.equal(v.generation.rejected_count, 2);
  assert.ok(!("evidence" in v));
  assert.ok(v.missing.length > 0);
});
check("the daily generation cap is three", () => { assert.equal(MAX_GENERATIONS_PER_DAY, 3); });

console.log(`\n${passed} assessment core checks passed`);
