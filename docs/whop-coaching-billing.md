# Whop coaching subscriptions

Status: **merged and live on athlevo.org with billing OFF (Dean approved "billing off", 2026-12-20).** Nobody can start a subscription. Steps 1 to 5 below are done; 5b, 6 and 7 are left.

## Update, 2026-12-20: one public offer

Athlevo Coaching replaces Plan and Guided for new athletes (prices in `docs/offers.md`). Not in production yet.

- **Invitations:** one invitation opens one service. Athlevo Coaching shows three billing options with monthly selected; a private invitation (₱999 plan or ₱4,998 1-on-1) shows only that option. Earlier Guided invitations open Athlevo Coaching. A newer invitation used by someone still at checkout replaces the older one.
- **Database:** `20261221000100_athlevo_coaching_offer.sql`, after the original migration, which must not be run again. It changes no existing row and works with the earlier server code too, so run it before deploying.
- **Whop plans** (hidden, PHP, ₱0 initial, 7-day trial, tax on top): ₱599 every 7 days, ₱1,999 every 30, ₱4,599 every 90, ₱4,998 every 30. The existing ₱999 plan is reused. The ₱1,998 plan stays recognised for anyone already on it.
- **Vercel settings:** `WHOP_COACHING_VARIANT_WEEKLY`, `_MONTHLY`, `_QUARTERLY`, `_ONE_ON_ONE`, next to the existing `_PLAN` and `_GUIDED`. Set them before or with the deploy: billing counts as configured only when the three Athlevo Coaching ids are present.
- **Whop is the truth:** if an athlete pays in an older checkout tab, the record follows the plan Whop bills.
- **When billing is switched on:** replace the Messenger buttons with the working checkout.

## Four ways in (2026-12-27)

| Who | Link or place | What happens |
|---|---|---|
| Ready to pay | `athlevo.org/join` (also `?period=weekly`, `?period=quarterly`) | No trial. Charged today, then every 30, 7 or 90 days. Monthly is preselected. |
| Wants to try first | `athlevo.org/trial`, or a single-use link from Coach Studio, Trials & Billing | 7-day free trial, first charge on day 8. New athletes only, once. |
| Free app only | `athlevo.org` | Normal registration. No payment page. |
| Paid by hand (GCash, bank) | Coach Studio, athlete, Subscription, Record enrollment | No Whop checkout. Both links above answer "managed personally". |

`/join` uses `coaching_subscriptions.kind = 'direct'` and `db/whop-billing/20261227000100_direct_checkout.sql`. It opens a **fixed,
hidden, no-trial Whop plan**, one per billing option, made by hand under Athlevo Coaching Membership on 2026-12-27: weekly
`plan_4BUucrYMEk3sV` (₱599), monthly `plan_3pGWMhZQ4tgao` (₱1,999), 3 months `plan_GVaCzhEaR6wbL` (₱4,599). They are the production
defaults in `coachingBillingConfig`; `WHOP_COACHING_VARIANT_DIRECT_WEEKLY`, `_MONTHLY`, `_QUARTERLY` override them, and staging needs
its own sandbox plans there. If one is missing or is a trial plan, `/join` closes and shows the GCash option.

**Why fixed plans:** until 2026-12-27 `/join` sent Whop inline plan terms, which needs the `plan:create` permission. The live key does not
have it (the sandbox key does), so Whop answered 403 to every paid checkout. **Renewal links still send inline terms**, because each
client's price differs, so they need "Create plans" on the live key before anyone opens one. Never press "Save product" on that
product in Whop's editor: it shows the monthly trial plan without its trial.

When card payment cannot open, `/join` says nothing was charged and offers GCash by Messenger with the same account.

It obeys the same switch as the trial
(`WHOP_COACHING_BILLING_ENABLED`). Both links share the athlete's one pending checkout reference: a second live membership from it
is reported in Coach Studio, never applied. Apply the database update **before** deploying the code. To undo: deploy the previous
version first, then run the `.rollback.sql` (it refuses once someone has bought directly).

If `20261223000200_manual_renewals.sql` is ever run again, run `20261227000100_direct_checkout.rollback.sql` first and this update after it.

## What it does

