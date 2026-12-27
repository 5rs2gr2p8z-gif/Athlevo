-- Athlevo — Whop coaching billing: buy coaching directly, without a free trial (/join).
--
-- Until now a new athlete could only start through the 7-day trial. This adds a second, separate
-- path for people who are ready to pay: the same service, prices, Whop product and subscription
-- rules, charged today and then every billing period.
--
--   * coaching_subscriptions.kind gains 'direct'. Existing rows are untouched.
--   * Both paths share the athlete's one pending row and its checkout reference, so the rules "one
--     live subscription per athlete" and "a second membership is reported, never applied" cover an
--     athlete who opens both links, whichever tab they finish.
--   * Clients managed personally (paid by hand, prepaid, older accounts, an unused renewal link) get
--     the same "managed personally" answer as on the trial, so they can never start a second plan.
--   * Someone who had their trial may buy directly. Someone who paid before, or used their trial,
--     never gets another free trial, also when they have an unfinished direct checkout.
--
-- No existing row is changed. Safe to run twice. Undo: 20261227000100_direct_checkout.rollback.sql.

begin;

-- 1. The new kind.
alter table public.coaching_subscriptions drop constraint if exists coaching_subscriptions_kind_check;
alter table public.coaching_subscriptions add constraint coaching_subscriptions_kind_check
  check (kind in ('trial', 'renewal', 'direct'));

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
  -- Trial or direct purchase may still change while nothing has started (the athlete is choosing).
  if tg_op = 'UPDATE' and new.kind is distinct from old.kind
     and not (old.kind in ('trial', 'direct') and new.kind in ('trial', 'direct')
              and old.trial_started_at is null and old.first_paid_at is null) then
    raise exception 'athlevo: a subscription''s kind cannot change' using errcode = 'P0001';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

-- 2. The free trial: as before, and never for someone who already paid.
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
  if exists (select 1 from public.coaching_subscriptions
              where athlete_id = p_athlete and first_paid_at is not null) then
    return 'past_member';
  end if;
  if public.athlevo_is_legacy_account(p_athlete) then return 'legacy_account'; end if;
  return 'eligible';
end;
$$;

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
    -- The pending row may be a purchase without a trial by someone who already had their trial, or
    -- who paid before: it never turns into another free trial.
    if exists (select 1 from public.coaching_subscriptions
                where athlete_id = p_athlete and trial_started_at is not null) then
      return jsonb_build_object('state', 'trial_used');
    end if;
    if exists (select 1 from public.coaching_subscriptions
                where athlete_id = p_athlete and first_paid_at is not null) then
      return jsonb_build_object('state', 'past_member');
    end if;
    -- Still choosing: switch the billing option. A pending row from a private invitation is kept as
    -- it is (the athlete was offered that service personally).
    if v_sub.invite_id is not null and v_sub.tier <> 'coaching' then
      return jsonb_build_object('state', 'invalid_tier');
    end if;
    update public.coaching_subscriptions
       set kind = 'trial', tier = p_tier, billing_period = p_period, price_cents = v_price,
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
  if exists (select 1 from public.coaching_subscriptions
              where athlete_id = p_athlete and first_paid_at is not null) then
    return jsonb_build_object('state', 'past_member');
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
    -- The pending row may be a purchase without a trial by someone who already had their trial, or
    -- who paid before: it never turns into another free trial.
    if exists (select 1 from public.coaching_subscriptions
                where athlete_id = p_athlete and trial_started_at is not null) then
      return jsonb_build_object('state', 'trial_used');
    end if;
    if exists (select 1 from public.coaching_subscriptions
                where athlete_id = p_athlete and first_paid_at is not null) then
      return jsonb_build_object('state', 'past_member');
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
       set kind = 'trial', tier = p_tier, billing_period = p_period, price_cents = v_price, invite_id = v_inv.id,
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
  if exists (select 1 from public.coaching_subscriptions
              where athlete_id = p_athlete and first_paid_at is not null) then
    return jsonb_build_object('state', 'past_member');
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

