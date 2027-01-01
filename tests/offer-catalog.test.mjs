/*
 * js/offerCatalog.js is the single source of truth for Athlevo's coaching offers. This test fails
 * when any system that shows, sells or reports an offer disagrees with it:
 *   checkout and webhooks (lib/server/planSignup.js), store pages and the in-app Programs screen
 *   (js/storeCatalog.js generated block), the athlevo.org landing (js/landingContent.js and the
 *   JSON-LD in index.html), and Coach Studio (lib/server/coachStudio/config.js).
 *
 *   node tests/offer-catalog.test.mjs
 */
import { readFileSync } from "node:fs";
import vm from "node:vm";
import "../js/offerCatalog.js";
import { loadOfferCatalog, syncedStoreCatalog } from "../scripts/sync-offer-catalog.mjs";

const O = globalThis.AthlevoOffers;
let pass = 0, fail = 0;
const t = (name, ok, detail) => { if (ok) { pass++; console.log("PASS — " + name); } else { fail++; console.log("FAIL — " + name + (detail ? "  [" + detail + "]" : "")); } };

// 1. The owner-confirmed structure (2026-12-20, prices of 2027-01-02): one public service, two private alternatives, and
//    the earlier tiers kept for the athletes already on them.
const C = O.byTier.coaching;
t("Athlevo Coaching is the only public offer: ₱670.88/week, ₱2,238.88/month, ₱5,150.88/3 months, monthly first",
  O.tiers.filter(x => x.public).map(x => x.key).join() === "coaching" && O.publicTier === C && C.name === "Athlevo Coaching" && C.defaultPeriod === "monthly" &&
  Object.values(C.prices).map(p => p.display + p.per).join(" | ") === "₱670.88/week | ₱2,238.88/month | ₱5,150.88/3 months" && C.selling.join() === "weekly,monthly,quarterly");
t("it includes exactly the eight confirmed things (nutrition guidance added by the owner, 2026-12-25)", JSON.stringify(C.includes) === JSON.stringify([
  "Personalized running and strength training", "Progressive programming based on your fitness, goals, and schedule",
  "Weekly check-ins and training adjustments", "Coach guidance and feedback", "General sports nutrition and fueling guidance", "Coaching calls", "Structured race preparation", "Full Athlevo app access"]));
t("the price is the total: nothing is added to it, and centavos are never rounded away",
  O.taxPercent === 0 && Object.values(C.prices).every(p => O.withTax(p.cents) === p.cents && O.peso(p.cents) === O.pesoExact(p.cents)) && O.peso(99900) === "₱999");
t("the prices sold before stay known as earlier prices of the same option, and are never on sale",
  [["WEEKLY", 59900, 67088], ["MONTHLY", 199900, 223888], ["QUARTERLY", 459900, 515088]].every(([k, was, now]) =>
    O.knownPrices("ATHLEVO_COACHING_V2_" + k).join() === [now, was].join() && O.classifyPayment("ATHLEVO_COACHING_V2_" + k, was).legacy && !O.classifyPayment("ATHLEVO_COACHING_V2_" + k, now).legacy));
t("no page, email or server file calls a part of the price VAT or 12% tax",
  ["js/landingContent.js", "js/storeCatalog.js", "content/webinar.mjs", "store.html", "store-pages/athlevo-coaching.html", "webinar.html", "index.html", "trial.html", "subscription.html"].every(f => !/\bVAT\b|12% tax|tax included/i.test(readFileSync(f, "utf8"))));
t("no page still shows an earlier price",
  ["js/landingContent.js", "js/storeCatalog.js", "content/webinar.mjs", "store.html", "store-pages/athlevo-coaching.html", "webinar.html", "index.html"].every(f => !/₱\s?(599|1,999|4,599)\b|"price": "(599|1999|4599)"/.test(readFileSync(f, "utf8"))));
