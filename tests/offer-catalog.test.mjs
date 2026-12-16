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

// 1. The owner-confirmed structure (2026-12-16)
const expected = {
  plan: ["Athlevo Plan", 99900, 250000],
  guided: ["Athlevo Guided", 199800, 500000],
  performance: ["Athlevo Performance", 499800, 1200000]
};
t("three tiers, in order, with the confirmed monthly and quarterly prices",
  JSON.stringify(O.tiers.map(x => [x.key, x.name, x.prices.monthly.cents, x.prices.quarterly.cents])) ===
  JSON.stringify(Object.entries(expected).map(([k, v]) => [k, ...v])));
t("display prices", O.tiers.map(x => x.prices.monthly.display + x.prices.monthly.per + " " + x.prices.quarterly.display + x.prices.quarterly.per).join(" | ") ===
  "₱999/month ₱2,500/quarter | ₱1,998/month ₱5,000/quarter | ₱4,998/month ₱12,000/quarter");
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
const slugTier = { "athlevo-plan": "plan", "athlevo-guided": "guided", "athlevo-coaching": "performance" };
t("each store page shows its tier's name and both prices",
  store.products.length === 3 && store.products.every(p => {
    const tier = O.byTier[slugTier[p.slug]];
    return p.name === tier.name && p.page.price.amount === tier.prices.monthly.display && p.page.prices.quarterly.amount === tier.prices.quarterly.display;
  }));

// 5. athlevo.org landing
const landing = readFileSync("js/landingContent.js", "utf8");
const index = readFileSync("index.html", "utf8");
t("the landing's offer cards name the three tiers with the catalog's prices",
  O.tiers.every(x => landing.includes(`name: "${x.name}"`) && landing.includes(`price: "${x.prices.monthly.display}/month"`) &&
    landing.includes(`quarterlyPrice: "${x.prices.quarterly.display}/quarter"`)) && !/Athlevo Elite|7,998|2,997/.test(landing));
t("the landing's inclusions are the catalog's, word for word", O.tiers.every(x => x.includes.every(line => landing.includes(`"${line}"`))));
t("the homepage's search data lists the catalog's monthly prices",
  O.tiers.every(x => index.includes(`{ "@type": "Offer", "name": "${x.name}", "price": "${x.prices.monthly.cents / 100}", "priceCurrency": "PHP" }`)) &&
  !index.includes('"price": "7998"'));

// 6. Coach Studio
const cs = await import("../lib/server/coachStudio/config.js");
t("Coach Studio's tiers and list prices are the catalog's, and 'legacy' is not a tier",
  JSON.stringify(cs.TIER_KEYS) === '["plan","guided","performance"]' &&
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
