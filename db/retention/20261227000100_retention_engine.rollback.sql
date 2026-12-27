-- Removes the Retention Engine. Deletes its own records (streak days, breaks, phases, acknowledgments,
-- notification choices) and nothing else.
begin;
do $$ begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'athlevo-engagement-dispatch';
exception when others then null; end $$;
drop function if exists public.athlevo_engagement_kick();
drop function if exists public.athlevo_engagement_claim_run();
drop function if exists public.athlevo_record_app_day(uuid, date);
drop table if exists public.engagement_dispatch_config;
drop table if exists public.engagement_notifications;
drop table if exists public.engagement_preferences;
drop table if exists public.workout_acknowledgments;
drop table if exists public.coaching_phases;
drop function if exists public.athlevo_phase_no_overlap();
drop table if exists public.athlete_breaks;
drop table if exists public.athlete_app_days;
commit;
