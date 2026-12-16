# Athlevo offers (source of truth)

All offer names, taglines, inclusions and prices live in **`js/offerCatalog.js`**. Change them there only.

| Tier | Monthly | Quarterly (90 days) | Product ids (never renamed) |
|---|---|---|---|
| Athlevo Plan | ₱999 | ₱2,500 | `ATHLEVO_TRAINING_PLAN`, `ATHLEVO_TRAINING_PLAN_QUARTERLY` |
| Athlevo Guided | ₱1,998 | ₱5,000 | `ATHLEVO_PLAN_MONTHLY`, `ATHLEVO_GUIDED_QUARTERLY` |
| Athlevo Performance | ₱4,998 | ₱12,000 | `ATHLEVO_COACHING_MONTHLY`, `ATHLEVO_PERFORMANCE_QUARTERLY` |

Legacy (kept for existing athletes, never applied automatically):

* `guided_2997`: Guided at ₱2,997 a month.
* `vip_7998`: VIP Coaching (earlier Elite) at ₱7,998 a month, `ATHLEVO_ELITE_MONTHLY`. Closed to new sales (checkout answers 410); reported under Performance.
* Payments at the original ₱1,998 Plan on `ATHLEVO_PLAN_MONTHLY` read as current Guided.

## Where the catalog is used

* Checkout and webhooks: `lib/server/planSignup.js` builds its products from the catalog. Each checkout stores `list_price_cents` and `billing_period`; each paid row stores an `offer` snapshot and the price actually paid. Checkouts opened before this change (no list price) are accepted at today's price or a legacy price.
* Store pages and the in-app Programs screen: `js/storeCatalog.js` holds a generated block. `node scripts/build-store-pages.mjs` re-syncs it and rebuilds the pages; `--check` fails when stale.
* Landing page and homepage search data: written out literally, checked against the catalog by `tests/offer-catalog.test.mjs`.
* Coach Studio: `lib/server/coachStudio/config.js` and `enrollments.js`.

## Not changed

* The app's own Pro subscription (₱597) is separate and untouched.
* Partner discount codes apply to monthly Guided and Performance unless a code lists other product ids.
* Landing page buttons still open a Facebook enquiry.
