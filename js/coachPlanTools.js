/*
 * ═════════════════════════════════════════════
 *  Athlevo — Coach plan tools (UI)
 * ═════════════════════════════════════════════
 *
 *  Duplicate one workout onto other days and/or other athletes, and copy a whole training week
 *  onto later weeks and/or other athletes. Copies are always saved as DRAFTS: the coach reviews
 *  them, then publishes. The host (js/coachMode.js) supplies the network call and the athlete list.
 *
 *    AthlevoCoachPlanTools.openDuplicate({ api, athleteId, session, today, athletes, onDone })
 *    AthlevoCoachPlanTools.openCopyWeek({ api, athleteId, weekStart, weekLabel, today, athletes, onDone })
 *
 *    api(action, { method, body }) → Promise<{ ok, status, body }>   (action: "copy")
 *    athletes: [{ id, name }]  other athletes this coach may edit
 */
(function (root) {
  "use strict";

  var STYLE_ID = "athlevo-coach-plan-tools-css";
  var CSS = [
    ".cpt-body{display:grid;gap:16px;padding:4px 2px 2px}",
    ".cpt-sec{display:grid;gap:8px}",
    ".cpt-h{font-size:12px;letter-spacing:.05em;text-transform:uppercase;font-weight:700;color:var(--muted,#6b7280)}",
    ".cpt-chips{display:flex;flex-wrap:wrap;gap:8px}",
    ".cpt-chip{min-height:44px;padding:0 14px;border:1px solid var(--border,rgba(0,0,0,.15));border-radius:999px;background:transparent;color:inherit;font:inherit;font-weight:600;font-size:14px;cursor:pointer}",
    ".cpt-chip[aria-pressed=true]{background:var(--ink,#111);border-color:var(--ink,#111);color:var(--bg,#fff)}",
    ".cpt-chip:disabled{opacity:.4;cursor:default}",
    ".cpt-list{display:grid;gap:2px;max-height:210px;overflow:auto;border:1px solid var(--border,rgba(0,0,0,.1));border-radius:12px;padding:4px}",
    ".cpt-row{display:flex;align-items:center;gap:10px;min-height:44px;padding:0 8px;font-size:15px;cursor:pointer}",
    ".cpt-row input{width:20px;height:20px}",
    ".cpt-note{font-size:13px;color:var(--muted,#6b7280);line-height:1.4}",
    ".cpt-error{font-size:14px;color:var(--red,#C0272D);min-height:18px}",
    ".cpt-actions{display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap}"
  ].join("");

  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function ensureStyle() {
    if (!root.document || root.document.getElementById(STYLE_ID)) return;
    var el = root.document.createElement("style");
    el.id = STYLE_ID;
    el.textContent = CSS;
    root.document.head.appendChild(el);
  }

  function addDays(key, n) {
    var d = new Date(key + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }

  function mondayOf(key) {
    var d = new Date(key + "T00:00:00Z");
    return addDays(key, -((d.getUTCDay() + 6) % 7));
  }

  function dayLabel(key) {
    var d = new Date(key + "T00:00:00Z");
    return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  }

  function weekLabel(startKey) {
    var s = new Date(startKey + "T00:00:00Z");
    var e = new Date(addDays(startKey, 6) + "T00:00:00Z");
    var o = { month: "short", day: "numeric", timeZone: "UTC" };
    return s.toLocaleDateString("en-US", o) + " – " + e.toLocaleDateString("en-US", o);
  }

  function shell(title, bodyHtml, actionLabel) {
    ensureStyle();
    var overlay = root.document.createElement("div");
    overlay.className = "cm-workout-overlay";
    overlay.innerHTML = '<div class="cm-workout-dialog" role="dialog" aria-modal="true" aria-label="' + esc(title) + '">' +
      '<div class="cm-workout-dialog-head"><h2>' + esc(title) + '</h2><button type="button" class="cm-dialog-close" aria-label="Close">×</button></div>' +
      '<div class="cpt-body">' + bodyHtml + '<div class="cpt-error" id="cptError" role="alert"></div>' +
      '<div class="cpt-actions"><button type="button" class="cm-week-btn cm-dialog-close">Cancel</button><button type="button" class="cm-week-btn cm-week-btn--primary" id="cptGo">' + esc(actionLabel) + '</button></div></div></div>';
    root.document.body.appendChild(overlay);
    var prev = root.document.body.style.overflow;
    root.document.body.style.overflow = "hidden";
    function close() {
      root.document.removeEventListener("keydown", onKey);
      root.document.body.style.overflow = prev;
      overlay.remove();
    }
    function onKey(e) { if (e.key === "Escape") close(); }
    root.document.addEventListener("keydown", onKey);
    overlay.addEventListener("click", function (e) { if (e.target === overlay) close(); });
    overlay.querySelectorAll(".cm-dialog-close").forEach(function (b) { b.addEventListener("click", close); });
    return { overlay: overlay, close: close, error: overlay.querySelector("#cptError"), go: overlay.querySelector("#cptGo") };
  }

  function athleteSection(athletes, selfLabel) {
    var others = (athletes || []).filter(function (a) { return a && a.id; });
    var html = '<div class="cpt-sec"><div class="cpt-h">Copy to</div><div class="cpt-list">' +
      '<label class="cpt-row"><input type="checkbox" data-self checked><span>' + esc(selfLabel) + '</span></label>' +
      others.map(function (a) { return '<label class="cpt-row"><input type="checkbox" data-athlete="' + esc(a.id) + '"><span>' + esc(a.name || "Athlete") + '</span></label>'; }).join("") +
      '</div></div>';
    return html;
  }

  function readTargets(overlay, selfId) {
    var ids = [];
    var self = overlay.querySelector("[data-self]");
    // With no other athletes there is no checkbox: the copy goes to this athlete.
    if (!self || self.checked) ids.push(selfId);
    overlay.querySelectorAll("[data-athlete]").forEach(function (cb) { if (cb.checked) ids.push(cb.getAttribute("data-athlete")); });
    return ids;
  }

  function describeResult(res) {
    var b = res.body || {};
    var n = Number(b.created) || 0;
    var parts = [n + (n === 1 ? " workout copied" : " workouts copied") + " as drafts"];
    if (b.skipped_past) parts.push(b.skipped_past + " skipped (dates already passed)");
    if (b.skipped_full) parts.push(b.skipped_full + " skipped (day full)");
    if (b.failed) parts.push(b.failed + " could not be copied");
    return parts.join(" · ") + (n ? ". Publish when you are ready." : ".");
  }

  function send(ctx, dlg, body) {
    dlg.error.textContent = "";
    dlg.go.disabled = true;
    var label = dlg.go.textContent;
    dlg.go.textContent = "Copying…";
    function run(confirm) {
      var payload = Object.assign({}, body);
      if (confirm) payload.confirm_append = true;
      return ctx.api("copy", { method: "POST", body: payload }).then(function (res) {
        if (res.status === 409 && res.body && res.body.needs_confirm) {
          dlg.go.disabled = false;
          dlg.go.textContent = "Add alongside";
          dlg.error.textContent = res.body.error;
          dlg.go.onclick = function () { dlg.go.disabled = true; dlg.go.textContent = "Copying…"; run(true); };
          return;
        }
        if (!res.ok) {
          dlg.error.textContent = (res.body && res.body.error) || "The copy could not be completed.";
          dlg.go.disabled = false;
          dlg.go.textContent = label;
          dlg.go.onclick = go;
          return;
        }
        dlg.close();
        if (typeof root.toast === "function") root.toast(describeResult(res));
        if (typeof ctx.onDone === "function") ctx.onDone(res.body || {});
      });
    }
    function go() { send(ctx, dlg, body); }
    dlg.go.onclick = go;
    return run(false);
  }

  function openDuplicate(ctx) {
    if (!ctx || !ctx.session || !ctx.athleteId) return;
    var today = ctx.today || new Date().toISOString().slice(0, 10);
    var src = ctx.session.date || today;
    var days = [];
    for (var i = 0; i < 14; i += 1) days.push(addDays(today, i));
    var sameNextWeek = addDays(src, 7);
    var chips = days.map(function (d) { return '<button type="button" class="cpt-chip" data-date="' + d + '" aria-pressed="false">' + esc(dayLabel(d)) + '</button>'; }).join("");
    var quick = (sameNextWeek >= today ? '<button type="button" class="cpt-chip" data-quick="' + sameNextWeek + '" aria-pressed="false">Same day next week</button>' : '') +
      '<button type="button" class="cpt-chip" data-quick="' + addDays(src, 1) + '" aria-pressed="false">The next day</button>';
    var dlg = shell("Duplicate workout",
      '<div class="cpt-note">' + esc(ctx.session.title || "Workout") + ' will be copied as a draft. You can edit it before publishing.</div>' +
      '<div class="cpt-sec"><div class="cpt-h">Quick picks</div><div class="cpt-chips" id="cptQuick">' + quick + '</div></div>' +
      '<div class="cpt-sec"><div class="cpt-h">Or choose days</div><div class="cpt-chips" id="cptDays">' + chips + '</div></div>' +
      ((ctx.athletes && ctx.athletes.length) ? athleteSection(ctx.athletes, "This athlete") : ""),
      "Duplicate");
    var chosen = {};
    function toggle(btn, key) {
      if (!key || key < today) return;
      chosen[key] = !chosen[key];
      dlg.overlay.querySelectorAll('[data-date="' + key + '"],[data-quick="' + key + '"]').forEach(function (b) { b.setAttribute("aria-pressed", String(chosen[key])); });
    }
    dlg.overlay.addEventListener("click", function (e) {
      var b = e.target.closest && e.target.closest("button.cpt-chip");
      if (!b) return;
      toggle(b, b.getAttribute("data-date") || b.getAttribute("data-quick"));
    });
    dlg.go.onclick = function () {
      var dates = Object.keys(chosen).filter(function (k) { return chosen[k]; }).sort();
      var targets = readTargets(dlg.overlay, ctx.athleteId);
      if (!dates.length) { dlg.error.textContent = "Pick at least one day."; return; }
      if (!targets.length) { dlg.error.textContent = "Pick at least one athlete."; return; }
      send(ctx, dlg, { mode: "workout", athlete_id: ctx.athleteId, session_id: ctx.session.id, target_dates: dates, target_athlete_ids: targets });
    };
  }

  function openCopyWeek(ctx) {
    if (!ctx || !ctx.weekStart || !ctx.athleteId) return;
    var today = ctx.today || new Date().toISOString().slice(0, 10);
    var thisMonday = mondayOf(today);
    var first = addDays(ctx.weekStart, 7);
    var options = [];
    for (var i = 0; i < 8; i += 1) {
      var w = addDays(ctx.weekStart, 7 * (i + 1));
      if (w >= thisMonday) options.push(w);
    }
    var chips = options.slice(0, 8).map(function (w, n) {
      return '<button type="button" class="cpt-chip" data-week="' + w + '" aria-pressed="' + (n === 0) + '">' + esc(weekLabel(w)) + '</button>';
    }).join("");
    var dlg = shell("Copy week",
      '<div class="cpt-note">Copies ' + esc(ctx.weekLabel || weekLabel(ctx.weekStart)) + ' day for day, including strength workouts. Copies are saved as drafts. Days already passed are skipped.</div>' +
      '<div class="cpt-sec"><div class="cpt-h">Copy onto</div><div class="cpt-chips" id="cptWeeks">' + chips + '</div>' +
      '<div class="cpt-note">Tap several weeks to repeat the week.</div></div>' +
      ((ctx.athletes && ctx.athletes.length) ? athleteSection(ctx.athletes, "This athlete") : ""),
      "Copy week");
    var chosen = {};
    if (options.length) chosen[options[0]] = true;
    dlg.overlay.querySelector("#cptWeeks").addEventListener("click", function (e) {
      var b = e.target.closest && e.target.closest("button[data-week]");
      if (!b) return;
      var k = b.getAttribute("data-week");
      chosen[k] = !chosen[k];
      b.setAttribute("aria-pressed", String(chosen[k]));
    });
    dlg.go.onclick = function () {
      var weeks = Object.keys(chosen).filter(function (k) { return chosen[k]; }).sort();
      var targets = readTargets(dlg.overlay, ctx.athleteId);
      if (!weeks.length) { dlg.error.textContent = "Pick at least one week."; return; }
      if (!targets.length) { dlg.error.textContent = "Pick at least one athlete."; return; }
      send(ctx, dlg, { mode: "week", athlete_id: ctx.athleteId, source_week_start: ctx.weekStart, target_week_starts: weeks, target_athlete_ids: targets });
    };
    void first;
  }

  root.AthlevoCoachPlanTools = { openDuplicate: openDuplicate, openCopyWeek: openCopyWeek };
})(typeof window !== "undefined" ? window : globalThis);
