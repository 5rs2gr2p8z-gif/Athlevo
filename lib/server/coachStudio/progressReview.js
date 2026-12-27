/*
 * Coach Studio — the progress review a coach writes before a coaching period ends.
 *
 *   reviewFacts()     what the records show since the athlete joined (pure). A number that the data
 *                     cannot support is left out, with the reason given to the coach.
 *   makeReviewOps()   read, save and share a review. The words are the coach's. The athlete sees a review
 *                     only after the coach shares it, with the facts exactly as they were at that moment.
 *                     Sharing sends no message and no notification.
 */
import { addDays, daysBetween, dateKeyIn } from "./engine.js";
import { withRecordedRuns, protectedRanges, weekStart, roadmap } from "../engagement/engine.js";
import { canView, canWrite, isUuid } from "./access.js";

const enc = v => encodeURIComponent(String(v));
const n1 = v => Math.round(v * 10) / 10, num = v => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const key = v => String(v || "").slice(0, 10);
const HISTORY = 400;
export const FACT_KEYS = Object.freeze(["sessions", "consistency", "volume", "longest_run", "results", "phases"]);
export const REVIEW_MIN_WORDS = 40; // characters: enough for a real observation

/** Two efforts at the same distance, both timed as a race or a test. Anything else is not called an improvement. */
export function comparableResults(rows) {
  const ok = (rows || []).filter(r => ["official", "time_trial"].includes(r.race_type) && num(r.distance_meters) >= 1000 && num(r.duration_seconds) > 0 && key(r.race_date))
    .sort((a, b) => key(a.race_date).localeCompare(key(b.race_date)));
  const out = [];
  for (let i = 0; i < ok.length; i += 1) for (let j = i + 1; j < ok.length; j += 1) {
    const a = ok[i], b = ok[j];
    if (Math.abs(a.distance_meters - b.distance_meters) / a.distance_meters > 0.02 || daysBetween(key(a.race_date), key(b.race_date)) < 14) continue;
    out.push({ km: n1(b.distance_meters / 1000), from: { date: key(a.race_date), seconds: Number(a.duration_seconds) }, to: { date: key(b.race_date), seconds: Number(b.duration_seconds) }, faster_by: Number(a.duration_seconds) - Number(b.duration_seconds) });
  }
  // The first against the latest, once for each distance.
  const byKm = new Map();
  for (const r of out) { const have = byKm.get(Math.round(r.km)); if (!have || r.from.date < have.from.date || (r.from.date === have.from.date && r.to.date > have.to.date)) byKm.set(Math.round(r.km), r); }
  return [...byKm.values()].filter(r => r.faster_by > 0);
}

