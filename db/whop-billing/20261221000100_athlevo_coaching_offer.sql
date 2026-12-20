-- Athlevo: one public offer, Athlevo Coaching, billed weekly, monthly or every 3 months.
--
-- Run AFTER 20261218000100_whop_coaching_billing.sql (never run that file again). Additive and safe
-- to run twice. No existing row is changed: every current athlete, enrollment, price, assignment and
-- billing arrangement stays exactly as it is, and manually managed athletes stay manual.
--
--   Athlevo Coaching (tier 'coaching')       599/week, 1,999/month, 4,599/3 months
--   Private, through an invitation only:     'plan' 999/month, 'performance' 4,998/month
--
-- Prices mirror js/offerCatalog.js (tests/whop-coaching-billing-db.test.mjs compares them). They are
-- before tax: Whop adds the tax. Guided can no longer be started; existing Guided rows keep working.
-- Works with both the earlier and the new server code: the earlier four-argument call still resolves.

begin;

-- 1. Allow the new tier and the weekly period next to the existing values.
alter table public.coaching_enrollments drop constraint if exists coaching_enrollments_tier_check;
alter table public.coaching_enrollments add constraint coaching_enrollments_tier_check
  check (tier in ('plan', 'guided', 'coaching', 'performance'));
alter table public.coaching_enrollments drop constraint if exists coaching_enrollments_billing_period_check;
alter table public.coaching_enrollments add constraint coaching_enrollments_billing_period_check
  check (billing_period in ('weekly', 'monthly', 'quarterly', 'other'));

alter table public.coaching_trial_invites drop constraint if exists coaching_trial_invites_recommended_tier_check;
alter table public.coaching_trial_invites add constraint coaching_trial_invites_recommended_tier_check
  check (recommended_tier in ('plan', 'guided', 'coaching', 'performance'));

alter table public.coaching_subscriptions drop constraint if exists coaching_subscriptions_tier_check;
alter table public.coaching_subscriptions add constraint coaching_subscriptions_tier_check
  check (tier in ('plan', 'guided', 'coaching', 'performance'));
alter table public.coaching_subscriptions add column if not exists billing_period text not null default 'monthly';
alter table public.coaching_subscriptions drop constraint if exists coaching_subscriptions_billing_period_check;
alter table public.coaching_subscriptions add constraint coaching_subscriptions_billing_period_check
  check (billing_period in ('weekly', 'monthly', 'quarterly'));

-- 2. The price of each option that can be started now; null for anything else.
create or replace function public.athlevo_coaching_price_cents(p_tier text, p_period text)
returns integer
language sql
immutable
set search_path = public
as $$
  select case p_tier || ':' || p_period
    when 'coaching:weekly' then 59900
    when 'coaching:monthly' then 199900
    when 'coaching:quarterly' then 459900
    when 'plan:monthly' then 99900
    when 'performance:monthly' then 499800
  end;
$$;

-- 3. Redeem an invitation, now with a billing period. The earlier signature is replaced, so a call
-- with four named arguments keeps working (monthly).
drop function if exists public.athlevo_redeem_trial_invite(text, uuid, text, timestamptz);
create or replace function public.athlevo_redeem_trial_invite(
  p_code text, p_athlete uuid, p_tier text, p_now timestamptz default now(), p_period text default 'monthly'
) returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_inv public.coaching_trial_invites%rowtype;
  v_sub public.coaching_subscriptions%rowtype;
  v_price integer;
  v_offered text;
