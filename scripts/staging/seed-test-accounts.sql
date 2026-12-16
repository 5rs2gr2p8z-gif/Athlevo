-- Synthetic staging accounts. STAGING ONLY (qozxrczcnicegqcvsgyl). Never run against production.
-- Passwords: scripts/staging/test-accounts.md. Hashes are bcrypt. Safe to re-run (resets passwords and roles).
do $$ begin
  if current_database() is null or exists (select 1 from public.profiles where email not like '%@athlevo-staging.test' limit 1) then
    raise exception 'refusing: this database holds non-staging accounts';
  end if;
end $$;

insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
values ('00000000-0000-0000-0000-000000000000', '5a000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'coach.dean@athlevo-staging.test', '$2b$10$aIhoL1XZ1NTYj/7xP9/RAORZ88eJev8igaFZlkZxnMfn4k8YCGQ0a', now(), '{"provider":"email","providers":["email"]}', '{"full_name":"Coach Dean (staging)"}', now(), now(), '', '', '', '')
on conflict (id) do update set encrypted_password = excluded.encrypted_password, email = excluded.email, raw_user_meta_data = excluded.raw_user_meta_data, updated_at = now();
insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
values ('5a000000-0000-4000-8000-000000000001', '5a000000-0000-4000-8000-000000000001', '5a000000-0000-4000-8000-000000000001', 'email', '{"sub":"5a000000-0000-4000-8000-000000000001","email":"coach.dean@athlevo-staging.test","email_verified":true}', now(), now(), now())
on conflict (provider_id, provider) do nothing;
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
values ('00000000-0000-0000-0000-000000000000', '5a000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'athlete.plan@athlevo-staging.test', '$2b$10$EOm6gXyyx0sepKJJgjKW2O2IxqPCvJQzc8EJ15EExoiOvraRrx4jC', now(), '{"provider":"email","providers":["email"]}', '{"full_name":"Paolo Plan (staging)"}', now(), now(), '', '', '', '')
on conflict (id) do update set encrypted_password = excluded.encrypted_password, email = excluded.email, raw_user_meta_data = excluded.raw_user_meta_data, updated_at = now();
insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
values ('5a000000-0000-4000-8000-000000000002', '5a000000-0000-4000-8000-000000000002', '5a000000-0000-4000-8000-000000000002', 'email', '{"sub":"5a000000-0000-4000-8000-000000000002","email":"athlete.plan@athlevo-staging.test","email_verified":true}', now(), now(), now())
on conflict (provider_id, provider) do nothing;
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
values ('00000000-0000-0000-0000-000000000000', '5a000000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'athlete.guided@athlevo-staging.test', '$2b$10$UP/UG4biioaN19s41KGgLeL37qXde8w66p3tL56ilz0jfKhD4Poxu', now(), '{"provider":"email","providers":["email"]}', '{"full_name":"Gia Guided (staging)"}', now(), now(), '', '', '', '')
on conflict (id) do update set encrypted_password = excluded.encrypted_password, email = excluded.email, raw_user_meta_data = excluded.raw_user_meta_data, updated_at = now();
insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
values ('5a000000-0000-4000-8000-000000000003', '5a000000-0000-4000-8000-000000000003', '5a000000-0000-4000-8000-000000000003', 'email', '{"sub":"5a000000-0000-4000-8000-000000000003","email":"athlete.guided@athlevo-staging.test","email_verified":true}', now(), now(), now())
on conflict (provider_id, provider) do nothing;
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
values ('00000000-0000-0000-0000-000000000000', '5a000000-0000-4000-8000-000000000004', 'authenticated', 'authenticated', 'athlete.performance@athlevo-staging.test', '$2b$10$9WiM/j.msWIGDToQHc7UzOz/7Hmf2vMczytIDuPu7HGW865vpQ.a.', now(), '{"provider":"email","providers":["email"]}', '{"full_name":"Pia Performance (staging)"}', now(), now(), '', '', '', '')
on conflict (id) do update set encrypted_password = excluded.encrypted_password, email = excluded.email, raw_user_meta_data = excluded.raw_user_meta_data, updated_at = now();
insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
values ('5a000000-0000-4000-8000-000000000004', '5a000000-0000-4000-8000-000000000004', '5a000000-0000-4000-8000-000000000004', 'email', '{"sub":"5a000000-0000-4000-8000-000000000004","email":"athlete.performance@athlevo-staging.test","email_verified":true}', now(), now(), now())
on conflict (provider_id, provider) do nothing;
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
values ('00000000-0000-0000-0000-000000000000', '5a000000-0000-4000-8000-000000000005', 'authenticated', 'authenticated', 'athlete.new@athlevo-staging.test', '$2b$10$5pJQ0jyQdE9xQZ84hVrWHOBRQv3gULU.58FMHLD3.kLkjIbiZ9qjy', now(), '{"provider":"email","providers":["email"]}', '{"full_name":"Nico New (staging)"}', now(), now(), '', '', '', '')
on conflict (id) do update set encrypted_password = excluded.encrypted_password, email = excluded.email, raw_user_meta_data = excluded.raw_user_meta_data, updated_at = now();
insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
values ('5a000000-0000-4000-8000-000000000005', '5a000000-0000-4000-8000-000000000005', '5a000000-0000-4000-8000-000000000005', 'email', '{"sub":"5a000000-0000-4000-8000-000000000005","email":"athlete.new@athlevo-staging.test","email_verified":true}', now(), now(), now())
on conflict (provider_id, provider) do nothing;
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
values ('00000000-0000-0000-0000-000000000000', '5a000000-0000-4000-8000-000000000006', 'authenticated', 'authenticated', 'coach.second@athlevo-staging.test', '$2b$10$EKmFhLrIjSG4Ys9eeHCUQukII5UFbBfBBHAKVu9qwiF2NTCINu7w.', now(), '{"provider":"email","providers":["email"]}', '{"full_name":"Second Coach (staging)"}', now(), now(), '', '', '', '')
on conflict (id) do update set encrypted_password = excluded.encrypted_password, email = excluded.email, raw_user_meta_data = excluded.raw_user_meta_data, updated_at = now();
insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
values ('5a000000-0000-4000-8000-000000000006', '5a000000-0000-4000-8000-000000000006', '5a000000-0000-4000-8000-000000000006', 'email', '{"sub":"5a000000-0000-4000-8000-000000000006","email":"coach.second@athlevo-staging.test","email_verified":true}', now(), now(), now())
on conflict (provider_id, provider) do nothing;

-- Roles, names and onboarding (profiles rows are created by the on_auth_user_created trigger).
update public.profiles set role = 'coach', full_name = 'Coach Dean (staging)' where id = '5a000000-0000-4000-8000-000000000001';
update public.profiles set role = 'athlete', full_name = 'Paolo Plan (staging)' where id = '5a000000-0000-4000-8000-000000000002';
update public.profiles set role = 'athlete', full_name = 'Gia Guided (staging)' where id = '5a000000-0000-4000-8000-000000000003';
update public.profiles set role = 'athlete', full_name = 'Pia Performance (staging)' where id = '5a000000-0000-4000-8000-000000000004';
update public.profiles set role = 'athlete', full_name = 'Nico New (staging)' where id = '5a000000-0000-4000-8000-000000000005';
update public.profiles set role = 'coach', full_name = 'Second Coach (staging)' where id = '5a000000-0000-4000-8000-000000000006';

-- Athlete profiles: athletes 1-3 finished onboarding; athlete.new has not.
update public.profiles set onboarding_complete = true, onboarding_step = 99, goal = 'Run a strong half marathon',
  race_type = 'half_marathon', target_race = 'Staging City Half', race_date = current_date + 70, training_days = 4,
  primary_sport = 'running', experience_years = 2, weekly_distance = 25, sex = 'male', age = 29, location = 'Pampanga'
  where id = '5a000000-0000-4000-8000-000000000002';
update public.profiles set onboarding_complete = true, onboarding_step = 99, goal = 'First full marathon',
  race_type = 'marathon', target_race = 'Staging Marathon', race_date = current_date + 112, training_days = 5,
  primary_sport = 'running', experience_years = 4, weekly_distance = 40, sex = 'female', age = 34, location = 'Clark'
  where id = '5a000000-0000-4000-8000-000000000003';
update public.profiles set onboarding_complete = true, onboarding_step = 99, goal = 'Sub-45 10k',
  race_type = '10k', target_race = 'Staging 10k', race_date = current_date + 42, training_days = 6,
  primary_sport = 'running', experience_years = 6, weekly_distance = 55, sex = 'female', age = 26, location = 'Angeles'
  where id = '5a000000-0000-4000-8000-000000000004';
update public.profiles set onboarding_complete = false, onboarding_step = 0
  where id = '5a000000-0000-4000-8000-000000000005';
update public.profiles set onboarding_complete = true where role = 'coach' and email like '%@athlevo-staging.test';

-- Coach Dean coaches athletes 1-3 (read_write). Coach Second has nobody.
insert into public.coach_athlete_assignments (coach_id, athlete_id, status, permission_level, created_by, assigned_at)
select '5a000000-0000-4000-8000-000000000001'::uuid, a::uuid, 'active', 'read_write', '5a000000-0000-4000-8000-000000000001'::uuid, now()
from unnest(array['5a000000-0000-4000-8000-000000000002','5a000000-0000-4000-8000-000000000003','5a000000-0000-4000-8000-000000000004']) a
where not exists (select 1 from public.coach_athlete_assignments x
  where x.coach_id = '5a000000-0000-4000-8000-000000000001' and x.athlete_id = a::uuid and x.status in ('invited','active','paused'));

-- A coach-planned week row for each assigned athlete (same shape the coach API opens).
insert into public.training_plans (user_id, week_start, week_end, phase, week_focus, weekly_intent, status)
select a::uuid, date_trunc('week', current_date)::date, date_trunc('week', current_date)::date + 6,
  'maintenance', 'Planned by your coach', 'Planned by your coach', 'active'
from unnest(array['5a000000-0000-4000-8000-000000000002','5a000000-0000-4000-8000-000000000003','5a000000-0000-4000-8000-000000000004']) a
on conflict (user_id, week_start) do nothing;

-- A published coach week for each assigned athlete, Monday to Sunday of the current week.
-- One workout per day (today's limit); strength sits in the day's notes, the accepted launch workaround.
insert into public.training_sessions (user_id, training_plan_id, session_date, title, sport, session_type, duration_minutes, distance_km,
  intensity, purpose, owner_type, source, status, coach_draft, published_at, created_by)
select a.id::uuid, (select tp.id from public.training_plans tp where tp.user_id = a.id::uuid and tp.week_start = date_trunc('week', current_date)::date),
  d.day, d.title, 'run', d.kind, d.mins, d.km, d.intensity, d.purpose,
  'human_coach', 'human_coach', 'planned', false, now(), '5a000000-0000-4000-8000-000000000001'::uuid
from unnest(array['5a000000-0000-4000-8000-000000000002','5a000000-0000-4000-8000-000000000003','5a000000-0000-4000-8000-000000000004']) as a(id)
cross join lateral (values
  (date_trunc('week', current_date)::date + 0, 'Easy run', 'easy', 40, 6.0, 'easy', 'Aerobic base. Conversational pace.'),
  (date_trunc('week', current_date)::date + 1, 'Intervals 6 x 800 m', 'intervals', 55, 9.0, 'hard', 'VO2 work. Strength after: 20 min core and hip routine (see notes).'),
  (date_trunc('week', current_date)::date + 3, 'Tempo 25 min', 'tempo', 50, 8.5, 'moderate', 'Threshold. Strength after: lower-body routine, 3 sets.'),
  (date_trunc('week', current_date)::date + 5, 'Long run', 'long', 90, 15.0, 'easy', 'Time on feet. Fuel every 30 min.'),
  (date_trunc('week', current_date)::date + 6, 'Recovery jog', 'recovery', 30, 4.5, 'easy', 'Very easy. Skip if sore.')
) as d(day, title, kind, mins, km, intensity, purpose)
on conflict (user_id, session_date) do nothing;