export function reviewFacts({ since, today, sessions = [], executions = [], activities = [], results = [], phases = [], breaks = [] }) {
  const dayOf = v => dateKeyIn(v), left_out = [];
  const ranges = protectedRanges(breaks, phases), resting = d => ranges.some(r => d >= r.starts_on && d <= r.ends_on);
  const planned = sessions.filter(s => s.coach_draft !== true && key(s.session_date) >= since && key(s.session_date) < today && !/^(rest|note)$/i.test(String(s.session_type || "")) && !resting(key(s.session_date)));
  const counted = withRecordedRuns({ sessions: planned, executions, activities, dayOf }), status = new Map(counted.map(e => [String(e.training_session_id), e.status]));
  const isDone = s => ["completed", "modified"].includes(status.get(String(s.id))) || String(s.status || "").toLowerCase() === "completed";
  const done = planned.filter(isDone);
  const facts = { since, until: today, weeks: Math.max(1, Math.ceil((daysBetween(since, today) + 1) / 7)) };

  if (planned.length >= 4) facts.sessions = { planned: planned.length, done: done.length, pct: Math.round(done.length / planned.length * 100) };
  else left_out.push(planned.length ? "Fewer than four planned sessions are recorded in the app, too few for an adherence figure." : "No planned sessions are recorded in the app, so adherence is unknown.");

  const weeks = new Map();
  for (const s of planned) { const w = weekStart(key(s.session_date)), x = weeks.get(w) || { planned: 0, done: 0 }; x.planned += 1; x.done += isDone(s) ? 1 : 0; weeks.set(w, x); }
  if (weeks.size >= 3) {
    const list = [...weeks].sort((a, b) => a[0].localeCompare(b[0])).map(w => w[1]);
    let run = 0, best = 0; for (const w of list) { run = w.done ? run + 1 : 0; best = Math.max(best, run); }
    facts.consistency = { weeks: list.length, trained: list.filter(w => w.done).length, longest_run: best };
  }

  const seen = [], acts = activities.filter(a => { const d = dayOf(a.start_date), at = Date.parse(a.start_date); if (!d || d < since || d > today || (num(a.moving_time_seconds) || 0) < 300) return false;
    if (seen.some(t => Math.abs(t - at) < 180000)) return false; seen.push(at); return true; }); // two services, one activity
  const runs = acts.filter(a => /run|jog/i.test(`${a.sport_type || ""} ${a.activity_type || ""}`));
  if (acts.length) facts.volume = { activities: acts.length, hours: n1(acts.reduce((n, a) => n + num(a.moving_time_seconds) / 3600, 0)), run_km: Math.round(runs.reduce((n, a) => n + (num(a.distance_meters) || 0) / 1000, 0)) };
  else left_out.push("No synced activities, so distance and time are unknown.");
  const far = runs.filter(a => num(a.distance_meters) >= 5000 && num(a.distance_meters) / num(a.moving_time_seconds) < 7).sort((a, b) => b.distance_meters - a.distance_meters)[0];
  if (far && runs.length >= 4) facts.longest_run = { km: n1(far.distance_meters / 1000), date: dayOf(far.start_date) };

  const better = comparableResults(results.filter(r => key(r.race_date) >= addDays(since, -365)).filter(r => key(r.race_date) <= today)).filter(r => r.to.date >= since);
  if (better.length) facts.results = better.slice(0, 3);
  else left_out.push("No faster timed result at a comparable distance is recorded, so a fitness gain cannot be shown from data. Describe what you saw instead.");

  const finished = (phases || []).filter(p => key(p.ends_on) < today && key(p.ends_on) >= since && p.kind !== "break").map(p => p.name);
  if (finished.length) facts.phases = finished.slice(-6);
  return { facts, left_out };
}

function text(v, max) {
  if (typeof v !== "string") return null;
  return v.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, "").trim().slice(0, max) || null;
}
/** What an athlete may read. Never the internal note, never the list of what is missing. */
export function athleteReview(r) {
  if (!r || r.status !== "shared") return null;
  const hide = new Set(r.hidden_facts || []);
  return {
    id: r.id, coach_id: r.coach_id, shared_at: r.shared_at, new: !r.seen_at,
    facts: Object.fromEntries(Object.entries(r.facts || {}).filter(([k]) => !hide.has(k))),
    observations: r.observations, achievements: r.achievements, next_phase: r.next_phase, next_goal: r.next_goal
  };
}

