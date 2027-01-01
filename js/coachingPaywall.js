/*
 * Athlevo Coaching paywall (in-app).
 *
 * One service, Athlevo Coaching, billed weekly, monthly (selected) or every 3 months. Shown once,
 * right after the athlete finishes the assessment, and again from Settings > Upgrade to coaching.
 * It is never a barrier: "Continue with the free app" is always there, and it only appears for
 * accounts the server says may start a free trial. Manually managed clients, older accounts,
 * coached athletes, coaches and admins never see it (athlevo_self_serve_trial_state).
 *
 * The prices, tax, first billing date and terms come from the server (op=offer), the same
 * disclosure the checkout uses. Two separate buttons, each with what is paid today and when the next
 * charge is: "Start My 7-Day Free Trial" opens /trial?offer=coaching and "Start Paid Coaching Now"
 * opens /join, both for the billing period chosen here. Those pages confirm the terms and open Whop's
 * checkout. While automated billing is off it opens Athlevo's
 * Messenger instead, where the team starts the trial by hand.
 *
 * The two private options (the training plan and 1-on-1 coaching) are never shown here.
 * Text is always written with textContent.
 */
(function (root) {
  "use strict";

  var SCREEN_ID = "screen-coaching-offer";
  var SEEN_KEY = "athlevo_paywall_seen:";
  var API = "/api/providers?action=coaching_billing&op=offer";
  var MESSENGER = "https://m.me/61574957235305";
  var HERO = { src: "assets/store/pack-640.webp", alt: "Athlevo athletes running together on an open road" };
  var INCLUDES = [
    "Personalized running and strength plans",
    "Weekly check-ins and adjustments",
    "Coach guidance and feedback",
    "General sports nutrition and fueling guidance",
    "Coaching calls and race preparation",
    "Full Athlevo app experience"
  ];

  var CHOICE_KEY = "athlevo_offer_choice"; // written by js/coachingBilling.js: what someone picked on /join or /trial
  var CHOICE_DAYS = 14;

  var state = null; // { offer, paid, wanted, period, userId, onDone, mode, returnScreen, tabbar }

  // Never in the Google Play / iOS app: store rules, and the listing promises no purchases inside the app.
  function on() {
    var rt = root.AthlevoRuntime;
    if (rt && typeof rt.isNative === "function" && rt.isNative()) return false;
    return root.ATHLEVO_COACHING_PAYWALL === true;
  }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function seenKey(userId) { return SEEN_KEY + String(userId || ""); }
  function hasSeen(userId) {
    if (!userId) return true;
    try { return localStorage.getItem(seenKey(userId)) === "1"; } catch (e) { return false; }
  }
  function markSeen(userId) {
    if (!userId) return;
    try { localStorage.setItem(seenKey(userId), "1"); } catch (e) {}
  }

  function client() {
    try { if (typeof supabaseClient !== "undefined" && supabaseClient) return supabaseClient; } catch (e) {}
    return root.supabaseClient || null;
  }

  // What this person already chose on the checkout pages before signing up in the app: { kind, period } or null.
  function earlierChoice() {
    try {
      var c = JSON.parse(localStorage.getItem(CHOICE_KEY) || "null");
      if (c && (c.kind === "paid" || c.kind === "trial") && Date.now() - Number(c.at) < CHOICE_DAYS * 86400000) return c;
    } catch (e) {}
    return null;
  }

  // The trial offer, and with it the paid one. Without the paid one the page still works: it then only shows the trial.
  function fetchOffers() {
    return Promise.all([fetchOffer(), fetchOffer("direct").catch(function () { return null; })]).then(function (r) {
      var paid = r[1];
      return { offer: r[0], paid: paid && paid.eligible === true && paid.checkout_enabled === true && paid.offers ? paid : null };
    });
  }

  function fetchOffer(kind) {
    var c = client();
    var tokenP = c && c.auth ? c.auth.getSession().then(function (r) {
      return r && r.data && r.data.session ? r.data.session.access_token : null;
    }).catch(function () { return null; }) : Promise.resolve(null);
    return tokenP.then(function (token) {
      var headers = token ? { Authorization: "Bearer " + token } : {};
      return fetch(API + (kind ? "&kind=" + kind : ""), { headers: headers, cache: "no-store" });
    }).then(function (res) {
      if (!res.ok) throw new Error("offer " + res.status);
      return res.json();
    });
  }

  function track(name, props) {
    try {
      if (root.AthlevoProductAnalytics && root.AthlevoProductAnalytics.trackAthlevoEvent) {
        root.AthlevoProductAnalytics.trackAthlevoEvent(name, props || {});
      }
    } catch (e) {}
  }

  function firstName(profile) {
    var n = profile && profile.full_name ? String(profile.full_name).trim().split(/\s+/)[0] : "";
    return n && n.length <= 24 ? n : "";
  }

  // "Your goal" line from the assessment answers: goal, race and date when given.
  function goalSummary(profile) {
    if (!profile) return "";
    var parts = [];
    if (profile.goal) parts.push(String(profile.goal));
    if (profile.target_race && String(profile.target_race) !== String(profile.goal)) parts.push(String(profile.target_race));
    var line = parts.join(" · ");
    if (profile.race_date) {
      var d = new Date(String(profile.race_date) + (String(profile.race_date).length === 10 ? "T00:00:00+08:00" : ""));
      if (!isNaN(d.getTime())) {
        line += (line ? " · " : "") + new Intl.DateTimeFormat("en-PH", { timeZone: "Asia/Manila", month: "short", day: "numeric", year: "numeric" }).format(d);
      }
    }
    return line.slice(0, 120);
  }

  function paidFor(period) {
    var list = (state && state.paid && state.paid.offers) || [];
    for (var i = 0; i < list.length; i += 1) if (list[i].period === period && list[i].disclosure) return list[i];
    return null;
  }

  function offerFor(period) {
    var list = (state && state.offer && state.offer.offers) || [];
    for (var i = 0; i < list.length; i += 1) if (list[i].period === period) return list[i];
    return list[0] || null;
  }

  // Savings of the 3-month option against paying monthly for 3 months, from the server's prices.
  function quarterlySavings() {
    var m = offerFor("monthly"), q = offerFor("quarterly");
    if (!m || !q || m.period !== "monthly" || q.period !== "quarterly") return 0;
    var full = m.priceCents * 3;
    return full > q.priceCents ? Math.round((1 - q.priceCents / full) * 100) : 0;
  }

  function disclosureText(o) {
    var d = o && o.disclosure;
    if (!d) return "";
    var every = d.test_cycle ? d.period_phrase : ({ weekly: "every week", monthly: "every month", quarterly: "every 3 months" }[o.period] || d.period_phrase);
    var tax = d.tax_display ? String(d.tax_display).replace(/\s*\(\d+%\)$/, "") : "";
    var pct = (String(d.tax_display || "").match(/\((\d+%)\)/) || [])[1] || "12%";
    return "₱0 today. Free for " + d.trial_label + ", then " + d.total_display + o.per + (tax ? " including " + pct + " tax (" + o.display +
      " + " + tax + ")" : d.tax_note ? ", plus any applicable taxes" : "") + ", first charged on " + d.first_billing_date_display + ". Renews automatically " +
      every + " until you cancel. Cancel any time in the app before " + d.first_billing_date_display + " and you pay nothing.";
  }

  function everyText(period, d) {
    return d.test_cycle ? d.period_phrase : ({ weekly: "every week", monthly: "every month", quarterly: "every 3 months" }[period] || d.period_phrase);
  }
  // One line inside each button: what is paid today, and the next charge.
  function trialLine(o) {
    var d = o && o.disclosure;
    return d ? "₱0 today. First charge " + d.total_display + " on " + d.first_billing_date_display : "";
  }
  function paidLine(o) {
    var d = o && o.disclosure;
    return d ? d.due_today_display + " today. Next charge " + d.next_billing_date_display : "";
  }
  function paidText(o) {
    var d = o && o.disclosure;
    return d ? "Paid coaching: " + d.due_today_display + (d.tax_display ? " including tax" : d.tax_note ? ", plus any applicable taxes," : "") + " is charged today, then the same amount " +
      everyText(o.period, d) + " from " + d.next_billing_date_display + " until you cancel. There is no free trial with this option." : "";
  }

  /* ───────────── render ───────────── */

  function render() {
    var host = document.getElementById("coachingOfferRoot");
    if (!host || !state || !state.offer) return;
    host.textContent = "";
    var profile = state.profile || {};

    var brand = el("p", "pw-brand", "ATHLEVO");
    host.appendChild(brand);

    var hero = el("figure", "pw-hero");
    var img = el("img");
    img.src = HERO.src;
    img.alt = HERO.alt;
    img.decoding = "async";
    hero.appendChild(img);
    host.appendChild(hero);

    var name = firstName(profile);
    host.appendChild(el("h1", "pw-title", name ? name + ", your next personal best starts here." : "Your next personal best starts here."));
    host.appendChild(el("p", "pw-lede", "Personalized training. Running coaching. Built around you."));

    var goal = state.mode === "welcome" ? goalSummary(profile) : "";
    if (goal) {
      var chip = el("p", "pw-goal");
      chip.appendChild(el("span", "pw-goal-k", "Your goal"));
      chip.appendChild(el("span", "pw-goal-v", goal));
      host.appendChild(chip);
    }

    var ul = el("ul", "pw-includes");
    INCLUDES.forEach(function (t) { ul.appendChild(el("li", null, t)); });
    host.appendChild(ul);

    var group = el("div", "pw-options");
    group.setAttribute("role", "radiogroup");
    group.setAttribute("aria-label", "Billing duration");
    var save = quarterlySavings();
    var notes = { monthly: "Recommended", quarterly: save ? "Save " + save + "% vs. monthly" : "", weekly: "" };
    ["weekly", "monthly", "quarterly"].forEach(function (period) {
      var o = offerFor(period);
      if (!o || o.period !== period) return;
      var opt = el("button", "pw-option" + (period === state.period ? " is-on" : ""));
      opt.type = "button";
      opt.setAttribute("role", "radio");
      opt.setAttribute("aria-checked", period === state.period ? "true" : "false");
      opt.setAttribute("data-period", period);
      var dot = el("span", "pw-dot");
      dot.setAttribute("aria-hidden", "true");
      var left = el("span", "pw-opt-main");
      left.appendChild(el("span", "pw-opt-label", o.periodLabel === "3 months" ? "3 Months" : o.periodLabel));
      if (notes[period]) left.appendChild(el("span", "pw-opt-note" + (period === "quarterly" ? " is-save" : ""), notes[period]));
      var right = el("span", "pw-opt-price");
      right.appendChild(el("b", null, o.display));
      right.appendChild(el("small", null, o.per));
      opt.appendChild(dot);
      opt.appendChild(left);
      opt.appendChild(right);
      opt.addEventListener("click", function () { state.period = period; render(); });
      group.appendChild(opt);
    });
    host.appendChild(group);

    var chosen = offerFor(state.period);
    var open = state.offer.checkout_enabled === true;
    var paid = open && chosen ? paidFor(chosen.period) : null;
    function button(label, line, go) {
      var b = el("button", "pw-cta");
      b.type = "button";
      b.appendChild(el("span", "pw-cta-label", label));
      if (line) b.appendChild(el("span", "pw-cta-line", line));
      b.addEventListener("click", go);
      return b;
    }
    var cta = button("Start My 7-Day Free Trial", open ? trialLine(chosen) : "", function () { start(chosen, open); });
    if (paid) {
      host.appendChild(el("h2", "pw-how", "How do you want to start?"));
      var pay = button("Start Paid Coaching Now", paidLine(paid), function () { startPaid(paid); });
      // Someone who already chose paid coaching finds it first.
      if (state.wanted === "paid") { cta.className += " is-second"; host.appendChild(pay); host.appendChild(cta); }
      else { pay.className += " is-second"; host.appendChild(cta); host.appendChild(pay); }
    } else host.appendChild(cta);

    var fine = el("p", "pw-fine", open ? (paid ? "Free trial: " : "") + disclosureText(chosen)
      : "Opens Athlevo's Messenger, where our team starts your 7-day free trial. Nothing is charged in the app.");
    fine.setAttribute("aria-live", "polite");
    host.appendChild(fine);
    if (paid) host.appendChild(el("p", "pw-fine", paidText(paid)));
    if (open && chosen && chosen.disclosure && chosen.disclosure.test_cycle) {
      host.appendChild(el("p", "pw-fine", "Staging test: shortened trial and billing period, Whop sandbox."));
    }

    var free = el("button", "pw-free", "Continue with the free app");
    free.type = "button";
    free.addEventListener("click", function () { track("paywall_dismissed", { mode: state.mode }); close(); });
    host.appendChild(free);
  }

  function startPaid(paid) {
    track("paywall_paid_started", { period: paid.period, mode: state.mode });
    if (state.userId) markSeen(state.userId);
    root.location.assign("/join?period=" + encodeURIComponent(paid.period));
  }

  function start(chosen, open) {
    if (!chosen) return;
    track("paywall_trial_started", { period: chosen.period, mode: state.mode, checkout: open ? "whop" : "messenger" });
    if (state.userId) markSeen(state.userId);
    if (open) {
      root.location.assign("/trial?offer=coaching&period=" + encodeURIComponent(chosen.period));
      return;
    }
    if (root.AthlevoRuntime && typeof root.AthlevoRuntime.openExternal === "function") {
      root.AthlevoRuntime.openExternal(MESSENGER).catch(function () { root.open(MESSENGER, "_blank", "noopener"); });
    } else {
      root.open(MESSENGER, "_blank", "noopener");
    }
  }

  function show() {
    if (typeof root.showScreen === "function") root.showScreen(SCREEN_ID);
    var tabbar = document.getElementById("tabbar");
    if (tabbar) tabbar.style.display = "none";
    var screen = document.getElementById(SCREEN_ID);
    if (screen) screen.scrollTop = 0;
    try { root.scrollTo(0, 0); } catch (e) {}
    render();
    track("paywall_viewed", { mode: state.mode });
  }

  function close() {
    var s = state;
    state = null;
    if (!s) return;
    if (s.userId) markSeen(s.userId);
    var tabbar = document.getElementById("tabbar");
    if (s.mode === "welcome") {
      if (tabbar) tabbar.style.display = "";
      if (typeof s.onDone === "function") s.onDone();
      return;
    }
    if (tabbar) tabbar.style.display = s.tabbar || "";
    if (typeof root.showScreen === "function") root.showScreen(s.returnScreen || "screen-today");
  }

  function useEarlierChoice() {
    var c = earlierChoice();
    if (!c) return;
    state.wanted = c.kind;
    var o = offerFor(c.period);
    if (o && o.period === c.period) state.period = c.period;
  }

  function staff(profile) { return Boolean(profile && (profile.role === "coach" || profile.role === "admin")); }

  /**
   * After the assessment: show once to an athlete who may start a trial, then call onDone.
   * Any doubt (offline, server error, not eligible) goes straight to onDone.
   */
  function afterOnboarding(userId, profile, onDone) {
    var done = function () { if (typeof onDone === "function") onDone(); };
    if (!on() || !userId || staff(profile) || hasSeen(userId)) return done();
    var settled = false;
    var timer = setTimeout(function () { if (!settled) { settled = true; done(); } }, 6000);
    fetchOffers().then(function (both) {
      var offer = both.offer;
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!offer || offer.eligible !== true || !offer.offers || !offer.offers.length) {
        if (offer && offer.trial_state && offer.trial_state !== "unavailable") markSeen(userId);
        return done();
      }
      state = { offer: offer, paid: both.paid, period: offer.default_period || "monthly", userId: userId, profile: profile, onDone: onDone, mode: "welcome" };
      useEarlierChoice();
      show();
    }).catch(function () { if (!settled) { settled = true; clearTimeout(timer); done(); } });
  }

  /** From Settings: open when this athlete may start a trial; otherwise run fallback(). */
  function open(profile, fallback) {
    var fb = function () { if (typeof fallback === "function") fallback(); };
    if (!on() || staff(profile)) return fb();
    fetchOffers().then(function (both) {
      var offer = both.offer;
      if (!offer || offer.eligible !== true || !offer.offers || !offer.offers.length) return fb();
      var active = document.querySelector(".screen.active");
      var bar = document.getElementById("tabbar");
      state = {
        offer: offer, paid: both.paid, period: offer.default_period || "monthly", profile: profile, mode: "browse",
        returnScreen: active && active.id !== SCREEN_ID ? active.id : "screen-today",
        tabbar: bar ? bar.style.display : ""
      };
      useEarlierChoice();
      show();
    }).catch(fb);
  }

  /** Settings, website only: the way to /subscription for an athlete whose coaching is billed to a card. */
  function settingsRow() {
    var row = document.getElementById("coachingSubscriptionRow"), rt = root.AthlevoRuntime;
    if (!row) return;
    row.hidden = true;
    if (rt && typeof rt.isNative === "function" && rt.isNative()) return;
    fetchOffer().then(function (offer) { row.hidden = !(offer && offer.trial_state === "already_subscribed"); }).catch(function () {});
  }

  root.AthlevoCoachingOffer = {
    settingsRow: settingsRow,
    SCREEN_ID: SCREEN_ID,
    isOn: on,
    afterOnboarding: afterOnboarding,
    open: open,
    close: close,
    hasSeen: hasSeen,
    _quarterlySavings: quarterlySavings,
    _disclosureText: disclosureText,
    _trialLine: trialLine,
    _paidLine: paidLine,
    _paidText: paidText,
    _goalSummary: goalSummary
  };
})(typeof window !== "undefined" ? window : globalThis);
