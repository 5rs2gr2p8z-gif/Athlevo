-- Undo 20261223000100_signup_auto_assignment.sql: restores the previous legacy check and removes the link trigger.
begin;
drop trigger if exists coaching_subscriptions_link_signup on public.coaching_subscriptions;
drop function if exists public.athlevo_link_signup_assignment();
create or replace function public.athlevo_is_legacy_account(p_athlete uuid)
returns boolean
language plpgsql
stable
set search_path = public, auth
as $$
declare
  v_cutoff timestamptz;
  v_created timestamptz;
begin
  if exists (select 1 from public.athlete_billing_accounts b
              where b.athlete_id = p_athlete and b.legacy_protected) then
    return true;
  end if;
  select (value #>> '{}')::timestamptz into v_cutoff
    from public.athlevo_billing_settings where key = 'legacy_cutoff';
  select created_at into v_created from auth.users where id = p_athlete;
  if v_created is null then return true; end if;              -- unknown account: fail closed
  if v_cutoff is null or v_created < v_cutoff then return true; end if;
  if exists (select 1 from public.coaching_enrollments e
              where e.athlete_id = p_athlete and e.source <> 'whop') then
    return true;
  end if;
  if exists (select 1 from public.coach_athlete_assignments a
              where a.athlete_id = p_athlete and a.status in ('invited', 'active', 'paused')
                and not exists (select 1 from public.coaching_subscriptions s
                                 where s.assignment_id = a.id)) then
    return true;
  end if;
  return false;
end;
$$;
drop function if exists public.athlevo_signup_auto_assignment(uuid);
revoke all on function public.athlevo_is_legacy_account(uuid) from public, anon, authenticated;
grant execute on function public.athlevo_is_legacy_account(uuid) to service_role;
commit;
