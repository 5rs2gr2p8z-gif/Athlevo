-- Undo 20261223000300_manual_trials.sql. Refuses while any manual trial or duration-choice link exists.
begin;
do $$
begin
  if exists (select 1 from public.coaching_enrollments where is_trial)
     or exists (select 1 from public.coaching_subscriptions where renewal_period_choice) then
    raise exception 'athlevo: manual trials or duration-choice links exist; remove them first';
  end if;
end $$;
drop function if exists public.athlevo_start_manual_trial(uuid, uuid, date, date, timestamptz);
drop function if exists public.athlevo_extend_manual_trial(uuid, date, timestamptz);
drop function if exists public.athlevo_set_renewal_choice(uuid, boolean);
drop function if exists public.athlevo_choose_renewal_period(uuid, text, integer);
alter table public.coaching_subscriptions drop column if exists renewal_period_choice;
alter table public.coaching_enrollments drop column if exists is_trial;
commit;
