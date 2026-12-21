/*
 * Athlete notifications in the Athlevo app (web, installed PWA).
 *
 * window.AthlevoAthleteNotifications
 *   optIn()            the screen shown once right after onboarding: explains the benefits first,
 *                      then asks the system only after "Enable notifications" is tapped. In an
 *                      iPhone browser tab it shows a visual Add to Home Screen guide instead, and
 *                      the installed app asks the first time it is opened.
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
  function pushState() {
    if (isNative()) return Promise.resolve("native");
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
    var arrived = Promise.resolve(global.go(btn)).catch(function () {});
    var cal = global.AthlevoTrainCalendar;
    if (target.date && cal && typeof cal.openActivity === "function") {
      // Opening Calendar normally jumps to today; openActivity holds the day (and its week)
      // through the tab switch, the same way a Home activity card opens its day.
      try { await Promise.all([arrived, cal.openActivity(target.date, null, arrived)]); } catch (e) {}
    } else {
      await arrived;
    }
    onTab(screen);
    return true;
  }
  // A link that starts the app (an alert tapped while Athlevo was closed) is opened by the
  // app's own start-up routing, after it has landed on Home; opening it any earlier would be
  // undone by that landing. openFromAddress only takes the link out of the address.
  var pending = null;
  function takeFromAddress() {
    var target = parseOpen(global.location.href);
    if (!target) return null;
    try {
      var u = new URL(global.location.href);
      u.searchParams.delete("open"); u.searchParams.delete("date");
      global.history.replaceState(global.history.state, "", u.pathname + (u.search || "") + u.hash);
    } catch (e) {}
    return target;
  }
  function openFromAddress() {
    var target = takeFromAddress();
    if (target) pending = target;
  }
  // Called by the app's start-up routing (applyAppDeepLink). Resolves true when it opened a link.
  function openPending() {
    var target = pending || takeFromAddress();
    pending = null;
    if (!target) return Promise.resolve(false);
    return open("/ai?open=" + target.open + (target.date ? "&date=" + target.date : ""));
  }

  /* ── opt-in screen after onboarding ──────────────────────────────────── */
  // iPhone and iPad only show web alerts once Athlevo is on the Home Screen, so a browser tab there
  // gets a short visual install guide instead, and the Enable prompt comes the first time the
  // athlete opens the installed app. Android and desktop browsers enable directly.
  function nav() { return global.navigator || {}; }
  function isIos() {
    var n = nav();
    return /iPad|iPhone|iPod/.test(n.userAgent || "") || (n.platform === "MacIntel" && n.maxTouchPoints > 1);
  }
  function isStandalone() {
    try { return Boolean((global.matchMedia && global.matchMedia("(display-mode: standalone)").matches) || nav().standalone === true); }
    catch (e) { return false; }
  }
  function inAppBrowser() { return /FBAN|FBAV|Instagram|Line\/|GSA\/|TikTok|Messenger/i.test(nav().userAgent || ""); }
  // Ask when the athlete never answered, or only saw the iPhone install guide and now has a
  // device that can turn alerts on.
  function mayAsk(answer, st) { return !answer || (answer === "unavailable" && st === "off"); }
  function saveAnswer(answer) {
    return withTimeout(api("notification_prefs", { body: { push_prompt_answer: answer } }).catch(function () {}), 4000, null);
  }
  var ICON = {
    phone: '<svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M11 18.5h2"/></svg>',
    chat: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M4 12a8 8 0 1 1 3.3 6.5L4 19.5l1-3.2A8 8 0 0 1 4 12z"/></svg>',
    cal: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>',
    check: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="3.5" width="17" height="17" rx="2.5"/><path d="M8 12.5l2.7 2.7L16.5 9"/></svg>',
    share: '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12M8 7l4-4 4 4"/><path d="M8 10H6.5A1.5 1.5 0 0 0 5 11.5v8A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5v-8A1.5 1.5 0 0 0 17.5 10H16"/></svg>',
    add: '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3.5" y="3.5" width="17" height="17" rx="3.5"/><path d="M12 8v8M8 12h8"/></svg>'
  };
  function pocketHtml(st) {
    var install = st === "needs-install";
    var lead = install
      ? "Add Athlevo to your Home Screen and never miss an update from your coach."
      : "Turn on notifications and never miss an update from your coach.";
    var actions = install
      ? '<button type="button" class="ath-optin-primary" data-optin="guide">Add to Home Screen</button>'
      : '<button type="button" class="ath-optin-primary" data-optin="enable">Enable Notifications</button>';
    return '<div class="ath-optin-card" role="dialog" aria-modal="true" aria-labelledby="athOptinTitle">' +
      '<span class="ath-optin-icon" aria-hidden="true">' + ICON.phone + "</span>" +
      '<h2 id="athOptinTitle">Your coach, in your pocket.</h2>' +
      '<p class="ath-optin-lead">' + lead + "</p>" +
      '<ul class="ath-optin-list">' +
      "<li>" + ICON.chat + "<span>New messages from your coach</span></li>" +
      "<li>" + ICON.cal + "<span>Training plan updates</span></li>" +
      "<li>" + ICON.check + "<span>Workout feedback</span></li></ul>" +
      '<p class="ath-optin-note">Alerts never show your messages or training details on your lock screen. Change them anytime in Settings.</p>' +
      '<p class="ath-optin-status" role="status" aria-live="polite"></p>' + actions +
      '<button type="button" class="ath-optin-secondary" data-optin="later">Maybe later</button></div>';
  }
  function guideHtml() {
    var warn = inAppBrowser()
      ? '<p class="ath-guide-warn">You\u2019re inside another app\u2019s browser. Open this page in <b>Safari</b> first, then follow these steps.</p>'
      : "";
    return '<div class="ath-optin-card ath-guide" role="dialog" aria-modal="true" aria-labelledby="athGuideTitle">' +
      '<h2 id="athGuideTitle">Add Athlevo to your Home Screen</h2>' + warn +
      '<ol class="ath-guide-steps">' +
      '<li><span class="ath-guide-pic" aria-hidden="true">' + ICON.share + "</span><div><b>Tap the Share button</b>" +
      "<small>At the bottom of Safari. If you don\u2019t see it, tap <b>\u2022\u2022\u2022</b> first.</small></div></li>" +
      '<li><span class="ath-guide-pic" aria-hidden="true">' + ICON.add + "</span><div><b>Tap \u201cAdd to Home Screen\u201d</b>" +
      "<small>Scroll down the list if you need to, then tap <b>Add</b>.</small></div></li>" +
      '<li><span class="ath-guide-pic ath-guide-app" aria-hidden="true"><img src="/assets/pwa/apple-touch-180.png?v=ae1" alt="" width="34" height="34"></span><div><b>Open Athlevo from your Home Screen</b>' +
      "<small>We\u2019ll ask about notifications the first time you open it there.</small></div></li></ol>" +
      '<button type="button" class="ath-optin-primary" data-optin="done">Got it</button></div>';
  }
  // Shows the overlay and resolves with the result. saveAs: whether answers are saved.
  function showOverlay(st, opts) {
    var o = opts || {};
    return new Promise(function (resolve) {
      var wrap = doc.createElement("div");
      wrap.className = "ath-optin";
      wrap.innerHTML = o.guideOnly ? guideHtml() : pocketHtml(st);
      doc.body.appendChild(wrap);
      var done = function (result, answer) { if (answer && !o.noSave) saveAnswer(answer); wrap.remove(); resolve(result); };
      var focus = wrap.querySelector("[data-optin]");
      if (focus) focus.focus();
      wrap.addEventListener("click", async function (e) {
        var b = e.target.closest && e.target.closest("[data-optin]");
        if (!b) return;
        var what = b.getAttribute("data-optin");
        // The install guide: saved as "unavailable" so the installed app asks again later.
        if (what === "guide") { wrap.innerHTML = guideHtml(); var g = wrap.querySelector("[data-optin]"); if (g) g.focus(); return; }
        if (what === "done") { done("install-guide", "unavailable"); return; }
        if (what === "later") { done("later", st === "needs-install" ? "unavailable" : "later"); return; }
        b.disabled = true;
        var result = await withTimeout(global.AthlevoMessagePush.enable("athlete", token).catch(function () { return "error"; }), 30000, "error");
        var status = wrap.querySelector(".ath-optin-status");
        if (result === "on") { if (status) status.textContent = "Notifications are on."; setTimeout(function () { done("on", "enabled"); }, 700); return; }
        if (status) status.textContent = result === "denied" ? "No problem. You can allow them later in your phone's settings." : "Notifications could not be turned on. You can try again in Settings.";
        setTimeout(function () { done(result, "later"); }, 1600);
      });
    });
  }
  async function optIn() {
    try {
      var st = await pushState();
      if (st !== "off" && st !== "needs-install") {
        if (st === "native" || st === "unsupported") saveAnswer("unavailable");
        return st;
      }
      var prefs = await withTimeout(api("notification_prefs").catch(function () { return {}; }), 4000, {});
      if (!mayAsk(prefs && prefs.prefs && prefs.prefs.push_prompt_answer, st)) return "already-asked";
      return await showOverlay(st);
    } catch (e) {
      return "error"; // never block onboarding
    }
  }
  // The first time an athlete opens the installed app (iPhone Home Screen icon) with alerts off,
  // ask once. Never over onboarding, which asks at its own end.
  var installedAsked = false;
  async function askInInstalledApp() {
    if (installedAsked || !isStandalone() || isNative()) return;
    installedAsked = true;
    try {
      await new Promise(function (r) { setTimeout(r, 2500); });
      var ob = doc.getElementById("screen-onboard");
      if (ob && ob.classList && ob.classList.contains("active")) return;
      if (doc.querySelector(".ath-optin")) return;
      if ((await pushState()) !== "off") return;
      var prefs = await withTimeout(api("notification_prefs").catch(function () { return {}; }), 4000, {});
      if (!prefs || !prefs.prefs || !mayAsk(prefs.prefs.push_prompt_answer, "off")) return;
      await showOverlay("off");
      renderSettings();
    } catch (e) { /* optional */ }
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
      denied: isIos()
        ? "Alerts are blocked. On your iPhone, open Settings, then Notifications, then Athlevo, and turn on Allow Notifications."
        : "Alerts are blocked. Allow notifications for Athlevo in your browser\u2019s site settings (the icon next to the address).",
      "needs-install": "On iPhone, alerts work once Athlevo is on your Home Screen. Add it, then open Athlevo from there.",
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
      (st === "needs-install" ? '<button type="button" class="ath-notif-enable" data-notif-guide>Show me how</button>' : "") +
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
          var result = await global.AthlevoMessagePush.enable("athlete", token).catch(function () { return "error"; });
          if (result === "on") saveAnswer("enabled");
          else if (typeof global.toast === "function") global.toast(result === "denied" ? "Notifications are blocked in your settings." : "Notifications could not be turned on.");
          renderSettings();
          return;
        }
        if (t.closest("[data-notif-guide]")) { showOverlay("needs-install", { guideOnly: true, noSave: true }); return; }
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
      if (r && r.data && r.data.session) { start(); openFromAddress(); askInInstalledApp(); }
    }).catch(function () {});
    c.auth.onAuthStateChange(function (event, session) {
      if (session && (event === "SIGNED_IN" || event === "INITIAL_SESSION")) { start(); openFromAddress(); askInInstalledApp(); }
    });
  }
  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", boot); else setTimeout(boot, 0);

  global.AthlevoAthleteNotifications = { optIn: optIn, renderSettings: renderSettings, refresh: refresh, open: open, openPending: openPending, parseOpen: parseOpen };
})(typeof window !== "undefined" ? window : globalThis);
