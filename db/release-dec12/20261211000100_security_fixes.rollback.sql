-- Rollback for 20261211000100_security_fixes.sql. Restores the exact pre-fix state
-- (including the security holes), so use only if a fix breaks something.
begin;
drop trigger if exists profiles_guard_role on public.profiles;
drop function if exists public.athlevo_guard_profile_role();

alter view public.user_entitlement_status reset (security_invoker);
grant all on public.user_entitlement_status to anon, authenticated;

create or replace function public.ensure_free_trial(p_user_id uuid)
returns setof public.subscriptions
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_row public.subscriptions%rowtype;
begin
  select * into v_row
  from public.subscriptions
  where user_id = p_user_id;

  if not found then
    if exists (
      select 1
      from public.pending_whop_entitlements p
      join auth.users u on lower(u.email) = p.email
      where u.id = p_user_id
        and p.claimed_at is null
    ) then
      return;
    end if;
    insert into public.subscriptions (
      user_id, plan_id, status, billing_interval, trial_started_at
    ) values (
      p_user_id, 'free', 'active', 'none', now()
    )
    on conflict (user_id) do update
      set trial_started_at = coalesce(public.subscriptions.trial_started_at, now()),
          updated_at = now()
    returning * into v_row;
  elsif v_row.trial_started_at is null then
    update public.subscriptions
    set trial_started_at = now(),
        updated_at = now()
    where user_id = p_user_id
    returning * into v_row;
  end if;

  return next v_row;
end;
$function$;

grant execute on function public.handle_new_user() to public, anon, authenticated;
alter function public.set_updated_at() reset search_path;
commit;
