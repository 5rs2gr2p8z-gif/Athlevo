-- Athlevo: follow every card payment once an hour, from the database itself. No computer or AI account is involved.
--
-- What it does: asks Athlevo's own public address op=watch. That address checks recent card payments, emails the owner
-- when something is missing, and withdraws the unpaid card page of someone who has paid by hand. It answers yes or no
-- and holds no names. No key or password is stored here. It cannot charge, refund or cancel anything.
-- It adds two standard Supabase extensions and two scheduled jobs. No table, row or access rule of Athlevo changes.
--
-- PRODUCTION: only with Dean's written approval. On staging, replace the address with https://athlevo-staging.vercel.app
-- Undo:  select cron.unschedule('athlevo-payment-check'); select cron.unschedule('athlevo-cron-history-cleanup');
-- Look:  select start_time, status from cron.job_run_details order by start_time desc limit 5;
--        select created, status_code, content, error_msg from net._http_response order by created desc limit 5;  -- kept 6 hours

create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

-- Scheduling a name again replaces the job, so running this file twice never makes a second check.
select cron.schedule('athlevo-payment-check', '17 * * * *', $job$
  select net.http_get(
    url := 'https://athlevo.org/api/providers?action=coaching_billing&op=watch',
    timeout_milliseconds := 60000);
$job$);

select cron.schedule('athlevo-cron-history-cleanup', '40 20 * * 0', $job$
  delete from cron.job_run_details where end_time < now() - interval '30 days';
$job$);
