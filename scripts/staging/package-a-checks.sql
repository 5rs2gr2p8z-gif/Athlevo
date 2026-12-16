-- Package A checks. STAGING ONLY. One transaction, rolled back at the end: changes nothing.
-- Uses the synthetic accounts from seed-test-accounts.sql.
-- Before Package A: S1-S4 read "ALLOWED (vulnerable)", D1/D2 fail.
-- After Package A: every security row reads "blocked", every control and access row passes.
begin;
create temp table r (n serial, k text, v text) on commit drop;
grant all on r to authenticated, anon;
grant usage on sequence r_n_seq to authenticated, anon;

-- ══ 1. Ordinary athlete (athlete.new, no coach) ══
select set_config('request.jwt.claims',
  '{"sub":"5a000000-0000-4000-8000-000000000005","role":"authenticated"}', true);
set local role authenticated;

do $$ begin
  update public.profiles set role = 'admin' where id = auth.uid();
  insert into r (k, v) select 'S1 athlete makes themself admin',
    case when role = 'admin' then 'ALLOWED (vulnerable)' else 'no change' end from public.profiles where id = auth.uid();
exception when others then insert into r (k, v) values ('S1 athlete makes themself admin', 'blocked: ' || sqlerrm);
end $$;
do $$ begin
  update public.profiles set role = 'coach' where id = auth.uid();
  insert into r (k, v) select 'S1 athlete makes themself coach',
    case when role = 'coach' then 'ALLOWED (vulnerable)' else 'no change' end from public.profiles where id = auth.uid();
exception when others then insert into r (k, v) values ('S1 athlete makes themself coach', 'blocked: ' || sqlerrm);
end $$;
do $$ begin
  update public.profiles set location = 'Staging check', goal = 'Check', onboarding_step = 3 where id = auth.uid();
  insert into r (k, v) values ('athlete edits own profile (goal, location, onboarding)', 'ok');
exception when others then insert into r (k, v) values ('athlete edits own profile (goal, location, onboarding)', 'FAILED: ' || sqlerrm);
end $$;
do $$ declare n int; begin
  select count(*) into n from public.user_entitlement_status;
  insert into r (k, v) values ('S2 signed-in user reads entitlement view', 'ALLOWED (vulnerable), rows: ' || n);
exception when others then insert into r (k, v) values ('S2 signed-in user reads entitlement view', 'blocked: ' || sqlerrm);
end $$;
do $$ begin
  perform public.ensure_free_trial('5a000000-0000-4000-8000-000000000002');
  insert into r (k, v) values ('S3 start a trial for another user', 'ALLOWED (vulnerable)');
exception when others then insert into r (k, v) values ('S3 start a trial for another user', 'blocked: ' || sqlerrm);
end $$;
do $$ begin
  perform public.ensure_free_trial(auth.uid());
  insert into r (k, v) values ('athlete starts own trial row', 'ok');
exception when others then insert into r (k, v) values ('athlete starts own trial row', 'FAILED: ' || sqlerrm);
end $$;
do $$ begin
  perform public.handle_new_user();
  insert into r (k, v) values ('S4 athlete calls handle_new_user()', 'ALLOWED (vulnerable)');
exception when others then insert into r (k, v) values ('S4 athlete calls handle_new_user()',
  case when sqlstate = '42501' then 'blocked: ' else 'refused by function (privilege still granted): ' end || sqlerrm);
end $$;

-- D1 analytics
do $$ begin
  insert into public.activation_events (user_id, event_name, event_kind)
  values (auth.uid(), 'workout_report_submitted', 'behavioural');
  insert into r (k, v) values ('D1 app event workout_report_submitted saved', 'saved');
exception when others then insert into r (k, v) values ('D1 app event workout_report_submitted saved', 'REJECTED: ' || sqlerrm);
end $$;
do $$ begin
  insert into public.activation_events (user_id, event_name, event_kind) values (auth.uid(), 'app_opened', 'behavioural');
  insert into r (k, v) values ('D1 legacy event app_opened saved', 'saved');
exception when others then insert into r (k, v) values ('D1 legacy event app_opened saved', 'REJECTED: ' || sqlerrm);
end $$;
do $$ begin
  insert into public.activation_events (user_id, event_name, event_kind) values (auth.uid(), 'Bad Name; drop', 'behavioural');
  insert into r (k, v) values ('D1 malformed event name refused', 'ACCEPTED (too loose)');
