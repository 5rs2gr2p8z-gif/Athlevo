/*
 * Athlevo Coach Studio — Review, Retention, targets and Meta spend in the Business workspace (founder only).
 * Drawn by js/coachStudioBusiness.js, which passes its helpers in. The server checks every request.
 */
(function (global) {
  "use strict";
  var asked = 0; // when Meta was last asked by itself; kept while the page is redrawn
  function create(t) {
    var h = t.h, append = t.append, select = t.select, field = t.field, btn = t.btn, peso = t.peso, fmtDate = t.fmtDate, many = t.many, form = t.ctx.modals.form;
    var refresh = function () { t.ctx.router(); };
    var input = function (type, value, extra) { return h("input", Object.assign({ type: type, value: value == null ? "" : String(value) }, extra || {})); };
    var pct = function (a, b) { return b ? Math.round(a / b * 100) + "%" : "\u2014"; };
    var month = function (m) { return new Date(m + "-15T00:00:00Z").toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" }); };
    var shift = function (day, n) { return new Date(Date.parse(day + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10); };
    var LENGTH = { weekly: "1 week", monthly: "1 month", quarterly: "3 months", other: "Other" };
    /** One request from a button: disabled while it runs, the reason shown if it fails. */
    async function act(b, fn, said) { b.disabled = true; try { await fn(); if (said) t.ctx.toast(said); refresh(); } catch (e) { t.ctx.toast(e.message); b.disabled = false; } }
    function doing(label, fn, said, cls) { var b = btn(label, function () { act(b, fn, said); }, cls); return b; }
    var answer = function (key, a) { return function () { return t.send("review_answer", { key: key, answer: a }); }; };
    function item(title, detail, actions) { return h("li", { class: "bz-wait" }, h("div", null, h("b", null, title), h("div", { class: "cs-small" }, detail)), h("div", { class: "cs-action-tools" }, actions)); }
    function section(title, why, items, limit) {
      if (!items.length) return null;
      var list = h("ul", { class: "cs-list" }), shown = 0, more = btn("Show more", add);
      function add() { append(list, items.slice(shown, shown + (limit || 10)).map(function (f) { return f(); })); shown += limit || 10; more.hidden = shown >= items.length; }
      add();
      return t.card(title + " (" + items.length + ")", [h("p", { class: "cs-small" }, why), list, more]);
    }

    /* ── Review ── */
    function datesModal(x, tiers) {
      var f = {};
      form("Coaching dates for " + x.name, function () {
        f.period = select([{ key: "", label: "Choose" }].concat(Object.keys(LENGTH).map(function (k) { return { key: k, label: LENGTH[k] }; })), "");
        f.price = input("text", x.amount_cents / 100, { inputmode: "decimal" }); f.start = input("date", ""); f.end = input("date", "");
        f.tier = select([{ key: "", label: "Not known" }].concat(tiers), ""); f.sep = input("checkbox", ""); f.twice = h("label", { class: "bz-check", hidden: true }, f.sep, h("span", null, "This is a separate plan"));
        var fill = function () { if (f.start.value && f.period.value && f.period.value !== "other" && !f.end.dataset.own) f.end.value = shift(f.start.value, { weekly: 6, monthly: 27, quarterly: 83 }[f.period.value]); };
        f.start.addEventListener("change", fill); f.period.addEventListener("change", fill); f.end.addEventListener("change", function () { f.end.dataset.own = "1"; });
        return [h("p", { class: "cs-small" }, "Paid " + peso(x.amount_cents) + " on " + fmtDate(x.paid_on, true) + ". Enter only what you know: these dates count as recorded, not estimated."),
          h("div", { class: "cs-row" }, field("Paid for", f.period), field("Agreed price", f.price)), field("Coaching started", f.start), btn("Same day as the payment", function () { f.start.value = x.paid_on; fill(); }),
          h("div", { class: "cs-row" }, field("Last paid day", f.end), field("Plan (optional)", f.tier)), h("p", { class: "cs-small" }, "The last day fills in as 4 weeks a month. Change it if theirs was different."), f.twice];
      }, "Save dates", async function () {
        if (!f.period.value) throw new Error("Choose how long they paid for.");
        try { await t.send("review_period", { payment_id: x.id, billing_period: f.period.value, price: f.price.value, start: f.start.value, end: f.end.value, tier: f.tier.value, separate: f.sep.checked }); }
        catch (e) { if (e.status === 409 && /same name/i.test(e.message)) { f.twice.hidden = false; throw new Error(e.message + " Tick the box if this one is separate."); } throw e; }
        t.ctx.toast("Saved"); refresh();
      });
    }
    function priceModal(x) {
      var price = input("text", "", { inputmode: "decimal" });
      form("Renewal price for " + x.name, function () { return [h("p", { class: "cs-small" }, "They paid " + (x.price_cents == null ? "an unrecorded price" : peso(x.price_cents)) + " this time. Enter what you agreed for the renewal. This is a note for you: nobody is charged and no subscription changes."), field("Agreed renewal price in pesos", price)]; }, "Save", async function () {
        await t.send("review_answer", { key: x.key, answer: "renewal_price", amount: price.value }); t.ctx.toast("Saved"); refresh();
      });
    }
    function joinModal(x) {
      form("Join " + x.name + " and " + x.other + "?", function () { return h("p", null, "All records of " + x.name + " move to " + x.other + ". Do this only if you are sure they are one person: it cannot be undone here."); }, "Join", async function () {
        if (x.athlete_id) await t.send("link_client", { client_key: x.from, athlete_id: x.athlete_id }); else await t.send("merge_clients", { from: x.from, to: x.to });
        t.ctx.toast("Joined"); refresh();
      });
    }
    var STATE = { short: "Received less than agreed", over: "Received more than agreed", no_payment: "No payment recorded", no_price: "No price recorded" };
    async function review(main, linkModal) {
      var got = await Promise.all([t.get("review"), t.get("reconcile"), t.get("meta")]), d = got[0], r = got[1], meta = got[2];
      append(main, h("p", { class: "cs-small" }, d.counts.total || meta.waiting.length ? many(d.counts.urgent + meta.waiting.length, "question affects", "questions affect") + " today\u2019s figures, " + (d.counts.total + meta.waiting.length) + " in all. Nothing here is filled in until you answer." : "Nothing needs your answer."));
      var profile = function (x) { return h("a", { class: "cs-btn cs-btn-sm", href: "#/athlete/" + x.athlete_id }, "Open profile"); };
      var askDates = function (x) { return function () { return item(x.name, peso(x.amount_cents) + " on " + fmtDate(x.paid_on, true) + (x.usually ? ". This amount usually bought " + many(x.usually, "month") : ". Plan length not clear from the amount"), [btn("Enter dates", function () { datesModal(x, d.tiers); }, "cs-btn-primary"), doing("I don\u2019t know", answer(x.key, "not_known"), "Left as an estimate")]); }; };
      var recent = d.dates.filter(function (x) { return x.recent; }), older = d.dates.filter(function (x) { return !x.recent; });
      append(main, [
        section("Is this the same payment?", "Whop reported these, and they look like payments you entered by hand. They count nowhere until you answer.", d.whop.map(function (x) { return function () { return item(x.name + ", " + peso(x.amount_cents, true) + " on " + fmtDate(x.paid_on, true), x.match ? "You entered " + x.match.name + ", " + peso(x.match.amount_cents, true) + " on " + fmtDate(x.match.paid_on, true) : "", [doing("Same payment", function () { return t.send("whop_held", { id: x.id, decision: "same" }); }, "Counted once"), doing("Separate payment", function () { return t.send("whop_held", { id: x.id, decision: "separate" }); }, "Added")]); }; })),
        section("Could be charged twice", "They prepaid you directly and also have a live Whop subscription. Check it in Trials & Billing: nothing is changed from here.", d.twice.map(function (x) { return function () { return item(x.name, "Paid until " + fmtDate(x.paid_until, true) + ", Whop is " + x.status.replace("_", " "), [profile(x), doing("That is correct", answer(x.key, "correct"), "Saved")]); }; })),
        section("Are these Athlevo\u2019s campaigns?", "New in your Meta account. No spend is recorded until you decide.", meta.waiting.map(function (x) { return function () { var go = function (p) { return function () { return t.send("meta_decide", { campaign_key: x.campaign_key, purpose: p }); }; }; return item(x.campaign, peso(x.amount_cents, true) + " with VAT", [doing("Coaching", go("coaching"), "Saved. Update from Meta to add its spend"), doing("App", go("app"), "Saved. Update from Meta to add its spend"), doing("Not Athlevo", go("not_athlevo"), "Left out")]); }; })),
        section("What is the renewal price?", "Their paid time ends within 45 days, and the first price is never assumed for the next one.", d.renewals.map(function (x) { return function () { return item(x.name, "Ends " + fmtDate(x.ends, true) + ". Paid " + (x.price_cents == null ? "an unrecorded price" : peso(x.price_cents)) + " this time", [btn("Enter price", function () { priceModal(x); }, "cs-btn-primary"), doing("Not agreed yet", answer(x.key, "not_known"), "Saved")]); }; })),
        section("When did coaching start and end?", "Paid in the last 100 days without coaching dates. Until you answer, they count only as estimates.", recent.map(askDates)),
        section("Do the amounts look right?", "The money received does not match the agreed price.", d.amounts.map(function (x) { return function () { return item(x.name + ", " + fmtDate(x.from, true) + " to " + fmtDate(x.to, true), STATE[x.state] + ": agreed " + (x.expected_cents == null ? "not recorded" : peso(x.expected_cents)) + ", received " + peso(x.received_cents), [x.athlete_id ? profile(x) : null, doing("Correct as it is", answer(x.key, "correct"), "Saved")]); }; })),
        section("Is this one person?", "The names look alike. They stay separate unless you join them.", d.same.map(function (x) { return function () { return item(x.name + " and " + x.other, many(x.records, "record") + " under " + x.name + (x.athlete_id ? ". " + x.other + " is an athlete account" : ""), [btn("Join", function () { joinModal(x); }), doing("Two people", answer(x.key, "different_people"), "Saved")]); }; })),
        section("Who paid this?", "Payments without a name. If you find out, remove the record in Payments and enter it again under the right client.", d.nameless.map(function (x) { return function () { return item(peso(x.amount_cents) + " on " + fmtDate(x.paid_on, true), x.source === "website" ? "Paid on the website" : x.name, doing("I don\u2019t know", answer(x.key, "not_known"), "Saved")); }; })),
        section("Older payments without coaching dates", "These change only past months. Answer them when you have time.", older.map(askDates))
      ]);
      var agreed = d.agreed.length ? t.tableOf(["Client", "Ends", "Paid this time", "Agreed renewal", ""], d.agreed.map(function (x) { return [x.name, fmtDate(x.ends, true), x.price_cents == null ? "No price" : peso(x.price_cents), peso(x.agreed_cents), btn("Change", function () { priceModal(x); })]; }), "") : null;
      if (agreed) append(main, t.card("Agreed renewal prices", agreed));
      append(main, h("details", { class: "cs-card cs-card-pad" }, h("summary", null, "Link past clients to accounts (" + r.unlinked.length + " without one)"), h("p", { class: "cs-small" }, "Most past clients never had an account, which is fine. Link one only if you are sure who they are."),
        t.tableOf(["Client", "Records", ""], r.unlinked.map(function (u) { return [u.name, u.records, u.linkable ? btn("Link to athlete", function () { linkModal(u, r.athletes); }) : ""]; }), "Every client is linked.")));
    }

    /* ── Retention ── */
    async function retention(main) {
      var d = await t.get("retention"), est = d.renewal.estimated, tag = function () { return est ? t.pill("Estimated", "amber") : t.pill("Actual", "green"); };
      if (!d.counted_from) return append(main, t.empty("Add payments first: retention is worked out from them."));
      append(main, t.card("Coming up for renewal", [h("p", { class: "cs-small" }, "Recorded plans that ended in the last three weeks or end within 60 days."), t.tableOf(["Client", "Paid until", "Paid this time", "Renewal price", "Status"], d.coming.map(function (x) {
        var over = x.ends < d.today;
        return [x.athlete_id ? h("a", { href: "#/athlete/" + x.athlete_id }, x.name) : x.name, fmtDate(x.ends, true), x.price_cents == null ? "No price" : peso(x.price_cents), x.not_renewing ? "\u2014" : x.agreed_cents ? peso(x.agreed_cents) : btn("Enter price", function () { priceModal(x); }), x.not_renewing ? t.pill("Not renewing", "gray") : over ? t.pill("Ended, no decision", "red") : x.ends <= shift(d.today, 14) ? t.pill("Ends in " + many(Math.round((Date.parse(x.ends) - Date.parse(d.today)) / 864e5), "day"), "amber") : t.pill("Upcoming", "info")]; }), "No recorded plan ends soon.")]));
      var row = function (x) { return [x.label || month(x.month), x.ended, x.renewed, pct(x.renewed, x.ended)]; }, heads = function (a) { return [a, "Plans that ended", "Renewed", "Rate"]; };
      append(main, t.card("Renewal rate", [h("p", { class: "bx-value" }, pct(d.renewal.renewed, d.renewal.ended)), h("p", { class: "cs-small" }, d.renewal.renewed + " of " + d.renewal.ended + " plans that ended in these six months were followed by another within three weeks. " + (est ? est + " of them have no recorded dates, so their length comes from the amount paid." : "")),
        t.tableOf(heads("Month"), d.months.slice().reverse().map(row), ""), h("div", { class: "cs-grid bz-half" }, h("div", null, h("h3", { class: "cs-section-title" }, "By plan length"), t.tableOf(heads("Length"), d.by_length.map(row), "Not enough plans yet.")), h("div", null, h("h3", { class: "cs-section-title" }, "By price"), t.tableOf(heads("Price"), d.by_price.map(row), "Not enough plans yet.")))], tag()));
      append(main, t.card("How long clients stay", [h("p", { class: "cs-small" }, "Clients by the month they first paid, and the share still in paid coaching so many four-week months later. A cell stays empty until everyone from that month has had the time. Clients from before " + fmtDate(d.counted_from, true) + " are left out: they may have started earlier."),
        t.tableOf(["First paid", "Clients", "1 month", "2 months", "3 months", "4 months", "5 months", "6 months"], d.cohorts.slice().reverse().map(function (c) { return [month(c.month), c.clients].concat(c.stayed.map(function (n) { return n == null ? "\u2014" : pct(n, c.clients) + " (" + n + ")"; })); }), "No client has been with you long enough.")], tag()));
      append(main, t.card("What a client is worth", [h("p", { class: "cs-small" }, "Average cash a new client paid in their first days with you, before costs. Later payments are not guessed, so the full value is higher."),
        t.tableOf(["Time since first payment", "Average paid", "Clients"], d.value.map(function (v) { return ["First " + v.days + " days", v.value == null ? "Needs " + v.needs + " clients" : peso(v.value), v.clients]; }), ""),
        h("h3", { class: "cs-section-title" }, "First 180 days, by the price they started on"), t.tableOf(["Starting price", "Average paid", "Clients"], d.value_by_price.map(function (v) { return [v.label, v.value == null ? "Needs " + v.needs + " clients" : peso(v.value), v.clients]; }), "Not enough clients yet.")], t.pill("Estimated", "amber")));
    }

    /* ── Targets ── */
    async function targetsModal(ym) {
      var now;
      try { now = (await t.get("targets", { month: ym })).targets; } catch (e) { return t.ctx.toast(e.message); }
      var f = {}, val = function (k) { return now[k] ? (k === "paying" ? now[k].value : now[k].value / 100) : ""; };
      form("Targets from " + month(ym), function () {
        f.mrr = input("text", val("mrr"), { inputmode: "decimal" }); f.cash = input("text", val("cash"), { inputmode: "decimal" }); f.paying = input("text", val("paying"), { inputmode: "numeric" });
        return [h("p", { class: "cs-small" }, "They hold for every month from this one until you change them. Leave one empty for no target."), field("MRR in pesos", f.mrr), field("Cash collected per month in pesos", f.cash), field("Paying athletes", f.paying)];
      }, "Save", async function () { await t.send("targets_set", { month: ym, values: { mrr: f.mrr.value, cash: f.cash.value, paying: f.paying.value } }); t.ctx.toast("Saved"); refresh(); });
    }
    function targets(g) {
      if (!g) return null;
      var set = btn(g.rows.length ? "Change" : "Set targets", function () { targetsModal(g.month); });
      if (!g.rows.length) return h("div", { class: "bx-card bz-targets is-empty" }, h("p", null, "No targets for " + month(g.month) + "."), set);
      return h("section", { class: "bx-card bz-targets" }, h("header", null, h("h2", null, "Targets for " + month(g.month)), set), g.rows.map(function (r) {
        var fmt = r.metric === "paying" ? String : function (v) { return peso(v); }, goal = r.target.value, share = function (v) { return Math.min(100, v / goal * 100).toFixed(1) + "%"; };
        // The solid bar is what is recorded. Estimates only ever show as the lighter part behind it.
        return h("div", { class: "bz-target" }, h("div", null, h("b", null, r.label), h("span", null, r.value == null ? "Choose this month to compare" : fmt(r.value) + " of " + fmt(goal) + " (" + Math.round(r.value / goal * 100) + "%)")),
          h("div", { class: "bz-goal", "aria-hidden": "true" }, r.estimate ? h("i", { class: "is-soft", style: "width:" + share(r.estimate) }) : null, h("i", { style: "width:" + share(r.value || 0) })),
          r.estimate ? h("small", null, "About " + fmt(r.estimate) + " with estimates (" + Math.round(r.estimate / goal * 100) + "%)") : r.metric === "cash" && g.whole ? h("small", null, "Day " + g.day + " of " + g.days) : null);
      }));
    }

    /* ── Meta ── */
    async function metaBar() {
      var m = await t.get("meta");
      if (!m.ready) return h("span", { class: "cs-muted cs-small" }, "Not connected to Meta: costs are added by hand");
      return [doing("Refresh from Meta", async function () { var r = await t.send("meta_sync"); t.ctx.toast(r.waiting ? many(r.waiting, "new campaign") + " to review" : "Advertising is up to date"); }),
        h("span", { class: m.error || m.stale ? "bz-bad cs-small" : "cs-muted cs-small" }, (m.last_ok_at ? "Last synced " + t.ctx.fmt.ago(m.last_ok_at) : "Not synced yet") + (m.error ? ". Last try failed: " + m.error : "")),
        m.waiting.length ? h("a", { href: "#/business/review" }, "Decide " + many(m.waiting.length, "new campaign")) : null];
    }
    /** What Meta reports for the chosen dates. It never stands for days that were not read. */
    function adResults(r, range, purposes) {
      if (!r) return null;
      var num = function (n) { return Number(n).toLocaleString("en-US"); }, some = function (n) { return n ? num(n) : "None"; }, each = function (c, n) { return n ? peso(Math.round(c / n)) : "\u2014"; };
      var cells = function (x) { return [peso(x.spend_cents), num(x.impressions), num(x.link_clicks), some(x.chats), each(x.spend_cents, x.chats), some(x.leads), some(x.purchases), each(x.spend_cents, x.purchases), !x.purchases ? "\u2014" : !x.purchase_value_cents ? "No value" : (x.unpriced ? "At least " : "") + (x.purchase_value_cents / x.net_cents).toFixed(2) + "\u00d7"]; };
      var heads = ["Spend", "Impressions", "Link clicks", "Chats", "Per chat", "Leads", "Purchases", "Per purchase", "Ad ROAS"];
      var part = r.from !== range.from || r.to !== range.to;
      return [t.card("Results from Meta", [h("p", { class: "cs-small" }, "Coaching campaigns, " + fmtDate(r.from, true) + " to " + fmtDate(r.to, true) + ". Spend includes 12% VAT. Today is still running." + (part ? " Meta was not read for the other days you chose." : "")),
        t.tableOf(["Campaign"].concat(heads), [["All coaching campaigns"].concat(cells(r.total))].concat(r.campaigns.map(function (c) { return [c.campaign + (c.purpose === "coaching" ? "" : " (" + purposes[c.purpose] + ")")].concat(cells(c)); })), ""),
        h("p", { class: "cs-def" }, "Leads and purchases are what Meta could trace to an ad, so they are fewer than your real clients. Ad ROAS is the purchase value Meta traced \u00f7 spend before VAT, as in Ads Manager. \u201cAt least\u201d means Meta has no value for some of the purchases. Revenue \u00f7 ad spend on the dashboard is a different figure: it uses all the coaching payments you recorded.")]),
        t.card("Day by day", h("details", { class: "bz-fold" }, h("summary", null, "Show " + many(r.days.length, "day") + " with activity"), t.tableOf(["Day"].concat(heads), r.days.map(function (d) { return [fmtDate(d.day, true)].concat(cells(d)); }), "No coaching spend on these days.")))];
    }
    /** Opening Business brings Meta up to date when the last reading is a few hours old. Tried once, also when it fails. */
    function freshen(ads) {
      if (!ads || !ads.ready || Date.now() - asked < 3 * 36e5 || (ads.last_ok_at && Date.now() - Date.parse(ads.last_ok_at) < 3 * 36e5)) return;
      asked = Date.now();
      var here = location.hash;
      t.send("meta_sync").then(function () { if (location.hash === here) refresh(); }, function () { if (location.hash === here) refresh(); });
    }
    function adAlert(ads, today) {
      if (!ads) return null;
      var late = !ads.recorded_to || ads.recorded_to < shift(today, -1), upto = ads.recorded_to ? "Ad spend is recorded up to " + fmtDate(ads.recorded_to, true) + ". " : "No ad spend is recorded. ";
      var say = ads.waiting ? ["Review a new campaign. ", many(ads.waiting, "campaign") + " in Meta may be Athlevo\u2019s and is not counted yet.", "#/business/review"]
        : ads.ready && (ads.error || ads.stale) ? ["Meta is not updating. ", upto + (ads.error || ""), "#/business/ads"] : !ads.ready && late ? ["Ad spend is behind. ", upto + "Automatic updates are not connected.", "#/business/ads"] : null;
      return say && h("a", { class: "bx-alert", href: say[2] }, h("span", { class: "bx-dot" }), h("span", null, h("b", null, say[0]), say[1]), h("span", { class: "bx-go" }, "Open"));
    }
    return { review: review, retention: retention, targets: targets, metaBar: metaBar, adResults: adResults, adAlert: adAlert, freshen: freshen };
  }
  global.AthlevoStudioDesk = { create: create };
})(typeof window !== "undefined" ? window : globalThis);
