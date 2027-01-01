/*
 * Coach Studio · conversations in memory (window.AthlevoStudioMessageStore).
 *
 * Keeps the inbox and the conversations a coach has opened, or is likely to open, so switching
 * between athletes is instant. js/coachStudioMessages.js only draws what is here.
 *
 * Rules this file keeps:
 *   - Every answer from the server is stored under the coach + athlete it was asked for, never under
 *     "the open conversation". A slow answer can therefore not appear in another athlete's chat.
 *   - Memory only. Nothing is written to the device. One store belongs to one signed-in user and is
 *     destroyed on sign-out; answers that arrive after that are dropped.
 *   - The server checks the assignment on every call. A conversation it refuses, or that is no longer
 *     in the inbox, is forgotten here too.
 *   - Loading ahead of time never marks a message as read. Only opening a conversation does.
 *
 *   - Loading ahead uses one lane for all of Coach Studio: one small request at a time, and none
 *     while something the coach asked for is still loading.
 *
 *   lane() -> { run(name, fn), enter(), leave() }
 *   create({ api, post, me, onUnread, lane, liveSince }) -> store
 *     onUnread(count, messages): count includes conversations marked as unread by hand, messages does not.
 *     A mark is this coach's own note. The server keeps it; the athlete's read receipt is never changed.
 *     liveSince() is when the live channel last connected, 0 without it. Since then every change is
 *     reported, so a conversation loaded after it does not have to be asked for again on opening.
 *     api(op, params) and post(op, payload) are Coach Studio's own authenticated calls.
 */
