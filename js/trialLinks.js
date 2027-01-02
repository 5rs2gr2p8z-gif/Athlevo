/**
 * Public "Start Coaching" buttons (home page and store).
 *
 * They open Athlevo's Messenger as long as card payment is closed. This script asks the server whether paid
 * coaching can be bought; only then does a click go to /join, for the billing period chosen on the page, and the
 * line under the button says what is paid today and when the next charge is.
 *
 * Public pages sell paid coaching only (owner decision, 2027-01-02): twice someone who meant to pay started a free
 * trial because both were offered side by side. The free trial has its own link, which Athlevo sends on purpose;
 * this script must never point at it. (The file keeps its name because every page loads it.)
 */
(function (global) {
  "use strict";
  var MESSENGER = "https://m.me/61574957235305";
  var PERIODS = ["weekly", "monthly", "quarterly"];
  var open = false;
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

  function startLink(target) {
    var a = target && target.closest ? target.closest("a[href]") : null;
    if (!a || a.getAttribute("href") !== MESSENGER) return null;
    return /^\s*start coaching/i.test(a.textContent || "") ? a : null;
  }

  function noteText(period) {
    var p = paid[period];
    return p ? p.total + " today, next charge " + p.next + ". Renews automatically until you cancel."
      : "You see the total and your next billing date before you pay.";
  }
  function retitleNotes() {
    var notes = global.document.querySelectorAll(".offer-after");
    for (var i = 0; i < notes.length; i++) {
      if (notes[i].getAttribute("data-offer-note") === null && !/Opens Messenger/.test(notes[i].textContent || "")) continue;
      notes[i].setAttribute("data-offer-note", "");
      notes[i].textContent = noteText(chosenPeriod(notes[i]));
    }
  }

  global.document.addEventListener("click", function (event) {
    if (!open) return;
    // The page marks the chosen period on the same click: read it after that.
    if (event.target && event.target.closest && event.target.closest(".billing-option")) global.setTimeout(retitleNotes, 0);
    var a = startLink(event.target);
    if (!a) return;
    event.preventDefault();
    var chosen = chosenPeriod(a);
    global.location.href = "/join" + (chosen ? "?period=" + encodeURIComponent(chosen) : "");
  }, true);

  if (typeof global.fetch !== "function") return;
  global.fetch("/api/providers?action=coaching_billing&op=offer&kind=direct", { credentials: "same-origin" })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (d) {
      open = !!(d && d.checkout_enabled === true && d.offers);
      if (!open) return;
      d.offers.forEach(function (o) { if (o.disclosure) paid[o.period] = { total: o.disclosure.due_today_display, next: o.disclosure.next_billing_date_display }; });
      retitleNotes();
    })["catch"](function () { open = false; });
})(window);
