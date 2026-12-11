-- Package E checks. STAGING ONLY. One transaction, rolled back at the end: changes nothing.
-- Synthetic accounts: Paolo (athlete 2, coach Dean), Gia (athlete 3, coach Dean),
-- Coach Dean (1, assigned to both), Second Coach (6, no athletes).
-- storage.objects blocks direct SQL deletes unless storage.allow_delete_query = 'true'; the
-- Storage API sets it for its own deletes, so the delete tests set it too and test the RLS rules.
-- File type (JPEG/PNG/WebP) and 5 MB limits are enforced by the Storage API on upload, not by SQL,
-- so they are checked in the browser acceptance test, not here.
begin;
create temp table r (n serial, k text, v text) on commit drop;
create temp table ids (k text primary key, v text) on commit drop;
grant all on r, ids to authenticated, anon;
grant usage on sequence r_n_seq to authenticated, anon;
select set_config('storage.allow_delete_query', 'true', true);

insert into ids select 'paolo_session', id::text from public.training_sessions
  where user_id = '5a000000-0000-4000-8000-000000000002' order by session_date limit 1;
insert into ids select 'gia_session', id::text from public.training_sessions
  where user_id = '5a000000-0000-4000-8000-000000000003' order by session_date limit 1;

-- ══ Bucket ══
insert into r (k, v) select 'bucket private, 5 MB, JPEG/PNG/WebP only',
  (public = false and file_size_limit = 5242880 and allowed_mime_types = array['image/jpeg','image/png','image/webp'])::text
  from storage.buckets where id = 'workout-reports';
insert into r (k, v) select 'existing execution records get an empty list', coalesce(bool_and(screenshot_paths = '{}')::text, 'no rows yet')
  from public.workout_execution_records;

