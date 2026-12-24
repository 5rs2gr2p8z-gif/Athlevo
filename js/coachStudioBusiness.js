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
    var TABS = [["", "Dashboard"], ["leads", "Sales"], ["payments", "Payments"], ["periods", "Subscriptions"], ["ads", "Advertising"], ["expenses", "Expenses"], ["import", "Import"], ["reconcile", "Reconcile"]];
    var KIND = { payments: "payments", periods: "periods", ads: "ad_spend", expenses: "expenses" };
    var KIND_LABEL = { payments: "Payments and refunds", periods: "Subscription periods and agreed prices", ad_spend: "Advertising spend" };
    var BASIS = { actual: ["Actual", "green"], historical: ["Historical", "info"], estimated: ["Estimated", "amber"], unavailable: ["Not available", "gray"] };
    var PURPOSE = { coaching: "Athlevo coaching", app: "Athlevo app", not_athlevo: "Not Athlevo: leave out" };
    var EXPENSE = { software: "Software and tools", people: "Coaches, staff and contractors", equipment: "Equipment", content: "Photo, video and design", events: "Events and travel", rent: "Rent and facilities", professional: "Accounting and legal", tax: "Taxes and permits", other: "Other" };
    var SOURCE = { import: "Import", manual: "Entered by hand", whop: "Whop", website: "Website", app: "App", enrollment: "Coach Studio" };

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
    function current() { if (!range) range = Object.assign({}, presets()[3]); return range; }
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
    function tile(label, m, fmt, sub) {
      var b = BASIS[m.basis];
      return h("div", { class: "cs-card cs-kpi bz-kpi" }, h("div", { class: "cs-kpi-label" }, h("span", null, label), pill(b[0], b[1])),
        m.value == null ? h("div", { class: "cs-unavailable" }, m.reason) : h("div", { class: "cs-kpi-value" }, fmt(m.value)),
        h("div", { class: "cs-kpi-sub" }, m.value == null ? "" : sub || ""),
        m.definition ? h("details", { class: "bz-how" }, h("summary", null, "How this is worked out"), h("p", null, m.definition)) : null);
    }
    function bars(title, rows, key, note, none) {
      if (none) return card(title, empty(none));
      var top = Math.max.apply(null, [1].concat(rows.map(function (r) { return r[key]; })));
      var tip = h("div", { class: "bz-tip", hidden: true }), readout = function (r) { return monthName(r.month) + ": " + peso(r[key]) + (r.complete ? "" : " so far") + (key === "mrr_cents" && r.basis === "historical" ? ", from records entered later" : ""); };
      var last = rows.length - 1;
      return card(title, [h("p", { class: "bz-note" }, note), h("div", { class: "bz-chart", role: "img", "aria-label": title + ". " + rows.map(readout).join("; ") },
        rows.map(function (r, i) {
          var pct = Math.max(0, r[key]) / top * 100;
          return h("div", { class: "bz-col", tabindex: "0", onmouseenter: function () { show(r); }, onfocus: function () { show(r); }, onmouseleave: hide, onblur: hide },
            h("div", { class: "bz-plot" }, i === last ? h("span", { class: "bz-val" }, peso(r[key])) : null, h("i", { class: r.complete ? "" : "is-open", style: "height:" + pct.toFixed(1) + "%" })),
            h("span", { class: "bz-x" }, rows.length <= 12 || i % Math.ceil(rows.length / 12) === 0 ? monthName(r.month) : ""));
        })), tip]);
      function show(r) { tip.textContent = readout(r); tip.hidden = false; }
      function hide() { tip.hidden = true; }
    }
    function tableOf(heads, rows, none) {
      if (!rows.length) return empty(none);
      return h("div", { class: "cs-table-wrap" }, h("table", { class: "cs-table cs-responsive" }, h("thead", null, h("tr", null, heads.map(function (t) { return h("th", null, t); }))),
        h("tbody", null, rows.map(function (r) { return h("tr", null, r.map(function (c, i) { return h("td", { "data-label": heads[i] }, typeof c === "object" && c !== null ? c : h("span", null, c == null || c === "" ? "—" : String(c))); })); }))));
    }
    function share(title, map, total) {
      var keys = Object.keys(map).sort(function (a, b) { return map[b] - map[a]; });
      if (!keys.length) return null;
      return h("div", null, h("h3", { class: "cs-section-title" }, title), h("div", { class: "cs-bars" }, keys.map(function (k) {
        return h("div", { class: "cs-bar-row bz-share" }, h("span", null, k.charAt(0).toUpperCase() + k.slice(1).replace(/_/g, " ")), h("div", { class: "cs-bar" }, h("i", { style: "width:" + Math.round(map[k] / (total || 1) * 100) + "%" })), h("span", { class: "cs-num" }, peso(map[k]))); })));
    }
    async function pageDashboard(main) {
      var r = current(), d = await get("dashboard", { from: r.from, to: r.to }), m = d.metrics, n = function (v) { return String(v); };
      var ad = m.ad_spend, cov = d.coverage;
      append(main, rangeBar([exportButton("summary"), whopButton(d.whop)]));
      if (cov.without_terms.length) append(main, h("div", { class: "cs-card cs-card-pad bz-alert" }, h("b", null, many(cov.without_terms.length, "coached athlete has", "coached athletes have") + " no current paid period or trial recorded."),
        h("p", { class: "cs-small" }, "If any of them pay you, MRR is lower than it really is until their price and dates are recorded."),
        h("details", null, h("summary", null, "Show names"), h("p", { class: "cs-small" }, cov.without_terms.map(function (a) { return a.name; }).join(", "))), h("a", { class: "cs-btn cs-btn-sm", href: "#/business/import" }, "Import their records")));
      append(main, [h("h2", { class: "cs-section-title" }, "Recurring revenue on " + fmtDate(d.range.to, true)), h("div", { class: "cs-grid cs-kpis" },
        tile("MRR", m.mrr, peso, m.mrr.unpriced ? many(m.mrr.unpriced, "client") + " without a price" : ""), tile("ARR", m.arr, peso, "MRR × 12"), tile("MRR growth", m.mrr_growth, percent, "since " + fmtDate(d.range.from, true)),
        tile("Paying clients", m.paying_users, n), tile("New subscriptions", m.new_subscriptions, n), tile("Active trials", m.active_trials, n, "today"),
        tile("Cancellations", m.cancellations, n, m.cancellations.leaving ? many(m.cancellations.leaving, "more client") + " leaving when paid time ends" : "")),
      h("h2", { class: "cs-section-title" }, "Cash in this date range"), h("div", { class: "cs-grid cs-kpis" },
        tile("Cash collected", m.cash_collected, peso, many(m.cash_collected.count || 0, "payment")), tile("Refunds", m.refunds, peso, many(m.refunds.count || 0, "refund")),
        tile("Processing fees", m.fees, function (v) { return peso(v, true); }, m.fees.unknown ? "Not recorded for " + many(m.fees.unknown, "payment") : ""), tile("Net cash", m.net_cash, peso),
        tile("Prepaid coaching", m.prepaid, peso, m.prepaid.unallocated ? many(m.prepaid.unallocated, "payment") + " not matched to a period" : "Paid for days still to come"),
        tile("Coaching ad spend", ad, peso, ad.app_cents ? "Plus " + peso(ad.app_cents) + " for the app" : ""), tile("Operating expenses", m.expenses, peso)),
      h("div", { class: "cs-grid bz-half" }, bars("MRR by month", d.trend, "mrr_cents", "On the last day of each month.", m.mrr.reason), bars("Cash collected by month", d.trend, "cash_cents", "On the day the money arrived, prepayments in full.", m.cash_collected.reason))]);
      var mv = d.movement;
      append(main, h("div", { class: "cs-grid bz-half" },
        card("Why MRR changed", mv ? tableOf(["Change", "Clients", "MRR"], [["Before this range", "", peso(mv.start)], ["New clients", mv.new_clients, peso(mv.new)], ["Returning clients", mv.returning_clients, peso(mv.returning)], ["Higher prices", "", peso(mv.expansion)], ["Lower prices", "", peso(mv.contraction)], ["Clients who left", mv.churned_clients, peso(mv.churned)], ["At the end", "", peso(mv.end)]], "") : empty("No paid subscription period is recorded yet.")),
        card("Upcoming renewals", [h("p", { class: "cs-small" }, d.renewals.map(function (x) { return x.days + " days: " + x.count + " (" + peso(x.value_cents) + ")"; }).join(" · ")),
          tableOf(["Client", "Paid until", "Price"], d.renewals[2].clients.slice(0, 20).map(function (c) { return [c.name, fmtDate(c.ends, true), c.price_cents == null ? "No price" : peso(c.price_cents) + " " + c.billing_period]; }), "Nobody's paid time ends in the next 30 days."),
          d.awaiting.length ? h("div", null, h("h3", { class: "cs-section-title" }, "Paid time ended, no decision recorded"), h("p", { class: "cs-small" }, d.awaiting.map(function (a) { return a.name + " (" + fmtDate(a.ended) + ")"; }).join(", ") + ". They are not counted in MRR.")) : null,
          d.at_risk.past_due ? h("p", { class: "cs-small" }, many(d.at_risk.past_due, "Whop payment") + " failed and being retried, worth " + peso(d.at_risk.monthly_cents) + " a month.") : null])));
      append(main, card("Month by month", [tableOf(["Month", "MRR", "Paying", "New", "Returning", "Left", "Churn", "Cash", "Refunds", "Coaching ads", "Expenses"], d.trend.slice().reverse().map(function (t) {
        return [monthName(t.month) + (t.complete ? "" : " (so far)"), peso(t.mrr_cents) + (t.basis === "historical" ? " *" : ""), t.paying, t.new_clients, t.returning_clients, t.churned_clients, t.churn_rate == null ? "—" : (t.churn_rate * 100).toFixed(1) + "% of " + t.churn_base, peso(t.cash_cents), peso(t.refunds_cents), peso(t.ad_spend_cents), peso(t.expenses_cents)];
      }), "No months in this range."), h("p", { class: "cs-def" }, "* Historical: rebuilt from records entered after that month. Churn is clients who left ÷ clients paying at the start of the month.")]));
      var how = [share("MRR by plan", d.split.by_tier, m.mrr.value), share("MRR by billing period", d.split.by_billing, m.mrr.value), share("Cash by payment method", d.cash.by_method, d.cash.gross)].filter(Boolean);
      if (how.length) append(main, card("Where it comes from", how));
      append(main, card("Not available yet", h("ul", { class: "cs-list" }, h("li", null, "Customer acquisition cost: " + m.cac.reason), h("li", null, "Lifetime value and LTV:CAC: " + m.ltv.reason))));
    }
    function whopButton(w) {
      if (!w.ready) return h("span", { class: "cs-muted cs-small" }, "Automatic Whop payments: not connected");
      var b = btn("Update from Whop", async function () {
        b.disabled = true;
        try { var r = await send("whop_sync"); ctx.toast(r.added ? many(r.added, "Whop record") + " added" : "Whop is up to date"); ctx.router(); } catch (e) { ctx.toast(e.message); b.disabled = false; }
      });
      return [b, w.last ? h("span", { class: "cs-muted cs-small" }, (w.last.status === "ok" ? "Updated " : "Failed ") + ctx.fmt.ago(w.last.finished_at) + (w.last.message ? ". " + w.last.message : "")) : null];
    }

    /* ── Records ── */
    async function pageRecords(main, tab) {
      var kind = KIND[tab], r = current(), d = await get("records", { kind: kind, from: r.from, to: r.to });
      append(main, rangeBar([exportButton(kind), btn(tab === "payments" ? "Add payment" : tab === "periods" ? "Add subscription" : tab === "expenses" ? "Add expense" : "Add ad spend", function () { if (kind === "expenses") expenseModal(); else addModal(kind); }, "cs-btn-primary")]));
      var del = function (x) { return x.can_void ? btn("Remove", function () { voidModal(kind, x); }) : ""; }, src = function (x) { return SOURCE[x.source] || x.source; };
      if (kind === "payments") append(main, card(many(d.total, "record"), tableOf(["Date", "Client", "Type", "Amount", "Fee", "Method", "Reference", "Source", ""], d.rows.map(function (x) {
        return [fmtDate(x.date, true), x.name, x.kind.charAt(0).toUpperCase() + x.kind.slice(1) + (x.category === "coaching" ? "" : x.category === "app_pro" ? " (app)" : " (other)"), peso(x.amount_cents, true), x.fee_cents == null ? "Not recorded" : peso(x.fee_cents, true), x.method, x.reference, src(x), del(x)]; }), "No payments in this range.")));
      else if (kind === "periods") append(main, [h("p", { class: "cs-small cs-muted" }, "Periods recorded in Coach Studio are edited on the athlete's profile and always win over an import."), card(many(d.total, "period"), tableOf(["Client", "From", "To", "Billing", "Agreed price", "Status", "Source", ""], d.rows.map(function (x) {
        return [x.name, fmtDate(x.from, true), fmtDate(x.to, true), x.billing_period, x.is_trial ? "Free trial" : x.price_cents == null ? "No price" : peso(x.price_cents, true), x.renewal_status === "not_renewing" ? "Not renewing" : x.status, src(x), del(x)]; }), "No subscription periods in this range."))]);
      else if (kind === "expenses") append(main, [h("p", { class: "cs-small cs-muted" }, "Advertising goes under Advertising and payment fees under Payments, so nothing is counted twice."), card(many(d.total, "expense"), tableOf(["Date", "Category", "For", "Paid to", "Amount", "Method", "Reference", ""], d.rows.map(function (x) {
        return [fmtDate(x.date, true), EXPENSE[x.category], x.description, x.paid_to, peso(x.amount_cents, true), x.method, x.reference, del(x)]; }), "No operating expenses in this range."))]);
      else append(main, [card("Campaigns", [h("p", { class: "cs-small" }, "Every campaign you have reviewed. Spend is recorded only for campaigns confirmed as Athlevo's, and a new campaign is left out until you confirm it on the Import page."), tableOf(["Campaign", "Total recorded", "Purpose"], d.campaigns.map(function (c) {
        var s = select(Object.keys(PURPOSE).map(function (k) { return { key: k, label: PURPOSE[k] }; }), c.purpose, { class: "cs-input", "aria-label": "Purpose of " + c.campaign });
        s.addEventListener("change", async function () { s.disabled = true; try { await send("ad_purpose", { campaign_key: c.campaign_key, purpose: s.value }); ctx.toast("Saved"); } catch (e) { ctx.toast(e.message); } ctx.router(); });
        return [c.campaign, peso(c.amount_cents, true), s]; }), "No campaign has been reviewed yet.")]),
        card(many(d.total, "cost"), tableOf(["From", "To", "Campaign", "Amount", "Purpose", "Source", ""], d.rows.map(function (x) { return [fmtDate(x.from, true), fmtDate(x.to, true), x.campaign, peso(x.amount_cents, true), PURPOSE[x.purpose], src(x), del(x)]; }), "No advertising spend in this range."))]);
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
      kind.addEventListener("change", function () { imp.kind = kind.value; imp.check = null; imp.decisions = {}; if (imp.data) imp.map = sheet.guess(imp.kind, imp.data.headers); draw(box); });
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
      var err2 = h("p", { class: "cs-error", role: "alert" });
      var go = h("button", { type: "button", class: "cs-btn cs-btn-primary", onclick: async function () {
        var gap = sheet.FIELDS[imp.kind].filter(function (f) { return f.need && !(imp.map[f.key] >= 0); });
        if (gap.length) { err2.textContent = "Choose the column for: " + gap.map(function (f) { return f.label.toLowerCase(); }).join(", ") + "."; return; }
        go.disabled = true; err2.textContent = "";
        try { imp.rows = sheet.toRows(imp.kind, imp.data, imp.map); imp.check = await send("preview", { kind: imp.kind, rows: imp.rows, date_order: imp.order, decisions: imp.decisions }); imp.keep = {}; draw(box); }
        catch (e) { err2.textContent = e.message; go.disabled = false; }
      } }, "Check the file");
      append(box, card("2. Match the columns", h("div", null, h("div", { class: "bz-map" }, sheet.FIELDS[imp.kind].map(function (f) {
        var s = select(cols, String(imp.map[f.key]));
        s.addEventListener("change", function () { imp.map[f.key] = Number(s.value); if (imp.check) { imp.check = null; draw(box); } });
        return field(f.label + (f.need ? " (needed)" : ""), s);
      }), field("Date format", order)), err2, h("div", { class: "cs-row" }, go))));
      if (imp.check) append(box, preview(box));
    }
    function preview(box) {
      var c = imp.check, err = h("p", { class: "cs-error", role: "alert" }), save = h("button", { type: "button", class: "cs-btn cs-btn-primary" });
      function total() { return c.counts.new + Object.keys(imp.keep).filter(function (k) { return imp.keep[k]; }).length; }
      function label() { var only = !total() && Object.keys(imp.decisions).length; save.textContent = total() ? "Record " + many(total(), "row") : only ? "Save campaign choices" : "Nothing new to record"; save.disabled = !total() && !only; }
      save.addEventListener("click", async function () {
        save.disabled = true; err.textContent = "";
        try {
          var r = await send("import", { kind: imp.kind, rows: imp.rows, date_order: imp.order, file_name: imp.name, decisions: imp.decisions, expected: total(), keep: Object.keys(imp.keep).filter(function (k) { return imp.keep[k]; }).map(Number) });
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
            try { imp.check = await send("preview", { kind: imp.kind, rows: imp.rows, date_order: imp.order, decisions: imp.decisions }); imp.keep = {}; draw(box); } catch (e) { err.textContent = e.message; s.disabled = false; }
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

    /* ── Reconcile ── */
    var STATE = { matched: ["Matches", "green"], matched_with_tax: ["Matches with 12% tax", "green"], short: ["Received less", "amber"], over: ["Received more", "amber"], no_payment: ["No payment found", "red"], no_price: ["No price recorded", "gray"] };
    async function pageReconcile(main) {
      var d = await get("reconcile"), ok = (d.summary.matched || 0) + (d.summary.matched_with_tax || 0), open = d.rows.filter(function (r) { return !/^matched/.test(r.state); });
      append(main, h("p", { class: "cs-small" }, "Every paid period is compared with the money received for it. " + ok + " of " + d.rows.length + " match."));
      append(main, card("Periods to look at", tableOf(["Client", "Period", "Agreed", "Received", "Difference", "Result"], open.slice(0, 300).map(function (r) {
        return [r.name, fmtDate(r.period_start, true) + " to " + fmtDate(r.period_end, true), r.expected_cents == null ? "—" : peso(r.expected_cents, true), peso(r.received_cents, true), r.difference_cents == null ? "—" : peso(r.difference_cents, true), pill(STATE[r.state][0], STATE[r.state][1])]; }), d.rows.length ? "Every recorded period matches its payments." : "No paid period is recorded yet.")));
      append(main, card("Payments that match no period", [h("p", { class: "cs-small" }, "Add the period they paid for, or correct the client. They count as cash but not as prepaid coaching."), tableOf(["Date", "Client", "Type", "Amount", "Source"], d.unmatched.slice(0, 300).map(function (e) { return [fmtDate(e.occurred_on, true), e.name, e.kind, peso(e.amount_cents, true), SOURCE[e.source] || e.source]; }), "Every payment belongs to a period.")]));
      append(main, card("Clients not linked to an athlete account", [h("p", { class: "cs-small" }, "A name alone never links records automatically. Link someone here if you are sure who they are."), tableOf(["Client", "Records", ""], d.unlinked.map(function (u) { return [u.name, u.records, u.linkable ? btn("Link to athlete", function () { linkModal(u, d.athletes); }) : ""]; }), "Every client is linked.")]));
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
      var tab = TABS.some(function (t) { return t[0] === (route.id || ""); }) ? route.id || "" : "";
      ctx.setTitle("Business"); ctx.banner(null);
      append(main, tabs(tab));
      var body = h("div", { class: "bz" });
      append(main, body);
      if (!sheet) throw new Error("The Business pages did not load completely. Refresh to try again.");
      if (tab === "leads") await pageLeads(body);
      else if (KIND[tab]) await pageRecords(body, tab);
      else await ({ "": pageDashboard, import: pageImport, reconcile: pageReconcile }[tab])(body);
    }
    return { page: page, reset: function () { imp = null; range = null; if (global.AthlevoStudioLeads) global.AthlevoStudioLeads.reset(); } };
  }
  global.AthlevoStudioBusiness = { create: create };
})(typeof window !== "undefined" ? window : globalThis);