t("the private alternatives are ₱999 and ₱4,998 a month, monthly only, and not public",
  [["plan", "Personalized Training Plan", 99900], ["performance", "Dedicated 1-on-1 Coaching", 499800]].every(([k, n, c]) =>
    O.byTier[k].privateName === n && O.byTier[k].prices.monthly.cents === c && O.byTier[k].selling.join() === "monthly" && !O.byTier[k].public));
t("Guided can no longer be started, but its price stays for the athletes on it",
  !O.byTier.guided.selling && O.byTier.guided.prices.monthly.cents === 199800 && O.product("ATHLEVO_PLAN_MONTHLY").selling === false);
t("product ids never change: existing payments keep their meaning",
  O.product("ATHLEVO_TRAINING_PLAN").tier === "plan" && O.product("ATHLEVO_PLAN_MONTHLY").tier === "guided" &&
  O.product("ATHLEVO_COACHING_MONTHLY").tier === "performance" && O.product("ATHLEVO_ELITE_MONTHLY").tier === "performance");
t("a quarter is 90 days of access, a month 30",
  O.product("ATHLEVO_GUIDED_QUARTERLY").entitlementDays === 90 && O.product("ATHLEVO_PLAN_MONTHLY").entitlementDays === 30);
t("VIP is discontinued and not on sale; legacy Guided ₱2,997 is a known earlier price",
  O.product("ATHLEVO_ELITE_MONTHLY").onSale === false && O.product("ATHLEVO_ELITE_MONTHLY").discontinued === true &&
  O.knownPrices("ATHLEVO_PLAN_MONTHLY").join(",") === "199800,299700");

// 2. Tier vs price vs legacy are kept apart
const vip = O.classifyPayment("ATHLEVO_ELITE_MONTHLY", 799800);
const oldGuided = O.classifyPayment("ATHLEVO_PLAN_MONTHLY", 299700);
const newGuided = O.classifyPayment("ATHLEVO_PLAN_MONTHLY", 199800);
const quarterly = O.classifyPayment("ATHLEVO_PERFORMANCE_QUARTERLY", 1200000);
t("VIP at ₱7,998 → Performance tier, legacy, discontinued, paid ₱7,998 against a ₱4,998 list price",
  vip.tier === "performance" && vip.legacy && vip.discontinued && vip.paidCents === 799800 && vip.listCents === 499800 && vip.legacyKey === "vip_7998");
t("Guided at ₱2,997 → Guided tier, legacy", oldGuided.tier === "guided" && oldGuided.legacy && oldGuided.legacyKey === "guided_2997");
t("Guided at ₱1,998 → Guided tier, current", newGuided.tier === "guided" && !newGuided.legacy);
t("Performance quarterly → current, ₱4,000 a month recurring", !quarterly.legacy && O.monthlyRecurringCents(1200000, "quarterly") === 400000);

// 3. Checkout and webhooks
const srv = await import("../lib/server/planSignup.js");
t("checkout products are the catalog's",
  [srv.ATHLEVO_PLAN_PRODUCT, srv.ATHLEVO_PLAN_QUARTERLY_PRODUCT, srv.ATHLEVO_GUIDED_PRODUCT, srv.ATHLEVO_GUIDED_QUARTERLY_PRODUCT,
   srv.ATHLEVO_COACHING_PRODUCT, srv.ATHLEVO_PERFORMANCE_QUARTERLY_PRODUCT]
    .every(p => O.product(p.id) && O.product(p.id).listCents === p.priceCents && O.product(p.id).entitlementDays === p.entitlementDays));
t("planSignup.js holds no price of its own", !/priceCents:\s*\d/.test(readFileSync("lib/server/planSignup.js", "utf8")));

// 4. Store pages and the in-app Programs screen
const storeSrc = readFileSync("js/storeCatalog.js", "utf8");
t("js/storeCatalog.js's generated offers block matches the catalog (run node scripts/build-store-pages.mjs)",
  syncedStoreCatalog(storeSrc, loadOfferCatalog()) === storeSrc);
