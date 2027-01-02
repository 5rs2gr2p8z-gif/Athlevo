/*
 * Athlevo Coach Studio — retention tools (desktop and phone).
 *   acks(report, reload)       one-tap acknowledgment buttons for a workout report
 *   panel(athleteId)           phases with weekly targets, breaks and this week's balance, for the Training tab
 *   page(main)                 Engagement: how athletes use the app, and how that lined up with renewals
 * Reads and writes go through /api/coach-studio (ops in lib/server/engagement/endpoint.js).
 */
(function (global) {
  "use strict";
  var PHRASES = { great_work: "Great work", well_paced: "Well paced", thanks_report: "Thanks, noted", smart_call: "Smart call" };
  var LEVEL = { low: "Low aerobic", high: "High aerobic", anaerobic: "Anaerobic" };
  var CSS = ".csr-acks{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:8px}.csr-acks>span{font-size:12px;color:var(--ink3);margin-right:2px}.csr-ack{min-height:32px;padding:0 12px;border:1px solid var(--line-strong);border-radius:999px;background:var(--paper);font-size:12.5px;font-weight:600;cursor:pointer}.csr-ack:hover{border-color:var(--ink)}.csr-ack:disabled{opacity:.5}@media(max-width:760px){.csr-ack{min-height:42px;padding:0 14px;font-size:13.5px}}" +
    ".csr-page .cs-kpis{grid-template-columns:repeat(auto-fit,minmax(156px,1fr))}.csr-phases{list-style:none;margin:0;padding:0}.csr-phases li{display:flex;gap:14px;align-items:flex-start;padding:14px 0;border-top:1px solid var(--line)}.csr-phases li:first-child{border-top:0}.csr-phases .csr-dot{flex:none;width:10px;height:10px;margin-top:5px;border-radius:50%;border:2px solid var(--line-strong)}.csr-phases .is-completed .csr-dot{background:var(--ink);border-color:var(--ink)}.csr-phases .is-current .csr-dot{background:var(--red);border-color:var(--red)}.csr-main{flex:1;min-width:0}.csr-main p{margin:3px 0 0}" +
    ".csr-road{display:flex;gap:4px;margin:4px 0 16px}.csr-road i{flex-basis:0;min-width:8px;height:8px;border-radius:4px;background:var(--line);overflow:hidden}.csr-road u{display:block;height:100%;background:var(--ink)}.csr-road .is-current u{background:var(--red)}" +
    ".csr-levels{display:grid;gap:12px}.csr-level{display:grid;grid-template-columns:104px 1fr auto;gap:12px;align-items:center;font-size:13px}.csr-bar{height:8px;border-radius:4px;background:var(--line);overflow:hidden}.csr-bar i{display:block;height:100%;background:var(--ink)}.is-low .csr-bar i{background:#a4a4aa}.is-anaerobic .csr-bar i{background:var(--red)}.csr-marks{display:grid;gap:8px}.csr-marks>div{display:grid;grid-template-columns:minmax(0,1fr) 168px;gap:10px}.csr-marks input{width:100%;box-sizing:border-box;min-height:38px;padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:#fff;color:var(--ink);font:inherit;font-size:14px}.csr-acts{display:flex;flex-wrap:wrap;gap:8px}.csr-plan{display:grid;gap:10px;margin:14px 0}.csr-plan-row{display:grid;grid-template-columns:minmax(0,1fr) 150px 150px;gap:8px;padding-top:10px;border-top:1px solid var(--line)}.csr-plan-row input{width:100%;min-width:0;box-sizing:border-box;min-height:40px;padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:#fff;color:var(--ink);font:inherit;font-size:14px}.csr-plan-row input:last-child{grid-column:1/-1}@media(max-width:760px){.csr-plan-row{grid-template-columns:1fr 1fr}.csr-plan-row input:first-child{grid-column:1/-1}.csr-plan-row input{min-height:44px;font-size:16px}}.csr-three{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}" +
    ".csr-chart{display:flex;align-items:flex-end;gap:3px;height:132px;padding-top:18px}.csr-chart div{flex:1;display:flex;align-items:flex-end;height:100%;border-radius:3px}.csr-chart div:hover{background:var(--card)}.csr-chart i{display:block;width:100%;min-height:2px;border-radius:3px 3px 0 0;background:var(--ink)}.csr-axis{display:flex;justify-content:space-between;margin-top:6px;font-size:12px;color:var(--ink3)}.csr-groups{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:18px}.csr-groups b{display:block;font-size:24px;font-weight:650;margin:4px 0}";

  /* ── season templates ──
     Phases counted back from the race, or a block with no race. Dates and wording only: the coach
     checks and changes them before saving, and weekly minutes stay with each published week. */
  function plusDays(day, n) { return new Date(Date.parse(day + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10); }
  function monday(day) { return plusDays(day, -((new Date(day + "T00:00:00Z").getUTCDay() + 6) % 7)); }
  function weeksFrom(a, b) { return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 604800000); }
  var FOCUS = { base: "Easy running and consistency, so the harder work ahead has something to stand on.", build: "More quality work, added a little at a time.", peak: "The most race-specific weeks.", taper: "Less volume, so you arrive fresh.", recovery: "Easy days before the next block." };
  var TEMPLATES = [
    { key: "race_short", label: "Race: 5K or 10K", race: true, taper: 1, recovery: 1 },
    { key: "race_half", label: "Race: half marathon", race: true, taper: 2, recovery: 1 },
    { key: "race_long", label: "Race: marathon or longer", race: true, taper: 3, recovery: 2 },
    { key: "fitness", label: "Build fitness, 12 weeks, no race", weeks: [["base", 6], ["build", 5], ["recovery", 1]] },
    { key: "return", label: "Return to running, 8 weeks, no race", weeks: [["base", 6], ["build", 2]] }
  ];
  function guessTemplate(target, today) {
    var words = ((target.race || "") + " " + (target.goal || "")).toLowerCase();
    if (!target.race_date || target.race_date <= today) return /return|injur|come ?back/.test(words) ? "return" : "fitness";
    return /half|\b21(\.\d+)?\s*k/.test(words) ? "race_half" : /marathon|ultra|\b(42|50|100)(\.\d+)?\s*k/.test(words) ? "race_long" : "race_short";
  }
  function buildSeason(key, start, raceDate, raceName) {
    var t = TEMPLATES.filter(function (x) { return x.key === key; })[0], out = [], at = start;
    function add(kind, name, to, more) { if (to >= at) { out.push(Object.assign({ kind: kind, name: name, starts_on: at, ends_on: to, focus: FOCUS[kind] }, more || {})); at = plusDays(to, 1); } }
    // Weeks end on Sunday, whatever day the plan starts on.
    function addWeeks(kind, name, weeks) { if (weeks > 0) add(kind, name, plusDays(monday(at), weeks * 7 - 1)); }
    if (!t) return { error: "Choose a template." };
    if (!t.race) { t.weeks.forEach(function (w) { addWeeks(w[0], w[0].charAt(0).toUpperCase() + w[0].slice(1), w[1]); }); return { phases: out }; }
    if (!raceDate) return { error: "Enter the race date, or choose a template without a race." };
    if (raceDate < start) return { error: "The race is before the start of this plan." };
    var weeks = weeksFrom(monday(start), monday(raceDate)) + 1;
    if (weeks > 60) return { error: "The race is more than a year away. Start with a block without a race." };
    var n = Math.max(0, weeks - t.taper), peak = n >= 10 ? 3 : n >= 6 ? 2 : n >= 4 ? 1 : 0, build = n < 2 ? n : Math.min(8, Math.floor((n - peak) / 2)), base = n - peak - build;
    if (base > 10) { addWeeks("base", "Base 1", Math.ceil(base / 2)); addWeeks("base", "Base 2", Math.floor(base / 2)); } else addWeeks("base", "Base", base);
    addWeeks("build", "Build", build); addWeeks("peak", "Peak", peak);
    add("taper", "Taper", raceDate, { milestones: [{ title: String(raceName || "Race day").slice(0, 80), date: raceDate }] });
    addWeeks("recovery", "Recovery", t.recovery + (monday(at) === at ? 0 : 1));
    return { phases: out };
  }

  function create(ctx) {
    var h = ctx.h, append = ctx.append, clear = ctx.clear, F = ctx.fmt;
    if (!document.getElementById("csr-style")) { var st = document.createElement("style"); st.id = "csr-style"; st.textContent = CSS; document.head.appendChild(st); }

    function acks(r, reload) {
      if (!r.can_write || !r.is_my_athlete || r.reviewed) return null;
      // Praise does not fit a skipped workout or one with pain.
      var keys = r.status === "skipped" || r.pain_present ? ["thanks_report", "smart_call"] : ["great_work", "well_paced", "thanks_report", "smart_call"];
      var box = h("div", { class: "csr-acks", role: "group", "aria-label": "Acknowledge and mark reviewed" }, h("span", null, "One tap:"));
      keys.forEach(function (k) {
        box.appendChild(h("button", { type: "button", class: "csr-ack", onclick: async function () {
          var all = box.querySelectorAll("button"); all.forEach(function (b) { b.disabled = true; });
          try {
            var out = await ctx.post("report_ack", { athlete_id: r.athlete_id, training_session_id: r.training_session_id, ack: k });
            ctx.toast(out.acknowledged ? "Sent and marked reviewed" : "Marked reviewed. The acknowledgment was not sent."); reload();
          } catch (e) { ctx.toast(e.message); all.forEach(function (b) { b.disabled = false; }); }
        } }, PHRASES[k]));
      });
      return box;
    }

    function minutesInput(v) { return h("input", { type: "number", inputmode: "numeric", min: 0, step: 5, placeholder: "From the week", value: v == null ? null : v }); }
    function phaseModal(d, id, phase, reload) {
      var kind, name, from, to, focus, low, high, ana, marks, last = d.roadmap.phases[d.roadmap.phases.length - 1];
      var start = phase ? phase.starts_on : last && last.ends_on >= d.today ? shift(last.ends_on, 1) : d.balance.start;
      ctx.modal(phase ? "Edit phase" : "Add phase", function () {
        kind = ctx.select(d.phase_kinds, phase ? phase.kind : "base");
        name = h("input", { type: "text", maxlength: 60, placeholder: "For example, Build 1", value: phase ? phase.name : null });
        from = h("input", { type: "date", value: start }); to = h("input", { type: "date", value: phase ? phase.ends_on : shift(start, 27) });
        focus = h("input", { type: "text", maxlength: 240, placeholder: "What this phase is for (the athlete sees this)", value: phase ? phase.focus : null });
        low = minutesInput(phase && phase.low_minutes); high = minutesInput(phase && phase.high_minutes); ana = minutesInput(phase && phase.anaerobic_minutes);
        // Up to three dates to show on the roadmap; more can be kept through the same list later.
        marks = (phase && phase.milestones || []).concat([{}, {}, {}]).slice(0, Math.max(3, (phase && phase.milestones || []).length)).map(function (m) {
          return { title: h("input", { type: "text", maxlength: 80, placeholder: "For example, 10 km test", "aria-label": "Milestone", value: m.title || null }), date: h("input", { type: "date", "aria-label": "Milestone date", value: m.date || null }) };
        });
        return [h("div", { class: "cs-row" }, ctx.field("Type", kind), ctx.field("Name", name)), h("div", { class: "cs-row" }, ctx.field("Starts", from), ctx.field("Ends", to)), ctx.field("Focus", focus),
          h("p", { class: "cs-muted cs-small" }, "Weekly minutes at each level. These set the size of the athlete's vessels. Leave one empty to use the minutes in each published week, or enter 0 when it is not part of this phase."),
          h("div", { class: "csr-three" }, ctx.field("Low aerobic", low), ctx.field("High aerobic", high), ctx.field("Anaerobic", ana)),
          h("p", { class: "cs-muted cs-small" }, "Milestones inside this phase (optional). The athlete sees them on the roadmap."),
          h("div", { class: "csr-marks" }, marks.map(function (m) { return h("div", { class: "cs-row" }, m.title, m.date); })),
          phase ? h("button", { type: "button", class: "cs-btn cs-btn-sm", onclick: async function () {
            if (!global.confirm("Delete the phase “" + phase.name + "”? The athlete's workouts stay as they are.")) return;
            try { await ctx.post("phase_delete", { athlete_id: id, id: phase.id }); ctx.closeModal(); ctx.toast("Phase deleted"); reload(); } catch (e) { ctx.toast(e.message); }
          } }, "Delete phase") : null];
      }, "Save phase", async function () {
        await ctx.post("phase_save", { athlete_id: id, id: phase ? phase.id : null, kind: kind.value, name: name.value, starts_on: from.value, ends_on: to.value, focus: focus.value, low_minutes: low.value, high_minutes: high.value, anaerobic_minutes: ana.value, milestones: marks.map(function (m) { return { title: m.title.value.trim(), date: m.date.value }; }).filter(function (m) { return m.title || m.date; }) });
        ctx.toast("Phase saved"); reload();
      });
    }
    function planModal(d, id, reload, offer) {
      var T = offer ? { goal: (d.target || {}).goal, race: offer.race, race_date: offer.race_date } : d.target || {}, last = d.roadmap.phases[d.roadmap.phases.length - 1], future = T.race_date && T.race_date > d.today;
      var tpl, from, race, name, host, note, rows = [];
      function fill() {
        var t = TEMPLATES.filter(function (x) { return x.key === tpl.value; })[0], out = buildSeason(tpl.value, from.value, race.value, name.value.trim());
        raceRow.hidden = !t.race;
        rows = (out.phases || []).map(function (p) {
          return { p: p, name: h("input", { type: "text", maxlength: 60, "aria-label": "Phase name", value: p.name }), from: h("input", { type: "date", "aria-label": p.name + " starts", value: p.starts_on }), to: h("input", { type: "date", "aria-label": p.name + " ends", value: p.ends_on }), focus: h("input", { type: "text", maxlength: 240, "aria-label": p.name + " focus", value: p.focus }) };
        });
        append(clear(host), rows.map(function (r) { return h("div", { class: "csr-plan-row" }, r.name, r.from, r.to, r.focus); }));
        note.textContent = out.error || "The athlete sees these names, dates and focus lines. Change anything before you save. Their workouts are not changed.";
      }
      var raceRow;
      ctx.modal("Plan from a template", function () {
        tpl = ctx.select(TEMPLATES.map(function (t) { return { key: t.key, label: t.label }; }), guessTemplate(T, d.today));
        from = h("input", { type: "date", value: last && last.ends_on >= d.today ? shift(last.ends_on, 1) : d.balance.start });
        race = h("input", { type: "date", value: future ? T.race_date : null });
        name = h("input", { type: "text", maxlength: 80, placeholder: "For example, Manila Half", value: future ? T.race : null });
        raceRow = h("div", { class: "cs-row" }, ctx.field("Race date", race), ctx.field("Race name", name));
        host = h("div", { class: "csr-plan" }); note = h("p", { class: "cs-muted cs-small", role: "status" });
        [tpl, from, race, name].forEach(function (x) { x.addEventListener("change", fill); });
        fill();
        return [T.goal || T.race ? h("p", { class: "cs-muted cs-small" }, "Athlete's goal: " + [T.goal, T.race, T.race_date ? F.fmtDate(T.race_date, true) : null].filter(Boolean).join(" · ")) : null,
          h("div", { class: "cs-row" }, ctx.field("Template", tpl), ctx.field("Starts", from)), raceRow, host, note];
      }, "Save plan", async function () {
        if (!rows.length) throw new Error(note.textContent);
        await ctx.post("phase_plan", { athlete_id: id, phases: rows.map(function (r) { return { kind: r.p.kind, name: r.name.value, starts_on: r.from.value, ends_on: r.to.value, focus: r.focus.value, milestones: (r.p.milestones || []) }; }) });
        ctx.toast("Plan saved"); reload();
      });
    }
    function breakModal(d, id, reload) {
      var kind, from, to;
      ctx.modal("Set a break", function () {
        kind = ctx.select(d.break_kinds, "illness"); from = h("input", { type: "date", value: d.today }); to = h("input", { type: "date", value: shift(d.today, 6) });
        return [ctx.field("Reason", kind), h("div", { class: "cs-row" }, ctx.field("From", from), ctx.field("Until", to)), h("p", { class: "cs-muted cs-small" }, "Protects the athlete's streak and pauses their reminders. It does not change the plan: move or remove workouts in the calendar.")];
      }, "Save break", async function () { await ctx.post("break_save", { athlete_id: id, kind: kind.value, starts_on: from.value, ends_on: to.value }); ctx.toast("Break saved"); reload(); });
    }
    function shift(day, n) { return new Date(Date.parse(day + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10); }
    function days(n) { return n + (n === 1 ? " day" : " days"); }

    var shown = null; // the phases on screen, so a plan made from the plan draft appears there too
    /* The same template window, opened from the plan draft. Nothing is saved until the coach presses Save plan. */
    async function season(id, offer, done) {
      var d;
      try { d = await ctx.api("athlete_engagement", { athlete_id: id }); } catch (e) { ctx.toast(e.message); return; }
      if (!d.available || !d.can_write) { ctx.toast("You cannot change this athlete's season plan."); return; }
      planModal(d, id, function () { if (shown && shown.id === id) shown.load(); if (done) done(); }, offer);
    }
    function panel(id) {
      var host = h("div", { class: "cs-grid" });
      shown = { id: id, load: load };
      async function load() {
        var d;
        try { d = await ctx.api("athlete_engagement", { athlete_id: id }); } catch (e) { append(clear(host), h("div", { class: "cs-card cs-card-pad cs-sub" }, "Phases could not be loaded. " + e.message)); return; }
        if (!d.available) { clear(host); return; }
        var r = d.roadmap, targets = function (p) {
          var t = ["low", "high", "anaerobic"].filter(function (k) { return p[k + "_minutes"] != null; }).map(function (k) { return LEVEL[k] + " " + p[k + "_minutes"] + " min"; });
          return t.length ? t.join(" · ") + " a week" : "Cup sizes follow each published week";
        };
        append(clear(host), [
          h("div", { class: "cs-card cs-card-pad" }, h("div", { style: "display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:12px" }, h("h3", { class: "cs-section-title", style: "margin:0" }, "Season phases"), d.can_write ? h("div", { class: "csr-acts" }, h("button", { type: "button", class: "cs-btn cs-btn-sm", onclick: function () { planModal(d, id, load); } }, "Use a template"), h("button", { type: "button", class: "cs-btn cs-btn-sm", onclick: function () { phaseModal(d, id, null, load); } }, "Add phase")) : null),
            r.phases.length ? h("div", { class: "csr-road", "aria-hidden": "true" }, r.phases.map(function (p) { return h("i", { class: "is-" + p.state, style: "flex-grow:" + p.weeks }, h("u", { style: "width:" + Math.round(p.progress * 100) + "%" })); })) : null,
            r.phases.length ? h("ul", { class: "csr-phases" }, r.phases.map(function (p) {
              return h("li", { class: "is-" + p.state }, h("span", { class: "csr-dot", "aria-hidden": "true" }), h("div", { class: "csr-main" }, h("b", null, p.name), h("span", { class: "cs-sub" }, "  " + p.kind_label + (p.state === "current" ? ", week " + p.week + " of " + p.weeks : p.state === "completed" ? ", completed" : "")),
                h("p", { class: "cs-sub" }, F.fmtDate(p.starts_on) + " to " + F.fmtDate(p.ends_on) + " · " + targets(p)), p.focus ? h("p", null, p.focus) : null, (p.milestones || []).map(function (m) { return h("p", { class: "cs-sub" }, F.fmtDate(m.date) + ": " + m.title); })),
                d.can_write ? h("button", { type: "button", class: "cs-btn cs-btn-sm", "aria-label": "Edit " + p.name, onclick: function () { phaseModal(d, id, p, load); } }, "Edit") : null);
            })) : h("p", { class: "cs-sub" }, "No phases yet. Start from a template and the athlete sees where this training leads, with cups sized to your weekly targets.")),
          h("div", { class: "cs-grid cs-two" },
            h("div", { class: "cs-card cs-card-pad" }, h("h3", { class: "cs-section-title", style: "margin-top:0" }, "Prescribed work done this week"),
              h("div", { class: "csr-levels" }, d.balance.cups.map(function (c) { return h("div", { class: "csr-level is-" + c.key }, h("span", null, LEVEL[c.key]), h("div", { class: "csr-bar" }, h("i", { style: "width:" + Math.round(c.share * 100) + "%" })), h("span", null, c.in_plan ? c.filled + " / " + c.capacity + " min" : "Not in plan")); })),
              h("p", { class: "cs-def" }, "Only completed prescribed minutes count, from a report or a run the watch recorded that day. This is plan completion, not physiological load." + (d.balance.estimated ? " Some sessions have no step-by-step structure, so their split is estimated." : ""))),
            h("div", { class: "cs-card cs-card-pad" }, h("div", { style: "display:flex;justify-content:space-between;align-items:center;gap:12px" }, h("h3", { class: "cs-section-title", style: "margin:0" }, "Streak and breaks"), d.can_write ? h("button", { type: "button", class: "cs-btn cs-btn-sm", onclick: function () { breakModal(d, id, load); } }, "Set a break") : null),
              h("p", null, h("b", null, days(d.streak.current)), " in a row in touch, longest " + d.streak.best + "."),
              d.breaks.length ? h("ul", { class: "csr-phases" }, d.breaks.map(function (b) {
                return h("li", null, h("div", { class: "csr-main" }, h("b", null, b.label), h("p", { class: "cs-sub" }, F.fmtDate(b.starts_on) + " to " + F.fmtDate(b.ends_on) + (b.source === "athlete" ? " · set by the athlete" : " · set by a coach"))),
                  d.can_write && b.ends_on >= d.today ? h("button", { type: "button", class: "cs-btn cs-btn-sm", onclick: async function (e) { var t = e.currentTarget; t.disabled = true; try { await ctx.post("break_end", { athlete_id: id, id: b.id }); ctx.toast("Break ended"); load(); } catch (x) { ctx.toast(x.message); t.disabled = false; } } }, "End") : null);
              })) : h("p", { class: "cs-sub" }, "No breaks in the last 30 days.")))]);
      }
      load();
      return host;
    }

    async function page(main) {
      ctx.setTitle("Engagement");
      var d = await ctx.api("engagement");
      if (!d.available) { append(clear(main), h("div", { class: "cs-card cs-empty" }, h("b", null, "Not switched on yet"), "The retention database update has not been applied to this environment.")); return; }
      var n = d.now, max = Math.max.apply(null, d.daily.map(function (x) { return x.active; }).concat([1])), R = d.renewals;
      function pct(v) { return v == null ? "—" : v + "%"; }
      function group(title, g, note) { return h("div", null, h("span", { class: "cs-sub" }, title), h("b", null, g.rate == null ? "—" : g.rate + "%"), h("span", { class: "cs-sub" }, g.periods ? g.renewed + " of " + g.periods + " renewed" + (g.rate == null ? ". Too few to compare" : "") : "No ended periods yet"), note ? h("div", { class: "cs-sub" }, note) : null); }
      function hrs(v) { return v == null ? "—" : v < 1 ? "Under 1 h" : v < 48 ? (v < 10 ? v : Math.round(v)) + " h" : Math.round(v / 24) + " days"; }
      var K = d.kinds || [], C = d.contact || {}, KIND = { paying: "Paying", trial: "On trial", free: "No current plan" };
      append(clear(main), h("div", { class: "cs-grid csr-page" }, [
        h("div", { class: "cs-grid cs-kpis" },
          ctx.kpi("Active today", n.daily_active, "of " + d.athletes + " coached athletes", { def: "Coached athletes who opened the app today. Average over 7 days: " + n.average_daily + "." }),
          ctx.kpi("Active this week", n.weekly_active, n.average_daily + " a day on average", { def: "Coached athletes who opened the app at least once in the last 7 days." }),
          ctx.kpi("Checked in this week", n.checkin_athletes, "athletes, last 7 days", { def: "Coached athletes with at least one daily readiness check-in in the last 7 days." }),
          ctx.kpi("Plan adherence", pct(n.adherence), n.sessions_done + " of " + n.sessions_due + " sessions, " + d.span + " days", { def: "Planned sessions reported as done or modified, out of planned sessions whose day has passed. Not a measure of training load." }),
          ctx.kpi("Reports reviewed", n.reports ? Math.round(n.reviewed / n.reports * 100) + "%" : "—", n.reviewed + " of " + n.reports + " in " + d.span + " days", { def: "Workout reports a coach marked reviewed." }),
          ctx.kpi("One-tap replies", n.acknowledged, n.reviews_seen + " of " + n.reviews + " reviews seen", { def: "Acknowledgments sent in the last " + d.span + " days, and how many reviews the athlete has seen on Home." }),
          ctx.kpi("First coach contact", hrs(C.first_contact_hours), C.first_contact_athletes + (C.first_contact_athletes === 1 ? " new athlete" : " new athletes") + (C.first_contact_waiting ? ", " + C.first_contact_waiting + " still waiting" : ""), { def: "Middle value: time from being given a coach to that coach's first message or workout review in the app, for athletes assigned in the last " + d.span + " days." }),
          ctx.kpi("Reply time", hrs(C.reply_hours), C.replies + " replies" + (C.unanswered ? ", " + C.unanswered + " waiting" : ""), { def: "Middle value: time from an athlete's message to the coach's next message in the app." })),
        h("div", { class: "cs-card cs-card-pad" }, h("h3", { class: "cs-section-title", style: "margin-top:0" }, "By kind of client"),
          h("div", { class: "csr-groups" }, K.map(function (g) { return h("div", null, h("span", { class: "cs-sub" }, KIND[g.kind]), h("b", null, g.athletes), h("span", { class: "cs-sub" }, g.athletes ? g.active + " active this week, " + g.checked_in + " checked in over " + d.span + " days" + (g.adherence == null ? "" : ", " + g.adherence + "% adherence") : "Nobody")); })),
          h("p", { class: "cs-def" }, "From recorded coaching periods. Opening the app is a sign of use, not of a client who stays: see renewals below." + (d.left_out ? " " + d.left_out + (d.left_out === 1 ? " staff or test account is" : " staff or test accounts are") + " left out of this page." : ""))),
        h("div", { class: "cs-card cs-card-pad" }, h("h3", { class: "cs-section-title", style: "margin-top:0" }, "Athletes who opened the app each day"),
          h("div", { class: "csr-chart", role: "img", "aria-label": "Daily active athletes over " + d.span + " days. Today " + n.daily_active + ", highest " + max + "." }, d.daily.map(function (x) { return h("div", { title: F.fmtDate(x.day) + ": " + x.active + " active, " + x.checkins + " checked in" }, h("i", { style: "height:" + Math.round(x.active / max * 100) + "%" })); })),
          h("div", { class: "csr-axis" }, h("span", null, F.fmtDate(d.daily[0].day)), h("span", null, "Highest: " + max), h("span", null, "Today")),
          d.recording_since ? h("p", { class: "cs-def" }, "App opens are recorded since " + F.fmtDate(d.recording_since, true) + ". Earlier days are not zero, they were not measured.") : null),
        h("div", { class: "cs-card cs-card-pad" }, h("h3", { class: "cs-section-title", style: "margin-top:0" }, "Renewals and engagement"),
          h("div", { class: "csr-groups" }, group("First to second period", R.first_to_second), group("Later renewals", R.later), group("Opened the app 4+ days a week", R.engaged), group("Opened it less often", R.less_engaged)),
          h("p", { class: "cs-def" }, "Paid coaching periods that ended since " + F.fmtDate(R.since) + ", by how often the athlete opened the app in the last four weeks of the period. A rate needs at least " + R.minimum + " periods. This shows what went together, not what caused what." + (R.not_measured ? " " + R.not_measured + " ended before app opens were recorded." : ""))),
        h("div", { class: "cs-card" }, h("div", { class: "cs-card-head" }, h("h3", null, "Athletes, least active first")),
          d.rows.length ? h("div", { class: "cs-table-wrap" }, h("table", { class: "cs-table" }, h("thead", null, h("tr", null, ["Athlete", "Days in app", "Streak", "Check-ins", "Adherence", "Reviewed", "Last opened"].map(function (t) { return h("th", null, t); }))),
            h("tbody", null, d.rows.map(function (x) {
              return h("tr", null, h("td", { "data-label": "Athlete" }, h("a", { class: "cs-name", href: "#/athlete/" + x.id + "/training" }, x.name), x.on_break ? h("div", { class: "cs-sub" }, "On a break") : null), h("td", { "data-label": "Days in app" }, x.active_days + " of " + d.span), h("td", { "data-label": "Streak" }, days(x.streak)), h("td", { "data-label": "Check-ins" }, String(x.checkins)),
                h("td", { "data-label": "Adherence" }, x.due ? x.adherence + "% (" + x.done + "/" + x.due + ")" : "No sessions due"), h("td", { "data-label": "Reviewed" }, x.reports ? x.reviewed + " of " + x.reports : "No reports"), h("td", { "data-label": "Last opened" }, x.last_open ? F.fmtDate(x.last_open) : "Not recorded"));
            })))) : h("div", { class: "cs-empty" }, "No coached athletes yet.")),
        d.notifications.sent ? h("p", { class: "cs-def" }, "Reminders and review alerts in " + d.span + " days: " + d.notifications.sent + " delivered, " + d.notifications.opened + " opened.") : null]));
    }
    return { acks: acks, panel: panel, page: page, season: season };
  }
  global.AthlevoStudioRetention = { create: create, buildSeason: buildSeason, guessTemplate: guessTemplate, templates: TEMPLATES };
})(typeof window !== "undefined" ? window : globalThis);
