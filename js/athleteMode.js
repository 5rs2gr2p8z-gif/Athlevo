/*
 * ══════════════════════════════════════════════════════════════════════
 *  Athlevo — Managed Athlete Mode (client)   ·   window.AthlevoAthleteMode
 * ══════════════════════════════════════════════════════════════════════
 *
 *  The client-side counterpart to /api/providers?action=athlete_*. The browser NEVER decides
 *  the coaching mode — it fetches the authoritative answer from the server and
 *  then configures the UI accordingly.
 *
 *  THREE client states (the security-critical distinction):
 *
 *    self_guided   — ONLY after the server explicitly confirms no active
 *                    assignment. AI plan generation / editing is enabled.
 *    human_coached — ONLY after the server explicitly confirms an active
 *                    assignment. Coach identity is shown; AI controls are gated.
 *    unknown       — loading, network failure, auth failure, 500, migration
 *                    error, or any other verification failure. This is the
 *                    DEFAULT until the server says otherwise.
 *
 *  For unknown mode:
 *    · AI plan generation / AI plan-editing controls are NOT shown.
 *    · Human coach identity is NOT rendered (unverified).
 *    · Coach-owned workout editing is NOT enabled.
 *    · A neutral recoverable notice is shown with a retry action.
 *    · athlete_coaching_mode_resolved is NOT emitted.
 *    · The unknown result is NOT cached as a confirmed mode.
 *
 *  Privacy: no coach email (unless explicitly public), no tokens, no auth
 *  fields ever written to analytics. Only categorical events are fired.
 */

