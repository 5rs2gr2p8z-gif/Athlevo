-- Athlevo Business workspace · Phase 3: review answers, Whop look-alikes, Meta reading, targets (additive only)
--
--   biz_reviews     what the founder answered in the review queue ("not known", "correct as it is", an agreed
--                   renewal price). It changes no payment, period or price.
--   biz_whop_held   Whop payments that look like one entered by hand. They count nowhere until the founder
--                   says whether it is the same money.
--   biz_targets     monthly targets for MRR, cash and paying athletes, set by the founder
--
-- It also lets advertising read from Meta be recorded as such, and adds a way to join two spellings of one
-- client's name. Nothing is charged and no Coach Studio subscription is touched.
--
-- Security: RLS on, no policies, privileges revoked from anon and authenticated.
-- Needs 20261224000100_business_phase1.sql. Safe to re-run. Rollback: 20261225000100_business_operations.rollback.sql

begin;
set local lock_timeout = '3s';

do $$ begin
  if to_regclass('public.biz_sync_runs') is null then raise exception 'athlevo: apply 20261224000100_business_phase1 first'; end if;
end $$;

create table if not exists public.biz_reviews (
  id           uuid primary key default gen_random_uuid(),
  item_key     text not null unique check (char_length(item_key) between 3 and 400),
  answer       text not null check (answer in ('not_known', 'correct', 'different_people', 'not_a_client', 'renewal_price')),
  amount_cents bigint check (amount_cents is null or amount_cents > 0),
  note         text check (note is null or char_length(note) <= 300),
  decided_by   uuid references auth.users (id) on delete set null,
  decided_at   timestamptz not null default now(),
  constraint biz_reviews_amount check ((answer = 'renewal_price') = (amount_cents is not null))
);

create table if not exists public.biz_whop_held (
  id           uuid primary key default gen_random_uuid(),
  dedupe_key   text not null unique check (char_length(dedupe_key) between 5 and 400),
  payment      jsonb not null,                              -- the ledger row as it would be recorded
  looks_like   uuid not null references public.biz_ledger (id) on delete restrict,
  athlete_id   uuid references auth.users (id) on delete cascade,
  decision     text check (decision in ('same', 'separate')),
  decided_by   uuid references auth.users (id) on delete set null,
  decided_at   timestamptz,
  created_at   timestamptz not null default now(),
  constraint biz_whop_held_decided check ((decision is null) = (decided_at is null))
);

create table if not exists public.biz_targets (
  id          uuid primary key default gen_random_uuid(),
  metric      text not null check (metric in ('mrr', 'cash', 'paying')),
  month       date not null check (extract(day from month) = 1),
  -- Pesos in centavos for mrr and cash, people for paying. Null: no target from this month on.
  value       bigint check (value is null or value > 0),
  set_by      uuid references auth.users (id) on delete set null,
  updated_at  timestamptz not null default now(),
  unique (metric, month)
);

-- Advertising read from Meta.
alter table public.biz_imports drop constraint if exists biz_imports_origin_check;
alter table public.biz_imports add constraint biz_imports_origin_check check (origin in ('file', 'manual', 'whop', 'meta'));
alter table public.biz_ad_spend drop constraint if exists biz_ad_spend_source_check;
alter table public.biz_ad_spend add constraint biz_ad_spend_source_check check (source in ('import', 'manual', 'meta'));
alter table public.biz_sync_runs drop constraint if exists biz_sync_runs_source_check;
alter table public.biz_sync_runs add constraint biz_sync_runs_source_check check (source in ('whop', 'meta'));
alter table public.biz_sync_runs add column if not exists covered_from date;
alter table public.biz_sync_runs add column if not exists covered_to date;
alter table public.biz_sync_runs add column if not exists details jsonb not null default '{}'::jsonb;

-- Two spellings of one client: the records of the first follow the second. Clients with an account are
-- joined with athlevo_biz_link_client instead.
create or replace function public.athlevo_biz_merge_clients(p_from text, p_to text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare n1 integer; n2 integer; v_name text;
begin
  if p_from is null or p_to is null or p_from = p_to or p_from like 'a:%' or p_to like 'a:%' then return 0; end if;
  select client_name into v_name from (
    select client_name, created_at from public.biz_ledger where client_key = p_to and voided_at is null
    union all select client_name, created_at from public.biz_periods where client_key = p_to and voided_at is null) x
   where client_name is not null order by created_at limit 1;
  if v_name is null then return 0; end if;
  update public.biz_ledger set client_key = p_to, client_name = v_name where client_key = p_from and athlete_id is null;
  get diagnostics n1 = row_count;
  update public.biz_periods set client_key = p_to, client_name = v_name where client_key = p_from and athlete_id is null and origin = 'import';
  get diagnostics n2 = row_count;
  return n1 + n2;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array['biz_reviews', 'biz_whop_held', 'biz_targets'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on table public.%I to service_role', t);
  end loop;
end $$;
revoke all on function public.athlevo_biz_merge_clients(text, text) from public, anon, authenticated;
grant execute on function public.athlevo_biz_merge_clients(text, text) to service_role;

commit;