- Coaches create single-use trial invitation links in Coach Studio (**Trials & Billing**).
- The athlete opens `/trial?invite=…`, chooses a billing option, creates an account or signs in, and reads the price, first billing date, renewal terms and cancellation instructions. They tick a confirmation box and then authorize recurring payment in Whop's embedded checkout.
- Whop runs a 7-day free trial with no charge. On day 8 it charges automatically, then at the end of every billing period, unless the athlete cancelled.
- Whop's signed webhook activates coaching. That means a coaching enrollment plus an assignment to the inviting coach, synchronized with the trial dates. Renewals, cancellations, failed payments, refunds, disputes and expiry all update through the same path.
- The athlete manages everything at `/subscription`: their tier, status, trial end or next billing date, payment method (on Whop's billing page), cancel and undo cancel.
- A daily cron at 8 AM Manila emails a reminder 48 to 72 hours before the first charge. Whop also sends its own reminder.

## Existing athletes are protected

- Migration `db/whop-billing/20261218000100_whop_coaching_billing.sql` backfills **every existing account** as `legacy_manual` + `legacy_protected` in `athlete_billing_accounts`.
- A database trigger refuses to switch a protected account to Whop billing. It also refuses to remove the protection unless the session sets `athlevo.allow_legacy_migration = on`, which is reserved for the future migration.
- An invitation can only be redeemed by a new account. Any account created before the cut-off, or with existing coaching (an enrollment or an active assignment), gets "managed personally by the Athlevo team" and no checkout.
- Whop-created enrollments are refused for anyone who is not `whop_managed`.
- Ending a Whop subscription closes only the enrollment and assignment that the subscription itself created.
- The old Pro tables (`subscriptions`, `payment_transactions`, `pending_whop_entitlements`) are not touched. Old Pro webhooks pass through to the original code unchanged.

## Webhook safety

- Signature: Standard Webhooks HMAC, verified before anything else (existing verifier).
- Idempotency: `whop_webhook_events` is keyed by Whop's `webhook-id`. A retry or duplicate is a no-op.
- Ordering: Athlevo re-reads the membership from Whop's API on every delivery and ignores stale snapshots (`updated_at`).
- Retries: any processing error returns 500 and is recorded, so Whop retries with the same id.
- Ownership: only memberships whose metadata carries an Athlevo checkout reference, or whose plan is one of the coaching plans, are handled. Everything else is ignored.
- No card data: Athlevo stores ids, statuses, dates and amounts only. Card, wallet, address and IP fields are stripped from the stored payload.

## Staging setup (Dean's steps)

1. **Whop sandbox account.** Sign up at sandbox.whop.com (Claude cannot create accounts for you).
2. In the sandbox, create:
   - A product "Athlevo Coaching (sandbox)".
   - A plan **Athlevo Plan**: renewal, PHP, initial price 0, renewal price 999, billing period 30 days, free trial 7 days.
   - A plan **Athlevo Guided**: same, renewal price 1,998.
   - Payment methods: cards and Apple Pay. GCash is one-time only on Whop, so it cannot be used for recurring billing.
   - An API key with permission to read memberships, payments and plans, create checkout configurations, and update memberships.
   - A webhook to `https://<staging-domain>/api/whop/webhook` for: membership.activated, membership.updated, membership.deactivated, membership.trial_ending_soon (optional), payment.succeeded, payment.failed, refund.created, refund.updated, dispute.created.
3. **Staging Vercel env vars**: enter these yourself in Vercel. Do not paste secrets into chat.
   - `WHOP_ENVIRONMENT=sandbox`
   - `WHOP_COACHING_API_KEY=<sandbox api key>`
   - `WHOP_WEBHOOK_SECRET=<sandbox ws_ secret>` (staging only)
   - `WHOP_COACHING_VARIANT_PLAN=<plan id>`
   - `WHOP_COACHING_VARIANT_GUIDED=<plan id>`
   - `WHOP_ACCOUNT_ID=<sandbox biz id>` (optional)
   - `WHOP_COACHING_BILLING_ENABLED=true`
   - `CRON_SECRET=<random>`
   - `APP_URL=https://<staging-domain>`
4. **Staging database**: run the migration SQL in Supabase project `qozxrczcnicegqcvsgyl` (staging only). The rollback is in the same folder.
5. **Apple Pay**: register the staging domain in Whop's Apple Pay domain settings. The domain-association file is already rewritten in `vercel.json`.
6. **End-to-end check** with Whop sandbox test cards:
   1. Invite, sign up, then check the trial and Coach Studio "Trial active".
   2. Cancel during the trial. There should be no charge and coaching should run to the trial end.
   3. Run a new trial to conversion: the first charge succeeds and the status becomes "Paying".
   4. Use a declining card for a failed payment: the status becomes "Payment failed" and a follow-up appears.
   5. Refund in Whop.
   6. Replay a webhook from Whop's dashboard and check that nothing changes.
   7. Sign in as an existing athlete and check that the page says "Managed by the Athlevo team".

## Production release (only after Dean approves the staging results)

Each step is safe on its own: nobody can start a subscription until step 6. Steps marked **Dean** involve a secret or an identity check.

| # | Step | Who | Undo |
|---|---|---|---|
| 1 | Run `20261218000100_whop_coaching_billing.sql` on production Supabase (`hqwdehqsllyvrcnlcytj`), **once**. This moment becomes the cut-off: every account that exists then is protected as `legacy_manual`. Do not re-run it later, because the backfill would also protect accounts created since. | Claude, after approval | `.rollback.sql` |
| 2 | Check that protected accounts = all accounts, with 0 `whop_managed`. | Claude | none needed |
| 3 | Merge `feat/whop-coaching-subscriptions` into `main`. Billing stays off without the variables below, and existing Whop Pro deliveries go to the original handler unchanged. | Claude, after approval | Vercel Instant Rollback |
| 4 | In live Whop, create two **hidden** plans: PHP, ₱0 initial, 7-day trial, every 30 days, ₱999 (Plan) and ₱1,998 (Guided), cards and Apple Pay. Change no existing product or plan. **Tax:** added on top (Dean, 2026-12-20), which is the live account's existing setting, so change nothing. Athletes pay ₱1,118.88 (Plan) or ₱2,237.76 (Guided) with a Philippine billing address, and our pages show the tax and total before the trial starts. Add the 10 payment, refund, dispute and membership events used on staging to the **existing** live webhook. | Claude, after approval | Archive the plans |
| 5 | Vercel `athlevo-ai`, Production only: `WHOP_ENVIRONMENT=production`, `WHOP_COACHING_VARIANT_PLAN`, `WHOP_COACHING_VARIANT_GUIDED`, `WHOP_ACCOUNT_ID`. | Claude | Remove them |
| 5b | Same place: `WHOP_COACHING_API_KEY` (live key that can read memberships, payments and plans, create checkout configurations and update memberships) and `CRON_SECRET` (new random value). | **Dean** | Remove them |
| 6 | Set `WHOP_COACHING_BILLING_ENABLED=true` and redeploy. | Claude, on Dean's go | Set to `false` and redeploy |
| 7 | One real trial with Dean's own new account and card. Check the amount (including tax, on Whop's checkout), dates, Coach Studio and the reminder email, then cancel before the first charge. | **Dean** | Cancel |

