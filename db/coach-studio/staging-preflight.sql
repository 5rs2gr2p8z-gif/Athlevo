-- Coach Studio workspace · READ-ONLY preflight for Athlevo Staging.
-- Shows which database packages the branch needs are already applied. Changes nothing.
begin read only;
select 'Package A · security fixes (role self-escalation closed)' as package,
       exists (select 1 from pg_proc where proname = 'athlevo_guard_profile_role') as applied
union all
select 'Package E · workout screenshots (bucket + column)' as package,
       exists (select 1 from storage.buckets where id = 'workout-reports')
       and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'workout_execution_records' and column_name = 'screenshot_paths') as applied
union all
select 'Package F · several workouts a day + strength (security/003)',
       exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'training_sessions' and column_name = 'slot')
       and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'training_sessions' and column_name = 'strength')
union all
select 'Coach Studio phase 1 (20261216000100)',
       to_regclass('public.coach_studio_settings') is not null and to_regclass('public.coaching_enrollments') is not null
union all
select 'Coach messaging (20261217000100)',
       exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'coach_messages' and column_name = 'read_at')
       and exists (select 1 from storage.buckets where id = 'coach-messages')
union all
select 'Push notifications (20261217000200)',
       to_regclass('public.push_subscriptions') is not null;
rollback;
