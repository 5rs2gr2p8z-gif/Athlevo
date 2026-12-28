/*
 * ═════════════════════════════════════════════
 *  Athlevo — Coach Strength Builder (UI)
 * ═════════════════════════════════════════════
 *
 *  Two ways to write the same programme, switchable at any time without losing work:
 *   · Paste: the whole session as text, read by js/strengthText.js with a live preview. This is
 *     how a new workout starts.
 *   · Exercise by exercise: name, sets, reps, prescribed load, rest and coach instructions.
 *  Validation and text output come from js/strengthWorkout.js; this file is only the editor. It never touches the network: the host passes library
 *  callbacks in.
 *
 *    var b = AthlevoCoachStrengthBuilder.mount(el, {
 *      strength,          // existing programme or null
 *      readOnly,
 *      library: { list(), save(item) },     // optional
 *      onChange(state),   // { exercises, sets, minutes }
 *      onLoadLibraryItem(item),
 *      onTitle(title),    // a title found in the pasted text
 *      suggestName(),     // the name offered when saving as a template
 *      mode               // "paste" | "rows"; default: paste for a new workout, rows for an existing one
 *    });
 *    b.validate()     → { ok, value | error }
 *    b.hasExercises() → boolean
 *    b.getStrength()  → unvalidated copy
 */
