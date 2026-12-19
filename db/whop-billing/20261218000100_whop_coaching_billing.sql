-- Athlevo · Whop-managed coaching subscriptions (additive only)
--
-- Adds automated, invitation-only subscription billing for two coaching offers
-- (Athlevo Plan ₱999/month, Athlevo Guided ₱1,998/month, 7-day free trial) WITHOUT changing
-- anything for the athletes Athlevo already has.
--
--   athlete_billing_accounts   who bills each athlete: 'legacy_manual' (default) or 'whop_managed'
--   athlevo_billing_settings   the legacy cut-off time recorded when this file is applied
--   coaching_trial_invites     unique, single-use trial links generated in Coach Studio
--   coaching_subscriptions     Whop membership state for whop_managed athletes only
--   whop_webhook_events        idempotency ledger of every verified Whop delivery (webhook-id)
--
-- Legacy protection, enforced by the database itself:
--   * Every account that exists when this file runs gets a 'legacy_manual' row with
--     legacy_protected = true. A trigger refuses to ever switch such a row to Whop billing, and
--     refuses to lift the protection unless a future, deliberate migration sets
--     athlevo.allow_legacy_migration = 'on' in its own transaction.
--   * An account with no row at all is legacy_manual (athlevo_billing_mode()).
--   * Any account created before the cut-off, or that already has a manually recorded enrollment
--     or a coach assignment, is treated as legacy and cannot redeem a trial invite.
--   * coaching_subscriptions rows can only exist for whop_managed athletes (trigger), and the Whop
--     functions only ever write enrollments whose source is 'whop' and the one coach assignment
--     they created themselves. Existing subscriptions, payment_transactions, enrollments,
--     assignments, plans and training history are never read for writing, migrated or changed.
--
-- Athlevo never stores card details. Whop collects and holds every payment method; the ledger
-- stores only ids, statuses, dates and amounts (payment_method_details, billing addresses and IP
-- addresses are stripped before a payload is stored).
--
-- Security model (same as Coach Studio): RLS on, no policies, privileges revoked from anon and
-- authenticated. Only the server (service role) reads or writes, after verifying the caller.
--
-- Safe to re-run. Rollback: 20261218000100_whop_coaching_billing.rollback.sql

begin;

-- ─── 0. Settings: the legacy cut-off ─────────────────────────────────────────
create table if not exists public.athlevo_billing_settings (
  key        text primary key check (key ~ '^[a-z][a-z0-9_]{1,60}$'),
  value      jsonb not null,
  updated_at timestamptz not null default now()
);
-- Recorded once, the first time this file runs. Re-running keeps the original time.
insert into public.athlevo_billing_settings (key, value)
values ('legacy_cutoff', to_jsonb(now()))
on conflict (key) do nothing;

-- ─── 1. Billing source per athlete ───────────────────────────────────────────
create table if not exists public.athlete_billing_accounts (
  athlete_id              uuid primary key references auth.users (id) on delete cascade,
  billing_mode            text not null default 'legacy_manual'
                            check (billing_mode in ('legacy_manual', 'whop_managed')),
  legacy_protected        boolean not null default false,
  source                  text not null default 'default'
                            check (source in ('backfill', 'default', 'trial_invite', 'admin')),
  became_whop_managed_at  timestamptz,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  constraint athlete_billing_protected_is_manual
    check (not legacy_protected or billing_mode = 'legacy_manual')
);

create index if not exists athlete_billing_accounts_mode_idx
  on public.athlete_billing_accounts (billing_mode);

-- Every existing account: manual billing, protected.
insert into public.athlete_billing_accounts (athlete_id, billing_mode, legacy_protected, source)
select u.id, 'legacy_manual', true, 'backfill'
from auth.users u
on conflict (athlete_id) do nothing;

create or replace function public.athlevo_billing_accounts_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' then
    if old.legacy_protected and not new.legacy_protected
       and coalesce(current_setting('athlevo.allow_legacy_migration', true), '') <> 'on' then
      raise exception 'athlevo: legacy billing protection cannot be removed outside a deliberate migration'
        using errcode = 'P0001';
    end if;
  end if;
  if new.legacy_protected and new.billing_mode <> 'legacy_manual' then
    raise exception 'athlevo: a legacy-protected athlete cannot be moved to automated billing'
      using errcode = 'P0001';
  end if;
  if new.billing_mode = 'whop_managed' and new.became_whop_managed_at is null then
    new.became_whop_managed_at := now();
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists athlete_billing_accounts_guard on public.athlete_billing_accounts;
create trigger athlete_billing_accounts_guard
  before insert or update on public.athlete_billing_accounts
  for each row execute function public.athlevo_billing_accounts_guard();

