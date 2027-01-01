/*
 * ═════════════════════════════════════════════
 *  Athlevo — The app tour
 * ═════════════════════════════════════════════
 *
 *  A short walk through the real app: it dims the screen, points at the real button and, where it matters, lets
 *  the athlete press it. The practice report uses the real report sheet, which sends nothing in practice.
 *
 *  Nothing of the athlete's is changed: no workout, report, message or setting. The Coach and You tabs are shown,
 *  not opened, because opening Coach marks the coach's messages as read. Only the step reached and that the tour
 *  was finished are remembered, on this device, per account.
 *
 *    AthlevoAppTour.steps({ coached, first })   pure: [{ key, title, text, ... }]
 *    AthlevoAppTour.start({ fromStart, onClose })
 */
(function (root) {
  "use strict";

  var STYLE_ID = "athlevo-app-tour-css", PRACTICE_ID = "practice";
  var CSS = [
    ".tour{position:fixed;inset:0;z-index:1350;pointer-events:none;font-family:var(--sans,system-ui,sans-serif);color:var(--ink,#141416)}.tour[hidden]{display:none}.tour *{box-sizing:border-box}",
    ".tour-block,.tour-card{pointer-events:auto}.tour-block{position:fixed;touch-action:none}.tour-hole{position:fixed;border-radius:16px;pointer-events:none;box-shadow:0 0 0 2px #fff,0 0 0 200vmax rgba(12,12,14,.62)}.tour-hole.is-none{width:0!important;height:0!important;box-shadow:0 0 0 200vmax rgba(12,12,14,.62)}",
    ".tour-card{position:fixed;left:50%;width:min(420px,calc(100vw - 32px));max-height:calc(100dvh - 32px);overflow:auto;transform:translateX(-50%);padding:20px;border-radius:20px;background:#fff;box-shadow:0 12px 40px rgba(0,0,0,.24);outline:none}",
    ".tour-n{margin:0;font-size:14px;color:#5f6066}.tour-card h2{margin:4px 0 0;font:500 24px/1.15 var(--serif,Georgia,serif);letter-spacing:-.02em;text-wrap:balance}.tour-card p.tour-p{margin:8px 0 0;font-size:16px;line-height:1.45;color:#3d3e43}",
    ".tour-row{display:flex;gap:8px;margin-top:16px}.tour-row button{flex:1 1 0;min-height:48px;padding:0 14px;border:0;border-radius:999px;background:#efeff1;color:inherit;font:600 16px/1.2 var(--sans,system-ui,sans-serif);cursor:pointer}.tour-row .go{flex-grow:2;background:var(--ink,#141416);color:#fff}",
    ".tour.is-moving .tour-row{opacity:.5}.tour-end{display:block;min-height:44px;margin:4px auto -8px;padding:0 16px;border:0;background:none;color:#5f6066;font:500 15px/1.2 var(--sans,system-ui,sans-serif);cursor:pointer}",
    "@media(prefers-reduced-motion:no-preference){.tour-hole{transition:left .25s,top .25s,width .25s,height .25s}.tour-card{animation:tour-in .25s ease-out both}@keyframes tour-in{from{opacity:0}}}"
  ].join("");

  function tabOf(screen) { return '#tabbar .tab[data-screen="' + screen + '"]'; }
  // On a computer the same tabs are in the side menu.
  function tabs(screen) { return [tabOf(screen), '.coach-menu-action[data-screen="' + screen + '"]']; }

  /*
   * One idea per step. `at` lists where to point, first match wins; with none on screen the card stands alone.
   * `press` means the athlete presses the real button to go on. `screen` is the tab the step happens on.
   */
  function steps(o) {
    var coached = Boolean(o && o.coached), first = (o && o.first) || "your coach", list = [
      { key: "welcome", screen: "screen-today", title: "See how Athlevo works", text: "A short tour on your own screens. Nothing you do in it is saved" + (coached ? " or sent to your coach." : "."), go: "Start" },
      { key: "home", screen: "screen-today", at: ["#homeTodayWorkouts"], title: "Start each day here", text: "Home shows the workout for today. Tap it to read every step before you train.", none: "Home shows the workout for today. When there is one, tap it to read every step before you train." },
      { key: "open_calendar", screen: "screen-today", at: tabs("screen-train"), press: true, title: "Open your calendar", text: "Tap Calendar.", none: "Calendar holds every workout, past and planned." },
      { key: "week", screen: "screen-train", at: ["#trainCalendar"], title: "Your week at a glance", text: "Tap a day to see its workout. Use the arrows to look at other weeks." },
      { key: "day", screen: "screen-train", at: ["#trainDayPanel .af-wk-actions", "#trainDayPanel"], title: "Report from the day itself", text: "After a workout, tap Mark done. If you could not do it, tap Skip and say why. On a day without a workout, tap I trained this day." },
      { key: "practice", screen: "screen-train", title: "Try a report", text: "This is the real report form with a made-up workout. Fill in what you like. It is not saved" + (coached ? " or sent." : "."), go: "Open practice report", practice: true, skip: "Skip practice" }
    ];
    if (coached) list.push({ key: "coach", screen: "screen-train", at: tabs("screen-coachai"), title: "Talk to " + first, text: "Write here about pain, travel, a busy week or anything that changes your training. A dot means a new message." });
    list.push(
      { key: "you", screen: "screen-train", at: tabs("screen-trends"), title: "See your progress", text: "You holds your progress and your settings. You can take this tour again from the settings." },
      { key: "done", screen: "screen-today", title: "You are ready", text: coached ? "Do the workout, then report it. That is how " + first + " knows what to change." : "Do the workout, then report it. That is how your plan keeps up with you.", go: "Finish" }
    );
    return list;
  }

  var el = null, state = null, starting = false;

  function userKey() {
    try { var k = Object.keys(root.localStorage).filter(function (x) { return /^sb-.*-auth-token$/.test(x); })[0], v = k && JSON.parse(root.localStorage.getItem(k)); return (v && v.user && v.user.id) || "me"; } catch (e) { return "me"; }
  }
  function memory(name, value) {
    var key = "athlevo.tour." + name + "." + userKey();
    try { if (value === undefined) return root.localStorage.getItem(key); root.localStorage.setItem(key, value); } catch (e) {}
    return null;
  }
  function track(name, props) { try { root.AthlevoProductAnalytics.trackAthlevoEvent(name, props); } catch (e) {} }
  function mode() {
    var A = root.AthlevoAthleteMode, coached = false, first = null;
    try { coached = Boolean(A && A.isManaged && A.isManaged()); } catch (e) {}
    if (coached) { var t = document.querySelector(".am-human-coach-title strong"); first = (t && t.textContent.trim()) || null; }
    return { coached: coached, first: first };
  }

  function visible(node) {
    if (!node || node.closest("[hidden]")) return null;
    var r = node.getBoundingClientRect();
    return r.width > 8 && r.height > 8 && r.right > 8 && r.left < root.innerWidth - 8 ? r : null;
  }
  function target() {
    var at = state.list[state.i].at || [];
    for (var i = 0; i < at.length; i += 1) { var n = document.querySelector(at[i]); if (visible(n)) return n; }
    return null;
  }
  function sheetOpen() { var m = document.getElementById("feedbackModal"); return Boolean(m && (m.firstElementChild || m.classList.contains("show") || (root.AthlevoSheet && root.AthlevoSheet.isOpen(m)))); }
  function activeScreen() { var s = document.querySelector(".screen.active"); return s && s.id; }

  // Follows the real button while the page scrolls, loads or turns.
  function place() {
    if (!el) return;
    var s = state.list[state.i], node = target(), W = root.innerWidth, H = root.innerHeight, pad = 6, hole = el.querySelector(".tour-hole"), card = el.querySelector(".tour-card"), b = el.querySelectorAll(".tour-block");
    var r = node && node.getBoundingClientRect(), box = null;
    if (r) { var x = Math.max(4, r.left - pad), y = Math.max(4, r.top - pad); box = { x: x, y: y, w: Math.min(W - 4, r.right + pad) - x, h: Math.min(H - 4, r.bottom + pad) - y }; if (box.h < 20 || box.w < 20) box = null; }
    hole.classList.toggle("is-none", !box);
    var ch = card.offsetHeight, top;
    if (box) {
      // A tall target is cut so that the card always has room next to it.
      if (!s.press) box.h = Math.min(box.h, Math.max(60, H - ch - 40 - box.y > 60 ? H - ch - 40 - box.y : box.h));
      top = box.y + box.h + 12 + ch <= H - 8 ? box.y + box.h + 12 : Math.max(8, box.y - ch - 12);
      hole.style.left = box.x + "px"; hole.style.top = box.y + "px"; hole.style.width = box.w + "px"; hole.style.height = box.h + "px";
    } else { top = Math.max(8, (H - ch) / 2); hole.style.left = W / 2 + "px"; hole.style.top = H / 2 + "px"; }
    card.style.top = top + "px";
    // Everything is covered, except the one button this step asks for.
    var open = s.press && box, q = open ? [[0, 0, W, box.y], [0, box.y + box.h, W, H], [0, box.y, box.x, box.h], [box.x + box.w, box.y, W, box.h]] : [[0, 0, W, H], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
    q.forEach(function (v, i) { b[i].style.cssText = "left:" + v[0] + "px;top:" + v[1] + "px;width:" + Math.max(0, v[2]) + "px;height:" + Math.max(0, v[3]) + "px"; });
  }

  function draw() {
    var s = state.list[state.i], node = target(), n = state.list.length, card = el.querySelector(".tour-card"), alone = s.at && !node;
    var press = s.press && node;
    card.innerHTML = '<p class="tour-n">' + (state.i + 1) + " of " + n + '</p><h2 id="tourTitle"></h2><p class="tour-p" id="tourText"></p><div class="tour-row">' +
      (state.i ? '<button type="button" data-tour="back">Back</button>' : "") +
      (press ? "" : '<button type="button" class="go" data-tour="' + (s.practice ? "practice" : "next") + '"></button>') + "</div>" +
      (s.practice ? '<button type="button" class="tour-end" data-tour="next">' + s.skip + "</button>" : state.i < n - 1 ? '<button type="button" class="tour-end" data-tour="close">' + (state.i ? "End tour" : "Not now") + "</button>" : "");
    card.querySelector("h2").textContent = s.title;
    card.querySelector(".tour-p").textContent = alone && s.none ? s.none : s.text;
    var go = card.querySelector(".go"); if (go) go.textContent = s.go || "Next";
    el.setAttribute("aria-modal", press ? "false" : "true");
    place();
    card.focus({ preventScroll: true });
  }

  async function show(i) {
    var mine = ++state.turn;
    unpad();
    state.i = Math.max(0, Math.min(state.list.length - 1, i));
    var s = state.list[state.i], tab = document.querySelector(tabOf(s.screen));
    memory("step", String(state.i));
    if (activeScreen() !== s.screen && tab && typeof root.go === "function") {
      el.classList.add("is-moving");
      try { await Promise.race([root.go(tab), new Promise(function (r) { setTimeout(r, 2500); })]); } catch (e) {}
      if (!el || mine !== state.turn) return;
      el.classList.remove("is-moving");
    }
    var node = target();
    var inPage = node && node.closest(".screen");
    if (inPage) { try { node.scrollIntoView({ block: "center" }); } catch (e) {} }
    draw();
    // A small phone: move the page so that the card does not cover what it points at.
    if (inPage) {
      var card = el.querySelector(".tour-card"), under = function () { var r = node.getBoundingClientRect(), c = card.getBoundingClientRect(); return c.top < r.top && c.bottom > r.top ? { up: c.bottom + 18 - r.top, down: r.top - 40 } : null; };
      var u = under(); if (u) { inPage.scrollTop -= u.up; place(); }
      // No room above it: the page gets some space below for as long as this step shows.
      u = under(); if (u) { state.padded = inPage; inPage.style.paddingBottom = "80vh"; inPage.scrollTop += u.down; place(); }
    }
  }

  function unpad() { if (state.padded) { state.padded.style.paddingBottom = ""; state.padded = null; } }

  function practice() {
    if (typeof root.openFeedbackSheet !== "function") { show(state.i + 1); return; }
    var next = state.i + 1, sent = false, d = new Date(), day = d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2);
    root.openFeedbackSheet({ id: PRACTICE_ID, practice: true, title: "Practice: Easy run", session_date: day, onPractice: function () { sent = true; } }, "complete", null);
    if (!sheetOpen()) { show(next); return; }
    el.hidden = true;
    state.watch = setInterval(function () {
      if (sheetOpen()) return;
      clearInterval(state.watch); if (!el) return;
      el.hidden = false; track("app_tour_practice", { sent: sent });
      show(sent ? next : state.i);
    }, 200);
  }

  function close(finished) {
    if (!el) return;
    clearInterval(state.timer); clearInterval(state.watch); unpad();
    document.removeEventListener("keydown", keys, true);
    document.removeEventListener("click", pressed, true);
    root.removeEventListener("athlevo:native-back", phoneBack);
    var done = state.onClose, back = state.back, step = state.list[state.i].key;
    el.remove(); el = null; state = null;
    if (finished) { memory("done", "1"); memory("step", "0"); }
    track(finished ? "app_tour_finished" : "app_tour_closed", { step: step });
    if (back && back.isConnected && back.focus) try { back.focus({ preventScroll: true }); } catch (e) {}
    if (done) done(Boolean(finished));
  }

  function keys(ev) {
    if (!el || el.hidden) return;
    if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); close(false); return; }
    if (ev.key !== "Tab") return;
    var f = [].slice.call(el.querySelectorAll("button")), s = state.list[state.i];
    if (s.press && target()) f.push(target());
    if (!f.length) return;
    var at = f.indexOf(document.activeElement);
    ev.preventDefault(); f[(at + (ev.shiftKey ? -1 : 1) + f.length) % f.length].focus();
  }
  // The Android Back button goes one step back. Before, it closed the app in the middle of the tour.
  function phoneBack(ev) {
    if (!el || el.hidden || ev.defaultPrevented) return;
    ev.preventDefault();
    if (state.i) show(state.i - 1); else close(false);
  }
  // The athlete pressed the real button: it does its own work, the tour only moves on.
  function pressed(ev) {
    if (!el || el.hidden || !state.list[state.i].press) return;
    var node = target();
    if (node && node.contains(ev.target)) { var next = state.i + 1, mine = state.turn; setTimeout(function () { if (el && state.turn === mine) show(next); }, 350); }
  }

  // Whether there is a coach must be known before the first step: wait for it, but never long.
  function start(o) {
    var A = root.AthlevoAthleteMode, wait = A && A.fetchMode ? Promise.resolve().then(function () { return A.fetchMode(); }) : Promise.resolve();
    if (el || starting || !document.getElementById("tabbar")) return false;
    starting = true;
    Promise.race([wait.catch(function () {}), new Promise(function (r) { setTimeout(r, 3000); })]).then(function () { starting = false; begin(o); });
    return true;
  }
  function begin(o) {
    if (el || !document.getElementById("tabbar")) return false;
    o = o || {};
    if (!document.getElementById(STYLE_ID)) { var st = document.createElement("style"); st.id = STYLE_ID; st.textContent = CSS; document.head.appendChild(st); }
    var list = steps(mode()), at = Number(memory("step")) || 0;
    state = { list: list, i: 0, turn: 0, onClose: o.onClose, back: document.activeElement };
    el = document.createElement("div");
    el.className = "tour"; el.id = "appTour"; el.setAttribute("role", "dialog"); el.setAttribute("aria-labelledby", "tourTitle"); el.setAttribute("aria-describedby", "tourText");
    el.innerHTML = '<div class="tour-hole is-none"></div><div class="tour-block"></div><div class="tour-block"></div><div class="tour-block"></div><div class="tour-block"></div><div class="tour-card" tabindex="-1"></div>';
    el.addEventListener("click", function (ev) {
      var b = ev.target.closest("[data-tour]"), act = b && b.getAttribute("data-tour");
      if (!act || (el.classList.contains("is-moving") && act !== "close")) return; // the card still shows the previous step
      if (act === "next") { if (state.i === state.list.length - 1) close(true); else show(state.i + 1); }
      else if (act === "back") show(state.i - 1);
      else if (act === "practice") practice();
      else if (act === "close") close(false);
    });
    document.addEventListener("keydown", keys, true);
    document.addEventListener("click", pressed, true);
    root.addEventListener("athlevo:native-back", phoneBack);
    document.body.appendChild(el);
    state.timer = setInterval(function () { if (el && !el.hidden) place(); }, 250);
    track("app_tour_started", { again: memory("done") === "1" });
    show(o.fromStart || memory("done") === "1" ? 0 : at);
    return true;
  }

  root.AthlevoAppTour = {
    steps: steps, start: start,
    isOpen: function () { return Boolean(el) || starting; },
    isDone: function () { return memory("done") === "1"; },
    isStarted: function () { return Number(memory("step")) > 0; }
  };
})(typeof window !== "undefined" ? window : globalThis);
