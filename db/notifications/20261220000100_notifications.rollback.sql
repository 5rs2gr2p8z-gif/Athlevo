-- Rollback of 20261220000100_notifications.sql. Removes the outbox, the inbox, the triggers and
-- the sweep. The preference columns are left in place (harmless; dropping them loses choices).
begin;
do $$ begin perform cron.unschedule(jobid) from cron.job where jobname = 'athlevo-notifications-sweep';
exception when others then null; end $$;
drop trigger if exists profiles_queue_notification_events on public.profiles;
drop function if exists public.athlevo_queue_profile_events();
drop trigger if exists notification_events_kick on public.notification_events;
drop function if exists public.athlevo_notification_event_queued();
drop function if exists public.athlevo_notifications_kick();
drop table if exists public.notification_dispatch_config;
drop table if exists public.notifications;
drop table if exists public.notification_events;
commit;
