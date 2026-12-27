import assert from "node:assert/strict";
await import("../js/coachStudioRetention.js");
const { buildSeason, guessTemplate, templates } = globalThis.AthlevoStudioRetention;
const add = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
// Every template, start day and race distance: phases follow each other with no gap and no overlap, and the taper ends on race day.
for (const t of templates) for (let s = 0; s < 7; s++) for (let n = 0; n <= 410; n += t.race ? 1 : 410) {
  const start = add("2026-12-28", s), race = t.race ? add(start, n) : null, { phases, error } = buildSeason(t.key, start, race, "Race");
  assert.ok(!error, error); assert.equal(phases[0].starts_on, start); assert.ok(phases.length <= 12);
  phases.forEach((p, i) => { assert.ok(p.ends_on >= p.starts_on); if (i) assert.equal(p.starts_on, add(phases[i - 1].ends_on, 1)); assert.ok(p.focus && p.focus.length <= 240); });
  if (t.race) { const taper = phases.find(p => p.kind === "taper"); assert.equal(taper.ends_on, race); assert.equal(taper.milestones[0].date, race); assert.equal(phases.at(-1).kind, "recovery"); }
}
const kinds = r => r.phases.map(p => p.kind + ":" + Math.round((Date.parse(p.ends_on) - Date.parse(p.starts_on)) / 864e5 + 1));
assert.deepEqual(kinds(buildSeason("race_half", "2026-12-28", "2027-03-21")), ["base:28", "build:21", "peak:21", "taper:14", "recovery:7"].map(x => x), "twelve weeks to a half");
assert.ok(buildSeason("race_half", "2026-12-28", "").error); assert.ok(buildSeason("race_half", "2026-12-28", "2026-12-01").error); assert.ok(buildSeason("race_half", "2026-12-28", "2028-12-01").error);
const g = (race, goal, date = "2027-05-01") => guessTemplate({ race, goal, race_date: date }, "2026-12-27");
assert.deepEqual([g("Manila Half Marathon"), g("Tokyo Marathon"), g("City 10K"), g("21K run"), g("Old race", "", "2026-01-01"), g(null, "Return from injury", null), g(null, null, null)], ["race_half", "race_long", "race_short", "race_half", "fitness", "return", "fitness"]);
console.log("season-templates: all passed");
