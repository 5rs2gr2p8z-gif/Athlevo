/*
 * Coach Studio notification bell: new athletes, onboarding finished, free trials, athlete
 * messages and workout reports for the athletes this coach is assigned to (founders also see
 * every new sign-up). The list comes from the server, which already checked who may see what.
 *
 * window.AthlevoStudioNotifications.start({ token, go })   called once by js/coachStudio.js boot()
 *
 * Works without push (the bell and its count update every minute and when the tab comes back),
 * and offers to turn on browser alerts for this computer or phone. Opening an athlete or a
 * conversation marks its notifications read. No message text or training details are shown.
 */
(function (global) {
  "use strict";
  var doc = global.document;
  var POLL_MS = 60000;
  var s = { token: null, items: [], unread: 0, started: false, open: false, pushState: null };

  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  async function api(action, body, query) {
    var t = await s.token();
    if (!t) throw new Error("signed_out");
    var r = await fetch("/api/providers?action=" + action + (query || ""), {
      method: body ? "POST" : "GET", cache: "no-store",
      headers: Object.assign({ Authorization: "Bearer " + t }, body ? { "Content-Type": "application/json" } : {}),
      body: body ? JSON.stringify(body) : undefined
    });
    var data = await r.json().catch(function () { return {}; });
    if (!r.ok) throw new Error(data.error || "request_failed");
    return data;
  }
  function host() { return doc.getElementById("cs-notif"); }
  function when(iso) {
    try { return new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); }
    catch (e) { return ""; }
  }
  function render() {
    var h = host();
    if (!h) return;
    var badge = s.unread ? '<span class="cs-notif-badge">' + (s.unread > 9 ? "9+" : s.unread) + "</span>" : "";
    var label = s.unread ? "Notifications, " + s.unread + " unread" : "Notifications";
    var list = s.items.length ? s.items.map(function (n) {
      return '<a class="cs-notif-item' + (n.read_at ? "" : " is-unread") + '" href="' + esc(n.url) + '" data-id="' + esc(n.id) + '">' +
        "<b>" + esc(n.title) + "</b><span>" + esc(n.body) + "</span><small>" + esc(when(n.created_at)) + "</small></a>";
    }).join("") : '<p class="cs-notif-empty">No notifications yet.</p>';
    var pushRow = s.pushState === "off"
      ? '<button type="button" class="cs-btn cs-btn-sm" data-notif-push>Turn on alerts on this device</button>'
      : s.pushState === "denied" ? '<span class="cs-notif-hint">Alerts are blocked in this browser\u2019s settings.</span>'
      : s.pushState === "needs-install" ? '<span class="cs-notif-hint">On iPhone, add Athlevo to the Home Screen to get alerts.</span>' : "";
    h.innerHTML =
      '<button type="button" class="cs-notif-bell" aria-haspopup="true" aria-expanded="' + (s.open ? "true" : "false") + '" aria-label="' + esc(label) + '" data-notif-toggle>' +
        '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M12 22a2.5 2.5 0 0 0 2.45-2h-4.9A2.5 2.5 0 0 0 12 22Zm7-6V11a7 7 0 0 0-5.5-6.84V3.5a1.5 1.5 0 0 0-3 0v.66A7 7 0 0 0 5 11v5l-2 2v1h18v-1l-2-2Z"/></svg>' + badge +
      "</button>" +
      '<div class="cs-notif-panel"' + (s.open ? "" : " hidden") + ' role="region" aria-label="Notifications">' +
        '<div class="cs-notif-head"><b>Notifications</b>' + (s.unread ? '<button type="button" class="cs-link" data-notif-all>Mark all read</button>' : "") + "</div>" +
        (pushRow ? '<div class="cs-notif-push">' + pushRow + "</div>" : "") +
        '<div class="cs-notif-list">' + list + "</div></div>";
  }
  async function refresh() {
    try {
      var d = await api("notifications", null, "&app=studio&limit=30");
      s.items = d.items || []; s.unread = d.unread || 0;
      render();
    } catch (e) { /* keep what is shown */ }
  }
  async function markRead(body) {
    try { await api("notifications_read", Object.assign({ app: "studio" }, body)); } catch (e) {}
    refresh();
  }
  // Opening an athlete or their conversation clears what it is about.
  function onRoute() {
    var parts = String(global.location.hash || "").replace(/^#\/?/, "").split("/");
    var id = parts[1];
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return;
    var kinds = parts[0] === "messages" ? ["athlete_message"]
      : parts[0] === "athlete" ? ["athlete_registered", "onboarding_completed", "trial_started", "workout_report"] : null;
    if (!kinds) return;
    if (s.items.some(function (n) { return !n.read_at && n.athlete_id === id && kinds.indexOf(n.kind) >= 0; })) {
      markRead({ kinds: kinds, athlete_id: id });
    }
  }
  function openUrl(url) {
    if (typeof url !== "string" || url.indexOf("/athlevo-coach-studio") !== 0) return;
    var hash = url.slice(url.indexOf("#"));
    if (url.indexOf("#") >= 0 && global.location.pathname.indexOf("/athlevo-coach-studio") === 0) global.location.hash = hash;
    else global.location.href = url;
  }
  function wire() {
    var h = host();
    if (!h || h._wired) return;
    h._wired = true;
    h.addEventListener("click", async function (e) {
      var t = e.target;
      if (t.closest("[data-notif-toggle]")) {
        s.open = !s.open; render();
        if (s.open) refreshPush();
        return;
      }
      if (t.closest("[data-notif-all]")) { markRead({ all: true }); return; }
      if (t.closest("[data-notif-push]")) {
        var b = t.closest("[data-notif-push]"); b.disabled = true;
        var push = global.AthlevoMessagePush;
        var result = push ? await push.enable("studio", s.token).catch(function () { return "error"; }) : "unsupported";
        s.pushState = result === "on" ? "on" : result;
        render();
        return;
      }
      var item = t.closest(".cs-notif-item");
      if (item) {
        e.preventDefault();
        s.open = false;
        markRead({ ids: [item.getAttribute("data-id")] });
        openUrl(item.getAttribute("href"));
      }
    });
    // A click inside the bell re-renders it, so by the time the click reaches the document its
    // target is no longer in the page. Only a click on something still in the page, outside the
    // bell, closes the panel (otherwise the bell could never open).
    doc.addEventListener("click", function (e) {
      var t = e.target;
      if (s.open && t && t.isConnected !== false && !h.contains(t)) { s.open = false; render(); }
    });
    doc.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && s.open) { s.open = false; render(); }
    });
  }
  function refreshPush() {
    var push = global.AthlevoMessagePush;
    if (!push) return;
    push.state().then(function (st) { if (st !== s.pushState) { s.pushState = st; render(); } }).catch(function () {});
  }

  function start(opts) {
    if (s.started || !opts || typeof opts.token !== "function") return;
    s.started = true;
    s.token = opts.token;
    wire();
    render();
    refresh().then(onRoute);
    refreshPush();
    setInterval(function () { if (!doc.hidden) refresh(); }, POLL_MS);
    doc.addEventListener("visibilitychange", function () { if (!doc.hidden) refresh(); });
    global.addEventListener("hashchange", onRoute);
    if (global.navigator && global.navigator.serviceWorker) {
      global.navigator.serviceWorker.addEventListener("message", function (e) {
        var d = e.data || {};
        if (d.type !== "athlevo:open" || typeof d.url !== "string") return;
        if (d.id) markRead({ ids: [d.id] });
        openUrl(d.url);
      });
    }
  }

  global.AthlevoStudioNotifications = { start: start, refresh: refresh };
})(typeof window !== "undefined" ? window : globalThis);
