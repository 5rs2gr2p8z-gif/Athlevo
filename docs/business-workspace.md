# Business workspace (Phase 1)

Company finances inside Coach Studio, for the founder only.

- **Access:** `BUSINESS_OWNER_USER_IDS` (server setting) and the administrator role, both checked on every request. Unset means nobody. Other administrators keep Coach Studio, clients' own prices and billing details; they no longer receive company totals.
- **API:** `/api/providers?action=business` → `lib/server/business/`. Reads billing records, writes only `biz_*` tables.
- **Database:** `db/business/20261224000100_business_phase1.sql` (additive) with a rollback. Needs the Whop billing migrations up to `20261223000300`.
- **MRR** comes only from subscription periods (weekly × 52 ÷ 12, quarterly ÷ 3, each client's agreed price). **Cash** comes only from payments. Trials are never revenue.
- **Imports:** CSV or .xlsx, checked row by row before anything is recorded. Repeats are refused by the database. An import can be undone. Coach Studio's own periods always win over an import.
- **Advertising:** spend is recorded only for campaigns the founder confirmed as Athlevo's.
- **Whop payments:** off until `WHOP_REPORTING_API_KEY` (a separate key that can only read payments) is set. The payment format matches the messages Whop sent to staging. The fee lines follow Whop's documentation and still need a check with a real key.

## Turning it on
1. Apply the migration. 2. Set `BUSINESS_OWNER_USER_IDS`. 3. Deploy. Before step 1 the page says the update is missing; before step 2 nobody can open it.

Automatic deployments are off for this branch (`git.deploymentEnabled` in `vercel.json`), because previews of the live project use the production database. Remove that line before merging. Staging previews are deployed by hand to `athlevo-staging`, with `BUSINESS_OWNER_USER_IDS` set for this branch only.

## Tests
`node tests/business-metrics.test.mjs` and `PGLITE_DIR=... node tests/business-db.test.mjs`.

## Sales CRM (phase 2)

Database: `db/business/20261224000200_business_crm.sql` (+ rollback), after phase 1. Tables `biz_leads` and `biz_lead_events`.
Code: `lib/server/business/leads.js` (rules), `leadsEndpoint.js` (operations), `js/coachStudioLeads.js` (page). Tests: `tests/business-crm.test.mjs`.

- The stage is read from records (linked account, trial, paid period). Only "contacted" and "lost" are chosen by hand.
- Paid before registering: the lead is "pending onboarding" (`paid_cents` set, `settled_at` and `athlete_id` empty). Amount, payment date, length, plan and coaching start are separate; what is unknown stays empty.
- Linking is always confirmed by the founder. A match is offered only when the account's verified sign-in email is the lead's email. A link is final.
- Linking a payer can record the paid period in Coach Studio, and protects the account from the free trial unless Whop already bills it. The first price is never used as a renewal rate.
- A cash record is created only when the payment date is known, through the same duplicate checks as an import.

Coach Studio also reports a paid period that has not started as "upcoming", so it is no longer counted as active or in its MRR.

## Operating expenses

`db/business/20261224000300_business_expenses.sql` adds `biz_expenses` (after phase 1). The founder types each expense on the Expenses page; the same amount on the same day must be confirmed as separate. Advertising and payment fees keep their own place, so nothing is counted twice.

Typed by hand while Whop reading is off (`WHOP_REPORTING_API_KEY` not set): payments, subscription periods, ad spend and expenses here; enrollments on the athlete's Subscription tab.

## Operations (January 2027)

Migration `db/business/20261225000100_business_operations.sql` adds `biz_reviews`, `biz_whop_held` and `biz_targets`, the
source `meta`, and the days a Meta run covered. Until it is applied the dashboard works as before and the new pages answer 503.

- **Review** lists what only the founder can answer: coaching dates of a payment, renewal prices, look-alike names, amounts
  that do not match, payments without a name, and a Whop payment that may already be typed by hand. The usual plan length of
  an amount is shown as a hint and never filled in. Answers write `biz_*` tables only; a current plan of a client with an
  account is still recorded in Coach Studio, because that is what keeps the trial paywall away.
- **Whop duplicates.** A payment with the same amount as a hand-typed one (also after removing Whop's 12% tax) within 7 days
  for the same or a similar name, or 3 days for another name, waits in `biz_whop_held` and counts nowhere until answered.
  Later refunds go to the client of the payment it was matched with. The sync never writes to `coaching_*`.
- **Meta** (`metaSync.js`) is off until `META_ADS_READ_TOKEN` and `META_ADS_ACCOUNT_IDS` are set. It sends GET requests only,
  refuses a token with a permission to manage ads, reads pesos only, and stops two days before today. New campaigns wait in
  Review. A run with nothing waiting marks its days as covered, so days without spend count in CAC, ROAS and profit.
- **Trial to paid** counts recorded trials of all athletes; running trials are left out of the rate, and test accounts can be
  left out with "Not a client".
- **Retention**: a plan counts as renewed when another starts within 21 days after it ends, and has no result before that.
  Lengths of plans without recorded dates come from `estimates.js` and are labelled Estimated.
- **Targets** hold from their month until a later month has its own. Recorded values are compared first, estimates separately.

Tests: `PGLITE_DIR=... node tests/business-operations.test.mjs`.
