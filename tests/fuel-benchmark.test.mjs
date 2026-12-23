/**
 * Fuel model comparison: scoring, and that it never sends anything unless told to.
 * Run: node tests/fuel-benchmark.test.mjs
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scorePlate, summarize } from "../scripts/fuel-benchmark/score.mjs";

const dish = { names: ["adobo"] };
const plate = { actual: { calories: 600, carbs_g: 50, protein_g: 40, fat_g: 0 } };
const est = (cal, name = "Chicken Adobo") => ({ is_food_photo: true, meal_name: name, items: [{ name: "Rice", calories: 200, carbs_g: 50, protein_g: 4, fat_g: 0 }, { name: "Meat", calories: cal - 200, carbs_g: 0, protein_g: 36, fat_g: 20 }] });
const s = scorePlate(est(450), plate, dish);
assert.deepEqual([s.usable, s.named, s.calories, s.carbs_g, s.fat_g], [true, true, -0.25, 0, null]);
assert.equal(scorePlate(est(600, "Stew"), plate, dish).named, false);
assert.equal(scorePlate({ is_food_photo: false, items: [] }, plate, dish).usable, false);
assert.equal(scorePlate(null, plate, dish).usable, false);
const row = (score, extra) => ({ model: "m", with_note: true, ms: 2000, cost_micros: 5000, score, ...extra });
const good = summarize(Array.from({ length: 40 }, () => row(s)))[0];
assert.deepEqual([good.passes, good.calorie_bias, good.usd_per_scan, good.seconds], [true, -0.25, 0.005, 2]);
assert.equal(summarize([...Array.from({ length: 20 }, () => row(s)), row({ usable: false })])[0].passes, false, "failures count against a model");
console.log("PASS — scoring");

const dir = mkdtempSync(join(tmpdir(), "fuel-bench-"));
try {
  writeFileSync(join(dir, "a.jpg"), "x");
  writeFileSync(join(dir, "plates.json"), JSON.stringify([{ photo: "a.jpg", dish: "chicken-adobo", note: "one cup of rice", ...plate }]));
  const guard = join(dir, "guard.mjs");
  writeFileSync(guard, `globalThis.fetch = async (u) => { console.log("SENT " + new URL(u).host); return { ok: true, json: async () => ({ output_text: JSON.stringify(${JSON.stringify({ ...est(600), items: est(600).items.map(i => ({ quantity: 1, unit: "cup", estimated_grams: 100, confidence: "low", ...i })), assumptions: [], uncertainties: [] })}), usage: { input_tokens: 2000, output_tokens: 1000 } }) }; };`);
  const run = (...a) => spawnSync(process.execPath, ["--import", guard, "scripts/fuel-benchmark/run.mjs", "--photos", dir, ...a], { encoding: "utf8", env: { PATH: process.env.PATH, OPENAI_API_KEY: "SECRETKEY" } });
  let r = run();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Nothing was sent/); assert.doesNotMatch(r.stdout, /^SENT/m);
  console.log("PASS — without --run nothing is sent");
  r = run("--run", "--models", "gpt-5.5", "--max-usd", "0.01");
  assert.match(r.stdout, /Stopped at the spending limit/); assert.doesNotMatch(r.stdout, /^SENT/m);
  console.log("PASS — the spending limit stops it before the request that would pass it");
  r = run("--run", "--models", "gpt-5.5,claude-haiku-5-5");
  assert.equal((r.stdout.match(/^SENT/gm) || []).length, 2, r.stdout + r.stderr);
  assert.match(r.stdout, /ANTHROPIC_API_KEY is not set/); assert.doesNotMatch(r.stdout + r.stderr, /SECRETKEY/);
  const saved = JSON.parse(readFileSync(join(dir, "results.json"), "utf8"));
  assert.equal(saved.length, 2); assert.equal(saved[0].cost_micros, 40000); assert.equal(saved[0].score.named, true);
  r = run("--run", "--models", "gpt-5.5"); assert.doesNotMatch(r.stdout, /^SENT/m);
  console.log("PASS — sends each plate with and without its note, records cost, and does not repeat finished work");
  assert.match(readFileSync(".gitignore", "utf8"), /scripts\/fuel-benchmark\/photos\//);
  if (existsSync(".vercelignore")) assert.match(readFileSync(".vercelignore", "utf8"), /^scripts\/fuel-benchmark\/$/m);
  console.log("PASS — photos are never committed or deployed");
} finally { rmSync(dir, { recursive: true, force: true }); }