exception when others then insert into r (k, v) values ('D1 malformed event name refused', 'refused');
end $$;

-- D2 notification preferences
do $$ begin
  insert into public.notification_preferences (user_id, notifications_enabled, reminder_time_local)
  values (auth.uid(), true, '06:30');
  update public.notification_preferences set reminder_time_local = '20:15' where user_id = auth.uid();
  insert into r (k, v) select 'D2 athlete saves and changes reminder settings', 'saved, time ' || reminder_time_local
    from public.notification_preferences where user_id = auth.uid();
exception when others then insert into r (k, v) values ('D2 athlete saves and changes reminder settings', 'FAILED: ' || sqlerrm);
end $$;
do $$ begin
  insert into public.notification_preferences (user_id) values ('5a000000-0000-4000-8000-000000000002');
  insert into r (k, v) values ('D2 athlete writes another athlete''s reminder settings', 'ALLOWED (wrong)');
exception when others then insert into r (k, v) values ('D2 athlete writes another athlete''s reminder settings', 'blocked');
end $$;
do $$ begin
  update public.notification_preferences set reminder_time_local = '25:99' where user_id = auth.uid();
  insert into r (k, v) values ('D2 invalid reminder time refused', 'ACCEPTED (wrong)');
exception when others then insert into r (k, v) values ('D2 invalid reminder time refused', 'refused');
end $$;
do $$ declare n int; begin
  select count(*) into n from public.athlete_metrics;
  insert into r (k, v) values ('D2 athlete_metrics table readable (own rows only)', 'ok, rows: ' || n);
exception when others then insert into r (k, v) values ('D2 athlete_metrics table readable (own rows only)', 'FAILED: ' || sqlerrm);
end $$;
reset role;

