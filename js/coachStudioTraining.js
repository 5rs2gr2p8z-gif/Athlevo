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
 * Drafts are invisible to the athlete until published. Workouts in the past or already reported
 * cannot be changed (the server refuses too).
 *
 *   AthlevoStudioTraining.mount(el, { athleteId, athleteName, gateway, toast, onChanged })
 *     gateway(action, method, payload, query) → Promise<body>, throws Error(message) with .status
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
  var STATUS = {
    completed: ["Done", "ok"], modified: ["Modified", "warn"], skipped: ["Skipped", "bad"],
    pending: ["Today", "info"], upcoming: ["Planned", "muted"], planned: ["Not reported", "muted"]
  };

  function mount(el, opts) {
    var st = { week: null, data: null, athleteId: opts.athleteId, name: opts.athleteName || "Athlete" };
    var gw = opts.gateway;
    var toast = opts.toast || function () {};
    var first = String(st.name).split(" ")[0];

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
          return gw("coaching_library_list", "GET").then(function (b) {
            return Object.assign({}, b, { items: (b.items || []).filter(function (i) { return Boolean(i && i.strength) === wantStrength; }) });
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
      clear(el).appendChild(h("div", { class: "cs-loading" }, "Loading the training week…"));
      try {
        var q = { athlete_id: st.athleteId };
        if (weekStart) q.week_start = weekStart;
        var body = await gw("coaching_dashboard_athlete", "GET", null, q);
        st.data = body.athlete || body;
        st.week = (st.data.training_week && st.data.training_week.week_start) || weekStart;
        draw();
      } catch (e) {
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
          root.AthlevoCoachPlanTools ? h("button", { class: "cs-btn cs-btn-sm", type: "button", onclick: function () {
            root.AthlevoCoachPlanTools.openCopyWeek({ api: api, athleteId: st.athleteId, weekStart: wk.week_start, weekLabel: rangeLabel(wk.week_start, wk.week_end), today: today, athletes: [], onDone: function () { load(wk.week_start); } });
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
          col.appendChild(h("div", { class: "cst-activity", title: "Imported from the athlete's watch or app" },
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
        h("button", { type: "button", onclick: function () { wrap.open = false; quick(key, { title: "Rest day", session_type: "Rest day", sport: "rest" }); } }, "Rest day"),
        h("button", { type: "button", onclick: function () { wrap.open = false; var t = root.prompt("Note for " + first + " on " + dayLabel(key)); if (t && t.trim()) quick(key, { title: "Coach note", session_type: "Note", sport: "other", description: t.trim() }); } }, "Note"));
      wrap.appendChild(list);
      return wrap;
    }

    async function quick(key, w) {
      var r = await api("workout", { method: "POST", body: { athlete_id: st.athleteId, workout: Object.assign({ session_date: key }, w) } });
      if (!r.ok) { toast(r.body.error || "It could not be added."); return; }
      toast("Added as a draft."); load(st.week);
    }

    async function publish(weekStart, discard) {
      if (discard && !root.confirm("Discard every draft in this week? Published workouts are not affected.")) return;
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
      function onKey(e) { if (e.key === "Escape") close(); }
      doc.addEventListener("keydown", onKey);
      overlay.addEventListener("click", function (e) { if (e.target === overlay) close(); });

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
          h("button", { class: "cs-btn cs-btn-ghost cs-btn-sm", type: "button", "aria-label": "Close", onclick: close }, "✕")),
        !editable && !isNew ? h("p", { class: "cs-sub" }, canWrite ? "This workout is in the past or already reported, so it can no longer be changed." : "View only.") : null,
        report ? reportPanel(s, report, canWrite, close) : null,
        h("div", { class: "cst-fields" }, fld("Date", f.date), fld("Title", f.title), strength ? null : fld("Type", f.type)),
        strength ? null : plainFields,
        builderHost,
        fld("Purpose", f.description), fld("Notes for " + first, f.notes),
        err
      ]);

      var builder = null, strengthB = null;
      if (strength && root.AthlevoCoachStrengthBuilder) {
        strengthB = root.AthlevoCoachStrengthBuilder.mount(builderHost, { strength: s.strength || null, readOnly: !editable, library: editable ? library(true) : null,
          onLoadLibraryItem: function (item) { if (!f.title.value || f.title.value === "Strength") f.title.value = item.name; } });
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
          close();
          root.AthlevoCoachPlanTools.openDuplicate({ api: api, athleteId: st.athleteId, session: s, today: st.data.today_key, athletes: [], onDone: function () { load(st.week); } });
        } }, "Duplicate"));
        if (!isNew && s.can_remove) actions.appendChild(h("button", { class: "cs-btn cs-btn-ghost cst-danger", type: "button", onclick: remove }, "Remove"));
        actions.appendChild(save); actions.appendChild(pub);
        dialog.appendChild(actions);
      }
      doc.body.appendChild(overlay);
      // On a phone, focusing a field would throw the keyboard over the dialog: focus the dialog's first button instead.
      var coarse = root.matchMedia && root.matchMedia("(pointer: coarse)").matches;
      ((coarse ? null : dialog.querySelector("input:not([disabled]), textarea:not([disabled])")) || dialog.querySelector("button")).focus();

      async function submit(publishNow, buttons) {
        err.textContent = "";
        var w = { session_date: f.date.value, title: f.title.value, session_type: strength ? "Strength" : f.type.value, sport: strength ? "strength" : (s.sport || "run"),
          description: f.description.value, notes: f.notes.value };
        if (strength) {
          var chk = strengthB ? strengthB.validate() : { ok: false, error: "The strength editor did not load." };
          if (!chk.ok) { err.textContent = chk.error; return; }
          w.strength = chk.value;
        } else if (builder && builder.hasSteps()) {
          var c2 = builder.validate();
          if (!c2.ok) { err.textContent = c2.error; return; }
          w.structure = c2.value;
        } else {
          if (s.structure) { w.structure = null; w.clear_structure = true; }
          w.duration_minutes = f.duration.value; w.distance_km = f.distance.value; w.intensity = f.intensity.value; w.target_rpe = f.rpe.value;
        }
        buttons.forEach(function (b) { b.disabled = true; });
        var r = await api("workout", { method: isNew ? "POST" : "PATCH", body: { athlete_id: st.athleteId, session_id: isNew ? undefined : s.id, workout: w, publish: publishNow } });
        buttons.forEach(function (b) { b.disabled = false; });
        if (!r.ok) { err.textContent = (r.body && r.body.error) || "The workout could not be saved." + (r.body && r.body.detail ? " (" + r.body.detail + ")" : ""); return; }
        close();
        toast(publishNow ? "Saved and published to " + first + "." : "Saved as a draft.");
        load(mondayOf(w.session_date || s.date));
        if (opts.onChanged) opts.onChanged();
      }
      async function remove() {
        if (!root.confirm("Remove this workout from " + first + "'s plan?")) return;
        var r = await api("workout", { method: "DELETE", body: { athlete_id: st.athleteId, session_id: s.id } });
        if (!r.ok) { err.textContent = (r.body && r.body.error) || "The workout could not be removed."; return; }
        close(); toast("Workout removed."); load(st.week);
      }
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
          var x = await api("report_screenshots", { query: { athlete_id: st.athleteId, session_id: s.id } });
          clear(shots);
          var list = x.ok ? (x.body.screenshots || []) : [];
          if (!list.length) shots.appendChild(h("span", { class: "cs-sub" }, x.ok ? "No screenshots on this report." : "Screenshots could not be loaded."));
          list.forEach(function (sh) { shots.appendChild(h("a", { href: sh.url, target: "_blank", rel: "noopener" }, h("img", { src: sh.url, alt: "Screenshot from the athlete's report", loading: "lazy" }))); });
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

    load(null);
    return { reload: function () { load(st.week); } };
  }

  root.AthlevoStudioTraining = { mount: mount };
})(typeof window !== "undefined" ? window : globalThis);
