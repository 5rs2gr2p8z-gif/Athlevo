-- Athlevo: start the Athlevo Coaching free trial from the app's paywall, without an invitation.
--
-- Run AFTER 20261221000100_athlevo_coaching_offer.sql. Additive and safe to run twice. No existing
-- row is changed. The same protections as an invitation apply: manually managed and older accounts
-- (athlevo_is_legacy_account) can never start one, an athlete gets one free trial only, and only the
-- public Athlevo Coaching offer can be started this way. The two private options stay invitation-only.

begin;

-- 0. Record where a Whop-managed account came from: the app paywall, next to an invitation.
alter table public.athlete_billing_accounts drop constraint if exists athlete_billing_accounts_source_check;
alter table public.athlete_billing_accounts add constraint athlete_billing_accounts_source_check
  check (source in ('backfill', 'default', 'trial_invite', 'admin', 'app_paywall'));

-- 1. May this athlete start a self-serve trial? Used by the paywall to decide whether to show itself.
create or replace function public.athlevo_self_serve_trial_state(p_athlete uuid)
returns text
language plpgsql
stable
security definer
set search_path = public, auth
as $$
begin
  if p_athlete is null then return 'invalid'; end if;
  if exists (select 1 from public.coaching_subscriptions
              where athlete_id = p_athlete and status in ('trialing', 'active', 'past_due', 'canceling')) then
    return 'already_subscribed';
  end if;
  if exists (select 1 from public.coaching_subscriptions
              where athlete_id = p_athlete and trial_started_at is not null) then
    return 'trial_used';
  end if;
  if public.athlevo_is_legacy_account(p_athlete) then return 'legacy_account'; end if;
  return 'eligible';
end;
$$;

-- 2. Start (or update, while still choosing) a pending Athlevo Coaching subscription. p_coach is the
-- coach the server assigns self-serve trials to (optional: without one the trial waits for a coach).
create or replace function public.athlevo_start_self_serve_trial(
  p_athlete uuid, p_tier text, p_period text, p_now timestamptz default now(), p_coach uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_sub public.coaching_subscriptions%rowtype;
  v_price integer;
  v_coach uuid;
begin
  if p_athlete is null then return jsonb_build_object('state', 'invalid'); end if;
  if p_tier is distinct from 'coaching' then return jsonb_build_object('state', 'invalid_tier'); end if;
  v_price := public.athlevo_coaching_price_cents(p_tier, p_period);
  if v_price is null then return jsonb_build_object('state', 'invalid_tier'); end if;
  v_coach := case when p_coach is not null and p_coach <> p_athlete then p_coach end;

  select * into v_sub from public.coaching_subscriptions
   where athlete_id = p_athlete
     and status in ('pending_checkout', 'trialing', 'active', 'past_due', 'canceling')
   for update;
  if found then
    if v_sub.status <> 'pending_checkout' then
      return jsonb_build_object('state', 'already_subscribed', 'subscription_id', v_sub.id, 'status', v_sub.status);
    end if;
    -- Still choosing: switch the billing option. A pending row from a private invitation is kept as
    -- it is (the athlete was offered that service personally).
    if v_sub.invite_id is not null and v_sub.tier <> 'coaching' then
      return jsonb_build_object('state', 'invalid_tier');
    end if;
    update public.coaching_subscriptions
       set tier = p_tier, billing_period = p_period, price_cents = v_price,
           coach_id = coalesce(coach_id, v_coach), whop_checkout_config_id = null, whop_plan_id = null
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
  values (p_athlete, 'whop_managed', false, 'app_paywall')
  on conflict (athlete_id) do update
     set billing_mode = 'whop_managed', source = 'app_paywall'
   where public.athlete_billing_accounts.legacy_protected = false;
  if public.athlevo_billing_mode(p_athlete) <> 'whop_managed' then
    return jsonb_build_object('state', 'legacy_account');
  end if;

  insert into public.coaching_subscriptions (athlete_id, invite_id, coach_id, tier, billing_period, price_cents, currency)
  values (p_athlete, null, v_coach, p_tier, p_period, v_price, 'PHP')
  returning * into v_sub;

  return jsonb_build_object('state', 'ok', 'checkout_ref', v_sub.checkout_ref, 'subscription_id', v_sub.id,
                            'tier', p_tier, 'billing_period', p_period, 'coach_id', v_coach, 'reused', false);
end;
$$;

-- 3. Server only.
revoke all on function public.athlevo_self_serve_trial_state(uuid) from public, anon, authenticated;
revoke all on function public.athlevo_start_self_serve_trial(uuid, text, text, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.athlevo_self_serve_trial_state(uuid) to service_role;
grant execute on function public.athlevo_start_self_serve_trial(uuid, text, text, timestamptz, uuid) to service_role;

commit;
