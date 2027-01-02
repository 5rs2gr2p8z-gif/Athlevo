/*
 * Athlevo coaching offers: the single source of truth.
 *
 * Every price, product id, billing period and offer name used by the store pages, checkout and
 * payment webhooks, the athlevo.org landing, sign-up emails, the in-app Programs screen and
 * Coach Studio comes from this file. To change a price or an offer, change it here, then run
 *   node scripts/build-store-pages.mjs
 * which also refreshes the copy of these offers inside js/storeCatalog.js. A test
 * (tests/offer-catalog.test.mjs) fails if any of those places disagrees with this file.
 *
 * Owner-confirmed structure, 2026-12-20. One public service, Athlevo Coaching (tier "coaching"),
 * the same coaching whichever way it is billed. Monthly is the default selection:
 *   ₱670.88/week · ₱2,238.88/month · ₱5,150.88/3 months   (owner decision, 2027-01-02)
 * These are final prices: `cents` is what is charged. /join also shows how each one is made up (owner decision,
 * 2027-01-02 14:13): the base rate (`baseCents`: ₱599, ₱1,999, ₱4,599) plus a 12% pricing adjustment for payment
 * processing and operational costs. The adjustment is part of Athlevo's own price: never call it tax, VAT or a card
 * surcharge, never show the base rate without the total, and never charge the base rate to a new subscriber.
 * The same three amounts were the full price until 2027-01-02 and are in LEGACY: whoever subscribed then keeps them.
 * A new price also needs new Whop plans: see COACHING_PLANS in lib/server/whopCoachingBilling.js.
 * Two private alternatives, offered by a coach and never shown on public pages or an ordinary checkout:
 *   Personalized Training Plan  ₱999/month    (tier "plan", for a price objection)
 *   Dedicated 1-on-1 Coaching   ₱4,998/month  (tier "performance", on request)
 *
 * The earlier public tiers (Plan, Guided, Performance, sold 2026-12-16 to 2026-12-20) stay here as
 * internal labels for the athletes already on them. `public: true` marks what may be advertised;
 * `selling` lists the billing options that can still start a new subscription.
 *
 * Product ids are stored on every payment (public.plan_signups.product_id) and in partner codes,
 * so an id never changes when an offer is renamed or re-priced. The price actually paid is kept
 * on each payment row, so a re-price never rewrites history:
 *   · ATHLEVO_TRAINING_PLAN    Athlevo Plan, monthly.
 *   · ATHLEVO_PLAN_MONTHLY     Athlevo Guided, monthly. (It was "Athlevo Plan" at ₱1,998, then
 *                              "Athlevo Guided" at ₱2,997. Both are legacy prices now.)
 *   · ATHLEVO_COACHING_MONTHLY Athlevo Performance, monthly. (Sold as "Athlevo Coaching" at the
 *                              same ₱4,998.)
 *   · ATHLEVO_ELITE_MONTHLY    VIP Coaching (earlier "Elite Coaching"), ₱7,998. Discontinued for
 *                              new sales; existing arrangements are kept and reported under
 *                              the Performance tier.
 *   · *_QUARTERLY              the quarterly prices, new on 2026-12-16.
 *   · ATHLEVO_COACHING_V2_*    today's Athlevo Coaching. (ATHLEVO_COACHING_MONTHLY was already taken.)
 *
 * Existing athletes are never migrated, re-priced, downgraded or charged differently by any of
 * this. Legacy prices only describe what someone already pays.
 *
 * Loads in a browser (<script>) and in Node (import "…/js/offerCatalog.js"), and sets
 * globalThis.AthlevoOffers. No dependencies, no I/O.
 */
