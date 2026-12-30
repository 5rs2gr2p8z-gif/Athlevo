/*
 * ═════════════════════════════════════════════
 *  Athlevo — Athlete side of the Assessment Report
 * ═════════════════════════════════════════════
 *
 *  One line on Home that opens the guided introduction (js/athleteIntro.js). It shows for newly coached
 *  athletes until they finish it, and again when a coach PUBLISHES an assessment they have not opened.
 *  After that it lives in the You tab. The full report (js/assessmentView.js) is one tap further in.
 *  The report is read through the server (GET athlete_assessment), which strips everything that is coach-only.
 *  Nothing is drawn, and nothing is requested twice, until the athlete is signed in.
 */
(function () {
  "use strict";

  var STYLE_ID = "athlevo-athlete-assessment-css";
  var CSS = [
    ".aa-card{display:flex;align-items:center;gap:14px;width:100%;margin:22px 0 0;padding:16px 0;border:solid var(--home-line,#dcdce0);border-width:1px 0;text-align:left;cursor:pointer;color:var(--ink,#141416);font:inherit;background:none}",
    ".aa-card span{flex:1;min-width:0}.aa-card small{display:block;font-size:14px;line-height:1.4;color:var(--home-2,#5f6066)}.aa-card b{display:block;margin-bottom:2px;font-size:17px;font-weight:600;letter-spacing:-.01em}",
    ".aa-card i{flex:none;width:7px;height:7px;border:solid currentColor;border-width:1.8px 1.8px 0 0;transform:rotate(45deg);opacity:.6}",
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

  async function fetchReport(id, intro) {
    var client = typeof supabaseClient !== "undefined" ? supabaseClient : null;
    if (!client) return null;
    var session = null;
    try { session = (await client.auth.getSession()).data.session; } catch (e) {}
    if (!session || !session.access_token) return null;
    var url = "/api/providers?action=athlete_assessment" + (id ? "&id=" + encodeURIComponent(id) : "") + (intro ? "&intro=1" : "");
    try {
      var res = await fetch(url, { headers: { Authorization: "Bearer " + session.access_token } });
      if (!res.ok) return null;
      return await res.json();
    } catch (e) { return null; }
  }

  function seenKey(report) { return "athlevo.assessment.seen." + (report && report.id || ""); }
  function wasSeen(report) { try { return localStorage.getItem(seenKey(report)) === "1"; } catch (e) { return true; } }
  function markSeen(report) { try { localStorage.setItem(seenKey(report), "1"); } catch (e) {} }

  // The introduction is remembered on this device: how far they got, and that they finished it.
  function mark(key, value) { try { if (value === undefined) return localStorage.getItem("athlevo.intro." + key); localStorage.setItem("athlevo.intro." + key, value); } catch (e) {} return null; }
  function introOf(r) { return (r && r.intro) || {}; }
  function wanted(r) {
    if (!r) return null;
    if (r.assessment && !wasSeen(r.assessment)) return "assessment";
    return introOf(r).coach && introOf(r).is_coached && introOf(r).is_new && mark("done") !== "1" ? "intro" : tourWanted(r) ? "tour" : null;
  }
  // The tour follows the introduction, for newly coached athletes. Everyone can start it from the settings.
  function tourWanted(r) {
    var T = window.AthlevoAppTour;
    return Boolean(T && introOf(r).coach && introOf(r).is_coached && introOf(r).is_new && !T.isDone());
  }
  function openTour(fromStart) {
    var host = document.getElementById("homeAssessment");
    if (window.AthlevoAppTour) window.AthlevoAppTour.start({ fromStart: fromStart, onClose: function () { if (host) renderCard(host); } });
  }

  function renderCard(host) {
    var r = state.report, why = wanted(r), row = document.getElementById("youIntroRow");
    if (row) row.hidden = !(r && (r.assessment || (introOf(r).coach && introOf(r).is_coached)));
    if (!why) { host.hidden = true; host.innerHTML = ""; return; }
    var a = r.assessment, started = Number(mark("step")) > 0;
    host.hidden = false;
    host.innerHTML = '<button type="button" class="aa-card" data-aa-open aria-haspopup="dialog"><span><b>' + (why === "tour" ? (window.AthlevoAppTour.isStarted() ? "Continue the app tour" : "See how Athlevo works") : why === "assessment" ? "Your assessment is ready" : started ? "Continue your introduction" : "Meet your coach and your plan") + "</b><small>" +
      (why === "assessment" ? "Prepared by your coach" + (a.published_at ? ", " + esc(fmtDate(a.published_at)) : "") : why === "tour" ? "A short tour with a practice report" : "Your goal, your starting point and your first week") + '</small></span><i aria-hidden="true"></i></button>';
  }

  function openIntro(fromStart) {
    var I = window.AthlevoAthleteIntro, r = state.report, host = document.getElementById("homeAssessment");
    if (!r || document.getElementById("athleteIntro")) return;
    if (!I) { if (r.assessment) openReport(r.assessment); return; }
    var fresh = wanted(r) === "assessment";
    if (r.assessment) markSeen(r.assessment);
    track("athlete_intro_opened", { has_assessment: Boolean(r.assessment) });
    I.open(r, {
      step: fromStart || fresh || mark("done") === "1" ? 0 : Number(mark("step")) || 0,
      onStep: function (n) { mark("step", String(n)); },
      onClose: function () { if (host) renderCard(host); },
      onFinish: function () { mark("done", "1"); track("athlete_intro_finished", { has_assessment: Boolean(r.assessment) }); if (host) renderCard(host); if (tourWanted(r)) openTour(false); },
      openReport: function () { openReport(r.assessment); }
    });
  }
  function track(name, props) { try { window.AthlevoProductAnalytics.trackAthlevoEvent(name, props); } catch (e) {} }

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
      var res = await fetchReport(null, true);
      state.report = res && (res.assessment || (introOf(res).coach && introOf(res).is_coached)) ? res : null;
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
      if (ev.target.closest("[data-aa-open]")) { if (wanted(state.report) === "tour") openTour(false); else openIntro(false); }
    });
    refresh();
    document.addEventListener("visibilitychange", function () { if (!document.hidden) refresh(); });
    if (typeof supabaseClient !== "undefined" && supabaseClient.auth && typeof supabaseClient.auth.onAuthStateChange === "function") {
      supabaseClient.auth.onAuthStateChange(function (event) { if (event === "SIGNED_IN") refresh(); });
    }
  }

  window.AthlevoAthleteAssessment = { refresh: refresh, init: init, openIntro: function () { openIntro(true); } };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
