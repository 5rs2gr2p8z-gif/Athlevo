/*
 * Athlevo Coach Studio — Business workspace pages (founder only).
 *
 * Shown only when the server says this account is the founder; the server checks again on every
 * request (lib/server/business/endpoint.js). Nothing here is cached or stored in the browser.
 */
(function (global) {
  "use strict";
  var doc = global.document;

  function create(ctx) {
    var h = ctx.h, append = ctx.append, clear = ctx.clear, sheet = global.AthlevoBusinessSheet;
    var fmtDate = ctx.fmt.fmtDate, select = ctx.parts.select, field = ctx.parts.field;
    var range = null, imp = null;
    var TABS = [["", "Dashboard"], ["signups", "Sign-ups"], ["review", "Review"], ["leads", "Sales"], ["renewals", "Renewals"], ["retention", "Retention"], ["coaches", "Coaches"], ["payments", "Payments"], ["periods", "Subscriptions"], ["ads", "Advertising"], ["expenses", "Expenses"], ["reports", "Reports"], ["import", "Import"]];
    var KIND = { payments: "payments", periods: "periods", ads: "ad_spend", expenses: "expenses" };
    var KIND_LABEL = { payments: "Payments and refunds", periods: "Subscription periods and agreed prices", ad_spend: "Advertising spend" };
    var BASIS = { actual: ["Actual", "green"], historical: ["Historical", "info"], estimated: ["Estimated", "amber"], unavailable: ["Not available", "gray"] };
    var PURPOSE = { coaching: "Athlevo coaching", app: "Athlevo app", not_athlevo: "Not Athlevo: leave out" };
    var EXPENSE = { software: "Software and tools", people: "Coaches, staff and contractors", equipment: "Equipment", content: "Photo, video and design", events: "Events and travel", rent: "Rent and facilities", professional: "Accounting and legal", tax: "Taxes and permits", other: "Other" };
    var SOURCE = { import: "Import", manual: "Entered by hand", whop: "Whop", meta: "Meta", website: "Website", app: "App", enrollment: "Coach Studio" };

    function get(op, q) { return ctx.gateway("business", "GET", null, Object.assign({ op: op }, q || {})); }
    function send(op, body) { return ctx.gateway("business", "POST", Object.assign({ op: op }, body || {})); }
    function peso(c, exact) { return c == null ? "—" : (c < 0 ? "−" : "") + "₱" + (Math.abs(c) / 100).toLocaleString("en-PH", { minimumFractionDigits: exact ? 2 : 0, maximumFractionDigits: exact ? 2 : 0 }); }
    function percent(v) { return (v > 0 ? "+" : "") + (v * 100).toFixed(1) + "%"; }
    function many(n, one, more) { return n + " " + (n === 1 ? one : more || one + "s"); }
    function pill(text, lvl) { return h("span", { class: "cs-pill lvl-" + lvl }, text); }
    function card(title, body, actions) { return h("section", { class: "cs-card" }, h("div", { class: "cs-card-head" }, h("h2", null, title), actions), h("div", { class: "cs-card-pad" }, body)); }
    function empty(t) { return h("p", { class: "cs-muted cs-small" }, t); }
    function monthName(m) { return new Date(m + "-15T00:00:00Z").toLocaleDateString("en-US", { month: "short", timeZone: "UTC" }) + " \u2019" + m.slice(2, 4); }
    function btn(label, onclick, cls) { return h("button", { type: "button", class: "cs-btn cs-btn-sm " + (cls || ""), onclick: onclick }, label); }

    function tabs(current) {
      return h("nav", { class: "bz-tabs", "aria-label": "Business" }, TABS.map(function (t) { return h("a", { href: "#/business" + (t[0] ? "/" + t[0] : ""), "aria-current": t[0] === current ? "page" : null }, t[1]); }));
    }
    function presets() {
      var t = ctx.fmt.todayKey(), y = Number(t.slice(0, 4)), m = Number(t.slice(5, 7));
      var first = function (n) { return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10); }, last = function (n) { return new Date(Date.UTC(y, m + n, 0)).toISOString().slice(0, 10); };
      return [{ key: "month", label: "This month", from: first(0), to: t }, { key: "last", label: "Last month", from: first(-1), to: last(-1) }, { key: "quarter", label: "Last 3 months", from: first(-2), to: t },
        { key: "half", label: "Last 6 months", from: first(-5), to: t }, { key: "year", label: "This year", from: y + "-01-01", to: t }, { key: "twelve", label: "Last 12 months", from: first(-11), to: t }];
    }
    // A page left open overnight moves on with the day: only dates typed by hand stay as they are.
    function current() {
      var key = range ? range.key : "month", p = presets().filter(function (x) { return x.key === key; })[0];
      if (p) range = Object.assign({}, p);
      return range;
    }
    function rangeBar(extra) {
      var r = current(), from = h("input", { type: "date", class: "cs-input", value: r.from, "aria-label": "From" }), to = h("input", { type: "date", class: "cs-input", value: r.to, "aria-label": "To" });
      var pick = select(presets().concat([{ key: "custom", label: "Custom dates" }]), r.key, { class: "cs-input", "aria-label": "Date range" });
      pick.addEventListener("change", function () { var p = presets().filter(function (x) { return x.key === pick.value; })[0]; if (p) { range = Object.assign({}, p); ctx.router(); } else from.focus(); });
      var own = function () { if (from.value && to.value && from.value <= to.value) { range = { key: "custom", from: from.value, to: to.value }; ctx.router(); } };
      from.addEventListener("change", own); to.addEventListener("change", own);
      return h("div", { class: "cs-toolbar" }, pick, from, h("span", { class: "cs-muted" }, "to"), to, extra);
    }
    async function download(kind, button) {
      button.disabled = true;
      try {
        var r = current(), d = await send("export", { kind: kind, from: r.from, to: r.to });
        save(d.file_name, d.csv);
      } catch (e) { ctx.toast(e.message); }
      button.disabled = false;
    }
    function save(name, text) {
      var url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" })), a = h("a", { href: url, download: name });
      doc.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
    }
    function exportButton(kind) { var b = btn("Export CSV", function () { download(kind, b); }); return b; }

    /* ── Dashboard ── */
    // One small explanation at a time, opened by the "i" next to a figure. Works by tap, click and keyboard.
    var note = null;
    function closeNote() { if (note) { note.box.remove(); note.by.setAttribute("aria-expanded", "false"); note = null; } }
    function info(label, text) {
      if (!text) return null;
      var b = h("button", { type: "button", class: "bx-i", "aria-label": "About " + label, "aria-expanded": "false" }, "i");
      b.addEventListener("click", function (e) {
        e.stopPropagation();
        var again = note && note.by === b;
        closeNote();
        if (again) return;
        var box = h("div", { class: "bx-note", role: "note" }, h("b", null, label), h("p", null, text));
        doc.body.appendChild(box);
        var at = b.getBoundingClientRect(), w = box.offsetWidth, tall = box.offsetHeight, wide = doc.documentElement.clientWidth;
        box.style.left = Math.max(12, Math.min(at.left - 16, wide - w - 12)) + "px";
        box.style.top = (at.bottom + 8 + tall > global.innerHeight - 12 && at.top > tall + 16 ? at.top - tall - 8 : at.bottom + 8) + "px";
        b.setAttribute("aria-expanded", "true");
        note = { box: box, by: b };
      });
      return b;
    }
    doc.addEventListener("click", function (e) { if (note && !note.box.contains(e.target)) closeNote(); });
    doc.addEventListener("keydown", function (e) { if (e.key === "Escape" && note) { var b = note.by; closeNote(); b.focus(); } });
    global.addEventListener("scroll", closeNote, true);
    global.addEventListener("hashchange", closeNote);

    function days(r) {
      var a = new Date(r.from + "T00:00:00Z"), b = new Date(r.to + "T00:00:00Z"), y = b.getUTCFullYear() !== Number(ctx.fmt.todayKey().slice(0, 4));
      var f = function (d, o) { return d.toLocaleDateString("en-US", Object.assign({ timeZone: "UTC", month: "short" }, o)); };
      var whole = r.from.slice(8) === "01" && new Date(b.getTime() + 864e5).getUTCDate() === 1;
      if (whole && r.from.slice(0, 7) === r.to.slice(0, 7)) return f(a, { month: "long", year: y ? "numeric" : undefined });
      var tail = r.from.slice(0, 7) === r.to.slice(0, 7) ? String(b.getUTCDate()) : f(b, { day: "numeric" });
      return f(a, { day: "numeric" }) + (r.from === r.to ? "" : "\u2013" + tail) + (y ? ", " + b.getUTCFullYear() : "");
    }
    function short(c) { var v = c / 100; return "\u20b1" + (v >= 1e6 ? (v / 1e6).toFixed(v < 1e7 ? 1 : 0).replace(/\.0$/, "") + "M" : v >= 1000 ? (v / 1000).toFixed(v < 10000 && v % 1000 ? 1 : 0) + "K" : Math.round(v)); }
    function delta(v) {
      var flat = Math.abs(v) < 0.0005;
      return h("span", { class: "bx-delta" + (flat ? "" : v > 0 ? " is-up" : " is-down") }, (flat ? "" : v > 0 ? "\u25b2 " : "\u25bc ") + Math.abs(v * 100).toFixed(Math.abs(v) >= 0.1 ? 0 : 1) + "%");
    }
    function filters(prior) {
      var r = current(), short = { month: "This month", last: "Last month", quarter: "3 months", half: "6 months", year: "This year" };
      var from = h("input", { type: "date", class: "cs-input", value: r.from, "aria-label": "From" }), to = h("input", { type: "date", class: "cs-input", value: r.to, "aria-label": "To" });
      var own = h("div", { class: "bx-own", hidden: r.key !== "custom" }, from, h("span", null, "to"), to, btn("Show", function () {
        if (!from.value || !to.value || from.value > to.value) return ctx.toast("The start date must be before the end date.");
        range = { key: "custom", from: from.value, to: to.value }; ctx.router();
      }));
      var chip = function (key, label, act) { return h("button", { type: "button", class: "bx-chip", "aria-pressed": String(r.key === key), onclick: act }, label); };
      return h("div", { class: "bx-filters" }, h("div", { class: "bx-chips", role: "group", "aria-label": "Dates" },
        presets().filter(function (p) { return short[p.key]; }).map(function (p) { return chip(p.key, short[p.key], function () { range = Object.assign({}, p); ctx.router(); }); }), chip("custom", "Custom", function () { own.hidden = !own.hidden; if (!own.hidden) from.focus(); })),
        own, h("p", { class: "bx-when" }, h("b", null, days(r)), prior.comparable ? " compared with " + days(prior) : ""));
    }
    function kpi(label, value, sub, more, about, cls, figure) {
      return h("div", { class: "bx-kpi " + (cls || "") }, h("div", { class: "bx-label" }, h("span", null, label), info(label, about)), h("div", { class: "bx-value" + (value == null ? " is-none" : "") }, value == null ? "No data" : value), h("div", { class: "bx-sub" }, sub, more), figure ? behind(figure, label) : null);
    }
    // The records one figure is made of, with what they add up to.
    function behind(figure, label, dates) { return h("button", { type: "button", class: "bx-behind", "aria-label": "See the records behind " + label, onclick: function () { openBehind(figure, label, dates); } }, "See records"); }
    function openBehind(figure, label, dates) {
      var r = dates || current(), box = h("div", { class: "bx-records" }, empty("Loading\u2026"));
      ctx.modals.show(label, box);
      get("behind", { figure: figure, from: r.from, to: r.to }).then(function (d) {
        var shown = function (v) { return v == null ? "Not available" : d.unit === "cents" ? peso(v, d.exact) : d.unit === "rate" ? (v * 100).toFixed(1) + "%" : String(v); };
        var plain = function (t) { return String(t || "").replace(/\d{4}-\d\d-\d\d/g, function (k) { return fmtDate(k, true); }); };
        var said = function (n) { return !n ? "" : typeof n === "string" ? plain(n) : peso(n.price_cents) + " " + n.billing_period + (n.received_cents > 0 ? ", paid " + peso(n.received_cents) + (n.paid_on ? " on " + fmtDate(n.paid_on) : "") : ", no payment recorded"); };
        append(clear(box), [h("p", { class: "bx-total" }, h("b", null, shown(d.total)), h("span", null, plain(d.note)))].concat(d.groups.map(function (g) {
          return h("section", null, h("h3", null, plain(g.label), h("span", null, many(g.rows.length, "record") + (g.cents ? " \u00b7 " + peso(g.cents, d.exact) : ""))),
            g.rows.length ? h("ul", null, g.rows.map(function (x) {
              return h("li", null, h("span", null, /^a:/.test(x.client_key || "") ? h("a", { href: "#/athlete/" + x.client_key.slice(2) }, x.name) : x.name, h("small", null, [x.date ? fmtDate(x.date, true) + (x.until && x.until !== x.date ? " to " + fmtDate(x.until, true) : "") : null, said(x.note)].filter(Boolean).join(" \u00b7 "))), x.amount_cents == null ? null : h("b", null, peso(x.amount_cents, d.exact)));
            })) : empty("None"));
        })));
      }).catch(function (e) { append(clear(box), h("p", { class: "cs-error" }, e.message)); });
    }
    function answer(q, state, said, detail, link) {
      // On a phone each answer is one line, and the detail opens on a tap.
      return h("details", { class: "bx-answer is-" + state, open: !global.matchMedia("(max-width: 760px)").matches }, h("summary", null, h("h3", null, q), h("p", { class: "bx-said" }, said)), h("p", { class: "bx-detail" }, detail, link ? [" ", h("a", { href: link[1] }, link[0])] : null));
    }
    // Round steps for the axis: 1, 2, 2.5 or 5 times a power of ten, three to five lines.
    function steps(top, whole) {
      if (!(top > 0)) return [0, 1];
      var raw = top / 4, p = Math.pow(10, Math.floor(Math.log(raw) / Math.LN10)), s = [1, 2, 2.5, 5, 10].filter(function (k) { return k * p >= raw - 1e-9; })[0] * p;
      if (whole) s = Math.max(1, Math.ceil(s));
      var out = [0]; while (out[out.length - 1] < top - 1e-9) out.push(out[out.length - 1] + s);
      return out;
    }
    /** Columns by month. A month still running is striped; a month with an incomplete client list is grey. */
    function columns(o) {
      var rows = o.rows, top = Math.max.apply(null, [0].concat(rows.map(function (r) { return r[o.key] || 0; }))), ticks = steps(o.money ? top / 100 : top, !o.money).map(function (t) { return o.money ? t * 100 : t; }), max = ticks[ticks.length - 1];
      var name = function (r) { return new Date(r.month + "-15T00:00:00Z").toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" }); }, show = function (v) { return o.money ? peso(v) : String(v); };
      var tip = h("div", { class: "bx-tip", hidden: true }), empty_ = 0, kept = null;
      var drop = function () { if (kept) kept.col.classList.remove("is-kept"); kept = null; tip.hidden = true; };
      while (empty_ < rows.length && rows[empty_][o.key] == null) empty_++;
      var plot = h("div", { class: "bx-plot" }, ticks.map(function (t) { return h("div", { class: "bx-line" + (t ? "" : " is-base"), style: "bottom:" + (t / max * 100) + "%" }, h("span", null, o.money ? short(t) : String(t))); }),
        h("div", { class: "bx-cols" }, rows.map(function (r) {
          var v = r[o.key], lines = o.lines(r), soft = o.soft && o.soft(r);
          var col = h("div", { class: "bx-col", tabindex: "0", role: "button", "aria-label": name(r) + (r.complete ? "" : ", so far") + ": " + (v == null ? "no record" : show(v)) + ". " + lines.join(". ") },
            v == null ? h("i", { class: "is-none" }) : h("i", { class: soft ? "is-soft" : r.complete ? "" : "is-open", style: "height:" + Math.max(v > 0 ? 1 : 0, v / max * 100).toFixed(2) + "%" }));
          var on = function () {
            clear(tip); append(tip, [h("span", null, name(r) + (r.complete ? "" : " so far")), h("b", null, v == null ? "No record" : show(v))].concat(lines.map(function (t) { return h("span", null, t); })));
            tip.hidden = false;
            var box = plot.getBoundingClientRect(), c = col.getBoundingClientRect(), half = tip.offsetWidth / 2;
            tip.style.left = Math.max(half - 40, Math.min(c.left - box.left + c.width / 2, box.width - half)) + "px";
          };
          // Passing over shows the value; a click, tap or Enter keeps it until the next one.
          var pin = function () { var was = kept; drop(); if (was && was.col === col) return; kept = { col: col, on: on }; col.classList.add("is-kept"); on(); };
          var off = function () { if (kept) kept.on(); else tip.hidden = true; };
          col.addEventListener("pointerenter", function (e) { if (e.pointerType === "mouse") on(); });
          col.addEventListener("pointerleave", function (e) { if (e.pointerType === "mouse") off(); });
          col.addEventListener("focus", function () { if (col.matches(":focus-visible")) on(); });
          col.addEventListener("blur", off);
          col.addEventListener("click", function (e) { e.stopPropagation(); closeNote(); pin(); });
          col.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pin(); } else if (e.key === "Escape") drop(); });
          return col;
        })), empty_ > 1 && o.gap ? h("p", { class: "bx-gap", style: "width:" + (empty_ / rows.length * 100) + "%" }, o.gap) : null, tip);
      return h("section", { class: "bx-card bx-chart " + (o.cls || "") }, h("header", null, h("div", null, h("h2", null, o.title, info(o.title, o.about)), h("p", null, o.note)), o.badge ? h("span", { class: "bx-badge" }, o.badge) : null),
        plot, h("div", { class: "bx-months", "aria-hidden": "true" }, rows.map(function (r) { return h("span", null, new Date(r.month + "-15T00:00:00Z").toLocaleDateString("en-US", { month: "short", timeZone: "UTC" })); })),
        o.key_ ? h("p", { class: "bx-key" }, o.key_.map(function (k) { return h("span", null, h("i", { class: k[0] }), k[1]); })) : null);
    }
    function group(title, question, rows) {
      // Closed on a phone, where the four answers above already say the main thing.
      return h("details", { class: "bx-card bx-group", open: !global.matchMedia("(max-width: 760px)").matches }, h("summary", null, h("h2", null, title), h("p", { class: "bx-q" }, question)), h("dl", null, rows.filter(Boolean).map(function (r) {
        var m = r.m, none = m.value == null;
        return h("div", { class: r.total ? "is-total" : null }, h("dt", null, r.label, info(r.label, (r.about ? r.about + (none ? " " : "") : "") + (none ? m.reason : ""))),
          h("dd", { class: none ? "is-none" : null }, none ? (r.add ? h("a", { href: r.add }, "Add") : r.none || "Not enough data") : r.fmt(m.value), !none && r.sub ? h("small", null, r.sub) : null, r.behind ? behind(r.behind, r.label) : null));
      })));
    }
    function todo(label, count, amount, names, link, urgent) {
      var head = [h("span", { class: "bx-count" + (count ? urgent ? " is-red" : "" : " is-zero") }, String(count)), h("span", { class: "bx-what" }, label), amount ? h("span", { class: "bx-amount" }, amount) : null];
      if (!count) return h("div", { class: "bx-todo is-zero" }, head);
      return h("details", { class: "bx-todo" }, h("summary", null, head), h("ul", null, names.slice(0, 8).map(function (n) { return h("li", null, h("span", null, n[0]), h("span", null, n[1])); })),
        names.length > 8 || link ? h("p", null, names.length > 8 ? "And " + (names.length - 8) + " more. " : "", link ? h("a", { href: link[1] }, link[0]) : null) : null);
    }
    function tableOf(heads, rows, none) {
      if (!rows.length) return empty(none);
      return h("div", { class: "cs-table-wrap" }, h("table", { class: "cs-table cs-responsive" }, h("thead", null, h("tr", null, heads.map(function (t) { return h("th", null, t); }))),
        h("tbody", null, rows.map(function (r) { return h("tr", null, r.map(function (c, i) { return h("td", { "data-label": heads[i] }, typeof c === "object" && c !== null ? c : h("span", null, c == null || c === "" ? "—" : String(c))); })); }))));
    }
    function share(title, map, total, named) {
      var keys = Object.keys(map).sort(function (a, b) { return map[b] - map[a]; });
      if (!keys.length) return null;
      return h("div", null, h("h3", { class: "cs-section-title" }, title), h("div", { class: "cs-bars" }, keys.map(function (k) {
        return h("div", { class: "cs-bar-row bz-share" }, h("span", null, named ? named(k) : k.charAt(0).toUpperCase() + k.slice(1).replace(/_/g, " ")), h("div", { class: "cs-bar" }, h("i", { style: "width:" + Math.round(map[k] / (total || 1) * 100) + "%" })), h("span", { class: "cs-num" }, peso(map[k]))); })));
    }
    function signups() {
      if (!global.AthlevoStudioSignups) throw new Error("This page did not load completely. Refresh to try again.");
      return global.AthlevoStudioSignups.create({ ctx: ctx, h: h, append: append, clear: clear, peso: peso, many: many, pill: pill, empty: empty, fmtDate: fmtDate, get: get });
    }
    /** What happened today and what is coming up. Each line opens its records. */
    function pulse(p, t) {
      var week = { from: p.week_from, to: p.today }, list = function (filter, since) { return function () { global.AthlevoStudioSignups.show(filter, since); }; }, records = function (figure, title, dates) { return function () { openBehind(figure, title, dates); }; };
      var who = function (rows) { return rows.slice(0, 3).map(function (y) { return y.name.split(" ")[0] + (y.on ? " " + fmtDate(y.on) : ""); }).join(", ") + (rows.length > 3 ? " and " + (rows.length - 3) + " more" : ""); };
      var line = function (question, count, said, open, urgent) {
        return h("li", null, h("button", { type: "button", class: "bx-ask", onclick: open }, h("span", { class: "bx-count" + (count ? urgent ? " is-red" : "" : " is-zero") }, String(count)), h("span", { class: "bx-what" }, question, h("small", null, said))));
      };
      return h("section", { class: "bx-card bx-pulses", "aria-label": "Today" }, h("h2", null, "Today"), h("ul", null,
        line("Registered today", p.registered.today, many(p.registered.week, "sign-up") + " in the last 7 days", list("all", p.registered.today ? 1 : 7)),
        line("Paid today", p.paid.today, (p.paid.today ? peso(p.paid.today_cents) + " today. " : "") + many(p.paid.week, "payment") + ", " + peso(p.paid.week_cents) + " in the last 7 days", records("cash", "Paid in the last 7 days", week)),
        line("Starting within 7 days", p.starting.count, p.starting.count ? who(p.starting.names) : "Nobody who paid is waiting for these days", records("starting", "Paid, not started")),
        line("Renewed in the last 7 days", p.renewed.count, p.renewed.count ? peso(p.renewed.cents) + " received" : "No renewal in these days", records("renewed", "Renewed in the last 7 days", week)),
        line("Ending within 7 days", p.ending.count, p.ending.count ? who(p.ending.names) : "No plan ends without a next one", records("renewals", "Plans ending in the next 30 days")),
        line("Not paid yet", p.awaiting.count, p.awaiting.count ? who(p.awaiting.names) : "Nobody is waiting to pay", list("awaiting", 0), true)));
    }
    /** The newest people who registered, paid or not. */
    function latest(s) {
      var rows = signups();
      return h("section", { class: "bx-card bx-latest" }, h("header", null, h("h2", null, "Recent sign-ups"), h("a", { href: "#/business/signups", onclick: function (e) { e.preventDefault(); global.AthlevoStudioSignups.show("all", 0); } }, "See all " + s.total)), s.rows.length ? h("ul", { class: "bs-list" }, s.rows.map(function (r) { return rows.row(r, true); })) : empty("Nobody has registered yet."),
        s.complete ? null : h("p", { class: "cs-small cs-muted" }, "The list of accounts could not be read just now, so the newest sign-ups may be missing."));
    }
    /** Every payment in the chosen dates, by who paid. */
    function whence(rows, by, total) {
      if (!rows.length) return null;
      var bar = function (label, cents, sub) { return h("div", { class: "bx-from" }, h("span", null, label, sub ? h("small", null, sub) : null), h("i", { "aria-hidden": "true" }, h("b", { style: "width:" + Math.max(2, Math.round(cents / (total || 1) * 100)) + "%" })), h("strong", null, peso(cents))); };
      var methods = Object.keys(by).sort(function (a, b) { return by[b] - by[a]; });
      return h("section", { class: "bx-card bx-whence" }, h("h2", null, "Where the cash came from", info("Where the cash came from", "Every payment in the chosen dates, counted once on the day it arrived. New means their first payment in the records.")), rows.map(function (r) { return bar(r.label, r.cents, many(r.count, "payment")); }),
        h("h3", null, "How they paid"), methods.map(function (k) { return bar(global.AthlevoStudioSignups.method(k), by[k]); }), behind("sources", "Where the cash came from"));
    }
    /** Where every athlete stands today, whatever dates are chosen above. */
    function today(s, awaiting) {
      var names = function (rows, say) { return rows.length ? h("ul", null, rows.slice(0, 12).map(function (y) { return h("li", null, h("span", null, y.name), h("span", null, say(y))); }), rows.length > 12 ? h("li", null, h("span", null, "And " + (rows.length - 12) + " more")) : null) : null; };
      var tile = function (label, count, sub, about, list, figure, title) {
        var head = [h("div", { class: "bx-label" }, h("span", null, label), info(label, about)), h("div", { class: "bx-value" }, String(count)), h("div", { class: "bx-sub" }, sub)];
        return h("div", { class: "bx-stat" }, head, figure && count ? behind(figure, title || label) : null, list ? h("details", null, h("summary", null, "Show names"), list) : null);
      };
      var w = s.waiting, f = s.free, end = s.ending_today;
      return h("section", { class: "bx-card bx-today", "aria-label": "Athletes today" }, h("header", null, h("h2", null, "Athletes today"), h("p", { class: "bx-q" }, "Where everyone stands right now, whichever dates are chosen above")), h("div", { class: "bx-stats" },
        tile("On a paid plan", s.active, end.count ? many(end.count, "plan") + (end.count === 1 ? " ends" : " end") + " today, nothing recorded after" : "Counted in MRR", "Athletes inside a paid coaching period today." + (end.count ? " Ending today without a next period: " + end.names.join(", ") + "." : ""), null, "paying"),
        tile("Paid, not started", w.count, w.count ? peso(w.received_cents) + " received" + (w.tomorrow ? " \u00b7 " + w.tomorrow + (w.tomorrow === 1 ? " starts" : " start") + " tomorrow" : "") : "Nobody is waiting", "Their payment is already in Cash collected. They join Paying athletes and MRR on their first coaching day" + (w.monthly_cents ? ", adding " + peso(w.monthly_cents) + " a month once all have started" : "") + "." + (s.not_paid.count ? " " + many(s.not_paid.count, "more athlete") + " with a start date but no payment recorded: " + s.not_paid.clients.map(function (y) { return y.name; }).join(", ") + "." : ""), null, "starting"),
        tile("Between plans", awaiting.length, awaiting.length ? peso(awaiting.reduce(function (t, y) { return t + (y.monthly_cents || 0); }, 0)) + " a month if they renew" : "Nobody is waiting", "Their plan ended in the last three weeks and no new one is recorded. They are not in MRR or Paying athletes now. After three weeks without a new plan they count as left.", null, "between"),
        tile("Free trial", s.trials, "Not revenue yet", "Whop and manual free trials running today. They count as paying only after a payment.", null, "trials"),
        tile("Registered, free", f.count, f.checkout ? many(f.checkout, "person", "people") + " opened checkout, not paid" : f.paid_before ? f.paid_before + " paid before" : "No plan and no trial", "Accounts without a paid plan, a trial or a payment waiting to start." + (f.unlinked.length ? " Left out because someone with the same name pays you and is not linked yet: " + f.unlinked.map(function (y) { return y.name; }).join(", ") + "." : ""), names(f.clients, function (y) { return y.checkout ? "checkout opened, not paid" : y.paid_before ? "paid before" : "joined " + fmtDate(y.joined); }))));
    }
    /** How current the figures are, and what last came in from each source. */
    function freshness(f) {
      var w = f.whop, bad = w.error || w.failed || (f.meta && (f.meta.error || f.meta.stale));
      var said = ["Last payment recorded " + (f.last_payment_recorded_at ? ctx.fmt.ago(f.last_payment_recorded_at) : "never"),
        w.error ? "Whop: " + w.error : w.failed ? "Whop: " + many(w.failed, "message") + " not processed" : "Whop last heard " + (w.last_message_at ? ctx.fmt.ago(w.last_message_at) : "never"),
        f.meta ? "Meta ads " + (f.meta.last_ok_at ? ctx.fmt.ago(f.meta.last_ok_at) : "not read yet") : null].filter(Boolean);
      return h("p", { class: "bx-fresh" + (bad ? " is-late" : ""), role: "status" }, h("span", { class: "bx-pulse" }), h("b", { class: "bx-asof" }, "Up to date at " + clockOf(f.calculated_at)), h("span", null, said.join(" \u00b7 ")),
        info("How current this is", "Figures are worked out from the records each time and checked again every two minutes while this page is open. Whop payments are recorded when Whop reports them. A payment sent to you directly by GCash or bank counts once you enter it, because neither tells Athlevo."));
    }
    function clockOf(t) { return new Date(t).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Manila" }); }
    // The page checks for new records by itself, and draws again only when something changed.
    var EVERY = 120000, watch = null;
    function facts(d) { return JSON.stringify(Object.assign({}, d, { freshness: Object.assign({}, d.freshness, { calculated_at: null }) })); }
    function keepFresh(main, d) {
      if (watch) watch.stop();
      var had = facts(d), at = Date.now(), busy = false, here = global.location.hash, mark = main.querySelector(".bx-asof"), timer;
      var stop = function () { clearInterval(timer); doc.removeEventListener("visibilitychange", look); if (watch && watch.stop === stop) watch = null; };
      async function look() {
        if (!mark || !mark.isConnected || global.location.hash !== here) return stop();
        if (busy || doc.hidden || Date.now() - at < EVERY - 5000) return;
        // Not while someone is reading a name list, an explanation or a form.
        if (note || main.querySelector(".bx-stat details[open], .bx-todo[open]") || (doc.activeElement && /^(INPUT|SELECT|TEXTAREA)$/.test(doc.activeElement.tagName))) return;
        busy = true;
        try {
          var r = current(), next = await get("dashboard", { from: r.from, to: r.to });
          at = Date.now();
          if (!mark.isConnected) return stop();
          if (facts(next) !== had) { stop(); ctx.router({ silent: true }); } else mark.textContent = "Up to date at " + clockOf(next.freshness.calculated_at);
        } catch (e) {
          at = Date.now(); mark.textContent = "Could not check for new records. Showing " + clockOf(d.freshness.calculated_at); mark.parentNode.classList.add("is-late");
        }
        busy = false;
      }
      timer = setInterval(look, 15000); doc.addEventListener("visibilitychange", look);
      watch = { stop: stop };
    }
    async function pageDashboard(main) {
      var r = current(), d = await get("dashboard", { from: r.from, to: r.to }), m = d.metrics, x = d.insights, a = x.actions, q = x.answers, n = function (v) { return String(v); }, pct = function (v) { return (v * 100).toFixed(v >= 0.1 || !v ? 0 : 1) + "%"; };
      var gap = x.recorded_only, guess = x.mrr_estimate, then = x.prior.comparable ? days(x.prior) : null, cash = m.cash_collected, growth = x.cash_growth;
      var live = d.range.to === d.range.today, on = live ? "" : " on " + fmtDate(d.range.to);
      append(main, [filters(x.prior), freshness(d.freshness)]);

      append(main, h("div", { class: "bx-kpis" },
        kpi("Recorded MRR", m.mrr.value == null ? null : peso(m.mrr.value), guess ? "About " + peso(guess.value) + " with estimates" : gap ? "Incomplete: " + many(gap.clients, "payer") + " missing" : x.mrr_change.value != null ? [delta(x.mrr_change.value), " from " + peso(x.mrr_change.prior)] : m.mrr.value == null ? "No coaching dates recorded" : "Monthly value of current plans" + on, m.mrr.value == null ? null : h("span", { class: "bx-split" }, peso(d.split.renewal.automatic_cents) + " renews by itself, " + peso(d.split.renewal.manual_cents) + " paid by hand"),
          (m.mrr.definition || m.mrr.reason) + " This is not money received: that is Cash collected." + (gap ? " " + many(gap.clients, "client") + " paid in the four weeks before without coaching dates recorded, so the real figure is higher." : "") + (guess ? " The estimate adds " + many(guess.estimated_clients, "client") + " whose plan length is worked out from the amount they paid" + (guess.unsure ? "; for " + guess.unsure + " of them the length is uncertain" : "") + ". Nothing estimated is saved to a client\u2019s record." : "") + (m.mrr.unpaid_cents ? " " + peso(m.mrr.unpaid_cents) + " of it is from plans with no payment recorded." : ""), "is-lead", "mrr"),
        kpi("Cash collected", cash.value == null ? null : peso(cash.value), then && growth.prior_cents ? peso(growth.prior_cents) + " in " + then : cash.value == null ? "" : many(cash.count || 0, "payment"), null, cash.definition || cash.reason, null, "cash"),
        kpi("Paying athletes", m.paying_users.value == null ? null : n(m.paying_users.value), guess ? "About " + guess.paying + " with estimates" : gap ? "With coaching dates recorded" : x.paying_change.value != null ? [delta(x.paying_change.value), " from " + x.paying_change.prior] : "On a current paid plan" + on, null, (m.paying_users.definition || m.paying_users.reason) + (gap ? " " + many(gap.clients, "more client") + " paid in the four weeks before, but without coaching dates recorded." : "") + (m.paying_users.unpaid ? " " + many(m.paying_users.unpaid, "athlete") + " on a plan with no payment recorded." : ""), null, "paying"),
        kpi("Cash collection growth", growth.value == null ? null : h("span", { class: growth.value < -0.0005 ? "is-down" : null }, (growth.value > 0 ? "+" : growth.value < 0 ? "\u2212" : "") + Math.abs(growth.value * 100).toFixed(1) + "%"), growth.value == null ? "Nothing complete to compare" : "Compared with " + then, null,
          growth.value == null ? growth.reason : "Cash collected in these dates compared with " + then + ". MRR growth is not shown while coaching dates are missing, because it would mostly measure the records.", null, "growth")));

      append(main, h("div", { class: "bx-pair" }, pulse(d.pulse), latest(d.signups)));
      append(main, today(d.status, d.awaiting));

      var pair = q.growing.last_months, mon = function (k) { return new Date(k + "-15T00:00:00Z").toLocaleDateString("en-US", { month: "long", timeZone: "UTC" }); };
      append(main, h("section", { class: "bx-card bx-answers", "aria-label": "Four questions" },
        answer("Are we growing?", q.growing.state, q.growing.state === "unknown" ? "Can\u2019t tell yet" : q.growing.state === "flat" ? "Cash is level" : "Cash is " + q.growing.state + " " + pct(Math.abs(q.growing.change)), q.growing.state === "unknown" ? growth.reason : pair ? mon(pair[1].month) + " closed at " + short(pair[1].cash_cents) + ", " + mon(pair[0].month) + " at " + short(pair[0].cash_cents) + "." : "Compared with " + then + "."),
        answer("Are we profitable?", q.profitable.state, q.profitable.state === "unknown" ? "Can\u2019t tell yet" : (q.profitable.state === "up" ? "Yes, " : "No, ") + peso(q.profitable.value), q.profitable.state === "unknown" ? (q.profitable.lacking ? "Missing " + q.profitable.lacking.join(" and ") + "." : x.result.reason) : "After recorded ads, fees and expenses.", q.profitable.state === "unknown" && q.profitable.lacking ? (/^adv/.test(q.profitable.lacking[0]) && q.profitable.lacking.length === 1 ? ["Add ad spend", "#/business/ads"] : ["Add costs", "#/business/expenses"]) : null),
        answer("How efficiently are we acquiring?", q.acquiring.state, q.acquiring.cac != null ? short(q.acquiring.cac) + " per client" : q.acquiring.new_clients != null ? many(q.acquiring.new_clients, "new client") : "Can\u2019t tell yet", (q.acquiring.cac != null ? many(q.acquiring.new_clients, "new client") + ". " : "") + (q.acquiring.prior != null ? q.acquiring.prior + " in " + then + ". " : "") + (q.acquiring.cac == null ? "Cost per client needs ad spend." : ""), q.acquiring.cac == null ? ["Add ad spend", "#/business/ads"] : null),
        answer("Are we retaining them?", q.retaining.state, q.retaining.state === "known" ? (q.retaining.estimated ? "About " + pct(q.retaining.churn) + " leave a month" : pct(q.retaining.churn) + " left in " + mon(x.churn.month)) : q.retaining.state === "partial" ? q.retaining.returned + " of " + q.retaining.clients + " paid again" : "Can\u2019t tell yet", q.retaining.state === "partial" ? "Within 100 days of their first payment. An estimate." : q.retaining.state === "known" ? q.retaining.estimated ? "Estimated from payments, " + mon(x.churn.months[0]) + " to " + mon(x.churn.months[x.churn.months.length - 1]) + "." : "Of clients paying when the month began." + (x.churn.assumed ? " Partly on assumed plan lengths." : "") : x.second_payment.reason)));

      append(main, desk().targets(d.targets));
      append(main, desk().adAlert(d.ads, d.range.today));
      desk().freshen(d.ads);

      if (gap) append(main, h("a", { class: "bx-alert", href: "#/business/review" }, h("span", { class: "bx-dot" }), h("span", null, h("b", null, "MRR is incomplete. "), many(gap.clients, "client") + " paid " + peso(gap.cents) + (live ? " in the last four weeks" : " in the four weeks to " + fmtDate(d.range.to)) + " without coaching dates."), h("span", { class: "bx-go" }, "Review")));

      var share = function (v) { return v == null ? null : peso(v) + " from returning clients"; }, hist = x.history, before = function (row) { return hist[hist.indexOf(row) - 1]; };
      var softMrr = hist.some(function (h2) { return h2.estimate; });
      append(main, h("div", { class: "bx-main" },
        columns({ title: "Cash collected", cls: "bx-wide", note: "By month, on the day the money arrived", rows: hist, key: "cash_cents", money: true, about: "Payments received, including prepayments in full. It moves with when clients pay, so one month alone says little. Always the last 12 months, whichever dates are chosen above.",
          key_: hist.some(function (y) { return !y.complete; }) ? [["", "Full month"], ["is-open", "Month so far"]] : null,
          lines: function (y) { var b = before(y); return [many(y.payments, "payment"), share(y.returning_cents), y.complete && b && b.complete && b.cash_cents ? (y.cash_cents >= b.cash_cents ? "Up " : "Down ") + Math.abs((y.cash_cents / b.cash_cents - 1) * 100).toFixed(0) + "% on the month before" : null].filter(Boolean); } }),
        h("section", { class: "bx-card bx-actions" }, h("h2", null, "Needs your attention"),
          todo("Failed payments", a.failed.past_due, a.failed.past_due ? peso(a.failed.monthly_cents) + " a month" : null, [["Whop is retrying them", ""]], null, true),
          a.awaiting.length ? todo("Between plans, not renewed", a.awaiting.length, peso(a.awaiting.reduce(function (t, y) { return t + (y.monthly_cents || 0); }, 0)) + " a month", a.awaiting.map(function (y) { return [y.name, "ended " + fmtDate(y.ended)]; }), null, true) : null,
          a.current_unpaid.length + a.starting_unpaid.length ? todo("On a plan, no payment recorded", a.current_unpaid.length + a.starting_unpaid.length, null, a.current_unpaid.concat(a.starting_unpaid).map(function (y) { return [y.name, peso(y.price_cents) + " \u00b7 from " + fmtDate(y.starts)]; }), ["Open Payments", "#/business/payments"], true) : null,
          a.follow_ups.length ? todo("Leads to follow up", a.follow_ups.length, null, a.follow_ups.map(function (y) { return [y.name, "due " + fmtDate(y.on)]; }), ["Open Sales", "#/business/leads"], true) : null,
          todo("Renewals in 30 days", a.renewals.count, a.renewals.count ? peso(a.renewals.value_cents) : null, a.renewals.clients.map(function (y) { return [y.name, fmtDate(y.ends) + " \u00b7 " + (y.price_cents == null ? "no price" : peso(y.price_cents))]; })),
          todo("Paid, not started or not linked", a.starting.length + a.unlinked.length, null, a.unlinked.map(function (y) { return [y.name, "no account yet"]; }).concat(a.starting.map(function (y) { return [y.name, "starts " + fmtDate(y.starts)]; })), a.unlinked.length ? ["Open Sales", "#/business/leads"] : null),
          todo("Paid, no coaching dates", a.no_dates.length, null, a.no_dates.map(function (y) { return [y.name, peso(y.amount_cents) + " \u00b7 " + fmtDate(y.paid_on)]; }), ["Open Review", "#/business/review"]),
          a.no_terms.length ? h("details", { class: "bx-quiet" }, h("summary", null, many(a.no_terms.length, "coached athlete") + " with no price"), h("p", null, "Fine if they don\u2019t pay you: " + a.no_terms.map(function (y) { return y.name; }).join(", ") + ".")) : null),
        columns({ title: softMrr ? "MRR with estimates" : "Recorded MRR", cls: "bx-half2", note: softMrr ? "Grey months include estimates from payments" : "At the end of each month", rows: hist.map(function (y) { return Object.assign({}, y, { shown_cents: y.estimate ? y.estimate.value : y.unrecorded ? null : y.mrr_cents }); }), key: "shown_cents", money: true, badge: softMrr ? "Estimated" : null, gap: "Too early to tell", about: "The monthly value of the plans clients were on at the end of each month. It is not cash. A grey month includes clients who paid without coaching dates recorded: how long their plan ran is worked out from the amount. Tap a month to see how much of it is recorded.",
          soft: function (y) { return Boolean(y.estimate); }, lines: function (y) { return y.estimate ? [(y.mrr_cents == null ? "None" : peso(y.mrr_cents)) + " of it recorded", many(y.estimate.paying, "client") + ", " + y.estimate.estimated_clients + " estimated"] : [y.shown_cents == null ? null : many(y.paying, "client") + " with dates"].filter(Boolean); } }),
        columns({ title: "New clients", cls: "bx-half2", note: "By first recorded payment", gap: "Too early to tell", rows: hist, key: "new_clients", about: "People whose first recorded payment fell in the month. An estimate: the same person written two ways counts twice, and payments without a name are left out. The first 90 days of the records are left empty, because someone who paid then may already have been a client.",
          key_: hist.some(function (y) { return !y.complete; }) ? [["", "Full month"], ["is-open", "Month so far"]] : null, lines: function (y) { return [y.new_clients == null ? "Too early in the records to tell" : null, y.nameless && y.new_clients != null ? many(y.nameless, "payment") + " without a name left out" : null].filter(Boolean); } })));

      var est = "est.", sub = function (v) { return v == null || !then ? null : "was " + v; };
      if (d.whop.stored && (d.whop.stored.error || d.whop.stored.waiting || d.whop.stored.unreadable)) append(main, h("a", { class: "bx-alert", href: "#/business/review" }, h("span", { class: "bx-dot" }), h("span", null, h("b", null, "Whop payments need a look. "), d.whop.stored.error || [d.whop.stored.waiting ? many(d.whop.stored.waiting, "payment") + " may already be entered by hand and count nowhere yet." : "", d.whop.stored.unreadable ? many(d.whop.stored.unreadable, "Whop record") + " could not be read, so cash may be incomplete." : ""].filter(Boolean).join(" ")), h("span", { class: "bx-go" }, "Review")));
      append(main, whence(d.sources, d.cash.by_method, d.cash.gross));
      append(main, h("div", { class: "bx-groups" },
        group("Revenue, kept apart", "Received, active, automatic and paid ahead", [
          { label: "Collected in these dates", m: cash, fmt: peso, behind: "sources", about: "Money that arrived. A three-month payment counts in full on the day it was paid." },
          { label: "Active coaching, per month", m: m.mrr, fmt: peso, behind: "mrr", about: "MRR: the monthly value of the plans clients are on. Not money received." },
          { label: "Of which renews by itself", m: { value: d.split.renewal.automatic_cents }, fmt: peso, sub: many(d.split.renewal.automatic_clients, "client"), about: "Contracted: a card on Whop that is charged by itself and is not set to stop." },
          { label: "Of which is paid by hand", m: { value: d.split.renewal.manual_cents }, fmt: peso, sub: many(d.split.renewal.manual_clients, "client"), about: "GCash, bank and other payments. It comes again only when the athlete decides to pay again, so it is expected and not contracted. The two parts add up to MRR." },
          { label: "Change in MRR", m: d.movement ? { value: d.movement.end - d.movement.start } : { value: null, reason: m.mrr.reason }, fmt: peso, behind: "movement", about: "MRR on the last day chosen minus MRR on the day before the first. See records shows who joined, renewed late, changed price or left." },
          { label: "Paid ahead, still to deliver", m: m.prepaid, fmt: peso, behind: "prepaid", about: (m.prepaid.definition || "") + " It includes plans that are paid but have not started." },
          { label: "Of which not started yet", m: { value: d.status.ahead.cents }, fmt: peso, behind: "ahead", sub: many(d.status.ahead.periods, "plan"), about: "Payments for coaching that starts after today, for new and current athletes. Already in the cash of the day they were paid, and not in MRR until the first coaching day." }]),
        group("Acquisition", "What does a new client cost and bring?", [
          { label: "New clients", m: x.new_clients, fmt: n, behind: "new_clients", sub: sub(x.new_clients.prior), about: "First recorded payment in these dates. An estimate." }, { label: "Coaching ad spend", m: x.ad_spend, fmt: peso, behind: "ad_spend", add: "#/business/ads", about: "Campaigns marked as Athlevo coaching, with the 12% VAT on Meta ads.", sub: x.ad_spend.undecided || x.ad_spend.unrecorded ? [x.ad_spend.undecided ? "plus up to " + peso(x.ad_spend.undecided.cents) + " in " + many(x.ad_spend.undecided.campaigns, "campaign") + " you have not reviewed" : null].concat((x.ad_spend.unrecorded || []).map(function (g) { return "about " + peso(g.cents) + " may be missing: account ending " + g.account_ref.slice(-4) + " is recorded only to " + fmtDate(g.recorded_to); })).filter(Boolean).join("; ") : x.ad_spend.days < x.ad_spend.of ? x.ad_spend.days + " of " + x.ad_spend.of + " days" : null },
          { label: "Cost per new client (CAC)", m: x.cac, fmt: peso, behind: "cac", sub: est, about: "Coaching ad spend \u00f7 new clients. Other sales costs are not included." }, { label: "Lifetime value (LTV)", m: x.ltv, fmt: peso, behind: x.ltv.value == null ? null : "value", sub: x.ltv.days ? "first 6 months, " + est : est, about: x.ltv.days ? "Average cash a new client paid in their first " + x.ltv.days + " days, from " + many(x.ltv.clients, "client") + " who have had that long. Later payments are not projected, so the full value is higher." : "" }, { label: "LTV:CAC", m: x.ltv_cac, fmt: function (v) { return v.toFixed(1) + "\u00d7"; }, sub: est, about: "Lifetime value \u00f7 cost per new client in these dates." }, { label: "Ad-attributed ROAS", m: x.meta_roas || { value: null, reason: "" }, fmt: function (v) { return (x.meta_roas.at_least ? "\u2265 " : "") + v.toFixed(2) + "\u00d7"; }, sub: "from Meta", about: "Purchases Meta traced to your coaching ads \u00f7 spend before VAT, as in Ads Manager." + (x.meta_roas && x.meta_roas.at_least ? " Meta has no value for " + x.meta_roas.unpriced + " of " + many(x.meta_roas.purchases, "purchase") + ", so the real figure is higher." : "") }, { label: "Revenue \u00f7 ad spend", m: x.roas, fmt: function (v) { return v.toFixed(1) + "\u00d7"; }, sub: "all coaching cash, " + est, about: "Coaching cash collected \u00f7 coaching ad spend, with VAT. It includes returning clients and people who never saw an ad, so it is not ROAS." }, { label: "New client revenue \u00f7 ad spend", m: x.new_roas, fmt: function (v) { return v.toFixed(1) + "\u00d7"; }, sub: est, about: "Cash from clients who first paid in these dates \u00f7 coaching ad spend. Below 1\u00d7 the ads had not paid for themselves yet by the last day." }, { label: "Free trials running", m: m.active_trials, fmt: n, behind: "trials", sub: "today" }]),
        group("Retention", "Do clients stay and pay again?", [
          { label: "Renewed in these dates", m: { value: d.renewed.count }, fmt: n, behind: "renewed", sub: d.renewed.returned ? d.renewed.returned + " more came back" : null, about: "A next paid plan within three weeks of the one before, counted on the day it was paid." }, { label: "Paid again in 100 days", m: x.second_payment, fmt: pct, behind: x.second_payment.value == null ? null : "returned", sub: est, about: "Of new clients whose first payment was more than 100 days ago, the share who paid again within 100 days. An estimate from payment names." }, { label: "Cash from returning clients", m: x.returning_cash, fmt: pct, behind: x.returning_cash.value == null ? null : "repeat", sub: est, about: "Share of the cash in these dates from people who had paid before." },
          { label: "Monthly churn", m: x.churn, fmt: pct, behind: "churn", sub: x.churn.months ? est + " " + mon(x.churn.months[0]).slice(0, 3) + "\u2013" + mon(x.churn.months[x.churn.months.length - 1]).slice(0, 3) : x.churn.month ? mon(x.churn.month) + (x.churn.assumed ? ", " + est : "") : null, about: x.churn.months ? "Monthly average over these months: clients whose paid time ended and who did not pay again within 3 weeks \u00f7 clients active when each month began (" + x.churn.left + " of " + x.churn.open + "). Plan lengths are worked out from amounts paid where dates are missing." : "Athletes who left \u00f7 athletes paying when the month began" + (x.churn.base ? " (" + x.churn.left + " of " + x.churn.base + ")" : "") + ". Someone who renews within three weeks has not left, so this is the latest month whose three weeks are over." + (x.churn.assumed ? " For " + x.churn.assumed + " of those " + x.churn.base + " clients the plan length is assumed from what they paid." : "") }, { label: "Recorded as not renewing", m: m.cancellations, fmt: n, behind: m.cancellations.value ? "leaving" : null, about: m.cancellations.definition }]),
        group("Profitability", "What is left after costs?", [
          { label: "Cash collected", m: cash, fmt: peso, behind: "cash" }, { label: "Refunds", m: m.refunds.value === 0 ? { value: null, reason: "Counted as none in the operating result." } : m.refunds, fmt: function (v) { return "\u2212" + peso(v); }, none: "None recorded", about: m.refunds.definition || "" }, { label: "Processing fees", m: m.fees, behind: "fees", fmt: function (v) { return "\u2212" + peso(v); }, none: "Not recorded", sub: m.fees.unknown ? "partly recorded" : null, about: m.fees.definition },
          { label: "Advertising", m: x.ad_spend, behind: "ad_spend", fmt: function (v) { return "\u2212" + peso(v); }, add: "#/business/ads" }, { label: "Operating expenses", m: x.expenses, behind: "expenses", fmt: function (v) { return "\u2212" + peso(v); }, add: "#/business/expenses", sub: x.expenses.months < x.expenses.of ? x.expenses.months + " of " + x.expenses.of + " months" : null, about: "Expenses you recorded, on the day they were paid." },
          { label: "Operating result", m: x.result, fmt: peso, behind: "result", total: true, sub: est, about: "Cash collected minus refunds, recorded fees, coaching ads and expenses. Shown only when costs cover the dates." }, { label: "Contribution margin", m: x.contribution, fmt: peso, behind: x.contribution.value == null ? null : "contribution", sub: x.contribution.share != null ? pct(x.contribution.share) + " of coaching cash, " + est : est, about: "Coaching cash minus refunds, recorded payment fees and coaching ads. Coach pay and tools are not taken off here: they are in operating expenses." + (x.contribution.fees_unknown ? " Fees are not recorded for " + many(x.contribution.fees_unknown, "payment") + ", so this may be a little high." : "") }, { label: "Margin", m: x.margin, fmt: pct, sub: est, about: "Operating result \u00f7 cash collected after refunds." }])));
      append(main, h("p", { class: "bx-foot" }, "Figures marked est. are estimates. Tap i for how each is worked out. ", h("a", { href: "#/business/reports" }, "Detailed reports")));
      keepFresh(main, d);
    }

    /* ── Reports: every figure and table behind the dashboard ── */
    async function pageReports(main) {
      var r = current(), d = await get("dashboard", { from: r.from, to: r.to }), m = d.metrics, x = d.insights, n = function (v) { return String(v); }, holes = Object.keys(x.gaps).some(function (k) { return x.gaps[k]; });
      append(main, rangeBar([exportButton("summary"), whopButton(d.whop)]));
      if (holes) append(main, h("p", { class: "cs-small cs-muted" }, "Some clients paid without coaching dates recorded. MRR, paying clients and who left are recorded figures only, and churn is left out for those months."));
      var seen = { MRR: "mrr", "MRR growth": "movement", "Paying clients": "paying", "Active trials": "trials", "Cash collected": "cash", "Processing fees": "fees", "Prepaid coaching": "prepaid", "Coaching ad spend": "ad_spend", "Operating expenses": "expenses" };
      var line = function (label, v, fmt, extra) { return [seen[label] && v.value != null ? h("span", { class: "bx-named" }, label, behind(seen[label], label)) : label, v.value == null ? "Not available" : fmt(v.value), v.value == null ? v.reason : [v.basis === "actual" ? "" : BASIS[v.basis][0] + ". ", v.definition || "", extra ? " " + extra : ""].join("")]; };
      append(main, card("All figures", tableOf(["Figure", "Value", "How it is worked out"], [
        line("MRR", m.mrr, peso, m.mrr.unpriced ? many(m.mrr.unpriced, "client") + " without a price." : ""), line("ARR", m.arr, peso), line("MRR growth", x.mrr_change.value == null && m.mrr_growth.value != null ? x.mrr_change : m.mrr_growth, percent), line("Paying clients", m.paying_users, n), line("New subscriptions", m.new_subscriptions, n), line("Active trials", m.active_trials, n),
        line("Cancellations", m.cancellations, n, m.cancellations.leaving ? many(m.cancellations.leaving, "more client") + " leaving when paid time ends." : ""), line("Cash collected", m.cash_collected, peso, m.cash_collected.count ? many(m.cash_collected.count, "payment") + "." : ""), line("Refunds", m.refunds, peso), line("Processing fees", m.fees, function (v) { return peso(v, true); }, m.fees.waiting ? many(m.fees.waiting, "card payment is", "card payments are") + " waiting for Whop's fee." : m.fees.unknown ? many(m.fees.unknown, "payment") + " made another way have none recorded." : ""), line("Tax", m.tax, function (v) { return peso(v, true); }, m.tax.unknown ? "Not recorded for " + many(m.tax.unknown, "payment") + "." : ""), line("Net cash", m.net_cash, peso),
        line("Prepaid coaching", m.prepaid, peso, m.prepaid.unallocated ? many(m.prepaid.unallocated, "payment") + " not matched to a period." : ""), line("Coaching ad spend", x.ad_spend, peso, m.ad_spend.app_cents ? "Plus " + peso(m.ad_spend.app_cents) + " for the app." : ""), line("Operating expenses", x.expenses, peso)], "")));
      append(main, card("Month by month", [tableOf(["Month", "MRR", "Paying", "New", "Returning", "Left", "Churn", "Cash", "Refunds", "Coaching ads", "Expenses"], d.trend.slice().reverse().map(function (t) {
        var g = x.gaps[t.month];
        return [monthName(t.month) + (t.complete ? "" : " (so far)"), t.paying ? peso(t.mrr_cents) + (g ? " \u2020" : "") + (t.basis === "historical" ? " *" : "") : g ? "Not recorded" : peso(t.mrr_cents), t.paying || !g ? t.paying : "Not recorded", t.new_clients, t.returning_clients, t.churned_clients + (t.open_clients ? " (" + t.open_clients + " may still renew)" : ""), g || t.churn_rate == null ? "\u2014" : (t.churn_rate * 100).toFixed(1) + "% of " + t.churn_base, peso(t.cash_cents), peso(t.refunds_cents), t.ad_spend_cents ? peso(t.ad_spend_cents) : "Not recorded", t.expenses_cents ? peso(t.expenses_cents) : "Not recorded"];
      }), "No months in this range."), h("p", { class: "cs-def" }, "\u2020 Incomplete: clients paid without coaching dates recorded. * Historical: rebuilt from records entered after that month. New, returning and left count recorded coaching periods. Left means no new plan within three weeks of the last paid day. Churn is clients who left \u00f7 clients paying at the start of the month, and can still rise while some may renew.")]));
      var mv = d.movement;
      append(main, h("div", { class: "cs-grid bz-half" },
        card("Why recorded MRR changed", mv ? [holes ? h("p", { class: "cs-small cs-muted" }, "Part of this change comes from dates being recorded, not from the business.") : null, tableOf(["Change", "Clients", "MRR"], [["Before this range", "", peso(mv.start)], ["New clients", mv.new_clients, peso(mv.new)], ["Returning clients", mv.returning_clients, peso(mv.returning)], ["Between plans", mv.between_clients, peso(mv.between)], ["Higher prices", "", peso(mv.expansion)], ["Lower prices", "", peso(mv.contraction)], ["Clients who left", mv.churned_clients, peso(mv.churned)], ["At the end", "", peso(mv.end)]], "")] : empty("No paid subscription period is recorded yet.")),
        card("Upcoming renewals", [h("p", { class: "cs-small" }, d.renewals.map(function (y) { return y.days + " days: " + y.count + " (" + peso(y.value_cents) + ")"; }).join(" \u00b7 ")),
          tableOf(["Client", "Paid until", "Price"], d.renewals[2].clients.slice(0, 50).map(function (c) { return [c.name, fmtDate(c.ends, true), c.price_cents == null ? "No price" : peso(c.price_cents) + " " + c.billing_period]; }), "Nobody's paid time ends in the next 30 days.")])));
      var how = [share("MRR by plan", d.split.by_tier, m.mrr.value), share("MRR by billing period", d.split.by_billing, m.mrr.value), share("Cash by payment method", d.cash.by_method, d.cash.gross, global.AthlevoStudioSignups.method)].filter(Boolean);
      if (how.length) append(main, card("Where it comes from", how));
      append(main, card("What each word means", tableOf(["Word", "Meaning", "Counts in"], WORDS, "")));
    }
    // The same rules the server uses (lib/server/business/signups.js and metrics.js).
    var WORDS = [["Registered", "Someone made an account. Paid or not.", "Sign-ups only"], ["Checkout opened", "They opened the card page and did not finish. Nothing was paid, and it does not change how they pay.", "Awaiting payment"],
      ["Paid", "The money arrived and is recorded. A 3-month payment counts in full on that day.", "Cash collected"], ["Paid, not started", "Paid, and the first coaching day is later.", "Cash collected and Paid ahead. MRR from the first coaching day"],
      ["Active", "Today is inside a paid coaching period.", "Paying athletes and MRR: weekly \u00d7 52 \u00f7 12, monthly \u00d7 1, 3 months \u00f7 3"], ["Renews by itself", "A card on Whop that is charged by itself and is not cancelled.", "The contracted part of MRR"], ["Paid by hand", "GCash, bank or cash. The next payment comes only if they decide to pay again.", "The rest of MRR, never called automatic"],
      ["Renewed", "A next paid plan within three weeks of the one before.", "Renewals, on the day it was paid"], ["Between plans", "The last paid day passed less than three weeks ago.", "Not in MRR, not lost yet"], ["Left", "Three weeks passed without a new plan, or they told you they are stopping.", "Monthly churn"]];
    function whopButton(w) {
      if (!w.ready) return h("span", { class: "cs-muted cs-small" }, w.stored ? w.stored.error || "Whop payments are added as Whop reports them" + (w.last ? ". Last added " + ctx.fmt.ago(w.last.finished_at) : "") : "Automatic Whop payments: not connected");
      var b = btn("Update from Whop", async function () {
        b.disabled = true;
        try { var r = await send("whop_sync"); ctx.toast(r.added ? many(r.added, "Whop record") + " added" : "Whop is up to date"); ctx.router(); } catch (e) { ctx.toast(e.message); b.disabled = false; }
      });
      return [b, w.last ? h("span", { class: "cs-muted cs-small" }, (w.last.status === "ok" ? "Updated " : "Failed ") + ctx.fmt.ago(w.last.finished_at) + (w.last.message ? ". " + w.last.message : "")) : null];
    }

    /* ── Records ── */
    async function pageRecords(main, tab) {
      var kind = KIND[tab], r = current(), d = await get("records", { kind: kind, from: r.from, to: r.to });
      var fromMeta = kind === "ad_spend" ? await desk().metaBar() : null;
      append(main, rangeBar([exportButton(kind), fromMeta, btn(tab === "payments" ? "Add payment" : tab === "periods" ? "Add subscription" : tab === "expenses" ? "Add expense" : "Add ad spend", function () { if (kind === "expenses") expenseModal(); else addModal(kind); }, "cs-btn-primary")]));
      var del = function (x) { return x.can_void ? btn("Remove", function () { voidModal(kind, x); }) : ""; }, src = function (x) { return SOURCE[x.source] || x.source; };
      if (kind === "payments") append(main, card(many(d.total, "record"), tableOf(["Date", "Client", "Type", "Amount", "Fee", "Method", "Reference", "Source", ""], d.rows.map(function (x) {
        return [fmtDate(x.date, true), x.name, x.kind.charAt(0).toUpperCase() + x.kind.slice(1) + (x.category === "coaching" ? "" : x.category === "app_pro" ? " (app)" : " (other)"), peso(x.amount_cents, true), x.fee_cents == null ? "Not recorded" : peso(x.fee_cents, true), global.AthlevoStudioSignups.method(x.method), x.reference, src(x), del(x)]; }), "No payments in this range.")));
      else if (kind === "periods") append(main, [h("p", { class: "cs-small cs-muted" }, "Periods recorded in Coach Studio are edited on the athlete's profile and always win over an import. When the dates chosen run to today, plans that start later are listed too."), card(many(d.total, "period"), tableOf(["Client", "From", "To", "Billing", "Agreed price", "Status", "Source", ""], d.rows.map(function (x) {
        return [x.name, fmtDate(x.from, true), fmtDate(x.to, true), x.billing_period, x.is_trial ? "Free trial" : x.price_cents == null ? "No price" : peso(x.price_cents, true), x.renewal_status === "not_renewing" ? "Not renewing" : x.status === "active" && x.from > r.to ? "Starts later" : x.status === "active" && x.to < ctx.fmt.todayKey() ? "expired" : x.status, src(x), del(x)]; }), "No subscription periods in this range."))]);
      else if (kind === "expenses") append(main, [h("p", { class: "cs-small cs-muted" }, "Advertising goes under Advertising and payment fees under Payments, so nothing is counted twice."), card(many(d.total, "expense"), tableOf(["Date", "Category", "For", "Paid to", "Amount", "Method", "Reference", ""], d.rows.map(function (x) {
        return [fmtDate(x.date, true), EXPENSE[x.category], x.description, x.paid_to, peso(x.amount_cents, true), x.method, x.reference, del(x)]; }), "No operating expenses in this range."))]);
      else append(main, [desk().adResults(d.results, r, PURPOSE), card("Campaigns", [h("p", { class: "cs-small" }, "Spend is recorded only for Athlevo's campaigns. " + (d.results ? "A new campaign is sorted by its own ads: one that offers coaching and leads to a chat or a coaching page counts as coaching. An unclear one waits on the Review page. Change any of them here." : "A new campaign is left out until you confirm it on the Import page.")), h("details", { class: "bz-fold", open: d.results ? null : "" }, h("summary", null, "Show " + many(d.campaigns.length, "campaign")), tableOf(["Campaign", "Total recorded", "Purpose"], d.campaigns.map(function (c) {
        var s = select(Object.keys(PURPOSE).map(function (k) { return { key: k, label: PURPOSE[k] }; }), c.purpose, { class: "cs-input", "aria-label": "Purpose of " + c.campaign });
        s.addEventListener("change", async function () { s.disabled = true; try { await send("ad_purpose", { campaign_key: c.campaign_key, purpose: s.value }); ctx.toast("Saved"); } catch (e) { ctx.toast(e.message); } ctx.router(); });
        return [c.automatic ? c.campaign + " (sorted automatically)" : c.campaign, peso(c.amount_cents, true), s]; }), "No campaign has been reviewed yet."))]),
        card(d.results ? "Added by hand or from a file" : many(d.total, "cost"), tableOf(["From", "To", "Campaign", "Amount", "Purpose", "Source", ""], d.rows.map(function (x) { return [fmtDate(x.from, true), fmtDate(x.to, true), x.campaign, peso(x.amount_cents, true), PURPOSE[x.purpose], src(x), del(x)]; }), d.results ? "None in this range that Meta\u2019s daily figures do not already cover." : "No advertising spend in this range."))]);
      if (d.total > d.rows.length) append(main, empty("Showing the newest " + d.rows.length + ". Export CSV has all " + d.total + "."));
    }
    function expenseModal() {
      var day = h("input", { type: "date", value: ctx.fmt.todayKey() }), cat = select([{ key: "", label: "Choose a category" }].concat(Object.keys(EXPENSE).map(function (k) { return { key: k, label: EXPENSE[k] }; })), "");
      var what = h("input", { type: "text", maxlength: 200 }), amount = h("input", { type: "text", inputmode: "decimal" }), who = h("input", { type: "text", maxlength: 160 }), method = h("input", { type: "text", maxlength: 60 }), ref = h("input", { type: "text", maxlength: 160 });
      var box = h("input", { type: "checkbox" }), twice = h("label", { class: "bz-check", hidden: true }, box, h("span", null, "This is a separate expense"));
      ctx.modals.form("Add expense", function () {
        return [h("div", { class: "cs-row" }, field("Date paid", day), field("Amount in pesos", amount)), field("Category", cat), field("What it was for", what), h("div", { class: "cs-row" }, field("Paid to (optional)", who), field("Method (optional)", method)), field("Reference (optional)", ref), twice];
      }, "Save", async function () {
        try { await send("expense_add", { spent_on: day.value, amount: amount.value, category: cat.value, description: what.value, paid_to: who.value, method: method.value, reference: ref.value, separate: box.checked }); }
        catch (e) { if (e.status === 409) { twice.hidden = false; throw new Error(e.message + " Tick the box if this one is separate."); } throw e; }
        ctx.toast("Saved"); ctx.router();
      });
    }
    function voidModal(kind, x) {
      var why = h("input", { maxlength: 300, placeholder: "e.g. Entered twice" });
      ctx.modals.form("Remove this record?", function () { return [h("p", { class: "cs-small" }, "It stops counting everywhere. The removal and its reason stay in the audit history. A removed record cannot be restored, only entered again."), field("Reason", why)]; }, "Remove", async function () {
        await send("void", { kind: kind, id: x.id, reason: why.value }); ctx.toast("Removed"); ctx.router();
      });
    }
    function addModal(kind) {
      var inputs = {}, skip = { currency: 1, category: kind === "payments" ? 0 : 1 };
      var opts = { type: [["payment", "Payment"], ["refund", "Refund"]], billing_period: [["monthly", "Monthly"], ["weekly", "Weekly"], ["quarterly", "Quarterly"], ["other", "Other"]], trial: [["no", "No"], ["yes", "Yes"]],
        purpose: [["coaching", "Athlevo coaching"], ["app", "Athlevo app"]], category: [["coaching", "Coaching"], ["app", "Athlevo app"], ["other", "Other"]], outcome: [["", "Active or renewed"], ["cancelled", "Not renewing"]] };
      var twice = h("label", { class: "bz-check", hidden: true }), box = h("input", { type: "checkbox" }), said = h("span", null, "");
      append(twice, [box, said]);
      ctx.modals.form(kind === "payments" ? "Add payment" : kind === "periods" ? "Add subscription period" : "Add ad spend", function () {
        return sheet.FIELDS[kind].concat(kind === "ad_spend" ? [{ key: "purpose", label: "What it was for", need: true }] : []).filter(function (f) { return !skip[f.key]; }).map(function (f) {
          var date = /^(date|date_to|period_start|period_end)$/.test(f.key), money = /^(amount|fee|tax|price)$/.test(f.key);
          var el = opts[f.key] ? select(opts[f.key].map(function (o) { return { key: o[0], label: o[1] }; }), opts[f.key][0][0]) : h("input", { type: date ? "date" : "text", inputmode: money ? "decimal" : null, maxlength: 300 });
          inputs[f.key] = el;
          return field(f.label + (f.need ? "" : " (optional)"), el);
        }).concat([twice]);
      }, "Save", async function () {
        var row = {};
        Object.keys(inputs).forEach(function (k) { row[k] = inputs[k].value; });
        var decisions = {}, p = await send("preview", { kind: kind, rows: [row] });
        if (kind === "ad_spend" && p.campaigns.length) {
          if (p.campaigns[0].purpose === "not_athlevo") throw new Error("You marked this campaign as not Athlevo's. Change it under Campaigns first.");
          if (!p.campaigns[0].purpose) { decisions[p.campaigns[0].campaign_key] = row.purpose; p = await send("preview", { kind: kind, rows: [row], decisions: decisions }); }
        }
        var r = p.results[0];
        if (r.status === "error" || r.status === "conflict" || r.status === "duplicate") throw new Error(r.messages.join(". ") + ".");
        if (r.status === "possible" && !box.checked) { said.textContent = r.messages[0] + ". Save it as a separate record."; twice.hidden = false; throw new Error("This may already be recorded. Tick the box if it is separate."); }
        await send("import", { kind: kind, rows: [row], decisions: decisions, keep: r.status === "possible" ? [0] : [], expected: 1, manual: true });
        ctx.toast("Saved"); ctx.router();
      });
    }

    /* ── Import ── */
    var STATUS = { new: ["New", "green"], duplicate: ["Already recorded", "gray"], possible: ["Possible duplicate", "amber"], conflict: ["Conflict", "red"], error: ["Cannot read", "red"], review: ["Confirm campaign", "amber"], excluded: ["Left out", "gray"] };
    async function pageImport(main) {
      var past = await get("imports"), box = h("div", { class: "bz" });
      append(main, [box, card("Past imports", tableOf(["When", "Contents", "File", "Added", "Skipped", ""], past.imports.map(function (x) {
        return [ctx.fmt.fmtDateTime(x.created_at), KIND_LABEL[x.kind], x.origin === "file" ? x.file_name : SOURCE[x.origin], x.added_count + " (" + peso(x.added_cents) + ")", x.skipped_count, x.undone_at ? pill("Undone", "gray") : btn("Undo", function () { undoModal(x); })];
      }), "Nothing has been imported yet."))]);
      draw(box);
    }
    function undoModal(x) {
      ctx.modals.form("Undo this import?", function () { return h("p", { class: "cs-small" }, "The " + many(x.added_count, "record") + " it added stop counting. Records from other imports, Coach Studio, Whop and the website are not touched. You can import the corrected file afterwards."); }, "Undo import", async function () {
        await send("undo_import", { import_id: x.id }); ctx.toast("Import undone"); ctx.router();
      });
    }
    function draw(box) {
      clear(box);
      if (!imp) imp = { kind: "payments", order: "", decisions: {} };
      var err = h("p", { class: "cs-error", role: "alert" });
      var kind = select(Object.keys(KIND_LABEL).map(function (k) { return { key: k, label: KIND_LABEL[k] }; }), imp.kind);
      kind.addEventListener("change", function () { imp.kind = kind.value; imp.check = null; imp.vat = undefined; imp.decisions = {}; if (imp.data) imp.map = sheet.guess(imp.kind, imp.data.headers); draw(box); });
      var file = h("input", { type: "file", accept: ".csv,.xlsx,text/csv" });
      file.addEventListener("change", async function () {
        if (!file.files[0]) return;
        try { imp.data = await sheet.readFile(file.files[0]); imp.name = file.files[0].name; imp.map = sheet.guess(imp.kind, imp.data.headers); imp.check = null; draw(box); } catch (e) { err.textContent = e.message; }
      });
      append(box, card("1. Choose a file", h("div", { class: "cs-form" }, field("What does the file contain?", kind), field(imp.name ? "File: " + imp.name + " (" + many(imp.data.rows.length, "row") + ")" : "CSV or Excel (.xlsx) file", file), err,
        h("div", { class: "cs-row" }, btn("Download a blank template", function () { template(imp.kind); })), h("p", { class: "cs-def" }, imp.kind === "ad_spend" ? "In Meta Ads Manager, export a report broken down by day with campaign name, campaign ID and amount spent." : "Nothing is recorded until you have checked every row."))));
      if (!imp.data) return;
      var cols = [{ key: "-1", label: "Not in this file" }].concat(imp.data.headers.map(function (n, i) { return { key: String(i), label: n }; }));
      var order = select([{ key: "", label: "Work it out from the file" }, { key: "mdy", label: "Month first (12/31/2026)" }, { key: "dmy", label: "Day first (31/12/2026)" }], imp.order);
      order.addEventListener("change", function () { imp.order = order.value; imp.check = null; draw(box); });
      if (imp.vat === undefined) imp.vat = imp.kind === "ad_spend";
      var vat = h("input", { type: "checkbox", checked: imp.vat ? true : null });
      vat.addEventListener("change", function () { imp.vat = vat.checked; imp.check = null; draw(box); });
      var err2 = h("p", { class: "cs-error", role: "alert" });
      var go = h("button", { type: "button", class: "cs-btn cs-btn-primary", onclick: async function () {
        var gap = sheet.FIELDS[imp.kind].filter(function (f) { return f.need && !(imp.map[f.key] >= 0); });
        if (gap.length) { err2.textContent = "Choose the column for: " + gap.map(function (f) { return f.label.toLowerCase(); }).join(", ") + "."; return; }
        go.disabled = true; err2.textContent = "";
        try { imp.rows = sheet.toRows(imp.kind, imp.data, imp.map); imp.check = await send("preview", { kind: imp.kind, rows: imp.rows, date_order: imp.order, vat: imp.vat, decisions: imp.decisions }); imp.keep = {}; draw(box); }
        catch (e) { err2.textContent = e.message; go.disabled = false; }
      } }, "Check the file");
      append(box, card("2. Match the columns", h("div", null, h("div", { class: "bz-map" }, sheet.FIELDS[imp.kind].map(function (f) {
        var s = select(cols, String(imp.map[f.key]));
        s.addEventListener("change", function () { imp.map[f.key] = Number(s.value); if (imp.check) { imp.check = null; draw(box); } });
        return field(f.label + (f.need ? " (needed)" : ""), s);
      }), field("Date format", order)), imp.kind === "ad_spend" ? h("label", { class: "cs-small" }, vat, " Add 12% VAT (Meta shows spend before VAT)") : null, err2, h("div", { class: "cs-row" }, go))));
      if (imp.check) append(box, preview(box));
    }
    function preview(box) {
      var c = imp.check, err = h("p", { class: "cs-error", role: "alert" }), save = h("button", { type: "button", class: "cs-btn cs-btn-primary" });
      function total() { return c.counts.new + Object.keys(imp.keep).filter(function (k) { return imp.keep[k]; }).length; }
      function label() { var only = !total() && Object.keys(imp.decisions).length; save.textContent = total() ? "Record " + many(total(), "row") : only ? "Save campaign choices" : "Nothing new to record"; save.disabled = !total() && !only; }
      save.addEventListener("click", async function () {
        save.disabled = true; err.textContent = "";
        try {
          var r = await send("import", { kind: imp.kind, rows: imp.rows, date_order: imp.order, file_name: imp.name, decisions: imp.decisions, expected: total(), vat: imp.vat, keep: Object.keys(imp.keep).filter(function (k) { return imp.keep[k]; }).map(Number) });
          ctx.toast(many(r.added, "record") + " added"); imp = null; ctx.router();
        } catch (e) { err.textContent = e.message; if (e.status === 409) { imp.check = null; } save.disabled = false; }
      });
      label();
      var rank = { conflict: 0, error: 1, possible: 2, review: 3, new: 4, duplicate: 5, excluded: 6 }, list = c.results.slice().sort(function (a, b) { return rank[a.status] - rank[b.status] || a.row - b.row; });
      var campaigns = c.campaigns && c.campaigns.length ? h("div", { class: "bz-campaigns" }, h("h3", { class: "cs-section-title" }, "Which campaigns are Athlevo's?"),
        h("p", { class: "cs-small" }, "An ad account can hold other businesses' campaigns. Only the ones you confirm are recorded, and your choices are remembered."),
        tableOf(["Campaign", "Spend in this file", "Include?"], c.campaigns.map(function (x) {
          var s = select([{ key: "", label: "Not reviewed: leave out" }].concat(Object.keys(PURPOSE).map(function (k) { return { key: k, label: PURPOSE[k] }; })), x.purpose || "", { class: "cs-input", "aria-label": "Include " + x.campaign });
          s.addEventListener("change", async function () {
            if (s.value) imp.decisions[x.campaign_key] = s.value; else delete imp.decisions[x.campaign_key];
            s.disabled = true;
            try { imp.check = await send("preview", { kind: imp.kind, rows: imp.rows, date_order: imp.order, vat: imp.vat, decisions: imp.decisions }); imp.keep = {}; draw(box); } catch (e) { err.textContent = e.message; s.disabled = false; }
          });
          return [x.campaign, peso(x.amount_cents, true), s];
        }), "")) : null;
      return card("3. Check and record", h("div", null, campaigns, h("p", { class: "bz-counts" }, Object.keys(STATUS).filter(function (k) { return c.counts[k] || !/review|excluded/.test(k); }).map(function (k) { return h("span", null, pill(STATUS[k][0], STATUS[k][1]), " " + c.counts[k] + (c.cents[k] ? " (" + peso(c.cents[k]) + ")" : "")); })),
        h("p", { class: "cs-small" }, "Only New rows are recorded. Tick a possible duplicate only if it is a separate record. Conflicts and unreadable rows are left out: correct the file and import it again, and rows already recorded are skipped."),
        tableOf(["Row", "Result", imp.kind === "ad_spend" ? "Campaign" : "Client", "Date", "Amount", "Details"], list.slice(0, 300).map(function (r) {
          var tick = null;
          if (r.status === "possible") { tick = h("input", { type: "checkbox", "aria-label": "Record row " + imp.data.rows[r.row].line, checked: imp.keep[r.row] ? true : null }); tick.addEventListener("change", function () { imp.keep[r.row] = tick.checked; label(); }); }
          return [imp.data.rows[r.row].line, h("span", null, tick, pill(STATUS[r.status][0], STATUS[r.status][1])), imp.kind === "ad_spend" ? imp.rows[r.row].campaign : r.client || imp.rows[r.row].client_name || imp.rows[r.row].client_email, r.date ? fmtDate(r.date, true) + (r.until && r.until !== r.date ? " to " + fmtDate(r.until, true) : "") : "—", r.amount_cents == null ? "—" : peso(r.amount_cents, true), r.messages.join(". ")];
        }), ""), list.length > 300 ? empty("Showing the 300 rows that need attention first. All " + list.length + " are checked.") : null, err, h("div", { class: "cs-row" }, save, btn("Start again", function () { imp = null; draw(box); }))));
    }
    function template(kind) {
      save("athlevo-" + kind.replace("_", "-") + "-template.csv", "\uFEFF" + sheet.FIELDS[kind].map(function (f) { return f.label; }).join(",") + "\r\n");
    }

    /* ── Review and Retention (js/coachStudioDesk.js) ── */
    function desk() {
      if (!global.AthlevoStudioDesk) throw new Error("This page did not load completely. Refresh to try again.");
      return global.AthlevoStudioDesk.create({ ctx: ctx, h: h, append: append, clear: clear, select: select, field: field, btn: btn, peso: peso, many: many, pill: pill, card: card, empty: empty, tableOf: tableOf, fmtDate: fmtDate, get: get, send: send });
    }
    function linkModal(u, athletes) {
      var who = select([{ key: "", label: "Choose an athlete" }].concat(athletes.map(function (a) { return { key: a.id, label: a.name }; })), "");
      ctx.modals.form("Link " + u.name, function () { return [h("p", { class: "cs-small" }, "All records for this client move to the athlete. This cannot be undone here."), field("Athlete", who)]; }, "Link", async function () {
        if (!who.value) throw new Error("Choose an athlete.");
        await send("link_client", { client_key: u.client_key, athlete_id: who.value }); ctx.toast("Linked"); ctx.router();
      });
    }

    /* ── Sales CRM (js/coachStudioLeads.js) ── */
    async function pageLeads(main) {
      if (!global.AthlevoStudioLeads) throw new Error("The Sales page did not load completely. Refresh to try again.");
      await global.AthlevoStudioLeads.create({ ctx: ctx, h: h, append: append, clear: clear, select: select, field: field, btn: btn, peso: peso, many: many, pill: pill, card: card, empty: empty, tableOf: tableOf, fmtDate: fmtDate, get: get, send: send }).page(main, rangeBar, current());
    }

    async function page(main, route) {
      if (route.id === "reconcile") route = Object.assign({}, route, { id: "review" });
      var tab = TABS.some(function (t) { return t[0] === (route.id || ""); }) ? route.id || "" : "";
      ctx.setTitle("Business"); ctx.banner(null);
      var bar = tabs(tab), on = bar.querySelector("[aria-current]");
      append(main, bar);
      // On a phone the row is wider than the screen: the open page is always in view.
      if (on && bar.scrollWidth > bar.clientWidth) bar.scrollLeft = on.offsetLeft - bar.offsetLeft - 40;
      var body = h("div", { class: "bz" });
      append(main, body);
      if (!sheet) throw new Error("The Business pages did not load completely. Refresh to try again.");
      if (tab === "leads") await pageLeads(body);
      else if (tab === "signups") await signups().page(body);
      else if (KIND[tab]) await pageRecords(body, tab);
      else await ({ "": pageDashboard, reports: pageReports, import: pageImport, review: function (b) { return desk().review(b, linkModal); }, renewals: function (b) { return desk().renewals(b); }, retention: function (b) { return desk().retention(b); }, coaches: function (b) { return desk().coaches(b, rangeBar, current); } }[tab])(body);
    }
    return { page: page, reset: function () { imp = null; range = null; if (global.AthlevoStudioLeads) global.AthlevoStudioLeads.reset(); if (global.AthlevoStudioSignups) global.AthlevoStudioSignups.reset(); } };
  }
  global.AthlevoStudioBusiness = { create: create };
})(typeof window !== "undefined" ? window : globalThis);