(function offerCatalogModule(global) {
  "use strict";

  var DAY_MS = 86400000;

  // Whole pesos as "₱999"; anything with centavos in full, so ₱2,238.88 is never shown as ₱2,239.
  function peso(cents) {
    return cents % 100 ? pesoExact(cents) : "₱" + (cents / 100).toLocaleString("en-US", { maximumFractionDigits: 0 });
  }

  // Sales tax quoted on top of every Athlevo Coaching price. 0 since 2026-12-29: Whop's "collects and
  // remits" setting covers only the US, EU and UK, and the first real payment from the Philippines was
  // charged exactly the price. Raise it again only together with Whop's own tax setting.
  var TAX_PERCENT = 0;
  function withTax(cents) { return cents + Math.round(cents * TAX_PERCENT / 100); }
  function pesoExact(cents) {
    return "₱" + (cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  // Shown wherever a price is (owner decision, 2026-12-29).
  var TAX_NOTE = "Applicable taxes may be added at checkout.";

  // What one payment comes to: whole pesos when no tax is added, exact centavos when it is.
  function totalText(cents) { return TAX_PERCENT || cents % 100 ? pesoExact(cents) : peso(cents); }

  // Billing periods. `days` is the access one payment buys.
  var PERIODS = {
    weekly: { key: "weekly", label: "Weekly", per: "/week", noun: "week", months: 12 / 52, days: 7 },
    monthly: { key: "monthly", label: "Monthly", per: "/month", noun: "month", months: 1, days: 30 },
    quarterly: { key: "quarterly", label: "3 months", per: "/3 months", noun: "quarter", months: 3, days: 90 }
  };

  // Coaching tiers, lowest first. `rank` orders them.
  var TIERS = [
    {
      key: "plan",
      rank: 1,
      name: "Athlevo Plan",
      privateName: "Personalized Training Plan",
      selling: ["monthly"],
      tagline: "For independent runners who need structured, personalized training.",
      includes: [
        "Personalized running and strength training",
        "Programming based on your fitness, goals, and schedule",
        "Training feedback and necessary adjustments"
      ],
      prices: {
        monthly: { productId: "ATHLEVO_TRAINING_PLAN", cents: 99900 },
        quarterly: { productId: "ATHLEVO_TRAINING_PLAN_QUARTERLY", cents: 250000 }
      }
    },
    {
      key: "guided",
      rank: 2,
      name: "Athlevo Guided",
      tagline: "For runners who want continuous guidance from a coach throughout their training.",
      includes: [
        "Personalized and progressive training",
        "Weekly training reviews and adjustments",
        "Ongoing coaching support and feedback",
        "Goal-specific training and race preparation"
      ],
      prices: {
        monthly: { productId: "ATHLEVO_PLAN_MONTHLY", cents: 199800 },
        quarterly: { productId: "ATHLEVO_GUIDED_QUARTERLY", cents: 500000 }
      }
    },
    {
      key: "coaching",
      rank: 3,
      name: "Athlevo Coaching",
      public: true,
      defaultPeriod: "monthly",
      selling: ["weekly", "monthly", "quarterly"],
      tagline: "Personalized running, strength, and nutrition coaching for your goals and schedule.",
      includes: [
        "Personalized running and strength training",
        "Progressive programming based on your fitness, goals, and schedule",
        "Weekly check-ins and training adjustments",
        "Coach guidance and feedback",
        "General sports nutrition and fueling guidance",
        "Coaching calls",
        "Structured race preparation",
        "Full Athlevo app access"
      ],
      prices: {
        weekly: { productId: "ATHLEVO_COACHING_V2_WEEKLY", cents: 67088, baseCents: 59900 },
        monthly: { productId: "ATHLEVO_COACHING_V2_MONTHLY", cents: 223888, baseCents: 199900 },
        quarterly: { productId: "ATHLEVO_COACHING_V2_QUARTERLY", cents: 515088, baseCents: 459900 }
      }
    },
    {
      key: "performance",
      rank: 4,
      name: "Athlevo Performance",
      privateName: "Dedicated 1-on-1 Coaching",
      privateTagline: "Dedicated one-on-one coaching for athletes who want a coach closely involved in every decision.",
      selling: ["monthly"],
      tagline: "For performance-driven athletes who require more comprehensive and proactive coaching.",
      includes: [
        "Individualized performance management",
        "In-depth training and performance analysis",
        "Proactive workload and recovery management",
        "Performance assessments and benchmarking",
        "Individualized race strategy and long-term athletic development"
      ],
      prices: {
        monthly: { productId: "ATHLEVO_COACHING_MONTHLY", cents: 499800 },
        quarterly: { productId: "ATHLEVO_PERFORMANCE_QUARTERLY", cents: 1200000 }
      }
    }
  ];

  // Earlier prices and offers. A payment at one of these is a legacy arrangement: it is
  // recorded and honoured exactly as agreed, and reported under `tier`.
  //   acceptedForCheckoutsWithoutPrice: a checkout created before checkouts carried their own
  //   price (before this file existed) was opened at this price, so a payment for it at this
  //   amount is still recorded. See lib/server/planSignup.js expectedCentsFor().
  var LEGACY = [
    {
      key: "guided_2997", productId: "ATHLEVO_PLAN_MONTHLY", tier: "guided", period: "monthly", cents: 299700,
      name: "Athlevo Guided (legacy ₱2,997)", note: "Guided at ₱2,997 a month, sold until 2026-12-16.",
      acceptedForCheckoutsWithoutPrice: true
    },
    {
      key: "plan_1998", productId: "ATHLEVO_PLAN_MONTHLY", tier: "guided", period: "monthly", cents: 199800,
      name: "Athlevo Plan (legacy ₱1,998)", note: "The original ₱1,998 Athlevo Plan, now part of Guided."
    },
    {
      key: "vip_7998", productId: "ATHLEVO_ELITE_MONTHLY", tier: "performance", period: "monthly", cents: 799800,
      name: "VIP Coaching (discontinued)", productName: "Athlevo VIP Coaching", note: "VIP Coaching (earlier Elite Coaching) at ₱7,998 a month. Closed to new sales; existing members keep their arrangement.",
      discontinued: true, acceptedForCheckoutsWithoutPrice: true
    },
    {
      key: "coaching_599", productId: "ATHLEVO_COACHING_V2_WEEKLY", tier: "coaching", period: "weekly", cents: 59900,
      name: "Athlevo Coaching (earlier ₱599)", note: "Athlevo Coaching at ₱599 a week, sold until 2027-01-02."
    },
    {
      key: "coaching_1999", productId: "ATHLEVO_COACHING_V2_MONTHLY", tier: "coaching", period: "monthly", cents: 199900,
      name: "Athlevo Coaching (earlier ₱1,999)", note: "Athlevo Coaching at ₱1,999 a month, sold until 2027-01-02."
    },
    {
      key: "coaching_4599", productId: "ATHLEVO_COACHING_V2_QUARTERLY", tier: "coaching", period: "quarterly", cents: 459900,
      name: "Athlevo Coaching (earlier ₱4,599)", note: "Athlevo Coaching at ₱4,599 for 3 months, sold until 2027-01-02."
    }
  ];

  // Names an offer was sold under before, for matching old records and copy.
  var FORMER_NAMES = {
    "Athlevo Coaching": "performance",
    "Athlevo VIP Coaching": "performance",
    "Athlevo Elite": "performance",
    "Elite Coaching": "performance"
  };

  var byTier = {};
  var products = {};
  TIERS.forEach(function (tier) {
    byTier[tier.key] = tier;
    Object.keys(tier.prices).forEach(function (period) {
      var price = tier.prices[period];
      price.period = period;
      price.display = peso(price.cents);
      price.per = PERIODS[period].per;
      price.monthlyEquivalentCents = Math.round(price.cents / PERIODS[period].months);
      products[price.productId] = {
        productId: price.productId, tier: tier.key, tierName: tier.name, period: period,
        listCents: price.cents, entitlementDays: PERIODS[period].days, onSale: true, selling: tier.selling ? tier.selling.indexOf(period) >= 0 : false, discontinued: false,
        name: tier.name + (period === "quarterly" ? " (Quarterly)" : period === "weekly" ? " (Weekly)" : ""),
        description: tier.name + ", 1 " + PERIODS[period].noun
      };
    });
  });
  LEGACY.forEach(function (item) {
    item.display = peso(item.cents);
    if (!products[item.productId]) {
      products[item.productId] = {
        productId: item.productId, tier: item.tier, tierName: byTier[item.tier].name, period: item.period,
        listCents: item.cents, entitlementDays: PERIODS[item.period].days, onSale: false, selling: false, discontinued: Boolean(item.discontinued),
        name: item.productName || item.name, description: (item.productName || item.name) + ", 1 " + PERIODS[item.period].noun
      };
    }
  });

  /** What a product id is: tier, period, list price, whether it is still sold. Null if unknown. */
  function product(productId) { return products[productId] || null; }

  /** Every price this product has ever been sold at (current first). */
  function knownPrices(productId) {
    var p = products[productId];
    if (!p) return [];
    var list = p.onSale ? [p.listCents] : [];
    LEGACY.forEach(function (item) { if (item.productId === productId && list.indexOf(item.cents) < 0) list.push(item.cents); });
    return list;
  }

  /**
   * How a payment or enrollment relates to the current offers, kept separate on purpose:
   *   tier          the coaching tier it is reported under (plan / guided / coaching / performance)
   *   period        weekly / monthly / quarterly
   *   paidCents     what the athlete actually pays
   *   listCents     today's list price for that tier and period
   *   legacy        the arrangement differs from today's offer (older price or discontinued offer)
   *   legacyName    which legacy arrangement, when one is known
   */
  function classifyPayment(productId, paidCents, options) {
    var p = products[productId];
    if (!p) return null;
    var discounted = Boolean(options && options.discounted);
    var current = byTier[p.tier].prices[p.period];
    var legacyItem = null;
    LEGACY.forEach(function (item) {
      // A legacy price equal to today's list price (the original ₱1,998 Plan, now Guided) is not legacy.
      if (!legacyItem && item.productId === productId && item.cents === paidCents && item.cents !== current.cents) legacyItem = item;
    });
    var legacy = Boolean(legacyItem) || p.discontinued || (!discounted && p.onSale && paidCents !== current.cents && paidCents > 0);
    return {
      tier: p.tier, tierName: p.tierName, period: p.period, paidCents: paidCents, listCents: current.cents,
      legacy: legacy, legacyKey: legacyItem ? legacyItem.key : null,
      legacyName: legacyItem ? legacyItem.name : (p.discontinued ? p.name : (legacy ? "Earlier " + p.tierName + " price" : null)),
      discontinued: p.discontinued, discounted: discounted
    };
  }

  /** Monthly recurring value of one payment: quarterly divided by three, weekly times 52 / 12. */
  function monthlyRecurringCents(cents, period) {
    var months = (PERIODS[period] || PERIODS.monthly).months;
    return Math.round(Number(cents || 0) / months);
  }

  var catalog = {
    version: "2027-01-02",
    currency: "PHP",
    periods: PERIODS,
    tiers: TIERS,
    byTier: byTier,
    publicTier: byTier.coaching,
    legacy: LEGACY,
    formerNames: FORMER_NAMES,
    peso: peso,
    pesoExact: pesoExact,
    totalText: totalText,
    taxNote: TAX_PERCENT ? null : TAX_NOTE,
    taxPercent: TAX_PERCENT,
    withTax: withTax,
    product: product,
    productIds: Object.keys(products),
    knownPrices: knownPrices,
    classifyPayment: classifyPayment,
    monthlyRecurringCents: monthlyRecurringCents,
    DAY_MS: DAY_MS
  };
  global.AthlevoOffers = catalog;
})(typeof window !== "undefined" ? window : globalThis);
