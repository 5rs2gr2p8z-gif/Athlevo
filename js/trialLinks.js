/**
 * Public "Start Your Free Trial" buttons (home page and store).
 *
 * TEMPORARY (owner decision, 2026-12-20): until automated billing is switched on, these buttons open
 * Athlevo's Messenger. This script asks the server whether the trial checkout is open; only when it
 * is (billing switched on and fully configured) does a click go to the app's trial page instead, for
 * the billing period chosen on the page. The trial page shows the total with tax and the first
 * billing date before anything is paid. Nothing changes while billing is off.
 */
(function (global) {
  "use strict";
  var MESSENGER = "https://m.me/61574957235305";
  var PERIODS = ["weekly", "monthly", "quarterly"];
  var open = false;

  function chosenPeriod(link) {
    var scope = (link.closest && link.closest(".pdp, .offer, article, section")) || global.document;
    var options = scope.querySelectorAll ? scope.querySelectorAll(".billing-option") : [];
    for (var i = 0; i < options.length; i++) {
      if (/\bis-on\b/.test(options[i].className) && PERIODS[i]) return PERIODS[i];
    }
    return "monthly";
  }

  function trialLink(target) {
    var a = target && target.closest ? target.closest("a[href]") : null;
    if (!a || a.getAttribute("href") !== MESSENGER) return null;
    return /start your free trial/i.test(a.textContent || "") ? a : null;
  }

  function retitleNotes() {
    var notes = global.document.querySelectorAll(".offer-after");
    for (var i = 0; i < notes.length; i++) {
      if (/Opens Messenger/.test(notes[i].textContent || "")) {
        notes[i].textContent = "7-day free trial. You see the total with tax and your first billing date before you pay.";
      }
    }
  }

  global.document.addEventListener("click", function (event) {
    if (!open) return;
    var a = trialLink(event.target);
    if (!a) return;
    event.preventDefault();
    global.location.href = "/trial?offer=coaching&period=" + encodeURIComponent(chosenPeriod(a));
  }, true);

  if (typeof global.fetch !== "function") return;
  global.fetch("/api/providers?action=coaching_billing&op=offer", { credentials: "same-origin" })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (d) {
      open = !!(d && d.checkout_enabled === true);
      if (open) retitleNotes();
    })["catch"](function () { open = false; });
})(window);
