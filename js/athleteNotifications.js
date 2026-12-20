/*
 * Athlete notifications in the Athlevo app (web, installed PWA).
 *
 * window.AthlevoAthleteNotifications
 *   optIn()            the screen shown once right after onboarding: explains the benefits first,
 *                      then asks the system only after "Enable notifications" is tapped.
 *                      Always resolves (never throws, never blocks onboarding).
 *   renderSettings()   the "Alerts from your coach" block in Settings
 *   refresh()          re-reads unread notifications (the Calendar tab dot; the Coach tab keeps its
 *                      own unread message count badge from js/athleteMode.js)
 *   open(url)          routes the app to a notification's destination (?open=coach|calendar&date=)
 *
 * Push itself is js/messagePush.js (Web Push). Where push cannot work (iPhone browser tab, the
 * Play Store app until its native update, a blocked permission) the in-app dots and the list in
 * Settings still show what is new. Nothing here shows message text or training details.
 */
(function (global) {
  "use strict";
  var doc = global.document;
  var POLL_MS = 60000;
  var PLAN_KINDS = ["plan_published", "plan_updated"];
  var COACH_KINDS = ["coach_message", "report_feedback"];
  var state = { items: [], unread: 0, timer: null, started: false };

  function client() { return typeof supabaseClient !== "undefined" ? supabaseClient : (global.supabaseClient || null); }
  async function token() {
    var c = client();
    if (!c) return null;
    try { var r = await c.auth.getSession(); return (r && r.data && r.data.session && r.data.session.access_token) || null; }
    catch (e) { return null; }
  }
  function isNative() {
    try { return Boolean(global.AthlevoRuntime && global.AthlevoRuntime.isNative && global.AthlevoRuntime.isNative()); }
    catch (e) { return false; }
  }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  async function api(action, opts) {
    var t = await token();
    if (!t) throw new Error("signed_out");
    var o = opts || {};
    var r = await fetch("/api/providers?action=" + action + (o.query || ""), {
      method: o.body ? "POST" : "GET", cache: "no-store",
      headers: Object.assign({ Authorization: "Bearer " + t }, o.body ? { "Content-Type": "application/json" } : {}),
      body: o.body ? JSON.stringify(o.body) : undefined
    });
    var data = await r.json().catch(function () { return {}; });
    if (!r.ok) throw new Error(data.error || "request_failed");
    return data;
  }
  function withTimeout(promise, ms, fallback) {
    return Promise.race([promise, new Promise(function (resolve) { setTimeout(function () { resolve(fallback); }, ms); })]);
  }
  function nativePush() {
    var n = global.AthlevoNativePush;
    return n && typeof n.available === "function" && n.available() ? n : null;
  }
  // Turns alerts on through Web Push, or through the Google Play app's native push.
  function enablePush() {
    var n = nativePush();
    if (n) return n.enable(token);
    return global.AthlevoMessagePush ? global.AthlevoMessagePush.enable("athlete", token) : Promise.resolve("unsupported");
  }
  function pushState() {
    if (isNative()) {
      var n = nativePush();
      return n ? withTimeout(n.state().catch(function () { return "native"; }), 5000, "native")
        .then(function (st) { return st === "unsupported" || st === "not-configured" ? "native" : st; }) : Promise.resolve("native");
    }
    var push = global.AthlevoMessagePush;
    return push ? withTimeout(push.state().catch(function () { return "unsupported"; }), 5000, "unsupported") : Promise.resolve("unsupported");
  }

  /* ── unread dots ─────────────────────────────────────────────────────── */
  function tab(screen) { return doc.querySelector('#tabbar .tab[data-screen="' + screen + '"]'); }
  function paintDots() {
    var unread = state.items.filter(function (n) { return !n.read_at; });
    var plan = unread.filter(function (n) { return PLAN_KINDS.indexOf(n.kind) >= 0; }).length;
    var cal = tab("screen-train");
    if (cal) cal.classList.toggle("has-notif", plan > 0);
    // Coach messages and workout feedback are coach_messages rows, so the Coach tab's existing
    // unread count badge (js/athleteMode.js) already shows them: one badge, not two.
    var count = doc.getElementById("athNotifCount");
    if (count) count.textContent = state.unread ? String(state.unread) : "";
  }
  async function refresh() {
    try {
      var data = await api("notifications", { query: "&app=athlete&limit=30" });
      state.items = data.items || [];
      state.unread = data.unread || 0;
      paintDots();
      renderList();
    } catch (e) { /* signed out or offline: keep what is shown */ }
  }
  async function markRead(body) {
    try { await api("notifications_read", { body: Object.assign({ app: "athlete" }, body) }); } catch (e) {}
    refresh();
  }
  function onTab(screen) {
    var kinds = screen === "screen-train" ? PLAN_KINDS : screen === "screen-coachai" ? COACH_KINDS : null;
    if (!kinds) return;
    var any = state.items.some(function (n) { return !n.read_at && kinds.indexOf(n.kind) >= 0; });
    if (any) markRead({ kinds: kinds });
  }
  function start() {
    if (state.started) return;
    state.started = true;
    refresh();
    state.timer = setInterval(function () { if (!doc.hidden) refresh(); }, POLL_MS);
    doc.addEventListener("visibilitychange", function () { if (!doc.hidden) refresh(); });
    var bar = doc.getElementById("tabbar");
    if (bar) bar.addEventListener("click", function (e) {
      var b = e.target.closest && e.target.closest(".tab[data-screen]");
      if (b) onTab(b.getAttribute("data-screen"));
    });
  }

  /* ── deep links: /ai?open=coach | /ai?open=calendar&date=YYYY-MM-DD ───── */
  function parseOpen(url) {
    try {
      var u = new URL(url, global.location.origin);
      if (u.origin !== global.location.origin) return null;
      var open = u.searchParams.get("open");
      if (open !== "coach" && open !== "calendar") return null;
      var date = u.searchParams.get("date");
      return { open: open, date: /^\d{4}-\d{2}-\d{2}$/.test(date || "") ? date : null };
    } catch (e) { return null; }
  }
  async function open(url) {
    var target = parseOpen(url);
    if (!target) return false;
    var screen = target.open === "coach" ? "screen-coachai" : "screen-train";
    // Wait (briefly) for the signed-in app to be on screen.
    for (var i = 0; i < 40 && !tab(screen); i += 1) await new Promise(function (r) { setTimeout(r, 250); });
    var btn = tab(screen);
    if (!btn || typeof global.go !== "function") return false;
    await global.go(btn);
    if (target.date && global.AthlevoTrainCalendar && typeof global.AthlevoTrainCalendar.select === "function") {
      try { global.AthlevoTrainCalendar.select(target.date); } catch (e) {}
    }
    onTab(screen);
    return true;
  }
  function openFromAddress() {
    var target = parseOpen(global.location.href);
    if (!target) return;
    try {
      var u = new URL(global.location.href);
      u.searchParams.delete("open"); u.searchParams.delete("date");
      global.history.replaceState(global.history.state, "", u.pathname + (u.search || "") + u.hash);
    } catch (e) {}
    open("/ai?open=" + target.open + (target.date ? "&date=" + target.date : ""));
  }

  /* ── opt-in screen after onboarding ──────────────────────────────────── */
  function saveAnswer(answer) {
    return withTimeout(api("notification_prefs", { body: { push_prompt_answer: answer } }).catch(function () {}), 4000, null);
  }
  function optInHtml(st) {
    var benefits = '<ul class="ath-optin-list">' +
      "<li><b>Your coach replies</b><span>Know the moment your coach answers.</span></li>" +
      "<li><b>Your plan changes</b><span>See new or adjusted training right away.</span></li>" +
      "<li><b>Feedback on your workouts</b><span>Hear back after you log a session.</span></li></ul>" +
      '<p class="ath-optin-note">Alerts never show your messages or training details on your lock screen. Change them anytime in Settings.</p>';
    var actions = st === "needs-install"
      ? '<p class="ath-optin-install">On iPhone, alerts work once Athlevo is on your Home Screen: tap <b>Share</b>, then <b>Add to Home Screen</b>, and open Athlevo from there.</p>' +
        '<button type="button" class="ath-optin-primary" data-optin="later">Continue</button>'
      : '<button type="button" class="ath-optin-primary" data-optin="enable">Enable Notifications</button>' +
        '<button type="button" class="ath-optin-secondary" data-optin="later">Maybe Later</button>';
    return '<div class="ath-optin-card" role="dialog" aria-modal="true" aria-labelledby="athOptinTitle">' +
      '<span class="ath-optin-icon" aria-hidden="true">\uD83D\uDD14</span>' +
      '<h2 id="athOptinTitle">Stay in touch with your coach</h2>' + benefits +
      '<p class="ath-optin-status" role="status" aria-live="polite"></p>' + actions + "</div>";
  }
  async function optIn() {
    try {
      var st = await pushState();
      if (st !== "off" && st !== "needs-install") {
        if (st === "native" || st === "unsupported") saveAnswer("unavailable");
        return st;
      }
      var prefs = await withTimeout(api("notification_prefs").catch(function () { return {}; }), 4000, {});
      if (prefs && prefs.prefs && prefs.prefs.push_prompt_answer) return "already-asked";
      return await new Promise(function (resolve) {
        var wrap = doc.createElement("div");
        wrap.className = "ath-optin";
        wrap.innerHTML = optInHtml(st);
        doc.body.appendChild(wrap);
        var done = function (result, answer) { saveAnswer(answer); wrap.remove(); resolve(result); };
        var focus = wrap.querySelector("[data-optin]");
        if (focus) focus.focus();
        wrap.addEventListener("click", async function (e) {
          var b = e.target.closest && e.target.closest("[data-optin]");
          if (!b) return;
          if (b.getAttribute("data-optin") === "later") { done("later", st === "needs-install" ? "unavailable" : "later"); return; }
          b.disabled = true;
          var result = await withTimeout(enablePush().catch(function () { return "error"; }), 30000, "error");
          var status = wrap.querySelector(".ath-optin-status");
          if (result === "on") { if (status) status.textContent = "Notifications are on."; setTimeout(function () { done("on", "enabled"); }, 700); return; }
          if (status) status.textContent = result === "denied" ? "No problem. You can allow them later in your phone's settings." : "Notifications could not be turned on. You can try again in Settings.";
          setTimeout(function () { done(result, "later"); }, 1600);
        });
      });
    } catch (e) {
      return "error"; // never block onboarding
    }
  }

  /* ── Settings block ──────────────────────────────────────────────────── */
  var PREFS = [
    ["push_coach_messages", "Coach messages", "When your coach sends you a message."],
    ["push_plan_updates", "Training plan", "When your coach publishes or changes your plan."],
    ["push_report_feedback", "Workout feedback", "When your coach replies to a workout report."]
  ];
  function statusText(st) {
    return {
      on: "Alerts are on for this device.",
      off: "Alerts are off for this device.",
      denied: "Alerts are blocked. Allow notifications for Athlevo in your device or browser settings.",
      "needs-install": "On iPhone, add Athlevo to your Home Screen (Share, then Add to Home Screen) and open it from there to get alerts.",
      native: "Alerts with the app closed are coming in the next app update. New items show as red dots in the app.",
      "not-configured": "Alerts are not available yet. New items show as red dots in the app.",
      unsupported: "This browser cannot show alerts. New items show as red dots in the app."
    }[st] || "";
  }
  function renderList() {
    var box = doc.getElementById("athNotifList");
    if (!box) return;
    if (!state.items.length) { box.innerHTML = '<p class="ath-notif-empty">Nothing new yet.</p>'; return; }
    box.innerHTML = state.items.slice(0, 10).map(function (n) {
      var when = "";
      try { when = new Date(n.created_at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); } catch (e) {}
      return '<button type="button" class="ath-notif-item' + (n.read_at ? "" : " is-unread") + '" data-notif-url="' + esc(n.url) + '" data-notif-id="' + esc(n.id) + '">' +
        "<b>" + esc(n.title) + "</b><span>" + esc(n.body) + "</span><small>" + esc(when) + "</small></button>";
    }).join("");
  }
  async function renderSettings() {
    var host = doc.getElementById("athNotifSettings");
    if (!host) return;
    var st = await pushState();
    var p = {};
    try { p = (await api("notification_prefs")).prefs || {}; } catch (e) {}
    host.innerHTML =
      '<p class="ath-notif-status">' + esc(statusText(st)) + "</p>" +
      (st === "off" ? '<button type="button" class="ath-notif-enable" data-notif-enable>Enable Notifications</button>' : "") +
      PREFS.map(function (row) {
        return '<div class="notif-row"><div><b>' + esc(row[1]) + "</b><small>" + esc(row[2]) + "</small></div>" +
          '<label class="notif-switch"><input type="checkbox" data-notif-pref="' + row[0] + '"' + (p[row[0]] === false ? "" : " checked") + "><span></span></label></div>";
      }).join('<div class="settings-spacer"></div>') +
      '<div class="ath-notif-recent"><div class="ath-notif-recent-head"><b>Recent</b><span id="athNotifCount" class="ath-notif-count"></span>' +
      '<button type="button" class="ath-notif-markall" data-notif-markall>Mark all read</button></div><div id="athNotifList"></div></div>';
    renderList();
    paintDots();
    if (!host._wired) {
      host._wired = true;
      host.addEventListener("change", async function (e) {
        var input = e.target.closest && e.target.closest("[data-notif-pref]");
        if (!input) return;
        var body = {}; body[input.getAttribute("data-notif-pref")] = input.checked;
        try { await api("notification_prefs", { body: body }); }
        catch (err) { input.checked = !input.checked; if (typeof global.toast === "function") global.toast("That setting could not be saved. Try again."); }
      });
      host.addEventListener("click", async function (e) {
        var t = e.target.closest && e.target;
        if (!t) return;
        if (t.closest("[data-notif-enable]")) {
          var b = t.closest("[data-notif-enable]"); b.disabled = true;
          var result = await enablePush().catch(function () { return "error"; });
          if (result === "on") saveAnswer("enabled");
          else if (typeof global.toast === "function") global.toast(result === "denied" ? "Notifications are blocked in your settings." : "Notifications could not be turned on.");
          renderSettings();
          return;
        }
        if (t.closest("[data-notif-markall]")) { markRead({ all: true }); return; }
        var item = t.closest("[data-notif-url]");
        if (item) {
          markRead({ ids: [item.getAttribute("data-notif-id")] });
          open(item.getAttribute("data-notif-url"));
        }
      });
    }
  }

  /* ── wiring ─────────────────────────────────────────────────────────── */
  if (global.navigator && global.navigator.serviceWorker) {
    global.navigator.serviceWorker.addEventListener("message", function (e) {
      var d = e.data || {};
      if (d.type !== "athlevo:open" || typeof d.url !== "string") return;
      if (d.id) markRead({ ids: [d.id] });
      open(d.url).then(function (ok) { if (!ok) global.location.href = d.url; });
    });
  }
  function boot(tries) {
    var c = client();
    if (!c || !c.auth) { if ((tries || 0) < 40) setTimeout(function () { boot((tries || 0) + 1); }, 500); return; }
    c.auth.getSession().then(function (r) {
      if (r && r.data && r.data.session) {
        start(); openFromAddress();
        var n = nativePush();
        if (n) n.sync(token);
      }
    }).catch(function () {});
    c.auth.onAuthStateChange(function (event, session) {
      if (session && (event === "SIGNED_IN" || event === "INITIAL_SESSION")) { start(); openFromAddress(); }
    });
  }
  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", boot); else setTimeout(boot, 0);

  global.AthlevoAthleteNotifications = { optIn: optIn, renderSettings: renderSettings, refresh: refresh, open: open, parseOpen: parseOpen };
})(typeof window !== "undefined" ? window : globalThis);
