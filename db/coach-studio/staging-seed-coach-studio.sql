-- Coach Studio scenario data. STAGING ONLY (qozxrczcnicegqcvsgyl). Never run against production.
-- Runs after scripts/staging/seed-test-accounts.sql and the Coach Studio migration.
-- Safe to re-run: it removes and recreates only the rows it owns (marked "[cs-seed]" or keyed to the
-- synthetic @athlevo-staging.test accounts). Dates are relative to today, so the scenarios stay current.
--
-- Accounts (from seed-test-accounts.sql):
--   Coach Dean   5a..01  coach; administrator in staging through ADMIN_USER_IDS
--   Paolo Plan   5a..02  Dean's athlete · Plan monthly, renews in 6 days · pain reported yesterday
--   Gia Guided   5a..03  Dean's athlete · Guided quarterly, ends in 2 days · no reports for 3 sessions · unanswered message
--   Pia Perf.    5a..04  Dean's athlete · Performance monthly · reports up to date and reviewed · recent check-in
--   Nico New     5a..05  NEW athlete of Second Coach · enrolled 3 days ago · onboarding in progress
--   Second Coach 5a..06  coach (not admin) · sees only Nico
do $$ begin
  if exists (select 1 from public.profiles where email not like '%@athlevo-staging.test' limit 1) then
    raise exception 'refusing: this database holds non-staging accounts';
  end if;
end $$;

begin;

-- Second Coach coaches Nico New (the "coach sees assigned athletes only" scenario).
insert into public.coach_athlete_assignments (coach_id, athlete_id, status, permission_level, created_by, assigned_at)
select '5a000000-0000-4000-8000-000000000006', '5a000000-0000-4000-8000-000000000005', 'active', 'read_write', '5a000000-0000-4000-8000-000000000001', now() - interval '3 days'
where not exists (select 1 from public.coach_athlete_assignments where coach_id = '5a000000-0000-4000-8000-000000000006'
  and athlete_id = '5a000000-0000-4000-8000-000000000005' and status in ('invited','active','paused'));
update public.profiles set created_at = now() - interval '3 days', goal = 'Finish a first 10k', onboarding_complete = true
  where id = '5a000000-0000-4000-8000-000000000005';

-- Reset what this seed owns.
delete from public.coach_studio_actions where athlete_id in (select id from public.profiles where email like '%@athlevo-staging.test');
delete from public.coach_studio_checkins where athlete_id in (select id from public.profiles where email like '%@athlevo-staging.test');
delete from public.coach_studio_onboarding where athlete_id in (select id from public.profiles where email like '%@athlevo-staging.test');
delete from public.coaching_enrollments where athlete_id in (select id from public.profiles where email like '%@athlevo-staging.test');
delete from public.workout_execution_records where athlete_notes like '[cs-seed]%';
delete from public.daily_readiness where notes like '[cs-seed]%';
delete from public.coach_messages where body like '[cs-seed]%';
delete from public.training_sessions where purpose = '[cs-seed]' and user_id in (select id from public.profiles where email like '%@athlevo-staging.test');

-- Enrollments: monthly, quarterly, new.
insert into public.coaching_enrollments (athlete_id, tier, billing_period, price_cents, period_start, period_end, status, renewal_status, source, created_by) values
  ('5a000000-0000-4000-8000-000000000002', 'plan', 'monthly', 99900, current_date - 24, current_date + 6, 'active', 'upcoming', 'manual', '5a000000-0000-4000-8000-000000000001'),
  ('5a000000-0000-4000-8000-000000000003', 'guided', 'quarterly', 500000, current_date - 88, current_date + 2, 'active', 'renewal_discussed', 'manual', '5a000000-0000-4000-8000-000000000001'),
  ('5a000000-0000-4000-8000-000000000005', 'guided', 'monthly', 199800, current_date - 3, current_date + 27, 'active', 'upcoming', 'manual', '5a000000-0000-4000-8000-000000000001');
