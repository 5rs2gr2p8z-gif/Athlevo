-- Athlevo — Whop coaching billing: accounts auto-assigned to a coach at sign-up can start a trial.
--
-- Production has a sign-up rule (trigger athlevo_assign_new_athlete, Dec 16) that puts every new
-- athlete on Coach Dean's roster and logs it in coach_assignment_backfill_20261216. The legacy check
-- read that automatic assignment as a manually coached client, so every new account was refused a
-- trial. This update:
--   1. recognises that one automatic sign-up assignment (logged by the rule, made within a minute
--      of the log entry, for an account created after the legacy cut-off) and no longer counts it
--      as manual coaching. Every other rule of athlevo_is_legacy_account is unchanged: protected
--      accounts, older accounts, non-Whop enrollments and any other coach assignment stay manual.
--   2. links a new subscription to that assignment (same coach, or the subscription has none yet),
--      so activation keeps the athlete on that roster and cancellation or expiry ends it.
-- Where the sign-up rule does not exist (staging) nothing changes. Safe to run twice.

begin;

-- 1. The automatic sign-up assignment of an athlete, or null.
create or replace function public.athlevo_signup_auto_assignment(p_athlete uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = public, auth
as $$
declare
  v_cutoff timestamptz;
  v_created timestamptz;
  v_id uuid;
begin
  if p_athlete is null or to_regclass('public.coach_assignment_backfill_20261216') is null then
    return null;
  end if;
  select (value #>> '{}')::timestamptz into v_cutoff
    from public.athlevo_billing_settings where key = 'legacy_cutoff';
  select created_at into v_created from auth.users where id = p_athlete;
  if v_cutoff is null or v_created is null or v_created < v_cutoff then return null; end if;
  execute $q$
    select a.id
      from public.coach_athlete_assignments a
      join public.coach_assignment_backfill_20261216 l on l.athlete_id = a.athlete_id
     where a.athlete_id = $1
       and l.logged_at >= $2
       and a.created_by = a.coach_id
       and a.created_at between l.logged_at - interval '1 minute' and l.logged_at + interval '1 minute'
     order by a.created_at
     limit 1
  $q$ into v_id using p_athlete, v_cutoff;
  return v_id;
end;
$$;

-- 2. The legacy check, unchanged except that the automatic sign-up assignment is not manual coaching.
create or replace function public.athlevo_is_legacy_account(p_athlete uuid)
returns boolean
language plpgsql
stable
set search_path = public, auth
as $$
declare
  v_cutoff timestamptz;
  v_created timestamptz;
  v_auto uuid;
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
  v_auto := public.athlevo_signup_auto_assignment(p_athlete);
  if exists (select 1 from public.coach_athlete_assignments a
              where a.athlete_id = p_athlete and a.status in ('invited', 'active', 'paused')
                and a.id is distinct from v_auto
                and not exists (select 1 from public.coaching_subscriptions s
                                 where s.assignment_id = a.id)) then
    return true;
  end if;
  return false;
end;
$$;

-- 3. A new subscription adopts the automatic sign-up assignment when the coach matches (or none is set).
create or replace function public.athlevo_link_signup_assignment()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_auto uuid;
  v_coach uuid;
begin
  if new.assignment_id is null then
    v_auto := public.athlevo_signup_auto_assignment(new.athlete_id);
    if v_auto is not null then
      select coach_id into v_coach from public.coach_athlete_assignments
       where id = v_auto and status = 'active';
      if v_coach is not null and (new.coach_id is null or new.coach_id = v_coach) then
        new.assignment_id := v_auto;
        new.coach_id := v_coach;
      end if;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists coaching_subscriptions_link_signup on public.coaching_subscriptions;
create trigger coaching_subscriptions_link_signup
  before insert on public.coaching_subscriptions
  for each row execute function public.athlevo_link_signup_assignment();

revoke all on function public.athlevo_signup_auto_assignment(uuid) from public, anon, authenticated;
revoke all on function public.athlevo_is_legacy_account(uuid) from public, anon, authenticated;
revoke all on function public.athlevo_link_signup_assignment() from public, anon, authenticated;
grant execute on function public.athlevo_signup_auto_assignment(uuid) to service_role;
grant execute on function public.athlevo_is_legacy_account(uuid) to service_role;

commit;