-- 3. May this athlete buy coaching directly?
create or replace function public.athlevo_direct_purchase_state(p_athlete uuid)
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
  -- An unused renewal link, or a private offer the athlete is still completing, is the agreed way to pay.
  if exists (select 1 from public.coaching_subscriptions
              where athlete_id = p_athlete and status = 'pending_checkout' and kind = 'renewal') then
    return 'legacy_account';
  end if;
  if exists (select 1 from public.coaching_subscriptions
              where athlete_id = p_athlete and status = 'pending_checkout' and invite_id is not null and tier <> 'coaching') then
    return 'private_offer';
  end if;
  if public.athlevo_is_legacy_account(p_athlete) then return 'legacy_account'; end if;
  return 'eligible';
end;
$$;

-- 4. Start (or update, while still choosing) a direct purchase of Athlevo Coaching.
create or replace function public.athlevo_start_direct_purchase(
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
  v_state text;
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
  v_state := public.athlevo_direct_purchase_state(p_athlete);
  if v_state <> 'eligible' then return jsonb_build_object('state', v_state); end if;

  if v_sub.id is not null then
    update public.coaching_subscriptions
       set kind = 'direct', tier = p_tier, billing_period = p_period, price_cents = v_price,
           coach_id = coalesce(coach_id, v_coach), whop_checkout_config_id = null, whop_plan_id = null
     where id = v_sub.id
    returning * into v_sub;
    return jsonb_build_object('state', 'ok', 'checkout_ref', v_sub.checkout_ref, 'subscription_id', v_sub.id,
                              'tier', p_tier, 'billing_period', p_period, 'coach_id', v_sub.coach_id, 'reused', true);
  end if;

  insert into public.athlete_billing_accounts (athlete_id, billing_mode, legacy_protected, source)
  values (p_athlete, 'whop_managed', false, 'app_paywall')
  on conflict (athlete_id) do update
     set billing_mode = 'whop_managed', source = 'app_paywall'
   where public.athlete_billing_accounts.legacy_protected = false;
  if public.athlevo_billing_mode(p_athlete) <> 'whop_managed' then
    return jsonb_build_object('state', 'legacy_account');
  end if;

  insert into public.coaching_subscriptions (athlete_id, invite_id, coach_id, kind, tier, billing_period, price_cents, currency)
  values (p_athlete, null, v_coach, 'direct', p_tier, p_period, v_price, 'PHP')
  returning * into v_sub;
  return jsonb_build_object('state', 'ok', 'checkout_ref', v_sub.checkout_ref, 'subscription_id', v_sub.id,
                            'tier', p_tier, 'billing_period', p_period, 'coach_id', v_coach, 'reused', false);
end;
$$;

-- 5. Webhook handling. The existing handler (trials and renewals) is kept unchanged under a new name
-- and does all the work. Around it, this records which checkout the athlete really finished, and
-- gives coaches the right follow-up for a purchase without a trial.
do $$
begin
  if to_regprocedure('public.athlevo_apply_whop_event_trial_renewal(jsonb, timestamptz)') is null then
    alter function public.athlevo_apply_whop_coaching_event(jsonb, timestamptz)
      rename to athlevo_apply_whop_event_trial_renewal;
  end if;
end $$;

create or replace function public.athlevo_apply_whop_coaching_event(p_event jsonb, p_now timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_event jsonb := p_event;
  v_type text := lower(coalesce(p_event ->> 'event_type', ''));
  m jsonb := p_event -> 'membership';
  pay jsonb := p_event -> 'payment';
  s public.coaching_subscriptions%rowtype;
  v_mid text;
  v_ref uuid;
  v_mstatus text;
  v_kind text;
  v_unpaid boolean;
  v_result jsonb;
begin
  v_mid := coalesce(m ->> 'id', pay ->> 'membership_id');
  v_mstatus := lower(coalesce(m ->> 'status', ''));
  if v_mid is not null then
    select * into s from public.coaching_subscriptions where whop_membership_id = v_mid for update;
  end if;
  if s.id is null then
    begin
      v_ref := coalesce(m ->> 'checkout_ref', pay ->> 'checkout_ref')::uuid;
    exception when others then v_ref := null;
    end;
    if v_ref is not null then
      select * into s from public.coaching_subscriptions
       where checkout_ref = v_ref and trial_started_at is null and first_paid_at is null for update;
    end if;
  end if;
  if s.id is null or s.kind = 'renewal' then
    return public.athlevo_apply_whop_event_trial_renewal(p_event, p_now);
  end if;

  -- An athlete can open both links and finish the older tab: what they finished is what counts.
  if s.trial_started_at is null and s.first_paid_at is null then
    v_kind := case when v_mstatus = 'trialing' then 'trial'
                   when m ->> 'checkout_kind' in ('trial', 'direct') then m ->> 'checkout_kind' end;
    if v_kind is not null and v_kind <> s.kind then
      update public.coaching_subscriptions set kind = v_kind where id = s.id;
      s.kind := v_kind;
    end if;
  end if;
  if s.kind <> 'direct' then
    return public.athlevo_apply_whop_event_trial_renewal(p_event, p_now);
  end if;

  v_unpaid := s.first_paid_at is null;
  -- A declined first payment starts nothing: the checkout stays open for another card.
  if v_unpaid and s.status = 'pending_checkout' and v_type <> 'payment.succeeded' and v_mstatus in ('past_due', 'unresolved') then
    v_event := jsonb_set(p_event, '{membership}', m - 'status');
  end if;

  v_result := public.athlevo_apply_whop_event_trial_renewal(v_event, p_now);
  if coalesce((v_result ->> 'duplicate')::boolean, false) or coalesce((v_result ->> 'ignored')::boolean, false) then
    return v_result;
  end if;

  -- There is no trial in a direct purchase, whatever order Whop's messages arrive in.
  update public.coaching_subscriptions set canceled_during_trial = false where id = s.id and canceled_during_trial;
  delete from public.coach_studio_actions where dedupe_key in ('whop_trial_started:' || s.id, 'whop_trial_canceled:' || s.id);
  select * into s from public.coaching_subscriptions where id = s.id;

  if v_unpaid and s.first_paid_at is not null then
    perform public.athlevo_whop_action(s.athlete_id, 'whop_direct_paid:' || s.id, 'subscription_started', 'high', 'positive',
      'New paying athlete: Athlevo Coaching, ' || case s.billing_period when 'weekly' then 'weekly' when 'quarterly' then 'every 3 months' else 'monthly' end
        || ', paid through Whop without a free trial.',
      'Publish week one, send a welcome message and confirm the athlete''s goals.',
      jsonb_build_object('subscription_id', s.id), p_now);
    if exists (select 1 from public.coaching_enrollments e
                where e.athlete_id = s.athlete_id and e.source <> 'whop' and e.status <> 'ended'
                  and e.period_end >= (p_now at time zone 'Asia/Manila')::date) then
      perform public.athlevo_whop_action(s.athlete_id, 'whop_direct_overlap:' || s.id, 'duplicate_subscription', 'high', 'red',
        'This athlete already has paid coaching recorded by hand and has now also paid through Whop.',
        'Check with the athlete. Refund and cancel the Whop subscription if it was a mistake.',
        jsonb_build_object('subscription_id', s.id), p_now);
    end if;
  end if;
  if v_unpaid and s.first_paid_at is null and v_type = 'payment.failed' then
    update public.coach_studio_actions
       set reason = left('A card was declined while paying for coaching' || coalesce(': ' || left(pay ->> 'failure_message', 120), '.') || ' Nothing was charged.', 500),
           recommended_action = 'Offer help: the athlete can try another card from the same link.'
     where dedupe_key = 'whop_payment_failed:' || coalesce(pay ->> 'id', p_event ->> 'webhook_id');
  end if;
  return v_result;
end;
$$;

-- 6. Server only.
revoke all on function public.athlevo_direct_purchase_state(uuid) from public, anon, authenticated;
revoke all on function public.athlevo_start_direct_purchase(uuid, text, text, timestamptz, uuid) from public, anon, authenticated;
revoke all on function public.athlevo_apply_whop_coaching_event(jsonb, timestamptz) from public, anon, authenticated;
revoke all on function public.athlevo_apply_whop_event_trial_renewal(jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.athlevo_direct_purchase_state(uuid) to service_role;
grant execute on function public.athlevo_start_direct_purchase(uuid, text, text, timestamptz, uuid) to service_role;
grant execute on function public.athlevo_apply_whop_coaching_event(jsonb, timestamptz) to service_role;

commit;
