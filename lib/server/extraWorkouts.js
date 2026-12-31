/*
 * A workout the coach did not plan: a run on a rest day, a swim on an empty day.
 *
 * It is stored as what it is, a completed activity, plus the athlete's report of it. No planned workout is
 * created or changed, a rest day stays a rest day, and plan compliance, which counts planned workouts only,
 * is untouched. No database change is needed:
 *   · activities                  one row with source "manual"; the app and the coach already show activities
 *   · workout_execution_records   the report (effort, feeling, pain, notes, screenshots), with no planned
 *                                 workout and linked to the activity. The report's own id is its identity
 *                                 everywhere (reviews, replies, the screenshots folder), so it stays the same
 *                                 report when a watch's activity takes the place of the typed one.
 * If a watch already sent the workout, the report is attached to that one. If the watch sends it later, the
 * typed entry is hidden (raw_data.superseded, as for every duplicate) and the report moves to the watch's
 * activity, so nothing is counted twice.
 */

export const EXTRA_SPORTS = Object.freeze({ run: "Run", ride: "Ride", swim: "Swim", strength: "Strength", walk: "Walk", other: "Workout" });
export const EXTRA_DAYS_BACK = 14;
const SPORT_TYPE = { run: "Run", ride: "Ride", swim: "Swim", strength: "WeightTraining", walk: "Walk", other: "Workout" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REST = new Set(["rest", "rest_day", "restday", "off", "day_off"]);
const enc = v => encodeURIComponent(String(v));
const n = v => { const x = Number(v); return v === null || v === undefined || v === "" || !Number.isFinite(x) ? null : x; };

export const isExtraReport = e => Boolean(e && !e.training_session_id && e.imported_activity_id);
export const isRestType = s => REST.has(String((s && s.session_type) || "").trim().toLowerCase().replace(/[\s-]+/g, "_"));

export function sportFamily(a) {
  const s = `${(a && a.sport_type) || ""} ${(a && a.activity_type) || ""}`.toLowerCase();
  if (/ride|bike|cycl/.test(s)) return "ride";
  if (/swim/.test(s)) return "swim";
  if (/weight|gym|strength|crossfit/.test(s)) return "strength";
  if (/walk|hike/.test(s)) return "walk";
  if (/run|jog/.test(s)) return "run";
  return "other";
}

/** The calendar day an activity belongs to. A typed entry knows its day; anything else is read in its own time zone. */
export function activityDay(a) {
  const typed = a && a.raw_data && a.raw_data.manual_day;
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(typed || ""))) return typed;
  const at = new Date((a && a.start_date) || "");
  if (Number.isNaN(at.getTime())) return null;
  const read = zone => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  try { return read((a.timezone && String(a.timezone).replace(/^\(.*?\)\s*/, "")) || "Asia/Manila"); } catch { return read("Asia/Manila"); }
}

/** What the athlete typed, checked. */
export function readExtraWorkout(body, todayKey) {
  const b = body || {}, bad = error => ({ ok: false, error });
  if (!UUID.test(String(b.id || ""))) return bad("Please close this and try again.");
  const day = String(b.date || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day + "T00:00:00Z"))) return bad("Choose a day.");
  // One day of room for athletes whose calendar is ahead of the server's.
  const age = Math.round((Date.parse(todayKey) - Date.parse(day)) / 86400000);
  if (age < -1) return bad("You can report a workout once you have done it.");
  if (age > EXTRA_DAYS_BACK) return bad(`You can report workouts from the last ${EXTRA_DAYS_BACK} days.`);
  if (!Object.hasOwn(EXTRA_SPORTS, String(b.sport || ""))) return bad("Choose what you did.");
  const minutes = n(b.actual_duration_minutes), km = n(b.actual_distance_km);
  if (minutes === null || minutes < 1 || minutes > 1440) return bad("Add how long it took, in minutes.");
  if (km !== null && (km < 0 || km > 1000)) return bad("Check the distance.");
  return { ok: true, value: { id: String(b.id).toLowerCase(), day, sport: String(b.sport), minutes: Math.round(minutes), km: km || null } };
}

/** The activity row for a workout no watch recorded. Noon UTC is the same calendar day almost everywhere. */
export function manualActivityRow(userId, w, hr = null) {
  const seconds = w.minutes * 60, meters = w.km ? Math.round(w.km * 1000) : null;
  return {
    id: w.id, user_id: userId, source: "manual", external_activity_id: w.id, name: EXTRA_SPORTS[w.sport],
    sport_type: SPORT_TYPE[w.sport], activity_type: SPORT_TYPE[w.sport], distance_meters: meters,
    moving_time_seconds: seconds, elapsed_time_seconds: seconds, average_speed_mps: meters ? Math.round((meters / seconds) * 1000) / 1000 : null,
    average_heartrate: hr, start_date: `${w.day}T12:00:00Z`, raw_data: { manual: true, manual_day: w.day }, updated_at: new Date().toISOString()
  };
}

