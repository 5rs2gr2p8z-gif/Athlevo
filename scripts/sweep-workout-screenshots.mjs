#!/usr/bin/env node
/*
 * Orphan sweep for private workout screenshots (Package E).
 *
 * Normal cleanup happens on its own:
 *   · removing or replacing a screenshot deletes the old file when the report is saved;
 *   · a report that fails to save removes the files uploaded for it;
 *   · deleting an account deletes the athlete's whole folder.
 * This sweep catches what is left over anyway (a report row deleted directly, a phone that lost
 * connection between upload and save): files in the bucket that no report points to.
 *
 * Dry run by default: it only lists what it would delete.
 *   SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… node scripts/sweep-workout-screenshots.mjs
 *   … node scripts/sweep-workout-screenshots.mjs --delete     (actually delete)
 * Files younger than one day are never touched, so an upload in progress is never removed.
 * Run against staging first. Running it against production is a production change: get approval.
 */
import { deleteScreenshots, SCREENSHOT_BUCKET } from "../lib/server/workoutScreenshots.js";

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
const apply = process.argv.includes("--delete");
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

if (!url || !key) {
  console.error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
  process.exit(1);
}

const headers = { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" };

async function list(prefix) {
  const out = [];
  for (let offset = 0; ; offset += 1000) {
    const r = await fetch(`${url}/storage/v1/object/list/${SCREENSHOT_BUCKET}`, {
      method: "POST", headers, body: JSON.stringify({ prefix, limit: 1000, offset })
    });
    if (!r.ok) throw new Error(`list ${prefix || "/"} failed: ${r.status}`);
    const rows = await r.json();
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}

async function referencedPaths() {
  const referenced = new Set();
  for (let offset = 0; ; offset += 1000) {
    const r = await fetch(
      `${url}/rest/v1/workout_execution_records?select=screenshot_paths&screenshot_paths=neq.{}&limit=1000&offset=${offset}`,
      { headers }
    );
    if (!r.ok) throw new Error(`reading reports failed: ${r.status}`);
    const rows = await r.json();
    rows.forEach(row => (row.screenshot_paths || []).forEach(path => referenced.add(path)));
    if (rows.length < 1000) return referenced;
  }
}

const referenced = await referencedPaths();
const now = Date.now();
const orphans = [];
let total = 0;

for (const athlete of await list("")) {
  if (!athlete.name || athlete.id) continue;
  for (const workout of await list(`${athlete.name}/`)) {
    if (!workout.name || workout.id) continue;
    for (const file of await list(`${athlete.name}/${workout.name}/`)) {
      if (!file.id) continue;
      total += 1;
      const path = `${athlete.name}/${workout.name}/${file.name}`;
      const created = Date.parse(file.created_at || "") || now;
      if (!referenced.has(path) && now - created > ONE_DAY_MS) orphans.push(path);
    }
  }
}

console.log(`${total} screenshot file(s), ${referenced.size} referenced by reports, ${orphans.length} orphan(s) older than a day.`);
orphans.forEach(path => console.log(`  ${path}`));

if (!apply) {
  console.log(orphans.length ? "Dry run. Re-run with --delete to remove them." : "Nothing to remove.");
  process.exit(0);
}

let failedBatches = 0;
for (let i = 0; i < orphans.length; i += 100) {
  const result = await deleteScreenshots(url, key, orphans.slice(i, i + 100));
  if (!result.ok) failedBatches += 1;
}
console.log(failedBatches ? `Done with ${failedBatches} failed batch(es); re-run to retry.` : `Deleted ${orphans.length} orphan(s).`);
process.exit(failedBatches ? 1 : 0);
