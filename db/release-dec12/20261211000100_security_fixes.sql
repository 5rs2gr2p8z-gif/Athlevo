-- Phase 0 · S1–S5 · Security fixes found in the live schema check of 2026-12-10.
-- Additive and reversible. Does not change any row of data.
-- Rollback: see 20261211000100_security_fixes.rollback.sql

begin;

-- ─────────────────────────────────────────────────────────────────────────
-- S1 · CRITICAL · Stop users from changing their own profiles.role
-- The live UPDATE policy "Users update own profile" lets a signed-in user
-- update any column of their own row, including role, so anyone could make
-- themselves 'admin'. This trigger blocks role changes made through the
-- public API (roles anon / authenticated). Server code using the service
-- role, and SECURITY DEFINER functions such as handle_new_user() and
-- athlevo_set_role_by_email(), run as other roles and are unaffected.
-- ─────────────────────────────────────────────────────────────────────────
create or replace function public.athlevo_guard_profile_role()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if current_user in ('anon', 'authenticated') then
    if tg_op = 'INSERT' then
      new.role := 'athlete';
    elsif new.role is distinct from old.role then
      raise exception 'Only an administrator can change an account role.'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_guard_role on public.profiles;
create trigger profiles_guard_role
  before insert or update on public.profiles
  for each row execute function public.athlevo_guard_profile_role();

-- ─────────────────────────────────────────────────────────────────────────
-- S2 · HIGH · Close the public user_entitlement_status view
-- The view runs with its owner's rights (bypassing row-level security) and
-- is granted to anon and authenticated, so anyone holding the public API key
-- could read, update or delete every subscription row through it. No app
-- code uses it. Revoke access and make it respect the caller's rights.
-- (Dropping it entirely can follow once this has been live for a week.)
-- ─────────────────────────────────────────────────────────────────────────
revoke all on public.user_entitlement_status from anon, authenticated;
alter view public.user_entitlement_status set (security_invoker = true);

-- ─────────────────────────────────────────────────────────────────────────
-- S3 · MEDIUM · ensure_free_trial() may only be called for yourself
-- It runs with elevated rights and accepts any user id. The browser calls it
-- with the signed-in user's own id; the server calls it with the service
-- role. Both keep working. Body below is the live body plus one guard.
-- ─────────────────────────────────────────────────────────────────────────
create or replace function public.ensure_free_trial(p_user_id uuid)
returns setof public.subscriptions
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_row public.subscriptions%rowtype;
begin
  if auth.role() = 'authenticated' and p_user_id is distinct from auth.uid() then
    raise exception 'You can only start a trial for your own account.'
      using errcode = '42501';
  end if;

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

-- ─────────────────────────────────────────────────────────────────────────
-- S4 · LOW · handle_new_user() is a trigger function; nobody should call it
-- through the API. The sign-up trigger keeps firing (firing a trigger does
-- not check EXECUTE).
-- ─────────────────────────────────────────────────────────────────────────
revoke execute on function public.handle_new_user() from public, anon, authenticated;

-- ─────────────────────────────────────────────────────────────────────────
-- S5 · LOW · Pin set_updated_at()'s search_path (Supabase advisor warning)
-- ─────────────────────────────────────────────────────────────────────────
alter function public.set_updated_at() set search_path = public;

commit;

-- Check queries (run after applying; each should return true):
--   select exists(select 1 from pg_trigger where tgname = 'profiles_guard_role');
--   select not has_table_privilege('anon', 'public.user_entitlement_status', 'SELECT');
--   select pg_get_functiondef('public.ensure_free_trial(uuid)'::regprocedure) like '%only start a trial for your own%';
--   select not has_function_privilege('authenticated', 'public.handle_new_user()', 'EXECUTE');
