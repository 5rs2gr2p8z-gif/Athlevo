-- Athlevo — Whop coaching billing: a public trial never replaces personal billing.
--
-- Both functions that open a trial checkout reuse an athlete's pending row. Before this update they
-- also reused a pending RENEWAL row, so a prepaid client who opened the public trial page while their
-- renewal link was unused could overwrite the agreed renewal and be charged before their paid period
-- ends. Such clients now get the normal "managed personally" answer and their renewal is untouched.
-- Nothing else in either function changes. No table or row is changed. Safe to run twice.
-- Undo: 20261225000100_trial_never_replaces_manual_billing.rollback.sql.

begin;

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
    -- A client billed personally keeps what was agreed: an unused renewal link, or a trial checkout
    -- opened before their payment was recorded, never becomes a new public trial.
    if v_sub.kind = 'renewal'
       or exists (select 1 from public.athlete_billing_accounts b
                   where b.athlete_id = p_athlete and b.legacy_protected)
       or exists (select 1 from public.coaching_enrollments e
                   where e.athlete_id = p_athlete and e.source <> 'whop') then
      return jsonb_build_object('state', 'legacy_account');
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
    -- A client billed personally keeps what was agreed: an unused renewal link, or a trial checkout
    -- opened before their payment was recorded, never becomes a new public trial.
    if v_sub.kind = 'renewal'
       or exists (select 1 from public.athlete_billing_accounts b
                   where b.athlete_id = p_athlete and b.legacy_protected)
       or exists (select 1 from public.coaching_enrollments e
                   where e.athlete_id = p_athlete and e.source <> 'whop') then
      return jsonb_build_object('state', 'legacy_account');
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

revoke all on function public.athlevo_start_self_serve_trial(uuid, text, text, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.athlevo_start_self_serve_trial(uuid, text, text, timestamptz, uuid) to service_role;
revoke all on function public.athlevo_redeem_trial_invite(text, uuid, text, timestamptz, text) from public, anon, authenticated;
grant execute on function public.athlevo_redeem_trial_invite(text, uuid, text, timestamptz, text) to service_role;

commit;