begin
  if p_athlete is null then return jsonb_build_object('state', 'invalid'); end if;
  select * into v_inv from public.coaching_trial_invites where code = p_code for update;
  if not found then return jsonb_build_object('state', 'invalid'); end if;
  if v_inv.status = 'revoked' then return jsonb_build_object('state', 'revoked'); end if;
  if v_inv.redeemed_by is not null and v_inv.redeemed_by <> p_athlete then
    return jsonb_build_object('state', 'used');
  end if;
  if v_inv.redeemed_by is null and v_inv.expires_at <= p_now then
    return jsonb_build_object('state', 'expired');
  end if;
  -- An invitation opens exactly one service: Athlevo Coaching (any billing option), or the one
  -- private alternative the coach chose. Invitations made for Guided now open Athlevo Coaching.
  v_offered := case v_inv.recommended_tier when 'guided' then 'coaching' else v_inv.recommended_tier end;
  v_price := public.athlevo_coaching_price_cents(p_tier, p_period);
  if v_price is null or p_tier is distinct from v_offered then
    return jsonb_build_object('state', 'invalid_tier');
  end if;
  if p_athlete = v_inv.coach_id then return jsonb_build_object('state', 'invalid'); end if;

  -- An existing live or pending subscription for this athlete.
  select * into v_sub from public.coaching_subscriptions
   where athlete_id = p_athlete
     and status in ('pending_checkout', 'trialing', 'active', 'past_due', 'canceling')
   for update;
  if found then
    if v_sub.status <> 'pending_checkout' then
      return jsonb_build_object('state', 'already_subscribed', 'subscription_id', v_sub.id, 'status', v_sub.status);
    end if;
    -- Still choosing: the athlete may switch billing option before authorizing payment, or use a
    -- newer invitation (for example a private offer). The newer invitation is then the used one, and
    -- the earlier one is withdrawn, so neither can be redeemed by anybody else.
    if v_inv.redeemed_by is null then
      update public.coaching_trial_invites
         set status = 'revoked', redeemed_by = null, redeemed_at = null, revoked_at = p_now, updated_at = p_now
       where id = v_sub.invite_id and id <> v_inv.id and redeemed_by = p_athlete;
      update public.coaching_trial_invites
         set status = 'redeemed', redeemed_by = p_athlete, redeemed_at = p_now, updated_at = p_now
       where id = v_inv.id;
    end if;
    update public.coaching_subscriptions
       set tier = p_tier, billing_period = p_period, price_cents = v_price, invite_id = v_inv.id,
           coach_id = v_inv.coach_id, whop_checkout_config_id = null, whop_plan_id = null
     where id = v_sub.id
    returning * into v_sub;
    return jsonb_build_object('state', 'ok', 'checkout_ref', v_sub.checkout_ref, 'subscription_id', v_sub.id,
                              'tier', p_tier, 'billing_period', p_period, 'coach_id', v_sub.coach_id, 'reused', true);
  end if;

  if exists (select 1 from public.coaching_subscriptions
              where athlete_id = p_athlete and trial_started_at is not null) then
    return jsonb_build_object('state', 'trial_used');
  end if;

  if public.athlevo_is_legacy_account(p_athlete) then
    return jsonb_build_object('state', 'legacy_account');
  end if;

  insert into public.athlete_billing_accounts (athlete_id, billing_mode, legacy_protected, source)
  values (p_athlete, 'whop_managed', false, 'trial_invite')
  on conflict (athlete_id) do update
     set billing_mode = 'whop_managed', source = 'trial_invite'
   where public.athlete_billing_accounts.legacy_protected = false;
  if public.athlevo_billing_mode(p_athlete) <> 'whop_managed' then
    return jsonb_build_object('state', 'legacy_account');
  end if;

  insert into public.coaching_subscriptions (athlete_id, invite_id, coach_id, tier, billing_period, price_cents, currency)
  values (p_athlete, v_inv.id, v_inv.coach_id, p_tier, p_period, v_price, 'PHP')
  returning * into v_sub;

  update public.coaching_trial_invites
     set status = 'redeemed', redeemed_by = p_athlete, redeemed_at = coalesce(redeemed_at, p_now),
         updated_at = p_now
   where id = v_inv.id;

  return jsonb_build_object('state', 'ok', 'checkout_ref', v_sub.checkout_ref, 'subscription_id', v_sub.id,
                            'tier', p_tier, 'billing_period', p_period, 'coach_id', v_inv.coach_id, 'reused', false);
end;
$$;

-- 4. Record what Whop is really billing. If an athlete finishes an older checkout tab after choosing
-- another option, Whop's plan is the truth: the server passes the tier, period and price that plan
-- stands for, before applying the event. Returns true when something was corrected.
create or replace function public.athlevo_align_subscription_offer(
  p_checkout_ref uuid, p_membership_id text, p_tier text, p_period text, p_price_cents integer
) returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_price_cents is null or p_price_cents <= 0 then return false; end if;
  update public.coaching_subscriptions
     set tier = p_tier, billing_period = p_period, price_cents = p_price_cents
   where (whop_membership_id = p_membership_id or (whop_membership_id is null and checkout_ref = p_checkout_ref))
     and status not in ('canceled', 'expired')
     and (tier, billing_period, price_cents) is distinct from (p_tier, p_period, p_price_cents);
  return found;
end;
$$;

-- 5. Entitlement sync: the enrollment carries the subscription's own billing period.
create or replace function public.athlevo_whop_sync_entitlement(p_sub_id uuid, p_now timestamptz)
returns void
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  s public.coaching_subscriptions%rowtype;
  v_assignment uuid;
  v_ref text;
  v_start date;
  v_end date;
  v_prev uuid;
  v_latest public.coaching_enrollments%rowtype;
  v_live boolean;
