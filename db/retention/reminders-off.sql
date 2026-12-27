-- Turns the reminder scheduler OFF. Safe to run at any time and more than once. Keeps every athlete's own choices.
begin;
update public.engagement_dispatch_config set url = null where id;
do $off$
begin
  if to_regclass('cron.job') is not null then
    perform cron.unschedule(jobid) from cron.job where jobname = 'athlevo-engagement-dispatch';
  end if;
end $off$;
commit;
