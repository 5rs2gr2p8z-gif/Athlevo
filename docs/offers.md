# Athlevo offers (source of truth)

All offer names, taglines, inclusions and prices live in **`js/offerCatalog.js`**. Change them there only.

## Sold now (owner, 2026-12-20)

| Service | Price | With 12% tax | Where it appears |
|---|---|---|---|
| **Athlevo Coaching** | ₱599/week | ₱670.88 | Public |
| | ₱1,999/month (default) | ₱2,238.88 | Public |
| | ₱4,599/3 months | ₱5,150.88 | Public |
| Personalized Training Plan (tier `plan`) | ₱999/month | ₱1,118.88 | Private invitation only, for a price objection |
| Dedicated 1-on-1 Coaching (tier `performance`) | ₱4,998/month | ₱5,597.76 | Private invitation only, on request |

* All three Athlevo Coaching options are the same service. There is no tier comparison anywhere public.
* The private alternatives are never in `js/storeCatalog.js`, the landing page, or the trial and subscription pages. A coach offers one by choosing it when creating a trial invitation in Coach Studio; that invitation shows only that service.
* Public pages, the app and `/join` sell paid coaching only (owner, 2027-01-02). The 7-day free trial has its own link, `/trial`, that Athlevo sends on purpose, plus personal invitations from Coach Studio. No public page may link to it (`tests/paid-never-trial.test.mjs`). Tax is added on top, and the total is shown before payment.
* Until the Whop checkout is switched on, the public buttons say "Start Coaching" and open Athlevo's Messenger (`startCta` in `js/storeCatalog.js`, `href` in `js/landingContent.js`).

## Kept for existing athletes, never applied automatically

* Athlevo Plan, Athlevo Guided (₱1,998) and Athlevo Performance, monthly and quarterly, with their product ids (never renamed).
* `guided_2997`: Guided at ₱2,997 a month. `vip_7998`: VIP Coaching (earlier Elite) at ₱7,998 a month.
* Payments at the original ₱1,998 Plan on `ATHLEVO_PLAN_MONTHLY` read as Guided.

## Where the catalog is used

* Whop trials: `lib/server/whopCoachingBilling.js` and the price function in `db/whop-billing/20261221000100_athlevo_coaching_offer.sql` (a test compares them). See `docs/whop-coaching-billing.md`.
* Store page and the in-app Programs screen: `js/storeCatalog.js` holds a generated block with public offers only. `node scripts/build-store-pages.mjs` re-syncs it and rebuilds the pages; `--check` fails when stale.
* Landing page and homepage search data: written out literally, checked against the catalog by `tests/offer-catalog.test.mjs`.
* Coach Studio: `lib/server/coachStudio/config.js` and `enrollments.js`.
* Earlier PayMongo sign-ups: `lib/server/planSignup.js`. Nothing public links to it now; it stays so earlier payments, webhooks and confirmation links keep working.

## Not changed

* The app's own Pro subscription (₱597) is separate and untouched.
* Partner discount codes belong to the PayMongo checkout, which no public page opens now.
