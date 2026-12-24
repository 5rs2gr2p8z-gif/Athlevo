-- Undo 20261223000200_manual_renewals.sql. Refuses while any renewal subscription exists: cancel or
-- remove those first (a client already moved to Whop billing stays on it).
begin;
do $$
begin
  if exists (select 1 from public.coaching_subscriptions where kind = 'renewal') then
    raise exception 'athlevo: renewal subscriptions exist; keep this migration';
  end if;
end $$;
drop function if exists public.athlevo_create_renewal(uuid, uuid, text, text, integer, timestamptz, timestamptz);
drop function if exists public.athlevo_revoke_renewal(uuid, timestamptz);
drop function if exists public.athlevo_switch_to_whop_billing(uuid, timestamptz);
do $$
begin
  if to_regprocedure('public.athlevo_apply_whop_coaching_event_core(jsonb, timestamptz)') is not null then
    drop function if exists public.athlevo_apply_whop_coaching_event(jsonb, timestamptz);
    alter function public.athlevo_apply_whop_coaching_event_core(jsonb, timestamptz)
      rename to athlevo_apply_whop_coaching_event;
  end if;
end $$;
revoke all on function public.athlevo_apply_whop_coaching_event(jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.athlevo_apply_whop_coaching_event(jsonb, timestamptz) to service_role;
create or replace function public.athlevo_coaching_subscriptions_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'INSERT' or new.athlete_id is distinct from old.athlete_id then
    if public.athlevo_billing_mode(new.athlete_id) <> 'whop_managed' then
      raise exception 'athlevo: Whop subscriptions are only for whop_managed athletes'
        using errcode = 'P0001';
    end if;
  end if;
  new.updated_at := now();
  return new;
end;
$$;
alter table public.coaching_subscriptions drop constraint if exists coaching_subscriptions_kind_check;
alter table public.coaching_subscriptions
  drop column if exists billing_switched_at, drop column if exists renewal_created_by,
  drop column if exists renewal_authorized_at, drop column if exists renewal_first_charge_at,
  drop column if exists renewal_of_enrollment, drop column if exists kind;
commit;
