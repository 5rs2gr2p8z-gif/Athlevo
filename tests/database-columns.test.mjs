/*
 * Every table and column the app reads must exist in production.
 * The database refuses a whole read when one column is unknown, and the app then sees "nothing found": that is how
 * athletes were shown the wrong coach (January 2, 2027). fixtures/production-columns.json lists the live columns;
 * update it after a migration is applied in production, not before.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), ".."), LIVE = JSON.parse(readFileSync(join(ROOT, "tests/fixtures/production-columns.json"), "utf8"));
const T = new Map(Object.entries(LIVE).map(([t, c]) => [t, new Set(c.split(","))]));
// Written and tested, but waiting for the backup before the table is created. The code treats it as "not set up".
const WAITING = new Set(["coaching_progress_reviews"]);
// Asked for with a second read behind it (lib/server/engagement/endpoint.js, coachProfiles).
const GUARDED = new Set(["lib/server/engagement/endpoint.js profiles.profile_photo_url"]);
const NO_COLUMN = new Set(["select", "order", "limit", "offset", "on_conflict", "or", "and", "not", "columns"]);
const walk = d => readdirSync(d).flatMap(n => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : p.endsWith(".js") ? [p] : []; });
const parts = s => { const out = []; let depth = 0, c = ""; for (const ch of s) { if (ch === "(") depth++; if (ch === ")") depth--; if (ch === "," && !depth) { out.push(c); c = ""; } else c += ch; } return [...out, c]; };

export function scan(src) {
  const wrong = [], whole = src; let checked = 0;
  const line = i => src.slice(0, i).split("\n").length;
  // A list of columns kept in a constant of the same file, as text or as an array.
  const constant = name => { const m = new RegExp(`\\b${name}\\s*=\\s*(?:Object\\.freeze\\()?(?:(["'\`])([^"'\`]*)\\1|\\[([^\\]]*)\\])`).exec(whole); return m ? m[2] ?? [...m[3].matchAll(/["']([^"']+)["']/g)].map(x => x[1]).join(",") : ""; };
  const cols = (at, table, list) => { checked++; for (let c of parts(list)) { c = c.trim(); if (!c || c === "*" || /[($]/.test(c)) continue; c = c.split(":").at(-1).split("->")[0]; if (/^[a-z_0-9]+$/.test(c) && !T.get(table).has(c)) wrong.push(`${line(at)}: ${table}.${c}`); } };
  const query = (at, table, q) => {
    if (!T.has(table)) { if (/select=|=eq\./.test(q) && !WAITING.has(table)) wrong.push(`${line(at)}: no table ${table}`); return; }
    for (const p of q.replace(/\$\{[^}]*\}/g, "X").split("&")) {
      const k = p.split("=")[0], v = p.slice(k.length + 1);
      if (k === "select" || k === "on_conflict") cols(at, table, v); else if (k === "order") cols(at, table, v.split(",").map(x => x.split(".")[0]).join(",")); else if (!NO_COLUMN.has(k) && /^[a-z_0-9]+$/.test(k)) cols(at, table, k.split("->")[0]);
    }
  };
  src = src.replace(/select=\$\{([A-Za-z_]+)(?:\.join\([^)]*\))?\}/g, (m, n) => "select=" + constant(n));
  // Values are not columns. Inner ones first; line breaks stay, so the line numbers stay right.
  for (let was = ""; was !== src;) { was = src; src = src.replace(/\$\{[^{}]*\}/g, m => "X" + "\n".repeat(m.split("\n").length - 1)); }
  for (const m of src.matchAll(/['"`/]([a-z_0-9]+)\?([^`"'\s]*)/g)) if (m[2].includes("=")) query(m.index, m[1], m[2]);
  for (const m of src.matchAll(/['"]([a-z_0-9]+)['"]\s*,[^;\n]{0,160}?[`'"]\??([^`'"]*select=[^`'"]*)/g)) if (T.has(m[1])) query(m.index, m[1], m[2]);
  for (const m of src.matchAll(/\.from\(\s*['"]([a-z_0-9]+)['"]\s*\)([\s\S]{0,900})/g)) {
    const body = m[2].split(/;|\.from\(/)[0];
    if (!T.has(m[1])) { if (!WAITING.has(m[1])) wrong.push(`${line(m.index)}: no table ${m[1]}`); continue; }
    for (const x of body.matchAll(/\.select\(\s*(?:['"`]([^'"`]*)['"`]|([A-Za-z_]+))/g)) cols(m.index, m[1], (x[1] ?? constant(x[2])).replace(/\s/g, ""));
    for (const x of body.matchAll(/\.(?:eq|neq|gte|lte|gt|lt|in|is|order|not|like|ilike)\(\s*['"]([a-z_0-9]+)['"]/g)) cols(m.index, m[1], x[1]);
  }
  return { wrong, checked };
}

// The scan must see the mistakes it is here for.
assert.deepEqual(scan('sbRead(`profiles?id=eq.${id}&select=full_name,coaching_title`)').wrong, ["1: profiles.coaching_title"]);
assert.deepEqual(scan('const C = ["id", "nope"]; read(`activities?user_id=eq.${u}&select=${C.join(",")}`)').wrong, ["1: activities.nope"]);
assert.deepEqual(scan('c.from("training_sessions").select("id, wrong").eq("bad", 1)').wrong, ["1: training_sessions.wrong", "1: training_sessions.bad"]);
assert.deepEqual(scan('read("no_such_table?select=id")').wrong, ["1: no table no_such_table"]);

let checked = 0; const wrong = [];
for (const d of ["api", "lib", "js"]) for (const f of walk(join(ROOT, d))) { const r = scan(readFileSync(f, "utf8")); checked += r.checked; for (const w of r.wrong) if (!GUARDED.has(`${relative(ROOT, f)} ${w.replace(/^\d+: /, "")}`)) wrong.push(`${relative(ROOT, f)}:${w}`); }
assert.ok(checked > 1000, `only ${checked} reads were found: the scan no longer understands the code`);
assert.deepEqual(wrong, [], "read from production, but not there:\n" + wrong.join("\n"));
console.log(`database-columns: ${checked} checks, every table and column exists in production`);