(function (root) {
  "use strict";

  var ST = root.AthlevoStrengthWorkout;
  var EXAMPLE = "Back squat 4x6 @ 60kg, rest 2 min\nRomanian deadlift 3x8 @ RPE 7\nSplit squat 3x10 each leg\n\nCore\nPlank 3x30s\nDead bug 3x10";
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
    ".csb-modes{display:grid;grid-template-columns:1fr 1fr;gap:4px;padding:4px;border-radius:12px;background:var(--card2,rgba(0,0,0,.06))}",
    ".csb-mode{border:0;border-radius:9px;background:transparent;color:inherit;font:inherit;font-size:14px;font-weight:600;min-height:40px;padding:0 8px;cursor:pointer}",
    ".csb-mode[aria-pressed=true]{background:var(--surface,#fff);box-shadow:0 1px 3px rgba(0,0,0,.14)}",
    ".csb textarea.csb-text{width:100%;box-sizing:border-box;min-height:190px;border:1px solid var(--border,rgba(0,0,0,.18));border-radius:12px;padding:12px;font:inherit;font-size:16px;line-height:1.5;background:var(--bg,#fff);color:inherit;resize:vertical}",
    ".csb-pv{display:grid;gap:0;margin:0;padding:0;list-style:none;border:1px solid var(--border,rgba(0,0,0,.1));border-radius:12px;overflow:hidden}",
    ".csb-pv li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 12px;padding:9px 12px;border-top:1px solid var(--border,rgba(0,0,0,.08));font-size:14px}",
    ".csb-pv li:first-child{border-top:0}",
    ".csb-pv b{font-weight:600}.csb-pv small{grid-column:1/-1;color:var(--muted,#6b7280);font-size:13px}",
    ".csb-pv .csb-pv-h{display:block;background:var(--card2,rgba(0,0,0,.04));font-size:12px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--muted,#6b7280);padding:7px 12px}",
    ".csb-warn{font-size:13px;line-height:1.45;border-radius:10px;padding:9px 12px;background:#fff6dd;color:#6b4d00}",
    ".csb-sec{font-size:12px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--muted,#6b7280)}",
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
      group: e && e.group || undefined, section: e && e.section || undefined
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
    var TX = root.AthlevoStrengthText;
    var hasPlan = Boolean(options.strength && options.strength.exercises && options.strength.exercises.length);
    var mode = readOnly || !TX ? "rows" : options.mode || (hasPlan ? "rows" : "paste");
    var text = mode === "paste" && hasPlan ? TX.format(options.strength) : "";
    var read = null;                 // what the pasted text was understood as
    var timer = null;

    // The pasted text becomes the rows, so both ways of editing always hold the same programme.
    function readText() {
      clearTimeout(timer); timer = null;
      read = TX.parse(text);
      rows = read.strength.exercises.length ? read.strength.exercises.map(cloneRow) : [blankRow(0)];
      if (!read.strength.exercises.length) rows[0].name = "";
      meta.notes = read.strength.notes || "";
      if (read.title && read.strength.exercises.length && typeof options.onTitle === "function") options.onTitle(read.title);
    }
    function setMode(next) {
      if (next === mode) return;
      if (next === "paste") {
        var kept = clean();
        kept.exercises = kept.exercises.filter(function (e) { return e.name; });
        text = kept.exercises.length ? TX.format(kept) : "";
        read = kept.exercises.length ? { strength: kept, asNotes: [], sessions: 1 } : null;
      } else if (timer) readText();
      mode = next; message = "";
    }

    function clean() {
      return {
        v: 1,
        focus: meta.focus || undefined,
        notes: meta.notes || undefined,
        exercises: rows.map(function (r, i) {
          var out = { id: r.id || "e" + (i + 1), name: String(r.name || "").trim(), sets: Number(r.sets), reps: String(r.reps || "").trim() };
          if (r.group) out.group = r.group;
          if (r.section) out.section = r.section;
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
      var heading = r.section && r.section !== (rows[i - 1] && rows[i - 1].section) ? '<div class="csb-sec">' + esc(r.section) + '</div>' : "";
      return '<li class="csb-ex" data-i="' + i + '">' + heading +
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
      if (libraryItems == null) return '<div class="csb-lib"><span class="csb-msg">Loading your templates…</span></div>';
      var items = libraryItems.filter(function (it) { return it && it.strength; });
      if (!items.length) return '<div class="csb-lib"><span class="csb-msg">No templates yet. Write a session, then choose “Save as template”.</span></div>';
      return '<div class="csb-lib">' + items.map(function (it, i) {
        var n = it.strength.exercises ? it.strength.exercises.length : 0;
        return '<button type="button" data-lib="' + i + '">' + esc(it.name) + '<small>' + n + (n === 1 ? " exercise" : " exercises") + '</small></button>';
      }).join("") + '</div>';
    }

    function summaryText() {
      var s = stats();
      return s.exercises ? s.exercises + (s.exercises === 1 ? " exercise" : " exercises") + " · " + s.sets + " sets" + (s.minutes ? " · about " + s.minutes + " min" : "") : "No exercises yet";
    }

    // What the athlete will get, as it is typed. Anything not understood is said, never dropped.
    function previewHtml() {
      if (!text.trim()) return '<div class="csb-msg">One exercise per line. Load, rest, tempo and notes are optional, and headings such as “Core” or “Superset” are kept.</div>';
      var checked = ST.validate(clean()), found = read && read.strength.exercises.length;
      var html = "", section = "";
      if (!found) return '<div class="csb-warn">No exercises found yet. Give each one its sets and reps, for example “Back squat 4x6”.</div>';
      if (read.sessions > 1) html += '<div class="csb-warn">This looks like ' + read.sessions + ' sessions. Paste one session per day so each lands on its own date.</div>';
      if (!checked.ok) html += '<div class="csb-warn">' + esc(checked.error) + '</div>';
      html += '<ol class="csb-pv">' + rows.map(function (r) {
        var bits = [ST.loadText(r.load), r.rest_seconds !== "" && r.rest_seconds != null ? "rest " + ST.fmtRest(Number(r.rest_seconds)) : "", r.tempo ? "tempo " + r.tempo : "", r.notes].filter(Boolean).join(" · ");
        var head = (r.section || "") !== section && r.section ? '<li class="csb-pv-h">' + esc(r.section) + '</li>' : "";
        section = r.section || "";
        return head + '<li><b>' + (r.group ? esc(r.group) + " " : "") + esc(r.name) + '</b><span>' + esc(ST.setsReps(r)) + '</span>' + (bits ? '<small>' + esc(bits) + '</small>' : '') + '</li>';
      }).join("") + '</ol>';
      if (meta.notes) html += '<div class="csb-msg"><b>Session notes:</b> ' + esc(meta.notes) + '</div>';
      if (read.asNotes.length) html += '<div class="csb-warn">Kept as notes, because no sets and reps were found: ' + read.asNotes.map(function (l) { return "“" + esc(l) + "”"; }).join(", ") + '</div>';
      return html;
    }
    function pasteHtml() {
      return '<textarea class="csb-text" data-paste aria-label="The whole strength session" placeholder="' + esc(EXAMPLE) + '" spellcheck="false" autocapitalize="sentences">' + esc(text) + '</textarea>' +
        '<div data-preview aria-live="polite">' + previewHtml() + '</div>';
    }
    function refreshPaste() {
      var pv = host.querySelector("[data-preview]"), sum = host.querySelector(".csb-sum");
      if (pv) pv.innerHTML = previewHtml();
      if (sum) sum.textContent = text.trim() && !(read && read.strength.exercises.length) ? "No exercises yet" : summaryText();
      notify();
    }

    function render() {
      var summary = summaryText();
      host.innerHTML = '<div class="csb">' +
        '<div class="csb-head"><div><div class="csb-title">Strength programme</div><div class="csb-sum">' + esc(summary) + '</div></div>' +
        (readOnly ? "" : '<div class="csb-tools">' + (options.library ? '<button type="button" class="csb-link" data-act="library">Use a template</button><button type="button" class="csb-link" data-act="save-library">Save as template</button>' : "") + '</div>') + '</div>' +
        libraryHtml() +
        (message ? '<div class="csb-msg" role="status">' + esc(message) + '</div>' : '') +
        (readOnly || !TX ? "" : '<div class="csb-modes" role="group" aria-label="How to write this workout">' +
          '<button type="button" class="csb-mode" data-mode="paste" aria-pressed="' + (mode === "paste") + '">Paste session</button>' +
          '<button type="button" class="csb-mode" data-mode="rows" aria-pressed="' + (mode === "rows") + '">Exercise by exercise</button></div>') +
        (mode === "paste" ? pasteHtml() + '</div>' : '<datalist id="' + listId + '">' + ST.COMMON_EXERCISES.map(function (n) { return '<option value="' + esc(n) + '">'; }).join("") + '</datalist>' +
        '<ol class="csb-list">' + rows.map(rowHtml).join("") + '</ol>' +
        (readOnly || rows.length >= ST.MAX_EXERCISES ? "" : '<button type="button" class="csb-add" data-act="add">+ Add exercise</button>') +
        '</div>');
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
      if (event.target.hasAttribute && event.target.hasAttribute("data-paste")) {
        text = event.target.value;
        clearTimeout(timer);
        timer = setTimeout(function () { readText(); refreshPaste(); }, 150);
        return;
      }
      var li = event.target.closest && event.target.closest(".csb-ex");
      if (!li) return;
      readRow(li);
      var sum = host.querySelector(".csb-sum");
      if (sum) sum.textContent = summaryText();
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
      if (timer) readText();
      if (btn.getAttribute("data-mode")) {
        setMode(btn.getAttribute("data-mode")); render(); notify();
        var box = host.querySelector("[data-paste]"); if (box) box.focus();
        return;
      }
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
        var checked = validateNow();
        if (!checked.ok) { message = checked.error; render(); return; }
        var offered = typeof options.suggestName === "function" ? options.suggestName() || "" : "";
        var name = root.prompt ? root.prompt("Name this template", offered) : "";
        if (!name || !String(name).trim()) return;
        Promise.resolve(options.library.save({ name: String(name).trim(), strength: checked.value })).then(function (res) {
          message = res && res.ok ? "Saved as a template." : (res && res.error || "The template could not be saved.");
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
          meta.notes = item.strength.notes || "";
          if (mode === "paste") { text = TX.format(item.strength); read = { strength: item.strength, asNotes: [], sessions: 1 }; }
          libraryOpen = false;
          message = "Loaded “" + item.name + "”.";
          if (typeof options.onLoadLibraryItem === "function") options.onLoadLibraryItem(item);
          render();
          notify();
        }
      }
    });

    function validateNow() {
      if (timer) readText();
      var named = rows.filter(function (r) { return String(r.name || "").trim(); });
      if (!named.length) return { ok: false, error: mode === "paste" ? "Add at least one exercise with its sets and reps, for example “Back squat 4x6”." : "Add at least one exercise." };
      // Blank rows are dropped, not treated as errors.
      var kept = clean();
      kept.exercises = kept.exercises.filter(function (e) { return e.name; });
      return ST.validate(kept);
    }

    if (mode === "paste" && text) read = { strength: options.strength, asNotes: [], sessions: 1 };
    render();
    notify();

    return {
      validate: validateNow,
      hasExercises: function () { return rows.some(function (r) { return String(r.name || "").trim(); }); },
      getStrength: clean
    };
  }

  root.AthlevoCoachStrengthBuilder = { mount: mount };
})(typeof window !== "undefined" ? window : globalThis);
