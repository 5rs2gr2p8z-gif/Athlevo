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
 * Newly coached, not merely newly assigned: existing athletes were given a coach in bulk, and an athlete who
 * has trained here for months is not "new" on that day. New means a new account, or a first coaching period
 * that just began for someone who has never reported a workout.
 */
function isNew({ profile, since, enrollments, reported, today }) {
  const from = add(today, -INTRO_NEW_DAYS), joined = day(profile.created_at);
  if (!since || since < from) return false;
  if (joined && joined >= from) return true;
  const first = (enrollments || []).map(e => day(e.period_start)).filter(Boolean).sort()[0];
  return Boolean(first && first >= from && !reported);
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
    is_new: isNew({ profile: p, since, enrollments, reported, today }),
    week: ahead.filter(s => day(s.session_date) <= add(start, 6)).slice(0, 14).map(s => ({ date: day(s.session_date), title: words(s.title) || words(s.session_type) || "Workout", purpose: /^\s*\[/.test(String(s.purpose || "")) ? null : words(s.purpose, 200) })),
    phases: map.phases.map(x => ({ name: x.name, focus: x.focus, starts_on: x.starts_on, ends_on: x.ends_on, state: x.state, weeks: x.weeks, week: x.week })),
    steps: { reported: Boolean(reported), receiving: Boolean(activities), messaged: Boolean(messaged) }
  };
}
