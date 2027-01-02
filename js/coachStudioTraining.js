/*
 * Athlevo Coach Studio — training programming (window.AthlevoStudioTraining).
 *
 * The athlete's week, as their coach programs it: add, edit, move, duplicate and remove running and
 * strength workouts, copy a week, publish drafts, and review each workout the athlete reported
 * (actual numbers, effort, pain, notes, screenshots) with a reply that lands in the message thread.
 *
 * Nothing here is a second training system. It is a Coach Studio screen over the app's existing
 * coaching endpoints (/api/providers?action=coaching_dashboard_*, coaching_library_*), which check
 * the coach's role and ACTIVE assignment on every call, and over the existing editors:
 *   js/coachWorkoutBuilder.js (structured runs)   js/coachStrengthBuilder.js (exercise-level strength)
 *   js/coachPlanTools.js (duplicate a workout, copy a week; copies are always drafts)
 *   js/coachStrengthTemplates.js (saved strength sessions: write, reuse, duplicate, assign)
 * Drafts are invisible to the athlete until published. Workouts in the past or already reported
 * cannot be changed (the server refuses too).
 *
 *   AthlevoStudioTraining.mount(el, { athleteId, athleteName, gateway, toast, athletes, onChanged })
 *     athletes() → Promise<[{ id, name, can_write }]>, for assigning a template to several athletes
 *     gateway(action, method, payload, query) → Promise<body>, throws Error(message) with .status
 *   On a phone (js/coachStudioMobile.js) it also gets { phone: true, sheet, view, weekCache } and draws
 *   a swipeable week with a daily list instead of seven columns. Same data, same editor, same rules.
 */
