/*
 * Coach workout library — pure input handling. Rows belong to ONE coach
 * (coach_id); the endpoint always scopes by the authenticated coach and never
 * trusts an id sent by the client.
 */
import { SW } from "./structuredWorkout.js";
import { ST } from "./strengthWorkout.js";

function text(value, max) {
  if (value == null) return "";
  const cleaned = String(value).replace(/[\u0000-\u001f]/g, " ").trim();
  return cleaned.slice(0, max);
}

export function sanitizeLibraryItem(input) {
  const raw = input && typeof input === "object" ? input : {};
  const name = text(raw.name, 120);
  if (!name) return { ok: false, error: "Give the workout a name." };
  if (raw.strength != null) {
    const strength = ST.validate(raw.strength);
    if (!strength.ok) return { ok: false, error: strength.error };
    return {
      ok: true,
      value: {
        name,
        folder: text(raw.folder, 80) || null,
        sport: "strength",
        structure: null,
        strength: strength.value,
        summary: { duration_minutes: ST.estimateMinutes(strength.value), exercises: strength.value.exercises.length, sets: ST.totalSets(strength.value) },
        notes: text(raw.notes, 600) || null
      }
    };
  }
  const structure = SW.validate(raw.structure);
  if (!structure.ok) return { ok: false, error: structure.error };
  const resolved = SW.resolve(structure.value, null);
  return {
    ok: true,
    value: {
      name,
      folder: text(raw.folder, 80) || null,
      sport: "run",
      structure: structure.value,
      summary: {
        duration_minutes: resolved.totals.durationMinutes,
        steps: resolved.steps.length
      },
      notes: text(raw.notes, 600) || null
    }
  };
}

export function shapeLibraryRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    name: text(row.name, 120),
    folder: row.folder ? text(row.folder, 80) : null,
    sport: row.sport === "strength" ? "strength" : "run",
    structure: row.structure && typeof row.structure === "object" ? row.structure : null,
    strength: row.strength && typeof row.strength === "object" ? row.strength : null,
    summary: row.summary && typeof row.summary === "object" ? row.summary : null,
    notes: row.notes ? text(row.notes, 600) : null,
    updated_at: row.updated_at || null
  };
}

// Recent strength sessions, newest first, each programme once (a repeated week lists as one session).
export function shapeRecentStrength(rows, max = 8) {
  const seen = new Set(), out = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const checked = row && row.strength ? ST.validate(row.strength) : { ok: false };
    if (!checked.ok) continue;
    const name = text(row.title, 120) || "Strength";
    const same = name.toLowerCase() + "|" + checked.value.exercises.map(e => ST.toLines({ exercises: [e] })[0]).join("|");
    if (seen.has(same)) continue;
    seen.add(same);
    out.push({ id: String(row.id), name, date: String(row.session_date || "").slice(0, 10), notes: row.notes ? text(row.notes, 1200) : null, strength: checked.value });
    if (out.length >= max) break;
  }
  return out;
}

// A saved workout as the input for one day of a plan (validated again before it is stored).
export function workoutInputFromTemplate(item, targetDate) {
  const input = {
    session_date: targetDate,
    title: item.name,
    session_type: item.sport === "strength" ? "Strength" : "Run",
    sport: item.sport,
    notes: item.notes
  };
  if (item.strength) input.strength = item.strength;
  else input.structure = item.structure;
  return input;
}
