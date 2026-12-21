-- Rollback for 20261221000200_self_serve_trial.sql. Removes the two functions only; every row stays.
-- Deploy server code without the app paywall first.
begin;
drop function if exists public.athlevo_start_self_serve_trial(uuid, text, text, timestamptz, uuid);
drop function if exists public.athlevo_self_serve_trial_state(uuid);
commit;