(function (root) {
  "use strict";
  var doc = root.document;

  function h(tag, attrs) {
    var el = doc.createElement(tag);
    var a = attrs || {};
    Object.keys(a).forEach(function (k) {
      var v = a[k];
      if (v == null || v === false) return;
      if (k === "class") el.className = v;
      else if (k.slice(0, 2) === "on" && typeof v === "function") el.addEventListener(k.slice(2), v);
      else if (k === "text") el.textContent = v;
      else el.setAttribute(k, v === true ? "" : v);
    });
    for (var i = 2; i < arguments.length; i++) add(el, arguments[i]);
    return el;
  }
  function add(el, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { add(el, x); }); return; }
    el.appendChild(typeof c === "string" || typeof c === "number" ? doc.createTextNode(String(c)) : c);
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }

  function addDays(key, n) {
    var d = new Date(key + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }
  function mondayOf(key) {
    var d = new Date(key + "T00:00:00Z");
    var dow = (d.getUTCDay() + 6) % 7;
    return addDays(key, -dow);
  }
  function dayLabel(key) {
    var d = new Date(key + "T00:00:00Z");
    return d.toLocaleDateString("en", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  }
  function rangeLabel(a, b) {
    var o = { month: "short", day: "numeric", timeZone: "UTC" };
    return new Date(a + "T00:00:00Z").toLocaleDateString("en", o) + " – " + new Date(b + "T00:00:00Z").toLocaleDateString("en", Object.assign({ year: "numeric" }, o));
  }
  function plain(s) {
    var bits = [];
    if (s.duration_minutes) bits.push(Math.round(s.duration_minutes) + " min");
    if (s.distance_km) bits.push((Math.round(s.distance_km * 10) / 10) + " km");
    if (s.intensity) bits.push(s.intensity);
    return bits.join(" · ");
  }
  // What is in a strength workout, without opening it: "Back squat, RDL, Plank + 3 more".
  function exercisesLine(s) {
    var ex = (s.strength && s.strength.exercises) || [];
    if (!ex.length) return "";
    return ex.slice(0, 3).map(function (e) { return e.name; }).join(", ") + (ex.length > 3 ? " + " + (ex.length - 3) + " more" : "");
  }
  var STATUS = {
    completed: ["Done", "ok"], modified: ["Modified", "warn"], skipped: ["Skipped", "bad"],
    pending: ["Today", "info"], upcoming: ["Planned", "muted"], planned: ["Not reported", "muted"]
  };

  // Today where the team and the athletes are, not on the server (which counts in UTC).
  function localToday() { return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date()); }

  // One training week, kept in Coach Studio's page cache (memory only; any change the coach makes
  // empties it). The same week asked for twice at the same moment is one request.
  var asking = new WeakMap();
  function readWeek(gw, weeks, athleteId, w) {
    var cache = weeks, key = "week " + athleteId + " " + w;
    if (!asking.has(cache)) asking.set(cache, {});
    var running = asking.get(cache);
    if (!running[key]) {
      running[key] = (async function () {
        var body = await gw("coaching_dashboard_athlete", "GET", null, { athlete_id: athleteId, week_start: w });
        var hit = { data: body.athlete || body, at: Date.now() };
        hit.json = JSON.stringify(hit.data);
        cache[key] = hit;
        return hit;
      })().finally(function () { delete running[key]; });
    }
    return running[key];
  }
  // This week, ready before the training tab is opened.
  function preload(athleteId, gw, cache) {
    var w = mondayOf(localToday());
    if (!cache["week " + athleteId + " " + w]) readWeek(gw, cache, athleteId, w).catch(function () {});
  }

  function wantedWorkout(hash, athleteId) {
    var m = /^#\/athlete\/([^/]+)\/training\/(\d{4}-\d{2}-\d{2})\/([\w-]+)$/.exec(String(hash || ""));
    return m && m[1] === String(athleteId) ? { date: m[2], id: m[3] } : null;
  }

  function mount(el, opts) {
    var st = { week: null, data: null, athleteId: opts.athleteId, name: opts.athleteName || "Athlete" };
    var gw = opts.gateway;
    var toast = opts.toast || function () {};
    var first = String(st.name).split(" ")[0];
    var phone = Boolean(opts.phone && opts.sheet), view = opts.view || {};
    // "#/athlete/<id>/training/<date>/<workout>": the coach came to see one workout, so it opens by itself, once.
    // The address loses the workout as it opens: drawing the page again, or going back, does not open it again.
    var want = wantedWorkout(root.location && root.location.hash, opts.athleteId);
    if (want && phone) { view.week = mondayOf(want.date); view.day = want.date; }
    function openWanted(fresh, again) {
      if (!want || !st.data) return;
      // A week loaded ahead is drawn before this page is on screen: try once more when it is.
      if (!el.isConnected) { if (!again) setTimeout(function () { openWanted(fresh, true); }, 60); return; }
      var s = ((st.data.training_week || {}).sessions || []).filter(function (x) { return String(x.id) === want.id; })[0];
      var report = s && (st.data.workout_reports || {})[s.id];
      if (!report && !fresh) return; // an older copy of the week may not have the report yet
      var here = String(root.location.hash);
      if (here.slice(-want.id.length - 1) === "/" + want.id) root.history.replaceState(root.history.state, "", here.slice(0, -want.id.length - 1));
      want = null;
      if (s) openEditor(s, report, st.data.assignment_permission === "read_write");
    }

    function api(action, o) {
      // The shape js/coachPlanTools.js expects: { ok, status, body }.
      o = o || {};
      return gw("coaching_dashboard_" + action, o.method || "GET", o.body || null, o.query || null)
        .then(function (b) { return { ok: true, status: 200, body: b }; })
        .catch(function (e) { return { ok: false, status: e.status || 0, body: e.body || { error: e.message } }; });
    }
    function library(wantStrength) {
      return {
        list: function () {
          return gw("coaching_library_list", "GET", null, wantStrength ? { athlete_id: st.athleteId } : null).then(function (b) {
            return Object.assign({}, b, {
              recent: (b.recent || []).map(function (r) { return Object.assign({}, r, { label: r.date ? dayLabel(r.date) : "" }); }), items: (b.items || []).filter(function (i) { return Boolean(i && i.strength) === wantStrength; }) });
          }).catch(function () { return { items: [], unavailable: true, message: "Your workout library could not be loaded." }; });
        },
        save: function (item) {
          return gw("coaching_library_save", "POST", { item: item })
            .then(function (b) { return { ok: true, item: b.item }; })
            .catch(function (e) { return { ok: false, error: e.message }; });
        }
      };
    }

    async function load(weekStart) {
      if (phone) return loadPhone(weekStart ? mondayOf(weekStart) : null);
      // A week already seen shows at once and is checked behind the scenes; the week on screen stays
      // (dimmed) until a new one is ready. Same cache as the phone: any change the coach makes empties it.
      var w = mondayOf(weekStart || localToday()), turn = load.turn = (load.turn || 0) + 1;
      function show(hit) { st.data = hit.data; st.week = (hit.data.training_week && hit.data.training_week.week_start) || w; el.classList.remove("cst-loading"); draw(); }
      var hit = weeks()[weekKey(w)];
      if (hit) show(hit);
      else if (st.data) el.classList.add("cst-loading");
      else clear(el).appendChild(h("div", { class: "cs-loading" }, "Loading the training week…"));
      if (hit) openWanted(Date.now() - hit.at < 4000);
      if (hit && Date.now() - hit.at < 4000) return;
      try {
        var fresh = await fetchWeek(w);
        if (turn !== load.turn) return; // the coach already moved to another week
        if (!hit || (hit.json !== fresh.json && !busy() && !el.querySelector("details[open]"))) show(fresh);
        openWanted(true);
        [7, -7].forEach(function (n) { var k = addDays(w, n); if (!weeks()[weekKey(k)]) fetchWeek(k).catch(function () {}); });
      } catch (e) {
        if (turn !== load.turn) return;
        el.classList.remove("cst-loading");
        if (hit) { toast("This week could not be refreshed."); return; }
        clear(el).appendChild(h("div", { class: "cs-card cs-card-pad" },
          h("p", null, e.status === 403
            ? "Only " + first + "'s assigned coach can program their training. " + (e.message || "")
            : "The training week could not be loaded. " + (e.message || "")),
          h("button", { class: "cs-btn cs-btn-sm", type: "button", onclick: function () { load(weekStart); } }, "Try again")));
      }
    }

    function draw() {
      var d = st.data, wk = d.training_week || { sessions: [], week_start: st.week, week_end: addDays(st.week, 6) };
      var canWrite = d.assignment_permission === "read_write";
      var today = d.today_key || new Date().toISOString().slice(0, 10);
      var drafts = wk.sessions.filter(function (s) { return !s.published; });
      var reports = d.workout_reports || {};
      clear(el);

      var bar = h("div", { class: "cst-bar" },
        h("div", { class: "cst-nav" },
          h("button", { class: "cs-btn cs-btn-sm", type: "button", "aria-label": "Previous week", onclick: function () { load(addDays(wk.week_start, -7)); } }, "‹"),
          h("b", null, rangeLabel(wk.week_start, wk.week_end)),
          h("button", { class: "cs-btn cs-btn-sm", type: "button", "aria-label": "Next week", onclick: function () { load(addDays(wk.week_start, 7)); } }, "›"),
          mondayOf(today) !== wk.week_start ? h("button", { class: "cs-btn cs-btn-sm cs-btn-ghost", type: "button", onclick: function () { load(today); } }, "This week") : null),
        canWrite ? h("div", { class: "cst-tools" },
          canDraft() ? h("button", { class: "cs-btn cs-btn-sm", type: "button", onclick: draftPlan }, "Draft a plan") : null,
          canDraft() ? h("button", { class: "cs-btn cs-btn-sm", type: "button", onclick: reviewWeek }, "Review the week") : null,
          root.AthlevoStrengthTemplates ? h("button", { class: "cs-btn cs-btn-sm", type: "button", onclick: function () { templates(); } }, "Strength templates") : null,
          root.AthlevoCoachPlanTools ? h("button", { class: "cs-btn cs-btn-sm", type: "button", onclick: function () {
            copyWeek();
          } }, "Copy week") : null,
          drafts.length ? h("button", { class: "cs-btn cs-btn-sm", type: "button", onclick: function () { publish(wk.week_start, true); } }, "Discard drafts") : null,
          drafts.length ? h("button", { class: "cs-btn cs-btn-sm cs-btn-primary", type: "button", onclick: function () { publish(wk.week_start, false); } }, "Publish " + drafts.length + " draft" + (drafts.length > 1 ? "s" : "")) : null) : null);
      el.appendChild(bar);
      if (!canWrite) el.appendChild(h("p", { class: "cs-sub" }, "View only: your assignment to " + first + " does not allow programming."));
      if (drafts.length) el.appendChild(h("p", { class: "cs-sub" }, "Drafts are not visible to " + first + " until you publish them."));

      var grid = h("div", { class: "cst-week" });
      for (var i = 0; i < 7; i++) {
        var key = addDays(wk.week_start, i);
        var daySessions = wk.sessions.filter(function (s) { return s.date === key; });
        var acts = (wk.activities || []).filter(function (a) { return a.date === key; });
        var col = h("div", { class: "cst-day" + (key === today ? " is-today" : "") + (key < today ? " is-past" : "") },
          h("div", { class: "cst-day-head" }, dayLabel(key)));
        daySessions.forEach(function (s) { col.appendChild(sessionCard(s, reports[s.id], canWrite)); });
        if (!daySessions.length && !acts.length) col.appendChild(h("div", { class: "cst-empty" }, "Rest"));
        acts.forEach(function (a) {
          col.appendChild(h("div", { class: "cst-activity", title: "From the athlete's watch or app, or added by the athlete" },
            "Recorded: " + (a.title || "Activity") + (a.distance_km ? " · " + a.distance_km + " km" : "") + (a.duration_minutes ? " · " + Math.round(a.duration_minutes) + " min" : "")));
        });
        if (canWrite && key >= today && (d.multi_workout_enabled || !daySessions.length)) col.appendChild(addMenu(key));
        grid.appendChild(col);
      }
      el.appendChild(grid);
    }

    function sessionCard(s, report, canWrite) {
      var stt = STATUS[s.execution_status] || STATUS.upcoming;
      var safety = report && report.safety;
      var card = h("button", { type: "button", class: "cst-session" + (s.published ? "" : " is-draft") + (safety ? " is-safety" : ""), onclick: function () { openEditor(s, report, canWrite); } },
        h("div", { class: "cst-session-title" }, s.title || s.type || "Workout"),
        plain(s) ? h("div", { class: "cst-sub" }, plain(s)) : null,
        exercisesLine(s) ? h("div", { class: "cst-sub cst-exs" }, exercisesLine(s)) : null,
        h("div", { class: "cst-badges" },
          !s.published ? h("span", { class: "cst-badge draft" }, "Draft") : null,
          s.strength ? h("span", { class: "cst-badge" }, "Strength") : s.structure ? h("span", { class: "cst-badge" }, "Structured") : null,
          h("span", { class: "cst-badge " + stt[1] }, stt[0]),
          safety ? h("span", { class: "cst-badge bad" }, "Pain reported") : null,
          report && !report.reviewed ? h("span", { class: "cst-badge info" }, "New report") : null));
      return card;
    }

    function addMenu(key) {
      var wrap = h("details", { class: "cst-add" }, h("summary", null, "+ Add"));
      var list = h("div", { class: "cst-add-menu" },
        h("button", { type: "button", onclick: function () { wrap.open = false; openEditor({ date: key, sport: "run", type: "Run", title: "", published: false }, null, true, "run"); } }, "Run"),
        h("button", { type: "button", onclick: function () { wrap.open = false; openEditor({ date: key, sport: "strength", type: "Strength", title: "Strength", published: false }, null, true, "strength"); } }, "Strength"),
        root.AthlevoStrengthTemplates ? h("button", { type: "button", onclick: function () { wrap.open = false; templates(key); } }, "From template") : null,
        h("button", { type: "button", onclick: function () { wrap.open = false; quick(key, { title: "Rest day", session_type: "Rest day", sport: "rest" }); } }, "Rest day"),
        h("button", { type: "button", onclick: function () { wrap.open = false; var t = root.prompt("Note for " + first + " on " + dayLabel(key)); if (t && t.trim()) quick(key, { title: "Coach note", session_type: "Note", sport: "other", description: t.trim() }); } }, "Note"));
      wrap.appendChild(list);
      return wrap;
    }

    /* ── Phone: a week to swipe, a day by day list to read ───────────────── */
    function weeks() { return (opts.weekCache && opts.weekCache()) || {}; }
    function weekKey(w) { return "week " + st.athleteId + " " + w; }
    function fetchWeek(w) { return readWeek(gw, weeks(), st.athleteId, w); }
    function busy() { return Boolean(doc.querySelector(".cst-overlay, .cm-workout-overlay, .csp-sheet")); }

    async function loadPhone(week, slide) {
      var w = week || view.week || mondayOf(view.from || localToday());
      if (!view.day || mondayOf(view.day) !== w) view.day = mondayOf(localToday()) === w ? localToday() : w;
      st.week = view.week = w;
      var hit = weeks()[weekKey(w)] || (view.last && view.last.week === w ? { data: view.last.data, json: view.last.json, at: 0 } : null);
      st.data = hit ? hit.data : null;
      drawPhone(slide);
      if (hit) openWanted(Date.now() - hit.at <= 4000);
      if (!hit || Date.now() - hit.at > 4000) {
        try {
          var fresh = await fetchWeek(w);
          view.last = { week: w, data: fresh.data, json: fresh.json };
          if (st.week !== w || !el.isConnected) return;
          st.data = fresh.data;
          if (!hit || (hit.json !== fresh.json && !busy())) drawPhone();
          openWanted(true);
        } catch (e) {
          if (st.week !== w) return;
          if (!hit) drawPhone(null, e); else toast("This week could not be refreshed.");
          return;
        }
      }
      [-7, 7].forEach(function (n) { var k = addDays(w, n); if (!weeks()[weekKey(k)]) fetchWeek(k).catch(function () {}); });
    }
    function changeWeek(n) { view.day = null; loadPhone(addDays(st.week, n * 7), n > 0 ? "next" : "prev"); }

    function drawPhone(slide, error) {
      var d = st.data, w = st.week, today = localToday();
      var wk = (d && d.training_week) || { sessions: [], activities: [] };
      var canWrite = Boolean(d && d.assignment_permission === "read_write");
      var reports = (d && d.workout_reports) || {};
      var drafts = wk.sessions.filter(function (s) { return !s.published; });
      var strip = h("div", { class: "cst-strip", role: "group", "aria-label": "Days of this week" });
      var list = h("div", { class: "cst-agenda" });
      for (var i = 0; i < 7; i++) (function (key) {
        var sessions = wk.sessions.filter(function (s) { return s.date === key; });
        var acts = (wk.activities || []).filter(function (a) { return a.date === key; });
        var date = new Date(key + "T00:00:00Z");
        strip.appendChild(h("button", { type: "button", "data-day": key, class: (key === today ? "is-today " : "") + (key === view.day ? "is-on" : ""), "aria-pressed": key === view.day ? "true" : "false",
          "aria-label": dayLabel(key) + (key === today ? ", today" : "") + ", " + (sessions.length ? sessions.length + (sessions.length > 1 ? " workouts" : " workout") : "no workouts"),
          onclick: function () { pickDay(key); } },
          h("span", null, date.toLocaleDateString("en", { weekday: "short", timeZone: "UTC" }).slice(0, 1)), h("b", null, String(date.getUTCDate())),
          h("i", { "aria-hidden": "true" }, sessions.slice(0, 3).map(function (s) { return h("em", { class: s.published ? (STATUS[s.execution_status] || STATUS.upcoming)[1] : "draft" }); }), !sessions.length && acts.length ? h("em", { class: "info" }) : null)));
        var day = h("section", { class: "cst-aday" + (key < today ? " is-past" : ""), "data-day": key },
          h("div", { class: "cst-aday-head" }, h("h3", null, date.toLocaleDateString("en", { weekday: "long", timeZone: "UTC" }), h("span", null, date.toLocaleDateString("en", { month: "short", day: "numeric", timeZone: "UTC" })), key === today ? h("em", null, "Today") : null),
            canWrite && key >= today && (d.multi_workout_enabled || !sessions.length) ? h("button", { type: "button", class: "cst-plus", "aria-label": "Add a workout on " + dayLabel(key), onclick: function () { addSheet(key); } }, "+") : null));
        if (!d) day.appendChild(h("div", { class: "csp-skel-row" }));
        sessions.forEach(function (s) { day.appendChild(phoneCard(s, reports[s.id], canWrite)); });
        acts.forEach(function (a) { day.appendChild(activityCard(a)); });
        if (d && !sessions.length && !acts.length) day.appendChild(h("p", { class: "cst-rest" }, "Nothing planned"));
        list.appendChild(day);
      })(addDays(w, i));

      var head = h("div", { class: "cst-wk" },
        h("div", { class: "cst-wk-bar" },
          h("button", { type: "button", class: "csp-icon", "aria-label": "Previous week", onclick: function () { changeWeek(-1); } }, "‹"),
          h("b", { "aria-live": "polite" }, rangeLabel(w, addDays(w, 6)).replace(/, \d{4}$/, "")),
          h("button", { type: "button", class: "csp-icon", "aria-label": "Next week", onclick: function () { changeWeek(1); } }, "›"),
          h("span", { class: "cst-wk-gap" }),
          mondayOf(today) !== w ? h("button", { type: "button", class: "cst-today", onclick: function () { var n = mondayOf(today); view.day = today; loadPhone(n, n > w ? "next" : "prev"); } }, "Today") : null,
          canWrite ? h("button", { type: "button", class: "csp-icon", "aria-label": "Week options", onclick: weekSheet }, "•••") : null),
        strip);
      var bar = doc.querySelector(".cs-topbar");
      if (bar) head.style.top = Math.round(bar.offsetHeight + (parseFloat(root.getComputedStyle(bar).top) || 0)) + "px";
      clear(el);
      add(el, [head,
        d && !canWrite ? h("p", { class: "csp-sub cst-note" }, "View only: your assignment to " + first + " does not allow programming.") : null,
        drafts.length && canWrite ? h("div", { class: "csp-card cst-drafts" }, h("span", null, h("b", null, drafts.length + (drafts.length > 1 ? " drafts" : " draft")), " " + first + " cannot see " + (drafts.length > 1 ? "them" : "it") + " yet."),
          h("button", { type: "button", class: "cs-btn cs-btn-primary", onclick: function () { publish(w, false); } }, "Publish")) : null,
        error ? h("div", { class: "csp-card" }, h("p", null, error.status === 403 ? "Only " + first + "'s assigned coach can program their training." : "This week could not be loaded. " + (error.message || "")),
          h("button", { type: "button", class: "cs-btn", onclick: function () { loadPhone(w); } }, "Try again")) : list]);
      if (slide) { strip.classList.add("slide-" + slide); list.classList.add("slide-" + slide); }
      swipe(head, strip, list); swipe(list, strip, list);
      // The first time a week opens, start at today (or the workout the coach came to see).
      if (d && !view.shown) { view.shown = true; if (view.day !== w) setTimeout(function () { scrollToDay(view.day); }, 30); }
    }
    function scrollToDay(key, smooth) {
      var row = el.querySelector('.cst-aday[data-day="' + key + '"]'), head = el.querySelector(".cst-wk");
      if (!row || !head) return;
      var calm = root.matchMedia && root.matchMedia("(prefers-reduced-motion: reduce)").matches;
      root.scrollTo({ top: Math.max(0, row.getBoundingClientRect().top + root.scrollY - (parseFloat(head.style.top) || 0) - head.offsetHeight - 6), behavior: smooth && !calm ? "smooth" : "auto" });
    }
    function pickDay(key) {
      view.day = key;
      el.querySelectorAll(".cst-strip button").forEach(function (b) { var on = b.getAttribute("data-day") === key; b.classList.toggle("is-on", on); b.setAttribute("aria-pressed", on ? "true" : "false"); });
      scrollToDay(key, true);
    }
    // Follows the finger sideways; up and down stays an ordinary scroll.
    function swipe(zone, strip, list) {
      var x0 = null, y0 = 0, dx = 0, sideways = null;
      function move(px) { [strip, list].forEach(function (n) { n.style.transform = px ? "translateX(" + px + "px)" : ""; }); }
      zone.addEventListener("touchstart", function (e) {
        var t = e.touches[0];
        // The left edge belongs to the phone's own back gesture.
        x0 = e.touches.length === 1 && t.clientX > 24 ? t.clientX : null; y0 = t.clientY; dx = 0; sideways = null;
      }, { passive: true });
      zone.addEventListener("touchmove", function (e) {
        if (x0 == null) return;
        var t = e.touches[0], ax = t.clientX - x0, ay = t.clientY - y0;
        if (sideways == null && Math.max(Math.abs(ax), Math.abs(ay)) > 10) sideways = Math.abs(ax) > Math.abs(ay) * 1.4;
        if (!sideways) return;
        if (e.cancelable) e.preventDefault();
        dx = ax; move(dx);
      }, { passive: false });
      function end(e) {
        if (x0 == null) return;
        x0 = null;
        move(0);
        if (sideways && Math.abs(dx) > 60 && e.type === "touchend") changeWeek(dx < 0 ? 1 : -1);
      }
      zone.addEventListener("touchend", end); zone.addEventListener("touchcancel", end);
    }

    function phoneCard(s, report, canWrite) {
      var stt = STATUS[s.execution_status] || STATUS.upcoming, safety = report && report.safety;
      return h("div", { class: "csp-card cst-pcard is-" + stt[1] + (s.published ? "" : " is-draft") + (safety ? " is-safety" : "") },
        h("button", { type: "button", class: "cst-pmain", onclick: function () { openEditor(s, report, canWrite); } },
          h("b", null, s.title || s.type || "Workout"), plain(s) ? h("span", { class: "csp-sub" }, plain(s)) : null,
          exercisesLine(s) ? h("span", { class: "csp-sub cst-exs" }, exercisesLine(s)) : null,
          h("span", { class: "cst-badges" },
            !s.published ? h("span", { class: "cst-badge draft" }, "Draft") : null,
            s.strength ? h("span", { class: "cst-badge" }, "Strength") : s.structure ? h("span", { class: "cst-badge" }, "Structured") : null,
            h("span", { class: "cst-badge " + stt[1] }, stt[0]),
            safety ? h("span", { class: "cst-badge bad" }, "Pain reported") : null,
            report && !report.reviewed ? h("span", { class: "cst-badge info" }, "New report") : null)),
        canWrite ? h("button", { type: "button", class: "csp-icon", "aria-label": "Options for " + (s.title || "this workout"), onclick: function () { cardSheet(s, report); } }, "•••") : null);
    }
    function activityCard(a) {
      var pace = a.pace_sec_per_km ? Math.floor(a.pace_sec_per_km / 60) + ":" + ("0" + a.pace_sec_per_km % 60).slice(-2) + " /km" : null;
      return h("div", { class: "csp-card cst-synced" }, h("span", { class: "csp-eyebrow" }, "Synced activity"), h("b", null, a.title || "Activity"),
        h("span", { class: "csp-sub" }, [a.distance_km ? a.distance_km + " km" : null, a.duration_minutes ? Math.round(a.duration_minutes) + " min" : null, pace, a.avg_heart_rate ? a.avg_heart_rate + " bpm" : null].filter(Boolean).join(" · ") || "No details"));
    }

    function addSheet(key) {
      opts.sheet("Add to " + dayLabel(key), [
        { label: "Run", sub: "Easy, workout or long run", onclick: function () { openEditor({ date: key, sport: "run", type: "Run", title: "", published: false }, null, true, "run"); } },
        { label: "Strength", sub: "Paste the session, or add exercises", onclick: function () { openEditor({ date: key, sport: "strength", type: "Strength", title: "Strength", published: false }, null, true, "strength"); } },
        root.AthlevoStrengthTemplates ? { label: "Strength from a template", sub: "A session you saved before", onclick: function () { templates(key); } } : null,
        { label: "Rest day", onclick: function () { quick(key, { title: "Rest day", session_type: "Rest day", sport: "rest" }); } },
        { label: "Note", sub: "A message on this day of the plan", onclick: function () {
          var t = h("textarea", { class: "cs-input", rows: 4, maxlength: 1200, "aria-label": "Note", placeholder: "Note for " + first });
          var sh = opts.sheet("Note for " + dayLabel(key), h("div", { class: "cs-form" }, t, h("button", { type: "button", class: "cs-btn cs-btn-primary", onclick: function () {
            if (!t.value.trim()) return;
            sh.close(); quick(key, { title: "Coach note", session_type: "Note", sport: "other", description: t.value.trim() });
          } }, "Add note")));
          t.focus();
        } }
      ]);
    }
    function cardSheet(s, report) {
      opts.sheet(s.title || "Workout", [
        { label: s.can_edit ? "Edit" : "Open", onclick: function () { openEditor(s, report, true); } },
        !s.published && s.can_edit ? { label: "Publish", sub: first + " sees it straight away", onclick: function () { publishOne(s); } } : null,
        s.can_edit ? { label: "Move to another day", onclick: function () { moveSheet(s); } } : null,
        root.AthlevoCoachPlanTools ? { label: "Duplicate", sub: "Copies are saved as drafts", onclick: function () { duplicate(s); } } : null,
        s.can_remove ? { label: "Delete", danger: true, onclick: function () { removeWorkout(s); } } : null
      ]);
    }
    function weekSheet() {
      var drafts = st.data.training_week.sessions.filter(function (s) { return !s.published; }).length;
      opts.sheet("This week", [
        canDraft() ? { label: "Draft a plan", sub: "1 to 4 weeks from their record, for you to check", onclick: draftPlan } : null,
        canDraft() ? { label: "Review the week", sub: "What was done, and suggested changes", onclick: reviewWeek } : null,
        root.AthlevoStrengthTemplates ? { label: "Strength templates", sub: "Write, reuse and assign saved sessions", onclick: function () { templates(); } } : null,
        root.AthlevoCoachPlanTools ? { label: "Copy week", sub: "Onto a later week, as drafts", onclick: copyWeek } : null,
        drafts ? { label: "Publish " + drafts + (drafts > 1 ? " drafts" : " draft"), onclick: function () { publish(st.week, false); } } : null,
        drafts ? { label: "Discard drafts", danger: true, onclick: function () { publish(st.week, true); } } : null,
        { label: "Refresh", onclick: function () { delete weeks()[weekKey(st.week)]; loadPhone(st.week); } }
      ]);
    }
    function moveSheet(s) {
      var today = localToday(), chosen = null, chips = h("div", { class: "cst-days", role: "group", "aria-label": "Move to" });
      var other = h("input", { class: "cs-input", type: "date", min: today, "aria-label": "Another date", onchange: function () { choose(other.value); } });
      var go = h("button", { type: "button", class: "cs-btn cs-btn-primary", disabled: true }, "Choose a day");
      var err = h("p", { class: "cs-error", role: "alert" });
      function choose(key) {
        chosen = key && key >= today && key !== s.date ? key : null;
        Array.prototype.forEach.call(chips.children, function (b) { b.setAttribute("aria-pressed", b.getAttribute("data-day") === chosen ? "true" : "false"); });
        go.disabled = !chosen; go.textContent = chosen ? "Move to " + dayLabel(chosen) : "Choose a day";
      }
      for (var k = today, end = addDays(mondayOf(today), 13); k <= end; k = addDays(k, 1)) {
        if (k !== s.date) (function (key) { chips.appendChild(h("button", { type: "button", "data-day": key, "aria-pressed": "false", onclick: function () { other.value = ""; choose(key); } }, dayLabel(key))); })(k);
      }
      var sh = opts.sheet("Move " + (s.title || "workout"), h("div", { class: "cs-form" }, chips, fld("Or another date", other),
        s.published ? h("p", { class: "csp-sub" }, first + " will see the change straight away.") : null, err, go));
      go.addEventListener("click", async function () {
        go.disabled = true; err.textContent = "";
        // The server saves a whole workout, so everything it already has goes along with the new date.
        var w = { session_date: chosen, title: s.title, session_type: s.type, sport: s.sport, duration_minutes: s.duration_minutes, distance_km: s.distance_km, intensity: s.intensity,
          target_rpe: s.target_rpe, pace_guidance: s.pace_guidance, heart_rate_guidance: s.heart_rate_guidance, description: s.description, notes: s.notes };
        if (s.strength) w.strength = s.strength; else if (s.structure) w.structure = s.structure;
        var r = await api("workout", { method: "PATCH", body: { athlete_id: st.athleteId, session_id: s.id, workout: w, publish: false } });
        if (!r.ok) { err.textContent = (r.body && r.body.error) || "The workout could not be moved."; go.disabled = false; return; }
        sh.close(); toast("Moved to " + dayLabel(chosen) + "."); view.day = chosen;
        load(mondayOf(chosen));
      });
    }
    async function duplicate(s) {
      var others = await otherAthletes();
      root.AthlevoCoachPlanTools.openDuplicate({ api: api, athleteId: st.athleteId, session: s, today: st.data.today_key, athletes: others, onDone: copied });
    }
    function copied() { load(st.week); if (opts.onChanged) opts.onChanged(); }
    // The coach's other athletes, for copying a workout or a week to them as well.
    async function otherAthletes() {
      var all = await Promise.resolve(typeof opts.athletes === "function" ? opts.athletes() : []).catch(function () { return []; });
      return (all || []).filter(function (a) { return a.can_write && a.id !== st.athleteId; }).sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
    }
    function canDraft() { return Boolean(st.data && st.data.plan_draft_enabled && root.AthlevoPlanDraft); }
    function draftPlan() {
      root.AthlevoPlanDraft.open({ api: api, toast: toast, athleteId: st.athleteId, athleteName: st.name, today: localToday(),
        onSeason: opts.season ? function (offer, done) { opts.season(st.athleteId, offer, done); } : null,
        onSaved: function (start) { forgetWeeks(); load(start); if (opts.onChanged) opts.onChanged(); } });
    }
    function forgetWeeks() { Object.keys(weeks()).forEach(function (k) { if (k.indexOf("week " + st.athleteId + " ") === 0) delete weeks()[k]; }); }
    function reviewWeek() {
      root.AthlevoPlanDraft.review({ api: api, toast: toast, athleteId: st.athleteId, athleteName: st.name,
        onChanged: function (date) { forgetWeeks(); load(date); if (opts.onChanged) opts.onChanged(); },
        onDraft: draftPlan, onOpen: function (date, id) { want = { id: String(id), date: date }; load(date); } });
    }
    async function copyWeek() {
      var today = st.data.today_key || localToday(), others = await otherAthletes();
      root.AthlevoCoachPlanTools.openCopyWeek({ api: api, athleteId: st.athleteId, weekStart: st.week, weekLabel: rangeLabel(st.week, addDays(st.week, 6)), today: today, athletes: others, onDone: copied });
    }
    // With a day: pick a template and it opens in the editor on that day. Without: manage and assign them.
    function templates(key) {
      root.AthlevoStrengthTemplates.open({ gateway: gw, toast: toast, today: localToday(), athleteId: st.athleteId, athleteName: st.name, athletes: opts.athletes, day: key || null, dayLabel: key ? dayLabel(key) : null,
        onUse: key ? function (item) { openEditor({ date: key, sport: "strength", type: "Strength", title: item.name, strength: item.strength, notes: item.notes || "", published: false }, null, true, "strength"); } : null,
        onAssigned: function () { load(st.week); if (opts.onChanged) opts.onChanged(); } });
    }
    function ask(question, yes, run) {
      if (!phone) { if (root.confirm(question)) run(); return; }
      opts.sheet(question, [{ label: yes, danger: true, onclick: run }, { label: "Cancel", onclick: function () {} }]);
    }
    function removeWorkout(s, done, failed) {
      ask("Remove this workout from " + first + "'s plan?", "Remove workout", async function () {
        var r = await api("workout", { method: "DELETE", body: { athlete_id: st.athleteId, session_id: s.id } });
        if (!r.ok) { (failed || toast)((r.body && r.body.error) || "The workout could not be removed."); return; }
        if (done) done();
        toast("Workout removed."); load(st.week);
      });
    }

    async function quick(key, w) {
      var r = await api("workout", { method: "POST", body: { athlete_id: st.athleteId, workout: Object.assign({ session_date: key }, w) } });
      if (!r.ok) { toast(r.body.error || "It could not be added."); return; }
      toast("Added as a draft."); load(st.week);
    }

    function publish(weekStart, discard) {
      if (!discard) return publishNow(weekStart, false);
      ask("Discard every draft in this week? Published workouts are not affected.", "Discard drafts", function () { publishNow(weekStart, true); });
    }
    async function publishOne(s) {
      var r = await api("publish", { method: "POST", body: { athlete_id: st.athleteId, session_id: s.id } });
      if (!r.ok) { toast((r.body && r.body.error) || "That did not work."); return; }
      toast("Published to " + first + "."); load(st.week);
      if (opts.onChanged) opts.onChanged();
    }
    async function publishNow(weekStart, discard) {
      var r = await api("publish", { method: "POST", body: { athlete_id: st.athleteId, week_start: weekStart, discard: discard } });
      if (!r.ok) { toast(r.body.error || "That did not work."); return; }
      toast(discard ? "Drafts discarded." : "Published to " + first + ".");
      load(weekStart);
      if (opts.onChanged) opts.onChanged();
    }

    /* ── Workout editor + report ─────────────────────────────────────────── */
    function openEditor(s, report, canWrite, kind) {
      var isNew = !s.id;
      var editable = canWrite && (isNew || s.can_edit);
      var strength = kind === "strength" || Boolean(s.strength) || s.sport === "strength";
      var overlay = h("div", { class: "cst-overlay", role: "dialog", "aria-modal": "true", "aria-label": isNew ? "New workout" : (s.title || "Workout") });
      var dialog = h("div", { class: "cst-dialog" });
      overlay.appendChild(dialog);
      function close() { overlay.remove(); doc.removeEventListener("keydown", onKey); }
      // A workout being written is never lost to Escape, a stray tap outside or the ✕ without asking.
      var dirty = false;
      function tryClose() {
        if (!dirty) return close();
        if (!root.confirm(isNew ? "Close without saving this workout?" : editable ? "Close without saving your changes?" : "Close without sending your reply?")) return;
        close();
      }
      function onKey(e) { if (e.key === "Escape") tryClose(); }
      doc.addEventListener("keydown", onKey);
      overlay.addEventListener("click", function (e) { if (e.target === overlay) tryClose(); });
      dialog.addEventListener("input", function () { dirty = true; });
      if (editable) {
        dialog.addEventListener("click", function (e) { if (e.target.closest && e.target.closest('[data-lib], [data-recent], [data-act="remove"], [data-act="up"], [data-act="down"]')) dirty = true; });
      }

      // On a phone a finished workout reads as text, not as a form of greyed-out boxes.
      var reading = phone && !editable;
      var f = {};
      var err = h("p", { class: "cs-error", role: "alert" });
      f.date = h("input", { class: "cs-input", type: "date", value: s.date || "", disabled: !editable || null, min: st.data.today_key || null });
      f.title = h("input", { class: "cs-input", maxlength: 160, value: s.title || "", disabled: !editable || null, placeholder: strength ? "Strength" : "e.g. Easy run" });
      f.type = h("input", { class: "cs-input", maxlength: 80, value: s.type || (strength ? "Strength" : ""), disabled: (!editable || strength) || null, placeholder: "e.g. Easy, Tempo, Long run" });
      f.description = h("textarea", { maxlength: 1200, disabled: !editable || null, placeholder: "What this session is for" }, s.description || "");
      f.notes = h("textarea", { maxlength: 1200, disabled: !editable || null, placeholder: "Notes for " + first }, s.notes || "");
      f.duration = h("input", { class: "cs-input", type: "number", min: 0, max: 1440, value: s.duration_minutes != null ? s.duration_minutes : "", disabled: !editable || null });
      f.distance = h("input", { class: "cs-input", type: "number", min: 0, max: 1000, step: 0.1, value: s.distance_km != null ? s.distance_km : "", disabled: !editable || null });
      f.rpe = h("input", { class: "cs-input", maxlength: 80, value: s.target_rpe || "", disabled: !editable || null, placeholder: "e.g. 3-4" });
      f.intensity = h("input", { class: "cs-input", maxlength: 120, value: s.intensity || "", disabled: !editable || null, placeholder: "e.g. Zone 2" });

      var plainFields = h("div", { class: "cst-fields" },
        fld("Duration (min)", f.duration), fld("Distance (km)", f.distance), fld("Intensity", f.intensity), fld("Target effort (RPE)", f.rpe));
      var builderHost = h("div", { class: "cst-builder" });

      add(dialog, [
        h("div", { class: "cst-dialog-head" },
          h("h2", null, isNew ? (strength ? "New strength workout" : "New workout") : (s.title || "Workout")),
          h("button", { class: "cs-btn cs-btn-ghost cs-btn-sm", type: "button", "aria-label": "Close", onclick: tryClose }, "✕")),
        !editable && !isNew ? h("p", { class: "cs-sub" }, canWrite || (phone && s.can_edit === false && st.data.assignment_permission === "read_write") ? "This workout is in the past or already reported, so it can no longer be changed." : "View only.") : null,
        report ? reportPanel(s, report, canWrite, close) : null,
        reading ? readOnlyFacts(s) : h("div", { class: "cst-fields" }, fld("Date", f.date), fld("Title", f.title), strength ? null : fld("Type", f.type)),
        strength || reading ? null : plainFields,
        builderHost,
        reading ? null : fld("Purpose", f.description), reading ? null : fld("Notes for " + first, f.notes),
        err
      ]);

      var builder = null, strengthB = null;
      // Older strength workouts were typed as plain notes: offer that text in the paste box when it reads as exercises.
      var oldText = "", TX = root.AthlevoStrengthText;
      if (strength && !s.strength && !isNew && TX) [s.notes, s.description].forEach(function (t) { if (!oldText && t && TX.parse(t).strength.exercises.length) oldText = t; });
      if (reading && !s.strength && !s.structure) {
        // Nothing structured to show.
      } else if (strength && root.AthlevoCoachStrengthBuilder) {
        strengthB = root.AthlevoCoachStrengthBuilder.mount(builderHost, { strength: s.strength || null, readOnly: !editable, library: editable ? library(true) : null, athleteName: first, text: oldText,
          onLoadLibraryItem: function (item) {
            if (!f.title.value || f.title.value === "Strength") f.title.value = item.name;
            if (!f.notes.value.trim() && item.notes) f.notes.value = item.notes;
          },
          onTitle: function (title) { if (!f.title.value || f.title.value === "Strength" || f.title.value === f.pasted) f.title.value = f.pasted = title.slice(0, 160); },
          onSessions: isNew ? function (list) { openSessions(list, f.date.value || s.date, close); } : null,
          suggestName: function () { return f.title.value === "Strength" ? "" : f.title.value; } });
      } else if (!strength && root.AthlevoCoachWorkoutBuilder) {
        builder = root.AthlevoCoachWorkoutBuilder.mount(builderHost, { structure: s.structure || null, paces: st.data.training_paces || null, athleteName: first, readOnly: !editable,
          library: editable ? library(false) : null,
          onChange: function (state) { plainFields.hidden = Boolean(state && state.hasSteps); },
          onLoadLibraryItem: function (item) { if (!f.title.value) f.title.value = item.name; } });
        if (s.structure) plainFields.hidden = true;
      }

      if (editable) {
        var actions = h("div", { class: "cs-row cst-actions" });
        var save = h("button", { class: "cs-btn", type: "button" }, s.published && !isNew ? "Save changes" : "Save draft");
        var pub = h("button", { class: "cs-btn cs-btn-primary", type: "button" }, s.published && !isNew ? "Save and keep published" : "Save and publish");
        save.addEventListener("click", function () { submit(false, [save, pub]); });
        pub.addEventListener("click", function () { submit(true, [save, pub]); });
        if (!isNew && root.AthlevoCoachPlanTools) actions.appendChild(h("button", { class: "cs-btn cs-btn-ghost", type: "button", onclick: function () {
          if (dirty && !root.confirm("Duplicate the saved version? Your unsaved changes will be lost.")) return;
          close(); duplicate(s);
        } }, "Duplicate"));
        if (!isNew && s.can_remove) actions.appendChild(h("button", { class: "cs-btn cs-btn-ghost cst-danger", type: "button", onclick: remove }, "Remove"));
        actions.appendChild(save); actions.appendChild(pub);
        dialog.appendChild(actions);
      }
      doc.body.appendChild(overlay);
      // On a phone, focusing a field would throw the keyboard over the dialog: focus the dialog's first button instead.
      var coarse = root.matchMedia && root.matchMedia("(pointer: coarse)").matches;
      ((coarse ? null : dialog.querySelector(isNew && strengthB && !s.strength ? "[data-paste], .csb-in" : "input:not([disabled]), textarea:not([disabled])")) || dialog.querySelector("button")).focus();

      async function submit(publishNow, buttons) {
        err.textContent = "";
        var w = { session_date: f.date.value, title: f.title.value, session_type: strength ? "Strength" : f.type.value, sport: strength ? "strength" : (s.sport || "run"),
          description: f.description.value, notes: f.notes.value,
          // Not shown in this form: without them, saving would erase guidance already on the workout.
          heart_rate_guidance: s.heart_rate_guidance || null };
        if (strength) {
          var chk = strengthB ? strengthB.validate() : { ok: false, error: "The strength editor did not load." };
          // A plain-text workout with no exercises can still be renamed, moved or published as it is.
          var asText = !isNew && !s.strength && strengthB && !strengthB.hasExercises();
          if (!chk.ok && !asText) { err.textContent = chk.error; return; }
          if (chk.ok) {
            w.strength = chk.value;
            // The athlete reads the session's notes with the exercises, so the Notes box and "Notes:" in
            // the pasted text are one thing. Whichever the coach changed wins.
            var box = f.notes.value.trim(), was = String(s.notes || "").trim(), typed = chk.value.notes || "", had = (s.strength && s.strength.notes) || "";
            var say = box !== was ? box : typed !== had ? typed : box || typed;
            if (oldText && say === oldText.trim()) say = typed;
            w.notes = say;
            if (say) w.strength.notes = say.slice(0, 600); else delete w.strength.notes;
          } else w.duration_minutes = s.duration_minutes;
        } else if (builder && builder.hasSteps()) {
          var c2 = builder.validate();
          if (!c2.ok) { err.textContent = c2.error; return; }
          w.structure = c2.value;
        } else {
          if (s.structure) { w.structure = null; w.clear_structure = true; }
          else w.pace_guidance = s.pace_guidance || null;
          w.duration_minutes = f.duration.value; w.distance_km = f.distance.value; w.intensity = f.intensity.value; w.target_rpe = f.rpe.value;
        }
        buttons.forEach(function (b) { b.disabled = true; });
        var r = await api("workout", { method: isNew ? "POST" : "PATCH", body: { athlete_id: st.athleteId, session_id: isNew ? undefined : s.id, workout: w, publish: publishNow } });
        buttons.forEach(function (b) { b.disabled = false; });
        if (!r.ok) { err.textContent = (r.body && r.body.error) || "The workout could not be saved." + (r.body && r.body.detail ? " (" + r.body.detail + ")" : ""); return; }
        close();
        toast(publishNow ? "Saved and published to " + first + "." : r.body && r.body.published ? "Changes saved." : "Saved as a draft.");
        view.day = w.session_date || s.date;
        load(mondayOf(w.session_date || s.date));
        if (opts.onChanged) opts.onChanged();
      }
      function remove() { removeWorkout(s, close, function (m) { err.textContent = m; }); }
    }
    /* ── Several sessions pasted at once: a day for each, saved together as drafts ── */
    function sessionDates(list, from) {
      var today = st.data.today_key || localToday(), monday = mondayOf(from), byWeek = {};
      list.forEach(function (p) { (byWeek[p.week] = byWeek[p.week] || []).push(p); });
      var dates = list.map(function (p) {
        if (p.weekday != null) return addDays(monday, p.week * 7 + p.weekday);
        var same = byWeek[p.week], n = same.length, i = same.indexOf(p);
        return addDays(from, p.week * 7 + (n > 7 ? i : Math.floor(i * 7 / n)));
      });
      // Named weekdays that already passed move the whole block to the next week, so its order stays.
      return dates.some(function (d) { return d < today; }) ? dates.map(function (d) { return addDays(d, 7); }) : dates;
    }
    function openSessions(list, from, closeEditor) {
      var ST = root.AthlevoStrengthWorkout, rows = [], skipped = [];
      list = list.map(function (p) { return Object.assign({ checked: ST.validate(p.strength) }, p); });
      var good = list.filter(function (p) { if (p.strength.exercises.length) return true; skipped.push([p.label, p.title].filter(function (t, i, a) { return t && a.indexOf(t) === i && t !== "Strength"; }).join(": ") || "One part"); return false; });
      var dates = sessionDates(good, from), min = st.data.today_key || localToday(), busyNow = false, added = 0;
      var err = h("p", { class: "cs-error", role: "alert" }), box = h("div", { class: "cst-split" });
      var overlay = h("div", { class: "cst-overlay", role: "dialog", "aria-modal": "true", "aria-label": "Put each session on its own day" });
      function close() { overlay.remove(); doc.removeEventListener("keydown", onKey, true); if (added) { closeEditor(); finish(); } }
      function onKey(e) { if (e.key !== "Escape") return; e.stopImmediatePropagation(); if (!busyNow) close(); }
      function finish() {
        toast(added + (added === 1 ? " session" : " sessions") + " added as drafts. Publish when you are ready.");
        var firstDay = rows.filter(function (r) { return r.done; }).map(function (r) { return r.date.value; }).sort()[0];
        view.day = firstDay; load(mondayOf(firstDay));
        if (opts.onChanged) opts.onChanged();
      }
      good.forEach(function (p, i) {
        var ex = p.strength.exercises, r = { part: p,
          date: h("input", { class: "cs-input", type: "date", min: min, value: dates[i], "aria-label": "Day for session " + (i + 1) }),
          title: h("input", { class: "cs-input", maxlength: 160, value: p.title, "aria-label": "Title of session " + (i + 1) }), say: h("p", { class: "cs-sub" }) };
        var what = p.checked.ok ? ex.slice(0, 4).map(function (e) { return e.name; }).join(", ") + (ex.length > 4 ? " + " + (ex.length - 4) + " more" : "") : p.checked.error + " Fix it in the text first.";
        function sayDay() { r.say.textContent = (r.date.value ? dayLabel(r.date.value) + " · " : "") + what; }
        sayDay(); r.date.addEventListener("change", sayDay);
        if (!p.checked.ok) r.say.className = "cs-error";
        r.el = h("div", { class: "cst-split-row" }, r.date, r.title, r.say);
        rows.push(r); box.appendChild(r.el);
      });
      var ready = good.every(function (p) { return p.checked.ok; }) && good.length > 0;
      var go = h("button", { class: "cs-btn cs-btn-primary", type: "button", disabled: !ready }, "Add " + good.length + (good.length === 1 ? " draft" : " drafts"));
      go.addEventListener("click", async function () {
        if (rows.some(function (r) { return !r.done && (!r.date.value || r.date.value < min); })) { err.textContent = "Give every session a day from today on."; return; }
        err.textContent = ""; go.disabled = busyNow = true;
        // One at a time: two sessions may share a day, and each needs its own place in it.
        for (var i = 0; i < rows.length; i++) {
          var r = rows[i];
          if (r.done) continue;
          go.textContent = "Adding " + (i + 1) + " of " + rows.length + "…";
          var v = r.part.checked.value;
          var x = await api("workout", { method: "POST", body: { athlete_id: st.athleteId, publish: false, workout: { session_date: r.date.value, title: r.title.value.trim() || "Strength", session_type: "Strength", sport: "strength", strength: v, notes: v.notes || "" } } });
          if (!x.ok) {
            err.textContent = (r.title.value || "A session") + ": " + ((x.body && x.body.error) || "it could not be saved.") + (added ? " The ones marked as added are saved." : "");
            busyNow = go.disabled = false; go.textContent = "Try the rest again";
            return;
          }
          added++; r.done = true; r.date.disabled = r.title.disabled = true; r.say.textContent = "Added as a draft";
        }
        busyNow = false; close();
      });
      overlay.appendChild(h("div", { class: "cst-dialog" },
        h("div", { class: "cst-dialog-head" }, h("h2", null, "Put each session on its own day"), h("button", { class: "cs-btn cs-btn-ghost cs-btn-sm", type: "button", "aria-label": "Close", onclick: function () { if (!busyNow) close(); } }, "✕")),
        h("p", { class: "cs-sub" }, "Check the days, then add them all. " + first + " sees nothing until you publish."), box,
        skipped.length ? h("p", { class: "cs-sub" }, "Left out, because no sets and reps were found: " + skipped.join(", ") + ".") : null,
        err, h("div", { class: "cs-row cst-actions" }, go)));
      doc.addEventListener("keydown", onKey, true);
      doc.body.appendChild(overlay);
      go.focus();
    }

    function readOnlyFacts(s) {
      var dl = h("dl", { class: "cs-dl" });
      [["Date", s.date ? dayLabel(s.date) : null], ["Type", s.type], ["Planned", plain(s)], ["Target effort", s.target_rpe], ["Pace", s.pace_guidance], ["Heart rate", s.heart_rate_guidance], ["Purpose", s.description], ["Notes for " + first, s.notes]].forEach(function (p) {
        if (p[1]) { dl.appendChild(h("dt", null, p[0])); dl.appendChild(h("dd", null, p[1])); }
      });
      return dl;
    }

    function fld(label, control) { return h("label", { class: "cs-field" }, h("span", null, label), control); }

    function reportPanel(s, r, canWrite, closeEditor) {
      var box = h("section", { class: "cst-report" + (r.safety ? " is-safety" : "") },
        h("h3", null, "Athlete's report · " + (STATUS[r.status] || [r.status])[0]));
      if (r.safety) box.appendChild(h("p", { class: "cst-safety" },
        "Pain reported" + (r.pain && r.pain.location ? " · " + r.pain.location : "") + (r.pain && r.pain.severity ? " · " + r.pain.severity + "/10" : "") +
        ". Assess this yourself and contact the athlete; Athlevo does not diagnose or advise treatment."));
      var facts = [];
      if (r.actual.duration_minutes != null) facts.push(["Actual time", Math.round(r.actual.duration_minutes) + " min" + (r.planned.duration_minutes ? " (planned " + Math.round(r.planned.duration_minutes) + ")" : "")]);
      if (r.actual.distance_km != null) facts.push(["Actual distance", r.actual.distance_km + " km" + (r.planned.distance_km ? " (planned " + r.planned.distance_km + ")" : "")]);
      if (r.actual.pace) facts.push(["Average pace", r.actual.pace]);
      if (r.actual.average_hr) facts.push(["Average heart rate", r.actual.average_hr + " bpm"]);
      if (r.rpe != null) facts.push(["Effort (RPE)", r.rpe + "/10" + (r.planned.target_rpe ? " (target " + r.planned.target_rpe + ")" : "")]);
      if (r.feeling_label) facts.push(["Felt", r.feeling_label]);
      if (r.modification_reason) facts.push(["What changed", r.modification_reason]);
      if (r.skip_label) facts.push(["Why skipped", r.skip_label + (r.adjust_requested ? " · asked to adjust the rest of the week" : "")]);
      if (r.notes) facts.push(["Notes", r.notes]);
      var dl = h("dl", { class: "cs-dl" });
      facts.forEach(function (p) { dl.appendChild(h("dt", null, p[0])); dl.appendChild(h("dd", null, p[1])); });
      box.appendChild(dl);
      if (st.data.screenshots_enabled) {
        var shots = h("div", { class: "cst-shots" });
        box.appendChild(h("button", { class: "cs-btn cs-btn-sm", type: "button", onclick: async function (e) {
          e.target.disabled = true;
          var ask = function () { return api("report_screenshots", { query: { athlete_id: athleteId, session_id: s.id } }); }, athleteId = st.athleteId;
          var x = await ask();
          clear(shots);
          var list = x.ok ? (x.body.screenshots || []) : [];
          if (!list.length) shots.appendChild(h("span", { class: "cs-sub" }, x.ok ? "No screenshots on this report." : "Screenshots could not be loaded."));
          list.forEach(function (sh) {
            var alt = "Screenshot from the athlete's report";
            // The link stops working after a few minutes: a new one to the same file on every tap.
            var fresh = async function () { var y = await ask(); return y.ok ? window.AthlevoPhotoViewer.sameFile((y.body.screenshots || []).map(function (n) { return n.url; }), sh.url) : null; };
            shots.appendChild(h("button", { type: "button", class: "apv-open", "aria-label": "Open screenshot", onclick: function (ev) { window.AthlevoPhotoViewer.open(fresh, { alt: alt, opener: ev.currentTarget }); } },
              h("img", { src: sh.url, alt: alt, loading: "lazy", onerror: function (ev) { window.AthlevoPhotoViewer.heal(ev.currentTarget, fresh); } })));
          });
        } }, "Show screenshots"));
        box.appendChild(shots);
      }
      if (canWrite) {
        var reply = h("textarea", { maxlength: 3800, placeholder: "Reply to " + first + " about this workout" });
        var quickRow = h("div", { class: "cst-quick" });
        [["great_work", "Great work"], ["well_paced", "Well paced"], ["thanks_report", "Thanks, noted"], ["smart_call", "Smart call"]].forEach(function (q) {
          quickRow.appendChild(h("button", { class: "cs-btn cs-btn-sm cs-btn-ghost", type: "button", onclick: function () { respond({ ack: q[0] }); } }, q[1]));
        });
        var rerr = h("p", { class: "cs-error", role: "alert" });
        box.appendChild(h("div", { class: "cst-reply" }, reply, quickRow,
          h("div", { class: "cs-row" },
            h("button", { class: "cs-btn cs-btn-primary cs-btn-sm", type: "button", onclick: function () { if (reply.value.trim()) respond({ reply: reply.value }); } }, "Send reply"),
            !r.reviewed ? h("button", { class: "cs-btn cs-btn-sm", type: "button", onclick: function () { respond({}); } }, "Mark reviewed") : h("span", { class: "cs-sub" }, "Reviewed")),
          rerr));
        async function respond(extra) {
          var x = await api("report_respond", { method: "POST", body: Object.assign({ athlete_id: st.athleteId, session_id: s.id, mark_reviewed: true }, extra) });
          if (!x.ok) { rerr.textContent = (x.body && x.body.error) || "That did not send."; return; }
          toast(extra.reply || extra.ack ? "Sent to " + first + "." : "Marked reviewed.");
          closeEditor(); load(st.week);
          if (opts.onChanged) opts.onChanged();
        }
      }
      return box;
    }

    load(phone ? null : opts.from || null);
    return { reload: function () { load(st.week); } };
  }

  root.AthlevoStudioTraining = { mount: mount, preload: preload, wantedWorkout: wantedWorkout };
})(typeof window !== "undefined" ? window : globalThis);
