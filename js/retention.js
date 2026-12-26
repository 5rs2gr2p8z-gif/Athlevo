/*
 * ═════════════════════════════════════════════
 *  Athlevo — Home: streak, check-in, training balance, roadmap, week in review
 * ═════════════════════════════════════════════
 *
 *  Everything shown here is computed by the server (lib/server/engagement/). This file draws it.
 *  Until the database update is applied the server answers { available: false } and nothing appears,
 *  so Home stays exactly as it was.
 *
 *  Wording rules: a streak is about opening the app, never about training. A cup is never "missing"
 *  anything. What the plan asked for and what the watch recorded are always shown apart.
 */
(function () {
  "use strict";
  if (window.ATHLEVO_COACH_LED !== true) return;

  var URL_ = "/api/providers?action=engagement";
  var REOPEN_MS = 10 * 60000;
  var KINDS = { weekly: 1, checkin: 1, motivation: 1, review: 1 };
  var LEVEL = { low: "Low aerobic", high: "High aerobic", anaerobic: "Anaerobic" };
  var LEVEL_NOTE = { low: "Easy and recovery running", high: "Marathon pace up to VO2 max", anaerobic: "Short, fast repetitions" };
  var data = null, openedAt = 0, openedFor = null, busy = null, viewed = false, arrived = null;

  // Read before the app's own link handling tidies the address.
  try { var n = new URLSearchParams(location.search).get("note"); if (KINDS[n]) arrived = n; } catch (e) {}

  /* ── small helpers ── */
  function esc(v) { return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function fmt(day, opts) { try { return new Intl.DateTimeFormat("en-US", Object.assign({ timeZone: "UTC", month: "short", day: "numeric" }, opts || {})).format(new Date(day + "T00:00:00Z")); } catch (e) { return day; } }
  function plural(n, one, many) { return n + " " + (n === 1 ? one : many || one + "s"); }
  function mins(n) { n = Math.round(n || 0); if (n < 60) return n + " min"; var h = Math.floor(n / 60), m = n % 60; return h + " h" + (m ? " " + m + " min" : ""); }
  function shift(day, by) { return new Date(Date.parse(day + "T00:00:00Z") + by * 86400000).toISOString().slice(0, 10); }
  function tz() { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Manila"; } catch (e) { return "Asia/Manila"; } }
  function track(name, props) { try { window.AthlevoProductAnalytics.trackAthlevoEvent(name, props || {}); } catch (e) {} }
  function notify(text) { if (typeof window.toast === "function") window.toast(text); }
  async function session() {
    try { return (await supabaseClient.auth.getSession()).data.session || null; } catch (e) { return null; }
  }
  async function token() { var s = await session(); return s ? s.access_token : null; }

  async function call(payload) {
    var t = await token();
    if (!t) throw new Error("Sign in to continue.");
    var r = await fetch(payload ? URL_ : URL_ + "&tz=" + encodeURIComponent(tz()), {
      method: payload ? "POST" : "GET", cache: "no-store",
      headers: Object.assign({ Authorization: "Bearer " + t }, payload ? { "Content-Type": "application/json" } : {}),
      body: payload ? JSON.stringify(Object.assign({ tz: tz() }, payload)) : undefined
    });
    var out = await r.json().catch(function () { return {}; });
    if (!r.ok) throw new Error(out.error || "Something went wrong. Please try again.");
    return out;
  }

  /* ── cards ── */
  function streakCard(d) {
    var s = d.streak, dots = s.week.map(function (x) {
      var label = { opened: "opened", protected: "on a break, streak protected", missed: "not opened", today: "today", before: "before you started" }[x.state];
      return '<li class="eg-day is-' + x.state + '" aria-label="' + esc(fmt(x.day, { weekday: "long" }) + ": " + label) + '"><i aria-hidden="true"></i><span aria-hidden="true">' + esc(fmt(x.day, { weekday: "narrow", month: undefined, day: undefined })) + "</span></li>";
    }).join("");
    var sub = d.break ? "On a break until " + fmt(d.break.ends_on) + ". Your streak is protected."
      : s.current > 1 && s.current === s.best ? "Your longest yet. Rest days count too." : s.best > s.current ? "Longest: " + plural(s.best, "day") + ". Rest days count too." : "Rest days count too.";
    var check = d.checkin.done_today
      ? '<span class="eg-done"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>Checked in today</span>'
      : '<button type="button" class="eg-btn" data-eg="checkin">Check in</button>';
    return '<section class="eg-card" aria-label="Daily streak">' +
      '<div class="eg-streak"><div><p class="eg-num">' + s.current + "</p><p class=\"eg-unit\">day streak</p></div><ol class=\"eg-week\">" + dots + "</ol></div>" +
      '<p class="eg-sub">' + esc(sub) + "</p>" +
      '<div class="eg-line"><div><b>How do you feel today?</b><small>Sleep, energy, soreness. About 20 seconds.</small></div>' + check + "</div>" +
      '<div class="eg-links">' + (d.break ? (d.break.source === "athlete" ? '<button type="button" data-eg="break-end">End break</button>' : "<span>Set by your coach</span>")
        : d.next_break ? "<span>Break from " + esc(fmt(d.next_break.starts_on)) + "</span>" + (d.next_break.source === "athlete" ? '<button type="button" data-eg="break-cancel">Cancel it</button>' : "")
        : '<button type="button" data-eg="break">Sick, hurt or away?</button>') +
      '<button type="button" data-eg="settings">Reminders</button></div></section>';
  }

  function reviewCard(d) {
    var fresh = d.reviews.filter(function (r) { return r.new; }), list = (fresh.length ? fresh : d.reviews.slice(0, 1)).slice(0, 3);
    if (!list.length) return "";
    return '<section class="eg-card eg-review" aria-label="From your coach">' + list.map(function (r) {
      return '<div class="eg-ack"><i class="' + (r.new ? "is-new" : "") + '" aria-hidden="true"></i><div><small>' + esc(r.coach_name) + " reviewed " + esc(r.title) + (r.date ? ", " + esc(fmt(r.date)) : "") + "</small>" + (r.text ? "<p>" + esc(r.text) + "</p>" : "") + "</div></div>";
    }).join("") + "</section>";
  }

  // One vessel. The inside is 72 wide and 84 tall; the dashed line is what this week's plan holds.
  function cup(c) {
    var h = 84, top = 8, fill = Math.round(h * c.share), y = top + h - fill, mark = top + h - Math.round(h * c.planned_share), id = "egc-" + c.key + "-" + Math.random().toString(36).slice(2, 7);
    var shape = "M8 8 L14 82 Q15 92 25 92 H63 Q73 92 74 82 L80 8";
    var text = c.in_plan ? LEVEL[c.key] + ": " + c.filled + " of " + c.capacity + " prescribed minutes done" : LEVEL[c.key] + ": not part of this week's plan";
    return '<div class="eg-cup is-' + c.key + (c.in_plan ? "" : " is-off") + '"><svg viewBox="0 0 88 100" role="img" aria-label="' + esc(text) + '"><defs><clipPath id="' + id + '"><path d="' + shape + ' Z"/></clipPath></defs>' +
      '<g clip-path="url(#' + id + ')"><rect class="eg-fill" x="0" y="' + y + '" width="88" height="' + (fill + 2) + '"/></g><path class="eg-glass" d="' + shape + '"/>' +
      (c.in_plan && c.planned_share > 0 && c.planned_share < 1 ? '<path class="eg-mark" d="M12 ' + mark + ' H76"/>' : "") + "</svg>" +
      "<b>" + LEVEL[c.key] + "</b><span>" + (c.in_plan ? c.filled + " / " + c.capacity + " min" : "Not this week") + "</span></div>";
  }
  function measuredText(m) {
    if (!m.activities) return "Nothing recorded yet";
    return [plural(m.activities, "activity", "activities"), mins(m.minutes), m.training_load != null ? "load " + m.training_load : null].filter(Boolean).join(" · ");
  }
  function balanceCard(d) {
    var b = d.balance, a = d.adherence;
    if (!b.has_plan && !b.cups.some(function (c) { return c.in_plan; })) return "";
    var phase = d.roadmap.current;
    var done = a.completed + a.modified;
    return '<section class="eg-card" aria-label="Training balance"><header class="eg-head"><div><h2>Training balance</h2><small>' + (phase ? esc(phase.name) + ", week " + phase.week + " of " + phase.weeks : "This week’s plan") + '</small></div><button type="button" data-eg="balance">Details</button></header>' +
      '<div class="eg-cups">' + b.cups.map(cup).join("") + "</div>" +
      '<dl class="eg-two"><div><dt>Plan completed</dt><dd>' + (a.planned ? done + " of " + plural(a.planned, "session") : "No sessions this week") + "</dd></div><div><dt>Recorded by your devices</dt><dd>" + esc(measuredText(d.measured)) + "</dd></div></dl></section>";
  }

  function segments(r) {
    return '<div class="eg-road" aria-hidden="true">' + r.phases.map(function (p) {
      return '<i class="is-' + p.state + '" style="flex-grow:' + p.weeks + '"><u style="width:' + Math.round(p.progress * 100) + '%"></u></i>';
    }).join("") + "</div>";
  }
  function roadCard(d) {
    var r = d.roadmap;
    if (!r.phases.length) return "";
    var c = r.current;
    return '<section class="eg-card" aria-label="Season roadmap"><header class="eg-head"><div><h2>' + (c ? esc(c.name) : "Season roadmap") + "</h2><small>" +
      (c ? "Week " + c.week + " of " + c.weeks + (c.focus ? " · " + esc(c.focus) : "") : r.next ? "Starts " + esc(fmt(r.next.starts_on)) : "All phases completed") + '</small></div><button type="button" data-eg="road">Roadmap</button></header>' + segments(r) +
      '<p class="eg-sub eg-ends"><span>' + (r.next ? "Next: " + esc(r.next.name) + ", " + esc(fmt(r.next.starts_on)) : "") + "</span><span>" + (r.race ? (r.race.days ? "Race in " + plural(r.race.days, "day") : "Race day") : "") + "</span></p></section>";
  }
  function weekRow(d) {
    if (!d.weekly.has_data) return "";
    return '<button type="button" class="eg-card eg-row" data-eg="weekly"><span><b>Week in review</b><small>' + esc(d.weekly.headline) + '</small></span><i aria-hidden="true">›</i></button>';
  }

  function render() {
    var host = document.getElementById("homeRetention"), row = document.getElementById("egSettingsRow");
    if (!host) return;
    if (row) row.hidden = !(data && data.available);
    if (!data || !data.available) { host.hidden = true; host.innerHTML = ""; return; }
    host.innerHTML = reviewCard(data) + streakCard(data) + balanceCard(data) + roadCard(data) + weekRow(data);
    host.hidden = false;
  }

  /* ── sheets ── */
  function sheet(title, html) {
    var root = document.getElementById("egSheet");
    if (!root) {
      root = document.createElement("div");
      root.id = "egSheet"; root.className = "eg-overlay"; root.setAttribute("aria-hidden", "true");
      root.innerHTML = '<div class="eg-sheet" role="dialog" aria-modal="true" aria-labelledby="egSheetTitle"><header><h2 id="egSheetTitle"></h2><button type="button" data-eg="close" aria-label="Close">×</button></header><div class="eg-body"></div></div>';
      document.body.appendChild(root);
      root.addEventListener("click", onClick);
      root.addEventListener("submit", onSubmit);
      root.addEventListener("change", onChange);
    }
    root.querySelector("#egSheetTitle").textContent = title;
    root.querySelector(".eg-body").innerHTML = html;
    root.querySelector(".eg-body").scrollTop = 0;
    root.classList.add("is-open");
    if (window.AthlevoSheet) window.AthlevoSheet.open({ root: root, sheet: ".eg-sheet", draggable: true, initialFocus: '[data-eg="close"]', onRequestClose: function () { closeSheet(); return false; } });
    return root;
  }
  function closeSheet() {
    var root = document.getElementById("egSheet");
    if (!root) return;
    if (window.AthlevoSheet && window.AthlevoSheet.isOpen(root)) window.AthlevoSheet.close(root, { onAfterClose: function () { root.classList.remove("is-open"); } });
    else root.classList.remove("is-open");
  }

  function balanceSheet() {
    var b = data.balance, m = data.measured, coach = b.cups.some(function (c) { return c.source === "coach"; });
    track("training_balance_opened", { has_phase: Boolean(data.roadmap.current) });
    var rows = b.cups.map(function (c) {
      return '<li><i class="is-' + c.key + '" aria-hidden="true"></i><div><b>' + LEVEL[c.key] + "</b><small>" + LEVEL_NOTE[c.key] + "</small></div><span>" + (c.in_plan ? c.filled + " of " + c.capacity + " min" : "Not this week") + "</span></li>";
    }).join("");
    var hr = m.heart_rate ? '<li><div><b>Lower heart rate</b><small>Zones 1 and 2</small></div><span>' + mins(m.heart_rate.low_minutes) + '</span></li><li><div><b>Higher heart rate</b><small>Zone 3 and above</small></div><span>' + mins(m.heart_rate.high_minutes) + "</span></li>" : "";
    sheet("Training balance",
      '<h3>What your plan asks for</h3><ul class="eg-list">' + rows + (b.strength.planned ? '<li><div><b>Strength</b><small>Counted on its own</small></div><span>' + b.strength.done + " of " + b.strength.planned + "</span></li>" : "") + "</ul>" +
      "<p>" + (coach ? "Your coach set the size of these cups for your current phase." : "The size of each cup comes from the sessions your coach planned this week.") + " They fill when you complete those sessions. Training more than planned does not fill them, and a rest day never empties them.</p>" +
      (b.estimated ? "<p>Some sessions do not list every step, so their split is an estimate.</p>" : "") +
      '<h3>What your devices recorded</h3><ul class="eg-list"><li><div><b>Time</b></div><span>' + (m.activities ? mins(m.minutes) : "None yet") + "</span></li>" +
      (m.km ? "<li><div><b>Distance</b></div><span>" + m.km + " km</span></li>" : "") + (m.training_load != null ? "<li><div><b>Training load</b><small>From " + plural(m.load_activities, "activity", "activities") + "</small></div><span>" + m.training_load + "</span></li>" : "") + hr + "</ul>" +
      "<p>This is everything recorded this week, planned or not. It describes how hard the training was, and is not a score for following your plan." + (m.heart_rate ? " Heart rate reacts too slowly to measure short, fast repetitions." : "") + "</p>");
  }

  function roadSheet() {
    var r = data.roadmap;
    track("roadmap_opened", { phases: r.phases.length });
    sheet("Season roadmap", '<ol class="eg-time">' + r.phases.map(function (p) {
      return '<li class="is-' + p.state + '"' + (p.state === "current" ? ' aria-current="step"' : "") + "><i aria-hidden=\"true\"></i><div><small>" + ({ completed: "Completed", current: "Now, week " + p.week + " of " + p.weeks, upcoming: "Upcoming" })[p.state] + "</small><b>" + esc(p.name) + "</b><span>" + esc(fmt(p.starts_on)) + " to " + esc(fmt(p.ends_on)) + " · " + plural(p.weeks, "week") + "</span>" + (p.focus ? "<p>" + esc(p.focus) + "</p>" : "") + "</div></li>";
    }).join("") + (r.race ? '<li class="is-race"><i aria-hidden="true"></i><div><small>' + (r.race.days ? "In " + plural(r.race.days, "day") : "Today") + "</small><b>" + esc(r.race.name || "Race day") + "</b><span>" + esc(fmt(r.race.date, { year: "numeric" })) + "</span></div></li>" : "") + "</ol><p>Your coach sets these phases and may move them as your training goes.</p>");
  }

  function weeklySheet() {
    var w = data.weekly, s = w.sessions;
    track("weekly_summary_opened", { planned: s.planned, completed: s.completed + s.modified });
    function row(label, value, note) { return "<li><div><b>" + label + "</b>" + (note ? "<small>" + note + "</small>" : "") + "</div><span>" + value + "</span></li>"; }
    var plan = s.planned ? row("Planned sessions done", (s.completed + s.modified) + " of " + s.planned, s.modified ? plural(s.modified, "session") + " adjusted" : "") + (s.skipped ? row("Skipped", s.skipped) : "") + (s.unreported ? row("Not reported", s.unreported) : "") + (w.rest_days.planned ? row("Rest days kept", w.rest_days.kept + " of " + w.rest_days.planned) : "") : row("Planned sessions", "None");
    var rec = w.recorded.activities ? row("Activities", w.recorded.activities) + row("Time", mins(w.recorded.minutes)) + (w.recorded.km ? row("Distance", w.recorded.km + " km") : "") : row("Activities", "None");
    sheet("Week in review", '<p class="eg-lead">' + esc(w.headline) + '</p><p class="eg-dates">' + esc(fmt(w.start)) + " to " + esc(fmt(w.end)) + '</p><h3>Your plan</h3><ul class="eg-list">' + plan + '</ul><h3>Recorded by your devices</h3><ul class="eg-list">' + rec + '</ul><h3>Staying in touch</h3><ul class="eg-list">' +
      row("Daily check-ins", w.checkins + " of 7") + (w.coach_reviews ? row("Workouts reviewed by your coach", w.coach_reviews) : "") + "</ul>");
  }

  function breakSheet() {
    var t = data.today;
    sheet("Take a break", '<form class="eg-form" data-eg-form="break"><p>Rest when you need to. Your streak stays as it is, and reminders stop until you are back.</p><fieldset><legend>Reason</legend><div class="eg-chips">' +
      data.break_kinds.map(function (k, i) { return '<label><input type="radio" name="kind" value="' + esc(k.key) + '"' + (i ? "" : " checked") + "><span>" + esc(k.label) + "</span></label>"; }).join("") + "</div></fieldset>" +
      '<div class="eg-pair"><label>From<input type="date" name="starts_on" required value="' + t + '" min="' + shift(t, -3) + '" max="' + shift(t, 60) + '"></label><label>Until<input type="date" name="ends_on" required value="' + shift(t, 2) + '" min="' + t + '" max="' + shift(t, 74) + '"></label></div>' +
      '<p>Up to ' + data.break_max_days + " days. For anything longer, or if you are hurt or unwell, message your coach so they can adjust your plan.</p>" +
      '<p class="eg-err" role="alert"></p><button type="submit" class="eg-btn eg-btn--full">Start break</button></form>');
  }

  var PUSH = {
    on: ["On for this device", ""], off: ["Off for this device", "Turn on"], denied: ["Blocked for this device. Allow notifications for Athlevo in your phone or browser settings.", ""],
    "needs-install": ["On iPhone, add Athlevo to your Home Screen first, then turn these on from there.", ""], "not-configured": ["Notifications are not available yet.", ""], unsupported: ["This device or app cannot receive these notifications yet.", ""]
  };
  async function settingsSheet() {
    var p = data.preferences;
    function toggle(key, title, note) { return '<label class="eg-toggle"><span><b>' + title + "</b><small>" + note + '</small></span><input type="checkbox" role="switch" name="' + key + '"' + (p[key] ? " checked" : "") + "></label>"; }
    var root = sheet("Reminders", '<div class="eg-push" hidden><span></span><button type="button" class="eg-btn" data-eg="push" hidden></button></div><form class="eg-form" data-eg-form="prefs">' +
      toggle("reviews_on", "Coach reviews", "When your coach reviews a workout") + toggle("checkin_on", "Daily check-in", "Only on days you have not checked in") + toggle("motivation_on", "Daily encouragement", "One short line, rest days included") + toggle("weekly_on", "Week in review", "Monday, when your summary is ready") +
      '<label class="eg-time-in">Reminder time<input type="time" name="remind_at" required value="' + p.remind_at + '"></label><fieldset><legend>Quiet hours</legend><div class="eg-pair"><label>From<input type="time" name="quiet_from" required value="' + p.quiet_from + '"></label><label>Until<input type="time" name="quiet_to" required value="' + p.quiet_to + '"></label></div></fieldset>' +
      "<p>At most one reminder a day. None during quiet hours or while you are on a break.</p><p class=\"eg-err\" role=\"alert\"></p><button type=\"submit\" class=\"eg-btn eg-btn--full\">Save</button></form>");
    paintPush(root, window.AthlevoMessagePush ? await window.AthlevoMessagePush.state() : "unsupported");
  }
  function paintPush(root, state) {
    var box = root.querySelector(".eg-push"); if (!box) return;
    var t = PUSH[state] || PUSH.unsupported, btn = box.querySelector("button");
    box.querySelector("span").textContent = t[0]; btn.textContent = t[1]; btn.hidden = !t[1]; box.hidden = false;
  }

  /* ── actions ── */
  async function act(payload, done) { data = await call(payload); render(); if (done) notify(done); }
  async function onClick(event) {
    var b = event.target.closest && event.target.closest("[data-eg]"); if (!b) return;
    var what = b.getAttribute("data-eg");
    if (what === "close") return closeSheet();
    if (!data) return;
    if (what === "checkin") { if (typeof window.openReadinessCheck === "function") window.openReadinessCheck({ source: "home" }); return; }
    if (what === "balance") return balanceSheet();
    if (what === "road") return roadSheet();
    if (what === "weekly") return weeklySheet();
    if (what === "break") return breakSheet();
    if (what === "settings") return settingsSheet();
    if (what === "push") {
      b.disabled = true;
      try { paintPush(document.getElementById("egSheet"), await window.AthlevoMessagePush.enable("athlete", token)); } catch (e) { notify(e.message); }
      b.disabled = false; return;
    }
    if (what === "break-end" || what === "break-cancel") {
      b.disabled = true;
      try { await act({ op: "break_end", id: (what === "break-end" ? data.break : data.next_break).id }, what === "break-end" ? "Welcome back" : "Break cancelled"); track("training_break_ended", {}); }
      catch (e) { notify(e.message); b.disabled = false; }
    }
  }
  async function onSubmit(event) {
    var form = event.target.closest && event.target.closest("[data-eg-form]"); if (!form) return;
    event.preventDefault();
    var err = form.querySelector(".eg-err"), btn = form.querySelector('[type="submit"]'), v = new FormData(form);
    err.textContent = ""; btn.disabled = true;
    try {
      if (form.getAttribute("data-eg-form") === "break") {
        await act({ op: "break_start", kind: v.get("kind"), starts_on: v.get("starts_on"), ends_on: v.get("ends_on") }, "Your streak is protected");
        track("training_break_started", { days: Math.round((Date.parse(v.get("ends_on")) - Date.parse(v.get("starts_on"))) / 86400000) + 1 });
      } else {
        var next = { op: "preferences", remind_at: v.get("remind_at"), quiet_from: v.get("quiet_from"), quiet_to: v.get("quiet_to") };
        ["reviews_on", "checkin_on", "motivation_on", "weekly_on"].forEach(function (k) { next[k] = v.get(k) !== null; });
        await act(next, "Reminders saved");
        track("engagement_setting_changed", { reviews: next.reviews_on, checkin: next.checkin_on, motivation: next.motivation_on, weekly: next.weekly_on });
      }
      closeSheet();
    } catch (e) { err.textContent = e.message; } finally { btn.disabled = false; }
  }
  // The end of a break is never before its start, whichever is changed first.
  function onChange(event) {
    var form = event.target.form;
    if (!form || event.target.name !== "starts_on") return;
    var from = event.target.value, to = form.elements.ends_on;
    if (from) { to.min = from > data.today ? from : data.today; to.max = shift(from, data.break_max_days - 1); if (to.value < to.min) to.value = to.min; if (to.value > to.max) to.value = to.max; }
  }

  /* ── loading ── */
  function refresh(opening) {
    if (busy) return busy;
    busy = (async function () {
      var s = await session();
      if (!s) { data = null; openedFor = null; render(); return; }
      var uid = s.user && s.user.id;
      if (openedFor !== uid) { data = null; viewed = false; }
      var fresh = opening || openedFor !== uid;
      try {
        var next = await call(fresh ? { op: "open" } : null);
        if (fresh) { openedAt = Date.now(); openedFor = uid; }
        data = next; render();
        if (!data.available) return;
        if (!viewed) { viewed = true; track("engagement_home_viewed", { streak: data.streak.current, coached: data.coached, on_break: Boolean(data.break) }); }
        if (data.reviews.some(function (r) { return r.new; })) setTimeout(markSeen, 2500);
        arrive();
      } catch (e) { /* keeps what is on screen; the next visit tries again */ }
    })().finally(function () { busy = null; });
    return busy;
  }
  // "Seen" means Home was really in front of the athlete.
  function markSeen() {
    var screen = document.getElementById("screen-today");
    if (document.hidden || !screen || !screen.classList.contains("active")) return;
    call({ op: "reviews_seen" }).catch(function () {});
  }
  function arrive() {
    if (!arrived) return;
    var kind = arrived; arrived = null;
    try { var p = new URLSearchParams(location.search); p.delete("note"); var q = p.toString(); history.replaceState(null, "", location.pathname + (q ? "?" + q : "") + location.hash); } catch (e) {}
    track("engagement_push_opened", { kind: kind });
    call({ op: "notification_opened", kind: kind }).catch(function () {});
    if (kind === "weekly" && data.weekly.has_data) weeklySheet();
    if (kind === "checkin" && !data.checkin.done_today && typeof window.openReadinessCheck === "function") window.openReadinessCheck({ source: "notification" });
  }

  var CSS = ".eg-home{margin:18px 22px;display:grid;gap:12px}.eg-home[hidden]{display:none}@media(min-width:700px){.eg-home{width:min(100% - 44px,620px);margin-left:auto;margin-right:auto}}" +
    ".eg-card{box-sizing:border-box;width:100%;border:1px solid var(--line);border-radius:18px;background:var(--card);color:var(--ink);padding:18px;box-shadow:0 1px 2px rgba(0,0,0,.04);font-family:inherit}.eg-card p,.eg-card h2,.eg-card dl,.eg-card dd,.eg-card ol{margin:0;padding:0}" +
    ".eg-card small,.eg-sheet small{display:block;font-size:12.5px;line-height:1.45;color:var(--ink3);font-weight:450}.eg-card b{font-weight:650;font-size:14.5px}" +
    ".eg-streak{display:flex;align-items:flex-end;justify-content:space-between;gap:16px}.eg-num{font-family:var(--serif);font-size:46px;line-height:.95;font-weight:500;letter-spacing:-.02em;font-variant-numeric:tabular-nums}.eg-unit{margin-top:6px!important;font-size:12.5px;color:var(--ink2);font-weight:600}" +
    ".eg-week{display:flex;gap:9px;list-style:none}.eg-day{display:grid;justify-items:center;gap:7px;font-size:10.5px;color:var(--ink3);font-weight:600}.eg-day i{box-sizing:border-box;width:16px;height:16px;border-radius:50%;border:1.5px solid var(--line)}.eg-day.is-opened i{background:var(--ink);border-color:var(--ink)}.eg-day.is-protected i{border:1.5px dashed var(--ink3)}.eg-day.is-today i{border-color:var(--red)}.eg-day.is-before i{opacity:.7}.eg-day:last-child span{color:var(--ink)}" +
    ".eg-sub{margin-top:14px!important;font-size:13px;line-height:1.45;color:var(--ink2)}.eg-line{display:flex;align-items:center;justify-content:space-between;gap:14px;margin-top:16px;padding-top:16px;border-top:1px solid var(--line)}" +
    ".eg-btn{flex:none;min-height:44px;padding:0 20px;border:1px solid var(--ink);border-radius:999px;background:var(--ink);color:var(--paper);font:inherit;font-size:14px;font-weight:650;cursor:pointer}.eg-btn:disabled{opacity:.5}.eg-btn--full{width:100%;min-height:50px}.eg-done{display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:600;color:var(--ink2);white-space:nowrap}.eg-done svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}" +
    ".eg-links{display:flex;justify-content:space-between;gap:12px;margin:10px 0 -10px;font-size:13px;color:var(--ink3)}.eg-links>*{min-height:44px;display:inline-flex;align-items:center}.eg-links button,.eg-head button{border:0;background:none;padding:0;color:var(--ink2);font:inherit;font-size:13px;font-weight:600;cursor:pointer;text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:4px}.eg-head button{min-height:44px;margin:-10px 0}" +
    ".eg-ack{display:flex;gap:12px;align-items:flex-start}.eg-ack+.eg-ack{margin-top:14px;padding-top:14px;border-top:1px solid var(--line)}.eg-ack>i{flex:none;width:7px;height:7px;margin-top:6px;border-radius:50%;background:var(--line)}.eg-ack>i.is-new{background:var(--red)}.eg-ack p{margin-top:4px;font-family:var(--serif);font-size:18px;line-height:1.35}" +
    ".eg-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}.eg-head h2{font-size:15.5px;font-weight:650;letter-spacing:-.01em;line-height:1.35}.eg-cups{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:18px}.eg-cup{display:grid;justify-items:center;text-align:center;gap:2px}.eg-cup svg{width:min(100%,92px);overflow:visible;margin-bottom:8px}.eg-cup b{font-size:12.5px}.eg-cup span{font-size:12.5px;color:var(--ink3);font-variant-numeric:tabular-nums}" +
    ".eg-glass{fill:none;stroke:var(--ink);stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}.eg-mark{stroke:var(--ink3);stroke-width:1.2;stroke-dasharray:2 4}.eg-fill{fill:var(--ink);transform-origin:50% 92px;animation:eg-rise .9s cubic-bezier(.2,.7,.2,1) both}.is-low .eg-fill{fill:#b9b9bf}.is-anaerobic .eg-fill{fill:var(--red)}.is-off{opacity:.42}.is-off .eg-glass{stroke-dasharray:3 4}@keyframes eg-rise{from{transform:scaleY(0)}}@media(prefers-reduced-motion:reduce){.eg-fill{animation:none}}" +
    ".eg-two{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-top:18px!important;padding-top:16px!important;border-top:1px solid var(--line)}.eg-two dt{font-size:12.5px;color:var(--ink3)}.eg-two dd{margin-top:3px!important;font-size:14px;font-weight:600;line-height:1.4}.eg-two>div+div{border-left:1px solid var(--line);padding-left:14px}" +
    ".eg-road{display:flex;gap:4px;margin-top:18px}.eg-road i{flex-basis:0;min-width:10px;height:8px;border-radius:4px;background:var(--line);overflow:hidden}.eg-road u{display:block;height:100%;background:var(--ink)}.eg-road .is-current u{background:var(--red)}.eg-ends{display:flex;justify-content:space-between;gap:12px}.eg-ends:empty{display:none}" +
    ".eg-row{display:flex;align-items:center;justify-content:space-between;gap:12px;text-align:left;cursor:pointer}.eg-row i{font-style:normal;color:var(--ink3);font-size:20px}" +
    ".eg-overlay{position:fixed;inset:0;z-index:400;display:none;align-items:flex-end;justify-content:center;background:rgba(20,20,22,.42)}.eg-overlay.is-open{display:flex}.eg-sheet{box-sizing:border-box;width:100%;max-width:560px;max-height:88dvh;display:flex;flex-direction:column;background:var(--paper);color:var(--ink);border-radius:24px 24px 0 0;outline:none}@media(min-width:700px){.eg-overlay{align-items:center}.eg-sheet{border-radius:24px}}" +
    ".eg-sheet>.athlevo-sheet-drag-handle{margin:0}.eg-sheet>header{display:flex;align-items:center;justify-content:space-between;padding:0 14px 6px 22px}.eg-sheet>header h2{margin:0;font-family:var(--serif);font-size:23px;font-weight:500}.eg-sheet>header button{width:44px;height:44px;border:0;background:none;color:var(--ink2);font-size:26px;cursor:pointer}.eg-body{overflow-y:auto;padding:4px 22px calc(26px + env(safe-area-inset-bottom))}.eg-body h3{margin:22px 0 4px;font-size:13px;font-weight:650;color:var(--ink2)}.eg-body h3:first-child{margin-top:6px}.eg-body p{margin:12px 0 0;font-size:13.5px;line-height:1.55;color:var(--ink2)}.eg-body .eg-lead{font-family:var(--serif);font-size:21px;line-height:1.3;color:var(--ink);margin-top:4px}.eg-body .eg-dates{margin-top:6px;color:var(--ink3)}" +
    ".eg-list{list-style:none;margin:0;padding:0}.eg-list li{display:flex;align-items:center;gap:12px;padding:13px 0;border-bottom:1px solid var(--line)}.eg-list li>div{flex:1}.eg-list b{font-size:14.5px;font-weight:600}.eg-list span{font-size:14.5px;font-weight:600;font-variant-numeric:tabular-nums;text-align:right}.eg-list i{width:10px;height:10px;border-radius:3px;background:var(--ink)}.eg-list i.is-low{background:#b9b9bf}.eg-list i.is-anaerobic{background:var(--red)}" +
    ".eg-time{list-style:none;margin:6px 0 0;padding:0}.eg-time li{position:relative;display:flex;gap:16px;padding:0 0 24px}.eg-time li>i{flex:none;box-sizing:border-box;width:13px;height:13px;margin-top:3px;border-radius:50%;border:2px solid var(--line);background:var(--paper);z-index:1}.eg-time li:not(:last-child):before{content:'';position:absolute;left:5.75px;top:14px;bottom:-4px;width:1.5px;background:var(--line)}.eg-time .is-completed>i{background:var(--ink);border-color:var(--ink)}.eg-time .is-completed:not(:last-child):before{background:var(--ink)}.eg-time .is-current>i{border-color:var(--red);background:var(--red);box-shadow:0 0 0 4px rgba(192,39,45,.14)}.eg-time .is-race>i{border-radius:3px;border-color:var(--ink)}.eg-time .is-current small{color:var(--red);font-weight:600}.eg-time b{display:block;font-size:16px;margin:2px 0}.eg-time span{font-size:13px;color:var(--ink3)}.eg-time p{margin-top:6px}" +
    ".eg-form fieldset{border:0;margin:18px 0 0;padding:0}.eg-form legend,.eg-form .eg-pair label,.eg-time-in{font-size:13px;font-weight:600;color:var(--ink2)}.eg-chips{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}.eg-chips input{position:absolute;opacity:0}.eg-chips span{display:inline-flex;align-items:center;min-height:42px;padding:0 16px;border:1px solid var(--line);border-radius:999px;font-size:14px;color:var(--ink);cursor:pointer}.eg-chips input:checked+span{background:var(--ink);border-color:var(--ink);color:var(--paper)}.eg-chips input:focus-visible+span,.eg-toggle input:focus-visible{outline:2px solid var(--red);outline-offset:2px}" +
    ".eg-pair{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:14px}.eg-pair label{min-width:0}.eg-form input[type=date],.eg-form input[type=time]{box-sizing:border-box;width:100%;min-width:0;min-height:48px;margin-top:6px;padding:0 12px;border:1px solid var(--line);border-radius:12px;background:var(--paper);color:var(--ink);font:inherit;font-size:16px;font-weight:500}.eg-time-in{display:block;margin-top:18px}.eg-form .eg-err{color:var(--red);min-height:1.5em;font-weight:600}" +
    ".eg-toggle{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:14px 0;border-bottom:1px solid var(--line);cursor:pointer}.eg-toggle b{font-size:14.5px;font-weight:600}.eg-toggle input{appearance:none;-webkit-appearance:none;flex:none;position:relative;width:46px;height:28px;margin:0;border-radius:14px;background:var(--line);cursor:pointer;transition:background .18s}.eg-toggle input:after{content:'';position:absolute;top:3px;left:3px;width:22px;height:22px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.2);transition:transform .18s}.eg-toggle input:checked{background:var(--ink)}.eg-toggle input:checked:after{transform:translateX(18px)}.eg-push{display:flex;align-items:center;justify-content:space-between;gap:14px;margin:6px 0 8px;padding:14px 16px;border-radius:14px;background:var(--red-soft);font-size:13.5px;line-height:1.45}.eg-push[hidden]{display:none}.eg-home :focus-visible,.eg-sheet button:focus-visible{outline:2px solid var(--red);outline-offset:2px}";

  function init() {
    var host = document.getElementById("homeRetention");
    if (!host || host._egBound) return;
    host._egBound = true;
    var style = document.createElement("style"); style.textContent = CSS; document.head.appendChild(style);
    host.addEventListener("click", onClick);
    refresh(true);
    window.addEventListener("athlevo:workout-reported", function () { refresh(); });
    window.addEventListener("athlevo:readiness-completed", function () { refresh(); });
    document.addEventListener("visibilitychange", function () { if (!document.hidden) refresh(Date.now() - openedAt > REOPEN_MS); });
    if (typeof supabaseClient !== "undefined" && supabaseClient.auth && supabaseClient.auth.onAuthStateChange) {
      // Outside the callback: the sign-in library must finish before it is asked for the session.
      supabaseClient.auth.onAuthStateChange(function (event, s) { if (event === "SIGNED_OUT" || (event === "SIGNED_IN" && s && s.user && s.user.id !== openedFor)) setTimeout(function () { refresh(event === "SIGNED_IN"); }, 0); });
    }
  }
  window.AthlevoRetention = { refresh: refresh, openSettings: function () { if (data && data.available) settingsSheet(); }, available: function () { return Boolean(data && data.available); } };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
