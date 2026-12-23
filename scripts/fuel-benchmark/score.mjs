/* Scoring for the Fuel model comparison. No network, no files. */

const sum = (items, key) => items.reduce((s, i) => s + (Number(i[key]) || 0), 0);
export function percentile(list, p) {
  if (!list.length) return null;
  const s = [...list].sort((a, b) => a - b), at = (s.length - 1) * p, lo = Math.floor(at);
  return s[lo] + (s[Math.ceil(at)] - s[lo]) * (at - lo);
}

/* One answer against the weighed plate. Errors are fractions of the real figure; null when that is 0. */
export function scorePlate(estimate, plate, dish) {
  const items = estimate?.items || [];
  if (!estimate?.is_food_photo || !items.length) return { usable: false };
  const said = [estimate.meal_name, ...items.map(i => i.name)].join(" | ").toLowerCase();
  const err = key => (plate.actual[key] > 0 ? (sum(items, key) - plate.actual[key]) / plate.actual[key] : null);
  return { usable: true, named: dish.names.some(n => said.includes(n.toLowerCase())), calories: err("calories"), carbs_g: err("carbs_g"), protein_g: err("protein_g"), fat_g: err("fat_g") };
}

export function summarize(results) {
  const groups = new Map();
  for (const r of results) {
    const k = `${r.model}|${r.with_note ? "with note" : "photo only"}`;
    groups.set(k, [...(groups.get(k) || []), r]);
  }
  return [...groups].map(([k, rows]) => {
    const [model, input] = k.split("|"), ok = rows.filter(r => r.score?.usable);
    const errors = key => ok.map(r => r.score[key]).filter(v => v !== null && v !== undefined);
    const mid = key => percentile(errors(key).map(Math.abs), 0.5);
    const s = {
      model, input, plates: rows.length, named: ok.length ? ok.filter(r => r.score.named).length / ok.length : null,
      calorie_error: mid("calories"), calorie_error_p90: percentile(errors("calories").map(Math.abs), 0.9), calorie_bias: percentile(errors("calories"), 0.5),
      carb_error: mid("carbs_g"), protein_error: mid("protein_g"), fat_error: mid("fat_g"),
      failed: (rows.length - ok.length) / rows.length,
      seconds: percentile(rows.map(r => r.ms / 1000), 0.5), seconds_p90: percentile(rows.map(r => r.ms / 1000), 0.9),
      usd_per_scan: sum(rows, "cost_micros") / 1e6 / rows.length
    };
    s.passes = s.named >= 0.85 && s.calorie_error !== null && s.calorie_error <= 0.3 && s.carb_error !== null && s.carb_error <= 0.3 && s.failed < 0.03;
    return s;
  }).sort((a, b) => a.input.localeCompare(b.input) || (a.calorie_error ?? 9) - (b.calorie_error ?? 9));
}
