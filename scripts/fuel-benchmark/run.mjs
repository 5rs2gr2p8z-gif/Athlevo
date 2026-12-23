/* Fuel model comparison. See README.md. Sends nothing unless --run is given. */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { VISION_MODELS, PROVIDER_KEYS, requestMealEstimate } from "../../lib/server/fuelVision.js";
import { AI_PRICES, costMicros, readUsage } from "../../lib/server/aiUsage.js";
import { normalizeAnalysis } from "../../lib/server/fuelSchema.js";
import { FUEL_ANALYSIS_INSTRUCTIONS, extractResponseText } from "../../lib/server/fuelEndpoint.js";
import { scorePlate, summarize } from "./score.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const arg = name => { const i = process.argv.indexOf("--" + name); return i < 0 ? null : process.argv[i + 1] || ""; };
const has = name => process.argv.includes("--" + name);
const stop = text => { console.error(text); process.exit(1); };

const photos = arg("photos") || join(here, "photos");
const resultsFile = join(photos, "results.json");
const dishes = Object.fromEntries(JSON.parse(readFileSync(join(here, "dishes.json"), "utf8")).dishes.map(d => [d.id, d]));
const models = (arg("models") || Object.keys(VISION_MODELS).join(",")).split(",").map(s => s.trim()).filter(Boolean);
for (const m of models) if (!VISION_MODELS[m]) stop(`Unknown model: ${m}. Known: ${Object.keys(VISION_MODELS).join(", ")}`);
const maxUsd = arg("max-usd") === null ? 10 : Number(arg("max-usd"));
if (!(maxUsd > 0)) stop("--max-usd must be a number above 0.");

const results = existsSync(resultsFile) ? JSON.parse(readFileSync(resultsFile, "utf8")) : [];
if (has("report")) { report(); process.exit(0); }

if (!existsSync(join(photos, "plates.json"))) stop(`No plates yet. Add photos and plates.json to ${photos} (see README.md).`);
const plates = JSON.parse(readFileSync(join(photos, "plates.json"), "utf8"));
const TYPES = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
for (const p of plates) {
  p.mime = TYPES[String(p.photo).split(".").pop().toLowerCase()];
  if (basename(String(p.photo)) !== p.photo || !p.mime || !existsSync(join(photos, p.photo))) stop(`Photo missing or not JPEG, PNG or WebP: ${p.photo}`);
  if (Array.isArray(p.names) && p.names.length) p.known = { names: p.names }; // public datasets carry their own names
  else if (dishes[p.dish]) p.known = dishes[p.dish];
  else stop(`${p.photo}: unknown dish "${p.dish}" (see dishes.json)`);
  for (const k of ["calories", "carbs_g", "protein_g", "fat_g"]) if (!(p.actual?.[k] >= 0)) stop(`${p.photo}: actual.${k} is missing`);
}

const id = j => [j.model, j.photo, j.with_note].join("|");
const done = new Set(results.filter(r => !r.error).map(id));
const jobs = [];
for (const p of plates) for (const model of models) for (const with_note of p.note ? [false, true] : [false]) {
  const job = { model, photo: p.photo, with_note, plate: p };
  if (!done.has(id(job))) jobs.push(job);
}
const guess = model => costMicros(model, { input: 2500, output: 1500 });
console.log(`${plates.length} plates, ${models.length} models, ${jobs.length} requests still to send.`);
for (const m of models) {
  const n = jobs.filter(j => j.model === m).length;
  console.log(`  ${m.padEnd(20)} ${String(n).padStart(4)} requests, about $${(n * guess(m) / 1e6).toFixed(2)}${process.env[PROVIDER_KEYS[VISION_MODELS[m]]] ? "" : `  (skipped: ${PROVIDER_KEYS[VISION_MODELS[m]]} is not set)`}`);
}
if (!has("run")) { console.log("Nothing was sent. Add --run to send the photos to these AI providers and pay for the requests."); process.exit(0); }

let spent = 0;
let stopped = false;
const queue = jobs.filter(j => process.env[PROVIDER_KEYS[VISION_MODELS[j.model]]]);
async function worker() {
  for (let j = queue.shift(); j && !stopped; j = queue.shift()) {
    const reserve = guess(j.model) * 2;
    if (spent + reserve > maxUsd * 1e6) { stopped = true; return; }
    spent += reserve; // held while the request runs, so parallel requests cannot pass the limit together
    const row = { model: j.model, photo: j.photo, dish: j.plate.dish, with_note: j.with_note, ms: 0, cost_micros: 0 };
    const t0 = Date.now();
    try {
      const data = await requestMealEstimate({
        apiKey: process.env[PROVIDER_KEYS[VISION_MODELS[j.model]]], model: j.model, instructions: FUEL_ANALYSIS_INSTRUCTIONS,
        note: j.with_note ? j.plate.note : "", mime: j.plate.mime, base64: readFileSync(join(photos, j.photo)).toString("base64"), timeoutMs: 60_000
      });
      row.ms = Date.now() - t0;
      row.cost_micros = costMicros(j.model, readUsage(data.usage));
      let estimate = null;
      try { estimate = normalizeAnalysis(JSON.parse(extractResponseText(data))); } catch { /* counted as unusable */ }
      row.estimate = estimate;
      row.score = scorePlate(estimate, j.plate, j.plate.known);
    } catch (e) {
      row.ms = Date.now() - t0;
      row.error = e.status ? `HTTP ${e.status}` : e.name === "AbortError" ? "timeout" : "network";
      row.score = { usable: false };
    }
    spent += (row.cost_micros || 0) - reserve;
    const at = results.findIndex(r => id(r) === id(row));
    if (at >= 0) results[at] = row; else results.push(row);
    writeFileSync(resultsFile, JSON.stringify(results, null, 1));
    console.log(`${row.model}  ${row.photo}${row.with_note ? " + note" : ""}  ${row.error || (row.ms / 1000).toFixed(1) + "s"}`);
  }
}
await Promise.all([worker(), worker(), worker()]);
if (stopped) console.log(`Stopped at the spending limit of $${maxUsd}.`);
console.log(`Spent about $${(spent / 1e6).toFixed(2)} in this run.`);
report();

function report() {
  const pct = v => (v === null ? "n/a" : Math.round(v * 100) + "%");
  console.table(summarize(results).map(s => ({
    model: s.model, input: s.input, plates: s.plates, "main food named": pct(s.named), "kcal error": pct(s.calorie_error), "kcal error (worst 10%)": pct(s.calorie_error_p90),
    bias: s.calorie_bias === null ? "n/a" : (s.calorie_bias > 0 ? "+" : "") + pct(s.calorie_bias), "carb error": pct(s.carb_error), failed: pct(s.failed),
    "seconds": s.seconds.toFixed(1), "US$ per scan": s.usd_per_scan.toFixed(4), passes: s.input === "with note" ? (s.passes ? "yes" : "no") : ""
  })));
  const n = new Set(results.map(r => r.photo)).size;
  if (n < 50) console.log(`Only ${n} plates: a first impression, not enough to choose a model.`);
}