begin
  select * into s from public.coaching_subscriptions where id = p_sub_id for update;
  if not found then return; end if;
  if public.athlevo_billing_mode(s.athlete_id) <> 'whop_managed' then return; end if;

  v_live := s.status in ('trialing', 'active', 'past_due', 'canceling');

  if v_live then
    -- Coach assignment: create one (active, the invite's coach) unless this subscription already
    -- has one, or the athlete already has another active coach (left as it is).
    if s.coach_id is not null then
      if s.assignment_id is not null then
        select id into v_assignment from public.coach_athlete_assignments
         where id = s.assignment_id and status = 'active';
      end if;
      if v_assignment is null and not exists (
        select 1 from public.coach_athlete_assignments
         where athlete_id = s.athlete_id and status = 'active') then
        insert into public.coach_athlete_assignments
          (coach_id, athlete_id, status, permission_level, created_by, assigned_at)
        values (s.coach_id, s.athlete_id, 'active', 'read_write', s.coach_id, p_now)
        on conflict do nothing
        returning id into v_assignment;
        if v_assignment is not null then
          update public.coaching_subscriptions set assignment_id = v_assignment where id = s.id;
        end if;
      end if;
    end if;

    -- Enrollment period, synchronized with Whop's trial or paid period.
    if s.first_paid_at is null and s.trial_started_at is not null then
      v_ref := s.whop_membership_id || ':trial';
      v_start := (s.trial_started_at at time zone 'Asia/Manila')::date;
      v_end := (coalesce(s.trial_ends_at, s.trial_started_at + interval '7 days') at time zone 'Asia/Manila')::date;
    elsif s.first_paid_at is not null and s.current_period_start is not null and s.status <> 'past_due' then
      v_ref := s.whop_membership_id || ':' || to_char(s.current_period_start at time zone 'UTC', 'YYYY-MM-DD');
      v_start := (s.current_period_start at time zone 'Asia/Manila')::date;
      v_end := (coalesce(s.current_period_end, s.current_period_start +
        case s.billing_period when 'weekly' then interval '7 days' when 'quarterly' then interval '90 days' else interval '30 days' end) at time zone 'Asia/Manila')::date;
    end if;

    if v_ref is not null and s.whop_membership_id is not null then
      select id into v_prev from public.coaching_enrollments
       where athlete_id = s.athlete_id and source = 'whop' and source_ref <> v_ref
       order by period_start desc, created_at desc limit 1;

      insert into public.coaching_enrollments
        (athlete_id, tier, billing_period, price_cents, currency, period_start, period_end, status,
         renewal_status, previous_enrollment_id, source, source_ref, entitlements_note)
      values
        (s.athlete_id, s.tier, s.billing_period, s.price_cents, s.currency, v_start, greatest(v_end, v_start), 'active',
         'upcoming', v_prev, 'whop', v_ref,
         case when v_ref like '%:trial' then 'Free trial (Whop). First charge on ' || v_end::text || '.' else 'Billed automatically by Whop.' end)
      on conflict (source, source_ref) where source_ref is not null
      do update set period_end = excluded.period_end, period_start = excluded.period_start,
                    tier = excluded.tier, billing_period = excluded.billing_period, price_cents = excluded.price_cents,
                    status = case when public.coaching_enrollments.status = 'ended' then 'active' else public.coaching_enrollments.status end;

      if v_prev is not null then
        update public.coaching_enrollments
           set renewal_status = 'renewed', non_renewal_reason = null
         where id = v_prev and renewal_status <> 'renewed';
      end if;
    end if;

    -- Renewal intent mirrors Whop's cancel_at_period_end.
    select * into v_latest from public.coaching_enrollments
     where athlete_id = s.athlete_id and source = 'whop'
     order by period_start desc, created_at desc limit 1;
    if found then
      if s.cancel_at_period_end then
        update public.coaching_enrollments
           set renewal_status = 'not_renewing', non_renewal_reason = coalesce(non_renewal_reason, 'not_provided')
         where id = v_latest.id and renewal_status <> 'not_renewing';
      elsif v_latest.renewal_status = 'not_renewing' then
        update public.coaching_enrollments
           set renewal_status = 'upcoming', non_renewal_reason = null, non_renewal_note = null
         where id = v_latest.id;
      end if;
    end if;
  else
    -- Ended: close the Whop enrollment and the assignment this subscription created. Training
    -- history, notes and messages stay. The athlete keeps the free app.
    if s.status in ('canceled', 'expired') then
      update public.coaching_enrollments
         set status = 'ended',
             period_end = least(period_end, greatest(period_start, (p_now at time zone 'Asia/Manila')::date)),
             renewal_status = case when renewal_status = 'renewed' then renewal_status else 'not_renewing' end,
             non_renewal_reason = case when renewal_status = 'renewed' then null else coalesce(non_renewal_reason, 'not_provided') end
       where athlete_id = s.athlete_id and source = 'whop' and status <> 'ended';
      if s.assignment_id is not null then
        update public.coach_athlete_assignments
           set status = 'ended', ended_at = coalesce(ended_at, p_now), updated_at = p_now
         where id = s.assignment_id and status in ('active', 'paused', 'invited');
      end if;
    end if;
  end if;
end;
$$;

-- 6. Server only.
revoke all on function public.athlevo_coaching_price_cents(text, text) from public, anon, authenticated;
revoke all on function public.athlevo_redeem_trial_invite(text, uuid, text, timestamptz, text) from public, anon, authenticated;
revoke all on function public.athlevo_align_subscription_offer(uuid, text, text, text, integer) from public, anon, authenticated;
revoke all on function public.athlevo_whop_sync_entitlement(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.athlevo_coaching_price_cents(text, text) to service_role;
grant execute on function public.athlevo_redeem_trial_invite(text, uuid, text, timestamptz, text) to service_role;
grant execute on function public.athlevo_align_subscription_offer(uuid, text, text, text, integer) to service_role;

commit;
