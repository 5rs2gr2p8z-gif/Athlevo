-- Athlevo — Coach Studio manual trials (start, extend, convert through Whop with no extra trial).
--
-- An administrator can give an athlete a free coaching trial by hand, for example when the
-- athlete's personalised plan started before they could use the public 7-day trial. The trial is a
-- recorded coaching period (price ₱0, marked as a trial). Starting one protects the athlete from
-- the public free-trial offer, so nobody gets a second trial.
--
-- To convert, the administrator creates a Whop link (the renewal flow of 20261223000200): no free
-- trial, nothing charged before the manual trial ends, one live subscription per athlete. A link
-- can let the athlete choose the billing duration; the price then follows that duration.
--
-- Safe to run twice. Undo: 20261223000300_manual_trials.rollback.sql.

begin;

-- 1. A recorded coaching period can be a free trial.
alter table public.coaching_enrollments add column if not exists is_trial boolean not null default false;

-- 2. A renewal link can leave the billing duration to the athlete.
alter table public.coaching_subscriptions add column if not exists renewal_period_choice boolean not null default false;

-- 3. Start a manual trial.
create or replace function public.athlevo_start_manual_trial(
  p_athlete uuid, p_admin uuid, p_start date, p_end date, p_now timestamptz default now()
) returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_today date := (p_now at time zone 'Asia/Manila')::date;
  v_id uuid;
begin
  if p_athlete is null or p_admin is null or p_start is null or p_end is null then
    return jsonb_build_object('state', 'invalid');
  end if;
  if p_end < p_start or p_end - p_start > 30 or p_start < v_today - 30 then
    return jsonb_build_object('state', 'invalid_dates');
  end if;
  if not exists (select 1 from public.profiles where id = p_athlete and coalesce(role, 'athlete') = 'athlete') then
    return jsonb_build_object('state', 'invalid');
  end if;
  if public.athlevo_billing_mode(p_athlete) = 'whop_managed'
     or exists (select 1 from public.coaching_subscriptions where athlete_id = p_athlete
                 and status in ('pending_checkout', 'trialing', 'active', 'past_due', 'canceling')) then
    return jsonb_build_object('state', 'already_subscribed');
  end if;
  if exists (select 1 from public.coaching_enrollments where athlete_id = p_athlete and is_trial) then
    return jsonb_build_object('state', 'already_trialed');
  end if;
  if exists (select 1 from public.coaching_enrollments where athlete_id = p_athlete
              and status <> 'ended' and period_end >= v_today) then
    return jsonb_build_object('state', 'already_paid');
  end if;

  insert into public.coaching_enrollments
    (athlete_id, tier, billing_period, price_cents, currency, legacy_arrangement, period_start, period_end, source, is_trial)
  values (p_athlete, 'coaching', 'other', 0, 'PHP', 'manual_trial', p_start, p_end, 'manual', true)
  returning id into v_id;

  -- No public trial on top of this one.
  insert into public.athlete_billing_accounts (athlete_id, billing_mode, legacy_protected, source)
  values (p_athlete, 'legacy_manual', true, 'admin')
  on conflict (athlete_id) do update set legacy_protected = true
    where public.athlete_billing_accounts.billing_mode = 'legacy_manual';

  return jsonb_build_object('state', 'ok', 'enrollment_id', v_id, 'period_start', p_start, 'period_end', p_end);
end;
$$;

-- 4. Extend (or shorten, never before today) a running manual trial.
create or replace function public.athlevo_extend_manual_trial(
  p_athlete uuid, p_end date, p_now timestamptz default now()
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today date := (p_now at time zone 'Asia/Manila')::date;
  v_enr public.coaching_enrollments%rowtype;
begin
  select * into v_enr from public.coaching_enrollments
   where athlete_id = p_athlete and is_trial order by period_end desc limit 1 for update;
  if not found then return jsonb_build_object('state', 'no_trial'); end if;
  if p_end is null or p_end < v_today or p_end < v_enr.period_start or p_end - v_enr.period_start > 60 then
    return jsonb_build_object('state', 'invalid_dates');
  end if;
  -- A Whop link already authorised starts the day after the trial: it must not move.
  if exists (select 1 from public.coaching_subscriptions where athlete_id = p_athlete
              and renewal_of_enrollment = v_enr.id and (renewal_authorized_at is not null or first_paid_at is not null)) then
    return jsonb_build_object('state', 'renewal_authorized');
  end if;
  update public.coaching_enrollments set period_end = p_end, status = 'active' where id = v_enr.id;
  -- An unauthorised link follows the new end date.
  update public.coaching_subscriptions
     set renewal_first_charge_at = greatest(((p_end + 1)::timestamp at time zone 'Asia/Manila'), p_now),
         whop_checkout_config_id = null
   where athlete_id = p_athlete and renewal_of_enrollment = v_enr.id and status = 'pending_checkout'
     and renewal_authorized_at is null;
  return jsonb_build_object('state', 'ok', 'period_end', p_end);
end;
$$;

-- 5. Mark (or unmark) a renewal link as "the athlete chooses the billing duration".
create or replace function public.athlevo_set_renewal_choice(p_sub uuid, p_choice boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.coaching_subscriptions set renewal_period_choice = coalesce(p_choice, false)
   where id = p_sub and kind = 'renewal' and status = 'pending_checkout' and renewal_authorized_at is null;
  return jsonb_build_object('state', case when found then 'ok' else 'not_open' end);
end;
$$;

-- 6. The athlete's choice of duration, before checkout. Price comes from the server's offer list.
create or replace function public.athlevo_choose_renewal_period(p_sub uuid, p_period text, p_price_cents integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_period not in ('weekly', 'monthly', 'quarterly') or p_price_cents is null or p_price_cents <= 0 then
    return jsonb_build_object('state', 'invalid');
  end if;
  update public.coaching_subscriptions
     set billing_period = p_period, price_cents = p_price_cents, whop_checkout_config_id = null
   where id = p_sub and kind = 'renewal' and renewal_period_choice and status = 'pending_checkout'
     and renewal_authorized_at is null and first_paid_at is null;
  return jsonb_build_object('state', case when found then 'ok' else 'not_open' end);
end;
$$;

revoke all on function public.athlevo_start_manual_trial(uuid, uuid, date, date, timestamptz) from public, anon, authenticated;
revoke all on function public.athlevo_extend_manual_trial(uuid, date, timestamptz) from public, anon, authenticated;
revoke all on function public.athlevo_set_renewal_choice(uuid, boolean) from public, anon, authenticated;
revoke all on function public.athlevo_choose_renewal_period(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.athlevo_start_manual_trial(uuid, uuid, date, date, timestamptz) to service_role;
grant execute on function public.athlevo_extend_manual_trial(uuid, date, timestamptz) to service_role;
grant execute on function public.athlevo_set_renewal_choice(uuid, boolean) to service_role;
grant execute on function public.athlevo_choose_renewal_period(uuid, text, integer) to service_role;

commit;