export function makeReviewOps({ sbRead, sbWrite, audit, now }) {
  const missing = [503, { error: "Progress reviews are not switched on here yet." }], unread = [503, { error: "Some records could not be read. Try again in a moment." }];
  async function pages(path) {
    const rows = [];
    for (let at = 0; at < 10000; at += 1000) { const r = await sbRead(`${path}&limit=1000&offset=${at}`); if (!r.ok) return { ok: false, rows: [] }; rows.push(...r.rows); if (r.rows.length < 1000) break; }
    return { ok: true, rows };
  }
  async function build(id) {
    const today = dateKeyIn(now()), a = enc(id);
    const [prof, enr, asg] = await Promise.all([
      sbRead(`profiles?id=eq.${a}&select=id,full_name,goal,target_race,race_date,created_at`), sbRead(`coaching_enrollments?athlete_id=eq.${a}&select=id,period_start,period_end,status,renewal_status&order=period_start.asc`),
      sbRead(`coach_athlete_assignments?athlete_id=eq.${a}&status=in.(active,paused)&select=assigned_at,coach_id,status`)]);
    if (![prof, enr, asg].every(r => r.ok)) return { bad: unread };
    const p = prof.rows[0]; if (!p) return { bad: [404, { error: "Athlete not found." }] };
    const joined = [...enr.rows.map(e => key(e.period_start)), ...asg.rows.map(x => dateKeyIn(x.assigned_at))].filter(d => d && d <= today).sort()[0] || today;
    const since = joined < addDays(today, -HISTORY) ? addDays(today, -HISTORY) : joined;
    const [sessions, executions, activities, results, phases, breaks] = await Promise.all([
      pages(`training_sessions?user_id=eq.${a}&session_date=gte.${since}&session_date=lte.${today}&select=id,session_date,session_type,sport,status,coach_draft,duration_minutes&order=session_date.asc,id.asc`),
      pages(`workout_execution_records?user_id=eq.${a}&updated_at=gte.${since}T00:00:00Z&select=training_session_id,status,imported_activity_id&order=training_session_id.asc`),
      pages(`activities?user_id=eq.${a}&raw_data->superseded=is.null&start_date=gte.${addDays(since, -1)}T00:00:00Z&select=id,start_date,distance_meters,moving_time_seconds,sport_type,activity_type&order=start_date.asc,id.asc`),
      sbRead(`race_results?user_id=eq.${a}&select=race_type,race_date,distance_meters,duration_seconds&order=race_date.asc&limit=500`),
      sbRead(`coaching_phases?athlete_id=eq.${a}&select=*&order=starts_on.asc&limit=100`),
      sbRead(`athlete_breaks?athlete_id=eq.${a}&cancelled_at=is.null&select=starts_on,ends_on,kind&limit=200`)]);
    if (![sessions, executions, activities, results].every(r => r.ok)) return { bad: unread };
    const map = roadmap({ phases: phases.rows || [], today, raceDate: p.race_date, raceName: p.target_race, goal: p.goal });
    return {
      profile: p, coaches: asg.rows.filter(x => x.status === "active").map(x => String(x.coach_id)), today, joined, next: map.next ? { name: map.next.name, starts_on: map.next.starts_on, focus: map.next.focus || null } : null,
      goal: map.race ? map.race.name || "Race day" : p.goal || null, race_date: map.race ? map.race.date : null,
      ...reviewFacts({ since, today, sessions: sessions.rows, executions: executions.rows, activities: activities.rows, results: results.rows, phases: phases.rows || [], breaks: breaks.rows || [] }),
      capped: since !== joined, enrollments: enr.rows
    };
  }
  const gate = (ctx, id, write) => !isUuid(id) ? [400, { error: "athlete_id is required." }] : !canView(ctx, id) ? [403, { error: "You are not assigned to this athlete." }]
    : write && !canWrite(ctx, id) ? [403, { error: "Your assignment to this athlete is read-only." }] : null;
  async function known(id) {
    const [a, e] = await Promise.all([sbRead(`coach_athlete_assignments?athlete_id=eq.${enc(id)}&select=athlete_id&limit=1`), sbRead(`coaching_enrollments?athlete_id=eq.${enc(id)}&select=athlete_id&limit=1`)]);
    return a.rows.length + e.rows.length > 0;
  }
  const view = r => ({ id: r.id, status: r.status, observations: r.observations, achievements: r.achievements, next_phase: r.next_phase, next_goal: r.next_goal, internal_note: r.internal_note, hidden_facts: r.hidden_facts || [], facts: r.facts, shared_at: r.shared_at, seen_at: r.seen_at, updated_at: r.updated_at });

  async function opReview(ctx, q) {
    const id = String(q.athlete_id || ""), no = gate(ctx, id, false);
    if (no) return no;
    if (!await known(id)) return [404, { error: "This athlete is not a coached athlete." }];
    const [rows, b] = await Promise.all([sbRead(`coaching_progress_reviews?athlete_id=eq.${enc(id)}&select=*&order=created_at.desc&limit=30`), build(id)]);
    if (!rows.ok) return missing;
    if (b.bad) return b.bad;
    const draft = rows.rows.find(r => r.status === "draft");
    return { available: true, today: b.today, can_write: canWrite(ctx, id), is_mine: b.coaches.includes(ctx.userId), athlete: { id, name: b.profile.full_name || "Athlete" }, joined: b.joined, capped: b.capped, facts: b.facts, left_out: b.left_out, suggested_next: b.next, goal: b.goal, race_date: b.race_date, draft: draft ? view(draft) : null, shared: rows.rows.filter(r => r.status === "shared").map(view), min_length: REVIEW_MIN_WORDS };
  }

  async function opReviewSave(ctx, b) {
    const id = String(b.athlete_id || ""), no = gate(ctx, id, true);
    if (no) return no;
    if (!await known(id)) return [404, { error: "This athlete is not a coached athlete." }];
    const have = await sbRead(`coaching_progress_reviews?athlete_id=eq.${enc(id)}&status=eq.draft&select=id,updated_at`);
    if (!have.ok) return missing;
    const row = { observations: text(b.observations, 4000), achievements: text(b.achievements, 2000), next_phase: text(b.next_phase, 2000), next_goal: text(b.next_goal, 1000), internal_note: text(b.internal_note, 4000),
      hidden_facts: (Array.isArray(b.hidden_facts) ? b.hidden_facts : []).filter(k => FACT_KEYS.includes(k)), updated_by: ctx.userId, updated_at: now() };
    const share = b.share === true, draft = have.rows[0] || null;
    // Two coaches, or two windows: the older text never silently replaces the newer one.
    if (draft && b.updated_at !== undefined && Date.parse(b.updated_at) !== Date.parse(draft.updated_at)) return [409, { error: "This review was changed somewhere else. Reopen it to see the latest text." }];
    if (share) {
      if ((row.observations || "").length < REVIEW_MIN_WORDS) return [400, { error: "Write what you saw in this athlete's training before you share it." }];
      if (!row.next_phase) return [400, { error: "Add what comes next before you share it." }];
      const built = await build(id);
      if (built.bad) return built.bad;
      const current = built.enrollments.filter(e => key(e.period_start) <= built.today).sort((x, y) => key(y.period_end).localeCompare(key(x.period_end)))[0] || null;
      Object.assign(row, { status: "shared", shared_at: now(), coach_id: ctx.userId, facts: built.facts, period_end: current ? key(current.period_end) : null });
      // The renewal board follows, only when nobody has recorded a later step.
      if (current && current.renewal_status === "upcoming") row._step = current.id;
    }
    const step = row._step; delete row._step;
    const r = draft ? await sbWrite(`coaching_progress_reviews?id=eq.${enc(draft.id)}&status=eq.draft`, "PATCH", row)
      : await sbWrite("coaching_progress_reviews", "POST", { athlete_id: id, coach_id: ctx.userId, created_by: ctx.userId, ...row });
    if (!r.ok) return r.status === 409 ? [409, { error: "This review was changed somewhere else. Reopen it to see the latest text." }] : [500, { error: "The review could not be saved." }];
    if (!r.rows.length) return [409, { error: "This review was already shared. Reopen it to see it." }];
    if (step) await sbWrite(`coaching_enrollments?id=eq.${enc(step)}&renewal_status=eq.upcoming`, "PATCH", { renewal_status: "progress_review_completed" });
    if (share) await audit(ctx, "progress_review_shared", "coaching_progress_reviews", r.rows[0].id, id, { period_end: row.period_end });
    return [200, { saved: true, shared: share, review: view(r.rows[0]) }];
  }

  /** Takes a shared review back from the athlete. It returns to a draft, unless another draft exists. */
  async function opReviewWithdraw(ctx, b) {
    const id = String(b.athlete_id || ""), no = gate(ctx, id, true);
    if (no) return no;
    if (!isUuid(b.id)) return [400, { error: "Unknown review." }];
    const d = await sbRead(`coaching_progress_reviews?athlete_id=eq.${enc(id)}&status=eq.draft&select=id&limit=1`);
    if (!d.ok) return missing;
    if (d.rows.length) return [409, { error: "There is already a draft for this athlete. Finish that one first." }];
    const r = await sbWrite(`coaching_progress_reviews?id=eq.${enc(b.id)}&athlete_id=eq.${enc(id)}&status=eq.shared`, "PATCH", { status: "draft", shared_at: null, seen_at: null, updated_at: now(), updated_by: ctx.userId });
    if (!r.ok) return [500, { error: "The review could not be changed." }];
    if (!r.rows.length) return [404, { error: "That review was not found." }];
    await audit(ctx, "progress_review_withdrawn", "coaching_progress_reviews", b.id, id, {});
    return [200, { withdrawn: true }];
  }
  return { opReview, opReviewSave, opReviewWithdraw };
}
