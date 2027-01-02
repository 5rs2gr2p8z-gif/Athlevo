/*
 * Athlevo Coach Studio: "Draft a plan" (window.AthlevoPlanDraft).
 *
 * Shows the Training Engine's draft for one athlete (lib/server/trainingEngine.js): what to clear up first, what is
 * missing, why the plan looks like this, and the weeks. Saving puts the workouts in the calendar as DRAFTS. The athlete
 * sees nothing until the coach publishes, and nothing here can publish.
 *
 * "Review the week" shows the last seven days and suggested changes for the next seven (lib/server/trainingReview.js).
 * The coach applies each change, or not; a change goes through the same save as an edit by hand.
 *
 *   AthlevoPlanDraft.review({ api, toast, athleteId, athleteName, onChanged(date), onOpen(date, sessionId) })
 *   onSeason(offer, done), when given, opens the season templates and calls done after the coach saves one.
 *   AthlevoPlanDraft.open({ api(action, { method, body }) → { ok, status, body }, toast, athleteId, athleteName, today, onSaved(weekStart) })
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
  function addDays(key, n) { var d = new Date(key + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
  function dayText(key) { return new Date(key + "T00:00:00Z").toLocaleDateString("en", { month: "short", day: "numeric", timeZone: "UTC" }); }
  function readable(text) { return String(text || "").replace(/\d{4}-\d{2}-\d{2}/g, dayText); }
  function hours(min) { var H = Math.floor(min / 60), m = min % 60; return H ? H + " h" + (m ? " " + m + " min" : "") : m + " min"; }
  var DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

  /* A starting point for a message. The coach edits it, and sends it in Messages. */
  function messageBox(text, first, after) {
    var area = h("textarea", { class: "cs-input", rows: String(Math.min(12, Math.max(4, text.split("\n").length + 3))), "aria-label": "Message to " + first }), state = h("span", { class: "cst-sub", role: "status" }, "Nothing is sent from here.");
    area.value = text;
    return h("section", { class: "cpd-sec" }, h("h3", null, "A message to start from"), area, h("div", { class: "cpd-act" }, state, h("button", { type: "button", class: "cs-btn", onclick: async function () {
      try { await root.navigator.clipboard.writeText(area.value); state.textContent = "Copied. Paste it in Messages." + (after ? " " + after : ""); } catch (e) { area.focus(); area.select(); state.textContent = "Press copy on your keyboard."; }
    } }, "Copy")));
  }

  function open(o) {
    var first = String(o.athleteName || "this athlete").split(" ")[0];
    var monday = addDays(o.today, ((8 - new Date(o.today + "T00:00:00Z").getUTCDay()) % 7) || 7);
    var want = { weeks: 1, startOn: monday, strength: 2, days: null, swaps: {} }, cleared = {}, draft = null, turn = 0, saving = false;
    var body = h("div", { class: "cpd-body" }), foot = h("div", { class: "cpd-foot" }), err = h("p", { class: "cs-error", role: "alert" });
    var dialog = h("div", { class: "cst-dialog cpd" }, h("div", { class: "cst-dialog-head" }, h("h2", null, "Draft a plan for " + first),
      h("button", { class: "cs-btn cs-btn-ghost cs-btn-sm", type: "button", "aria-label": "Close", onclick: close }, "✕")), body, err, foot);
    var overlay = h("div", { class: "cst-overlay", role: "dialog", "aria-modal": "true", "aria-label": "Draft a plan for " + first, onclick: function (e) { if (e.target === overlay) close(); } }, dialog);
    function close() { if (saving) return; overlay.remove(); doc.removeEventListener("keydown", onKey); }
    function onKey(e) { if (e.key === "Escape") close(); }
    doc.addEventListener("keydown", onKey);
    doc.body.appendChild(overlay);

    function send(more) { return o.api("copy", { method: "POST", body: Object.assign({ athlete_id: o.athleteId, mode: "engine", options: want }, more) }); }
    async function load() {
      var mine = ++turn;
      err.textContent = "";
      body.classList.add("is-busy");
      if (!draft) { body.textContent = ""; add(body, h("p", { class: "cs-sub", role: "status" }, "Reading " + first + "'s record…")); }
      var r = await send({ preview: true });
      if (mine !== turn) return;
      body.classList.remove("is-busy");
      if (!r.ok || !r.body || !r.body.draft) {
        err.textContent = (r.body && r.body.error) || "The draft could not be made.";
        foot.textContent = ""; add(foot, h("button", { type: "button", class: "cs-btn", onclick: load }, "Try again")); return;
      }
      draft = r.body.draft;
      // While something has to be cleared up, runs stay as drafted, so an earlier choice of an own workout is dropped.
      if (stops().length) Object.keys(want.swaps).forEach(function (k) { if (want.swaps[k] !== "skip" && want.swaps[k] !== "easy") delete want.swaps[k]; });
      show();
    }
    function choice(label, value, options, set) {
      var s = h("select", { class: "cs-input", "aria-label": label, onchange: function (e) { set(e.target.value); load(); } }, options.map(function (x) { return h("option", { value: x[0], selected: String(x[0]) === String(value) }, x[1]); }));
      return h("label", { class: "cpd-field" }, h("span", null, label), s);
    }
    /* Each workout can be left out, or replaced by one the coach saved before. */
    function pick(s) {
      var held = stops().length > 0, own = (draft.library || []).filter(function (x) { return !held && s.kind !== "race" && (x.sport === "strength") === (s.kind === "strength"); });
      var at = s.date + "|" + (s.from || s.kind), hard = (s.from || s.kind) === "hard", now = want.swaps[at] || "";
      return h("select", { class: "cs-input cpd-pick", "aria-label": "Change " + s.title + " on " + s.day, onchange: function (e) { if (e.target.value) want.swaps[at] = e.target.value; else delete want.swaps[at]; load(); } },
        h("option", { value: "", selected: !now }, "Keep"), hard ? h("optgroup", { label: "Another workout" }, [["easy", "Easy run instead"], ["control", "Stability Blocks (steady)"], ["threshold", "Pressure Waves (threshold)"]].filter(function (x) { return now === x[0] || x[0] === "easy" || (x[0] === "control") !== /^Stability/.test(s.title); }).map(function (x) { return h("option", { value: x[0], selected: now === x[0] }, x[1]); })) : null,
        own.length ? h("optgroup", { label: "Use my workout" }, own.map(function (x) { return h("option", { value: x.id, selected: now === x.id }, x.name); })) : null,
        h("option", { value: "skip" }, "Leave out"));
    }
    function list(title, items, cls) {
      return items.length ? h("section", { class: "cpd-sec " + (cls || "") }, h("h3", null, title), h("ul", null, items.map(function (x) {
        return typeof x === "string" ? h("li", null, readable(x)) : h("li", null, h("b", null, readable(x.text)), x.effect ? " " + readable(x.effect) : null);
      }))) : null;
    }
    function show() {
      var d = draft, stop = d.flags.filter(function (x) { return x.level === "stop"; }), other = d.flags.filter(function (x) { return x.level !== "stop"; });
      var days = h("div", { class: "cpd-days", role: "group", "aria-label": "Running days" }, DAYS.map(function (n, i) {
        var on = d.options.days.indexOf(i + 1) >= 0;
        return h("button", { type: "button", "aria-pressed": on ? "true" : "false", onclick: function () {
          var next = on ? d.options.days.filter(function (x) { return x !== i + 1; }) : d.options.days.concat(i + 1);
          if (next.length < 2 || next.length > 6) { err.textContent = next.length < 2 ? "Keep at least two running days." : "Keep at least one rest day."; return; }
          want.days = next; load();
        } }, n);
      }));
      var starts = [[o.today, "Today"], [addDays(o.today, 1), "Tomorrow"], [monday, "Mon, " + dayText(monday)]].filter(function (x, i, all) { return i < 2 ? x[0] !== monday : true; });
      body.textContent = "";
      add(body, [
        h("p", { class: "cs-sub" }, (d.continues ? "The next weeks, built on " + first + "'s last ones. Nothing" : "A first draft from " + first + "'s answers and recent runs. Nothing") + " is sent: you check it, change it, and publish."),
        stop.length ? h("section", { class: "cpd-sec is-stop" }, h("h3", null, "Clear this up first"), h("ul", null, stop.map(function (x) { return h("li", null, h("b", null, readable(x.text)), x.effect ? " " + readable(x.effect) : null); })),
          stop.some(function (x) { return x.key === "limits"; }) ? null : h("label", { class: "cpd-clear" }, h("input", { type: "checkbox", checked: isClear(stop), onchange: function (e) { stop.forEach(function (x) { cleared[x.key + "|" + x.text] = e.target.checked; }); paintSave(); } }),
            h("span", null, "I have talked to " + first + " about this, and they can start this plan."))) : null,
        h("div", { class: "cpd-opts" }, choice("Weeks", want.weeks, [[1, "1 week"], [2, "2 weeks"], [3, "3 weeks"], [4, "4 weeks"]], function (v) { want.weeks = Number(v); }),
          choice("Starts", want.startOn, starts, function (v) { want.startOn = v; }),
          choice("Strength", want.strength, [[0, "None"], [1, "1 a week"], [2, "2 a week"]], function (v) { want.strength = Number(v); }),
          choice("Equipment", d.options.equipment, [["none", "None, at home"], ["dumbbells", "Dumbbells"], ["gym", "Gym"]], function (v) { want.equipment = v; })),
        h("div", { class: "cpd-field" }, h("span", null, "Running days"), days),
        d.season_offer && o.onSeason ? h("section", { class: "cpd-sec" }, h("h3", null, "No season plan yet"),
          h("p", { class: "cs-sub" }, first + " races on " + dayText(d.season_offer.race_date) + ", " + d.season_offer.weeks + " weeks away. Set the phases up to race day, and each draft follows them. " + first + " sees the phases once you save them."),
          h("button", { type: "button", class: "cs-btn", onclick: function () { var offer = d.season_offer; close(); o.onSeason(offer, function () { open(o); }); } }, "Plan the season")) : null,
        list("Worth a look", other),
        list("Ask " + first, d.missing),
        d.ask ? messageBox(d.ask, first, "Write their answers in the consultation, under Assessment. The next draft reads them.") : null,
        list("Why it looks like this", d.reasons),
        Object.keys(want.swaps).some(function (k) { return want.swaps[k] === "skip"; }) ? h("p", { class: "cs-sub" }, "Some workouts are left out. ", h("button", { type: "button", class: "cs-btn cs-btn-sm", onclick: function () { Object.keys(want.swaps).forEach(function (k) { if (want.swaps[k] === "skip") delete want.swaps[k]; }); load(); } }, "Put them back")) : null,
        d.weeks.map(function (w, i) {
          return h("section", { class: "cpd-week" }, h("h3", null, "Week " + (i + 1) + " · from " + dayText(w.start), h("span", null, w.phase_label + (w.lighter ? ", lighter" : "") + (w.minutes ? " · " + hours(w.minutes) + " of running" : ""))),
            w.sessions.length ? w.sessions.map(function (s) {
              return h("div", { class: "cpd-row is-" + s.kind }, h("b", null, s.day), h("div", null, h("span", { class: "cpd-title" }, s.title + (s.minutes ? " · " + s.minutes + " min" : "")), h("span", { class: "cst-sub" }, s.detail)), pick(s));
            }) : h("p", { class: "cs-sub" }, "Nothing this week."));
        })]);
      var count = d.weeks.reduce(function (n, w) { return n + w.sessions.length; }, 0);
      foot.textContent = "";
      add(foot, [h("span", { class: "cs-sub" }, first + " cannot see drafts."), h("button", { type: "button", class: "cs-btn cs-btn-primary", disabled: !count, onclick: function () { save(); } }, "Save " + count + (count === 1 ? " draft" : " drafts"))]);
      paintSave();
    }
    /* Each answer belongs to the exact warning that was on screen: a new pain report asks again. */
    function isClear(stop) { return stop.every(function (x) { return x.key !== "limits" && cleared[x.key + "|" + x.text]; }); }
    function stops() { return draft.flags.filter(function (x) { return x.level === "stop"; }); }
    function paintSave() {
      var b = foot.querySelector(".cs-btn-primary"), n = foot.querySelector(".cs-sub"), ok = isClear(stops());
      if (b) b.disabled = !ok || !draft.weeks.some(function (w) { return w.sessions.length; });
      if (n) n.textContent = ok ? first + " cannot see drafts." : "Clear up the warning first, then save.";
    }
    async function save(how) {
      if (saving) return;
      saving = true; err.textContent = "";
      var button = foot.querySelector(".cs-btn-primary");
      if (button) { button.disabled = true; button.textContent = "Saving…"; }
      var r = await send(Object.assign({ cleared: stops().map(function (x) { return x.key; }) }, how || {})), b = r.body || {};
      saving = false;
      if (b.needs_clearance) { cleared = {}; await load(); err.textContent = b.error; return; } // something new was reported meanwhile
      if (b.needs_confirm) {
        foot.textContent = "";
        var old = b.draft_count || 0, kept = Math.max(0, b.existing_count - old), many = function (n, w) { return n + " " + w + (n === 1 ? "" : "s"); };
        add(foot, [h("span", null, old ? "These weeks already have " + many(old, "unpublished draft") + (kept ? " and published workouts" : "") + ". Replacing removes the drafts and your changes to them. Published workouts stay."
          : many(b.existing_count, "workout") + (b.existing_count === 1 ? " is" : " are") + " already in these weeks. The drafts would be added next to them."),
          h("button", { type: "button", class: "cs-btn", onclick: show }, "Back"), h("button", { type: "button", class: "cs-btn" + (old ? "" : " cs-btn-primary"), onclick: function () { save({ confirm_append: true }); } }, old ? "Keep both" : "Add them anyway"),
          old ? h("button", { type: "button", class: "cs-btn cs-btn-primary", onclick: function () { save({ replace_drafts: true }); } }, "Replace drafts") : null]);
        return;
      }
      if (!r.ok) { show(); err.textContent = b.error || "The drafts could not be saved. Look at the calendar before you try again."; return; }
      var start = draft.weeks[0].start;
      close();
      if (o.toast) o.toast(b.created + " drafts saved." + (b.failed || b.skipped_full ? " " + (b.failed + b.skipped_full) + " could not be saved." : "") + " Check them, then publish.", b.failed || b.skipped_full ? "error" : undefined);
      if (o.onSaved) o.onSaved(start);
    }
    load();
  }
  function review(o) {
    var first = String(o.athleteName || "this athlete").split(" ")[0], busy = false, changed = null;
    var body = h("div", { class: "cpd-body" }, h("p", { class: "cs-sub", role: "status" }, "Reading " + first + "'s week…")), err = h("p", { class: "cs-error", role: "alert" });
    var title = "Review " + first + "'s week";
    var overlay = h("div", { class: "cst-overlay", role: "dialog", "aria-modal": "true", "aria-label": title, onclick: function (e) { if (e.target === overlay) close(); } },
      h("div", { class: "cst-dialog cpd" }, h("div", { class: "cst-dialog-head" }, h("h2", null, title), h("button", { class: "cs-btn cs-btn-ghost cs-btn-sm", type: "button", "aria-label": "Close", onclick: close }, "✕")), body, err));
    function close() { if (busy) return; overlay.remove(); doc.removeEventListener("keydown", onKey); if (changed && o.onChanged) o.onChanged(changed); }
    function onKey(e) { if (e.key === "Escape") close(); }
    doc.addEventListener("keydown", onKey);
    doc.body.appendChild(overlay);
    function card(c) {
      var state = h("span", { class: "cst-sub" }, c.workout ? (c.published ? first + " sees this change at once." : "Still a draft after this.") : "The details are written as text, so change them yourself.");
      var go = c.workout ? h("button", { type: "button", class: "cs-btn cs-btn-primary", onclick: async function () {
        if (busy) return;
        busy = true; err.textContent = ""; go.disabled = true; go.textContent = "Saving…";
        var r = await o.api("workout", { method: "PATCH", body: { athlete_id: o.athleteId, session_id: c.session_id, workout: c.workout, publish: false } });
        busy = false;
        if (!r.ok) { go.disabled = false; go.textContent = "Apply"; err.textContent = (r.body && r.body.error) || "The change was not saved."; return; }
        changed = changed || c.date; go.remove(); open.remove(); state.textContent = "✓ Changed";
      } }, "Apply") : null;
      var open = h("button", { type: "button", class: "cs-btn", onclick: function () { if (busy) return; close(); o.onOpen(c.date, c.session_id); } }, "Open workout");
      return h("div", { class: "cpd-change" }, h("b", null, new Date(c.date + "T00:00:00Z").toLocaleDateString("en", { weekday: "short", timeZone: "UTC" }) + ", " + dayText(c.date)),
        h("div", { class: "cpd-from" }, c.before), h("div", { class: "cpd-to" }, "→ " + c.after), h("p", null, c.reason), h("div", { class: "cpd-act" }, state, open, go));
    }
    (async function () {
      var r = await o.api("copy", { method: "POST", body: { athlete_id: o.athleteId, mode: "engine", review: true } });
      body.textContent = "";
      if (!r.ok || !r.body || !r.body.review) { err.textContent = (r.body && r.body.error) || "The week could not be read."; return; }
      var v = r.body.review;
      add(body, [h("section", { class: "cpd-sec" + (v.verdict === "pain" ? " is-stop" : "") }, h("h3", null, v.headline)),
        h("section", { class: "cpd-sec" }, h("h3", null, dayText(v.from) + " to " + dayText(v.to)), h("ul", null, v.facts.map(function (f) { return h("li", null, f); }))),
        v.trends && v.trends.length ? h("section", { class: "cpd-sec" }, h("h3", null, "Over four weeks"), h("ul", null, v.trends.map(function (f) { return h("li", null, f); }))) : null,
        v.next_empty && o.onDraft ? h("section", { class: "cpd-sec" }, h("h3", null, "Next 7 days"), h("button", { type: "button", class: "cs-btn cs-btn-primary", onclick: function () { close(); o.onDraft(); } }, "Draft the next week")) : null,
        v.note ? messageBox(v.note, first) : null,
        v.changes.length ? h("section", { class: "cpd-sec" }, h("h3", null, "Suggested changes"), v.changes.map(card)) : null,
        h("p", { class: "cs-sub" }, "These are suggestions from simple rules. You know " + first + " better. Nothing changes until you apply it.")]);
    })();
  }
  root.AthlevoPlanDraft = { open: open, review: review };
})(window);
