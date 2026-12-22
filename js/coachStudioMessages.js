/*
 * Coach Studio · Messages (inbox + per-athlete conversation).
 *
 * window.AthlevoStudioMessages.mount(el, opts)
 *   opts: { api(op, params), post(op, payload), go(path), toast(msg), me: { id, role },
 *           athleteId?, coachId?, onUnread(count) }
 *
 * Everything goes through Coach Studio's server (op=inbox / thread / message_send /
 * message_upload / message_search), which checks the assignment on every call. Nothing is sent
 * unless the coach presses Send: there are no automatic or scheduled messages.
 * Photos are shrunk in the browser (AthlevoScreenshots.shrink when loaded), uploaded to a one-time
 * signed link inside this conversation's private folder, and shown through 10-minute links.
 */
(function (global) {
  "use strict";
  var doc = global.document;
  var MAX_PHOTOS = 4;
  var POLL_MS = 15000;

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
    var st = { threads: [], filter: "", results: null, active: null, data: null, pending: [], timer: null, dead: false, sending: false };
    var listBox = h("div", { class: "csm-list", role: "list" });
    var pane = h("section", { class: "csm-pane", "aria-live": "polite" });
    var search = h("input", { class: "cs-input csm-search", type: "search", placeholder: "Search names or message text", "aria-label": "Search messages" });
    var root = h("div", { class: "csm" },
      h("aside", { class: "csm-side" }, search, listBox),
      pane);
    clear(el).appendChild(root);

    var searchTimer = null;
    search.addEventListener("input", function () {
      st.filter = search.value.trim();
      clearTimeout(searchTimer);
      if (st.filter.length < 2) { st.results = null; drawList(); return; }
      searchTimer = setTimeout(async function () {
        try { st.results = (await opts.api("message_search", { q: st.filter })).results; }
        catch (e) { st.results = []; }
        drawList();
      }, 300);
      drawList();
    });

    function threadKey(t) { return t.coach_id + ":" + t.athlete_id; }

    function drawList() {
      if (!st.loaded) return; // still showing placeholder rows
      clear(listBox);
      var f = st.filter.toLowerCase();
      var rows = st.threads.filter(function (t) { return !f || t.athlete_name.toLowerCase().indexOf(f) >= 0 || t.coach_name.toLowerCase().indexOf(f) >= 0; });
      if (!rows.length && !(st.results && st.results.length)) {
        listBox.appendChild(h("div", { class: "cs-empty" }, st.threads.length ? "No conversations match." : "No athletes to message yet. Conversations appear here once an athlete is assigned to you."));
      }
      rows.forEach(function (t) {
        var isActive = st.active && threadKey(st.active) === threadKey(t);
        listBox.appendChild(h("button", {
          type: "button", role: "listitem", class: "csm-row" + (isActive ? " is-active" : "") + (t.unread ? " is-unread" : ""),
          onclick: function () { open(t.athlete_id, t.coach_id); }
        },
          h("span", { class: "cs-avatar csm-avatar" }, initials(t.athlete_name)),
          h("span", { class: "csm-row-main" },
            h("span", { class: "csm-row-top" }, h("b", null, t.athlete_name), t.last ? h("span", { class: "csm-time" }, when(t.last.created_at)) : null),
            h("span", { class: "csm-row-sub" },
              t.last ? (t.last.sender_role === "coach" ? (t.is_mine ? "You: " : t.coach_name + ": ") : "") + t.last.body : "No messages yet"),
            !t.is_mine ? h("span", { class: "csm-tag" }, "Coach: " + t.coach_name + " · view only") : (!t.active ? h("span", { class: "csm-tag" }, "Not currently assigned") : null)),
          t.unread ? h("span", { class: "cs-count", "aria-label": t.unread + " unread" }, String(t.unread)) : null));
      });
      if (st.results && st.filter.length >= 2) {
        listBox.appendChild(h("div", { class: "csm-sep" }, st.results.length ? "Messages containing “" + st.filter + "”" : "No messages contain “" + st.filter + "”"));
        st.results.forEach(function (m) {
          listBox.appendChild(h("button", { type: "button", class: "csm-row csm-hit", onclick: function () { open(m.athlete_id, m.coach_id); } },
            h("span", { class: "csm-row-main" },
              h("span", { class: "csm-row-top" }, h("b", null, m.athlete_name), h("span", { class: "csm-time" }, when(m.created_at))),
              h("span", { class: "csm-row-sub" }, (m.sender_role === "coach" ? (m.is_mine ? "You: " : m.coach_name + ": ") : "") + m.body))));
        });
      }
    }

    async function loadInbox() {
      var d = await opts.api("inbox");
      st.threads = d.threads || []; st.loaded = true;
      if (opts.onUnread) opts.onUnread(d.unread || 0);
      drawList();
      return d;
    }

    function bubble(m, data) {
      var mine = m.sender_role === "coach";
      var who = mine ? (m.sender_name || data.coach.name || "Coach") : (data.athlete.name || "Athlete");
      var status = null;
      if (mine && data.coach.is_me) status = m.read_at ? "Read " + when(m.read_at) : "Sent";
      return h("div", { class: "csm-msg " + (mine ? "is-coach" : "is-athlete") },
        h("div", { class: "csm-meta" }, h("b", null, who), " · ", h("time", { datetime: m.created_at }, when(m.created_at))),
        h("div", { class: "csm-bubble" },
          m.attachments && m.attachments.length ? h("div", { class: "csm-photos" }, m.attachments.map(function (a) {
            return a.url
              ? h("a", { href: a.url, target: "_blank", rel: "noopener" }, h("img", { src: a.url, alt: "Photo from " + who, loading: "lazy" }))
              : h("span", { class: "csm-photo-missing" }, "Photo unavailable");
          })) : null,
          m.photo_only ? null : h("div", { class: "csm-text" }, m.body)),
        status ? h("div", { class: "csm-status" + (m.read_at ? " is-read" : "") }, status) : null);
    }

    function drawThread() {
      var data = st.data;
      clear(pane);
      if (!data) { pane.appendChild(h("div", { class: "cs-empty csm-empty" }, "Choose a conversation.")); return; }
      var t = data.thread;
      var head = h("div", { class: "csm-head" },
        h("button", { type: "button", class: "csm-back", "aria-label": "Back to all conversations", onclick: function () { opts.go("messages"); } }, "‹"),
        h("span", { class: "cs-avatar" }, initials(data.athlete.name)),
        h("a", { class: "csm-head-main", href: "#/athlete/" + data.athlete.id },
          h("b", null, data.athlete.name),
          h("div", { class: "cs-sub" }, data.coach.is_me ? "Your conversation" : "Conversation with " + data.coach.name + " (view only)")),
        h("div", { class: "csm-head-tools" },
          h("button", { type: "button", class: "cs-btn cs-btn-sm", onclick: function () { opts.go("athlete/" + data.athlete.id); } }, "Profile"),
          h("button", { type: "button", class: "cs-btn cs-btn-sm", onclick: function () { opts.go("athlete/" + data.athlete.id + "/training"); } }, "Training")));
      var list = h("div", { class: "csm-thread" });
      fillMessages(list, data);
      pane.appendChild(head);
      pane.appendChild(list);
      pane.appendChild(t.can_send ? composer(data) : h("div", { class: "csm-readonly" },
        data.coach.is_me ? "This assignment is view-only, so you cannot send messages." : "Only " + data.coach.name + " can reply in this conversation."));
      list.scrollTop = list.scrollHeight;
    }

    function fillMessages(list, data) {
      clear(list);
      var lastDay = null;
      if (!data.thread.messages.length) list.appendChild(h("div", { class: "cs-empty" }, "No messages yet. Anything you send appears in " + data.athlete.name + "'s Athlevo app under Coach."));
      data.thread.messages.forEach(function (m) {
        var day = new Date(m.created_at).toDateString();
        if (day !== lastDay) { list.appendChild(h("div", { class: "csm-day" }, dayLabel(m.created_at))); lastDay = day; }
        list.appendChild(bubble(m, data));
      });
    }

    // New messages without touching the composer: the draft, focus and keyboard stay as they are.
    function refreshMessages() {
      var list = pane.querySelector(".csm-thread");
      if (!list || !st.data) { drawThread(); return; }
      var nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
      fillMessages(list, st.data);
      if (nearBottom) list.scrollTop = list.scrollHeight;
    }

    function composer(data) {
      var text = h("textarea", { class: "csm-input", rows: 1, maxlength: 4000, placeholder: "Write to " + data.athlete.name + "…", "aria-label": "Message", enterkeyhint: "enter" });
      // Grows with the text up to a few lines, then scrolls.
      text.addEventListener("input", function () { text.style.height = "auto"; text.style.height = Math.min(text.scrollHeight, 160) + "px"; });
      var file = h("input", { type: "file", accept: "image/jpeg,image/png,image/webp,image/heic,image/heif", multiple: true, hidden: true });
      var chips = h("div", { class: "csm-chips" });
      var err = h("div", { class: "cs-error", role: "alert" });
      var sendBtn = h("button", { type: "submit", class: "cs-btn cs-btn-primary" }, "Send");
      var attachBtn = h("button", { type: "button", class: "cs-btn", disabled: data.thread.photos_enabled ? null : true, title: data.thread.photos_enabled ? "Attach photos" : "Photos need the messaging database update" }, "Photo");
      attachBtn.addEventListener("click", function () { file.click(); });
      function drawChips() {
        clear(chips);
        st.pending.forEach(function (p, i) {
          chips.appendChild(h("span", { class: "csm-chip" },
            p.preview ? h("img", { src: p.preview, alt: "" }) : null,
            p.uploading ? "Uploading…" : null,
            h("button", { type: "button", "aria-label": "Remove photo", onclick: function () { st.pending.splice(i, 1); drawChips(); } }, "×")));
        });
      }
      file.addEventListener("change", async function () {
        err.textContent = "";
        var files = Array.prototype.slice.call(file.files || []);
        file.value = "";
        for (var i = 0; i < files.length; i += 1) {
          if (st.pending.length >= MAX_PHOTOS) { err.textContent = "You can attach up to " + MAX_PHOTOS + " photos."; break; }
          var slot = { uploading: true };
          st.pending.push(slot); drawChips();
          try { Object.assign(slot, await uploadPhoto(opts.post, data.athlete.id, files[i]), { uploading: false }); }
          catch (e) { st.pending.splice(st.pending.indexOf(slot), 1); err.textContent = e.message; }
          drawChips();
        }
      });
      var form = h("form", { class: "csm-compose" }, chips, h("div", { class: "csm-compose-row" }, attachBtn, text, sendBtn), err, file,
        h("div", { class: "cs-sub" }, "Sent as you. " + data.athlete.name + " sees your name and replies in the Athlevo app."));
      text.addEventListener("keydown", function (e) { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); form.requestSubmit(); } });
      form.addEventListener("submit", async function (e) {
        e.preventDefault();
        if (st.sending) return;
        if (st.pending.some(function (p) { return p.uploading; })) { err.textContent = "Wait for the photo to finish uploading."; return; }
        var body = text.value.trim();
        var photos = st.pending.map(function (p) { return { path: p.path, bytes: p.bytes }; });
        if (!body && !photos.length) { err.textContent = "Write a message or attach a photo."; return; }
        st.sending = true; sendBtn.disabled = true; err.textContent = "";
        try {
          var out = await opts.post("message_send", { athlete_id: data.athlete.id, body: body, attachments: photos });
          st.pending = [];
          st.data.thread = out.thread;
          text.value = ""; text.style.height = "";
          drawChips();
          sendBtn.disabled = false;
          refreshMessages();
          var list = pane.querySelector(".csm-thread");
          if (list) list.scrollTop = list.scrollHeight;
          loadInbox().catch(function () {});
        } catch (ex) {
          err.textContent = ex.message;
          sendBtn.disabled = false;
        }
        st.sending = false;
      });
      if (!touchDevice()) setTimeout(function () { try { text.focus(); } catch (e) {} }, 0);
      return form;
    }

    // On a phone the conversation covers the screen, so there is a way back even before it loads.
    function backBar() {
      return h("div", { class: "csm-head csm-head-wait" }, h("button", { type: "button", class: "csm-back", "aria-label": "Back to all conversations", onclick: function () { opts.go("messages"); } }, "‹"));
    }
    function waiting() { clear(pane).appendChild(backBar()); pane.appendChild(h("div", { class: "cs-empty" }, "Loading…")); }

    async function open(athleteId, coachId) {
      var me = opts.me && opts.me.id;
      var path = "messages/" + athleteId + (coachId && coachId !== me ? "/" + coachId : "");
      if (String(global.location.hash).replace(/^#\/?/, "") !== path) { opts.go(path); return; }
      await show(athleteId, coachId || me);
    }

    async function show(athleteId, coachId) {
      st.pending = [];
      st.active = { athlete_id: athleteId, coach_id: coachId };
      root.classList.add("has-thread");
      drawList();
      waiting();
      try {
        st.data = await opts.api("thread", { athlete_id: athleteId, coach_id: coachId });
        drawThread();
        loadInbox().catch(function () {});
      } catch (e) {
        st.data = null;
        clear(pane).appendChild(backBar());
        pane.appendChild(h("div", { class: "cs-card cs-empty" }, h("b", null, e.status === 403 ? "Not available to you" : "Could not open this conversation"), String(e.message || e)));
      }
    }

    // While a conversation is open, new replies appear (and are marked read) without a refresh.
    // Polling pauses while a message is being written so the draft is never redrawn away.
    async function poll() {
      if (st.dead || !doc.body.contains(root)) { st.dead = true; return; }
      try {
        if (st.active && st.data && !st.sending && !st.pending.length) {
          var input = pane.querySelector(".csm-input");
          var draft = input ? input.value : "";
          var fresh = await opts.api("thread", { athlete_id: st.active.athlete_id, coach_id: st.active.coach_id });
          var before = st.data.thread.messages.map(function (m) { return m.id + (m.read_at || ""); }).join();
          var after = fresh.thread.messages.map(function (m) { return m.id + (m.read_at || ""); }).join();
          if (before !== after) {
            st.data = fresh;
            if (pane.querySelector(".csm-input") || !fresh.thread.can_send) refreshMessages();
            else { drawThread(); var again = pane.querySelector(".csm-input"); if (again && draft) again.value = draft; }
          }
        }
        await loadInbox();
      } catch (e) { /* keep the last view; the next poll retries */ }
      st.timer = setTimeout(poll, POLL_MS);
    }

    (async function init() {
      waiting();
      for (var i = 0; i < 6; i += 1) listBox.appendChild(h("div", { class: "csp-skel-row csm-skel" }));
      var inbox = loadInbox();
      // The conversation does not wait for the list; show() reports its own errors.
      if (opts.athleteId) { inbox.catch(function () {}); await show(opts.athleteId, opts.coachId || (opts.me && opts.me.id)); }
      await inbox;
      if (!opts.athleteId) drawThread();
      st.timer = setTimeout(poll, POLL_MS);
    })().catch(function (e) {
      if (st.data) { st.timer = setTimeout(poll, POLL_MS); return; }
      clear(listBox).appendChild(h("div", { class: "cs-empty" }, h("b", null, "Messages could not load"), String(e.message || e)));
      clear(pane).appendChild(backBar());
      pane.appendChild(h("div", { class: "cs-card cs-empty" }, h("b", null, "Messages could not load"), String(e.message || e)));
    });

    return { destroy: function () { st.dead = true; clearTimeout(st.timer); } };
  }

  global.AthlevoStudioMessages = { mount: mount, MAX_PHOTOS: MAX_PHOTOS };
})(typeof window !== "undefined" ? window : globalThis);