-- 'legacy_manual' unless the athlete has an explicit whop_managed row.
create or replace function public.athlevo_billing_mode(p_athlete uuid)
returns text
language sql
stable
set search_path = public
as $$
  select coalesce(
    (select b.billing_mode from public.athlete_billing_accounts b where b.athlete_id = p_athlete),
    'legacy_manual');
$$;

-- True for every athlete that must stay on manual billing: protected rows, accounts created
-- before the cut-off, and anyone already coached or enrolled through the manual process.
create or replace function public.athlevo_is_legacy_account(p_athlete uuid)
returns boolean
language plpgsql
stable
set search_path = public, auth
as $$
declare
  v_cutoff timestamptz;
  v_created timestamptz;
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
  if exists (select 1 from public.coach_athlete_assignments a
              where a.athlete_id = p_athlete and a.status in ('invited', 'active', 'paused')
                and not exists (select 1 from public.coaching_subscriptions s
                                 where s.assignment_id = a.id)) then
    return true;
  end if;
  return false;
end;
$$;

-- ─── 2. Trial invitations (generated in Coach Studio) ────────────────────────
create table if not exists public.coaching_trial_invites (
  id                uuid primary key default gen_random_uuid(),
  code              text not null unique check (code ~ '^[A-Za-z0-9_-]{20,64}$'),
  created_by        uuid references auth.users (id) on delete set null,
  coach_id          uuid not null references auth.users (id) on delete cascade,
  recommended_tier  text not null check (recommended_tier in ('plan', 'guided')),
  invitee_name      text check (invitee_name is null or char_length(invitee_name) <= 120),
  invitee_contact   text check (invitee_contact is null or char_length(invitee_contact) <= 200),
  note              text check (note is null or char_length(note) <= 1000),
  status            text not null default 'active'
                      check (status in ('active', 'redeemed', 'revoked')),
  expires_at        timestamptz not null default (now() + interval '14 days'),
  opened_at         timestamptz,
  redeemed_by       uuid references auth.users (id) on delete set null,
  redeemed_at       timestamptz,
  revoked_at        timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint coaching_trial_invites_redeemed_consistent
    check ((status = 'redeemed') = (redeemed_by is not null and redeemed_at is not null))
);

create index if not exists coaching_trial_invites_coach_idx
  on public.coaching_trial_invites (coach_id, created_at desc);

-- ─── 3. Whop subscriptions (whop_managed athletes only) ──────────────────────
create table if not exists public.coaching_subscriptions (
  id                          uuid primary key default gen_random_uuid(),
  athlete_id                  uuid not null references auth.users (id) on delete cascade,
  invite_id                   uuid references public.coaching_trial_invites (id) on delete set null,
  coach_id                    uuid references auth.users (id) on delete set null,
  assignment_id               uuid references public.coach_athlete_assignments (id) on delete set null,
  tier                        text not null check (tier in ('plan', 'guided')),
  price_cents                 integer not null check (price_cents > 0),
  currency                    text not null default 'PHP',
  -- Random id created by Athlevo and sent to Whop as checkout metadata. Links Whop's
  -- membership back to this row; it is not a secret and grants nothing on its own.
  checkout_ref                uuid not null unique default gen_random_uuid(),
  whop_checkout_config_id     text,
  whop_plan_id                text,
  whop_membership_id          text unique,
  whop_user_id                text,
  whop_member_id              text,
  status                      text not null default 'pending_checkout'
                                check (status in ('pending_checkout', 'trialing', 'active', 'past_due',
                                                  'canceling', 'canceled', 'expired')),
  trial_started_at            timestamptz,
  trial_ends_at               timestamptz,
  current_period_start        timestamptz,
  current_period_end          timestamptz,
  cancel_at_period_end        boolean not null default false,
  canceled_at                 timestamptz,
  canceled_during_trial       boolean not null default false,
  access_ends_at              timestamptz,
  ended_at                    timestamptz,
  first_paid_at               timestamptz,
  last_payment_at             timestamptz,
  last_payment_failed_at      timestamptz,
  last_failure_message        text check (last_failure_message is null or char_length(last_failure_message) <= 300),
  payment_failures            integer not null default 0,
  refunded_at                 timestamptz,
  refunded_cents              integer not null default 0,
  first_charge_reminder_claimed_at timestamptz,
  first_charge_reminder_sent_at    timestamptz,
  whop_updated_at             timestamptz,
  created_at                  timestamptz not null default now(),
  updated_at                  timestamptz not null default now()
);

