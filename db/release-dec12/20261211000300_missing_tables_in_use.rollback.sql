-- Rollback: removes the objects created by 20261211000300. Deletes any reminder
-- settings and metric snapshots saved after the fix.
begin;
drop index if exists public.activities_user_external_idx;
drop index if exists public.activities_user_start_idx;
drop table if exists public.athlete_metrics;
drop table if exists public.notification_preferences;
commit;
