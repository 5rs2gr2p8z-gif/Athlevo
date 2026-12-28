/*
 * Athlevo Business workspace — what paying athletes get from coaching: a start, workouts, replies (pure, no I/O).
 *
 * Everything here covers only paying clients who have an Athlevo account. How many do not is always said,
 * because nothing can be measured for them. These figures sit beside renewals; they do not explain them.
 */
import { expectedSessions } from "../coachStudio/engine.js";
import { daysBetween, addDays, manilaDay } from "./dates.js";

const HOUR = 3600000;
export const MIN_PEOPLE = 5;
export function median(list) {
  if (!list.length) return null;
  const s = [...list].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
const DONE = new Set(["completed", "modified"]);

/**
 * @param clients [{ key, athlete_id, name, joined, first_paid, periods: [{ start, end }] }] paying clients
 * @param tracked first day app visits were recorded
 */
export function buildService({ clients, sessions = [], reports = [], activities = [], visits = [], messages = [], coachName = id => id, from, to, now, tracked = null }) {
  const within = (d, a, b) => d >= a && d <= b;
  const active = clients.filter(c => c.periods.some(p => p.start <= to && p.end >= from));
  const linked = active.filter(c => c.athlete_id), ids = new Map(linked.map(c => [String(c.athlete_id), c]));
  const paidOn = (c, day) => c.periods.some(p => within(day, p.start, p.end));

  /* From the first payment to an account and a first reported workout, for clients who first paid in these dates. */
  const firstReport = new Map();
  for (const r of reports) if (DONE.has(r.status)) { const d = manilaDay(r.completed_at || r.created_at), k = String(r.user_id); if (d && d <= to && (!firstReport.has(k) || d < firstReport.get(k))) firstReport.set(k, d); }
  const fresh = clients.filter(c => c.first_paid && within(c.first_paid, from, to));
  const withAccount = fresh.filter(c => c.athlete_id && c.joined && c.joined <= to);
  const worked = withAccount.filter(c => firstReport.has(String(c.athlete_id)));
  const started = c => c.periods.some(p => p.start <= to);
  const start = {
    clients: fresh.length, with_account: withAccount.length, account_days: median(withAccount.map(c => Math.max(0, daysBetween(c.first_paid, c.joined)))),
    first_workout: worked.length, first_workout_days: median(worked.map(c => Math.max(0, daysBetween(c.first_paid, firstReport.get(String(c.athlete_id)))))),
    not_started: fresh.filter(c => !started(c)).length, waiting: withAccount.filter(c => started(c) && !firstReport.has(String(c.athlete_id))).length
  };

  /* Planned workouts whose day has passed. A workout the watch recorded without a report is shown apart. */
  const last = to < manilaDay(now) ? to : addDays(manilaDay(now), -1);
  const due = expectedSessions(sessions.filter(s => s.published_at || s.source !== "human_coach")).filter(s => { const c = ids.get(String(s.user_id)), d = String(s.session_date).slice(0, 10); return c && within(d, from, last) && paidOn(c, d); });
  const said = new Map(reports.filter(r => r.training_session_id).map(r => [String(r.training_session_id), r.status]));
  const recorded = new Set(activities.map(a => a.user_id + ":" + manilaDay(a.start_date)));
  const reported = due.filter(s => DONE.has(said.get(String(s.id)))), skipped = due.filter(s => said.get(String(s.id)) === "skipped");
  const watchOnly = due.filter(s => !said.has(String(s.id)) && recorded.has(s.user_id + ":" + String(s.session_date).slice(0, 10)));
  const workouts = { planned: due.length, athletes: new Set(due.map(s => String(s.user_id))).size, reported: reported.length, skipped: skipped.length, watch_only: watchOnly.length, unknown: due.length - reported.length - skipped.length - watchOnly.length };

  /* Opened the app in the last seven days of the range. Nothing is known from before visits were recorded. */
  const week = addDays(to, -6), now7 = linked.filter(c => c.periods.some(p => within(to, p.start, p.end)));
  const seen = new Set(visits.filter(v => within(String(v.day).slice(0, 10), week, to)).map(v => String(v.user_id)));
  const app = { tracked_from: tracked, whole_week: Boolean(tracked && tracked <= week), athletes: now7.length, opened: now7.filter(c => seen.has(String(c.athlete_id))).length };

  /* An athlete's message waits from the first one the coach has not answered until the coach's next message. */
  const talks = new Map();
  for (const m of [...messages].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))) { const k = String(m.athlete_id); if (!ids.has(k)) continue; if (!talks.has(k)) talks.set(k, []); talks.get(k).push(m); }
  const waits = [], open = [];
  for (const list of talks.values()) {
    let since = null;
    for (const m of list) {
      const t = Date.parse(m.created_at);
      if (m.sender_role === "athlete") { if (!since) since = { at: t, coach: String(m.coach_id) }; }
      else if (since) { if (within(manilaDay(m.created_at), from, to)) waits.push({ hours: (t - since.at) / HOUR, coach: since.coach }); since = null; }
    }
    if (since && within(manilaDay(new Date(since.at).toISOString()), from, to)) open.push({ hours: (Date.parse(now) - since.at) / HOUR, coach: since.coach });
  }
  const replies = (a, b) => ({ answered: a.length, median_hours: median(a.map(x => x.hours)), within_day: a.filter(x => x.hours <= 24).length, unanswered: b.length, longest_open_hours: b.length ? Math.max(...b.map(x => x.hours)) : null });
  const coaches = [...new Set([...waits, ...open].map(x => x.coach))].map(id => ({ label: coachName(id), ...replies(waits.filter(x => x.coach === id), open.filter(x => x.coach === id)) })).sort((a, b) => a.label.localeCompare(b.label));
  return { range: { from, to }, clients: active.length, linked: linked.length, start, workouts, app, messages: { ...replies(waits, open), by_coach: coaches } };
}
