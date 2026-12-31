/*
 * ═════════════════════════════════════════════════
 *  Athlevo — Strength Workout (core, pure)
 * ═════════════════════════════════════════════════
 *
 *  ONE source of truth for exercise-level strength programming. No DOM, no network.
 *  Loaded as a classic script in the browser (window.AthlevoStrengthWorkout) and imported by
 *  the server through lib/server/strengthWorkout.js, so the two can never drift.
 *
 *  A strength programme is JSON (stored in training_sessions.strength and
 *  coach_workout_library.strength):
 *    { v: 1, focus?: "Lower body", notes?: "Session instructions",
 *      exercises: [
 *        { id, name, key,                 // key = stable slug, for a future training engine
 *          group?: "A1",                  // same letter = superset / circuit
 *          section?: "Warm-up",           // heading the exercise sits under
 *          sets: 1-20, reps: "8" | "8-10" | "30s" | "AMRAP",
 *          load: { type: "none"|"bodyweight"|"kg"|"percent_1rm"|"rpe", value?: number },
 *          rest_seconds?: 0-1800, tempo?: "3-1-1", notes?: "Coach instructions" } ] }
 *
 *  An exercise can have a weight AND a target effort. The load holds one of them; the effort then
 *  opens the exercise's notes ("RPE 7. Slow down"), so every app version ever shipped shows it.
 *  splitRpe / withRpe read and write it; nothing else should parse it.
 *
 *  Prescription only. What the athlete actually did is logged later against
 *  workout_execution_records.actual_performance, shaped as
 *    { v: 1, exercises: [ { id, sets: [ { reps, load_kg, rpe } ] } ] }
 *  so planned and actual line up by exercise id.
 */
