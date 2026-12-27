// The athlete's introduction: what the server builds it from, and what the app shows with and without an assessment.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildIntro } from "../lib/server/athleteIntro.js";
await import("data:text/javascript," + encodeURIComponent(readFileSync(new URL("../js/athleteIntro.js", import.meta.url), "utf8")));
const { chapters } = globalThis.AthlevoAthleteIntro;
let n = 0; const check = (name, fn) => { fn(); n += 1; console.log("PASS " + name); };

const today = "2026-12-27";
const base = {
  today, profile: { created_at: "2026-12-25T00:00:00Z", full_name: "Test Runner", goal: "Half marathon", target_race: "Spring Half", race_date: "2027-03-07", target_time: "1:55", weekly_distance: "20", experience_years: "2" },
  assignment: { coach_id: "c", assigned_at: "2026-12-26T01:00:00Z" }, coach: { full_name: "Coach Test", profile_photo_url: "javascript:alert(1)" },
  sessions: [
    { session_date: "2026-12-29", title: "Easy run", session_type: "Easy", purpose: "Settle into the routine." },
    { session_date: "2026-12-30", session_type: "Rest" }, { session_date: "2026-12-31", title: "Secret draft", coach_draft: true },
    { session_date: "2027-01-02", title: "Lower body", session_type: "Strength", purpose: "[{\"x\":1}]" }, { session_date: "2027-01-20", title: "Too far", session_type: "Easy" }
  ],
  enrollments: [{ period_start: "2026-12-26", status: "active" }],
  phases: [{ id: 1, name: "Base", kind: "base", focus: "Easy volume", starts_on: "2026-12-21", ends_on: "2027-01-17" }], reported: false, activities: false, messaged: true
};
const all = p => chapters(p).map(c => c.html).join("\n");

check("only the athlete's published first seven days are used; rest days, drafts and later weeks are not", () => {
  const i = buildIntro(base);
  assert.deepEqual(i.week.map(w => w.title), ["Easy run", "Lower body"]);
  assert.equal(i.week[1].purpose, null);
  assert.equal(i.is_new, true); assert.equal(i.coach.photo, null, "only https photos");
  assert.equal(i.phases[0].state, "current");
});
check("a past race date and an old assignment are not presented as new", () => {
  const i = buildIntro({ ...base, profile: { ...base.profile, race_date: "2026-01-01" }, assignment: { assigned_at: "2026-06-01T00:00:00Z" }, enrollments: [{ period_start: "2026-06-01", status: "active" }] });
  assert.equal(i.race_date, null); assert.equal(i.is_new, false);
});
check("the introduction is for newly coached athletes, not for everyone with a coach assigned", () => {
  const old = { ...base.profile, created_at: "2026-06-01T00:00:00Z" }, began = (d, status = "active") => [{ period_start: d, status }];
  const is = x => { const i = buildIntro({ ...base, ...x }); return [i.is_coached, i.is_new]; };
  assert.deepEqual(is({}), [true, true], "a new account on its first coaching period");
  assert.deepEqual(is({ enrollments: [] }), [false, false], "a free sign-up with a coach assigned automatically");
  assert.deepEqual(is({ profile: old, enrollments: [] }), [false, false], "an existing athlete assigned in bulk");
  assert.deepEqual(is({ profile: old, enrollments: began("2026-08-01"), reported: true }), [true, false], "coached for months");
  assert.deepEqual(is({ enrollments: [...began("2026-08-01", "ended"), ...began("2026-12-20")] }), [true, false], "a renewal is not a start");
  assert.deepEqual(is({ profile: old, enrollments: began("2026-12-20"), reported: true }), [true, false], "already training here");
  assert.deepEqual(is({ profile: old, enrollments: began("2026-12-20") }), [true, true], "an old free account that has just started coaching");
  assert.deepEqual(is({ enrollments: began("2026-12-20", "ended") }), [true, false], "coaching has ended");
});
check("without an assessment it says so, shows only what is known and never claims a coach's view", () => {
  const list = chapters({ assessment: null, intro: buildIntro(base) });
  assert.deepEqual(list.map(c => c.key), ["coach", "goal", "baseline", "pending", "roadmap", "week", "how"]);
  const html = list.map(c => c.html).join("");
  assert.match(html, /not published yet/); assert.match(html, /10 weeks/); assert.doesNotMatch(html, /Coach's assessment/);
  assert.match(html, /You have said hello/); assert.match(html, /data-ai="connect"/);
});
check("an athlete with no profile, plan or coach gets no invented content", () => {
  const list = chapters({ assessment: null, intro: buildIntro({ today, profile: null, assignment: null, sessions: [], phases: [] }) });
  assert.deepEqual(list.map(c => c.key), ["pending", "how"]);
  assert.doesNotMatch(list.map(c => c.html).join(""), /undefined|null|NaN/);
});
check("a published assessment fills the coach's chapters, and unavailable facts stay out", () => {
  const items = (key, ...list) => ({ key, title: key, items: list });
  const a = { coach_name: "Coach Test", score: { status: "valid", overall: 61 }, engine: { phase: { value: "base", label: "Base" }, runs_per_week: { min: 3, max: 4 }, weekly_km: { min: 25, max: 25 }, strength_sessions: {}, long_run_km: 12, milestones: [{ text: "Run 14 km comfortably", target_date: "2027-02-01" }] },
    sections: [items("background", { kind: "text", label: "coach", text: "Why it matters: a promise to my father." }), items("load", { kind: "stat", label: "measured", name: "Runs per week", value: 3 }),
      items("strengths", { kind: "text", label: "coach", text: "Relaxed form." }, { kind: "text", label: "ai", text: "Durability can grow." }), items("strategy", { kind: "text", label: "unavailable", text: "NOT SET" }),
      items("first_week", { kind: "text", label: "coach", text: "Finish every run wanting more." }), items("message", { kind: "text", label: "coach", text: "Glad you are here." })] };
  const list = chapters({ assessment: a, intro: buildIntro(base) }), html = list.map(c => c.html).join("");
  assert.deepEqual(list.map(c => c.key), ["coach", "goal", "baseline", "strengths", "approach", "roadmap", "week", "how"]);
  for (const t of ["a promise to my father", "Relaxed form", "Drafted with AI, reviewed by your coach", "3 to 4", "25 km", "Run 14 km", "Finish every run", "Glad you are here"]) assert.ok(html.includes(t), t);
  assert.ok(!html.includes("NOT SET"));
});
check("everything the athlete or coach typed is escaped", () => {
  const html = all({ assessment: { coach_name: "<b>x", sections: [{ key: "message", items: [{ kind: "text", label: "coach", text: "<script>1</script>" }] }] }, intro: buildIntro({ ...base, profile: { full_name: "<img", goal: "<svg onload=1>" } }) });
  assert.doesNotMatch(html, /<script|<svg|<img(?! class)/);
});
console.log(`\n${n} passed, 0 failed`);
