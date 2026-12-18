# Whop coaching subscriptions: Athlevo Plan and Athlevo Guided

Status: **built and tested locally, not deployed.** Production stays off until Dean approves.

## What it does

- Coaches create single-use trial invitation links in Coach Studio (**Trials & Billing**).
- The athlete opens `/trial?invite=…`, chooses Athlevo Plan (₱999) or Athlevo Guided (₱1,998), creates an account or signs in, and reads the price, first billing date, renewal terms and cancellation instructions. They tick a confirmation box and then authorize recurring payment in Whop's embedded checkout.
- Whop runs a 7-day free trial with no charge. On day 8 it charges automatically, then every 30 days, unless the athlete cancelled.
- Whop's signed webhook activates coaching. That means a coaching enrollment plus an assignment to the inviting coach, synchronized with the trial dates. Renewals, cancellations, failed payments, refunds, disputes and expiry all update through the same path.
- The athlete manages everything at `/subscription`: their tier, status, trial end or next billing date, payment method (on Whop's billing page), cancel and undo cancel.
- A daily cron at 8 AM Manila emails a reminder 48 to 72 hours before the first charge. Whop also sends its own reminder.
- Performance is not sold here. It stays private and manual.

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
- Ownership: only memberships whose metadata carries an Athlevo checkout reference, or whose plan is one of the two coaching plans, are handled. Everything else is ignored.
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

## Going live (only after approval)

Create the two plans in live Whop, run the migration on production, set the production env vars with `WHOP_ENVIRONMENT=production`, and only then set `WHOP_COACHING_BILLING_ENABLED=true`. Add the coaching events to the existing live webhook. Do not create a second live webhook.

## Tests

- `node tests/whop-coaching-billing.test.mjs`: configuration, environment guard, disclosure, webhook routing (coaching vs legacy Pro vs bad signature), retries, endpoint operations, cancellation timing, reminder cron, Coach Studio funnel.
- `PGLITE_DIR=<path to @electric-sql/pglite> node tests/whop-coaching-billing-db.test.mjs`: the full lifecycle against real Postgres (PGlite). Covers legacy protection, duplicates, out-of-order events, trial cancel, conversion, renewal, failed payment and recovery, refund, expiry, the rollback, and checking that legacy rows are byte-for-byte unchanged. It is skipped when PGlite is not installed.
