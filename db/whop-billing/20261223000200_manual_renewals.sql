-- Athlevo — Whop coaching billing: manually managed clients renew through Whop (no free trial).
--
-- An administrator creates a renewal link in Coach Studio for a client who pays manually (GCash,
-- bank transfer). It carries the client's agreed price and billing duration. The client authorises
-- recurring billing through Whop; Whop charges nothing before the client's prepaid period ends.
-- Until that first charge succeeds the client stays on manual billing exactly as today. When it
-- succeeds, the client's billing moves to Whop: training history, coach assignment and recorded
-- enrollments are kept, the manual period is marked renewed, and the Whop period starts after it.
--
--   * One live subscription per athlete (the existing unique index): no overlapping subscriptions.
--   * The first charge is never before the end of the client's latest manual period.
--   * Everything Whop sends before that first payment only records the authorisation, a
--     cancellation or a failed charge. It never changes billing, entitlements or the roster.
--
-- Safe to run twice. Undo: 20261223000200_manual_renewals.rollback.sql.

begin;

-- 1. A subscription is a trial (the default, every existing row) or a renewal of a manual client.
alter table public.coaching_subscriptions add column if not exists kind text not null default 'trial';
alter table public.coaching_subscriptions drop constraint if exists coaching_subscriptions_kind_check;
alter table public.coaching_subscriptions add constraint coaching_subscriptions_kind_check
  check (kind in ('trial', 'renewal'));
alter table public.coaching_subscriptions add column if not exists renewal_of_enrollment uuid
  references public.coaching_enrollments (id) on delete set null;
alter table public.coaching_subscriptions add column if not exists renewal_first_charge_at timestamptz;
alter table public.coaching_subscriptions add column if not exists renewal_authorized_at timestamptz;
alter table public.coaching_subscriptions add column if not exists renewal_created_by uuid
  references auth.users (id) on delete set null;
alter table public.coaching_subscriptions add column if not exists billing_switched_at timestamptz;

-- 2. Insert guard: a renewal may be prepared for a manually billed athlete; everything else is as before.
create or replace function public.athlevo_coaching_subscriptions_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'INSERT' or new.athlete_id is distinct from old.athlete_id then
    if public.athlevo_billing_mode(new.athlete_id) <> 'whop_managed' and new.kind <> 'renewal' then
      raise exception 'athlevo: Whop subscriptions are only for whop_managed athletes'
        using errcode = 'P0001';
    end if;
  end if;
  if tg_op = 'UPDATE' and new.kind is distinct from old.kind then
    raise exception 'athlevo: a subscription''s kind cannot change' using errcode = 'P0001';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

-- 3. Create (or, before the client has authorised it, replace) a renewal for a manual client.
create or replace function public.athlevo_create_renewal(
  p_athlete uuid, p_admin uuid, p_tier text, p_period text, p_price_cents integer,
  p_first_charge_at timestamptz default null, p_now timestamptz default now()
) returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_enr public.coaching_enrollments%rowtype;
  v_sub public.coaching_subscriptions%rowtype;
  v_paid_until timestamptz;
  v_first timestamptz;
  v_coach uuid;
begin
  if p_athlete is null or p_admin is null then return jsonb_build_object('state', 'invalid'); end if;
  if p_tier not in ('plan', 'guided', 'coaching', 'performance') or p_period not in ('weekly', 'monthly', 'quarterly') then
    return jsonb_build_object('state', 'invalid_tier');
  end if;
  if p_price_cents is null or p_price_cents <= 0 or p_price_cents > 10000000 then
    return jsonb_build_object('state', 'invalid_price');
  end if;
  if public.athlevo_billing_mode(p_athlete) = 'whop_managed' then
    return jsonb_build_object('state', 'already_automated');
  end if;

  -- The client's latest manual period: the renewal continues it.
  select * into v_enr from public.coaching_enrollments
   where athlete_id = p_athlete and source <> 'whop'
   order by period_end desc, created_at desc limit 1;
  if not found then return jsonb_build_object('state', 'no_manual_period'); end if;

  -- Paid through the end of the last manual day (Manila). Whop never charges before then: the first
  -- charge is 8:00 AM Manila the next day (midnight UTC), so Whop's page, which shows UTC dates,
  -- names the same day as Athlevo's.
  v_paid_until := ((v_enr.period_end + 1)::timestamp at time zone 'UTC');
  v_first := greatest(coalesce(p_first_charge_at, v_paid_until), v_paid_until, p_now);

  select coach_id into v_coach from public.coach_athlete_assignments
   where athlete_id = p_athlete and status = 'active' order by created_at limit 1;

  select * into v_sub from public.coaching_subscriptions
   where athlete_id = p_athlete and status in ('pending_checkout', 'trialing', 'active', 'past_due', 'canceling')
   for update;
  if found then
    if v_sub.kind = 'renewal' and v_sub.status = 'pending_checkout' and v_sub.renewal_authorized_at is null then
      update public.coaching_subscriptions
         set tier = p_tier, billing_period = p_period, price_cents = p_price_cents,
             renewal_of_enrollment = v_enr.id, renewal_first_charge_at = v_first, renewal_created_by = p_admin,
             coach_id = coalesce(v_coach, coach_id), whop_checkout_config_id = null, whop_plan_id = null
       where id = v_sub.id
      returning * into v_sub;
      return jsonb_build_object('state', 'ok', 'checkout_ref', v_sub.checkout_ref, 'subscription_id', v_sub.id,
                                'first_charge_at', v_first, 'paid_until', v_enr.period_end, 'replaced', true);
    end if;
    return jsonb_build_object('state', 'already_subscribed', 'status', v_sub.status, 'kind', v_sub.kind);
  end if;

  insert into public.coaching_subscriptions
    (athlete_id, coach_id, tier, billing_period, price_cents, currency, kind,
     renewal_of_enrollment, renewal_first_charge_at, renewal_created_by)
  values (p_athlete, v_coach, p_tier, p_period, p_price_cents, 'PHP', 'renewal',
          v_enr.id, v_first, p_admin)
  returning * into v_sub;
  return jsonb_build_object('state', 'ok', 'checkout_ref', v_sub.checkout_ref, 'subscription_id', v_sub.id,
                            'first_charge_at', v_first, 'paid_until', v_enr.period_end, 'replaced', false);
