-- Athlevo — Whop coaching billing: an athlete whose coach was chosen by hand can still pay by card.
--
-- Until now any hand-made assignment marked the athlete as an existing client who pays by hand, so someone
-- given a coach before opening checkout was told card payment was not available. From the moment this is
-- applied, a NEW assignment counts only together with a recorded payment made by hand. Assignments made
-- before it keep counting exactly as they did, so nobody's standing changes on the day it is applied.
--
-- Unchanged: protected accounts, accounts from before the cutoff, recorded hand-paid periods, people who
-- paid before registering. It charges nobody, moves nobody and writes one setting. Safe to run twice.
-- Needs the Business tables (biz_ledger). Undo: 20270101000100_coach_before_checkout.rollback.sql.

begin;
do $$ begin
  if to_regclass('public.biz_ledger') is null then raise exception 'athlevo: apply the Business workspace update first'; end if;
end $$;

-- Written once: running this again never moves the date.
insert into public.athlevo_billing_settings (key, value)
  values ('hand_assignment_is_client_until', to_jsonb(now())) on conflict (key) do nothing;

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
  v_counts_until timestamptz;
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
  select (value #>> '{}')::timestamptz into v_counts_until
    from public.athlevo_billing_settings where key = 'hand_assignment_is_client_until';
  v_auto := public.athlevo_signup_auto_assignment(p_athlete);
  if exists (select 1 from public.coach_athlete_assignments a
              where a.athlete_id = p_athlete and a.status in ('invited', 'active', 'paused')
                and a.id is distinct from v_auto
                -- Since this update, choosing a coach says nothing about payment. Before it, it did.
                and (v_counts_until is null or a.created_at < v_counts_until
                     or exists (select 1 from public.biz_ledger g
                                 where g.athlete_id = p_athlete and g.kind = 'payment' and g.category = 'coaching'
                                   and g.source <> 'whop' and g.voided_at is null))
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
