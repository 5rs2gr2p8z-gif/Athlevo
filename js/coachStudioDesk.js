/*
 * Athlevo Coach Studio — Review, Retention, targets and Meta spend in the Business workspace (founder only).
 * Drawn by js/coachStudioBusiness.js, which passes its helpers in. The server checks every request.
 */
(function (global) {
  "use strict";
  var picked = { group: "expired", coach: "" }; // the chosen renewals; kept while the page is redrawn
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
    var few = function (s) { return !s.ended ? "None ended yet" : s.on_time + " of " + s.ended + (s.enough ? " (" + pct(s.on_time, s.ended) + ")" : ", too few for a rate"); };
    function plansCard(j) {
      var line = function (x) { return [x.label == null ? "Not known" : /^\d{4}-\d\d$/.test(x.label) ? month(x.label) : x.label, few(x.second), x.second.open || "\u2014", few(x.third), x.third.open || "\u2014"]; };
      var heads = function (a) { return [a, "Bought a second plan", "Too early to judge", "Bought a third plan", "Too early to judge"]; };
      return t.card("First plan to second, second to third", [
        h("p", { class: "cs-small" }, "Of clients whose plan has ended, how many started another within three weeks. A plan that is still running, or ended less than three weeks ago, is not counted as lost: it waits under Too early to judge. One payment that covered several months counts as one plan."),
        t.tableOf(heads("Plans"), [["Ended " + fmtDate(j.recent.from) + " to " + fmtDate(j.recent.to), few(j.recent.second), "\u2014", few(j.recent.third), "\u2014"], line(Object.assign({}, j, { label: "All since the records began" }))], ""),
        h("p", { class: "cs-small cs-muted" }, "Counting clients who came back later than three weeks: " + j.second.ever + " of " + j.second.ended + " for the second plan and " + j.third.ever + " of " + j.third.ended + " for the third. " + (j.second.estimated + j.third.estimated) + " of these " + (j.second.ended + j.third.ended) + " plans have an assumed length, so the rates are estimates. A rate needs " + j.least + " ended plans."),
        h("h3", { class: "cs-section-title" }, "By month they started"), t.tableOf(heads("Started"), j.cohorts.slice().reverse().map(line), "No plan yet."),
        h("h3", { class: "cs-section-title" }, "By first price"), t.tableOf(heads("Price"), j.by_price.map(line), "No plan yet."),
        h("h3", { class: "cs-section-title" }, "By coach"), t.tableOf(heads("Coach"), j.by_coach.map(line), "No plan yet."),
        h("p", { class: "cs-small cs-muted" }, "Coach is known only for clients with an Athlevo account, and it is their coach today. Differences between groups show what happened, not why.")], t.pill("Estimated", "amber"));
    }
    /** December beside the current month, each as it stood on its last day. */
    async function baseline() {
      var d = await t.get("baseline", { month: "2026-12" }), all = [d.baseline, d.current].filter(Boolean);
      var v = function (m, f) { return m.value == null ? "Not available" : (f || String)(m.value); }, p1 = function (n) { return Math.round(n * 100) + "%"; };
      var hours = function (n) { return n == null ? "\u2014" : n < 48 ? many(Math.round(n), "hour") : many(Math.round(n / 24), "day"); }, dayN = function (n) { return n == null ? "\u2014" : many(Math.round(n), "day"); };
      var of = function (a, b) { return b ? a + " of " + b : "None yet"; };
      var row = function (label, f) { return [label].concat(all.map(f)); }, s = function (f) { return function (x) { return f(x.service); }; };
      var why = []; all.forEach(function (x) { [["Ad spend", x.ad_spend], ["Cost per new client", x.cac], ["Contribution margin", x.contribution], ["Churn", x.churn]].forEach(function (y) { if (y[1].value == null && y[1].reason) why.push(month(x.month) + ", " + y[0].toLowerCase() + ": " + y[1].reason); }); });
      var S = d.baseline.service;
      return t.card(month(d.baseline.month) + " baseline", [
        h("p", { class: "cs-small" }, d.baseline.final ? "How " + month(d.baseline.month) + " ended, to compare later months with." : "As of " + fmtDate(d.baseline.as_of, true) + ". It becomes final after the month ends."),
        t.tableOf(["Figure"].concat(all.map(function (x) { return month(x.month) + (x.final ? "" : " (so far)"); })), [
          row("Active coaching per month (MRR)", function (x) { return v(x.mrr, peso); }), row("Of which renews automatically", function (x) { return peso(x.recurring.value); }), row("Paying athletes", function (x) { return v(x.paying); }), row("Cash collected", function (x) { return v(x.cash, peso); }), row("Paid ahead, still to deliver", function (x) { return v(x.prepaid, peso); }),
          row("Bought a second plan", function (x) { return few(x.second); }), row("Bought a third plan", function (x) { return few(x.third); }), row("Left in the last full month, est.", function (x) { return v(x.churn, p1); }),
          row("New clients, est.", function (x) { return v(x.new_clients); }), row("Coaching ad spend", function (x) { return v(x.ad_spend, peso) + (x.ad_spend.value != null && x.ad_spend.days < x.ad_spend.of ? " (" + x.ad_spend.days + " of " + x.ad_spend.of + " days)" : ""); }), row("Cost per new client, est.", function (x) { return v(x.cac, peso); }), row("Paid in the first 180 days, est.", function (x) { return v(x.ltv, peso); }), row("LTV:CAC, est.", function (x) { return v(x.ltv_cac, function (n) { return n.toFixed(1) + "\u00d7"; }); }), row("Contribution margin, est.", function (x) { return v(x.contribution, peso); }),
          row("New payers with an account", s(function (z) { return of(z.start.with_account, z.start.clients); })), row("Payment to account, middle value", s(function (z) { return dayN(z.start.account_days); })), row("Reported a first workout", s(function (z) { return of(z.start.first_workout, z.start.with_account); })), row("Payment to first workout, middle value", s(function (z) { return dayN(z.start.first_workout_days); })),
          row("Planned workouts reported done", s(function (z) { return of(z.workouts.reported, z.workouts.planned); })), row("Not reported, activity recorded that day", s(function (z) { return of(z.workouts.watch_only, z.workouts.planned); })), row("Reported skipped", s(function (z) { return of(z.workouts.skipped, z.workouts.planned); })),
          row("Opened the app in the last 7 days", s(function (z) { return !z.app.whole_week ? "Not a full week recorded" : of(z.app.opened, z.app.athletes); })), row("Coach reply time, middle value", s(function (z) { return hours(z.messages.median_hours); })), row("Replied within 24 hours", s(function (z) { return of(z.messages.within_day, z.messages.answered); })), row("Athlete messages without a reply", s(function (z) { return z.messages.unanswered; }))], ""),
        S.messages.by_coach.length > 1 ? [h("h3", { class: "cs-section-title" }, "Replies by coach, " + month(d.baseline.month)), t.tableOf(["Coach", "Answered", "Middle reply time", "Without a reply"], S.messages.by_coach.map(function (c) { return [c.label, c.answered, hours(c.median_hours), c.unanswered]; }), "")] : null,
        h("p", { class: "cs-small cs-muted" }, "Second and third plans count those that ended " + fmtDate(d.baseline.ended.from) + " to " + fmtDate(d.baseline.ended.to) + " in the first column, so everyone had three weeks to renew. Workouts, visits and messages cover only the " + S.linked + " of " + S.clients + " paying clients in " + month(d.baseline.month) + " who have an Athlevo account. " + (S.app.tracked_from ? "App visits are recorded from " + fmtDate(S.app.tracked_from, true) + ". " : "App visits are not recorded yet. ") + "A last message that needed no answer still counts as without a reply."),
        why.length ? h("details", { class: "bx-quiet" }, h("summary", null, "Why some figures are missing"), h("ul", { class: "cs-small" }, why.map(function (y) { return h("li", null, y); }))) : null]);
    }
    /* ── Renewals ── */
    var GROUP = { expired: ["Expired", "Ended, no renewal recorded"], expiring: ["Expiring", "Ending within 14 days"], renewed: ["Renewed", "Renewed in the last 30 days"], automatic: ["Automatic", "Renews automatically"], later: ["Later", "Ends later"], decided: ["Not renewing", "Not renewing or paused"] };
    var NOTE = {
      expired: "The paid time is over and no new payment or decision is recorded. They may have paid without it being recorded, or still be deciding, so this does not mean they left.",
      expiring: "Paid by hand, so they renew only when they pay again.", renewed: "Paid for a next plan, and it does not end within 14 days.",
      automatic: "Their card on Whop is charged by itself. Nothing to ask for unless a payment fails.", later: "Paid by hand, with more than 14 days left.", decided: "A decision is recorded." };
    function messageModal(x) {
      var area = h("textarea", { rows: "9", "aria-label": "Message" }); area.value = x.draft;
      form("Message for " + x.name, function () { return [h("p", { class: "cs-small" }, "A draft to change as you like. Nothing is sent from here: copy it into your chat with them."), area]; }, "Copy message", async function () {
        try { await navigator.clipboard.writeText(area.value); } catch (e) { area.select(); throw new Error("Your browser did not allow copying. Select the text and copy it yourself."); }
        t.ctx.toast("Copied. Mark them as contacted once you have sent it.");
      });
    }
    async function renewals(main) {
      var d = await t.get("renewals"), all = function (x) { return picked.coach === "" || (x.coach_id || "none") === picked.coach; };
      if (!d.groups[picked.group]) picked.group = "expired";
      var body = h("div"), filter = select([{ key: "", label: "All coaches" }].concat(d.by_coach.map(function (c) { return { key: c.coach_id || "none", label: c.name || "No coach recorded" }; })), picked.coach, { "aria-label": "Coach", onchange: function (e) { picked.coach = e.target.value; draw(); } });
      function when(x) {
        return picked.group === "expired" ? "Ended " + fmtDate(x.ends, true) + ", " + many(-x.days, "day") + " ago" : picked.group === "automatic" ? (x.days < 0 ? "Charge was due " : "Next charge about ") + fmtDate(x.ends, true)
          : picked.group === "renewed" ? "Renewed " + fmtDate(x.renewed_on, true) + ", paid until " + fmtDate(x.ends, true) : (x.days < 0 ? "Ended " : "Ends ") + fmtDate(x.ends, true) + (x.days >= 0 && picked.group !== "decided" ? ", " + (x.days ? "in " + many(x.days, "day") : "today") : "");
      }
      function line(x) {
        var tools = [x.draft ? btn("Message draft", function () { messageModal(x); }) : null,
          (picked.group === "expired" || picked.group === "expiring") ? (x.contacted_on ? doing("Undo contacted", answer("contact:" + x.key.slice(8), "not_known"), "Updated") : doing("Mark as contacted", answer("contact:" + x.key.slice(8), "correct"), "Marked as contacted")) : null,
          (picked.group === "expired" || picked.group === "expiring") ? btn(x.agreed_cents ? "Change price" : "Enter price", function () { priceModal(x); }) : null,
          // With an account the decision belongs on their Subscription tab, where the coach sees it too.
          (picked.group === "expired" || picked.group === "expiring") && !x.athlete_id ? doing("Not renewing", answer("leaving:" + x.key.slice(8), "correct"), "Saved") : null,
          x.decision_here ? doing("Undo", answer("leaving:" + x.key.slice(8), "not_known"), "Updated") : null].filter(Boolean);
        return h("li", { class: "bz-wait", style: "flex-wrap:wrap" }, h("div", { style: "flex:1 1 240px" }, h("b", null, x.athlete_id ? h("a", { href: "#/athlete/" + x.athlete_id + "/subscription" }, x.name) : x.name), " ", x.payment_failed ? t.pill("Card payment failed", "red") : null, x.pain ? t.pill("Reported pain: ask about that first", "red") : null, x.contacted_on ? t.pill("Contacted " + fmtDate(x.contacted_on), "green") : null, x.decision ? t.pill(x.decision === "paused" ? "Paused" : "Not renewing", "gray") : null,
          h("div", { class: "cs-small" }, [when(x), (x.price_cents == null ? "No price" : peso(x.price_cents)) + " for " + (LENGTH[x.billing_period] || "a custom plan").toLowerCase(), x.agreed_cents ? "next plan " + peso(x.agreed_cents) : null, many(x.plans, "plan") + " so far", x.coach_name || "No coach recorded", x.athlete_id ? null : "no Athlevo account"].filter(Boolean).join(" \u00b7 "))), h("div", { class: "cs-action-tools" }, tools));
      }
      function draw() {
        var rows = d.groups[picked.group].filter(all), list = h("ul", { class: "cs-list" }), shown = 0, more = btn("Show more", add);
        function add() { append(list, rows.slice(shown, shown + 25).map(line)); shown += 25; more.hidden = shown >= rows.length; }
        add();
        t.clear(body);
        append(body, [h("div", { class: "cs-action-tools", role: "group", "aria-label": "Renewal status", style: "flex-wrap:wrap;margin-bottom:14px" }, Object.keys(GROUP).map(function (g) {
          var b = btn(GROUP[g][0] + " (" + d.groups[g].filter(all).length + ")", function () { picked.group = g; draw(); }, g === picked.group ? "cs-btn-primary" : ""); b.setAttribute("aria-pressed", String(g === picked.group)); return b; }).concat([filter])),
          t.card(GROUP[picked.group][1] + " (" + rows.length + ")", [h("p", { class: "cs-small" }, NOTE[picked.group]), rows.length ? list : t.empty("Nobody here."), more, picked.group === "expired" && d.older ? h("p", { class: "cs-def" }, many(d.older, "client") + " whose plan ended more than " + d.follow_up_days + " days ago " + (d.older === 1 ? "is" : "are") + " not listed.") : null])]);
      }
      draw();
      append(main, body);
      append(main, t.card("By coach", [t.tableOf(["Coach", "Expired", "Expiring", "Renewed", "Auto", "Later", "90-day renewals", "Paid", "Came back", "Recovered", "Kept"], d.by_coach.concat([Object.assign({ coach_id: "all", name: "All" }, d.total)]).map(function (c) {
        return [c.name || "None recorded", c.expired, c.expiring, c.renewed, c.automatic, c.later, c.renewals, peso(c.renewed_cents), c.reactivations, peso(c.reactivated_cents), c.ended ? pct(c.kept, c.ended) + " (" + c.kept + " of " + c.ended + ")" : "\u2014"]; }), ""),
        h("p", { class: "cs-def" }, "90-day renewals and Paid: every renewal since " + fmtDate(d.rate_from, true) + " and the money received for it. Came back and Recovered: clients who paid again more than three weeks after their last plan, and that money. Kept: plans that ended since " + fmtDate(d.rate_from, true) + " and were followed by another within three weeks. " + many(d.total.waiting, "plan") + " still inside those three weeks " + (d.total.waiting === 1 ? "is" : "are") + " left out. Each plan counts for the coach the client had when it ended. \u201cNone recorded\u201d are mostly clients without an Athlevo account. No commission is calculated.")]));
    }

    async function retention(main) {
      var d = await t.get("retention"), est = d.renewal.estimated, tag = function () { return est ? t.pill("Estimated", "amber") : t.pill("Actual", "green"); };
      if (!d.counted_from) return append(main, t.empty("Add payments first: retention is worked out from them."));
      append(main, await baseline());
      append(main, plansCard(d.journey));
      var row = function (x) { return [x.label || month(x.month), x.ended, x.renewed, pct(x.renewed, x.ended)]; }, heads = function (a) { return [a, "Plans that ended", "Renewed", "Rate"]; };
      append(main, t.card("Renewal rate", [h("p", { class: "bx-value" }, pct(d.renewal.renewed, d.renewal.ended)), h("p", { class: "cs-small" }, d.renewal.renewed + " of " + d.renewal.ended + " plans that ended in these six months were followed by another within three weeks. " + (est ? est + " of them have no recorded dates, so their length comes from the amount paid." : "")),
        t.tableOf(heads("Month"), d.months.slice().reverse().map(row), ""), h("div", { class: "cs-grid bz-half" }, h("div", null, h("h3", { class: "cs-section-title" }, "By plan length"), t.tableOf(heads("Length"), d.by_length.map(row), "Not enough plans yet.")), h("div", null, h("h3", { class: "cs-section-title" }, "By price"), t.tableOf(heads("Price"), d.by_price.map(row), "Not enough plans yet.")))], tag()));
      append(main, t.card("How long clients stay", [h("p", { class: "cs-small" }, "Clients by the month they first paid, and the share still in paid coaching so many four-week months later. A cell stays empty until everyone from that month has had the time. Clients from before " + fmtDate(d.counted_from, true) + " are left out: they may have started earlier."),
        t.tableOf(["First paid", "Clients", "1 month", "2 months", "3 months", "4 months", "5 months", "6 months"], d.cohorts.slice().reverse().map(function (c) { return [month(c.month), c.clients].concat(c.stayed.map(function (n) { return n == null ? "\u2014" : pct(n, c.clients) + " (" + n + ")"; })); }), "No client has been with you long enough.")], tag()));
      append(main, t.card("What a client is worth", [h("p", { class: "cs-small" }, "Average cash a new client paid in their first days with you, before costs. Later payments are not guessed, so the full value is higher."),
        t.tableOf(["Time since first payment", "Average paid", "Clients"], d.value.map(function (v) { return ["First " + v.days + " days", v.value == null ? "Needs " + v.needs + " clients" : peso(v.value), v.clients]; }), ""),
        h("h3", { class: "cs-section-title" }, "First 180 days, by the price they started on"), t.tableOf(["Starting price", "Average paid", "Clients"], d.value_by_price.map(function (v) { return [v.label, v.value == null ? "Needs " + v.needs + " clients" : peso(v.value), v.clients]; }), "Not enough clients yet.")], t.pill("Estimated", "amber")));
    }

    /* ── Coaches ── */
    var share = function (bp) { return String(bp / 100) + "%"; };
    var WHAT = { first: "First enrollment", renewal: "Renewal", reactivation: "Reactivation", returned: "Came back to a new coach", undated: "Payment, plan dates missing", refund: "Refund" };
    function rateModal(d, c, now) {
      var f = {};
      form("Commission for " + c.name, function () {
        f.percent = input("text", now ? now.percent_bp / 100 : "", { inputmode: "decimal" }); f.from = input("date", d.range.today, { min: d.rates_from });
        f.fees = input("checkbox", ""); f.fees.checked = Boolean(now && now.after_fees);
        return [h("p", { class: "cs-small" }, "The share of every renewal and reactivation paid by " + c.name + "\u2019s athletes. A first enrollment, or a trial that becomes paid, earns nothing. It holds from the day you choose. What was earned before that day keeps its old rate. Enter 0 to stop."),
          h("div", { class: "cs-row" }, field("Percentage", f.percent), field("From", f.from)), h("label", { class: "bz-check" }, f.fees, h("span", null, "Take off card fees first"))];
      }, "Save rate", async function () {
        if (!f.percent.value.trim()) throw new Error("Enter a percentage.");
        await t.send("commission_set", { coach_id: c.coach_id, percent: f.percent.value.trim(), from: f.from.value, after_fees: f.fees.checked }); t.ctx.toast("Saved"); refresh();
      });
    }
    function settleButtons(x, today) {
      var what = function (c) { return peso(c, true) + " for " + x.name + ", " + month(x.month); }, send = function (b, done) { return async function () { await t.send("commission_settle", b()); t.ctx.toast(done); refresh(); }; }, out = [];
      if (x.over && x.items.length) out.push(btn("Approve", function () { form("Approve commission", function () { return [h("p", null, what(x.open_cents)), h("p", { class: "cs-small" }, "This notes that you checked it. Nothing is paid.")]; }, "Approve", send(function () { return { action: "approve", coach_id: x.coach_id, month: x.month, cents: x.open_cents }; }, "Approved")); }));
      x.settlements.forEach(function (s) {
        if (!s.paid_on) {
          var day;
          out.push(btn("Mark as paid", function () { form("Mark as paid", function () { day = input("date", today, { max: today }); return [h("p", null, what(s.cents)), h("p", { class: "cs-small" }, "For when you have paid it yourself. Athlevo sends no money."), field("Day you paid it", day)]; }, "Mark as paid", send(function () { return { action: "paid", settlement_id: s.id, paid_on: day.value }; }, "Marked as paid")); }));
          out.push(btn("Undo approval", function () { form("Undo approval", function () { return [h("p", null, what(s.cents)), h("p", { class: "cs-small" }, "It goes back to \u201cTo approve\u201d.")]; }, "Undo approval", send(function () { return { action: "undo", settlement_id: s.id }; }, "Approval undone")); }));
        } else out.push(btn("Not paid", function () { form("Mark as not paid", function () { return [h("p", null, what(s.cents) + ", marked as paid on " + fmtDate(s.paid_on, true)), h("p", { class: "cs-small" }, "It goes back to \u201cApproved, not paid\u201d.")]; }, "Mark as not paid", send(function () { return { action: "unpaid", settlement_id: s.id }; }, "Changed")); }));
      });
      return out;
    }
    function commissionCard(d) {
      var list = d.rows.filter(function (x) { return x.coach_id; }), waiting = d.total.fees_waiting;
      var rate = function (x) { var own = d.rates.filter(function (r) { return r.coach_id === x.coach_id; }), now = own.filter(function (r) { return r.from <= d.range.today; }).pop(), next = own.filter(function (r) { return r.from > d.range.today; })[0];
        return { now: now, text: (now ? share(now.percent_bp) + (now.after_fees ? " after card fees" : "") + " since " + fmtDate(now.from, true) : "No rate set") + (next ? ", " + share(next.percent_bp) + " from " + fmtDate(next.from, true) : "") }; };
      var money = function (c) { return peso(c, true); }, s = d.statements;
      return t.card("Commission on renewals and reactivations", [h("p", { class: "cs-small" }, fmtDate(d.range.from, true) + " to " + fmtDate(d.range.to, true) + ". Worked out from the rates you set. Nothing is paid automatically."),
        t.tableOf(["Coach", "Rate today", "Payments that count", "From renewals", "From reactivations", "Commission", ""], list.map(function (x) { var r = rate(x); return [x.name, r.text, money(x.commission_base_cents), money(x.renewal_commission_cents), money(x.reactivation_commission_cents), money(x.commission_cents), btn(r.now ? "Change rate" : "Set rate", function () { rateModal(d, x, r.now); })]; }), "No coaches yet."),
        h("p", { class: "cs-def" }, "Payments that count is the full amount received, before card fees. A renewal follows the plan before it within three weeks. A reactivation is an athlete who paid under this coach before and came back after a longer time, however long. First enrollments, trials that become paid and failed payments earn nothing. A refund takes back what its payment earned." + (waiting ? " " + many(waiting, "card payment") + " still " + (waiting === 1 ? "waits" : "wait") + " for Whop\u2019s fee, so the amount may go down slightly." : "")),
        h("h3", { class: "cs-section-title" }, "Month by month"), h("p", { class: "cs-small" }, "Every month, whichever dates are chosen above. Approve a month once it is over, pay the coach yourself, then mark it as paid. Fixed monthly pay is not included."),
        t.tableOf(["Month", "Coach", "Renewals", "Reactivations", "Earned", "To approve", "Approved, not paid", "Paid", ""], s.map(function (x) { return [month(x.month), x.name, x.renewals + " (" + money(x.renewal_cents) + ")", x.reactivations + " (" + money(x.reactivation_cents) + ")", money(x.earned_cents), money(x.open_cents), money(x.approved_cents), money(x.paid_cents), h("div", { class: "cs-action-tools" }, settleButtons(x, d.range.today))]; }), "No commission earned yet.")]);
    }
    async function coaches(main, rangeBar, current) {
      var r = current();
      append(main, rangeBar([]));
      var d = await t.get("coaches", { from: r.from, to: r.to }), who = function (x) { return x.name || "No coach recorded"; };
      append(main, t.card("Athletes today", [t.tableOf(["Coach", "Assigned", "Paying", "MRR"], d.rows.map(function (x) { return [who(x), x.coach_id ? x.assigned : "\u2014", x.paying, peso(x.mrr_cents)]; }).concat([["All", "", d.total.paying, peso(d.total.mrr_cents)]]), ""),
        h("p", { class: "cs-def" }, "Assigned also counts sign-ups who have not paid. \u201cNo coach recorded\u201d are clients without an app account, and payments from before December 31, 2026 made before a coach was assigned.")]));
      append(main, t.card("Revenue by coach", [h("p", { class: "cs-small" }, fmtDate(d.range.from, true) + " to " + fmtDate(d.range.to, true) + ". Each payment counts for the coach the athlete had on the day it was paid."),
        t.tableOf(["Coach", "New clients", "Payments", "Cash collected", "Tax in it", "Refunds", "After tax and refunds"], d.rows.concat([Object.assign({ name: "All" }, d.total)]).map(function (x) { return [who(x), x.new_clients, x.payments, peso(x.gross_cents), peso(x.tax_cents), peso(x.refunds_cents), peso(x.net_cents)]; }), "")]));
      append(main, commissionCard(d));
      append(main, t.card("Renewals and retention by coach", [t.tableOf(["Coach", "Renewals", "Paid at renewal", "Reactivations", "Recovered revenue", "Plans that ended", "Renewed", "Left", "Still deciding", "Kept"], d.rows.concat([Object.assign({ name: "All" }, d.total)]).map(function (x) { return [who(x), x.renewals, peso(x.renewed_cents), x.reactivations, peso(x.reactivated_cents), x.ended, x.kept, x.left, x.waiting, pct(x.kept, x.ended)]; }), ""),
        h("p", { class: "cs-def" }, "A plan counts as renewed when the client is in paid coaching again within three weeks of its last day. \u201cStill deciding\u201d are inside those three weeks and are not in the rate. A reactivation is a client who paid again after a longer time. It counts as recovered revenue and does not change the rate.")]));
      append(main, t.card("Payments behind these figures", d.rows.filter(function (x) { return x.clients.length; }).map(function (x) { return h("details", { class: "bz-fold" }, h("summary", null, who(x) + ": " + many(x.clients.length, "entry", "entries")), t.tableOf(["Date", "Client", "Type", "Amount", "Commission"], x.clients.map(function (c) { return [fmtDate(c.on, true), c.name, WHAT[c.what] || c.kind.charAt(0).toUpperCase() + c.kind.slice(1), peso(c.amount_cents, true), c.commission_cents == null ? "\u2014" : peso(c.commission_cents, true)]; }), "")); })));
      append(main, h("p", { class: "cs-small cs-muted" }, "Nothing is paid to a coach from here."));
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
      var say = ads.waiting ? ["Review a new campaign. ", many(ads.waiting, "campaign") + " in Meta may be Athlevo\u2019s and " + (ads.waiting === 1 ? "is" : "are") + " not counted yet.", "#/business/review"]
        : ads.ready && (ads.error || ads.stale) ? ["Meta is not updating. ", upto + (ads.error || ""), "#/business/ads"] : !ads.ready && late ? ["Ad spend is behind. ", upto + "Automatic updates are not connected.", "#/business/ads"] : null;
      return say && h("a", { class: "bx-alert", href: say[2] }, h("span", { class: "bx-dot" }), h("span", null, h("b", null, say[0]), say[1]), h("span", { class: "bx-go" }, "Open"));
    }
    return { review: review, retention: retention, renewals: renewals, coaches: coaches, targets: targets, metaBar: metaBar, adResults: adResults, adAlert: adAlert, freshen: freshen };
  }
  global.AthlevoStudioDesk = { create: create };
})(typeof window !== "undefined" ? window : globalThis);
