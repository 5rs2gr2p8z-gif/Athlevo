# Release Dec 12: database packages

Reviewed SQL for the first-athlete release. Checksums are in `SHA256SUMS`.

| Package | File | Purpose |
|---|---|---|
| A · 100 | `20261211000100_security_fixes.sql` | S1 role self-escalation, S2 public entitlement view, S3 trial for others, S4 `handle_new_user` callable, S5 `set_updated_at` search path |
| A · 200 | `20261211000200_analytics_event_names.sql` | Analytics event names: format rule instead of the July list that drops current events |
| A · 300 | `20261211000300_missing_tables_in_use.sql` | `notification_preferences`, `athlete_metrics`, two `activities` indexes |
| E | `20261212000100_workout_report_screenshots.sql` | Private `workout-reports` bucket, own-folder storage rules, `screenshot_paths` column + check |

Each has a `.rollback.sql`. Apply order: A 100, 200, 300, then E. Roll back in reverse.

## Production status

**Not applied to production.** Each package needs Dean's separate, explicit approval.
Package A also needs Dean to confirm admin ownership and to be available for the post-deployment tests.

## Staging validation (Athlevo Staging, qozxrczcnicegqcvsgyl), 2026-12-11

Scripts: `scripts/staging/package-a-checks.sql`, `package-e-checks.sql`, `schema-fingerprint.sql`.
Both check scripts run in one transaction that is rolled back, so they change nothing.

### Package A

- Before applying: S1–S5 confirmed open. D1 rejected `workout_report_submitted`; D2 reminder settings failed (table missing).
- Applied as 3 recorded migrations. **41 / 41 checks pass:**
  - **Security:** athletes and coaches cannot change their own role, the entitlement view is closed to signed-in and anonymous users, trials can only be started for yourself, and `handle_new_user` cannot be called from the app.
  - **Athletes:** edit own profile, start own trial, see only their own 5 published workouts and own coach assignment, mark own workout complete, cannot edit another athlete's workout.
  - **Coaches:** Coach Dean sees exactly 3 assigned athletes and 15 workouts, not the unassigned athlete. The second coach sees none of Dean's athletes, workouts or assignments. Coaches cannot change roles.
  - **Admin/server:**
    - sign-up always creates an athlete (even when it asks for admin);
    - the server can promote to coach, grant admin directly and start trials;
    - the admin tool refuses to grant or remove admin by email (unchanged behaviour);
    - an admin cannot change their own role from the browser.
  - **Analytics:** current and legacy event names save; malformed names are refused.
  - **Reminders:** save/change own settings; writing another athlete's settings and invalid times are refused.
- Rollback: schema fingerprint equals production exactly on columns, indexes, policies, function rights/config, table/view rights, triggers and the trial function body. One intentional difference: the restored event-name rule is `NOT VALID`, so events saved while the fix was live do not block the rollback.
- Reapply: fingerprint identical to the first apply; all 41 checks pass again.

### Package E

- Applied as a recorded migration. **27 / 27 checks pass:**
  - **Bucket and existing data:** the bucket is private, 5 MB, JPEG/PNG/WebP only; existing reports get an empty screenshot list.
  - **The athlete themself:**
    - uploads only into `<own id>/<session id>/`;
    - can't upload into another athlete's folder or outside a session folder;
    - can't make the bucket public;
    - can save a report with their own screenshot, but a report pointing at another athlete's file, using `..`, or holding more than 3 screenshots is refused;
    - sees their own file, can't rename it (no update rule), and can delete it.
  - **Other athletes** can't see, read or delete it.
  - **Assigned coach:** no direct storage access (links come only from the server); sees the report and its path; can't upload into the athlete's folder.
  - **Unassigned coach:** sees neither the report nor the file.
  - **Anonymous visitor:** can't see or upload.
  - **Server and account deletion:**
    - the server can read the file to sign a link;
    - deleting an account removes that athlete's reports and leaves other athletes untouched;
    - files are not removed by the database, which is why `delete_account` stage 2b deletes them through the Storage API first (requires `WORKOUT_SCREENSHOTS_ENABLED=1`).
- Rollback: public schema and storage rules return exactly to the Package A state. The empty bucket stays: Supabase blocks direct SQL deletes from storage tables, so the rollback note now says to remove it through the Storage API if wanted. It is unreachable without the rules.
- Reapply: fingerprint identical to the first apply.

### Supabase security advisor after both packages

No new findings. Remaining items predate the packages:
- 13 server-only tables with RLS and no policies (intended);
- `athlevo_is_active_coach_of` callable (used by the access rules; it only answers about the caller's own coach relationship);
- `ensure_free_trial` callable (intended, now self-only);
- leaked-password protection off (dashboard setting).

### Not testable in SQL; covered by the browser acceptance test

- File type and 5 MB limits (enforced by the Storage API on upload).
- Signed 10-minute coach links (Storage API).
- Account deletion removing files (server + Storage API).
