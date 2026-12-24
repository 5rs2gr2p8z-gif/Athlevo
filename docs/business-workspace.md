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
