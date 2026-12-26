/*
 * Athlevo Coach Studio — Sales CRM page of the Business workspace (founder only).
 * Drawn by js/coachStudioBusiness.js, which passes its helpers in. The server checks every request.
 */
(function (global) {
  "use strict";
  var LEVEL = { inquiry: "gray", contacted: "info", pending_onboarding: "amber", registered: "info", trial: "info", paid: "green", lost: "gray" };
  var PERIOD = [["", "Not known yet"], ["weekly", "1 week"], ["monthly", "1 month"], ["quarterly", "3 months"], ["other", "Other"]];
  var filter = { q: "", stage: "open" };

  function create(t) {
    var h = t.h, append = t.append, select = t.select, field = t.field, btn = t.btn, peso = t.peso, fmtDate = t.fmtDate, form = t.ctx.modals.form;
    var data = null;
    var opts = function (map) { return Object.keys(map).map(function (k) { return { key: k, label: map[k] }; }); };
    var input = function (type, value, extra) { return h("input", Object.assign({ type: type, value: value == null ? "" : String(value) }, extra || {})); };
    var refresh = function () { t.ctx.router(); };
    var stagePill = function (l) { return t.pill(data.stages[l.stage], LEVEL[l.stage]); };
    var DURATION = Object.fromEntries(PERIOD);

    function paidText(l) {
      if (l.paid_cents == null) return null;
      return peso(l.paid_cents) + (l.negotiated ? " (negotiated)" : "") + (l.billing_period ? " for " + DURATION[l.billing_period] : "") + (l.paid_on ? ", paid " + fmtDate(l.paid_on, true) : ", payment date not known") + (l.coaching_start ? ", starts " + fmtDate(l.coaching_start, true) : "");
    }
    function shown(l) {
      var s = filter.stage, q = filter.q.trim().toLowerCase();
      if (q && [l.name, l.email, l.phone, l.handle].join(" ").toLowerCase().indexOf(q) < 0) return false;
      return s === "all" || (s === "open" ? l.stage !== "paid" && l.stage !== "lost" : s === "due" ? l.follow_up_on && l.follow_up_on <= data.today : l.stage === s);
    }
    async function page(main, rangeBar, range) {
      data = await t.get("leads", { from: range.from, to: range.to });
      append(main, rangeBar([h("button", { type: "button", class: "cs-btn cs-btn-sm cs-btn-primary", onclick: function () { edit(null); } }, "Add lead")]));
      var waiting = data.leads.filter(function (l) { return l.stage === "pending_onboarding"; });
      if (waiting.length) append(main, h("div", { class: "cs-card cs-card-pad bz-alert" }, h("b", null, t.many(waiting.length, "paid client is", "paid clients are") + " waiting to be linked to an account."),
        h("p", { class: "cs-small" }, "Until you link them, the app cannot know they paid and may offer them the free trial."), waiting.map(function (l) {
          return h("div", { class: "bz-wait" }, h("div", null, h("b", null, l.name), h("div", { class: "cs-small" }, paidText(l)), l.match ? h("div", { class: "cs-small" }, "Registered with the same verified email: " + l.match.name) : null), btn(l.match ? "Check and link" : "Link account", function () { link(l); }, l.match ? "cs-btn-primary" : ""));
        })));
      var due = data.leads.filter(function (l) { return l.follow_up_on && l.follow_up_on <= data.today; }).sort(function (a, b) { return a.follow_up_on < b.follow_up_on ? -1 : 1; });
      if (due.length) append(main, t.card("Follow up now", h("ul", { class: "cs-list" }, due.map(function (l) { return h("li", { class: "bz-wait" }, h("div", null, h("b", null, l.name), h("div", { class: "cs-small" }, "Due " + fmtDate(l.follow_up_on, true) + (l.follow_up_note ? ": " + l.follow_up_note : ""))), btn("Tomorrow", function () { later(l, 1); }), btn("In a week", function () { later(l, 7); }), btn("Open", function () { open(l); })); }))));
      var soon = data.leads.filter(function (l) { return l.follow_up_on > data.today; }).length, idle = data.leads.filter(function (l) { return !l.follow_up_on && ["inquiry", "contacted", "registered", "trial"].indexOf(l.stage) >= 0; }).length;
      if (soon || idle) append(main, h("p", { class: "cs-small" }, [soon ? t.many(soon, "reminder") + " coming up" : null, idle ? t.many(idle, "open lead") + " without a next step" : null].filter(Boolean).join(". ") + "."));
      var f = data.funnel;
      append(main, t.card("From inquiry to paid", f.inquiries ? [h("p", { class: "cs-small" }, "People who first asked in this date range, and how far they have come so far. Only people added here are counted."),
        t.tableOf(["Source", "Inquiries", "Registered", "Free trial", "Paid", "Lost"], [["All", f]].concat(f.by_source.map(function (s) { return [s.label, s]; })).map(function (r) { var s = r[1], of = function (n) { return n + " (" + Math.round(n / s.inquiries * 100) + "%)"; }; return [r[0], s.inquiries, of(s.registered), of(s.trial), of(s.paid), of(s.lost)]; }), "")] : t.empty("No inquiry is recorded in this date range.")));
      var tr = data.trials, WORD = { paid: ["Paid", "green"], running: ["Running", "info"], not_paid: ["Did not pay", "gray"] };
      append(main, t.card("Free trial to paid", tr.started ? [h("p", { class: "bx-value" }, tr.rate == null ? "Too early" : Math.round(tr.rate * 100) + "%"), h("p", { class: "cs-small" }, t.many(tr.started, "trial") + " started in this date range: " + tr.paid + " paid, " + tr.not_paid + " did not, " + tr.running + " still running. Running trials are left out of the rate. Everyone with a trial counts, with or without a lead."),
        t.tableOf(["Athlete", "Trial", "Result", ""], tr.rows.slice(0, 100).map(function (r) { return [r.name, fmtDate(r.started, true) + " to " + fmtDate(r.ends, true), t.pill(WORD[r.state][0], WORD[r.state][1]), btn("Not a client", function () { notClient(r.client_key.slice(2), r.name); })]; }), "")] : t.empty("No free trial started in this date range.")));
      if (data.by_campaign.length) append(main, t.card("By campaign", [h("p", { class: "cs-small" }, "Only leads you marked with a campaign. Spend counts costs that fall entirely inside the date range, with VAT."), t.tableOf(["Campaign", "Inquiries", "Paid", "Spend", "Cost per inquiry", "Cost per client"], data.by_campaign.map(function (c) { var per = function (n) { return c.spend_cents == null || !n ? "\u2014" : peso(Math.round(c.spend_cents / n)); }; return [c.campaign, c.inquiries, c.paid, c.spend_cents == null ? "Not recorded" : peso(c.spend_cents), per(c.inquiries), per(c.paid)]; }), "")]));
      if (data.no_lead.length) append(main, h("details", { class: "cs-card cs-card-pad" }, h("summary", null, t.many(data.no_lead.length, "athlete account") + " not in Sales yet"), h("p", { class: "cs-small" }, "Add them to count them in the figures above. Their first contact is set to the day they registered."),
        t.tableOf(["Athlete", "Registered", ""], data.no_lead.map(function (a) { return [a.name, a.joined ? fmtDate(a.joined, true) : "Not known", h("div", { class: "cs-action-tools" }, btn("Add", function () { fromAccount(a); }), btn("Not a client", function () { notClient(a.id, a.name); }))]; }), "")));
      var list = h("div"), search = input("search", filter.q, { class: "cs-input", placeholder: "Search name or contact", "aria-label": "Search leads" });
      var pick = select([{ key: "open", label: "Open leads" }, { key: "due", label: "Follow-up due" }, { key: "all", label: "Everyone" }].concat(opts(data.stages)), filter.stage, { class: "cs-input", "aria-label": "Stage" });
      search.addEventListener("input", function () { filter.q = search.value; draw(); });
      pick.addEventListener("change", function () { filter.stage = pick.value; draw(); });
      append(main, t.card("Leads", [h("div", { class: "cs-toolbar" }, search, pick), list]));
      draw();
      function draw() {
        t.clear(list);
        append(list, t.tableOf(["Name", "Stage", "Source", "Asked", "Follow up", ""], data.leads.filter(shown).slice(0, 300).map(function (l) {
          return [h("div", null, h("b", null, l.name), l.email || l.phone || l.handle ? h("div", { class: "cs-small" }, l.email || l.phone || l.handle) : null), h("div", null, stagePill(l), l.starts_later ? h("div", { class: "cs-small" }, "Starts " + fmtDate(l.paid_from, true)) : null), data.sources[l.source] + (l.campaign ? ": " + l.campaign : ""), fmtDate(l.inquiry_on, true), l.follow_up_on ? fmtDate(l.follow_up_on, true) : "—", btn("Open", function () { open(l); })];
        }), data.leads.length ? "No lead matches." : "No lead yet. Add the first person who asked about coaching."));
      }
    }

    async function later(l, days) {
      try { await t.send("lead_follow", { id: l.id, on: new Date(Date.parse(data.today + "T00:00:00Z") + days * 864e5).toISOString().slice(0, 10) }); refresh(); } catch (e) { t.ctx.toast(e.message); }
    }
    function fromAccount(a) {
      var source = select(opts(data.sources), "unknown");
      form("Add " + a.name, function () { return field("Where they came from", source); }, "Add", async function () { await t.send("lead_from_account", { athlete_id: a.id, source: source.value }); t.ctx.toast("Added"); refresh(); });
    }
    function notClient(id, name) {
      form("Leave " + name + " out?", function () { return h("p", null, "For test and staff accounts. They are left out of trial results and of this list. Their account and records do not change."); }, "Leave out", async function () { await t.send("review_answer", { key: "account:" + id, answer: "not_a_client" }); refresh(); });
    }
    function edit(l) {
      var n = l || {}, f = {}, settled = l && l.paid_cents != null && l.stage !== "pending_onboarding";
      form(l ? "Edit " + l.name : "Add lead", function () {
        f.name = input("text", n.name, { maxlength: 160, required: true }); f.email = input("email", n.email); f.phone = input("tel", n.phone); f.handle = input("text", n.handle, { placeholder: "Facebook or Instagram name" });
        f.source = select(opts(data.sources), n.source || "unknown"); f.campaign = select([{ key: "", label: "Not known" }].concat(data.campaigns), n.campaign_key || "");
        f.inquiry = input("date", n.inquiry_on || data.today); f.follow = input("date", n.follow_up_on); f.followNote = input("text", n.follow_up_note, { maxlength: 300 });
        f.paid = input("number", n.paid_cents == null ? "" : n.paid_cents / 100, { min: 0, step: "0.01", disabled: n.payment_recorded ? true : null }); f.paidOn = input("date", n.paid_on, { disabled: n.payment_recorded ? true : null });
        f.negotiated = h("input", { type: "checkbox", checked: n.negotiated ? true : null }); f.period = select(PERIOD.map(function (p) { return { key: p[0], label: p[1] }; }), n.billing_period || "");
        f.tier = select([{ key: "", label: "Not chosen" }].concat(data.tiers), n.tier || ""); f.start = input("date", n.coaching_start);
        f.record = h("input", { type: "checkbox" });
        var camp = field("Campaign", f.campaign), show = function () { camp.hidden = f.source.value !== "meta_ad"; };
        f.source.addEventListener("change", show); show();
        return [h("div", { class: "cs-row" }, field("Name", f.name), field("Email", f.email)), h("div", { class: "cs-row" }, field("Phone", f.phone), field("Social account", f.handle)),
          h("div", { class: "cs-row" }, field("Came from", f.source), camp, field("First asked on", f.inquiry)), h("div", { class: "cs-row" }, field("Follow up on", f.follow), field("About", f.followNote)),
          settled ? null : h("details", { open: n.paid_cents != null ? true : null }, h("summary", null, "Already paid, but has no account yet"), h("p", { class: "cs-small" }, "Leave anything you don't know empty."),
            h("div", { class: "cs-row" }, field("Amount paid (₱)", f.paid), field("Paid on", f.paidOn)), h("div", { class: "cs-row" }, field("Paid for", f.period), field("Plan", f.tier), field("Coaching starts", f.start)),
            h("label", { class: "cs-check" }, f.negotiated, "Negotiated price, for this period only"), n.payment_recorded ? h("p", { class: "cs-small" }, "This payment is in Payments.") : h("label", { class: "cs-check" }, f.record, "Also add this payment to Payments (needs the date)"))];
      }, "Save", async function () {
        if (!settled && f.record.checked && !f.paidOn.value) throw new Error("Enter the payment date to add it to Payments.");
        var r = await t.send("lead_save", { id: l ? l.id : undefined, full_name: f.name.value, email: f.email.value, phone: f.phone.value, handle: f.handle.value, source: f.source.value, campaign_key: f.campaign.value, inquiry_on: f.inquiry.value, follow_up_on: f.follow.value, follow_up_note: f.followNote.value,
          paid: f.paid.value, paid_on: f.paid.value ? f.paidOn.value : "", negotiated: f.negotiated.checked, billing_period: f.period.value, tier: f.tier.value, coaching_start: f.start.value, record_payment: f.record.checked });
        t.ctx.toast(r.payment === "recorded" ? "Saved, and the payment is in Payments" : r.payment ? "Saved. The payment was not added to Payments: it looks like one already there." : "Saved"); refresh();
      });
    }

    function link(l) {
      var who, record, tier, period, start, end;
      form("Link " + l.name, function () {
        var due = l.stage === "pending_onboarding";
        who = select([{ key: "", label: "Choose the account" }].concat(data.athletes.map(function (a) { return { key: a.id, label: a.name + (a.email ? " (" + a.email + ")" : "") }; })), l.match ? l.match.athlete_id : "");
        record = h("input", { type: "checkbox", checked: due ? true : null });
        tier = select([{ key: "", label: "Choose a plan" }].concat(data.tiers), l.tier || ""); period = select(PERIOD.slice(1).map(function (p) { return { key: p[0], label: p[1] }; }), l.billing_period || "monthly");
        start = input("date", l.coaching_start); end = input("date", l.coaching_end);
        var terms = h("div", null, h("p", { class: "cs-small" }, paidText(l)), h("div", { class: "cs-row" }, field("Plan", tier), field("Paid for", period)), h("div", { class: "cs-row" }, field("Coaching starts", start), field("Last paid day", end)));
        record.addEventListener("change", function () { terms.hidden = !record.checked; });
        return [h("p", { class: "cs-small" }, l.match ? "This account signs in with the same email, and the email is verified." : "No account has verified this person's email. Ask them which account is theirs: a matching name is not proof."),
          field("Account", who), due ? h("label", { class: "cs-check" }, record, "Record what they paid in Coach Studio, so they are not offered the free trial") : null, due ? terms : null, h("p", { class: "cs-small" }, "A link cannot be moved to another account later. Nothing is charged.")];
      }, "Link account", async function () {
        if (!who.value) throw new Error("Choose the account.");
        var due = l.stage === "pending_onboarding" && record.checked;
        await t.send("lead_link", { id: l.id, athlete_id: who.value, record: due, tier: tier.value, billing_period: period.value, start: start.value, end: end.value });
        t.ctx.toast("Linked"); refresh();
      });
    }

    async function open(l) {
      var history;
      try { history = (await t.get("lead", { id: l.id })).events; } catch (e) { return t.ctx.toast(e.message); }
      var note, done, stage, reason, WORD = { created: "Added", note: "Note", stage: "Stage", follow_up: "Reminder", payment: "Payment", linked: "Account" };
      form(l.name, function (close) {
        note = h("textarea", { maxlength: 2000, placeholder: "What was said, what they need" });
        done = h("input", { type: "checkbox" });
        stage = select([{ key: "inquiry", label: "Inquiry" }, { key: "contacted", label: "Contacted" }, { key: "lost", label: "Lost" }], l.manual_stage);
        reason = input("text", l.lost_reason, { maxlength: 300 });
        var why = field("Why they were lost", reason), show = function () { why.hidden = stage.value !== "lost"; };
        stage.addEventListener("change", show); show();
        var go = function (fn) { return function () { if (typeof close === "function") close(); fn(); }; };
        return [h("p", null, stagePill(l), " ", h("span", { class: "cs-small" }, [l.email, l.phone, l.handle].filter(Boolean).join(" · ") || "No contact details")),
          l.paid_cents != null ? h("p", { class: "cs-small" }, paidText(l)) : null, l.athlete ? h("p", { class: "cs-small" }, "Account: ", h("a", { href: "#/athlete/" + l.athlete_id, onclick: go(function () {}) }, l.athlete), l.registered_on ? ", registered " + fmtDate(l.registered_on, true) : "") : null,
          h("div", { class: "cs-action-tools" }, btn("Edit details", go(function () { edit(l); })), l.athlete_id ? null : btn("Link account", go(function () { link(l); })), l.athlete_id || l.paid_cents != null ? null : btn("Delete", go(function () { remove(l); }))),
          l.stage === "paid" || l.stage === "pending_onboarding" ? null : field("Stage", stage), l.stage === "paid" || l.stage === "pending_onboarding" ? null : why, field("Add a note", note), l.follow_up_on ? h("label", { class: "cs-check" }, done, "The follow-up is done") : null,
          h("h3", { class: "cs-section-title" }, "History"), h("ul", { class: "cs-list" }, history.map(function (e) { return h("li", null, h("b", null, WORD[e.kind]), e.body ? ": " + e.body : "", h("div", { class: "cs-small" }, t.ctx.fmt.fmtDateTime ? t.ctx.fmt.fmtDateTime(e.created_at) : fmtDate(e.created_at, true))); }))];
      }, "Save", async function () {
        if (stage.value !== l.manual_stage || (stage.value === "lost" && reason.value !== (l.lost_reason || ""))) await t.send("lead_stage", { id: l.id, stage: stage.value, reason: reason.value });
        if (note.value.trim()) await t.send("lead_note", { id: l.id, body: note.value, done: done.checked });
        else if (done.checked) await t.send("lead_note", { id: l.id, body: "Followed up", done: true });
        refresh();
      });
    }
    function remove(l) {
      form("Delete " + l.name, function () { return [h("p", null, "Their contact details, notes and history are deleted for good.")]; }, "Delete", async function () { await t.send("lead_delete", { id: l.id }); t.ctx.toast("Deleted"); refresh(); });
    }
    return { page: page };
  }
  global.AthlevoStudioLeads = { create: create, reset: function () { filter = { q: "", stage: "open" }; } };
})(typeof window !== "undefined" ? window : globalThis);