/** Is this recorded activity the workout the athlete typed? Same day, same sport, and close in distance or time. */
export function isSameWorkout(typed, recorded) {
  if (!recorded || recorded.source === "manual" || (recorded.raw_data && recorded.raw_data.superseded)) return false;
  if (activityDay(typed) !== activityDay(recorded) || sportFamily(typed) !== sportFamily(recorded)) return false;
  const close = (a, b, share) => Math.abs(a - b) <= Math.max(a, b) * share;
  const da = n(typed.distance_meters), db = n(recorded.distance_meters);
  if (da > 0 && db > 0) return close(da, db, 0.15);
  const ta = n(typed.moving_time_seconds), tb = n(recorded.moving_time_seconds);
  return ta > 0 && tb > 0 && close(ta, tb, 0.25);
}

/** After a sync: which typed entries turned out to be recorded by a watch. Each recording is used once. */
export function typedEntriesNowRecorded(rows, used = new Set()) {
  const taken = new Set([...used].map(String)), out = [];
  for (const typed of (rows || []).filter(a => a.source === "manual" && !(a.raw_data && a.raw_data.superseded))) {
    const hit = (rows || []).find(r => !taken.has(String(r.id)) && isSameWorkout(typed, r));
    if (hit) { taken.add(String(hit.id)); out.push({ typed, recorded: hit }); }
  }
  return out;
}

/**
 * For coach lists: gives each unplanned report its own id where the workout's id would be, and a heading to show. The headings are
 * kept apart from the planned workouts on purpose: they must never be counted as planned.
 */
export function readableExtraReports(executions, activities) {
  const byId = new Map((activities || []).filter(a => a && a.id != null).map(a => [String(a.id), a])), headings = new Map();
  const list = (executions || []).filter(e => e && (e.training_session_id || isExtraReport(e))).map(e => {
    if (!isExtraReport(e)) return e;
    const id = String(e.id);
    headings.set(id, extraHeading(id, byId.get(String(e.imported_activity_id))));
    return { ...e, training_session_id: id, extra: true };
  });
  return { executions: list, headings };
}
export function extraHeading(id, a) {
  return { id, user_id: a && a.user_id, session_date: a ? activityDay(a) : null, title: `${EXTRA_SPORTS[sportFamily(a)]}, not in the plan`, session_type: null };
}

