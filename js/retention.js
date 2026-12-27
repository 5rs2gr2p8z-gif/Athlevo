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

  /* ── Home ── */
  var CHEV = '<i class="eg-chev" aria-hidden="true"></i>';
  function heading(id, title, what, side) { return '<div class="eg-h' + (what === "road" ? " is-goal" : "") + '"><h2 id="' + id + '"><button type="button" data-eg="' + what + '">' + esc(title) + CHEV + "</button></h2>" + (side ? "<span>" + esc(side) + "</span>" : "") + "</div>"; }

  /* ── the daily band: streak and check-in ── */
  // One unbroken line for the days in a row. When the run is longer than the week on screen, the line
  // comes in from the edge of the page. A protected day keeps the line, drawn open.
  function ribbon(s) {
    var w = s.week, on = function (x) { return x && (x.state === "opened" || x.state === "protected"); };
    var words = { opened: "opened", "protected": "protected", today: "not opened yet", missed: "not opened", before: "before you started" };
    return '<ol class="eg-ribbon">' + w.map(function (x, i) {
      var cls = ["is-" + x.state];
      if (on(x) && (on(w[i - 1]) || (i === 0 && s.current > w.length))) cls.push("joins");
      if (on(x) && i === 0 && s.current > w.length) cls.push("bleeds");
      if (i === w.length - 1) cls.push("is-last");
      return '<li class="' + cls.join(" ") + '"><i aria-hidden="true"></i><span aria-hidden="true">' + fmt(x.day, { weekday: "narrow", month: undefined, day: undefined }) + '</span><span class="eg-sr">' + fmt(x.day, { weekday: "long", month: undefined, day: undefined }) + ": " + words[x.state] + "</span></li>";
    }).join("") + "</ol>";
  }
  var MARKS = [7, 14, 30, 60, 100, 200, 365];
  function atMark(s) { return s.opened_today && MARKS.indexOf(s.current) >= 0; }
  function streakLine(d) {
    var s = d.streak;
    if (atMark(s)) return s.current + "-day mark reached today";
    if (d.break) return "Protected until " + fmt(d.break.ends_on);
    if (s.protected_today) return "Protected while you rest";
    if (s.current > 1 && s.current === s.best) return "Your longest yet";
    return s.best > s.current ? "Longest: " + plural(s.best, "day") : "Rest days count too";
  }
  /*
   * Milestones drawn as the lanes of a running track, the shortest inside. A finished lane is solid.
   * The lane being run now is red, and its length is how far this streak is along it.
   */
  function track400(days, o) {
    var pitch = o.lane + o.gap, n = MARKS.length, W = o.inner.w + pitch * 2 * n, H = o.inner.h + pitch * 2 * n, out = "";
    MARKS.forEach(function (m, i) {
      var g = pitch * (n - 1 - i) + pitch / 2, w = W - g * 2, h = H - g * 2, r = h / 2, prev = i ? MARKS[i - 1] : 0;
      // From the finish line, along the home straight, once around.
      var d = "M" + (W / 2).toFixed(1) + " " + (H - g).toFixed(1) + " H" + (W - g - r).toFixed(1) + " A" + r + " " + r + " 0 0 0 " + (W - g - r).toFixed(1) + " " + g.toFixed(1) + " H" + (g + r).toFixed(1) + " A" + r + " " + r + " 0 0 0 " + (g + r).toFixed(1) + " " + (H - g).toFixed(1) + " Z";
      var run = days >= m ? 1 : days > prev || !i ? Math.max(0, days / m) : 0;
      out += '<path class="eg-lane" d="' + d + '" stroke-width="' + o.lane + '"/>' + (run ? '<path class="eg-run' + (run < 1 ? " is-now" : "") + '" pathLength="100" style="--run:' + (run * 100).toFixed(1) + ";--i:" + i + '" d="' + d + '" stroke-width="' + o.lane + '"/>' : "");
    });
    return '<svg class="eg-track" viewBox="0 0 ' + W + " " + H + '" width="' + W + '" height="' + H + '" aria-hidden="true">' + out + '<path class="eg-line" d="M' + W / 2 + " " + (H - pitch * n) + " V" + H + '"/></svg>';
  }
  function dailyBand(d) {
    var s = d.streak, mark = atMark(s);
    return '<section class="eg-daily' + (mark ? " is-mark" : "") + '" aria-label="Daily rhythm">' +
      '<button type="button" class="eg-streak" data-eg="streak" aria-label="' + esc(plural(s.current, "day") + " in a row. " + streakLine(d) + ". Open streak details") + '"><b class="eg-num" data-count="' + s.current + '">' + s.current + "</b><span><strong>" + (s.current === 1 ? "day" : "days in a row") + "</strong><small>" + esc(streakLine(d)) + "</small></span>" + track400(s.current, { lane: 3, gap: 1.4, inner: { w: 34, h: 6 } }) + "</button>" + ribbon(s) +
      (d.checkin.done_today
        ? '<p class="eg-checked"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>Checked in today</p>'
        : '<div class="eg-check"><p><b>How do you feel today?</b><small>About 20 seconds</small></p><button type="button" class="eg-btn" data-eg="checkin">Check in</button></div>') + "</section>";
  }

  /* ── the coach: their face, their own words, and what they said about a workout ── */
  function who(name, photo) {
    try { return window.AthlevoAthleteMode.identityOf(name, photo); } catch (e) { return { label: name || "Your coach", photo: photo, initials: String(name || "C").slice(0, 1).toUpperCase() }; }
  }
  function face(c) {
    return '<span class="eg-face' + (/founder-640/.test(c.photo || "") ? " is-portrait" : "") + '">' + (c.photo ? '<img src="' + esc(c.photo) + '" alt="" width="48" height="48" decoding="async">' : '<b aria-hidden="true">' + esc(c.initials) + "</b>") + "</span>";
  }
  function quote(t) { return esc(String(t).replace(/'/g, "\u2019")); }
  function ago(day) { var n = Math.round((Date.parse(data.today) - Date.parse(day)) / 86400000); return n <= 0 ? "Today" : n === 1 ? "Yesterday" : fmt(day); }
  function coachBlock(d) {
    var note = d.coach_note, fresh = d.reviews.filter(function (r) { return r.new; }), list = (fresh.length ? fresh : d.reviews.slice(0, 1)).slice(0, 2);
    if (!d.coach && !note && !list.length) return "";
    var c = note ? who(note.coach_name, note.photo) : list.length ? who(list[0].coach_name, list[0].photo) : who(d.coach.name, d.coach.photo);
    var isNew = (note && note.new) || fresh.length;
    return '<section class="eg-coach" aria-label="From your coach"><div class="eg-who">' + face(c) + "<p><b>" + esc(c.label) + "</b><small>" + (isNew ? '<span class="eg-new">New</span>' : "") + (note ? "Message, " + esc(ago(note.date)) : list.length ? "Workout review" : "Your coach") + '</small></p><button type="button" class="eg-reply" data-eg="coach">' + (note ? "Reply" : "Message") + "</button></div>" +
      (note ? "<blockquote>" + quote(note.text) + "</blockquote>" : "") +
      list.map(function (r) {
        var by = who(r.coach_name, r.photo);
        return '<p class="eg-review"><b>' + (by.label === c.label ? "Reviewed" : esc(by.label) + " reviewed") + " your " + esc(r.title) + (r.date ? ", " + esc(fmt(r.date)) : "") + "</b>" + (r.text ? "<span>" + quote(r.text) + "</span>" : "") + "</p>";
      }).join("") + "</section>";
  }

  /* ── Training Balance: three vessels, drawn to scale ── */
  // A vessel's volume is its weekly capacity, so its height and width follow the cube root of the
  // minutes. The level inside is the share of prescribed work done, exactly as the server counted it.
  var VESSEL = { height: 156, ratio: 0.66, smallest: 32 };
  function vesselSize(cap, max) {
    var h = cap > 0 && max > 0 ? Math.max(VESSEL.smallest, VESSEL.height * Math.cbrt(cap / max)) : VESSEL.smallest;
    return { h: Math.round(h), w: Math.round(h * VESSEL.ratio) };
  }
  function vesselText(c) { return c.in_plan ? LEVEL[c.key] + ": " + c.filled + " of " + c.capacity + " prescribed minutes done" + (c.today > 0 ? ". Today adds " + c.today : "") : LEVEL[c.key] + ": not part of this week's plan"; }
  // Glass with quarter marks, the liquid, and above it the outline of what today's workout would add.
  function vessel(c, max, from) {
    var z = vesselSize(c.capacity, max), w = z.w, h = z.h, ry = Math.max(2.5, w * 0.085), top = ry + 1, floor = h - ry - 1, room = floor - top, id = "egv-" + c.key + "-" + (++drawn);
    var rx = w / 2 - 1, body = "M1 " + top + " V" + (floor - 1) + " A" + rx + " " + ry + " 0 0 0 " + (w - 1) + " " + (floor - 1) + " V" + top;
    var level = function (share) { return (top + room * (1 - share)).toFixed(1); };
    var oval = function (cls, y) { return '<ellipse class="' + cls + '" cx="' + w / 2 + '" cy="' + y + '" rx="' + rx + '" ry="' + ry.toFixed(1) + '"/>'; };
    var plan = c.in_plan && c.today > 0 && c.today_share > c.share ? '<g class="eg-plan" clip-path="url(#' + id + ')"><rect x="0" y="' + level(c.today_share) + '" width="' + w + '" height="' + (h - level(c.today_share)) + '"/>' + oval("eg-plan-top", level(c.today_share)) + "</g>" : "";
    var liquid = c.in_plan ? '<g clip-path="url(#' + id + ')"><g class="eg-liquid" data-y="' + level(c.share) + '" style="transform:translateY(' + (from == null ? h + ry : level(from)) + 'px)"' + (c.share > 0 ? "" : ' visibility="hidden"') + '><rect x="0" y="0" width="' + w + '" height="' + (h + ry) + '"/>' + oval("eg-surface", 0) + "</g></g>" : "";
    var marks = c.in_plan && h > 60 ? [0.25, 0.5, 0.75].map(function (q) { var y = +level(q) + ry * 0.72; return '<path class="eg-mark" d="M' + (w - 2) + " " + (y - ry * 0.25).toFixed(1) + " l-" + (q === 0.5 ? w * 0.16 : w * 0.1).toFixed(1) + " " + (ry * 0.3).toFixed(1) + '"/>'; }).join("") : "";
    return '<svg class="eg-vessel" width="' + w + '" height="' + (h + 2) + '" viewBox="0 0 ' + w + " " + (h + 2) + '" aria-hidden="true"><defs><clipPath id="' + id + '"><path d="' + body + ' Z"/><ellipse cx="' + w / 2 + '" cy="' + top + '" rx="' + rx + '" ry="' + ry + '"/></clipPath></defs>' +
      '<path class="eg-glass" d="' + body + ' Z"/>' + oval("eg-glass", top) + plan + liquid + marks +
      (c.in_plan ? '<rect class="eg-shine" x="' + (w * 0.1).toFixed(1) + '" y="' + (top + ry * 1.6).toFixed(1) + '" width="' + Math.max(1.5, w * 0.045).toFixed(1) + '" height="' + (room - ry * 1.8).toFixed(1) + '" rx="' + Math.max(0.7, w * 0.022).toFixed(1) + '"/>' : "") +
      '<path class="eg-wall" d="' + body + '"/>' + oval("eg-rim", top) + "</svg>";
  }
  function vessels(b, before) {
    var max = Math.max.apply(null, b.cups.map(function (c) { return c.capacity; }));
    return '<ul class="eg-vessels">' + b.cups.map(function (c) {
      return '<li class="is-' + c.key + (c.in_plan ? "" : " is-off") + '"><span class="eg-sr">' + esc(vesselText(c)) + '</span><div class="eg-stand" style="height:' + (vesselSize(max, max).h + 2) + 'px">' + vessel(c, max, before ? before[c.key] : null) + '</div><div class="eg-read" aria-hidden="true"><b>' + LEVEL[c.key] + "</b>" + (c.in_plan ? '<span class="eg-fig">' + c.filled + "<em>/" + c.capacity + "</em></span><small>" + (c.today > 0 ? "+" + c.today + " min today" : "minutes") + "</small>" : "<small>Not this week</small>") + "</div></li>";
    }).join("") + "</ul>";
  }
  function measuredText(m) {
    if (!m.activities) return "Nothing recorded yet";
    return [plural(m.activities, "activity", "activities"), mins(m.minutes), m.training_load != null ? "load " + m.training_load : null].filter(Boolean).join(" · ");
  }
  function planText(a) { return a.planned ? a.completed + a.modified + " of " + plural(a.planned, "session") : "No sessions this week"; }
  // One sentence that explains this week's shape, from the plan's own numbers. It describes, it never prompts.
  function insight(b) {
    var on = b.cups.filter(function (c) { return c.in_plan; }), total = on.reduce(function (n, c) { return n + c.capacity; }, 0), full = on.filter(function (c) { return c.share >= 1; });
    if (!total) return "";
    if (full.length === on.length) return "<b>All of this week\u2019s planned work is done.</b> Rest is part of what makes it count.";
    var top = on.slice().sort(function (x, y) { return y.capacity - x.capacity; })[0], pct = Math.round(top.capacity / total * 100), name = LEVEL[top.key].toLowerCase();
    var shape = on.length === 1 ? "All of this week\u2019s plan is " + name + "." : "<b>" + pct + "%</b> of this week\u2019s plan is " + name + (top.key === "low" ? ", the base your harder work stands on." : ".");
    return shape + (full.length ? " <b>" + LEVEL[full[0].key] + (full[1] ? " and " + LEVEL[full[1].key].toLowerCase() : "") + "</b> " + (full[1] ? "are" : "is") + " complete for the week." : "");
  }
  function balanceBlock(d) {
    var b = d.balance, a = d.adherence;
    if (!b.has_plan && !b.cups.some(function (c) { return c.in_plan; })) return "";
    return '<section class="eg-balance" data-eg="balance" aria-labelledby="egBalance">' + heading("egBalance", "Training Balance", "balance", a.planned ? planText(a) : "") +
      vessels(b, levels) + '<p class="eg-say eg-insight">' + insight(b) + "</p></section>";
  }

  /* ── the season, drawn like a course profile: height is the weekly work the coach set ── */
  function course(r) {
    var W = 393, H = 150, base = H - 1, tall = 96, p = r.phases, day = function (k) { return Date.parse(k + "T00:00:00Z") / 86400000; };
    var start = day(p[0].starts_on), last = day(p[p.length - 1].ends_on) + 1, end = r.race ? Math.max(last, day(r.race.date)) : last, L = 22, R = W - 34;
    var x = function (d) { return L + (R - L) * Math.max(0, Math.min(1, (d - start) / Math.max(1, end - start))); };
    var work = p.map(function (q) { var n = [q.low_minutes, q.high_minutes, q.anaerobic_minutes]; return n.some(function (v) { return v != null; }) ? n.reduce(function (t, v) { return t + (v || 0); }, 0) : null; });
    var known = work.filter(function (v) { return v != null; }), max = Math.max.apply(null, known.concat([1])), mean = known.length ? known.reduce(function (t, v) { return t + v; }, 0) / known.length : 0;
    // Without a weekly target for any phase the road is level: no shape is made up.
    var y = function (i) { return base - (known.length ? tall * Math.max(0.12, (work[i] == null ? mean : work[i]) / max) : tall * 0.5); };
    var pts = p.map(function (q, i) { return [(x(day(q.starts_on)) + x(day(q.ends_on) + 1)) / 2, y(i)]; }), endX = x(end);
    pts.unshift([0, pts[0][1] + (base - pts[0][1]) * 0.45]);                       // the road rises into the first phase
    pts.push([endX, pts[pts.length - 1][1] + (base - pts[pts.length - 1][1]) * 0.2]); // and eases at the finish
    var line = "M" + pts[0][0] + " " + pts[0][1].toFixed(1);
    for (var i = 1; i < pts.length; i += 1) { var a = pts[i - 1], b = pts[i], c = (a[0] + b[0]) / 2; line += " C" + c.toFixed(1) + " " + a[1].toFixed(1) + " " + c.toFixed(1) + " " + b[1].toFixed(1) + " " + b[0].toFixed(1) + " " + b[1].toFixed(1); }
    var area = line + " L" + endX.toFixed(1) + " " + base + " L0 " + base + " Z", now = r.current ? x(day(data.today) + 0.5) : day(data.today) >= last ? endX : day(data.today) < start ? 0 : x(day(data.today)), id = "egr-" + (++drawn);
    var idx = -1; p.forEach(function (q, k) { if (q.state === "current") idx = k; });
    var nowY = idx >= 0 ? heightAt(pts, now) : y(now > L ? p.length - 1 : 0), poleTop = heightAt(pts, endX) - 30;
    return '<div class="eg-course"><svg viewBox="0 0 ' + W + " " + H + '" aria-hidden="true"><defs><clipPath id="' + id + '"><rect class="eg-travel" x="0" y="0" width="' + now.toFixed(1) + '" height="' + H + '"/></clipPath></defs>' +
      '<path class="eg-ahead" d="' + area + '"/><path class="eg-behind" d="' + area + '" clip-path="url(#' + id + ')"/>' +
      weekTicks(start, end, x, base) + p.slice(1).map(function (q) { var at = x(day(q.starts_on)).toFixed(1); return '<path class="eg-tick" d="M' + at + " " + (base - 15) + " V" + base + '"/>'; }).join("") +
      (r.race ? '<path class="eg-pole" d="M' + endX.toFixed(1) + " " + base + " V" + poleTop.toFixed(1) + '"/><path class="eg-flag" d="M' + endX.toFixed(1) + " " + poleTop.toFixed(1) + " l18 6 l-18 6 Z" + '"/>' : "") +
      (now > 0 ? '<path class="eg-now" d="M' + now.toFixed(1) + " " + base + " V" + (nowY - 9).toFixed(1) + '"/><circle class="eg-pulse" cx="' + now.toFixed(1) + '" cy="' + (nowY - 9).toFixed(1) + '" r="5"/><circle class="eg-here" cx="' + now.toFixed(1) + '" cy="' + (nowY - 9).toFixed(1) + '" r="5"/>' : "") + "</svg>" +
      (r.current && now > 0 ? '<span class="eg-week' + (now > W * 0.6 ? " is-left" : "") + '" style="left:' + (now / W * 100).toFixed(2) + "%;top:" + ((nowY - 9) / H * 100).toFixed(1) + '%">Week ' + (Math.floor((day(data.today) - start) / 7) + 1) + " of " + Math.max(1, Math.ceil((end - start) / 7)) + "</span>" : "") +
      '<div class="eg-places" aria-hidden="true">' + p.map(function (q, i) {
        var a = x(day(q.starts_on)) / W * 100, b = x(day(q.ends_on) + 1) / W * 100;
        return '<span class="is-' + q.state + '" style="left:' + (i ? a.toFixed(2) + "%" : "22px") + ";width:" + (b - a).toFixed(2) + '%">' + esc(q.name) + "</span>";
      }).join("") + "</div></div>";
  }
  // One small mark for each week of the season.
  function weekTicks(start, end, x, base) {
    var out = ""; for (var d = start + 7; d < end; d += 7) out += '<path class="eg-tick is-week" d="M' + x(d).toFixed(1) + " " + (base - 6) + " V" + base + '"/>';
    return out;
  }
  function heightAt(pts, x) {
    for (var i = 1; i < pts.length; i += 1) if (x <= pts[i][0]) {
      var a = pts[i - 1], b = pts[i], t = b[0] === a[0] ? 1 : (x - a[0]) / (b[0] - a[0]);
      return a[1] + (b[1] - a[1]) * (t * t * (3 - 2 * t));
    }
    return pts[pts.length - 1][1];
  }
  function raceAway(race) { return race.days ? (race.days === 1 ? "Tomorrow" : race.days + " days away") : "Today"; }
  function roadBlock(d) {
    var r = d.roadmap;
    if (!r.phases.length) return "";
    var c = r.current, title = r.race ? r.race.name || "Race day" : c ? c.name : "Your season", n = r.next;
    var step = function (label, name, when, focus) { return "<div><dt>" + label + "</dt><dd><b>" + esc(name) + "</b><small>" + esc(when) + "</small>" + (focus ? "<span>" + esc(focus) + "</span>" : "") + "</dd></div>"; };
    var steps = (c ? step("Now", c.name, "Week " + c.week + " of " + c.weeks, c.focus) : "") + (n ? step("Next", n.name, "From " + fmt(n.starts_on), n.focus) : r.race && c ? step("Next", "Race day", fmt(r.race.date), "") : "");
    var done = d.season && d.season.workouts ? "<b>" + plural(d.season.workouts, "workout") + "</b> reported since " + esc(fmt(d.season.since)) : "";
    return '<section class="eg-season" aria-labelledby="egSeason">' + heading("egSeason", title, "road", r.race ? raceAway(r.race) + ", " + fmt(r.race.date) : "") + course(r) +
      (steps ? '<dl class="eg-steps">' + steps + "</dl>" : '<p class="eg-say">All phases completed</p>') + (done ? '<p class="eg-say eg-insight">' + done + "</p>" : "") + "</section>";
  }
  function weekRow(d) {
    if (!d.weekly.has_data) return "";
    return '<button type="button" class="eg-row" data-eg="weekly"><span><b>Week in review</b><small>' + esc(d.weekly.headline) + "</small></span>" + CHEV + "</button>";
  }

  /* ── drawing and motion ── */
  // Levels last shown, so a reported workout pours from the old level to the new one.
  var levels = null, drawn = 0, watcher = null, still = false;
  function calm() { try { return window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (e) { return false; } }
  function pour(host) {
    Array.prototype.forEach.call(host.querySelectorAll(".eg-liquid"), function (g) { g.style.transform = "translateY(" + g.getAttribute("data-y") + "px)"; });
    if (data && data.available) { levels = {}; data.balance.cups.forEach(function (c) { levels[c.key] = c.share; }); }
  }
  // Once a day, the first time Home opens, the number arrives at today's count.
  function welcome(host) {
    var n = host.querySelector(".eg-num"), key = "athlevo_streak_shown", mark = openedFor + ":" + data.today;
    if (!n || data.streak.current < 2 || !data.streak.opened_today) return;
    try { if (localStorage.getItem(key) === mark) return; localStorage.setItem(key, mark); } catch (e) { return; }
    if (calm()) return;
    host.querySelector(".eg-daily").classList.add("is-new-day");
    n.textContent = data.streak.current - 1;
    setTimeout(function () { if (n.isConnected) { n.textContent = n.getAttribute("data-count"); n.classList.add("lands"); } }, 620);
  }
  function animate(host) {
    if (watcher) { watcher.disconnect(); watcher = null; }
    var parts = host.querySelectorAll(".eg-daily,.eg-balance,.eg-season");
    if (still || calm() || typeof window.IntersectionObserver !== "function") {
      Array.prototype.forEach.call(parts, function (el) { el.classList.add("is-in"); });
      if (still && !calm()) requestAnimationFrame(function () { requestAnimationFrame(function () { pour(host); }); }); else pour(host);
      return;
    }
    watcher = new IntersectionObserver(function (seen) {
      seen.forEach(function (e) {
        if (!e.isIntersecting) return;
        e.target.classList.add("is-in"); watcher.unobserve(e.target);
        if (e.target.classList.contains("eg-balance")) { e.target.classList.add("is-poured"); pour(host); still = true; }
      });
    }, { threshold: 0.35 });
    Array.prototype.forEach.call(parts, function (el) { watcher.observe(el); });
  }

  function render() {
    var host = document.getElementById("homeRetention"), row = document.getElementById("egSettingsRow"), screen = document.getElementById("screen-today");
    if (!host) return;
    if (row) row.hidden = !(data && data.available);
    if (screen) {
      screen.classList.toggle("has-eg-coach", Boolean(data && data.available && (data.coach || data.coach_note || data.reviews.length)));
      screen.classList.toggle("has-eg-season", Boolean(data && data.available && data.roadmap.phases.length && data.roadmap.race));
    }
    // The Today panel shows where its workout sits in the plan.
    try { window.dispatchEvent(new CustomEvent("athlevo:engagement")); } catch (e) {}
    if (!data || !data.available) { host.hidden = true; host.innerHTML = ""; levels = null; still = false; return; }
    host.innerHTML = coachBlock(data) + dailyBand(data) + balanceBlock(data) + roadBlock(data) + weekRow(data);
    host.hidden = false;
    welcome(host); animate(host);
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
      var sized = c.in_plan && c.source === "coach" && c.planned !== c.capacity ? ". This week’s sessions hold " + c.planned + " min" : "";
      return '<li><i class="is-' + c.key + '" aria-hidden="true"></i><div><b>' + LEVEL[c.key] + "</b><small>" + LEVEL_NOTE[c.key] + sized + "</small></div><span>" + (c.in_plan ? c.filled + " of " + c.capacity + " min" : "Not this week") + "</span></li>";
    }).join("");
    var hr = m.heart_rate ? '<li><div><b>Lower heart rate</b><small>Zones 1 and 2</small></div><span>' + mins(m.heart_rate.low_minutes) + '</span></li><li><div><b>Higher heart rate</b><small>Zone 3 and above</small></div><span>' + mins(m.heart_rate.high_minutes) + "</span></li>" : "";
    sheet("Training Balance",
      '<dl class="eg-two"><div><dt>Plan completed</dt><dd>' + esc(planText(data.adherence)) + "</dd></div><div><dt>Recorded by your devices</dt><dd>" + esc(measuredText(m)) + "</dd></div></dl>" +
      '<h3>What your plan asks for</h3><ul class="eg-list">' + rows + (b.strength.planned ? '<li><div><b>Strength</b><small>Counted on its own</small></div><span>' + b.strength.done + " of " + b.strength.planned + "</span></li>" : "") + "</ul>" +
      "<p>" + (coach ? "Each vessel is drawn to scale. Its volume is the weekly minutes your coach set for this phase." : "Each vessel is drawn to scale. Its volume is the minutes in the sessions your coach planned this week.") + " They fill when you complete those sessions. Training more than planned does not fill them, and a rest day never empties them.</p>" +
      (b.estimated ? "<p>Some sessions do not list every step, so their split is an estimate.</p>" : "") +
      '<h3>What your devices recorded</h3><ul class="eg-list"><li><div><b>Time</b></div><span>' + (m.activities ? mins(m.minutes) : "None yet") + "</span></li>" +
      (m.km ? "<li><div><b>Distance</b></div><span>" + m.km + " km</span></li>" : "") + (m.training_load != null ? "<li><div><b>Training load</b><small>From " + plural(m.load_activities, "activity", "activities") + "</small></div><span>" + m.training_load + "</span></li>" : "") + hr + "</ul>" +
      "<p>This is everything recorded this week, planned or not. It describes how hard the training was, and is not a score for following your plan." + (m.heart_rate ? " Heart rate reacts too slowly to measure short, fast repetitions." : "") + "</p>");
  }

  function streakSheet() {
    var s = data.streak, b = data.break, n = data.next_break;
    var box = sheet("Your streak", '<div class="eg-field">' + track400(s.current, { lane: 9, gap: 2.5, inner: { w: 176, h: 78 } }) + "<p><b>" + s.current + "</b><span>" + (s.current === 1 ? "day" : "days in a row") + "</span></p></div>" +
      '<ul class="eg-marks" aria-label="Milestones">' + MARKS.map(function (m) { var got = s.best >= m; return '<li class="' + (got ? "is-got" : "") + '"><b>' + m + '</b><span class="eg-sr">' + (got ? "days, reached" : "days, not reached yet") + "</span></li>"; }).join("") + "</ul>" +
      '<ul class="eg-list"><li><div><b>Longest</b></div><span>' + plural(s.best, "day") + "</span></li></ul>" +
      "<p>Each lane is a mark, from 7 days inside to 365 outside. A day counts when you open Athlevo, rest days included. Training never changes it.</p>" +
      '<h3>Sick, hurt or away?</h3>' +
      (b ? "<p>You are on a break until " + esc(fmt(b.ends_on)) + ". Your streak is protected." + (b.source === "athlete" ? "" : " Your coach set this break.") + "</p>" + (b.source === "athlete" ? '<button type="button" class="eg-btn eg-btn--line" data-eg="break-end">End break</button>' : "")
        : n ? "<p>Your break starts " + esc(fmt(n.starts_on)) + "." + (n.source === "athlete" ? "" : " Your coach set it.") + "</p>" + (n.source === "athlete" ? '<button type="button" class="eg-btn eg-btn--line" data-eg="break-cancel">Cancel break</button>' : "")
          : '<p>A break protects your streak and pauses reminders.</p><button type="button" class="eg-btn eg-btn--line" data-eg="break">Take a break</button>') +
      '<button type="button" class="eg-row" data-eg="settings"><span><b>Reminders</b><small>What Athlevo may notify you about</small></span>' + CHEV + "</button>");
    // After the sheet is in place, the lanes are run.
    setTimeout(function () { var f = box.querySelector(".eg-field"); if (f) f.classList.add("is-in"); }, calm() ? 0 : 260);
  }

  function roadSheet() {
    var r = data.roadmap;
    track("roadmap_opened", { phases: r.phases.length });
    sheet("Season roadmap", (r.race ? '<p class="eg-lead">' + esc(r.race.name || "Race day") + '</p><p class="eg-dates">' + esc(raceAway(r.race)) + "</p>" : "") + '<ol class="eg-time">' + r.phases.map(function (p) {
      return '<li class="is-' + p.state + '"' + (p.state === "current" ? ' aria-current="step"' : "") + "><i aria-hidden=\"true\"></i><div><small>" + ({ completed: "Completed", current: "Now, week " + p.week + " of " + p.weeks, upcoming: "Upcoming" })[p.state] + "</small><b>" + esc(p.name) + "</b><span>" + esc(fmt(p.starts_on)) + " to " + esc(fmt(p.ends_on)) + " · " + plural(p.weeks, "week") + "</span>" + (p.focus ? "<p>" + esc(p.focus) + "</p>" : "") + "</div></li>";
    }).join("") + (r.race ? '<li class="is-race"><i aria-hidden="true"></i><div><small>' + (r.race.days ? "In " + plural(r.race.days, "day") : "Today") + "</small><b>" + esc(r.race.name || "Race day") + "</b><span>" + esc(fmt(r.race.date, { year: "numeric" })) + "</span></div></li>" : "") + "</ol><p>The height of the course is the weekly training your coach set for each phase. It shows your plan, and is not a prediction of your race result. Your coach may move phases as your training goes.</p>");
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
    if (what === "coach") { var tab = document.querySelector('#tabbar .tab[data-screen="screen-coachai"]'); if (tab && typeof window.go === "function") window.go(tab); return; }
    if (what === "streak") return streakSheet();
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
      try { await act({ op: "break_end", id: (what === "break-end" ? data.break : data.next_break).id }, what === "break-end" ? "Welcome back" : "Break cancelled"); track("training_break_ended", {}); if (b.closest("#egSheet")) closeSheet(); }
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

  // Home's colours and type roles live with the rest of Home in index.html (#homeDesign).
  var CSS = ".eg-home{display:grid;grid-template-columns:minmax(0,1fr);width:100%;gap:var(--home-gap,40px);margin:0 auto;padding-top:26px;overflow:hidden}.eg-home[hidden]{display:none}.eg-home>*{min-width:0}.eg-home p,.eg-home h2,.eg-home ol,.eg-home ul,.eg-home figure,.eg-home blockquote{margin:0;padding:0}.eg-home ol,.eg-home ul{list-style:none}.eg-home button,.eg-sheet button{font-family:inherit}" +
    ".eg-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}" +
    ".eg-chev{flex:none;display:inline-block;width:7px;height:7px;border:solid currentColor;border-width:1.8px 1.8px 0 0;transform:rotate(45deg);opacity:.55}" +
    ".eg-h{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:0 22px}.eg-h h2{min-width:0}.eg-h button{display:flex;align-items:center;gap:9px;min-height:44px;margin:-8px 0;padding:0;border:0;background:none;color:var(--text);font-size:20px;font-weight:650;line-height:1.2;letter-spacing:-.02em;text-align:left;cursor:pointer}.eg-h>span{flex:none;font-size:15px;font-weight:500;font-variant-numeric:tabular-nums;color:var(--home-2)}.eg-h.is-goal button{font:500 27px/1.1 var(--serif);font-family:var(--serif)!important;letter-spacing:-.022em}.eg-h.is-goal{display:block}.eg-h.is-goal>span{display:block;margin-top:2px;font-weight:600;color:var(--text)}.eg-say{padding:0 22px!important;font-size:15px;line-height:1.45;color:var(--home-2)}.eg-insight{margin-top:18px!important;text-wrap:pretty}.eg-insight b{font-weight:600;color:var(--text);font-variant-numeric:tabular-nums}" +
    ".eg-btn{flex:none;min-height:46px;padding:0 22px;border:1px solid var(--ink);border-radius:var(--r-pill);background:var(--ink);color:var(--paper);font-size:15px;font-weight:600;cursor:pointer;transition:transform var(--dur-fast) var(--ease-standard),opacity var(--dur-fast)}.eg-btn:active{transform:scale(.97)}.eg-btn:disabled{opacity:.5}.eg-btn--full{width:100%;min-height:50px}.eg-btn--line{margin-top:14px;background:transparent;color:var(--text);border-color:color-mix(in srgb,var(--text) 28%,transparent)}" +
    // streak and check-in
    ".eg-streak{display:flex;align-items:center;gap:14px;width:100%;padding:0 22px;border:0;background:none;color:var(--text);text-align:left;cursor:pointer}.eg-num{font:500 72px/.86 var(--serif);letter-spacing:-.045em;font-variant-numeric:lining-nums tabular-nums;padding-bottom:6px}.eg-streak>span{flex:1;min-width:0}.eg-streak strong{display:block;font-size:17px;font-weight:600;letter-spacing:-.01em;line-height:1.3}.eg-streak small{display:block;margin-top:1px;font-size:15px;line-height:1.35;color:var(--home-2)}" +
    ".eg-track{flex:none;display:block;overflow:visible}.eg-lane,.eg-run{fill:none}.eg-lane{stroke:var(--home-line)}.eg-run{stroke:var(--ink);stroke-dasharray:var(--run) 200;stroke-dashoffset:var(--run);transition:stroke-dashoffset .8s calc(var(--i)*70ms) cubic-bezier(.3,.7,.2,1)}.eg-run.is-now{stroke:var(--red)}.is-in .eg-run{stroke-dashoffset:0}.eg-line{stroke:var(--paper);stroke-width:1.6}.is-mark .eg-streak small{color:var(--red);font-weight:600}.is-mark .eg-ribbon .is-last i{background:var(--red);box-shadow:0 0 0 2.5px var(--red)}.eg-ribbon{display:grid;grid-template-columns:repeat(7,1fr);margin-top:16px!important;padding:0 22px!important}.eg-ribbon li{position:relative;display:grid;justify-items:center;gap:10px;font-size:12px;font-weight:600;color:var(--home-2)}.eg-ribbon i{position:relative;z-index:1;box-sizing:border-box;width:14px;height:14px;border-radius:50%;background:var(--home-line)}.eg-ribbon .is-opened i{background:var(--ink)}.eg-ribbon .is-protected i{background:var(--paper);border:2.5px solid var(--ink)}.eg-ribbon .is-missed i,.eg-ribbon .is-before i{width:8px;height:8px;margin:3px}.eg-ribbon .joins:before{content:'';position:absolute;top:0;right:50%;width:100%;height:14px;background:var(--ink)}.eg-ribbon .is-protected.joins:before{top:5.5px;height:3px}.eg-ribbon .bleeds:before{width:120px}.eg-ribbon .is-last{color:var(--text)}.eg-ribbon .is-last.is-opened i{width:26px;height:26px;margin:-6px 0;border:4px solid var(--paper);box-shadow:0 0 0 2.5px var(--ink)}" +
    ".is-new-day .is-last.joins:before{transform-origin:0 50%;animation:eg-draw .5s .3s var(--ease-standard) both}.is-new-day .is-last i{animation:eg-pop .42s .68s var(--ease-emphasized) both}.eg-num.lands{animation:eg-land .5s var(--ease-emphasized)}@keyframes eg-draw{from{transform:scaleX(0)}}@keyframes eg-pop{from{transform:scale(.3);opacity:0}}@keyframes eg-land{from{transform:translateY(14px);opacity:0}}" +
    ".eg-check{display:flex;align-items:center;justify-content:space-between;gap:16px;margin:20px 22px 0}.eg-check b{display:block;font-size:17px;font-weight:600;letter-spacing:-.01em;line-height:1.3}.eg-check small{display:block;margin-top:2px;font-size:15px;color:var(--home-2)}.eg-checked{display:flex;align-items:center;gap:7px;padding:16px 22px 0!important;font-size:15px;color:var(--home-2)}.eg-checked svg{width:18px;height:18px;fill:none;stroke:var(--text);stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}" +
    // coach
    ".eg-coach{padding:0 22px}.eg-who{display:flex;align-items:center;gap:12px}.eg-who p{flex:1;min-width:0}.eg-who p b{display:block;font-size:17px;font-weight:600;letter-spacing:-.01em;line-height:1.3}.eg-who small{display:block;margin-top:1px;font-size:14px;line-height:1.35;color:var(--home-2)}.eg-face{flex:none;display:grid;place-items:center;width:48px;height:48px;border-radius:50%;overflow:hidden;background:var(--ink);color:var(--paper);font-size:19px}.eg-face img{display:block;width:100%;height:100%;object-fit:cover;object-position:50% 12%}.eg-face.is-portrait img{object-position:50% 0;transform:scale(1.75);transform-origin:58% 26%}.eg-coach blockquote{margin-top:14px;font:400 22px/1.3 var(--serif);letter-spacing:-.014em;color:var(--text);text-wrap:pretty;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:5;-webkit-box-orient:vertical;overflow:hidden}.eg-review{margin-top:12px!important;font-size:15px;line-height:1.45;color:var(--home-2)}.eg-review b{display:block;font-weight:600;color:var(--text)}.eg-review span{display:block}.eg-new{margin-right:7px;color:var(--red);font-weight:600}.eg-reply{flex:none;min-height:44px;padding:0 18px;border:0;border-radius:var(--r-pill);background:var(--home-glass);color:var(--text);font-size:15px;font-weight:600;cursor:pointer;transition:transform var(--dur-fast) var(--ease-standard)}.eg-reply:active{transform:scale(.97)}" +
    // vessels
    ".eg-balance{cursor:pointer}.eg-vessels{display:grid;grid-template-columns:minmax(0,1.24fr) minmax(0,1fr) minmax(0,.86fr);align-items:start;gap:0 14px;margin-top:16px!important;padding:0 22px!important}.eg-stand{display:flex;align-items:flex-end}.eg-vessel{display:block;max-width:100%;overflow:visible}.eg-glass{fill:var(--home-glass)}.eg-wall,.eg-rim{fill:none;stroke:var(--home-rim);stroke-width:1.2}.eg-mark{fill:none;stroke:#a9aaaf;stroke-width:1.3;stroke-linecap:round}.eg-shine{fill:#fff;opacity:.34}.eg-liquid{fill:var(--ink);transition:transform 1.35s cubic-bezier(.22,.8,.2,1)}.eg-surface{fill:#4a4b50;transform-box:fill-box;transform-origin:center}.is-low .eg-liquid{fill:#6f7178}.is-low .eg-surface{fill:#9b9da3}.is-anaerobic .eg-liquid{fill:var(--red)}.is-anaerobic .eg-surface{fill:#dc5a5f}.eg-plan{fill:var(--ink);opacity:.2}.is-low .eg-plan{fill:#6f7178;opacity:.28}.is-anaerobic .eg-plan{fill:var(--red);opacity:.24}.eg-plan-top{fill:none;stroke:var(--ink);stroke-width:1.6;stroke-dasharray:3 3}.is-anaerobic .eg-plan-top{stroke:var(--red)}.is-high .eg-liquid{transition-delay:.09s}.is-anaerobic .eg-liquid{transition-delay:.18s}.is-poured .eg-surface{animation:eg-settle 1.7s .35s ease-out}@keyframes eg-settle{0%{transform:none}25%{transform:rotate(-3deg) scaleY(1.35)}50%{transform:rotate(2deg) scaleY(.85)}75%{transform:rotate(-1deg) scaleY(1.1)}}.is-off .eg-glass{fill:none}.is-off .eg-wall,.is-off .eg-rim{stroke-dasharray:3 4}" +
    ".eg-read{margin-top:12px}.eg-read b{display:block;font-size:13px;font-weight:600;line-height:1.3;color:var(--home-2)}.eg-fig{display:block;margin-top:3px;font-size:25px;font-weight:650;line-height:1.1;letter-spacing:-.035em;font-variant-numeric:lining-nums tabular-nums;color:var(--text)}.eg-fig em{font-size:15px;font-style:normal;font-weight:500;letter-spacing:-.01em;color:var(--home-2)}.eg-read small{display:block;margin-top:3px;font-size:13px;line-height:1.35;color:var(--home-2);white-space:nowrap}.is-off .eg-read small{margin-top:6px;white-space:normal}" +
    // season
    ".eg-course{position:relative;margin-top:4px}.eg-week{position:absolute;transform:translate(12px,-50%);font-size:13px;font-weight:600;line-height:1.2;white-space:nowrap;color:var(--red);opacity:0;transition:opacity .3s 1.05s}.eg-week.is-left{transform:translate(calc(-100% - 12px),-50%)}.is-in .eg-week{opacity:1}.eg-pulse{fill:var(--red);opacity:0;transform-box:fill-box;transform-origin:center}.is-in .eg-pulse{animation:eg-pulse 1.6s 1.2s ease-out 2}@keyframes eg-pulse{0%{opacity:.4;transform:none}100%{opacity:0;transform:scale(4)}}.eg-tick.is-week{stroke-width:1;opacity:.75}.eg-course svg{display:block;width:100%;height:auto;overflow:visible}.eg-ahead{fill:var(--home-glass)}.eg-behind{fill:var(--ink)}.eg-tick{stroke:var(--paper);stroke-width:1.5}.eg-pole{stroke:var(--text);stroke-width:1.6}.eg-flag{fill:var(--text)}.eg-now{stroke:var(--red);stroke-width:2}.eg-here{fill:var(--red)}.eg-travel{transform-origin:0 0;transform:scaleX(0);transition:transform 1.2s cubic-bezier(.3,.7,.2,1)}.eg-now,.eg-here{opacity:0;transition:opacity .3s .95s}.is-in .eg-travel{transform:none}.is-in .eg-now,.is-in .eg-here{opacity:1}" +
    ".eg-places{position:relative;height:20px;margin-top:10px;font-size:13px;line-height:20px;color:var(--home-2)}.eg-places span{position:absolute;top:0;box-sizing:border-box;padding-right:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.eg-places .is-current{color:var(--text);font-weight:600}.eg-steps{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin:14px 0 0;padding:0 22px}.eg-steps dt{font-size:13px;color:var(--home-2)}.eg-steps dd{margin:1px 0 0}.eg-steps b{display:block;font-size:17px;font-weight:600;letter-spacing:-.01em;color:var(--text)}.eg-steps small{display:block;font-size:14px;color:var(--text);font-variant-numeric:tabular-nums}.eg-steps span{display:block;margin-top:3px;font-size:14px;line-height:1.4;color:var(--home-2)}" +
    ".eg-row{display:flex;align-items:center;justify-content:space-between;gap:16px;width:100%;min-height:64px;padding:12px 0;border:0;background:none;color:var(--text);text-align:left;cursor:pointer}.eg-row b{display:block;font-size:17px;font-weight:600;letter-spacing:-.01em}.eg-row small{display:block;margin-top:2px;font-size:15px;line-height:1.4;color:var(--home-2)}.eg-home>.eg-row{width:auto;margin:-16px 22px 0}" +
    "@media(prefers-reduced-motion:reduce){.eg-liquid,.eg-travel,.eg-now,.eg-here,.eg-btn,.eg-run,.eg-week,.eg-reply{transition:none!important}.eg-home *{animation:none!important}}@media(min-width:700px){.eg-ribbon .bleeds:before{background:linear-gradient(90deg,transparent,var(--ink) 60%)}}@media(max-width:350px){.eg-num{font-size:64px}.eg-vessels{gap:0 8px}.eg-fig{font-size:21px}.eg-fig em{font-size:13px}.eg-h:not(.is-goal) button{font-size:18px;gap:7px}.eg-h>span{font-size:14px}.eg-read small{font-size:12px;letter-spacing:-.01em}.eg-h.is-goal button{font-size:24px}}@media(forced-colors:active){.eg-glass,.eg-ahead{stroke:CanvasText}}" +
    // sheets
    ".eg-field{position:relative;display:grid;place-items:center;margin-top:4px}.eg-field .eg-track{width:100%;height:auto;max-width:360px}.eg-field p{position:absolute;margin:0!important;text-align:center;color:var(--ink)!important}.eg-field b{display:block;font:500 58px/.9 var(--serif);letter-spacing:-.045em;font-variant-numeric:lining-nums tabular-nums}.eg-field span{display:block;margin-top:5px;font-size:13px;font-weight:600}.eg-marks{display:flex;justify-content:space-between;list-style:none;margin:22px 0 12px;padding:0}.eg-marks li{display:grid;place-items:center;width:40px;height:40px;border-radius:50%;border:1.5px solid var(--home-line,#dededb);box-sizing:border-box;color:var(--home-2,#5c5f65);font-size:13px}.eg-marks b{font-weight:600;font-variant-numeric:tabular-nums}.eg-marks .is-got{background:var(--ink);border-color:var(--ink);color:var(--paper)}" +
    ".eg-two{display:grid;grid-template-columns:1fr 1fr;gap:18px;margin:6px 0 0;padding:0 0 4px}.eg-two dt{font-size:13px;line-height:1.35;color:var(--home-2,#5c5f65)}.eg-two dd{margin:4px 0 0;font-size:17px;font-weight:600;line-height:1.35}" +
    ".eg-overlay{position:fixed;inset:0;z-index:400;display:none;align-items:flex-end;justify-content:center;background:rgba(20,20,22,.42)}.eg-overlay.is-open{display:flex}.eg-sheet{box-sizing:border-box;width:100%;max-width:560px;max-height:88dvh;display:flex;flex-direction:column;background:var(--paper);color:var(--ink);border-radius:24px 24px 0 0;outline:none}@media(min-width:700px){.eg-overlay{align-items:center}.eg-sheet{border-radius:24px}}" +
    ".eg-sheet>.athlevo-sheet-drag-handle{margin:0}.eg-sheet>header{display:flex;align-items:center;justify-content:space-between;padding:0 14px 6px 22px}.eg-sheet>header h2{margin:0;font-size:22px;font-weight:650;letter-spacing:-.02em}.eg-sheet small{display:block;margin-top:2px;font-size:13px;line-height:1.4;color:var(--home-2,#5c5f65)}.eg-sheet>header button{width:44px;height:44px;border:0;background:none;color:var(--ink2);font-size:26px;cursor:pointer}.eg-body{overflow-y:auto;padding:4px 22px calc(26px + env(safe-area-inset-bottom))}.eg-body h3{margin:30px 0 4px;font-size:17px;font-weight:600;letter-spacing:-.01em;color:var(--text)}.eg-body h3:first-child{margin-top:6px}.eg-body p{margin:12px 0 0;font-size:15px;line-height:1.5;color:var(--home-2,#5c5f65)}.eg-body .eg-lead{font-family:var(--serif);font-size:24px;line-height:1.22;letter-spacing:-.015em;color:var(--ink);margin-top:4px}.eg-body .eg-dates{margin-top:6px}" +
    ".eg-list{list-style:none;margin:0;padding:0}.eg-list li{display:flex;align-items:center;gap:12px;padding:13px 0;border-bottom:1px solid var(--line)}.eg-list li>div{flex:1}.eg-list b{font-size:16px;font-weight:600}.eg-list span:not(.eg-sr){font-size:16px;font-weight:600;font-variant-numeric:tabular-nums;text-align:right}.eg-list i{width:10px;height:10px;border-radius:3px;background:var(--ink)}.eg-list i.is-low{background:#85878d}.eg-list i.is-anaerobic{background:var(--red)}" +
    ".eg-time{list-style:none;margin:26px 0 0;padding:0}.eg-time li{position:relative;display:flex;gap:16px;padding:0 0 24px}.eg-time li>i{flex:none;box-sizing:border-box;width:13px;height:13px;margin-top:3px;border-radius:50%;border:2px solid var(--line);background:var(--paper);z-index:1}.eg-time li:not(:last-child):before{content:'';position:absolute;left:5.75px;top:14px;bottom:-4px;width:1.5px;background:var(--line)}.eg-time .is-completed>i{background:var(--ink);border-color:var(--ink)}.eg-time .is-completed:not(:last-child):before{background:var(--ink)}.eg-time .is-current>i{border-color:var(--red);background:var(--red);box-shadow:0 0 0 4px rgba(192,39,45,.14)}.eg-time .is-race>i{border-radius:3px;border-color:var(--ink)}.eg-time .is-current small{color:var(--red);font-weight:600}.eg-time b{display:block;font-size:17px;margin:2px 0}.eg-time span{font-size:15px;color:var(--home-2,#5c5f65)}.eg-time p{margin-top:4px}" +
    ".eg-form fieldset{border:0;margin:18px 0 0;padding:0}.eg-form legend,.eg-form .eg-pair label,.eg-time-in{font-size:13px;font-weight:600;color:var(--ink2)}.eg-chips{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}.eg-chips input{position:absolute;opacity:0}.eg-chips span{display:inline-flex;align-items:center;min-height:42px;padding:0 16px;border:1px solid var(--line);border-radius:999px;font-size:14px;color:var(--ink);cursor:pointer}.eg-chips input:checked+span{background:var(--ink);border-color:var(--ink);color:var(--paper)}.eg-chips input:focus-visible+span,.eg-toggle input:focus-visible{outline:2px solid var(--red);outline-offset:2px}" +
    ".eg-pair{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:14px}.eg-pair label{min-width:0}.eg-form input[type=date],.eg-form input[type=time]{box-sizing:border-box;width:100%;min-width:0;min-height:48px;margin-top:6px;padding:0 12px;border:1px solid var(--line);border-radius:12px;background:var(--paper);color:var(--ink);font:inherit;font-size:16px;font-weight:500}.eg-time-in{display:block;margin-top:18px}.eg-form .eg-err{color:var(--red);min-height:1.5em;font-weight:600}" +
    ".eg-toggle{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:14px 0;border-bottom:1px solid var(--line);cursor:pointer}.eg-toggle b{font-size:16px;font-weight:600}.eg-toggle input{appearance:none;-webkit-appearance:none;flex:none;position:relative;width:46px;height:28px;margin:0;border-radius:14px;background:var(--line);cursor:pointer;transition:background .18s}.eg-toggle input:after{content:'';position:absolute;top:3px;left:3px;width:22px;height:22px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.2);transition:transform .18s}.eg-toggle input:checked{background:var(--ink)}.eg-toggle input:checked:after{transform:translateX(18px)}.eg-push{display:flex;align-items:center;justify-content:space-between;gap:14px;margin:6px 0 8px;padding:14px 16px;border-radius:14px;background:var(--red-soft);font-size:13.5px;line-height:1.45}.eg-push[hidden]{display:none}.eg-home :focus-visible,.eg-sheet button:focus-visible{outline:2px solid var(--focus-ring);outline-offset:2px}.eg-home .eg-h button:focus-visible{outline-offset:-2px}";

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
  // For the Today panel: the phase it belongs to and the minutes it adds, as the server counted them.
  function workoutContext(id) {
    if (!data || !data.available) return null;
    var c = data.roadmap.current, m = (data.sessions_today || []).filter(function (x) { return String(x.id) === String(id); })[0];
    return { phase: c ? { name: c.name, week: c.week, weeks: c.weeks, focus: c.focus } : null, minutes: m ? ["low", "high", "anaerobic"].filter(function (k) { return m[k] > 0; }).map(function (k) { return { key: k, label: LEVEL[k], minutes: m[k] }; }) : [], estimated: Boolean(m && m.estimated) };
  }
  window.AthlevoRetention = { workoutContext: workoutContext, refresh: refresh, openSettings: function () { if (data && data.available) settingsSheet(); }, available: function () { return Boolean(data && data.available); } };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