-- One live Whop coaching subscription per athlete.
create unique index if not exists coaching_subscriptions_one_live_uidx
  on public.coaching_subscriptions (athlete_id)
  where status in ('pending_checkout', 'trialing', 'active', 'past_due', 'canceling');
create index if not exists coaching_subscriptions_status_idx
  on public.coaching_subscriptions (status, trial_ends_at);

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

drop trigger if exists coaching_subscriptions_guard on public.coaching_subscriptions;
create trigger coaching_subscriptions_guard
  before insert or update on public.coaching_subscriptions
  for each row execute function public.athlevo_coaching_subscriptions_guard();

-- ─── 4. Webhook idempotency ledger ───────────────────────────────────────────
create table if not exists public.whop_webhook_events (
  webhook_id       text primary key check (char_length(webhook_id) between 1 and 200),
  event_type       text not null check (char_length(event_type) between 1 and 80),
  status           text not null default 'received'
                     check (status in ('received', 'processed', 'ignored', 'failed')),
  outcome          text,
  attempts         integer not null default 1,
  membership_id    text,
  payment_id       text,
  athlete_id       uuid references auth.users (id) on delete set null,
  subscription_id  uuid references public.coaching_subscriptions (id) on delete set null,
  error            text check (error is null or char_length(error) <= 500),
  payload          jsonb not null default '{}'::jsonb,
  received_at      timestamptz not null default now(),
  processed_at     timestamptz
);

create index if not exists whop_webhook_events_received_idx
  on public.whop_webhook_events (received_at desc);
create index if not exists whop_webhook_events_membership_idx
  on public.whop_webhook_events (membership_id);

-- ─── 5. Enrollments may now come from Whop (widening only) ───────────────────
alter table public.coaching_enrollments
  drop constraint if exists coaching_enrollments_source_check;
alter table public.coaching_enrollments
  add constraint coaching_enrollments_source_check
  check (source in ('manual', 'plan_signup', 'migration', 'whop'));

-- Whop enrollments are only for whop_managed athletes; nothing else about manual enrollments changes.
create or replace function public.athlevo_whop_enrollment_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.source = 'whop' and public.athlevo_billing_mode(new.athlete_id) <> 'whop_managed' then
    raise exception 'athlevo: Whop enrollments are only for whop_managed athletes' using errcode = 'P0001';
  end if;
  if tg_op = 'UPDATE' and old.source <> 'whop' and new.source = 'whop' then
    raise exception 'athlevo: a manual enrollment cannot be turned into a Whop enrollment' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists coaching_enrollments_whop_guard on public.coaching_enrollments;
create trigger coaching_enrollments_whop_guard
  before insert or update on public.coaching_enrollments
  for each row execute function public.athlevo_whop_enrollment_guard();

-- ─── 6. Redeem a trial invitation ────────────────────────────────────────────
-- Returns jsonb { state, checkout_ref?, subscription_id?, tier?, coach_id? }.
-- state: ok | invalid | revoked | expired | used | invalid_tier | legacy_account |
--        already_subscribed | trial_used
create or replace function public.athlevo_redeem_trial_invite(
  p_code text, p_athlete uuid, p_tier text, p_now timestamptz default now()
) returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_inv public.coaching_trial_invites%rowtype;
  v_sub public.coaching_subscriptions%rowtype;
  v_price integer;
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
  if p_tier not in ('plan', 'guided') then return jsonb_build_object('state', 'invalid_tier'); end if;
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
    -- Still choosing: the athlete may switch offers before authorizing payment.
    v_price := case p_tier when 'plan' then 99900 else 199800 end;
    update public.coaching_subscriptions
       set tier = p_tier, price_cents = v_price, whop_checkout_config_id = null, whop_plan_id = null
     where id = v_sub.id;
    return jsonb_build_object('state', 'ok', 'checkout_ref', v_sub.checkout_ref, 'subscription_id', v_sub.id,
                              'tier', p_tier, 'coach_id', v_sub.coach_id, 'reused', true);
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

  v_price := case p_tier when 'plan' then 99900 else 199800 end;
  insert into public.coaching_subscriptions (athlete_id, invite_id, coach_id, tier, price_cents, currency)
  values (p_athlete, v_inv.id, v_inv.coach_id, p_tier, v_price, 'PHP')
  returning * into v_sub;

  update public.coaching_trial_invites
     set status = 'redeemed', redeemed_by = p_athlete, redeemed_at = coalesce(redeemed_at, p_now),
         updated_at = p_now
   where id = v_inv.id;

  return jsonb_build_object('state', 'ok', 'checkout_ref', v_sub.checkout_ref, 'subscription_id', v_sub.id,
                            'tier', p_tier, 'coach_id', v_inv.coach_id, 'reused', false);
