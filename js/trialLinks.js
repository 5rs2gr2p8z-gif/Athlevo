/**
 * Public "Start Your Free Trial" buttons (home page and store).
 *
 * TEMPORARY (owner decision, 2026-12-20): until automated billing is switched on, these buttons open
 * Athlevo's Messenger. This script asks the server whether the trial checkout is open; only when it
 * is (billing switched on and fully configured) does a click go to the app's trial page instead, for
 * the billing period chosen on the page. The trial page shows the total with tax and the first
 * billing date before anything is paid. Nothing changes while billing is off.
 *
 * When card payment is open too, a second button, "Start Paid Coaching", appears next to each of them
 * with the amount due today (owner decision, 2027-01-01): someone who wants to pay now must not end up
 * in a free trial because that was the only button.
 */
(function (global) {
  "use strict";
  var MESSENGER = "https://m.me/61574957235305";
  var PERIODS = ["weekly", "monthly", "quarterly"];
  var open = false;
  var trial = {}; // period -> { total, first }: the first charge after the free trial
  var paid = {};  // period -> { total, next } once paid coaching can be bought

  function chosenPeriod(link) {
    var scope = (link.closest && link.closest(".pdp, .offer, article, section")) || global.document;
    var options = scope.querySelectorAll ? scope.querySelectorAll(".billing-option") : [];
    for (var i = 0; i < options.length; i++) {
      if (/\bis-on\b/.test(options[i].className) && PERIODS[i]) return PERIODS[i];
    }
    // No periods shown next to this button: the next page asks.
    return options.length ? "monthly" : "";
  }

  function trialLink(target) {
    var a = target && target.closest ? target.closest("a[href]") : null;
    if (!a || a.getAttribute("href") !== MESSENGER) return null;
    return /start your free trial/i.test(a.textContent || "") ? a : null;
  }

  function noteText(period) {
    var t = trial[period], p = paid[period];
    if (!p || !t) return "Free trial: \u20b10 today. You see the total and your first billing date before you save a card.";
    return "Free trial: \u20b10 today, first charge " + t.total + " on " + t.first + ". Paid coaching: " + p.total + " today, next charge " + p.next + ". Both renew automatically until you cancel.";
  }
  function retitleNotes() {
    var notes = global.document.querySelectorAll(".offer-after");
    for (var i = 0; i < notes.length; i++) {
      if (notes[i].getAttribute("data-offer-note") === null && !/Opens Messenger/.test(notes[i].textContent || "")) continue;
      notes[i].setAttribute("data-offer-note", "");
      notes[i].textContent = noteText(chosenPeriod(notes[i]));
    }
    if (!Object.keys(paid).length) return;
    var taxes = global.document.querySelectorAll(".offer-tax");
    for (var j = 0; j < taxes.length; j++) taxes[j].textContent = (taxes[j].textContent || "").replace(/^After your 7-day free trial\.\s*/, "");
  }

  function paidText(link) {
    var p = paid[chosenPeriod(link)];
    return p ? "Start Paid Coaching: " + p.total + " today" : "Start Paid Coaching";
  }
  function paidButtons() {
    var links = global.document.querySelectorAll('a[href="' + MESSENGER + '"]');
    for (var i = 0; i < links.length; i++) {
      var a = trialLink(links[i]);
      if (!a || !a.parentNode || a.getAttribute("data-paid-added")) continue;
      a.setAttribute("data-paid-added", "1");
      var b = global.document.createElement("a");
      b.className = a.className.replace(/\bbtn-(red|ink)\b/g, "").replace(/\s+/g, " ");
      b.setAttribute("data-paid-coaching", "");
      b.href = "/join";
      b.style.textAlign = "center";
      b.style.marginTop = "10px";
      b.textContent = paidText(a);
      a.parentNode.insertBefore(b, a.nextSibling);
    }
  }
  function relabel() {
    var all = global.document.querySelectorAll("a[data-paid-coaching]");
    for (var i = 0; i < all.length; i++) all[i].textContent = paidText(all[i]);
    retitleNotes();
  }

  global.document.addEventListener("click", function (event) {
    if (!open) return;
    var pay = event.target && event.target.closest ? event.target.closest("a[data-paid-coaching]") : null;
    if (pay) {
      event.preventDefault();
      var period = chosenPeriod(pay);
      global.location.href = "/join" + (period ? "?period=" + encodeURIComponent(period) : "");
      return;
    }
    // The page marks the chosen period on the same click: read it after that.
    if (event.target && event.target.closest && event.target.closest(".billing-option")) global.setTimeout(relabel, 0);
    var a = trialLink(event.target);
    if (!a) return;
    event.preventDefault();
    var chosen = chosenPeriod(a);
    global.location.href = "/trial?offer=coaching" + (chosen ? "&period=" + encodeURIComponent(chosen) : "");
  }, true);

  if (typeof global.fetch !== "function") return;
  global.fetch("/api/providers?action=coaching_billing&op=offer", { credentials: "same-origin" })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (d) {
      open = !!(d && d.checkout_enabled === true);
      if (!open) return null;
      (d.offers || []).forEach(function (o) { if (o.disclosure) trial[o.period] = { total: o.disclosure.total_display, first: o.disclosure.first_billing_date_display }; });
      retitleNotes();
      return global.fetch("/api/providers?action=coaching_billing&op=offer&kind=direct", { credentials: "same-origin" })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (p) {
          if (!p || p.checkout_enabled !== true || !p.offers) return;
          p.offers.forEach(function (o) { paid[o.period] = { total: o.disclosure.due_today_display, next: o.disclosure.next_billing_date_display }; });
          paidButtons();
          retitleNotes();
        })["catch"](function () { /* the trial button still works */ });
    })["catch"](function () { open = false; });
})(window);
