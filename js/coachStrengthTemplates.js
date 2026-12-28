/*
 * Athlevo Coach Studio — strength templates (window.AthlevoStrengthTemplates).
 *
 * A coach's saved strength sessions: write one (paste or exercise by exercise), edit, duplicate,
 * delete, and assign it to one or more athletes on one or more days, as drafts or published at once.
 * Saved in the coach's own workout library (coaching_library_*); assigning goes through
 * coaching_dashboard_copy with mode "template", which checks every athlete's assignment.
 *
 *   AthlevoStrengthTemplates.open({
 *     gateway, toast, today,           // as js/coachStudioTraining.js gives them
 *     athleteId, athleteName,          // the athlete on screen, ticked first when assigning
 *     athletes() → Promise<[{ id, name, can_write }]>,
 *     onUse(item), dayLabel,           // picking for one day: "Use" hands the template to the editor
 *     onAssigned()
 *   })
 */
(function (root) {
  "use strict";
  var doc = root.document;

  function h(tag, attrs) {
    var el = doc.createElement(tag), a = attrs || {};
    Object.keys(a).forEach(function (k) {
      var v = a[k];
      if (v == null || v === false) return;
      if (k === "class") el.className = v;
      else if (k.slice(0, 2) === "on" && typeof v === "function") el.addEventListener(k.slice(2), v);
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
  function addDays(key, n) {
    var d = new Date(key + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }
  function dayText(key) {
    return new Date(key + "T00:00:00Z").toLocaleDateString("en", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  }
  function describe(item) {
    var ST = root.AthlevoStrengthWorkout, ex = (item.strength && item.strength.exercises) || [];
    return ex.length + (ex.length === 1 ? " exercise" : " exercises") + " · " + ST.totalSets(item.strength) + " sets · about " + ST.estimateMinutes(item.strength) + " min";
  }
  function names(item) {
    var ex = (item.strength && item.strength.exercises) || [];
    return ex.slice(0, 4).map(function (e) { return e.name; }).join(", ") + (ex.length > 4 ? " + " + (ex.length - 4) + " more" : "");
  }
  function plural(n, one, many) { return n + " " + (n === 1 ? one : many); }

  function open(o) {
    var gw = o.gateway, toast = o.toast || function () {};
    var items = null, search = "";
    var dialog = h("div", { class: "cst-dialog cstp" });
    var overlay = h("div", { class: "cst-overlay", role: "dialog", "aria-modal": "true", "aria-label": "Strength templates" }, dialog);
    var guard = null; // a template being written is not lost to a stray tap outside the dialog
    function close() { overlay.remove(); doc.removeEventListener("keydown", onKey); }
    function tryClose() { if (!guard || !guard() || root.confirm("Close without saving this template?")) close(); }
    function onKey(e) { if (e.key === "Escape") tryClose(); }
    doc.addEventListener("keydown", onKey);
    overlay.addEventListener("click", function (e) { if (e.target === overlay) tryClose(); });
    doc.body.appendChild(overlay);

    function screen(title, back, parts) {
      while (dialog.firstChild) dialog.removeChild(dialog.firstChild);
      add(dialog, [h("div", { class: "cst-dialog-head" }, h("h2", null, title),
        h("button", { class: "cs-btn cs-btn-ghost cs-btn-sm", type: "button", "aria-label": "Close", onclick: tryClose }, "✕")),
        back ? h("div", null, h("button", { type: "button", class: "cs-btn cs-btn-ghost cs-btn-sm", onclick: function () { if (!guard || !guard() || root.confirm("Go back without saving this template?")) list(); } }, "‹ All templates")) : null, parts]);
      overlay.scrollTop = 0;
      var first = dialog.querySelector(".cstp-first") || dialog.querySelector("button");
      if (first && !(root.matchMedia && root.matchMedia("(pointer: coarse)").matches)) first.focus();
    }

    async function load() {
      screen("Strength templates", false, h("p", { class: "cs-sub", role: "status" }, "Loading your templates…"));
      try {
        var b = await gw("coaching_library_list", "GET");
        if (b.unavailable) throw new Error(b.message);
        items = (b.items || []).filter(function (i) { return i && i.strength; });
        list();
      } catch (e) {
        screen("Strength templates", false, [h("p", { class: "cs-error", role: "alert" }, "Your templates could not be loaded. " + (e.message || "")),
          h("div", null, h("button", { type: "button", class: "cs-btn cs-btn-sm", onclick: load }, "Try again"))]);
      }
    }

    function list() {
      guard = null;
      var rows = h("div", { class: "cstp-list" });
      function draw() {
        while (rows.firstChild) rows.removeChild(rows.firstChild);
        var q = search.trim().toLowerCase();
        var shown = items.filter(function (i) { return !q || (i.name + " " + i.strength.exercises.map(function (e) { return e.name; }).join(" ")).toLowerCase().indexOf(q) >= 0; });
        if (!items.length) rows.appendChild(h("p", { class: "cs-sub" }, "No templates yet. Write a session once, then assign it to anyone in a few taps."));
        else if (!shown.length) rows.appendChild(h("p", { class: "cs-sub" }, "No template matches “" + search + "”."));
        shown.forEach(function (i) {
          rows.appendChild(h("article", { class: "cstp-row" },
            h("div", { class: "cstp-main" }, h("b", null, i.name), h("span", { class: "cst-sub" }, describe(i)), h("span", { class: "cst-sub cst-exs" }, names(i))),
            h("div", { class: "cstp-acts" },
              o.onUse ? h("button", { type: "button", class: "cs-btn cs-btn-sm cs-btn-primary", onclick: function () { close(); o.onUse(i); } }, "Use")
                : h("button", { type: "button", class: "cs-btn cs-btn-sm cs-btn-primary", onclick: function () { assign(i); } }, "Assign"),
              h("button", { type: "button", class: "cs-btn cs-btn-sm", onclick: function () { edit(i); } }, "Edit"),
              h("button", { type: "button", class: "cs-btn cs-btn-sm", onclick: function () { edit({ name: (i.name + " (copy)").slice(0, 120), strength: i.strength, notes: i.notes }); } }, "Duplicate"),
              h("button", { type: "button", class: "cs-btn cs-btn-sm cs-btn-ghost cst-danger", "aria-label": "Delete " + i.name, onclick: function () { remove(i); } }, "Delete"))));
        });
      }
      draw();
      screen(o.onUse ? "Choose a template for " + o.dayLabel : "Strength templates", false, [
        h("div", { class: "cstp-top" },
          items.length > 5 ? h("input", { class: "cs-input", type: "search", placeholder: "Search by name or exercise", "aria-label": "Search templates", value: search, oninput: function (e) { search = e.target.value; draw(); } }) : null,
          h("button", { type: "button", class: "cs-btn" + (items.length ? "" : " cs-btn-primary"), onclick: function () { edit({}); } }, "New template")),
        rows]);
    }

    async function remove(i) {
      if (!root.confirm("Delete the template “" + i.name + "”? Workouts already assigned from it stay on the calendar.")) return;
      try {
        await gw("coaching_library_delete", "DELETE", null, { id: i.id });
        items = items.filter(function (x) { return x !== i; });
        toast("Template deleted."); list();
      } catch (e) { toast(e.message || "The template could not be deleted."); }
    }

    function edit(i) {
      var name = h("input", { class: "cs-input", maxlength: 120, value: i.name || "", placeholder: "e.g. Lower body A" });
      var notes = h("textarea", { maxlength: 600, placeholder: "Shown to the athlete with the workout" }, i.notes || "");
      var err = h("p", { class: "cs-error", role: "alert" }), host = h("div", { class: "cst-builder" }), pasted = "", dirty = false;
      var save = h("button", { type: "button", class: "cs-btn", onclick: function () { store(false); } }, "Save template");
      var saveUse = h("button", { type: "button", class: "cs-btn cs-btn-primary", onclick: function () { store(true); } }, o.onUse ? "Save and use" : "Save and assign");
      screen(i.id ? "Edit template" : i.strength ? "Duplicate template" : "New template", true, [
        h("label", { class: "cs-field" }, h("span", null, "Name"), name), host,
        h("label", { class: "cs-field" }, h("span", null, "Notes"), notes), err,
        h("div", { class: "cs-row cst-actions" }, save, saveUse)]);
      var builder = root.AthlevoCoachStrengthBuilder.mount(host, { strength: i.strength || null,
        onTitle: function (t) { if (!name.value || name.value === pasted) name.value = pasted = t.slice(0, 120); } });
      dialog.addEventListener("input", function () { dirty = true; });
      guard = function () { return dirty; };
      var box = host.querySelector("[data-paste]");
      if (box && !(root.matchMedia && root.matchMedia("(pointer: coarse)").matches)) box.focus();

      async function store(next) {
        err.textContent = "";
        var checked = builder.validate();
        if (!checked.ok) { err.textContent = checked.error; return; }
        if (!name.value.trim()) { err.textContent = "Give the template a name."; name.focus(); return; }
        save.disabled = saveUse.disabled = true;
        try {
          var b = await gw("coaching_library_save", "POST", { item: { id: i.id || undefined, name: name.value.trim(), folder: i.folder || undefined, notes: notes.value, strength: checked.value } });
          items = [b.item].concat(items.filter(function (x) { return x.id !== b.item.id; }));
          guard = null; toast("Template saved.");
          if (!next) list(); else if (o.onUse) { close(); o.onUse(b.item); } else assign(b.item);
        } catch (e) { err.textContent = e.message || "The template could not be saved."; save.disabled = saveUse.disabled = false; }
      }
    }

    function assign(i) {
      guard = null;
      var days = {}, chosen = {}, append = false;
      if (o.athleteId) chosen[o.athleteId] = true;
      var err = h("p", { class: "cs-error", role: "alert" });
      var draft = h("button", { type: "button", class: "cs-btn", onclick: function () { send(false); } }, "Assign as draft");
      var pub = h("button", { type: "button", class: "cs-btn cs-btn-primary", onclick: function () { send(true); } }, "Assign and publish");
      var picked = h("p", { class: "cs-sub", role: "status" });
      function list2(map) { return Object.keys(map).filter(function (k) { return map[k]; }).sort(); }
      function changed() {
        var d = list2(days).length, a = list2(chosen).length;
        append = false; err.textContent = "";
        draft.textContent = "Assign as draft"; pub.textContent = "Assign and publish";
        draft.disabled = pub.disabled = !d || !a;
        picked.textContent = d && a ? plural(d * a, "workout", "workouts") + " will be added: " + plural(a, "athlete", "athletes") + ", " + list2(days).map(dayText).join(", ") + "." : "Choose at least one athlete and one day.";
      }
      var chips = h("div", { class: "cstp-days", role: "group", "aria-label": "Days" });
      function chip(key) {
        return h("button", { type: "button", "data-day": key, "aria-pressed": days[key] ? "true" : "false", onclick: function (e) {
          days[key] = !days[key]; e.currentTarget.setAttribute("aria-pressed", String(days[key])); changed();
        } }, dayText(key));
      }
      for (var n = 0; n < 14; n += 1) chips.appendChild(chip(addDays(o.today, n)));
      var other = h("input", { class: "cs-input", type: "date", min: o.today, "aria-label": "Another date", onchange: function () {
        var k = other.value;
        if (!k || k < o.today) return;
        days[k] = true; other.value = "";
        var there = chips.querySelector('[data-day="' + k + '"]');
        if (there) there.setAttribute("aria-pressed", "true"); else chips.appendChild(chip(k));
        changed();
      } });
      var people = h("div", { class: "cstp-people" }, h("p", { class: "cs-sub" }, "Loading your athletes…"));
      function person(a) {
        return h("label", { class: "cstp-person" }, h("input", { type: "checkbox", checked: Boolean(chosen[a.id]), onchange: function (e) { chosen[a.id] = e.target.checked; changed(); } }), h("span", null, a.name));
      }
      Promise.resolve(typeof o.athletes === "function" ? o.athletes() : []).catch(function () { return null; }).then(function (all) {
        var mine = (all || []).filter(function (a) { return a.can_write && a.id !== o.athleteId; }).sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
        if (o.athleteId) mine.unshift({ id: o.athleteId, name: o.athleteName });
        while (people.firstChild) people.removeChild(people.firstChild);
        mine.forEach(function (a) { people.appendChild(person(a)); });
        if (!all) people.appendChild(h("p", { class: "cs-sub" }, "Your other athletes could not be loaded."));
      });

      screen("Assign " + i.name, true, [
        h("p", { class: "cs-sub" }, describe(i)),
        h("h3", { class: "cstp-h" }, "Athletes"), people,
        h("h3", { class: "cstp-h" }, "Days"), chips, h("label", { class: "cs-field" }, h("span", null, "Or another date"), other),
        picked, h("p", { class: "cs-sub" }, "Drafts stay hidden until you publish the week. Published workouts appear on the athlete's calendar right away."),
        err, h("div", { class: "cs-row cst-actions" }, draft, pub)]);
      changed();

      async function send(publish) {
        var body = { mode: "template", library_id: i.id, target_dates: list2(days), target_athlete_ids: list2(chosen), publish: publish, confirm_append: append || undefined };
        if (body.target_athlete_ids.length > 25) { err.textContent = "Assign to at most 25 athletes at a time."; return; }
        if (body.target_dates.length > 14) { err.textContent = "Assign to at most 14 days at a time."; return; }
        err.textContent = ""; draft.disabled = pub.disabled = true;
        try {
          var b = await gw("coaching_dashboard_copy", "POST", body);
          var left = [b.skipped_past ? b.skipped_past + " skipped, date passed" : "", b.skipped_full ? b.skipped_full + " skipped, day full" : "", b.failed ? b.failed + " could not be added" : ""].filter(Boolean).join(", ");
          if (o.onAssigned && b.created) o.onAssigned();
          if (left) { err.textContent = plural(b.created, "workout", "workouts") + " added. " + left + "."; return; }
          close();
          toast(plural(b.created, "workout", "workouts") + (publish ? " assigned and published." : " assigned as drafts."));
        } catch (e) {
          draft.disabled = pub.disabled = false;
          err.textContent = e.message || "The template could not be assigned.";
          if (e.status === 409 && e.body && e.body.needs_confirm) { append = true; draft.textContent = "Add as draft anyway"; pub.textContent = "Add and publish anyway"; }
        }
      }
    }

    load();
  }

  root.AthlevoStrengthTemplates = { open: open };
})(typeof window !== "undefined" ? window : globalThis);
