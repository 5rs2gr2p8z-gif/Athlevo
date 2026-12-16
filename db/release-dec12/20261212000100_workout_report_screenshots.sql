-- Package E · Private workout screenshots (Dec 11 reporting decision, W4)
-- NOT APPLIED. For Dean's review. Apply only after his explicit approval, and after Package A.
--
-- What it adds (nothing existing changes):
--   1. A PRIVATE storage bucket "workout-reports": images only (JPEG, PNG, WebP), 5 MB per file,
--      no public URLs.
--   2. Storage rules: a signed-in athlete can upload, view and delete files only inside their
--      own folder  <their user id>/<training session id>/<file>.  No update rule: replacing a
--      screenshot is delete + upload. Coaches get NO storage rule: they see screenshots only
--      through the server, which checks the active assignment and issues a 10-minute signed link.
--   3. workout_execution_records.screenshot_paths: up to 3 paths, empty by default. A check makes
--      every path start with the row owner's own folder, so a row can never point at another
--      athlete's file. The 34 existing rows get an empty list; no row is rewritten.
-- Safe to re-run.

begin;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('workout-reports', 'workout-reports', false, 5242880,
        array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

drop policy if exists "workout_reports_insert_own_folder" on storage.objects;
create policy "workout_reports_insert_own_folder" on storage.objects
  as permissive for insert to authenticated
  with check (
    bucket_id = 'workout-reports'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and array_length(storage.foldername(name), 1) = 2
  );

drop policy if exists "workout_reports_select_own_folder" on storage.objects;
create policy "workout_reports_select_own_folder" on storage.objects
  as permissive for select to authenticated
  using (
    bucket_id = 'workout-reports'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "workout_reports_delete_own_folder" on storage.objects;
create policy "workout_reports_delete_own_folder" on storage.objects
  as permissive for delete to authenticated
  using (
    bucket_id = 'workout-reports'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- Every path must sit in the row owner's own folder, with no "..", and there can be at most 3.
create or replace function public.workout_screenshot_paths_ok(owner uuid, paths text[])
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(cardinality(paths), 0) <= 3
     and coalesce(bool_and(
           p like owner::text || '/%/%'
           and position('..' in p) = 0
           and length(p) <= 300
         ), true)
  from unnest(coalesce(paths, '{}'::text[])) as p
$$;

alter table public.workout_execution_records
  add column if not exists screenshot_paths text[] not null default '{}'::text[];

alter table public.workout_execution_records
  drop constraint if exists workout_execution_records_screenshot_paths_ok;
alter table public.workout_execution_records
  add constraint workout_execution_records_screenshot_paths_ok
  check (public.workout_screenshot_paths_ok(user_id, screenshot_paths));

comment on column public.workout_execution_records.screenshot_paths is
  'Private workout screenshots in storage bucket workout-reports (max 3, own folder only). Visible to the athlete and, through server-signed 10-minute links, their actively assigned coach. Never public, never shared to Community, never sent to AI features.';

commit;