-- Pia keeps a legacy VIP arrangement: Performance tier, her agreed ₱7,998 a month and its benefits.
insert into public.coaching_enrollments (athlete_id, tier, billing_period, price_cents, is_legacy_pricing, legacy_arrangement, entitlements_note, period_start, period_end, status, renewal_status, source, created_by) values
  ('5a000000-0000-4000-8000-000000000004', 'performance', 'monthly', 799800, true, 'vip_7998', 'Dean as coach and priority responses (VIP Coaching).', current_date - 10, current_date + 20, 'active', 'upcoming', 'manual', '5a000000-0000-4000-8000-000000000001');
-- Pia's previous period (renewed) for the analytics foundation.
insert into public.coaching_enrollments (athlete_id, tier, billing_period, price_cents, is_legacy_pricing, legacy_arrangement, period_start, period_end, status, renewal_status, source, created_by) values
  ('5a000000-0000-4000-8000-000000000004', 'performance', 'monthly', 799800, true, 'vip_7998', current_date - 40, current_date - 10, 'ended', 'renewed', 'manual', '5a000000-0000-4000-8000-000000000001');

-- Sessions in the last 8 days that the athletes should have reported (published, not drafts).
insert into public.training_sessions (user_id, session_date, title, sport, session_type, duration_minutes, distance_km, intensity, owner_type, source, status, coach_draft, published_at, created_by, purpose)
select a.id::uuid, current_date - x.ago, x.title, 'run', x.kind, x.mins, x.km, x.intensity, 'human_coach', 'human_coach', 'planned', false, now() - interval '10 days', '5a000000-0000-4000-8000-000000000001', '[cs-seed]'
from (values ('5a000000-0000-4000-8000-000000000002'), ('5a000000-0000-4000-8000-000000000003'), ('5a000000-0000-4000-8000-000000000004')) a(id)
cross join (values (8, 'Easy run', 'easy', 40, 6.0, 'easy'), (6, 'Tempo 20 min', 'tempo', 50, 8.0, 'moderate'), (4, 'Easy run', 'easy', 40, 6.0, 'easy'), (3, 'Long run', 'long', 80, 13.0, 'easy')) x(ago, title, kind, mins, km, intensity)
-- Works with either unique rule on training_sessions ((user_id, session_date) or, after Package F, with slot).
where not exists (select 1 from public.training_sessions t where t.user_id = a.id::uuid and t.session_date = current_date - x.ago);
-- Nico's first published workout (yesterday), which he completed.
insert into public.training_sessions (user_id, session_date, title, sport, session_type, duration_minutes, distance_km, intensity, owner_type, source, status, coach_draft, published_at, created_by, purpose)
select '5a000000-0000-4000-8000-000000000005', current_date - 1, 'First easy run', 'run', 'easy', 30, 4.0, 'easy', 'human_coach', 'human_coach', 'planned', false, now() - interval '2 days', '5a000000-0000-4000-8000-000000000006', '[cs-seed]'
where not exists (select 1 from public.training_sessions t where t.user_id = '5a000000-0000-4000-8000-000000000005' and t.session_date = current_date - 1);

