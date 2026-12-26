-- Athlevo — Whop coaching billing: clients who paid Athlevo directly before creating an account.
--
-- Until their paid period is recorded against an account, a new sign-up looks like any new athlete
-- and would be offered the free trial. This keeps a server-only list of their emails. An account
-- with a listed email counts as manually managed: no paywall, no trial, no self-serve checkout.
--
-- The Sales CRM's unlinked paid clients (biz_leads) count the same way once that table exists.
--
-- It only withholds the trial offer. It grants no access, records no payment and links no records:
-- the coach still records the paid period by hand. Once that is recorded, the entry is redundant.
-- Every other rule of athlevo_is_legacy_account is unchanged. Safe to run twice.
-- Undo: 20261224000200_paid_before_registering.rollback.sql.

begin;

create table if not exists public.coaching_paid_unregistered (
  email      text primary key check (email = lower(btrim(email)) and position('@' in email) > 1 and char_length(email) <= 254),
  full_name  text check (full_name is null or char_length(full_name) <= 160),
  created_at timestamptz not null default now()
);
alter table public.coaching_paid_unregistered enable row level security;   -- no policies: server only
revoke all on public.coaching_paid_unregistered from public, anon, authenticated;
grant select, insert, update, delete on public.coaching_paid_unregistered to service_role;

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
  v_paid boolean;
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
  if exists (select 1 from public.coaching_paid_unregistered p
              join auth.users u on lower(btrim(u.email)) = p.email
              where u.id = p_athlete) then
    return true;                                            -- paid Athlevo directly before registering
  end if;
  if to_regclass('public.biz_leads') is not null then       -- the Sales CRM's paid clients not linked yet
    execute $q$
      select exists (select 1 from public.biz_leads l join auth.users u on lower(btrim(u.email)) = l.email
                      where u.id = $1 and l.paid_cents is not null and l.athlete_id is null and l.settled_at is null)
    $q$ into v_paid using p_athlete;
    if v_paid then return true; end if;
  end if;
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

revoke all on function public.athlevo_is_legacy_account(uuid) from public, anon, authenticated;
grant execute on function public.athlevo_is_legacy_account(uuid) to service_role;

commit;