-- ══ 2. Athlete with a coach (Paolo Plan) ══
select set_config('request.jwt.claims', '{"sub":"5a000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;
insert into r (k, v) select 'athlete sees own published week (expect 5)', count(*)::text from public.training_sessions;
insert into r (k, v) select 'athlete sees other athletes'' sessions (expect 0)', count(*)::text
  from public.training_sessions where user_id <> auth.uid();
insert into r (k, v) select 'athlete sees other profiles (expect 0)', count(*)::text from public.profiles where id <> auth.uid();
insert into r (k, v) select 'athlete sees own coach assignment (expect 1)', count(*)::text from public.coach_athlete_assignments;
insert into r (k, v) select 'athlete reads others'' reminder settings (expect 0)', count(*)::text from public.notification_preferences;
do $$ begin
  update public.training_sessions set status = 'completed' where user_id = auth.uid() and session_date = date_trunc('week', current_date)::date;
  insert into r (k, v) values ('athlete marks own workout complete', 'ok');
exception when others then insert into r (k, v) values ('athlete marks own workout complete', 'FAILED: ' || sqlerrm);
end $$;
do $$ declare n int; begin
  update public.training_sessions set title = 'hacked' where user_id = '5a000000-0000-4000-8000-000000000003';
  get diagnostics n = row_count;
  insert into r (k, v) values ('athlete edits another athlete''s workout (expect 0 rows)', n::text);
end $$;
reset role;

-- ══ 3. Coach Dean (3 assigned athletes) ══
select set_config('request.jwt.claims', '{"sub":"5a000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
insert into r (k, v) select 'coach sees assigned athlete profiles (expect 3)', count(*)::text from public.profiles where id <> auth.uid();
insert into r (k, v) select 'coach sees assigned athletes'' sessions (expect 15)', count(*)::text from public.training_sessions;
insert into r (k, v) select 'coach sees unassigned athlete Nico (expect 0)', count(*)::text
  from public.profiles where id = '5a000000-0000-4000-8000-000000000005';
do $$ begin
  update public.profiles set role = 'admin' where id = auth.uid();
  insert into r (k, v) select 'S1 coach makes themself admin', case when role = 'admin' then 'ALLOWED (vulnerable)' else 'no change' end
    from public.profiles where id = auth.uid();
exception when others then insert into r (k, v) values ('S1 coach makes themself admin', 'blocked: ' || sqlerrm);
end $$;
do $$ declare n int; begin
  update public.profiles set role = 'athlete' where id = '5a000000-0000-4000-8000-000000000002';
  get diagnostics n = row_count;
  insert into r (k, v) values ('coach changes an athlete''s role (expect 0 rows)', n::text);
exception when others then insert into r (k, v) values ('coach changes an athlete''s role (expect 0 rows)', 'blocked: ' || sqlerrm);
end $$;
reset role;

-- ══ 4. Second Coach (no athletes): cross-coach isolation ══
select set_config('request.jwt.claims', '{"sub":"5a000000-0000-4000-8000-000000000006","role":"authenticated"}', true);
set local role authenticated;
insert into r (k, v) select 'second coach sees Dean''s athletes (expect 0)', count(*)::text from public.profiles where id <> auth.uid();
insert into r (k, v) select 'second coach sees Dean''s athletes'' sessions (expect 0)', count(*)::text from public.training_sessions;
insert into r (k, v) select 'second coach sees Dean''s assignments (expect 0)', count(*)::text from public.coach_athlete_assignments;
reset role;

-- ══ 5. Anonymous visitor (a real anon token carries no user id) ══
select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
do $$ declare n int; begin
  select count(*) into n from public.user_entitlement_status;
  insert into r (k, v) values ('S2 anonymous visitor reads entitlement view', 'ALLOWED (vulnerable), rows: ' || n);
exception when others then insert into r (k, v) values ('S2 anonymous visitor reads entitlement view', 'blocked: ' || sqlerrm);
end $$;
insert into r (k, v) select 'anonymous visitor sees profiles (expect 0)', count(*)::text from public.profiles;
reset role;

-- ══ 6. Catalog facts ══
insert into r (k, v) select 'S1 role guard trigger present', exists (select 1 from pg_trigger where tgname = 'profiles_guard_role')::text;
insert into r (k, v) select 'S2 entitlement view security_invoker', coalesce(array_to_string(reloptions, ','), 'not set')
  from pg_class where oid = 'public.user_entitlement_status'::regclass;
insert into r (k, v) select 'S4 authenticated may EXECUTE handle_new_user()',
  case when has_function_privilege('authenticated', 'public.handle_new_user()', 'EXECUTE') then 'ALLOWED (vulnerable)' else 'blocked' end;
insert into r (k, v) select 'S5 set_updated_at() search_path', coalesce(array_to_string(proconfig, ','), 'not pinned')
  from pg_proc where proname = 'set_updated_at';

-- ══ 7. Server and administrator paths (service role / platform) ══
-- The server calls Supabase with the service-role token, so auth.role() = 'service_role'.
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values ('00000000-0000-0000-0000-000000000000', '5a000000-0000-4000-8000-0000000000ff', 'authenticated', 'authenticated',
  'signup.check@athlevo-staging.test', '', now(), '{}', '{"full_name":"Signup Check","role":"admin"}', now(), now());
insert into r (k, v) select 'sign-up creates an athlete profile (even if it asks for admin)',
  coalesce((select role from public.profiles where id = '5a000000-0000-4000-8000-0000000000ff'), 'NO PROFILE');
insert into r (k, v) select 'admin tool: server promotes athlete to coach by email', result_state || ':' || result_role
  from public.athlevo_set_role_by_email('athlete.new@athlevo-staging.test', 'coach');
insert into r (k, v) select 'admin tool refuses to grant admin by email (by design: expect invalid_role)', result_state
  from public.athlevo_set_role_by_email('coach.dean@athlevo-staging.test', 'admin');
update public.profiles set role = 'coach' where id = '5a000000-0000-4000-8000-000000000001';
insert into r (k, v) select 'admin tool: server sets a role directly', role from public.profiles where id = '5a000000-0000-4000-8000-000000000001';
insert into r (k, v) select 'server starts a trial for any user', count(*)::text from public.ensure_free_trial('5a000000-0000-4000-8000-000000000003');
update public.profiles set updated_at = '2000-01-01' where id = '5a000000-0000-4000-8000-000000000002';
insert into r (k, v) select 'updated_at trigger still stamps rows', (updated_at > now() - interval '1 minute')::text
  from public.profiles where id = '5a000000-0000-4000-8000-000000000002';

select n, k, v from r order by n;
rollback;
