/*
 * Athlevo Coach Studio (/athlevo-coach-studio) — internal coaching operations workspace.
 *
 * This file is only the display. Every number, list and permission comes from /api/coach-studio,
 * which checks the caller's role and assignments on the server. Hiding a button here protects
 * nothing and is never relied on. Everything from the server is rendered with textContent.
 *
 * Nothing here sends a message to an athlete except the explicit "Send reply" on a training
 * report, which posts the coach's own words through the existing coach-reply endpoint.
 */
(function (global) {
  "use strict";

  var doc = global.document;
  var DEPLOY = global.AthlevoDeploy;
  var API = "/api/coach-studio";

  /* ─────────────────────────────── tiny DOM helpers ─────────────────────────────── */
  function h(tag, attrs) {
    var el = doc.createElement(tag);
    var a = attrs || {};
    Object.keys(a).forEach(function (k) {
      var v = a[k];
      if (v == null || v === false) return;
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else if (k.slice(0, 2) === "on" && typeof v === "function") el.addEventListener(k.slice(2), v);
      else if (k === "dataset") Object.keys(v).forEach(function (d) { el.dataset[d] = v[d]; });
      else if (v === true) el.setAttribute(k, "");
      else el.setAttribute(k, String(v));
    });
    for (var i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }
  function append(el, child) {
    if (child == null || child === false) return;
    if (Array.isArray(child)) { child.forEach(function (c) { append(el, c); }); return; }
    el.appendChild(typeof child === "string" || typeof child === "number" ? doc.createTextNode(String(child)) : child);
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
  function $(id) { return doc.getElementById(id); }

  /* ─────────────────────────────── formatting ─────────────────────────────── */
  var TZ = "Asia/Manila";
  function fmtDate(v, withYear) {
    if (!v) return "—";
    var s = String(v);
    var d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(s + "T12:00:00Z") : new Date(s);
    if (isNaN(d.getTime())) return "—";
    var opts = { month: "short", day: "numeric", timeZone: /^\d{4}-\d{2}-\d{2}$/.test(s) ? "UTC" : TZ };
    if (withYear) opts.year = "numeric";
    return d.toLocaleDateString("en-US", opts);
  }
  function fmtDateTime(v) {
    if (!v) return "—";
    var d = new Date(v);
    if (isNaN(d.getTime())) return "—";
    return d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: TZ });
  }
  function ago(v) {
    if (!v) return "never";
    var t = Date.parse(v);
    if (!isFinite(t)) return "—";
    var mins = Math.round((Date.now() - t) / 60000);
    if (mins < 60) return mins <= 1 ? "just now" : mins + " min ago";
    var hrs = Math.round(mins / 60);
    if (hrs < 36) return hrs + " h ago";
    var days = Math.round(hrs / 24);
    return days + (days === 1 ? " day ago" : " days ago");
  }
  function peso(cents) {
    if (cents == null) return "—";
    return "₱" + (Number(cents) / 100).toLocaleString("en-PH", Number(cents) % 100 ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 0 });
  }
  function pct(v) { return v == null ? "—" : Math.round(v * 100) + "%"; }
  function initials(name) {
    return String(name || "?").replace(/\(.*?\)/g, "").trim().split(/\s+/).slice(0, 2).map(function (p) { return p.charAt(0).toUpperCase(); }).join("") || "?";
  }
  var TIER_LABEL = { plan: "Plan", guided: "Guided", coaching: "Coaching", performance: "Performance" };
  var RULE_LABEL = {
    pain_reported: "Pain report", serious_concern: "Serious concern", unanswered_message: "Unanswered message",
    skipped_sessions: "Skipped sessions", missing_reports: "Missing reports", fatigue: "Fatigue",
    declining_participation: "Declining participation", gone_quiet: "Gone quiet", no_upcoming_training: "No upcoming training", unreviewed_reports: "Unreviewed reports",
    onboarding_incomplete: "Onboarding", renewal_upcoming: "Renewal", renewal_expired: "Expired",
    checkin_overdue: "Check-in due", followup_overdue: "Follow-up overdue", race_upcoming: "Upcoming race",
    post_race: "Post-race", milestone: "Milestone",
    trial_started: "New trial", trial_canceled: "Trial cancelled", trial_converted: "Now paying", subscription_started: "New paying athlete",
    training_gap: "Not training", feedback_gap: "No recent feedback", first_plan_due: "Needs first program", assessment_due: "Needs assessment", assessment_review: "Assessment to review", drafts_waiting: "Drafts to approve", plan_adjustment: "Adjust training", trial_ending: "Trial ending", app_away: "Not using the app", sync_problem: "Sync problem", progress_review_due: "Progress review",
    payment_failed: "Payment failed", payment_refunded: "Refund", duplicate_subscription: "Billed twice?",
    checkout_start_failed: "Checkout failed", checkout_offer_failed: "Checkout failed", checkout_form_failed: "Checkout failed", checkout_not_activated: "Paid, not started",
    checkout_charge_unclear: "Check card charge", checkout_help_requested: "Needs help paying", checkout_gcash_requested: "Wants GCash", checkout_gcash_claimed: "Paid by GCash?"
  };
  var STATUS_LABEL = { open: "Open", in_progress: "In progress", snoozed: "Follow-up scheduled", resolved: "Resolved" };
  function levelPill(att) {
    var lvl = (att && att.level) || "gray";
    return h("span", { class: "cs-pill lvl-" + lvl, title: att && att.reasons ? att.reasons.map(function (r) { return r.text; }).join("\n") : "" },
      h("span", { class: "cs-dot" }), (att && att.label) || "Insufficient data");
  }
  function priPill(p) { return h("span", { class: "cs-pill pri-" + p }, p.charAt(0).toUpperCase() + p.slice(1)); }
  function tierTag(enr) {
    if (!enr) return h("span", { class: "cs-sub" }, "No enrollment");
    return h("span", { class: "cs-tag", title: enr.inferred ? "Read from a payment record" : "" },
      (TIER_LABEL[enr.tier] || "Unknown") + (enr.billing_period === "quarterly" ? " · Qtr" : enr.billing_period === "monthly" ? " · Mo" : enr.billing_period === "weekly" ? " · Wk" : "") + (enr.legacy_arrangement || enr.is_legacy_pricing ? " · Legacy" : "") + (enr.inferred ? " *" : ""));
  }
  function info(textValue) { return textValue ? h("span", { class: "cs-info", title: textValue, "aria-label": textValue }, "i") : null; }

  /* ─────────────────────────────── auth + api ─────────────────────────────── */
  var client = null;
  var state = { boot: null, route: null, cache: {} };

  function toast(msg) {
    var t = $("cs-toast");
    t.textContent = msg; t.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { t.hidden = true; }, 2600);
  }

  async function token() {
    var res = await client.auth.getSession();
    return res && res.data && res.data.session ? res.data.session.access_token : null;
  }

  /*
   * Page data cache (stale-while-revalidate).
   *
   * A page already seen in this tab renders at once from memory, then refreshes in the
   * background and redraws only if something changed. Privacy: memory only (never
   * localStorage or sessionStorage), keyed by the signed-in user, emptied on sign-out
   * and on any change of user. Every write empties it, and for 20 seconds after a write
   * GETs ask the server to bypass its own short cache too, so nobody sees their own
   * change undone. Messages, unread counts and searches are never cached here: conversations
   * have their own store (js/coachStudioMessageStore.js) with the same rules, because sending
   * or reading a message must not throw the other pages away. After a message is sent the pages
   * stay readable and refresh behind the scenes; a photo link or a reaction changes none of them.
   */
  var QUIET_WRITES = { message_send: "refresh", message_upload: "keep", message_react: "keep", message_mark: "keep" };
  var CACHEABLE = { overview: 1, athletes: 1, athlete: 1, actions: 1, reports: 1, checkins: 1, renewals: 1, onboarding: 1, analytics: 1, engagement: 1, athlete_engagement: 1 };
  var REVALIDATE_AFTER_MS = 4000;
  var pageCache = { user: null, map: {} };
  var freshUntil = 0;
  var timing = global.__csTiming = global.__csTiming || [];

  function cacheFor(userId) {
    if (pageCache.user !== userId) pageCache = { user: userId, map: {} };
    return pageCache.map;
  }
  function clearPageCache() { pageCache = { user: null, map: {} }; asking = {}; }
  // The same question asked twice at the same moment is one request.
  var asking = {};
  function askOnce(uid, key, op, params, ahead) {
    var id = uid + " " + key;
    if (!asking[id]) {
      var mine = asking[id] = fetchApi(op, params, null, null, ahead).finally(function () { if (asking[id] === mine) delete asking[id]; });
    }
    return asking[id];
  }
  // Loads a page the coach is about to open, without marking it as part of the page on screen.
  async function warmPage(op, params) {
    var uid = await currentUserId(), map = cacheFor(uid), key = cacheKey(op, params);
    if (!uid || map[key]) return;
    var data = await askOnce(uid, key, op, params, true);
    if (pageCache.map === map && !map[key]) map[key] = { data: data, json: JSON.stringify(data), at: Date.now() };
  }
  // The Refresh button: skip both caches and read the database now.
  function hardRefresh() { clearPageCache(); freshUntil = Date.now() + 5000; router(); }
  // What a page already loaded, without asking the server (phone headers and links).
  function peek(op, params) { var hit = pageCache.map[cacheKey(op, params)]; return hit ? JSON.parse(hit.json) : null; }
  function cacheKey(op, params) {
    return op + "?" + Object.keys(params || {}).sort().filter(function (k) { return params[k] != null; })
      .map(function (k) { return k + "=" + params[k]; }).join("&");
  }

  async function currentUserId() {
    var res = await client.auth.getSession();
    return res && res.data && res.data.session && res.data.session.user ? res.data.session.user.id : null;
  }

  async function api(op, params, method, payload) {
    if ((method || "GET") === "GET" && CACHEABLE[op]) {
      var uid = await currentUserId();
      var map = cacheFor(uid);
      var key = cacheKey(op, params);
      if (state.renderKeys) state.renderKeys[key] = true;
      var hit = map[key];
      if (hit && uid) {
        if (Date.now() - hit.at > REVALIDATE_AFTER_MS && !hit.pending) {
          hit.pending = true;
          askOnce(uid, key, op, params).then(function (fresh) {
            hit.pending = false;
            if (pageCache.map !== map) return; // signed out, or a change emptied the cache meanwhile
            var changed = JSON.stringify(fresh) !== hit.json;
            map[key] = { data: fresh, json: JSON.stringify(fresh), at: Date.now() };
            if (changed) redrawIfShowing(key);
          }).catch(function () { hit.pending = false; });
        }
        return JSON.parse(hit.json);
      }
      var data = uid ? await askOnce(uid, key, op, params) : await fetchApi(op, params);
      if (uid && pageCache.map === map) map[key] = { data: data, json: JSON.stringify(data), at: Date.now() };
      return data;
    }
    if (method === "POST") {
      var out = await fetchApi(op, params, method, payload);
      if (QUIET_WRITES[op] === "keep") return out;
      if (QUIET_WRITES[op] === "refresh") { Object.keys(pageCache.map).forEach(function (k) { pageCache.map[k].at = 0; }); freshUntil = Date.now() + 20000; return out; }
      clearPageCache();
      freshUntil = Date.now() + 20000;
      rewarm();
      return out;
    }
    return fetchApi(op, params, method, payload);
  }

  // Background refresh found new data for the page on screen: redraw it in place, unless the
  // coach is typing, has a dialog open or a menu expanded. Scroll position is kept.
  function redrawIfShowing(key) {
    if (!state.renderKeys || !state.renderKeys[key]) return;
    if (coachIsBusy()) return;
    router({ silent: true });
  }
  function coachIsBusy() {
    var active = doc.activeElement;
    if (!$("cs-modal").hidden) return true;
    // A workout editor or a bottom sheet is open: redrawing under it would lose its place.
    if (doc.querySelector(".cst-overlay, .cm-workout-overlay, .csp-sheet")) return true;
    if (active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName) && $("cs-main").contains(active)) return true;
    return Boolean($("cs-main").querySelector("details[open]"));
  }

  // Warm the pages a coach opens most, one at a time, once the first page is on screen.
  function prefetch() {
    var list = [["athletes"], ["reports", { filter: "unreviewed" }], ["actions", { status: "open" }]];
    if (onPhone()) list.push(["overview"], ["checkins"]);
    var i = 0;
    (function next() {
      if (i >= list.length || !state.boot) return;
      var item = list[i++];
      var idle = global.requestIdleCallback || function (fn) { return setTimeout(fn, 300); };
      idle(function () { background.run(null, function () { return state.boot ? warmPage(item[0], item[1]) : null; }).then(next); });
    })();
  }

  // Resting on, focusing or pressing a link to an athlete loads the profile before the tap is finished.
  function watchIntent() {
    var timer = null;
    function warm(e) {
      var a = e.target.closest && e.target.closest('a[href^="#/athlete/"]');
      if (!a || !state.boot) return;
      var id = a.getAttribute("href").split("/")[2];
      clearTimeout(timer);
      timer = setTimeout(function () { background.run("profile", function () { return state.boot ? warmPage("athlete", { athlete_id: id }) : null; }); }, e.type === "pointerover" ? 80 : 0);
    }
    ["pointerover", "pointerdown", "focusin"].forEach(function (n) { doc.addEventListener(n, warm, { passive: true }); });
    doc.addEventListener("pointerout", function (e) { if (e.target.closest && e.target.closest('a[href^="#/athlete/"]')) clearTimeout(timer); }, { passive: true });
  }

  // A write empties the cache. On a phone, reload the everyday pages quietly once the coach
  // pauses, so the next tab still opens at once.
  function rewarm() {
    if (!onPhone()) return;
    clearTimeout(rewarm._t);
    rewarm._t = setTimeout(prefetch, 3000);
  }

  // What the coach asked for goes first: loading ahead waits until none of these is running.
  var background = global.AthlevoStudioMessageStore ? global.AthlevoStudioMessageStore.lane()
    : { run: function (name, fn) { return Promise.resolve().then(fn).catch(function () {}); }, enter: function () {}, leave: function () {} };
  async function fetchApi(op, params, method, payload, ahead) {
    if (ahead || op === "threads") return request(op, params, method, payload);
    background.enter();
    try { return await request(op, params, method, payload); } finally { background.leave(); }
  }
  async function request(op, params, method, payload) {
    var started = (global.performance && performance.now()) || Date.now();
    var tok = await token();
    if (!tok) { showGate("signin"); throw new Error("signed_out"); }
    var url = API + "?op=" + encodeURIComponent(op);
    Object.keys(params || {}).forEach(function (k) { if (params[k] != null) url += "&" + encodeURIComponent(k) + "=" + encodeURIComponent(params[k]); });
    if ((method || "GET") === "GET" && Date.now() < freshUntil) url += "&fresh=1";
    var opts = { method: method || "GET", headers: { Authorization: "Bearer " + tok } };
    if (method === "POST") {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(Object.assign({ op: op }, payload || {}));
      url = API;
    }
    var r = await fetch(url, opts);
    var data = null;
    try { data = await r.json(); } catch (e) { data = null; }
    try {
      timing.push({ op: op, ms: Math.round(((global.performance && performance.now()) || Date.now()) - started), server: r.headers.get("Server-Timing") || null });
      if (timing.length > 200) timing.shift();
    } catch (e) {}
    if (r.status === 401) { showGate("signin"); throw new Error("signed_out"); }
    if (!r.ok) { var err = new Error((data && data.error) || "Something went wrong."); err.status = r.status; throw err; }
    return data;
  }
  function post(op, payload) { return api(op, null, "POST", payload); }

  // The app's existing coaching endpoints (/api/providers?action=...). Coach Studio reuses them for
  // invitations, training programming and messaging instead of keeping a second copy.
  async function gateway(action, method, payload, query) {
    var tok = await token();
    if (!tok) { showGate("signin"); throw new Error("signed_out"); }
    var url = "/api/providers?action=" + encodeURIComponent(action);
    Object.keys(query || {}).forEach(function (k) { if (query[k] != null) url += "&" + encodeURIComponent(k) + "=" + encodeURIComponent(query[k]); });
    var o = { method: method || "GET", headers: { Authorization: "Bearer " + tok } };
    if (payload) { o.headers["Content-Type"] = "application/json"; o.body = JSON.stringify(payload); }
    var r = await fetch(url, o);
    var data = null;
    try { data = await r.json(); } catch (e) { data = null; }
    if (r.status === 401) { showGate("signin"); throw new Error("signed_out"); }
    if (!r.ok) { var err = new Error((data && data.error) || "Something went wrong."); err.status = r.status; err.body = data; throw err; }
    if ((method || "GET") !== "GET") { clearPageCache(); freshUntil = Date.now() + 20000; rewarm(); }
    return data || {};
  }

  // Replies use the app's workout-report endpoint: the reply lands in the coach-athlete message
  // thread, headed with the workout, and the report is marked reviewed.
  function replyToReport(athleteId, sessionId, reply) {
    return gateway("coaching_dashboard_report_respond", "POST", { athlete_id: athleteId, session_id: sessionId, reply: reply, mark_reviewed: true });
  }

  function showGate(mode) {
    $("cs-shell").hidden = true;
    $("cs-gate").hidden = false;
    $("cs-signin").hidden = mode !== "signin";
    $("cs-denied").hidden = mode !== "denied";
    $("cs-gate-status").textContent = mode === "signin" ? "Sign in to continue." : mode === "denied" ? "This account does not have Coach Studio access." : mode === "error" ? "Coach Studio could not load. Refresh to try again." : "Checking your sign-in…";
  }

  /* ─────────────────────────────── navigation ─────────────────────────────── */
  var NAV = [
    { key: "overview", label: "Overview" },
    { key: "athletes", label: "Athletes" },
    { key: "messages", label: "Messages", count: "messages" },
    { key: "actions", label: "Priority Actions", count: "actions" },
    { key: "reports", label: "Training Reports", count: "reports" },
    { key: "checkins", label: "Check-ins" },
    { key: "engagement", label: "Engagement" },
    { key: "renewals", label: "Renewals" },
    { key: "onboarding", label: "Onboarding" },
    { key: "trials", label: "Trials & Billing" },
    { sep: true },
    { key: "hub", label: "Coaching Hub", soon: true },
    { key: "business", label: "Business", founder: true },
    { key: "analytics", label: "Analytics" },
    { key: "settings", label: "Settings" }
  ];
  var counts = {};

  /*
   * Phone navigation. Under 760px the sidebar is replaced by a bottom bar with the five
   * everyday destinations; everything else is one tap away under More. Same routes, same
   * pages: nothing about the desktop workspace changes.
   */
  var BOTTOM = [
    { key: "overview", label: "Home", icon: "M3 11.5 12 4l9 7.5M5.5 10v10h13V10M10 20v-5.5h4V20" },
    { key: "athletes", label: "Athletes", icon: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0" },
    { key: "messages", label: "Messages", count: "messages", icon: "M21 12a8 8 0 0 1-8 8H5l-2 2V12a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8z" },
    { key: "reports", label: "Reports", count: "reports", icon: "M6 3h9l4 4v14H6zM9 12h7M9 16h7M9 8h3" },
    { key: "more", label: "More", icon: "M4 7h16M4 12h16M4 17h16" }
  ];
  // Pages that belong to another tab on the phone; anything else sits under More.
  var PHONE_PARENT = { athlete: "athletes", checkins: "reports" };
  var phoneQuery = global.matchMedia ? global.matchMedia("(max-width: 760px)") : null;
  function onPhone() { return Boolean(phoneQuery && phoneQuery.matches); }
  var mobile = null; // js/coachStudioMobile.js, created on first use
  function mobileUi() {
    if (!mobile && global.AthlevoStudioMobile) mobile = global.AthlevoStudioMobile.create(mobileContext());
    return mobile;
  }
  function svgIcon(d) {
    var ns = "http://www.w3.org/2000/svg";
    var svg = doc.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("aria-hidden", "true");
    var path = doc.createElementNS(ns, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
    return svg;
  }
  function currentKey() {
    var page = state.route && state.route.page;
    if (PHONE_PARENT[page]) return PHONE_PARENT[page];
    return BOTTOM.some(function (b) { return b.key === page; }) ? page : "more";
  }
  function renderBottomNav() {
    var bar = $("cs-bottomnav");
    if (!bar) return;
    clear(bar);
    var cur = currentKey();
    BOTTOM.forEach(function (b) {
      var n = b.count ? counts[b.count] : 0;
      bar.appendChild(h("a", { class: "cs-bn-item" + (cur === b.key ? " is-on" : ""), href: "#/" + b.key, "aria-current": cur === b.key ? "page" : null,
        // Tapping the tab you are already on goes back to the top, as in any phone app.
        onclick: function (e) { if (state.route && state.route.page === b.key && !state.route.id) { e.preventDefault(); global.scrollTo({ top: 0, behavior: "smooth" }); } } },
        svgIcon(b.icon), h("span", { class: "cs-bn-label" }, b.label),
        n ? h("span", { class: "cs-bn-count", "aria-label": n + (b.key === "messages" ? " unread" : " to review") }, n > 99 ? "99+" : String(n)) : null));
    });
  }
  // The phone's back button: where the coach came from, or the tab this page belongs to.
  var hops = 0;
  function goBack() {
    var here = global.location.hash;
    if (hops <= 0) { go(currentKey()); return; }
    hops -= 2;
    global.history.back();
    // Nothing to go back to after all (the phone's own back gesture was used before).
    setTimeout(function () { if (global.location.hash === here) { hops = 0; go(currentKey()); } }, 400);
  }
  function replaceRoute(path) { global.history.replaceState(null, "", "#/" + path); router(); }

  /*
   * The phone keyboard. visualViewport tells us how much of the screen is left above it,
   * so a conversation can sit exactly on top of the keyboard, and the bottom bar steps
   * aside while typing.
   */
  function watchKeyboard() {
    var vv = global.visualViewport;
    var rootEl = doc.documentElement;
    function apply() {
      var height = vv ? vv.height : global.innerHeight;
      var top = vv ? vv.offsetTop : 0;
      rootEl.style.setProperty("--vvh", Math.round(height) + "px");
      rootEl.style.setProperty("--vvtop", Math.round(top) + "px");
      var typing = doc.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(doc.activeElement.tagName);
      doc.body.classList.toggle("cs-kb", Boolean(typing && vv && vv.height < global.innerHeight * 0.8));
    }
    if (vv) { vv.addEventListener("resize", apply); vv.addEventListener("scroll", apply); }
    global.addEventListener("resize", apply);
    doc.addEventListener("focusin", function () { setTimeout(apply, 50); });
    doc.addEventListener("focusout", function () { setTimeout(apply, 50); });
    apply();
  }

  function renderNav() {
    renderBottomNav();
    var nav = clear($("cs-nav"));
    NAV.forEach(function (n) {
      if (n.founder && !(state.boot && state.boot.me.business)) return;
      if (n.sep) { nav.appendChild(h("div", { class: "cs-nav-sep" })); return; }
      var current = state.route && (state.route.page === n.key || (n.key === "athletes" && state.route.page === "athlete"));
      nav.appendChild(h("a", { href: "#/" + n.key, "aria-current": current ? "page" : null, "aria-disabled": n.soon ? "true" : null },
        h("span", null, n.label),
        n.soon ? h("span", { class: "cs-soon" }, "Later") : (n.count && counts[n.count] ? h("span", { class: "cs-count" }, String(counts[n.count])) : null)));
    });
  }
  function parseRoute() {
    var hash = String(global.location.hash || "").replace(/^#\/?/, "");
    var parts = hash.split("/");
    var page = parts[0] || "overview";
    return { page: page, id: parts[1] || null, tab: parts[2] || null, extra: parts[3] || null };
  }
  function go(path) { global.location.hash = "#/" + path; }

  function setTitle(t, actions) {
    $("cs-title").textContent = t;
    doc.title = (counts.messages ? "(" + counts.messages + ") " : "") + t + " | Athlevo Coach Studio";
    var box = clear($("cs-top-actions"));
    append(box, actions || null);
  }
  function banner(msg) {
    var b = $("cs-banner");
    if (!msg) { b.hidden = true; return; }
    b.textContent = msg; b.hidden = false;
  }
  function loading(main) {
    clear(main).appendChild(h("div", { class: "cs-empty" }, "Loading…"));
  }
  function failure(main, err) {
    clear(main).appendChild(h("div", { class: "cs-card cs-empty" }, h("b", null, err.status === 403 ? "Not available to you" : "Could not load this page"), String(err.message || err)));
  }
  function schemaNote(data) {
    if (data && data.schema_ready === false) {
      banner("Coach Studio's database update has not been applied to this environment yet. You can view athletes, reports and attention indicators; recording actions, check-ins, renewals and onboarding is switched off until it is applied.");
    } else if (data && data.data_warnings && data.data_warnings.length) {
      banner("Some data could not be read (" + data.data_warnings.join(", ") + "). Indicators that depend on it may be incomplete.");
    } else banner(null);
  }

  /*
   * Navigation never blanks the screen. The previous page stays visible (dimmed) with a
   * thin progress bar until the next page is ready; a page with cached data draws at once.
   * A background refresh that finds new data redraws "silently", keeping scroll position.
   */
  var routeSeq = 0;
  var scrollMemory = {};
  async function router(opts) {
    var silent = !!(opts && opts.silent === true);
    var seq = ++routeSeq;
    var route = parseRoute();
    var before = state.route;
    var samePage = before && before.page === route.page && before.id === route.id && before.tab === route.tab;
    var phone = onPhone(), ui = phone ? mobileUi() : null;
    // Coming back from an athlete or a conversation returns to the same place in the list.
    if (phone && before && !samePage) scrollMemory[before.page + "/" + (before.id || "")] = global.scrollY || 0;
    state.route = route;
    doc.body.dataset.page = route.page;
    $("cs-back").hidden = !(phone && (route.id || !BOTTOM.some(function (b) { return b.key === route.page; })) && route.page !== "checkins");
    // Between conversations nothing on the page is rebuilt: the messages screen swaps panels itself.
    if (route.page === "messages" && state.messages && before && before.page === "messages") {
      if (!silent) { if (route.id) state.messages.open(route.id, route.tab); else state.messages.close(); }
      doc.body.classList.remove("cs-busy");
      return;
    }
    state.renderKeys = {};
    renderNav();
    $("cs-shell").classList.remove("nav-open");
    $("cs-scrim").hidden = true;
    var main = $("cs-main");
    var scrollY = global.scrollY || 0, mainScroll = main.scrollTop;
    var started = (global.performance && performance.now()) || Date.now();
    var busyTimer = null;
    if (!silent) {
      if (!main.firstChild) loading(main);
      else busyTimer = setTimeout(function () {
        if (seq !== routeSeq) return;
        doc.body.classList.add("cs-busy");
        // On a phone a tab opens at once: its outline shows until the data is there.
        if (ui && !samePage && route.page !== "messages") { clear(main).appendChild(ui.skeleton(6)); global.scrollTo(0, 0); }
      }, 80);
    }
    if (state.messages && route.page !== "messages") { state.messages.destroy(); state.messages = null; }
    // The week is read next to the profile, not after it; from another tab, once the profile is up.
    if (route.page === "athlete" && route.id && global.AthlevoStudioTraining && !silent) {
      var week = function () { if (state.boot && state.route === route) global.AthlevoStudioTraining.preload(route.id, gateway, cacheFor(state.boot.me.id)); };
      if (route.tab === "training") week(); else setTimeout(week, 1200);
    }
    var pages = { messages: pageMessages, overview: pageOverview, athletes: pageAthletes, athlete: pageAthlete, actions: pageActions, reports: pageReports, checkins: pageCheckins, renewals: pageRenewals, onboarding: pageOnboarding, trials: pageTrials, hub: pageHub, business: pageBusiness, analytics: pageAnalytics, engagement: pageEngagement, settings: pageSettings };
    var fn = (ui && ui.pages[route.page]) || pages[route.page] || (ui && ui.pages.overview) || pageOverview;
    // Pages draw into a detached box, swapped in when ready, so a slow page never shows half-drawn.
    // Messages mount a live, scrolling module: it draws straight into the page.
    var box = route.page === "messages" ? clear(main) : doc.createElement("div");
    if (box !== main) box.className = "cs-page";
    var stale = false;
    try { await fn(box, route); }
    catch (err) { if (err.message !== "signed_out") failure(box, err); }
    stale = seq !== routeSeq;
    clearTimeout(busyTimer);
    if (stale) return;
    doc.body.classList.remove("cs-busy");
    if (box !== main) clear(main).appendChild(box);
    if (silent || samePage) { main.scrollTop = mainScroll; if (silent) global.scrollTo(0, scrollY); }
    else {
      var back = phone && before && before.id && !route.id ? scrollMemory[route.page + "/"] : 0;
      global.scrollTo(0, back || 0); main.focus({ preventScroll: true });
    }
    try { timing.push({ route: route.page, ms: Math.round(((global.performance && performance.now()) || Date.now()) - started), silent: silent }); } catch (e) {}
    if (!state.prefetched && !silent) {
      state.prefetched = true;
      prefetch();
      // The conversations most likely to be opened next, before Messages is even opened.
      if (route.page !== "messages") setTimeout(function () { var store = messageStore(); if (store) store.loadInbox().then(store.warm).catch(function () {}); }, 1200);
    }
  }

  /* ─────────────────────────────── shared pieces ─────────────────────────────── */
  function kpi(label, value, sub, opts) {
    var o = opts || {};
    return h("div", { class: "cs-card cs-kpi" + (o.alert ? " is-alert" : "") },
      h("div", { class: "cs-kpi-label" }, h("span", null, label), info(o.def)),
      o.unavailable ? h("div", { class: "cs-unavailable" }, o.unavailable) : h("div", { class: "cs-kpi-value" }, value),
      h("div", { class: "cs-kpi-sub" }, sub || ""));
  }

  function actionItem(a, onChange, opts) {
    var o = opts || {};
    var tools = h("div", { class: "cs-action-tools" });
    var resolved = a.status === "resolved";
    if (!o.hideProfile) tools.appendChild(h("a", { class: "cs-btn cs-btn-sm", href: "#/athlete/" + a.athlete_id }, "Open profile"));
    if (!resolved) {
      tools.appendChild(h("button", { class: "cs-btn cs-btn-sm", type: "button", onclick: function () { checkinModal({ athlete_id: a.athlete_id, athlete_name: a.athlete_name, action_id: a.id, reason: suggestFromRule(a.rule_key) }, onChange); } }, "Record check-in"));
      tools.appendChild(h("button", { class: "cs-btn cs-btn-sm cs-btn-primary", type: "button", onclick: function () { resolveModal(a, onChange); } }, "Resolve"));
      var more = h("details", { class: "cs-more" }, h("summary", { class: "cs-btn cs-btn-sm" }, "More ▾"));
      var menu = h("div", { class: "cs-more-menu" },
        h("button", { type: "button", onclick: function () { more.open = false; actionNoteModal(a, onChange); } }, "Add note"),
        h("button", { type: "button", onclick: function () { more.open = false; followUpModal(a, onChange); } }, "Schedule follow-up"),
        h("button", { type: "button", onclick: function () { more.open = false; assignModal(a, onChange); } }, state.boot.me.role === "coach" ? "Assign / escalate" : "Assign"),
        a.status === "open" ? h("button", { type: "button", onclick: function () { more.open = false; updateAction(a, { status: "in_progress" }, onChange); } }, "Mark in progress") : null);
      more.appendChild(menu);
      tools.appendChild(more);
    } else {
      tools.appendChild(h("button", { class: "cs-btn cs-btn-sm", type: "button", onclick: function () { updateAction(a, { status: "open", note: "Reopened" }, onChange); } }, "Reopen"));
    }
    var meta = h("div", { class: "cs-action-meta" },
      h("span", null, "Detected " + fmtDateTime(a.detected_at)),
      a.coach_name ? h("span", null, "Coach: " + a.coach_name) : null,
      a.tier ? h("span", null, "Tier: " + (TIER_LABEL[a.tier] || a.tier)) : null,
      a.assigned_to_name ? h("span", null, "Assigned to " + a.assigned_to_name) : null,
      a.follow_up_on ? h("span", null, "Follow up " + fmtDate(a.follow_up_on)) : null,
      resolved ? h("span", null, "Resolved " + fmtDateTime(a.resolved_at) + (a.resolution ? " · " + a.resolution.replace(/_/g, " ") : "") + (a.resolution_note ? " · " + a.resolution_note : "")) : null);
    return h("div", { class: "cs-action" },
      h("div", { class: "cs-action-bar lvl-" + a.attention_level }),
      h("div", null,
        h("div", { class: "cs-action-top" },
          o.hideProfile ? null : h("a", { class: "cs-name", href: "#/athlete/" + a.athlete_id }, a.athlete_name),
          priPill(a.priority), h("span", { class: "cs-tag" }, RULE_LABEL[a.rule_key] || a.rule_key)),
        h("div", { class: "cs-action-reason" }, a.reason),
        a.recommended_action ? h("div", { class: "cs-action-next" }, h("b", null, "Next: "), a.recommended_action) : null,
        a.rule_key === "pain_reported" ? h("div", { class: "cs-action-next cs-small" }, "For a coach to assess. Coach Studio does not diagnose or recommend treatment.") : null,
        meta, tools),
      h("div", { class: "cs-action-side" }, h("span", { class: "cs-pill" + (a.status === "resolved" ? " lvl-green" : "") }, STATUS_LABEL[a.status] || a.status)));
  }
  function suggestFromRule(rule) {
    return { pain_reported: "discomfort", fatigue: "fatigue", skipped_sessions: "training_inconsistency", missing_reports: "training_inconsistency",
      declining_participation: "motivation", gone_quiet: "motivation", training_gap: "motivation", trial_ending: "new_athlete", first_plan_due: "new_athlete", renewal_upcoming: "renewal", renewal_expired: "renewal", onboarding_incomplete: "new_athlete",
      race_upcoming: "race_preparation", progress_review_due: "renewal", post_race: "post_race_recovery", milestone: "personal_record", followup_overdue: "commitment" }[rule] || "routine";
  }
  async function updateAction(a, patch, onChange) {
    try { await post("action_update", Object.assign({ action_id: a.id }, patch)); toast("Saved"); if (onChange) onChange(); }
    catch (err) { toast(err.message); }
  }

  /* ─────────────────────────────── modals ─────────────────────────────── */
  function openModal(title, content) {
    $("cs-modal-title").textContent = title;
    append(clear($("cs-modal-body")), content);
    $("cs-modal").hidden = false;
    var first = $("cs-modal-body").querySelector("input, select, textarea, button");
    // On a phone, focusing a field would throw the keyboard over the form before it is read.
    if (onPhone()) $("cs-modal-close").focus(); else if (first) first.focus();
  }
  function closeModal() { $("cs-modal").hidden = true; clear($("cs-modal-body")); }
  function field(label, control) { return h("label", { class: "cs-field" }, h("span", null, label), control); }
  function select(options, value, attrs) {
    var s = h("select", attrs || {});
    options.forEach(function (o) { s.appendChild(h("option", { value: o.key, selected: o.key === value ? true : null }, o.label)); });
    return s;
  }
  function formModal(title, build, submitLabel, submit) {
    var err = h("p", { class: "cs-error", role: "alert" });
    var btn = h("button", { class: "cs-btn cs-btn-primary", type: "submit" }, submitLabel);
    var form = h("form", { class: "cs-form", novalidate: true });
    append(form, build());
    form.appendChild(err);
    form.appendChild(h("div", { class: "cs-row" }, btn, h("button", { class: "cs-btn cs-btn-ghost", type: "button", onclick: closeModal }, "Cancel")));
    form.addEventListener("submit", async function (e) {
      e.preventDefault();
      err.textContent = ""; btn.disabled = true;
      try { await submit(form); closeModal(); }
      catch (ex) { err.textContent = ex.message; }
      finally { btn.disabled = false; }
    });
    openModal(title, form);
  }
  function todayKey(offset) {
    var d = new Date(Date.now() + (offset || 0) * 86400000);
    return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  }
  function opts(name) { return (state.boot && state.boot.options && state.boot.options[name]) || []; }

  function checkinModal(ctx, onChange) {
    var reason, channel, summary, note, concern, concernLevel, followUp, mode, due, plan, draft;
    formModal("Check-in · " + (ctx.athlete_name || "Athlete"), function () {
      mode = select([{ key: "completed", label: "I completed a check-in" }, { key: "scheduled", label: "Schedule a check-in or follow-up" }], ctx.mode || "completed");
      reason = select(opts("checkin_reasons"), ctx.reason || "routine");
      channel = select([{ key: "", label: "—" }].concat(opts("checkin_channels")), "message");
      summary = h("textarea", { maxlength: 4000, placeholder: "What you discussed and agreed" });
      note = h("textarea", { maxlength: 4000, placeholder: "Internal only. Never shown to the athlete." });
      concern = h("input", { type: "text", maxlength: 2000, placeholder: "Anything the athlete is unhappy or worried about" });
      concernLevel = select([{ key: "none", label: "No concern" }, { key: "minor", label: "Minor concern" }, { key: "serious", label: "Serious concern (flags urgent)" }], "none");
      followUp = h("input", { type: "date", min: todayKey(1) });
      due = h("input", { type: "date", min: todayKey(0), value: todayKey(2) });
      plan = h("textarea", { maxlength: 4000, placeholder: "What to cover" });
      draft = h("textarea", { maxlength: 4000, placeholder: "Optional: draft the message you will send yourself. Coach Studio never sends it." });
      var completedOnly = h("div", { class: "cs-form" },
        h("div", { class: "cs-row" }, field("Channel", channel)),
        field("Summary", summary), field("Athlete concern", concern), field("Concern level", concernLevel),
        field("Internal note", note), field("Follow up on (optional)", followUp));
      var scheduledOnly = h("div", { class: "cs-form" }, field("Due on", due), field("What to cover", plan), field("Message draft", draft));
      var sync = function () { var sch = mode.value === "scheduled"; completedOnly.hidden = sch; scheduledOnly.hidden = !sch; };
      mode.addEventListener("change", sync);
      sync();
      return [h("div", { class: "cs-row" }, field("Type", mode), field("Reason", reason)), completedOnly, scheduledOnly,
        h("p", { class: "cs-muted cs-small" }, "Coach Studio records the check-in. It never contacts the athlete for you.")];
    }, "Save", async function () {
      var scheduled = mode.value === "scheduled";
      if (!scheduled && !summary.value.trim()) throw new Error("Add a short summary of the check-in.");
      var reasonLabel = (reason.options[reason.selectedIndex] || {}).text || "Check-in";
      await post("checkin_save", scheduled ? {
        athlete_id: ctx.athlete_id, action_id: ctx.action_id || null, reason: reason.value, status: "scheduled",
        kind: ctx.action_id ? "follow_up" : "check_in", due_on: due.value, summary: plan.value.trim() || reasonLabel, draft_message: draft.value || null
      } : {
        athlete_id: ctx.athlete_id, action_id: ctx.action_id || null, reason: reason.value, status: "completed", kind: "check_in",
        channel: channel.value || null, summary: summary.value, internal_note: note.value, athlete_concern: concern.value,
        concern_level: concernLevel.value, follow_up_on: followUp.value || null
      });
      toast(scheduled ? "Check-in scheduled" : "Check-in saved");
      if (onChange) onChange();
    });
  }
  function actionNoteModal(a, onChange) {
    var t;
    formModal("Note on this action", function () { t = h("textarea", { maxlength: 2000, required: true }); return [field("Note (internal)", t)]; }, "Add note", async function () {
      if (!t.value.trim()) throw new Error("Write a note first.");
      await post("action_update", { action_id: a.id, note: t.value }); toast("Note added"); if (onChange) onChange();
    });
  }
  function followUpModal(a, onChange) {
    var d, n;
    formModal("Schedule a follow-up", function () {
      d = h("input", { type: "date", min: todayKey(1), value: todayKey(2), required: true });
      n = h("textarea", { maxlength: 2000, placeholder: "Optional note" });
      return [field("Follow up on", d), field("Note", n), h("p", { class: "cs-muted cs-small" }, "The action moves out of the open list until that date, then comes back.")];
    }, "Schedule", async function () {
      await post("action_update", { action_id: a.id, follow_up_on: d.value, note: n.value || null, status: "snoozed" }); toast("Follow-up scheduled"); if (onChange) onChange();
    });
  }
  function assignModal(a, onChange) {
    var s;
    var staff = (state.boot.staff || []).map(function (p) { return { key: p.id, label: p.name + (p.role === "admin" ? " (admin)" : "") }; });
    formModal("Assign action", function () {
      s = select([{ key: "", label: "Unassigned" }].concat(staff), a.assigned_to || "");
      return [field("Assign to", s), state.boot.me.role === "coach" ? h("p", { class: "cs-muted cs-small" }, "Coaches can take an action themselves or escalate it to an administrator.") : null];
    }, "Assign", async function () {
      await post("action_update", { action_id: a.id, assigned_to: s.value || null }); toast("Assigned"); if (onChange) onChange();
    });
  }
  function resolveModal(a, onChange) {
    var r, n;
    formModal("Resolve action", function () {
      r = select([{ key: "handled", label: "Handled" }, { key: "no_action_needed", label: "No action needed" }, { key: "escalated", label: "Escalated" }, { key: "duplicate", label: "Duplicate" }], "handled");
      n = h("textarea", { maxlength: 2000, placeholder: "What was done (kept in the athlete's action history)" });
      return [h("div", { class: "cs-note-box" }, a.reason), field("Outcome", r), field("Resolution note", n)];
    }, "Resolve", async function () {
      if (a.rule_key === "pain_reported" && !n.value.trim()) throw new Error("Pain reports need a short note on how they were handled.");
      await post("action_update", { action_id: a.id, status: "resolved", resolution: r.value, note: n.value || null }); toast("Resolved"); if (onChange) onChange();
    });
  }

  /* ─────────────────────────────── pages ─────────────────────────────── */
  async function pageOverview(main) {
    setTitle("Overview", h("button", { class: "cs-btn", type: "button", onclick: hardRefresh }, "Refresh"));
    var d = await api("overview");
    schemaNote(d);
    counts.actions = d.open_actions; renderNav();
    var m = d.metrics, admin = state.boot.me.role === "admin";
    var k = h("div", { class: "cs-grid cs-kpis" },
      kpi("Active in the app", m.active_athletes.value, (m.new_athletes.value || 0) + " new in 30 days", { def: m.active_athletes.definition }),
      kpi("Need attention", m.needs_attention.value, (m.urgent.value || 0) + " urgent", { alert: m.urgent.value > 0, def: m.needs_attention.definition }),
      kpi("Unreviewed reports", m.unreviewed_reports.value, "last 14 days", { def: m.unreviewed_reports.definition }),
      kpi("Outstanding check-ins", m.outstanding_checkins.value, "past tier commitment", { def: m.outstanding_checkins.definition }),
      kpi("Upcoming expirations", m.upcoming_expirations.value, "no decision yet", { def: m.upcoming_expirations.definition }),
      kpi("Renewal rate", pct(m.renewal_rate.value), m.renewal_rate.period + (m.renewal_rate.cohort && m.renewal_rate.cohort.pending ? " · " + m.renewal_rate.cohort.pending + " pending" : ""), { def: m.renewal_rate.definition, unavailable: m.renewal_rate.unavailable }),
      m.mrr ? kpi("MRR, app accounts only", peso(m.mrr.value_cents), h("a", { href: "#/business" }, "Company total in Business"), { def: m.mrr.definition }) : null);
    var queue = h("div", { class: "cs-card" },
      h("div", { class: "cs-card-head" }, h("h2", null, "Priority action queue"), h("a", { class: "cs-btn cs-btn-sm", href: "#/actions" }, "All " + d.open_actions + " open")),
      d.queue.length ? h("div", { class: "cs-queue" }, d.queue.map(function (a) { return actionItem(a, router); }))
        : h("div", { class: "cs-empty" }, h("b", null, "Nothing needs intervention right now"), "New pain reports, missed training, renewals and other signals appear here automatically."));
    var dist = h("div", { class: "cs-grid" },
      distributionCard("Active athletes by tier", m.tier_distribution.value, TIER_LABEL),
      h("div", { class: "cs-card cs-card-pad" },
        h("h3", { class: "cs-section-title", style: "margin-top:0" }, "Attention"),
        h("div", { class: "cs-bars" }, ["red", "amber", "green", "gray"].map(function (l) {
          var total = Object.keys(d.attention_counts).reduce(function (n, x) { return n + d.attention_counts[x]; }, 0) || 1;
          return h("div", { class: "cs-bar-row" }, h("span", null, h("span", { class: "cs-dot lvl-" + l }), " ", { red: "Urgent", amber: "Needs attention", green: "No concerns", gray: "Insufficient data" }[l]),
            h("div", { class: "cs-bar" }, h("i", { style: "width:" + Math.round(d.attention_counts[l] / total * 100) + "%" })), h("span", { class: "cs-num" }, String(d.attention_counts[l])));
        }))));
    // Phone: the three things to clear first, one tap each.
    var quick = h("div", { class: "cs-quick" },
      quickTile("Unread messages", counts.messages || 0, "#/messages", (counts.messages || 0) > 0),
      quickTile("Reports to review", m.unreviewed_reports.value || 0, "#/reports", false),
      quickTile("Priority actions", d.open_actions || 0, "#/actions", (m.urgent.value || 0) > 0));
    clear(main);
    append(main, [quick, k, h("div", { class: "cs-grid cs-two", style: "margin-top:16px" }, queue, dist), h("div", { style: "margin-top:16px" }, coachCard(m.coach_distribution.value))]);
  }
  function quickTile(label, n, href, alert) {
    return h("a", { class: "cs-quick-tile" + (alert ? " is-alert" : ""), href: href },
      h("span", { class: "cs-quick-n" }, String(n)), h("span", { class: "cs-quick-label" }, label));
  }
  function distributionCard(title, obj, labels) {
    var keys = Object.keys(obj || {});
    var total = keys.reduce(function (n, k) { return n + obj[k]; }, 0);
    return h("div", { class: "cs-card cs-card-pad" }, h("h3", { class: "cs-section-title", style: "margin-top:0" }, title),
      keys.length ? h("div", { class: "cs-bars" }, keys.sort(function (a, b) { return obj[b] - obj[a]; }).map(function (k) {
        return h("div", { class: "cs-bar-row" }, h("span", null, labels[k] || k), h("div", { class: "cs-bar" }, h("i", { style: "width:" + Math.round(obj[k] / (total || 1) * 100) + "%" })), h("span", { class: "cs-num" }, String(obj[k])));
      })) : h("p", { class: "cs-muted cs-small" }, "No active enrollments recorded yet. Record enrollments in Renewals or on an athlete's Subscription tab."));
  }
  function coachCard(rows) {
    return h("div", { class: "cs-card" }, h("div", { class: "cs-card-head" }, h("h3", null, "Athletes by coach")),
      rows && rows.length ? h("div", { class: "cs-table-wrap" }, h("table", { class: "cs-table" },
        h("thead", null, h("tr", null, h("th", null, "Coach"), h("th", null, "Athletes"), h("th", null, "Paying"), h("th", null, "Free trial"), h("th", null, "No plan"), h("th", null, "Urgent"), h("th", null, "Attention"), h("th", null, "Open actions"))),
        h("tbody", null, rows.map(function (r) {
          return h("tr", null, h("td", { class: "cs-name" }, r.coach_name), h("td", { class: "cs-num" }, String(r.athletes)), h("td", { class: "cs-num" }, String(r.paying || 0)), h("td", { class: "cs-num" }, String(r.trial || 0)), h("td", { class: "cs-num" }, String(r.without_plan || 0)), h("td", { class: "cs-num" }, String(r.urgent)), h("td", { class: "cs-num" }, String(r.needs_attention)), h("td", { class: "cs-num" }, String(r.open_actions)));
        })))) : h("div", { class: "cs-empty" }, "No athletes in scope."));
  }

  var dirFilters = { q: "", status: "all", tier: "", coach: "", race: false, member: "" };
  var MEMBER_LABEL = { paying: "Paying", trial: "Free trial", ended: "Plan ended", free: "Free app" };
  // How many athletes are in each group, for the choices themselves.
  function memberOptions(list) {
    return [{ key: "", label: "Everyone" }].concat(Object.keys(MEMBER_LABEL).map(function (k) { return { key: k, label: MEMBER_LABEL[k] + " (" + list.filter(function (a) { return a.membership === k; }).length + ")" }; }));
  }
  function athleteMatches(a) {
    var f = dirFilters;
    if (f.q && (a.name + " " + (a.email || "") + " " + (a.objective || "")).toLowerCase().indexOf(f.q.toLowerCase()) < 0) return false;
    if (f.status === "active" && a.enrollment_state !== "active") return false;
    if (f.status === "inactive" && ["active", "upcoming"].indexOf(a.enrollment_state) >= 0) return false;
    if (f.status === "new" && !a.newly_enrolled) return false;
    if (f.status === "attention" && ["red", "amber"].indexOf(a.attention.level) < 0) return false;
    if (f.member && a.membership !== f.member) return false;
    if (f.status === "noplan" && !a.plan_missing) return false;
    if (f.status === "plan" && !a.plan_ends_soon) return false;
    if (f.status === "renewals" && !(a.days_to_expiry != null && a.days_to_expiry >= -14 && a.days_to_expiry <= 14)) return false;
    if (f.tier && (!a.enrollment || a.enrollment.tier !== f.tier)) return false;
    if (f.coach && a.coach_id !== f.coach) return false;
    if (f.race && !(a.next_race && a.next_race.days <= 42)) return false;
    return true;
  }
  function planNote(a) {
    return !a.plan_ends_soon && !a.plan_missing ? null : a.plan_until && a.plan_until >= todayKey(0) ? "Plan ends " + fmtDate(a.plan_until) : a.plan_until ? "No training after " + fmtDate(a.plan_until) : "No training planned yet";
  }
  /* Administrators see every coach's athletes. One switch leaves only their own, on reports and on priority actions.
     It is offered only when the list really holds athletes of another coach. */
  var ownOnly = false;
  function isOwn(x) { return String(x.coach_id || "") === String(state.boot.me.id); }
  function own(list) { return ownOnly && state.boot.me.role === "admin" ? list.filter(isOwn) : list; }
  function ownSwitch(all) {
    if (state.boot.me.role !== "admin" || (!ownOnly && !(all.some(isOwn) && !all.every(isOwn)))) return null;
    return h("label", { class: "cs-check" }, h("input", { type: "checkbox", checked: ownOnly ? true : null, onchange: function (e) { ownOnly = e.target.checked; router(); } }), "My athletes only");
  }
  async function pageAthletes(main) {
    setTitle("Athletes", [
      state.boot.me.role === "admin" ? h("button", { class: "cs-btn", type: "button", onclick: findAthleteModal }, "Find or assign athlete") : null,
      h("button", { class: "cs-btn cs-btn-primary", type: "button", onclick: inviteModal }, "Invite athlete")
    ]);
    var d = await api("athletes");
    schemaNote(d);
    var list = d.athletes;
    var coaches = {};
    list.forEach(function (a) { if (a.coach_id) coaches[a.coach_id] = a.coach_name; });
    var tbody = h("tbody");
    var countNode = h("span", { class: "cs-muted cs-small" });
    var order = { red: 0, amber: 1, gray: 2, green: 3 };
    function draw() {
      clear(tbody);
      var rows = list.filter(athleteMatches).sort(function (x, y) { return (order[x.attention.level] - order[y.attention.level]) || x.name.localeCompare(y.name); });
      countNode.textContent = rows.length + " of " + list.length + " athletes";
      if (!rows.length) { tbody.appendChild(h("tr", null, h("td", { colspan: 9 }, h("div", { class: "cs-empty" }, list.length ? "No athletes match these filters." : "No coached athletes yet. Athletes appear here once they are assigned to a coach or have an enrollment.")))); return; }
      rows.forEach(function (a) {
        tbody.appendChild(h("tr", { class: "is-link", tabindex: 0, onclick: function () { go("athlete/" + a.id); }, onkeydown: function (e) { if (e.key === "Enter") go("athlete/" + a.id); } },
          h("td", { "data-label": "Athlete" }, h("div", null, h("div", { class: "cs-name" }, a.name), h("div", { class: "cs-sub" }, [a.location, a.primary_sport].filter(Boolean).join(" · ") || ""), planNote(a) ? h("div", { class: "cs-sub", style: "color:var(--ink)" }, planNote(a)) : null)),
          h("td", { "data-label": "Attention" }, levelPill(a.attention)),
          h("td", { "data-label": "Tier" }, tierTag(a.enrollment)),
          h("td", { "data-label": "Coach" }, a.coach_name || h("span", { class: "cs-sub" }, "Unassigned")),
          h("td", { "data-label": "Subscription" }, h("div", null, a.billing ? billingTag(a.billing) : h("div", null, ({ active: "Active", upcoming: "Starts soon", recently_expired: "Recently expired", expired: "Expired", paused: "Paused", ended: "Ended", none: "—", unknown: "—" })[a.enrollment_state] || "—"),
            a.billing && a.billing.detail ? h("div", { class: "cs-sub" }, a.billing.detail) : a.enrollment ? h("div", { class: "cs-sub" }, "Ends " + fmtDate(a.enrollment.period_end, true)) : null)),
          h("td", { "data-label": "Objective" }, h("div", { class: "cs-sub", style: "max-width:200px;color:var(--ink)" }, a.objective || "—")),
          h("td", { "data-label": "Next race" }, a.next_race ? h("div", null, h("div", null, a.next_race.name), h("div", { class: "cs-sub" }, fmtDate(a.next_race.date) + " · " + a.next_race.days + "d")) : "—"),
          h("td", { "data-label": "Last report" }, ago(a.last_report_at)),
          h("td", { "data-label": "Last interaction" }, ago(a.last_coach_interaction_at))));
      });
    }
    var search = h("input", { class: "cs-input cs-search", type: "search", placeholder: "Search name, email or objective", value: dirFilters.q, "aria-label": "Search athletes", oninput: function (e) { dirFilters.q = e.target.value; draw(); } });
    var seg = h("div", { class: "cs-seg", role: "group", "aria-label": "Status" });
    [["all", "All"], ["active", "Active"], ["inactive", "Inactive"], ["new", "New"], ["attention", "Needs attention"], ["noplan", "No plan"], ["plan", "Plan ends soon"], ["renewals", "Renewals"]].forEach(function (p) {
      seg.appendChild(h("button", { type: "button", "aria-pressed": dirFilters.status === p[0] ? "true" : "false", onclick: function () { dirFilters.status = p[0]; seg.querySelectorAll("button").forEach(function (b) { b.setAttribute("aria-pressed", b.textContent === p[1] ? "true" : "false"); }); draw(); } }, p[1]));
    });
    var tierSel = select([{ key: "", label: "All tiers" }].concat(opts("tiers")), dirFilters.tier, { class: "cs-input", "aria-label": "Tier", onchange: function (e) { dirFilters.tier = e.target.value; draw(); } });
    var coachSel = select([{ key: "", label: "All coaches" }].concat(Object.keys(coaches).map(function (k) { return { key: k, label: coaches[k] }; })), dirFilters.coach, { class: "cs-input", "aria-label": "Coach", onchange: function (e) { dirFilters.coach = e.target.value; draw(); } });
    var memberSel = select(memberOptions(list), dirFilters.member, { class: "cs-input", "aria-label": "Membership", onchange: function (e) { dirFilters.member = e.target.value; draw(); } });
    var race = h("label", { class: "cs-check" }, h("input", { type: "checkbox", checked: dirFilters.race ? true : null, onchange: function (e) { dirFilters.race = e.target.checked; draw(); } }), "Race within 6 weeks");
    clear(main);
    append(main, [
      h("div", { class: "cs-toolbar" }, search, seg),
      h("div", { class: "cs-toolbar" }, memberSel, tierSel, state.boot.me.role === "admin" ? coachSel : null, race, h("span", { style: "flex:1" }), countNode),
      h("div", { class: "cs-card cs-table-wrap" }, h("table", { class: "cs-table cs-responsive" },
        h("thead", null, h("tr", null, ["Athlete", "Attention", "Tier", "Coach", "Subscription", "Objective", "Next race", "Last report", "Last interaction"].map(function (t) { return h("th", null, t); }))), tbody)),
      h("p", { class: "cs-muted cs-small" }, "* Tier read from a payment record, not yet confirmed as an enrollment.")]);
    draw();
  }

  async function pageAthlete(main, route) {
    var d = await api("athlete", { athlete_id: route.id });
    schemaNote(d);
    var a = d.athlete;
    var reload = function () { router(); };
    setTitle(a.name, [
      h("button", { class: "cs-btn cs-btn-primary", type: "button", onclick: function () { go("messages/" + a.id + (a.coach_id && a.coach_id !== state.boot.me.id ? "/" + a.coach_id : "")); } }, "Message"),
      a.can_write ? h("button", { class: "cs-btn", type: "button", onclick: function () { checkinModal({ athlete_id: a.id, athlete_name: a.name }, reload); } }, "Record check-in") : null,
      a.can_write ? h("button", { class: "cs-btn", type: "button", onclick: function () { noteModal(a, reload); } }, "Add note") : null,
      a.can_write ? h("button", { class: "cs-btn", type: "button", onclick: function () { commitmentModal(a, reload); } }, "Add commitment") : null
    ]);
    var tab = route.tab || "overview";
    var head = h("div", { class: "cs-card cs-profile-head" },
      h("div", { class: "cs-avatar" }, initials(a.name)),
      h("div", { style: "flex:1;min-width:220px" },
        h("div", { style: "display:flex;gap:10px;align-items:center;flex-wrap:wrap" }, h("h2", { class: "cs-profile-name" }, a.name), levelPill(a.attention)),
        h("div", { class: "cs-profile-facts" },
          h("span", null, "Tier: ", tierTag(a.enrollment)),
          h("span", null, "Coach: " + (a.coach_name || "Unassigned"),
            state.boot.me.role === "admin" ? h("button", { class: "cs-link", type: "button", onclick: function () { coachAssignModal(a, reload); } }, a.coach_name ? " Change" : " Assign") : null),
          a.enrollment ? h("span", null, "Ends " + fmtDate(a.enrollment.period_end, true) + (a.days_to_expiry != null ? " (" + (a.days_to_expiry >= 0 ? a.days_to_expiry + " days" : Math.abs(a.days_to_expiry) + " days ago") + ")" : "")) : null,
          a.next_race ? h("span", null, "Race: " + a.next_race.name + " · " + fmtDate(a.next_race.date)) : null,
          a.email ? h("span", null, a.email) : null,
          !a.can_write ? h("span", { class: "cs-tag" }, "Read-only") : null)));
    var tabs = h("div", { class: "cs-tabs", role: "tablist" });
    [["overview", "Overview"], ["training", "Training"], ["assessment", "Assessment"], ["relationship", "Relationship"], ["progress", "Progress"], ["subscription", "Subscription"]].forEach(function (t) {
      tabs.appendChild(h("button", { type: "button", role: "tab", "aria-selected": tab === t[0] ? "true" : "false", onclick: function () { go("athlete/" + a.id + "/" + t[0]); } }, t[1]));
    });
    var body = h("div");
    if (tab === "overview") body = profileOverview(a, reload);
    else if (tab === "training") body = profileTraining(a, reload, route.extra);
    else if (tab === "assessment") body = profileAssessment(a);
    else if (tab === "relationship") body = profileRelationship(a, reload);
    else if (tab === "progress") body = profileProgress(a);
    else body = profileSubscription(a, reload);
    clear(main);
    append(main, [h("a", { class: "cs-btn cs-btn-ghost cs-btn-sm", href: "#/athletes", style: "margin-bottom:10px" }, "← Athletes"), head, tabs, body]);
  }
  function dl(pairs) {
    return h("dl", { class: "cs-dl" }, pairs.filter(Boolean).map(function (p) { return [h("dt", null, p[0]), h("dd", null, p[1] == null || p[1] === "" ? "—" : p[1])]; }));
  }
  function profileOverview(a, reload) {
    var p = a.profile, f = a.facts;
    var open = a.actions.filter(function (x) { return x.status !== "resolved"; });
    return h("div", { class: "cs-grid cs-two" },
      h("div", { class: "cs-grid" },
        h("div", { class: "cs-card cs-card-pad" }, h("h3", { class: "cs-section-title", style: "margin-top:0" }, "Why this status"),
          h("ul", { class: "cs-reasons" }, a.attention.reasons.map(function (r) { return h("li", null, h("span", { class: "cs-dot lvl-" + r.level }), h("span", null, r.text)); }))),
        h("div", { class: "cs-card" }, h("div", { class: "cs-card-head" }, h("h3", null, "Open actions (" + open.length + ")")),
          open.length ? h("div", { class: "cs-queue" }, open.map(function (x) { return actionItem(x, reload, { hideProfile: true }); })) : h("div", { class: "cs-empty" }, "No open actions."))),
      h("div", { class: "cs-grid" },
        h("div", { class: "cs-card cs-card-pad" },
          h("div", { class: "cs-card-title-row" }, h("h3", { class: "cs-section-title", style: "margin-top:0" }, "Goals, schedule and races"),
            a.can_write ? h("button", { class: "cs-btn cs-btn-sm", type: "button", onclick: function () { profileModal(a, reload); } }, "Edit") : null),
          dl([["Current goal", p.goal], ["Target race", p.target_race ? p.target_race + (p.race_date ? " · " + fmtDate(p.race_date, true) : "") : null],
            ["Target time", p.target_time], ["Sport", p.primary_sport],
            ["Experience", p.experience_years != null ? p.experience_years + " years" : null], ["Weekly volume", p.weekly_distance != null ? p.weekly_distance + " km" : null],
            ["Training days a week", p.training_days], ["Preferred time", p.preferred_training_time], ["Work and life schedule", p.work_schedule],
            ["Location", p.location], ["App onboarding", p.onboarding_complete ? "Finished" : "Not finished"]])),
        h("div", { class: "cs-card cs-card-pad" }, h("h3", { class: "cs-section-title", style: "margin-top:0" }, "At a glance"),
          dl([["Adherence (" + f.adherence.window_days + "d)", f.adherence.planned ? f.adherence.completed + " of " + f.adherence.planned + " completed" + (f.adherence.skipped ? ", " + f.adherence.skipped + " skipped" : "") : "No planned sessions"],
            ["Last training report", ago(f.last_report_at)], ["Last coach interaction", ago(f.last_coach_interaction_at)],
            ["Next check-in due", f.checkin_due_on ? fmtDate(f.checkin_due_on, true) + " (every " + f.checkin_cadence_days + " days)" : "—"],
            ["Unanswered message", f.unanswered_since ? "since " + fmtDateTime(f.unanswered_since) : "None"], ["Unreviewed reports", String(f.unreviewed_reports)]]))));
  }
  function profileModal(a, onDone) {
    var p = a.profile, f = {};
    formModal("Goals, schedule and races · " + a.name, function () {
      f.goal = h("input", { class: "cs-input", maxlength: 200, value: p.goal || "" });
      f.target_race = h("input", { class: "cs-input", maxlength: 160, value: p.target_race || "", placeholder: "e.g. Milo Marathon 21K" });
      f.race_date = h("input", { class: "cs-input", type: "date", value: p.race_date || "" });
      f.target_time = h("input", { class: "cs-input", maxlength: 40, value: p.target_time || "", placeholder: "e.g. 1:55:00" });
      f.training_days = h("input", { class: "cs-input", type: "number", min: 0, max: 7, step: 1, value: p.training_days != null ? p.training_days : "" });
      f.weekly_distance = h("input", { class: "cs-input", type: "number", min: 0, max: 500, step: 0.5, value: p.weekly_distance != null ? p.weekly_distance : "" });
      f.preferred_training_time = h("input", { class: "cs-input", maxlength: 40, value: p.preferred_training_time || "", placeholder: "e.g. Early morning" });
      f.work_schedule = h("textarea", { maxlength: 400 }, p.work_schedule || "");
      return [field("Current goal", f.goal), field("Target race", f.target_race), field("Race date", f.race_date), field("Target time", f.target_time),
        field("Training days a week", f.training_days), field("Weekly volume (km)", f.weekly_distance), field("Preferred training time", f.preferred_training_time),
        field("Work and life schedule", f.work_schedule),
        h("p", { class: "cs-sub" }, "These are the athlete's own goal and schedule fields. The athlete sees your update in the app.")];
    }, "Save", async function () {
      var profile = {};
      Object.keys(f).forEach(function (k) { profile[k] = f[k].value; });
      await post("profile_save", { athlete_id: a.id, profile: profile });
      toast("Profile updated."); onDone();
    });
  }
  function commitmentModal(a, onDone) {
    var t, due;
    formModal("Commitment to " + a.name, function () {
      t = h("textarea", { maxlength: 500, required: true, placeholder: "e.g. Send a race-week plan" });
      due = h("input", { class: "cs-input", type: "date", value: todayKey(3) });
      return [field("What you promised", t), field("Due", due), h("p", { class: "cs-sub" }, "Kept in the athlete's open actions until you resolve it. Nothing is sent to the athlete.")];
    }, "Add", async function () {
      await post("commitment_add", { athlete_id: a.id, text: t.value, due_on: due.value || null });
      toast("Commitment added."); onDone();
    });
  }
  function coachAssignModal(a, onDone) {
    var sel, perm;
    var staff = (state.boot.staff || []).map(function (p) { return { key: p.id, label: p.name + (p.role === "admin" ? " (admin)" : "") }; });
    formModal("Coach for " + a.name, function () {
      sel = select([{ key: "", label: "No coach" }].concat(staff), a.coach_id || "", { class: "cs-input" });
      perm = select([{ key: "read_write", label: "Can program and message" }, { key: "read", label: "View only" }], a.assignment_permission || "read_write", { class: "cs-input" });
      return [field("Coach", sel), field("Access", perm),
        h("p", { class: "cs-sub" }, "Changing the coach ends the current assignment (kept in history) and starts a new one. The new coach starts a new message thread; earlier messages stay visible to administrators.")];
    }, "Save", async function () {
      await post("assignment_save", { athlete_id: a.id, coach_id: sel.value || null, permission_level: perm.value });
      toast(sel.value ? "Coach assigned." : "Coach removed."); onDone();
    });
  }
  function findAthleteModal() {
    openModal("Find an athlete", (function () {
      var q = h("input", { class: "cs-input", type: "search", placeholder: "Name or email (at least 2 letters)", "aria-label": "Search athletes" });
      var list = h("div", { class: "cs-search-results" });
      var timer = null;
      q.addEventListener("input", function () {
        clearTimeout(timer);
        timer = setTimeout(async function () {
          clear(list);
          if (q.value.trim().length < 2) return;
          try {
            var r = await api("athlete_search", { q: q.value.trim() });
            if (!r.results.length) { list.appendChild(h("div", { class: "cs-empty" }, "No athlete accounts match.")); return; }
            r.results.forEach(function (x) {
              list.appendChild(h("div", { class: "cs-search-row" },
                h("div", null, h("b", null, x.name), h("div", { class: "cs-sub" }, [x.email, x.coach_name ? "Coach: " + x.coach_name : "No coach"].filter(Boolean).join(" · "))),
                h("div", null,
                  h("button", { class: "cs-btn cs-btn-sm", type: "button", onclick: function () { closeModal(); go("athlete/" + x.id); } }, "Open"),
                  h("button", { class: "cs-btn cs-btn-sm cs-btn-primary", type: "button", onclick: function () { closeModal(); coachAssignModal({ id: x.id, name: x.name, coach_id: x.coach_id }, function () { go("athlete/" + x.id); router(); }); } }, x.coach_name ? "Change coach" : "Assign coach"))));
            });
          } catch (e) { list.appendChild(h("div", { class: "cs-empty" }, e.message)); }
        }, 250);
      });
      setTimeout(function () { q.focus(); }, 0);
      return [q, list];
    })());
  }
  function inviteModal() {
    var email, out;
    formModal("Invite an athlete", function () {
      email = h("input", { class: "cs-input", type: "email", required: true, placeholder: "athlete@example.com" });
      out = h("div", { class: "cs-sub" });
      var linkBtn = h("button", { class: "cs-btn cs-btn-sm", type: "button", onclick: async function () {
        try {
          var r = await gateway("coaching_join_link", "POST", {});
          clear(out); out.appendChild(h("div", null, "Your join link: ", h("input", { class: "cs-input", readonly: true, value: r.url, onclick: function (e) { e.target.select(); } })));
          if (navigator.clipboard) { try { await navigator.clipboard.writeText(r.url); toast("Join link copied."); } catch (e) {} }
        } catch (e) { out.textContent = e.message; }
      } }, "Show my join link");
      return [field("Athlete's email", email),
        h("p", { class: "cs-sub" }, "Athlevo emails the athlete an invitation from you. When they accept with that email, they join your roster. Or share your personal join link:"), linkBtn, out];
    }, "Send invitation", async function () {
      await gateway("coaching_invite_create", "POST", { email: email.value });
      toast("Invitation sent to " + email.value + ".");
    });
  }
  function reportRow(r) {
    var bits = [];
    if (r.rpe != null) bits.push("RPE " + r.rpe);
    if (r.feeling) bits.push({ easier: "Easier than expected", as_expected: "As expected", harder: "Harder than expected" }[r.feeling] || r.feeling);
    if (r.duration_minutes != null) bits.push(r.duration_minutes + " min");
    if (r.distance_km != null) bits.push(r.distance_km + " km");
    return h("li", null,
      h("div", { style: "display:flex;gap:8px;flex-wrap:wrap;align-items:center" }, h("b", null, fmtDate(r.date) + " · " + r.title),
        h("span", { class: "cs-pill" + (r.status === "skipped" ? " lvl-amber" : r.status === "completed" ? " lvl-green" : "") }, r.status),
        r.pain_present ? h("span", { class: "cs-pill lvl-red" }, "Pain" + (r.pain_severity ? " " + r.pain_severity + "/10" : "") + (r.pain_location ? " · " + r.pain_location : "")) : null,
        r.reviewed ? h("span", { class: "cs-tag" }, "Reviewed") : h("span", { class: "cs-tag" }, "Not reviewed")),
      bits.length ? h("div", { class: "cs-sub" }, bits.join(" · ")) : null,
      r.skip_reason ? h("div", { class: "cs-small" }, "Skip reason: " + r.skip_reason) : null,
      r.modification_reason ? h("div", { class: "cs-small" }, "Modified: " + r.modification_reason) : null,
      r.notes ? h("div", { class: "cs-note-box", style: "margin-top:6px" }, r.notes) : null);
  }
  function profileTraining(a, reload, from) {
    var programme = h("div", { class: "cst-host" });
    if (global.AthlevoStudioTraining) {
      global.AthlevoStudioTraining.mount(programme, { from: /^\d{4}-\d{2}-\d{2}$/.test(from || "") ? from : null, athleteId: a.id, athleteName: a.name, gateway: gateway, toast: toast, athletes: function () { return api("athletes").then(function (d) { return d.athletes; }); }, weekCache: function () { return pageCache.map; } });
    } else {
      programme.appendChild(h("p", { class: "cs-sub" }, "The training editor could not be loaded. Refresh the page."));
    }
    return h("div", { class: "cs-grid" },
      h("div", { class: "cs-card cs-card-pad" }, h("h3", { class: "cs-section-title", style: "margin-top:0" }, "Training plan"), programme),
      retentionUi() ? retentionUi().panel(a.id) : null,
      profileTrainingHistory(a));
  }
  function profileAssessment(a) {
    var host = h("div");
    if (!a.can_write || a.coach_id !== state.boot.me.id) return h("div", { class: "cs-card cs-empty" }, h("b", null, "For their coach"), "The assessment is written by the coach assigned to this athlete.");
    if (!global.AthlevoCoachAssessment) return h("p", { class: "cs-sub" }, "The assessment could not be loaded. Refresh the page.");
    global.AthlevoCoachAssessment.mount(host, a.id, { call: function (action, o) {
      return gateway(action, o.method, o.body, o.query).then(function (b) { return { ok: true, status: 200, body: b }; }, function (e) { return { ok: false, status: e.status || 0, body: e.body || { error: e.message } }; });
    } });
    return host;
  }
  function profileTrainingHistory(a) {
    var maxKm = Math.max.apply(null, a.weeks.map(function (w) { return w.km; }).concat([1]));
    var pain = a.readiness.filter(function (r) { return r.pain_present; });
    return h("div", { class: "cs-grid cs-two" },
      h("div", { class: "cs-grid" },
        h("div", { class: "cs-card" }, h("div", { class: "cs-card-head" }, h("h3", null, "Recent workouts and feedback"), h("a", { class: "cs-btn cs-btn-sm", href: "/", title: "The plan is edited in the Athlevo coach workspace" }, "Open plan in coach workspace")),
          a.reports.length ? h("ul", { class: "cs-list" }, a.reports.map(reportRow)) : h("div", { class: "cs-empty" }, "No workout reports in the last 5 weeks.")),
        h("div", { class: "cs-card" }, h("div", { class: "cs-card-head" }, h("h3", null, "Upcoming sessions")),
          a.upcoming_sessions.length ? h("ul", { class: "cs-list" }, a.upcoming_sessions.map(function (s) { return h("li", null, h("b", null, fmtDate(s.date) + " · " + s.title), h("div", { class: "cs-sub" }, [s.session_type, s.duration_minutes ? s.duration_minutes + " min" : null, s.distance_km ? s.distance_km + " km" : null].filter(Boolean).join(" · "))); }))
            : h("div", { class: "cs-empty" }, "No published sessions ahead. The athlete may need a plan."))),
      h("div", { class: "cs-grid" },
        h("div", { class: "cs-card cs-card-pad" }, h("h3", { class: "cs-section-title", style: "margin-top:0" }, "Weekly volume (synced activities) and adherence"),
          h("div", { class: "cs-weeks" }, a.weeks.map(function (w) { return h("div", { class: "cs-week", title: w.completed + " of " + w.planned + " planned sessions completed" }, h("span", null, w.km + " km"), h("i", { style: "height:" + Math.round(w.km / maxKm * 80) + "px" }), h("span", null, fmtDate(w.start)), h("span", null, w.planned ? w.completed + "/" + w.planned : "—")); }))),
        h("div", { class: "cs-card" }, h("div", { class: "cs-card-head" }, h("h3", null, "Daily check-ins (readiness)")),
          pain.length ? h("div", { class: "cs-safety", style: "margin:12px 18px 0" }, "Pain reported in " + pain.length + " recent check-in" + (pain.length > 1 ? "s" : "") + ". For a coach to assess; refer to a qualified professional if it sounds serious.") : null,
          a.readiness.length ? h("div", { class: "cs-table-wrap" }, h("table", { class: "cs-table" }, h("thead", null, h("tr", null, ["Date", "Energy", "Soreness", "Sleep", "Pain"].map(function (t) { return h("th", null, t); }))),
            h("tbody", null, a.readiness.map(function (r) { return h("tr", null, h("td", null, fmtDate(r.date)), h("td", null, r.energy != null ? r.energy + "/10" : "—"), h("td", null, r.soreness != null ? r.soreness + "/10" : "—"), h("td", null, r.sleep != null ? r.sleep + "/5" : "—"), h("td", null, r.pain_present ? h("span", { class: "cs-pill lvl-red" }, (r.pain_severity ? r.pain_severity + "/10" : "Yes") + (r.pain_location ? " · " + r.pain_location : "")) : "No")); }))))
            : h("div", { class: "cs-empty" }, "No daily check-ins in the last 5 weeks."))));
  }
  function profileRelationship(a, reload) {
    var notes = a.notes;
    var concerns = a.checkins.filter(function (c) { return c.concern_level && c.concern_level !== "none"; });
    var scheduled = a.checkins.filter(function (c) { return c.status === "scheduled"; });
    var done = a.checkins.filter(function (c) { return c.status === "completed"; });
    return h("div", { class: "cs-grid cs-two" },
      h("div", { class: "cs-grid" },
        h("div", { class: "cs-card" }, h("div", { class: "cs-card-head" }, h("h3", null, "Check-ins"), a.can_write ? h("button", { class: "cs-btn cs-btn-sm", type: "button", onclick: function () { checkinModal({ athlete_id: a.id, athlete_name: a.name }, reload); } }, "Record check-in") : null),
          done.length ? h("ul", { class: "cs-list" }, done.map(function (c) {
            return h("li", null, h("div", { style: "display:flex;gap:8px;flex-wrap:wrap;align-items:center" }, h("b", null, fmtDate(c.completed_at, true)), h("span", { class: "cs-tag" }, (opts("checkin_reasons").find(function (o) { return o.key === c.reason; }) || {}).label || c.reason), c.channel ? h("span", { class: "cs-sub" }, c.channel) : null, c.coach_name ? h("span", { class: "cs-sub" }, "by " + c.coach_name) : null),
              c.summary ? h("div", { style: "margin-top:4px" }, c.summary) : null,
              c.internal_note ? h("div", { class: "cs-note-box", style: "margin-top:6px" }, "Internal: " + c.internal_note) : null);
          })) : h("div", { class: "cs-empty" }, "No personal check-ins recorded yet.")),
        h("div", { class: "cs-card" }, h("div", { class: "cs-card-head" }, h("h3", null, "Internal coach notes"), a.can_write ? h("button", { class: "cs-btn cs-btn-sm", type: "button", onclick: function () { noteModal(a, reload); } }, "Add note") : null),
          notes == null ? h("div", { class: "cs-empty" }, "Notes could not be loaded.") : notes.length ? h("ul", { class: "cs-list" }, notes.map(function (n) { return h("li", null, h("div", { class: "cs-sub" }, n.author + " · " + fmtDateTime(n.created_at) + (n.pinned ? " · Pinned" : "")), h("div", { style: "white-space:pre-wrap;margin-top:3px" }, n.body)); })) : h("div", { class: "cs-empty" }, "No notes yet."))),
      h("div", { class: "cs-grid" },
        h("div", { class: "cs-card" }, h("div", { class: "cs-card-head" }, h("h3", null, "Scheduled follow-ups and commitments")),
          scheduled.length ? h("ul", { class: "cs-list" }, scheduled.map(function (c) { return h("li", null, h("b", null, "Due " + fmtDate(c.due_on, true)), " · ", c.summary || c.reason, a.can_write ? h("div", { class: "cs-action-tools" }, h("button", { class: "cs-btn cs-btn-sm", type: "button", onclick: function () { completeScheduled(a, c, reload); } }, "Mark done"), h("button", { class: "cs-btn cs-btn-sm", type: "button", onclick: async function () { await post("checkin_save", { athlete_id: a.id, checkin_id: c.id, status: "cancelled" }); toast("Cancelled"); reload(); } }, "Cancel")) : null, c.draft_message ? h("div", { class: "cs-note-box", style: "margin-top:6px" }, "Draft (not sent): " + c.draft_message) : null); })) : h("div", { class: "cs-empty" }, "Nothing scheduled.")),
        h("div", { class: "cs-card" }, h("div", { class: "cs-card-head" }, h("h3", null, "Athlete concerns")),
          concerns.length ? h("ul", { class: "cs-list" }, concerns.map(function (c) { return h("li", null, h("span", { class: "cs-pill " + (c.concern_level === "serious" ? "lvl-red" : "lvl-amber") }, c.concern_level), " ", c.athlete_concern || "(no detail)", h("div", { class: "cs-sub" }, fmtDate(c.completed_at || c.created_at, true) + (c.concern_resolved_at ? " · resolved " + fmtDate(c.concern_resolved_at) : "")), !c.concern_resolved_at && a.can_write ? h("button", { class: "cs-btn cs-btn-sm", type: "button", style: "margin-top:6px", onclick: async function () { await post("checkin_save", { athlete_id: a.id, checkin_id: c.id, concern_resolved: true }); toast("Concern marked resolved"); reload(); } }, "Mark concern resolved") : null); })) : h("div", { class: "cs-empty" }, "No concerns recorded. That does not mean the athlete is satisfied.")),
        h("div", { class: "cs-card" }, h("div", { class: "cs-card-head" }, h("h3", null, "Interaction history")),
          h("ul", { class: "cs-list" }, a.recent_messages.slice(0, 8).map(function (m) { return h("li", null, h("div", { class: "cs-sub" }, (m.sender_role === "coach" ? "Coach" : "Athlete") + " · " + fmtDateTime(m.created_at)), h("div", { style: "white-space:pre-wrap" }, String(m.body || "").slice(0, 280))); }).concat(
            a.action_history.slice(0, 12).map(function (e) { return h("li", null, h("div", { class: "cs-sub" }, e.actor + " · " + fmtDateTime(e.created_at)), (e.event_type || "").replace(/_/g, " ") + (e.note ? ": " + e.note : "")); }))))));
  }
  async function completeScheduled(a, c, reload) {
    var s;
    formModal("Complete follow-up", function () { s = h("textarea", { maxlength: 4000, required: true }); return [h("div", { class: "cs-note-box" }, c.summary || ""), field("What happened", s)]; }, "Mark done", async function () {
      if (!s.value.trim()) throw new Error("Add a short summary.");
      await post("checkin_save", { athlete_id: a.id, checkin_id: c.id, status: "completed", summary: s.value }); toast("Done"); reload();
    });
  }
  function noteModal(a, reload) {
    var t;
    formModal("Internal note · " + a.name, function () { t = h("textarea", { maxlength: 4000, required: true }); return [field("Note (coaches only)", t)]; }, "Save note", async function () {
      if (!t.value.trim()) throw new Error("Write a note first.");
      await post("note_add", { athlete_id: a.id, body: t.value }); toast("Note saved"); reload();
    });
  }
  function profileProgress(a) {
    var o = a.onboarding;
    var completedWeeks = a.weeks.filter(function (w) { return w.planned && w.completed === w.planned; }).length;
    return h("div", { class: "cs-grid cs-two" },
      queueUi() && a.reviews_ready ? queueUi().profileCard(a, router) : null,
      h("div", { class: "cs-card cs-card-pad" }, h("h3", { class: "cs-section-title", style: "margin-top:0" }, "Training trend (last 5 weeks)"),
        dl([["Weeks with every planned session done", completedWeeks + " of " + a.weeks.length],
          ["Volume, latest week", (a.weeks[a.weeks.length - 1] || {}).km + " km"],
          ["Volume, 5 weeks ago", (a.weeks[0] || {}).km + " km"]]),
        h("p", { class: "cs-def" }, "Personal records, completed training blocks and comparable-workout trends are not yet tracked reliably enough to show here. They are planned for the automated progress reports phase.")),
      h("div", { class: "cs-card cs-card-pad" }, h("h3", { class: "cs-section-title", style: "margin-top:0" }, "Onboarding milestones"),
        h("div", { class: "cs-milestones" }, o.milestones.map(function (m) { return h("div", { class: "cs-ms" + (m.done ? " done" : "") }, h("span", { class: "cs-ms-box" }, m.done ? "✓" : ""), h("span", null, m.label, h("span", { class: "cs-sub" }, " · " + m.source))); }))));
  }
  var BILLING_TAG = { manual: "green", manual_pending: "amber", whop: "info", trial: "amber", expired: "red", unpaid: "gray" };
  function billingTag(b) { return h("span", { class: "cs-pill lvl-" + (BILLING_TAG[b.state] || "gray") }, b.label); }
  function billingCard(a, reload) {
    var b = a.billing, admin = state.boot.me.role === "admin";
    if (!b) return null;
    var r = b.renewal, sub = b.subscription, mtrial = b.manual_trial;
    var rows = [["Billing", billingTag(b)], b.detail ? ["Status", b.detail] : null,
      admin ? ["Billing method", b.state === "unpaid" || b.state === "trial" || b.method === "none" ? "None yet" : b.method === "whop" ? "Automatic (Whop)" : "Manual (GCash, bank transfer)"] : null,
      admin && b.checkout ? ["Unfinished checkout", "Card page opened " + fmtDate(b.checkout.opened_on, true) + ", not paid. It does not change how they pay."] : null,
      admin && sub ? ["Whop subscription", sub.status + " · " + (TIER_LABEL[sub.tier] || sub.tier) + " · " + sub.billing_period + (sub.price_cents ? " · " + peso(sub.price_cents) : "")] : null,
      admin && mtrial ? ["Manual trial", fmtDate(mtrial.period_start, true) + " to " + fmtDate(mtrial.period_end, true)] : null,
      admin && r ? ["Whop link", (r.authorized ? "Authorised · first charge " + fmtDate(r.first_charge_at, true) : "Sent, not yet authorised · first charge would be " + fmtDate(r.first_charge_at, true)) + " · " + (r.athlete_chooses && !r.authorized ? "athlete chooses weekly, monthly or 3 months" : peso(r.price_cents) + " " + r.billing_period)] : null];
    // Renewal links are for clients with a recorded manual period (running or ended).
    var canRenew = admin && (b.state === "manual" || (b.method === "manual" && !b.whop_mode)) && (b.state === "manual" || b.state === "expired" || (b.state === "trial" && mtrial)) && !sub && !(r && r.authorized);
    var canStartTrial = admin && !sub && !mtrial && (b.state === "unpaid" || b.state === "manual_pending");
    var canExtendTrial = admin && mtrial && mtrial.running && !(r && r.authorized);
    return h("div", { class: "cs-card cs-card-pad" }, h("h3", { class: "cs-section-title", style: "margin-top:0" }, "Billing"),
      dl(rows),
      admin ? h("div", { class: "cs-action-tools" },
        canStartTrial ? h("button", { class: "cs-btn cs-btn-sm", type: "button", onclick: function () { manualTrialModal(a, null, reload); } }, "Start manual trial") : null,
        canExtendTrial ? h("button", { class: "cs-btn cs-btn-sm", type: "button", onclick: function () { manualTrialModal(a, mtrial, reload); } }, "Change trial end") : null,
        canRenew ? h("button", { class: "cs-btn cs-btn-sm", type: "button", onclick: function () { renewalLinkModal(a, reload); } }, r ? "Change Whop link" : mtrial && b.state === "trial" ? "Create Whop link for after the trial" : "Create Whop renewal link") : null,
        r && !r.authorized ? h("button", { class: "cs-btn cs-btn-sm", type: "button", onclick: function () { copyText(location.origin + "/trial?renew=" + r.checkout_ref); } }, "Copy link") : null,
        r && !r.authorized ? h("button", { class: "cs-btn cs-btn-sm cs-btn-ghost", type: "button", onclick: async function () {
          try { await post("renewal_link_revoke", { athlete_id: a.id }); toast("Renewal link withdrawn"); reload(); } catch (ex) { toast(ex.message); }
        } }, "Withdraw link") : null) : null,
      h("p", { class: "cs-def" }, "Being on a coach's roster does not make an athlete paid. Paid coaching comes from a recorded manual period or a Whop subscription."));
  }
  function manualTrialModal(a, existing, reload) {
    var start, end;
    formModal((existing ? "Change trial end · " : "Start manual trial · ") + a.name, function () {
      var s0 = existing ? existing.period_start : todayKey(0);
      start = h("input", { type: "date", value: s0, disabled: Boolean(existing) });
      var e0 = existing ? existing.period_end : new Date(Date.parse(s0 + "T00:00:00Z") + 6 * 86400000).toISOString().slice(0, 10);
      end = h("input", { type: "date", value: e0, min: existing ? todayKey(0) : s0 });
      if (!existing) start.addEventListener("change", function () { end.min = start.value; end.value = new Date(Date.parse(start.value + "T00:00:00Z") + 6 * 86400000).toISOString().slice(0, 10); });
      return [h("div", { class: "cs-row" }, field("Trial starts", start), field("Trial ends (last day)", end)),
        h("p", { class: "cs-muted cs-small" }, existing
          ? "Moves the last day of the trial. A Whop link the athlete has not authorised yet moves with it."
          : "Free coaching, recorded at ₱0, for athletes whose plan started before they could use the public 7-day trial. They will not be offered the public trial afterwards. Nothing is charged; to continue after the trial, create a Whop link.")];
    }, existing ? "Save" : "Start trial", async function () {
      if (existing) await post("manual_trial_extend", { athlete_id: a.id, end_date: end.value });
      else await post("manual_trial_start", { athlete_id: a.id, start_date: start.value, end_date: end.value });
      toast(existing ? "Trial updated" : "Manual trial started"); reload();
    });
  }
  function renewalLinkModal(a, reload) {
    var mt = a.billing && a.billing.manual_trial;
    var e = mt ? null : a.enrollment && !a.enrollment.inferred ? a.enrollment : null;
    var tier, period, price, first, choose;
    formModal((mt ? "Whop link after the trial · " : "Whop renewal link · ") + a.name, function () {
      tier = select(opts("tiers"), (e && e.tier) || "coaching");
      period = select([{ key: "weekly", label: "Weekly" }, { key: "monthly", label: "Monthly" }, { key: "quarterly", label: "Every 3 months" }], (e && ["weekly", "monthly", "quarterly"].indexOf(e.billing_period) >= 0 && e.billing_period) || "monthly");
      price = h("input", { type: "number", min: 1, step: 1, required: true, placeholder: "Agreed price in pesos" });
      // Never prefilled: a negotiated first price is not the renewal rate until the client agrees to it.
      var paid = mt ? mt.period_end : e ? e.period_end : null;
      var minDate = paid ? new Date(Date.parse(paid + "T00:00:00Z") + 86400000).toISOString().slice(0, 10) : todayKey(0);
      first = h("input", { type: "date", value: minDate, min: minDate });
      choose = h("input", { type: "checkbox" });
      choose.checked = Boolean(mt);
      var fixed = h("div", null, h("div", { class: "cs-row" }, field("Tier", tier), field("Billing", period)),
        field("Agreed renewal rate (₱ per billing period)", price),
        e && e.price_cents != null ? h("p", { class: "cs-muted cs-small" }, "The current period was recorded at ₱" + (e.price_cents / 100).toLocaleString("en-PH") + ". Enter the rate you agreed for the renewal.") : null);
      var sync = function () { fixed.style.display = choose.checked ? "none" : ""; price.required = !choose.checked; };
      choose.addEventListener("change", sync); setTimeout(sync, 0);
      return [h("label", { class: "cs-check" }, choose, "Let the athlete choose weekly, monthly or every 3 months (published Athlevo Coaching prices)"),
        fixed, field("First charge on", first),
        h("p", { class: "cs-muted cs-small" }, (paid ? (mt ? "Trial until " : "Paid until ") + fmtDate(paid, true) + ". Whop never charges before " + fmtDate(minDate, true) + ". " : "Record this client's current paid period first. ") +
          "No free trial. The client signs in, authorises the renewal on Whop and pays nothing until the first charge. They stay on manual billing until that charge succeeds.")];
    }, "Create link", async function () {
      var r = await post("renewal_link_create", choose.checked
        ? { athlete_id: a.id, athlete_chooses: true, first_charge_date: first.value }
        : { athlete_id: a.id, tier: tier.value, billing_period: period.value, price_cents: Math.round(Number(price.value) * 100), first_charge_date: first.value });
      var linkInput = h("input", { readonly: true, value: r.link, onclick: function (ev) { ev.target.select(); } });
      // formModal closes itself after this returns: show the link right after.
      setTimeout(function () {
        openModal("Renewal link ready", h("div", { class: "cs-form" },
          h("p", null, "Send this link to " + a.name + ". Only their account can open it. First charge: " + fmtDate(r.first_charge_at, true) + "."),
          field("Renewal link", linkInput),
          h("div", { class: "cs-row" }, h("button", { class: "cs-btn cs-btn-primary", type: "button", onclick: function () { copyText(r.link); } }, "Copy link"), h("button", { class: "cs-btn cs-btn-ghost", type: "button", onclick: function () { closeModal(); reload(); } }, "Done"))));
      }, 0);
    });
  }
  function profileSubscription(a, reload) {
    var e = a.enrollment, admin = state.boot.me.role === "admin";
    var hist = a.enrollment_history || [];
    return h("div", { class: "cs-grid cs-two" },
      h("div", { class: "cs-grid" },
        billingCard(a, reload),
        h("div", { class: "cs-card cs-card-pad" }, h("h3", { class: "cs-section-title", style: "margin-top:0" }, "Current subscription"),
          e ? dl([["Coaching tier", TIER_LABEL[e.tier] || e.tier || "Unknown"], ["Billing", e.billing_period], ["Period", fmtDate(e.period_start, true) + " – " + fmtDate(e.period_end, true)],
            e.is_legacy_pricing ? ["Legacy arrangement", (e.legacy_label || "Earlier pricing") + " · kept as agreed"] : ["Pricing", "Current offer"],
            e.entitlements_note ? ["Also includes", e.entitlements_note] : null,
            ["Renewal status", e.renewal_status_label], e.non_renewal_reason ? ["Reason not renewing", (opts("non_renewal_reasons").find(function (r) { return r.key === e.non_renewal_reason; }) || {}).label] : null,
            admin ? ["Price paid", peso(e.price_cents) + (e.billing_period === "quarterly" ? " / quarter" : e.billing_period === "monthly" ? " / month" : e.billing_period === "weekly" ? " / week" : "") + (e.discounted ? " (partner discount)" : "")] : null,
            admin && e.list_price_cents != null && e.list_price_cents !== e.price_cents ? ["Today's list price", peso(e.list_price_cents) + " (not applied: existing arrangements are never re-priced)"] : null,
            ["Source", e.inferred ? "Payment record (not yet confirmed)" : "Recorded enrollment"]]) : h("p", { class: "cs-muted" }, "No enrollment recorded and no matching payment found."),
          h("div", { class: "cs-action-tools" },
            e && a.can_write ? h("button", { class: "cs-btn cs-btn-sm", type: "button", onclick: function () { renewalModal(a.id, a.name, e, reload); } }, "Update renewal status") : null,
            admin ? h("button", { class: "cs-btn cs-btn-sm", type: "button", onclick: function () { enrollmentModal(a.id, a.name, e && !e.inferred ? e : null, reload, e && !e.inferred ? e : null); } }, e && !e.inferred ? "Edit enrollment" : "Record enrollment") : null,
            admin && e && !e.inferred ? h("button", { class: "cs-btn cs-btn-sm", type: "button", onclick: function () { enrollmentModal(a.id, a.name, null, reload, e); } }, "Record next period (renewal)") : null),
          h("p", { class: "cs-def" }, "Recording an enrollment here does not change what the athlete pays or can use in the app.")),
        h("div", { class: "cs-card" }, h("div", { class: "cs-card-head" }, h("h3", null, "Enrollment history")),
          hist.length ? h("ul", { class: "cs-list" }, hist.map(function (x) { return h("li", null, h("b", null, (TIER_LABEL[x.tier] || x.tier) + " · " + x.billing_period), h("div", { class: "cs-sub" }, fmtDate(x.period_start, true) + " – " + fmtDate(x.period_end, true) + " · " + x.renewal_status_label + (x.inferred ? " · from payment" : "") + (admin && x.price_cents != null ? " · " + peso(x.price_cents) : ""))); })) : h("div", { class: "cs-empty" }, "No history."))),
      admin ? h("div", { class: "cs-card" }, h("div", { class: "cs-card-head" }, h("h3", null, "Payments (admin only)")),
        a.payments && a.payments.length ? h("ul", { class: "cs-list" }, a.payments.map(function (p) { return h("li", null, h("b", null, peso(p.amount_cents) + " · " + p.product_id), h("div", { class: "cs-sub" }, "Paid " + fmtDate(p.paid_at, true) + " · covers to " + fmtDate(p.paid_through, true) + " · " + p.status + (p.livemode === false ? " · test" : ""))); })) : h("div", { class: "cs-empty" }, "No checkout payments matched to this athlete's email. Manual or GCash payments are not visible here.")) : null);
  }
  function renewalModal(athleteId, name, e, reload) {
    var s, r, n;
    formModal("Renewal · " + name, function () {
      s = select(opts("renewal_statuses"), e.renewal_status);
      r = select(opts("non_renewal_reasons"), e.non_renewal_reason || "not_provided");
      n = h("textarea", { maxlength: 2000, placeholder: "Anything worth remembering about their decision" });
      if (e.non_renewal_note) n.value = e.non_renewal_note;
      var why = h("div", { class: "cs-form" }, field("Why are they not renewing?", r), field("Note", n));
      var sync = function () { why.hidden = s.value !== "not_renewing"; };
      s.addEventListener("change", sync); setTimeout(sync, 0);
      return [field("Renewal status", s), why, e.inferred ? h("p", { class: "cs-muted cs-small" }, "This enrollment was read from a payment. Saving records it as an enrollment so the decision is kept.") : null];
    }, "Save", async function () {
      await post("enrollment_save", { athlete_id: athleteId, enrollment_id: e.id, renewal_status: s.value, non_renewal_reason: s.value === "not_renewing" ? r.value : null, non_renewal_note: s.value === "not_renewing" ? n.value : null });
      toast("Renewal updated"); reload();
    });
  }
  function enrollmentModal(athleteId, name, existing, reload, previous) {
    var tier, period, price, start, end, legacy, arrangement, entitlements;
    var e = existing || {};
    formModal((existing ? "Edit enrollment · " : previous ? "Record renewal · " : "Record enrollment · ") + name, function () {
      tier = select(opts("tiers"), e.tier || (previous && previous.tier) || "coaching");
      period = select(opts("billing_periods"), e.billing_period || (previous && previous.billing_period) || "monthly");
      price = h("input", { type: "number", min: 0, step: 1, required: true, placeholder: "Amount this athlete actually paid" });
      if (e.price_cents != null) price.value = String(e.price_cents / 100);
      var startDefault = e.period_start || (previous ? previous.period_end : todayKey(0));
      start = h("input", { type: "date", value: startDefault, required: true });
      end = h("input", { type: "date", value: e.period_end || "", required: true });
      legacy = h("input", { type: "checkbox", checked: e.is_legacy_pricing ? true : null });
      arrangement = select([{ key: "", label: "None (current offer)" }].concat(opts("legacy_arrangements")), e.legacy_arrangement || (previous && previous.legacy_arrangement) || "");
      entitlements = h("textarea", { maxlength: 1000, placeholder: "Benefits this athlete keeps from their arrangement, if any" });
      if (e.entitlements_note || (previous && previous.entitlements_note)) entitlements.value = e.entitlements_note || previous.entitlements_note;
      arrangement.addEventListener("change", function () { if (arrangement.value) legacy.checked = true; });
      var autoEnd = function () {
        if (existing || !start.value) return;
        var d = new Date(start.value + "T00:00:00Z");
        if (period.value === "weekly") d.setUTCDate(d.getUTCDate() + 7);
        else d.setUTCMonth(d.getUTCMonth() + (period.value === "quarterly" ? 3 : 1));
        end.value = d.toISOString().slice(0, 10);
      };
      period.addEventListener("change", autoEnd); start.addEventListener("change", autoEnd); setTimeout(autoEnd, 0);
      return [h("div", { class: "cs-row" }, field("Tier", tier), field("Billing", period)),
        h("div", { class: "cs-row" }, field("Period start", start), field("Period end", end)),
        field("Amount paid for this period (₱)", price), h("label", { class: "cs-check" }, legacy, "Legacy pricing arrangement"),
        field("Legacy arrangement", arrangement), field("Benefits kept from the arrangement", entitlements),
        h("p", { class: "cs-muted cs-small" }, "Today's list prices: " + opts("tiers").map(function (t) { return t.label + " " + (t.weekly_cents ? peso(t.weekly_cents) + "/wk, " : "") + peso(t.monthly_cents) + "/mo or " + peso(t.quarterly_cents) + "/qtr"; }).join(" · ") + ". The tier is the coaching delivered; the price is what this athlete pays. Recording this changes nothing the athlete pays or can use.")];
    }, "Save", async function () {
      var payload = { athlete_id: athleteId, tier: tier.value, billing_period: period.value, period_start: start.value, period_end: end.value, is_legacy_pricing: legacy.checked,
        legacy_arrangement: arrangement.value || null, entitlements_note: entitlements.value };
      // Never assume the public price: manual clients often have their own agreement.
      if (price.value === "" && !(existing && existing.price_cents != null)) throw new Error("Enter the amount this athlete actually paid.");
      if (price.value !== "") payload.price_cents = Math.round(Number(price.value) * 100);
      if (existing) payload.enrollment_id = existing.id;
      if (!existing && previous && !previous.inferred) payload.previous_enrollment_id = previous.id;
      await post("enrollment_save", payload); toast("Enrollment saved"); reload();
    });
  }

  // One card per athlete, message drafts and progress reviews (js/coachStudioQueue.js).
  var queueParts = null;
  function queueUi() {
    if (!queueParts && global.AthlevoStudioQueue) queueParts = global.AthlevoStudioQueue.create({
      h: h, append: append, clear: clear, api: api, post: post, toast: toast, modal: formModal, closeModal: closeModal, field: field,
      checkin: checkinModal, resolve: resolveModal, suggestFromRule: suggestFromRule,
      unsent: function (id) { var s = messageStore(); return s ? s.conv(id).draft.trim() : ""; },
      compose: function (id, text) { var s = messageStore(); if (!s) throw new Error("Messages could not be opened. Refresh the page."); s.setDraft(id, text); go("messages/" + id); },
      fmt: { fmtDate: fmtDate, ago: ago, todayKey: todayKey, priPill: priPill, RULE_LABEL: RULE_LABEL }
    });
    return queueParts;
  }
  var actionFilter = "athletes";
  async function pageActions(main) {
    setTitle("Priority Actions", h("button", { class: "cs-btn", type: "button", onclick: hardRefresh }, "Refresh"));
    var byAthlete = actionFilter === "athletes" && queueUi();
    if (actionFilter === "athletes" && !byAthlete) actionFilter = "open";
    var d = byAthlete ? await api("queue") : await api("actions", { status: actionFilter });
    schemaNote(d);
    if (actionFilter === "open") { counts.actions = d.actions.length; renderNav(); }
    var ownBox = ownSwitch(byAthlete ? d.now : d.actions);
    if (byAthlete) d = Object.assign({}, d, { now: own(d.now), later: own(d.later), clear: own(d.clear) });
    else d = Object.assign({}, d, { actions: own(d.actions) });
    var seg = h("div", { class: "cs-seg", role: "group", "aria-label": "Show" });
    [["athletes", "By athlete"], ["open", "All alerts"], ["resolved", "Resolved (30 days)"]].forEach(function (p) {
      seg.appendChild(h("button", { type: "button", "aria-pressed": actionFilter === p[0] ? "true" : "false", onclick: function () { actionFilter = p[0]; router(); } }, p[1]));
    });
    if (byAthlete) {
      counts.actions = d.open_actions; renderNav();
      append(clear(main), [h("div", { class: "cs-toolbar" }, seg, ownBox, h("span", { style: "flex:1" }), h("span", { class: "cs-muted cs-small" }, d.now.length + (d.now.length === 1 ? " athlete needs" : " athletes need") + " you today")), queueUi().queue(d, router)]);
      return;
    }
    var pri = { urgent: 0, high: 0, medium: 0, low: 0 };
    d.actions.forEach(function (a) { pri[a.priority]++; });
    clear(main);
    append(main, [
      h("div", { class: "cs-toolbar" }, seg, ownBox, h("span", { style: "flex:1" }), actionFilter === "open" ? h("span", { class: "cs-muted cs-small" }, pri.urgent + " urgent · " + pri.high + " high · " + pri.medium + " medium · " + pri.low + " low") : null),
      h("div", { class: "cs-card" }, d.actions.length ? h("div", { class: "cs-queue" }, d.actions.map(function (a) { return actionItem(a, router); }))
        : h("div", { class: "cs-empty" }, h("b", null, actionFilter === "open" ? "No open actions" : "Nothing resolved in the last 30 days"), "Each signal creates one action, never duplicates. Actions whose condition disappears (a message answered, a renewal recorded) close themselves; pain reports always need a person to resolve them.")),
      h("p", { class: "cs-def" }, "Follow-ups scheduled for a later date are listed after the actions that need attention today.")]);
  }

  var reportFilter = "unreviewed";
  async function pageReports(main) {
    setTitle("Training Reports");
    var d = await api("reports", { filter: reportFilter });
    counts.reports = d.counts.unreviewed; renderNav();
    var seg = h("div", { class: "cs-seg", role: "group" });
    [["unreviewed", "Unreviewed (" + d.counts.unreviewed + ")"], ["reviewed", "Reviewed"], ["all", "All (14 days)"]].forEach(function (p) {
      seg.appendChild(h("button", { type: "button", "aria-pressed": reportFilter === p[0] ? "true" : "false", onclick: function () { reportFilter = p[0]; router(); } }, p[1]));
    });
    var list = h("ul", { class: "cs-list" }), ownBox = ownSwitch(d.reports);
    d = Object.assign({}, d, { reports: own(d.reports) });
    d.reports.forEach(function (r) {
      var reply = h("textarea", { class: "cs-input", maxlength: 1500, placeholder: "Reply to the athlete (sent as your message)", style: "min-height:60px" });
      var replyBox = h("div", { hidden: true, style: "margin-top:8px" }, reply, h("div", { class: "cs-action-tools" },
        h("button", { class: "cs-btn cs-btn-sm cs-btn-primary", type: "button", onclick: async function () {
          if (!reply.value.trim()) return toast("Write a reply first.");
          try { await replyToReport(r.athlete_id, r.training_session_id, reply.value); toast("Reply sent"); router(); } catch (e) { toast(e.message); }
        } }, "Send reply"), h("button", { class: "cs-btn cs-btn-sm cs-btn-ghost", type: "button", onclick: function () { replyBox.hidden = true; } }, "Cancel")));
      var item = reportRow(Object.assign({}, r, { title: r.title }));
      item.insertBefore(h("div", { style: "display:flex;gap:8px;align-items:center;margin-bottom:4px" }, h("a", { class: "cs-name", href: "#/athlete/" + r.athlete_id + "/training" }, r.athlete_name), r.coach_name ? h("span", { class: "cs-sub" }, "Coach: " + r.coach_name) : null, r.concern ? h("span", { class: "cs-pill lvl-amber" }, "Needs a look") : null), item.firstChild);
      if (r.can_write) {
        item.appendChild(h("div", { class: "cs-action-tools" },
          !r.reviewed ? h("button", { class: "cs-btn cs-btn-sm", type: "button", onclick: async function () { try { await post("report_review", { athlete_id: r.athlete_id, training_session_id: r.training_session_id }); toast("Marked reviewed"); router(); } catch (e) { toast(e.message); } } }, "Mark reviewed") : null,
          r.is_my_athlete ? h("button", { class: "cs-btn cs-btn-sm", type: "button", onclick: function () { replyBox.hidden = false; reply.focus(); } }, "Reply") : null,
          h("a", { class: "cs-btn cs-btn-sm", href: "#/athlete/" + r.athlete_id + "/training" + (r.date ? "/" + r.date + (r.training_session_id ? "/" + r.training_session_id : "") : "") }, "Open workout and screenshots")));
        append(item, retentionUi() && retentionUi().acks(r, router));
        item.appendChild(replyBox);
      }
      list.appendChild(item);
    });
    clear(main);
    append(main, [h("div", { class: "cs-toolbar" }, seg, ownBox, h("span", { style: "flex:1" }), h("span", { class: "cs-muted cs-small" }, d.counts.concerns + " unreviewed with pain, illness or hard-effort signals, listed first")),
      h("div", { class: "cs-card" }, d.reports.length ? list : h("div", { class: "cs-empty" }, h("b", null, reportFilter === "unreviewed" ? "Inbox zero" : "No reports"), "Reports appear when athletes mark workouts done, modified or skipped in the app.")),
      h("p", { class: "cs-def" }, "Replies are sent only by the athlete's assigned coach, in their own words. Screenshots attached to a report open with the workout in the athlete's Training tab.")]);
  }

  async function pageCheckins(main) {
    setTitle("Check-ins");
    var d = await api("checkins");
    schemaNote(d);
    var reload = router;
    function dueRow(x) {
      return h("tr", null,
        h("td", { "data-label": "Athlete" }, h("a", { class: "cs-name", href: "#/athlete/" + x.athlete_id + "/relationship" }, x.athlete_name), h("div", { class: "cs-sub" }, x.coach_name || "")),
        h("td", { "data-label": "Tier" }, x.tier ? TIER_LABEL[x.tier] : "—", h("div", { class: "cs-sub" }, "every " + x.cadence_days + " days")),
        h("td", { "data-label": "Due" }, h("span", { class: "cs-pill " + (x.days_overdue > 0 ? "lvl-amber" : "") }, x.days_overdue > 0 ? x.days_overdue + " days overdue" : x.days_overdue === 0 ? "Due today" : "Due " + fmtDate(x.due_on))),
        h("td", { "data-label": "Last check-in" }, ago(x.last_checkin_at)),
        h("td", { "data-label": "Context" }, h("div", { class: "cs-small" }, x.context.length ? x.context.join(" ") : "Routine relationship check-in.")),
        h("td", null, x.can_write ? h("button", { class: "cs-btn cs-btn-sm cs-btn-primary", type: "button", onclick: function () { checkinModal({ athlete_id: x.athlete_id, athlete_name: x.athlete_name, reason: x.suggested_reason }, reload); } }, "Record") : null));
    }
    function schedRow(c) {
      return h("li", null, h("div", { style: "display:flex;gap:8px;flex-wrap:wrap;align-items:center" }, h("a", { class: "cs-name", href: "#/athlete/" + c.athlete_id + "/relationship" }, c.athlete_name),
        h("span", { class: "cs-pill " + (c.due_on < todayKey(0) ? "lvl-amber" : "") }, "Due " + fmtDate(c.due_on, true)), h("span", { class: "cs-tag" }, c.kind === "follow_up" ? "Follow-up" : "Check-in"), c.coach_name ? h("span", { class: "cs-sub" }, c.coach_name) : null),
        h("div", { style: "margin-top:3px" }, c.summary || ""),
        c.draft_message ? h("div", { class: "cs-note-box", style: "margin-top:6px" }, "Draft (not sent): " + c.draft_message) : null,
        c.can_write ? h("div", { class: "cs-action-tools" }, h("button", { class: "cs-btn cs-btn-sm", type: "button", onclick: function () { completeScheduled({ id: c.athlete_id }, c, reload); } }, "Mark done"),
          h("button", { class: "cs-btn cs-btn-sm", type: "button", onclick: async function () { await post("checkin_save", { athlete_id: c.athlete_id, checkin_id: c.id, status: "cancelled" }); toast("Cancelled"); reload(); } }, "Cancel")) : null);
    }
    clear(main);
    append(main, [
      h("div", { class: "cs-card" }, h("div", { class: "cs-card-head" }, h("h2", null, "Due for a personal check-in (" + d.due.length + ")"), h("span", { class: "cs-sub" }, "Cadence follows each tier's commitment (Settings)")),
        d.due.length ? h("div", { class: "cs-table-wrap" }, h("table", { class: "cs-table cs-responsive" }, h("thead", null, h("tr", null, ["Athlete", "Tier", "Due", "Last check-in", "Why now", ""].map(function (t) { return h("th", null, t); }))), h("tbody", null, d.due.map(dueRow))))
          : h("div", { class: "cs-empty" }, "No check-ins due in the next 3 days.")),
      h("div", { class: "cs-grid cs-two", style: "margin-top:16px" },
        h("div", { class: "cs-card" }, h("div", { class: "cs-card-head" }, h("h2", null, "Scheduled follow-ups (" + d.scheduled.length + ")"), d.overdue.length ? h("span", { class: "cs-pill lvl-amber" }, d.overdue.length + " overdue") : null),
          d.scheduled.length ? h("ul", { class: "cs-list" }, d.scheduled.map(schedRow)) : h("div", { class: "cs-empty" }, "Nothing scheduled.")),
        h("div", { class: "cs-card" }, h("div", { class: "cs-card-head" }, h("h2", null, "Recent check-ins")),
          d.recent.length ? h("ul", { class: "cs-list" }, d.recent.slice(0, 20).map(function (c) { return h("li", null, h("a", { class: "cs-name", href: "#/athlete/" + c.athlete_id + "/relationship" }, c.athlete_name), h("span", { class: "cs-sub" }, " · " + fmtDate(c.completed_at, true) + (c.coach_name ? " · " + c.coach_name : "")), h("div", { class: "cs-small" }, c.summary || "")); })) : h("div", { class: "cs-empty" }, "No check-ins recorded yet."))),
      h("p", { class: "cs-def" }, "Message drafts are kept for the coach to send personally. Coach Studio never sends messages or writes as a coach. AI-assisted drafting can be added to this same draft field later.")]);
  }

  async function pageRenewals(main) {
    setTitle("Renewals");
    var d = await api("renewals");
    schemaNote(d);
    var admin = state.boot.me.role === "admin";
    function card(x) {
      var e = x.enrollment;
      var statusSel = x.can_write ? select(opts("renewal_statuses"), e.renewal_status, { class: "cs-input", "aria-label": "Renewal status for " + x.athlete_name, onchange: function (ev) {
        if (ev.target.value === "not_renewing") { renewalModal(x.athlete_id, x.athlete_name, Object.assign({}, e, { renewal_status: "not_renewing" }), router); ev.target.value = e.renewal_status; return; }
        post("enrollment_save", { athlete_id: x.athlete_id, enrollment_id: e.id, renewal_status: ev.target.value }).then(function () { toast("Updated"); router(); }).catch(function (er) { toast(er.message); });
      } }) : h("span", { class: "cs-tag" }, e.renewal_status_label);
      return h("div", { class: "cs-rcard" },
        h("div", { style: "display:flex;justify-content:space-between;align-items:flex-start;gap:6px" }, h("a", { class: "cs-name", href: "#/athlete/" + x.athlete_id + "/subscription" }, x.athlete_name), tierTag(e)),
        x.why ? h("div", { class: "cs-small", style: "font-weight:600" }, x.why) : null,
        h("div", { class: "cs-sub" }, (x.days_to_expiry < 0 ? "Ended " : x.auto_renews ? "Renews " : "Ends ") + fmtDate(e.period_end, true) + (x.coach_name ? " · " + x.coach_name : "")),
        h("div", { class: "cs-small" }, "Adherence: " + (x.adherence.planned ? x.adherence.completed + "/" + x.adherence.planned : "—") + " · Last contact " + ago(x.last_interaction_at)),
        x.concerns.length ? h("div", { class: "cs-small", style: "color:var(--amber)" }, x.concerns[0]) : null,
        admin && x.last_payment ? h("div", { class: "cs-sub" }, "Last payment " + peso(x.last_payment.amount_cents) + " · " + fmtDate(x.last_payment.paid_at, true)) : null,
        queueUi() ? queueUi().renewalTools(x, router, d.reviews_ready) : null,
        statusSel);
    }
    var board = h("div", { class: "cs-board" }, d.buckets.map(function (b) {
      var rows = d.groups[b.key] || [];
      return h("div", { class: "cs-col" }, h("h3", null, h("span", null, b.label), h("span", null, String(rows.length))), rows.length ? rows.map(card) : h("p", { class: "cs-sub", style: "margin:4px" }, "None"));
    }));
    clear(main);
    append(main, [
      h("div", { class: "cs-card cs-card-pad", style: "margin-bottom:14px" }, h("div", { class: "cs-small" }, h("b", null, "Timeline: "), "14 days before: review progress and satisfaction · 7 days: discuss the next block · 3 days: send renewal options · expiry day: courteous reminder · after: understand their decision. Each step appears in Priority Actions on time.")),
      board,
      d.undecided && d.undecided.length ? h("div", null, h("h3", { class: "cs-section-title" }, "Still open after the period ended (" + d.undecided.length + ")"), h("p", { class: "cs-def" }, "Each athlete stays here until a new period or a decision is recorded."), h("div", { class: "cs-open-grid", style: "display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,260px),1fr));gap:12px" }, d.undecided.map(card))) : null,
      d.later.length ? h("div", null, h("h3", { class: "cs-section-title" }, "Next 15–45 days"), h("div", { class: "cs-card" }, h("ul", { class: "cs-list" }, d.later.map(function (x) { return h("li", null, h("a", { class: "cs-name", href: "#/athlete/" + x.athlete_id + "/subscription" }, x.athlete_name), h("span", { class: "cs-sub" }, " · ends " + fmtDate(x.enrollment.period_end, true) + " (" + x.days_to_expiry + " days) · " + (TIER_LABEL[x.enrollment.tier] || ""))); })))) : null,
      admin && d.no_enrollment.length ? h("div", null, h("h3", { class: "cs-section-title" }, "Coached athletes without an enrollment record (" + d.no_enrollment.length + ")"),
        h("div", { class: "cs-card" }, h("ul", { class: "cs-list" }, d.no_enrollment.map(function (x) { return h("li", { style: "display:flex;justify-content:space-between;gap:8px;align-items:center" }, h("span", null, h("a", { class: "cs-name", href: "#/athlete/" + x.athlete_id + "/subscription" }, x.athlete_name), h("span", { class: "cs-sub" }, x.coach_name ? " · " + x.coach_name : "")), h("button", { class: "cs-btn cs-btn-sm", type: "button", onclick: function () { enrollmentModal(x.athlete_id, x.athlete_name, null, router, null); } }, "Record enrollment")); }))),
        h("p", { class: "cs-def" }, "Renewal tracking needs each athlete's period. Payments through public checkout are read automatically; manual and GCash arrangements need to be recorded once.")) : null,
      h("p", { class: "cs-def" }, "* Read from a payment record. Prices and access are never changed from here.")]);
  }

  async function pageOnboarding(main) {
    setTitle("Onboarding");
    var d = await api("onboarding");
    schemaNote(d);
    var ms = opts("onboarding_milestones");
    clear(main);
    if (!d.athletes.length) {
      append(main, h("div", { class: "cs-card cs-empty" }, h("b", null, "No athletes in their first weeks"), "Athletes appear here for their first 14 days, or until onboarding is complete."));
      return;
    }
    var legend = h("div", { class: "cs-small cs-muted", style: "margin-bottom:10px" }, ms.map(function (m, i) { return (i + 1) + ". " + m.label; }).join(" · "));
    var rows = d.athletes.map(function (x) {
      var cells = h("div", { class: "cs-ob-grid" }, x.onboarding.milestones.map(function (m, i) {
        var auto = m.done && m.source !== "Confirmed by coach";
        return h("button", { type: "button", class: "cs-ob-cell" + (m.done ? " done" : "") + (auto ? " auto" : ""), title: (i + 1) + ". " + m.label + " — " + (m.done ? "Done · " + m.source : m.source) + (x.can_write && !auto ? (m.done ? " (click to undo)" : " (click to confirm)") : ""),
          "aria-label": m.label + (m.done ? ", done" : ", not done"), disabled: !x.can_write || auto ? true : null,
          onclick: async function () { try { await post("onboarding_mark", { athlete_id: x.athlete_id, milestone_key: m.key, done: !m.done }); toast("Updated"); router(); } catch (e) { toast(e.message); } } }, m.done ? "✓" : "");
      }));
      return h("tr", null,
        h("td", { "data-label": "Athlete" }, h("a", { class: "cs-name", href: "#/athlete/" + x.athlete_id + "/progress" }, x.athlete_name), h("div", { class: "cs-sub" }, (x.coach_name || "Unassigned") + (x.tier ? " · " + TIER_LABEL[x.tier] : ""))),
        h("td", { "data-label": "Day" }, x.onboarding.day != null ? "Day " + x.onboarding.day : "—"),
        h("td", { "data-label": "Progress" }, h("div", { style: "display:flex;gap:8px;align-items:center" }, h("div", { class: "cs-progress" }, h("i", { style: "width:" + Math.round(x.onboarding.completed / x.onboarding.total * 100) + "%" })), h("span", { class: "cs-num cs-small" }, x.onboarding.completed + "/" + x.onboarding.total))),
        h("td", { "data-label": "Milestones" }, cells));
    });
    append(main, [legend, h("div", { class: "cs-card cs-table-wrap" }, h("table", { class: "cs-table cs-responsive" }, h("thead", null, h("tr", null, ["Athlete", "Day", "Progress", "Milestones"].map(function (t) { return h("th", null, t); }))), h("tbody", null, rows))),
      h("p", { class: "cs-def" }, "Milestones seen in app data tick themselves (account, payment, profile, goals, coach, published plan, first completed workout, reviewed report, first-week check-in). The personal welcome, and anything the data cannot see, is confirmed by the coach.")]);
  }

  async function pageHub(main) {
    setTitle("Coaching Hub");
    banner(null);
    clear(main);
    append(main, h("div", { class: "cs-card cs-card-pad cs-placeholder" }, h("h2", null, "Planned for a later phase"),
      h("p", { class: "cs-muted" }, "The Coaching Hub (group calls, educational resources, announcements and recordings) is not built yet. Nothing on this page is live."),
      h("p", { class: "cs-muted" }, "Phase 1 focuses on athlete attention, check-ins, renewals, onboarding and training reports.")));
  }

  // Company finances: for the founder only (js/coachStudioBusiness.js). The server refuses anyone else.
  var business = null;
  function pageBusiness(main, route) {
    if (!state.boot.me.business || !global.AthlevoStudioBusiness) return pageOverview(main);
    if (!business) business = global.AthlevoStudioBusiness.create(mobileContext());
    return business.page(main, route);
  }
  // Streaks, phases, one-tap acknowledgments and the Engagement page (js/coachStudioRetention.js).
  var retention = null;
  function retentionUi() {
    if (!retention && global.AthlevoStudioRetention) retention = global.AthlevoStudioRetention.create({ h: h, append: append, clear: clear, api: api, post: post, toast: toast, setTitle: setTitle, modal: formModal, closeModal: closeModal, field: field, select: select, kpi: kpi, fmt: { fmtDate: fmtDate } });
    return retention;
  }
  async function pageEngagement(main) { if (retentionUi()) return retentionUi().page(main); throw new Error("Refresh the page to open Engagement."); }

  async function pageAnalytics(main) {
    setTitle("Analytics");
    var d = await api("analytics");
    schemaNote(d);
    var m = d.metrics;
    function metric(label, obj, fmt) {
      return kpi(label, obj.value == null ? "—" : fmt(obj.value), obj.period || (obj.sample ? "n = " + obj.sample : ""), { def: obj.definition, unavailable: obj.unavailable });
    }
    var tiles = h("div", { class: "cs-grid cs-kpis" },
      metric("Renewal rate", m.renewal_rate, pct), metric("Renewal rate, last month", m.renewal_rate_previous, pct), metric("Churn rate", m.churn_rate, pct),
      metric("Average subscription duration", m.average_duration, function (v) { return v.toFixed(1) + " mo"; }),
      metric("Onboarding completion", m.onboarding_completion, pct), metric("Check-in completion", m.checkin_completion, pct),
      kpi("Unresolved concerns", m.unresolved_concerns.value, "", { def: m.unresolved_concerns.definition, alert: m.unresolved_concerns.value > 0 }),
      d.financial ? kpi("MRR, app accounts only", peso(m.mrr.value_cents), h("a", { href: "#/business" }, "Company total in Business"), { def: m.mrr.definition }) : null,
      d.financial ? kpi("Website and app payments", peso(m.cash_collected.value_cents), m.cash_collected.period + " · " + m.cash_collected.count + " payments", { def: m.cash_collected.definition }) : null,
      kpi("Lifetime value", "—", "", { unavailable: m.lifetime_value.unavailable }));
    var revenue = d.financial ? h("div", { class: "cs-card cs-card-pad" }, h("h3", { class: "cs-section-title", style: "margin-top:0" }, "Recurring revenue by tier"),
      Object.keys(m.revenue_by_tier.value_cents).length ? h("div", { class: "cs-bars" }, Object.keys(m.revenue_by_tier.value_cents).map(function (k) {
        var v = m.revenue_by_tier.value_cents[k];
        return h("div", { class: "cs-bar-row" }, h("span", null, TIER_LABEL[k] || k), h("div", { class: "cs-bar" }, h("i", { style: "width:" + Math.round(v / (m.mrr.value_cents || 1) * 100) + "%" })), h("span", { class: "cs-num cs-small" }, peso(v)));
      })) : h("p", { class: "cs-muted cs-small" }, "No priced active enrollments yet."), h("p", { class: "cs-def" }, m.revenue_by_tier.definition),
      m.legacy_arrangements ? h("div", null, h("h3", { class: "cs-section-title" }, "Legacy arrangements"),
        h("p", { class: "cs-small" }, m.legacy_arrangements.count ? m.legacy_arrangements.count + " active athlete" + (m.legacy_arrangements.count === 1 ? "" : "s") + " on an earlier price or discontinued offer · " + peso(m.legacy_arrangements.mrr_cents) + " per month" : "No active legacy arrangements."),
        m.legacy_arrangements.by_arrangement.length ? h("ul", { class: "cs-list" }, m.legacy_arrangements.by_arrangement.map(function (x) { return h("li", null, x.label + ": " + x.count); })) : null,
        h("p", { class: "cs-def" }, "At today's list prices the same active athletes would be " + peso(m.legacy_arrangements.list_price_mrr_cents) + " per month. " + m.legacy_arrangements.definition)) : null) : null;
    var reasons = h("div", { class: "cs-card cs-card-pad" }, h("h3", { class: "cs-section-title", style: "margin-top:0" }, "Why athletes did not renew"),
      m.cancellation_reasons.value.length ? h("div", { class: "cs-bars" }, m.cancellation_reasons.value.map(function (r) { return h("div", { class: "cs-bar-row" }, h("span", null, r.label), h("div", { class: "cs-bar" }, h("i", { style: "width:" + Math.round(r.count / m.cancellation_reasons.value[0].count * 100) + "%" })), h("span", { class: "cs-num" }, String(r.count))); }))
        : h("p", { class: "cs-muted cs-small" }, "No non-renewals recorded yet. Reasons are collected from Renewals from now on."));
    var perf = h("div", { class: "cs-card" }, h("div", { class: "cs-card-head" }, h("h3", null, "Coach performance and workload")),
      h("div", { class: "cs-table-wrap" }, h("table", { class: "cs-table cs-responsive" }, h("thead", null, h("tr", null, ["Coach", "Athletes", "Urgent", "Open actions", "Overdue check-ins", "Median reply", "Median action resolution", "Check-ins (30d)"].map(function (t) { return h("th", null, t); }))),
        h("tbody", null, d.coach_performance.map(function (c) {
          var hrs = function (v) { return v == null ? "—" : v < 48 ? Math.round(v) + " h" : Math.round(v / 24) + " d"; };
          return h("tr", null, h("td", { "data-label": "Coach", class: "cs-name" }, c.coach_name), h("td", { "data-label": "Athletes" }, String(c.athletes)), h("td", { "data-label": "Urgent" }, String(c.urgent)), h("td", { "data-label": "Open actions" }, String(c.open_actions)), h("td", { "data-label": "Overdue check-ins" }, String(c.overdue_checkins)),
            h("td", { "data-label": "Median reply" }, hrs(c.median_reply_hours) + (c.reply_sample ? " (" + c.reply_sample + ")" : "")), h("td", { "data-label": "Median resolution" }, hrs(c.median_action_resolution_hours)), h("td", { "data-label": "Check-ins (30d)" }, String(c.checkins_30d)));
        })))), h("p", { class: "cs-def", style: "padding:0 18px 12px" }, "Reply time: hours from an athlete's first unanswered message to the coach's next message (last 60 days). Resolution time excludes actions that closed themselves."));
    clear(main);
    append(main, [tiles, h("div", { class: "cs-grid cs-two", style: "margin-top:16px" }, perf, h("div", { class: "cs-grid" }, revenue, reasons)),
      h("p", { class: "cs-def" }, "Retention is measured on renewal cohorts: enrollments whose period ended in the month, using each athlete's real monthly or quarterly period, not by comparing active-athlete totals. Quarterly prices count as one third per month in recurring revenue. Metrics without enough history say so instead of showing a number.")]);
  }

  /* ───────────────────────── trials & billing (Whop) ───────────────────────── */
  var STAGE_LABEL = { invited: "Invited", opened: "Link opened", expired: "Invite expired", revoked: "Revoked", account_created: "Account created", trial_active: "Trial active", payment_failed: "Payment failed", cancelled: "Cancelled", converted: "Paying", ended: "Ended" };
  var STAGE_LVL = { trial_active: "info", converted: "green", payment_failed: "red", cancelled: "amber", opened: "gray", invited: "gray", account_created: "amber", expired: "gray", revoked: "gray", ended: "gray" };
  function copyText(text) {
    if (global.navigator && global.navigator.clipboard) return global.navigator.clipboard.writeText(text).then(function () { toast("Link copied"); }, function () { toast("Copy failed: select the link and copy it"); });
    toast("Select the link and copy it");
  }
  function trialInviteModal(d, onDone) {
    var admin = state.boot.me.role === "admin";
    var err = h("p", { class: "cs-error", role: "alert" });
    var name = h("input", { maxlength: 120, placeholder: "e.g. Ana Reyes" });
    var contact = h("input", { maxlength: 200, placeholder: "Messenger name, email or phone" });
    var note = h("textarea", { maxlength: 1000, placeholder: "Context from the Messenger conversation (coaches only)" });
    var tier = select((d.offers || []).map(function (o) { return { key: o.tier, label: (o.private ? "Private: " : "") + o.name + " · " + o.prices.join(", ") }; }), "coaching");
    var days = select([{ key: "7", label: "7 days" }, { key: "14", label: "14 days" }, { key: "30", label: "30 days" }], "14");
    var staff = (state.boot.staff || []).map(function (p) { return { key: p.id, label: p.name + (p.role === "admin" ? " (admin)" : "") }; });
    var coach = admin ? select([{ key: "", label: "Me" }].concat(staff), "") : null;
    var btn = h("button", { class: "cs-btn cs-btn-primary", type: "submit" }, "Create invitation link");
    var form = h("form", { class: "cs-form", novalidate: true },
      field("Coaching", tier), h("p", { class: "cs-muted cs-small" }, "Athlevo Coaching lets the athlete choose how to pay. Private options are not on the website: use them only when the athlete raises price or asks for 1-on-1."), field("Invitee name", name), field("Contact (optional)", contact),
      admin ? field("Coach for this athlete", coach) : null, field("Link expires after", days), field("Note (optional)", note),
      h("p", { class: "cs-muted cs-small" }, "Each link is single-use and can only be redeemed by a new athlete. Existing athletes are never charged through it."),
      err, h("div", { class: "cs-row" }, btn, h("button", { class: "cs-btn cs-btn-ghost", type: "button", onclick: closeModal }, "Cancel")));
    form.addEventListener("submit", async function (e) {
      e.preventDefault(); err.textContent = ""; btn.disabled = true;
      try {
        var r = await post("trial_invite_create", { recommended_tier: tier.value, invitee_name: name.value.trim(), invitee_contact: contact.value.trim(), note: note.value.trim(), coach_id: coach && coach.value ? coach.value : undefined, expires_in_days: Number(days.value) });
        var linkInput = h("input", { readonly: true, value: r.link, onclick: function (ev) { ev.target.select(); } });
        openModal("Invitation ready", h("div", { class: "cs-form" },
          h("p", null, "Send this link to " + (name.value.trim() || "the athlete") + " on Messenger. It expires " + fmtDate(r.expires_at, true) + "."),
          field("Invitation link", linkInput),
          h("div", { class: "cs-row" }, h("button", { class: "cs-btn cs-btn-primary", type: "button", onclick: function () { copyText(r.link); } }, "Copy link"), h("button", { class: "cs-btn cs-btn-ghost", type: "button", onclick: closeModal }, "Done"))));
        onDone();
      } catch (ex) { err.textContent = ex.message; }
      finally { btn.disabled = false; }
    });
    openModal("New trial invitation", form);
  }
  async function pageTrials(main) {
    var d = await api("trials");
    var admin = state.boot.me.role === "admin";
    function reload() { router(); }
    setTitle("Trials & Billing", h("button", { class: "cs-btn cs-btn-primary", type: "button", onclick: function () { trialInviteModal(d, reload); } }, "New trial invitation"));
    banner(null);
    var c = d.counts, s = d.stats;
    var tiles = h("div", { class: "cs-grid cs-kpis" },
      kpi("Invited", String(c.invited), "links not yet used", { def: "Active invitation links that have not been redeemed." }),
      kpi("Activated", String(c.activated), "in a free trial now", { def: "Athletes who authorised payment and are inside the 7-day trial." }),
      kpi("Converted", String(c.converted), "paying through Whop", { def: "Trials that reached their first successful payment." }),
      kpi("Paid, no trial", String(d.paid_direct || 0), "paying through Whop", { def: "Athletes who bought coaching from the checkout without a free trial and are still subscribed. Not counted in the trial numbers." }),
      kpi("Cancelled", String(c.cancelled), "", { def: "Cancelled during the trial (never charged) or scheduled to end after a paid period." }),
      kpi("Expired", String(c.expired), "", { def: "Invites that expired unused, or subscriptions that have ended." }),
      kpi("Trial-to-paid", s.conversion_rate == null ? "—" : s.conversion_rate + "%", s.decided ? s.converted + " of " + s.decided + " decided trials" : "no trials decided yet", { def: "Converted ÷ trials whose outcome is known (paid, or cancelled/expired). Trials still running are excluded. Of all trials started, including those still running: " + (s.conversion_rate_all == null ? "—" : s.conversion_rate_all + "%") + "." }),
      kpi("Need follow-up", String(d.follow_up_count), "", { alert: d.follow_up_count > 0, def: "Invitations or trials where a personal message from the coach would help now." }));
    var billing = d.billing ? h("div", { class: "cs-card cs-card-pad" },
      h("h3", { class: "cs-section-title", style: "margin-top:0" }, "How athletes are billed"),
      h("div", { class: "cs-row" }, h("span", { class: "cs-pill lvl-info" }, "Auto-billed (Whop): " + d.billing.automatic), h("span", { class: "cs-pill lvl-gray" }, "Manually managed: " + d.billing.manual_coached)),
      h("p", { class: "cs-def" }, d.billing.note)) : null;
    var rows = d.invites || [];
    var table = rows.length ? h("div", { class: "cs-card" }, h("div", { class: "cs-card-head" }, h("h3", null, "Invitations and trials")),
      h("div", { class: "cs-table-wrap" }, h("table", { class: "cs-table cs-responsive" },
        h("thead", null, h("tr", null, ["Invitee", "Offer", "Stage", "Trial ends / next billing", admin ? "Coach" : null, "Follow-up", ""].filter(function (x) { return x !== null; }).map(function (t) { return h("th", null, t); }))),
        h("tbody", null, rows.map(function (i) {
          var sub = i.sub;
          var dates = !sub ? (i.redeemed_at ? "Checkout not finished" : "Link expires " + fmtDate(i.expires_at)) :
            sub.status === "pending_checkout" ? "Checkout not finished" :
            sub.status === "trialing" ? "Trial ends " + fmtDate(sub.trial_ends_at) :
            sub.status === "canceling" ? "Access until " + fmtDate(sub.access_ends_at || sub.trial_ends_at) :
            sub.next_billing_at && (sub.status === "active" || sub.status === "past_due") ? "Next billing " + fmtDate(sub.next_billing_at) :
            sub.access_ends_at ? "Ended " + fmtDate(sub.access_ends_at) : "—";
          var active = !i.redeemed_at && i.stage !== "revoked" && i.stage !== "expired";
          return h("tr", null,
            h("td", { "data-label": "Invitee" }, h("div", null, h("div", { class: "cs-name" }, i.athlete_name || i.invitee_name || "Unnamed invite"), h("div", { class: "cs-sub" }, i.source === "app" ? "Signed up in the app · " + fmtDate(i.created_at) : i.source === "direct" ? "Coaching checkout, no trial · " + fmtDate(i.created_at) : (i.invitee_contact || ("Created " + fmtDate(i.created_at)))))),
            h("td", { "data-label": "Offer" }, i.offer_name, sub && sub.price ? h("div", { class: "cs-sub" }, sub.price) : null),
            h("td", { "data-label": "Stage" }, h("span", { class: "cs-pill lvl-" + (STAGE_LVL[i.stage] || "gray"), title: sub && sub.last_failure_message ? sub.last_failure_message : "" }, STAGE_LABEL[i.stage] || i.stage)),
            h("td", { "data-label": "Dates" }, dates),
            admin ? h("td", { "data-label": "Coach" }, i.coach_name || "—") : null,
            h("td", { "data-label": "Follow-up" }, i.follow_ups.length ? h("ul", { class: "cs-list cs-small" }, i.follow_ups.map(function (f) { return h("li", null, f); })) : h("span", { class: "cs-sub" }, "—")),
            h("td", { "data-label": "" }, active ? h("div", { class: "cs-row" },
              h("button", { class: "cs-btn cs-btn-ghost", type: "button", onclick: function () { copyText(i.link); } }, "Copy link"),
              h("button", { class: "cs-btn cs-btn-ghost", type: "button", onclick: async function (e) {
                e.target.disabled = true;
                try { await post("trial_invite_revoke", { invite_id: i.id }); toast("Invitation revoked"); reload(); }
                catch (ex) { toast(ex.message); e.target.disabled = false; }
              } }, "Revoke")) : (i.athlete_id ? h("button", { class: "cs-btn cs-btn-ghost", type: "button", onclick: function () { go("athlete/" + i.athlete_id); } }, "Open athlete") : null)));
        })))))
      : h("div", { class: "cs-card cs-empty" }, h("b", null, "No trials yet"), "Create a link for a qualified Messenger lead. They choose weekly, monthly or 3-month billing, start a 7-day free trial, and Whop bills from day 8 unless they cancel.");
    append(clear(main), [tiles, billing, table]);
  }

  function newCoachCard(boot) {
    var rule = boot.new_athlete_coach, staff = (boot.staff || []).map(function (p) { return { key: p.id, label: p.name }; });
    var pick = select((rule ? [] : [{ key: "", label: "Not chosen" }]).concat(staff), rule ? rule.coach_id : "", { class: "cs-input", "aria-label": "New athletes go to" });
    var err = h("p", { class: "cs-error" });
    var save = h("button", { class: "cs-btn cs-btn-primary", type: "button", disabled: boot.schema_ready ? null : true, onclick: async function () {
      err.textContent = "";
      if (!pick.value || (rule && pick.value === rule.coach_id)) { toast("Nothing changed"); return; }
      save.disabled = true;
      try { await post("new_coach_save", { coach_id: pick.value }); toast("New athletes go to " + pick.options[pick.selectedIndex].text); router(); } catch (ex) { err.textContent = ex.message; save.disabled = false; }
    } }, "Save");
    return h("div", { class: "cs-card cs-card-pad", style: "margin-bottom:16px" }, h("h3", { class: "cs-section-title", style: "margin-top:0" }, "New athletes"),
      field("New athletes go to", pick), h("p", { class: "cs-sub" }, "Used when someone enrolls for the first time, by card or GCash, for any plan length or a free trial. Athletes already enrolled, renewals and coaches you chose by hand stay as they are." + (rule ? " In force since " + fmtDateTime(rule.since) + "." : "")), err, save);
  }

  async function pageSettings(main) {
    setTitle("Settings");
    clear(main);
    if (state.boot.me.role !== "admin") {
      append(main, h("div", { class: "cs-card cs-card-pad cs-placeholder" }, h("h2", null, "Settings are managed by an administrator"), h("p", { class: "cs-muted" }, "Attention thresholds and check-in cadence apply to every coach. Ask the founder to change them.")));
      return;
    }
    var boot = await api("bootstrap");
    state.boot = boot;
    var defs = boot.setting_defs || {};
    var inputs = {};
    var form = h("form", { class: "cs-form" });
    Object.keys(defs).forEach(function (k) {
      inputs[k] = h("input", { type: "number", min: defs[k].min, max: defs[k].max, step: 1, value: boot.settings[k] });
      form.appendChild(h("div", { class: "cs-row" }, field(defs[k].label + " (default " + defs[k].default + ")", inputs[k])));
    });
    var err = h("p", { class: "cs-error" });
    form.appendChild(err);
    form.appendChild(h("div", null, h("button", { class: "cs-btn cs-btn-primary", type: "submit", disabled: boot.schema_ready ? null : true }, "Save thresholds")));
    form.addEventListener("submit", async function (e) {
      e.preventDefault(); err.textContent = "";
      var changed = {};
      Object.keys(inputs).forEach(function (k) { if (Number(inputs[k].value) !== boot.settings[k]) changed[k] = Number(inputs[k].value); });
      if (!Object.keys(changed).length) { toast("Nothing changed"); return; }
      try { await post("settings_save", { settings: changed }); toast("Settings saved"); router(); } catch (ex) { err.textContent = ex.message; }
    });
    var auditBox = h("div", { class: "cs-card" }, h("div", { class: "cs-card-head" }, h("h3", null, "Audit trail")), h("div", { class: "cs-empty" }, "Loading…"));
    append(main, newCoachCard(boot));
    append(main, h("div", { class: "cs-grid cs-two" }, h("div", { class: "cs-card cs-card-pad" }, h("h3", { class: "cs-section-title", style: "margin-top:0" }, "Attention thresholds"), form), auditBox));
    try {
      var a = await api("audit");
      clear(auditBox).appendChild(h("div", { class: "cs-card-head" }, h("h3", null, "Audit trail")));
      auditBox.appendChild(a.entries.length ? h("ul", { class: "cs-list" }, a.entries.map(function (x) { return h("li", null, h("div", { class: "cs-sub" }, fmtDateTime(x.created_at) + " · " + x.actor + " (" + (x.actor_role || "") + ")"), h("div", null, x.action.replace(/_/g, " ") + (x.athlete ? " · " + x.athlete : ""))); })) : h("div", { class: "cs-empty" }, "No administrative changes recorded yet."));
    } catch (e) { clear(auditBox).appendChild(h("div", { class: "cs-empty" }, e.message)); }
  }

  /* ─────────────────────────────── messages ─────────────────────────────── */
  /*
   * Conversations live in one store per signed-in coach. It is told about changes by a private live
   * channel that says which conversation changed (never what was written); the store then asks the
   * server. Without the channel, polling does the same job a little later.
   */
  var live = { channel: null, on: false, since: 0 };
  function looking() { return !doc.hidden; }
  function messageStore() {
    if (!state.store && state.boot && global.AthlevoStudioMessageStore) {
      state.store = global.AthlevoStudioMessageStore.create({ api: api, post: post, me: state.boot.me, onUnread: setUnread, lane: background, liveSince: function () { return live.on ? live.since : 0; } });
      goLive(state.store);
    }
    return state.store;
  }
  async function goLive(store) {
    try {
      await client.realtime.setAuth(); // the channel is private: the server checks who is listening
      if (state.store !== store) return;
      live.channel = client.channel("coach-messages:" + store.me, { config: { private: true } })
        .on("broadcast", { event: "changed" }, function (m) { if (state.store === store) store.changed(m.payload, looking); })
        .subscribe(function (status) {
          if (state.store !== store) return;
          var was = live.on;
          live.on = status === "SUBSCRIBED";
          // Anything that happened while the channel was away.
          if (live.on && !was) { live.since = Date.now(); syncMessages(); }
        });
    } catch (e) { live.on = false; }
  }
  function stopMessages() {
    if (live.channel) { try { client.removeChannel(live.channel); } catch (e) {} }
    live.channel = null; live.on = false; clearTimeout(syncMessages._t);
    if (state.messages) { state.messages.destroy(); state.messages = null; }
    if (state.store) { state.store.destroy(); state.store = null; }
  }
  // The open conversation and the list, now and then again: every 15 seconds without the live channel.
  // With it, every minute the list, and the conversation only if the list knows something newer
  // (and every fifth time anyway, as a safety net).
  function syncMessages(turn) {
    clearTimeout(syncMessages._t);
    var store = state.store;
    if (!store) return;
    if (state.messages && looking()) {
      var c = state.messages.active();
      var whole = !live.on || !turn || turn % 5 === 0;
      if (c && whole) store.refresh(c, { mark: true });
      store.loadInbox().then(function () {
        if (!whole && c && state.messages && state.messages.active() === c && store.behind(c)) store.refresh(c, { mark: looking() });
      }).catch(function () {});
    }
    nextSync((turn || 0) + 1);
  }

  function nextSync(turn) {
    clearTimeout(syncMessages._t);
    syncMessages._t = setTimeout(function () { syncMessages(turn); }, live.on ? 60000 : 15000);
  }

  async function pageMessages(main, route) {
    // Notifications: Web Push when the server has it set up (arrives even with Studio closed),
    // otherwise the browser's own alert while a Studio tab is open. Neither shows message text.
    var alerts = h("button", { class: "cs-btn", type: "button", hidden: true, onclick: async function () {
      alerts.disabled = true;
      var push = global.AthlevoMessagePush;
      var result = push ? await push.enable("studio", token).catch(function () { return "error"; }) : "unsupported";
      if (result === "on") { state.pushOn = true; toast("Notifications are on for this browser"); alerts.hidden = true; return; }
      if (result === "not-configured" || result === "unsupported") {
        try { await global.Notification.requestPermission(); } catch (e) {}
        toast(global.Notification && global.Notification.permission === "granted" ? "Alerts are on while Coach Studio is open" : "Alerts stay off");
        alerts.hidden = true; return;
      }
      toast(result === "denied" ? "Notifications are blocked in this browser's settings" : "Notifications could not be turned on");
      alerts.disabled = false;
    } }, "Turn on notifications");
    setTitle("Messages", onPhone() ? null : [alerts]); // on a phone this lives under More
    if (global.AthlevoMessagePush) {
      global.AthlevoMessagePush.state().then(function (st) {
        state.pushOn = st === "on";
        alerts.hidden = !(st === "off" || ((st === "not-configured" || st === "unsupported") && global.Notification && global.Notification.permission === "default"));
      });
    } else if (global.Notification && global.Notification.permission === "default") alerts.hidden = false;
    banner(null);
    if (state.messages) { state.messages.destroy(); state.messages = null; }
    if (!global.AthlevoStudioMessages || !messageStore()) { failure(main, new Error("The messages module did not load. Refresh the page.")); return; }
    var box = h("div");
    clear(main).appendChild(box);
    state.messages = global.AthlevoStudioMessages.mount(box, {
      store: messageStore(), api: api, post: post, go: go, toast: toast, athleteId: route.id, coachId: route.tab
    });
    nextSync(1);
  }

  // The inbox for the phone's Home page: what is known now, or the first answer.
  function loadInbox() {
    var store = messageStore();
    if (!store) return api("inbox");
    var first = store.loadInbox();
    function now() { return { unread: store.unread(), threads: store.threads() }; }
    return store.isLoaded() ? Promise.resolve(now()) : first.then(now);
  }

  // Unread athlete messages: the nav badge, the tab title and (when allowed) a desktop alert.
  // The alert never shows message text, so nothing private appears on a locked or shared screen.
  // n includes conversations marked as unread by hand; only `arrived` (real messages) raises an alert.
  function setUnread(n, arrived) {
    var prev = counts.messages || 0, before = setUnread.arrived || 0;
    if (arrived == null) arrived = n;
    setUnread.arrived = arrived;
    counts.messages = n;
    if (n !== prev) { renderNav(); appBadge(n); }
    doc.title = doc.title.replace(/^\(\d+\) /, "");
    if (n > 0) doc.title = "(" + n + ") " + doc.title;
    if (arrived > before && doc.hidden && !state.pushOn && global.Notification && global.Notification.permission === "granted") {
      try { new global.Notification("Athlevo Coach Studio", { body: arrived === 1 ? "1 unread athlete message" : arrived + " unread athlete messages", tag: "cs-unread" }); } catch (e) {}
    }
  }
  // The number on the Home Screen icon, once Coach Studio is installed.
  function appBadge(n) {
    var nav = global.navigator;
    try { if (nav && nav.setAppBadge) (n ? nav.setAppBadge(n) : nav.clearAppBadge()).catch(function () {}); } catch (e) {}
  }
  async function pollUnread() {
    // On the messages screen the list itself carries the count, and the live channel reports changes at once.
    // Also while the tab is in the background: the channel keeps working there.
    pollUnread.turn = (pollUnread.turn || 0) + 1;
    var covered = state.store && state.store.isLoaded() && ((looking() && state.messages) || (live.on && pollUnread.turn % 4)); // every fourth turn asks anyway, as a safety net
    try { if (state.boot && !covered) { var u = await api("unread"); setUnread(u.unread || 0, u.messages); } } catch (e) {}
    clearTimeout(pollUnread._t);
    pollUnread._t = setTimeout(pollUnread, 30000);
  }

  /* ─────────────────────────────── phone ─────────────────────────────── */
  function resetForSignOut() {
    clearTimeout(rewarm._t); stopMessages(); clearPageCache(); appBadge(0); setUnread.arrived = 0;
    $("cs-password").value = "";
    state.boot = null; state.route = null; state.trainingView = null; scrollMemory = {}; hops = 0;
    Object.keys(counts).forEach(function (k) { delete counts[k]; });
    clear($("cs-main"));
    doc.querySelectorAll(".csp-sheet, .cst-overlay, .cm-workout-overlay").forEach(function (el) { el.remove(); });
  }
  function mobileContext() {
    return {
      h: h, append: append, clear: clear, svgIcon: svgIcon, state: state, counts: counts, opts: opts,
      api: api, post: post, gateway: gateway, token: token, peek: peek, go: go, replace: replaceRoute, router: function (opts) { router(opts); },
      hardRefresh: hardRefresh, setTitle: setTitle, banner: banner, schemaNote: schemaNote, renderNav: renderNav, inbox: loadInbox,
      toast: toast, replyToReport: replyToReport, retention: retentionUi, queue: queueUi, dirFilters: dirFilters, memberOptions: memberOptions, athleteMatches: athleteMatches, planNote: planNote, own: own, ownSwitch: ownSwitch,
      signOut: function () { $("cs-signout").click(); },
      // Training weeks already opened. Lives inside the page cache: same user, same privacy, emptied by every write.
      weekCache: function () { return pageCache.map; },
      reportFilter: function (v) { if (v) reportFilter = v; return reportFilter; },
      actionFilter: function (v) { if (v) actionFilter = v; return actionFilter; },
      fmt: { fmtDate: fmtDate, fmtDateTime: fmtDateTime, ago: ago, initials: initials, todayKey: todayKey, levelPill: levelPill, priPill: priPill, TIER_LABEL: TIER_LABEL, RULE_LABEL: RULE_LABEL },
      modals: { show: openModal, form: formModal, checkin: checkinModal, resolve: resolveModal, followUp: followUpModal, actionNote: actionNoteModal, assign: assignModal, invite: inviteModal, findAthlete: findAthleteModal,
        note: noteModal, commitment: commitmentModal, profile: profileModal, coachAssign: coachAssignModal, completeScheduled: completeScheduled },
      parts: { select: select, field: field, dl: dl, updateAction: updateAction, suggestFromRule: suggestFromRule, relationship: profileRelationship, assessment: profileAssessment, progress: profileProgress, subscription: profileSubscription }
    };
  }
  function startPhone() {
    if (phoneQuery && phoneQuery.addEventListener) phoneQuery.addEventListener("change", function () { if (state.boot) router(); });
    $("cs-back").addEventListener("click", goBack);
    var leftAt = 0;
    doc.addEventListener("visibilitychange", function () {
      if (doc.hidden) { leftAt = Date.now(); return; }
      if (!state.store) return;
      // A phone may have paused the channel meanwhile: ask again when a conversation is opened.
      if (!live.on || Date.now() - leftAt > 10000) state.store.stale();
      if (state.messages) syncMessages();
    });
    // Coming back to the app: refresh what is on screen, quietly.
    var hiddenAt = 0;
    doc.addEventListener("visibilitychange", function () {
      if (doc.hidden) { hiddenAt = Date.now(); return; }
      if (onPhone() && state.boot && hiddenAt && Date.now() - hiddenAt > 30000 && !coachIsBusy()) { router({ silent: true }); pollUnread(); }
    });
    if (!onPhone()) return;
    try { global.history.scrollRestoration = "manual"; } catch (e) {}
    // Needed to install on a Home Screen and to receive notifications there.
    var nav = global.navigator;
    if (nav && nav.serviceWorker) nav.serviceWorker.register("/service-worker.js", { updateViaCache: "none" }).catch(function () {});
  }

  /* ─────────────────────────────── boot ─────────────────────────────── */
  async function start() {
    if (!DEPLOY || !DEPLOY.ok || !global.supabase) { showGate("error"); return; }
        client = global.supabase.createClient(DEPLOY.supabaseUrl, DEPLOY.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } });
    $("cs-signin").addEventListener("submit", async function (e) {
      e.preventDefault();
      var btn = $("cs-signin-button"), errNode = $("cs-signin-error");
      errNode.textContent = ""; btn.disabled = true;
      var res = await client.auth.signInWithPassword({ email: $("cs-email").value.trim(), password: $("cs-password").value });
      btn.disabled = false;
      if (res.error) { errNode.textContent = "Those details did not work."; return; }
      boot();
    });
    var signOut = async function () { if (business) business.reset(); if (global.AthlevoMessagePush) await global.AthlevoMessagePush.disable(token); clearPageCache(); state.prefetched = false; await client.auth.signOut(); resetForSignOut(); global.location.hash = ""; showGate("signin"); };
    client.auth.onAuthStateChange(function (event) { if (event === "SIGNED_OUT" || event === "USER_UPDATED") clearPageCache(); if (event === "SIGNED_OUT") stopMessages(); });
    $("cs-signout").addEventListener("click", signOut);
    $("cs-denied-signout").addEventListener("click", signOut);
    $("cs-modal-close").addEventListener("click", closeModal);
    $("cs-modal").addEventListener("click", function (e) { if (e.target === $("cs-modal")) closeModal(); });
    doc.addEventListener("keydown", function (e) { if (e.key === "Escape" && !$("cs-modal").hidden) closeModal(); });
    $("cs-menu").addEventListener("click", function () { var open = $("cs-shell").classList.toggle("nav-open"); $("cs-scrim").hidden = !open; $("cs-menu").setAttribute("aria-expanded", open ? "true" : "false"); });
    $("cs-scrim").addEventListener("click", function () { $("cs-shell").classList.remove("nav-open"); $("cs-scrim").hidden = true; });
    watchKeyboard();
    startPhone();
    watchIntent();
    global.addEventListener("hashchange", function () { hops += 1; if (state.boot) router(); });
    boot();
  }
  async function boot() {
    showGate("checking");
    var tok = await token();
    if (!tok) { showGate("signin"); return; }
    try {
      state.boot = await api("bootstrap");
    } catch (err) {
      if (err.status === 403) { showGate("denied"); return; }
      if (err.message !== "signed_out") showGate("error");
      return;
    }
    $("cs-gate").hidden = true;
    $("cs-shell").hidden = false;
    var me = clear($("cs-me"));
    append(me, [h("b", null, state.boot.me.name), state.boot.me.role === "admin" ? "Administrator" : "Coach"]);
    router();
    pollUnread();
    if (global.AthlevoMessagePush) {
      global.AthlevoMessagePush.state().then(function (st) {
        state.pushOn = st === "on";
        if (st === "on") global.AthlevoMessagePush.sync("studio", token);
      });
    }
  }

  global.AthlevoCoachStudio = { fmtDate: fmtDate, peso: peso, pct: pct };
  if (doc && doc.getElementById("cs-shell")) start();
})(typeof window !== "undefined" ? window : globalThis);