(function (root) {
  "use strict";

  var VERSION = 1;
  var LOAD_TYPES = ["none", "bodyweight", "kg", "percent_1rm", "rpe"];
  var MAX_EXERCISES = 30;
  var COMMON_EXERCISES = [
    "Back squat", "Front squat", "Goblet squat", "Split squat", "Bulgarian split squat", "Lunge", "Walking lunge",
    "Step-up", "Deadlift", "Romanian deadlift", "Single-leg Romanian deadlift", "Trap bar deadlift", "Hip thrust",
    "Glute bridge", "Leg press", "Leg curl", "Leg extension", "Calf raise", "Single-leg calf raise",
    "Bench press", "Overhead press", "Push-up", "Dumbbell row", "Barbell row", "Pull-up", "Lat pulldown",
    "Plank", "Side plank", "Dead bug", "Bird dog", "Pallof press", "Copenhagen plank", "Box jump", "Kettlebell swing"
  ];

  function num(v) { if (v === "" || v == null) return null; var n = Number(v); return isFinite(n) ? n : null; }
  function clean(v, max) { var s = v == null ? "" : String(v).replace(/[\u0000-\u001f]/g, " ").trim(); return s ? s.slice(0, max) : ""; }
  function int(v, min, max) { var n = num(v); if (n == null) return null; n = Math.round(n); return n < min || n > max ? null : n; }
  function slug(s) { return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40); }
  function esc(v) { return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }

  function fmtRest(sec) {
    if (sec == null) return "";
    if (sec < 60) return sec + "s";
    var m = Math.floor(sec / 60), s = sec % 60;
    return s ? m + ":" + (s < 10 ? "0" : "") + s : m + " min";
  }

  function loadText(load) {
    if (!load || !load.type || load.type === "none") return "";
    if (load.type === "bodyweight") return "Bodyweight";
    if (load.value == null) return "";
    if (load.type === "kg") return load.value + " kg";
    if (load.type === "percent_1rm") return load.value + "% 1RM";
    if (load.type === "rpe") return "RPE " + load.value;
    return "";
  }

  function validateLoad(raw) {
    var l = raw && typeof raw === "object" ? raw : {};
    var type = LOAD_TYPES.indexOf(l.type) >= 0 ? l.type : "none";
    if (type === "none" || type === "bodyweight") return { ok: true, value: { type: type } };
    var v = num(l.value);
    if (v == null) return { ok: true, value: { type: "none" } };
    if (type === "kg" && (v < 0 || v > 1000)) return { ok: false, error: "Load must be between 0 and 1000 kg." };
    if (type === "percent_1rm" && (v < 1 || v > 150)) return { ok: false, error: "% of 1RM must be between 1 and 150." };
    if (type === "rpe" && (v < 1 || v > 10)) return { ok: false, error: "RPE must be between 1 and 10." };
    return { ok: true, value: { type: type, value: Math.round(v * 100) / 100 } };
  }

  var EFFORT = "\\d{1,2}(?:\\.\\d)?(?:\\s*-\\s*\\d{1,2}(?:\\.\\d)?)?";
  var EFFORT_NOTE = new RegExp("(^|[.,;]\\s*)@?\\s*rpe\\s*[:=]?\\s*(" + EFFORT + ")\\s*(?=$|[.,;](?!\\d))", "i");
  function cleanRpe(v) {
    var s = clean(v, 12).replace(/^rpe\s*/i, "").replace(/\s+/g, "").replace(/[\u2010-\u2015]/g, "-");
    if (!new RegExp("^" + EFFORT + "$").test(s)) return null;
    return s.split("-").every(function (n) { return Number(n) >= 1 && Number(n) <= 10; }) ? s : null;
  }
  // "RPE 7. Slow down" → { rpe: "7", notes: "Slow down" }
  function splitRpe(notes) {
    var s = clean(notes, 600), m = EFFORT_NOTE.exec(s), rpe = m && cleanRpe(m[2]);
    if (!rpe) return { rpe: "", notes: s };
    var before = s.slice(0, m.index).trim(), after = s.slice(m.index + m[0].length).replace(/^[\s.,;]+/, "").trim();
    return { rpe: rpe, notes: before && after ? before.replace(/\.$/, "") + ". " + after : before || after };
  }
  function withRpe(rpe, notes) {
    var n = clean(notes, 600);
    return rpe ? "RPE " + rpe + (n ? ". " + n : "") : n;
  }

  /* What the athlete actually lifted travels in their report as its own line of the notes
   * ("Lifted: Back squat 62.5 kg, Hip thrust 80 kg"), so every coach screen that shows a report
   * shows it, and editing the report puts the numbers back in their boxes. */
  function loadedExercises(value) {
    var seen = {};
    return ((value && value.exercises) || []).filter(function (e) {
      var t = e.load && e.load.type, k = String(e.name || "").toLowerCase();
      if (t !== "kg" && t !== "percent_1rm" && t !== "rpe" && !(t !== "bodyweight" && splitRpe(e.notes).rpe)) return false;
      if (seen[k]) return false;
      return (seen[k] = true);
    });
  }
  function joinLifted(items, notes) {
    var list = (items || []).filter(function (i) { return num(i.kg) > 0; }).map(function (i) { return clean(i.name, 80) + " " + num(i.kg) + " kg"; });
    return [list.length ? "Lifted: " + list.join(", ") : "", String(notes || "").trim()].filter(Boolean).join("\n");
  }
  function splitLifted(notes, value) {
    var s = String(notes || ""), m = /^Lifted: ([^\n]*)(?:\n|$)/.exec(s), kg = {};
    if (!m) return { kg: kg, notes: s };
    loadedExercises(value).forEach(function (e) {
      var at = (", " + m[1]).indexOf(", " + clean(e.name, 80) + " ");
      var n = at >= 0 && /^(\d+(?:\.\d+)?) kg/.exec(m[1].slice(at + clean(e.name, 80).length + 1));
      if (n) kg[e.id] = Number(n[1]);
    });
    return { kg: kg, notes: s.slice(m[0].length) };
  }

  function validateReps(raw) {
    var s = clean(raw, 16);
    if (!s) return null;
    if (/^(amrap|max)$/i.test(s)) return s.toUpperCase() === "MAX" ? "Max" : "AMRAP";
    if (!/\d/.test(s)) return null;
    if (!/^\d{1,3}(\s*-\s*\d{1,3})?(\s*(s|sec|min|m|each|e\/s|\/side))?$/i.test(s)) return null;
    return s.replace(/\s+/g, " ");
  }

  function validate(input) {
    var raw = input && typeof input === "object" ? input : null;
    if (!raw) return { ok: false, error: "Add at least one exercise." };
    var list = Array.isArray(raw.exercises) ? raw.exercises : [];
    if (!list.length) return { ok: false, error: "Add at least one exercise." };
    if (list.length > MAX_EXERCISES) return { ok: false, error: "A strength session can have up to " + MAX_EXERCISES + " exercises." };
    var seen = {}, out = [];
    for (var i = 0; i < list.length; i += 1) {
      var e = list[i] && typeof list[i] === "object" ? list[i] : {};
      var label = "Exercise " + (i + 1);
      var name = clean(e.name, 80);
      if (!name) return { ok: false, error: label + " needs a name." };
      var sets = int(e.sets, 1, 20);
      if (sets == null) return { ok: false, error: name + ": sets must be 1 to 20." };
      var reps = validateReps(e.reps);
      if (!reps) return { ok: false, error: name + ": add reps (for example 8, 8-10, 30s or AMRAP)." };
      var load = validateLoad(e.load);
      if (!load.ok) return { ok: false, error: name + ": " + load.error };
      var rest = null;
      if (e.rest_seconds !== "" && e.rest_seconds != null) {
        rest = int(e.rest_seconds, 0, 1800);
        if (rest == null) return { ok: false, error: name + ": rest must be 0 to 1800 seconds." };
      }
      var id = clean(e.id, 24).replace(/[^a-zA-Z0-9_-]/g, "") || ("e" + (i + 1));
      while (seen[id]) id = id + "x";
      seen[id] = true;
      var group = clean(e.group, 3).toUpperCase().replace(/[^A-Z0-9]/g, "");
      var item = { id: id, name: name, key: slug(e.key) || slug(name), sets: sets, reps: reps, load: load.value };
      if (group) item.group = group;
      var section = clean(e.section, 40);
      if (section) item.section = section;
      if (rest != null) item.rest_seconds = rest;
      var tempo = clean(e.tempo, 12);
      if (tempo) item.tempo = tempo;
      var notes = clean(e.notes, 300);
      if (notes) item.notes = notes;
      out.push(item);
    }
    var value = { v: VERSION, exercises: out };
    var focus = clean(raw.focus, 60); if (focus) value.focus = focus;
    var notes2 = clean(raw.notes, 600); if (notes2) value.notes = notes2;
    return { ok: true, value: value };
  }

  function totalSets(value) {
    var n = 0;
    ((value && value.exercises) || []).forEach(function (e) { n += Number(e.sets) || 0; });
    return n;
  }

  // About 40 s of work per set plus the prescribed rest (60 s when none is given), rounded to 5 min.
  function estimateMinutes(value) {
    var sec = 0;
    ((value && value.exercises) || []).forEach(function (e) {
      var rest = e.rest_seconds == null ? 60 : e.rest_seconds;
      sec += (Number(e.sets) || 0) * (40 + rest);
    });
    return Math.max(5, Math.round(sec / 60 / 5) * 5);
  }

  function exerciseLine(e) {
    var bits = [e.sets + " × " + e.reps];
    var l = loadText(e.load); if (l) bits.push(l);
    if (e.rest_seconds != null) bits.push("rest " + fmtRest(e.rest_seconds));
    if (e.tempo) bits.push("tempo " + e.tempo);
    var line = e.name + " — " + bits.join(" · ");
    if (e.notes) line += ". " + e.notes;
    return line;
  }

  function toLines(value) { return ((value && value.exercises) || []).map(exerciseLine); }

  function summaryLine(value) {
    var ex = (value && value.exercises) || [];
    if (!ex.length) return "";
    return ex.length + (ex.length === 1 ? " exercise" : " exercises") + " · " + totalSets(value) + " sets";
  }

  // "4 × 6", "3 × 30s", "3 × 8 each side": sets and reps the way a coach says them.
  function setsReps(e) {
    var reps = String(e.reps == null ? "" : e.reps);
    return e.sets + " \u00d7 " + reps.replace(/\s*(each|e\/s|\/side)$/i, " each side");
  }

  // Exercises in order, split where the heading changes and where a superset starts or ends.
  function blocks(value) {
    var out = [];
    ((value && value.exercises) || []).forEach(function (e) {
      var letter = /^[A-Z]\d/.test(e.group || "") ? e.group.charAt(0) : "";
      var last = out[out.length - 1];
      if (!last || last.section !== (e.section || "") || last.letter !== letter) {
        last = { section: e.section || "", letter: letter, exercises: [] };
        out.push(last);
      }
      last.exercises.push(e);
    });
    return out;
  }

  // Athlete-facing card body. Pure string output; every value is escaped.
  function renderHtml(value) {
    var ex = (value && value.exercises) || [];
    if (!ex.length) return "";
    var html = '<div class="st-plan">', section = "";
    if (value.focus) html += '<div class="st-focus">' + esc(value.focus) + '</div>';
    if (value.notes) html += '<div class="st-notes"><div class="st-notes-h">From your coach</div><p>' + esc(value.notes) + '</p></div>';
    blocks(value).forEach(function (b) {
      if (b.section && b.section !== section) html += '<h4 class="st-section">' + esc(b.section) + '</h4>';
      section = b.section;
      var together = b.letter && b.exercises.length > 1;
      if (together) html += '<p class="st-together">Do these back to back, then repeat</p>';
      html += '<ol class="st-list' + (together ? ' st-list--together' : '') + '">';
      b.exercises.forEach(function (e) {
        var l = loadText(e.load), effort = splitRpe(e.notes);
        var details = (l ? '<span class="st-rx"><b>' + esc(l) + '</b></span>' : '') +
          (effort.rpe ? '<span class="st-rx">RPE <b>' + esc(effort.rpe) + '</b></span>' : '') +
          (e.rest_seconds != null ? '<span class="st-rx">rest <b>' + esc(fmtRest(e.rest_seconds)) + '</b></span>' : '') +
          (e.tempo ? '<span class="st-rx">tempo <b>' + esc(e.tempo) + '</b></span>' : '');
        html += '<li class="st-ex"><div class="st-ex-head"><span class="st-ex-name">' +
          (e.group ? '<span class="st-ex-group">' + esc(e.group) + '</span> ' : '') + esc(e.name) + '</span>' +
          '<span class="st-ex-sets">' + esc(setsReps(e)) + '</span></div>' +
          (details ? '<div class="st-ex-rx">' + details + '</div>' : '') +
          (effort.notes ? '<div class="st-ex-note">' + esc(effort.notes) + '</div>' : '') + '</li>';
      });
      html += '</ol>';
    });
    return html + '</div>';
  }

  // The first exercises at a glance, for a calendar or home card.
  function previewHtml(value, max) {
    var ex = (value && value.exercises) || [], n = max || 4;
    if (!ex.length) return "";
    if (ex.length === n + 1) n += 1; // never hide a single exercise behind "+ 1 more"
    return '<ul class="st-sum">' + ex.slice(0, n).map(function (e) {
      var l = loadText(e.load);
      return '<li><span class="st-sum-n">' + esc(e.name) + '</span><span class="st-sum-r">' + esc(setsReps(e)) + (l ? ' \u00b7 ' + esc(l) : '') + '</span></li>';
    }).join("") + (ex.length > n ? '<li class="st-sum-more">+ ' + (ex.length - n) + ' more</li>' : '') + '</ul>';
  }

  function emptyExercise(i) { return { id: "e" + (i + 1), name: "", sets: 3, reps: "8", load: { type: "none" }, rest_seconds: 90 }; }

  var api = {
    VERSION: VERSION, LOAD_TYPES: LOAD_TYPES, MAX_EXERCISES: MAX_EXERCISES, COMMON_EXERCISES: COMMON_EXERCISES,
    validate: validate, totalSets: totalSets, estimateMinutes: estimateMinutes, toLines: toLines,
    summaryLine: summaryLine, renderHtml: renderHtml, previewHtml: previewHtml, setsReps: setsReps, loadText: loadText, fmtRest: fmtRest, cleanRpe: cleanRpe, splitRpe: splitRpe, withRpe: withRpe, loadedExercises: loadedExercises, joinLifted: joinLifted, splitLifted: splitLifted, emptyExercise: emptyExercise
  };
  root.AthlevoStrengthWorkout = api;
})(typeof globalThis !== "undefined" ? globalThis : typeof window !== "undefined" ? window : this);
