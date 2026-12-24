-- Athlevo Business workspace · Phase 2: Sales CRM (additive only)
--
--   biz_leads         one row per person who asked about coaching: contact, source, follow-up, and what
--                     they paid if they paid before having an account
--   biz_lead_events   notes, stage changes and links (append-only)
--
-- A lead is linked to an account only when the founder confirms it (athlevo_biz_link_lead). An email
-- match is offered only when the ACCOUNT's own sign-in email is the lead's and has been verified; the
-- editable profile email and the name are never enough.
-- Linking a paid lead can record the coaching period the founder has just checked, and protects the
-- account from the free-trial offer. The renewal rate is never filled in from the first price.
--
-- Security: RLS on, no policies, privileges revoked from anon and authenticated.
-- Needs 20261224000100_business_phase1.sql. Safe to re-run. Rollback: 20261224000200_business_crm.rollback.sql

begin;
set local lock_timeout = '3s';

do $$ begin
  if to_regclass('public.biz_ad_campaigns') is null then raise exception 'athlevo: apply 20261224000100_business_phase1 first'; end if;
end $$;

create table if not exists public.biz_leads (
  id               uuid primary key default gen_random_uuid(),
  full_name        text not null check (char_length(full_name) between 1 and 160),
  email            text check (email is null or (char_length(email) <= 254 and email = lower(email))),
  phone            text check (phone is null or char_length(phone) <= 40),
  handle           text check (handle is null or char_length(handle) <= 120),
  source           text not null default 'unknown' check (source in ('meta_ad', 'facebook', 'instagram', 'tiktok', 'referral', 'website', 'event', 'other', 'unknown')),
  campaign_key     text references public.biz_ad_campaigns (campaign_key) on delete set null,
  inquiry_on       date not null,
  stage            text not null default 'inquiry' check (stage in ('inquiry', 'contacted', 'lost')),
  lost_reason      text check (lost_reason is null or char_length(lost_reason) <= 300),
  follow_up_on     date,
  follow_up_note   text check (follow_up_note is null or char_length(follow_up_note) <= 300),
  -- Paid before having an account. Each fact on its own; an unknown one stays null.
  paid_cents       bigint check (paid_cents is null or paid_cents > 0),
  paid_on          date,
  negotiated       boolean not null default false,
  tier             text check (tier is null or char_length(tier) <= 40),
  billing_period   text check (billing_period is null or billing_period in ('weekly', 'monthly', 'quarterly', 'other')),
  coaching_start   date,
  coaching_end     date,
  payment_key      text,                                 -- client key of the payment recorded from this lead
  settled_at       timestamptz,                          -- the paid period is recorded in Coach Studio
  athlete_id       uuid references auth.users (id) on delete set null,
  enrollment_id    uuid references public.coaching_enrollments (id) on delete set null,
  registered_on    date,
  linked_at        timestamptz,
  linked_by        uuid references auth.users (id) on delete set null,
  created_by       uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint biz_leads_period check (coaching_start is null or coaching_end is null or coaching_end >= coaching_start)
);
create unique index if not exists biz_leads_athlete_uidx on public.biz_leads (athlete_id) where athlete_id is not null;
create unique index if not exists biz_leads_email_uidx on public.biz_leads (email) where email is not null;
create index if not exists biz_leads_follow_up_idx on public.biz_leads (follow_up_on) where follow_up_on is not null;

create table if not exists public.biz_lead_events (
  id          uuid primary key default gen_random_uuid(),
  lead_id     uuid not null references public.biz_leads (id) on delete cascade,
  kind        text not null check (kind in ('created', 'note', 'stage', 'follow_up', 'payment', 'linked')),
  body        text check (body is null or char_length(body) <= 2000),
  actor_id    uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now()
);
create index if not exists biz_lead_events_lead_idx on public.biz_lead_events (lead_id, created_at desc);

-- Keeps updated_at, stops a linked lead being moved to another account, and drops the person's details
-- (not the amounts) when their account is deleted.
create or replace function public.athlevo_biz_lead_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  new.updated_at := now();
  if old.athlete_id is not null and new.athlete_id is distinct from old.athlete_id then
    if new.athlete_id is not null then
      raise exception 'athlevo: this lead already belongs to an account' using errcode = 'P0001';
    end if;
    new.full_name := 'Deleted account';
    new.email := null; new.phone := null; new.handle := null; new.follow_up_on := null; new.follow_up_note := null;
    new.lost_reason := null;
    update public.biz_lead_events set body = null where lead_id = old.id and kind in ('note', 'follow_up');
  end if;
  return new;
end;
$$;
drop trigger if exists biz_leads_guard on public.biz_leads;
create trigger biz_leads_guard before update on public.biz_leads
  for each row execute function public.athlevo_biz_lead_guard();

-- Accounts whose verified sign-in email is the lead's email.
create or replace function public.athlevo_biz_lead_matches()
returns table (lead_id uuid, athlete_id uuid)
language sql
stable
security definer
set search_path = public, auth
as $$
  select l.id, u.id
    from public.biz_leads l
    join auth.users u on lower(u.email) = l.email and u.email_confirmed_at is not null
    join public.profiles p on p.id = u.id and coalesce(p.role, 'athlete') = 'athlete'
   where l.athlete_id is null and l.email is not null
     and not exists (select 1 from public.biz_leads o where o.athlete_id = u.id);