const sb = () => ({ url: process.env.SUPABASE_URL, headers: { apikey: process.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`, "Content-Type": "application/json" } });
async function call(path, options = {}) {
  const { url, headers } = sb();
  const r = await fetch(`${url}/rest/v1/${path}`, { ...options, headers: { ...headers, ...(options.headers || {}) } });
  if (!r.ok) throw new Error(`Database answered ${r.status}`);
  const t = await r.text();
  return t ? JSON.parse(t) : [];
}
const ACTIVITY = "id,user_id,source,external_activity_id,name,sport_type,activity_type,distance_meters,moving_time_seconds,average_heartrate,start_date,timezone,raw_data";
const around = (user, from, to) => call(`activities?user_id=eq.${enc(user)}&start_date=gte.${from}T00:00:00Z&start_date=lt.${to}T00:00:00Z&select=${ACTIVITY}&order=start_date.asc&limit=200`);
const shift = (key, d) => new Date(Date.parse(key + "T00:00:00Z") + d * 86400000).toISOString().slice(0, 10);

/** One unplanned report by its id, only when it belongs to this athlete. */
export async function findExtraReport(athleteId, id) {
  if (!UUID.test(String(id || "")) || !UUID.test(String(athleteId || ""))) return null;
  const rows = await call(`workout_execution_records?id=eq.${enc(id)}&user_id=eq.${enc(athleteId)}&training_session_id=is.null&imported_activity_id=not.is.null&select=id,status,imported_activity_id,screenshot_paths&limit=1`);
  if (!rows[0]) return null;
  const acts = await call(`activities?id=eq.${enc(rows[0].imported_activity_id)}&user_id=eq.${enc(athleteId)}&select=${ACTIVITY}&limit=1`);
  return { report: rows[0], activity: acts[0] || null, heading: extraHeading(String(id), acts[0]) };
}

/**
 * Saves (or saves again) one unplanned workout. `row` is the report as built for any workout.
 * Sending the same id twice changes the first one, so a double tap or a retry never makes two.
 */
export async function saveExtraWorkout({ userId, body, row, todayKey, screenshots }) {
  const read = readExtraWorkout(body, todayKey);
  if (!read.ok) return [400, { error: read.error }];
  const w = read.value, existing = await findExtraReport(userId, w.id), hr = row.actual_average_hr || null;
  let activityId = existing ? existing.report.imported_activity_id : w.id;
  if (existing) {
    // A typed workout changes with its report. What a watch recorded is never changed.
    if (existing.activity && existing.activity.source === "manual") {
      const { id, user_id, external_activity_id, raw_data, ...change } = manualActivityRow(userId, w, hr);
      await call(`activities?id=eq.${enc(activityId)}&user_id=eq.${enc(userId)}&source=eq.manual`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ ...change, raw_data: { ...existing.activity.raw_data, ...raw_data } }) });
    }
  } else {
    const planned = await call(`training_sessions?user_id=eq.${enc(userId)}&session_date=eq.${w.day}&coach_draft=is.false&select=id,session_type`);
    if (planned.some(s => !isRestType(s))) return [409, { error: "Your coach planned a workout for this day. Open it and tap Did it differently." }];
    const draft = manualActivityRow(userId, w, hr), near = await around(userId, shift(w.day, -1), shift(w.day, 2));
    const used = near.length ? await call(`workout_execution_records?user_id=eq.${enc(userId)}&imported_activity_id=in.(${near.map(a => enc(a.id)).join(",")})&select=imported_activity_id`) : [];
    const usedIds = new Set(used.map(r => String(r.imported_activity_id)));
    const match = near.find(a => !usedIds.has(String(a.id)) && isSameWorkout(draft, a));
    if (match) activityId = String(match.id);
    // A retry after a half-finished save finds its own row again. Someone else's row is never touched.
    else if (!near.some(a => String(a.id) === w.id)) await call("activities", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify(draft) });
  }
  const { training_session_id, original_session_snapshot, modification_reason, as_prescribed, ...rest } = row;
  const report = { ...rest, id: w.id, user_id: userId, training_session_id: null, imported_activity_id: activityId, status: "completed", completed_at: `${w.day}T12:00:00Z`, actual_duration_minutes: w.minutes, actual_distance_km: w.km };
  if (screenshots !== undefined) report.screenshot_paths = screenshots;
  const saved = existing
    ? await call(`workout_execution_records?id=eq.${enc(w.id)}&user_id=eq.${enc(userId)}`, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify(report) })
    : await call("workout_execution_records", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify(report) });
  return [200, { success: true, record: saved[0] || null, linked_to_recorded: activityId !== w.id, previous_paths: (existing && existing.report.screenshot_paths) || [] }];
}

/** Takes back an unplanned workout. A watch's activity stays: only the report on it goes. */
export async function removeExtraWorkout({ userId, id }) {
  const found = await findExtraReport(userId, id);
  if (!found) return [404, { error: "That workout could not be found." }];
  await call(`workout_execution_records?id=eq.${enc(id)}&user_id=eq.${enc(userId)}`, { method: "DELETE" });
  await call(`activities?id=eq.${enc(found.report.imported_activity_id)}&user_id=eq.${enc(userId)}&source=eq.manual`, { method: "DELETE" });
  return [200, { success: true, removed: true, previous_paths: found.report.screenshot_paths || [] }];
}

/** After a sync. Best effort: it must never fail the sync. */
export async function absorbTypedEntries(userId, imported) {
  try {
    const days = (imported || []).map(activityDay).filter(Boolean).sort();
    if (!userId || !days.length) return 0;
    const rows = await around(userId, shift(days[0], -1), shift(days[days.length - 1], 2));
    if (!rows.some(a => a.source === "manual" && !(a.raw_data && a.raw_data.superseded))) return 0;
    const used = await call(`workout_execution_records?user_id=eq.${enc(userId)}&imported_activity_id=in.(${rows.map(a => enc(a.id)).join(",")})&select=imported_activity_id`);
    const pairs = typedEntriesNowRecorded(rows, new Set(used.map(r => String(r.imported_activity_id))));
    for (const { typed, recorded } of pairs) {
      // The report first: if the second step fails the workout shows twice, but no report is ever lost.
      await call(`workout_execution_records?user_id=eq.${enc(userId)}&training_session_id=is.null&imported_activity_id=eq.${enc(typed.id)}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ imported_activity_id: recorded.id }) });
      await call(`activities?id=eq.${enc(typed.id)}&user_id=eq.${enc(userId)}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ raw_data: { ...typed.raw_data, superseded: true, superseded_by: `${recorded.source}:${recorded.external_activity_id}`, superseded_reason: "typed_entry_recorded" } }) });
    }
    return pairs.length;
  } catch (e) {
    console.error("[extra-workout] typed entries could not be matched:", e && e.message);
    return 0;
  }
}