-- ══ Paolo (athlete) ══
select set_config('request.jwt.claims', '{"sub":"5a000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;
do $$ declare s text := (select v from ids where k = 'paolo_session'); begin
  insert into storage.objects (bucket_id, name) values ('workout-reports', auth.uid()::text || '/' || s || '/a.jpg');
  insert into r (k, v) values ('athlete uploads to own folder', 'ok');
exception when others then insert into r (k, v) values ('athlete uploads to own folder', 'FAILED: ' || sqlerrm);
end $$;
do $$ begin
  insert into storage.objects (bucket_id, name) values ('workout-reports', '5a000000-0000-4000-8000-000000000003/x/evil.jpg');
  insert into r (k, v) values ('athlete uploads into another athlete''s folder', 'ALLOWED (wrong)');
exception when others then insert into r (k, v) values ('athlete uploads into another athlete''s folder', 'blocked');
end $$;
do $$ begin
  insert into storage.objects (bucket_id, name) values ('workout-reports', auth.uid()::text || '/loose.jpg');
  insert into r (k, v) values ('athlete uploads outside a session folder', 'ALLOWED (wrong)');
exception when others then insert into r (k, v) values ('athlete uploads outside a session folder', 'blocked');
end $$;
do $$ declare n int; begin
  update storage.buckets set public = true where id = 'workout-reports';
  get diagnostics n = row_count;
  insert into r (k, v) values ('athlete makes the bucket public (expect 0 rows)', n::text);
exception when others then insert into r (k, v) values ('athlete makes the bucket public (expect 0 rows)', 'blocked');
end $$;
do $$ declare s text := (select v from ids where k = 'paolo_session'); begin
  insert into public.workout_execution_records (user_id, training_session_id, status, completed_at, actual_rpe, screenshot_paths)
  values (auth.uid(), s::uuid, 'completed', now(), 6, array[auth.uid()::text || '/' || s || '/a.jpg']);
  insert into r (k, v) values ('athlete saves report with own screenshot', 'ok');
exception when others then insert into r (k, v) values ('athlete saves report with own screenshot', 'FAILED: ' || sqlerrm);
end $$;
do $$ begin
  update public.workout_execution_records set screenshot_paths = array['5a000000-0000-4000-8000-000000000003/x/evil.jpg'] where user_id = auth.uid();
  insert into r (k, v) values ('report points at another athlete''s file', 'ALLOWED (wrong)');
exception when others then insert into r (k, v) values ('report points at another athlete''s file', 'refused');
end $$;
do $$ begin
  update public.workout_execution_records set screenshot_paths = array[auth.uid()::text || '/../5a000000-0000-4000-8000-000000000003/x/evil.jpg'] where user_id = auth.uid();
  insert into r (k, v) values ('report uses ".." to escape own folder', 'ALLOWED (wrong)');
exception when others then insert into r (k, v) values ('report uses ".." to escape own folder', 'refused');
end $$;
do $$ declare u text := auth.uid()::text; begin
  update public.workout_execution_records set screenshot_paths = array[u||'/s/1.jpg', u||'/s/2.jpg', u||'/s/3.jpg', u||'/s/4.jpg'] where user_id = auth.uid();
  insert into r (k, v) values ('report with 4 screenshots (max 3)', 'ALLOWED (wrong)');
exception when others then insert into r (k, v) values ('report with 4 screenshots (max 3)', 'refused');
end $$;
insert into r (k, v) select 'athlete sees own screenshot (expect 1)', count(*)::text from storage.objects where bucket_id = 'workout-reports';
reset role;

-- ══ Gia (another athlete of the same coach) ══
select set_config('request.jwt.claims', '{"sub":"5a000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
set local role authenticated;
insert into r (k, v) select 'other athlete sees Paolo''s screenshot (expect 0)', count(*)::text from storage.objects where bucket_id = 'workout-reports';
insert into r (k, v) select 'other athlete sees Paolo''s report (expect 0)', count(*)::text from public.workout_execution_records;
do $$ declare n int; begin
  delete from storage.objects where name like '5a000000-0000-4000-8000-000000000002/%';
  get diagnostics n = row_count;
  insert into r (k, v) values ('other athlete deletes Paolo''s screenshot (expect 0 rows)', n::text);
exception when others then insert into r (k, v) values ('other athlete deletes Paolo''s screenshot (expect 0 rows)', 'blocked: ' || sqlerrm);
end $$;
reset role;

-- ══ Coach Dean (assigned) ══
select set_config('request.jwt.claims', '{"sub":"5a000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
insert into r (k, v) select 'assigned coach opens storage directly (expect 0: links come from the server)', count(*)::text
  from storage.objects where bucket_id = 'workout-reports';
insert into r (k, v) select 'assigned coach sees the report and its screenshot path (expect 1)', count(*)::text
  from public.workout_execution_records where cardinality(screenshot_paths) = 1;
do $$ begin
  insert into storage.objects (bucket_id, name) values ('workout-reports', '5a000000-0000-4000-8000-000000000002/x/coach.jpg');
  insert into r (k, v) values ('coach uploads into athlete''s folder', 'ALLOWED (wrong)');
exception when others then insert into r (k, v) values ('coach uploads into athlete''s folder', 'blocked');
end $$;
reset role;

-- ══ Second Coach (not assigned) ══
select set_config('request.jwt.claims', '{"sub":"5a000000-0000-4000-8000-000000000006","role":"authenticated"}', true);
set local role authenticated;
insert into r (k, v) select 'unassigned coach sees Paolo''s report (expect 0)', count(*)::text from public.workout_execution_records;
insert into r (k, v) select 'unassigned coach sees Paolo''s screenshot (expect 0)', count(*)::text from storage.objects;
reset role;

-- ══ Anonymous visitor ══
select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
insert into r (k, v) select 'anonymous visitor sees screenshots (expect 0)', count(*)::text from storage.objects;
do $$ begin
  insert into storage.objects (bucket_id, name) values ('workout-reports', '5a000000-0000-4000-8000-000000000002/x/anon.jpg');
  insert into r (k, v) values ('anonymous visitor uploads', 'ALLOWED (wrong)');
exception when others then insert into r (k, v) values ('anonymous visitor uploads', 'blocked');
end $$;
reset role;

-- ══ Paolo again: rename and delete ══
select set_config('request.jwt.claims', '{"sub":"5a000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;
do $$ declare n int; begin
  update storage.objects set name = replace(name, 'a.jpg', 'b.jpg') where bucket_id = 'workout-reports';
  get diagnostics n = row_count;
  insert into r (k, v) values ('athlete renames a screenshot (no update rule, expect 0 rows)', n::text);
exception when others then insert into r (k, v) values ('athlete renames a screenshot (no update rule, expect 0 rows)', 'blocked');
end $$;
do $$ declare n int; begin
  delete from storage.objects where bucket_id = 'workout-reports' and name like auth.uid()::text || '/%';
  get diagnostics n = row_count;
  insert into r (k, v) values ('athlete deletes own screenshot (expect 1 row)', n::text);
exception when others then insert into r (k, v) values ('athlete deletes own screenshot (expect 1 row)', 'FAILED: ' || sqlerrm);
end $$;
reset role;

-- ══ Server (service role): signed links and account deletion ══
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
insert into storage.objects (bucket_id, name)
  select 'workout-reports', '5a000000-0000-4000-8000-000000000002/' || v || '/c.jpg' from ids where k = 'paolo_session';
insert into r (k, v) select 'server can read the file to sign a link (expect 1)', count(*)::text
  from storage.objects where bucket_id = 'workout-reports';
delete from auth.users where id = '5a000000-0000-4000-8000-000000000002';
insert into r (k, v) select 'deleting the account removes the athlete''s reports (expect 0)', count(*)::text
  from public.workout_execution_records where user_id = '5a000000-0000-4000-8000-000000000002';
insert into r (k, v) select 'files left in storage after a DB-only delete (expect 1: the app deletes files first via the Storage API)',
  count(*)::text from storage.objects where bucket_id = 'workout-reports';
insert into r (k, v) select 'other athletes untouched by the deletion (expect 10 sessions)', count(*)::text
  from public.training_sessions where user_id in ('5a000000-0000-4000-8000-000000000003', '5a000000-0000-4000-8000-000000000004');

select n, k, v from r order by n;
rollback;