Never set `WHOP_COACHING_TEST_TRIAL_DAYS` or `WHOP_COACHING_TEST_PERIOD_DAYS` in production. The code ignores them there anyway.

**Switching off after real athletes subscribed:** `WHOP_COACHING_BILLING_ENABLED=false` stops new checkouts only. Renewals, cancellations and webhooks keep working. Do not run the database rollback while real memberships are live, because Whop would keep charging them.

**Read-only production check, 2026-12-19:** the tables this migration builds on exist, none of its new tables do yet, and the enrollment source rule matches the one it replaces. `RESEND_API_KEY`, `ATHLEVO_INVITE_FROM_EMAIL`, `APP_URL` and `WHOP_WEBHOOK_SECRET` are set. No `CRON_SECRET` or coaching variable was listed.

**Done in production, 2026-12-20:** migration run once (15 accounts, all protected, 0 Whop rows, legacy fingerprints unchanged). Merged as fe16f0f and 1142182. Live hidden product `prod_IEIQDP4lpYSb4` with Plan `plan_BD4OWrHE7IjQD` and Guided `plan_goKNRLwmns8Bz`. The existing live webhook went from 5 to 10 events; `api/whop/webhook.js` ignores the added ones for non-coaching members. The four step 5 settings are saved.

**Not provable on staging:** sign-up with email confirmation (staging refuses made-up addresses) and delivery of the reminder email (no email key there). Step 7 covers both.

