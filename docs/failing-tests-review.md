# The 33 test files that already fail on production main

Reviewed Dec 16 2026 on the staging branch. The same 33 files fail on production main (`a6b31e6`);
this branch adds no new failure. None of them shows a broken security check, a data-loss path or
a payment fault. Each was read to the failing assertion.

## Stale tests for removed or changed behaviour (no product risk)

* **Paid-app tests, now obsolete (the app is free):** access-guard, paywall, performance-locks,
  paymongo-ui, whop-pending-claim, auth-setup-safety ("paid users go to Train"),
  service-worker-cache and access-guard ("no 3-day trial copy": the words are in the unreachable
  old pricing screen). These go away with the dormant Pro screens.
* **coach-limit:** checks the old free-tier AI Coach message limit. The AI Coach chat is retired.
* **Landing redesign:** landing-performance-identity (22 checks for an earlier homepage layout),
  diagnostic-redesign (old social-proof copy).
* **Design-system sweeps:** design-tokens, typography, layout-system, consistency-pass,
  fluid-interactions phase 1 and 2, ui-foundation. They count CSS literals that later UI work added.
* **UI wording or layout moved:** activity-cards, recognition-pipeline, reanalyze-backfill,
  sport-classification, workout-structure, ux-polish, training-data-ux ("one primary action"),
  morning-readiness (the daily pop-up was switched off on purpose), coach-athlete-detail-ui,
  android-native-regressions (screen list), android-release-blockers (a marker it searches for).
* **Patterns that no longer match code that still works:**
  - social-auth "only the publishable key": the key moved to `js/appEnvironment.js`; still the publishable key, no secret.
  - training-data-ux "a live connection blocks a second user": the guard is there, called with one more argument.
  - intervals 8b: incremental sync now uses two bounded windows instead of one; still bounded.

## Test-environment problems (not the app)

* assessment-ui: needs `jsdom`, which is not installed here.
* plan-generation: reads a file through the path `../Athlevo ai/...` (your Desktop folder name).
* trends-analytics: date-dependent fixture; the security checks before it pass.

## Worth fixing later (low risk to coaching workflows)

* trends-analytics and intervals touch training-history data that Coach Studio shows. Both are
  test-fixture problems, not data errors, but they should be repaired so these areas are covered.
