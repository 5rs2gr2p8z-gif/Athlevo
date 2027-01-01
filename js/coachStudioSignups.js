/*
 * Athlevo Coach Studio — Sign-ups page of the Business workspace (founder only): everyone who registered,
 * what they chose, what they paid and where they stand. Drawn by js/coachStudioBusiness.js, which passes
 * its helpers in. The server checks every request, and works out each row (lib/server/business/signups.js).
 */
(function (global) {
  "use strict";
  var doc = global.document;
  var STATUS = { active: ["Active", "green"], scheduled: ["Paid, not started", "info"], dates_only: ["Awaiting payment", "amber"], trial: ["Free trial", "info"], checkout: ["Awaiting payment", "amber"], between: ["Between plans", "amber"], ended: ["Ended", "gray"], paused: ["Paused", "gray"], no_dates: ["Paid, no dates yet", "amber"], registered: ["Registered", "gray"] };
  var BILLING = { weekly: "weekly", monthly: "monthly", quarterly: "3 months", other: "own dates" };
  var METHOD = { gcash: "GCash", card: "Card", whop: "Card (Whop)", bank: "Bank transfer", bank_transfer: "Bank transfer", paymaya: "Maya", maya: "Maya", qrph: "QR Ph", paymongo: "Website", cash: "Cash" };
  var method = function (m) { return m && m !== "not recorded" ? METHOD[String(m).toLowerCase()] || String(m).charAt(0).toUpperCase() + String(m).slice(1).replace(/_/g, " ") : "Method not recorded"; };
  var FILTERS = [["all", "All"], ["awaiting", "Awaiting payment"], ["starting", "Paid, not started"], ["active", "Active"], ["trial", "Free trial"]];
  var SINCE = [["1", "Today"], ["7", "7 days"], ["30", "30 days"], ["0", "All time"]];
  var view = { filter: "all", since: "30", q: "" };
  var fits = { all: function () { return true; }, awaiting: function (r) { return r.payment === "awaiting"; }, starting: function (r) { return r.status === "scheduled"; }, active: function (r) { return r.status === "active"; }, trial: function (r) { return r.status === "trial"; } };

  function create(t) {
    var h = t.h, append = t.append, clear = t.clear, peso = t.peso, fmtDate = t.fmtDate, many = t.many;
    var stamp = function (v) { return v ? new Date(v).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Manila" }) : "Date not known"; };
    var full = function (v) { return v ? new Date(v).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Manila" }) : "Not known"; };
    var pill = function (r) { var s = STATUS[r.status]; return t.pill(s[0], s[1]); };

    function program(r) {
      var p = r.program;
      if (!p) return "Nothing chosen yet";
      var what = [p.tier, BILLING[p.billing_period]].filter(Boolean).join(", ") || "Coaching";
      return p.from === "checkout" ? what + " (opened, not bought)" : what;
    }
    function paid(r) {
      if (r.payment === "paid" && r.paid_cents) return peso(r.paid_cents) + " on " + fmtDate(r.paid_on);
      if (r.payment === "noted") return "Noted in Sales, not recorded as cash";
      if (r.payment === "trial") return "Nothing, free trial";
      return "Not paid" + (r.paid_cents ? ", last paid " + peso(r.paid_cents) + " on " + fmtDate(r.paid_on, true) : "");
    }
    function dates(r) { return r.starts ? fmtDate(r.starts) + " to " + fmtDate(r.ends, true) : r.ends ? "To " + fmtDate(r.ends, true) : null; }
    function renews(r) {
      var s = r.subscription, on = s && s.on ? " " + fmtDate(s.on) : "";
      if (!s) return r.checkout ? "Card page opened " + fmtDate(r.checkout.on) + ", not paid" : null;
      return { automatic: "Card renews by itself" + (on ? " on" + on : ""), failed: "Card payment failed, Whop is retrying", stopping: "Cancelled, ends" + on, trial: "First charge" + on, trial_stopping: "Trial cancelled, ends" + on, manual: "Paid by hand" }[s.kind];
    }
    function mrr(r) { return r.mrr_cents ? peso(r.mrr_cents) + " a month" : r.later_mrr_cents ? "₱0 now, " + peso(r.later_mrr_cents) + " from " + fmtDate(r.starts) : "₱0"; }

    /** One person as a row that opens everything recorded. Used here and on the dashboard. */
    function row(r, brief) {
      var cell = function (label, text, sub) { return h("span", { class: "bs-cell" }, h("small", null, label), h("span", null, text || "—", sub ? h("em", null, sub) : null)); };
      return h("li", null, h("button", { type: "button", class: "bs-row" + (brief ? " is-brief" : r.status === "registered" ? " is-plain" : ""), "aria-label": r.name + ", " + STATUS[r.status][0] + ". Open full history", onclick: function () { open(r); } },
        h("span", { class: "bs-who" }, h("b", null, r.name), h("em", null, stamp(r.registered_at)), pill(r)),
        brief ? h("span", { class: "bs-line" }, program(r) + " · " + paid(r) + (r.payment === "paid" ? ", " + method(r.method) : "")) : [
          cell("Program", program(r), r.coach ? (/^coach\b/i.test(r.coach) ? r.coach : "Coach " + r.coach) : "No coach yet"), cell("Payment", paid(r), r.payment === "paid" ? method(r.method) : r.payment === "awaiting" && r.status === "active" ? "Awaiting payment" : null),
          cell("Coaching", dates(r) || "No dates", renews(r)), cell("MRR", mrr(r))]));
    }

    function open(r) {
      var box = h("div", { class: "bs-person" }, t.empty("Loading…"));
      t.ctx.modals.show(r.name, box);
      t.get("person", { id: r.id }).then(function (d) {
        var p = d.person, line = function (a, b) { return b == null || b === "" ? null : h("div", null, h("dt", null, a), h("dd", null, b)); };
        var bar = [p.profile ? h("a", { class: "cs-btn cs-btn-sm", href: "#/athlete/" + p.id }, "Open athlete page") : null];
        var list = function (rows, none) { return rows.length ? h("ul", null, rows) : t.empty(none); };
        append(clear(box), [
          h("p", { class: "bs-top" }, pill(p), h("span", null, p.email || "No email")),
          p.same_name ? h("p", { class: "bs-warn" }, "A paying client with this name has no account linked. If it is the same person, link them on the Review page.") : null,
          h("dl", null, line("Registered", full(p.registered_at) + (p.profile ? "" : ", has not opened the app yet")), line("Email confirmed", p.confirmed === false ? "Not yet" : null), line("Program", program(p) + (p.program && p.program.price_cents && p.program.from === "plan" ? ", " + peso(p.program.price_cents) : "")),
            line("Payment", { paid: "Paid", awaiting: "Awaiting payment", trial: "Free trial", none: "Not paid", noted: "Noted in Sales, not recorded as cash" }[p.payment]), line("Amount paid", p.paid_cents ? peso(p.paid_cents, true) + " on " + fmtDate(p.paid_on, true) : "₱0"), line("Method", p.paid_cents ? method(p.method) : null),
            line("Coaching", dates(p) || "No dates recorded"), line("Coach", p.coach || "None yet"), line("Renewal", p.subscription ? renews(p) + (p.subscription.kind === "manual" ? ", renews only when they pay again" : "") : null), line("Card checkout", p.checkout ? "Opened " + fmtDate(p.checkout.on, true) + ", not completed. It is not a payment." : null), line("MRR", mrr(p))),
          h("section", null, h("h3", null, "Payments", h("span", null, String(d.payments.length))), list(d.payments.map(function (e) { return h("li", null, h("span", null, fmtDate(e.date, true), h("small", null, [e.kind === "payment" ? null : e.kind, method(e.method), e.reference].filter(Boolean).join(" · "))), h("b", null, peso(e.amount_cents, true))); }), "No payment is recorded.")),
          h("section", null, h("h3", null, "Coaching periods", h("span", null, String(d.periods.length))), list(d.periods.map(function (e) {
            return h("li", null, h("span", null, fmtDate(e.from) + " to " + fmtDate(e.to, true), h("small", null, [e.is_trial ? "free trial" : BILLING[e.billing_period], e.state, e.is_trial ? null : e.received_cents > 0 ? peso(e.received_cents) + " received" : "no payment recorded"].filter(Boolean).join(" · "))), e.is_trial ? null : h("b", null, e.price_cents == null ? "No price" : peso(e.price_cents))); }), "No coaching dates are recorded.")),
          h("section", null, h("h3", null, "History"), h("ol", { class: "bs-time" }, d.timeline.map(function (e) { return h("li", { class: e.later ? "is-later" : null }, h("small", null, /T/.test(e.at) ? full(e.at) : fmtDate(e.at, true)), h("span", null, e.text, e.amount_cents != null ? " " + peso(e.amount_cents, true) + (e.method ? ", " + method(e.method) : "") : "")); }))),
          h("div", { class: "cs-row" }, bar)
        ]);
      }).catch(function (e) { append(clear(box), h("p", { class: "cs-error" }, e.message)); });
    }

    function said(d) {
      return [d.complete ? null : h("p", { class: "cs-small cs-muted" }, "The list of accounts could not be read just now, so someone who registered and has not opened the app may be missing."),
        d.no_account && d.no_account.length ? h("details", { class: "bx-quiet" }, h("summary", null, many(d.no_account.length, "client is", "clients are") + " on a plan without an account"), h("p", null, "They count in cash and MRR, but nobody registered under their name: " + d.no_account.map(function (x) { return x.name; }).join(", ") + ".")) : null];
    }

    async function page(main) {
      var d = await t.get("signups"), list = h("ul", { class: "bs-list" }), foot = h("p", { class: "bx-foot" }), top = h("div", { class: "bs-bars" }), at = Date.now();
      var from = function () { var n = Number(view.since); return n ? new Date(Date.parse(d.today + "T00:00:00Z") - (n - 1) * 864e5).toISOString().slice(0, 10) : ""; };
      var inTime = function (r) { return !from() || (r.registered_on || "") >= from(); }, found = function (r) { var q = view.q.trim().toLowerCase(); return !q || ((r.name || "") + " " + (r.email || "")).toLowerCase().indexOf(q) >= 0; };
      var search = h("input", { type: "search", class: "cs-input", placeholder: "Name or email", "aria-label": "Search sign-ups", value: view.q });
      search.addEventListener("input", function () { view.q = search.value; draw(); });
      function chips(items, key, label) {
        return h("div", { class: "bx-chips", role: "group", "aria-label": label }, items.map(function (x) {
          var n = key === "filter" ? d.rows.filter(function (r) { return inTime(r) && found(r) && fits[x[0]](r); }).length : null;
          return h("button", { type: "button", class: "bx-chip", "aria-pressed": String(view[key] === x[0]), onclick: function () { view[key] = x[0]; draw(); } }, x[1] + (n == null ? "" : " " + n));
        }));
      }
      function draw() {
        var rows = d.rows.filter(function (r) { return inTime(r) && found(r) && fits[view.filter](r); }), shown = rows.slice(0, 200), was = top.querySelectorAll(".bx-chips"), left = [].map.call(was, function (x) { return x.scrollLeft; });
        append(clear(top), [chips(SINCE, "since", "Registered in"), chips(FILTERS, "filter", "Status")]);
        [].forEach.call(top.querySelectorAll(".bx-chips"), function (x, i) { x.scrollLeft = left[i] || 0; });
        append(clear(list), shown.length ? shown.map(function (r) { return row(r); }) : h("li", { class: "bs-none" }, view.q ? "Nobody matches this search." : view.filter === "all" ? "Nobody registered in these days." : "Nobody in this group registered in these days."));
        foot.textContent = many(rows.length, "person", "people") + (rows.length > shown.length ? ", showing the newest " + shown.length : "") + ". Together they are in MRR for " + peso(rows.reduce(function (n, r) { return n + r.mrr_cents; }, 0)) + ".";
      }
      append(main, [h("p", { class: "cs-small cs-muted" }, "Everyone who made an account, newest first, whether or not they paid. Tap a person for every record."), h("div", { class: "bs-tools" }, search, top), h("div", { class: "bs-table" }, h("div", { class: "bs-head", "aria-hidden": "true" }, ["Athlete and registration", "Program and coach", "Payment", "Coaching and renewal", "MRR"].map(function (x) { return h("span", null, x); })), list), foot].concat(said(d)));
      draw();
      // New sign-ups appear by themselves while the page is open.
      var timer = setInterval(async function () {
        if (!list.isConnected) return clearInterval(timer);
        if (doc.hidden || Date.now() - at < 115000) return;
        at = Date.now();
        try { var next = await t.get("signups"); if (list.isConnected && JSON.stringify(next) !== JSON.stringify(d)) { d = next; draw(); } } catch (e) { /* the next check tries again */ }
      }, 15000);
    }
    return { page: page, row: row };
  }
  // show: the dashboard opens the page on one group.
  global.AthlevoStudioSignups = { create: create, method: method, show: function (filter, since) { view = { filter: filter, since: String(since), q: "" }; global.location.hash = "#/business/signups"; }, reset: function () { view = { filter: "all", since: "30", q: "" }; } };
})(typeof window !== "undefined" ? window : globalThis);