## Tests

- `node tests/whop-coaching-billing.test.mjs`: configuration, environment guard, disclosure, webhook routing (coaching vs legacy Pro vs bad signature), retries, endpoint operations, cancellation timing, reminder cron, Coach Studio funnel.
- `PGLITE_DIR=<path to @electric-sql/pglite> node tests/whop-coaching-billing-db.test.mjs`: the full lifecycle against real Postgres (PGlite). Covers legacy protection, duplicates, out-of-order events, trial cancel, conversion, renewal, failed payment and recovery, refund, expiry, the rollback, and checking that legacy rows are byte-for-byte unchanged. It is skipped when PGlite is not installed.

## When a card checkout fails (/join)

Code: `lib/server/checkoutWatch.js`, `js/coachingBilling.js`. No database change.

- **GCash fallback.** Every failure on `/join` (prices or account could not be read, the payment page could not be
  opened, the form did not appear, Whop sent the customer back unpaid) shows a "Pay by GCash" card that opens
  Messenger. The same choice, and "I already paid by GCash or bank transfer", sit under a working card form. Choosing
  either removes the card form first. The page never confirms a GCash payment: a coach does, by recording it.
- **GCash only after a check.** For someone signed in, `op=charge_state` asks Whop for their card payments first (by
  checkout, payment page or email). GCash is offered only when Whop answered and shows no successful or pending charge.
  Otherwise the page says not to pay again, and the owner is alerted. It needs Whop's "Read payments" permission.
- **No second charge.** Besides `athlevo_direct_purchase_state`, a card checkout is refused (`paid_directly`) when the
  company records hold a current imported paid period, or direct coaching money from the last 14 days, for the account
  id or its sign-in email. A name alone never blocks anyone. Recording an enrollment in Coach Studio closes that
  athlete's unpaid Whop pages, only when Whop shows no finished or pending charge, and an open form rechecks every 30 seconds and on focus. If a card payment still
  arrives for someone with manual coaching, an alert says "Possible double payment". Refunds are always done by hand.
- **Alerts.** Emails go to `CHECKOUT_ALERT_EMAIL` (up to five, commas), else `SIGNUP_ALERT_EMAIL`, through Resend. The
  same person and problem is emailed at most once an hour. The ones needing action also appear in Coach Studio.
  Off production, `STAGING_EMAIL_ALLOWLIST` still applies.
- **Daily self-test.** Runs with the reminders cron, or on demand with
  `GET /api/providers?action=coaching_billing&op=health` and `Authorization: Bearer $CRON_SECRET`. It compares the three plans with the
  code, opens one unused payment page per plan and deletes it. It cannot charge anyone.
- **Following a payment.** `watchPayments()` checks each card payment of the last 20 hours: charge, one coaching period, a
  coach, one row in the Business records. The owner gets one email when all is right, or one when something is missing
  after 10 minutes. It runs on `payment.succeeded`, with the daily cron, and on `GET ?action=coaching_billing&op=watch`,
  which anyone may call: it returns `{ ok, checkout_open, activity }`, where `activity` is a code that changes when a
  payment, checkout or Whop message does. The hourly caller is the database itself:
  `db/whop-billing/20261230000100_hourly_payment_check.sql` (on staging since 2026-12-30; production waits for approval).
  Never add a second caller: check `cron.job` first.
- **Whop permission.** Closing a page needs `checkout_configuration:delete` on the API key. Without it nothing breaks,
  but unpaid pages stay open in Whop, and the self-test opens one page a day instead of three. On 2026-12-28 the
  production key did not have it.
- **Known limit.** Deleting a checkout does not stop a card form that has already loaded (sandbox, 2026-12-28). An open
  page withdraws its own form within 30 seconds, but a page that is offline or asleep cannot. If it is then paid, the
  owner gets the "Possible double payment" alert and the refund is done by hand.
