# Business workspace (Phase 1)

Company finances inside Coach Studio, for the founder only.

- **Access:** `BUSINESS_OWNER_USER_IDS` (server setting) and the administrator role, both checked on every request. Unset means nobody. Other administrators keep Coach Studio, clients' own prices and billing details; they no longer receive company totals.
- **API:** `/api/providers?action=business` → `lib/server/business/`. Reads billing records, writes only `biz_*` tables.
- **Database:** `db/business/20261224000100_business_phase1.sql` (additive) with a rollback. Needs the Whop billing migrations up to `20261223000300`.
- **MRR** comes only from subscription periods (weekly × 52 ÷ 12, quarterly ÷ 3, each client's agreed price). **Cash** comes only from payments. Trials are never revenue.
- **Imports:** CSV or .xlsx, checked row by row before anything is recorded. Repeats are refused by the database. An import can be undone. Coach Studio's own periods always win over an import.
- **Advertising:** spend is recorded only for campaigns the founder confirmed as Athlevo's.
- **Whop payments:** recorded from stored Whop messages (see below). The fee Whop kept is read for each recorded card payment and filled in once it is certain (`takeFees`). Reading the whole list from Whop, for missed messages, is off until `WHOP_REPORTING_API_KEY` (a separate key that can only read payments) is set. The payment format matches the messages Whop sent to staging. The fee lines follow Whop's documentation and still need a check with a real key.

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
- **Meta**: see the next section.
- **Trial to paid** counts recorded trials of all athletes; running trials are left out of the rate, and test accounts can be
  left out with "Not a client".
- **First plan to second, second to third** (`journey.js`): only plans that ended at least 21 days before the day asked
  about are judged. Plans still running, and early renewals of them, wait under "Too early to judge". One payment that
  covered several periods is one plan. A rate needs 10 ended plans. Lengths noted "Assumed" are marked as estimates.
- **Baseline** (`op=baseline&month=2026-12`): one month as it stood on its last day, beside the current month. It is
  recomputed from the records, so a later correction to December is included. The conversion figures use plans that ended
  in the 90 days up to 21 days before that day. No table is added.
- **Service figures** (`service.js`): account and first workout after the first payment, workouts reported, app visits,
  reply times. They cover only paying clients with an Athlevo account and always say how many that is. They sit beside
  renewals and do not explain them.
- **Four kinds of revenue** stay apart on the dashboard: cash collected, active coaching per month (MRR), the part of MRR
  that Whop renews by itself (`recurringOn`), and coaching paid ahead.
- **Contribution margin**: coaching cash minus refunds, recorded fees and coaching ads. Coach pay stays under expenses.
- **Whop payments as they happen**: payments and refunds are recorded from the messages in `whop_webhook_events` when the
  webhook receives them (`live.js`), when the founder opens a page that counts money, and once a day with the Meta schedule.
  This also runs with `WHOP_REPORTING_API_KEY` set. Whop's payment id prevents doubles,
  also with a later sync. Look-alikes wait in Review, and a payment the founder removed stays removed. The fee
  follows from Whop itself, after the message, on opening the dashboard and once a day. A dispute is not taken off cash until Whop reports a refund.
- **Retention**: a plan counts as renewed when another starts within 21 days after it ends, and has no result before that.
  Lengths of plans without recorded dates come from `estimates.js` and are labelled Estimated.
- **Targets** hold from their month until a later month has its own. Recorded values are compared first, estimates separately.

Tests: `PGLITE_DIR=... node tests/business-operations.test.mjs`.

### Athletes today and freshness (`status.js`)

- Always about today in Manila, whichever dates are chosen. Each person is in one group: on a paid plan; paid, not started;
  start date without a payment; free trial; registered, free. An account whose name belongs to an unlinked payer is left out
  of "free" and named in the explanation.
- Money for coaching that has not started counts in cash on the day it was paid, joins MRR and paying athletes on the first
  coaching day, and is shown apart as "Of which not started yet".
- The open page checks for new records every two minutes and redraws only if something changed. It moves on at midnight.
- Payments sent directly by GCash or bank are not reported to Athlevo by anyone: they count once entered.

Tests: `PGLITE_DIR=... node tests/business-live.test.mjs`.

### Records behind each figure (`breakdown.js`, `op=behind`)
"See records" opens the rows a figure is made of, by the same rules as the figure. `tests/business-behind.test.mjs` holds each total to the dashboard's.

Rules shared by every page:
- **Left** means no new plan within three weeks (`LATE_DAYS`) of the last paid day, or a recorded decision to stop. Until then an athlete is **between plans**: not in MRR or paying athletes, and not lost. Churn is shown for the latest month whose three weeks are over.
- A plan with a price and no payment stays in MRR and is listed under "On a plan, no payment recorded".
- An imported full name that exactly one account has, and nobody else in the records, is read as that account (`sameNames`). Nothing stored changes. A `different_people` answer keeps them apart.
- Campaigns nobody has reviewed do not hide cost figures while they are under 5% of the coaching spend; their amount is shown. Above that the figures wait for the decision.
- An ad account Meta is not read for keeps its days after the last recorded cost open. Its usual daily spend says how much may be missing: together with undecided campaigns under 5% the cost figures stand and the amount is shown, above that they wait and name the account.
- Coach Studio's Overview and Analytics cover athletes with an account only. Company totals are in Business.

### Sign-ups (`signups.js`, `accounts.js`, `op=signups`, `op=person`)

- One row for every athlete account, newest first, paid or not. Accounts come from the sign-in service, because `profiles` gets a row
  only when a person opens the app. If that list cannot be read the page falls back to profiles and says so.
- Registered, paid, scheduled, active, renewed and expired are separate facts (see the top of `signups.js`, and Reports > What each word means).
- **An opened checkout is not a payment and not a payment method.** It is listed apart, puts someone without a payment under Awaiting
  payment for 30 days, and never adds cash or MRR. Coach Studio's billing method follows the same rule (`billingState`).
- Clients on a plan who have no account are named below the list. They count in cash and MRR.

### What each figure counts

- **Cash collected**: every payment in full on the day it arrived, a 3-month payment too, also when coaching starts later.
- **MRR**: only plans whose paid dates include the day. A plan that is paid and starts later joins on its first coaching day, and until
  then is in Paid ahead. 3 months ÷ 3, weekly × 52 ÷ 12.
- **Renews by itself / paid by hand**: MRR split by whether a paid Whop subscription charges again without anyone deciding
  (`automaticOn`). GCash, bank and unknown methods are always by hand. The two parts add up to MRR.
- **Renewed**: a next paid plan within 21 days of the one before, on the day it was paid. One payment for several periods renews once.
  After a longer gap the client came back, and is listed apart.
- Every figure on the dashboard opens its records. `tests/business-signups.test.mjs` and `tests/business-behind.test.mjs` hold the totals together.

## Advertising from Meta

- **New campaigns are sorted by their own ads** (`adSort.js`) at each reading: the same ad as a campaign the founder decided gets
  the same answer; an ad from a page used only by other businesses is left out; an ad from Athlevo's page that offers coaching,
  names no app and leads only to a chat or a coaching page is coaching. All ads of the campaign must agree. Anything else waits in
  Review. A decision is never changed by the rule, automatic answers teach it nothing, and each is in the audit log with its reason.

Migration `db/business/20261225000200_business_ads_daily.sql` (after operations) adds `biz_ad_accounts` and `biz_ad_daily`.

- **Key.** Off until `META_ADS_ACCOUNT_IDS` (numbers, comma separated) and `META_ADS_READ_TOKEN` are set. An account that needs
  its own key uses `META_ADS_READ_TOKEN_<account id>`. Only GET requests are sent. A key without `ads_read`, or with a
  permission to manage ads, is refused, and so is an account that is not in pesos.
- **When.** Daily at 5 AM Manila (`op=ads_cron`, protected by `CRON_SECRET`), when the founder opens Business and the last
  reading is over 3 hours old, and with "Refresh from Meta". Vercel's Hobby plan allows one scheduled run a day.
- **What.** Each campaign and day: spend, impressions, clicks, link clicks, chats, leads and purchases. The first reading
  starts on 2026-01-01; later ones read the last weeks again, because Meta corrects recent days.
- **Only Athlevo.** A campaign nobody has reviewed waits in Review with its spend and is not stored in the daily figures. Once
  confirmed, its past is read on the next sync. While one waits, CAC, ROAS and profit are not shown for the days concerned.
- **Never twice.** One row per account, campaign and day. A reading replaces the days it covers in one transaction. Costs
  recorded earlier for days the daily figures cover stay stored but are left out of the totals.
- **Missing is not zero.** A day is zero only if it was read in full without spend. A failed reading, or an empty answer for
  days that had spend, changes nothing and is shown with its reason on the dashboard and the Advertising page.
- **VAT.** `net_cents` is Meta's amount and `spend_cents` adds the 12% VAT. All totals use the second.
- **Two different ratios.** *Ad-attributed ROAS* is the purchase value Meta traced to coaching ads ÷ spend before VAT, as in Ads
  Manager. When Meta has no value for some purchases it is shown as a minimum, and without any value it is not shown.
  *Revenue ÷ ad spend* is all recorded coaching cash ÷ spend with VAT; it includes returning clients and people who never saw
  an ad. CAC uses recorded new clients.
