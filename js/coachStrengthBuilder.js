/*
 * ═════════════════════════════════════════════
 *  Athlevo — Coach Strength Builder (UI)
 * ═════════════════════════════════════════════
 *
 *  Exercise-level strength programming: exercise name, sets, reps, prescribed load, rest,
 *  tempo and coach instructions. Validation and text output come from js/strengthWorkout.js;
 *  this file is only the editor. It never touches the network: the host passes library
 *  callbacks in.
 *
 *    var b = AthlevoCoachStrengthBuilder.mount(el, {
 *      strength,          // existing programme or null
 *      readOnly,
 *      library: { list(), save(item) },     // optional
 *      onChange(state),   // { exercises, sets, minutes }
 *      onLoadLibraryItem(item)
 *    });
 *    b.validate()     → { ok, value | error }
 *    b.hasExercises() → boolean
 *    b.getStrength()  → unvalidated copy
 */
(function (root) {
  "use strict";

  var ST = root.AthlevoStrengthWorkout;
  var STYLE_ID = "athlevo-coach-strength-builder-css";

  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  var CSS = [
    ".csb{display:grid;gap:12px}",
    ".csb-head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}",
    ".csb-title{font-weight:700;font-size:15px;letter-spacing:-.01em}",
    ".csb-sum{color:var(--muted,#6b7280);font-size:13px}",
    ".csb-tools{display:flex;gap:8px;flex-wrap:wrap}",
    ".csb-link{border:0;background:transparent;color:var(--red,#C0272D);font:inherit;font-weight:600;font-size:13px;padding:6px 0;cursor:pointer;min-height:36px}",
    ".csb-list{display:grid;gap:10px;margin:0;padding:0;list-style:none}",
    ".csb-ex{border:1px solid var(--border,rgba(0,0,0,.1));border-radius:14px;padding:12px;display:grid;gap:10px;background:var(--surface,#fff)}",
    ".csb-ex-top{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px;align-items:center}",
    ".csb-ex input,.csb-ex select{width:100%;box-sizing:border-box;min-height:44px;border:1px solid var(--border,rgba(0,0,0,.14));border-radius:10px;padding:8px 10px;font:inherit;font-size:16px;background:var(--bg,#fff);color:inherit}",
    ".csb-name{font-weight:600}",
    ".csb-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}",
    "@media(min-width:520px){.csb-grid{grid-template-columns:repeat(4,minmax(0,1fr))}}",
    ".csb-field{display:grid;gap:4px}",
    ".csb-field>span{font-size:11px;letter-spacing:.04em;text-transform:uppercase;color:var(--muted,#6b7280);font-weight:600}",
    ".csb-load{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,1fr);gap:6px}",
    ".csb-move{display:flex;gap:4px}",
    ".csb-icon{width:40px;height:40px;border:1px solid var(--border,rgba(0,0,0,.12));border-radius:10px;background:transparent;color:inherit;font-size:16px;cursor:pointer}",
    ".csb-icon:disabled{opacity:.35;cursor:default}",
    ".csb-add{border:1px dashed var(--border,rgba(0,0,0,.25));border-radius:12px;background:transparent;color:inherit;font:inherit;font-weight:600;min-height:46px;cursor:pointer}",
    ".csb-lib{display:grid;gap:6px;border:1px solid var(--border,rgba(0,0,0,.1));border-radius:12px;padding:10px}",
    ".csb-lib button{text-align:left;border:0;background:transparent;font:inherit;padding:8px 4px;cursor:pointer;color:inherit;min-height:40px}",
    ".csb-lib button small{display:block;color:var(--muted,#6b7280)}",
    ".csb-msg{font-size:13px;color:var(--muted,#6b7280)}"
  ].join("");

  function ensureStyle() {
    if (!root.document || root.document.getElementById(STYLE_ID)) return;
    var el = root.document.createElement("style");
    el.id = STYLE_ID;
    el.textContent = CSS;
    root.document.head.appendChild(el);
  }

  function blankRow(i) { return ST.emptyExercise(i); }

  function cloneRow(e, i) {
    var load = e && e.load && typeof e.load === "object" ? { type: e.load.type || "none", value: e.load.value } : { type: "none" };
    return {
      id: e && e.id || "e" + (i + 1), name: e && e.name || "", sets: e && e.sets || 3, reps: e && e.reps != null ? String(e.reps) : "8",
      load: load, rest_seconds: e && e.rest_seconds != null ? e.rest_seconds : "", tempo: e && e.tempo || "", notes: e && e.notes || "",
      group: e && e.group || undefined
    };
  }

  function mount(host, options) {
    options = options || {};
    ensureStyle();
    var readOnly = Boolean(options.readOnly);
    var rows = options.strength && options.strength.exercises && options.strength.exercises.length
      ? options.strength.exercises.map(cloneRow) : [blankRow(0)];
    var meta = { focus: options.strength && options.strength.focus || "", notes: options.strength && options.strength.notes || "" };
    var listId = "csb-names-" + Math.random().toString(36).slice(2, 8);
    var libraryOpen = false;
    var libraryItems = null;
    var message = "";

    function clean() {
      return {
        v: 1,
        focus: meta.focus || undefined,
        notes: meta.notes || undefined,
        exercises: rows.map(function (r, i) {
          var out = { id: r.id || "e" + (i + 1), name: String(r.name || "").trim(), sets: Number(r.sets), reps: String(r.reps || "").trim() };
          if (r.group) out.group = r.group;
          var type = r.load && r.load.type || "none";
          if (type === "none" || type === "bodyweight") out.load = { type: type };
          else out.load = { type: type, value: r.load.value === "" || r.load.value == null ? undefined : Number(r.load.value) };
          if (r.rest_seconds !== "" && r.rest_seconds != null) out.rest_seconds = Number(r.rest_seconds);
          if (r.tempo) out.tempo = String(r.tempo).trim();
          if (r.notes) out.notes = String(r.notes).trim();
          return out;
        })
      };
    }

    function stats() {
      var checked = ST.validate(clean());
      if (!checked.ok) return { exercises: rows.filter(function (r) { return String(r.name || "").trim(); }).length, sets: rows.reduce(function (s, r) { return s + (Number(r.sets) || 0); }, 0), minutes: 0 };
      return { exercises: checked.value.exercises.length, sets: ST.totalSets(checked.value), minutes: ST.estimateMinutes(checked.value) };
    }

    function notify() { if (typeof options.onChange === "function") options.onChange(stats()); }

    function loadUnit(type) {
      return type === "kg" ? "kg" : type === "percent_1rm" ? "% of 1RM" : type === "rpe" ? "RPE" : "";
    }

    function rowHtml(r, i) {
      var type = r.load && r.load.type || "none";
      var needsValue = type === "kg" || type === "percent_1rm" || type === "rpe";
      var dis = readOnly ? " disabled" : "";
      return '<li class="csb-ex" data-i="' + i + '">' +
        '<div class="csb-ex-top"><input class="csb-name" data-f="name" list="' + listId + '" placeholder="Exercise (e.g. Back squat)" value="' + esc(r.name) + '" aria-label="Exercise ' + (i + 1) + ' name"' + dis + '>' +
        (readOnly ? "" : '<div class="csb-move"><button type="button" class="csb-icon" data-act="up" aria-label="Move up"' + (i === 0 ? " disabled" : "") + '>↑</button><button type="button" class="csb-icon" data-act="down" aria-label="Move down"' + (i === rows.length - 1 ? " disabled" : "") + '>↓</button><button type="button" class="csb-icon" data-act="remove" aria-label="Remove exercise">×</button></div>') + '</div>' +
        '<div class="csb-grid">' +
        '<label class="csb-field"><span>Sets</span><input data-f="sets" type="number" inputmode="numeric" min="1" max="20" value="' + esc(r.sets) + '"' + dis + '></label>' +
        '<label class="csb-field"><span>Reps</span><input data-f="reps" inputmode="text" placeholder="8 or 8-10" value="' + esc(r.reps) + '"' + dis + '></label>' +
        '<div class="csb-field"><span>Load</span><div class="csb-load"><select data-f="load_type" aria-label="Load type"' + dis + '>' +
          [["none", "No load"], ["bodyweight", "Bodyweight"], ["kg", "Kilograms"], ["percent_1rm", "% of 1RM"], ["rpe", "RPE"]].map(function (o) { return '<option value="' + o[0] + '"' + (o[0] === type ? " selected" : "") + ">" + o[1] + "</option>"; }).join("") + '</select>' +
          (needsValue ? '<input data-f="load_value" type="number" inputmode="decimal" min="0" step="any" placeholder="' + esc(loadUnit(type)) + '" value="' + esc(r.load.value == null ? "" : r.load.value) + '" aria-label="Load value"' + dis + '>' : '<span></span>') + '</div></div>' +
        '<label class="csb-field"><span>Rest (sec)</span><input data-f="rest_seconds" type="number" inputmode="numeric" min="0" max="1800" step="15" placeholder="90" value="' + esc(r.rest_seconds) + '"' + dis + '></label>' +
        '</div>' +
        '<input data-f="notes" placeholder="Coach instructions (cues, tempo, what to avoid)" value="' + esc(r.notes) + '" aria-label="Instructions for exercise ' + (i + 1) + '"' + dis + '>' +
        '</li>';
    }

    function libraryHtml() {
      if (!libraryOpen) return "";
      if (libraryItems == null) return '<div class="csb-lib"><span class="csb-msg">Loading your library…</span></div>';
      var items = libraryItems.filter(function (it) { return it && it.strength; });
      if (!items.length) return '<div class="csb-lib"><span class="csb-msg">No saved strength workouts yet. Build one, then choose “Save to library”.</span></div>';
      return '<div class="csb-lib">' + items.map(function (it, i) {
        var n = it.strength.exercises ? it.strength.exercises.length : 0;
        return '<button type="button" data-lib="' + i + '">' + esc(it.name) + '<small>' + n + (n === 1 ? " exercise" : " exercises") + '</small></button>';
      }).join("") + '</div>';
    }

    function render() {
      var s = stats();
      var summary = s.exercises ? s.exercises + (s.exercises === 1 ? " exercise" : " exercises") + " · " + s.sets + " sets" + (s.minutes ? " · about " + s.minutes + " min" : "") : "No exercises yet";
      host.innerHTML = '<div class="csb">' +
        '<div class="csb-head"><div><div class="csb-title">Strength programme</div><div class="csb-sum">' + esc(summary) + '</div></div>' +
        (readOnly ? "" : '<div class="csb-tools">' + (options.library ? '<button type="button" class="csb-link" data-act="library">Add from library</button><button type="button" class="csb-link" data-act="save-library">Save to library</button>' : "") + '</div>') + '</div>' +
        libraryHtml() +
        (message ? '<div class="csb-msg" role="status">' + esc(message) + '</div>' : '') +
        '<datalist id="' + listId + '">' + ST.COMMON_EXERCISES.map(function (n) { return '<option value="' + esc(n) + '">'; }).join("") + '</datalist>' +
        '<ol class="csb-list">' + rows.map(rowHtml).join("") + '</ol>' +
        (readOnly || rows.length >= ST.MAX_EXERCISES ? "" : '<button type="button" class="csb-add" data-act="add">+ Add exercise</button>') +
        '</div>';
    }

    function readRow(li) {
      var i = Number(li.getAttribute("data-i"));
      var r = rows[i];
      if (!r) return;
      var get = function (f) { var el = li.querySelector('[data-f="' + f + '"]'); return el ? el.value : null; };
      r.name = get("name"); r.sets = get("sets"); r.reps = get("reps"); r.notes = get("notes");
      var rest = get("rest_seconds"); r.rest_seconds = rest;
      var type = get("load_type");
      var value = get("load_value");
      r.load = { type: type || "none", value: value == null ? r.load.value : value };
    }

    host.addEventListener("input", function (event) {
      var li = event.target.closest && event.target.closest(".csb-ex");
      if (!li) return;
      readRow(li);
      var sum = host.querySelector(".csb-sum");
      if (sum) {
        var s = stats();
        sum.textContent = s.exercises ? s.exercises + (s.exercises === 1 ? " exercise" : " exercises") + " · " + s.sets + " sets" + (s.minutes ? " · about " + s.minutes + " min" : "") : "No exercises yet";
      }
      notify();
    });

    host.addEventListener("change", function (event) {
      var li = event.target.closest && event.target.closest(".csb-ex");
      if (!li) return;
      readRow(li);
      if (event.target.getAttribute("data-f") === "load_type") {
        var r = rows[Number(li.getAttribute("data-i"))];
        r.load = { type: r.load.type };
        render();
      }
      notify();
    });

    host.addEventListener("click", function (event) {
      var btn = event.target.closest && event.target.closest("button");
      if (!btn || readOnly) return;
      var act = btn.getAttribute("data-act");
      var li = btn.closest(".csb-ex");
      var i = li ? Number(li.getAttribute("data-i")) : -1;
      if (act === "add") { rows.push(blankRow(rows.length)); render(); notify(); var last = host.querySelectorAll(".csb-name"); if (last.length) last[last.length - 1].focus(); return; }
      if (act === "remove" && i >= 0) { rows.splice(i, 1); if (!rows.length) rows.push(blankRow(0)); render(); notify(); return; }
      if (act === "up" && i > 0) { var up = rows[i - 1]; rows[i - 1] = rows[i]; rows[i] = up; render(); notify(); return; }
      if (act === "down" && i >= 0 && i < rows.length - 1) { var down = rows[i + 1]; rows[i + 1] = rows[i]; rows[i] = down; render(); notify(); return; }
      if (act === "library" && options.library) {
        libraryOpen = !libraryOpen;
        render();
        if (libraryOpen && libraryItems == null) {
          Promise.resolve(options.library.list()).then(function (res) { libraryItems = res && res.items || []; if (libraryOpen) render(); });
        }
        return;
      }
      if (act === "save-library" && options.library) {
        var checked = ST.validate(clean());
        if (!checked.ok) { message = checked.error; render(); return; }
        var name = root.prompt ? root.prompt("Name this workout for your library", "") : "";
        if (!name || !String(name).trim()) return;
        Promise.resolve(options.library.save({ name: String(name).trim(), strength: checked.value })).then(function (res) {
          message = res && res.ok ? "Saved to your library." : (res && res.error || "It could not be saved to your library.");
          libraryItems = null;
          render();
        });
        return;
      }
      var libIndex = btn.getAttribute("data-lib");
      if (libIndex != null && libraryItems) {
        var item = libraryItems.filter(function (it) { return it && it.strength; })[Number(libIndex)];
        if (item) {
          rows = item.strength.exercises.map(cloneRow);
          meta.focus = item.strength.focus || meta.focus;
          libraryOpen = false;
          message = "Loaded “" + item.name + "”.";
          if (typeof options.onLoadLibraryItem === "function") options.onLoadLibraryItem(item);
          render();
          notify();
        }
      }
    });

    render();
    notify();

    return {
      validate: function () {
        var named = rows.filter(function (r) { return String(r.name || "").trim(); });
        if (!named.length) return { ok: false, error: "Add at least one exercise." };
        // Blank rows are dropped, not treated as errors.
        var kept = clean();
        kept.exercises = kept.exercises.filter(function (e) { return e.name; });
        return ST.validate(kept);
      },
      hasExercises: function () { return rows.some(function (r) { return String(r.name || "").trim(); }); },
      getStrength: clean
    };
  }

  root.AthlevoCoachStrengthBuilder = { mount: mount };
})(typeof window !== "undefined" ? window : globalThis);
