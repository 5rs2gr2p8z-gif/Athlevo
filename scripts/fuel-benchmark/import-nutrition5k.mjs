/*
 * Prepares a small first benchmark from Nutrition5k (Google Research, CC BY 4.0,
 * https://github.com/google-research-datasets/Nutrition5k). Real cafeteria plates from California with
 * the mass of every ingredient recorded and nutrition from the USDA database. No Filipino food.
 *
 *   node scripts/fuel-benchmark/import-nutrition5k.mjs [--count 40]
 *   node scripts/fuel-benchmark/run.mjs --photos scripts/fuel-benchmark/photos/nutrition5k
 *
 * Plates come from the dataset's own test split, in an order fixed by a hash of the plate id, so nobody
 * picks them. A plate is used only if it is a real meal (at least 3 ingredients, 150 g and 150 kcal) and
 * its recorded calories agree with its own macros within 20%, because the dataset has some entry errors.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, existsSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const BASE = "https://storage.googleapis.com/nutrition5k_dataset/nutrition5k_dataset/";
const at = process.argv.indexOf("--count");
const count = at < 0 ? 40 : Number(process.argv[at + 1]);
const out = join(dirname(fileURLToPath(import.meta.url)), "photos", "nutrition5k");
mkdirSync(out, { recursive: true });
const get = async path => { const r = await fetch(BASE + path); if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`); return r; };

const split = new Set((await (await get("dish_ids/splits/depth_test_ids.txt")).text()).split(/\s+/).filter(Boolean));
const plates = [];
for (const cafe of ["cafe1", "cafe2"]) {
  for (const line of (await (await get(`metadata/dish_metadata_${cafe}.csv`)).text()).split("\n")) {
    const c = line.trim().split(",");
    if (!split.has(c[0])) continue;
    const [calories, grams, fat_g, carbs_g, protein_g] = c.slice(1, 6).map(Number);
    const items = [];
    for (let i = 6; i + 6 < c.length; i += 7) items.push({ name: c[i + 1], grams: Number(c[i + 2]), calories: Number(c[i + 3]) });
    const fromMacros = 4 * carbs_g + 4 * protein_g + 9 * fat_g;
    if (items.length < 3 || grams < 150 || calories < 150 || Math.abs(fromMacros - calories) > calories * 0.2) continue;
    const main = items.reduce((a, b) => (b.calories > a.calories ? b : a)).name.toLowerCase();
    const r = v => Math.round(v * 10) / 10;
    plates.push({ photo: `${c[0]}.jpg`, dish: main, names: [main, main.replace(/s$/, "")], note: "",
      actual: { grams: r(grams), calories: r(calories), carbs_g: r(carbs_g), protein_g: r(protein_g), fat_g: r(fat_g) },
      ingredients: items.map(i => `${i.name} ${Math.round(i.grams)} g`) });
  }
}
const order = p => createHash("sha256").update(p.photo).digest("hex");
plates.sort((a, b) => order(a).localeCompare(order(b)));
const chosen = plates.slice(0, count);
for (const p of chosen) {
  const jpg = join(out, p.photo), png = jpg.replace(/jpg$/, "png");
  if (existsSync(jpg)) continue;
  writeFileSync(png, Buffer.from(await (await get(`imagery/realsense_overhead/${p.photo.replace(".jpg", "")}/rgb.png`)).arrayBuffer()));
  execFileSync("sips", ["-s", "format", "jpeg", "-s", "formatOptions", "82", png, "--out", jpg], { stdio: "ignore" }); // JPEG, as the app sends
  unlinkSync(png);
}
writeFileSync(join(out, "plates.json"), JSON.stringify(chosen, null, 1));
console.log(`${chosen.length} plates of ${plates.length} eligible (${split.size} in the test split), in ${out}`);
