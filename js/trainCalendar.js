/*
 * ══════════════════════════════════════════════════════════════════════
 *  Athlevo — Date-First Training Calendar  (Train primary experience)
 *  v8 — Scannable selected-day cards + tightly stacked detail graphs
 * ══════════════════════════════════════════════════════════════════════
 *
 *  PART 1: Compact calendar strip → ONE selected date's planned
 *  workout(s) and/or imported activities. Changing the selected date
 *  replaces the panel; it never appends other days.
 *
 *  PART 2: Activity cards are the primary tap target. Detail sheet:
 *  compact metrics → one coach line → splits strip → stacked graphs.
 *
 *  Reads plan / executions / activities per week (RLS, read-only).
 *  Does NOT touch workout classification, plan generation, Trends,
 *  or the Athlevo Score. Exposed as window.AthlevoTrainCalendar.
 */
(function () {
  "use strict";

  const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const DOW_FULL = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const MONTHS = ["January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"];
  const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const QUALITY_RE = /threshold|tempo|interval|vo2|repetition|\brep\b|reps|speed|hill|race|time.?trial|fartlek|cruise/i;

  let weekStart = null;    // Monday 00:00 local of the shown week
  let selected = null;     // "YYYY-MM-DD"
  const _viewedActivityKeys = new Set();
  let byDate = {};         // date → { session, execution, activities:[] }
  let actById = {};        // activity id → activity (for modal lookup)
  let hasAnyPlan = false;
  let weekMotion = null;
  let weekMotionToken = 0;
  let weekSlideLock = false;
  const WEEK_SLIDE_MS = 260;
  const WEEK_SLIDE_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";

  /* ── date helpers (local) ─────────────────────────────────────────── */
  const pad = n => String(n).padStart(2, "0");
  const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  function mondayOf(d) { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; }
  function addDays(d, n) { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() + n); return x; }
  const esc = v => String(v == null ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  function civilToday() {
    try {
      if (window.AthlevoCalendar && typeof window.AthlevoCalendar.localCivil === "function") {
        const tz = window.AthlevoCalendar.resolveTimezone(null);
        const c = window.AthlevoCalendar.localCivil(new Date(), tz);
        if (c && Number.isFinite(c.y)) return new Date(c.y, c.m - 1, c.d);
      }
    } catch (e) {}
    const n = new Date();
    return new Date(n.getFullYear(), n.getMonth(), n.getDate());
  }
  const todayISO = () => iso(civilToday());

  function activityDateKey(activity) {
    const raw = activity && (activity.start_date || activity.start_date_local);
    if (!raw) return null;
    const instant = raw instanceof Date ? raw : new Date(raw);
    if (Number.isNaN(instant.getTime())) {
      const s = String(raw);
      return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
    }
    try {
      if (window.AthlevoCalendar && typeof window.AthlevoCalendar.localCivil === "function") {
        const tz = window.AthlevoCalendar.resolveTimezone(null);
        const c = window.AthlevoCalendar.localCivil(instant, tz);
        if (c && Number.isFinite(c.y)) return `${c.y}-${pad(c.m)}-${pad(c.d)}`;
      }
    } catch (e) {}
    return iso(instant);
  }
  const num = v => (Number.isFinite(Number(v)) ? Number(v) : null);
  const isRest = s => s && typeof isRestSession === "function" && isRestSession(s);
  const isRun = a => /run/i.test(a && (a.sport_type || a.activity_type || a.name) || "");
  const isLong = s => s && (/long/i.test(String(s.session_type || "")) || Number(s.duration_minutes) >= 90);
  const isQuality = s => s && QUALITY_RE.test(String(s.session_type || ""));

  /* ── sport helpers ────────────────────────────────────────────────── */
  const CANON_SPORT_LABEL = {
    run: "Running", ride: "Cycling", strength: "Strength Training", swim: "Swimming",
    walk: "Walking", hike: "Hiking", mobility: "Mobility",
    cross_training: "Cross Training", rest: "Rest", other: "Activity"
  };
  const CANON_SPORT_SHORT = {
    run: "Run", ride: "Ride", strength: "Strength", swim: "Swim",
    walk: "Walk", hike: "Hike", mobility: "Mobility",
    cross_training: "Cross-train", rest: "Rest", other: "Activity"
  };
  /* Sport glyphs are the Material Design Icons silhouettes (@mdi/svg 7.4.47,
     Apache-2.0): run, bike, weight-lifter, swim, walk, hiking, yoga. One
     source set keeps the family consistent, and filled silhouettes read
     correctly at 20px where a stroked figure turns into loose sticks. */
  const sportSvg = path =>
    `<svg class="af-sport-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="${path}"/></svg>`;
  const SPORT_ICON = {
    run: sportSvg("M13.5,5.5C14.59,5.5 15.5,4.58 15.5,3.5C15.5,2.38 14.59,1.5 13.5,1.5C12.39,1.5 11.5,2.38 11.5,3.5C11.5,4.58 12.39,5.5 13.5,5.5M9.89,19.38L10.89,15L13,17V23H15V15.5L12.89,13.5L13.5,10.5C14.79,12 16.79,13 19,13V11C17.09,11 15.5,10 14.69,8.58L13.69,7C13.29,6.38 12.69,6 12,6C11.69,6 11.5,6.08 11.19,6.08L6,8.28V13H8V9.58L9.79,8.88L8.19,17L3.29,16L2.89,18L9.89,19.38Z"),
    ride: sportSvg("M5,20.5A3.5,3.5 0 0,1 1.5,17A3.5,3.5 0 0,1 5,13.5A3.5,3.5 0 0,1 8.5,17A3.5,3.5 0 0,1 5,20.5M5,12A5,5 0 0,0 0,17A5,5 0 0,0 5,22A5,5 0 0,0 10,17A5,5 0 0,0 5,12M14.8,10H19V8.2H15.8L13.86,4.93C13.57,4.43 13,4.1 12.4,4.1C11.93,4.1 11.5,4.29 11.2,4.6L7.5,8.29C7.19,8.6 7,9 7,9.5C7,10.13 7.33,10.66 7.85,10.97L11.2,13V18H13V11.5L10.75,9.85L13.07,7.5M19,20.5A3.5,3.5 0 0,1 15.5,17A3.5,3.5 0 0,1 19,13.5A3.5,3.5 0 0,1 22.5,17A3.5,3.5 0 0,1 19,20.5M19,12A5,5 0 0,0 14,17A5,5 0 0,0 19,22A5,5 0 0,0 24,17A5,5 0 0,0 19,12M16,4.8C17,4.8 17.8,4 17.8,3C17.8,2 17,1.2 16,1.2C15,1.2 14.2,2 14.2,3C14.2,4 15,4.8 16,4.8Z"),
    strength: sportSvg("M12 5C10.89 5 10 5.89 10 7S10.89 9 12 9 14 8.11 14 7 13.11 5 12 5M22 1V6H20V4H4V6H2V1H4V3H20V1H22M15 11.26V23H13V18H11V23H9V11.26C6.93 10.17 5.5 8 5.5 5.5L5.5 5H7.5L7.5 5.5C7.5 8 9.5 10 12 10S16.5 8 16.5 5.5L16.5 5H18.5L18.5 5.5C18.5 8 17.07 10.17 15 11.26Z"),
    swim: sportSvg("M2,18C4.22,17 6.44,16 8.67,16C10.89,16 13.11,18 15.33,18C17.56,18 19.78,16 22,16V19C19.78,19 17.56,21 15.33,21C13.11,21 10.89,19 8.67,19C6.44,19 4.22,20 2,21V18M8.67,13C7.89,13 7.12,13.12 6.35,13.32L11.27,9.88L10.23,8.64C10.09,8.47 10,8.24 10,8C10,7.66 10.17,7.35 10.44,7.17L16.16,3.17L17.31,4.8L12.47,8.19L17.7,14.42C16.91,14.75 16.12,15 15.33,15C13.11,15 10.89,13 8.67,13M18,7A2,2 0 0,1 20,9A2,2 0 0,1 18,11A2,2 0 0,1 16,9A2,2 0 0,1 18,7Z"),
    walk: sportSvg("M14.12,10H19V8.2H15.38L13.38,4.87C13.08,4.37 12.54,4.03 11.92,4.03C11.74,4.03 11.58,4.06 11.42,4.11L6,5.8V11H7.8V7.33L9.91,6.67L6,22H7.8L10.67,13.89L13,17V22H14.8V15.59L12.31,11.05L13.04,8.18M14,3.8C15,3.8 15.8,3 15.8,2C15.8,1 15,0.2 14,0.2C13,0.2 12.2,1 12.2,2C12.2,3 13,3.8 14,3.8Z"),
    hike: sportSvg("M17.47 8.67H19V23H17.47V12.6C16.67 12.44 15.92 12.14 15.21 11.71S13.9 10.78 13.39 10.2L12.77 13.27L15 15.47V23H13V17L10.76 14.8L8.89 23H6.73C6.73 23 9.86 7.22 9.89 7.09C10 6.61 10.22 6.24 10.59 6C10.96 5.73 11.33 5.6 11.71 5.6C12.1 5.6 12.46 5.69 12.79 5.87C13.13 6.04 13.39 6.29 13.58 6.61L14.64 8.24C14.93 8.78 15.32 9.25 15.81 9.63S16.86 10.3 17.47 10.5V8.67M8.55 5.89L7.4 5.65C6.83 5.5 6.31 5.62 5.84 5.94C5.38 6.26 5.1 6.7 5 7.28L4.19 11.26C4.16 11.55 4.22 11.81 4.38 12.05C4.54 12.29 4.75 12.42 5 12.46L7.21 12.89L8.55 5.89M13 1C11.9 1 11 1.9 11 3S11.9 5 13 5 15 4.11 15 3 14.11 1 13 1Z"),
    mobility: sportSvg("M13 2C11.9 2 11 2.9 11 4C11 5.11 11.9 6 13 6C14.11 6 15 5.11 15 4C15 2.9 14.11 2 13 2M4 7V9H10V15L4.93 20.07L6.34 21.5L13.06 14.77L17 17.13V21H19V16.57C19 16.21 18.82 15.89 18.5 15.71L15 13.6V9H21V7H4Z")
  };
  const canonSport = a => {
    const SC = window.SportClassification;
    if (SC) return SC.canonicalSportOf(a);
    const s = String(a.sport_type || a.activity_type || "").toLowerCase();
    if (/ride|bike|cycl/.test(s)) return "ride";
    if (/swim/.test(s)) return "swim";
    if (/weight|gym|strength/.test(s)) return "strength";
    if (/walk/.test(s)) return "walk";
    if (/hike/.test(s)) return "hike";
    return "run";
  };
  const sportLabel = a => CANON_SPORT_LABEL[canonSport(a)] || "Activity";
  const sportShort = a => CANON_SPORT_SHORT[canonSport(a)] || "Activity";
  const sportIcon = a => SPORT_ICON[canonSport(a)] || SPORT_ICON.run;
  const SPORT_THEME = {
    run: "run", ride: "ride", strength: "strength", swim: "swim",
    walk: "walk", hike: "walk", mobility: "other", cross_training: "other",
    rest: "other", other: "other"
  };
  const sportTheme = a => SPORT_THEME[canonSport(a)] || "other";

  /* ── data (read-only, RLS) ────────────────────────────────────────── */
  /* Opening the tab, moving between weeks and opening an activity from Home can each start a
     load. Only the newest one fills the calendar; weekSettled() waits for that one. */
  let weekLoadSeq = 0, weekLoad = Promise.resolve(), loadedWeek = null;
  // "ready", "loading" or "failed": an empty day only means "No training scheduled" once it is ready.
  let weekState = "ready";
  async function loadWeek(monday) {
    const seq = ++weekLoadSeq;
    // Reloading the week on screen keeps it there meanwhile, instead of "No training scheduled".
    if (loadedWeek !== iso(monday)) { byDate = {}; actById = {}; loadedWeek = null; weekState = "loading"; }
    const reading = readWeek(monday);
    weekLoad = reading.catch(() => null);
    const week = await reading;
    if (seq !== weekLoadSeq) return;
    const failed = !week || week.failed;
    // A reload that fails leaves the week on screen as it was.
    if (failed && loadedWeek === iso(monday)) return;
    weekState = failed ? "failed" : "ready";
    byDate = week ? week.byDate : {}; actById = week ? week.actById : {};
    loadedWeek = failed ? null : iso(monday);
  }
  async function weekSettled() {
    let current;
    do { current = weekLoad; await current; } while (current !== weekLoad);
  }
  async function readWeek(monday) {
    const byDate = {}, actById = {};
    const start = iso(monday), end = iso(addDays(monday, 6));
    const actStart = iso(addDays(monday, -1)), actEnd = iso(addDays(monday, 7));
    let user = null;
    try { user = (await supabaseClient.auth.getUser()).data.user; } catch (e) {}
    if (!user) return null;
    const base = table => supabaseClient.from(table).select("*").eq("user_id", user.id);

    const [sessRes, actRes] = await Promise.all([
      base("training_sessions").gte("session_date", start).lte("session_date", end),
      // Rows flagged as duplicates (raw_data.superseded) are excluded, as everywhere else in the app.
      base("activities").is("raw_data->superseded", null).gte("start_date", actStart + "T00:00:00").lte("start_date", actEnd + "T23:59:59.999")
    ].map(p => p.then(r => r).catch(error => ({ data: [], error }))));

    // A coach's draft is not the athlete's workout until it is published.
    const sessions = ((sessRes && sessRes.data) || []).filter(s => s.coach_draft !== true);
    let acts = (actRes && actRes.data) || [];
    // The same session imported from two services is shown once.
    if (window.AthlevoHomeActivity && typeof window.AthlevoHomeActivity.dedupeActivities === "function") {
      acts = window.AthlevoHomeActivity.dedupeActivities(acts);
    }
    if (sessions.length) hasAnyPlan = true;

    let execs = [];
    const sessionIds = sessions.map(s => s.id).filter(id => id != null);
    if (sessionIds.length) {
      try {
        const r = await base("workout_execution_records").in("training_session_id", sessionIds);
        execs = (r && r.data) || [];
      } catch (e) { execs = []; }
    }

    // Reports on workouts nobody planned hang on the activity itself, not on a planned workout.
    const reportByActivity = {}, activityIds = acts.map(a => a.id).filter(id => id != null);
    if (activityIds.length) {
      try {
        const r = await base("workout_execution_records").is("training_session_id", null).in("imported_activity_id", activityIds);
        ((r && r.data) || []).forEach(e => { reportByActivity[String(e.imported_activity_id)] = e; });
      } catch (e) {}
    }

    const execBySession = {};
    execs.forEach(e => { if (e.training_session_id != null) execBySession[String(e.training_session_id)] = e; });

    // A day can hold several independent workouts (slot 0, 1, 2…). `session`/`execution` stay the
    // day's first workout so every older reader keeps working; `sessions` lists all of them.
    sessions.slice().sort((a, b) => (Number(a.slot) || 0) - (Number(b.slot) || 0)).forEach(s => {
      const d = String(s.session_date).slice(0, 10);
      byDate[d] = byDate[d] || { activities: [] };
      const execution = s.id != null ? (execBySession[String(s.id)] || null) : null;
      byDate[d].sessions = byDate[d].sessions || [];
      byDate[d].sessions.push({ session: s, execution });
      if (!byDate[d].session) { byDate[d].session = s; byDate[d].execution = execution; }
    });
    acts.forEach(a => {
      const d = activityDateKey(a);
      if (!d) return;
      byDate[d] = byDate[d] || { activities: [] };
      if (reportByActivity[String(a.id)]) a.extra_report = reportByActivity[String(a.id)];
      byDate[d].activities.push(a);
      if (a.id != null) actById[String(a.id)] = a;
    });
    return { byDate, actById, failed: !!(sessRes && sessRes.error) };
  }

  /* The workouts of a day, always as a list (also for maps built before several-per-day existed). */
  function dayItems(entry) {
    if (!entry) return [];
    if (Array.isArray(entry.sessions) && entry.sessions.length) return entry.sessions;
    return entry.session ? [{ session: entry.session, execution: entry.execution || null }] : [];
  }

  function statusOf(entry) {
    if (!entry) return null;
    const items = dayItems(entry).filter(it => !isRest(it.session));
    if (items.length > 1) {
      const st = items.map(it => it.execution && it.execution.status);
      if (st.every(v => v === "skipped")) return "skip";
      if (st.every(v => v === "completed" || v === "modified")) return st.some(v => v === "modified") ? "mod" : "done";
      return "planned";
    }
    const s = entry.session, ex = entry.execution;
    if (isRest(s)) return "rest";
    if (ex) { if (ex.status === "completed") return "done"; if (ex.status === "modified") return "mod"; if (ex.status === "skipped") return "skip"; }
    if (s) return "planned";
    if (entry.activities && entry.activities.length) return "activity";
    return null;
  }

  /* ══════════════════════════════════════════════════════════════════
   *  PART 1 — CLEAN TRAIN SCREEN
   * ══════════════════════════════════════════════════════════════════ */

  /* ── compact calendar strip ──────────────────────────────────────── */
  function prefersReducedMotion() {
    return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }

  function monthText(monday) {
    // A week in two months names both, so the selected day is never under the wrong month.
    const sunday = addDays(monday, 6), first = MONTHS[monday.getMonth()], last = MONTHS[sunday.getMonth()];
    return (first === last ? last : first.slice(0, 3) + " \u2013 " + last.slice(0, 3)) + " " + sunday.getFullYear();
  }

  function weekDaysHtml(monday) {
    const tISO = todayISO();
    let html = "";
    for (let i = 0; i < 7; i++) {
      const d = addDays(monday, i), dISO = iso(d), st = statusOf(byDate[dISO]);
      const cls = ["tc-day"]; if (dISO === selected) cls.push("sel"); if (dISO === tISO) cls.push("today");
      html += `<button class="${cls.join(" ")}" type="button" data-date="${dISO}" aria-pressed="${dISO === selected ? "true" : "false"}">
        <span class="tc-dow">${DOW[i]}</span><span class="tc-num">${d.getDate()}</span><span class="tc-dot ${st || ""}"></span></button>`;
    }
    return html;
  }

  function render() {
    const cal = document.getElementById("trainCalendar");
    if (!cal) return;
    weekSlideLock = false;
    cal.innerHTML = `
      <div class="tc-head">
        <span class="tc-month">${monthText(weekStart)}</span>
        <div class="tc-nav">
          <button class="tc-today" type="button" onclick="AthlevoTrainCalendar.goToday()">Today</button>
          <button class="tc-btn" type="button" aria-label="Previous week" onclick="AthlevoTrainCalendar.prevWeek()">‹</button>
          <button class="tc-btn" type="button" aria-label="Next week" onclick="AthlevoTrainCalendar.nextWeek()">›</button>
        </div>
      </div>
      <div class="tc-week-viewport">
        <div class="tc-week-track">
          <div class="tc-week">${weekDaysHtml(weekStart)}</div>
        </div>
      </div>`;
    bindCalendarInteractions(cal);
    renderActivityFeed();
    clearTrainExtras();
    releaseTrainScrollLock();
  }

  /* ── format helpers ──────────────────────────────────────────────── */
  function fmtDayHeader(dISO) {
    const [y, m, d] = dISO.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    const dow = DOW_FULL[(dt.getDay() + 6) % 7];
    return `${dow}, ${MONTHS_SHORT[m - 1]} ${d}`;
  }
  function fmtPace(s) { s = Math.round(s); return `${Math.floor(s / 60)}:${pad(s % 60)}`; }
  function fmtDuration(sec) {
    const m = Math.round(sec / 60);
    if (m < 60) return `${m}m`;
    const h = Math.floor(m / 60), rm = m % 60;
    return rm > 0 ? `${h}h${rm}m` : `${h}h`;
  }
  function fmtSplitClock(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    return `${Math.floor(s / 60)}:${pad(s % 60)}`;
  }

  /* ── compute load from activity ──────────────────────────────────── */
  function activityLoad(a) {
    // Check raw_data for training load / TRIMP
    const raw = a && a.raw_data && typeof a.raw_data === "object" ? a.raw_data : {};
    if (num(raw.training_load) > 0) return Math.round(raw.training_load);
    if (num(raw.trimp) > 0) return Math.round(raw.trimp);
    // Simple TRIMP estimate from HR and duration
    if (a.average_heartrate && a.moving_time_seconds) {
      const hr = a.average_heartrate;
      const min = a.moving_time_seconds / 60;
      // Simplified TRIMP: duration * HR-intensity factor
      const intensity = Math.max(0, (hr - 60) / 120);
      return Math.round(min * intensity);
    }
    return null;
  }

  /* ── activity metrics line ───────────────────────────────────────── */
  function activityRpe(a, ex) {
    if (ex && num(ex.actual_rpe) > 0) return num(ex.actual_rpe);
    const raw = a && a.raw_data && typeof a.raw_data === "object" ? a.raw_data : {};
    if (num(raw.perceived_exertion) > 0) return num(raw.perceived_exertion);
    if (num(raw.icu_rpe) > 0) return num(raw.icu_rpe);
    if (num(raw.rpe) > 0) return num(raw.rpe);
    return null;
  }
  function strengthVolume(a) {
    const raw = a && a.raw_data && typeof a.raw_data === "object" ? a.raw_data : {};
    if (num(raw.total_volume_kg) > 0) return Math.round(raw.total_volume_kg) + " kg";
    if (num(raw.total_volume) > 0) return Math.round(raw.total_volume) + " kg";
    return null;
  }
  function activityPower(a) {
    const raw = a && a.raw_data && typeof a.raw_data === "object" ? a.raw_data : {};
    return num(raw.average_power_watts) || num(raw.average_watts) || num(raw.icu_average_watts) || null;
  }
  function cardMetricItems(a, ex) {
    const sport = canonSport(a);
    const items = [];
    const lines = [];
    const push = (label, value) => {
      if (value != null && value !== "" && value !== "—") items.push({ label, value: String(value) });
    };
    const line = (...parts) => {
      const clean = parts.filter(v => v != null && v !== "" && v !== "—");
      if (clean.length) lines.push(clean.join(" · "));
    };

    const dist = (a.distance_meters && sport !== "strength" && sport !== "mobility")
      ? (a.distance_meters / 1000).toFixed(1) + " km" : null;
    const dur = a.moving_time_seconds ? fmtDuration(a.moving_time_seconds) : null;
    const loadVal = activityLoad(a);
    const load = loadVal ? "Load " + loadVal : null;
    const rpeVal = activityRpe(a, ex);
    const rpe = rpeVal ? "RPE " + rpeVal : null;
    const hr = a.average_heartrate ? Math.round(a.average_heartrate) + " bpm" : null;

    if (sport === "strength" || sport === "mobility") {
      if (dur) push("Duration", dur);
      if (loadVal) push("Load", String(loadVal));
      const vol = strengthVolume(a);
      if (vol) push("Volume", vol);
      line(dur, load);
      if (vol) lines.push(vol);
      return { sport, items, lines };
    }

    if (dist) push("Distance", dist);
    if (dur) push("Duration", dur);
    line(dist, dur);

    if (sport === "ride") {
      const spd = (a.distance_meters && a.moving_time_seconds)
        ? ((a.distance_meters / a.moving_time_seconds) * 3.6).toFixed(1) + " km/h" : null;
      if (spd) push("Average speed", spd);
      if (hr) push("HR", hr);
      line(spd, hr);
      const pwrVal = activityPower(a);
      const pwr = pwrVal > 0 ? Math.round(pwrVal) + " W" : null;
      if (pwr) push("Average power", pwr);
      if (loadVal) push("Load", String(loadVal));
      line(load, pwr);
      return { sport, items, lines };
    }

    let pace = null;
    if (a.distance_meters && a.moving_time_seconds) {
      if (sport === "swim") {
        pace = fmtPace(a.moving_time_seconds / (a.distance_meters / 100)) + "/100m";
      } else if (sport === "run" || sport === "walk" || sport === "hike") {
        pace = fmtPace(a.moving_time_seconds / (a.distance_meters / 1000)) + "/km";
      }
      if (pace) push("Average pace", pace);
    }
    if (hr) push("HR", hr);
    line(pace, hr);
    if (loadVal) push("Load", String(loadVal));
    if (rpeVal) push("RPE", String(rpeVal));
    line(load, rpe);
    return { sport, items, lines };
  }
  function activityMetrics(a) {
    const packed = cardMetricItems(a);
    return (packed.lines && packed.lines.length ? packed.lines : packed.items.map(i => i.value)).join(" · ");
  }
  function matchedPlanNote(session) {
    if (!session) return "";
    const sType = typeof formatSessionType === "function"
      ? formatSessionType(session.session_type)
      : String(session.session_type || "").replace(/[_-]+/g, " ");
    const title = (session.title && String(session.title).trim()) || sType;
    if (title) return `<span class="af-card-plan">Planned: ${esc(title)}</span>`;
    return `<span class="af-card-plan">Completed as planned</span>`;
  }

  /* ── completed-card mini profile (real laps / segments / cached streams) */
  function storedRecognition(a) {
    if (window.AthlevoCoach && typeof AthlevoCoach.getStoredRecognition === "function") {
      return AthlevoCoach.getStoredRecognition(a);
    }
    const r = a && ((a.raw_data && a.raw_data.recognition) || a.recognition) || null;
    return r && r.workoutType ? r : null;
  }
  function lapList(a) {
    const raw = a && a.raw_data && typeof a.raw_data === "object" ? a.raw_data : {};
    const laps = raw.laps || raw.splits || a.laps || a.splits;
    return Array.isArray(laps) ? laps : [];
  }
  function lapDistanceM(lap) {
    const d = num(lap && (lap.distance_meters || lap.distance));
    return d > 0 ? d : null;
  }
  function lapTimeSec(lap) {
    const t = num(lap && (lap.moving_time_seconds || lap.moving_time || lap.elapsed_time || lap.time_seconds));
    return t > 0 ? t : null;
  }
  function expandWeighted(points) {
    const usable = (points || []).filter(p => p && Number.isFinite(p.value) && p.weight > 0);
    if (usable.length < 2) return null;
    const total = usable.reduce((s, p) => s + p.weight, 0);
    const out = [];
    usable.forEach(p => {
      const n = Math.max(2, Math.round((p.weight / total) * 72));
      for (let i = 0; i < n; i += 1) out.push(p.value);
    });
    return out.length >= 2 ? out : null;
  }
  function downsampleValues(values, cap) {
    if (!values || values.length <= cap) return values ? values.slice() : [];
    const step = Math.ceil(values.length / cap);
    const out = [];
    for (let i = 0; i < values.length; i += step) out.push(values[i]);
    return out;
  }
  function cachedStreamProfile(a, sport) {
    const AS = window.AthlevoActivityStreams;
    if (!AS) return null;
    const id = a && a.id != null ? String(a.id) : null;
    const streams = (id && AS.cacheGet(id)) || AS.streamsFromActivity(a);
    if (!AS.hasUsableStreams(streams)) return null;
    if (sport === "ride") {
      const power = AS.graphSeriesFor(streams, "power");
      if (power && power.filter(Number.isFinite).length >= 3) return { values: downsampleValues(power, 80), invert: false };
      if (streams.velocity && streams.velocity.filter(Number.isFinite).length >= 3) {
        return { values: downsampleValues(streams.velocity, 80), invert: false };
      }
      return null;
    }
    if (sport === "strength" || sport === "mobility") {
      const power = AS.graphSeriesFor(streams, "power");
      return power && power.filter(Number.isFinite).length >= 3
        ? { values: downsampleValues(power, 80), invert: false } : null;
    }
    const pace = AS.graphSeriesFor(streams, "pace");
    if (pace && pace.filter(Number.isFinite).length >= 3) return { values: downsampleValues(pace, 80), invert: true };
    if (streams.velocity && streams.velocity.filter(Number.isFinite).length >= 3) {
      return { values: downsampleValues(streams.velocity, 80), invert: false };
    }
    return null;
  }
  function lapProfileSeries(a, sport) {
    const laps = lapList(a);
    if (laps.length < 2) return null;
    if (sport === "ride") {
      const power = expandWeighted(laps.map(lap => ({
        value: num(lap.average_watts || lap.average_power_watts || lap.avg_watts),
        weight: lapTimeSec(lap) || 1
      })));
      if (power) return { values: power, invert: false };
      const speed = expandWeighted(laps.map(lap => {
        const dist = lapDistanceM(lap), time = lapTimeSec(lap);
        const spd = (dist > 0 && time > 0) ? dist / time : num(lap.average_speed);
        return { value: spd, weight: time || 1 };
      }));
      return speed ? { values: speed, invert: false } : null;
    }
    if (sport === "strength" || sport === "mobility") return null;
    const pace = expandWeighted(laps.map(lap => {
      const dist = lapDistanceM(lap), time = lapTimeSec(lap);
      let value = null;
      if (dist > 20 && time > 0) value = time / (dist / 1000);
      else if (num(lap.average_speed) > 0.3) value = 1000 / num(lap.average_speed);
      else value = num(lap.average_pace || lap.pace);
      return { value, weight: time || (dist > 0 ? dist : 1) };
    }));
    return pace ? { values: pace, invert: true } : null;
  }
  function segmentProfileSeries(a, sport) {
    if (sport === "strength" || sport === "mobility") return null;
    const rec = storedRecognition(a);
    const segs = rec && Array.isArray(rec.segments) ? rec.segments : [];
    const points = segs.map(s => {
      if (!s || !(Number(s.duration) > 0)) return null;
      let value = num(s.avgPace || s.pace || s.average_pace);
      if (!(value > 0) && Number(s.distance) > 20 && Number(s.duration) > 0) {
        value = Number(s.duration) / (Number(s.distance) / 1000);
      }
      return value > 0 ? { value, weight: Number(s.duration) } : null;
    }).filter(Boolean);
    const values = expandWeighted(points);
    return values ? { values, invert: true } : null;
  }
  function cardProfileSeries(a) {
    if (!a) return null;
    const sport = canonSport(a);
    return cachedStreamProfile(a, sport) || lapProfileSeries(a, sport) || segmentProfileSeries(a, sport);
  }
  function renderCardProfileSvg(values, invert) {
    const sampled = downsampleValues(values, 96);
    const finite = sampled.filter(v => Number.isFinite(v));
    if (finite.length < 2) return "";
    const W = 320, H = 50, PAD_X = 0, PAD_Y = 4;
    let min = Math.min.apply(null, finite), max = Math.max.apply(null, finite);
    if (max === min) { min -= 1; max += 1; }
    const range = max - min;
    const pts = [];
    sampled.forEach((v, i) => {
      if (!Number.isFinite(v)) return;
      const x = PAD_X + (i / Math.max(1, sampled.length - 1)) * (W - 2 * PAD_X);
      const norm = (v - min) / range;
      const y = invert
        ? PAD_Y + norm * (H - 2 * PAD_Y)
        : H - PAD_Y - norm * (H - 2 * PAD_Y);
      pts.push(x.toFixed(1) + "," + y.toFixed(1));
    });
    if (pts.length < 2) return "";
    const line = "M" + pts.join("L");
    const fill = "M0," + H + "L" + pts.join("L") + "L" + W + "," + H + "Z";
    return `<svg class="af-card-profile-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
      <path d="${fill}" fill="currentColor" fill-opacity=".32"/>
      <path d="${line}" fill="none" stroke="currentColor" stroke-width="2.25" vector-effect="non-scaling-stroke"/>
    </svg>`;
  }
  function cardMiniProfile(a) {
    const series = cardProfileSeries(a);
    if (!series || !series.values) return "";
    const svg = renderCardProfileSvg(series.values, !!series.invert);
    if (!svg) return "";
    return `<div class="af-card-profile" aria-hidden="true">${svg}</div>`;
  }

  /* ── Segmented workout strip for completed activity cards ────────── */
  /*
   * Builds a horizontal segmented strip: red = work, gray = easy/recovery.
   * Segment widths are proportional to duration. Heights vary slightly by
   * relative intensity. Uses real data in priority order:
   *   1. Recognition segments (kind: warmup/work/recovery/cooldown/steady)
   *   2. Lap data with pace-based classification
   *   3. Single block fallback from activity summary
   */
  function classifyLapIntensity(lap, medianPace) {
    const dist = lapDistanceM(lap), time = lapTimeSec(lap);
    if (!dist || !time || dist < 20) return "easy";
    const pace = time / (dist / 1000);
    // If pace is > 8% faster than median, it's work
    if (medianPace && pace < medianPace * 0.92) return "work";
    return "easy";
  }

  function stripSegmentsFromRecognition(a) {
    const rec = storedRecognition(a);
    if (!rec || !Array.isArray(rec.segments)) return null;
    const segs = rec.segments.filter(s => s && Number(s.duration) > 0);
    const structured = segs.filter(s => s.kind && s.kind !== "steady");
    if (structured.length < 1) {
      // Single steady segment — use it but don't fabricate structure
      if (segs.length === 1) return [{
        duration: Number(segs[0].duration),
        intensity: "easy",
        relativeEffort: 0.4
      }];
      return null;
    }
    return structured.map(s => {
      const isWork = s.kind === "work";
      const isRecovery = s.kind === "recovery" || s.kind === "cooldown" || s.kind === "warmup";
      return {
        duration: Number(s.duration),
        intensity: isWork ? "work" : "easy",
        relativeEffort: isWork ? 0.85 : (s.kind === "warmup" || s.kind === "cooldown" ? 0.4 : 0.3)
      };
    });
  }

  function stripSegmentsFromLaps(a) {
    const sport = canonSport(a);
    if (sport === "strength" || sport === "mobility") return null;
    const laps = lapList(a);
    if (laps.length < 2) return null;
    // Compute median pace for classification
    const paces = laps.map(lap => {
      const dist = lapDistanceM(lap), time = lapTimeSec(lap);
      return (dist && dist > 20 && time) ? time / (dist / 1000) : null;
    }).filter(p => p != null).sort((a, b) => a - b);
    const medianPace = paces.length ? paces[Math.floor(paces.length / 2)] : null;
    // Check if there's meaningful variation (>8% spread between fast and slow quartile)
    const hasMeaningfulVariation = paces.length >= 3 &&
      (paces[Math.floor(paces.length * 0.75)] - paces[Math.floor(paces.length * 0.25)]) >
      paces[Math.floor(paces.length * 0.25)] * 0.08;

    return laps.map(lap => {
      const time = lapTimeSec(lap) || 60;
      let intensity = "easy";
      let effort = 0.4;
      if (hasMeaningfulVariation) {
        intensity = classifyLapIntensity(lap, medianPace);
        if (intensity === "work") effort = 0.85;
      }
      return { duration: time, intensity, relativeEffort: effort };
    }).filter(s => s.duration > 0);
  }

  function stripSegmentsFromSummary(a) {
    const sport = canonSport(a);
    const dur = num(a.moving_time_seconds) || num(a.elapsed_time_seconds);
    if (!dur || dur <= 0) return null;
    // For strength / mobility, return a neutral single block
    if (sport === "strength" || sport === "mobility") {
      return [{ duration: dur, intensity: "neutral", relativeEffort: 0.5 }];
    }
    // Check recognition for workout type to determine if this was quality
    const rec = storedRecognition(a);
    const type = rec && rec.workoutType ? rec.workoutType : "";
    const isQuality = /Threshold|VO2|Interval|Tempo|Repetition|Hill|Speed|Race|Time Trial/i.test(type);
    return [{
      duration: dur,
      intensity: isQuality ? "work" : "easy",
      relativeEffort: isQuality ? 0.7 : 0.4
    }];
  }

  function buildStripSegments(a) {
    return stripSegmentsFromRecognition(a)
      || stripSegmentsFromLaps(a)
      || stripSegmentsFromSummary(a)
      || [];
  }

  function cardWorkoutStrip(a) {
    if (!a) return "";
    const sport = canonSport(a);
    const segments = buildStripSegments(a);
    if (!segments.length) return "";
    const totalDur = segments.reduce((s, seg) => s + seg.duration, 0);
    if (totalDur <= 0) return "";

    const blocks = segments.map(seg => {
      const widthPct = (seg.duration / totalDur) * 100;
      // Height: 24px base, up to 38px for max effort
      const minH = 20, maxH = 36;
      const h = Math.round(minH + (seg.relativeEffort || 0.4) * (maxH - minH));
      let cls = "af-strip-seg";
      if (seg.intensity === "work") cls += " af-strip-seg--work";
      else if (seg.intensity === "neutral") cls += " af-strip-seg--neutral";
      else cls += " af-strip-seg--easy";
      return `<div class="${cls}" style="flex-basis:${widthPct.toFixed(2)}%;height:${h}px" aria-hidden="true"></div>`;
    }).join("");

    return `<div class="af-card-strip" aria-label="Workout structure" aria-hidden="true">${blocks}</div>`;
  }

  /* ── Intervals.icu-style card: bar graph of the workout + split label ──
   * One bar per slice of the workout (about 48), as tall as the effort in that slice
   * (speed, or power for rides) and coloured by how hard it was against the rest of
   * the same workout. Data, best first: cached/stored streams, laps, recognised
   * segments. With only an average there is a flat, faded bar and no split label.
   */
  const ICU_BARS = 48;
  const SPLIT_SPORTS = new Set(["run", "walk", "hike"]);
  const STRUCTURED_RE = /Interval|Threshold|VO2|Repetition|Hill|Speed|Fartlek|Tempo|Race|Time Trial/i;

  function meanOf(list) {
    const v = list.filter(Number.isFinite);
    return v.length ? v.reduce((t, x) => t + x, 0) / v.length : null;
  }
  function percentile(sorted, p) {
    if (!sorted.length) return null;
    const i = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * p)));
    return sorted[i];
  }
  function bucketMeans(values, n) {
    const count = Math.min(n, values.length);
    const per = values.length / count;
    const out = [];
    for (let i = 0; i < count; i += 1) {
      const from = Math.floor(i * per);
      const to = Math.max(from + 1, Math.floor((i + 1) * per));
      out.push(meanOf(values.slice(from, to)));
    }
    return out;
  }
  /* Effort series (higher = harder) from the best available source. */
  function effortSeries(a) {
    const prof = cardProfileSeries(a);
    if (!prof || !prof.values) return null;
    const values = prof.values.map(v => (Number.isFinite(v) && v > 0) ? (prof.invert ? 1 / v : v) : null);
    if (values.filter(v => v != null).length < 3) return null;
    return { values, invert: !!prof.invert };
  }
  function graphSource(a) {
    const AS = window.AthlevoActivityStreams;
    const id = a && a.id != null ? String(a.id) : null;
    if (AS && typeof AS.hasUsableStreams === "function") {
      const streams = (id && AS.cacheGet(id)) || AS.streamsFromActivity(a);
      if (streams && AS.hasUsableStreams(streams)) return "streams";
    }
    return lapList(a).length >= 2 ? "laps" : "segments";
  }
  /* Positive, even or negative split: average pace of the first half against the second. */
  function splitInfo(a, series) {
    const sport = canonSport(a);
    if (!SPLIT_SPORTS.has(sport) || !series || !series.invert) return null;
    if (!(num(a.moving_time_seconds) >= 900)) return null;
    const rec = storedRecognition(a);
    if (rec && STRUCTURED_RE.test(String(rec.workoutType || ""))) return null;
    const v = series.values.filter(Number.isFinite);
    if (v.length < 8) return null;
    const mean = meanOf(v);
    const sd = Math.sqrt(meanOf(v.map(x => (x - mean) * (x - mean))));
    if (!(mean > 0) || sd / mean > 0.12) return null;          // repeats or stops: a split says little
    const half = Math.floor(v.length / 2);
    const m1 = meanOf(v.slice(0, half)), m2 = meanOf(v.slice(v.length - half));
    if (!(m1 > 0) || !(m2 > 0)) return null;
    const p1 = 1 / m1, p2 = 1 / m2;                            // effort is 1 / (sec per km)
    const rel = (p2 - p1) / p1;
    const kind = rel <= -0.015 ? "negative" : rel >= 0.015 ? "positive" : "even";
    return { kind, p1, p2 };
  }
  const SPLIT_WORD = { negative: "Negative split", positive: "Positive split", even: "Even split" };
  const SPLIT_ARROW = {
    negative: '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2 3.5 6 8l4-4.5M6 8V1.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" transform="rotate(180 6 6)"/></svg>',
    positive: '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2 3.5 6 8l4-4.5M6 8V1.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    even: '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2 4.5h8M2 7.5h8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>'
  };
  function graphModel(a) {
    const sport = canonSport(a);
    if (sport === "strength" || sport === "mobility") return null;
    const series = effortSeries(a);
    if (!series) {
      if (!(num(a.moving_time_seconds) > 0)) return null;
      return { source: "summary", bars: [], flat: true, split: null };
    }
    const bars = bucketMeans(series.values, ICU_BARS).map(v => (Number.isFinite(v) ? v : 0));
    const sorted = bars.filter(x => x > 0).sort((x, y) => x - y);
    const top = percentile(sorted, 0.95) || 1;
    const median = percentile(sorted, 0.5) || top;
    const out = bars.map(v => {
      const h = Math.min(1, Math.max(0.1, v / top));
      const r = v / median;
      const band = r < 0.88 ? 1 : r < 1.06 ? 2 : r < 1.18 ? 3 : r < 1.35 ? 4 : 5;
      return { h: Math.round(Math.pow(h, 1.5) * 100), band, empty: !(v > 0) };
    });
    return { source: graphSource(a), bars: out, flat: false, split: splitInfo(a, series) };
  }
  function axisLabels(a) {
    const dist = num(a.distance_meters) > 0 ? a.distance_meters / 1000 : null;
    if (dist && canonSport(a) !== "swim") {
      const f = n => (n >= 10 ? n.toFixed(0) : n.toFixed(1));
      return ["0", f(dist / 2), f(dist) + " km"];
    }
    const sec = num(a.moving_time_seconds);
    if (!(sec > 0)) return null;
    const clock = t => { const m = Math.round(t / 60); return m >= 60 ? Math.floor(m / 60) + ":" + pad(m % 60) : m + " min"; };
    return ["0", clock(sec / 2), clock(sec)];
  }
  /* A plain-language summary of the chart, for screen readers (values, not looks). */
  function graphSummary(a, model) {
    const axis = axisLabels(a);
    const span = axis ? " across " + axis[2].replace(/ km$/, " kilometres").replace(/ min$/, " minutes") : "";
    if (model.flat) return "Average only. No detailed graph is available for this workout.";
    const sp = model.split;
    const splitText = sp ? ` First half average pace ${fmtPace(sp.p1)} per kilometre, second half ${fmtPace(sp.p2)}: ${SPLIT_WORD[sp.kind].toLowerCase()}.` : "";
    return `Effort over the workout${span}, ${model.bars.length} segments, taller bars are harder.${splitText}`;
  }
  /* The graph, its distance (or time) axis and the first-half / second-half readout. */
  function icuChartHtml(a, model) {
    if (!model) return "";
    const label = esc(graphSummary(a, model));
    if (model.flat) {
      return `<span class="af-icu-chart"><span class="af-icu-graph af-icu-graph--flat" data-graph-source="summary" role="img" aria-label="${label}"><i></i></span><span class="af-icu-axis" aria-hidden="true"><span>Average only</span></span></span>`;
    }
    const bars = model.bars.map(b => `<i class="z${b.empty ? 0 : b.band}" style="height:${b.h}%"></i>`).join("");
    const axis = axisLabels(a);
    const axisHtml = axis ? `<span class="af-icu-axis" aria-hidden="true"><span>${esc(axis[0])}</span><span>${esc(axis[1])}</span><span>${esc(axis[2])}</span></span>` : "";
    const sp = model.split;
    const halves = sp ? `<span class="af-icu-halves"><span class="af-half"><small>First half</small><b>${esc(fmtPace(sp.p1))}</b></span>` +
      `<span class="af-split af-split--${sp.kind}">${SPLIT_ARROW[sp.kind]}${SPLIT_WORD[sp.kind]}</span>` +
      `<span class="af-half af-half--end"><small>Second half</small><b>${esc(fmtPace(sp.p2))}</b></span></span>` : "";
    return `<span class="af-icu-chart${sp ? " has-split" : ""}"><span class="af-icu-graph" data-graph-source="${model.source}" role="img" aria-label="${label}">${bars}</span>${axisHtml}${halves}</span>`;
  }

  /* RPE reads green when easy, amber in the middle, red when hard. */
  function rpeTone(v) { return v <= 3 ? "easy" : v <= 6 ? "mid" : "hard"; }
  const FEEL_FACES = { 1: "😄", 2: "🙂", 3: "😐", 4: "🙁", 5: "😣" };
  function activityFeel(a) {
    const raw = a && a.raw_data && typeof a.raw_data === "object" ? a.raw_data : {};
    const f = Math.round(num(raw.feel));
    return FEEL_FACES[f] || null;
  }

  /* ── selected-day model (planned + imported for ONE date) ───────── */
  function buildSelectedDayModel(dISO, entry, todayKey) {
    const REST = new Set(["rest", "rest_day", "restday", "off", "day_off"]);
    const session = entry && entry.session ? entry.session : null;
    const execution = entry && entry.execution ? entry.execution : null;
    const activities = Array.isArray(entry && entry.activities) ? entry.activities.slice() : [];
    const type = String(session && session.session_type || "").toLowerCase().replace(/[\s-]+/g, "_");
    const rest = !!(session && REST.has(type));
    const completed = !!(execution && (execution.status === "completed" || execution.status === "modified"));
    const skipped = !!(execution && execution.status === "skipped");
    const past = !!(dISO && todayKey && dISO < todayKey);
    const future = !!(dISO && todayKey && dISO > todayKey);
    const matchedId = execution && execution.imported_activity_id != null
      ? String(execution.imported_activity_id) : null;
    const matchedActs = [];
    const unmatchedActs = [];
    activities.forEach(a => {
      if (matchedId && a && a.id != null && String(a.id) === matchedId) matchedActs.push(a);
      else unmatchedActs.push(a);
    });
    if (completed && !matchedId && unmatchedActs.length === 1 && !matchedActs.length) {
      matchedActs.push(unmatchedActs.shift());
    }
    const hasActs = activities.length > 0;
    const missed = !!(session && !rest && past && !completed && !skipped && !hasActs);
    const showPlan = !!(session && !rest && (
      missed ||
      skipped ||
      (!completed && !hasActs) ||
      (!completed && hasActs) ||
      (completed && !matchedActs.length)
    ));
    return {
      date: dISO,
      session,
      execution,
      rest,
      empty: !session && !hasActs,
      missed,
      skipped,
      completed,
      past,
      future,
      showPlan,
      activities,
      matchedActs,
      unmatchedActs
    };
  }

  /* ── Planned workout structure strip ─────────────────────────────── */
  /*
   * Builds a visual representation of the PRESCRIBED workout structure.
   * Uses real session data: warmup[], main_set[], cooldown[] arrays,
   * duration_minutes, session_type, and recognized structure patterns.
   * Priority: 1) explicit structured steps  2) session-type heuristic
   *           3) single neutral block fallback
   */
  function parsePrescribedDuration(text) {
    if (!text || typeof text !== "string") return null;
    // "15 min warm-up" → 15*60, "8:00 threshold" → 480, "2km recovery" → ~600
    const minMatch = text.match(/(\d+)\s*(?:min|minutes?|m\b)/i);
    if (minMatch) return Number(minMatch[1]) * 60;
    const clockMatch = text.match(/(\d{1,2}):(\d{2})/);
    if (clockMatch) return Number(clockMatch[1]) * 60 + Number(clockMatch[2]);
    const secMatch = text.match(/(\d+)\s*(?:sec|seconds?|s\b)/i);
    if (secMatch) return Number(secMatch[1]);
    const kmMatch = text.match(/(\d+(?:\.\d+)?)\s*km/i);
    if (kmMatch) return Math.round(Number(kmMatch[1]) * 300); // ~5min/km estimate
    return null;
  }

  function parsePrescribedKind(text, sectionHint) {
    if (!text || typeof text !== "string") return sectionHint || "steady";
    const t = text.toLowerCase();
    if (/warm/i.test(t)) return "warmup";
    if (/cool/i.test(t)) return "cooldown";
    if (/recovery|jog|rest|walk/i.test(t)) return "recovery";
    if (QUALITY_RE.test(t)) return "work";
    if (/easy|steady|aerobic|endurance|long/i.test(t)) return "steady";
    return sectionHint || "steady";
  }

  function extractRepetitions(items) {
    // Parse "3 × 8 min threshold / 2 min recovery" patterns from main_set
    const segments = [];
    items.forEach(text => {
      if (!text || typeof text !== "string") return;
      // Check for repetition pattern: "3x8min threshold w/ 2min rest"
      const repMatch = text.match(/(\d+)\s*[x×]\s*(.*)/i);
      if (repMatch) {
        const reps = Number(repMatch[1]);
        const rest = repMatch[2];
        // Try to split work/recovery from the rest text
        const parts = rest.split(/\s*(?:w(?:\/|ith)|\+|,|\/)\s*/i);
        const workText = parts[0] || rest;
        const recText = parts[1] || null;
        const workDur = parsePrescribedDuration(workText) || 300;
        const recDur = recText ? (parsePrescribedDuration(recText) || 120) : 120;
        for (let i = 0; i < Math.min(reps, 12); i++) {
          segments.push({ kind: "work", duration: workDur, text: workText });
          if (i < reps - 1 && recDur > 0) {
            segments.push({ kind: "recovery", duration: recDur, text: recText || "Recovery" });
          }
        }
        return;
      }
      // Single item
      const kind = parsePrescribedKind(text, "work");
      const dur = parsePrescribedDuration(text) || 300;
      segments.push({ kind, duration: dur, text });
    });
    return segments;
  }

  function buildPlannedStripSegments(session) {
    if (!session) return [];
    const type = String(session.session_type || "").toLowerCase();
    const REST_TYPES = new Set(["rest", "rest_day", "off", "day_off"]);
    if (REST_TYPES.has(type.replace(/[\s-]+/g, "_"))) return [];

    // Coach-built workouts carry exact steps: draw those, not a parse of the text.
    if (session.structure && window.AthlevoStructuredWorkout) {
      const built = window.AthlevoStructuredWorkout.toSegments(session.structure, null)
        .filter(s => s.duration > 0);
      if (built.length) return built;
    }

    const warmup = Array.isArray(session.warmup) ? session.warmup.filter(Boolean) : [];
    const mainSet = Array.isArray(session.main_set) ? session.main_set.filter(Boolean) : [];
    const cooldown = Array.isArray(session.cooldown) ? session.cooldown.filter(Boolean) : [];
    const hasStructure = warmup.length > 0 || mainSet.length > 0 || cooldown.length > 0;

    if (hasStructure) {
      const segments = [];
      // Warmup
      warmup.forEach(text => {
        const dur = parsePrescribedDuration(text) || (num(session.duration_minutes) ? Math.round(num(session.duration_minutes) * 60 * 0.15) : 600);
        segments.push({ kind: "warmup", duration: dur });
      });
      // Main set — may contain repetitions
      const mainSegments = extractRepetitions(mainSet);
      if (mainSegments.length > 0) {
        segments.push(...mainSegments);
      } else {
        mainSet.forEach(text => {
          const kind = parsePrescribedKind(text, "work");
          const dur = parsePrescribedDuration(text) || 600;
          segments.push({ kind, duration: dur });
        });
      }
      // Cooldown
      cooldown.forEach(text => {
        const dur = parsePrescribedDuration(text) || (num(session.duration_minutes) ? Math.round(num(session.duration_minutes) * 60 * 0.1) : 300);
        segments.push({ kind: "cooldown", duration: dur });
      });
      return segments.filter(s => s.duration > 0);
    }

    // Fallback: use session_type + total duration to create simple block(s)
    const totalSec = (num(session.duration_minutes) || 45) * 60;
    const isQualitySession = QUALITY_RE.test(type);

    if (isQualitySession) {
      // Inferred structure: warmup 15% + work 70% + cooldown 15%
      const warmSec = Math.round(totalSec * 0.15);
      const coolSec = Math.round(totalSec * 0.15);
      const workSec = totalSec - warmSec - coolSec;
      return [
        { kind: "warmup", duration: warmSec },
        { kind: "work", duration: workSec },
        { kind: "cooldown", duration: coolSec }
      ];
    }

    // Simple single block for easy/long/steady runs
    return [{ kind: "steady", duration: totalSec }];
  }

  function plannedWorkoutStrip(session) {
    const segments = buildPlannedStripSegments(session);
    if (!segments.length) return "";
    const totalDur = segments.reduce((s, seg) => s + seg.duration, 0);
    if (totalDur <= 0) return "";

    const KIND_TO_CLS = {
      work: "af-pstrip-seg--work",
      warmup: "af-pstrip-seg--warm",
      recovery: "af-pstrip-seg--recovery",
      cooldown: "af-pstrip-seg--cool",
      steady: "af-pstrip-seg--steady"
    };

    const blocks = segments.map(seg => {
      const widthPct = (seg.duration / totalDur) * 100;
      const cls = "af-pstrip-seg " + (KIND_TO_CLS[seg.kind] || "af-pstrip-seg--steady");
      return `<div class="${cls}" style="flex-basis:${widthPct.toFixed(2)}%" aria-hidden="true"></div>`;
    }).join("");

    return `<div class="af-pstrip" aria-label="Planned workout structure" aria-hidden="true">${blocks}</div>`;
  }

  function plannedCardSportIcon(session) {
    // Determine sport from session type
    const type = String(session.session_type || "").toLowerCase();
    if (/strength|weight|gym/i.test(type)) return SPORT_ICON.strength;
    if (/ride|bike|cycl/i.test(type)) return SPORT_ICON.ride;
    if (/swim/i.test(type)) return SPORT_ICON.swim;
    if (/walk/i.test(type)) return SPORT_ICON.walk;
    if (/hike/i.test(type)) return SPORT_ICON.hike;
    if (/mobil|yoga|stretch|flex/i.test(type)) return SPORT_ICON.mobility;
    return SPORT_ICON.run;
  }



  /* ── Apple-style planned workout card ─────────────────────────────
   * Leads with the session's intent and one hero metric; effort is shown as a
   * coloured ladder, the raw numbers become quiet tiles. Zone drives the accent. */
  var PW_ZONES = {
    recovery:   { label: "Recovery",       accent: "#1d9e75", effort: 1, intent: "Flush out fatigue. Stay very relaxed." },
    easy:       { label: "Easy run",       accent: "#1d9e75", effort: 2, intent: "Build your aerobic base. Keep it conversational." },
    long:       { label: "Long run",       accent: "#1d9e75", effort: 2, intent: "Steady endurance. Settle into a rhythm you can hold." },
    marathon:   { label: "Marathon",       accent: "#ba7517", effort: 3, intent: "Lock into goal effort \u2014 comfortably hard." },
    threshold:  { label: "Threshold",      accent: "#ba7517", effort: 4, intent: "Controlled and strong. Never a sprint." },
    vo2:        { label: "VO2 \u00b7 intervals", accent: "#e24b4a", effort: 5, intent: "Sharpen your top end. Hard but repeatable." },
    repetition: { label: "Reps",           accent: "#e24b4a", effort: 5, intent: "Fast and smooth, with full recovery." },
    race:       { label: "Race",           accent: "#e24b4a", effort: 5, intent: "Race day. Trust your training." },
    cross:      { label: "Cross-training", accent: "#888780", effort: 2, intent: "Easy cross-training to support your running." }
  };
  function coachLedApp() { return typeof window !== "undefined" && window.ATHLEVO_COACH_LED === true; }
  function plannedZone(s) {
    var t = String(s && (s.session_type || s.title) || "").toLowerCase();
    if (/recovery|shakeout/.test(t)) return "recovery";
    if (/long/.test(t)) return "long";
    if (/marathon|goal.?pace/.test(t)) return "marathon";
    if (/threshold|tempo|control|fartlek|progress|quality/.test(t)) return "threshold";
    if (/vo2|interval|speed/.test(t)) return "vo2";
    if (/repet|\brep\b|sprint|stride/.test(t)) return "repetition";
    if (/race|time.?trial/.test(t)) return "race";
    if (/cross|bike|cycl|swim|strength|mobility/.test(t)) return "cross";
    return "easy";
  }
  function trimKm(k) { var n = Number(k); return Number.isInteger(n) ? String(n) : (Math.round(n * 10) / 10).toString(); }
  function feelWord(rpe) {
    var m = String(rpe).match(/\d+/); var n = m ? Number(m[0]) : 0;
    if (!n) return "Planned";
    if (n <= 3) return "Relaxed";
    if (n <= 6) return "Moderate";
    if (n <= 8) return "Hard";
    return "Max effort";
  }
  function pwTile(label, val, unit) {
    return '<div class="af-pw-tile"><span class="af-pw-tile-label">' + esc(label) + '</span><span class="af-pw-tile-val">' + esc(val) + '</span>' +
      (unit ? '<span class="af-pw-tile-unit">' + esc(unit) + '</span>' : '') + '</div>';
  }

  function isStrengthPlan(s) { return !!(s && s.strength && Array.isArray(s.strength.exercises) && s.strength.exercises.length); }

  /* The line shown when the coach wrote no purpose. Lifting is never called easy. */
  function standardIntent(s, zm) {
    return isStrengthPlan(s) || /strength/i.test(String(s && (s.session_type || s.title) || "")) ? "Strength work to support your running." : zm.intent;
  }

  /* A short, scannable preview of a strength workout: the first few exercises with sets, reps and load. */
  function strengthSummaryHtml(st) {
    var ST = window.AthlevoStrengthWorkout;
    return ST && ST.previewHtml ? ST.previewHtml(st, 4) : "";
  }

  function plannedCardHtml(model) {
    var s = model.session;
    var zoneKey = plannedZone(s);
    var zm = PW_ZONES[zoneKey] || PW_ZONES.easy;
    var typeLabel = (typeof formatSessionType === "function" && formatSessionType(s.session_type)) || zm.label;
    var title = (s.title && String(s.title).trim()) || typeLabel;
    var intentText = (s.description && String(s.description).trim()) || standardIntent(s, zm);
    var sameName = title.toLowerCase().replace(/[^a-z0-9]/g, "") === String(typeLabel).toLowerCase().replace(/[^a-z0-9]/g, "");
    var headline = sameName ? intentText : title;
    var subline = sameName ? "" : intentText;

    var dur = num(s.duration_minutes), dist = num(s.distance_km);
    var heroVal = "", heroUnit = "", heroSub = "";
    if (dur > 0) { heroVal = String(Math.round(dur)); heroUnit = "min"; if (dist > 0) heroSub = "\u2248 " + trimKm(dist) + " km"; }
    else if (dist > 0) { heroVal = trimKm(dist); heroUnit = "km"; }

    var pace = s.pace_guidance ? String(s.pace_guidance).replace(/\s*\/\s*km\s*$/i, "") : "";
    var rpe = s.target_rpe ? String(s.target_rpe) : "";
    var segs = "";
    for (var i = 1; i <= 5; i++) segs += '<span class="af-pw-seg"' + (i <= zm.effort ? ' style="background:' + zm.accent + '"' : '') + '></span>';

    var tiles = "";
    if (pace) tiles += pwTile("Pace", pace, "/km");
    if (dur > 0 && dist > 0) tiles += pwTile("Distance", trimKm(dist), "km");
    if (rpe) tiles += pwTile("Feel", feelWord(rpe), "RPE " + rpe);

    var badge = model.missed
      ? '<span class="af-pw-badge af-pw-badge--missed">Missed</span>'
      : model.skipped
        ? '<span class="af-pw-badge af-pw-badge--missed">Not completed</span>'
        : '<span class="af-pw-cta">View plan <i>\u203a</i></span>';
    var strengthPlan = !!(s.strength && s.strength.exercises && s.strength.exercises.length);
    var strip = strengthPlan ? strengthSummaryHtml(s.strength) : plannedWorkoutStrip(s);
    // What the session is and its prescribed parts, readable without opening it.
    var WB = window.AthlevoWorkoutBreakdown;
    var whatLine = !strengthPlan && WB ? WB.subtitle(s) : "";
    var breakdown = !strengthPlan && WB ? WB.rowsHtml(s, "wb") : "";
    if (breakdown && pace) tiles = tiles.replace(pwTile("Pace", pace, "/km"), ""); // pace is in the rows
    if (strengthPlan) { tiles = ""; zm = Object.assign({}, zm, { effort: 0 }); }
    var cls = ["af-card", "af-card--planned", "af-pw"];
    if (model.missed || model.skipped) cls.push("af-card--missed");
    return '<button type="button" class="' + cls.join(" ") + '" data-train-item="plan" onclick="AthlevoTrainCalendar.openModal(\'' + model.date + '\', null, \'' + String(s.id == null ? "" : s.id).replace(/[^A-Za-z0-9_-]/g, "") + '\')">' +
      '<div class="af-pw-head"><span class="af-pw-dot" style="background:' + zm.accent + '"></span><span class="af-pw-zone" style="color:' + zm.accent + '">' + esc(typeLabel) + '</span>' + badge + '</div>' +
      '<div class="af-pw-intent">' + esc(headline) + '</div>' +
      (whatLine ? '<div class="af-pw-what">' + esc(whatLine) + '</div>' : '') +
      (subline && subline !== whatLine ? '<div class="af-pw-sub">' + esc(subline) + '</div>' : '') +
      (heroVal !== "" ? '<div class="af-pw-hero"><span class="af-pw-hero-val">' + esc(heroVal) + '</span><span class="af-pw-hero-unit">' + esc(heroUnit) + '</span>' + (heroSub ? '<span class="af-pw-hero-sub">' + esc(heroSub) + '</span>' : '') + '</div>' : '') +
      strip + breakdown +
      (zm.effort ? '<div class="af-pw-effort"><div class="af-pw-ladder">' + segs + '</div><div class="af-pw-ladder-tags"><span>Easy</span><span>Hard</span></div></div>' : '') +
      (tiles ? '<div class="af-pw-tiles">' + tiles + '</div>' : '') +
      '</button>';
  }

  function figHtml(value, unit) {
    return `<span class="af-icu-fig"><b>${esc(value)}</b><small>${esc(unit)}</small></span>`;
  }
  function durationFig(sec) {
    const m = Math.round(sec / 60);
    if (m < 60) return `<span class="af-icu-fig"><b>${m}</b><small>min</small></span>`;
    const h = Math.floor(m / 60), rm = m % 60;
    return `<span class="af-icu-fig"><b>${h}</b><small>h</small>${rm ? `<b>${rm}</b><small>m</small>` : ""}</span>`;
  }
  const HEART_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 13.6 2.9 8.7a3.3 3.3 0 0 1 4.7-4.6L8 4.5l.4-.4a3.3 3.3 0 0 1 4.7 4.6L8 13.6Z" fill="currentColor"/></svg>';

  function activityCardHtml(a, dISO, opts) {
    const done = !!(opts && opts.done);
    const session = opts && opts.session;
    const ex = opts && opts.execution;
    const theme = sportTheme(a);
    const sport = canonSport(a);
    const name = sportLabel(a);
    const title = a.name && a.name !== name ? a.name : name;
    const id = a && a.id != null ? String(a.id) : "";
    const planNote = done ? matchedPlanNote(session) : "";
    const isStrength = sport === "strength" || sport === "mobility";

    // Headline figures: what the athlete did, in large numerals.
    const figs = [];
    if (a.distance_meters && !isStrength) figs.push(figHtml((a.distance_meters / 1000).toFixed(1), "km"));
    if (a.moving_time_seconds) figs.push(durationFig(a.moving_time_seconds));
    if (a.distance_meters && a.moving_time_seconds) {
      if (sport === "swim") figs.push(figHtml(fmtPace(a.moving_time_seconds / (a.distance_meters / 100)), "/100m"));
      else if (sport === "run" || sport === "walk" || sport === "hike") figs.push(figHtml(fmtPace(a.moving_time_seconds / (a.distance_meters / 1000)), "/km"));
      else if (sport === "ride") figs.push(figHtml(((a.distance_meters / a.moving_time_seconds) * 3.6).toFixed(1), "km/h"));
    }
    // Quieter second line: heart rate, power, volume, Load, RPE, feel.
    const pwrVal = sport === "ride" ? activityPower(a) : null;
    const volume = isStrength ? strengthVolume(a) : null;
    const loadVal = activityLoad(a);
    const rpeVal = activityRpe(a, ex);
    const feel = activityFeel(a);
    const foot = [
      a.average_heartrate && `<span class="af-icu-hr">${HEART_ICON}<b>${Math.round(a.average_heartrate)}</b> bpm</span>`,
      pwrVal > 0 && `<span class="af-icu-pwr"><b>${Math.round(pwrVal)}</b> W</span>`,
      volume && `<span class="af-icu-vol"><b>${esc(volume)}</b></span>`,
      loadVal && `<span class="af-icu-load">Load <b>${loadVal}</b></span>`,
      rpeVal && `<span class="af-icu-rpe"><i class="af-rpe-dot af-rpe-dot--${rpeTone(rpeVal)}" aria-hidden="true"></i>RPE <b>${esc(rpeVal)}</b></span>`,
      feel && `<span class="af-icu-feel" aria-hidden="true">${feel}</span>`
    ].filter(Boolean).join("");

    const model = graphModel(a);
    const analyze = opts && opts.isToday
      ? `<div class="af-card-analyze" onclick="event.stopPropagation(); AthlevoTrainCalendar.askCoach('${esc(id)}')" role="link" tabindex="0">Analyze my ${esc((CANON_SPORT_SHORT[canonSport(a)] || "workout").toLowerCase())}</div>` : "";
    return `<button type="button" class="af-card af-card--activity af-card--icu af-card--${theme}${done ? " af-card--done" : ""}" data-train-item="activity" data-activity-id="${esc(id)}" onclick="AthlevoTrainCalendar.openModal('${dISO}','${esc(id)}')">
      <span class="af-icu-top">
        <span class="af-icu-chip">${sportIcon(a)}</span>
        <span class="af-icu-ident"><span class="af-icu-sport">${esc(name)}</span><span class="af-icu-title">${esc(title)}</span></span>
        <span class="af-icu-chev" aria-hidden="true">›</span>
      </span>
      ${figs.length ? `<span class="af-icu-figs">${figs.join("")}</span>` : ""}
      ${icuChartHtml(a, model)}
      ${foot ? `<span class="af-icu-foot">${foot}</span>` : ""}
      <span class="af-icu-src">${String(a.source || "").toLowerCase() === "manual" ? "Added by you" : `Imported from ${esc(({ strava: "Strava", intervals: "Intervals.icu" })[String(a.source || "").toLowerCase()] || "your watch")}`}${opts && opts.session ? "" : " · not linked to a planned workout"}</span>
      ${planNote}
      ${analyze}
    </button>`;
  }

  /* After the cards paint, fetch each card's real stream once and redraw its graph. */
  function hydrateCardGraphs(panel, dISO) {
    const AS = window.AthlevoActivityStreams;
    if (!panel || !AS || typeof AS.loadStreams !== "function") return;
    panel.querySelectorAll(".af-card--icu[data-activity-id]").forEach(card => {
      const graphEl = card.querySelector(".af-icu-graph");
      if (!graphEl || graphEl.getAttribute("data-graph-source") === "streams") return;
      const a = actById[card.getAttribute("data-activity-id")];
      if (!a || !["run", "walk", "hike", "ride"].includes(canonSport(a))) return;
      Promise.resolve(AS.loadStreams(a)).then(streams => {
        if (!streams || !AS.hasUsableStreams(streams)) return;
        if (!card.isConnected || panel.dataset.selectedDay !== dISO) return;
        const model = graphModel(a);
        if (!model || model.source !== "streams") return;
        const chart = card.querySelector(".af-icu-chart");
        if (chart) chart.outerHTML = icuChartHtml(a, model);
      }).catch(() => {});
    });
  }

  /* Planned card + completed activity cards for ONE workout's model. */
  function modelBodyHtml(model, dISO, isToday) {
    let html = "";
    const showSections = model.showPlan && model.activities.length > 0;
    if (model.showPlan) {
      if (showSections) html += `<div class="af-section-label">Planned</div>`;
      html += plannedCardHtml(model);
    }
    if (model.activities.length) {
      if (showSections) html += `<div class="af-section-label">Completed</div>`;
      const matchedIds = new Set(model.matchedActs.map(a => a && a.id != null ? String(a.id) : ""));
      model.activities.forEach(a => {
        const done = model.completed && a && a.id != null && matchedIds.has(String(a.id));
        html += activityCardHtml(a, dISO, {
          done,
          session: done ? model.session : null,
          execution: done ? model.execution : null,
          isToday
        });
        // Analytics: matched completed activity viewed on Today (deduped)
        if (done && isToday && window.AthlevoProductAnalytics) {
          const _vk = String(a.id) + ":" + dISO;
          if (!_viewedActivityKeys.has(_vk)) {
            _viewedActivityKeys.add(_vk);
            AthlevoProductAnalytics.trackAthlevoEvent("today_completed_activity_viewed", {
              source_surface: "today",
              canonical_sport: canonSport(a),
              has_matched_plan: true
            });
          }
        }
      });
    }
    return html;
  }

  /*
   * Which of a day's activities belong to which workout. A workout the athlete already reported on
   * owns the activity they linked; the rest are handed out one-to-one by sport (a run workout takes
   * a run, a strength workout takes a strength session). Whatever is left over stays unassigned.
   */
  function assignDayActivities(items, activities) {
    const acts = (activities || []).slice();
    const owner = {};
    const taken = new Set();
    items.forEach(it => {
      const ex = it.execution;
      if (ex && ex.imported_activity_id != null) {
        const hit = acts.find(a => a && a.id != null && String(a.id) === String(ex.imported_activity_id));
        if (hit) { owner[String(it.session.id)] = [hit]; taken.add(String(hit.id)); }
      }
    });
    items.forEach(it => {
      const key = String(it.session.id);
      if (owner[key]) return;
      const strength = /strength|gym|lift|weights?/i.test(String(it.session.session_type || "") + " " + String(it.session.sport || ""));
      const hit = acts.find(a => a && !taken.has(String(a.id)) && ((canonSport(a) === "strength") === strength));
      if (hit) { owner[key] = [hit]; taken.add(String(hit.id)); }
    });
    return { owner, leftover: acts.filter(a => !a || !taken.has(String(a.id))) };
  }

  /* A day with several workouts: each one is its own block with its own status and buttons. */
  function multiWorkoutBodyHtml(dISO, entry, isToday) {
    const items = dayItems(entry).filter(it => it.session);
    const { owner, leftover } = assignDayActivities(items.filter(it => !isRest(it.session)), entry.activities);
    let html = "";
    items.forEach((it, n) => {
      if (isRest(it.session)) return;
      const acts = owner[String(it.session.id)] || [];
      const model = buildSelectedDayModel(dISO, { session: it.session, execution: it.execution, activities: acts }, todayISO());
      html += `<div class="af-wk" data-train-workout="${esc(String(it.session.id))}"><div class="af-wk-label">Workout ${n + 1}</div>`;
      html += modelBodyHtml(model, dISO, isToday);
      html += workoutActionsHtml(dISO, it.session, it.execution, model);
      html += `</div>`;
    });
    if (leftover.length) {
      html += `<div class="af-section-label">Other activity</div>`;
      leftover.forEach(a => { html += activityCardHtml(a, dISO, { done: false, session: null, execution: null, isToday }); });
    }
    return html;
  }

  /* Report buttons for one workout: separate completion, feedback and skip for every workout. */
  function workoutActionsHtml(dISO, session, execution, model) {
    if (!session || session.id == null || isRest(session)) return "";
    const sid = String(session.id).replace(/[^A-Za-z0-9_-]/g, "");
    const status = execution && execution.status;
    const today = todayISO();
    const call = mode => `AthlevoTrainCalendar.report('${dISO}','${sid}','${mode}')`;
    if (status === "completed" || status === "modified") {
      return `<div class="af-wk-actions"><span class="af-wk-state af-wk-state--done">${status === "modified" ? "Done, changed" : "Done"}</span><button type="button" class="af-wk-btn" onclick="${call("complete")}">Edit report</button></div>`;
    }
    if (status === "skipped") {
      return `<div class="af-wk-actions"><span class="af-wk-state">Skipped</span><button type="button" class="af-wk-btn" onclick="${call("complete")}">I did it</button></div>`;
    }
    if (dISO > today) return "";
    return `<div class="af-wk-actions"><button type="button" class="af-wk-btn af-wk-btn--primary" onclick="${call("complete")}">Mark done</button><button type="button" class="af-wk-btn" onclick="${call("modify")}">Did it differently</button><button type="button" class="af-wk-btn" onclick="${call("skip")}">Skip</button></div>`;
  }

  /*
   * Days without a planned workout: a rest day, or nothing planned. The athlete can report what they did.
   * The day itself does not change: a rest day stays a rest day.
   */
  const EXTRA_DAYS_BACK = 14;
  const EXTRA_SPORT = { run: "run", ride: "ride", swim: "swim", strength: "strength", walk: "walk", hike: "walk" };
  function extraActionsHtml(dISO) {
    const today = todayISO(), entry = byDate[dISO];
    if (dISO > today || dISO < iso(addDays(new Date(today + "T12:00:00"), -EXTRA_DAYS_BACK)) || weekState === "loading" || weekState === "failed") return "";
    if (dayItems(entry).some(it => it.session && !isRest(it.session))) return "";
    const acts = (entry && entry.activities) || [], call = id => `AthlevoTrainCalendar.reportExtra('${dISO}','${id}')`;
    const safe = a => String(a.id).replace(/[^A-Za-z0-9_-]/g, "");
    const rows = acts.filter(a => a && a.id != null).map(a => `<button type="button" class="af-wk-btn" onclick="${call(safe(a))}">${a.extra_report ? "Edit report" : "Add how it felt"}${acts.length > 1 ? `: ${esc(sportLabel(a))}` : ""}</button>`);
    acts.filter(a => a && a.source === "manual" && a.extra_report).forEach(a => rows.push(`<button type="button" class="af-wk-btn" onclick="AthlevoTrainCalendar.removeExtra('${dISO}','${safe(a)}')">Remove${acts.length > 1 ? `: ${esc(sportLabel(a))}` : ""}</button>`));
    rows.push(`<button type="button" class="af-wk-btn" onclick="${call("")}">${acts.length ? "Add another workout" : "I trained this day"}</button>`);
    return `<div class="af-wk-actions" data-train-extra>${rows.join("")}</div>`;
  }
  function newId() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") return window.crypto.randomUUID();
    const b = window.crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    const h = Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }
  async function removeExtra(dISO, activityId) {
    const a = ((byDate[dISO] && byDate[dISO].activities) || []).find(x => String(x.id).replace(/[^A-Za-z0-9_-]/g, "") === activityId);
    if (!a || !a.extra_report || !window.confirm("Remove this workout and its report? Your coach will no longer see it.")) return;
    const say = text => { if (typeof window.toast === "function") window.toast(text); };
    try {
      const { data } = await supabaseClient.auth.getSession();
      const res = await fetch("/api/training/get-week", {
        method: "POST", headers: { Authorization: `Bearer ${data.session.access_token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ intent: "extra_workout_remove", id: a.extra_report.id })
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "That could not be removed.");
      say("Workout removed.");
      window.__athlevoKeepCalendarView = true;
      if (typeof window.loadWeeklyPlan === "function") await window.loadWeeklyPlan();
      try { window.dispatchEvent(new CustomEvent("athlevo:workout-reported")); } catch (e) {}
    } catch (e) { say(e.message || "That could not be removed."); }
  }
  function reportExtra(dISO, activityId) {
    if (typeof window.openFeedbackSheet !== "function") return;
    const a = activityId ? ((byDate[dISO] && byDate[dISO].activities) || []).find(x => String(x.id).replace(/[^A-Za-z0-9_-]/g, "") === activityId) : null;
    if (activityId && !a) return;
    const record = (a && a.extra_report) || null, seconds = a ? Number(a.moving_time_seconds) || 0 : 0, meters = a ? Number(a.distance_meters) || 0 : 0;
    window.openFeedbackSheet({
      id: record ? record.id : newId(), session_date: dISO, title: "",
      extra_sport: a ? EXTRA_SPORT[canonSport(a)] || "other" : null,
      matched_activity: a ? {
        id: a.id, actual_duration_minutes: seconds ? Math.max(1, Math.round(seconds / 60)) : null, actual_distance_km: meters ? Math.round(meters / 10) / 100 : null,
        average_pace: seconds && meters && canonSport(a) === "run" ? fmtPace(seconds / (meters / 1000)) + " /km" : null, average_heartrate: Number(a.average_heartrate) || null
      } : null
    }, "extra", record);
  }

  /* Open the existing report sheet for ONE workout of the day. */
  function report(dISO, sessionId, mode) {
    const entry = byDate[dISO];
    const item = dayItems(entry).find(it => it.session && String(it.session.id).replace(/[^A-Za-z0-9_-]/g, "") === String(sessionId));
    if (!item || typeof window.openFeedbackSheet !== "function") return;
    const items = dayItems(entry).filter(it => it.session && !isRest(it.session));
    const { owner } = assignDayActivities(items, entry && entry.activities);
    const hit = (owner[String(item.session.id)] || [])[0] || null;
    const seconds = hit ? Number(hit.moving_time_seconds) || 0 : 0;
    const meters = hit ? Number(hit.distance_meters) || 0 : 0;
    const session = Object.assign({}, item.session, {
      matched_activity: hit ? {
        id: hit.id, name: hit.name || null,
        actual_duration_minutes: seconds ? Math.round(seconds / 60) : null,
        actual_distance_km: meters ? Math.round(meters / 10) / 100 : null,
        average_pace: seconds && meters ? fmtPace(seconds / (meters / 1000)) + " /km" : null,
        average_heartrate: Number(hit.average_heartrate) || null
      } : null
    });
    window.openFeedbackSheet(session, mode, item.execution || null);
  }

  function renderSelectedDayHtml(model) {
    const dISO = model.date;
    const tISO = todayISO();
    const isToday = dISO === tISO;
    const dayLabel = isToday ? "Today" : fmtDayHeader(dISO);
    let html = `<div class="af-day" data-train-day="${esc(dISO)}">`;
    html += `<div class="af-day-head"><span class="af-day-label${isToday ? " af-today" : ""}">${esc(dayLabel)}</span>`;
    if (isToday) html += `<span class="af-day-date">${esc(fmtDayHeader(dISO))}</span>`;
    html += `</div>`;

    if (model.empty) {
      const text = model.rest ? "Rest day"
        : weekState === "loading" ? "Loading your training…"
        : weekState === "failed" ? "Could not load this week. Check your connection and try again."
        : "No training scheduled";
      html += `<p class="af-day-empty">${text}</p>${extraActionsHtml(dISO)}</div>`;
      return html;
    }

    if (model.rest && !model.activities.length) {
      html += `<div class="af-card af-card--rest" data-train-item="rest">
        <div class="af-card-body">
          <span class="af-card-name">Rest day</span>
          <span class="af-card-meta">Recovery is part of the plan</span>
        </div>
      </div>${extraActionsHtml(dISO)}</div>`;
      return html;
    }

    const items = dayItems(byDate[dISO]).filter(it => it.session && !isRest(it.session));
    if (items.length > 1) {
      html += multiWorkoutBodyHtml(dISO, byDate[dISO], isToday);
      html += `</div>`;
      return html;
    }
    html += modelBodyHtml(model, dISO, isToday);
    html += workoutActionsHtml(dISO, model.session, model.execution, model) || extraActionsHtml(dISO);
    html += `</div>`;
    return html;
  }

  /* ── selected-day panel (never a multi-day feed) ────────────────── */
  function renderActivityFeed() {
    const el = document.getElementById("trainDayPanel");
    if (!el) return;
    if (!selected) selected = todayISO();
    const model = buildSelectedDayModel(selected, byDate[selected] || { activities: [] }, todayISO());
    el.innerHTML = renderSelectedDayHtml(model);
    el.dataset.selectedDay = selected;
    hydrateCardGraphs(el, selected);
  }

  /* ── weekly progress (compact, near header) ─────────────────────── */
  function weekSummary() {
    let plannedKm = 0, completedKm = 0, plannedSessions = 0, completedSessions = 0,
      plannedQ = 0, completedQ = 0, plannedLong = false, completedLong = false, anyPlan = false, hasPlannedKm = false;
    const consumed = new Set();
    for (let i = 0; i < 7; i++) {
      const e = byDate[iso(addDays(weekStart, i))]; if (!e) continue;
      for (const item of dayItems(e)) {
      const s = item.session, ex = item.execution;
      if (s && !isRest(s)) {
        anyPlan = true; plannedSessions++;
        if (num(s.distance_km) > 0) { plannedKm += num(s.distance_km); hasPlannedKm = true; }
        if (isQuality(s)) plannedQ++;
        if (isLong(s)) plannedLong = true;
        if (ex && (ex.status === "completed" || ex.status === "modified")) {
          completedSessions++;
          if (num(ex.actual_distance_km) > 0) completedKm += num(ex.actual_distance_km);
          if (isQuality(s)) completedQ++;
          if (isLong(s)) completedLong = true;
          if (ex.imported_activity_id != null) consumed.add(String(ex.imported_activity_id));
        }
      }
      }
    }
    for (let i = 0; i < 7; i++) {
      const e = byDate[iso(addDays(weekStart, i))]; if (!e || !e.activities) continue;
      const dayHadCompleted = dayItems(e).some(it => it.execution && (it.execution.status === "completed" || it.execution.status === "modified"));
      e.activities.forEach(a => {
        if (!isRun(a)) return;
        if (a.id != null && consumed.has(String(a.id))) return;
        if (dayHadCompleted) return;
        if (num(a.distance_meters) > 0) completedKm += num(a.distance_meters) / 1000;
      });
    }
    return {
      anyPlan, hasPlannedKm,
      plannedKm: Math.round(plannedKm * 10) / 10, completedKm: Math.round(completedKm * 10) / 10,
      plannedSessions, completedSessions, plannedQ, completedQ, plannedLong, completedLong
    };
  }

  function clearTrainExtras() {
    ["trainWeekProgress", "trainContext"].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.innerHTML = "";
    });
  }
  function renderWeekProgress() { clearTrainExtras(); }
  function renderContext() { clearTrainExtras(); }

  /* ══════════════════════════════════════════════════════════════════
   *  PART 2 — RICH ACTIVITY DETAIL
   * ══════════════════════════════════════════════════════════════════ */


  /* ── GPS / Route rendering (polyline decode + SVG map) ─────────── */
  /*
   * Lightweight polyline decoder (Google Encoded Polyline Algorithm).
   * No external map library needed — renders a clean SVG route trace.
   */
  function decodePolyline(encoded) {
    if (!encoded || typeof encoded !== "string") return [];
    const points = [];
    let lat = 0, lng = 0, i = 0;
    while (i < encoded.length) {
      let shift = 0, result = 0, b;
      do { b = encoded.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      lat += (result & 1) ? ~(result >> 1) : (result >> 1);
      shift = 0; result = 0;
      do { b = encoded.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      lng += (result & 1) ? ~(result >> 1) : (result >> 1);
      points.push([lat / 1e5, lng / 1e5]);
    }
    return points;
  }

  function extractRouteData(act) {
    if (!act) return null;
    const raw = act.raw_data && typeof act.raw_data === "object" ? act.raw_data : {};
    const norm = raw.normalized && typeof raw.normalized === "object" ? raw.normalized : {};

    // Priority 1: stored summary polyline (from Strava map object)
    const mapObj = norm.map || raw.map || null;
    if (mapObj && mapObj.summary_polyline) {
      const pts = decodePolyline(mapObj.summary_polyline);
      if (pts.length >= 2) return pts;
    }
    if (typeof raw.summary_polyline === "string" && raw.summary_polyline) {
      const pts = decodePolyline(raw.summary_polyline);
      if (pts.length >= 2) return pts;
    }
    // Priority 2: stored polyline
    if (typeof raw.polyline === "string" && raw.polyline) {
      const pts = decodePolyline(raw.polyline);
      if (pts.length >= 2) return pts;
    }

    // Priority 3: latlng from activity streams (cached)
    const AS = window.AthlevoActivityStreams;
    if (AS) {
      const id = act.id != null ? String(act.id) : null;
      const streams = (id && AS.cacheGet(id)) || AS.streamsFromActivity(act);
      const latlng = streams && streams.latlng;
      if (Array.isArray(latlng) && latlng.length >= 2) {
        // latlng can be array of [lat,lng] pairs
        if (Array.isArray(latlng[0])) return latlng.filter(p => Array.isArray(p) && p.length >= 2);
        // Or flat alternating lat,lng
        if (latlng.length >= 4 && typeof latlng[0] === "number") {
          const pts = [];
          for (let i = 0; i < latlng.length - 1; i += 2) pts.push([latlng[i], latlng[i + 1]]);
          return pts.length >= 2 ? pts : null;
        }
      }
    }
    return null;
  }

  function isOutdoorGpsSport(act) {
    if (!act) return false;
    const raw = act.raw_data && typeof act.raw_data === "object" ? act.raw_data : {};
    if (raw.trainer) return false;
    const sport = canonSport(act);
    if (sport === "strength" || sport === "mobility") return false;
    const hasGps = raw.has_gps || raw.hasGps;
    // If explicitly flagged as no GPS, skip
    if (hasGps === false) return false;
    // Check for indoor indicators
    const type = String(act.sport_type || act.activity_type || act.name || "").toLowerCase();
    if (/indoor|treadmill|virtual|trainer|zwift|stationary/i.test(type)) return false;
    return true;
  }

  function renderRouteMap(points) {
    if (!points || points.length < 2) return "";
    // Compute bounding box
    let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
    points.forEach(([lat, lng]) => {
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
    });
    const latRange = maxLat - minLat || 0.001;
    const lngRange = maxLng - minLng || 0.001;
    // Aspect ratio: longitude needs cos(lat) correction
    const midLat = (minLat + maxLat) / 2;
    const cosLat = Math.cos(midLat * Math.PI / 180);
    const effectiveLngRange = lngRange * cosLat;

    const W = 360, PAD = 16;
    const aspect = effectiveLngRange / latRange;
    const H = Math.max(140, Math.min(240, Math.round((W - 2 * PAD) / Math.max(aspect, 0.5)) + 2 * PAD));
    const drawW = W - 2 * PAD, drawH = H - 2 * PAD;

    // Scale and fit
    const scaleX = drawW / (lngRange || 0.001);
    const scaleY = drawH / (latRange || 0.001);
    const scale = Math.min(scaleX, scaleY * cosLat);

    const cx = (minLng + maxLng) / 2, cy = (minLat + maxLat) / 2;
    const toX = lng => W / 2 + (lng - cx) * scale * cosLat;
    const toY = lat => H / 2 - (lat - cy) * scale; // flip Y

    // Downsample for rendering (max ~200 points)
    const step = Math.max(1, Math.ceil(points.length / 200));
    const sampled = [];
    for (let i = 0; i < points.length; i += step) sampled.push(points[i]);
    if (sampled[sampled.length - 1] !== points[points.length - 1]) sampled.push(points[points.length - 1]);

    const pathData = sampled.map((p, i) => {
      const x = toX(p[1]).toFixed(1), y = toY(p[0]).toFixed(1);
      return (i === 0 ? "M" : "L") + x + "," + y;
    }).join("");

    const startPt = sampled[0], endPt = sampled[sampled.length - 1];
    const sx = toX(startPt[1]).toFixed(1), sy = toY(startPt[0]).toFixed(1);
    const ex = toX(endPt[1]).toFixed(1), ey = toY(endPt[0]).toFixed(1);

    return `<div class="ad-route" aria-label="Route map">
      <svg class="ad-route-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">
        <path d="${pathData}" fill="none" stroke="var(--sport-accent,var(--red))" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" opacity=".85"/>
        <circle cx="${sx}" cy="${sy}" r="4" fill="var(--sport-accent,var(--red))" opacity=".9"/>
        <circle cx="${ex}" cy="${ey}" r="3.5" fill="var(--paper)" stroke="var(--sport-accent,var(--red))" stroke-width="2"/>
      </svg>
    </div>`;
  }

  function openModal(dISO, activityId, sessionId) {
    const baseEntry = byDate[dISO] || {};
    // Open the workout that was tapped when the day holds several.
    const picked = sessionId ? dayItems(baseEntry).find(it => it.session && String(it.session.id).replace(/[^A-Za-z0-9_-]/g, "") === String(sessionId)) : null;
    const entry = picked ? Object.assign({}, baseEntry, { session: picked.session, execution: picked.execution }) : baseEntry;
    let s = entry.session ? entry.session : null;
    // A coach's workout is shown exactly as the coach wrote it, the same as on the
    // calendar card: relabelling it here is what made a "Tempo" session open as "Race".
    if (s && !coachLedApp() && s.source !== "coach" && s.owner_type !== "human_coach" && window.AthlevoPrescription && typeof window.AthlevoPrescription.repair === "function") s = window.AthlevoPrescription.repair(s);
    let act = null;
    const fromDay = (entry.activities || []).find(a => a && activityId && String(a.id) === String(activityId));
    if (activityId && actById[String(activityId)]) act = actById[String(activityId)];
    else if (fromDay) act = fromDay;
    else if (entry.execution && entry.execution.imported_activity_id && actById[String(entry.execution.imported_activity_id)]) act = actById[String(entry.execution.imported_activity_id)];
    else if (entry.activities && entry.activities.length === 1) act = entry.activities[0];
    const ex = entry.execution || null;
    _openModalToken += 1;
    const modalToken = _openModalToken;
    _wsvSegments = [];

    let html = "";

    /* ── Completed activity detail (Intervals-style) ───────────────── */
    if (act) {
      const sport = canonSport(act);
      const name = sportLabel(act);
      const source = act.name && act.name !== name ? act.name : null;
      const dateStr = fmtDayHeader(dISO);
      const startTime = act.start_date && act.source !== "manual" ? new Date(act.start_date).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : null;

      html += `<button type="button" class="ad-back" onclick="AthlevoTrainCalendar.closeModal()">← Back</button>`;
      html += `<div class="ad-header ad-header--${sportTheme(act)}">
        <div class="ad-header-info">
          <h2 class="ad-title">${esc(source || name)}</h2>
          <div class="ad-header-meta">${esc(dateStr)}${startTime ? " · " + esc(startTime) : ""} · ${esc(name)}</div>
        </div>
      </div>`;

      /* ── Compact metric grid ──────────────────────────────────────── */
      html += renderDetailSummary(act, ex, sport);

      /* ── Coach analysis (1-2 sentences max) ───────────────────────── */
      const recognition = (window.AthlevoCoach && AthlevoCoach.getStoredRecognition)
        ? AthlevoCoach.getStoredRecognition(act) : null;
      html += renderCoachSection(act, recognition, s);

      /* ── GPS Route map (outdoor activities with GPS only) ─────────── */
      if (isOutdoorGpsSport(act)) {
        const routePoints = extractRouteData(act);
        if (routePoints) {
          html += renderRouteMap(routePoints);
        } else {
          // Placeholder — may load after streams arrive
          html += `<div id="ad-route-deferred" class="ad-route-deferred"></div>`;
        }
      }

      /* ── Splits strip (compact horizontal scroll) ─────────────────── */
      html += renderSplitsStrip(act, sport);

      /* ── Continuous telemetry graphs (the visual centerpiece) ──── */
      html += `<div id="ad-charts-root" class="ad-charts-root" data-activity-id="${esc(act.id != null ? String(act.id) : "")}"></div>`;

      /* ── Secondary: interval blocks only when they add information ─ */
      html += workoutStructureHtml(recognition, act);

      /* ── HR Zones ─────────────────────────────────────────────────── */
      html += renderHRZones(act);

    } else if (s && !isRest(s)) {
      /* ── Plan-only view (no activity yet) ──────────────────────── */
      html += renderPlanDetail(s, dISO, ex);
    } else if (s && isRest(s)) {
      html += `<div class="ad-header"><div class="ad-header-top"><div class="ad-header-info"><h2 class="ad-title">Rest Day</h2></div></div>
        <div class="ad-header-meta"><span>${esc(fmtDayHeader(dISO))}</span></div></div>
        <p class="ad-rest-msg">Recovery is part of the plan. Your body adapts during rest.</p>`;
    }

    /* ── Render into modal ────────────────────────────────────────── */
    const body = document.getElementById("trainWorkoutModalBody");
    if (body) {
      body.innerHTML = html || `<p class="ad-empty">No details available.</p>`;
      if (_wsvSegments.length && window.WorkoutStructureView && typeof window.WorkoutStructureView.mount === "function") {
        window.WorkoutStructureView.mount(body, _wsvSegments);
      }
    }
    const m = document.getElementById("trainWorkoutModal");
    if (m && window.AthlevoSheet) {
      window.AthlevoSheet.open({
        root: m,
        sheet: ".tw-modal-box",
        draggable: true,
        initialFocus: ".tw-modal-close",
        fallbackFocus: ".af-card, .tc-day.sel",
        onRequestClose: () => { closeModal(); return false; }
      });
    } else if (m) {
      m.classList.add("show");
      m.setAttribute("aria-hidden", "false");
    }
    if (act) {
      _lastChartActivity = act;
      loadActivityCharts(act, modalToken);
    }
  }

  let _openModalToken = 0;
  let _lastChartActivity = null;
  async function loadActivityCharts(act, token) {
    const root = document.getElementById("ad-charts-root");
    if (!root) return;
    if (!window.AthlevoActivityStreams) {
      console.warn("[Athlevo] AthlevoActivityStreams not loaded");
      root.innerHTML = "";
      return;
    }
    const AS = window.AthlevoActivityStreams;
    const sport = canonSport(act);

    /* 1. Try streams already on the activity object (cached from prior fetch) */
    const stored = AS.streamsFromActivity(act);
    if (AS.hasUsableStreams(stored)) {
      const ds = AS.downsampleStreams(stored);
      AS.renderInto(root, ds, sport);
      tryDeferredRoute(act, ds);
      return;
    }

    /* 2. Try memory cache (reopen without re-fetch) */
    const id = act && act.id != null ? String(act.id) : null;
    if (id) {
      const cached = AS.cacheGet(id);
      if (cached && AS.hasUsableStreams(cached)) {
        AS.renderInto(root, cached, sport);
        tryDeferredRoute(act, cached);
        return;
      }
    }

    /* 3. Fetch from provider */
    root.innerHTML = '<p class="ad-chart-loading">Loading activity data\u2026</p>';
    let streams = null;
    try {
      streams = await AS.loadStreams(act);
    } catch (e) {
      console.warn("[Athlevo] stream load failed:", e);
      streams = null;
    }
    if (token !== _openModalToken) return;

    if (AS.hasUsableStreams(streams)) {
      AS.renderInto(root, streams, sport);
    } else {
      const info = typeof AS.lastLoadInfo === "function" ? AS.lastLoadInfo() : null;
      const failed = !!(info && info.reason === "fetch_failed");
      if (failed) {
        root.innerHTML = '<div class="ad-chart-error"><p>We couldn\'t load the detailed activity data. This is a connection problem, not missing telemetry.</p><button type="button" class="ad-chart-retry" onclick="AthlevoTrainCalendar.retryActivityCharts()">Try again</button></div>';
      } else {
        root.innerHTML = '<p class="ad-chart-empty">Detailed stream data not available for this activity.</p>';
      }
    }
    tryDeferredRoute(act, streams);
  }

  function retryActivityCharts() {
    if (_lastChartActivity) loadActivityCharts(_lastChartActivity, _openModalToken);
  }

  function tryDeferredRoute(act, streams) {
    const el = document.getElementById("ad-route-deferred");
    if (!el || !isOutdoorGpsSport(act)) return;
    // Try latlng from streams
    if (streams && streams.latlng && Array.isArray(streams.latlng) && streams.latlng.length >= 2) {
      let pts = null;
      if (Array.isArray(streams.latlng[0])) {
        pts = streams.latlng.filter(p => Array.isArray(p) && p.length >= 2);
      } else if (streams.latlng.length >= 4 && typeof streams.latlng[0] === "number") {
        pts = [];
        for (let i = 0; i < streams.latlng.length - 1; i += 2) pts.push([streams.latlng[i], streams.latlng[i + 1]]);
      }
      if (pts && pts.length >= 2) {
        el.outerHTML = renderRouteMap(pts);
        return;
      }
    }
    // Re-check route data now that streams may be cached
    const routePoints = extractRouteData(act);
    if (routePoints) {
      el.outerHTML = renderRouteMap(routePoints);
    } else {
      el.remove();
    }
  }

  /* ── Detail: Intervals-style compact metric grid ────────────────── */
  function renderDetailSummary(act, ex, sport) {
    const raw = act.raw_data && typeof act.raw_data === "object" ? act.raw_data : {};
    const primary = [];
    const secondary = [];
    const addP = (label, value) => { if (value != null && value !== "") primary.push({ label, value: String(value) }); };
    const addS = (label, value) => { if (value != null && value !== "") secondary.push({ label, value: String(value) }); };

    if (act.distance_meters && sport !== "strength" && sport !== "mobility") {
      addP("Distance", (act.distance_meters / 1000).toFixed(2) + " km");
    }
    if (act.moving_time_seconds) addP("Duration", fmtDuration(act.moving_time_seconds));

    if ((sport === "run" || sport === "walk" || sport === "hike") && act.distance_meters && act.moving_time_seconds) {
      addP("Pace", fmtPace(act.moving_time_seconds / (act.distance_meters / 1000)) + "/km");
    } else if (sport === "swim" && act.distance_meters && act.moving_time_seconds) {
      addP("Pace", fmtPace(act.moving_time_seconds / (act.distance_meters / 100)) + "/100m");
    } else if (sport === "ride" && act.distance_meters && act.moving_time_seconds) {
      addP("Speed", ((act.distance_meters / act.moving_time_seconds) * 3.6).toFixed(1) + " km/h");
    }

    if (act.average_heartrate) addP("Avg HR", Math.round(act.average_heartrate) + " bpm");

    const load = activityLoad(act);
    if (load) addP("Load", String(load));
    const rpe = activityRpe(act, ex);
    if (rpe) addP("RPE", String(rpe));

    // Secondary metrics
    const maxHr = num(act.max_heartrate) || num(raw.max_heartrate);
    if (maxHr) addS("Max HR", Math.round(maxHr) + " bpm");
    if (act.average_cadence || raw.average_cadence) {
      const cad = Math.round(num(act.average_cadence) || num(raw.average_cadence));
      addS("Cadence", cad + (sport === "ride" ? " rpm" : " spm"));
    }
    if (act.elevation_gain_meters) addS("Elevation", Math.round(act.elevation_gain_meters) + " m");
    const pwr = activityPower(act);
    if (pwr > 0) addS("Power", Math.round(pwr) + " W");
    if ((sport === "strength" || sport === "mobility") && strengthVolume(act)) {
      addS("Volume", strengthVolume(act));
    }
    const cals = num(raw.calories_kcal);
    if (cals > 0) addS("Calories", Math.round(cals) + " kcal");

    if (!primary.length && !secondary.length) return "";

    let html = `<div class="ad-metric-grid">`;
    primary.forEach(m => {
      html += `<div class="ad-metric-cell"><span class="ad-metric-val">${esc(m.value)}</span><span class="ad-metric-lbl">${esc(m.label)}</span></div>`;
    });
    html += `</div>`;

    if (secondary.length) {
      html += `<div class="ad-metric-grid ad-metric-grid--secondary">`;
      secondary.forEach(m => {
        html += `<div class="ad-metric-cell ad-metric-cell--sm"><span class="ad-metric-val">${esc(m.value)}</span><span class="ad-metric-lbl">${esc(m.label)}</span></div>`;
      });
      html += `</div>`;
    }
    return html;
  }

  function clipCoachText(text) {
    const raw = String(text || "").replace(/\s+/g, " ").trim();
    if (!raw) return "";
    const sentences = raw.split(/(?<=[.!?])\s+/).filter(Boolean);
    let out = sentences.slice(0, 2).join(" ");
    if (out.length > 240) {
      const cut = out.slice(0, 220);
      const last = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf(" "));
      out = (last > 80 ? cut.slice(0, last) : cut).trim();
      if (!/[.!?]$/.test(out)) out += ".";
    }
    return out;
  }

  /* ── Detail: Coach analysis section ────────────────────────────── */
  function renderCoachSection(act, recognition, session) {
    let text = "";
    if (recognition && recognition.coachSummary) {
      text = clipCoachText(recognition.coachSummary);
    } else {
      const sport = canonSport(act);
      if (sport === "run" && act.average_heartrate && act.moving_time_seconds) {
        const min = Math.round(act.moving_time_seconds / 60);
        const hr = Math.round(act.average_heartrate);
        text = `${min} minute ${sportShort(act).toLowerCase()} at ${hr} bpm average heart rate.`;
      }
    }
    if (!text) return "";
    return `<div class="ad-coach"><p class="ad-coach-text">${esc(text)}</p></div>`;
  }

  /* ── Detail: HR zones ──────────────────────────────────────────── */
  function renderHRZones(act) {
    const raw = act.raw_data && typeof act.raw_data === "object" ? act.raw_data : {};
    const zones = raw.heart_rate_zones || raw.hr_zones || null;
    if (!zones || !Array.isArray(zones) || !zones.length) return "";

    const totalTime = zones.reduce((sum, z) => sum + (z.time_seconds || z.time || 0), 0);
    if (totalTime <= 0) return "";

    const ZONE_COLORS = ["var(--zone-1)", "var(--zone-2)", "var(--zone-3)", "var(--zone-4)", "var(--zone-5)"];
    const ZONE_NAMES = ["Z1 Recovery", "Z2 Endurance", "Z3 Tempo", "Z4 Threshold", "Z5 VO2max"];

    let html = `<div class="ad-section ad-zones"><div class="ad-section-h">Heart Rate Zones</div>`;
    html += `<div class="ad-zones-list">`;
    zones.forEach((z, i) => {
      const time = z.time_seconds || z.time || 0;
      if (time <= 0) return;
      const pct = Math.round((time / totalTime) * 100);
      const min = Math.round(time / 60);
      const name = z.name || ZONE_NAMES[i] || `Z${i + 1}`;
      const color = ZONE_COLORS[Math.min(i, ZONE_COLORS.length - 1)];
      const range = z.min && z.max ? `${Math.round(z.min)}–${Math.round(z.max)} bpm` : "";

      html += `<div class="ad-zone-row">
        <div class="ad-zone-info"><span class="ad-zone-name">${esc(name)}</span>${range ? `<span class="ad-zone-range">${esc(range)}</span>` : ""}</div>
        <div class="ad-zone-bar-wrap"><div class="ad-zone-bar" style="width:${pct}%;background:${color}"></div></div>
        <div class="ad-zone-time"><span>${min}m</span><span class="ad-zone-pct">${pct}%</span></div>
      </div>`;
    });
    html += `</div></div>`;
    return html;
  }

  /* ── Detail: Chart sections (real streams only) ── */
  function renderChartSections(act, sport) {
    if (!window.AthlevoActivityStreams) return "";
    const streams = window.AthlevoActivityStreams.streamsFromActivity(act);
    if (!window.AthlevoActivityStreams.hasUsableStreams(streams)) return "";
    return window.AthlevoActivityStreams.renderStackedCharts(streams, sport);
  }

  /* ── SVG stream chart (inline, performant) ─────────────────────── */
  function renderStreamChart(data, color, avgLine, invertY) {
    if (!data || !data.length) return "";
    const W = 320, H = 80, PAD = 2;
    const vals = data.map(v => num(v)).filter(v => v != null);
    if (vals.length < 3) return "";

    let min = Math.min(...vals), max = Math.max(...vals);
    if (max === min) { min -= 1; max += 1; }
    const range = max - min;

    // Downsample to ~160 points for performance
    const step = Math.max(1, Math.floor(vals.length / 160));
    const sampled = [];
    for (let i = 0; i < vals.length; i += step) sampled.push(vals[i]);

    const points = sampled.map((v, i) => {
      const x = PAD + (i / (sampled.length - 1)) * (W - 2 * PAD);
      let y;
      if (invertY) {
        y = PAD + ((v - min) / range) * (H - 2 * PAD); // lower pace = higher on chart
      } else {
        y = H - PAD - ((v - min) / range) * (H - 2 * PAD);
      }
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });

    const path = `M${points.join("L")}`;
    const fill = `M${PAD},${H}L${points.join("L")}L${W - PAD},${H}Z`;

    let avgY = null;
    if (avgLine != null) {
      avgY = invertY
        ? PAD + ((avgLine - min) / range) * (H - 2 * PAD)
        : H - PAD - ((avgLine - min) / range) * (H - 2 * PAD);
    }

    return `<svg class="ad-stream-chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
      <path d="${fill}" fill="${color}" fill-opacity=".12"/>
      <path d="${path}" fill="none" stroke="${color}" stroke-width="1.5" vector-effect="non-scaling-stroke"/>
      ${avgY != null ? `<line x1="${PAD}" y1="${avgY.toFixed(1)}" x2="${W - PAD}" y2="${avgY.toFixed(1)}" stroke="${color}" stroke-width="0.75" stroke-dasharray="4 3" opacity=".5"/>` : ""}
    </svg>`;
  }

  /* ── Detail: compact splits strip (real laps only) ─────────────── */
  function renderSplitsStrip(act, sport) {
    const laps = lapList(act);
    if (laps.length < 2) return "";
    const cells = laps.map(lap => {
      const time = lapTimeSec(lap);
      const dist = lapDistanceM(lap);
      const hr = num(lap && (lap.average_heartrate || lap.avg_hr || lap.average_hr));
      let pace = null;
      if (dist > 20 && time > 0 && sport !== "ride" && sport !== "strength" && sport !== "mobility") {
        pace = sport === "swim"
          ? fmtPace(time / (dist / 100)) + "/100m"
          : fmtPace(time / (dist / 1000)) + "/km";
      }
      const bits = [];
      if (time > 0) bits.push(`<span class="ad-split-time">${esc(fmtSplitClock(time))}</span>`);
      if (pace) bits.push(`<span class="ad-split-pace">${esc(pace)}</span>`);
      if (hr > 0) bits.push(`<span class="ad-split-hr">${Math.round(hr)} bpm</span>`);
      return bits.length ? `<div class="ad-split" role="listitem">${bits.join("")}</div>` : "";
    }).filter(Boolean);
    if (cells.length < 2) return "";
    return `<div class="ad-splits-strip" role="list" aria-label="Splits">${cells.join("")}</div>`;
  }

  /* ── Detail: Plan-only view ────────────────────────────────────── */
  function renderPlanDetail(s, dISO, ex) {
    var zoneKey = plannedZone(s);
    var zm = PW_ZONES[zoneKey] || PW_ZONES.easy;
    var typeLabel = (typeof formatSessionType === "function" && formatSessionType(s.session_type)) || zm.label;
    var title = (s.title && String(s.title).trim()) || typeLabel;
    var intentText = (s.description && String(s.description).trim()) || standardIntent(s, zm);
    var sameName = title.toLowerCase().replace(/[^a-z0-9]/g, "") === String(typeLabel).toLowerCase().replace(/[^a-z0-9]/g, "");
    var headline = sameName ? intentText : title;
    var subline = sameName ? "" : intentText;
    var dur = num(s.duration_minutes), dist = num(s.distance_km);
    var heroVal = "", heroUnit = "", heroSub = "";
    if (dur > 0) { heroVal = String(Math.round(dur)); heroUnit = "min"; if (dist > 0) heroSub = "\u2248 " + trimKm(dist) + " km"; }
    else if (dist > 0) { heroVal = trimKm(dist); heroUnit = "km"; }
    var pace = s.pace_guidance ? String(s.pace_guidance).replace(/\s*\/\s*km\s*$/i, "") : "";
    var rpe = s.target_rpe ? String(s.target_rpe) : "";
    var segs = "";
    for (var i = 1; i <= 5; i++) segs += '<span class="af-pw-seg"' + (i <= zm.effort ? ' style="background:' + zm.accent + '"' : '') + '></span>';
    var tiles = "";
    if (pace) tiles += pwTile("Pace", pace, "/km");
    if (dur > 0 && dist > 0) tiles += pwTile("Distance", trimKm(dist), "km");
    if (rpe) tiles += pwTile("Feel", feelWord(rpe), "RPE " + rpe);

    var whatD = !isStrengthPlan(s) && window.AthlevoWorkoutBreakdown ? window.AthlevoWorkoutBreakdown.subtitle(s) : "";
    var html = '<div class="ad-pw">' +
      '<div class="af-pw-head"><span class="af-pw-dot" style="background:' + zm.accent + '"></span><span class="af-pw-zone" style="color:' + zm.accent + '">' + esc(typeLabel) + '</span><span class="ad-pw-date">' + esc(fmtDayHeader(dISO)) + '</span></div>' +
      '<div class="af-pw-intent">' + esc(headline) + '</div>' +
      (whatD ? '<div class="af-pw-what">' + esc(whatD) + '</div>' : '') +
      (subline && subline !== whatD ? '<div class="af-pw-sub">' + esc(subline) + '</div>' : '') +
      (heroVal !== "" ? '<div class="af-pw-hero"><span class="af-pw-hero-val">' + esc(heroVal) + '</span><span class="af-pw-hero-unit">' + esc(heroUnit) + '</span>' + (heroSub ? '<span class="af-pw-hero-sub">' + esc(heroSub) + '</span>' : '') + '</div>' : '') +
      (isStrengthPlan(s) ? '' : plannedWorkoutStrip(s)) +
      (zm.effort && !isStrengthPlan(s) ? '<div class="af-pw-effort"><div class="af-pw-ladder">' + segs + '</div><div class="af-pw-ladder-tags"><span>Easy</span><span>Hard</span></div></div>' : '') +
      (tiles && !isStrengthPlan(s) ? '<div class="af-pw-tiles">' + tiles + '</div>' : '');

    var warmup = Array.isArray(s.warmup) ? s.warmup.filter(Boolean) : [];
    var mainSet = Array.isArray(s.main_set) ? s.main_set.filter(Boolean) : [];
    var cooldown = Array.isArray(s.cooldown) ? s.cooldown.filter(Boolean) : [];
    function stepBlock(label, arr) {
      if (!arr.length) return "";
      return '<div class="ad-pw-step"><div class="ad-pw-step-h">' + esc(label) + '</div><ul class="ad-pw-step-list">' + arr.map(function (w) { return '<li>' + esc(w) + '</li>'; }).join("") + '</ul></div>';
    }
    var steps = stepBlock("Warm-up", warmup) + stepBlock("Main set", mainSet) + stepBlock("Cool-down", cooldown);
    // Same lines, laid out as warm-up / repetitions / target pace / recovery / cool-down.
    var WBd = window.AthlevoWorkoutBreakdown;
    var rowsD = WBd && !isStrengthPlan(s) ? WBd.rowsHtml(s, "wb") : "";
    if (rowsD) steps = '<div class="ad-pw-step"><div class="ad-pw-step-h">The workout</div>' + rowsD + '</div>';
    if (isStrengthPlan(s) && window.AthlevoStrengthWorkout) html += window.AthlevoStrengthWorkout.renderHtml(s.strength);
    else if (steps) html += '<div class="ad-pw-steps">' + steps + '</div>';
    if (s.coach_reasoning) html += '<div class="ad-pw-note"><div class="ad-pw-note-h">From your coach</div><p>' + esc(s.coach_reasoning) + '</p></div>';
    if (ex && ex.status === "skipped") html += '<div class="ad-pw-note"><div class="ad-pw-note-h">Status</div><p>Skipped' + (ex.skip_reason ? " \u2014 " + esc(ex.skip_reason) : "") + '</p></div>';
    html += '</div>';
    return html;
  }


  /* ── Workout structure normalization (unchanged logic) ──────────── */
  let _wsvSegments = [];
  function workTone(type) {
    type = String(type || "");
    if (/tempo/i.test(type)) return "orange";
    if (/threshold|interval|vo2|speed/i.test(type)) return "red";
    if (/easy|long|recovery/i.test(type)) return "green";
    return "red";
  }
  function segTone(kind, type) {
    if (kind === "warmup") return "warm";
    if (kind === "recovery") return "blue";
    if (kind === "cooldown") return "gray";
    return workTone(type);
  }
  function segLabel(kind, type) {
    if (kind === "warmup") return "Warm-up";
    if (kind === "recovery") return "Recovery";
    if (kind === "cooldown") return "Cooldown";
    if (kind === "work") {
      if (/tempo/i.test(type)) return "Tempo";
      if (/vo2/i.test(type)) return "VO2";
      if (/interval/i.test(type)) return "Interval";
      if (/speed/i.test(type)) return "Speed";
      return "Threshold";
    }
    return (window.AthlevoCoach && AthlevoCoach.displayType ? AthlevoCoach.displayType(type) : type) || "Run";
  }
  function workoutStructureHtml(recognition, act) {
    _wsvSegments = [];
    if (!recognition) return "";
    const segments = normalizeSegments(recognition, act);
    const structured = segments.filter(s => s && s.kind && s.kind !== "steady");
    if (structured.length < 2) return "";
    _wsvSegments = segments;
    try {
      const inner = (window.WorkoutStructureView && typeof window.WorkoutStructureView.render === "function")
        ? window.WorkoutStructureView.render(_wsvSegments)
        : "";
      if (!inner) {
        _wsvSegments = [];
        return "";
      }
      return `<div class="ad-section ad-section--secondary"><div class="ad-section-h">Workout Structure</div>${inner}</div>`;
    } catch (e) {
      _wsvSegments = [];
      return "";
    }
  }
  function normalizeSegments(rec, act) {
    const raw = ((rec && rec.segments) || []).filter(s => s && s.duration > 0);
    const structured = raw.filter(s => s.kind !== "steady");
    if (structured.length) {
      return structured.map(s => ({
        kind: s.kind,
        label: segLabel(s.kind, rec.workoutType),
        duration: s.duration,
        tone: segTone(s.kind, rec.workoutType),
        pace: s.avgPace ? fmtPace(s.avgPace) : null,
        distanceKm: s.distance ? s.distance / 1000 : null
      }));
    }
    const totalSec = (act && act.moving_time_seconds) || (raw[0] && raw[0].duration) || null;
    if (totalSec) {
      const km = act && act.distance_meters ? act.distance_meters / 1000 : null;
      const paceSec = (km && totalSec) ? totalSec / km : null;
      return [{ kind: "steady", label: segLabel("steady", rec.workoutType), duration: totalSec, tone: segTone("steady", rec.workoutType), pace: paceSec ? fmtPace(paceSec) : null, distanceKm: km }];
    }
    return [];
  }

  /* ── Ask Coach (activity-aware → builds compact context) ────────── */
  function askCoach(activityId) {
    const act = actById[activityId] || null;
    if (!act) {
      const coachTab = document.querySelector('.tab[data-screen="screen-coachai"]');
      if (coachTab && typeof go === "function") go(coachTab);
      closeModal();
      return;
    }

    const sport = canonSport(act);
    const sportName = (CANON_SPORT_SHORT[canonSport(a)] || "workout").toLowerCase();

    // Compact activity — no raw_data, no streams, no GPS arrays
    const compactActivity = {
      id: act.id,
      sport_type: act.sport_type || act.activity_type,
      canonical_sport: sport,
      start_date: act.start_date,
      distance_meters: act.distance_meters || null,
      moving_time_seconds: act.moving_time_seconds || null,
      elapsed_time_seconds: act.elapsed_time_seconds || null,
      average_heartrate: act.average_heartrate || null,
      max_heartrate: act.max_heartrate || null,
      average_speed: act.average_speed || null,
      max_speed: act.max_speed || null,
      total_elevation_gain: act.total_elevation_gain || null,
      calories: act.calories || null,
      average_cadence: act.average_cadence || null,
      average_watts: act.average_watts || null,
      suffer_score: act.suffer_score || null,
      perceived_exertion: act.perceived_exertion || null,
      source: act.source || null,
      device_name: act.device_name || null
    };

    // Determine match status and day context
    const todayEntry = byDate[selected];
    const session = todayEntry && todayEntry.session || null;
    const execution = todayEntry && todayEntry.execution || null;
    const matchedId = execution && execution.imported_activity_id != null
      ? String(execution.imported_activity_id) : null;
    const isMatched = !!(matchedId && act.id != null && String(act.id) === matchedId);
    const REST_SET = new Set(["rest", "rest_day", "restday", "off", "day_off"]);
    const sType = String(session && session.session_type || "").toLowerCase().replace(/[\s-]+/g, "_");
    const isRestDay = !!(session && REST_SET.has(sType));

    // Compact session — only when this activity matched the plan
    let compactSession = null;
    if (isMatched && session) {
      compactSession = {
        id: session.id,
        title: session.title || null,
        session_type: session.session_type || null,
        intensity: session.intensity || null,
        duration_minutes: session.duration_minutes || null,
        distance_km: session.distance_km || null,
        target_rpe: session.target_rpe || null,
        pace_guidance: session.pace_guidance || null,
        description: session.description || null
      };
    }

    // Context-specific analysis question
    let question;
    if (isMatched) {
      question = "Assess this " + sportName + ". Did it achieve what today\u2019s planned session intended, and what should I do next?";
    } else if (isRestDay) {
      question = "Assess this " + sportName + " in the context of today\u2019s planned rest day. Was it appropriate, and should anything change?";
    } else {
      question = "Analyze this " + sportName + " and tell me how it fits into my current training and what I should do next.";
    }

    // Analytics
    if (window.AthlevoProductAnalytics) {
      AthlevoProductAnalytics.trackAthlevoEvent("today_activity_analyze_tapped", {
        source_surface: "today",
        canonical_sport: sport,
        has_matched_plan: isMatched
      });
    }

    if (window.AthlevoCoachChat && typeof AthlevoCoachChat.openWithContext === "function") {
      AthlevoCoachChat.openWithContext({
        activity: compactActivity,
        session: compactSession,
        question: question,
        analysisIntent: isMatched ? "matched_session_analysis" : "activity_analysis",
        sourceSurface: "today"
      });
    } else {
      const coachTab = document.querySelector('.tab[data-screen="screen-coachai"]');
      if (coachTab && typeof go === "function") go(coachTab);
    }
    closeModal();
  }

  /* ── close modal ────────────────────────────────────────────────── */
  function closeModal() {
    const m = document.getElementById("trainWorkoutModal");
    if (!m) return;
    if (window.AthlevoSheet && window.AthlevoSheet.isOpen(m)) {
      window.AthlevoSheet.close(m);
      setTimeout(releaseTrainScrollLock, 400);
      return;
    }
    m.classList.remove("show");
    m.setAttribute("aria-hidden", "true");
    releaseTrainScrollLock();
  }

  /* ── navigation ──────────────────────────────────────────────── */
  function selectedDow() { const [y, m, d] = selected.split("-").map(Number); return (new Date(y, m - 1, d).getDay() + 6) % 7; }
  async function goToWeek(monday, keepDow) {
    const loaded = monday;
    weekStart = monday;
    if (keepDow != null) selected = iso(addDays(monday, keepDow));
    weekSlideLock = false;
    const loading = loadWeek(monday);
    render();
    await loading;
    if (iso(weekStart) !== iso(loaded)) return;
    render();
  }
  function cleanupWeekSlideDom() {
    const cal = document.getElementById("trainCalendar");
    const viewport = cal && cal.querySelector ? cal.querySelector(".tc-week-viewport") : null;
    const track = viewport && viewport.querySelector ? viewport.querySelector(".tc-week-track") : null;
    if (!track) return;
    const weeks = track.querySelectorAll ? track.querySelectorAll(".tc-week") : [];
    for (let i = 0; i < weeks.length - 1; i += 1) weeks[i].remove();
    track.classList.remove("tc-week-track--pair");
    track.style.transform = "";
    track.style.transition = "";
    const monthEl = cal && cal.querySelector ? cal.querySelector(".tc-month") : null;
    if (monthEl) {
      monthEl.style.transform = "";
      monthEl.style.opacity = "";
      monthEl.style.transition = "";
    }
  }
  function interruptWeekMotion() {
    weekMotionToken += 1;
    weekSlideLock = false;
    if (weekMotion) { try { weekMotion.cancel(); } catch (e) {} weekMotion = null; }
    const cal = document.getElementById("trainCalendar");
    if (cal) cal.style.transform = "";
    cleanupWeekSlideDom();
  }
  function waitForWeekSlide(el, ms) {
    return new Promise(resolve => {
      let done = false;
      const finish = () => { if (done) return; done = true; resolve(); };
      const timer = setTimeout(finish, ms + 50);
      if (!el || !el.addEventListener) { clearTimeout(timer); finish(); return; }
      const onEnd = event => {
        if (event.target !== el) return;
        if (event.propertyName && event.propertyName !== "transform") return;
        el.removeEventListener("transitionend", onEnd);
        clearTimeout(timer);
        finish();
      };
      el.addEventListener("transitionend", onEnd);
    });
  }
  function slideMonthLabel(el, text, direction) {
    if (!el || el.textContent === text) return;
    if (prefersReducedMotion()) { el.textContent = text; return; }
    el.style.transition = "transform " + WEEK_SLIDE_MS + "ms " + WEEK_SLIDE_EASE + ", opacity " + WEEK_SLIDE_MS + "ms " + WEEK_SLIDE_EASE;
    el.style.transform = "translate3d(" + (direction > 0 ? "-8px" : "8px") + ",0,0)";
    el.style.opacity = "0.55";
    el.textContent = text;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        el.style.transform = "translate3d(0,0,0)";
        el.style.opacity = "1";
      });
    });
  }
  async function slideToAdjacent(direction) {
    if (weekSlideLock) return;
    const dow = selectedDow();
    const monday = addDays(weekStart, direction * 7);
    const cal = document.getElementById("trainCalendar");
    const viewport = cal && cal.querySelector ? cal.querySelector(".tc-week-viewport") : null;
    const track = viewport && viewport.querySelector ? viewport.querySelector(".tc-week-track") : null;
    const current = track && track.querySelector ? track.querySelector(".tc-week") : null;
    if (!viewport || !track || !current || prefersReducedMotion()) {
      await goToWeek(monday, dow);
      return;
    }

    weekSlideLock = true;
    const token = ++weekMotionToken;
    weekStart = monday;
    selected = iso(addDays(monday, dow));

    const incoming = document.createElement("div");
    incoming.className = "tc-week";
    incoming.innerHTML = weekDaysHtml(weekStart);
    track.classList.add("tc-week-track--pair");
    if (direction > 0) {
      track.appendChild(incoming);
      track.style.transform = "translate3d(0,0,0)";
    } else {
      track.insertBefore(incoming, current);
      track.style.transform = "translate3d(-50%,0,0)";
    }

    slideMonthLabel(cal.querySelector(".tc-month"), monthText(weekStart), direction);
    clearTrainExtras();
    keepSelectedDayInView();

    void track.offsetWidth;
    track.style.transition = "transform " + WEEK_SLIDE_MS + "ms " + WEEK_SLIDE_EASE;
    track.style.transform = direction > 0 ? "translate3d(-50%,0,0)" : "translate3d(0,0,0)";

    const dataPromise = loadWeek(weekStart);
    // Redrawn once here, so the slide starts from "Loading" and not from the previous week's state.
    renderActivityFeed();
    await waitForWeekSlide(track, WEEK_SLIDE_MS);
    if (token !== weekMotionToken) {
      // A touch interrupted the slide. The week it was opening still has to be drawn when it arrives.
      weekSlideLock = false;
      await dataPromise;
      if (iso(weekStart) === iso(monday)) render();
      return;
    }

    current.remove();
    track.classList.remove("tc-week-track--pair");
    track.style.transition = "";
    track.style.transform = "";
    weekSlideLock = false;

    await dataPromise;
    // Tapping a day meanwhile is fine: draw the week for as long as it is the one on screen.
    if (iso(weekStart) !== iso(monday)) return;
    render();
  }
  async function prevWeek() { if (weekSlideLock) return; await slideToAdjacent(-1); }
  async function nextWeek() { if (weekSlideLock) return; await slideToAdjacent(1); }
  async function goToday() {
    interruptWeekMotion();
    selected = todayISO();
    const monday = mondayOf(civilToday());
    await goToWeek(monday, null);
    if (iso(weekStart) !== iso(monday)) return;
    selected = todayISO();
    render();
  }
  /* The sheet engine parks overflow:hidden on the active screen while a sheet
     is open. If a close is ever interrupted the inline style outlives the
     sheet and Train stops scrolling, so clear it whenever no sheet is up. */
  function releaseTrainScrollLock() {
    const screen = document.getElementById("screen-train");
    if (!screen || !screen.style.overflow) return;
    const sheetOpen = !!(window.AthlevoSheet && window.AthlevoSheet.activeRoot());
    if (!sheetOpen) screen.style.overflow = "";
  }
  /* Switching dates lands at the top of the new day's content when the reader
     was already scrolled into the cards, and leaves the position alone when
     they were above them. */
  function keepSelectedDayInView() {
    const screen = document.getElementById("screen-train");
    const panel = document.getElementById("trainDayPanel");
    if (!screen || !panel) return;
    const panelTop = Math.max(0, panel.offsetTop - 8);
    if (screen.scrollTop > panelTop) screen.scrollTop = panelTop;
  }
  function isDateKey(dISO) {
    return typeof dISO === "string" && /^\d{4}-\d{2}-\d{2}$/.test(dISO);
  }
  function select(dISO) {
    if (!isDateKey(dISO)) return;
    selected = dISO;
    render();
    keepSelectedDayInView();
    const activeDay = document.querySelector("#trainCalendar .tc-day.sel");
    const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (activeDay && !reduce && typeof activeDay.animate === "function") {
      activeDay.animate([{ transform: "scale(.965)" }, { transform: "scale(1)" }], { duration: 180, easing: "cubic-bezier(.2,.7,.2,1)" });
    }
  }
  /* Show the day of an imported activity (any week) and open its details once that week has
     loaded. Resolves false, with the day showing and no sheet, when the activity is not there
     or the athlete has moved on meanwhile. `arrived` is the tab switch that led here: opening
     the tab normally jumps to today, so the day is held until that switch has finished. After
     quick taps several switches can be under way, in any order: it is held until all are done. */
  let heldVisits = 0;
  async function openActivity(dISO, activityId, arrived) {
    if (!isDateKey(dISO)) return false;
    const release = () => { heldVisits -= 1; };
    heldVisits += 1;
    Promise.resolve(arrived).then(release, release);
    interruptWeekMotion();
    const [y, m, d] = dISO.split("-").map(Number);
    const monday = mondayOf(new Date(y, m - 1, d));
    weekStart = monday; selected = dISO;
    loadWeek(monday).catch(() => {});
    render();
    await weekSettled();
    if (iso(weekStart) !== iso(monday) || selected !== dISO) return false;
    render();
    keepSelectedDayInView();
    const screen = document.getElementById("screen-train");
    if (screen && screen.classList && !screen.classList.contains("active")) return false;
    if (window.AthlevoSheet && window.AthlevoSheet.activeRoot && window.AthlevoSheet.activeRoot()) return false;
    if (!activityId || !actById[String(activityId)]) return false;
    openModal(dISO, activityId);
    return true;
  }
  function bindCalendarInteractions(cal) {
    if (!cal) return;
    if (!cal._tcClick) {
      cal._tcClick = true;
      cal.addEventListener("click", event => {
        if (event.target.closest && event.target.closest(".tc-nav")) return;
        const day = event.target.closest ? event.target.closest(".tc-day") : null;
        if (!day || (cal.contains && !cal.contains(day))) return;
        const dISO = day.getAttribute && day.getAttribute("data-date");
        if (!dISO) return;
        if (event.preventDefault) event.preventDefault();
        select(dISO);
      });
    }
    attachSwipe(cal);
  }

  /* ── swipe gestures (unchanged) ──────────────────────────────────── */
  function attachSwipe(elem) {
    if (elem._tcSwipe || !window.PointerEvent) return;
    elem._tcSwipe = true;
    elem.style.touchAction = "pan-y";
    let gesture = null;
    let frame = null;

    const reduced = () => window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const presentationX = transform => {
      if (!transform || transform === "none") return 0;
      if (window.DOMMatrixReadOnly) { try { return new window.DOMMatrixReadOnly(transform).m41 || 0; } catch (e) {} }
      const matrix3d = transform.match(/^matrix3d\(([^)]+)\)$/);
      if (matrix3d) return Number(matrix3d[1].split(",")[12]) || 0;
      const matrix = transform.match(/^matrix\(([^)]+)\)$/);
      return matrix ? Number(matrix[1].split(",")[4]) || 0 : 0;
    };
    const paint = () => { frame = null; if (!gesture || gesture.intent !== "horizontal") return; elem.style.transform = `translate3d(${gesture.dx}px,0,0)`; };
    const cleanup = pointerId => {
      elem.removeEventListener("pointermove", move);
      elem.removeEventListener("pointerup", end);
      elem.removeEventListener("pointercancel", cancel);
      if (pointerId != null) { try { elem.releasePointerCapture(pointerId); } catch (e) {} }
      if (frame != null) cancelAnimationFrame(frame);
      frame = null;
    };
    const settle = dx => {
      elem.style.transform = "";
      if (reduced() || typeof elem.animate !== "function") return;
      weekMotion = elem.animate([{ transform: `translate3d(${dx}px,0,0)` }, { transform: "translate3d(0,0,0)" }], { duration: 220, easing: "cubic-bezier(.2,.7,.2,1)" });
    };
    const navigate = async (direction, dx) => {
      const token = ++weekMotionToken;
      const width = elem.clientWidth || window.innerWidth || 390;
      if (!reduced() && typeof elem.animate === "function") {
        weekMotion = elem.animate([{ transform: `translate3d(${dx}px,0,0)` }, { transform: `translate3d(${direction > 0 ? -width : width}px,0,0)` }], { duration: 180, easing: "cubic-bezier(.32,.72,0,1)" });
        try { await weekMotion.finished; } catch (e) {}
      }
      if (token !== weekMotionToken) return;
      elem.style.transform = "";
      const dow = selectedDow();
      await goToWeek(addDays(weekStart, direction * 7), dow);
      if (token !== weekMotionToken || reduced() || typeof elem.animate !== "function") return;
      weekMotion = elem.animate([{ transform: `translate3d(${direction > 0 ? 28 : -28}px,0,0)`, opacity: .94 }, { transform: "translate3d(0,0,0)", opacity: 1 }], { duration: 220, easing: "cubic-bezier(.2,.7,.2,1)" });
    };
    const move = event => {
      if (!gesture || event.pointerId !== gesture.id) return;
      const dx = event.clientX - gesture.x, dy = event.clientY - gesture.y;
      if (!gesture.intent && Math.max(Math.abs(dx), Math.abs(dy)) >= 12) {
        gesture.intent = Math.abs(dx) > Math.abs(dy) * 1.35 ? "horizontal" : "vertical";
      }
      if (gesture.intent === "vertical") { const current = gesture.dx; cleanup(gesture.id); gesture = null; settle(current); return; }
      if (gesture.intent !== "horizontal") return;
      if (!gesture.captured) {
        try { elem.setPointerCapture(event.pointerId); } catch (e) {}
        gesture.captured = true;
      }
      event.preventDefault();
      const now = event.timeStamp || Date.now();
      gesture.velocity = (event.clientX - gesture.lastX) / Math.max(1, now - gesture.lastTime);
      gesture.lastX = event.clientX; gesture.lastTime = now;
      gesture.travelX = dx; gesture.dx = gesture.baseX + dx;
      if (frame == null) frame = requestAnimationFrame(paint);
    };
    const end = event => {
      if (!gesture || event.pointerId !== gesture.id) return;
      const finished = gesture; cleanup(finished.id); gesture = null;
      const width = elem.clientWidth || window.innerWidth || 390;
      const projected = finished.travelX + finished.velocity * 140;
      const commit = Math.abs(projected) > Math.max(72, width * .24) || Math.abs(finished.velocity) > .65;
      if (finished.intent === "horizontal" && commit) navigate(finished.travelX < 0 ? 1 : -1, finished.dx);
      else settle(finished.dx || 0);
    };
    const cancel = event => { if (!gesture || event.pointerId !== gesture.id) return; const dx = gesture.dx || 0; cleanup(gesture.id); gesture = null; settle(dx); };
    elem.addEventListener("pointerdown", event => {
      if (reduced() || !event.isPrimary || event.button !== 0 || gesture) return;
      if (event.target.closest(".tc-nav")) return;
      if (event.clientX < 24 || event.clientX > window.innerWidth - 24) return;
      const computed = window.getComputedStyle ? window.getComputedStyle(elem) : null;
      const currentTransform = computed && computed.transform !== "none" ? computed.transform : "translate3d(0,0,0)";
      ++weekMotionToken;
      if (weekMotion) { try { weekMotion.cancel(); } catch (e) {} weekMotion = null; }
      const baseX = presentationX(currentTransform);
      elem.style.transform = currentTransform;
      gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: baseX, baseX, travelX: 0, intent: null, velocity: 0, lastX: event.clientX, lastTime: event.timeStamp || Date.now(), captured: false };
      elem.addEventListener("pointermove", move, { passive: false });
      elem.addEventListener("pointerup", end);
      elem.addEventListener("pointercancel", cancel);
    });
  }

  /* ── Reactive refresh on tab/app return ─────────────────────────── */
  let _lastVisRefresh = 0;
  let _loadWeekInFlight = false;
  function onVisibilityReturn() {
    if (document.visibilityState !== "visible") return;
    const now = Date.now();
    if (now - _lastVisRefresh < 30000) return; // debounce 30s
    if (_loadWeekInFlight) return;              // prevent concurrent fetches
    _lastVisRefresh = now;
    if (!weekStart) return;
    const savedSelected = selected;             // preserve selected day
    _loadWeekInFlight = true;
    loadWeek(weekStart)
      .then(() => { selected = savedSelected; render(); })
      .catch(() => {})
      .finally(() => { _loadWeekInFlight = false; });
  }
  try { document.addEventListener("visibilitychange", onVisibilityReturn); } catch (e) {}
  // A finished sync that brought new activities redraws the week the athlete is looking at.
  try {
    window.addEventListener("athlevo:activity-sync", e => {
      const d = e && e.detail;
      if (!d || d.state !== "success" || !(Number(d.newActivities) > 0) || !weekStart || _loadWeekInFlight) return;
      const savedSelected = selected;
      _loadWeekInFlight = true;
      loadWeek(weekStart).then(() => { selected = savedSelected; render(); }).catch(() => {}).finally(() => { _loadWeekInFlight = false; });
    });
  } catch (e) {}

  async function open(planData) {
    hasAnyPlan = !!(planData && planData.hasPlan);
    // After saving a report the athlete stays on the day and week they were looking at.
    // An activity opened from Home keeps its day too (see openActivity).
    const keepView = (window.__athlevoKeepCalendarView === true || heldVisits > 0) && !!selected && !!weekStart;
    window.__athlevoKeepCalendarView = false;
    if (!keepView) { selected = todayISO(); weekStart = mondayOf(civilToday()); }
    const loading = loadWeek(weekStart);
    render();
    await loading;
    render();
  }
  function hydrate(monday, selectedISO, map) {
    weekStart = monday instanceof Date ? monday : mondayOf(civilToday());
    selected = isDateKey(selectedISO) ? selectedISO : todayISO();
    byDate = map && typeof map === "object" ? map : {};
    actById = {};
    weekState = "ready";
    Object.keys(byDate).forEach(key => {
      const acts = byDate[key] && byDate[key].activities;
      if (!Array.isArray(acts)) return;
      acts.forEach(a => { if (a && a.id != null) actById[String(a.id)] = a; });
    });
    render();
  }
  function getSelectedDate() { return selected; }

  window.AthlevoTrainCalendar = {
    open, prevWeek, nextWeek, goToday, select, openActivity, openModal, closeModal, report, reportExtra, removeExtra, retryActivityCharts, askCoach,
    activityDateKey, buildSelectedDayModel, cardMetricItems, sportTheme,
    activityCardHtml, plannedCardHtml, renderSelectedDayHtml,
    cardMiniProfile, cardProfileSeries, graphModel, splitInfo, icuChartHtml, activityFeel,
    hydrate, getSelectedDate,
    clipCoachText, renderDetailSummary, renderSplitsStrip, renderCoachSection,
    workoutStructureHtml, normalizeSegments,
    VERSION: "train-calendar-v12"
  };
})();
