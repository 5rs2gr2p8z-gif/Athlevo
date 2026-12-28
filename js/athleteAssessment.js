/*
 * ═════════════════════════════════════════════
 *  Athlevo — Athlete side of the Assessment Report
 * ═════════════════════════════════════════════
 *
 *  A card on Home that appears only once a coach has PUBLISHED an assessment for this athlete.
 *  Tap it to open the full report (js/assessmentView.js) as a full-screen sheet.
 *  The report is read through the server (GET athlete_assessment), which strips everything that is coach-only.
 *  Nothing is drawn, and nothing is requested twice, until the athlete is signed in.
 */
(function () {
  "use strict";

  var STYLE_ID = "athlevo-athlete-assessment-css";
  var CSS = [
    ".aa-card{display:block;width:100%;margin:14px 0 0;padding:18px 18px 16px;border-radius:20px;border:0;text-align:left;cursor:pointer;color:#fff;font:inherit;",
    "background:linear-gradient(160deg,#16181d,#2a2e36)}",
    ".aa-eyebrow{font-size:11px;letter-spacing:.14em;text-transform:uppercase;font-weight:700;opacity:.7}",
    ".aa-title{margin:8px 0 4px;font-family:var(--serif,Georgia,serif);font-size:24px;line-height:1.15;font-weight:500}",
    ".aa-sub{margin:0;font-size:14px;opacity:.8;line-height:1.4}",
    ".aa-go{margin-top:14px;display:inline-block;font-size:14px;font-weight:700}",
    ".aa-new{display:inline-block;margin-left:8px;padding:2px 8px;border-radius:999px;background:#fff;color:#16181d;font-size:11px;font-weight:700;letter-spacing:.04em;vertical-align:2px}",
    ".aa-sheet{position:fixed;inset:0;z-index:1300;background:var(--bg,#f7f7f5);overflow:auto;-webkit-overflow-scrolling:touch}",
    ".aa-sheet-in{max-width:820px;margin:0 auto;padding:calc(env(safe-area-inset-top,0px) + 12px) 14px 90px}",
    ".aa-close{min-height:44px;padding:0 18px;margin:0 0 10px;border-radius:12px;border:1px solid var(--border,rgba(20,22,26,.18));background:transparent;color:inherit;font:inherit;font-weight:600;cursor:pointer}",
    ".aa-hist{display:grid;gap:8px;margin-top:6px}.aa-hist button{min-height:44px;text-align:left;padding:10px 14px;border-radius:12px;border:1px solid var(--border,rgba(20,22,26,.12));background:var(--card,#fff);color:inherit;font:inherit;cursor:pointer}"
  ].join("");

  var state = { report: null, history: [], loaded: false, busy: false };

  function esc(v) { return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var el = document.createElement("style"); el.id = STYLE_ID; el.textContent = CSS; document.head.appendChild(el);
  }
  function fmtDate(v) {
    if (!v) return "";
    var d = new Date(String(v).slice(0, 10) + "T00:00:00Z");
    return isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  }

  async function fetchReport(id) {
    var client = typeof supabaseClient !== "undefined" ? supabaseClient : null;
    if (!client) return null;
    var session = null;
    try { session = (await client.auth.getSession()).data.session; } catch (e) {}
    if (!session || !session.access_token) return null;
    var url = "/api/providers?action=athlete_assessment" + (id ? "&id=" + encodeURIComponent(id) : "");
    try {
      var res = await fetch(url, { headers: { Authorization: "Bearer " + session.access_token } });
      if (!res.ok) return null;
      return await res.json();
    } catch (e) { return null; }
  }

  function seenKey(report) { return "athlevo.assessment.seen." + (report && report.id || ""); }
  function wasSeen(report) { try { return localStorage.getItem(seenKey(report)) === "1"; } catch (e) { return true; } }
  function markSeen(report) { try { localStorage.setItem(seenKey(report), "1"); } catch (e) {} }

  function renderCard(host) {
    var r = state.report;
    if (!r || !r.assessment) { host.hidden = true; host.innerHTML = ""; return; }
    var a = r.assessment;
    host.hidden = false;
    host.innerHTML = '<button type="button" class="aa-card" data-aa-open>' +
      '<div class="aa-eyebrow">Athlevo</div><h2 class="aa-title">Your Athlete Assessment' + (wasSeen(a) ? '' : '<span class="aa-new">New</span>') + '</h2>' +
      '<p class="aa-sub">Prepared by your coach' + (a.published_at ? ' · ' + esc(fmtDate(a.published_at)) : '') + (a.version_no > 1 ? ' · Version ' + esc(a.version_no) : '') + '</p>' +
      '<span class="aa-go">Open your report ›</span></button>';
  }

  function openReport(a, opts) {
    var V = window.AthlevoAssessmentView;
    if (!V || !a) return;
    var sheet = document.createElement("div");
    sheet.className = "aa-sheet"; sheet.setAttribute("role", "dialog"); sheet.setAttribute("aria-modal", "true"); sheet.setAttribute("aria-label", "Athlete assessment");
    var history = (state.history || []).filter(function (h) { return String(h.id) !== String(a.id); });
    sheet.innerHTML = '<div class="aa-sheet-in"><button type="button" class="aa-close" data-aa-close>Close</button>' +
      V.html({ sections: a.sections || [], score: a.score, engine: a.engine, progress: a.progress, coach_name: a.coach_name, version_no: a.version_no, is_baseline: a.is_baseline, published_at: a.published_at }, { athleteName: opts && opts.name }) +
      (history.length ? '<section class="asr asr-card" style="margin-top:14px"><h2 class="asr-h">Earlier versions</h2><div class="aa-hist">' + history.map(function (h) {
        return '<button type="button" data-aa-version="' + esc(h.id) + '">Version ' + esc(h.version_no) + (h.is_baseline ? ' · Baseline' : '') + ' · ' + esc(fmtDate(h.published_at)) + '</button>';
      }).join("") + '</div></section>' : '') + '</div>';
    sheet.addEventListener("click", async function (ev) {
      if (ev.target.closest("[data-aa-close]")) { sheet.remove(); return; }
      var v = ev.target.closest("[data-aa-version]");
      if (v) {
        var res = await fetchReport(v.getAttribute("data-aa-version"));
        if (res && res.assessment) { sheet.remove(); openReport(res.assessment, opts); }
      }
    });
    document.body.appendChild(sheet);
    sheet.scrollTop = 0;
    markSeen(a);
    var host = document.getElementById("homeAssessment");
    if (host) renderCard(host);
  }

  async function refresh() {
    var host = document.getElementById("homeAssessment");
    if (!host || state.busy) return;
    state.busy = true;
    try {
      var res = await fetchReport(null);
      state.report = res && res.assessment ? res : null;
      state.history = (res && res.versions) || [];
      state.loaded = true;
      if (window.AthlevoAssessmentView) ensureStyle();
      renderCard(host);
    } finally { state.busy = false; }
  }

  function init() {
    var host = document.getElementById("homeAssessment");
    if (!host || host._aaBound) return;
    host._aaBound = true;
    ensureStyle();
    if (window.AthlevoAssessmentView) window.AthlevoAssessmentView.ensureStyle();
    host.addEventListener("click", function (ev) {
      if (ev.target.closest("[data-aa-open]") && state.report) openReport(state.report.assessment, { name: null });
    });
    refresh();
    document.addEventListener("visibilitychange", function () { if (!document.hidden) refresh(); });
    if (typeof supabaseClient !== "undefined" && supabaseClient.auth && typeof supabaseClient.auth.onAuthStateChange === "function") {
      supabaseClient.auth.onAuthStateChange(function (event) { if (event === "SIGNED_IN") refresh(); });
    }
  }

  window.AthlevoAthleteAssessment = { refresh: refresh, init: init };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
