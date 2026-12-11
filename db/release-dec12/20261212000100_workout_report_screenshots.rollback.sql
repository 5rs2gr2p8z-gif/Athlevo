-- Rollback for Package E. Safe to re-run.
-- Removes the column (and any screenshot paths saved in it), the check, the function and the
-- three storage rules. Execution records themselves are untouched.
begin;

alter table public.workout_execution_records
  drop constraint if exists workout_execution_records_screenshot_paths_ok;
alter table public.workout_execution_records
  drop column if exists screenshot_paths;
drop function if exists public.workout_screenshot_paths_ok(uuid, text[]);

drop policy if exists "workout_reports_insert_own_folder" on storage.objects;
drop policy if exists "workout_reports_select_own_folder" on storage.objects;
drop policy if exists "workout_reports_delete_own_folder" on storage.objects;

commit;

-- The bucket itself is left in place. Supabase blocks direct SQL deletes from storage tables
-- (storage.protect_delete, verified in staging on 2026-12-11), so remove it, if wanted, through the
-- Storage API: Dashboard -> Storage -> workout-reports -> Empty bucket -> Delete bucket.
-- With the rules dropped above, no athlete or coach can reach the bucket; only the server can.
-- Reapplying Package E reuses the existing bucket (insert ... on conflict do nothing).
