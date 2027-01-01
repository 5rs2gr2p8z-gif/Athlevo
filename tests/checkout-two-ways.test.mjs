/*
 * Free trial or paid coaching: both are offered wherever coaching is sold, each with what is paid today.
 * Owner decision, 2027-01-01: an athlete chose "3 months" in the app, found only "Start My 7-Day Free Trial"
 * there, and believed they had paid.
 *
 * Run: node tests/checkout-two-ways.test.mjs
 */
import { readFileSync } from "node:fs";
import vm from "node:vm";
let p = 0, f = 0;
const t = (n, c, e) => { c ? (p++, console.log("PASS — " + n)) : (f++, console.log("FAIL — " + n + (e ? "  [" + e + "]" : ""))); };
const read = x => readFileSync(new URL("../" + x, import.meta.url), "utf8");

// A very small page: enough for js/coachingPaywall.js to draw itself.
function node(tag) {
  const n = { tag, children: [], attrs: {}, on: {}, className: "", style: {}, _t: "",
    appendChild(c) { this.children.push(c); return c; }, setAttribute(k, v) { this.attrs[k] = v; },
    addEventListener(k, fn) { this.on[k] = fn; },
    get textContent() { return this._t + this.children.map(c => c.textContent).join(" "); },
    set textContent(v) { this._t = v; this.children = []; } };
  return n;
}
const find = (n, cls) => [...(String(n.className).split(" ").includes(cls) ? [n] : []), ...n.children.flatMap(c => find(c, cls))];
const PRICE = { weekly: "₱599", monthly: "₱1,999", quarterly: "₱4,599" };
const offers = direct => Object.keys(PRICE).map(period => ({ period, periodLabel: period, display: PRICE[period], per: "/x", priceCents: 1, disclosure: direct
  ? { due_today_display: PRICE[period], next_billing_date_display: "NEXT-" + period, period_phrase: "every x" }
  : { total_display: PRICE[period], first_billing_date_display: "FIRST-" + period, trial_label: "7 days", period_phrase: "every x" } }));

async function paywall({ paid = {}, paidFails = false, choice = null } = {}) {
  const root = node("div"), went = [], store = { athlevo_offer_choice: choice };
  const box = { console, setTimeout, clearTimeout, Date, JSON, Promise, encodeURIComponent,
    localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v; } },
    location: { assign: u => went.push(u) }, scrollTo() {}, showScreen() {}, ATHLEVO_COACHING_PAYWALL: true,
    document: { createElement: node, getElementById: id => id === "coachingOfferRoot" ? root : null, querySelector: () => null },
    fetch: async url => {
      const direct = /kind=direct/.test(url);
      if (direct && paidFails) throw new Error("offline");
      return { ok: true, json: async () => ({ eligible: true, checkout_enabled: true, default_period: "monthly", offers: offers(direct), ...(direct ? paid : {}) }) };
    } };
  box.window = box; box.globalThis = box;
  vm.runInNewContext(read("js/coachingPaywall.js"), box);
  box.AthlevoCoachingOffer.open({ role: "athlete" }, () => went.push("fallback"));
  await new Promise(r => setTimeout(r, 30));
  return { root, went, buttons: () => find(root, "pw-cta"), pick: per => find(root, "pw-option").find(o => o.attrs["data-period"] === per).on.click() };
}

console.log("\n──── the offer page in the app ────");
for (const per of Object.keys(PRICE)) {
  const a = await paywall(); a.pick(per);
  const [trial, pay] = a.buttons();
  t(per + ": the trial says ₱0 today and its first charge", /Free Trial/.test(trial.textContent) && trial.textContent.includes("₱0 today. First charge " + PRICE[per] + " on FIRST-" + per), trial.textContent);
  t(per + ": paid coaching says today's amount and the next charge", /Start Paid Coaching Now/.test(pay.textContent) && pay.textContent.includes(PRICE[per] + " today. Next charge NEXT-" + per), pay.textContent);
  trial.on.click(); pay.on.click();
  t(per + ": each button opens its own page for that period", a.went.join() === `/trial?offer=coaching&period=${per},/join?period=${per}`, a.went.join());
}
{
  const no = await paywall({ paid: { eligible: false } }), closed = await paywall({ paid: { checkout_enabled: false } }), off = await paywall({ paidFails: true });
  t("paid coaching is not offered when it cannot be bought, and the trial still is", [no, closed, off].every(x => x.buttons().length === 1 && /Free Trial/.test(x.buttons()[0].textContent)));
  const back = await paywall({ choice: JSON.stringify({ kind: "paid", period: "quarterly", at: Date.now() }) });
  t("someone who chose paid, 3 months before signing up finds exactly that first", /Start Paid Coaching Now/.test(back.buttons()[0].textContent) && back.buttons()[0].textContent.includes("₱4,599 today"));
  const old = await paywall({ choice: JSON.stringify({ kind: "paid", period: "quarterly", at: Date.now() - 20 * 86400000 }) });
  t("an old choice is not used", /Free Trial/.test(old.buttons()[0].textContent) && old.buttons()[0].textContent.includes("₱1,999"));
  const junk = await paywall({ choice: "{broken" });
  t("a damaged saved choice breaks nothing", junk.buttons().length === 2);
}

console.log("\n──── the checkout pages and public buttons ────");
{
  const b = read("js/coachingBilling.js"), l = read("js/trialLinks.js"), reg = read("js/analyticsRegistry.js");
  t("both pages show both ways, and keep the period when switching", /"\/trial\?offer=coaching&period=" \+ q/.test(b) && /"\/join\?period=" \+ q/.test(b));
  t("the real subscription decides the confirmation page", /if \(sub\.in_trial\) \{/.test(b) && (b.match(/started\(card, sub\);/g) || []).length === 2);
  t("a failed charge is never confirmed as a payment", (b.match(/sub\.live && sub\.status !== "past_due"/g) || []).length >= 2);
  t("the trial confirmation says nothing was paid", b.includes('"You paid ₱0 today"') && b.includes("This was not a payment."));
  t("the payment confirmation says what was paid, and that it is no trial", b.includes('"Paid today: " + sub.total_display') && b.includes("This was not a free trial"));
  t("Apple Pay and Google Pay are explained before a trial card is saved", b.includes("Apple Pay and Google Pay ask you to confirm. That saves your card for later: nothing is paid today."));
  t("the public pages add the paid button only when paid coaching is open", /p\.checkout_enabled !== true/.test(l) && l.includes('"/join"'));
  t("no price is written into the public button script", !/599|1,999|4,599|2,238/.test(l));
  for (const e of ["paywall_viewed", "paywall_trial_started", "paywall_paid_started", "paywall_dismissed"]) t(e + " is recorded", reg.includes(e + ":"));
}
console.log(`\n${p} passed, ${f} failed`);
if (f) process.exit(1);
