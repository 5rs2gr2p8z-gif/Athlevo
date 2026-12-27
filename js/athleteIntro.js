/*
 * ═════════════════════════════════════════════
 *  Athlevo — The athlete's introduction to their coaching
 * ═════════════════════════════════════════════
 *
 *  A short guided story, one idea per screen: the coach, the goal, where the athlete starts, what the coach
 *  sees, the approach, the road ahead, the first week, and how to use the app. It is drawn from the published
 *  Athlete Assessment plus the athlete's own profile and plan (GET athlete_assessment&intro=1).
 *
 *  Only what exists is shown. A chapter without content is left out, and until the coach publishes the
 *  assessment one screen says exactly that. Nothing is invented on the athlete's behalf.
 *
 *    AthlevoAthleteIntro.chapters(payload)   pure: [{ key, name, html }]
 *    AthlevoAthleteIntro.open(payload, { step, onClose, onFinish, openReport })
 */
(function (root) {
  "use strict";

  var STYLE_ID = "athlevo-athlete-intro-css";
  var CSS = [
    ".ai{position:fixed;inset:0;z-index:1300;display:flex;flex-direction:column;background:#fff;color:var(--ink,#141416);font-family:var(--sans,system-ui,sans-serif)}",
    ":is(.ai,#aiPrint) *{box-sizing:border-box}:is(.ai,#aiPrint) :is(h2,h3,p,ul,ol,dl,dd){margin:0;padding:0}",
    ".ai-top{display:flex;align-items:center;gap:14px;width:100%;max-width:600px;margin:0 auto;padding:calc(env(safe-area-inset-top,0px) + 10px) 14px 6px 22px}",
    ".ai-bar{flex:1;display:flex;gap:4px}.ai-bar i{flex:1;height:3px;border-radius:2px;background:#dcdce0}.ai-bar i.on{background:var(--ink,#141416)}.ai-bar i.now{background:var(--red,#C0272D)}",
    ".ai-x{width:44px;height:44px;border:0;background:none;color:inherit;font-size:26px;line-height:1;cursor:pointer}",
    ".ai-page{flex:1;min-height:0;overflow:auto;-webkit-overflow-scrolling:touch}.ai-in{max-width:600px;margin:0 auto;padding:22px 22px 32px;outline:none}",
    ".ai-foot{display:flex;gap:8px;width:100%;max-width:600px;margin:0 auto;padding:10px 22px calc(env(safe-area-inset-bottom,0px) + 14px)}",
    ".ai-btn{flex:1 1 0;min-height:52px;padding:0 18px;border:0;border-radius:999px;background:#efeff1;color:var(--ink,#141416);font:600 16px/1.2 var(--sans,system-ui,sans-serif);cursor:pointer}",
    ".ai-btn--go{flex-grow:2;background:var(--ink,#141416);color:#fff}",
    ".ai-k{font-size:15px;font-weight:600;color:var(--red,#C0272D)}",
    ".ai-t{margin-top:8px!important;font:500 36px/1.08 var(--serif,Georgia,serif);letter-spacing:-.025em;text-wrap:balance;overflow-wrap:anywhere}",
    ".ai-lead{margin-top:14px!important;font-size:18px;line-height:1.45;color:#3d3e43}",
    ".ai-p{margin-top:16px!important;font-size:17px;line-height:1.5}.ai-src{display:block;margin-top:3px;font-size:13px;color:#5f6066}",
    ".ai-h{margin-top:28px!important;font-size:17px;font-weight:650;letter-spacing:-.01em}",
    ".ai-face{width:112px;height:112px;margin:4px 0 20px;border-radius:50%;object-fit:cover;background:#141416;color:#fff;display:grid;place-items:center;font:500 44px/1 var(--serif,Georgia,serif)}",
    ".ai-q{margin:22px 0 0;padding:0 0 0 18px;border-left:2px solid var(--red,#C0272D);font:400 22px/1.35 var(--serif,Georgia,serif);white-space:pre-line}",
    ".ai-facts{display:grid;grid-template-columns:1fr 1fr;gap:22px 16px;margin-top:26px!important}.ai-facts dt{font-size:14px;line-height:1.3;color:#5f6066}.ai-facts dd{margin-top:4px;font-size:22px;font-weight:650;letter-spacing:-.02em;line-height:1.2;overflow-wrap:anywhere}.ai-facts dd small{font-size:15px;font-weight:500;color:#5f6066}",
    ".ai-list{list-style:none;margin-top:18px!important}.ai-list li{display:grid;grid-template-columns:92px 1fr;gap:14px;padding:14px 0;border-top:1px solid #e4e4e7}.ai-list li:first-child{border-top:0}",
    ".ai-list time,.ai-list .when{font-size:15px;line-height:1.4;color:#5f6066}.ai-list b{display:block;font-size:17px;font-weight:600;line-height:1.3}.ai-list small{display:block;margin-top:3px;font-size:15px;line-height:1.4;color:#5f6066}.ai-list .is-now b::after{content:\"You are here\";margin-left:8px;font-size:13px;color:var(--red,#C0272D);white-space:nowrap}",
    ".ai-do{list-style:none;margin-top:20px!important}.ai-do li{padding:18px 0;border-top:1px solid #e4e4e7}.ai-do li:first-child{border-top:0;padding-top:0}.ai-do b{display:block;font-size:18px;font-weight:650;letter-spacing:-.01em}.ai-do p{margin-top:4px;font-size:16px;line-height:1.45;color:#3d3e43}",
    ".ai-do button,.ai-link{min-height:44px;margin-top:8px;padding:0 18px;border:0;border-radius:999px;background:#efeff1;color:var(--ink,#141416);font:600 15px/1.2 var(--sans,system-ui,sans-serif);cursor:pointer}.ai-do .ok{display:inline-block;margin-top:8px;font-size:15px;font-weight:600;color:#1c6a3a}",
    ".ai-links{display:flex;flex-wrap:wrap;gap:8px;margin-top:20px}",
    "@media(prefers-reduced-motion:no-preference){.ai-in>*{animation:ai-in .45s calc(var(--n,0)*50ms) cubic-bezier(.2,.7,.2,1) both}.ai-in>:nth-child(2){--n:1}.ai-in>:nth-child(3){--n:2}.ai-in>:nth-child(n+4){--n:3}@keyframes ai-in{from{opacity:0;transform:translateY(10px)}}}",
    "@media(min-width:760px){.ai-t{font-size:46px}.ai-in{padding-top:44px}}",
    "#aiPrint{display:none}@media print{html,body{height:auto!important;overflow:visible!important;background:#fff!important}body.ai-printing>*:not(#aiPrint){display:none!important}body.ai-printing #aiPrint{display:block;position:static;color:#141416;font-family:-apple-system,'Helvetica Neue',Arial,sans-serif}#aiPrint .ai-ch{padding:0 0 26px;margin:0 0 26px;border-bottom:1px solid #dcdce0}#aiPrint .ai-t{font-size:26px;break-after:avoid}#aiPrint :is(li,dl>div,.ai-q,.ai-face){break-inside:avoid}#aiPrint :is(button,.ok,.ai-links){display:none}#aiPrint .ai-k{break-after:avoid}#aiPrint *{animation:none!important}@page{margin:16mm}}"
  ].join("");

  var PHASE = {
    base: "Build the aerobic foundation.", build: "Raise the training load step by step.", specific: "Train for the demands of your race.",
    peak: "Sharpen and hold fitness.", taper: "Reduce the load and arrive fresh.", recovery: "Absorb the work and restore energy.",
    maintenance: "Hold fitness with less stress.", "return": "Return to training with care."
  };
  var SOURCE = { measured: "From your training data", estimated: "Estimated by Athlevo", ai: "Drafted with AI, reviewed by your coach" };

  function esc(v) { return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function date(v, o) {
    var d = new Date(String(v || "").slice(0, 10) + "T00:00:00Z");
    return isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-US", Object.assign({ timeZone: "UTC", month: "short", day: "numeric" }, o || {}));
  }
  function daysTo(a, b) { return Math.round((Date.parse(b) - Date.parse(a)) / 86400000); }
  function range(r, unit) { return !r || r.min == null || r.max == null ? null : (r.min === r.max ? r.min : r.min + " to " + r.max) + (unit ? " " + unit : ""); }
  function who(name, photo) {
    try { return root.AthlevoAthleteMode.identityOf(name, photo); } catch (e) { var f = String(name || "Your coach").replace(/^coach\s+/i, "").split(/\s+/)[0]; return { label: "Coach " + f, first: f, photo: photo || null, initials: f.slice(0, 1).toUpperCase() }; }
  }
  function sectionOf(a, key) { return ((a && a.sections) || []).filter(function (s) { return s.key === key; })[0] || { items: [] }; }
  function known(a, key) { return (sectionOf(a, key).items || []).filter(function (i) { return i.label !== "unavailable"; }); }
  function head(k, t, lead) { return '<p class="ai-k">' + esc(k) + '</p><h2 class="ai-t">' + esc(t) + "</h2>" + (lead ? '<p class="ai-lead">' + esc(lead) + "</p>" : ""); }
  function facts(list) {
    list = list.filter(function (f) { return f[1] != null && f[1] !== ""; });
    return list.length ? '<dl class="ai-facts">' + list.map(function (f) { return "<div><dt>" + esc(f[0]) + "</dt><dd>" + esc(f[1]) + (f[2] ? " <small>" + esc(f[2]) + "</small>" : "") + "</dd></div>"; }).join("") + "</dl>" : "";
  }
  // The coach's own words stand alone; anything measured, estimated or drafted by AI says so.
  function paras(items) {
    return items.filter(function (i) { return i.kind === "text"; }).map(function (i) { return '<p class="ai-p">' + esc(i.text) + (SOURCE[i.label] ? '<span class="ai-src">' + SOURCE[i.label] + "</span>" : "") + "</p>"; }).join("");
  }
  function stats(items) { return items.filter(function (i) { return i.kind === "stat"; }).map(function (i) { return [i.name, i.value, i.unit]; }); }

  function chapters(payload) {
    var a = (payload && payload.assessment) || null, p = (payload && payload.intro) || {}, out = [], today = p.today || new Date().toISOString().slice(0, 10);
    var e = (a && a.engine) || {}, c = p.coach || (a && a.coach_name ? { name: a.coach_name } : null), coach = c ? who(c.name, c.photo) : null;
    function add(key, name, html) { out.push({ key: key, name: name, html: html }); }

    /* the coach */
    var message = known(a, "message");
    if (coach) add("coach", "Your coach",
      (coach.photo ? '<img class="ai-face" src="' + esc(coach.photo) + '" alt="">' : '<div class="ai-face" aria-hidden="true">' + esc(coach.initials) + "</div>") +
      head("Welcome" + (p.first_name ? ", " + p.first_name : ""), coach.label + " is your coach", "Your training is planned and reviewed by a real person. This short introduction shows where you are starting, where you are going, and how you will get there together.") +
      message.map(function (m) { return '<blockquote class="ai-q">' + esc(m.text) + "</blockquote>"; }).join(""));

    /* the goal: the athlete's own words, then what the coach wrote down */
    var talk = known(a, "background").filter(function (i) { return i.label === "coach"; });
    var goal = p.race || p.goal;
    if (goal || talk.length) add("goal", "Your goal", head("Your goal", goal || "What we are training for", p.race && p.goal && p.goal !== p.race ? p.goal : "") +
      facts([["Race day", p.race_date ? date(p.race_date, { year: "numeric" }) : null], ["Time to prepare", p.race_date ? (function (d) { return d >= 14 ? Math.floor(d / 7) + " weeks" : d + (d === 1 ? " day" : " days"); })(daysTo(today, p.race_date)) : null], ["Target time", p.target_time]]) + paras(talk));

    /* where they start: measured first, then what they told us */
    var base = stats(known(a, "load")).concat(stats(known(a, "endurance").filter(function (i) { return i.label === "measured"; }))).slice(0, 6);
    var score = a && a.score && a.score.status === "valid" ? a.score : null, history = known(a, "history");
    var told = base.length ? [] : [["Weekly distance", p.weekly_distance, /^\d+(\.\d+)?$/.test(p.weekly_distance || "") ? "km" : null], ["Running experience", p.experience_years, p.experience_years ? (p.experience_years === "1" ? "year" : "years") : null]];
    if (base.length || score || told.some(function (f) { return f[1]; })) add("baseline", "Your starting point",
      head("Your starting point", base.length ? "This is where you begin" : "What you told us", base.length ? "Every improvement from here is measured against these numbers." : "Your picture gets sharper as your workouts come in.") +
      facts(base.concat(told)) + (score ? facts([["Athlevo Score", score.overall, "of 100"]]) + '<span class="ai-src">Estimated by Athlevo from your training</span>' : "") + (stats(history).length ? '<h3 class="ai-h">Races</h3>' + facts(stats(history)) : ""));

    if (!a) {
      add("pending", "Your assessment", head("Your assessment", coach ? coach.label + " is getting to know you" : "Your coach is getting to know you", "Your personal assessment is not published yet. It will cover your strengths, what to develop, the training approach and your milestones.") +
        '<p class="ai-p">You will find it here and on Home when it is ready. To help, connect your training data and tell your coach about injuries, your schedule and what this goal means to you.</p>');
    } else {
      var seen = known(a, "strengths").concat(known(a, "fitness").filter(function (i) { return i.kind === "text" && i.label === "coach"; }));
      if (seen.length) add("strengths", "What your coach sees", head("Coach's assessment", "Your strengths, and where you can grow") + paras(seen) + facts(stats(seen)));
      var plan = known(a, "strategy"), ph = e.phase && e.phase.value ? e.phase : null, runs = range(e.runs_per_week), km = range(e.weekly_km, "km");
      if (plan.length || ph || runs) add("approach", "Your approach", head("Your training approach", ph ? "We start with " + (ph.value === "return" ? "a return to training" : "the " + String(ph.label).toLowerCase() + " phase") : "How you will train", ph ? PHASE[ph.value] : "") +
        paras(plan.concat(known(a, "phase"))) + facts([["Runs a week", runs], ["Weekly distance", km], ["Strength a week", range(e.strength_sessions)], ["Long run", e.long_run_km, "km"]]) + paras(known(a, "workload")));
    }

    /* the road ahead: the season in the plan, then the coach's milestones */
    var ahead = (p.phases || []).filter(function (x) { return x.state !== "completed"; }), marks = e.milestones || [];
    if (ahead.length || marks.length) add("roadmap", "Your roadmap", head("Your roadmap", p.race_date ? "The road to " + (p.race || "race day") : "The road ahead", "Your coach adjusts it as you progress.") +
      (ahead.length ? '<ol class="ai-list">' + ahead.map(function (x) { return "<li" + (x.state === "current" ? ' class="is-now"' : "") + '><span class="when">' + esc(date(x.starts_on)) + "<br>" + x.weeks + (x.weeks === 1 ? " week" : " weeks") + "</span><div><b>" + esc(x.name) + "</b>" + (x.focus ? "<small>" + esc(x.focus) + "</small>" : "") + "</div></li>"; }).join("") + (p.race_date ? '<li><span class="when">' + esc(date(p.race_date)) + "</span><div><b>" + esc(p.race || "Race day") + "</b></div></li>" : "") + "</ol>" : "") +
      (marks.length ? (ahead.length ? '<h3 class="ai-h">Milestones</h3>' : "") + '<ol class="ai-list">' + marks.map(function (m) { return '<li><span class="when">' + esc(m.target_date ? date(m.target_date) : "Milestone") + "</span><div><b>" + esc(m.text) + "</b></div></li>"; }).join("") + "</ol>" : ""));

    /* the first week */
    var week = p.week || [], aims = known(a, "first_week");
    if (week.length || aims.length) add("week", "Your first week", head(p.is_new ? "Your first week" : "Your next week", week.length ? (week.length === 1 ? "One workout" : week.length + " workouts") + ", starting " + date(week[0].date, { weekday: "long", month: undefined, day: undefined }) : "What the first week is for") + paras(aims) +
      (week.length ? '<ol class="ai-list">' + week.map(function (w) { return '<li><time datetime="' + esc(w.date) + '">' + esc(date(w.date, { weekday: "short" })) + "</time><div><b>" + esc(w.title) + "</b>" + (w.purpose ? "<small>" + esc(w.purpose) + "</small>" : "") + "</div></li>"; }).join("") + "</ol>" : ""));

    /* how it works: four things, each one tap away, ticked when it has really happened */
    var s = p.steps || {}, standalone = false;
    try { standalone = root.matchMedia("(display-mode: standalone)").matches || root.navigator.standalone === true; } catch (x) {}
    function todo(done, doneText, act, label) { return done ? '<span class="ok">' + doneText + "</span>" : '<button type="button" data-ai="' + act + '">' + label + "</button>"; }
    add("how", "How it works", head("How it works", "Four things to know") + '<ol class="ai-do">' +
      "<li><b>Keep Athlevo on your phone</b><p>Open athlevo.org in Safari on iPhone or Chrome on Android, then add it to your Home Screen.</p>" + todo(standalone, "Installed", "install", "Show me how") + "</li>" +
      "<li><b>Connect your training data</b><p>Your watch can send workouts automatically. No watch? You can still report every workout yourself.</p>" + todo(s.receiving, "Workouts are arriving", "connect", "Connect") + "</li>" +
      "<li><b>Report every workout</b><p>Open the workout, tap <b style=\"display:inline;font-size:inherit\">Mark done</b>, then add how it felt and any pain. If you could not do it, tap <b style=\"display:inline;font-size:inherit\">Skip</b> and say why. Rest days and honest skips are part of good training.</p>" + (s.reported ? '<span class="ok">First report sent</span>' : "") + "</li>" +
      "<li><b>Talk to your coach</b><p>Tell " + esc(coach ? coach.label : "your coach") + " about pain, travel, a busy week or anything that changes your training.</p>" + todo(s.messaged, "You have said hello", "message", "Send a message") + "</li></ol>" +
      '<div class="ai-links">' + (a ? '<button type="button" class="ai-link" data-ai="report">Read the full assessment</button>' : "") + '<button type="button" class="ai-link" data-ai="pdf">Save as PDF</button></div>');
    return out;
  }

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var el = document.createElement("style"); el.id = STYLE_ID; el.textContent = CSS; document.head.appendChild(el);
  }

  // The same chapters as one document, through the phone's or computer's own "Save as PDF".
  function print(payload) {
    ensureStyle();
    var old = document.getElementById("aiPrint"); if (old) old.remove();
    var el = document.createElement("div"); el.id = "aiPrint";
    el.innerHTML = chapters(payload).map(function (c) { return '<section class="ai-ch">' + c.html + "</section>"; }).join("");
    document.body.appendChild(el);
    document.body.classList.add("ai-printing");
    var title = document.title, done = function () { document.title = title; document.body.classList.remove("ai-printing"); el.remove(); root.removeEventListener("afterprint", done); };
    document.title = "Athlevo coaching introduction";
    root.addEventListener("afterprint", done);
    // The coach's photo has to be there before the page is drawn, but it never holds the PDF back.
    var img = el.querySelector("img"), go = function () { if (go) { go = null; root.print(); } };
    if (!img || (img.complete && img.naturalWidth)) return go();
    var run = go; img.onload = img.onerror = run; setTimeout(function () { if (go) run(); }, 1500);
  }

  function open(payload, opts) {
    opts = opts || {}; ensureStyle();
    var list = chapters(payload), at = Math.max(0, Math.min(list.length - 1, Number(opts.step) || 0)), back = document.activeElement;
    var el = document.createElement("div");
    el.className = "ai"; el.id = "athleteIntro"; el.setAttribute("role", "dialog"); el.setAttribute("aria-modal", "true"); el.setAttribute("aria-label", "Your coaching introduction");
    function draw(focus) {
      var last = at === list.length - 1;
      el.innerHTML = '<div class="ai-top"><div class="ai-bar" role="img" aria-label="Step ' + (at + 1) + " of " + list.length + '">' + list.map(function (c, i) { return '<i class="' + (i < at ? "on" : i === at ? "now" : "") + '"></i>'; }).join("") + '</div><button type="button" class="ai-x" data-ai="close" aria-label="Close">×</button></div>' +
        '<div class="ai-page"><div class="ai-in" tabindex="-1">' + list[at].html + "</div></div>" +
        '<div class="ai-foot">' + (at ? '<button type="button" class="ai-btn" data-ai="back">Back</button>' : "") + '<button type="button" class="ai-btn ai-btn--go" data-ai="' + (last ? "finish" : "next") + '">' + (last ? "Start training" : at ? "Next" : "Begin") + "</button></div>";
      if (focus !== false) el.querySelector(".ai-in").focus({ preventScroll: true });
      if (opts.onStep) opts.onStep(at, list[at].key);
    }
    function close(finished) {
      document.removeEventListener("keydown", keys); el.remove();
      if (back && back.focus) try { back.focus({ preventScroll: true }); } catch (e) {}
      if (finished ? opts.onFinish : opts.onClose) (finished ? opts.onFinish : opts.onClose)();
    }
    function keys(ev) {
      if (!el.isConnected) return;
      if (ev.key === "Escape") close(false);
      else if (ev.key === "Tab") {
        var f = [].slice.call(el.querySelectorAll("button")), first = f[0], end = f[f.length - 1];
        if (ev.shiftKey && (document.activeElement === first || !f.includes(document.activeElement))) { ev.preventDefault(); end.focus(); }
        else if (!ev.shiftKey && document.activeElement === end) { ev.preventDefault(); first.focus(); }
      }
    }
    el.addEventListener("click", function (ev) {
      var b = ev.target.closest("[data-ai]"), act = b && b.getAttribute("data-ai");
      if (!act) return;
      if (act === "next") { at = Math.min(list.length - 1, at + 1); draw(); }
      else if (act === "back") { at = Math.max(0, at - 1); draw(); }
      else if (act === "close") close(false);
      else if (act === "finish") close(true);
      else if (act === "pdf") print(payload);
      else if (act === "report") { if (opts.openReport) opts.openReport(); }
      else {
        close(false);
        if (act === "install" && root.athlevoInstall) root.athlevoInstall();
        if (act === "connect" && root.AthlevoConnect) root.AthlevoConnect.start();
        if (act === "message") { var tab = document.querySelector('#tabbar .tab[data-screen="screen-coachai"]'); if (tab && root.go) root.go(tab); }
      }
    });
    document.addEventListener("keydown", keys);
    document.body.appendChild(el);
    draw();
    return el;
  }

  root.AthlevoAthleteIntro = { chapters: chapters, open: open, print: print };
})(typeof window !== "undefined" ? window : globalThis);
