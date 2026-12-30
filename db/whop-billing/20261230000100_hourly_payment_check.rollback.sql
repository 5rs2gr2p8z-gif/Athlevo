-- Stops the hourly payment check. The extensions stay: other scheduled work may use them. No Athlevo data is touched.
select cron.unschedule(jobname) from cron.job where jobname in ('athlevo-payment-check', 'athlevo-cron-history-cleanup');
