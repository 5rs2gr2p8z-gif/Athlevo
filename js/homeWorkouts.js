/*
 * ═════════════════════════════════════════════
 *  Athlevo — Home: today's workouts (coach-led app)
 * ═════════════════════════════════════════════
 *
 *  A simple Home for athletes who are coached: today's workouts as cards, one per workout, each
 *  with its own status and its own Mark done / Skip, then a way to message the coach. A day with a
 *  run and a strength session shows two cards, reported separately.
 *
 *  Additive: the card renders only when there is at least one published workout today. With none,
 *  the existing Home (next workout, race, message coach) shows exactly as before.
 *  Reads through the athlete's own signed-in session (row-level security), never the service role.
 */
(function () {
  "use strict";
  if (window.ATHLEVO_COACH_LED !== true) return;

  var REST = { rest: 1, rest_day: 1, restday: 1, off: 1, day_off: 1 };
  var CLASS = "has-home-workouts";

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

  var state = { items: [], busy: false };

  async function load() {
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
    if (st === "completed") return '<span class="hw-chip hw-chip--done">Done</span>';
    if (st === "modified") return '<span class="hw-chip hw-chip--done">Done, changed</span>';
    if (st === "skipped") return '<span class="hw-chip">Skipped</span>';
    return "";
  }

  function render(host) {
    var items = state.items;
    var screen = document.getElementById("screen-today");
    if (!items.length) {
      host.hidden = true;
      host.innerHTML = "";
      if (screen) screen.classList.remove(CLASS);
      return;
    }
    var many = items.length > 1;
    var html = '<div class="hw-head"><h2 class="hw-title">' + (many ? "Today’s workouts" : "Today’s workout") + '</h2></div>';
    items.forEach(function (it, n) {
      var s = it.session;
      var recorded = it.execution && (it.execution.status === "completed" || it.execution.status === "modified" || it.execution.status === "skipped");
      var title = (s.title && String(s.title).trim()) || s.session_type || "Workout";
      var meta = metaFor(s);
      // Plain-language name and the prescribed parts, right on Home: no tap needed.
      var WB = window.AthlevoWorkoutBreakdown;
      var isStrength = !!(s.strength && Array.isArray(s.strength.exercises) && s.strength.exercises.length);
      var what = WB && !isStrength ? WB.subtitle(s) : "";
      var rows = WB && !isStrength ? WB.rowsHtml(s, "wb") : "";
      if (rows) meta = "";
      html += '<article class="hw-card" data-hw="' + esc(s.id) + '">' +
        '<div class="hw-top"><div class="hw-copy">' + (many ? '<span class="hw-kicker">Workout ' + (n + 1) + '</span>' : '') +
        '<h3 class="hw-name">' + esc(title) + '</h3>' + (what ? '<p class="hw-what">' + esc(what) + '</p>' : '') + (meta ? '<p class="hw-meta">' + esc(meta) + '</p>' : '') + '</div>' + statusChip(it.execution) + '</div>' + rows +
        '<div class="hw-actions">' +
        '<button type="button" class="hw-btn" data-hw-act="open">Details</button>' +
        (recorded
          ? '<button type="button" class="hw-btn" data-hw-act="edit">Edit report</button>'
          : '<button type="button" class="hw-btn hw-btn--primary" data-hw-act="complete">Mark done</button><button type="button" class="hw-btn" data-hw-act="skip">Skip</button>') +
        '</div></article>';
    });
    html += '<button type="button" class="hw-coach" data-hw-act="coach">Message your coach <i aria-hidden="true">›</i></button>';
    host.innerHTML = html;
    host.hidden = false;
    if (screen) screen.classList.add(CLASS);
  }

  function goTo(screenId) {
    var tab = document.querySelector('#tabbar .tab[data-screen="' + screenId + '"]');
    if (tab && typeof window.go === "function") window.go(tab);
  }

  function onClick(event) {
    var btn = event.target.closest && event.target.closest("[data-hw-act]");
    if (!btn) return;
    var act = btn.getAttribute("data-hw-act");
    if (act === "coach") { goTo("screen-coachai"); return; }
    var card = btn.closest("[data-hw]");
    var id = card && card.getAttribute("data-hw");
    var item = state.items.filter(function (it) { return String(it.session.id) === String(id); })[0];
    if (!item) return;
    if (act === "open") { goTo("screen-train"); return; }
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
      state.items = [];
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
