# Fuel pilot: turning it on

Both scripts are applied to staging (2026-12-24, with the two testers in `scripts/staging/seed-fuel-accounts.sql`). Nothing is applied or switched on in production; every step there needs Dean's approval.

1. Check that `migrations/2026-09-30_fuel_tracking.sql` is applied, then run
   `20261224000100_ai_usage_and_spend_limits.sql` and `20261224000200_fuel_access.sql`.
2. Deploy. Fuel stays closed until step 3. Existing AI features start recording their cost.
3. Set `FUEL_MODE=pilot` and add each tester (the SQL is at the top of `..._fuel_access.sql`).

To close Fuel at once: `FUEL_MODE=off` and redeploy. Logged meals are kept. To undo the tables, use the rollback files.

| Setting | Default | Meaning |
| --- | --- | --- |
| `FUEL_MODE` | `off` | `off`, `pilot` (named testers) or `open` |
| `FUEL_SCANS_PILOT`, `_COACHING`, `_PLAN` | 120 | photo scans per person per month |
| `FUEL_SCANS_FREE` | 5 | the same, for free accounts (only when `open`) |
| `FUEL_AI_BUDGET_DAY_USD`, `FUEL_AI_BUDGET_MONTH_USD` | 3 and 25 | Fuel photo analysis stops at this cost |
| `AI_BUDGET_DAY_USD`, `AI_BUDGET_MONTH_USD` | no limit | **all** AI features stop at this cost |
| `AI_BUDGET_USER_DAY_USD`, `AI_BUDGET_USER_MONTH_USD` | no limit | the same, for one account |
| `AI_DAILY_REQUEST_LIMIT` | 200 | AI requests per account per day |
| `FUEL_ANALYSIS_MODEL` | `gpt-5.5` | OpenAI models only, see `lib/server/fuelVision.js` |

Costs so far, for accounts in `ADMIN_USER_IDS`: `GET /api/providers?action=ai_usage_report&days=30`.

## A standalone Fuel app

It signs in with the same Supabase account and calls the same endpoints: `/api/fuel/status`,
`/api/fuel/analyze-meal` and `/api/fuel/meals`. Meals, scans and access belong to the account, not the app.
A paid Fuel plan, from any store or payment provider, becomes one `plan` row in `fuel_entitlements`,
written by that provider's verified payment notice. Nothing sells or writes one yet.