const sb = {}; sb.window = sb; sb.globalThis = sb;
vm.runInNewContext(storeSrc, sb);
const store = sb.AthlevoStoreCatalog;
t("the store shows one offer, with its name and three prices, and names no private price",
  store.products.length === 1 && store.products[0].slug === "athlevo-coaching" && store.products[0].name === C.name &&
  Object.keys(C.prices).every(p => store.products[0].page.prices[p].amount === C.prices[p].display) && store.products[0].page.price.amount === "₱2,238.88" &&
  !/₱999|4,998|1-on-1|Personalized Training Plan/.test(storeSrc));

// 5. athlevo.org landing
const landing = readFileSync("js/landingContent.js", "utf8");
const index = readFileSync("index.html", "utf8");
t("the landing shows Athlevo Coaching with the catalog's prices and inclusions, and no other tier or price",
  landing.includes(`name: "${C.name}"`) && landing.includes('price: "₱2,238.88/month"') && landing.includes("₱670.88/week · ₱5,150.88/3 months.") &&
  C.includes.every(line => landing.includes(`"${line}"`)) && !/Athlevo (Plan|Guided|Performance|Elite)|₱999|1,998|4,998|7,998|2,997/.test(landing));
t("the homepage's search data lists the three public prices only",
  Object.values(C.prices).every(p => index.includes(`"price": "${p.cents / 100}", "priceCurrency": "PHP"`)) && !/"price": "(999|1998|4998|7998)"/.test(index));
t("trial and subscription pages do not load the full catalog (it holds the private prices)",
  ["trial.html", "subscription.html"].every(f => !readFileSync(f, "utf8").includes("offerCatalog")));

// 6. Coach Studio
const cs = await import("../lib/server/coachStudio/config.js");
t("Coach Studio's tiers and list prices are the catalog's, and 'legacy' is not a tier",
  JSON.stringify(cs.TIER_KEYS) === '["plan","guided","coaching","performance"]' &&
  cs.TIER_KEYS.every(k => cs.TIERS[k].monthlyCents === O.byTier[k].prices.monthly.cents && cs.TIERS[k].quarterlyCents === O.byTier[k].prices.quarterly.cents));
const { inferEnrollmentFromSignup } = await import("../lib/server/coachStudio/enrollments.js");
const row = (o) => ({ id: "r1", status: "paid", paid_at: "2026-12-01T02:00:00Z", paid_through: "2026-12-31T02:00:00Z", currency: "PHP", ...o });
const e1 = inferEnrollmentFromSignup(row({ product_id: "ATHLEVO_ELITE_MONTHLY", amount_cents: 799800, entitlement_days: 30 }), "a");
const e2 = inferEnrollmentFromSignup(row({ product_id: "ATHLEVO_PLAN_MONTHLY", amount_cents: 269730, entitlement_days: 30, metadata: { partner_code: "X", discount_percent: 10 } }), "a");
const e3 = inferEnrollmentFromSignup(row({ product_id: "ATHLEVO_GUIDED_QUARTERLY", amount_cents: 500000, entitlement_days: 90, paid_through: "2027-03-01T02:00:00Z", metadata: { offer: { tier: "guided", period: "quarterly", list_price_cents: 500000, legacy: false } } }), "a");
t("a VIP payment reads as a Performance enrollment with a legacy VIP arrangement at ₱7,998",
  e1.tier === "performance" && e1.price_cents === 799800 && e1.is_legacy_pricing && e1.legacy_arrangement === "vip_7998" && e1.list_price_cents === 499800);
t("a partner-discounted payment at the old Guided price reads as legacy Guided ₱2,997 with the discount, not as a new price",
  e2.tier === "guided" && e2.is_legacy_pricing && e2.legacy_arrangement === "guided_2997" && e2.discounted && e2.price_cents === 269730);
t("a quarterly Guided payment reads as current quarterly Guided", e3.tier === "guided" && e3.billing_period === "quarterly" && !e3.is_legacy_pricing);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
