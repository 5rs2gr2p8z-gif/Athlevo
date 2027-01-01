/*
 * Athlevo coaching sign-up and subscription management (/subscription). Two separate links:
 *   /join    buy coaching now, no free trial (monthly; ?period=weekly or ?period=quarterly to preselect)
 *   /trial   the 7-day free trial for new athletes (?invite=… for a personal invitation)
 *
 * The athlete creates their account (or signs in), chooses Athlevo Plan or Athlevo Guided, reads
 * the price, first billing date, renewal terms and cancellation instructions, confirms them, then
 * authorizes recurring payment in Whop's embedded checkout. Card details are typed into Whop's
 * frame only; this page never sees them. Access is granted from Whop's signed webhook on the
 * server, never from this page.
 *
 * Text from the server is always inserted with textContent.
 */
(function (global) {
  "use strict";
  var DEPLOY = global.AthlevoDeploy;
  var API = "/api/providers?action=coaching_billing";
  var WHOP_ELEMENTS = "https://cdn.whop.com/elements/amber/elements.js";
  var LOAD_WAIT_MS = 20000;
  var RECHECK_MS = 30000;
  var client = null;

  function $(id) { return document.getElementById(id); }
  function h(tag, attrs, children) {
    var el = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === "class") el.className = v;
      else if (k.slice(0, 2) === "on" && typeof v === "function") el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    });
    [].concat(children == null ? [] : children).forEach(function (c) {
      if (c == null || c === false) return;
      el.appendChild(typeof c === "string" || typeof c === "number" ? document.createTextNode(String(c)) : c);
    });
    return el;
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
  function fmtDate(iso) {
    if (!iso) return "";
    return new Intl.DateTimeFormat("en-PH", { timeZone: "Asia/Manila", weekday: "short", month: "long", day: "numeric", year: "numeric" }).format(new Date(iso));
  }

  function supabaseClient() {
    if (client) return client;
    if (!DEPLOY || !DEPLOY.ok || !global.supabase) return null;
    client = global.supabase.createClient(DEPLOY.supabaseUrl, DEPLOY.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
    return client;
  }
  async function session() {
    var c = supabaseClient();
    if (!c) return null;
    var r = await c.auth.getSession();
    return r && r.data ? r.data.session : null;
  }
  async function call(op, method, payload, params) {
    var url = API + "&op=" + encodeURIComponent(op);
    Object.keys(params || {}).forEach(function (k) { url += "&" + encodeURIComponent(k) + "=" + encodeURIComponent(params[k]); });
    var headers = {};
    var s = await session();
    if (s) headers.Authorization = "Bearer " + s.access_token;
    var opts = { method: method || "GET", headers: headers };
    if (method === "POST") { headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(Object.assign({ op: op }, payload || {})); url = API; }
    var r = await fetch(url, opts);
    var data = null;
    try { data = await r.json(); } catch (e) { data = null; }
    if (!r.ok) { var err = new Error((data && data.error) || "Something went wrong. Please try again."); err.status = r.status; err.body = data; throw err; }
    return data || {};
  }
  // Tells Athlevo about a problem only this screen can see. Never waits, never shows anything, once per problem.
  var reported = {};
  function report(kind, state, code) {
    if (reported[kind]) return;
    reported[kind] = true;
    session().then(function (s) {
      var headers = { "Content-Type": "application/json" };
      if (s) headers.Authorization = "Bearer " + s.access_token;
      return fetch(API, { method: "POST", keepalive: true, headers: headers,
        body: JSON.stringify({ op: "report", kind: kind, period: (state && state.period) || null, code: code ? String(code).replace(/[^a-z0-9 _.:-]/gi, " ").slice(0, 80) : "" }) });
    }).catch(function () { reported[kind] = false; });
  }
  function envBanner() {
    if (DEPLOY && !DEPLOY.isProduction) {
      document.body.insertBefore(h("div", { class: "cb-env" }, "STAGING · Whop sandbox · test cards only, no real money"), document.body.firstChild);
    }
  }
  function steps(n) {
    var s = $("cb-steps"); if (!s) return;
    clear(s);
    for (var i = 1; i <= 4; i++) s.appendChild(h("span", { class: i <= n ? "on" : "" }));
  }

  /* ─────────────────────────────── account form ─────────────────────────────── */
  // Facebook, Messenger and Instagram open links in their own browser, where Google refuses to sign people in.
  var IN_APP = /FBAN|FBAV|FB_IAB|Instagram|Messenger|Line\/|TikTok|;\s?wv\)/i.test((global.navigator && global.navigator.userAgent) || "");
  // Where the confirmation email or Google brings someone back: this page, with the option they chose.
  var pickedPeriod = null;
  var MESSENGER = "https://m.me/61574957235305";
  function returnHere() {
    var u = new URL(global.location.href);
    u.hash = "";
    if (pickedPeriod) u.searchParams.set("period", pickedPeriod);
    return u.toString();
  }

  // After sign-up: the confirmation email is on its way. If it does not arrive, it can be sent again from here, to the
  // same account, and the owner hears that someone is stuck.
  var RESEND_WAIT_S = 60;
  function checkEmail(form, address, back) {
    var note = h("p", { class: "cb-note", role: "status", "aria-live": "polite" });
    var again = h("button", { class: "cb-btn cb-btn-ghost", type: "button" });
    var left = 0, timer = null;
    function label() { again.textContent = left > 0 ? "Send the email again (" + left + " s)" : "Send the email again"; again.disabled = left > 0; }
    function wait(seconds) {
      left = seconds; label(); clearInterval(timer);
      timer = setInterval(function () { left--; if (left <= 0 || !again.isConnected) clearInterval(timer); label(); }, 1000);
    }
    again.addEventListener("click", async function () {
      var c = supabaseClient();
      if (!c || again.disabled) return;
      again.disabled = true; note.textContent = "Sending…";
      var error = null;
      try { error = (await c.auth.resend({ type: "signup", email: address, options: { emailRedirectTo: returnHere() } })).error; } catch (e) { error = e || {}; }
      var code = error ? String(error.code || error.status || "no answer") : "asked again";
      report(error ? "signup_email_failed" : "signup_email_again", null, code);
      if (!error) { note.textContent = "Sent again to " + address + ". It can take a minute or two. Use the newest email."; wait(RESEND_WAIT_S); return; }
      note.textContent = /rate_limit|429/.test(code) ? "We can't send another email just yet. Please wait a few minutes, or message us and we'll help you now."
        : "The email could not be sent. Please try again, or message us and we'll help you now.";
      wait(/rate_limit|429/.test(code) ? RESEND_WAIT_S : 5);
    });
    clear(form).appendChild(h("div", null, [
      h("h2", null, "Check your email"),
      h("p", null, ["We sent a confirmation link to ", h("b", null, address), ". Open it on this device, and you'll come straight back here to finish."]),
      h("p", { class: "cb-note" }, "Not there after a minute? Look in Spam and Promotions, and check that the address above is right."),
      again, note,
      h("p", { style: "text-align:center;margin:12px 0" }, h("button", { class: "cb-link", type: "button", onclick: function () { clearInterval(timer); back("signin"); } }, "I've confirmed my email, sign me in")),
      h("p", { style: "text-align:center;margin:12px 0" }, h("button", { class: "cb-link", type: "button", onclick: function () { clearInterval(timer); back("signup"); } }, "Use a different email")),
      h("p", { class: "cb-note", style: "text-align:center" }, ["Still nothing? ", h("a", { href: MESSENGER, target: "_blank", rel: "noopener" }, "Message us"), " and we'll help you now."])
    ]));
    wait(RESEND_WAIT_S);
  }

  function accountForm(main, onDone, intro, startMode) {
    var mode = startMode || "signup";
    var err = h("p", { class: "cb-error", role: "alert" });
    var name = h("input", { type: "text", autocomplete: "name", required: true });
    var email = h("input", { type: "email", autocomplete: "email", required: true });
    var pass = h("input", { type: "password", autocomplete: "new-password", minlength: "8", required: true });
    var nameField = h("label", { class: "cb-field" }, [h("span", null, "Your name"), name]);
    var submit = h("button", { class: "cb-btn", type: "submit" }, "Create my account");
    var toggle = h("button", { class: "cb-link", type: "button" }, "I already have an Athlevo account");
    var googleNote = h("p", { class: "cb-note", style: "text-align:center" }, "Signed up with Google? Open this page in Safari or Chrome to sign in.");
    var google = IN_APP ? null : h("button", { class: "cb-btn cb-btn-ghost", type: "button", style: "margin-top:10px", onclick: async function () {
      var c = supabaseClient();
      if (!c) return;
      err.textContent = "";
      var g = await c.auth.signInWithOAuth({ provider: "google", options: { redirectTo: returnHere(), queryParams: { prompt: "select_account" } } });
      if (g.error) err.textContent = "Google sign-in could not open. Please use your email and password.";
    } }, "Continue with Google");
    function render() {
      googleNote.hidden = !IN_APP || mode === "signup";
      nameField.hidden = mode !== "signup";
      pass.setAttribute("autocomplete", mode === "signup" ? "new-password" : "current-password");
      submit.textContent = mode === "signup" ? "Create my account" : "Sign in";
      toggle.textContent = mode === "signup" ? "I already have an Athlevo account" : "I'm new to Athlevo";
    }
    toggle.addEventListener("click", function () { mode = mode === "signup" ? "signin" : "signup"; err.textContent = ""; render(); });
    function confirmFirst() {
      checkEmail(form, email.value.trim(), function (next) { mode = next; err.textContent = ""; pass.value = ""; clear(form); parts.forEach(function (el) { if (el) form.appendChild(el); }); render(); });
    }
    var parts = [
      h("h2", null, "Your Athlevo account"),
      intro ? h("p", { class: "cb-note" }, intro) : null,
      nameField,
      h("label", { class: "cb-field" }, [h("span", null, "Email"), email]),
      h("label", { class: "cb-field" }, [h("span", null, "Password (at least 8 characters)"), pass]),
      err, submit, google, googleNote, h("p", { class: "cb-note", style: "text-align:center;margin-top:12px" }, toggle)
    ];
    var form = h("form", { class: "cb-card", novalidate: true }, parts);
    form.addEventListener("submit", async function (ev) {
      ev.preventDefault();
      err.textContent = "";
      var c = supabaseClient();
      if (!c) { err.textContent = "Athlevo could not start. Refresh the page."; return; }
      if (!email.value.trim() || pass.value.length < 8 || (mode === "signup" && !name.value.trim())) { err.textContent = "Please fill in every field."; return; }
      submit.disabled = true;
      try {
        var res = mode === "signup"
          ? await c.auth.signUp({ email: email.value.trim(), password: pass.value, options: { data: { full_name: name.value.trim() }, emailRedirectTo: returnHere() } })
          : await c.auth.signInWithPassword({ email: email.value.trim(), password: pass.value });
        if (res.error) throw res.error;
        // An address that already has an account gets no email, so say it instead of asking them to wait for one.
        if (mode === "signup" && res.data.user && Array.isArray(res.data.user.identities) && !res.data.user.identities.length) {
          mode = "signin"; render();
          err.textContent = "You already have an Athlevo account with this email. Sign in" + (IN_APP ? "." : ", or continue with Google if that's how you signed up.");
          return;
        }
        if (!res.data.session) {
          confirmFirst();
          return;
        }
        onDone(res.data.session);
      } catch (e) {
        // They signed up before but never confirmed: the email can be sent again instead of a dead end.
        if (e && (e.code === "email_not_confirmed" || /email not confirmed/i.test(e.message || ""))) { confirmFirst(); return; }
        if (mode === "signup" && e && (/rate_limit/.test(e.code || "") || /confirmation email|rate limit/i.test(e.message || ""))) {
          report("signup_email_failed", null, e.code || e.status || "sign-up");
          clear(err).appendChild(h("span", null, ["We couldn't send your confirmation email just now. Please try again in a few minutes, or ", h("a", { href: MESSENGER, target: "_blank", rel: "noopener" }, "message us"), " and we'll help you now."]));
          return;
        }
        err.textContent = (e && e.message) || "That did not work. Please try again.";
      } finally { submit.disabled = false; }
    });
    render();
    main.appendChild(form);
  }

  /* ─────────────────────────────── trial page ─────────────────────────────── */
  async function trialPage() {
    var main = $("cb-main");
    var params = new URLSearchParams(global.location.search);
    if (/^\/join\/complete\/?$/.test(global.location.pathname)) return directComplete(main, params);
    if (/^\/join\/?$/.test(global.location.pathname)) return directPage(main, params);
    if (/\/trial\/complete\/?$/.test(global.location.pathname)) return params.get("renew") ? renewalComplete(main, params) : trialComplete(main, params);
    // A renewal link for a client who pays manually today (/trial?renew=…), made in Coach Studio.
    if (params.get("renew")) return renewalPage(main, params.get("renew"));
    var code = params.get("invite") || "";
    // The public trial link (/trial) and the app paywall (/trial?offer=coaching&period=monthly): no invitation.
    if (!code && !params.has("invite")) return selfServe(main, params);
    var invite;
    try { invite = await call("invite", "GET", null, { code: code }); }
    catch (e) {
      clear(main).appendChild(h("div", { class: "cb-card" }, [h("h1", null, "This link does not work"), h("p", null, e.message)]));
      return;
    }
    var state = { tier: invite.recommended_tier, period: invite.default_period || "monthly", invite: invite, code: code };
    if (invite.state === "expired" || invite.state === "revoked") {
      clear(main).appendChild(h("div", { class: "cb-card" }, [h("h1", null, invite.state === "expired" ? "This invitation has expired" : "This invitation was withdrawn"), h("p", null, "Message " + invite.coach_name + " for a new link.")]));
      return;
    }
    chooseOffer(main, state);
  }

  async function selfServe(main, params) {
    var offer;
    try { offer = await call("offer", "GET"); }
    catch (e) {
      clear(main).appendChild(h("div", { class: "cb-card" }, [h("h1", null, "Something went wrong"), h("p", null, e.message)]));
      return;
    }
    var periods = offer.offers.map(function (o) { return o.period; });
    var period = periods.indexOf(params.get("period")) >= 0 ? params.get("period") : (offer.default_period || "monthly");
    var state = { tier: "coaching", period: period, code: "", selfServe: true,
      invite: { offers: offer.offers, coach_name: "Athlevo", checkout_enabled: offer.checkout_enabled } };
    var s = await session();
    if (s && offer.trial_state !== "eligible") {
      var why = { already_subscribed: "You already have an Athlevo subscription.", trial_used: "You have already used your free trial. You can restart coaching any time.",
        past_member: "The free trial is for new athletes. You can restart coaching any time.",
        paid_directly: "We already have a payment from you, so please don't pay again. Your coach is setting up your coaching.",
        legacy_account: "Your coaching is managed personally by the Athlevo team, so there is nothing to pay here.", staff: "Coach and admin accounts cannot start a trial." }[offer.trial_state];
      if (offer.trial_state === "trial_used" || offer.trial_state === "past_member") {
        clear(main).appendChild(h("div", { class: "cb-card" }, [h("h1", null, "Athlevo Coaching"), h("p", null, why), h("a", { class: "cb-btn", href: "/join" }, "See coaching options")]));
        return;
      }
      clear(main).appendChild(h("div", { class: "cb-card" }, [h("h1", null, "Athlevo Coaching"), h("p", null, why || "A free trial is not available for this account."),
        h("a", { class: "cb-btn", href: offer.trial_state === "already_subscribed" ? "/subscription" : "/" }, offer.trial_state === "already_subscribed" ? "Open Subscription" : "Back to the app")]));
      return;
    }
    if (s && params.get("period")) review(main, state); else chooseOffer(main, state);
  }

  function cap(x) { return x.charAt(0).toUpperCase() + x.slice(1); }

  // Buying coaching now, without a trial (/join).
  async function directPage(main, params) {
    var offer;
    try { offer = await call("offer", "GET", null, { kind: "direct" }); }
    catch (e) {
      report("offer_failed", null, e.status || "no answer");
      clear(main).appendChild(h("h1", null, "Start Athlevo Coaching"));
      main.appendChild(helpCard({ period: null, invite: { offers: [] } }, true));
      main.appendChild(h("button", { class: "cb-btn cb-btn-ghost", type: "button", onclick: function () { global.location.reload(); } }, "Try again"));
      return;
    }
    var s = await session();
    if (s && offer.purchase_state === "unavailable") {
      // The account could not be checked. Opening a payment page now could charge someone twice, so offer a person instead.
      clear(main).appendChild(h("h1", null, "Start Athlevo Coaching"));
      main.appendChild(helpCard({ period: null, invite: offer }, true));
      return;
    }
    if (s && !offer.eligible) return directBlocked(main, offer.purchase_state);
    var periods = offer.offers.map(function (o) { return o.period; });
    var period = periods.indexOf(params.get("period")) >= 0 ? params.get("period") : (offer.default_period || "monthly");
    var state = { tier: "coaching", period: period, code: "", selfServe: true, direct: true,
      invite: { offers: offer.offers, coach_name: "Athlevo", checkout_enabled: offer.checkout_enabled } };
    // Back from the confirmation email or Google with an option chosen: continue where they left off.
    if (s && offer.checkout_enabled && params.get("period")) review(main, state); else chooseOffer(main, state);
  }
  function directBlocked(main, why) {
    var msg = { already_subscribed: "You already have an Athlevo subscription, so there is nothing more to pay here.",
      legacy_account: "Your coaching is managed personally by the Athlevo team, so there is nothing to pay here. Message your coach if you want to change it.",
      private_offer: "Your coach made you a personal offer. Open the link they sent you to continue.",
      paid_directly: "We already have a payment from you, so please don't pay again. Your coach is setting up your coaching.",
      staff: "Coach and admin accounts cannot buy coaching." }[why];
    var sub = why === "already_subscribed";
    clear(main).appendChild(h("div", { class: "cb-card" }, [h("h1", null, "Athlevo Coaching"), h("p", null, msg || "Coaching cannot be started from this account right now. Message your coach."),
      h("a", { class: "cb-btn", href: sub ? "/subscription" : "/" }, sub ? "Open Subscription" : "Back to the app"),
      sub || why === "staff" ? null : h("a", { class: "cb-btn cb-btn-ghost", style: "margin-top:10px", href: MESSENGER, target: "_blank", rel: "noopener" }, "Message us")]));
  }

  // Card payment is the one way to pay here (owner decision, 2026-12-29). When it does not work, a person helps.
  // For someone signed in, Whop is asked first whether a card charge exists: nobody is told to pay again while one may.
  function helpCard(state, failed) {
    var card = h("div", { class: "cb-card", "aria-live": "polite" });
    // Paying by card again waits for the same answer.
    function cardAgain(open) { document.querySelectorAll(".cb-retry").forEach(function (b) { b.style.display = open ? "" : "none"; }); }
    async function fill() {
      setTimeout(function () { if (found !== "clear") cardAgain(false); });   // the button may be added just after this card
      clear(card).appendChild(h("p", { class: "cb-note" }, "Checking that your card was not charged. Please don't pay again yet…"));
      var found = null, s = await session();
      if (!s) found = "clear";
      if (s) { try { found = (await call("charge_state", "GET")).state; } catch (e) { found = "unknown"; } }
      cardAgain(found === "clear");
      clear(card);
      (found === "clear" ? helpOffer(state, failed, s) : chargeNotice(found, fill)).forEach(function (el) { if (el) card.appendChild(el); });
    }
    fill();
    return card;
  }
  function helpOffer(state, failed, s) {
    var email = s && s.user && s.user.email;
    return [
      h("h2", null, failed === true ? "Card payment could not open" : "Need help paying?"),
      s ? h("p", null, [h("b", null, "Your card was not charged."), " You can try again with the same card or another one."])
        : h("p", null, failed ? "You can try again. If you already paid, don't pay again: message us." : "Card payment on this page is not available right now."),
      h("p", null, "Message us and we'll help you start today."),
      email ? h("p", { class: "cb-note" }, ["Your account is ready: ", h("b", null, email), ". You don't need to register again."]) : null,
      h("a", { class: "cb-btn cb-btn-ghost", href: MESSENGER, target: "_blank", rel: "noopener", onclick: function () { if (s) report("help_requested", state); } }, "Message us")
    ];
  }
  // A charge exists or cannot be ruled out: nobody is asked for a second payment.
  function chargeNotice(found, again) {
    var paid = found === "paid" || found === "subscribed";
    var text = {
      subscribed: "Your coaching is already set up, so there is nothing more to pay.",
      paid: "Your card payment went through. We're activating your coaching now, and your coach has been told.",
      pending: "Your card payment is still being processed, or your bank is waiting for you to confirm it. This can take up to 15 minutes. Check again before paying another way."
    }[found] || "We couldn't confirm whether your card was charged. Message us and we'll check before you pay another way.";
    return [
      h("h2", null, "Please don't pay again" + (paid ? "" : " yet")),
      h("p", null, text),
      found === "subscribed" ? h("a", { class: "cb-btn", href: "/subscription" }, "Open Subscription") : null,
      paid ? null : h("button", { class: "cb-btn", type: "button", onclick: again }, "Check again"),
      found === "subscribed" ? null : h("a", { class: "cb-btn cb-btn-ghost", style: "margin-top:10px", href: MESSENGER, target: "_blank", rel: "noopener" }, "Message us")
    ];
  }

  // Under the card form: help for a card that keeps failing, and a stop for someone who already paid.
  function otherWays(state, onLeave) {
    var box = h("div", { class: "cb-card" });
    box.appendChild(h("h2", null, "Card not working?"));
    box.appendChild(h("p", { class: "cb-note" }, "Try another card above. Credit and debit cards work if your bank allows online payments. Still stuck? Message us and we'll help you."));
    box.appendChild(h("button", { class: "cb-btn cb-btn-ghost", type: "button", onclick: function () {
      // The card form goes away first, and Whop is asked about a charge, so nobody is helped into paying twice.
      onLeave("Get help paying", function () { return [helpCard(state, false)]; });
    } }, "Get help"));
    box.appendChild(h("p", { style: "text-align:center;margin:12px 0 0" }, h("button", { class: "cb-link", type: "button", onclick: function () {
      report("gcash_claimed", state);
      onLeave("Thank you, please don't pay again", function () { return [h("div", { class: "cb-card" }, [
        h("p", null, "We'll check your payment and activate your coaching. Send us a photo of the receipt on Messenger so we can find it quickly."),
        h("a", { class: "cb-btn", href: MESSENGER, target: "_blank", rel: "noopener" }, "Send the receipt")])]; });
    } }, "I already paid Athlevo")));
    return box;
  }

  // Paid coaching (/join) and the free trial (/trial) look alike, so every step says first which one this is and what is paid today.
  // With no tax quoted (d.tax_phrase is empty) the total is the price, and d.tax_note says taxes may be added.
  function taxIncluded(d, open, close) { return open + (d.tax_phrase ? "tax included" : "plus any applicable taxes") + (close || ""); }
  function taxRow(d, label, value) { return d.tax_display ? h(label ? "dt" : "dd", null, label || value) : null; }
  function priceText(d) { return d.tax_phrase ? d.price_display + " plus " + d.tax_phrase + ", " + d.total_display + " in total" : d.price_display + ", plus any applicable taxes"; }
  function formNote(d) { return d.tax_phrase ? " Whop's form may show the price before tax." : ""; }
  function kindBanner(state, d) {
    return state.direct
      ? h("div", { class: "cb-kind cb-kind-paid" }, [h("b", null, "Paid coaching: you pay today"), h("span", null, d.total_display + " today" + taxIncluded(d, ", ") + ". There is no free trial on this page.")])
      : h("div", { class: "cb-kind cb-kind-trial" }, [h("b", null, "Free trial: ₱0 today"), h("span", null, "First charge " + d.first_billing_date_display + ": " + d.total_display + taxIncluded(d, ", ") + ", unless you cancel before then.")]);
  }
  // How the subscription renews and stops, before anyone creates an account.
  function howItWorks(d) {
    return h("div", { class: "cb-card" }, [
      h("h2", null, "How your subscription works"),
      h("ul", { class: "cb-list" }, [
        h("li", null, "You pay " + d.total_display + " today" + taxIncluded(d, ", ") + "."),
        h("li", null, "It renews by itself: the same amount is charged to your card " + d.period_phrase + ", next on " + d.next_billing_date_display + "."),
        h("li", null, "Cancel any time in the Athlevo app: open Subscription and tap Cancel subscription. No more charges after that, and your coaching continues until the end of the period you paid for.")
      ])
    ]);
  }
  function disclosureOf(state) {
    return (state.invite.offers.filter(function (o) { return o.period === state.period; })[0] || state.invite.offers[0]).disclosure;
  }
  // Free trial or paid coaching, side by side at the top of the page, for the billing period chosen here. Which one is
  // open is always marked. A personal invitation has no other page.
  function startSwitch(state) {
    if (!state.selfServe) return null;
    var total = disclosureOf(state).total_display, q = encodeURIComponent(state.period);
    function side(on, label, line, href) {
      var inner = [h("b", null, label), h("span", null, line)];
      return on ? h("span", { class: "cb-side is-on", "aria-current": "page" }, inner) : h("a", { class: "cb-side", href: href }, inner);
    }
    return h("nav", { class: "cb-switch", "aria-label": "How do you want to start?" }, [
      side(!state.direct, "Free trial", "₱0 today", "/trial?offer=coaching&period=" + q),
      side(state.direct, "Paid coaching", total + " today", "/join?period=" + q)
    ]);
  }
  // Remembered on this device, so the app's offer page opens with the same choice if sign-up is interrupted
  // (js/coachingPaywall.js).
  function rememberChoice(state) {
    if (!state.selfServe) return;
    try { global.localStorage.setItem("athlevo_offer_choice", JSON.stringify({ kind: state.direct ? "paid" : "trial", period: state.period, at: Date.now() })); } catch (e) { /* only a convenience */ }
  }
  function forgetChoice() { try { global.localStorage.removeItem("athlevo_offer_choice"); } catch (e) { /* only a convenience */ } }

  async function chooseOffer(main, state) {
    steps(1);
    var inv = state.invite;
    clear(main);
    var d0 = (inv.offers[0] && inv.offers[0].disclosure) || {};
    var trialLabel = d0.trial_label || "7 days";
    if (state.direct) {
      main.appendChild(h("h1", null, "Start Athlevo Coaching"));
      main.appendChild(h("p", { class: "cb-sub" }, "Train with an Athlevo coach. Your coaching starts as soon as you pay, and you can cancel any time."));
    } else {
    main.appendChild(h("h1", null, (inv.invitee_first_name ? inv.invitee_first_name + ", your" : "Your") + " " + trialLabel.replace(" days", "-day").replace(" day", "-day") + " free trial"));
    main.appendChild(h("p", { class: "cb-sub" }, (state.selfServe ? "Train with an Athlevo coach." : inv.coach_name + " invited you to train with Athlevo.") + " You pay nothing for " + trialLabel + " and can cancel any time."));
    }
    var sides = h("div");
    main.appendChild(sides);
    var banner = h("div", { "aria-live": "polite" });
    var how = h("div");
    var next = h("button", { class: "cb-btn", type: "button" });
    function showChoice() {
      var d = disclosureOf(state);
      clear(banner).appendChild(kindBanner(state, d));
      clear(sides); var both = startSwitch(state); if (both) sides.appendChild(both);
      rememberChoice(state);
      clear(how);
      if (state.direct) how.appendChild(howItWorks(d));
      next.textContent = state.direct ? "Continue to pay " + d.total_display + " today" : "Continue with the free trial";
    }
    showChoice();
    // Card payment closed: nothing is paid on this page today, so it does not say so.
    if (!state.direct || inv.checkout_enabled) main.appendChild(banner);
    if (d0.test_cycle) main.appendChild(h("p", { class: "cb-note" }, state.direct ? "Staging test: shortened billing period." : "Staging test: shortened trial and billing period."));
    var service = inv.offers[0];
    var several = inv.offers.length > 1;
    main.appendChild(h("div", { class: "cb-card" }, [
      h("h2", null, service.name),
      h("p", { class: "cb-note", style: "margin:0" }, service.tagline),
      h("ul", { class: "cb-list" }, service.includes.map(function (x) { return h("li", null, x); }))
    ]));
    if (several) main.appendChild(h("h2", { id: "cb-billing-title" }, state.direct ? "Choose how you pay" : "Choose how you pay after the trial"));
    var list = h("div", several ? { role: "radiogroup", "aria-labelledby": "cb-billing-title" } : { role: "group", "aria-label": "Price" });
    inv.offers.forEach(function (o) {
      var input = h("input", { type: "radio", name: "period", value: o.period });
      if (o.period === state.period) input.checked = true;
      input.addEventListener("change", function () { state.period = o.period; showChoice(); });
      list.appendChild(h("label", { class: "cb-offer" }, [input, h("div", { class: "cb-card" }, [
        h("div", { class: "cb-offer-head" }, [h("h3", { class: "cb-period" }, o.periodLabel), h("div", { class: "cb-price" }, [o.display, h("small", null, o.per)])]),
        o.disclosure.tax_phrase || !state.direct ? h("p", { class: "cb-note", style: "margin:2px 0 0" }, o.disclosure.tax_phrase ? "Plus " + o.disclosure.tax_phrase + ": " + o.disclosure.total_display + o.per + " in total" + (state.direct ? "" : ", after the free trial") : "After the free trial") : null
      ])]));
    });
    main.appendChild(list);
    if (several) main.appendChild(h("p", { class: "cb-note", style: "margin:0 0 14px" }, "The coaching is the same whichever you choose." + (disclosureOf(state).tax_note ? " " + disclosureOf(state).tax_note : "")));
    if (state.direct && !inv.checkout_enabled) {
      // Card payment is closed: say how to start today, never lead someone to a payment page that cannot open.
      main.appendChild(helpCard(state, false));
      return;
    }
    next.addEventListener("click", async function () {
      var s = await session();
      if (s) review(main, state); else account(main, state);
    });
    main.appendChild(how);
    main.appendChild(next);
    if (!inv.checkout_enabled) main.appendChild(h("p", { class: "cb-note", style: "margin-top:10px" }, state.selfServe ? "Sign-up opens soon." : "Sign-up opens soon. Your coach will tell you when."));
  }

  function account(main, state) {
    steps(2);
    if (state.selfServe) pickedPeriod = state.period;
    clear(main);
    main.appendChild(h("h1", null, "Create your account"));
    main.appendChild(h("p", { class: "cb-sub" }, "This is your Athlevo app login. Your training plan and your coach live here."));
    main.appendChild(kindBanner(state, disclosureOf(state)));
    accountForm(main, async function () {
      // Someone who already has coaching learns it here, not after reading the terms.
      if (state.direct) {
        try { var o = await call("offer", "GET", null, { kind: "direct" }); if (!o.eligible) return directBlocked(main, o.purchase_state); }
        catch (e) { /* the server checks again before the payment page opens */ }
      }
      review(main, state);
    });
    main.appendChild(h("button", { class: "cb-link", type: "button", onclick: function () { chooseOffer(main, state); } }, "Back"));
  }

  function review(main, state) {
    steps(3);
    var offer = state.invite.offers.filter(function (o) { return o.tier === state.tier && o.period === state.period; })[0];
    var d = offer.disclosure;
    rememberChoice(state);
    clear(main);
    main.appendChild(h("h1", null, state.direct ? "Before you pay" : "Before you start"));
    main.appendChild(h("p", { class: "cb-sub" }, "Please read how your subscription works."));
    var both = startSwitch(state); if (both) main.appendChild(both);
    main.appendChild(kindBanner(state, d));
    main.appendChild(h("div", { class: "cb-card" }, [
      h("dl", { class: "cb-key" }, [
        h("dt", null, "Coaching"), h("dd", null, offer.name),
        h("dt", null, "Price"), h("dd", null, d.price_display),
        taxRow(d, "Tax"), taxRow(d, "", d.tax_display),
        h("dt", null, "Total charge"), h("dd", null, h("b", null, d.total_display + d.per)),
        h("dt", null, "Due today"), h("dd", null, state.direct ? h("b", null, d.due_today_display) : "₱0"),
        state.direct ? null : h("dt", null, "Free trial"), state.direct ? null : h("dd", null, (d.trial_label || "7 days") + ", starting today"),
        h("dt", null, state.direct ? "Next charge" : "First charge"), h("dd", null, state.direct ? d.next_billing_date_display : d.first_billing_date_display),
        h("dt", null, "Then"), h("dd", null, cap(d.period_phrase || "every 30 days") + ", until you cancel")
      ]),
      h("ul", { class: "cb-terms" }, d.terms.map(function (t) { return h("li", null, t); }))
    ]));
    var agree = h("input", { type: "checkbox", id: "cb-agree" });
    var go = h("button", { class: "cb-btn", type: "button", disabled: true }, state.direct ? "Continue to pay " + d.total_display + " today" : "Start my free trial, ₱0 today");
    var err = h("p", { class: "cb-error", role: "alert" });
    agree.addEventListener("change", function () { go.disabled = !agree.checked; });
    main.appendChild(h("label", { class: "cb-check", for: "cb-agree" }, [agree, h("span", null, state.direct
      ? "I understand that " + d.total_display + taxIncluded(d, " (", ")") + " is charged today and automatically " + (d.period_phrase || "every 30 days") + " after that, starting " + d.next_billing_date_display + ", until I cancel."
      : "I understand that " + d.total_display + taxIncluded(d, " (", ")") + " will be charged automatically on " + d.first_billing_date_display + " and " + (d.period_phrase || "every 30 days") + " after that, unless I cancel before then.")]));
    main.appendChild(err);
    main.appendChild(go);
    main.appendChild(h("p", { style: "text-align:center" }, h("button", { class: "cb-link", type: "button", onclick: function () { chooseOffer(main, state); } }, state.invite.offers.length > 1 ? "Change how you pay" : "Back")));
    go.addEventListener("click", async function () {
      err.textContent = ""; go.disabled = true;
      try {
        var r = await call("start", "POST", state.direct
          ? { kind: "direct", period: state.period, accepted_terms: true }
          : state.selfServe
          ? { tier: "coaching", period: state.period, accepted_terms: true }
          : { code: state.code, tier: state.tier, period: state.period, accepted_terms: true });
        checkout(main, state, r);
      } catch (e) {
        if (e.status === 401) { account(main, state); return; }
        if (e.status === undefined) report("start_failed", state, "no answer from athlevo.org");
        if (state.direct && (e.status === undefined || e.status >= 500)) {
          var old = $("cb-help"); if (old) old.remove();
          var card = helpCard(state, true); card.id = "cb-help";
          go.parentNode.insertBefore(card, go);
          go.textContent = "Try card payment again"; go.classList.add("cb-retry");
          go.disabled = !agree.checked;
          return;
        }
        err.textContent = e.message;
        if (state.direct && e.body && ["already_subscribed", "legacy_account", "private_offer", "paid_directly", "staff"].indexOf(e.body.state) >= 0) return directBlocked(main, e.body.state);
        go.disabled = !agree.checked;
      }
    });
  }

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      if (global.WhopElements) return resolve();
      var s = document.createElement("script");
      s.src = src; s.async = true; s.setAttribute("data-whop-elements", "");
      // A connection that hangs gives neither answer, so the wait has an end.
      var timer = setTimeout(function () { s.onerror(); }, LOAD_WAIT_MS);
      s.onload = function () { clearTimeout(timer); resolve(); };
      s.onerror = function () { clearTimeout(timer); s.remove(); reject(new Error("The payment form could not load. Nothing was charged. Check your connection, then refresh to try again.")); };
      document.head.appendChild(s);
    });
  }

  async function checkout(main, state, start) {
    steps(4);
    clear(main);
    main.appendChild(h("h1", null, state.direct ? "Pay for your coaching" : "Save your card for after the free trial"));
    main.appendChild(kindBanner(state, start.disclosure));
    main.appendChild(h("p", { class: "cb-sub" }, state.direct
      ? start.disclosure.total_display + " today" + (start.disclosure.tax_phrase ? " (" + start.disclosure.price_display + " plus " + start.disclosure.tax_phrase + ")" : ", plus any applicable taxes") + ", then the same amount " + start.disclosure.period_phrase + " from " + start.disclosure.next_billing_date_display + "." + formNote(start.disclosure) + " Your card is entered on Whop's secure form below; Athlevo never sees it."
      : "₱0 today. From " + start.disclosure.first_billing_date_display + ": " + priceText(start.disclosure) + "." + formNote(start.disclosure) + " Your card is entered on Whop's secure form below; Athlevo never sees it."));
    if (!state.direct) main.appendChild(h("p", { class: "cb-note" }, "Apple Pay and Google Pay ask you to confirm. That saves your card for later: nothing is paid today."));
    var box = h("div", { id: "cb-checkout", class: "cb-card" }, h("p", { class: "cb-note" }, "Loading the secure payment form…"));
    main.appendChild(box);
    var err = h("p", { class: "cb-error", role: "alert" });
    main.appendChild(err);
    var handle = null, over = false, timer = null, watch = null;
    function stop() {
      if (over) return false;
      over = true;
      clearTimeout(timer); clearInterval(watch);
      document.removeEventListener("visibilitychange", onVisible);
      return true;
    }
    function leave(title, content) {
      if (!stop()) return;
      try { if (handle) handle.destroy(); } catch (e) { /* the page below replaces the form anyway */ }
      clear(main).appendChild(h("h1", null, title));
      content().forEach(function (c) { main.appendChild(c); });   // only now: the form is gone, so no new charge can start
      main.appendChild(h("button", { class: "cb-link cb-retry", type: "button", onclick: function () { review(main, state); } }, "Back to card payment"));
    }
    function formFailed(code) {
      report("form_failed", state, code);
      if (!state.direct || over) return;
      leave("Pay for your coaching", function () { return [helpCard(state, true)]; });
    }
    // Someone who pays another way while this form is open (directly, or in a second tab) must not pay here too.
    async function recheck() {
      if (over) return;
      var o;
      try { o = await call("offer", "GET", null, state.direct ? { kind: "direct" } : null); } catch (e) { return; }
      if (over) return;
      var now = state.direct ? o.purchase_state : o.trial_state;
      if (now === "already_subscribed") { stop(); global.location.href = start.return_url; }
      else if (now === "legacy_account" || now === "paid_directly") {
        stop();
        try { if (handle) handle.destroy(); } catch (e) { /* replaced below */ }
        directBlocked(main, "paid_directly");
      }
    }
    function onVisible() { if (!document.hidden) recheck(); }
    try {
      await loadScript(WHOP_ELEMENTS);
      clear(box);
      var whop = global.WhopElements(start.payments_environment === "sandbox" ? { environment: "sandbox" } : {});
      handle = whop.checkout.create({
        checkoutConfiguration: start.checkout_configuration_id,
        returnUrl: start.return_url,
        onComplete: function () { stop(); global.location.href = start.return_url; }
      });
      handle.create("checkout", { onError: function (e) { formFailed((e && (e.code || e.message)) || "form error"); } }).mount("#cb-checkout");
      // Whop says nothing when its frame never arrives (a blocker, a dead connection).
      timer = setTimeout(function () { if (!over && !box.querySelector("iframe")) formFailed("no form after " + LOAD_WAIT_MS / 1000 + " s"); }, LOAD_WAIT_MS);
      if (state.direct) main.appendChild(otherWays(state, leave));
      if (state.selfServe) {
        watch = setInterval(function () { if (!document.hidden) recheck(); }, RECHECK_MS);
        document.addEventListener("visibilitychange", onVisible);
      }
    } catch (e) {
      if (state.direct) return formFailed((e && e.message) || "script");
      report("form_failed", state, (e && e.message) || "script");
      err.textContent = (e && e.message) || "The payment form could not load. Refresh to try again.";
    }
  }

  // What the finished checkout really was decides the page, not the address: someone who paid in a second tab must not
  // read that they are on a free trial, and a free trial must never look like a payment.
  function started(card, sub) {
    clear(card); forgetChoice();
    if (sub.in_trial) {
      card.appendChild(h("h1", null, "Your free trial has started"));
      card.appendChild(h("div", { class: "cb-kind cb-kind-trial" }, [h("b", null, "You paid ₱0 today"), h("span", null, "Your card is saved. This was not a payment.")]));
      card.appendChild(h("dl", { class: "cb-key" }, [
        h("dt", null, "Coaching"), h("dd", null, sub.tier_name),
        h("dt", null, "Trial ends"), h("dd", null, fmtDate(sub.trial_ends_at)),
        h("dt", null, "First charge"), h("dd", null, sub.next_billing_at ? fmtDate(sub.next_billing_at) + " · " + sub.total_display + (sub.tax_display ? " including tax" : "") : "None (cancelled)")
      ]));
      card.appendChild(h("p", null, "Your coach has been notified and is preparing your first week. We'll email you at least 48 hours before your first charge."));
      card.appendChild(h("a", { class: "cb-btn", href: "/" }, "Open the Athlevo app"));
      card.appendChild(h("p", { class: "cb-note", style: "text-align:center" }, h("a", { href: "/subscription" }, "Manage your subscription")));
      return;
    }
    card.appendChild(h("h1", null, "Payment received. Your coaching has started"));
    card.appendChild(h("div", { class: "cb-kind cb-kind-paid" }, [h("b", null, "Paid today: " + sub.total_display + (sub.tax_display ? " including tax" : "")), h("span", null, (sub.tax_display ? "" : "Any tax that applied is on your receipt. ") + "Your paid coaching is active. This was not a free trial, and there is nothing more to pay now.")]));
    card.appendChild(h("dl", { class: "cb-key" }, [
      h("dt", null, "Coaching"), h("dd", null, sub.tier_name),
      h("dt", null, "Price"), h("dd", null, sub.total_display + sub.per + (sub.tax_display ? " including tax" : "")),
      sub.next_billing_at ? h("dt", null, "Next charge") : null, sub.next_billing_at ? h("dd", null, fmtDate(sub.next_billing_at)) : null
    ]));
    card.appendChild(h("p", null, "Thank you. Your coach has been notified and is preparing your first week. Whop emails your receipt."));
    card.appendChild(h("a", { class: "cb-btn", href: "/" }, "Open the Athlevo app"));
    card.appendChild(h("p", { class: "cb-note", style: "text-align:center" }, h("a", { href: "/subscription" }, "Manage your subscription")));
  }

  async function trialComplete(main, params) {
    steps(4);
    var status = params.get("status");
    clear(main);
    if (status === "failed" || status === "canceled") {
      main.appendChild(h("div", { class: "cb-card" }, [h("h1", null, "Your payment method was not saved"), h("p", null, "Nothing was charged. Go back to the app or your invitation link to try again, or message us.")]));
      return;
    }
    var card = h("div", { class: "cb-card" }, [h("h1", null, "Setting up your trial…"), h("p", { class: "cb-note" }, "This takes a few seconds.")]);
    main.appendChild(card);
    var s = await session();
    if (!s) { clear(card).appendChild(h("p", null, "Sign in to the Athlevo app with the account you just created to see your trial.")); return; }
    for (var i = 0; i < 20; i++) {
      try {
        var r = await call("status", "GET");
        var sub = r.subscription;
        if (sub && sub.live && sub.status !== "past_due") {
          started(card, sub);
          return;
        }
      } catch (e) { /* keep waiting */ }
      await new Promise(function (r) { setTimeout(r, 1500); });
    }
    report("not_activated", null, "free trial");
    clear(card).appendChild(h("p", null, "Your trial is being confirmed. You'll see it in the app within a few minutes. If it does not appear, message your coach."));
  }

  async function directComplete(main, params) {
    steps(4);
    var status = params.get("status");
    clear(main);
    if (status === "failed" || status === "canceled") {
      if (status === "failed") report("payment_failed", null, "returned from the bank page as failed");
      main.appendChild(h("div", { class: "cb-card" }, [h("h1", null, "Your payment did not go through"), h("p", null, "Your coaching has not started. You can try again with the same or another card."), h("a", { class: "cb-btn cb-retry", href: "/join" }, "Try a card again")]));
      main.appendChild(helpCard({ period: null, invite: { offers: [] } }, "declined"));
      return;
    }
    var card = h("div", { class: "cb-card" }, [h("h1", null, "Confirming your payment…"), h("p", { class: "cb-note" }, "This takes a few seconds. Please don't pay again.")]);
    main.appendChild(card);
    var s = await session();
    if (!s) { clear(card).appendChild(h("p", null, "Sign in to the Athlevo app with the account you used to see your coaching.")); return; }
    for (var i = 0; i < 20; i++) {
      try {
        var r = await call("status", "GET");
        var sub = r.subscription;
        if (sub && sub.live && sub.status !== "past_due") {
          started(card, sub);
          return;
        }
      } catch (e) { /* keep waiting */ }
      await new Promise(function (r) { setTimeout(r, 1500); });
    }
    report("not_activated", null, "direct purchase");
    clear(card).appendChild(h("p", null, "Your payment is being confirmed. You'll see your coaching in the app within a few minutes. Please don't pay again: if it does not appear, message your coach."));
  }

  /* ─────────────────────────────── renewal (manual clients) ─────────────────────────────── */
  async function renewalPage(main, ref) {
    steps(1);
    var s = await session();
    if (!s) {
      clear(main);
      main.appendChild(h("h1", null, "Renew your Athlevo coaching"));
      main.appendChild(h("p", { class: "cb-sub" }, "Sign in with your Athlevo account to continue."));
      accountForm(main, function () { renewalPage(main, ref); }, null, "signin");
      return;
    }
    var r;
    try { r = await call("renewal", "GET", null, { ref: ref }); }
    catch (e) {
      clear(main).appendChild(h("div", { class: "cb-card" }, [h("h1", null, "This link does not work"), h("p", null, e.message)]));
      return;
    }
    var d = r.disclosure;
    clear(main);
    if (r.state !== "open") {
      var msg = { authorized: "Your automatic renewal is set up. Your first charge is on " + d.first_billing_date_display + ".",
        paid: "Your renewal is paid and your coaching is billed automatically now.",
        withdrawn: "This renewal was withdrawn. Message your coach for a new link." }[r.state];
      main.appendChild(h("div", { class: "cb-card" }, [h("h1", null, "Athlevo Coaching renewal"), h("p", null, msg), h("a", { class: "cb-btn", href: "/" }, "Open the Athlevo app")]));
      return;
    }
    steps(3);
    var chosen = r.choices ? (r.selected_period || "monthly") : null;
    main.appendChild(h("h1", null, d.title || "Renew your coaching"));
    main.appendChild(h("p", { class: "cb-sub" }, r.choices ? "Choose how you pay. Billed automatically through Whop." : d.after_trial ? "Billed automatically through Whop." : "Your agreed price, billed automatically through Whop."));
    if (d.test_cycle) main.appendChild(h("p", { class: "cb-note" }, "Staging test: shortened billing period."));
    var PERIOD_NAME = { weekly: "Weekly", monthly: "Monthly", quarterly: "Every 3 months" };
    if (r.choices) {
      main.appendChild(h("h2", { id: "cb-billing-title" }, "Choose how you pay"));
      var group = h("div", { role: "radiogroup", "aria-labelledby": "cb-billing-title" });
      r.choices.forEach(function (c) {
        var input = h("input", { type: "radio", name: "period", value: c.period });
        if (c.period === chosen) input.checked = true;
        input.addEventListener("change", function () { chosen = c.period; d = c.disclosure; renderTerms(); });
        group.appendChild(h("label", { class: "cb-offer" }, [input, h("div", { class: "cb-card" }, [
          h("div", { class: "cb-offer-head" }, [h("h3", { class: "cb-period" }, PERIOD_NAME[c.period]), h("div", { class: "cb-price" }, [c.disclosure.price_display.replace(c.disclosure.per, ""), h("small", null, c.disclosure.per)])]),
          c.disclosure.tax_phrase ? h("p", { class: "cb-note", style: "margin:2px 0 0" }, "Plus " + c.disclosure.tax_phrase + ": " + c.disclosure.total_display + c.disclosure.per + " in total") : null
        ])]));
        if (c.period === chosen) d = c.disclosure;
      });
      main.appendChild(group);
      main.appendChild(h("p", { class: "cb-note", style: "margin:0 0 14px" }, "The coaching is the same whichever you choose." + (d.tax_note ? " " + d.tax_note : "")));
    }
    var termsBox = h("div");
    var agreeText = h("span");
    main.appendChild(termsBox);
    function renderTerms() {
      clear(termsBox).appendChild(h("div", { class: "cb-card" }, [
        h("dl", { class: "cb-key" }, [
          h("dt", null, "Coaching"), h("dd", null, d.tier_name),
          h("dt", null, "Price"), h("dd", null, d.price_display),
          taxRow(d, "Tax"), taxRow(d, "", d.tax_display),
          h("dt", null, "Total charge"), h("dd", null, h("b", null, d.total_display + d.per)),
          d.paid_until_display ? h("dt", null, d.paid_until_label || "Paid until") : null, d.paid_until_display ? h("dd", null, d.paid_until_display) : null,
          h("dt", null, "Due today"), h("dd", null, d.due_today_display || "₱0"),
          h("dt", null, "First charge"), h("dd", null, d.first_billing_date_display),
          h("dt", null, "Then"), h("dd", null, cap(d.period_phrase || "every 30 days") + ", until you cancel")
        ]),
        h("ul", { class: "cb-terms" }, d.terms.map(function (t) { return h("li", null, t); }))
      ]));
      agreeText.textContent = "I understand that " + d.total_display + taxIncluded(d, " (", ")") + " will be charged automatically on " + d.first_billing_date_display + " and " + (d.period_phrase || "every 30 days") + " after that, unless I cancel before then.";
    }
    renderTerms();
    if (!r.checkout_enabled) { main.appendChild(h("p", { class: "cb-note" }, "Automatic billing opens soon. Your coach will let you know.")); return; }
    var agree = h("input", { type: "checkbox", id: "cb-agree" });
    var go = h("button", { class: "cb-btn", type: "button", disabled: true }, d.after_trial ? "Set up automatic billing" : "Set up automatic renewal");
    var err = h("p", { class: "cb-error", role: "alert" });
    agree.addEventListener("change", function () { go.disabled = !agree.checked; });
    main.appendChild(h("label", { class: "cb-check", for: "cb-agree" }, [agree, agreeText]));
    main.appendChild(err);
    main.appendChild(go);
    go.addEventListener("click", async function () {
      err.textContent = ""; go.disabled = true;
      try {
        var st = await call("renewal_start", "POST", chosen ? { ref: ref, accepted_terms: true, period: chosen } : { ref: ref, accepted_terms: true });
        renewalCheckout(main, st);
      } catch (e) { err.textContent = e.message; go.disabled = !agree.checked; }
    });
  }

  async function renewalCheckout(main, start) {
    steps(4);
    clear(main);
    var d = start.disclosure;
    main.appendChild(h("h1", null, d.after_trial ? "Authorize automatic billing" : "Authorize your renewal"));
    main.appendChild(h("p", { class: "cb-sub" }, (d.due_today_cents ? d.total_display + " today, then " : "₱0 today. From " + d.first_billing_date_display + ": ") + priceText(d) + "." + formNote(d) + " Your card is entered on Whop's secure form below; Athlevo never sees it."));
    var box = h("div", { id: "cb-checkout", class: "cb-card" }, h("p", { class: "cb-note" }, "Loading the secure payment form…"));
    main.appendChild(box);
    var err = h("p", { class: "cb-error", role: "alert" });
    main.appendChild(err);
    try {
      await loadScript(WHOP_ELEMENTS);
      clear(box);
      var whop = global.WhopElements(start.payments_environment === "sandbox" ? { environment: "sandbox" } : {});
      var handle = whop.checkout.create({
        checkoutConfiguration: start.checkout_configuration_id,
        returnUrl: start.return_url,
        onComplete: function () { global.location.href = start.return_url; }
      });
      handle.create("checkout").mount("#cb-checkout");
    } catch (e) {
      err.textContent = (e && e.message) || "The payment form could not load. Refresh to try again.";
    }
  }

  async function renewalComplete(main, params) {
    steps(4);
    clear(main);
    if (params.get("status") === "failed" || params.get("status") === "canceled") {
      main.appendChild(h("div", { class: "cb-card" }, [h("h1", null, "Your renewal was not set up"), h("p", null, "Nothing was charged. Open your renewal link again to retry, or message your coach.")]));
      return;
    }
    var card = h("div", { class: "cb-card" }, [h("h1", null, "Setting up your renewal…"), h("p", { class: "cb-note" }, "This takes a few seconds.")]);
    main.appendChild(card);
    for (var i = 0; i < 20; i++) {
      try {
        var r = await call("renewal", "GET", null, { ref: params.get("renew") });
        if (r.state === "authorized" || r.state === "paid") {
          clear(card);
          card.appendChild(h("h1", null, "Automatic renewal is set up"));
          card.appendChild(h("dl", { class: "cb-key" }, [
            h("dt", null, "Coaching"), h("dd", null, r.disclosure.tier_name),
            h("dt", null, "First charge"), h("dd", null, r.disclosure.first_billing_date_display + " · " + r.disclosure.total_display + (r.disclosure.tax_phrase ? " including tax" : ""))
          ]));
          card.appendChild(h("p", null, "Nothing changes before then: your current coaching continues as agreed."));
          card.appendChild(h("a", { class: "cb-btn", href: "/" }, "Open the Athlevo app"));
          return;
        }
      } catch (e) { /* keep waiting */ }
      await new Promise(function (r) { setTimeout(r, 1500); });
    }
    clear(card).appendChild(h("p", null, "Your renewal is being confirmed. If your coach does not see it within a few minutes, message them."));
  }

  /* ─────────────────────────────── subscription page ─────────────────────────────── */
  async function subscriptionPage() {
    var main = $("cb-main");
    var s = await session();
    if (!s) {
      clear(main);
      main.appendChild(h("h1", null, "Subscription"));
      accountForm(main, function () { subscriptionPage(); }, "Sign in to see your subscription.");
      main.querySelector(".cb-link").click(); // sign-in mode
      return;
    }
    clear(main).appendChild(h("p", { class: "cb-note" }, "Loading…"));
    var r;
    try { r = await call("status", "GET"); }
    catch (e) { clear(main).appendChild(h("div", { class: "cb-alert cb-alert-bad" }, e.message)); return; }
    clear(main);
    main.appendChild(h("h1", null, "Subscription"));
    if (r.billing_mode !== "whop_managed") {
      main.appendChild(h("div", { class: "cb-card" }, [h("h2", null, r.title || "Managed by the Athlevo team"), h("p", null, r.message), h("p", { class: "cb-note" }, "Your free app features and training history are always yours.")]));
      if (r.trial_eligible) {
        main.appendChild(h("a", { class: "cb-btn", href: "/trial?offer=coaching" }, "Start your free trial, ₱0 today"));
        main.appendChild(h("a", { class: "cb-btn cb-btn-ghost", style: "margin-top:8px", href: "/join" }, "Start paid coaching, pay today"));
      }
      // A card saved for later, not charged yet: it can be stopped here.
      if (r.cancel_before_first_charge) main.appendChild(h("button", { class: "cb-btn cb-btn-danger", type: "button", onclick: function () { confirmCancel({ before_first_charge: r.cancel_before_first_charge }); } }, "Cancel automatic payment"));
      main.appendChild(h("a", { class: "cb-btn cb-btn-ghost", href: "/" }, "Back to the app"));
      return;
    }
    var sub = r.subscription;
    if (!sub) { main.appendChild(h("div", { class: "cb-card" }, h("p", null, "No subscription yet."))); return; }
    var cls = sub.status === "past_due" ? "bad" : sub.status === "canceling" ? "warn" : sub.live ? "" : "off";
    main.appendChild(h("div", { class: "cb-card" }, [
      h("div", { class: "cb-offer-head" }, [h("h2", { style: "margin:0" }, sub.tier_name), h("span", { class: "cb-status " + cls }, sub.status_label)]),
      h("dl", { class: "cb-key", style: "margin-top:14px" }, [
        h("dt", null, "Price"), h("dd", null, sub.price_display || ""),
        sub.live && sub.tax_display ? h("dt", null, "Tax") : null, sub.live && sub.tax_display ? h("dd", null, sub.tax_display) : null,
        sub.live && sub.total_display ? h("dt", null, "Total charge") : null, sub.live && sub.total_display ? h("dd", null, sub.total_display + sub.per) : null,
        sub.in_trial ? h("dt", null, "Trial ends") : null, sub.in_trial ? h("dd", null, fmtDate(sub.trial_ends_at)) : null,
        sub.next_billing_at ? h("dt", null, sub.in_trial ? "First charge" : "Next billing") : null,
        sub.next_billing_at ? h("dd", null, fmtDate(sub.next_billing_at)) : null,
        sub.access_ends_at ? h("dt", null, sub.live ? "Coaching until" : "Ended") : null,
        sub.access_ends_at ? h("dd", null, fmtDate(sub.access_ends_at)) : null
      ])
    ]));
    if (sub.payment_problem) main.appendChild(h("div", { class: "cb-alert cb-alert-bad" }, "Payment problem: " + sub.payment_problem + " Update your payment method below and Whop will retry."));
    if (!sub.live) main.appendChild(h("div", { class: "cb-alert cb-alert-warn" }, "Your coaching subscription has ended. You keep the free Athlevo app and all of your training history."));
    if (sub.start_now) main.appendChild(h("div", { class: "cb-card" }, [
      h("h2", null, "Ready to commit?"),
      h("p", null, "Start your paid coaching now instead of waiting for your trial to end. Your coach, plan and training history stay exactly as they are."),
      h("button", { class: "cb-btn", type: "button", onclick: function () { confirmStartNow(sub.start_now); } }, "Start paid coaching now")
    ]));
    var err = h("p", { class: "cb-error", role: "alert" });
    var actions = h("div", { class: "cb-row" });
    if (sub.live) actions.appendChild(h("button", { class: "cb-btn cb-btn-ghost", type: "button", onclick: async function (ev) {
      ev.target.disabled = true; err.textContent = "";
      try { var m = await call("manage", "GET"); global.location.href = m.url; } catch (e) { err.textContent = e.message; ev.target.disabled = false; }
    } }, "Manage payment method"));
    if (sub.can_cancel) actions.appendChild(h("button", { class: "cb-btn cb-btn-danger", type: "button", onclick: function () { confirmCancel(sub); } }, "Cancel subscription"));
    if (sub.can_resume) actions.appendChild(h("button", { class: "cb-btn", type: "button", onclick: async function (ev) {
      ev.target.disabled = true; err.textContent = "";
      try { await call("resume", "POST"); subscriptionPage(); } catch (e) { err.textContent = e.message; ev.target.disabled = false; }
    } }, "Keep my subscription"));
    main.appendChild(actions);
    main.appendChild(err);
    main.appendChild(h("p", { class: "cb-note", style: "margin-top:16px" }, "Payments are processed by Whop. Athlevo never stores your card details."));
    main.appendChild(h("a", { class: "cb-btn cb-btn-ghost", style: "margin-top:8px", href: "/" }, "Back to the app"));
  }

  function confirmStartNow(q) {
    var err = h("p", { class: "cb-error", role: "alert" });
    var agree = h("input", { type: "checkbox", id: "cb-now-agree" });
    var yes = h("button", { class: "cb-btn", type: "button", disabled: true }, "Confirm " + q.total_display);
    var no = h("button", { class: "cb-btn cb-btn-ghost", type: "button" }, "Keep my free trial");
    var modal = h("div", { class: "cb-modal", role: "dialog", "aria-modal": "true", "aria-labelledby": "cb-now-title" }, h("div", { class: "cb-card" }, [
      h("h2", { id: "cb-now-title" }, "Start paid coaching now"),
      h("dl", { class: "cb-key" }, [
        h("dt", null, "Amount"), h("dd", null, h("b", null, q.total_display)),
        h("dt", null, "First charge"), h("dd", null, q.first_charge_display),
        h("dt", null, "Then"), h("dd", null, cap(q.period_phrase) + ", until you cancel")
      ]),
      h("p", { class: "cb-note" }, "This replaces " + (q.was_total_display ? "your plan of " + q.was_total_display + " " + q.period_phrase + ", with its first charge" : "the charge") + " planned for " + q.was_display + ". You are charged once, and your coaching continues without a break."),
      h("label", { class: "cb-check", for: "cb-now-agree" }, [agree, h("span", null, "I agree that my saved card is charged " + q.total_display + " on " + q.first_charge_display + ", and " + q.period_phrase + " after that until I cancel.")]),
      err, h("div", { class: "cb-row" }, [yes, no])
    ]));
    agree.addEventListener("change", function () { yes.disabled = !agree.checked; });
    no.addEventListener("click", function () { modal.remove(); });
    yes.addEventListener("click", async function () {
      yes.disabled = true; no.disabled = true; err.textContent = "";
      try {
        var r = await call("start_now", "POST", { accepted_terms: true, first_charge_at: q.first_charge_at, total_cents: q.total_cents });
        modal.remove(); await subscriptionPage();
        $("cb-main").insertBefore(h("div", { class: "cb-alert cb-alert-ok", role: "status" }, "Confirmed. " + r.total_display + " will be charged on " + r.first_charge_display + "."), $("cb-main").children[1] || null);
      } catch (e) {
        if (e.body && e.body.start_now) { modal.remove(); confirmStartNow(e.body.start_now); return; }
        err.textContent = e.message; no.disabled = false; yes.disabled = !agree.checked;
      }
    });
    document.body.appendChild(modal);
    no.focus();
  }

  function confirmCancel(sub) {
    var early = sub.before_first_charge;
    var what = early
      ? "Your card will not be charged on " + early.first_charge_display + ". " + (early.paid_until_display ? (early.after_trial ? "Your free trial" : "Your coaching") + " still runs until " + early.paid_until_display + ". " : "") + "To set it up again later, ask your coach for a new link."
      : sub.in_trial
      ? "You will not be charged. Your coaching continues until your trial ends on " + fmtDate(sub.trial_ends_at) + "."
      : "You will not be charged again. Your coaching continues until " + fmtDate(sub.next_billing_at || sub.access_ends_at) + ", the end of the period you paid for.";
    var err = h("p", { class: "cb-error", role: "alert" });
    var yes = h("button", { class: "cb-btn cb-btn-danger", type: "button" }, early ? "Yes, cancel it" : "Cancel subscription");
    var no = h("button", { class: "cb-btn cb-btn-ghost", type: "button" }, "Keep it");
    var modal = h("div", { class: "cb-modal", role: "dialog", "aria-modal": "true", "aria-labelledby": "cb-cancel-title" }, h("div", { class: "cb-card" }, [
      h("h2", { id: "cb-cancel-title" }, early ? "Cancel automatic payment?" : "Cancel your subscription?"), h("p", null, what),
      h("p", { class: "cb-note" }, "You keep the free Athlevo app and all of your training history."), err,
      h("div", { class: "cb-row" }, [yes, no])
    ]));
    no.addEventListener("click", function () { modal.remove(); });
    yes.addEventListener("click", async function () {
      yes.disabled = true; err.textContent = "";
      try { await call("cancel", "POST"); modal.remove(); subscriptionPage(); } catch (e) { err.textContent = e.message; yes.disabled = false; }
    });
    document.body.appendChild(modal);
    no.focus();
  }

  function boot() {
    envBanner();
    if (!supabaseClient()) { $("cb-main").textContent = "Athlevo could not start. Refresh the page."; return; }
    var page = document.body.getAttribute("data-page");
    (page === "subscription" ? subscriptionPage : trialPage)().catch(function () {
      $("cb-main").textContent = "Something went wrong. Refresh the page.";
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
})(window);
