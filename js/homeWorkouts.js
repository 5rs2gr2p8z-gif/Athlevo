/*
 * ═════════════════════════════════════════════
 *  Athlevo — Home: today's workouts (coach-led app)
 * ═════════════════════════════════════════════
 *
 *  The one dark panel on Home: what today asks for, its shape, and Mark done. Everything else the coach
 *  wrote (purpose, every step, guidance, Skip) is one tap away in the workout's own detail view. A day
 *  with two sessions shows the one to do now, and the other as a line. A planned rest day is shown as
 *  one, with the next workout.
 *
 *  Additive: with nothing planned around today, the existing Home (no workouts yet, race, message
 *  coach) shows exactly as before.
 *  Reads through the athlete's own signed-in session (row-level security), never the service role.
 */
(function () {
  "use strict";
  if (window.ATHLEVO_COACH_LED !== true) return;

  var REST = { rest: 1, rest_day: 1, restday: 1, off: 1, day_off: 1 };
  var CLASS = "has-home-workouts", REST_CLASS = "has-home-rest";

  function pad(n) { return String(n).padStart(2, "0"); }
  function esc(v) { return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }

  function todayKey() {
    try {
      var cal = window.AthlevoCalendar;
      if (cal && typeof cal.localCivil === "function") {
        var c = cal.localCivil(new Date(), cal.resolveTimezone(null));
        if (c && Number.isFinite(c.y)) return c.y + "-" + pad(c.m) + "-" + pad(c.d);
      }
    } catch (e) {}
    var n = new Date();
    return n.getFullYear() + "-" + pad(n.getMonth() + 1) + "-" + pad(n.getDate());
  }

  function isRestRow(s) {
    var type = String(s && s.session_type || "").toLowerCase().replace(/[\s-]+/g, "_");
    return Boolean(REST[type]) || String(s && s.sport || "").toLowerCase() === "rest";
  }

  function isNote(s) { return String(s && s.session_type || "").toLowerCase() === "note"; }

  function metaFor(s) {
    if (s.strength && Array.isArray(s.strength.exercises) && s.strength.exercises.length) {
      var ex = s.strength.exercises;
      var sets = ex.reduce(function (n, e) { return n + (Number(e.sets) || 0); }, 0);
      return ex.length + (ex.length === 1 ? " exercise" : " exercises") + " · " + sets + " sets" + (Number(s.duration_minutes) > 0 ? " · " + Math.round(s.duration_minutes) + "\u00a0min" : "");
    }
    var parts = [];
    if (minutesText(s)) parts.push(minutesText(s));
    if (Number(s.distance_km) > 0) parts.push((Math.round(s.distance_km * 10) / 10) + " km");
    if (s.pace_guidance) parts.push(String(s.pace_guidance));
    else if (s.target_rpe) parts.push("RPE " + s.target_rpe);
    return parts.join(" · ");
  }

  /*
   * Minutes of the session: the sum of the coach's own steps when every step is timed, so the number and
   * the drawing always agree. With distance steps the total depends on pace: the coach's own figure is
   * used, and without one the sum is marked as an estimate.
   */
  function minutesText(s) {
    var SW = window.AthlevoStructuredWorkout, t = null, own = Number(s.duration_minutes) > 0 ? Math.round(s.duration_minutes) : 0;
    try { var r = SW && s.structure ? SW.resolve(s.structure, null) : null; t = r && r.ok && r.totals.seconds ? r.totals : null; } catch (e) {}
    if (t && !t.hasEstimates) return Math.round(t.seconds / 60) + "\u00a0min";
    return own ? own + "\u00a0min" : t ? "about " + Math.round(t.seconds / 60) + "\u00a0min" : "";
  }

  var state = { items: [], late: [], rest: null, next: null, busy: false }, drawn = {}, justDone = null;

  /*
   * What surrounds today in the plan. A day without a workout is a rest day only when the coach has
   * planned the days around it; with nothing planned nearby this answers null and the older
   * "no workouts yet" state shows.
   */
  async function loadAround(client, user, day) {
    try {
      var t = Date.parse(day + "T00:00:00Z"), key = function (n) { return new Date(t + n * 86400000).toISOString().slice(0, 10); };
      var res = await client.from("training_sessions").select("*").eq("user_id", user.id).gte("session_date", key(-7)).lte("session_date", key(7));
      var rows = ((res && res.data) || []).filter(function (s) { return !isNote(s) && s.coach_draft !== true; });
      if (!rows.length) return null;
      var ahead = rows.filter(function (s) { return !isRestRow(s) && String(s.session_date).slice(0, 10) > day; }).sort(function (a, b) { return String(a.session_date).localeCompare(String(b.session_date)) || (Number(a.slot) || 0) - (Number(b.slot) || 0); });
      return { next: ahead[0] || null };
    } catch (e) { return null; }
  }

  async function load() {
    state.rest = null; state.next = null;
    var client = typeof supabaseClient !== "undefined" ? supabaseClient : null;
    if (!client) return [];
    var user = null;
    try { user = (await client.auth.getUser()).data.user; } catch (e) {}
    if (!user) return [];
    var day = todayKey();
    var res;
    try {
      res = await client.from("training_sessions").select("*").eq("user_id", user.id).eq("session_date", day);
    } catch (e) { return []; }
    var rows = ((res && res.data) || []).filter(function (s) { return !isRestRow(s) && !isNote(s) && s.coach_draft !== true; });
    rows.sort(function (a, b) { return (Number(a.slot) || 0) - (Number(b.slot) || 0); });
    var around = res && !res.error ? loadAround(client, user, day) : Promise.resolve(null);
    var execBy = {};
    if (rows.length) {
      try {
        var ids = rows.map(function (s) { return s.id; });
        var ex = await client.from("workout_execution_records").select("*").eq("user_id", user.id).in("training_session_id", ids);
        ((ex && ex.data) || []).forEach(function (e) { execBy[String(e.training_session_id)] = e; });
      } catch (e) {}
    }
    around = await around;
    if (rows.length) state.next = around && around.next; else state.rest = around;
    return rows.map(function (s) { return { session: s, execution: execBy[String(s.id)] || null }; });
  }

  /*
   * How hard the session is, from what the coach prescribed: its own type first (an easy run with strides
   * stays easy), then its hardest work step. Nothing is shown when neither says.
   */
  var LEVELS = { easy: [1, "Easy"], moderate: [2, "Moderate"], hard: [3, "Hard"], fast: [3, "Fast"] };
  var ZONE_EFFORT = { recovery: "easy", easy: "easy", marathon: "moderate", tempo: "moderate", threshold: "hard", vo2: "hard", repetition: "fast" };
  var RANK = { easy: 0, moderate: 1, hard: 2, fast: 3 };
  function effortLevel(s) {
    if (isStrength(s)) return null;
    var type = String(s.session_type || "").toLowerCase(), top = null;
    if (/^(easy|recovery|long|foundation|aerobic|base)\b/.test(type)) return "easy";
    try {
      var SW = window.AthlevoStructuredWorkout, r = SW && s.structure ? SW.resolve(s.structure, null) : null;
      if (r && r.ok) r.steps.forEach(function (st) {
        var t = st.target || {}, mid = (Number(t.min) + Number(t.max)) / 2;
        var e = t.kind === "zone" ? ZONE_EFFORT[t.zone] : t.kind === "rpe" && mid ? (mid <= 4.5 ? "easy" : mid <= 6.5 ? "moderate" : "hard") : null;
        if (e && (!top || RANK[e] > RANK[top])) top = e;
      });
    } catch (e) {}
    if (top) return top;
    // Older plans say only "Run" or "Test" as the type: then the title decides, and silence stays silence.
    if (/^(run|running|workout|session)?$/.test(type)) { type = String(s.title || "").toLowerCase(); if (/^(easy|recovery|long|foundation)\b/.test(type)) return "easy"; }
    return /tempo|marathon|steady|progression/.test(type) ? "moderate" : /threshold|interval|vo2|race|time trial|\btest\b|benchmark/.test(type) ? "hard" : /repetition|speed|sprint/.test(type) ? "fast" : null;
  }
  function effortTag(s) {
    var k = effortLevel(s); if (!k) return "";
    var l = LEVELS[k];
    return '<p class="hw-effort is-' + k + '"><i aria-hidden="true">' + [1, 2, 3].map(function (n) { return "<u" + (n <= l[0] ? ' class="on"' : "") + "></u>"; }).join("") + "</i>" + l[1] + '<span class="eg-sr"> effort</span></p>';
  }

  // What happened to the report, and only what happened: saved and sent, or opened and reviewed by the coach.
  function reportState(item) {
    if (!isReported(item.execution)) return "";
    var c = null; try { c = window.AthlevoRetention.workoutContext(item.session.id); } catch (e) {}
    if (c && c.review) return '<p class="hw-report is-reviewed">Reviewed by ' + esc(c.review.by) + (c.review.text ? ': <q>' + esc(c.review.text) + "</q>" : "") + "</p>";
    return '<p class="hw-report">' + (c && c.coach ? "Report sent to " + esc(c.coach) + ". Not reviewed yet." : "Report saved.") + "</p>";
  }

  function statusChip(execution) {
    var st = execution && execution.status;
    var tick = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
    if (st === "completed") return '<span class="hw-chip hw-chip--done">' + tick + 'Done</span>';
    if (st === "modified") return '<span class="hw-chip hw-chip--done">' + tick + 'Done, changed</span>';
    if (st === "skipped") return '<span class="hw-chip">Skipped</span>';
    return "";
  }

  /*
   * The shape of the session, drawn from the coach's own steps: width is time, height is effort.
   * Nothing is drawn when the coach did not write steps, so the picture never invents a workout.
   */
  var EFFORT = { recovery: 0.16, easy: 0.28, marathon: 0.5, tempo: 0.6, threshold: 0.72, vo2: 0.88, repetition: 1 };
  function effortOf(step) {
    var t = step.target || {};
    if (t.kind === "zone" && EFFORT[t.zone]) return EFFORT[t.zone];
    if (t.kind === "rpe") return Math.max(0.16, Math.min(1, (Number(t.min) + Number(t.max)) / 20));
    return step.type === "work" ? 0.72 : step.type === "recovery" ? 0.16 : 0.28;
  }
  function profileSvg(session, withLegend) {
    var SW = window.AthlevoStructuredWorkout;
    if (!SW || !session.structure) return "";
    var r;
    try { r = SW.resolve(session.structure, null); } catch (e) { return ""; }
    if (!r || !r.ok || r.steps.length < 2 || !r.totals.seconds) return "";
    var W = 320, H = 56, gap = r.steps.length > 24 ? 1 : 2, x = 0, room = W - gap * (r.steps.length - 1);
    var bars = r.steps.map(function (st, i) {
      var w = Math.max(1.5, st.seconds / r.totals.seconds * room), e = effortOf(st), h = Math.max(6, Math.round(H * e));
      var out = '<rect class="' + (e >= 1 ? "is-max" : e >= 0.5 ? "is-hard" : "is-easy") + '" x="' + x.toFixed(1) + '" y="' + (H - h) + '" width="' + w.toFixed(1) + '" height="' + h + '" rx="' + Math.min(2.5, w / 2).toFixed(1) + '" style="--i:' + Math.min(i, 24) + '"/>';
      x += w + gap;
      return out;
    }).join("");
    var key = String(session.id), fresh = !drawn[key]; drawn[key] = true;
    return '<svg class="hw-shape' + (fresh ? " is-fresh" : "") + '" viewBox="0 0 ' + W + " " + H + '" preserveAspectRatio="none" aria-hidden="true">' + bars + "</svg>" + (withLegend ? legend(r) : "");
  }
  // The same steps in words: how long is spent at each effort, hardest first.
  var EFFORT_NAME = { recovery: "easy", easy: "easy", marathon: "marathon effort", tempo: "tempo", threshold: "threshold", vo2: "VO2 max", repetition: "fast" };
  function legend(r) {
    var sum = {}, known = true;
    r.steps.forEach(function (st) { var t = st.target || {}; if (t.kind === "zone" && EFFORT_NAME[t.zone]) { var z = t.zone === "recovery" ? "easy" : t.zone; sum[z] = (sum[z] || 0) + st.seconds; } else known = false; });
    var keys = Object.keys(sum).sort(function (a, b) { return EFFORT[b] - EFFORT[a]; });
    if (!known || keys.length < 2) return "";
    return '<ul class="hw-legend">' + keys.map(function (k) { return '<li class="' + (EFFORT[k] >= 1 ? "is-max" : EFFORT[k] >= 0.5 ? "is-hard" : "is-easy") + '"><b>' + (sum[k] < 60 ? Math.round(sum[k]) + " s" : Math.round(sum[k] / 60) + " min") + "</b> " + EFFORT_NAME[k] + "</li>"; }).join("") + "</ul>";
  }

  /* ── why this workout: the coach's purpose, the phase it belongs to, and what it adds to the week ── */
  function contextHtml(s, done) {
    var c = null, rows = "", why = typeof s.purpose === "string" && !/^\s*\[/.test(s.purpose) ? s.purpose.trim() : "";
    try { c = window.AthlevoRetention.workoutContext(s.id); } catch (e) {}
    if (c && c.phase) rows += "<div><dt>Phase</dt><dd>" + esc(c.phase.name) + ", week " + c.phase.week + " of " + c.phase.weeks + "</dd></div>";
    if (c && c.minutes.length) rows += "<div><dt>" + (done ? "Added to your week" : "Adds to your week") + "</dt><dd>" + c.minutes.map(function (m) { return (c.estimated ? "about " : "") + m.minutes + " min " + esc(m.label.toLowerCase()); }).join("<br>") + "</dd></div>";
    return (why ? '<p class="hw-why eg-lead">' + esc(why) + "</p>" : "") + (rows ? '<dl class="hw-facts">' + rows + "</dl>" : "");
  }
  function isDone(e) { return Boolean(e && (e.status === "completed" || e.status === "modified")); }

  function dayLabel(key, opts) {
    var p = String(key).slice(0, 10).split("-");
    try { return new Intl.DateTimeFormat("en-US", Object.assign({ timeZone: "UTC" }, opts)).format(new Date(Date.UTC(+p[0], p[1] - 1, +p[2]))); } catch (e) { return ""; }
  }
  function nextLabel(key) {
    var today = todayKey(), days = Math.round((Date.parse(String(key).slice(0, 10)) - Date.parse(today)) / 86400000);
    return days === 1 ? "Tomorrow" : dayLabel(key, { weekday: "long" });
  }
  function heroTop(label, chip) {
    return '<div class="hw-head"><h2 class="hw-title">' + label + '</h2><span class="hw-date">' + esc(dayLabel(todayKey(), { weekday: "short", month: "short", day: "numeric" })) + "</span></div>" + (chip || "");
  }
  // Same slot the older cards use (js/weather.js fills it). It never asks for a location from here.
  var WEATHER = '<div class="hw-weather" data-today-weather hidden><p data-weather-conditions></p><p data-weather-warning hidden></p></div>';

  function nextRow(next) {
    return next ? '<button type="button" class="hw-next" data-hw-act="calendar"><span><small>' + esc(nextLabel(next.session_date)) + "</small><b>" + esc((next.title && String(next.title).trim()) || next.session_type || "Workout") + "</b></span><em>" + esc((!isStrength(next) && minutesText(next)) || metaFor(next)) + '</em><i aria-hidden="true"></i></button>' : "";
  }
  function renderRest(host, next) {
    host.innerHTML = '<div class="hw-panel hw-panel--rest">' + heroTop("Today") +
      '<h3 class="hw-name">Rest day</h3>' + (next ? "" : '<p class="hw-what">Recovery is part of the plan.</p>') + WEATHER +
      nextRow(next) + lateRow() +
      "</div>" + COACH;
  }
  var COACH = '<button type="button" class="hw-coach" data-hw-act="coach">Message your coach <i aria-hidden="true"></i></button>';

  /*
   * Workouts of the last three days nobody reported: one line, the most recent first. Read apart from
   * today, and only when the reports could be read, so nothing already sent is ever asked for again.
   */
  async function loadLate() {
    try {
      var client = supabaseClient, user = (await client.auth.getUser()).data.user, day = todayKey();
      if (!user) return [];
      var key = function (n) { return new Date(Date.parse(day + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10); };
      var res = await client.from("training_sessions").select("*").eq("user_id", user.id).gte("session_date", key(-3)).lte("session_date", key(-1));
      var rows = ((res && !res.error && res.data) || []).filter(function (s) { return !isRestRow(s) && !isNote(s) && s.coach_draft !== true; });
      if (!rows.length) return [];
      var ex = await client.from("workout_execution_records").select("training_session_id").eq("user_id", user.id).in("training_session_id", rows.map(function (s) { return s.id; }));
      if (!ex || ex.error) return [];
      var sent = {}; (ex.data || []).forEach(function (e) { sent[String(e.training_session_id)] = true; });
      return rows.filter(function (s) { return !sent[String(s.id)]; })
        .sort(function (a, b) { return String(b.session_date).localeCompare(String(a.session_date)); })
        .map(function (s) { return { session: s, execution: null }; });
    } catch (e) { return []; }
  }
  function lateRow() {
    var it = state.late[0]; if (!it) return "";
    var more = state.late.length - 1;
    return '<button type="button" class="hw-next hw-late" data-hw="' + esc(it.session.id) + '" data-hw-act="open" aria-haspopup="dialog"><span><small>' + esc(dayLabel(it.session.session_date, { weekday: "long" })) + ", not reported yet" + (more ? " (" + more + " more)" : "") + "</small><b>" + esc(titleOf(it.session)) + '</b></span><em>Report</em><i aria-hidden="true"></i></button>';
  }

  function render(host) {
    var items = state.items;
    var screen = document.getElementById("screen-today");
    if (!items.length && !state.rest) {
      host.hidden = true;
      host.innerHTML = "";
      if (screen) screen.classList.remove(CLASS, REST_CLASS);
      return;
    }
    if (screen) { screen.classList.add(CLASS); screen.classList.toggle(REST_CLASS, !items.length); }
    host.hidden = false;
    if (!items.length) { renderRest(host, state.rest.next); paintWeather(); return; }
    var many = items.length > 1, lead = items.filter(function (it) { return !isReported(it.execution); })[0] || (many ? null : items[0]);
    var html = '<div class="hw-panel">' + heroTop(many ? "Today, " + items.length + " workouts" : "Today");
    // In the coach's order: the workout to do now in full, any other as one line.
    items.forEach(function (it) {
      var s = it.session, recorded = isReported(it.execution), title = titleOf(s), line = lineFor(s);
      if (it !== lead) {
        html += '<button type="button" class="hw-next hw-line' + (justDone === String(s.id) ? " is-just-done" : "") + '" data-hw="' + esc(s.id) + '" data-hw-act="open"><span><b>' + esc(title) + "</b><small>" + esc(line) + "</small></span>" + statusChip(it.execution) + '<i aria-hidden="true"></i></button>';
        return;
      }
      html += '<article class="hw-card' + (recorded ? " is-recorded" : "") + (justDone === String(s.id) ? " is-just-done" : "") + '" data-hw="' + esc(s.id) + '">' + (recorded ? statusChip(it.execution) : effortTag(s)) +
        '<h3 class="hw-name">' + esc(title) + "</h3>" + (line ? '<p class="hw-what">' + esc(line) + "</p>" : "") + profileSvg(s) + reportState(it) +
        '<div class="hw-actions">' + (recorded ? "" : '<button type="button" class="hw-btn hw-btn--primary" data-hw-act="complete">Mark done</button>') +
        '<button type="button" class="hw-btn" data-hw-act="open" aria-haspopup="dialog">Details</button></div></article>';
    });
    // What comes next matters once today is reported; before that it waits in the detail view.
    host.innerHTML = html + WEATHER + (items.every(function (it) { return isReported(it.execution); }) ? nextRow(state.next) : "") + lateRow() + "</div>" + COACH;
    paintWeather();
  }
  function isReported(e) { return Boolean(e && (e.status === "completed" || e.status === "modified" || e.status === "skipped")); }
  function titleOf(s) { return (s.title && String(s.title).trim()) || s.session_type || "Workout"; }
  function isStrength(s) { return Boolean(s.strength && Array.isArray(s.strength.exercises) && s.strength.exercises.length); }
  // One line: what to do and how long. Pace and guidance are in the detail view.
  function lineFor(s) {
    var WB = window.AthlevoWorkoutBreakdown, what = WB && !isStrength(s) ? WB.subtitle(s) : "";
    var size = minutesText(s) || (Number(s.distance_km) > 0 ? (Math.round(s.distance_km * 10) / 10) + "\u00a0km" : "");
    return what ? what + (size ? " · " + size : "") : metaFor(s);
  }

  /* ── the workout's detail view: everything prescribed, and every action ── */
  function openDetail(item) {
    var R = window.AthlevoRetention, s = item.session, recorded = isReported(item.execution);
    if (!R || typeof R.openSheet !== "function") { goTo("screen-train"); return; }
    var WB = window.AthlevoWorkoutBreakdown, meta = metaFor(s), what = WB && !isStrength(s) ? WB.subtitle(s) : "", rows = "";
    if (isStrength(s) && window.AthlevoStrengthWorkout) rows = window.AthlevoStrengthWorkout.renderHtml(s.strength);
    else if (WB) rows = WB.rowsHtml(s, "wb");
    if (rows && s.fueling_guidance) rows += '<dl class="wb"><div class="wb-row"><dt>Fueling</dt><dd>' + esc(s.fueling_guidance) + "</dd></div></dl>";
    var notes = /wb-row--notes/.test(rows);
    var root = R.openSheet(titleOf(s), '<div class="hw-detail" data-hw="' + esc(s.id) + '">' + (recorded ? statusChip(item.execution) + reportState(item) : effortTag(s)) +
      (what ? '<p class="hw-what">' + esc(what) + "</p>" : "") + (meta ? '<p class="hw-meta">' + esc(meta) + "</p>" : "") + profileSvg(s, true) +
      contextHtml(s, isDone(item.execution)) + (rows ? "<h3>" + (notes ? "Full session and coach notes" : "Full session") + "</h3>" + rows : "") + WEATHER +
      '<div class="hw-actions">' + (recorded
        ? '<button type="button" class="hw-btn hw-btn--primary" data-hw-act="edit">Edit report</button>'
        : '<button type="button" class="hw-btn hw-btn--primary" data-hw-act="complete">Mark done</button><button type="button" class="hw-btn" data-hw-act="skip">Skip</button>') + "</div>" +
      nextRow(state.next) + '<button type="button" class="hw-next" data-hw-act="calendar"><span><b>Open in Calendar</b></span><i aria-hidden="true"></i></button></div>');
    if (root && !root._hwBound) { root._hwBound = true; root.addEventListener("click", onClick); }
    paintWeather();
  }
  function paintWeather() { try { if (window.AthlevoWeather) window.AthlevoWeather.render(); } catch (e) {} }

  function goTo(screenId) {
    var tab = document.querySelector('#tabbar .tab[data-screen="' + screenId + '"]');
    if (tab && typeof window.go === "function") window.go(tab);
  }

  function onClick(event) {
    var btn = event.target.closest && event.target.closest("[data-hw-act]");
    if (!btn) return;
    var act = btn.getAttribute("data-hw-act");
    if (act === "coach") { goTo("screen-coachai"); return; }
    var inSheet = Boolean(btn.closest("#egSheet"));
    if (act === "calendar") { if (inSheet) window.AthlevoRetention.closeSheet(function () { goTo("screen-train"); }); else goTo("screen-train"); return; }
    var card = btn.closest("[data-hw]");
    var id = card && card.getAttribute("data-hw");
    var item = state.items.concat(state.late).filter(function (it) { return String(it.session.id) === String(id); })[0];
    if (!item) return;
    if (act === "open") { openDetail(item); return; }
    if (typeof window.openFeedbackSheet !== "function") return;
    // Link the report to the imported activity of the day when there is one (as the Calendar does).
    var HA = window.AthlevoHomeActivity;
    var matched = HA && typeof HA.matchForSession === "function" ? HA.matchForSession(item.session) : null;
    var session = Object.assign({}, item.session, { matched_activity: matched });
    var mode = act === "skip" ? "skip" : "complete";
    var report = function () { window.openFeedbackSheet(session, mode, item.execution || null); };
    if (inSheet) window.AthlevoRetention.closeSheet(report); else report();
  }

  async function refresh() {
    var host = document.getElementById("homeTodayWorkouts");
    if (!host || state.busy) return;
    state.busy = true;
    try {
      var before = {}; state.items.forEach(function (it) { before[String(it.session.id)] = isReported(it.execution); });
      var both = await Promise.all([load(), loadLate()]);
      state.items = both[0]; state.late = both[1];
      // The tick is drawn once, for a workout that was open a moment ago and is done now.
      justDone = null;
      state.items.forEach(function (it) { if (before[String(it.session.id)] === false && isDone(it.execution)) justDone = String(it.session.id); });
      render(host);
      if (justDone) setTimeout(function () { justDone = null; }, 1600);
    } catch (e) {
      state.items = []; state.late = []; state.rest = null;
      render(host);
    } finally {
      state.busy = false;
    }
  }

  function init() {
    var host = document.getElementById("homeTodayWorkouts");
    if (!host || host._hwBound) return;
    host._hwBound = true;
    host.addEventListener("click", onClick);
    refresh();
    // A saved report (from here or from the calendar) updates the cards.
    window.addEventListener("athlevo:workout-reported", refresh);
    // The coach's name and review arrive a moment later: only the wording changes.
    window.addEventListener("athlevo:engagement-updated", function () { if (!state.busy && state.items.some(function (it) { return isReported(it.execution); })) render(host); });
    document.addEventListener("visibilitychange", function () { if (!document.hidden) refresh(); });
    // Signing in after the page loads.
    if (typeof supabaseClient !== "undefined" && supabaseClient.auth && typeof supabaseClient.auth.onAuthStateChange === "function") {
      supabaseClient.auth.onAuthStateChange(function (event) { if (event === "SIGNED_IN") refresh(); });
    }
  }

  window.AthlevoHomeWorkouts = { refresh: refresh, init: init };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