(function () {
  "use strict";

  // ─── Internal state (never exposed raw) ──────────────────────────────
  var _mode = "unknown";  // "self_guided" | "human_coached" | "unknown"
  var _coach = null;      // safe coach profile from server (only when human_coached)
  var _transition = null; // pending transition (if any)
  var _ambiguous = false;
  var _confirmed = false; // true ONLY after a successful authoritative server response
  var _fetching = false;
  var _fetchPromise = null;
  var _cacheKey = null;
  var _lastError = null;  // categorical error reason (never raw message)
  var _reviewedWorkouts = {}; // training_session_id → reviewed_at, from the server ("Coach reviewed")
  var _screenshotsEnabled = false; // optional private workout screenshots (server switch, coached athletes only)
  var _thread = null;
  var _threadLoading = false;
  var _sendInFlight = false;
  var _threadScroll = { top: 0, nearBottom: true };
  var _threadScrollFrame = null;
  var _renderedThreadCount = 0;
  var _seenMessageIds = {};        // ids already drawn: only new ones animate in
  var _seenReady = false;          // false until the first thread render
  var _pollTimer = null;
  var _pendingPhotos = [];   // photos uploaded for the next message: { path, bytes, preview, uploading }
  var REACTIONS = ["👍", "❤️", "🔥", "💪", "😂", "🙏"]; // the same six the server accepts
  var _replyTo = null;       // the message being answered
  var _draft = "";           // typed but not sent: the Coach tab is rebuilt on every visit
  var _actionsFor = null;    // message whose reply / react buttons are showing
  var _liveChannel = null;   // private channel that says "something changed", never what
  var _unreadTimer = null;
  var _unreadCount = 0;
  var _requestGeneration = 0;
  var MODE_STALE_MS = 2 * 60 * 1000;

  // ─── Helpers ─────────────────────────────────────────────────────────
  function sb() { return typeof supabaseClient !== "undefined" ? supabaseClient : null; }
  function analytics() { return window.AthlevoAnalytics || null; }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  async function token() {
    var c = sb();
    if (!c) return null;
    try {
      var r = await c.auth.getSession();
      return (r && r.data && r.data.session && r.data.session.access_token) || null;
    } catch (e) { return null; }
  }

  function track(event, props) {
    var a = analytics();
    if (a && typeof a.track === "function") a.track(event, props || {});
  }

  // ─── Mode fetch (authoritative, server-side) ────────────────────────
  //
  // A confirmed mode requires ALL of:
  //   1. A valid auth token was available
  //   2. The server responded 200
  //   3. The response contained a recognized coaching_mode value
  //
  // Anything else → unknown. Unknown is never cached as confirmed.
  function fetchMode(force) {
    if (_fetchPromise) return _fetchPromise;
    if (_confirmed && !force) return Promise.resolve(_mode);
    _fetching = true;
    _lastError = null;
    var requestGeneration = _requestGeneration;
    var request = (async function () {
      try {
        var t = await token();
        if (requestGeneration !== _requestGeneration) return _mode;
        if (!t) {
          // No token at all: this is an anonymous visitor (or an expired/
          // cleared session), not a verification failure. Anonymous is a
          // distinct, error-free state — it must never render the
          // "couldn't verify your coaching setup" notice, and it must
          // never trigger the authenticated verification branch below.
          _mode = "anonymous";
          _coach = null;
          _transition = null;
          _confirmed = false;
          _lastError = null;
          _cacheKey = Date.now();
          return _mode;
        }
        var resp = await fetch("/api/providers?action=athlete_coaching_mode", {
          headers: { Authorization: "Bearer " + t }
        });
        if (requestGeneration !== _requestGeneration) return _mode;
        if (!resp.ok) {
          // Server rejected: 401/403/500/503/etc. Stay unknown.
          _mode = "unknown";
          _confirmed = false;
          _lastError = resp.status === 401 || resp.status === 403 ? "auth_failed" : "server_error";
          return _mode;
        }
        var data = await resp.json();
        if (requestGeneration !== _requestGeneration) return _mode;
        var serverMode = data.coaching_mode;
        if (serverMode !== "self_guided" && serverMode !== "human_coached") {
          // Unrecognized mode value: do not trust. Stay unknown.
          _mode = "unknown";
          _confirmed = false;
          _lastError = "unrecognized_mode";
          return _mode;
        }
        // ─── Authoritative confirmation ───
        _mode = serverMode;
        _coach = serverMode === "human_coached" ? (data.coach || null) : null;
        _transition = data.transition || null;
        _reviewedWorkouts = {};
    _screenshotsEnabled = false;
        (Array.isArray(data.reviewed_workouts) ? data.reviewed_workouts : []).forEach(function (row) {
          if (row && row.session_id && row.reviewed_at) _reviewedWorkouts[String(row.session_id)] = String(row.reviewed_at);
        });
        _screenshotsEnabled = serverMode === "human_coached" && data.screenshots_enabled === true;
        _ambiguous = !!data.ambiguous;
        _confirmed = true;
        _cacheKey = Date.now();
        _lastError = null;
        track("athlete_coaching_mode_resolved", { coaching_mode: _mode });
        return _mode;
      } catch (e) {
        if (requestGeneration !== _requestGeneration) return _mode;
        // Network failure, JSON parse error, etc. Stay unknown.
        _mode = "unknown";
        _confirmed = false;
        _coach = null;
        _transition = null;
        _lastError = "network";
        return _mode;
      } finally {
        if (_fetchPromise === request) {
          _fetching = false;
          _fetchPromise = null;
        }
      }
    })();
    _fetchPromise = request;
    return _fetchPromise;
  }

  // ─── Public API ──────────────────────────────────────────────────────

  function mode()        { return _mode; }
  function isManaged()   { return _mode === "human_coached"; }
  function isUnknown()   { return _mode === "unknown"; }
  function isAnonymous() { return _mode === "anonymous"; }
  function isConfirmed() { return _confirmed; }
  function coach()       { return _mode === "human_coached" ? _coach : null; }
  function transition()  { return _mode === "human_coached" ? _transition : null; }
  function lastError()   { return _lastError; }

  // ─── Unknown-mode notice ─────────────────────────────────────────────
  // Shows a neutral recoverable notice when mode cannot be verified.
  // Does not expose AI controls or coach identity.
  var _noticeId = "am-unknown-notice";

  function showUnknownNotice() {
    if (_mode !== "unknown") return;
    // Avoid duplicates
    if (document.getElementById(_noticeId)) return;

    var notice = document.createElement("div");
    notice.id = _noticeId;
    notice.style.cssText = "position:fixed;bottom:80px;left:16px;right:16px;z-index:9999;" +
      "padding:14px 16px;background:var(--warning-soft);border:1px solid var(--warning);border-radius:var(--ui-radius-control);" +
      "font-size:var(--fs-body-sm);color:var(--warning);display:flex;align-items:center;gap:var(--s-3);box-shadow:var(--elev-2);";

    var text = document.createElement("span");
    text.style.cssText = "flex:1;";
    text.textContent = "Athlevo couldn’t verify your coaching setup. Refresh and try again.";

    var retryBtn = document.createElement("button");
    retryBtn.textContent = "Retry";
    retryBtn.style.cssText = "min-height:var(--control-height);padding:6px 14px;font-size:var(--fs-body-sm);font-weight:600;border:1px solid var(--warning);" +
      "color:var(--warning);background:transparent;border-radius:var(--r-pill);cursor:pointer;flex-shrink:0;";
    retryBtn.addEventListener("click", function () {
      retryBtn.disabled = true;
      retryBtn.textContent = "Checking…";
      retry().then(function () {
        retryBtn.disabled = false;
        retryBtn.textContent = "Retry";
      });
    });

    notice.appendChild(text);
    notice.appendChild(retryBtn);

    var body = document.body || document.documentElement;
    body.appendChild(notice);
  }

  function hideUnknownNotice() {
    var el = document.getElementById(_noticeId);
    if (el && el.parentNode) el.parentNode.removeChild(el);
  }

  // ─── AI control suppression for unknown mode ─────────────────────────
  // When mode is unknown, hide AI plan-generation and AI plan-editing
  // controls so neither self_guided nor human_coached authority is assumed.
  function suppressAIControls() {
    if (_mode !== "unknown") return;
    var selectors = [
      "[data-action='generate-plan']",
      "[data-action='regenerate-plan']",
      "[data-action='ai-generate']",
      "[data-action='edit']",
      "[data-action='modify']",
      "[data-action='skip']",
      "[data-action='replace']",
      ".plan-generate-btn",
      ".plan-regenerate-btn"
    ];
    selectors.forEach(function (sel) {
      var els = document.querySelectorAll(sel);
      els.forEach(function (el) {
        if (el.disabled && el.getAttribute("data-am-suppressed") !== "true") return;
        if (!el.disabled) el.setAttribute("data-am-suppressed", "true");
        el.disabled = true;
        el.style.opacity = "0.35";
        el.title = "Coaching setup could not be verified";
      });
    });
  }

  // Restore controls that were suppressed (called after successful retry).
  function restoreSuppressedControls() {
    var els = document.querySelectorAll("[data-am-suppressed='true']");
    els.forEach(function (el) {
      el.disabled = false;
      el.style.opacity = "";
      el.title = "";
      el.removeAttribute("data-am-suppressed");
    });
  }

  // ─── Today: authorship labels ────────────────────────────────────────
  // Returns a label string for a session card, or null if no label applies.
  function authorshipLabel(session) {
    if (_mode !== "human_coached") return null;
    if (!session) return null;
    var owner = String(session.owner_type || session.source || "").toLowerCase();
    if (owner === "human_coach" || owner === "coach") {
      var name = (_coach && _coach.display_name) ? _coach.display_name : "your coach";
      return "Prescribed by " + name;
    }
    return null;
  }

  // Injects authorship labels into Today session cards (idempotent).
  function applyTodayLabels() {
    if (_mode !== "human_coached") return;
    var cards = document.querySelectorAll("[data-session-id]");
    cards.forEach(function (card) {
      if (card.querySelector(".am-authorship-label")) return; // already applied
      var ownerType = card.getAttribute("data-owner-type") || card.getAttribute("data-source") || "";
      var label = authorshipLabel({ owner_type: ownerType });
      if (!label) return;
      var el = document.createElement("div");
      el.className = "am-authorship-label";
      el.style.cssText = "font-size:var(--fs-caption);color:var(--text-muted);margin-top:var(--s-1);font-style:italic;";
      el.textContent = label;
      card.insertBefore(el, card.firstChild);
    });
  }

  // ─── Coach tab: authoritative mode surfaces ─────────────────────────
  // Keep the original AI DOM alive (and its listeners intact), but never
  // expose it until the server has confirmed self-guided mode.
  function coachScreen() {
    return document.getElementById("screen-coachai");
  }

  function setAiCoachVisible(visible) {
    var screen = coachScreen();
    if (!screen) return;
    Array.prototype.forEach.call(screen.children, function (child) {
      if (child.classList && child.classList.contains("am-coach-mode-mount")) return;
      child.hidden = !visible;
      if (child.classList) child.classList.toggle("am-ai-surface-hidden", !visible);
      child.setAttribute("aria-hidden", visible ? "false" : "true");
    });
  }

  function removeCoachModeMounts() {
    if (_threadScrollFrame !== null) {
      cancelAnimationFrame(_threadScrollFrame);
      _threadScrollFrame = null;
    }
    document.querySelectorAll("#screen-coachai > .am-coach-mode-mount").forEach(function (el) {
      if (el.parentNode) el.parentNode.removeChild(el);
    });
  }

  function markCoachSurfaceReady(target) {
    var screen = coachScreen();
    if (!screen) return;
    var surfaces = target ? [target] : Array.prototype.filter.call(screen.children, function (child) {
      return !child.hidden && !(child.classList && child.classList.contains("am-coach-mode-mount"));
    });
    surfaces.forEach(function (surface) { surface.classList.remove("am-coach-surface-enter"); });
    var nextFrame = window.requestAnimationFrame || function (callback) { callback(); };
    nextFrame(function () {
      surfaces.forEach(function (surface) { surface.classList.add("am-coach-surface-enter"); });
      setTimeout(function () {
        surfaces.forEach(function (surface) { surface.classList.remove("am-coach-surface-enter"); });
      }, 120);
    });
  }

  function renderUnknownCoachTab() {
    var screen = coachScreen();
    if (!screen) return;
    setAiCoachVisible(false);
    removeCoachModeMounts();
    var mount = document.createElement("div");
    mount.className = "am-coach-mode-mount am-coach-resolving";
    mount.setAttribute("aria-live", "polite");
    if (_lastError) {
      mount.innerHTML = '<div class="am-coach-resolution-error" role="alert">' +
        '<h2>Coach is temporarily unavailable</h2>' +
        '<p>Athlevo couldn’t verify your coaching setup. Your coaching access remains protected.</p>' +
        '<button type="button" data-am-coach-retry>Try again</button></div>';
      var retryButton = mount.querySelector("[data-am-coach-retry]");
      if (retryButton) retryButton.addEventListener("click", function () { retry(); });
    } else {
      mount.setAttribute("aria-label", "Loading Coach");
      mount.innerHTML = '<div class="am-coach-resolving-head" aria-hidden="true">' +
          '<span class="skel skel-circle"></span><span class="am-coach-resolving-copy">' +
            '<i class="skel"></i><i class="skel"></i></span></div>' +
        '<div class="am-coach-resolving-thread" aria-hidden="true">' +
          '<div class="skel am-coach-context-skeleton"></div>' +
          '<div class="skel am-coach-message-skeleton is-wide"></div>' +
          '<div class="skel am-coach-message-skeleton is-athlete"></div>' +
          '<div class="skel am-coach-message-skeleton"></div></div>' +
        '<div class="skel am-coach-resolving-composer" aria-hidden="true"></div>';
    }
    screen.appendChild(mount);
  }

  function coachLedApp() { return window.ATHLEVO_COACH_LED === true; }

  /*
   * Coach-led app (js/appMode.js): an athlete with no assigned coach does not
   * get the AI chat. Athlevo is free, so the Coach tab shows a plain note and
   * no upgrade offer.
   */
  function renderNoCoachTab() {
    var screen = coachScreen();
    if (!screen) return;
    setAiCoachVisible(false);
    removeCoachModeMounts();
    var mount = document.createElement("div");
    mount.className = "am-coach-mode-mount am-no-coach";
    mount.setAttribute("data-no-coach", "");
    // Athlevo is free: no upgrade offer here, just a plain note.
    mount.innerHTML =
      '<h1 class="am-no-coach-title">Your coach</h1>' +
      '<p class="am-no-coach-body">When an Athlevo coach is working with you, your messages with them will appear here.</p>';
    screen.appendChild(mount);
    markCoachSurfaceReady(mount);
  }

  function restoreSelfGuidedCoachTab() {
    if (coachLedApp()) { renderNoCoachTab(); return; }
    removeCoachModeMounts();
    setAiCoachVisible(true);
    markCoachSurfaceReady();
  }

  function clearAiCoachDom() {
    var screen = coachScreen();
    if (!screen) return;
    screen.classList.remove("coach-is-active");
    screen.classList.add("coach-is-empty");
    var chatlog = document.getElementById("chatlog");
    if (chatlog) chatlog.querySelectorAll(".msg").forEach(function (el) { el.remove(); });
    var empty = document.getElementById("coachEmptyState");
    if (empty) empty.hidden = false;
    var input = document.getElementById("chatInput");
    if (input) input.value = "";
    var chips = document.getElementById("chips");
    if (chips) {
      chips.innerHTML = "";
      chips.dataset.hasSuggestions = "false";
    }
  }

  function humanMessageTime(value) {
    var date = value ? new Date(value) : null;
    if (!date || Number.isNaN(date.getTime())) return "";
    return date.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }

  function humanClock(value) {
    var date = value ? new Date(value) : null;
    if (!date || Number.isNaN(date.getTime())) return "";
    return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }

  function humanDayKey(value) {
    var date = value ? new Date(value) : null;
    return date && !Number.isNaN(date.getTime()) ? date.toDateString() : "";
  }

  function humanDayLabel(value) {
    var date = new Date(value);
    var today = new Date();
    var yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
    if (date.toDateString() === today.toDateString()) return "Today";
    if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
    var sameYear = date.getFullYear() === today.getFullYear();
    return date.toLocaleDateString([], sameYear
      ? { month: "long", day: "numeric" }
      : { month: "long", day: "numeric", year: "numeric" });
  }

  function markMessagesSeen(messages) {
    (messages || []).forEach(function (message) {
      if (message && message.id) _seenMessageIds[message.id] = true;
    });
  }

  function resetMessageAnimationState() {
    _seenMessageIds = {};
    _seenReady = false;
  }

  function humanThreadNearBottom(log) {
    return !log || log.scrollHeight - log.clientHeight - log.scrollTop < 96;
  }

  function syncHumanJumpLatest(log) {
    var button = document.getElementById("amHumanCoachLatest");
    if (button) button.hidden = humanThreadNearBottom(log);
  }

  function scrollHumanThreadToLatest(options) {
    var log = document.getElementById("amHumanCoachThread");
    if (!log) return;
    options = options || {};
    var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (typeof log.scrollTo === "function") {
      log.scrollTo({ top: log.scrollHeight, behavior: options.immediate || reduce ? "auto" : "smooth" });
    } else {
      log.scrollTop = log.scrollHeight;
    }
    _threadScroll.top = log.scrollHeight;
    _threadScroll.nearBottom = true;
    syncHumanJumpLatest(log);
  }

  /*
   * Who the athlete's coach is, for the Coach tab. A coach whose name did not
   * arrive is "Your coach" without a photo: never another coach's name. A photo is shown
   * only when we know whose it is (a profile photo URL, or one of the three
   * Athlevo coaches by first name); otherwise initials.
   */
  var COACH_PHOTOS = {
    dean: "assets/store/coach-dean-chat.jpg",
    christian: "assets/store/christian-640.webp",
    ian: "assets/store/christian-640.webp",
    louie: "assets/store/louie-640.webp"
  };

  function coachIdentity() { return identityOf(_coach && _coach.display_name, _coach && _coach.photo_url); }
  function identityOf(name, url) {
    var raw = name ? String(name).trim() : "";
    raw = raw.replace(/^coach(\s+|$)/i, "");
    if (!raw || /^your\s+coach$/i.test(raw)) return { label: "Your coach", first: "Your coach", photo: null, initials: "C" };
    var first = raw.split(/\s+/)[0];
    var photo = typeof url === "string" && /^https:\/\//.test(url)
      ? url
      : COACH_PHOTOS[first.toLowerCase()] || null;
    return { label: "Coach " + first, first: first, photo: photo, initials: first.slice(0, 1).toUpperCase() };
  }

  function coachAvatarHtml(who, className) {
    return who.photo
      ? '<img class="' + className + '" src="' + esc(who.photo) + '" alt="' + esc(who.label) + '" width="88" height="88">'
      : '<span class="' + className + ' is-initials" aria-hidden="true">' + esc(who.initials) + '</span>';
  }

  function renderHumanThread(options) {
    var log = document.getElementById("amHumanCoachThread");
    if (!log) return;
    syncHumanPhotoButton();
    options = options || {};
    // Until the first render has been scrolled into place, the box's own position (the top) means nothing.
    var placed = log.getAttribute("data-placed") === "true";
    var priorTop = placed ? log.scrollTop : _threadScroll.top;
    var wasNearBottom = options.forceLatest === true ||
      (placed ? humanThreadNearBottom(log) : _threadScroll.nearBottom);
    if (_threadLoading && !_thread) {
      log.innerHTML = '<div class="am-human-thread-loading" aria-label="Loading messages">' +
        '<i></i><i></i><i></i></div>';
      return;
    }
    var messages = _thread && Array.isArray(_thread.messages) ? _thread.messages : [];
    if (!messages.length) {
      var who = coachIdentity();
      log.innerHTML = '<div class="am-human-thread-empty">' +
        coachAvatarHtml(who, "am-human-empty-avatar") +
        '<strong>Message ' + esc(who.label) + '</strong>' +
        '<p>Ask about your training, schedule, or anything your coach should know.</p>' +
        '<div class="am-human-starters">' +
          ["I need to move a workout.", "How should I handle soreness?", "I have a question about my plan."].map(function (text) {
            return '<button type="button" class="coach-suggestion" data-am-starter="' + esc(text) + '">' + esc(text) + '</button>';
          }).join("") +
        '</div></div>';
      log.querySelectorAll("[data-am-starter]").forEach(function (chip) {
        chip.addEventListener("click", function () {
          var field = document.getElementById("amHumanCoachInput");
          if (!field) return;
          field.value = chip.getAttribute("data-am-starter");
          field.dispatchEvent(new Event("input", { bubbles: true }));
          field.focus();
        });
      });
      return;
    }
    // Chat bubbles for both sides, a day pill when the date changes, and the
    // corner "tail" only on the last bubble of a run from the same sender.
    var previousDay = "";
    var previousRole = "";
    var animateNew = _seenReady;
    // "Read" under the athlete's latest message once the coach has opened it (delivery status).
    var lastAthlete = messages.filter(function (m) { return m.sender_role === "athlete" && !m.pending; }).pop();
    var lastReadAthleteId = lastAthlete && lastAthlete.read_at ? lastAthlete.id : null;
    log.innerHTML = messages.map(function (message, index) {
      var athlete = message.sender_role === "athlete";
      var day = humanDayKey(message.created_at);
      var separator = day && day !== previousDay
        ? '<div class="am-human-day" role="separator"><span>' + esc(humanDayLabel(message.created_at)) + '</span></div>'
        : "";
      var next = messages[index + 1];
      var sameRunAsNext = Boolean(next) && next.sender_role === message.sender_role &&
        humanDayKey(next.created_at) === day;
      var first = Boolean(separator) || previousRole !== message.sender_role;
      previousDay = day || previousDay;
      previousRole = message.sender_role;
      var isNew = animateNew && message.id && !_seenMessageIds[message.id];
      return separator + '<article class="am-human-message ' + (athlete ? "is-athlete" : "is-coach") +
        (first ? " is-first" : "") + (sameRunAsNext ? "" : " is-last") +
        (isNew ? " is-new" : "") + (message.pending ? " is-pending" : "") + '" data-am-message="' + esc(message.id || "") + '">' +
        '<div class="am-bubble">' + humanQuoteHtml(message.reply_to) + humanPhotosHtml(message) + (message.photo_only ? "" : esc(message.body)) +
        '<time datetime="' + esc(message.created_at || "") + '">' +
          (message.pending ? "Sending…" : esc(humanClock(message.created_at))) + '</time></div>' +
        humanReactionsHtml(message) + (message.id === _actionsFor ? humanActionsHtml(message) : "") +
        (athlete && message.id === lastReadAthleteId ? '<p class="am-human-receipt">Read</p>' : "") +
      '</article>';
    }).join("");
    markMessagesSeen(messages);
    _seenReady = true;
    var nextCount = messages.length;
    requestAnimationFrame(function () {
      if (!log.isConnected) return;
      log.setAttribute("data-placed", "true");
      if (wasNearBottom) {
        scrollHumanThreadToLatest({
          immediate: options.forceLatest === true || !placed || _renderedThreadCount === 0 || nextCount === _renderedThreadCount
        });
      } else {
        log.scrollTop = priorTop;
        _threadScroll.top = priorTop;
        _threadScroll.nearBottom = false;
        syncHumanJumpLatest(log);
      }
      _renderedThreadCount = nextCount;
    });
  }

  function humanQuoteHtml(quoted) {
    if (!quoted) return "";
    var name = quoted.sender_role === "athlete" ? "You" : quoted.sender_role === "coach" ? coachIdentity().label : "Earlier message";
    return '<span class="am-quote"><b>' + esc(name) + '</b><span>' + esc(quoted.body || "Message unavailable") + '</span></span>';
  }

  function humanReactionsHtml(message) {
    var list = [message.coach_reaction, message.athlete_reaction].filter(function (r) { return REACTIONS.indexOf(r) >= 0; });
    if (!list.length) return "";
    return '<p class="am-reactions" aria-label="Reactions">' + (list[0] === list[1] ? list[0] + " 2" : list.join(" ")) + '</p>';
  }

  // Tapping a message shows these under it; tapping it again hides them.
  function humanActionsHtml(message) {
    return '<div class="am-message-actions" role="group" aria-label="Reply or react">' + REACTIONS.map(function (face) {
      var on = message.athlete_reaction === face;
      return '<button type="button" data-am-react="' + face + '" aria-pressed="' + on + '" aria-label="' + (on ? "Remove reaction " : "React ") + face + '">' + face + '</button>';
    }).join("") + '<button type="button" class="am-reply-btn" data-am-reply>Reply</button></div>';
  }

  function onHumanThreadClick(event) {
    var hit = event.target;
    var photo = humanPhotoAt(hit);
    if (photo) { window.AthlevoPhotoViewer.open(photo.fresh, { alt: "Photo", opener: photo.button }); return; }
    if (!hit || !hit.closest || !_thread || _thread.replies_enabled !== true || hit.closest("a")) return;
    var article = hit.closest("[data-am-message]");
    var id = article && article.getAttribute("data-am-message");
    var message = id && _thread.messages.filter(function (m) { return m.id === id; })[0];
    if (!message || message.pending) return;
    var face = hit.closest("[data-am-react]");
    if (face) { reactToMessage(message, face.getAttribute("data-am-react")); return; }
    if (hit.closest("[data-am-reply]")) {
      _actionsFor = null;
      setHumanReply(message);
      renderHumanThread();
      var input = document.getElementById("amHumanCoachInput");
      if (input) input.focus();
      return;
    }
    if (!hit.closest(".am-bubble") || String(window.getSelection ? window.getSelection() : "")) return;
    _actionsFor = _actionsFor === id ? null : id;
    renderHumanThread();
    var row = document.querySelector(".am-message-actions");
    if (row && row.scrollIntoView) row.scrollIntoView({ block: "nearest" });
  }

  function setHumanReply(message) {
    _replyTo = message ? { id: message.id, sender_role: message.sender_role, body: String(message.body || "").slice(0, 160) } : null;
    var bar = document.getElementById("amHumanCoachReply");
    if (!bar) return;
    bar.hidden = !_replyTo;
    bar.innerHTML = _replyTo ? humanQuoteHtml(_replyTo) + '<button type="button" aria-label="Stop replying to this message">×</button>' : "";
    var stop = bar.querySelector("button");
    if (stop) stop.addEventListener("click", function () { setHumanReply(null); });
  }

  async function reactToMessage(message, face) {
    var before = message.athlete_reaction || null, next = before === face ? null : face;
    var generation = _requestGeneration;
    message.athlete_reaction = next;
    _actionsFor = null;
    renderHumanThread();
    try {
      var t = await token();
      var r = await fetch("/api/providers?action=athlete_messages", {
        method: "POST", cache: "no-store", headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" },
        body: JSON.stringify({ react: { message_id: message.id, emoji: next } })
      });
      if (!r.ok) throw new Error("reaction");
    } catch (e) {
      if (generation !== _requestGeneration) return;
      message.athlete_reaction = before;
      renderHumanThread();
      var status = document.getElementById("amHumanCoachStatus");
      if (status) status.textContent = "The reaction could not be saved. Try again.";
    }
  }

  /* The server announces that this conversation changed on a private channel only this athlete can
     hear. The note never contains the message: the app then loads the thread as usual. Without the
     channel the timers below do the same job, a little later. */
  async function startLiveMessages() {
    var c = sb();
    if (_liveChannel || !c || typeof c.channel !== "function" || !c.realtime) return;
    _liveChannel = "starting";
    var generation = _requestGeneration;
    try {
      var session = await c.auth.getSession();
      var id = session && session.data && session.data.session && session.data.session.user && session.data.session.user.id;
      if (!id) { _liveChannel = null; return; }
      await c.realtime.setAuth();
      if (generation !== _requestGeneration) { _liveChannel = null; return; }
      _liveChannel = c.channel("coach-messages:" + id, { config: { private: true } })
        .on("broadcast", { event: "changed" }, function (m) {
          var note = m && m.payload || {};
          if (generation !== _requestGeneration || note.by === "athlete") return; // this athlete's own doing
          refreshHumanMessagesQuietly();
          peekUnread();
        }).subscribe();
    } catch (e) { _liveChannel = null; }
  }
  function stopLiveMessages() {
    var c = sb();
    if (_liveChannel && _liveChannel !== "starting" && c && c.removeChannel) { try { c.removeChannel(_liveChannel); } catch (e) { /* already gone */ } }
    _liveChannel = null;
  }

  function humanPhotosHtml(message) {
    var list = Array.isArray(message.attachments) ? message.attachments : [];
    if (!list.length) return "";
    return '<span class="am-msg-photos">' + list.map(function (a, index) {
      if (a.preview || a.url) {
        var src = esc(a.preview || a.url);
        return a.url ? '<button type="button" class="apv-open" data-am-photo="' + index + '" aria-label="Open photo"><img src="' + src + '" alt="Photo" loading="lazy"></button>'
          : '<img src="' + src + '" alt="Photo">';
      }
      return '<span class="am-msg-photo-missing">Photo unavailable</span>';
    }).join("") + '</span>';
  }

  // A new link for one photo of a message. The link in the thread stops working after a few minutes.
  async function freshHumanPhoto(messageId, index) {
    var t = await token();
    if (!t) return null;
    var r = await fetch("/api/providers?action=athlete_messages&photo=" + encodeURIComponent(messageId), { cache: "no-store", headers: { Authorization: "Bearer " + t } });
    var data = r.ok ? await r.json() : null;
    return data && Array.isArray(data.photos) ? data.photos[index] || null : null;
  }
  // The photo button an event happened on, with the way to get its new link.
  function humanPhotoAt(target) {
    var button = target && target.closest && target.closest("[data-am-photo]");
    var article = button && button.closest("[data-am-message]");
    if (!article || !window.AthlevoPhotoViewer) return null;
    var id = article.getAttribute("data-am-message"), index = Number(button.getAttribute("data-am-photo"));
    return { button: button, fresh: function () { return freshHumanPhoto(id, index); } };
  }
  function onHumanPhotoError(event) {
    var photo = humanPhotoAt(event.target);
    if (photo && event.target.tagName === "IMG") window.AthlevoPhotoViewer.heal(event.target, photo.fresh);
  }

  async function athleteMessageRequest(method, message, attachments, replyTo) {
    var t = await token();
    if (!t) throw new Error("auth");
    var options = { method: method, cache: "no-store", headers: { Authorization: "Bearer " + t } };
    if (method === "POST") {
      options.headers["Content-Type"] = "application/json";
      // The server validates { message: { body, attachments } } (same shape the coach side sends).
      var payload = { body: message };
      if (attachments && attachments.length) payload.attachments = attachments;
      if (replyTo) payload.reply_to = replyTo;
      options.body = JSON.stringify({ message: payload });
    }
    var response = await fetch("/api/providers?action=athlete_messages", options);
    var data = await response.json().catch(function () { return {}; });
    if (!response.ok) {
      var error = new Error(data.error || "Messages are unavailable right now.");
      error.status = response.status;
      throw error;
    }
    var thread = data.thread || { messages: [], can_send: true };
    setUnreadBadge(0); // loading the thread marks the coach's messages read
    return thread;
  }

  /* Unread coach messages: a dot on the Coach tab while the athlete is elsewhere in the app. */
  function setUnreadBadge(n) {
    _unreadCount = Math.max(0, Number(n) || 0);
    var tab = document.querySelector('#tabbar .tab[data-screen="screen-coachai"]');
    if (!tab) return;
    tab.classList.toggle("has-unread", _unreadCount > 0);
    tab.setAttribute("aria-label", _unreadCount > 0 ? "Coach, " + _unreadCount + " unread message" + (_unreadCount === 1 ? "" : "s") : "Coach");
  }

  async function peekUnread() {
    var screen = coachScreen();
    if (_mode !== "human_coached" || (typeof document.hidden === "boolean" && document.hidden)) return;
    if (screen && screen.classList.contains("active")) return; // the open thread keeps itself read
    try {
      var t = await token();
      if (!t) return;
      var r = await fetch("/api/providers?action=athlete_messages&peek=1", { cache: "no-store", headers: { Authorization: "Bearer " + t } });
      if (!r.ok) return;
      var data = await r.json().catch(function () { return {}; });
      if (_mode === "human_coached") setUnreadBadge(data.unread);
    } catch (e) { /* quiet */ }
  }

  function ensureUnreadPolling() {
    if (_unreadTimer !== null || typeof setInterval !== "function") return;
    peekUnread();
    _unreadTimer = setInterval(peekUnread, 60000);
  }

  function stopUnreadPolling() {
    stopLiveMessages();
    _replyTo = null;
    _actionsFor = null;
    if (_unreadTimer !== null) clearInterval(_unreadTimer);
    _unreadTimer = null;
    setUnreadBadge(0);
  }

  /* Photos: shrunk on the phone (same code as workout screenshots), uploaded to a one-time link
     inside this conversation's private folder, then sent with the message. */
  async function attachHumanPhoto(file) {
    var status = document.getElementById("amHumanCoachStatus");
    if (_pendingPhotos.length >= 4) { if (status) status.textContent = "You can attach up to 4 photos."; return; }
    var shots = window.AthlevoScreenshots;
    var slot = { uploading: true };
    _pendingPhotos.push(slot);
    renderPendingPhotos();
    try {
      if (!shots || !shots.shrink) throw new Error("Photos are not available in this version. Refresh the app.");
      var problem = shots.validateFile(file, 0);
      if (problem) throw new Error(problem.replace(/screenshots?/g, "photo"));
      var blob = await shots.shrink(file);
      var t = await token();
      if (!t) throw new Error("Sign in again to send photos.");
      var r = await fetch("/api/providers?action=athlete_message_upload", {
        method: "POST", cache: "no-store",
        headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" },
        body: JSON.stringify({ type: blob.type || "image/jpeg" })
      });
      var link = await r.json().catch(function () { return {}; });
      if (!r.ok) throw new Error(link.error || "The photo could not be uploaded.");
      var up = await fetch(link.upload_url, { method: "PUT", headers: { "Content-Type": blob.type || "image/jpeg", "x-upsert": "false" }, body: blob });
      if (!up.ok) throw new Error("The photo could not be uploaded. Try again.");
      slot.path = link.path;
      slot.bytes = blob.size;
      slot.preview = URL.createObjectURL(blob);
      slot.uploading = false;
    } catch (error) {
      _pendingPhotos = _pendingPhotos.filter(function (p) { return p !== slot; });
      if (status) status.textContent = error && error.message ? error.message : "The photo could not be attached.";
    }
    renderPendingPhotos();
  }

  function renderPendingPhotos() {
    var box = document.getElementById("amHumanCoachPhotos");
    if (!box) return;
    box.hidden = !_pendingPhotos.length;
    box.innerHTML = _pendingPhotos.map(function (p, i) {
      return '<span class="am-photo-chip">' +
        (p.uploading ? '<span class="am-photo-chip-wait">Uploading…</span>' : '<img src="' + esc(p.preview || "") + '" alt="Photo to send">') +
        '<button type="button" data-am-photo-remove="' + i + '" aria-label="Remove photo">×</button></span>';
    }).join("");
    box.querySelectorAll("[data-am-photo-remove]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        _pendingPhotos.splice(Number(btn.getAttribute("data-am-photo-remove")), 1);
        renderPendingPhotos();
      });
    });
    syncHumanSendState();
  }

  /* New coach messages arrive while the tab is open: refresh quietly, no loading state. */
  async function refreshHumanMessagesQuietly() {
    var screen = coachScreen();
    if (_mode !== "human_coached" || _threadLoading || _sendInFlight || !screen || !screen.classList.contains("active") ||
        (typeof document.hidden === "boolean" && document.hidden)) return;
    var requestGeneration = _requestGeneration;
    try {
      var nextThread = await athleteMessageRequest("GET");
      if (requestGeneration !== _requestGeneration || _mode !== "human_coached" || _sendInFlight) return;
      // New messages, or a "Read" receipt that changed.
      var signature = function (th) {
        return (th && Array.isArray(th.messages) ? th.messages : []).map(function (m) { return [m.id, m.read_at || "", m.coach_reaction || "", m.athlete_reaction || ""].join(":"); }).join(",");
      };
      if (signature(nextThread) === signature(_thread)) return;
      _thread = nextThread;
      renderHumanThread();
    } catch (error) { /* quiet by design */ }
  }

  function ensureMessagePolling() {
    if (_pollTimer !== null || typeof setInterval !== "function") return;
    _pollTimer = setInterval(refreshHumanMessagesQuietly, 20000);
  }

  async function loadHumanMessages() {
    if (_mode !== "human_coached" || _threadLoading) return;
    var requestGeneration = _requestGeneration;
    _threadLoading = true;
    renderHumanThread();
    try {
      var nextThread = await athleteMessageRequest("GET");
      if (requestGeneration !== _requestGeneration || _mode !== "human_coached") return;
      _thread = nextThread;
    } catch (error) {
      var log = document.getElementById("amHumanCoachThread");
      if (log) log.innerHTML = '<p class="am-human-thread-state">Messages are unavailable right now. Try again.</p>';
      if (error && error.status === 403) await revalidateMode();
      return;
    } finally {
      if (requestGeneration === _requestGeneration) _threadLoading = false;
    }
    if (requestGeneration === _requestGeneration && _mode === "human_coached") {
      renderHumanThread();
      ensureMessagePolling();
      ensureUnreadPolling();
      startLiveMessages();
    }
  }

  /*
   * Sends like a chat app: the bubble appears at once ("Sending…"), the
   * composer clears, and the new bubble springs up from the composer. If the
   * send fails the bubble goes away and the text returns to the box.
   */
  async function sendHumanMessage(message) {
    var clean = String(message || "").trim();
    if (_pendingPhotos.some(function (p) { return p.uploading; })) {
      var waitStatus = document.getElementById("amHumanCoachStatus");
      if (waitStatus) waitStatus.textContent = "Wait for the photo to finish uploading.";
      return;
    }
    var photos = _pendingPhotos.map(function (p) { return { path: p.path, bytes: p.bytes, preview: p.preview }; });
    if (_mode !== "human_coached" || (!clean && !photos.length) || _sendInFlight) return;
    var replyTo = _replyTo;
    _pendingPhotos = [];
    renderPendingPhotos();
    setHumanReply(null);
    var input = document.getElementById("amHumanCoachInput");
    var button = document.getElementById("amHumanCoachSend");
    var status = document.getElementById("amHumanCoachStatus");
    var requestGeneration = _requestGeneration;
    _sendInFlight = true;

    var pendingId = "pending-" + Date.now();
    var base = _thread && Array.isArray(_thread.messages) ? _thread : { messages: [], can_send: true };
    _thread = Object.assign({}, base, {
      messages: base.messages.concat([{
        id: pendingId, sender_role: "athlete", body: clean || "Photo", photo_only: !clean && photos.length > 0,
        attachments: photos, created_at: new Date().toISOString(), pending: true, reply_to: replyTo
      }])
    });
    _draft = "";
    if (input) {
      input.value = "";
      input.style.height = "";
    }
    if (button) {
      button.disabled = true;
      button.classList.remove("is-popped");
      void button.offsetWidth;
      button.classList.add("is-popped");
    }
    if (status) status.textContent = "";
    try { if (navigator.vibrate) navigator.vibrate(6); } catch (e) {}
    renderHumanThread({ forceLatest: true });

    try {
      var nextThread = await athleteMessageRequest("POST", clean, photos.map(function (p) { return { path: p.path, bytes: p.bytes }; }), replyTo && replyTo.id);
      if (requestGeneration !== _requestGeneration || _mode !== "human_coached") return;
      markMessagesSeen(nextThread.messages); // the confirmed bubble must not animate in a second time
      _thread = nextThread;
      renderHumanThread({ forceLatest: true });
    } catch (error) {
      if (requestGeneration === _requestGeneration && _thread && Array.isArray(_thread.messages)) {
        _thread = Object.assign({}, _thread, {
          messages: _thread.messages.filter(function (item) { return item.id !== pendingId; })
        });
        renderHumanThread({ forceLatest: true });
        if (!_draft) _draft = clean;
        var field = document.getElementById("amHumanCoachInput");
        if (field && !field.value) {
          field.value = _draft;
          field.dispatchEvent(new Event("input", { bubbles: true }));
        }
        if (replyTo && !_replyTo) setHumanReply(replyTo);
        if (photos.length && !_pendingPhotos.length) { _pendingPhotos = photos; renderPendingPhotos(); }
      }
      var failedStatus = document.getElementById("amHumanCoachStatus");
      if (failedStatus) failedStatus.textContent = error && error.message ? error.message : "The message could not be sent.";
      if (error && error.status === 403) await revalidateMode();
    } finally {
      if (requestGeneration === _requestGeneration) {
        _sendInFlight = false;
        syncHumanSendState();
      }
    }
  }

  function syncHumanSendState() {
    var input = document.getElementById("amHumanCoachInput");
    var button = document.getElementById("amHumanCoachSend");
    var hasPhotos = _pendingPhotos.length > 0 && !_pendingPhotos.some(function (p) { return p.uploading; });
    if (button) button.disabled = _sendInFlight || !input || (!input.value.trim() && !hasPhotos);
  }

  function renderCoachTab() {
    if (_mode === "anonymous") {
      // Signed-out preview: show the real Coach empty state / starters /
      // composer, exactly like self_guided. No authenticated verification
      // branch runs to get here.
      restoreSelfGuidedCoachTab();
      return;
    }
    if (_mode === "unknown") {
      renderUnknownCoachTab();
      return;
    }
    if (_mode === "self_guided") {
      restoreSelfGuidedCoachTab();
      return;
    }
    var screen = coachScreen();
    if (!screen) return;
    setAiCoachVisible(false);
    removeCoachModeMounts();

    var who = coachIdentity();
    var coachName = esc(who.label);
    var mount = document.createElement("div");
    mount.className = "am-coach-mode-mount am-human-coach";
    mount.innerHTML =
      '<header class="am-human-coach-head">' +
        '<span class="am-human-coach-spacer" aria-hidden="true"></span>' +
        '<span class="am-human-coach-title"><strong>' + coachName + '</strong><small>Your coach</small></span>' +
        coachAvatarHtml(who, "am-human-coach-avatar") +
      '</header>' +
      '<div class="am-push-cta" id="amPushCta" hidden></div>' +
      '<div class="am-human-coach-thread" id="amHumanCoachThread" aria-label="Conversation with ' + coachName + '"></div>' +
      '<form class="am-human-coach-composer" id="amHumanCoachComposer">' +
        '<button class="am-human-coach-latest" id="amHumanCoachLatest" type="button" hidden>Jump to latest</button>' +
        '<div class="am-reply-bar" id="amHumanCoachReply" hidden></div>' +
        '<div class="am-photo-chips" id="amHumanCoachPhotos" hidden></div>' +
        '<div class="composer am-human-compose-box">' +
          '<button type="button" class="am-photo-attach" id="amHumanCoachAttach" aria-label="Attach a photo" hidden>' +
            '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"></rect><circle cx="9" cy="10" r="1.6"></circle><path d="M21 16l-5-5-8 8"></path></svg>' +
          '</button>' +
          '<input type="file" id="amHumanCoachFile" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" multiple hidden>' +
          '<label class="sr-only" for="amHumanCoachInput">Message ' + coachName + '</label>' +
          '<textarea id="amHumanCoachInput" maxlength="4000" rows="1" placeholder="Message ' + coachName + '…"></textarea>' +
          '<button type="submit" class="send" id="amHumanCoachSend" aria-label="Send message" disabled>' +
            '<svg class="send-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 5l7 7-7 7"></path></svg>' +
          '</button>' +
        '</div>' +
        '<p class="am-human-coach-status" id="amHumanCoachStatus" aria-live="polite"></p>' +
      '</form>';
    screen.appendChild(mount);
    markCoachSurfaceReady(mount);
    var form = document.getElementById("amHumanCoachComposer");
    if (form) form.addEventListener("submit", function (event) {
      event.preventDefault();
      var input = document.getElementById("amHumanCoachInput");
      sendHumanMessage(input ? input.value : "");
    });
    var input = document.getElementById("amHumanCoachInput");
    // Desktop: Enter sends, Shift+Enter makes a new line. On touch screens Enter stays a new line.
    if (input) input.addEventListener("keydown", function (event) {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
      if (!(window.matchMedia && window.matchMedia("(pointer:fine)").matches)) return;
      event.preventDefault();
      sendHumanMessage(input.value);
    });
    if (input) input.addEventListener("input", function () {
      _draft = input.value;
      input.style.height = "auto";
      if (input.scrollHeight) input.style.height = Math.min(120, input.scrollHeight) + "px";
      syncHumanSendState();
    });
    if (input && _draft) {
      input.value = _draft;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    var log = document.getElementById("amHumanCoachThread");
    if (log) log.addEventListener("click", onHumanThreadClick);
    if (log) log.addEventListener("error", onHumanPhotoError, true); // image errors do not bubble
    setHumanReply(_replyTo);
    if (log) log.addEventListener("scroll", function () {
      if (_threadScrollFrame !== null) return;
      _threadScrollFrame = requestAnimationFrame(function () {
        _threadScrollFrame = null;
        _threadScroll.top = log.scrollTop;
        _threadScroll.nearBottom = humanThreadNearBottom(log);
        syncHumanJumpLatest(log);
      });
    }, { passive: true });
    var latest = document.getElementById("amHumanCoachLatest");
    if (latest) latest.addEventListener("click", function () {
      scrollHumanThreadToLatest({ immediate: false });
    });
    var attach = document.getElementById("amHumanCoachAttach");
    var fileInput = document.getElementById("amHumanCoachFile");
    if (attach && fileInput) {
      attach.addEventListener("click", function () { fileInput.click(); });
      fileInput.addEventListener("change", async function () {
        var files = Array.prototype.slice.call(fileInput.files || []);
        fileInput.value = "";
        for (var i = 0; i < files.length; i += 1) await attachHumanPhoto(files[i]);
      });
    }
    syncHumanPhotoButton();
    renderPendingPhotos();
    renderHumanThread();
    renderPushCta();
  }

  /* Message notifications on this phone (js/messagePush.js). Asked only after a tap. */
  var PUSH_DISMISS_KEY = "athlevo.pushCtaDismissed";
  async function renderPushCta() {
    var box = document.getElementById("amPushCta");
    var push = window.AthlevoMessagePush;
    if (!box || !push || _mode !== "human_coached") return;
    var state;
    try { state = await push.state(); } catch (e) { return; }
    if (state === "on") { push.sync("athlete", token); box.hidden = true; return; }
    var dismissed = false;
    try { dismissed = localStorage.getItem(PUSH_DISMISS_KEY) === "1"; } catch (e) {}
    if (dismissed || (state !== "off" && state !== "needs-install")) { box.hidden = true; return; }
    var who = coachIdentity();
    box.innerHTML = state === "needs-install"
      ? '<p>To get a notification when ' + esc(who.label) + ' replies, add Athlevo to your Home Screen: tap Share, then Add to Home Screen, and open Athlevo from there.</p>' +
        '<button type="button" class="am-push-later" data-am-push="later">Not now</button>'
      : '<p>Get a notification when ' + esc(who.label) + ' replies.</p>' +
        '<button type="button" class="am-push-on" data-am-push="on">Turn on</button>' +
        '<button type="button" class="am-push-later" data-am-push="later">Not now</button>';
    box.hidden = false;
    var on = box.querySelector('[data-am-push="on"]');
    if (on) on.addEventListener("click", async function () {
      on.disabled = true;
      var result;
      try { result = await push.enable("athlete", token); } catch (e) { result = "error"; }
      if (result === "on") { box.innerHTML = "<p>Notifications are on.</p>"; setTimeout(function () { box.hidden = true; }, 2500); }
      else if (result === "denied") box.innerHTML = "<p>Notifications are blocked. You can allow them for Athlevo in your phone's settings.</p>";
      else { on.disabled = false; var status = document.getElementById("amHumanCoachStatus"); if (status) status.textContent = "Notifications could not be turned on. Try again."; }
    });
    var later = box.querySelector('[data-am-push="later"]');
    if (later) later.addEventListener("click", function () {
      try { localStorage.setItem(PUSH_DISMISS_KEY, "1"); } catch (e) {}
      box.hidden = true;
    });
  }

  // The photo button appears once the server says photo messages are set up for this thread.
  function syncHumanPhotoButton() {
    var attach = document.getElementById("amHumanCoachAttach");
    if (attach) attach.hidden = !(_thread && _thread.photos_enabled === true && window.AthlevoScreenshots);
  }

  // ─── Train: read-only state + request adjustment ─────────────────────
  // For coach-owned workouts, disables edit controls and adds a
  // "Request Adjustment" action.
  // When unknown, does NOT enable any editing (suppressAIControls handles that).
  function applyTrainPermissions() {
    if (_mode !== "human_coached") return;
    track("coach_managed_plan_viewed", {});

    var cards = document.querySelectorAll("[data-session-id]");
    cards.forEach(function (card) {
      var ownerType = card.getAttribute("data-owner-type") || card.getAttribute("data-source") || "";
      if (ownerType !== "human_coach" && ownerType !== "coach") return;

      // Mark read-only (disable edit buttons)
      var editBtns = card.querySelectorAll("[data-action='edit'], [data-action='modify'], [data-action='skip']");
      editBtns.forEach(function (btn) {
        if (!btn.disabled) btn.setAttribute("data-am-managed-disabled", "true");
        btn.disabled = true;
        btn.style.opacity = "0.4";
        btn.title = "This workout is managed by your coach";
      });

      // Add Request Adjustment button if not already present
      if (card.querySelector(".am-request-adjustment")) return;
      var btn = document.createElement("button");
      btn.className = "am-request-adjustment";
      btn.textContent = "Request Adjustment";
      btn.style.cssText = "min-height:var(--control-height);margin-top:var(--s-2);padding:8px 16px;font-size:var(--fs-body-sm);border:1px solid var(--border-default);" +
        "color:var(--athlevo-red);background:var(--surface-base);border-radius:var(--r-pill);cursor:pointer;";
      btn.addEventListener("click", function () {
        var sessionDate = card.getAttribute("data-session-date") || card.getAttribute("data-date") || null;
        requestAdjustment({ session_date: sessionDate, request_type: "adjustment" });
      });
      card.appendChild(btn);
    });
  }

  // ─── Request Adjustment ──────────────────────────────────────────────
  async function requestAdjustment(opts) {
    opts = opts || {};
    try {
      var t = await token();
      if (!t) return { ok: false, error: "Not authenticated" };
      var resp = await fetch("/api/providers?action=athlete_request_adjustment", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + t,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          session_date: opts.session_date || null,
          request_type: opts.request_type || "adjustment",
          payload: opts.payload || null
        })
      });
      var data = await resp.json();
      if (resp.ok && data.requested) {
        track("coach_adjustment_requested", { request_type: opts.request_type || "adjustment" });
        if (typeof toast === "function") toast("Your request has been sent to your coach.");
        return { ok: true };
      }
      if (typeof toast === "function") toast(data.error || "Could not send your request.");
      return { ok: false, error: data.error };
    } catch (e) {
      if (typeof toast === "function") toast("Could not send your request. Please try again.");
      return { ok: false, error: "network" };
    }
  }

  // The Coach tab already establishes the human relationship. Keep You free
  // of a duplicate assigned-coach card, including remnants from older builds.
  function renderAssignedCoach() {
    document.querySelectorAll(".am-assigned-coach").forEach(function (el) {
      if (el.parentNode) el.parentNode.removeChild(el);
    });
  }

  function setManagedAdviceHidden(hidden) {
    var memory = document.getElementById("coachMemorySection");
    if (memory) memory.hidden = hidden;
    if (window.AthlevoDailyBrief && typeof window.AthlevoDailyBrief.setManaged === "function") {
      window.AthlevoDailyBrief.setManaged(hidden);
    } else {
      var brief = document.getElementById("dailyBriefFull");
      var note = document.getElementById("todayCoachNoteSection");
      if (brief) brief.hidden = hidden;
      if (note) note.hidden = hidden;
    }
  }

  /*
   * A coached athlete's plan comes from their coach, so the AI plan-builder
   * call to action steps aside on Home and Calendar until the coach adds work.
   */
  function applyCoachedHome() {
    if (typeof window === "undefined" || window.ATHLEVO_COACH_LED !== true) return;
    var coached = _mode === "human_coached";
    if (document.body && document.body.classList) document.body.classList.toggle("athlete-coached", coached);
    // Home's first card shows the athlete's workouts. With none, its button goes
    // to the coach: "Message coach", or "Connect with your coach" when they have none.
    var notConnected = _mode === "self_guided" || _mode === "anonymous";
    var action = document.getElementById("todayNoPlanAction");
    if (action) action.textContent = notConnected ? "Connect with your coach" : "Message coach";
    if (typeof window.updateTodayNoPlanCopy === "function") {
      try { window.updateTodayNoPlanCopy(); } catch (e) {}
    }
  }

  function applyModeUi() {
    applyCoachedHome();
    renderAssignedCoach();
    renderCoachTab();
    if (_mode === "anonymous") {
      // Anonymous preview: never touch signed-in-only surfaces (weather,
      // managed advice, authored labels, train permissions). Just make
      // sure nothing left over from a prior session is still suppressed.
      hideUnknownNotice();
      restoreSuppressedControls();
      setManagedAdviceHidden(true);
      return;
    }
    if (window.AthlevoWeather && typeof window.AthlevoWeather.render === "function") {
      window.AthlevoWeather.render();
    }
    if (_mode === "unknown") {
      suppressAIControls();
      setManagedAdviceHidden(true);
      showUnknownNotice();
      return;
    }
    hideUnknownNotice();
    restoreSuppressedControls();
    if (_mode === "self_guided") {
      stopUnreadPolling();
      setManagedAdviceHidden(false);
      return;
    }
    setManagedAdviceHidden(true);
    applyTodayLabels();
    applyTrainPermissions();
    ensureUnreadPolling();
  }

  async function revalidateMode() {
    var previousMode = _mode;
    _mode = "unknown";
    _coach = null;
    _transition = null;
    _confirmed = false;
    _thread = null;
    resetMessageAnimationState();
    _lastError = null;
    renderAssignedCoach();
    renderCoachTab();
    suppressAIControls();
    setManagedAdviceHidden(true);
    hideUnknownNotice();
    await fetchMode(true);
    applyModeUi();
    if (
      previousMode === "human_coached" &&
      _mode === "self_guided" &&
      window.AthlevoDailyBrief &&
      typeof window.AthlevoDailyBrief.load === "function"
    ) {
      window.AthlevoDailyBrief.load().catch(function () {});
    }
    return _mode;
  }

  async function onCoachTabEnter() {
    var stale = !_cacheKey || (Date.now() - _cacheKey) > MODE_STALE_MS;
    if (_mode === "unknown" || stale) await revalidateMode();
    else applyModeUi();
    if (_mode === "human_coached") {
      track("managed_coach_tab_viewed", {});
      await loadHumanMessages();
    }
    return _mode;
  }

  // ─── Retry: re-fetch mode and apply the result ───────────────────────
  async function retry() {
    return revalidateMode();
  }

  // ─── init(): single call from authenticated boot ─────────────────────
  async function init() {
    // Paint a neutral Coach surface synchronously so hidden app-shell AI
    // content never flashes while the assignment lookup is in flight.
    renderAssignedCoach();
    renderCoachTab();
    suppressAIControls();
    setManagedAdviceHidden(true);
    hideUnknownNotice();
    await fetchMode();
    applyModeUi();
    return _mode;
  }

  function clearOnLogout() {
    _requestGeneration += 1;
    _mode = "unknown";
    _coach = null;
    _transition = null;
    _reviewedWorkouts = {};
    _screenshotsEnabled = false;
    _ambiguous = false;
    _confirmed = false;
    _fetching = false;
    _fetchPromise = null;
    _cacheKey = null;
    _lastError = null;
    _thread = null;
    _pendingPhotos = [];
    _draft = ""; // never shown to the next person who signs in on this phone
    stopUnreadPolling();
    // A shared phone must not keep receiving the previous athlete's notifications.
    if (window.AthlevoMessagePush) window.AthlevoMessagePush.disable(null);
    resetMessageAnimationState();
    _threadLoading = false;
    _sendInFlight = false;
    hideUnknownNotice();
    restoreSuppressedControls();
    document.querySelectorAll(".am-authorship-label, .am-request-adjustment, .am-assigned-coach").forEach(function (el) {
      if (el.parentNode) el.parentNode.removeChild(el);
    });
    document.querySelectorAll("[data-am-managed-disabled='true']").forEach(function (el) {
      el.disabled = false;
      el.style.opacity = "";
      el.title = "";
      el.removeAttribute("data-am-managed-disabled");
    });
    restoreSelfGuidedCoachTab();
    clearAiCoachDom();
    setManagedAdviceHidden(false);
    if (window.AthlevoWeather && typeof window.AthlevoWeather.clear === "function") {
      window.AthlevoWeather.clear();
    }
  }

  // ─── Expose ──────────────────────────────────────────────────────────
  window.AthlevoAthleteMode = {
    init: init,
    fetchMode: fetchMode,
    retry: retry,
    mode: mode,
    isManaged: isManaged,
    isUnknown: isUnknown,
    isAnonymous: isAnonymous,
    isConfirmed: isConfirmed,
    coach: coach,
    identityOf: identityOf,
    transition: transition,
    lastError: lastError,
    reviewedAt: function (sessionId) {
      return _mode === "human_coached" && sessionId != null ? _reviewedWorkouts[String(sessionId)] || null : null;
    },
    screenshotsEnabled: function () { return _mode === "human_coached" && _screenshotsEnabled; },
    authorshipLabel: authorshipLabel,
    applyTodayLabels: applyTodayLabels,
    renderCoachTab: renderCoachTab,
    onCoachTabEnter: onCoachTabEnter,
    loadHumanMessages: loadHumanMessages,
    sendHumanMessage: sendHumanMessage,
    applyTrainPermissions: applyTrainPermissions,
    renderAssignedCoach: renderAssignedCoach,
    requestAdjustment: requestAdjustment,
    clearOnLogout: clearOnLogout,
    // Testing / diagnostics only — not part of the athlete UX contract.
    _test: {
      suppressAIControls: suppressAIControls,
      restoreSuppressedControls: restoreSuppressedControls,
      showUnknownNotice: showUnknownNotice,
      hideUnknownNotice: hideUnknownNotice
    }
  };

})();
