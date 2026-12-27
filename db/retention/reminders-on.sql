-- Turns the reminder scheduler ON in production. NOT part of any release: run it only after Dean approves reminders.
-- All or nothing. Nothing is sent until the server also has ATHLEVO_ENGAGEMENT_PUSH=on and its push keys,
-- so this can be run first and checked. Turn off again with reminders-off.sql.
begin;
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;
do $on$
begin
  if to_regprocedure('public.athlevo_engagement_kick()') is null then
    raise exception 'The retention database update is missing. Nothing was changed.';
  end if;
  update public.engagement_dispatch_config
     set url = 'https://athlevo.org/api/providers?action=engagement_dispatch' where id;
  if not found then raise exception 'The scheduler has no settings row. Nothing was changed.'; end if;
  perform cron.unschedule(jobid) from cron.job where jobname = 'athlevo-engagement-dispatch';
  perform cron.schedule('athlevo-engagement-dispatch', '*/15 * * * *', 'select public.athlevo_engagement_kick()');
  if (select count(*) from cron.job where jobname = 'athlevo-engagement-dispatch') <> 1 then
    raise exception 'The timer was not created exactly once. Nothing was changed.';
  end if;
end $on$;
commit;