(function (global) {
  "use strict";
  var PAGE = 30;            // messages in the first page and in each older page
  var KEEP = 40;            // conversations kept in memory
  var BATCH = 6;            // conversations per request when loading ahead
  var WARM = 24;            // conversations loaded ahead of time: unread first, then the most recent
  var FRESH_MS = 60000;     // a conversation loaded ahead of time is good for this long
  var JUST_NOW_MS = 1500;   // opening again this quickly does not ask the server again

  function uuid() {
    var c = global.crypto;
    if (c && c.randomUUID) return c.randomUUID();
    var b = c.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    var hex = Array.prototype.map.call(b, function (x) { return (x + 256).toString(16).slice(1); }).join("");
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
  }
  function byTime(a, b) {
    if (Boolean(a.local) !== Boolean(b.local)) return a.local ? 1 : -1; // not saved yet: always last
    return a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  }

  // Runs what is loaded ahead of time: one at a time, only while nothing else is loading. With a
  // name, only the newest waiting request of that name is kept (moving over a list asks for the
  // row the pointer stopped on, not for every row it passed).
  function lane() {
    var queue = [], running = false, busy = 0;
    function next() {
      if (running || busy || !queue.length) return;
      var job = queue.shift();
      running = true;
      Promise.resolve().then(job.fn).then(job.done, job.done).then(function () { running = false; next(); });
    }
    return {
      run: function (name, fn) {
        if (name) queue = queue.filter(function (j) { if (j.name === name) j.done(); return j.name !== name; });
        return new Promise(function (done) { queue.push({ name: name, fn: fn, done: function () { done(); } }); next(); });
      },
      enter: function () { busy += 1; },
      leave: function () { busy = Math.max(0, busy - 1); next(); }
    };
  }

  function create(opts) {
    var ahead = opts.lane || lane();
    var liveSince = opts.liveSince || function () { return 0; };
    var me = String(opts.me.id);
    var convs = {};         // key -> conversation
    var threads = [];       // inbox rows, newest first
    var loaded = false, dead = false, unread = -1, arrived = -1;
    var marks = {};         // key -> what was just marked here, until an inbox asked for afterwards says the same
    var listeners = [];
    var inboxCall = null, inboxAgain = false;

    function key(coachId, athleteId) { return (coachId || me) + ":" + athleteId; }
    function emit(type, conv) { if (!dead) listeners.slice().forEach(function (fn) { fn(type, conv); }); }
    function row(k) { return threads.filter(function (t) { return key(t.coach_id, t.athlete_id) === k; })[0] || null; }

    function conv(athleteId, coachId) {
      var k = key(coachId, athleteId);
      if (!convs[k]) {
        convs[k] = { key: k, athlete_id: athleteId, coach_id: coachId || me, info: null, messages: [], loaded: false, before: null,
          at: 0, from: 0, changedAt: 0, asked: 0, applied: 0, call: null, olderCall: null, error: null, used: Date.now(),
          draft: "", photos: [], replyTo: null, scroll: null, seenAt: "", queue: Promise.resolve() };
        trim();
      }
      return convs[k];
    }
    // Words from elsewhere in the studio, put in the composer for the coach to read and send. Never sent from here.
    function setDraft(athleteId, text) { var c = conv(athleteId); c.draft = String(text || ""); emit("draft", c); return c; }
    function trim() {
      var idle = Object.keys(convs).map(function (k) { return convs[k]; }).filter(function (c) {
        return !c.active && !c.draft && !c.photos.length && !c.messages.some(function (m) { return m.local; });
      }).sort(function (a, b) { return a.used - b.used; });
      for (var n = Object.keys(convs).length - KEEP; n > 0 && idle.length > 1; n -= 1) delete convs[idle.shift().key];
    }
    // What the header and composer need before the conversation itself has arrived.
    function info(c) {
      if (c.info) return c.info;
      var t = row(c.key);
      return t ? { athlete: { id: t.athlete_id, name: t.athlete_name }, coach: { id: t.coach_id, name: t.coach_name, is_me: t.is_mine }, can_send: t.can_send, partial: true } : null;
    }

    /* ── inbox ── */
    function publish() {
      var n = 0, real = 0;
      threads.forEach(function (t) { if (t.is_mine) { real += t.unread; n += t.unread || (t.marked_unread ? 1 : 0); } });
      if (n !== unread || real !== arrived) { unread = n; arrived = real; if (opts.onUnread) opts.onUnread(n, real); }
      emit("inbox");
    }
    function applyInbox(d, startedAt) {
      threads = (d.threads || []).map(function (t) {
        var c = convs[key(t.coach_id, t.athlete_id)];
        // Already on screen here: an answer from a moment earlier must not bring the count back.
        if (c && t.unread && t.last && c.seenAt && Date.parse(t.last.created_at) <= Date.parse(c.seenAt)) t.unread = 0;
        var mark = marks[key(t.coach_id, t.athlete_id)];
        if (mark && mark.at >= startedAt) t.marked_unread = mark.on;
        return t;
      });
      loaded = true;
      var keep = {};
      threads.forEach(function (t) { keep[key(t.coach_id, t.athlete_id)] = true; });
      Object.keys(convs).forEach(function (k) { if (!keep[k] && !convs[k].active) delete convs[k]; });
      publish();
      // Opened from a link before the list was here: opening it still clears the mark.
      Object.keys(convs).forEach(function (k) { var c = convs[k]; if (c.blind) { c.blind = false; if (c.active) unmark(c); } });
    }
    // One request at a time; asking again while one is running runs exactly one more afterwards.
    function loadInbox() {
      if (inboxCall) { inboxAgain = true; return inboxCall; }
      var startedAt = Date.now();
      inboxCall = opts.api("inbox").then(function (d) {
        if (!dead) applyInbox(d, startedAt);
        return d;
      }).finally(function () {
        inboxCall = null;
        if (inboxAgain && !dead) { inboxAgain = false; loadInbox().catch(function () {}); }
      });
      return inboxCall;
    }
    // Keeps the list right after something happened here, without asking the server.
    function touchRow(c) {
      var t = row(c.key), last = c.messages[c.messages.length - 1];
      if (!t || !last) return;
      if (!t.last || last.local || Date.parse(last.created_at) >= Date.parse(t.last.created_at)) {
        t.last = { body: last.body.replace(/\s+/g, " ").slice(0, 140), sender_role: last.sender_role, created_at: last.created_at };
      }
      threads.sort(function (a, b) {
        if (Boolean(a.last) !== Boolean(b.last)) return a.last ? -1 : 1;
        if (a.last && b.last) return Date.parse(b.last.created_at) - Date.parse(a.last.created_at);
        return a.athlete_name.localeCompare(b.athlete_name);
      });
    }

    /* ── one conversation ── */
    // Joins an answer with what is already here. Nothing seen before is lost, a receipt never goes
    // back to unread, and photo links that still work are kept so the pictures do not reload.
    function merge(c, list, startedAt) {
      var byId = {};
      c.messages.forEach(function (m) { byId[m.id] = m; });
      list.forEach(function (m) {
        var old = byId[m.id];
        if (old && !old.local) {
          if (old.read_at && !m.read_at) m.read_at = old.read_at;
          if (old.reactAt && old.reactAt >= startedAt) {
            m.reactAt = old.reactAt;
            if (old.coach_reaction) m.coach_reaction = old.coach_reaction; else delete m.coach_reaction;
          }
          (m.attachments || []).forEach(function (a, i) {
            var was = (old.attachments || [])[i];
            if (was && was.url && was.until > Date.now()) { a.url = was.url; a.until = was.until; delete a.deferred; }
          });
        }
        if (old && old.previews) m.previews = old.previews; // a photo sent from here is already on screen
        (m.attachments || []).forEach(function (a) { if (a.url && !a.until) a.until = Date.now() + 240000; });
        byId[m.id] = m;
      });
      c.messages = Object.keys(byId).map(function (id) { return byId[id]; }).sort(byTime);
    }
    function newest(c) { for (var i = c.messages.length - 1; i >= 0; i -= 1) if (!c.messages[i].local) return c.messages[i]; return null; }

    function apply(c, d, asked, startedAt) {
      if (asked < c.applied) return false; // a newer answer is already shown
      c.applied = asked;
      var list = d.thread.messages, known = newest(c);
      // So many new messages that this page does not reach the ones already here: start again from it.
      if (known && list.length && d.thread.has_more && list[0].created_at > known.created_at) {
        c.messages = c.messages.filter(function (m) { return m.local; });
        c.before = d.thread.before;
      } else if (!c.loaded) c.before = d.thread.before || null;
      merge(c, list, startedAt);
      c.info = { athlete: d.athlete, coach: d.coach, can_send: d.thread.can_send, photos: d.thread.photos_enabled, replies: d.thread.replies_enabled };
      c.loaded = true; c.error = null;
      // Something changed while this was on its way: use it, but ask again next time.
      c.at = startedAt > c.changedAt || !c.changedAt ? Date.now() : 0; c.from = startedAt;
      return true;
    }
    function refused(c, e) {
      c.error = e;
      if (e && (e.status === 403 || e.status === 404)) { c.messages = []; c.info = null; c.loaded = false; c.before = null; c.at = 0; }
    }

    // Asks for the newest page. mark = the coach is looking at it, so the server records it as read.
    function refresh(c, o) {
      var mark = Boolean(o && o.mark);
      if (c.call && (c.call.mark || !mark)) {
        // Something changed after that question was asked: ask once more when it is answered.
        if (o && o.news) c.call.again = true;
        return c.call.promise;
      }
      var asked = c.asked += 1, startedAt = Date.now();
      var call = { mark: mark };
      call.promise = opts.api("thread", { athlete_id: c.athlete_id, coach_id: c.coach_id, limit: PAGE, peek: mark ? null : 1 }).then(function (d) {
        if (dead || convs[c.key] !== c) return;
        if (!apply(c, d, asked, startedAt)) return;
        if (mark) seen(c);
        emit("conv", c);
      }, function (e) {
        if (dead || e.message === "signed_out") return;
        if (asked >= c.applied) { refused(c, e); emit("conv", c); }
      }).finally(function () {
        if (c.call !== call) return;
        c.call = null;
        if (call.again && !dead && convs[c.key] === c) refresh(c, { mark: mark && c.active });
      });
      c.call = call;
      return call.promise;
    }
    function seen(c) {
      var last = newest(c), t = row(c.key);
      if (last && last.created_at > c.seenAt) c.seenAt = last.created_at;
      if (t && t.unread && c.info && c.info.coach.is_me && last && Date.parse(t.last.created_at) <= Date.parse(last.created_at) + 1) { t.unread = 0; publish(); }
    }
    // Loaded while the live channel was already on, nothing reported since, and every photo link works.
    function current(c) {
      var since = liveSince();
      return Boolean(since && c.from >= since && Date.now() - c.at < FRESH_MS && !behind(c) && c.messages.every(function (m) {
        return (m.attachments || []).every(function (a) { return !a.deferred && (!a.until || a.until > Date.now()); });
      }));
    }
    // The list knows a newer message than the conversation does.
    function behind(c) {
      var t = row(c.key), last = newest(c);
      return Boolean(t && t.last && (!last || Date.parse(t.last.created_at) > Date.parse(last.created_at)));
    }
    // The coach opened it. Shows what is here at once; the refresh runs behind it.
    function open(c) {
      c.active = true; c.used = Date.now();
      var t = row(c.key);
      if (loaded) unmark(c); else c.blind = true;
      if (c.loaded && !c.error && !(t && t.unread) && (Date.now() - c.at < JUST_NOW_MS || current(c))) return Promise.resolve();
      return refresh(c, { mark: true });
    }
    function close(c) { c.active = false; c.used = Date.now(); }

    /* ── marked as read or unread by hand ── */
    // Shows at once; goes back if the server refuses. In the order asked, and never before an opening that is still on its way.
    function mark(c, on) {
      var t = row(c.key);
      if (!t || !t.is_mine || !t.last) return Promise.resolve();
      var was = { marked: Boolean(t.marked_unread), unread: t.unread, seenAt: c.seenAt }, mine = marks[c.key] = { on: on, at: Infinity };
      t.marked_unread = on;
      if (!on && t.unread) { t.unread = 0; if (t.last.created_at > c.seenAt) c.seenAt = t.last.created_at; }
      publish();
      var before = Promise.all([c.marking, c.call && c.call.mark ? c.call.promise : null].map(function (p) { return Promise.resolve(p).catch(function () {}); }));
      var run = before.then(function () {
        return opts.post("message_mark", on ? { athlete_id: c.athlete_id, unread: true } : { athlete_id: c.athlete_id, unread: false, up_to: was.unread ? t.last.created_at : null });
      }).then(function () { mine.at = Date.now(); }, function (e) {
        if (marks[c.key] === mine) {
          delete marks[c.key];
          var now = row(c.key);
          if (now && !dead) { now.marked_unread = was.marked; if (!on && was.unread) { c.seenAt = was.seenAt; now.unread = was.unread; } publish(); }
        }
        throw e;
      });
      c.marking = run;
      return run;
    }
    // Opening it, or answering it, settles the mark. If that cannot be saved the mark is simply still there.
    function unmark(c) { var t = row(c.key); if (t && t.marked_unread) mark(c, false).catch(function () {}); }
    // The athlete wrote last. A reply that could not be sent does not count as one.
    function needsReply(t) {
      if (!t.is_mine || !t.can_send || !t.last) return false;
      var c = convs[key(t.coach_id, t.athlete_id)], last = c && c.messages[c.messages.length - 1];
      if (last && last.local === "failed") { var saved = newest(c); return Boolean(saved && saved.sender_role === "athlete"); }
      return t.last.sender_role === "athlete";
    }

    // New links for one message's photos, in order.
    function photoLinks(c, id) {
      return opts.api("message_photos", { athlete_id: c.athlete_id, coach_id: c.coach_id, message_id: id }).then(function (d) { return d.photos || []; });
    }

    function older(c) {
      if (c.olderCall || !c.before || !c.loaded) return c.olderCall || Promise.resolve(false);
      var from = c.before, startedAt = Date.now();
      c.olderCall = opts.api("thread", { athlete_id: c.athlete_id, coach_id: c.coach_id, limit: PAGE, before: from, peek: 1 }).then(function (d) {
        c.olderCall = null;
        if (dead || convs[c.key] !== c || c.before !== from) return false;
        c.before = d.thread.before || null;
        merge(c, d.thread.messages, startedAt);
        emit("older", c);
        return true;
      }, function (e) { c.olderCall = null; emit("older-failed", c); throw e; });
      return c.olderCall;
    }

    /* ── ahead of time ── */
    function prefetch(list, name) {
      return ahead.run(name || null, function () { return dead ? null : loadAhead(list); });
    }
    function loadAhead(list) {
      var want = list.filter(function (c) { return !c.active && !c.call && !c.warming && (!c.loaded || Date.now() - c.at > FRESH_MS); });
      var mine = want.filter(function (c) { return c.coach_id === me; }).slice(0, BATCH);
      want.filter(function (c) { return c.coach_id !== me; }).slice(0, 2).forEach(function (c) { refresh(c); });
      if (!mine.length) return Promise.resolve();
      var startedAt = Date.now();
      var asked = mine.map(function (c) { c.warming = true; return c.asked += 1; });
      return opts.api("threads", { athlete_ids: mine.map(function (c) { return c.athlete_id; }).join(","), limit: PAGE }).then(function (d) {
        if (dead) return;
        (d.threads || []).forEach(function (t) {
          var i = mine.map(function (c) { return c.key; }).indexOf(key(t.coach.id, t.athlete.id));
          if (i < 0 || convs[mine[i].key] !== mine[i]) return;
          if (apply(mine[i], t, asked[i], startedAt)) emit("conv", mine[i]);
        });
      }, function () { /* opening the conversation asks again */ }).finally(function () { mine.forEach(function (c) { c.warming = false; }); });
    }
    // Unread first, then the most recent.
    function warm() {
      var conn = global.navigator && global.navigator.connection;
      if (conn && conn.saveData) return Promise.resolve();
      var rows = threads.filter(function (t) { return t.is_mine && t.last; });
      rows = rows.filter(function (t) { return t.unread; }).concat(rows.filter(function (t) { return !t.unread; })).slice(0, WARM);
      // One small request after another, so it never competes with what the coach is doing.
      return (function next(from) {
        if (dead || from >= rows.length) return Promise.resolve();
        return prefetch(rows.slice(from, from + BATCH).map(function (t) { return conv(t.athlete_id, t.coach_id); })).then(function () { return next(from + BATCH); });
      })(0);
    }

    /* ── sending and reacting ── */
    // The message appears at once. Messages in one conversation are saved in the order written.
    function send(c, body, photos, replyTo) {
      var m = { id: uuid(), local: "sending", sender_role: "coach", body: body || "Photo", photo_only: !body, created_at: new Date().toISOString(), read_at: null };
      if (photos && photos.length) { m.previews = photos.map(function (p) { return p.preview; }); m.files = photos.map(function (p) { return { path: p.path, bytes: p.bytes }; }); m.attachments = photos.map(function (p) { return { type: "image/jpeg", url: p.preview }; }); }
      if (replyTo) m.reply_to = { id: replyTo.id, sender_role: replyTo.sender_role, body: replyTo.body.replace(/\s+/g, " ").slice(0, 160) };
      c.messages.push(m);
      touchRow(c); emit("inbox"); emit("conv", c);
      return deliver(c, m);
    }
    function deliver(c, m) {
      m.local = "sending"; m.problem = null;
      var run = c.queue.then(function () {
        if (dead || c.messages.indexOf(m) < 0) return;
        return opts.post("message_send", { athlete_id: c.athlete_id, body: m.photo_only ? "" : m.body, attachments: m.files || [], reply_to: m.reply_to ? m.reply_to.id : null, client_id: m.id, brief: true }).then(function (out) {
          if (dead) return;
          merge(c, [out.message], Date.now());
          touchRow(c);
          var t = row(c.key);
          if (t && t.marked_unread) { t.marked_unread = false; marks[c.key] = { on: false, at: Date.now() }; publish(); } // the server did the same
          else emit("inbox");
          emit("conv", c);
        }, function (e) {
          if (dead) return;
          m.local = "failed"; m.problem = e.message;
          emit("inbox"); emit("conv", c);
        });
      });
      c.queue = run.catch(function () {});
      return run;
    }
    function retry(c, id) { var m = find(c, id); if (m && m.local === "failed") { deliver(c, m); emit("conv", c); } }
    function discard(c, id) { c.messages = c.messages.filter(function (m) { return !(m.id === id && m.local === "failed"); }); emit("conv", c); }
    function find(c, id) { return c.messages.filter(function (m) { return m.id === id; })[0] || null; }
    function react(c, id, emoji) {
      var m = find(c, id);
      if (!m || m.local) return Promise.resolve();
      var was = m.coach_reaction || null, next = was === emoji ? null : emoji;
      m.reactAt = Infinity; m.coach_reaction = next;
      emit("conv", c);
      return opts.post("message_react", { athlete_id: c.athlete_id, message_id: id, emoji: next }).then(function () {
        var now = find(c, id); if (now) now.reactAt = Date.now();
      }, function (e) {
        var now = find(c, id);
        if (now && now.coach_reaction === next) { now.coach_reaction = was; }
        if (now) now.reactAt = 0;
        emit("conv", c);
        throw e;
      });
    }

    /* ── something changed on the server (live note, or coming back to the tab) ── */
    var noteTimer = null, noted = {};
    function changed(note, looking) {
      if (dead || !note || !note.athlete_id) return;
      // A new message in a conversation not opened yet: have it ready, it is likely the next one opened.
      var c = note.kind === "message" ? conv(note.athlete_id, note.coach_id) : convs[key(note.coach_id, note.athlete_id)], t = c ? row(c.key) : null;
      // Our own doing, already on this screen.
      if (note.by === "coach" && String(note.coach_id) === me) {
        if (note.kind === "message" && c && find(c, note.id)) return;
        if (note.kind === "reaction" && c && c.messages.some(function (m) { return m.reactAt && (m.reactAt === Infinity || Date.now() - m.reactAt < 3000); })) return;
        if (note.kind === "read" && c && !(t && t.unread)) return;
      }
      if (c && c.active && looking()) refresh(c, { mark: true, news: true });
      else if (c) { c.at = 0; noted[c.key] = c; }
      if (c) c.changedAt = Date.now();
      if (note.kind === "reaction" && !noted[c && c.key]) return;
      clearTimeout(noteTimer);
      noteTimer = setTimeout(function () {
        var list = Object.keys(noted).map(function (k) { return noted[k]; }); noted = {};
        list.filter(function (x) { return x.active; }).forEach(function (x) { refresh(x, { mark: looking(), news: true }); });
        prefetch(list);
        loadInbox().catch(function () {});
      }, 300);
    }
    function stale() { Object.keys(convs).forEach(function (k) { convs[k].at = 0; }); }

    return {
      me: me, conv: conv, setDraft: setDraft, info: info, row: function (c) { return row(c.key); }, find: find,
      threads: function () { return threads; }, isLoaded: function () { return loaded; }, unread: function () { return Math.max(0, unread); },
      loadInbox: loadInbox, open: open, close: close, refresh: refresh, older: older, photoLinks: photoLinks, behind: behind, prefetch: prefetch, warm: warm,
      mark: mark, unmark: unmark, needsReply: needsReply, view: { filter: "all" },
      send: send, retry: retry, discard: discard, react: react, changed: changed, stale: stale,
      on: function (fn) { listeners.push(fn); return function () { listeners = listeners.filter(function (x) { return x !== fn; }); }; },
      destroy: function () { dead = true; clearTimeout(noteTimer); listeners = []; convs = {}; threads = []; }
    };
  }

  global.AthlevoStudioMessageStore = { create: create, lane: lane, PAGE: PAGE };
})(typeof window !== "undefined" ? window : globalThis);