$$;

-- Link one lead to one account, and (p_record) record the period they already paid for. All or nothing.
create or replace function public.athlevo_biz_link_lead(
  p_lead uuid, p_athlete uuid, p_actor uuid, p_record boolean,
  p_tier text default null, p_period text default null, p_start date default null, p_end date default null
) returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_lead public.biz_leads%rowtype;
  v_registered date;
  v_enrollment uuid;
begin
  select * into v_lead from public.biz_leads where id = p_lead for update;
  if not found then return jsonb_build_object('state', 'not_found'); end if;
  if v_lead.athlete_id is not null then return jsonb_build_object('state', 'already_linked'); end if;
  if not exists (select 1 from public.profiles where id = p_athlete and coalesce(role, 'athlete') = 'athlete') then
    return jsonb_build_object('state', 'not_an_athlete');
  end if;
  if exists (select 1 from public.biz_leads where athlete_id = p_athlete) then
    return jsonb_build_object('state', 'account_taken');
  end if;
  select (created_at at time zone 'Asia/Manila')::date into v_registered from auth.users where id = p_athlete;

  if p_record then
    if v_lead.paid_cents is null or v_lead.settled_at is not null then return jsonb_build_object('state', 'nothing_to_record'); end if;
    if p_tier is null or p_period is null or p_start is null or p_end is null or p_end < p_start then
      return jsonb_build_object('state', 'needs_dates');
    end if;
    if public.athlevo_billing_mode(p_athlete) = 'whop_managed'
       or exists (select 1 from public.coaching_subscriptions where athlete_id = p_athlete
                   and status in ('pending_checkout', 'trialing', 'active', 'past_due', 'canceling')) then
      return jsonb_build_object('state', 'whop_subscription');
    end if;
    if exists (select 1 from public.coaching_enrollments where athlete_id = p_athlete and status <> 'ended'
                and period_start <= p_end and period_end >= p_start) then
      return jsonb_build_object('state', 'period_overlaps');
    end if;
    insert into public.coaching_enrollments (athlete_id, tier, billing_period, price_cents, currency, period_start, period_end, source, entitlements_note, created_by)
    values (p_athlete, p_tier, p_period, v_lead.paid_cents, 'PHP', p_start, p_end, 'manual',
            case when v_lead.negotiated then 'Negotiated rate for this period only; the renewal rate is not agreed yet.'
                 else 'Paid before registering; the renewal rate is not agreed yet.' end, p_actor)
    returning id into v_enrollment;
  end if;

  -- They paid: never offer the free trial, even when the period itself is recorded another way.
  if v_lead.paid_cents is not null and public.athlevo_billing_mode(p_athlete) <> 'whop_managed'
     and not exists (select 1 from public.coaching_subscriptions where athlete_id = p_athlete
                      and status in ('pending_checkout', 'trialing', 'active', 'past_due', 'canceling')) then
    insert into public.athlete_billing_accounts (athlete_id, billing_mode, legacy_protected, source)
    values (p_athlete, 'legacy_manual', true, 'admin')
    on conflict (athlete_id) do update set legacy_protected = true
      where public.athlete_billing_accounts.billing_mode = 'legacy_manual';
  end if;

  update public.biz_leads
     set athlete_id = p_athlete, linked_at = now(), linked_by = p_actor, registered_on = v_registered,
         enrollment_id = v_enrollment,
         tier = coalesce(case when p_record then p_tier end, tier),
         billing_period = coalesce(case when p_record then p_period end, billing_period),
         coaching_start = case when p_record then p_start else coaching_start end,
         coaching_end = case when p_record then p_end else coaching_end end,
         settled_at = case when paid_cents is not null then now() end
   where id = p_lead;
  if v_lead.payment_key is not null then perform public.athlevo_biz_link_client(v_lead.payment_key, p_athlete); end if;
  insert into public.biz_lead_events (lead_id, kind, body, actor_id)
  values (p_lead, 'linked', case when p_record then 'Linked to an account and paid period recorded' else 'Linked to an account' end, p_actor);
  return jsonb_build_object('state', 'ok', 'enrollment_id', v_enrollment);
end;
$$;

do $$
declare t text;
begin
  foreach t in array array['biz_leads', 'biz_lead_events'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
  end loop;
end $$;
grant select, insert, update, delete on table public.biz_leads to service_role;
grant select, insert on table public.biz_lead_events to service_role;
revoke all on function public.athlevo_biz_lead_guard() from public, anon, authenticated;
revoke all on function public.athlevo_biz_lead_matches() from public, anon, authenticated;
revoke all on function public.athlevo_biz_link_lead(uuid, uuid, uuid, boolean, text, text, date, date) from public, anon, authenticated;
grant execute on function public.athlevo_biz_lead_matches() to service_role;
grant execute on function public.athlevo_biz_link_lead(uuid, uuid, uuid, boolean, text, text, date, date) to service_role;

commit;
