/*
 * Athlevo Coach Studio on a phone (window.AthlevoStudioMobile).
 *
 * js/coachStudio.js owns sign-in, permissions, data, caching and every dialog. This file only draws
 * the phone version of the everyday pages (Home, Athletes, an athlete, Reports, Check-ins,
 * Priority Actions, Onboarding, More) from the same server data. Screens wider than 760px never
 * use it, so the desktop workspace is unchanged.
 *
 *   AthlevoStudioMobile.create(ctx) -> { pages, sheet, skeleton, install }
 *
 * Nothing private is stored on the device. The one saved flag remembers that the "add to Home
 * Screen" card was closed.
 */
(function (global) {
  "use strict";
  var doc = global.document;
  var installEvent = null;
  if (global.addEventListener) {
    global.addEventListener("beforeinstallprompt", function (e) { e.preventDefault(); installEvent = e; });
    global.addEventListener("appinstalled", function () { installEvent = null; });
  }
  var ICON = {
    message: "M21 12a8 8 0 0 1-8 8H5l-2 2V12a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8z",
    check: "M4 12.5l5 5L20 6.5",
    note: "M5 4h14v12l-4 4H5zM9 9h6M9 13h4",
    flag: "M6 21V4h12l-3 4 3 4H6",
    refresh: "M20 11a8 8 0 1 0-2.3 6M20 5v6h-6",
    plus: "M12 5v14M5 12h14",
    filter: "M4 7h16M7 12h10M10 17h4"
  };

  function isStandalone() {
    return Boolean((global.matchMedia && global.matchMedia("(display-mode: standalone)").matches) || (global.navigator && global.navigator.standalone === true));
  }
  function isIos() {
    var nav = global.navigator || {};
    return /iPad|iPhone|iPod/.test(nav.userAgent || "") || (nav.platform === "MacIntel" && nav.maxTouchPoints > 1);
  }

  function create(ctx) {
    var h = ctx.h, append = ctx.append, clear = ctx.clear, api = ctx.api, post = ctx.post, go = ctx.go, toast = ctx.toast;
    var state = ctx.state, counts = ctx.counts;
    var F = ctx.fmt, M = ctx.modals, P = ctx.parts;
    var reload = function () { ctx.router(); };

    /* ───────────── bottom sheet ───────────── */
    // content: a node, a list of nodes, or a list of { label, sub, danger, onclick } choices.
    function sheet(title, content) {
      var opener = doc.activeElement;
      var card = h("div", { class: "cs-sheet-card" });
      var wrap = h("div", { class: "cs-sheet csp-sheet", role: "dialog", "aria-modal": "true", "aria-label": title }, card);
      function close() {
        if (!wrap.parentNode) return;
        wrap.remove();
        doc.removeEventListener("keydown", onKey);
        try { if (opener && opener.isConnected) opener.focus({ preventScroll: true }); } catch (e) {}
      }
      function onKey(e) { if (e.key === "Escape") close(); }
      var closeBtn = h("button", { type: "button", class: "csp-x", "aria-label": "Close", onclick: close }, "×");
      append(card, [h("div", { class: "cs-sheet-grab", "aria-hidden": "true" }), h("div", { class: "csp-sheet-head" }, h("h2", null, title), closeBtn)]);
      if (Array.isArray(content) && content.length && content.every(function (c) { return !c || (c.label && c.onclick); })) {
        append(card, h("div", { class: "csp-choices" }, content.filter(Boolean).map(function (c) {
          return h("button", { type: "button", class: "csp-choice" + (c.danger ? " is-danger" : ""), onclick: function () { close(); c.onclick(); } },
            h("span", null, c.label), c.sub ? h("small", null, c.sub) : null);
        })));
      } else append(card, content);
      wrap.addEventListener("click", function (e) { if (e.target === wrap) close(); });
      doc.addEventListener("keydown", onKey);
      doc.body.appendChild(wrap);
      closeBtn.focus({ preventScroll: true });
      return { close: close, card: card };
    }

    /* ───────────── small pieces ───────────── */
    function iconBtn(icon, label, onclick, cls) {
      return h("button", { type: "button", class: "csp-icon" + (cls ? " " + cls : ""), "aria-label": label, onclick: onclick }, ctx.svgIcon(ICON[icon]));
    }
    function avatar(name) { return h("span", { class: "cs-avatar csp-avatar", "aria-hidden": "true" }, F.initials(name)); }
    function section(title, aside, body, cls) {
      return h("section", { class: "csp-section" + (cls ? " " + cls : "") }, h("div", { class: "csp-section-head" }, h("h2", null, title), aside || null), body);
    }
    function link(href, label) { return h("a", { class: "csp-link", href: href }, label); }
    function empty(title, body) { return h("div", { class: "csp-card csp-empty" }, title ? h("b", null, title) : null, body); }
    function stat(value, label, alert) { return h("div", { class: "csp-stat" + (alert ? " is-alert" : "") }, h("b", null, value), h("span", null, label)); }
    function segmented(items, label) {
      return h("div", { class: "csp-seg", role: "group", "aria-label": label }, items.map(function (i) {
        return h("button", { type: "button", "aria-pressed": i.on ? "true" : "false", onclick: i.onclick }, i.label, i.count ? h("span", { class: "csp-seg-n" }, String(i.count)) : null);
      }));
    }
    function messagePath(a) {
      return "messages/" + a.id + (a.coach_id && a.coach_id !== state.boot.me.id ? "/" + a.coach_id : "");
    }
    // Same, when a list only knows the athlete's id: the directory says who coaches them.
    function messagePathFor(id) {
      var known = ctx.peek("athletes");
      return messagePath((known && known.athletes.filter(function (x) { return x.id === id; })[0]) || { id: id });
    }
    function skeleton(rows) {
      var out = h("div", { class: "csp-skel", role: "status", "aria-label": "Loading" });
      for (var i = 0; i < (rows || 5); i += 1) out.appendChild(h("div", { class: "csp-skel-row" }));
      return out;
    }
    function subscriptionLine(a) {
      var e = a.enrollment, b = a.billing;
      if (b && a.membership === "free") return { text: "Free app", tone: "" };
      if (b && a.membership === "trial") return { text: b.label + (b.detail ? " · " + b.detail.replace(/\d{4}-\d{2}-\d{2}/g, function (d) { return F.fmtDate(d); }) : ""), tone: "amber" };
      if (!e) return { text: b ? b.label : "No subscription recorded", tone: "" };
      var tier = F.TIER_LABEL[e.tier] || "Coaching", d = a.days_to_expiry;
      if (d == null) return { text: tier, tone: "" };
      if (d < 0) return { text: tier + " · expired " + (d === -1 ? "yesterday" : Math.abs(d) + " days ago"), tone: "red" };
      if (d <= 7) return { text: tier + " · ends " + (d === 0 ? "today" : d === 1 ? "tomorrow" : "in " + d + " days"), tone: "amber" };
      return { text: tier + " · ends " + F.fmtDate(e.period_end, true), tone: "" };
    }
    function trainingLine(a) {
      var ad = a.adherence || {}, bits = [];
      bits.push(ad.planned ? ad.completed + " of " + ad.planned + " workouts done" : "No recent plan");
      bits.push(a.last_report_at ? "reported " + F.ago(a.last_report_at) : "no reports yet");
      return bits.join(" · ");
    }

    /* ───────────── priority actions ───────────── */
    function actionMenu(a, onChange) {
      sheet(a.athlete_name || "Action", [
        { label: "Record a check-in", onclick: function () { M.checkin({ athlete_id: a.athlete_id, athlete_name: a.athlete_name, action_id: a.id, reason: P.suggestFromRule(a.rule_key) }, onChange); } },
        { label: "Schedule a follow-up", onclick: function () { M.followUp(a, onChange); } },
        { label: "Add a note", onclick: function () { M.actionNote(a, onChange); } },
        { label: state.boot.me.role === "coach" ? "Assign or escalate" : "Assign", onclick: function () { M.assign(a, onChange); } },
        a.status === "open" ? { label: "Mark in progress", onclick: function () { P.updateAction(a, { status: "in_progress" }, onChange); } } : null
      ]);
    }
    function actionCard(a, onChange, o) {
      var resolved = a.status === "resolved", hide = o && o.hideName;
      return h("article", { class: "csp-card csp-action lvl-edge-" + a.attention_level },
        h("div", { class: "csp-row-top" },
          hide ? h("b", null, F.RULE_LABEL[a.rule_key] || a.rule_key) : h("a", { class: "csp-name", href: "#/athlete/" + a.athlete_id }, a.athlete_name),
          F.priPill(a.priority)),
        hide ? null : h("div", { class: "csp-eyebrow" }, F.RULE_LABEL[a.rule_key] || a.rule_key),
        h("p", { class: "csp-text" }, a.reason),
        a.recommended_action && !resolved ? h("p", { class: "csp-next" }, h("b", null, "Next: "), a.recommended_action) : null,
        a.rule_key === "pain_reported" ? h("p", { class: "csp-next" }, "For a coach to assess. Coach Studio does not diagnose or recommend treatment.") : null,
        a.follow_up_on || a.assigned_to_name ? h("p", { class: "csp-sub" }, [a.follow_up_on ? "Follow up " + F.fmtDate(a.follow_up_on) : null, a.assigned_to_name ? "Assigned to " + a.assigned_to_name : null].filter(Boolean).join(" · ")) : null,
        resolved
          ? h("div", { class: "csp-buttons" }, h("span", { class: "csp-sub" }, "Resolved " + F.fmtDateTime(a.resolved_at)), h("button", { type: "button", class: "cs-btn", onclick: function () { P.updateAction(a, { status: "open", note: "Reopened" }, onChange); } }, "Reopen"))
          : h("div", { class: "csp-buttons" },
            h("button", { type: "button", class: "cs-btn cs-btn-primary", onclick: function () { M.resolve(a, onChange); } }, "Resolve"),
            hide ? null : h("a", { class: "cs-btn", href: "#/" + messagePathFor(a.athlete_id) }, "Message"),
            h("button", { type: "button", class: "cs-btn csp-dots", "aria-label": "More options", onclick: function () { actionMenu(a, onChange); } }, "•••")));
    }
    // One card per athlete, most urgent first, so one athlete with five signals is one thing to do.
    function groupByAthlete(list) {
      var seen = {}, out = [];
      list.forEach(function (a) {
        if (!seen[a.athlete_id]) { seen[a.athlete_id] = { id: a.athlete_id, name: a.athlete_name, priority: a.priority, level: a.attention_level, items: [] }; out.push(seen[a.athlete_id]); }
        seen[a.athlete_id].items.push(a);
      });
      return out;
    }

    /* ───────────── Home ───────────── */
    async function pageHome(main) {
      var first = String(state.boot.me.name || "").replace(/^coach\s+/i, "").split(" ")[0];
      var hour = Number(new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", timeZone: "Asia/Manila" }).format(new Date()));
      ctx.setTitle((hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening") + (first ? ", " + first : ""), iconBtn("refresh", "Refresh", ctx.hardRefresh));
      var both = await Promise.all([api("overview"), api("athletes")]);
      var d = both[0], athletes = both[1].athletes || [], m = d.metrics;
      ctx.schemaNote(d);
      counts.actions = d.open_actions; counts.reports = m.unreviewed_reports.value || 0; ctx.renderNav();

      var tiles = h("div", { class: "csp-tiles" },
        tile("Unread messages", counts.messages || 0, "#/messages", (counts.messages || 0) > 0),
        tile("Reports to review", counts.reports, "#/reports"),
        tile("Priority actions", d.open_actions || 0, "#/actions", (m.urgent.value || 0) > 0),
        tile("Check-ins due", m.outstanding_checkins.value || 0, "#/checkins"));

      var groups = groupByAthlete(d.queue || []);
      var priority = section("Needs you first", d.open_actions ? link("#/actions", "See all " + d.open_actions) : null,
        groups.length ? h("div", { class: "csp-card csp-list" }, groups.slice(0, 5).map(function (g) {
          return h("a", { class: "csp-item lvl-edge-" + g.level, href: "#/athlete/" + g.id },
            h("span", { class: "csp-item-main" },
              h("span", { class: "csp-row-top" }, h("b", null, g.name), F.priPill(g.priority)),
              h("span", { class: "csp-clamp" }, g.items[0].reason),
              g.items.length > 1 ? h("span", { class: "csp-sub" }, "+ " + (g.items.length - 1) + " more: " + g.items.slice(1, 3).map(function (x) { return F.RULE_LABEL[x.rule_key] || x.rule_key; }).join(", ")) : null));
        })) : empty("Nothing needs you right now", "Pain reports, missed training, renewals and other signals appear here."));

      var fresh = athletes.filter(function (a) { return a.newly_enrolled || (a.created_at && Date.now() - Date.parse(a.created_at) < 14 * 86400000); })
        .sort(function (x, y) { return String(y.created_at).localeCompare(String(x.created_at)); });
      var signups = section("New sign-ups", fresh.length ? link("#/onboarding", "Onboarding") : null,
        fresh.length ? h("div", { class: "csp-card csp-list" }, fresh.slice(0, 5).map(function (a) {
          var o = a.onboarding || {};
          return h("a", { class: "csp-item", href: "#/athlete/" + a.id }, avatar(a.name),
            h("span", { class: "csp-item-main" }, h("b", null, a.name),
              h("span", { class: "csp-sub" }, "Joined " + F.fmtDate(a.created_at) + " · " + subscriptionLine(a).text),
              o.total ? h("span", { class: "csp-sub" }, "Onboarding " + o.completed + " of " + o.total) : null));
        })) : empty(null, "No new athletes in the last two weeks."));

      var renew = athletes.filter(function (a) { return a.enrollment && a.days_to_expiry != null && a.days_to_expiry >= 0 && a.days_to_expiry <= 14; })
        .sort(function (x, y) { return x.days_to_expiry - y.days_to_expiry; });
      var races = athletes.filter(function (a) { return a.next_race && a.next_race.days >= 0 && a.next_race.days <= 21; })
        .sort(function (x, y) { return x.next_race.days - y.next_race.days; });
      var soon = renew.slice(0, 3).map(function (a) { return soonRow(a, subscriptionLine(a).text, "#/athlete/" + a.id + "/subscription"); })
        .concat(races.slice(0, 3).map(function (a) { return soonRow(a, a.next_race.name + " in " + a.next_race.days + " days", "#/athlete/" + a.id); }));
      var unreadSlot = h("div");
      append(clear(main), [installCard(), tiles, unreadSlot, priority, signups,
        soon.length ? section("Coming up", link("#/renewals", "Renewals"), h("div", { class: "csp-card csp-list" }, soon)) : null]);
      // From the conversation store: at once when it is already here, otherwise just after the page.
      ctx.inbox().then(function (inbox) {
        var unreadTile = tiles.firstChild;
        unreadTile.firstChild.textContent = String(inbox.unread || 0);
        unreadTile.classList.toggle("is-alert", inbox.unread > 0);
        var rows = (inbox.threads || []).filter(function (t) { return t.is_mine && (t.unread || t.marked_unread); }).slice(0, 3);
        if (!rows.length) return;
        append(unreadSlot, section("Unread messages", link("#/messages", "All messages"), h("div", { class: "csp-card csp-list" }, rows.map(function (t) {
          return h("a", { class: "csp-item", href: "#/" + messagePath({ id: t.athlete_id, coach_id: t.coach_id }) }, avatar(t.athlete_name),
            h("span", { class: "csp-item-main" }, h("span", { class: "csp-row-top" }, h("b", null, t.athlete_name), t.unread ? h("span", { class: "cs-count" }, String(t.unread)) : h("span", { class: "csm-dot", role: "img", "aria-label": "Marked as unread" })),
              h("span", { class: "csp-ellipsis" }, t.last ? t.last.body : "")));
        }))));
      }).catch(function () {});
    }
    function tile(label, n, href, alert) {
      return h("a", { class: "csp-tile" + (alert ? " is-alert" : ""), href: href }, h("b", null, String(n)), h("span", null, label));
    }
    function soonRow(a, line, href) {
      return h("a", { class: "csp-item", href: href }, avatar(a.name), h("span", { class: "csp-item-main" }, h("b", null, a.name), h("span", { class: "csp-sub" }, line)));
    }

    /* ───────────── Athletes ───────────── */
    var LEVEL_ORDER = { red: 0, amber: 1, gray: 2, green: 3 };
    async function pageAthletes(main) {
      var admin = state.boot.me.role === "admin", f = ctx.dirFilters;
      ctx.setTitle("Athletes", iconBtn("plus", "Add an athlete", function () {
        if (!admin) { M.invite(); return; }
        sheet("Add an athlete", [
          { label: "Invite an athlete", sub: "By email, or with your join link", onclick: M.invite },
          { label: "Find or assign an athlete", sub: "Someone who already has an account", onclick: M.findAthlete }
        ]);
      }));
      var d = await api("athletes");
      ctx.schemaNote(d);
      var list = d.athletes, coaches = {};
      list.forEach(function (a) { if (a.coach_id) coaches[a.coach_id] = a.coach_name; });
      var results = h("div", { class: "csp-card csp-list" });
      var count = h("span", { class: "csp-sub", role: "status" });
      function draw() {
        var rows = list.filter(ctx.athleteMatches).sort(function (x, y) { return (LEVEL_ORDER[x.attention.level] - LEVEL_ORDER[y.attention.level]) || x.name.localeCompare(y.name); });
        count.textContent = rows.length === list.length ? list.length + " athletes" : rows.length + " of " + list.length + " athletes";
        clear(results);
        if (!rows.length) { append(results, h("div", { class: "csp-empty" }, list.length ? "No athletes match." : "No coached athletes yet. Invite one with the + button.")); return; }
        append(results, rows.map(function (a) {
          var sub = subscriptionLine(a);
          return h("a", { class: "csp-item", href: "#/athlete/" + a.id }, avatar(a.name),
            h("span", { class: "csp-item-main" },
              h("span", { class: "csp-row-top" }, h("b", null, a.name), F.levelPill(a.attention)),
              h("span", { class: "csp-sub" }, trainingLine(a)),
              ctx.planNote(a) ? h("span", { class: "csp-sub tone-amber" }, ctx.planNote(a)) : null,
              h("span", { class: "csp-sub" + (sub.tone ? " tone-" + sub.tone : "") }, sub.text)));
        }));
      }
      var search = h("input", { class: "cs-input", type: "search", placeholder: "Search athletes", value: f.q, "aria-label": "Search athletes", autocomplete: "off", enterkeyhint: "search",
        oninput: function (e) { f.q = e.target.value; draw(); } });
      var chips = h("div", { class: "csp-chips", role: "group", "aria-label": "Show" });
      [["all", "All"], ["attention", "Needs attention"], ["noplan", "No plan"], ["plan", "Plan ends soon"], ["active", "Active"], ["new", "New"], ["renewals", "Renewals"], ["inactive", "Inactive"]].forEach(function (p) {
        chips.appendChild(h("button", { type: "button", "aria-pressed": f.status === p[0] ? "true" : "false", onclick: function (e) {
          f.status = p[0];
          Array.prototype.forEach.call(chips.children, function (b) { b.setAttribute("aria-pressed", b === e.currentTarget ? "true" : "false"); });
          draw();
        } }, p[1]));
      });
      var more = iconBtn("filter", "More filters", function () {
        var s;
        var member = P.select(ctx.memberOptions(list), f.member, { class: "cs-input" });
        var tier = P.select([{ key: "", label: "All tiers" }].concat(ctx.opts("tiers")), f.tier, { class: "cs-input" });
        var coach = P.select([{ key: "", label: "All coaches" }].concat(Object.keys(coaches).map(function (k) { return { key: k, label: coaches[k] }; })), f.coach, { class: "cs-input" });
        var race = h("input", { type: "checkbox", checked: f.race ? true : null });
        s = sheet("Filters", h("div", { class: "cs-form" }, P.field("Membership", member), P.field("Tier", tier), admin ? P.field("Coach", coach) : null,
          h("label", { class: "cs-check" }, race, "Race within 6 weeks"),
          h("button", { type: "button", class: "cs-btn cs-btn-primary", onclick: function () { f.member = member.value; f.tier = tier.value; f.coach = coach.value; f.race = race.checked; mark(); draw(); s.close(); } }, "Show athletes")));
      }, "csp-filter");
      function mark() { more.classList.toggle("is-on", Boolean(f.member || f.tier || f.coach || f.race)); }
      mark();
      append(clear(main), [h("div", { class: "csp-searchbar" }, search, more), chips, count, results]);
      draw();
    }

    /* ───────────── one athlete ───────────── */
    var TABS = [["overview", "Overview"], ["training", "Training"], ["assessment", "Assessment"], ["progress", "Progress"], ["relationship", "Notes"], ["subscription", "Billing"]];
    async function pageAthlete(main, route) {
      var known = ctx.peek("athletes");
      var row = known && known.athletes.filter(function (x) { return x.id === route.id; })[0];
      ctx.setTitle(row ? row.name : "Athlete");
      var d = await api("athlete", { athlete_id: route.id });
      ctx.schemaNote(d);
      var a = d.athlete, tab = TABS.some(function (t) { return t[0] === route.tab; }) ? route.tab : "overview", admin = state.boot.me.role === "admin";
      ctx.setTitle(a.name, iconBtn("message", "Message " + a.name, function () { go(messagePath(a)); }));
      var sub = subscriptionLine(a);
      var head = h("div", { class: "csp-card csp-profile" },
        h("div", { class: "csp-profile-top" }, avatar(a.name),
          h("div", { class: "csp-item-main" }, F.levelPill(a.attention),
            h("span", { class: "csp-sub" + (sub.tone ? " tone-" + sub.tone : "") }, sub.text),
            h("span", { class: "csp-sub" }, "Coach: " + (a.coach_name || "Unassigned"), admin ? h("button", { class: "cs-link", type: "button", onclick: function () { M.coachAssign(a, reload); } }, a.coach_name ? "Change" : "Assign") : null),
            a.next_race ? h("span", { class: "csp-sub" }, a.next_race.name + " · " + F.fmtDate(a.next_race.date) + " · " + a.next_race.days + " days") : null)),
        h("div", { class: "csp-quick" },
          quick("message", "Message", function () { go(messagePath(a)); }),
          a.can_write ? quick("check", "Check-in", function () { M.checkin({ athlete_id: a.id, athlete_name: a.name }, reload); }) : null,
          a.can_write ? quick("note", "Note", function () { M.note(a, reload); }) : null,
          a.can_write ? quick("flag", "Promise", function () { M.commitment(a, reload); }) : null,
          !a.can_write ? h("span", { class: "cs-tag" }, "Read-only") : null));
      var tabs = h("div", { class: "csp-tabs", role: "tablist" }, TABS.map(function (t) {
        return h("button", { type: "button", role: "tab", "aria-selected": tab === t[0] ? "true" : "false", onclick: function () { ctx.replace("athlete/" + a.id + "/" + t[0]); } }, t[1]);
      }));
      var body = tab === "training" ? training(a, route) : tab === "progress" ? progress(a) : tab === "assessment" ? P.assessment(a) :
        tab === "relationship" ? P.relationship(a, reload) : tab === "subscription" ? P.subscription(a, reload) : overview(a);
      append(clear(main), [tab === "overview" ? head : null, tabs, body]);
      // The row of tabs can be wider than the phone: keep the open one in view.
      setTimeout(function () { var on = tabs.querySelector('[aria-selected="true"]'); if (on) tabs.scrollLeft = on.offsetLeft - (tabs.clientWidth - on.offsetWidth) / 2; }, 0);
    }
    function quick(icon, label, onclick) { return h("button", { type: "button", class: "csp-quick-btn", onclick: onclick }, ctx.svgIcon(ICON[icon]), h("span", null, label)); }
    function overview(a) {
      var f = a.facts, p = a.profile, open = a.actions.filter(function (x) { return x.status !== "resolved"; });
      return h("div", null,
        h("div", { class: "csp-stats" },
          stat(f.adherence.planned ? f.adherence.completed + "/" + f.adherence.planned : "—", "Workouts, " + f.adherence.window_days + " days"),
          stat(a.last_report_at ? F.ago(a.last_report_at).replace(" ago", "") : "—", "Since last report"),
          stat(String(f.unreviewed_reports || 0), "To review", f.unreviewed_reports > 0)),
        section("Why this status", null, h("ul", { class: "csp-card csp-reasons" }, a.attention.reasons.map(function (r) { return h("li", null, h("span", { class: "cs-dot lvl-" + r.level }), h("span", null, r.text)); }))),
        section("Open actions", null, open.length ? h("div", { class: "csp-stack" }, open.map(function (x) { return actionCard(x, reload, { hideName: true }); })) : empty(null, "No open actions.")),
        section("Goals and schedule", a.can_write ? h("button", { type: "button", class: "csp-link", onclick: function () { M.profile(a, reload); } }, "Edit") : null,
          h("div", { class: "csp-card" }, P.dl([["Goal", p.goal], ["Target race", p.target_race ? p.target_race + (p.race_date ? " · " + F.fmtDate(p.race_date, true) : "") : null], ["Target time", p.target_time],
            ["Weekly volume", p.weekly_distance != null ? p.weekly_distance + " km" : null], ["Training days", p.training_days], ["Preferred time", p.preferred_training_time],
            ["Work and life", p.work_schedule], ["Sport", p.primary_sport], ["Location", p.location], a.email ? ["Email", a.email] : null]))),
        section("Contact", null, h("div", { class: "csp-card" }, P.dl([["Last coach contact", F.ago(f.last_coach_interaction_at)],
          ["Next check-in", f.checkin_due_on ? F.fmtDate(f.checkin_due_on, true) : null], ["Waiting for a reply", f.unanswered_since ? "Since " + F.fmtDateTime(f.unanswered_since) : "No"]]))));
    }
    function training(a, route) {
      var host = h("div", { class: "cst-host" });
      if (global.AthlevoStudioTraining) {
        if (!state.trainingView || state.trainingView.athleteId !== a.id) state.trainingView = { athleteId: a.id };
        if (/^\d{4}-\d{2}-\d{2}$/.test(route.extra || "") && state.trainingView.from !== route.extra) state.trainingView = { athleteId: a.id, from: route.extra, day: route.extra };
        global.AthlevoStudioTraining.mount(host, { athleteId: a.id, athleteName: a.name, gateway: ctx.gateway, toast: toast, athletes: function () { return api("athletes").then(function (d) { return d.athletes; }); }, phone: true, sheet: sheet, view: state.trainingView, weekCache: ctx.weekCache, season: ctx.retention && ctx.retention() ? ctx.retention().season : null });
      } else append(host, empty(null, "The training editor could not be loaded. Refresh the page."));
      return h("div", null, host, ctx.retention && ctx.retention() ? h("div", { class: "csp-section" }, ctx.retention().panel(a.id)) : null,
        section("Recent feedback", null, a.reports.length ? h("div", { class: "csp-stack" }, a.reports.slice(0, 10).map(function (r) {
          return reportBody(Object.assign({ athlete_id: a.id }, r), h("a", { class: "csp-link", href: "#/athlete/" + a.id + "/training/" + r.date }, "Show in calendar"));
        })) : empty(null, "No workout reports in the last 5 weeks.")));
    }
    function progress(a) {
      var max = Math.max.apply(null, a.weeks.map(function (w) { return w.km; }).concat([1]));
      return h("div", null,
        section("Weekly volume", h("span", { class: "csp-sub" }, "Synced activities"), h("div", { class: "csp-card" }, h("div", { class: "csp-weeks" }, a.weeks.map(function (w) {
          return h("div", { class: "csp-week" }, h("b", null, String(w.km)), h("i", { style: "height:" + Math.max(3, Math.round(w.km / max * 84)) + "px" }), h("span", null, F.fmtDate(w.start)), h("span", null, w.planned ? w.completed + "/" + w.planned : "—"));
        })), h("p", { class: "csp-sub" }, "Kilometres each week, then workouts done out of planned."))),
        section("Daily check-ins", null, a.readiness.length ? h("div", { class: "csp-card csp-list" }, a.readiness.map(function (r) {
          return h("div", { class: "csp-item" }, h("span", { class: "csp-item-main" }, h("span", { class: "csp-row-top" }, h("b", null, F.fmtDate(r.date)),
            r.pain_present ? h("span", { class: "cs-pill lvl-red" }, "Pain" + (r.pain_severity ? " " + r.pain_severity + "/10" : "") + (r.pain_location ? " · " + r.pain_location : "")) : null),
            h("span", { class: "csp-sub" }, ["Energy " + (r.energy != null ? r.energy + "/10" : "—"), "Soreness " + (r.soreness != null ? r.soreness + "/10" : "—"), "Sleep " + (r.sleep != null ? r.sleep + "/5" : "—")].join(" · ")),
            r.notes ? h("span", null, r.notes) : null));
        })) : empty(null, "No daily check-ins in the last 5 weeks.")),
        h("div", { class: "csp-section" }, P.progress(a)));
    }

    /* ───────────── Reports and check-ins ───────────── */
    var FEEL = { easier: "Easier than expected", as_expected: "As expected", harder: "Harder than expected" };
    function reportBody(r, foot, name) {
      var facts = [r.distance_km != null ? stat(r.distance_km + " km", "Distance") : null, r.duration_minutes != null ? stat(Math.round(r.duration_minutes) + " min", "Time") : null, r.rpe != null ? stat(r.rpe + "/10", "Effort") : null].filter(Boolean);
      return h("article", { class: "csp-card csp-report" + (r.pain_present ? " lvl-edge-red" : r.concern ? " lvl-edge-amber" : "") },
        name || null,
        h("div", { class: "csp-row-top" }, h("b", null, r.title), h("span", { class: "cs-pill" + (r.status === "skipped" ? " lvl-amber" : r.status === "completed" ? " lvl-green" : "") }, r.status === "completed" ? "Done" : r.status === "skipped" ? "Skipped" : r.status === "modified" ? "Modified" : r.status)),
        h("p", { class: "csp-sub" }, F.fmtDate(r.date) + (r.feeling ? " · " + (FEEL[r.feeling] || "Felt " + r.feeling) : "") + (r.reviewed ? " · Reviewed" : "")),
        r.pain_present ? h("p", { class: "csp-pain" }, "Pain reported" + (r.pain_location ? " · " + r.pain_location : "") + (r.pain_severity ? " · " + r.pain_severity + "/10" : "")) : null,
        facts.length ? h("div", { class: "csp-stats is-inset" }, facts) : null,
        r.skip_reason ? h("p", { class: "csp-text" }, "Skipped because: " + String(r.skip_reason).replace(/_/g, " ")) : null,
        r.modification_reason ? h("p", { class: "csp-text" }, "Changed: " + r.modification_reason) : null,
        r.notes ? h("blockquote", { class: "csp-quote" }, r.notes) : null, foot || null);
    }
    function reportTabs(which) {
      return h("nav", { class: "csp-tabs", "aria-label": "Reports" }, h("a", { href: "#/reports", "aria-current": which === "reports" ? "page" : null }, "Workouts"), h("a", { href: "#/checkins", "aria-current": which === "checkins" ? "page" : null }, "Check-ins"));
    }
    function replySheet(r) {
      var t = h("textarea", { class: "cs-input", rows: 4, maxlength: 1500, placeholder: "Write to " + r.athlete_name, "aria-label": "Reply" });
      var err = h("p", { class: "cs-error", role: "alert" });
      var btn = h("button", { type: "button", class: "cs-btn cs-btn-primary", onclick: async function () {
        if (!t.value.trim()) { err.textContent = "Write a reply first."; return; }
        btn.disabled = true; err.textContent = "";
        try { await ctx.replyToReport(r.athlete_id, r.training_session_id, t.value); s.close(); toast("Reply sent"); reload(); }
        catch (e) { err.textContent = e.message; btn.disabled = false; }
      } }, "Send reply");
      var s = sheet("Reply to " + r.athlete_name, h("div", { class: "cs-form" }, h("p", { class: "csp-sub" }, r.title + " · " + F.fmtDate(r.date) + ". Sent as your message, and the report is marked reviewed."), t, err, btn));
      t.focus();
    }
    async function pageReports(main) {
      ctx.setTitle("Reports", iconBtn("refresh", "Refresh", ctx.hardRefresh));
      var filter = ctx.reportFilter(), d = await api("reports", { filter: filter });
      counts.reports = d.counts.unreviewed; ctx.renderNav();
      var ownBox = ctx.ownSwitch(d.reports);
      d = Object.assign({}, d, { reports: ctx.own(d.reports) });
      function pick(k) { return function () { ctx.reportFilter(k); reload(); }; }
      append(clear(main), [reportTabs("reports"),
        segmented([{ label: "To review", count: d.counts.unreviewed, on: filter === "unreviewed", onclick: pick("unreviewed") }, { label: "Reviewed", on: filter === "reviewed", onclick: pick("reviewed") }, { label: "All", on: filter === "all", onclick: pick("all") }], "Show"), ownBox,
        d.reports.length ? h("div", { class: "csp-stack" }, d.reports.map(function (r) {
          var name = h("a", { class: "csp-who", href: "#/athlete/" + r.athlete_id }, avatar(r.athlete_name), h("b", null, r.athlete_name));
          return reportBody(r, h("div", null, ctx.retention && ctx.retention() ? ctx.retention().acks(r, reload) : null, h("div", { class: "csp-buttons" },
            r.can_write && r.is_my_athlete ? h("button", { type: "button", class: "cs-btn cs-btn-primary", onclick: function () { replySheet(r); } }, "Reply") : null,
            r.can_write && !r.reviewed ? h("button", { type: "button", class: "cs-btn", onclick: async function (e) {
              var b = e.currentTarget; b.disabled = true;
              try { await post("report_review", { athlete_id: r.athlete_id, training_session_id: r.training_session_id }); toast("Marked reviewed"); reload(); }
              catch (x) { toast(x.message); b.disabled = false; }
            } }, "Reviewed") : null,
            h("a", { class: "cs-btn", href: "#/athlete/" + r.athlete_id + "/training/" + r.date + (r.training_session_id ? "/" + r.training_session_id : "") }, "Open"))), name);
        })) : empty(filter === "unreviewed" ? "All caught up" : "No reports", "Reports from the last 14 days appear here when athletes log a workout.")]);
    }
    async function pageCheckins(main) {
      ctx.setTitle("Reports");
      var d = await api("checkins");
      ctx.schemaNote(d);
      function schedule(c) {
        return h("article", { class: "csp-card" }, h("div", { class: "csp-row-top" }, h("a", { class: "csp-name", href: "#/athlete/" + c.athlete_id + "/relationship" }, c.athlete_name),
          h("span", { class: "cs-pill " + (c.due_on < F.todayKey(0) ? "lvl-amber" : "") }, "Due " + F.fmtDate(c.due_on))), c.summary ? h("p", { class: "csp-text" }, c.summary) : null,
          c.draft_message ? h("blockquote", { class: "csp-quote" }, "Draft (not sent): " + c.draft_message) : null,
          c.can_write ? h("div", { class: "csp-buttons" }, h("button", { type: "button", class: "cs-btn cs-btn-primary", onclick: function () { M.completeScheduled({ id: c.athlete_id }, c, reload); } }, "Mark done"),
            h("button", { type: "button", class: "cs-btn", onclick: async function () { try { await post("checkin_save", { athlete_id: c.athlete_id, checkin_id: c.id, status: "cancelled" }); toast("Cancelled"); reload(); } catch (e) { toast(e.message); } } }, "Cancel")) : null);
      }
      append(clear(main), [reportTabs("checkins"),
        section("Due now", null, d.due.length ? h("div", { class: "csp-stack" }, d.due.map(function (x) {
          return h("article", { class: "csp-card" }, h("div", { class: "csp-row-top" }, h("a", { class: "csp-name", href: "#/athlete/" + x.athlete_id }, x.athlete_name),
            h("span", { class: "cs-pill " + (x.days_overdue > 0 ? "lvl-amber" : "") }, x.days_overdue > 0 ? x.days_overdue + (x.days_overdue === 1 ? " day" : " days") + " overdue" : x.days_overdue === 0 ? "Due today" : "Due " + F.fmtDate(x.due_on))),
            h("p", { class: "csp-sub" }, "Last check-in: " + F.ago(x.last_checkin_at) + " · every " + x.cadence_days + " days"),
            x.context.length ? h("p", { class: "csp-text" }, x.context.join(" ")) : null,
            h("div", { class: "csp-buttons" }, h("a", { class: "cs-btn cs-btn-primary", href: "#/" + messagePathFor(x.athlete_id) }, "Message"),
              x.can_write ? h("button", { type: "button", class: "cs-btn", onclick: function () { M.checkin({ athlete_id: x.athlete_id, athlete_name: x.athlete_name, reason: x.suggested_reason }, reload); } }, "Record") : null));
        })) : empty(null, "No check-ins due in the next 3 days.")),
        d.scheduled.length ? section("Follow-ups", d.overdue.length ? h("span", { class: "cs-pill lvl-amber" }, d.overdue.length + " overdue") : null, h("div", { class: "csp-stack" }, d.scheduled.map(schedule))) : null,
        d.recent.length ? section("Recent", null, h("div", { class: "csp-card csp-list" }, d.recent.slice(0, 15).map(function (c) {
          return h("a", { class: "csp-item", href: "#/athlete/" + c.athlete_id + "/relationship" }, h("span", { class: "csp-item-main" }, h("span", { class: "csp-row-top" }, h("b", null, c.athlete_name), h("span", { class: "csp-sub" }, F.fmtDate(c.completed_at))), c.summary ? h("span", { class: "csp-clamp" }, c.summary) : null));
        }))) : null]);
    }

    async function pageActions(main) {
      ctx.setTitle("Priority actions", iconBtn("refresh", "Refresh", ctx.hardRefresh));
      var filter = ctx.actionFilter(), people = filter === "athletes" && ctx.queue();
      if (filter === "athletes" && !people) filter = "open";
      var d = people ? await api("queue") : await api("actions", { status: filter });
      ctx.schemaNote(d);
      if (people) { counts.actions = d.open_actions; ctx.renderNav(); }
      if (filter === "open") { counts.actions = d.actions.length; ctx.renderNav(); }
      var ownBox = ctx.ownSwitch(people ? d.now : d.actions);
      d = people ? Object.assign({}, d, { now: ctx.own(d.now), later: ctx.own(d.later), clear: ctx.own(d.clear) }) : Object.assign({}, d, { actions: ctx.own(d.actions) });
      function pick(k) { return function () { ctx.actionFilter(k); reload(); }; }
      append(clear(main), [segmented([{ label: "Athletes", count: people ? d.now.length : 0, on: Boolean(people), onclick: pick("athletes") }, { label: "Alerts", count: filter === "open" ? d.actions.length : 0, on: filter === "open", onclick: pick("open") }, { label: "Resolved", on: filter === "resolved", onclick: pick("resolved") }], "Show"), ownBox,
        people ? people.queue(d, reload) : d.actions.length ? h("div", { class: "csp-stack" }, d.actions.map(function (a) { return actionCard(a, reload); })) : empty(filter === "open" ? "No open actions" : "Nothing resolved in the last 30 days", "")]);
    }

    async function pageOnboarding(main) {
      ctx.setTitle("Onboarding");
      var d = await api("onboarding");
      ctx.schemaNote(d);
      append(clear(main), d.athletes.length ? h("div", { class: "csp-stack" }, d.athletes.map(function (x) {
        var o = x.onboarding;
        return h("article", { class: "csp-card" }, h("div", { class: "csp-row-top" }, h("a", { class: "csp-name", href: "#/athlete/" + x.athlete_id }, x.athlete_name), h("span", { class: "cs-pill" }, o.day != null ? "Day " + o.day : "New")),
          h("div", { class: "csp-progress" }, h("div", { class: "cs-progress" }, h("i", { style: "width:" + Math.round(o.completed / o.total * 100) + "%" })), h("span", { class: "csp-sub" }, o.completed + " of " + o.total)),
          h("details", { class: "csp-details" }, h("summary", null, "Milestones"), o.milestones.map(function (m) {
            var auto = m.done && m.source !== "Confirmed by coach";
            return h("button", { type: "button", class: "csp-milestone" + (m.done ? " is-done" : ""), "aria-pressed": m.done ? "true" : "false", disabled: !x.can_write || auto ? true : null, onclick: async function () {
              try { await post("onboarding_mark", { athlete_id: x.athlete_id, milestone_key: m.key, done: !m.done }); toast("Updated"); reload(); } catch (e) { toast(e.message); }
            } }, h("span", { class: "csp-box", "aria-hidden": "true" }, m.done ? "✓" : ""), h("span", null, m.label));
          })));
      })) : empty("No athletes in their first weeks", "Athletes appear here for their first 14 days, or until onboarding is complete."));
    }

    /* ───────────── More, install and notifications ───────────── */
    async function pageMore(main) {
      ctx.setTitle("More");
      ctx.banner(null);
      var me = state.boot.me;
      function row(key, label, sub, n) {
        return h("a", { class: "csp-item", href: "#/" + key }, h("span", { class: "csp-item-main" }, h("b", null, label), h("span", { class: "csp-sub" }, sub)), n ? h("span", { class: "cs-count" }, String(n)) : null, h("span", { class: "csp-chev", "aria-hidden": "true" }, "›"));
      }
      append(clear(main), [
        section("Coaching", null, h("div", { class: "csp-card csp-list" }, row("actions", "Priority actions", "Everything that needs a decision", counts.actions), row("onboarding", "Onboarding", "Athletes in their first weeks"), row("engagement", "Engagement", "Who is using the app, and renewals"))),
        section("Business", null, h("div", { class: "csp-card csp-list" }, row("renewals", "Renewals", "Who is up next, and their decision"), row("trials", "Trials and billing", "Invitations, trials and payments"), row("analytics", "Analytics", "Retention, workload and results"), me.business ? row("business", "Company finances", "Revenue, sales, cash and imports") : null)),
        section("This phone", null, h("div", { class: "csp-card csp-list" }, notifyRow(), isStandalone() ? null :
          h("button", { type: "button", class: "csp-item", onclick: install }, h("span", { class: "csp-item-main" }, h("b", null, "Add to Home Screen"), h("span", { class: "csp-sub" }, "Open Coach Studio like an app")), h("span", { class: "csp-chev", "aria-hidden": "true" }, "›")))),
        section("Account", null, h("div", { class: "csp-card csp-list" }, h("div", { class: "csp-item" }, avatar(me.name), h("span", { class: "csp-item-main" }, h("b", null, me.name), h("span", { class: "csp-sub" }, me.role === "admin" ? "Administrator" : "Coach"))),
          row("settings", "Settings", "Attention thresholds and audit trail"),
          h("button", { type: "button", class: "csp-item is-danger", onclick: ctx.signOut }, h("b", null, "Sign out"))))]);
    }
    var PUSH_TEXT = {
      on: "On for this phone", off: "Tap to turn on", denied: "Blocked. Allow them in your phone's settings", "not-configured": "Not available here yet",
      unsupported: "This browser does not support them", "needs-install": "Add Coach Studio to your Home Screen first"
    };
    function notifyRow() {
      var sub = h("span", { class: "csp-sub" }, "Checking…"), current = null;
      var btn = h("button", { type: "button", class: "csp-item", onclick: async function () {
        var push = global.AthlevoMessagePush;
        if (current === "needs-install") { install(); return; }
        if (current !== "off" || !push) return;
        btn.disabled = true;
        show(await push.enable("studio", ctx.token).catch(function () { return "off"; }));
        btn.disabled = false;
        toast(current === "on" ? "Notifications are on for this phone" : "Notifications could not be turned on");
      } }, h("span", { class: "csp-item-main" }, h("b", null, "Notifications"), sub));
      function show(s) { current = s; sub.textContent = PUSH_TEXT[s] || PUSH_TEXT.unsupported; if (s === "on") state.pushOn = true; }
      if (global.AthlevoMessagePush) global.AthlevoMessagePush.state().then(show, function () { show("unsupported"); }); else show("unsupported");
      return btn;
    }
    function install() {
      if (installEvent) { var e = installEvent; installEvent = null; e.prompt(); return; }
      var steps = isIos()
        ? ["Open this page in Safari.", "Tap the Share button.", "Choose Add to Home Screen, then Add.", "Open Coach Studio from your Home Screen, sign in once, and turn on notifications under More."]
        : ["Open your browser's menu.", "Choose Add to Home screen or Install app.", "Open Coach Studio from your Home Screen and turn on notifications under More."];
      sheet("Add to Home Screen", h("ol", { class: "csp-steps" }, steps.map(function (s) { return h("li", null, s); })));
    }
    var DISMISS = "athlevo_studio_install_closed";
    function installCard() {
      try { if (isStandalone() || global.localStorage.getItem(DISMISS)) return null; } catch (e) { return null; }
      var card = h("div", { class: "csp-card csp-install" }, h("div", { class: "csp-item-main" }, h("b", null, "Use Coach Studio like an app"), h("span", { class: "csp-sub" }, "Add it to your Home Screen for full screen and alerts.")),
        h("button", { type: "button", class: "cs-btn cs-btn-primary", onclick: install }, "Add"),
        h("button", { type: "button", class: "csp-x", "aria-label": "Close", onclick: function () { try { global.localStorage.setItem(DISMISS, "1"); } catch (e) {} card.remove(); } }, "×"));
      return card;
    }

    return {
      pages: { overview: pageHome, athletes: pageAthletes, athlete: pageAthlete, reports: pageReports, checkins: pageCheckins, actions: pageActions, onboarding: pageOnboarding, more: pageMore },
      sheet: sheet, skeleton: skeleton
    };
  }

  global.AthlevoStudioMobile = { create: create };
})(typeof window !== "undefined" ? window : globalThis);