end;
$$;

-- ─── 7. Entitlement sync (reuses coach assignments + coaching enrollments) ───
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
      v_end := (coalesce(s.current_period_end, s.current_period_start + interval '30 days') at time zone 'Asia/Manila')::date;
    end if;

    if v_ref is not null and s.whop_membership_id is not null then
      select id into v_prev from public.coaching_enrollments
       where athlete_id = s.athlete_id and source = 'whop' and source_ref <> v_ref
       order by period_start desc, created_at desc limit 1;

      insert into public.coaching_enrollments
        (athlete_id, tier, billing_period, price_cents, currency, period_start, period_end, status,
         renewal_status, previous_enrollment_id, source, source_ref, entitlements_note)
      values
        (s.athlete_id, s.tier, 'monthly', s.price_cents, s.currency, v_start, greatest(v_end, v_start), 'active',
         'upcoming', v_prev, 'whop', v_ref,
         case when v_ref like '%:trial' then 'Free trial (Whop). First charge on ' || v_end::text || '.' else 'Billed automatically by Whop.' end)
      on conflict (source, source_ref) where source_ref is not null
      do update set period_end = excluded.period_end, period_start = excluded.period_start,
                    tier = excluded.tier, price_cents = excluded.price_cents,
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

-- Coach Studio priority action (deduplicated by key). Best effort: never blocks billing.
create or replace function public.athlevo_whop_action(
  p_athlete uuid, p_key text, p_rule text, p_priority text, p_level text, p_reason text, p_recommended text,
  p_evidence jsonb, p_now timestamptz
) returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.coach_studio_actions
    (athlete_id, dedupe_key, rule_key, priority, attention_level, reason, recommended_action, evidence,
     detected_at, event_date)
  values (p_athlete, p_key, p_rule, p_priority, p_level, left(p_reason, 500), left(p_recommended, 500),
          coalesce(p_evidence, '{}'::jsonb), p_now, (p_now at time zone 'Asia/Manila')::date)
  on conflict (dedupe_key) do nothing;
exception when others then
  null;
end;
$$;

