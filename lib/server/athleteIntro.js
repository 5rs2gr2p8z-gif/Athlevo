/*
 * The athlete's introduction to their coaching: what it is built from. Pure, no I/O.
 *
 * Only facts the athlete gave, the coach wrote or the plan holds. Anything missing is null, and the app
 * then says so or leaves the step out. Nothing here is guessed.
 */
import { roadmap } from "./engagement/engine.js";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const words = (v, max = 160) => { const t = v == null ? "" : String(v).trim(); return t ? t.slice(0, max) : null; };
const day = v => { const d = String(v || "").slice(0, 10); return DAY.test(d) ? d : null; };
const add = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);

const isNote = s => /^(coach_note|note)$/i.test(String(s.session_type || ""));
const isRest = s => /^(rest|rest day|recovery day|off)$/i.test(String(s.session_type || "").trim());

export const INTRO_NEW_DAYS = 30;

/*
 * The introduction promises a real coach, so it needs a coaching period, not only an assigned coach: free
 * sign-ups are assigned one automatically, and existing athletes were assigned in bulk.
 * Newly coached means the first period began lately, for a new account or someone who has never reported a workout.
 */
function coaching({ profile, enrollments, reported, today }) {
  const from = add(today, -INTRO_NEW_DAYS), joined = day(profile.created_at), rows = (enrollments || []).filter(e => day(e.period_start));
  const first = rows.map(e => day(e.period_start)).sort()[0];
  const current = rows.some(e => e.status === "active");
  return { is_coached: rows.length > 0, is_new: Boolean(current && first >= from && ((joined && joined >= from) || !reported)) };
}

export function buildIntro({ profile, assignment, coach, sessions, phases, enrollments, reported, activities, messaged, today }) {
  const p = profile || {}, since = day(assignment && assignment.assigned_at);
  const race = day(p.race_date);
  const ahead = (sessions || []).filter(s => s.coach_draft !== true && !isNote(s) && !isRest(s) && day(s.session_date) >= today)
    .sort((a, b) => String(a.session_date).localeCompare(String(b.session_date)) || (Number(a.slot) || 0) - (Number(b.slot) || 0));
  const start = ahead.length ? day(ahead[0].session_date) : null;
  const map = roadmap({ phases: phases || [], today, raceDate: p.race_date, raceName: p.target_race, goal: p.goal });
  return {
    today,
    first_name: (words(p.full_name) || "").split(/\s+/)[0] || null,
    goal: words(p.goal), race: words(p.target_race), race_date: race && race >= today ? race : null, target_time: words(p.target_time, 40),
    weekly_distance: words(p.weekly_distance, 40), experience_years: words(p.experience_years, 20),
    coach: assignment ? { name: words(coach && coach.full_name) || "Your coach", photo: /^https:\/\//.test(String((coach && coach.profile_photo_url) || "")) ? coach.profile_photo_url : null, since } : null,
    ...coaching({ profile: p, enrollments, reported, today }),
    week: ahead.filter(s => day(s.session_date) <= add(start, 6)).slice(0, 14).map(s => ({ date: day(s.session_date), title: words(s.title) || words(s.session_type) || "Workout", purpose: /^\s*\[/.test(String(s.purpose || "")) ? null : words(s.purpose, 200) })),
    phases: map.phases.map(x => ({ name: x.name, focus: x.focus, starts_on: x.starts_on, ends_on: x.ends_on, state: x.state, weeks: x.weeks, week: x.week })),
    steps: { reported: Boolean(reported), receiving: Boolean(activities), messaged: Boolean(messaged) }
  };
}
