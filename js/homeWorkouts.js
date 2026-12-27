/*
 * ═════════════════════════════════════════════
 *  Athlevo — Home: today's workouts (coach-led app)
 * ═════════════════════════════════════════════
 *
 *  The one dark panel on Home: what today asks for, its shape, and Mark done / Skip. A day with a run
 *  and a strength session shows both in the panel, each reported on its own. A planned rest day is
 *  shown as one, with the next workout.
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
      return ex.length + (ex.length === 1 ? " exercise" : " exercises") + " · " + sets + " sets" + (Number(s.duration_minutes) > 0 ? " · " + Math.round(s.duration_minutes) + " min" : "");
    }
    var parts = [];
    if (Number(s.duration_minutes) > 0) parts.push(Math.round(s.duration_minutes) + " min");
    if (Number(s.distance_km) > 0) parts.push((Math.round(s.distance_km * 10) / 10) + " km");
    if (s.pace_guidance) parts.push(String(s.pace_guidance));
    else if (s.target_rpe) parts.push("RPE " + s.target_rpe);
    return parts.join(" · ");
  }

  var state = { items: [], rest: null, busy: false };

  /*
   * A day without a workout is a rest day only when the coach has planned the days around it.
   * With nothing planned nearby this answers null and the older "no workouts yet" state shows.
   */
  async function loadRest(client, user, day) {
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
    state.rest = null;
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
    var rows = ((res && res.data) || []).filter(function (s) { return !isRestRow(s) && !isNote(s); });
    rows.sort(function (a, b) { return (Number(a.slot) || 0) - (Number(b.slot) || 0); });
    if (!rows.length && res && !res.error) state.rest = await loadRest(client, user, day);
    var execBy = {};
    if (rows.length) {
      try {
        var ids = rows.map(function (s) { return s.id; });
        var ex = await client.from("workout_execution_records").select("*").eq("user_id", user.id).in("training_session_id", ids);
        ((ex && ex.data) || []).forEach(function (e) { execBy[String(e.training_session_id)] = e; });
      } catch (e) {}
    }
    return rows.map(function (s) { return { session: s, execution: execBy[String(s.id)] || null }; });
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
  function profileSvg(session) {
    var SW = window.AthlevoStructuredWorkout;
    if (!SW || !session.structure) return "";
    var r;
    try { r = SW.resolve(session.structure, null); } catch (e) { return ""; }
    if (!r || !r.ok || r.steps.length < 2 || !r.totals.seconds) return "";
    var W = 320, H = 56, gap = r.steps.length > 24 ? 1 : 2, x = 0, room = W - gap * (r.steps.length - 1);
    var bars = r.steps.map(function (st) {
      var w = Math.max(1.5, st.seconds / r.totals.seconds * room), e = effortOf(st), h = Math.max(6, Math.round(H * e));
      var out = '<rect class="' + (e >= 1 ? "is-max" : e >= 0.5 ? "is-hard" : "is-easy") + '" x="' + x.toFixed(1) + '" y="' + (H - h) + '" width="' + w.toFixed(1) + '" height="' + h + '" rx="' + Math.min(2.5, w / 2).toFixed(1) + '"/>';
      x += w + gap;
      return out;
    }).join("");
    return '<svg class="hw-shape" viewBox="0 0 ' + W + " " + H + '" preserveAspectRatio="none" aria-hidden="true">' + bars + "</svg>";
  }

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

  function renderRest(host, next) {
    host.innerHTML = '<div class="hw-panel hw-panel--rest">' + heroTop("Today") +
      '<h3 class="hw-name">Rest day</h3><p class="hw-what">Recovery is part of the plan.</p>' + WEATHER +
      (next ? '<button type="button" class="hw-next" data-hw-act="open"><span><small>' + esc(nextLabel(next.session_date)) + "</small><b>" + esc((next.title && String(next.title).trim()) || next.session_type || "Workout") + "</b></span><em>" + esc(metaFor(next)) + '</em><i aria-hidden="true"></i></button>' : "") +
      "</div>" + COACH;
  }
  var COACH = '<button type="button" class="hw-coach" data-hw-act="coach">Message your coach <i aria-hidden="true"></i></button>';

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
    // What the athlete had opened stays open when a report or a refresh redraws the panel.
    var opened = {};
    Array.prototype.forEach.call(host.querySelectorAll(".hw-card"), function (c) { var d = c.querySelector(".hw-more"); if (d && d.open) opened[c.getAttribute("data-hw")] = true; });
    if (!items.length) { renderRest(host, state.rest.next); paintWeather(); return; }
    var many = items.length > 1;
    var html = '<div class="hw-panel' + (many ? " hw-panel--many" : "") + '">' + heroTop(many ? "Today, " + items.length + " workouts" : "Today");
    items.forEach(function (it) {
      var s = it.session;
      var recorded = it.execution && (it.execution.status === "completed" || it.execution.status === "modified" || it.execution.status === "skipped");
      var title = (s.title && String(s.title).trim()) || s.session_type || "Workout";
      var meta = metaFor(s);
      // Plain-language name and target right on Home; every prescribed line is one tap below, in place.
      var WB = window.AthlevoWorkoutBreakdown;
      var isStrength = !!(s.strength && Array.isArray(s.strength.exercises) && s.strength.exercises.length);
      var what = WB && !isStrength ? WB.subtitle(s) : "";
      var rows = WB && !isStrength ? WB.rowsHtml(s, "wb") : "";
      var notes = /wb-row--notes/.test(rows);
      html += '<article class="hw-card' + (recorded ? " is-recorded" : "") + '" data-hw="' + esc(s.id) + '">' + statusChip(it.execution) +
        '<h3 class="hw-name">' + esc(title) + "</h3>" + (what ? '<p class="hw-what">' + esc(what) + "</p>" : "") + (meta ? '<p class="hw-meta">' + esc(meta) + "</p>" : "") + profileSvg(s) +
        (rows ? '<details class="hw-more"' + (opened[String(s.id)] ? " open" : "") + "><summary>" + (notes ? "Full session and coach notes" : "Full session") + '<i aria-hidden="true"></i></summary>' + rows + "</details>" : "") +
        '<div class="hw-actions">' +
        (recorded
          ? '<button type="button" class="hw-btn" data-hw-act="edit">Edit report</button>'
          : '<button type="button" class="hw-btn hw-btn--primary" data-hw-act="complete">Mark done</button><button type="button" class="hw-btn" data-hw-act="skip">Skip</button>') +
        '<button type="button" class="hw-btn" data-hw-act="open">Details</button>' +
        "</div></article>";
    });
    host.innerHTML = html + WEATHER + "</div>" + COACH;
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
    if (act === "open") { goTo("screen-train"); return; }
    var card = btn.closest("[data-hw]");
    var id = card && card.getAttribute("data-hw");
    var item = state.items.filter(function (it) { return String(it.session.id) === String(id); })[0];
    if (!item) return;
    if (typeof window.openFeedbackSheet !== "function") return;
    // Link the report to the imported activity of the day when there is one (as the Calendar does).
    var HA = window.AthlevoHomeActivity;
    var matched = HA && typeof HA.matchForSession === "function" ? HA.matchForSession(item.session) : null;
    var session = Object.assign({}, item.session, { matched_activity: matched });
    var mode = act === "skip" ? "skip" : "complete";
    window.openFeedbackSheet(session, mode, item.execution || null);
  }

  async function refresh() {
    var host = document.getElementById("homeTodayWorkouts");
    if (!host || state.busy) return;
    state.busy = true;
    try {
      state.items = await load();
      render(host);
    } catch (e) {
      state.items = []; state.rest = null;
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
    document.addEventListener("visibilitychange", function () { if (!document.hidden) refresh(); });
    // Signing in after the page loads.
    if (typeof supabaseClient !== "undefined" && supabaseClient.auth && typeof supabaseClient.auth.onAuthStateChange === "function") {
      supabaseClient.auth.onAuthStateChange(function (event) { if (event === "SIGNED_IN") refresh(); });
    }
  }

  window.AthlevoHomeWorkouts = { refresh: refresh, init: init };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