-- Reports. Paolo, Pia and Nico report every published session of the last 10 days (including the
-- base seed's current-week sessions); Gia reports nothing (missing reports).
insert into public.workout_execution_records (user_id, training_session_id, status, completed_at, actual_duration_minutes, actual_distance_km, actual_rpe, overall_feeling, pain_present, pain_location, pain_severity, athlete_notes)
select s.user_id, s.id, 'completed', (s.session_date + time '07:00') at time zone 'Asia/Manila', s.duration_minutes, s.distance_km,
  case when s.session_type = 'tempo' then 7 else 4 end, 'as_expected',
  s.user_id = '5a000000-0000-4000-8000-000000000002' and s.session_date = current_date - 3,
  case when s.user_id = '5a000000-0000-4000-8000-000000000002' and s.session_date = current_date - 3 then 'right shin' end,
  case when s.user_id = '5a000000-0000-4000-8000-000000000002' and s.session_date = current_date - 3 then 3 end,
  '[cs-seed] ' || case when s.user_id = '5a000000-0000-4000-8000-000000000002' and s.session_date = current_date - 3 then 'Shin felt tight in the last 3 km.' else 'Felt good.' end
from public.training_sessions s
where s.session_date between current_date - 10 and current_date - 1 and coalesce(s.coach_draft, false) = false
  and s.user_id in ('5a000000-0000-4000-8000-000000000002', '5a000000-0000-4000-8000-000000000004', '5a000000-0000-4000-8000-000000000005')
  and not exists (select 1 from public.workout_execution_records w where w.training_session_id = s.id)
on conflict do nothing;

-- Pia's reports were reviewed by Dean.
insert into public.coach_attention_reviews (coach_id, athlete_id, alert_key, reviewed_at)
select '5a000000-0000-4000-8000-000000000001', s.user_id, 'workout:' || s.id, now()
from public.training_sessions s where s.session_date between current_date - 10 and current_date - 1 and s.user_id = '5a000000-0000-4000-8000-000000000004'
on conflict (coach_id, athlete_id, alert_key) do update set reviewed_at = excluded.reviewed_at;

-- Daily readiness: Paolo reports pain yesterday (severity 6); Pia is fine.
insert into public.daily_readiness (user_id, readiness_date, sleep_quality, energy, muscle_soreness, mental_stress, pain_present, pain_location, pain_severity, notes) values
  ('5a000000-0000-4000-8000-000000000002', current_date - 1, 3, 5, 6, 4, true, 'right shin', 6, '[cs-seed] Shin sore going down stairs.'),
  ('5a000000-0000-4000-8000-000000000004', current_date - 1, 4, 8, 3, 3, false, null, null, '[cs-seed] Ready.')
on conflict do nothing;

-- Messages: Gia wrote 2 days ago and has not had an answer.
insert into public.coach_messages (coach_id, athlete_id, sender_user_id, sender_role, body, created_at) values
  ('5a000000-0000-4000-8000-000000000001', '5a000000-0000-4000-8000-000000000003', '5a000000-0000-4000-8000-000000000001', 'coach', '[cs-seed] How did the week go?', now() - interval '5 days'),
  ('5a000000-0000-4000-8000-000000000001', '5a000000-0000-4000-8000-000000000003', '5a000000-0000-4000-8000-000000000003', 'athlete', '[cs-seed] Work has been crazy, I could not train much. Can we adjust?', now() - interval '2 days'),
  ('5a000000-0000-4000-8000-000000000001', '5a000000-0000-4000-8000-000000000004', '5a000000-0000-4000-8000-000000000004', 'athlete', '[cs-seed] Long run done!', now() - interval '2 days'),
  ('5a000000-0000-4000-8000-000000000001', '5a000000-0000-4000-8000-000000000004', '5a000000-0000-4000-8000-000000000001', 'coach', '[cs-seed] Great pacing. Recover well.', now() - interval '1 day');

-- Personal check-ins: Pia had one 2 days ago; Paolo's last one was 20 days ago.
insert into public.coach_studio_checkins (athlete_id, coach_id, created_by, kind, reason, status, completed_at, channel, summary) values
  ('5a000000-0000-4000-8000-000000000004', '5a000000-0000-4000-8000-000000000001', '5a000000-0000-4000-8000-000000000001', 'check_in', 'race_preparation', 'completed', now() - interval '2 days', 'call', '[cs-seed] Talked through 10k race plan.'),
  ('5a000000-0000-4000-8000-000000000002', '5a000000-0000-4000-8000-000000000001', '5a000000-0000-4000-8000-000000000001', 'check_in', 'routine', 'completed', now() - interval '20 days', 'message', '[cs-seed] Routine check-in.');

-- Pia's race is 6 weeks out (no alert yet).
update public.profiles set race_date = current_date + 42 where id = '5a000000-0000-4000-8000-000000000004';

commit;
