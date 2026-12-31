/*
 * ═════════════════════════════════════════════
 *  Athlevo — imported activities + sync status (in the Calendar tab; Home only hears of a problem)
 * ═════════════════════════════════════════════
 *
 *  Answers the athlete's two questions:
 *    "Did my run arrive?"  → the latest imported activities with real metrics,
 *                            planned or not.
 *    "Is sync working?"    → when the last sync really finished, a Refresh
 *                            button, and a clear message when it failed.
 *
 *  Truthfulness rules:
 *    · "Synced" is only ever shown from a server record of a finished sync or
 *      from a sync this screen just watched succeed. Never from a guess.
 *    · An imported activity is labelled as imported. A coach-reviewed report
 *      is labelled differently, so the two are never confused.
 *    · Duplicate rows (marked superseded, or the same session from two
 *      services) are shown once.
 *
 *  Reads through the athlete's own signed-in session (row-level security) and
 *  the athlete's own sync-status endpoint. Exposed as window.AthlevoHomeActivity.
 */
(function (root) {
  "use strict";

  var DAYS = 7;
  var MAX_ROWS = 3;
  var STATUS_TTL_MS = 60000;
  var state = { activities: [], links: {}, sessionsByDay: {}, status: null, statusAt: 0, sync: null, loading: false, loaded: false, uid: null };

  function esc(v) { return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function num(v) { var x = Number(v); return isFinite(x) ? x : null; }
  function pad(n) { return String(n).padStart(2, "0"); }

  /* ── pure helpers (exported for tests) ─────────────────────────────── */

  function sportOf(a) {
    var s = String((a && (a.canonical_sport || a.sport_type || a.activity_type)) || "").toLowerCase();
    if (/ride|bike|cycl/.test(s)) return "ride";
    if (/swim/.test(s)) return "swim";
    if (/weight|gym|strength|crossfit/.test(s)) return "strength";
    if (/hike/.test(s)) return "hike";
    if (/walk/.test(s)) return "walk";
    if (/run|jog|trail/.test(s)) return "run";
    return "other";
  }
  var SPORT_LABEL = { run: "Run", ride: "Ride", swim: "Swim", strength: "Strength", walk: "Walk", hike: "Hike", other: "Activity" };
  var SOURCE_LABEL = { strava: "Strava", intervals: "Intervals.icu", garmin: "Garmin", coros: "COROS", manual: "Manual entry" };

  function fmtDuration(sec) {
    sec = num(sec); if (!sec || sec <= 0) return null;
    var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = Math.round(sec % 60);
    if (s === 60) { m += 1; s = 0; }
    return h ? h + ":" + pad(m) + ":" + pad(s) : m + ":" + pad(s);
  }
  function fmtPace(secPerKm) {
    if (!secPerKm || !isFinite(secPerKm)) return null;
    var m = Math.floor(secPerKm / 60), s = Math.round(secPerKm % 60);
    if (s === 60) { m += 1; s = 0; }
    return m + ":" + pad(s) + " /km";
  }

  /* The metrics a coach and athlete actually read: distance, time, pace (or speed), heart rate. */
  function metricsOf(a) {
    var out = [];
    var meters = num(a && a.distance_meters), sec = num(a && a.moving_time_seconds);
    if (meters && meters > 0) out.push({ k: "Distance", v: (meters / 1000).toFixed(meters >= 10000 ? 1 : 2) + " km" });
    var d = fmtDuration(sec); if (d) out.push({ k: "Time", v: d });
    var sport = sportOf(a);
    if (meters > 0 && sec > 0) {
      if (sport === "run" || sport === "walk" || sport === "hike") { var p = fmtPace(sec / (meters / 1000)); if (p && sport === "run") out.push({ k: "Pace", v: p }); }
      else if (sport === "ride") out.push({ k: "Speed", v: (meters / sec * 3.6).toFixed(1) + " km/h" });
    }
    var hr = num(a && a.average_heartrate); if (hr && hr > 0) out.push({ k: "Avg HR", v: Math.round(hr) + " bpm" });
    return out;
  }

  /*
   * One row per real session. Rows flagged superseded never reach here (the
   * query excludes them); this also collapses the same session arriving from
   * two services: same sport, starts within 2 minutes, distance within 3%.
   */
  function dedupeActivities(rows) {
    var out = [];
    var seen = {};
    (Array.isArray(rows) ? rows : []).forEach(function (a) {
      if (!a || a.superseded === true || a.superseded === "true") return;
      var key = String(a.source || "") + ":" + String(a.external_activity_id || a.id);
      if (seen[key]) return;
      var t = Date.parse(a.start_date || "");
      var dupe = out.some(function (b) {
        var tb = Date.parse(b.start_date || "");
        if (!isFinite(t) || !isFinite(tb) || Math.abs(t - tb) > 120000) return false;
        if (sportOf(a) !== sportOf(b)) return false;
        var da = num(a.distance_meters) || 0, db = num(b.distance_meters) || 0;
        if (!da && !db) return Math.abs((num(a.moving_time_seconds) || 0) - (num(b.moving_time_seconds) || 0)) <= 120;
        return Math.abs(da - db) <= Math.max(da, db) * 0.03;
      });
      seen[key] = true;
      if (!dupe) out.push(a);
    });
    return out.sort(function (x, y) { return Date.parse(y.start_date || 0) - Date.parse(x.start_date || 0); });
  }

  function dayKeyOf(iso) {
    var t = new Date(iso || "");
    if (isNaN(t.getTime())) return null;
    try {
      var cal = root.AthlevoCalendar;
      if (cal && typeof cal.localCivil === "function") {
        var c = cal.localCivil(t, cal.resolveTimezone(null));
        if (c && isFinite(c.y)) return c.y + "-" + pad(c.m) + "-" + pad(c.d);
      }
    } catch (e) {}
    return t.getFullYear() + "-" + pad(t.getMonth() + 1) + "-" + pad(t.getDate());
  }

  // A workout the athlete typed in has a day but no known time.
  function isTyped(a) { return String((a && a.source) || "").toLowerCase() === "manual"; }
  function whenLabel(iso, now, dayOnly) {
    var t = new Date(iso || ""); if (isNaN(t.getTime())) return "";
    var n = new Date(now || Date.now());
    var day0 = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
    var time = t.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    if (dayOnly) time = "";
    if (t.getTime() >= day0) return "Today" + (time && ", " + time);
    if (t.getTime() >= day0 - 86400000) return "Yesterday" + (time && ", " + time);
    return t.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }) + (time && ", " + time);
  }

  function relative(ts, now) {
    var t = num(ts); if (t == null) return null;
    var s = Math.max(0, Math.round(((num(now) || Date.now()) - t) / 1000));
    if (s < 60) return "just now";
    var m = Math.round(s / 60); if (m < 60) return m + " min ago";
    var h = Math.round(m / 60); if (h < 24) return h + (h === 1 ? " hour ago" : " hours ago");
    var d = Math.round(h / 24); return d + (d === 1 ? " day ago" : " days ago");
  }

  /*
   * The single sync line. Inputs: the server status (finished syncs only) and
   * the outcome of a sync this app just ran (event). Output: { tone, text, action }.
   */
  function syncLine(status, ev, now) {
    now = num(now) || Date.now();
    var label = (status && status.providerLabel) || (ev && ev.provider === "strava" ? "Strava" : ev && ev.provider === "intervals" ? "Intervals.icu" : "your watch");
    if (ev && ev.state === "syncing" && now - (ev.at || 0) < 90000) return { tone: "busy", text: "Checking " + label + " for new activities…" };
    if (status && status.needsReconnect) return { tone: "bad", text: label + " needs to be reconnected before new activities can import.", action: "reconnect" };
    if (ev && ev.state === "failed" && ev.code === "RECONNECT_REQUIRED") return { tone: "bad", text: label + " needs to be reconnected before new activities can import.", action: "reconnect" };
    var successAt = status && status.lastSuccessAt ? Date.parse(status.lastSuccessAt) : null;
    if (ev && ev.state === "success") {
      var evAt = Date.parse(ev.syncedAt || "") || ev.at;
      if (!successAt || evAt > successAt) successAt = evAt;
      var n = num(ev.newActivities);
      var extra = n == null ? "" : n === 0 ? " · no new activities" : " · " + n + " new activit" + (n === 1 ? "y" : "ies");
      return { tone: "ok", text: "Synced with " + label + " " + relative(successAt, now) + extra };
    }
    var failedAt = null;
    if (ev && ev.state === "failed") failedAt = ev.at;
    else if (status && status.lastStatus === "failed" && status.lastAttemptAt) failedAt = Date.parse(status.lastAttemptAt);
    if (failedAt && (!successAt || failedAt > successAt)) {
      return { tone: "bad", text: "Last sync didn't finish." + (successAt ? " Showing activities imported up to " + relative(successAt, now) + "." : "") };
    }
    if (!status || !status.connected) return { tone: "idle", text: "No watch or training app connected", action: "connect" };
    if (successAt) return { tone: "ok", text: "Last synced with " + label + " " + relative(successAt, now) };
    return { tone: "idle", text: "Connected to " + label + ". Not synced yet." };
  }

  /* Report state for one activity: linked report first, then a same-day, same-kind report. */
  function reportStateFor(a, links, sessionsByDay, reviewedAt) {
    var link = links[String(a.id)];
    var day = dayKeyOf(a.start_date);
    var daySessions = (day && sessionsByDay[day]) || [];
    if (!link) {
      var strength = sportOf(a) === "strength";
      link = daySessions.filter(function (s) { return s.execution && s.execution.imported_activity_id == null && (s.execution.status === "completed" || s.execution.status === "modified") && s.strength === strength; })[0] || null;
      link = link ? { session_id: link.id, status: link.execution.status } : null;
    }
    if (link) {
      var reviewed = reviewedAt ? reviewedAt(link.session_id) : null;
      return reviewed ? { key: "reviewed", text: "Coach reviewed" } : { key: "reported", text: "Report sent" };
    }
    if (!daySessions.length) return { key: "unplanned", text: "Unplanned" };
    return { key: "open", text: "Not reported yet" };
  }

  function rowHtml(a, report, now) {
    var sport = sportOf(a);
    var title = a.name || SPORT_LABEL[sport];
    var metrics = metricsOf(a);
    var src = SOURCE_LABEL[String(a.source || "").toLowerCase()] || "your watch";
    var day = dayKeyOf(a.start_date) || "";
    return '<button type="button" class="ha-row" onclick="AthlevoHomeActivity.open(\'' + esc(day) + '\',\'' + esc(String(a.id).replace(/[^A-Za-z0-9_-]/g, "")) + '\')">' +
      '<span class="ha-row-top"><span class="ha-name">' + esc(title) + '</span><span class="ha-when">' + esc(whenLabel(a.start_date, now, isTyped(a))) + '</span></span>' +
      (metrics.length ? '<span class="ha-metrics">' + metrics.map(function (m) { return '<span><b>' + esc(m.v) + '</b><small>' + esc(m.k) + '</small></span>'; }).join("") + '</span>' : '<span class="ha-metrics ha-metrics-empty">No distance or time was recorded</span>') +
      '<span class="ha-tags"><span class="ha-tag ha-tag-import">' + (isTyped(a) ? "Added by you" : "Imported from " + esc(src)) + '</span>' +
      '<span class="ha-tag ha-tag-' + esc(report.key) + '">' + esc(report.text) + '</span></span>' +
      '</button>';
  }

  function renderHTML(model, now) {
    var line = syncLine(model.status, model.sync, now);
    var busy = line.tone === "busy";
    var html = '<div class="ha-head"><span class="today-section-eyebrow">Recent activity</span>' +
      '<button type="button" class="ha-refresh" onclick="AthlevoHomeActivity.refresh()"' + (busy ? " disabled" : "") + ' aria-label="Check for new activities">' + (busy ? "Syncing…" : "Refresh") + '</button></div>';
    html += '<p class="ha-sync ha-sync-' + line.tone + '" role="status">' + esc(line.text);
    if (line.action === "reconnect") html += ' <button type="button" class="ha-link" onclick="AthlevoHomeActivity.reconnect()">Reconnect</button>';
    if (line.action === "connect") html += ' <button type="button" class="ha-link" onclick="AthlevoHomeActivity.connect()">Connect</button>';
    html += '</p>';
    if (!model.activities.length) {
      html += '<p class="ha-empty">' + (model.loaded ? "No activities imported in the last " + DAYS + " days." : "Loading activities…") + '</p>';
      return html;
    }
    var rows = model.activities.slice(0, MAX_ROWS).map(function (a) {
      return rowHtml(a, reportStateFor(a, model.links, model.sessionsByDay, model.reviewedAt), now);
    });
    // The newest answers "did my run arrive?"; the others are one tap away.
    html += rows[0];
    if (rows.length > 1) html += '<details class="ha-more"' + (model.open ? " open" : "") + '><summary>' + (rows.length - 1) + ' more<i aria-hidden="true"></i></summary>' + rows.slice(1).join("") + '</details>';
    return html;
  }

  /* ── data (signed-in session, row-level security) ──────────────────── */

  async function authHeader() {
    var client = typeof supabaseClient !== "undefined" ? supabaseClient : null;
    if (!client) return null;
    var res = await client.auth.getSession();
    var token = res && res.data && res.data.session && res.data.session.access_token;
    return token ? "Bearer " + token : null;
  }

  async function loadStatus(force) {
    if (!force && state.status && Date.now() - state.statusAt < STATUS_TTL_MS) return state.status;
    try {
      var auth = await authHeader();
      if (!auth) return state.status;
      var r = await fetch("/api/providers?action=activity_sync_status", { headers: { Authorization: auth } });
      if (r.ok) { state.status = await r.json(); state.statusAt = Date.now(); }
    } catch (e) { /* keep the last known status; never invent one */ }
    return state.status;
  }

  async function loadActivities() {
    var client = typeof supabaseClient !== "undefined" ? supabaseClient : null;
    if (!client) return;
    var u = await client.auth.getUser();
    var uid = u && u.data && u.data.user && u.data.user.id;
    if (!uid) return;
    if (state.uid && state.uid !== uid) { state.activities = []; state.links = {}; state.sessionsByDay = {}; state.status = null; }
    state.uid = uid;
    var since = new Date(Date.now() - DAYS * 86400000).toISOString();
    var acts = await client.from("activities")
      .select("id,source,external_activity_id,name,sport_type,activity_type,distance_meters,moving_time_seconds,average_heartrate,start_date,canonical_sport:raw_data->classification->>canonical_sport")
      .eq("user_id", uid).is("raw_data->superseded", null).gte("start_date", since)
      .order("start_date", { ascending: false }).limit(20);
    var rows = dedupeActivities((acts && acts.data) || []);
    var sinceDay = since.slice(0, 10);
    var sess = await client.from("training_sessions").select("id,session_date,session_type,sport,coach_draft").eq("user_id", uid).gte("session_date", sinceDay);
    var sessions = ((sess && sess.data) || []).filter(function (s) { return s.coach_draft !== true; });
    var execs = [];
    if (sessions.length) {
      var ex = await client.from("workout_execution_records").select("training_session_id,imported_activity_id,status").eq("user_id", uid).in("training_session_id", sessions.map(function (s) { return s.id; }));
      execs = (ex && ex.data) || [];
    }
    var execBySession = {}, links = {};
    execs.forEach(function (e) {
      execBySession[String(e.training_session_id)] = e;
      if (e.imported_activity_id != null) links[String(e.imported_activity_id)] = { session_id: e.training_session_id, status: e.status };
    });
    var byDay = {};
    sessions.forEach(function (s) {
      var type = String(s.session_type || "").toLowerCase();
      if (/^rest|^off|note/.test(type)) return;
      var d = String(s.session_date).slice(0, 10);
      (byDay[d] = byDay[d] || []).push({ id: s.id, execution: execBySession[String(s.id)] || null, strength: /strength|gym|lift|weight/.test(type + " " + String(s.sport || "").toLowerCase()) });
    });
    if (state.uid !== uid) return;
    state.activities = rows; state.links = links; state.sessionsByDay = byDay;
  }

  function mount() { return root.document ? root.document.getElementById("homeRecentActivity") : null; }

  // Home says nothing while syncing works. A problem is one line, with its fix.
  function paintNotice() {
    var el = root.document && root.document.getElementById("homeSyncNotice"); if (!el) return;
    var line = syncLine(state.status, state.sync, Date.now()), bad = state.loaded && line.tone === "bad";
    el.hidden = !bad;
    el.innerHTML = bad ? '<span role="status">' + esc(line.text.charAt(0).toUpperCase() + line.text.slice(1)) + '</span><button type="button" onclick="AthlevoHomeActivity.' + (line.action === "reconnect" ? 'reconnect()">Reconnect' : 'refresh()">Try again') + "</button>" : "";
  }

  function paint() {
    paintNotice();
    var el = mount(); if (!el) return;
    var connected = state.status ? state.status.connected : null;
    // Nothing to say to an athlete with no watch and no activities: stay out of the way.
    if (state.loaded && !state.activities.length && connected === false) { el.hidden = true; return; }
    var reviewedAt = root.AthlevoAthleteMode && typeof root.AthlevoAthleteMode.reviewedAt === "function"
      ? function (id) { return root.AthlevoAthleteMode.reviewedAt(id); } : null;
    el.innerHTML = renderHTML({ status: state.status, sync: state.sync, activities: state.activities, links: state.links, sessionsByDay: state.sessionsByDay, reviewedAt: reviewedAt, loaded: state.loaded, open: Boolean(el.querySelector && el.querySelector(".ha-more[open]")) }, Date.now());
    el.hidden = false;
  }

  async function load(opts) {
    if (state.loading) return;
    state.loading = true;
    try {
      // Previously loaded activities stay on screen while this refreshes.
      paint();
      await Promise.all([loadActivities().catch(function () {}), loadStatus(opts && opts.forceStatus)]);
      state.loaded = true;
    } finally {
      state.loading = false;
      paint();
    }
  }

  async function refresh() {
    if (typeof root.athlevoSyncActivitiesNow !== "function") return load({ forceStatus: true });
    state.sync = { state: "syncing", at: Date.now() }; paint();
    try { await root.athlevoSyncActivitiesNow(); } catch (e) {}
    // The sync emitted its own outcome event; reload what the database now holds.
    if (state.sync && state.sync.state === "syncing") state.sync = { state: "failed", at: Date.now() };
    await load({ forceStatus: true });
  }

  function open(day, activityId) {
    try {
      var tab = root.document.querySelector('#tabbar .tab[data-screen="screen-train"]');
      var cal = root.AthlevoTrainCalendar;
      var arrived = null;
      if (tab && typeof root.go === "function") arrived = root.go(tab);
      else if (typeof root.showScreen === "function") root.showScreen("screen-train");
      if (!cal || !day || !cal.openActivity) return;
      // The calendar shows that day and opens the details itself, once the activity has loaded.
      Promise.resolve(cal.openActivity(day, activityId, arrived)).catch(function () {});
    } catch (e) {}
  }

  function reconnect() {
    var S = root.AthlevoSyncStatus;
    var provider = state.status && state.status.provider;
    if (S && S.action) S.action(provider === "strava" ? "connectStrava" : "reconnect");
  }
  function connect() { var S = root.AthlevoSyncStatus; if (S && S.action) S.action("connect"); }

  if (root.addEventListener) {
    root.addEventListener("athlevo:activity-sync", function (e) {
      state.sync = e && e.detail ? e.detail : null;
      if (state.sync && state.sync.state === "success") { state.statusAt = 0; load({ forceStatus: true }); }
      else paint();
    });
  }

  /*
   * The imported activity that belongs to a planned workout, so a report sent
   * from Home is linked to it (Home used to send none, the Calendar did).
   */
  function matchForSession(session) {
    if (!session || !session.session_date) return null;
    var day = String(session.session_date).slice(0, 10);
    var strength = /strength|gym|lift|weight/i.test(String(session.session_type || "") + " " + String(session.sport || ""));
    var hit = state.activities.filter(function (a) {
      return dayKeyOf(a.start_date) === day && !state.links[String(a.id)] && (sportOf(a) === "strength") === strength;
    })[0];
    if (!hit) return null;
    var sec = num(hit.moving_time_seconds) || 0, m = num(hit.distance_meters) || 0;
    return {
      id: hit.id, name: hit.name || null,
      actual_duration_minutes: sec ? Math.round(sec / 60) : null,
      actual_distance_km: m ? Math.round(m / 10) / 100 : null,
      average_pace: sec && m ? fmtPace(sec / (m / 1000)) : null,
      average_heartrate: num(hit.average_heartrate)
    };
  }

  function init() {
    if (!root.document || !mount()) return;
    if (root.ATHLEVO_COACH_LED !== true) return;   // coached app only; the legacy app has its own cards
    load();
    root.addEventListener("athlevo:workout-reported", function () { load(); });
    root.document.addEventListener("visibilitychange", function () { if (!root.document.hidden) load(); });
    try {
      if (typeof supabaseClient !== "undefined" && supabaseClient.auth && typeof supabaseClient.auth.onAuthStateChange === "function") {
        supabaseClient.auth.onAuthStateChange(function (event) {
          if (event === "SIGNED_IN") load({ forceStatus: true });
          if (event === "SIGNED_OUT") { state.activities = []; state.links = {}; state.sessionsByDay = {}; state.status = null; state.uid = null; state.loaded = false; paintNotice(); var el = mount(); if (el) { el.hidden = true; el.innerHTML = ""; } }
        });
      }
    } catch (e) {}
  }
  if (root.document) {
    if (root.document.readyState === "loading") root.document.addEventListener("DOMContentLoaded", init); else init();
  }

  root.AthlevoHomeActivity = {
    matchForSession: matchForSession,
    loadSyncStatus: function (force) { return loadStatus(force); },
    load: load, refresh: refresh, open: open, reconnect: reconnect, connect: connect,
    // pure, for tests
    dedupeActivities: dedupeActivities, metricsOf: metricsOf, syncLine: syncLine,
    reportStateFor: reportStateFor, renderHTML: renderHTML, sportOf: sportOf, _state: state
  };
})(typeof window !== "undefined" ? window : globalThis);
