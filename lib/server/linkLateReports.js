/*
 * Athlevo — link a workout report to the activity that arrived after it.
 *
 * An athlete often taps "Mark done" before their watch has synced. The report
 * is then saved with no imported activity, and nothing ever connected the two:
 * the coach saw "Done" with no distance, time or heart rate (JB Luna, Dec 19).
 *
 * After each successful import this links such reports to the matching
 * activity of the same day, using the same matcher the report sheet uses.
 * Conservative on purpose:
 *   · only completed/changed reports with no activity linked yet,
 *   · never when the athlete rejected the suggested activity,
 *   · never an activity another report already uses,
 *   · only the same kind (a run with a run, strength with strength),
 *   · numbers the athlete typed are never overwritten; only empty ones are filled.
 */
import { absorbTypedEntries } from "./extraWorkouts.js";
import { matchActivitiesToSessions } from "./executionRecords.js";

function kindOf(text) {
  const s = String(text || "").toLowerCase();
  if (/strength|gym|lift|weight/.test(s)) return "strength";
  if (/run|jog|tempo|interval|threshold|long|easy|recovery|fartlek|progression/.test(s)) return "run";
  return "other";
}

export function planLateReportLinks({ sessions, executions, activities }) {
  const execs = (executions || []).filter(e =>
    e && e.training_session_id != null &&
    (e.status === "completed" || e.status === "modified") &&
    (e.imported_activity_id == null || e.imported_activity_id === "") &&
    e.manual_activity_override !== true);
  if (!execs.length) return [];

  const used = new Set((executions || [])
    .map(e => e && e.imported_activity_id).filter(v => v != null && v !== "").map(String));
  const freeActivities = (activities || []).filter(a => a && a.id != null && !used.has(String(a.id)) &&
    !(a.superseded === true || a.superseded === "true"));
  const execBySession = new Map(execs.map(e => [String(e.training_session_id), e]));
  const targetSessions = (sessions || []).filter(s => s && execBySession.has(String(s.id)));
  if (!targetSessions.length || !freeActivities.length) return [];

  const matches = matchActivitiesToSessions(targetSessions, freeActivities);
  const out = [];
  for (const session of targetSessions) {
    const m = matches[session.id];
    if (!m || m.id == null) continue;
    const activity = freeActivities.find(a => String(a.id) === String(m.id));
    const sessionKind = kindOf(`${session.session_type || ""} ${session.sport || ""}`);
    const activityKind = kindOf(`${activity && (activity.sport_type || activity.activity_type)}`);
    if (sessionKind !== "other" && activityKind !== "other" && sessionKind !== activityKind) continue;
    if (sessionKind === "strength" && activityKind !== "strength") continue;
    const exec = execBySession.get(String(session.id));
    const patch = { imported_activity_id: String(m.id) };
    if (exec.actual_duration_minutes == null && m.actual_duration_minutes != null) patch.actual_duration_minutes = m.actual_duration_minutes;
    if (exec.actual_distance_km == null && m.actual_distance_km != null) patch.actual_distance_km = m.actual_distance_km;
    if (exec.actual_average_hr == null && m.average_heartrate != null) patch.actual_average_hr = Math.round(m.average_heartrate);
    if (exec.actual_average_pace == null && m.average_pace) patch.actual_average_pace = m.average_pace;
    out.push({ training_session_id: session.id, patch });
  }
  return out;
}

function headers() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
}

/*
 * Best effort and bounded to the days just imported. Any failure is swallowed:
 * linking is a convenience and must never fail a sync.
 */
export async function linkLateReports(userId, activityRows) {
  await absorbTypedEntries(userId, activityRows);
  try {
    const times = (activityRows || []).map(r => Date.parse(r && r.start_date)).filter(Number.isFinite);
    if (!userId || !times.length) return 0;
    const url = process.env.SUPABASE_URL;
    const u = encodeURIComponent(userId);
    const from = new Date(Math.min(...times) - 86400000).toISOString().slice(0, 10);
    const to = new Date(Math.max(...times) + 86400000).toISOString().slice(0, 10);
    const get = async path => {
      const r = await fetch(`${url}/rest/v1/${path}`, { headers: headers() });
      return r.ok ? r.json() : [];
    };
    const sessions = await get(`training_sessions?user_id=eq.${u}&session_date=gte.${from}&session_date=lte.${to}&select=id,session_date,session_type,sport,duration_minutes,distance_km`);
    if (!sessions.length) return 0;
    const ids = sessions.map(s => encodeURIComponent(s.id)).join(",");
    const [executions, activities] = await Promise.all([
      get(`workout_execution_records?user_id=eq.${u}&training_session_id=in.(${ids})&select=training_session_id,status,imported_activity_id,manual_activity_override,actual_duration_minutes,actual_distance_km,actual_average_hr,actual_average_pace`),
      get(`activities?user_id=eq.${u}&start_date=gte.${from}T00:00:00Z&start_date=lte.${to}T23:59:59Z&raw_data->superseded=is.null&select=id,name,start_date,sport_type,activity_type,distance_meters,moving_time_seconds,average_heartrate`)
    ]);
    // Reports linked anywhere else also count as "used".
    const linked = await get(`workout_execution_records?user_id=eq.${u}&imported_activity_id=not.is.null&updated_at=gte.${from}T00:00:00Z&select=training_session_id,imported_activity_id,status`);
    const plan = planLateReportLinks({ sessions, executions: executions.concat(linked), activities });
    let n = 0;
    for (const item of plan) {
      const r = await fetch(
        `${url}/rest/v1/workout_execution_records?user_id=eq.${u}` +
          `&training_session_id=eq.${encodeURIComponent(item.training_session_id)}&imported_activity_id=is.null`,
        { method: "PATCH", headers: { ...headers(), Prefer: "return=minimal" }, body: JSON.stringify(item.patch) }
      );
      if (r.ok) n += 1;
    }
    if (n) console.log(JSON.stringify({ event: "late_reports_linked", count: n }));
    return n;
  } catch (e) {
    return 0;
  }
}
