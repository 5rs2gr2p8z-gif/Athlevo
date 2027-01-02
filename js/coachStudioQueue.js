/*
 * Athlevo Coach Studio — the daily queue, message drafts and progress reviews (desktop and phone).
 *   queue(d, reload)          one card per athlete: what is going on, why, and the next step
 *   write(x, reload)          a suggested message to edit. It continues in Messages, where the coach sends it
 *   review(id, name, reload)  the progress review: facts from the records, the coach's own words, then share
 *   renewalTools(x, reload)   the next step, review and follow-up on a renewal card
 * Nothing in this file sends a message or a notification.
 */
(function (global) {
  "use strict";
  var CSS = ".csq-top{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 14px}.csq-chip{min-height:34px;padding:0 13px;border:1px solid var(--line-strong);border-radius:999px;background:var(--paper);color:var(--ink);font:inherit;font-size:13px;font-weight:600;cursor:pointer}.csq-chip[aria-pressed=true]{background:var(--ink);border-color:var(--ink);color:var(--paper)}.csq-chip span{margin-left:6px;opacity:.65;font-variant-numeric:tabular-nums}" +
    ".csq-list{display:grid;grid-template-columns:minmax(0,1fr);gap:12px}.csq{padding:18px 20px}.csq>*{min-width:0}.csq-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px}.csq-head a{font-size:17px;font-weight:650;letter-spacing:-.01em;color:var(--ink);text-decoration:none;overflow-wrap:anywhere}.csq-head a:hover{text-decoration:underline}.csq-who{font-size:12.5px;color:var(--ink3);margin-top:1px}" +
    ".csq-say{margin:12px 0 0;font-size:14px;line-height:1.5}.csq-say b{font-weight:650}.csq-why{list-style:none;margin:12px 0 0;padding:0;border-top:1px solid var(--line)}.csq-why li{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;padding:10px 0;border-bottom:1px solid var(--line);font-size:13.5px;line-height:1.45}.csq-why li>div{min-width:0;overflow-wrap:anywhere}.csq-why small{display:block;margin-top:2px;font-size:12.5px;color:var(--ink3)}.csq-done{flex:none;min-height:32px;padding:0 10px;margin:-5px -10px 0 0;border:0;background:none;color:var(--ink);font:inherit;font-size:13px;font-weight:600;text-decoration:underline;text-underline-offset:3px;cursor:pointer}" +
    ".csq-facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(118px,1fr));gap:10px 16px;margin:14px 0 0}.csq-facts dt{font-size:12px;color:var(--ink3)}.csq-facts dd{margin:1px 0 0;font-size:13.5px;font-weight:600;overflow-wrap:anywhere}.csq-acts{display:flex;flex-wrap:wrap;gap:8px;margin-top:16px}.csq-fold{margin-top:20px}.csq-fold summary{cursor:pointer;font-weight:650;font-size:15px;min-height:36px;display:flex;align-items:center;gap:8px}.csq-fold ul{list-style:none;margin:6px 0 0;padding:0}.csq-fold li{display:flex;justify-content:space-between;gap:12px;padding:10px 0;border-top:1px solid var(--line);font-size:14px}" +
    ".csq-form textarea{min-height:96px;line-height:1.5}.csq-form textarea.is-long{min-height:150px}.csq-form h3{margin:22px 0 2px;font-size:15px}.csq-form .cs-def{margin:0 0 6px}.csq-pick{list-style:none;margin:6px 0 0;padding:0}.csq-pick li{border-top:1px solid var(--line)}.csq-pick label{display:flex;gap:12px;align-items:center;min-height:44px;font-size:14px;cursor:pointer}.csq-pick input{flex:none;width:18px;height:18px;accent-color:var(--ink)}.csq-pick b{font-weight:600}.csq-share{margin-top:18px;padding-top:16px;border-top:1px solid var(--line)}.csq-old{margin-top:14px;font-size:14px;line-height:1.5}.csq-old p{white-space:pre-line;overflow-wrap:anywhere}" +
    ".csq-step{font-size:13px;font-weight:650;margin-top:8px}.csq-mini{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0}" +
    "@media(max-width:760px){.csq{padding:16px}.csq-top{flex-wrap:nowrap;overflow-x:auto;margin:0 -16px 14px;padding:2px 16px;scrollbar-width:none}.csq-top::-webkit-scrollbar{display:none}.csq-chip{flex:none;min-height:40px}.csq-facts{grid-template-columns:1fr 1fr}.csq-acts .cs-btn{min-height:44px;flex:1 1 auto;justify-content:center}.csq-done{min-height:44px;margin-top:-11px}.csq-form textarea{font-size:16px}}";
  var SECTION = { sessions: "Planned sessions done", consistency: "Weeks with training", volume: "Recorded training", longest_run: "Longest run", results: "Faster result", phases: "Phases completed" };

  function clock(s) { var v = Math.round(s), hh = Math.floor(v / 3600), mm = Math.floor(v % 3600 / 60), ss = v % 60; return (hh ? hh + ":" + String(mm).padStart(2, "0") : mm) + ":" + String(ss).padStart(2, "0"); }

  function create(ctx) {
    var h = ctx.h, append = ctx.append, clear = ctx.clear, F = ctx.fmt;
    if (!document.getElementById("csq-style")) { var st = document.createElement("style"); st.id = "csq-style"; st.textContent = CSS; document.head.appendChild(st); }
    function plural(n, w) { return n + " " + w + (n === 1 ? "" : "s"); }
    function btn(label, fn, primary) { return h("button", { type: "button", class: "cs-btn cs-btn-sm" + (primary ? " cs-btn-primary" : ""), onclick: fn }, label); }
    function link(label, href, primary) { return h("a", { class: "cs-btn cs-btn-sm" + (primary ? " cs-btn-primary" : ""), href: href }, label); }

    /* ── a message, in the coach's hands ── */
    function write(x) {
      var already = ctx.unsent(x.athlete_id), text;
      ctx.modal("Message to " + x.athlete_name, function () {
        text = h("textarea", { class: "is-long", maxlength: 4000 });
        text.value = already || (x.draft && x.draft.text) || "";
        return [h("div", { class: "csq-form cs-form" }, ctx.field("Your message", text)),
          h("p", { class: "cs-muted cs-small" }, already ? "This is the message you already started. " : "A suggestion to start from. Change it so it sounds like you and fits what you know about them. ", "Nothing is sent yet. You read it once more in Messages and send it there.")];
      }, "Continue in Messages", async function () {
        if (!text.value.trim()) throw new Error("Write a message first.");
        ctx.compose(x.athlete_id, text.value.trim());
      });
    }
    function later(x, reload) {
      var d;
      ctx.modal("Come back to " + x.athlete_name + " later", function () {
        d = h("input", { type: "date", min: F.todayKey(1), value: F.todayKey(2), required: true });
        return [ctx.field("Show again on", d), h("p", { class: "cs-muted cs-small" }, "Everything open for this athlete moves to that date. Anything new, such as a pain report, still appears at once.")];
      }, "Set date", async function () {
        if (!d.value || d.value < F.todayKey(1)) throw new Error("Choose a day from tomorrow on.");
        for (var i = 0; i < x.reasons.length; i += 1) await ctx.post("action_update", { action_id: x.reasons[i].id, follow_up_on: d.value, status: "snoozed" });
        ctx.toast("Back on " + F.fmtDate(d.value)); reload();
      });
    }

    /* ── the queue ── */
    function facts(x) {
      var c = x.context, a = c.adherence || {}, out = [["Your last contact", c.last_contact_at ? F.ago(c.last_contact_at) : "None recorded"], ["Last report", c.last_report_at ? F.ago(c.last_report_at) : "None in 5 weeks"],
        ["Last activity", c.last_activity_on ? F.fmtDate(c.last_activity_on) : c.sync && c.sync.provider ? "None in 5 weeks" : "No watch connected"],
        ["App opened", c.last_open_on ? F.fmtDate(c.last_open_on) : c.opens_recorded_since ? "Not since " + F.fmtDate(c.opens_recorded_since) : "Not recorded"]];
      if (a.planned) out.push(["Sessions, " + a.window_days + " days", a.completed + " of " + a.planned + " done"]);
      if (c.next_session) out.push(["Next session", F.fmtDate(c.next_session.date) + ", " + c.next_session.title]);
      if (c.next_race && c.next_race.days <= 42) out.push(["Race", c.next_race.name + ", " + (c.next_race.days ? plural(c.next_race.days, "day") : "today")]);
      if (c.period_end && x.groups.indexOf("renewal") >= 0) out.push(["Period ends", F.fmtDate(c.period_end) + (c.auto_renews ? ", renews itself" : "")]);
      return h("dl", { class: "csq-facts" }, out.map(function (r) { return h("div", null, h("dt", null, r[0]), h("dd", null, r[1])); }));
    }
    function card(x, reload) {
      var rules = x.reasons.map(function (r) { return r.rule_key; }), has = function (k) { return rules.indexOf(k) >= 0; }, acts = [];
      var reply = has("unanswered_message") && x.is_mine;
      if (reply) acts.push(link("Read and reply", "#/messages/" + x.athlete_id, true));
      else if (x.draft) acts.push(btn("Write message", function () { write(x); }, true));
      else if (!x.is_mine && x.coach_id) acts.push(link("Open conversation", "#/messages/" + x.athlete_id + "/" + x.coach_id));
      if (x.can_write && x.review && (x.review.state === "due" || x.review.wanted)) acts.push(btn(x.review.state === "draft" ? "Finish progress review" : "Progress review", function () { review(x.athlete_id, reload); }, !acts.length));
      if (has("unreviewed_reports")) acts.push(link("Reports", "#/reports", !acts.length));
      if (has("plan_adjustment") && x.can_write) acts.push(link("Review the week", "#/athlete/" + x.athlete_id + "/training", !acts.length));
      if (has("drafts_waiting") && x.can_write) acts.push(link("Check drafts", "#/athlete/" + x.athlete_id + "/training", !acts.length));
      if ((has("assessment_due") || has("assessment_review")) && x.can_write) acts.push(link("Open assessment", "#/athlete/" + x.athlete_id + "/assessment", !acts.length));
      if (!has("plan_adjustment") && !has("drafts_waiting") && (has("no_upcoming_training") || has("first_plan_due")) && x.can_write) acts.push(link("Open training", "#/athlete/" + x.athlete_id + "/training", !acts.length));
      if (x.can_write) {
        acts.push(btn("Record check-in", function () { ctx.checkin({ athlete_id: x.athlete_id, athlete_name: x.athlete_name, action_id: x.reasons[0].id, reason: ctx.suggestFromRule(x.reasons[0].rule_key) }, reload); }));
        acts.push(btn("Later", function () { later(x, reload); }));
      }
      return h("article", { class: "cs-card csq", "data-athlete": x.athlete_id },
        h("div", { class: "csq-head" }, h("a", { href: "#/athlete/" + x.athlete_id }, x.athlete_name), F.priPill(x.priority)),
        h("div", { class: "csq-who" }, [x.is_mine ? null : x.coach_name ? "Coach: " + x.coach_name : "No coach assigned", x.contacted_today ? "Contacted today" : null, x.follow_up_on ? "Back on " + F.fmtDate(x.follow_up_on) : null].filter(Boolean).join(" · ")),
        h("p", { class: "csq-say" }, h("b", null, x.situation.label + ". "), x.situation.detail),
        h("ul", { class: "csq-why" }, x.reasons.filter(function (r) { return r.rule_key !== "renewal_upcoming" || !has("progress_review_due"); }).map(function (r) {
          return h("li", null, h("div", null, r.reason, r.recommended_action ? h("small", null, r.recommended_action) : null),
            x.can_write ? h("button", { type: "button", class: "csq-done", "aria-label": "Resolve: " + (F.RULE_LABEL[r.rule_key] || r.rule_key), onclick: function () { ctx.resolve(r, reload); } }, "Resolve") : null);
        })), facts(x), h("div", { class: "csq-acts" }, acts));
    }
    var group = "";
    function queue(d, reload) {
      var host = h("div"), G = d.groups.filter(function (g) { return d.now.some(function (x) { return x.groups.indexOf(g.key) >= 0; }); });
      if (group && !G.some(function (g) { return g.key === group; })) group = "";
      function draw() {
        var list = group ? d.now.filter(function (x) { return x.groups.indexOf(group) >= 0; }) : d.now;
        append(clear(host), [
          G.length > 1 ? h("div", { class: "csq-top", role: "group", "aria-label": "Filter the queue" }, [{ key: "", label: "Everyone" }].concat(G).map(function (g) {
            var n = g.key ? d.now.filter(function (x) { return x.groups.indexOf(g.key) >= 0; }).length : d.now.length;
            return h("button", { type: "button", class: "csq-chip", "aria-pressed": group === g.key ? "true" : "false", onclick: function () { group = g.key; draw(); } }, g.label, h("span", null, String(n)));
          })) : null,
          list.length ? h("div", { class: "csq-list" }, list.map(function (x) { return card(x, reload); }))
            : h("div", { class: "cs-card cs-empty" }, h("b", null, "Nobody is waiting for you"), "New messages, pain reports, missed training and ending periods appear here on their own."),
          d.later.length ? h("details", { class: "csq-fold" }, h("summary", null, "Set for later (" + d.later.length + ")"), h("ul", null, d.later.map(function (x) {
            return h("li", null, h("a", { class: "cs-name", href: "#/athlete/" + x.athlete_id }, x.athlete_name), h("span", { class: "cs-sub" }, x.follow_up_on ? "Back on " + F.fmtDate(x.follow_up_on) : ""));
          }))) : null,
          d.clear.length ? h("details", { class: "csq-fold" }, h("summary", null, "Nothing open (" + d.clear.length + ")"), h("p", { class: "cs-def" }, "Longest since your last contact first. A few words to someone who is doing well count too."), h("ul", null, d.clear.map(function (x) {
            return h("li", null, h("span", null, h("a", { class: "cs-name", href: "#/athlete/" + x.athlete_id }, x.athlete_name), h("span", { class: "cs-sub" }, "  " + x.situation.label)), h("span", { class: "cs-sub" }, x.last_contact_at ? F.ago(x.last_contact_at) : "No contact recorded"));
          }))) : null,
          h("p", { class: "cs-def", style: "margin-top:16px" }, "Ordered by urgency, then by how long someone has waited. What an athlete pays never changes the order. A planned break is never counted as missed training." + (d.free_app ? " " + plural(d.free_app, "person").replace("persons", "people") + " on the free app, not coached yet, " + (d.free_app === 1 ? "is" : "are") + " left out unless they report pain or write to you." : ""))]);
      }
      draw();
      return host;
    }

    /* ── progress review ── */
    function factText(k, f) {
      if (k === "sessions") return f.done + " of " + f.planned + " (" + f.pct + "%)";
      if (k === "consistency") return f.trained + " of " + f.weeks + " planned weeks" + (f.longest_run > 2 ? ", " + f.longest_run + " in a row" : "");
      if (k === "volume") return plural(f.activities, "session") + ", " + f.hours + " hours" + (f.run_km ? ", " + f.run_km + " km running" : "");
      if (k === "longest_run") return f.km + " km on " + F.fmtDate(f.date);
      if (k === "results") return f.map(function (r) { return r.km + " km in " + clock(r.to.seconds) + ", " + clock(r.faster_by) + " faster than on " + F.fmtDate(r.from.date); }).join("; ");
      return k === "phases" ? f.join(", ") : "";
    }
    async function review(id, reload) {
      var d;
      try { d = await ctx.api("progress_review", { athlete_id: id }); } catch (e) { ctx.toast(e.message); return; }
      var name = d.athlete.name, v = d.draft || {}, stamp = v.updated_at, obs, ach, next, goal, note, checks = [], status, timer = null, chain = Promise.resolve(), touched = false;
      function values(share) {
        return { athlete_id: id, share: share, updated_at: stamp, observations: obs.value, achievements: ach.value, next_phase: next.value, next_goal: goal.value, internal_note: note.value,
          hidden_facts: checks.filter(function (c) { return !c.box.checked; }).map(function (c) { return c.key; }) };
      }
      // Saves one after the other, so a slow answer never overwrites newer words.
      function save(share) {
        clearTimeout(timer); timer = null;
        var run = chain.then(function () { return ctx.post("progress_review_save", values(share)); }).then(function (out) { stamp = out.review.updated_at; touched = false; return out; });
        chain = run.catch(function () {});
        return run;
      }
      function typed() {
        touched = true; status.textContent = "";
        clearTimeout(timer);
        timer = setTimeout(function () { save(false).then(function () { status.textContent = "Draft saved"; }, function (e) { status.textContent = e.message; }); }, 1500);
      }
      function area(value, placeholder, max, long) { var t = h("textarea", { class: long ? "is-long" : null, maxlength: max, placeholder: placeholder }); t.value = value || ""; t.addEventListener("input", typed); return t; }
      var form, keys = Object.keys(SECTION).filter(function (k) { return d.facts[k]; }), hidden = v.hidden_facts || [];
      ctx.modal("Progress review: " + name, function () {
        obs = area(v.observations, "For example: how their easy running changed, how they handle hard sessions, what they did when a week went wrong.", 4000, true);
        ach = area(v.achievements, "What you want them to remember from these weeks", 2000);
        next = area(v.next_phase || (d.suggested_next ? d.suggested_next.name + (d.suggested_next.focus ? ": " + d.suggested_next.focus : "") : ""), "The next training phase, and why it follows from this one", 2000);
        goal = area(v.next_goal || (d.goal ? d.goal + (d.race_date ? ", " + F.fmtDate(d.race_date, true) : "") : ""), "What they work toward if they continue", 1000);
        note = area(v.internal_note, "Only coaches see this", 4000);
        status = h("p", { class: "cs-muted cs-small", role: "status" }, d.draft ? "Draft from " + F.fmtDate(v.updated_at) : "");
        form = h("div", { class: "csq-form cs-form" },
          h("h3", null, "What the records show"), h("p", { class: "cs-def" }, "Since " + F.fmtDate(d.facts.since, true) + (d.capped ? ", the last 400 days" : ", the start of coaching") + ". Untick anything that would not help this athlete. Breaks are left out of the count."),
          keys.length ? h("ul", { class: "csq-pick" }, keys.map(function (k) {
            var box = h("input", { type: "checkbox", checked: hidden.indexOf(k) < 0 ? true : null }); box.addEventListener("change", typed); checks.push({ key: k, box: box });
            return h("li", null, h("label", null, box, h("span", null, h("b", null, SECTION[k] + ": "), factText(k, d.facts[k]))));
          })) : h("p", { class: "cs-sub" }, "There is not enough recorded data for any figure yet. The review can still be shared with your own words."),
          d.left_out.length ? h("p", { class: "cs-def" }, "Not shown: " + d.left_out.join(" ")) : null,
          h("h3", null, "Your assessment"), ctx.field("What you saw in their training", obs), ctx.field("Milestones and good moments (optional)", ach), ctx.field("What comes next", next), ctx.field("What they work toward", goal), ctx.field("Private note (optional)", note), status,
          d.can_write ? h("div", { class: "csq-share" }, h("p", { class: "cs-small" }, "When you share it, " + name + " can read it on Home, under your name. No notification is sent. The private note stays private."),
            h("button", { type: "button", class: "cs-btn", onclick: async function (e) {
              var b = e.currentTarget; if (b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = "Share now with " + name; return; }
              b.disabled = true;
              try { await save(true); ctx.closeModal(); ctx.toast("Shared with " + name); if (reload) reload(); tell(id, name, d); } catch (x) { status.textContent = x.message; b.disabled = false; b.dataset.sure = ""; b.textContent = "Share with athlete"; }
            } }, "Share with athlete")) : null,
          d.shared.length ? h("details", { class: "csq-fold" }, h("summary", null, "Shared before (" + d.shared.length + ")"), d.shared.map(function (r) {
            return h("div", { class: "csq-old" }, h("b", null, F.fmtDate(r.shared_at, true)), h("span", { class: "cs-sub" }, r.seen_at ? "  Read on " + F.fmtDate(r.seen_at) : "  Not opened yet"), h("p", null, r.observations || ""), h("p", { class: "cs-sub" }, "Next: " + (r.next_phase || "")),
              d.can_write && !r.seen_at ? btn("Take back and edit", async function () { try { await ctx.post("progress_review_withdraw", { athlete_id: id, id: r.id }); ctx.closeModal(); ctx.toast("The athlete no longer sees it"); if (reload) reload(); review(id, reload); } catch (x) { ctx.toast(x.message); } }) : null);
          })) : null);
        if (!d.can_write) Array.prototype.forEach.call(form.querySelectorAll("textarea,input"), function (n) { n.disabled = true; });
        return form;
      }, d.can_write ? "Save draft and close" : "Close", async function () { if (d.can_write && (touched || timer)) { await save(false); ctx.toast("Draft saved"); } if (reload) reload(); });
    }
    // Telling them is the coach's own message, never automatic.
    function tell(id, name, d) {
      if (!d.is_mine) return; // only their own coach writes to them
      var first = String(name).trim().split(/\s+/)[0];
      write({ athlete_id: id, athlete_name: name, draft: { text: "Hi " + first + ", I wrote a review of your training so far. You can read it in Athlevo, on Home under my name. Have a look when you have a quiet moment, and tell me what you think and what you would like to work on next." } });
    }

    /* ── renewals ── */
    function followUp(x, reload) { ctx.checkin({ athlete_id: x.athlete_id, athlete_name: x.athlete_name, reason: "renewal", mode: "scheduled" }, reload); }
    function renewalTools(x, reload, ready) {
      var r = x.review, acts = [];
      if (x.can_write && ready) acts.push(btn(r && r.state === "draft" ? "Finish review" : r && r.state === "shared" ? "Review shared" : "Progress review", function () { review(x.athlete_id, reload); }, Boolean(r && (r.state === "due" || r.wanted))));
      if (x.draft && x.enrollment.renewal_status !== "renewed" && x.enrollment.renewal_status !== "not_renewing") acts.push(btn("Write message", function () { write(x); }));
      if (x.can_write) acts.push(btn(x.follow_up_on ? "Change follow-up" : "Follow up", function () { followUp(x, reload); }));
      return h("div", null, x.next_step ? h("div", { class: "csq-step" }, "Next: " + x.next_step) : null,
        h("div", { class: "cs-sub" }, [r && r.shared_on && r.state === "shared" ? "Review shared " + F.fmtDate(r.shared_on) + (r.seen ? ", read" : ", not opened yet") : null, x.follow_up_on ? "Follow up on " + F.fmtDate(x.follow_up_on) : null].filter(Boolean).join(" · ")),
        h("div", { class: "csq-mini" }, acts));
    }
    function profileCard(a, reload) {
      return h("div", { class: "cs-card cs-card-pad" }, h("h3", { class: "cs-section-title", style: "margin-top:0" }, "Progress review"),
        h("p", { class: "cs-sub" }, "What this athlete did since they joined, what you saw, and what comes next. Best written in the two weeks before a period ends."),
        btn(a.can_write ? "Open progress review" : "See progress reviews", function () { review(a.id, reload); }, true));
    }
    return { queue: queue, write: write, review: review, renewalTools: renewalTools, profileCard: profileCard };
  }
  global.AthlevoStudioQueue = { create: create, clock: clock };
})(typeof window !== "undefined" ? window : globalThis);