-- ─── 8. Apply one verified Whop event (atomic and idempotent) ────────────────
-- p_event (built by lib/server/whopCoachingBilling.js from the verified payload and Whop's API):
--   { webhook_id, event_type,
--     membership: { id, status, cancel_at_period_end, current_period_start, current_period_end,
--                   canceled_at, updated_at, variant_id, user_id, member_id, checkout_ref },
--     payment:    { id, status, total_cents, refunded_cents, membership_id, checkout_ref,
--                   failure_message, paid_at, billing_reason },
--     payload:    sanitized copy for the ledger }
create or replace function public.athlevo_apply_whop_coaching_event(p_event jsonb, p_now timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_id text := p_event ->> 'webhook_id';
  v_type text := lower(coalesce(p_event ->> 'event_type', ''));
  m jsonb := p_event -> 'membership';
  pay jsonb := p_event -> 'payment';
  v_existing public.whop_webhook_events%rowtype;
  s public.coaching_subscriptions%rowtype;
  v_mid text;
  v_ref uuid;
  v_status text;
  v_mstatus text;
  v_cap boolean;
  v_mupdated timestamptz;
  v_stale boolean := false;
  v_prev_status text;
  v_outcome text := 'applied';
  v_pay_total integer;
  v_coach_label text;
begin
  if v_id is null or v_type = '' then
    raise exception 'athlevo: webhook id and type are required';
  end if;

  -- Ledger first. A delivery already processed (or ignored) is a duplicate: do nothing.
  insert into public.whop_webhook_events (webhook_id, event_type, payload, membership_id, payment_id)
  values (v_id, v_type, coalesce(p_event -> 'payload', '{}'::jsonb),
          coalesce(m ->> 'id', pay ->> 'membership_id'), pay ->> 'id')
  on conflict (webhook_id) do nothing;
  if not found then
    select * into v_existing from public.whop_webhook_events where webhook_id = v_id for update;
    -- A delivery that matched nothing had no effect, so replaying it from Whop may try again.
    if v_existing.status = 'processed'
       or (v_existing.status = 'ignored' and v_existing.outcome is distinct from 'not_an_athlevo_coaching_subscription') then
      return jsonb_build_object('ok', true, 'duplicate', true, 'outcome', v_existing.outcome);
    end if;
    update public.whop_webhook_events set attempts = attempts + 1, error = null where webhook_id = v_id;
  end if;

  -- Find the Athlevo subscription: by membership id, else by the checkout reference Athlevo
  -- put into the checkout metadata. Anything else is not an Athlevo coaching subscription.
  v_mid := coalesce(m ->> 'id', pay ->> 'membership_id');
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
       where checkout_ref = v_ref
         and (whop_membership_id is null or whop_membership_id = v_mid
              or (trial_started_at is null and first_paid_at is null))
       for update;
      -- Whop opens a new membership for every attempt at the same checkout. While nothing has
      -- started, the latest attempt wins: a declined card must not hide the one that worked.
      if s.id is not null and s.whop_membership_id is not null and v_mid is not null
         and s.whop_membership_id <> v_mid then
        s.whop_membership_id := v_mid;
        s.status := 'pending_checkout';
        s.whop_updated_at := null;
        s.current_period_start := null;
        s.current_period_end := null;
        s.cancel_at_period_end := false;
        s.canceled_at := null;
        s.canceled_during_trial := false;
        s.access_ends_at := null;
        s.ended_at := null;
      end if;
    end if;
  end if;

  -- A second LIVE membership from a checkout that already started one would bill the athlete twice.
  -- Nothing is changed automatically: a person has to cancel the extra one in Whop.
  if s.id is null and v_ref is not null and v_mid is not null
     and lower(coalesce(m ->> 'status', '')) in ('trialing', 'active', 'past_due') then
    select * into s from public.coaching_subscriptions
     where checkout_ref = v_ref and status in ('trialing', 'active', 'past_due', 'canceling');
    if s.id is not null then
      perform public.athlevo_whop_action(s.athlete_id, 'whop_duplicate:' || v_mid, 'duplicate_subscription', 'high', 'red',
        'This athlete has a second live Whop membership (' || v_mid || ') from the same checkout and may be billed twice.',
        'Cancel the extra membership in Whop and refund it if it was charged.',
        jsonb_build_object('subscription_id', s.id, 'membership_id', v_mid), p_now);
      update public.whop_webhook_events
         set status = 'ignored', outcome = 'duplicate_membership', athlete_id = s.athlete_id,
             subscription_id = s.id, processed_at = p_now
       where webhook_id = v_id;
      return jsonb_build_object('ok', true, 'ignored', true, 'outcome', 'duplicate_membership');
    end if;
  end if;

  if s.id is null then
    update public.whop_webhook_events
       set status = 'ignored', outcome = 'not_an_athlevo_coaching_subscription', processed_at = p_now
     where webhook_id = v_id;
    return jsonb_build_object('ok', true, 'ignored', true, 'outcome', 'not_an_athlevo_coaching_subscription');
  end if;

  -- Never touch an athlete that is not Whop-managed (defense in depth; the insert trigger
  -- already makes such a row impossible).
  if public.athlevo_billing_mode(s.athlete_id) <> 'whop_managed' then
    update public.whop_webhook_events
       set status = 'ignored', outcome = 'athlete_not_whop_managed', athlete_id = s.athlete_id,
           subscription_id = s.id, processed_at = p_now
     where webhook_id = v_id;
    return jsonb_build_object('ok', true, 'ignored', true, 'outcome', 'athlete_not_whop_managed');
  end if;

  v_prev_status := s.status;
  v_status := s.status;

  -- Link the membership the first time we see it.
  if s.whop_membership_id is null and v_mid is not null then
    s.whop_membership_id := v_mid;
  end if;

  -- Membership state (authoritative; older snapshots never overwrite newer ones).
  if m is not null and m ->> 'status' is not null then
    v_mstatus := lower(m ->> 'status');
    v_cap := coalesce((m ->> 'cancel_at_period_end')::boolean, false);
    v_mupdated := nullif(m ->> 'updated_at', '')::timestamptz;
    if v_mupdated is not null and s.whop_updated_at is not null and v_mupdated < s.whop_updated_at then
      v_stale := true;
      v_outcome := 'stale_membership_snapshot';
    else
      s.whop_updated_at := coalesce(v_mupdated, s.whop_updated_at);
      s.whop_plan_id := coalesce(m ->> 'variant_id', s.whop_plan_id);
      s.whop_user_id := coalesce(m ->> 'user_id', s.whop_user_id);
      s.whop_member_id := coalesce(m ->> 'member_id', s.whop_member_id);
      s.current_period_start := coalesce(nullif(m ->> 'current_period_start', '')::timestamptz, s.current_period_start);
      s.current_period_end := coalesce(nullif(m ->> 'current_period_end', '')::timestamptz, s.current_period_end);
      s.cancel_at_period_end := v_cap;
      s.canceled_at := coalesce(nullif(m ->> 'canceled_at', '')::timestamptz, case when v_cap then coalesce(s.canceled_at, p_now) else null end);

      if v_mstatus = 'trialing' and s.trial_started_at is null then
        s.trial_started_at := coalesce(nullif(m ->> 'current_period_start', '')::timestamptz, p_now);
        s.trial_ends_at := coalesce(nullif(m ->> 'current_period_end', '')::timestamptz, s.trial_started_at + interval '7 days');
      end if;

      v_status := case
        when v_mstatus in ('trialing', 'active') and v_cap then 'canceling'
        when v_mstatus = 'canceling' then 'canceling'
        when v_mstatus = 'trialing' then 'trialing'
        when v_mstatus = 'active' then 'active'
        when v_mstatus in ('past_due', 'unresolved') then 'past_due'
        when v_mstatus = 'canceled' then 'canceled'
        when v_mstatus in ('expired', 'completed') then 'expired'
        else s.status
      end;

      -- Whop reports a trial membership as 'active' once the first charge succeeds; while no
      -- payment has succeeded and the trial window is open, it is still a trial.
      if v_status = 'active' and s.first_paid_at is null and s.trial_ends_at is not null
         and p_now < s.trial_ends_at and coalesce(pay ->> 'status', '') <> 'succeeded' then
        v_status := 'trialing';
      end if;
    end if;
  end if;

  -- Payment facts are recorded whatever the order of delivery.
  if pay is not null and pay ->> 'id' is not null then
    v_pay_total := coalesce((pay ->> 'total_cents')::integer, 0);
    if v_type = 'payment.succeeded' and v_pay_total > 0 then
      s.first_paid_at := coalesce(s.first_paid_at, nullif(pay ->> 'paid_at', '')::timestamptz, p_now);
      s.last_payment_at := greatest(coalesce(s.last_payment_at, '-infinity'::timestamptz),
                                    coalesce(nullif(pay ->> 'paid_at', '')::timestamptz, p_now));
      s.last_failure_message := null;
      -- A real charge succeeded: the trial is over (or the past-due balance is paid).
      if not v_stale and v_status in ('trialing', 'past_due', 'pending_checkout') then
        v_status := case when s.cancel_at_period_end then 'canceling' else 'active' end;
      end if;
    elsif v_type = 'payment.failed' then
      s.last_payment_failed_at := p_now;
      s.payment_failures := s.payment_failures + 1;
      s.last_failure_message := left(pay ->> 'failure_message', 300);
      if (m is null or m ->> 'status' is null) and v_status in ('trialing', 'active') then
        v_status := 'past_due';
      end if;
    elsif v_type like 'refund.%' or v_type like 'dispute.%' then
      s.refunded_at := coalesce(s.refunded_at, p_now);
      s.refunded_cents := greatest(s.refunded_cents, coalesce((pay ->> 'refunded_cents')::integer, 0));
    end if;
  end if;

  -- Derived fields.
  if v_status = 'canceling' and v_prev_status in ('trialing', 'pending_checkout') and s.first_paid_at is null then
    s.canceled_during_trial := true;
  end if;
  if v_status in ('trialing', 'canceling', 'active', 'past_due') and s.first_paid_at is null and s.cancel_at_period_end then
    s.canceled_during_trial := true;
  end if;
  s.access_ends_at := case
    when v_status = 'canceling' then coalesce(s.current_period_end, s.trial_ends_at)
    when v_status in ('canceled', 'expired') then coalesce(s.access_ends_at, p_now)
    else null end;
  if v_status in ('canceled', 'expired') and s.ended_at is null then s.ended_at := p_now; end if;
  if v_status not in ('canceled', 'expired') then s.ended_at := null; end if;
  s.status := v_status;

  update public.coaching_subscriptions set
    whop_membership_id = s.whop_membership_id, whop_plan_id = s.whop_plan_id, whop_user_id = s.whop_user_id,
    whop_member_id = s.whop_member_id, status = s.status, trial_started_at = s.trial_started_at,
    trial_ends_at = s.trial_ends_at, current_period_start = s.current_period_start,
    current_period_end = s.current_period_end, cancel_at_period_end = s.cancel_at_period_end,
    canceled_at = s.canceled_at, canceled_during_trial = s.canceled_during_trial,
    access_ends_at = s.access_ends_at, ended_at = s.ended_at, first_paid_at = s.first_paid_at,
    last_payment_at = s.last_payment_at, last_payment_failed_at = s.last_payment_failed_at,
    last_failure_message = s.last_failure_message, payment_failures = s.payment_failures,
    refunded_at = s.refunded_at, refunded_cents = s.refunded_cents, whop_updated_at = s.whop_updated_at
  where id = s.id;

  perform public.athlevo_whop_sync_entitlement(s.id, p_now);

  -- Coach Studio follow-ups.
  if v_prev_status = 'pending_checkout' and v_status in ('trialing', 'canceling') then
    perform public.athlevo_whop_action(s.athlete_id, 'whop_trial_started:' || s.id, 'trial_started', 'high', 'info',
      'New trial athlete (' || initcap(s.tier) || '). Deliver the training plan and a personal welcome before the first charge on '
        || to_char(s.trial_ends_at at time zone 'Asia/Manila', 'Mon DD') || '.',
      'Publish week one, send a welcome message and confirm the athlete''s goals.',
      jsonb_build_object('subscription_id', s.id, 'trial_ends_at', s.trial_ends_at), p_now);
  end if;
  if v_type = 'payment.failed' then
    perform public.athlevo_whop_action(s.athlete_id, 'whop_payment_failed:' || coalesce(pay ->> 'id', v_id), 'payment_failed', 'high', 'red',
      case when s.trial_started_at is null and s.first_paid_at is null
           then 'A card was declined while starting the free trial' else 'A subscription payment failed' end
        || coalesce(': ' || left(pay ->> 'failure_message', 120), '.'),
      case when s.trial_started_at is null and s.first_paid_at is null
           then 'Offer help: the athlete can try another card from the same invitation link.'
           else 'Check in personally and ask the athlete to update their payment method from their Subscription page.' end,
      jsonb_build_object('subscription_id', s.id, 'payment_id', pay ->> 'id'), p_now);
  end if;
  if s.canceled_during_trial and v_prev_status in ('trialing', 'pending_checkout') and v_status = 'canceling' then
    perform public.athlevo_whop_action(s.athlete_id, 'whop_trial_canceled:' || s.id, 'trial_canceled', 'high', 'amber',
      'The athlete cancelled during the free trial. They will not be charged.',
      'Ask what did not fit, personally, before the trial ends.',
      jsonb_build_object('subscription_id', s.id), p_now);
  end if;
  if v_prev_status = 'trialing' and s.first_paid_at is not null and v_status in ('active', 'canceling') then
    perform public.athlevo_whop_action(s.athlete_id, 'whop_converted:' || s.id, 'trial_converted', 'low', 'positive',
      'Trial converted to a paid ' || initcap(s.tier) || ' subscription.',
      'Thank the athlete and set objectives for their first training block.',
      jsonb_build_object('subscription_id', s.id), p_now);
  end if;
  if v_type like 'refund.%' or v_type like 'dispute.%' then
    perform public.athlevo_whop_action(s.athlete_id, 'whop_refund:' || coalesce(pay ->> 'id', v_id), 'payment_refunded', 'high', 'amber',
      case when v_type like 'dispute.%' then 'A payment was disputed.' else 'A payment was refunded.' end,
      'Review the athlete''s situation and record the reason.',
      jsonb_build_object('subscription_id', s.id, 'payment_id', pay ->> 'id'), p_now);
  end if;

  update public.whop_webhook_events
     set status = 'processed', outcome = v_outcome, athlete_id = s.athlete_id, subscription_id = s.id,
         membership_id = coalesce(membership_id, s.whop_membership_id), processed_at = p_now, error = null
   where webhook_id = v_id;

  return jsonb_build_object('ok', true, 'outcome', v_outcome, 'status', s.status, 'previous_status', v_prev_status,
                            'subscription_id', s.id, 'athlete_id', s.athlete_id);
end;
$$;

-- A delivery whose processing raised: recorded so the retry is visible, then Whop retries.
create or replace function public.athlevo_whop_event_failed(p_webhook_id text, p_event_type text, p_error text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.whop_webhook_events (webhook_id, event_type, status, error, attempts)
  values (p_webhook_id, coalesce(p_event_type, 'unknown'), 'failed', left(p_error, 500), 1)
  on conflict (webhook_id) do update
     set status = case when public.whop_webhook_events.status in ('processed', 'ignored')
                       then public.whop_webhook_events.status else 'failed' end,
         error = left(p_error, 500);
end;
$$;

-- ─── 9. 48-hour first-charge reminders ───────────────────────────────────────
-- Claims due reminders (a claim expires after 15 minutes so a crashed sender is retried).
-- p_window_hours: how far ahead to look. Vercel's Hobby plan runs the sweep once a day, so the
-- endpoint passes 72: every athlete is reminded between 48 and 72 hours before the first charge,
-- never with less than 48 hours' notice. With an hourly scheduler, pass 48.
create or replace function public.athlevo_claim_trial_reminders(p_now timestamptz default now(), p_limit integer default 50, p_window_hours integer default 48)
returns setof public.coaching_subscriptions
language sql
security definer
set search_path = public
as $$
  update public.coaching_subscriptions s
     set first_charge_reminder_claimed_at = p_now
   where s.id in (
     select id from public.coaching_subscriptions
      where status = 'trialing' and not cancel_at_period_end
        and first_charge_reminder_sent_at is null
        and trial_ends_at is not null
        and trial_ends_at > p_now
        and trial_ends_at <= p_now + make_interval(hours => greatest(1, least(p_window_hours, 168)))
        and (first_charge_reminder_claimed_at is null or first_charge_reminder_claimed_at < p_now - interval '15 minutes')
      order by trial_ends_at
      limit greatest(1, least(p_limit, 200))
      for update skip locked)
  returning s.*;
$$;

-- ─── 10. Lock down: server only ──────────────────────────────────────────────
do $$
declare
  t text;
begin
  foreach t in array array[
    'athlevo_billing_settings', 'athlete_billing_accounts', 'coaching_trial_invites',
    'coaching_subscriptions', 'whop_webhook_events'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
  end loop;
end $$;

revoke all on function public.athlevo_billing_mode(uuid) from public, anon, authenticated;
revoke all on function public.athlevo_is_legacy_account(uuid) from public, anon, authenticated;
revoke all on function public.athlevo_redeem_trial_invite(text, uuid, text, timestamptz) from public, anon, authenticated;
revoke all on function public.athlevo_whop_sync_entitlement(uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.athlevo_whop_action(uuid, text, text, text, text, text, text, jsonb, timestamptz) from public, anon, authenticated;
revoke all on function public.athlevo_apply_whop_coaching_event(jsonb, timestamptz) from public, anon, authenticated;
revoke all on function public.athlevo_whop_event_failed(text, text, text) from public, anon, authenticated;
revoke all on function public.athlevo_claim_trial_reminders(timestamptz, integer, integer) from public, anon, authenticated;
revoke all on function public.athlevo_billing_accounts_guard() from public, anon, authenticated;
revoke all on function public.athlevo_coaching_subscriptions_guard() from public, anon, authenticated;
revoke all on function public.athlevo_whop_enrollment_guard() from public, anon, authenticated;

grant execute on function public.athlevo_billing_mode(uuid) to service_role;
grant execute on function public.athlevo_is_legacy_account(uuid) to service_role;
grant execute on function public.athlevo_redeem_trial_invite(text, uuid, text, timestamptz) to service_role;
grant execute on function public.athlevo_apply_whop_coaching_event(jsonb, timestamptz) to service_role;
grant execute on function public.athlevo_whop_event_failed(text, text, text) to service_role;
grant execute on function public.athlevo_claim_trial_reminders(timestamptz, integer, integer) to service_role;

-- The ledger is append-only through the API: rows change only inside the functions above.
revoke delete on table public.whop_webhook_events from service_role;

commit;