end;
$$;

-- 4. Withdraw a renewal the client has not authorised yet.
create or replace function public.athlevo_revoke_renewal(p_athlete uuid, p_now timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.coaching_subscriptions
     set status = 'canceled', canceled_at = p_now, ended_at = p_now
   where athlete_id = p_athlete and kind = 'renewal' and status = 'pending_checkout' and renewal_authorized_at is null;
  return jsonb_build_object('state', case when found then 'ok' else 'nothing_to_revoke' end);
end;
$$;

-- 5. Move a manual client to Whop billing once their first Whop charge has succeeded.
create or replace function public.athlevo_switch_to_whop_billing(p_sub_id uuid, p_now timestamptz default now())
returns boolean
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  s public.coaching_subscriptions%rowtype;
begin
  select * into s from public.coaching_subscriptions where id = p_sub_id for update;
  if not found or s.kind <> 'renewal' then return false; end if;
  if public.athlevo_billing_mode(s.athlete_id) = 'whop_managed' then return true; end if;

  perform set_config('athlevo.allow_legacy_migration', 'on', true);
  insert into public.athlete_billing_accounts (athlete_id, billing_mode, legacy_protected, source)
  values (s.athlete_id, 'whop_managed', false, 'admin')
  on conflict (athlete_id) do update
     set billing_mode = 'whop_managed', legacy_protected = false, source = 'admin';
  perform set_config('athlevo.allow_legacy_migration', 'off', true);

  -- The manual period was renewed. Nothing else about it changes.
  if s.renewal_of_enrollment is not null then
    update public.coaching_enrollments
       set renewal_status = 'renewed', non_renewal_reason = null, non_renewal_note = null
     where id = s.renewal_of_enrollment and renewal_status <> 'renewed';
  end if;
  update public.coaching_subscriptions set billing_switched_at = coalesce(billing_switched_at, p_now) where id = s.id;
  return true;
end;
$$;

-- 6. Webhook handling. The existing handler is kept unchanged (renamed) and called for everything
-- it already handles. Before a renewal's first payment the client is still manually billed, so the
-- handler would ignore Whop's events: this records what they mean for the renewal first.
do $$
begin
  if to_regprocedure('public.athlevo_apply_whop_coaching_event_core(jsonb, timestamptz)') is null then
    alter function public.athlevo_apply_whop_coaching_event(jsonb, timestamptz)
      rename to athlevo_apply_whop_coaching_event_core;
  end if;
end $$;

create or replace function public.athlevo_apply_whop_coaching_event(p_event jsonb, p_now timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_type text := lower(coalesce(p_event ->> 'event_type', ''));
  m jsonb := p_event -> 'membership';
  pay jsonb := p_event -> 'payment';
  s public.coaching_subscriptions%rowtype;
  v_mid text;
  v_ref uuid;
  v_mstatus text;
  v_paid boolean;
  v_done boolean;
  v_result jsonb;
begin
  v_mid := coalesce(m ->> 'id', pay ->> 'membership_id');
  if v_mid is not null then
    select * into s from public.coaching_subscriptions where whop_membership_id = v_mid and kind = 'renewal' for update;
  end if;
  if s.id is null then
    begin
      v_ref := coalesce(m ->> 'checkout_ref', pay ->> 'checkout_ref')::uuid;
    exception when others then v_ref := null;
    end;
    if v_ref is not null then
      select * into s from public.coaching_subscriptions where checkout_ref = v_ref and kind = 'renewal' for update;
    end if;
  end if;

  -- Not a renewal, or the client already moved to Whop billing: the existing handler does it all.
  if s.id is null or public.athlevo_billing_mode(s.athlete_id) = 'whop_managed' then
    return public.athlevo_apply_whop_coaching_event_core(p_event, p_now);
  end if;

  -- A delivery already handled changes nothing (the existing handler reports it as a duplicate).
  select (status = 'processed' or (status = 'ignored' and outcome is distinct from 'not_an_athlevo_coaching_subscription'))
    into v_done from public.whop_webhook_events where webhook_id = p_event ->> 'webhook_id';
  if coalesce(v_done, false) then
    return public.athlevo_apply_whop_coaching_event_core(p_event, p_now);
  end if;

  v_mstatus := lower(coalesce(m ->> 'status', ''));
  v_paid := v_type = 'payment.succeeded' and coalesce((pay ->> 'total_cents')::integer, 0) > 0;

  if v_paid and s.status in ('pending_checkout', 'canceled', 'expired') and s.first_paid_at is null then
    -- The first renewal charge succeeded: switch billing, then let the existing handler take it from here.
    if s.whop_membership_id is null and v_mid is not null then
      update public.coaching_subscriptions set whop_membership_id = v_mid where id = s.id;
    end if;
    update public.coaching_subscriptions
       set status = 'pending_checkout', canceled_at = null, ended_at = null, access_ends_at = null
     where id = s.id;
    perform public.athlevo_switch_to_whop_billing(s.id, p_now);
    v_result := public.athlevo_apply_whop_coaching_event_core(p_event, p_now);
    perform public.athlevo_whop_action(s.athlete_id, 'whop_renewal_paid:' || s.id, 'renewal_paid', 'low', 'positive',
      'Renewal paid through Whop. This client is now billed automatically.',
      'Confirm their next training block objectives.',
      jsonb_build_object('subscription_id', s.id), p_now);
    return v_result;
  end if;

  if s.status = 'pending_checkout' then
    if v_mid is not null and (s.whop_membership_id is null or s.whop_membership_id = v_mid) then
      update public.coaching_subscriptions
         set whop_membership_id = v_mid,
             whop_plan_id = coalesce(m ->> 'variant_id', whop_plan_id),
             whop_user_id = coalesce(m ->> 'user_id', whop_user_id),
             whop_member_id = coalesce(m ->> 'member_id', whop_member_id)
       where id = s.id;
    end if;
    if v_mstatus in ('canceled', 'expired', 'completed') or (m is not null and coalesce((m ->> 'cancel_at_period_end')::boolean, false)) then
      -- The client withdrew the authorisation before the first charge: nothing was paid, nothing changes.
      update public.coaching_subscriptions
         set status = 'canceled', cancel_at_period_end = true, canceled_at = coalesce(canceled_at, p_now), ended_at = p_now
       where id = s.id;
      perform public.athlevo_whop_action(s.athlete_id, 'whop_renewal_canceled:' || s.id, 'renewal_canceled', 'high', 'amber',
        'The client withdrew their Whop renewal before the first charge. They stay on manual billing.',
        'Ask personally how they would like to continue.',
        jsonb_build_object('subscription_id', s.id), p_now);
    elsif v_type = 'payment.failed' then
      update public.coaching_subscriptions
         set last_payment_failed_at = p_now, payment_failures = payment_failures + 1,
             last_failure_message = left(pay ->> 'failure_message', 300)
       where id = s.id;
      perform public.athlevo_whop_action(s.athlete_id, 'whop_renewal_failed:' || coalesce(pay ->> 'id', p_event ->> 'webhook_id'), 'payment_failed', 'high', 'red',
        'The first renewal charge failed' || coalesce(': ' || left(pay ->> 'failure_message', 120), '.') || ' Whop will retry. Billing stays manual until a charge succeeds.',
        'Check in personally and ask the client to update their card in Whop.',
        jsonb_build_object('subscription_id', s.id, 'payment_id', pay ->> 'id'), p_now);
    elsif v_mid is not null and s.renewal_authorized_at is null and v_mstatus not in ('', 'canceled', 'expired', 'completed') then
      update public.coaching_subscriptions set renewal_authorized_at = p_now where id = s.id;
      perform public.athlevo_whop_action(s.athlete_id, 'whop_renewal_authorized:' || s.id, 'renewal_authorized', 'low', 'positive',
        'The client authorised automatic renewal through Whop. First charge on '
          || to_char(s.renewal_first_charge_at at time zone 'Asia/Manila', 'Mon DD') || ', after their paid period.',
        'Nothing to do now. Their current period continues as agreed.',
        jsonb_build_object('subscription_id', s.id), p_now);
    end if;
  end if;

  -- The existing handler records the delivery (as not yet for a Whop-billed athlete).
  return public.athlevo_apply_whop_coaching_event_core(p_event, p_now);
end;
$$;

-- 7. Server only.
revoke all on function public.athlevo_create_renewal(uuid, uuid, text, text, integer, timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.athlevo_revoke_renewal(uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.athlevo_switch_to_whop_billing(uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.athlevo_apply_whop_coaching_event(jsonb, timestamptz) from public, anon, authenticated;
revoke all on function public.athlevo_apply_whop_coaching_event_core(jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.athlevo_create_renewal(uuid, uuid, text, text, integer, timestamptz, timestamptz) to service_role;
grant execute on function public.athlevo_revoke_renewal(uuid, timestamptz) to service_role;
grant execute on function public.athlevo_apply_whop_coaching_event(jsonb, timestamptz) to service_role;

commit;
