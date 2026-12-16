# Athlevo Coach Studio · Phase 1

Route: `/athlevo-coach-studio` (served from `coach-studio.html`). API: `/api/coach-studio` → `api/providers/index.js?action=coach_studio` (no new serverless function; the deployment stays at 12).

## What already existed and is reused

| Existing piece | Used for |
|---|---|
| `profiles.role` (athlete / coach / admin) + `ADMIN_USER_IDS` | Who may open Coach Studio and who is an administrator |
| `coach_athlete_assignments` (active, `read`/`read_write`) | Coach scope and write permission |
| `training_sessions`, `workout_execution_records` | Planned sessions, reports, RPE, feeling, pain, skips, adherence |
| `coach_attention_reviews` (`workout:<session>`) | "Reviewed" state of training reports (same as the coach workspace) |
| `daily_readiness` | Pain, energy, soreness check-ins |
| `coach_messages` | Last coach interaction, unanswered athlete messages, report replies |
| `coach_notes` | Internal notes |
| `race_results`, `profiles.race_date` | Upcoming races, post-race, new results |
| `plan_signups` | Paid checkouts, read as *inferred* enrollments (never modified) |
| `lib/server/coachRoles.js`, `coachAssignments.js` | Role resolution |
| Coach workspace endpoint `coaching_dashboard_report_respond` | Coach's own reply to a report |

`subscriptions` (app entitlement: free/essentials/performance/elite) is a different concept from the coaching tier and is not used for tiers.

## New (additive only): `db/coach-studio/20261216000100_coach_studio_phase1.sql`

`coaching_enrollments`, `coach_studio_actions`, `coach_studio_action_events`, `coach_studio_checkins`, `coach_studio_onboarding`, `coach_studio_settings`, `coach_studio_audit_log`, and one trigger function. Nothing existing is altered. RLS enabled and forced, no client policies, all privileges revoked from `anon` and `authenticated`; audit log and action history are append-only even for the service role. Rollback file alongside.

## Server (`lib/server/coachStudio/`)

* `access.js` role + scope. Coaches: active assignments only; writes need `read_write`. Admin: every coached athlete (assignments, enrollments, paid sign-ups matched by email). Prices, payments, MRR, cash, settings and audit are admin-only.
* `engine.js` deterministic attention (red / amber / green / gray) and priority-action candidates, each with a plain-language reason and a dedupe key. The unique index on `dedupe_key` makes duplicate alerts impossible. Conditions that disappear close their action (`condition_cleared`); pain never auto-closes.
* `enrollments.js` renewal buckets, cohorts and business metrics.
* `endpoint.js` operations: bootstrap, overview, athletes, athlete, actions, action_update, reports, report_review, checkins, checkin_save, note_add, renewals, enrollment_save, onboarding, onboarding_mark, analytics, settings_save, audit.

## Coaching tier, price and legacy arrangements

Tiers are `plan`, `guided`, `performance`, taken from `js/offerCatalog.js` (see `docs/offers.md`). An enrollment keeps three things apart: the **tier** (what coaching the athlete gets), the **price actually paid** (`price_cents`, never rewritten), and any **legacy arrangement** (`legacy_arrangement`, e.g. `guided_2997`, `vip_7998`) with a free-text `entitlements_note` for extra benefits they keep. Today's list price is shown next to the paid price for admins only. Nothing re-prices, migrates or charges an athlete.

## Metric definitions

* **Active athletes**: enrollment (recorded or from a paid sign-up) covering today.
* **MRR**: each active, unpaused enrollment's price per month; quarterly ÷ 3. Not cash.
* **Cash collected**: paid `plan_signups` this month. Manual/GCash payments are not included.
* **Renewal rate**: enrollments that ended in the month with a known outcome; renewed ÷ (renewed + not renewed). Renewed = marked renewed or a next period starting within 14 days. Pending decisions excluded.
* **Churn**: 1 − renewal rate on the same cohort.
* **Average duration**: observed months from first enrollment to latest period end (or today).
* **Onboarding completion**, **check-in completion**, **unresolved concerns**, **coach workload / median reply / median resolution**: defined on screen.
* **Legacy arrangements**: active enrollments on a legacy arrangement, their MRR at the price paid and at today's list price.
* **Lifetime value**: deliberately not shown.

## Tests

* `node tests/coach-studio-engine.test.mjs` (pure; part of the normal suite)
* `tests/coach-studio-api.integration.mjs` needs Postgres + PostgREST with the migration and `db/coach-studio/staging-seed-coach-studio.sql` (instructions in the file).

## Staging

1. Apply `db/coach-studio/20261216000100_coach_studio_phase1.sql` to Athlevo Staging.
2. Run `scripts/staging/seed-test-accounts.sql`, then `db/coach-studio/staging-seed-coach-studio.sql`.
3. `node scripts/local-staging.mjs`, open `http://localhost:4173/athlevo-coach-studio` and sign in as Coach Dean (administrator in staging) or Second Coach (coach).
