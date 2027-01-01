/*
 * Coach Studio · Messages (inbox + per-athlete conversation). Drawing only: the conversations
 * themselves, loading, caching and sending live in js/coachStudioMessageStore.js.
 *
 * window.AthlevoStudioMessages.mount(el, opts) -> { open(athleteId, coachId), close(), active(), destroy() }
 *   opts: { store, api(op, params), post(op, payload), go(path), athleteId?, coachId? }
 *
 * Switching is instant because every conversation has its own panel (messages, composer, draft,
 * scroll position). Opening one puts its panel on screen and updates it behind the scenes. A panel
 * only ever draws the conversation it was made for, so quick switching cannot mix athletes up.
 * Messages are matched by id: only what changed is redrawn.
 *
 * Nothing is sent unless the coach presses Send: there are no automatic or scheduled messages.
 * Photos are shrunk in the browser (AthlevoScreenshots.shrink when loaded), uploaded to a one-time
 * signed link inside this conversation's private folder, and shown through 10-minute links.
 */
(function (global) {
  "use strict";
  var doc = global.document;
  var MAX_PHOTOS = 4;
  var PANELS = 10; // conversations whose panel is kept ready
  var REACTIONS = ["👍", "❤️", "🔥", "💪", "😂", "🙏"];

  function h(tag, attrs) {
    var el = doc.createElement(tag);
    var a = attrs || {};
    Object.keys(a).forEach(function (k) {
      var v = a[k];
      if (v == null || v === false) return;
      if (k === "class") el.className = v;
      else if (k.slice(0, 2) === "on" && typeof v === "function") el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : String(v));
    });
    for (var i = 2; i < arguments.length; i += 1) add(el, arguments[i]);
    return el;
  }
  function add(el, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { add(el, x); }); return; }
    el.appendChild(typeof c === "string" || typeof c === "number" ? doc.createTextNode(String(c)) : c);
  }
  function clear(el) { while (el && el.firstChild) el.removeChild(el.firstChild); return el; }
  function initials(name) {
    return String(name || "?").trim().split(/\s+/).slice(0, 2).map(function (p) { return p.charAt(0).toUpperCase(); }).join("") || "?";
  }
  function when(v) {
    var d = new Date(v);
    if (isNaN(d)) return "";
    var now = new Date();
    var sameDay = d.toDateString() === now.toDateString();
    var time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    if (sameDay) return time;
    var opts = { month: "short", day: "numeric" };
    if (d.getFullYear() !== now.getFullYear()) opts.year = "numeric";
    return d.toLocaleDateString(undefined, opts) + ", " + time;
  }
  function dayLabel(v) {
    var d = new Date(v);
    var now = new Date();
    if (d.toDateString() === now.toDateString()) return "Today";
    var y = new Date(now); y.setDate(now.getDate() - 1);
    if (d.toDateString() === y.toDateString()) return "Yesterday";
    return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: d.getFullYear() !== now.getFullYear() ? "numeric" : undefined });
  }

  async function shrinkPhoto(file) {
    var shots = global.AthlevoScreenshots;
    if (shots && shots.validateFile) {
      var problem = shots.validateFile(file, 0);
      if (problem) throw new Error(problem.replace("screenshots", "photos"));
      return shots.shrink(file);
    }
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error("Choose a JPEG, PNG or WebP photo.");
    if (file.size > 5 * 1024 * 1024) throw new Error("That photo is larger than 5 MB.");
    return file;
  }

  async function uploadPhoto(post, athleteId, file) {
    var blob = await shrinkPhoto(file);
    var type = blob.type && /^image\/(jpeg|png|webp)$/.test(blob.type) ? blob.type : "image/jpeg";
    var link = await post("message_upload", { athlete_id: athleteId, type: type });
    var r = await fetch(link.upload_url, { method: "PUT", headers: { "Content-Type": type, "x-upsert": "false" }, body: blob });
    if (!r.ok) throw new Error("The photo could not be uploaded. Try again.");
    return { path: link.path, bytes: blob.size, preview: URL.createObjectURL(blob) };
  }

  // Phones and tablets: never open the keyboard by itself, and Enter adds a new line.
  function touchDevice() {
    return Boolean(global.matchMedia && global.matchMedia("(pointer: coarse)").matches);
  }

  function mount(el, opts) {
    var store = opts.store, panels = {}, current = null, dead = false;
    var filter = "", results = null, listScroll = 0;
    var listBox = h("div", { class: "csm-list", role: "list" });
    var pane = h("section", { class: "csm-pane" });
    var search = h("input", { class: "cs-input csm-search", type: "search", placeholder: "Search names or message text", "aria-label": "Search messages" });
    var FILTERS = [["all", "All"], ["unread", "Unread"], ["reply", "Needs Reply"]];
    var filterBox = h("div", { class: "csm-filters", role: "group", "aria-label": "Show conversations" });
    var root = h("div", { class: "csm" }, h("aside", { class: "csm-side" }, search, filterBox, listBox), pane);
    clear(el).appendChild(root);
    function phone() { return Boolean(global.matchMedia && global.matchMedia("(max-width: 760px)").matches); }

    /*
     * Makes the children of `box` match `items` ([key, signature, build]) and touches only the
     * ones that are new or different. `made` remembers what is there.
     */
    function sync(box, made, items) {
      var at = box.firstChild, keep = {};
      items.forEach(function (it) {
        var had = made[it[0]];
        keep[it[0]] = true;
        if (!had || had.sig !== it[1]) {
          var node = it[2]();
          if (had) { if (at === had.node) at = node; had.node.replaceWith(node); }
          had = made[it[0]] = { node: node, sig: it[1] };
        }
        if (had.node === at) at = at.nextSibling; else box.insertBefore(had.node, at);
      });
      Object.keys(made).forEach(function (k) { if (!keep[k]) { made[k].node.remove(); delete made[k]; } });
    }

    /* ───────────── the list ───────────── */
    var rowsMade = {}, searchTimer = null, searchSeq = 0;
    search.addEventListener("input", function () {
      filter = search.value.trim();
      clearTimeout(searchTimer);
      var seq = ++searchSeq;
      if (filter.length < 2) { results = null; drawList(); return; }
      searchTimer = setTimeout(async function () {
        var found;
        try { found = (await opts.api("message_search", { q: filter })).results; } catch (e) { found = []; }
        if (dead || seq !== searchSeq) return;
        results = found; drawList();
      }, 300);
      drawList();
    });

    function isUnread(t) { return Boolean(t.unread || t.marked_unread); }
    function canMark(t) { return Boolean(t && t.is_mine && t.active && t.last); }
    function wanted(t, name) { return name === "unread" ? t.is_mine && isUnread(t) : name === "reply" ? store.needsReply(t) : true; }
    // Marking the conversation on screen leaves it: staying there would mean reading it again.
    function markRow(t, on) {
      var c = store.conv(t.athlete_id, t.coach_id);
      if (on && current && current.c === c) opts.go("messages");
      store.mark(c, on).catch(function (e) { if (opts.toast) opts.toast(e.message); });
    }
    function rowMenu(t, from) {
      closeMenu();
      if (!canMark(t)) return;
      var on = !isUnread(t);
      popMenu("Conversation with " + t.athlete_name, [h("button", { type: "button", class: "csm-menu-item", onclick: function () { closeMenu(true); markRow(t, on); } }, on ? "Mark as unread" : "Mark as read")], from);
    }
    // Phones: swipe a conversation sideways, or press and hold it. Computers: right-click, or the ⋯ button.
    function rowGestures(wrap, t) {
      if (!canMark(t)) return;
      var row = wrap.querySelector(".csm-row"), start = null, hold = null, swallow = 0;
      function stop() { clearTimeout(hold); if (start) { row.style.transform = ""; wrap.classList.remove("is-swiping", "is-far", "is-left"); } start = null; }
      wrap.addEventListener("contextmenu", function (e) { e.preventDefault(); if (start) swallow = Date.now(); stop(); if (!openMenu) rowMenu(t, row); });
      wrap.addEventListener("touchstart", function (e) {
        stop();
        var x = e.touches[0].clientX;
        if (e.touches.length !== 1 || x < 24 || x > global.innerWidth - 24) return; // the edges belong to the phone's own back gesture
        start = { x: x, y: e.touches[0].clientY, dx: 0, side: null };
        hold = setTimeout(function () { stop(); swallow = Date.now(); rowMenu(t, row); }, 500);
      }, { passive: true });
      wrap.addEventListener("touchmove", function (e) {
        if (!start) return;
        var dx = e.touches[0].clientX - start.x, dy = e.touches[0].clientY - start.y;
        if (Math.max(Math.abs(dx), Math.abs(dy)) > 10) { clearTimeout(hold); if (start.side == null) start.side = Math.abs(dx) > Math.abs(dy) * 1.4; }
        if (!start.side) return;
        if (e.cancelable) e.preventDefault();
        start.dx = Math.max(-110, Math.min(dx, 110));
        row.style.transform = "translateX(" + start.dx + "px)";
        wrap.classList.add("is-swiping"); wrap.classList.toggle("is-left", start.dx < 0); wrap.classList.toggle("is-far", Math.abs(start.dx) > 70);
      }, { passive: false });
      wrap.addEventListener("touchend", function (e) {
        var side = start && start.side, far = side && Math.abs(start.dx) > 70;
        if (side || Date.now() - swallow < 700) { if (e.cancelable) e.preventDefault(); } // not a tap
        stop();
        if (far) markRow(t, !isUnread(t));
      });
      wrap.addEventListener("touchcancel", stop);
    }
    function drawFilters() {
      var all = store.threads(), sig = JSON.stringify([store.view.filter, FILTERS.map(function (f) { return all.filter(function (t) { return wanted(t, f[0]); }).length; })]);
      if (filterBox.sig === sig) return;
      filterBox.sig = sig;
      if (!filterBox.firstChild) FILTERS.forEach(function (f) {
        filterBox.appendChild(h("button", { type: "button", class: "csm-filter", "data-filter": f[0], onclick: function () { store.view.filter = f[0]; drawList(); listBox.scrollTop = 0; } }));
      });
      FILTERS.forEach(function (f, i) {
        var b = filterBox.childNodes[i], n = f[0] === "all" ? 0 : all.filter(function (t) { return wanted(t, f[0]); }).length;
        b.setAttribute("aria-pressed", String(store.view.filter === f[0]));
        add(clear(b), [f[1], n ? h("span", { class: "csm-filter-n" }, String(n)) : null]);
      });
    }

    function listRow(t, c, active, draft) {
      var resting = null;
      function rest() { clearTimeout(resting); resting = setTimeout(function () { if (!dead) store.prefetch([store.conv(t.athlete_id, t.coach_id)], "row"); }, 80); }
      function pass() { clearTimeout(resting); }
      var fresh = isUnread(t), wrap = h("div", { role: "listitem", class: "csm-item" }, canMark(t) ? h("span", { class: "csm-swipe", "aria-hidden": "true" }, fresh ? "Read" : "Unread") : null, h("button", {
        type: "button", class: "csm-row" + (active ? " is-active" : "") + (fresh ? " is-unread" : ""), "aria-current": active ? "true" : null,
        onclick: function () { pass(); show(t.athlete_id, t.coach_id); }, onpointerenter: rest, onpointerleave: pass, onpointerdown: pass, onfocus: rest, onblur: pass
      },
        h("span", { class: "cs-avatar csm-avatar" }, initials(t.athlete_name)),
        h("span", { class: "csm-row-main" },
          h("span", { class: "csm-row-top" }, h("b", null, t.athlete_name), t.last ? h("span", { class: "csm-time" }, when(t.last.created_at)) : null),
          draft ? h("span", { class: "csm-row-sub" }, h("em", { class: "csm-draft" }, "Draft: "), draft)
            : h("span", { class: "csm-row-sub" }, t.last ? (t.last.sender_role === "coach" ? (t.is_mine ? "You: " : t.coach_name + ": ") : "") + t.last.body : "No messages yet"),
          !t.is_mine ? h("span", { class: "csm-tag" }, "Coach: " + t.coach_name + " · view only") : (!t.active ? h("span", { class: "csm-tag" }, "Not currently assigned") : null)),
        t.unread ? h("span", { class: "cs-count", "aria-label": t.unread + " unread" }, String(t.unread))
          : t.marked_unread ? h("span", { class: "csm-dot", role: "img", "aria-label": "Marked as unread" }) : null),
        canMark(t) ? h("button", { type: "button", class: "csm-row-more", "aria-label": "Options for " + t.athlete_name, "aria-haspopup": "menu", onclick: function (e) { rowMenu(t, e.currentTarget); } }, "⋯") : null);
      rowGestures(wrap, t);
      return wrap;
    }
    function hitRow(m) {
      return h("div", { role: "listitem" }, h("button", { type: "button", class: "csm-row csm-hit", onclick: function () { show(m.athlete_id, m.coach_id, m.id); } },
        h("span", { class: "csm-row-main" },
          h("span", { class: "csm-row-top" }, h("b", null, m.athlete_name), h("span", { class: "csm-time" }, when(m.created_at))),
          h("span", { class: "csm-row-sub" }, (m.sender_role === "coach" ? (m.is_mine ? "You: " : m.coach_name + ": ") : "") + m.body))));
    }
    function drawList() {
      if (dead) return;
      if (!store.isLoaded()) {
        sync(listBox, rowsMade, [0, 1, 2, 3, 4, 5].map(function (i) { return ["skel" + i, "", function () { return h("div", { class: "csp-skel-row csm-skel" }); }]; }));
        return;
      }
      drawFilters();
      var f = filter.toLowerCase(), all = store.threads(), items = [], view = store.view.filter;
      all.forEach(function (t) {
        if (f && t.athlete_name.toLowerCase().indexOf(f) < 0 && t.coach_name.toLowerCase().indexOf(f) < 0) return;
        var k = t.coach_id + ":" + t.athlete_id, active = Boolean(current && current.c.key === k), p = panels[k];
        if (!active && !wanted(t, view)) return; // the one being read stays in the list
        var draft = !active && p ? p.c.draft.trim().replace(/\s+/g, " ").slice(0, 80) : "";
        items.push([k, JSON.stringify([t, active, draft, t.last ? when(t.last.created_at) : ""]), function () { return listRow(t, k, active, draft); }]);
      });
      if (!items.length && !(results && results.length)) items.push(["empty", view + Boolean(f) + Boolean(all.length), function () {
        return h("div", { class: "cs-empty" }, all.length && !f && view !== "all" ? (view === "unread" ? "No unread conversations." : "Nobody is waiting for your reply.") : all.length ? "No conversations match." : "No athletes to message yet. Conversations appear here once an athlete is assigned to you.");
      }]);
      if (results && filter.length >= 2) {
        items.push(["sep", filter + results.length, function () { return h("div", { class: "csm-sep" }, results.length ? "Messages containing “" + filter + "”" : "No messages contain “" + filter + "”"); }]);
        results.forEach(function (m) { items.push(["hit" + m.id, m.body, function () { return hitRow(m); }]); });
      }
      sync(listBox, rowsMade, items);
    }

    /* ───────────── one conversation's panel ───────────── */
    function backButton() {
      return h("button", { type: "button", class: "csm-back", "aria-label": "Back to all conversations", onclick: function () { opts.go("messages"); } }, "‹");
    }
    function makePanel(c) {
      var p = { c: c, made: {}, used: 0, headSig: null, footSig: null, footer: null, input: null };
      p.head = h("div", { class: "csm-head" }, backButton());
      p.note = h("div", { class: "csm-note", role: "status", hidden: true });
      p.list = h("div", { class: "csm-thread", role: "log", "aria-label": "Messages", tabindex: "0" });
      p.jump = h("button", { type: "button", class: "csm-jump", hidden: true, onclick: function () { toEnd(p); } }, "New message ↓");
      p.foot = h("div", { class: "csm-foot" });
      p.root = h("div", { class: "csm-panel" }, p.head, p.note, h("div", { class: "csm-body" }, p.list, p.jump), p.foot);
      var ticking = false;
      p.list.addEventListener("scroll", function () {
        if (ticking) return;
        ticking = true;
        global.requestAnimationFrame(function () { ticking = false; if (current === p) remember(p); });
      }, { passive: true });
      // A photo that arrives late must not push the newest message out of view.
      p.list.addEventListener("load", function () { if (current === p && atEnd(p)) p.list.scrollTop = p.list.scrollHeight; }, true);
      messageActions(p);
      return p;
    }
    function atEnd(p) { return !p.c.scroll || p.c.scroll.end; }
    function place(p) { var l = p.list; p.c.scroll = { top: l.scrollTop, end: l.scrollHeight - l.scrollTop - l.clientHeight < 80 }; }
    function remember(p) {
      var l = p.list;
      place(p);
      if (p.c.scroll.end) p.jump.hidden = true;
      if (l.scrollTop < 400 && p.c.before && !p.c.olderCall && !p.olderFailed) loadOlder(p);
    }
    function toEnd(p) { p.c.scroll = null; p.jump.hidden = true; p.list.scrollTop = p.list.scrollHeight; }
    function loadOlder(p) {
      var call = store.older(p.c);
      draw(p);
      return call.catch(function () { return false; });
    }

    function quote(r, data) {
      var who = r.sender_role === "coach" ? (data.coach.is_me ? "You" : data.coach.name) : r.sender_role ? data.athlete.name : "Earlier message";
      return [h("b", null, who), h("span", null, r.body || "Message unavailable")];
    }
    // A new link for one photo: the ones that came with the conversation stop working after a few minutes.
    function freshPhoto(c, m, i) {
      return store.photoLinks(c, m.id).then(function (list) { return list[i] || null; });
    }
    function photos(c, m, who) {
      if (!m.attachments || !m.attachments.length) return null;
      return h("div", { class: "csm-photos" }, m.attachments.map(function (a, i) {
        var own = m.previews && m.previews[i];
        if (own || a.url) {
          var fresh = function () { return own || freshPhoto(c, m, i); };
          return h("button", { type: "button", class: "apv-open", "aria-label": "Open photo from " + who, onclick: function (e) { global.AthlevoPhotoViewer.open(fresh, { alt: "Photo from " + who, opener: e.currentTarget }); } },
            h("img", { src: own || a.url, alt: "Photo from " + who, loading: "lazy", decoding: "async", width: 220, height: 200, onerror: function (e) { global.AthlevoPhotoViewer.heal(e.currentTarget, fresh); } }));
        }
        return h("span", { class: "csm-photo-wait" + (a.deferred ? "" : " csm-photo-missing") }, a.deferred ? "" : "Photo unavailable");
      }));
    }
    function bubble(p, m, data) {
      var mine = m.sender_role === "coach", c = p.c;
      var who = mine ? (m.sender_name || data.coach.name || "Coach") : data.athlete.name;
      var status = null;
      if (m.local === "sending") status = h("div", { class: "csm-status" }, "Sending…");
      else if (m.local === "failed") status = h("div", { class: "csm-status is-failed", role: "alert" }, "Not sent. " + (m.problem || ""),
        h("button", { type: "button", onclick: function () { store.retry(c, m.id); } }, "Try again"),
        h("button", { type: "button", onclick: function () { store.discard(c, m.id); } }, "Delete"));
      else if (mine && data.coach.is_me) status = h("div", { class: "csm-status" + (m.read_at ? " is-read" : "") }, m.read_at ? "Read " + when(m.read_at) : "Sent");
      var reactions = [m.coach_reaction, m.athlete_reaction].filter(Boolean);
      return h("div", { class: "csm-msg " + (mine ? "is-coach" : "is-athlete") + (m.local ? " is-local" : ""), "data-id": m.id },
        h("div", { class: "csm-meta" }, h("b", null, who), " · ", h("time", { datetime: m.created_at }, when(m.created_at))),
        h("div", { class: "csm-line" },
          h("div", { class: "csm-bubble" },
            m.reply_to ? h("button", { type: "button", class: "csm-quote", "aria-label": "Show the message this answers", onclick: function () { reveal(p, m.reply_to.id); } }, quote(m.reply_to, data)) : null,
            photos(c, m, who),
            m.photo_only ? null : h("div", { class: "csm-text" }, m.body)),
          data.replies && data.can_send && !m.local ? h("button", { type: "button", class: "csm-more", "aria-label": "Reply or react", onclick: function (e) { menu(p, m.id, e.currentTarget); } }, "⋯") : null),
        reactions.length ? h("div", { class: "csm-reactions", role: "img", "aria-label": [m.athlete_reaction ? data.athlete.name + " reacted " + m.athlete_reaction : null, m.coach_reaction ? (data.coach.is_me ? "You" : data.coach.name) + " reacted " + m.coach_reaction : null].filter(Boolean).join(", ") },
          reactions[0] === reactions[1] ? reactions[0] + " 2" : reactions.join(" ")) : null,
        status);
    }
    function signature(m, data) {
      return JSON.stringify([m.body, m.local, m.problem, m.read_at ? when(m.read_at) : 0, when(m.created_at), m.coach_reaction, m.athlete_reaction, m.reply_to, m.sender_name,
        (m.attachments || []).map(function (a) { return Boolean(a.url); }), data.athlete.name, data.coach.name, data.can_send, data.replies]);
    }

    function draw(p) {
      var c = p.c, data = store.info(c), list = p.list;
      drawHead(p, data);
      // The first load failed: say so and offer another try. Later failures keep what is on screen.
      var gone = c.error && !c.loaded, status = c.error && (c.error.status === 403 || c.error.status === 404);
      p.note.hidden = !(c.error && c.loaded);
      if (!p.note.hidden && !p.note.firstChild) add(p.note, ["Showing saved messages. ", h("button", { type: "button", onclick: function () { store.refresh(c, { mark: true }); } }, "Refresh")]);
      var items = [];
      if (gone) items.push(["gone", String(c.error.message), function () {
        return h("div", { class: "cs-card cs-empty" }, h("b", null, status ? "Not available to you" : "Could not open this conversation"), String(c.error.message),
          status ? null : h("p", null, h("button", { type: "button", class: "cs-btn", onclick: function () { c.error = null; draw(p); store.refresh(c, { mark: true }); } }, "Try again")));
      }]);
      else if (!c.loaded) [0, 1, 2, 3].forEach(function (i) { items.push(["wait" + i, "", function () { return h("div", { class: "csm-wait" + (i % 2 ? " is-coach" : ""), "aria-hidden": "true" }); }]); });
      if (c.loaded && c.before) items.push(["older", c.olderCall ? "1" : p.olderFailed ? "2" : "0", function () {
        return h("div", { class: "csm-older" }, c.olderCall ? "Loading earlier messages…" : h("button", { type: "button", class: "cs-btn cs-btn-sm", onclick: function () { p.olderFailed = false; loadOlder(p); } }, p.olderFailed ? "Could not load. Try again" : "Earlier messages"));
      }]);
      if (c.loaded && !c.messages.length) items.push(["none", data.athlete.name, function () { return h("div", { class: "cs-empty" }, "No messages yet. Anything you send appears in " + data.athlete.name + "'s Athlevo app under Coach."); }]);
      var day = null;
      if (data) c.messages.forEach(function (m) {
        var d = new Date(m.created_at).toDateString();
        if (d !== day) { day = d; var label = dayLabel(m.created_at); items.push(["day " + d, label, function () { return h("div", { class: "csm-day" }, label); }]); }
        items.push([m.id, signature(m, data), function () { return bubble(p, m, data); }]);
      });
      sync(list, p.made, items);
      list.classList.toggle("can-act", Boolean(data && data.replies && data.can_send));
      drawFoot(p, data);
    }
    function drawHead(p, data) {
      var sig = JSON.stringify([data && data.athlete, data && data.coach]);
      if (p.headSig === sig) return;
      p.headSig = sig;
      clear(p.head).appendChild(backButton());
      if (!data) return;
      add(p.head, [h("span", { class: "cs-avatar" }, initials(data.athlete.name)),
        h("a", { class: "csm-head-main", href: "#/athlete/" + data.athlete.id },
          h("b", null, data.athlete.name),
          h("div", { class: "cs-sub" }, data.coach.is_me ? "Your conversation" : "Conversation with " + data.coach.name + " (view only)")),
        h("div", { class: "csm-head-tools" },
          h("button", { type: "button", class: "cs-btn cs-btn-sm", onclick: function () { opts.go("athlete/" + data.athlete.id); } }, "Profile"),
          h("button", { type: "button", class: "cs-btn cs-btn-sm", onclick: function () { opts.go("athlete/" + data.athlete.id + "/training"); } }, "Training"),
          data.coach.is_me ? h("button", { type: "button", class: "cs-btn cs-btn-sm csm-head-more", "aria-label": "Conversation options", "aria-haspopup": "menu", onclick: function (e) {
            var from = e.currentTarget, t = store.row(p.c);
            closeMenu();
            if (!canMark(t)) { if (opts.toast) opts.toast("There is nothing to mark here yet."); return; }
            popMenu("Conversation options", [h("button", { type: "button", class: "csm-menu-item", onclick: function () { closeMenu(); markRow(t, true); } }, "Mark as unread")], from);
          } }, "⋯") : null)]);
    }
    // The composer is made once and then left alone, so a draft is never redrawn away.
    function drawFoot(p, data) {
      var sig = !data ? "" : data.can_send ? "write" : "read" + data.coach.is_me + data.coach.name;
      if (p.footSig !== sig) {
        p.footSig = sig;
        clear(p.foot); p.input = null;
        if (sig === "write") { p.foot.appendChild(composer(p, data)); if (p.root.isConnected) p.grow(); } // a waiting draft shows in full
        else if (sig) p.foot.appendChild(h("div", { class: "csm-readonly" }, data.coach.is_me ? "This assignment is view-only, so you cannot send messages." : "Only " + data.coach.name + " can reply in this conversation."));
      }
      if (p.sayPhotos) p.sayPhotos(data);
    }

    function composer(p, data) {
      var c = p.c;
      var text = p.input = h("textarea", { class: "csm-input", rows: 1, maxlength: 4000, placeholder: "Write to " + data.athlete.name + "…", "aria-label": "Message", enterkeyhint: "enter" });
      function grow() { text.style.height = "auto"; text.style.height = Math.min(text.scrollHeight, 160) + "px"; }
      // Grows with the text up to a few lines, then scrolls.
      text.addEventListener("input", function () { c.draft = text.value; grow(); });
      p.grow = function () { if (text.value) grow(); };
      text.value = c.draft;
      var file = h("input", { type: "file", accept: "image/jpeg,image/png,image/webp,image/heic,image/heif", multiple: true, hidden: true });
      var chips = h("div", { class: "csm-chips" }), answering = h("div", { class: "csm-answering", hidden: true });
      var err = h("div", { class: "cs-error", role: "alert" });
      var attach = h("button", { type: "button", class: "cs-btn", onclick: function () { file.click(); } }, "Photo");
      p.sayPhotos = function (d) { var off = !(d && (d.photos || d.partial)); attach.disabled = off || Boolean(d.partial); attach.title = off ? "Photos need the messaging database update" : "Attach photos"; };
      function drawChips() {
        clear(chips);
        c.photos.forEach(function (ph) {
          chips.appendChild(h("span", { class: "csm-chip" }, ph.preview ? h("img", { src: ph.preview, alt: "" }) : null, ph.uploading ? "Uploading…" : null,
            h("button", { type: "button", "aria-label": "Remove photo", onclick: function () { c.photos = c.photos.filter(function (x) { return x !== ph; }); drawChips(); } }, "×")));
        });
      }
      p.answer = function (m) {
        c.replyTo = m || null;
        clear(answering); answering.hidden = !m;
        if (m) add(answering, [h("div", { class: "csm-quote" }, quote({ sender_role: m.sender_role, body: m.body }, store.info(c) || data)), h("button", { type: "button", "aria-label": "Stop replying to this message", onclick: function () { p.answer(null); text.focus(); } }, "×")]);
      };
      file.addEventListener("change", async function () {
        err.textContent = "";
        var files = Array.prototype.slice.call(file.files || []);
        file.value = "";
        for (var i = 0; i < files.length; i += 1) {
          if (c.photos.length >= MAX_PHOTOS) { err.textContent = "You can attach up to " + MAX_PHOTOS + " photos."; break; }
          var slot = { uploading: true };
          c.photos.push(slot); drawChips();
          try { Object.assign(slot, await uploadPhoto(opts.post, c.athlete_id, files[i]), { uploading: false }); }
          catch (e) { c.photos = c.photos.filter(function (x) { return x !== slot; }); err.textContent = e.message; }
          drawChips();
        }
      });
      var form = h("form", { class: "csm-compose" }, answering, chips, h("div", { class: "csm-compose-row" }, attach, text, h("button", { type: "submit", class: "cs-btn cs-btn-primary" }, "Send")), err, file,
        h("div", { class: "cs-sub" }, "Sent as you. " + data.athlete.name + " sees your name and replies in the Athlevo app."));
      text.addEventListener("keydown", function (e) { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); form.requestSubmit(); } });
      form.addEventListener("submit", function (e) {
        e.preventDefault();
        if (c.photos.some(function (x) { return x.uploading; })) { err.textContent = "Wait for the photo to finish uploading."; return; }
        var words = text.value.trim(), pics = c.photos, answer = c.replyTo;
        if (!words && !pics.length) { err.textContent = "Write a message or attach a photo."; return; }
        err.textContent = ""; text.value = ""; text.style.height = ""; c.draft = ""; c.photos = [];
        p.answer(null); drawChips();
        c.scroll = null;
        store.send(c, words, pics, answer);
      });
      p.answer(c.replyTo); drawChips();
      return form;
    }

    /* ───────────── reply and react ───────────── */
    var openMenu = null;
    function closeMenu(back) {
      if (!openMenu) return;
      var m = openMenu; openMenu = null;
      m.node.remove();
      doc.removeEventListener("pointerdown", m.outside, true); doc.removeEventListener("keydown", m.key, true);
      if (back && m.from && m.from.isConnected) m.from.focus({ preventScroll: true });
    }
    function menu(p, id, from) {
      closeMenu();
      var c = p.c, m = store.find(c, id), data = store.info(c);
      if (!m || m.local || !data || !data.replies || !data.can_send) return;
      popMenu("Reply or react", [
        h("div", { class: "csm-menu-faces" }, REACTIONS.map(function (face) {
          return h("button", { type: "button", "aria-pressed": m.coach_reaction === face ? "true" : "false", "aria-label": (m.coach_reaction === face ? "Remove reaction " : "React ") + face,
            onclick: function () { closeMenu(true); store.react(c, id, face).catch(function (e) { if (opts.toast) opts.toast(e.message); }); } }, face);
        })),
        h("button", { type: "button", class: "csm-menu-item", onclick: function () { closeMenu(); startReply(p, id); } }, "Reply"),
        m.photo_only || !(global.navigator.clipboard) ? null : h("button", { type: "button", class: "csm-menu-item", onclick: function () { closeMenu(true); global.navigator.clipboard.writeText(m.body).then(function () { if (opts.toast) opts.toast("Copied"); }, function () {}); } }, "Copy text")], from);
    }
    function popMenu(label, parts, from) {
      var node = h("div", { class: "csm-menu", role: "dialog", "aria-label": label }, parts);
      root.appendChild(node);
      var box = from.getBoundingClientRect(), w = node.offsetWidth, tall = node.offsetHeight;
      node.style.left = Math.max(8, Math.min(box.left + box.width / 2 - w / 2, global.innerWidth - w - 8)) + "px";
      node.style.top = Math.max(8, box.top - tall - 8 > 8 ? box.top - tall - 8 : Math.min(box.bottom + 8, global.innerHeight - tall - 8)) + "px";
      openMenu = { node: node, from: from,
        outside: function (e) { if (!node.contains(e.target)) closeMenu(); },
        key: function (e) { if (e.key === "Escape") { e.stopPropagation(); closeMenu(true); } } };
      doc.addEventListener("pointerdown", openMenu.outside, true); doc.addEventListener("keydown", openMenu.key, true);
      node.querySelector("button").focus({ preventScroll: true });
    }
    function startReply(p, id) {
      var m = store.find(p.c, id);
      if (!m || !p.answer) return;
      p.answer(m); p.input.focus();
    }
    // Press and hold (or right-click) opens the menu; swiping a message to the right answers it.
    function messageActions(p) {
      var hold = null, start = null;
      function target(e) { var n = e.target.closest && e.target.closest(".csm-msg"); return n && !n.classList.contains("is-local") ? n : null; }
      function allowed() { var d = store.info(p.c); return Boolean(d && d.replies && d.can_send); }
      function stop() { clearTimeout(hold); if (start) start.node.style.transform = ""; start = null; }
      p.list.addEventListener("contextmenu", function (e) {
        var n = target(e);
        if (!n || !allowed() || e.target.closest("a") || String(global.getSelection())) return;
        e.preventDefault(); stop();
        if (!openMenu) menu(p, n.getAttribute("data-id"), n.querySelector(".csm-bubble"));
      });
      p.list.addEventListener("touchstart", function (e) {
        stop();
        var n = target(e);
        if (!n || !allowed() || e.touches.length !== 1 || e.touches[0].clientX < 24) return;
        start = { node: n, x: e.touches[0].clientX, y: e.touches[0].clientY, dx: 0, side: null };
        hold = setTimeout(function () { var id = n.getAttribute("data-id"); stop(); menu(p, id, n.querySelector(".csm-bubble")); }, 450);
      }, { passive: true });
      p.list.addEventListener("touchmove", function (e) {
        if (!start) return;
        var dx = e.touches[0].clientX - start.x, dy = e.touches[0].clientY - start.y;
        if (Math.max(Math.abs(dx), Math.abs(dy)) > 10) { clearTimeout(hold); if (start.side == null) start.side = dx > Math.abs(dy) * 1.4; }
        if (!start.side) return;
        if (e.cancelable) e.preventDefault();
        start.dx = Math.max(0, Math.min(dx, 72));
        start.node.style.transform = "translateX(" + start.dx + "px)";
      }, { passive: false });
      p.list.addEventListener("touchend", function () {
        var done = start && start.side && start.dx > 48 ? start.node.getAttribute("data-id") : null;
        stop();
        if (done) startReply(p, done);
      });
      p.list.addEventListener("touchcancel", stop);
    }
    // Scrolls to a message, loading earlier pages when it is further back.
    async function reveal(p, id) {
      for (var i = 0; i < 6 && !store.find(p.c, id) && p.c.before; i += 1) if (!(await loadOlder(p))) break;
      var had = p.made[id];
      if (current !== p) return;
      if (!had) { if (opts.toast) opts.toast("That message is further back. Scroll up to find it."); return; }
      had.node.scrollIntoView({ block: "center" });
      remember(p);
      had.node.classList.add("is-found");
      setTimeout(function () { had.node.classList.remove("is-found"); }, 1600);
    }

    /* ───────────── switching ───────────── */
    function show(athleteId, coachId, messageId) {
      var c = store.conv(athleteId, coachId), path = "messages/" + athleteId + (c.coach_id !== store.me ? "/" + c.coach_id : "");
      if (!current || current.c !== c) {
        if (!current && phone()) listScroll = global.scrollY || 0;
        leave();
        var p = panels[c.key];
        // A panel belongs to one conversation object; a forgotten one is made again.
        if (!p || p.c !== c) p = panels[c.key] = makePanel(c);
        current = p; p.used = Date.now();
        clear(pane).appendChild(p.root);
        root.classList.add("has-thread");
        draw(p);
        p.lastId = c.messages.length ? c.messages[c.messages.length - 1].id : null;
        p.jump.hidden = true;
        p.list.scrollTop = atEnd(p) ? p.list.scrollHeight : c.scroll.top;
        if (p.grow) p.grow();
        store.open(c);
        drawList();
        if (!touchDevice() && p.input) p.input.focus({ preventScroll: true });
        spare();
      }
      else store.unmark(c); // already on screen, marked from another device
      if (String(global.location.hash).replace(/^#\/?/, "") !== path) opts.go(path);
      if (messageId) reveal(current, messageId);
    }
    function leave() {
      closeMenu();
      if (current) { if (current.root.isConnected) place(current); store.close(current.c); current = null; }
    }
    function close() {
      var was = current;
      leave();
      root.classList.remove("has-thread");
      if (!pane.firstChild || was) clear(pane).appendChild(h("div", { class: "cs-empty csm-empty" }, "Choose a conversation."));
      drawList();
      if (was && phone()) global.scrollTo(0, listScroll);
    }
    function spare() {
      Object.keys(panels).map(function (k) { return panels[k]; }).filter(function (p) { return p !== current; })
        .sort(function (a, b) { return b.used - a.used; }).slice(PANELS - 1).forEach(function (p) { delete panels[p.c.key]; });
    }

    var off = store.on(function (type, c) {
      if (type === "draft") { var q = panels[c.key]; if (q && q.input) { q.input.value = c.draft; q.input.style.height = "auto"; q.grow(); } drawList(); return; }
      if (type === "inbox") { drawList(); if (current && !current.c.loaded) draw(current); return; }
      if (!current || current.c !== c) return; // another conversation: its own panel draws it when opened
      var p = current, l = p.list, end = atEnd(p), last = c.messages[c.messages.length - 1];
      p.olderFailed = type === "older-failed";
      if (type === "older") {
        // Earlier messages go in above; what the coach is reading stays where it is.
        var from = l.scrollHeight - l.scrollTop;
        draw(p); l.scrollTop = l.scrollHeight - from;
        return;
      }
      var top = l.scrollTop;
      draw(p);
      if (end) l.scrollTop = l.scrollHeight;
      else { l.scrollTop = top; if (last && last.id !== p.lastId && last.sender_role === "athlete") p.jump.hidden = false; }
      p.lastId = last && last.id;
    });

    drawList();
    if (opts.athleteId) show(opts.athleteId, opts.coachId); else close();
    store.loadInbox().then(function () { if (!dead) store.warm(); }, function (e) {
      if (dead || store.isLoaded() || e.message === "signed_out") return;
      clear(listBox); rowsMade = {};
      listBox.appendChild(h("div", { class: "cs-empty" }, h("b", null, "Messages could not load"), String(e.message || e)));
    });

    return {
      open: show, close: close, active: function () { return current && current.c; },
      destroy: function () { dead = true; leave(); off(); clearTimeout(searchTimer); }
    };
  }

  global.AthlevoStudioMessages = { mount: mount, MAX_PHOTOS: MAX_PHOTOS };
})(typeof window !== "undefined" ? window : globalThis);
