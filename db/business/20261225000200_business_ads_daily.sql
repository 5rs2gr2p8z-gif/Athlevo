-- Athlevo Business workspace · Advertising read from Meta, per campaign and day (additive only)
--
--   biz_ad_accounts  the ad accounts that are read: which days are complete, when, and the last problem
--   biz_ad_daily     what Meta reports for a confirmed Athlevo campaign on one day
--
-- biz_ad_daily is a copy of Meta's own report, not an entry: Meta corrects recent days, so a sync replaces
-- the days it read, in one transaction. Costs recorded earlier in biz_ad_spend stay stored and untouched;
-- the server leaves them out of the totals for days that Meta's daily figures cover.
-- Campaigns of other businesses are never stored.
--
-- Security: RLS on, no policies, privileges revoked from anon and authenticated.
-- Needs 20261225000100_business_operations.sql. Safe to re-run. Rollback: 20261225000200_business_ads_daily.rollback.sql

begin;
set local lock_timeout = '3s';

do $$ begin
  if to_regclass('public.biz_reviews') is null then raise exception 'athlevo: apply 20261225000100_business_operations first'; end if;
end $$;

create table if not exists public.biz_ad_accounts (
  id            uuid primary key default gen_random_uuid(),
  account_ref   text not null unique check (account_ref ~ '^[0-9]{5,20}$'),
  timezone      text check (timezone is null or char_length(timezone) <= 60),
  covered_from  date,
  covered_to    date,
  waiting       jsonb not null default '[]'::jsonb,   -- campaigns nobody has reviewed yet
  reread        boolean not null default false,       -- a campaign was reviewed: read its past too
  last_ok_at    timestamptz,
  last_error    text check (last_error is null or char_length(last_error) <= 300),
  last_error_at timestamptz,
  constraint biz_ad_accounts_days check ((covered_from is null) = (covered_to is null) and (covered_from is null or covered_from <= covered_to))
);

create table if not exists public.biz_ad_daily (
  id                   uuid primary key default gen_random_uuid(),
  account_ref          text not null references public.biz_ad_accounts (account_ref) on delete restrict,
  campaign_key         text not null check (char_length(campaign_key) between 3 and 400),
  campaign             text not null check (char_length(campaign) between 1 and 300),
  day                  date not null,
  net_cents            bigint not null check (net_cents >= 0),       -- as Meta shows it
  spend_cents          bigint not null check (spend_cents >= net_cents), -- with VAT
  impressions          bigint not null default 0 check (impressions >= 0),
  clicks               bigint not null default 0 check (clicks >= 0),
  link_clicks          bigint not null default 0 check (link_clicks >= 0),
  chats                bigint not null default 0 check (chats >= 0),
  leads                bigint not null default 0 check (leads >= 0),
  purchases            bigint not null default 0 check (purchases >= 0),
  purchase_value_cents bigint not null default 0 check (purchase_value_cents >= 0),
  synced_at            timestamptz not null default now(),
  unique (account_ref, campaign_key, day)
);
create index if not exists biz_ad_daily_day on public.biz_ad_daily (day);

-- Replaces the days p_from to p_to of one account with what Meta reports now.
create or replace function public.athlevo_biz_store_ads(p_account text, p_from date, p_to date, p_timezone text, p_rows jsonb, p_waiting jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare v_old bigint; v_new bigint; n integer; a public.biz_ad_accounts;
begin
  if p_from is null or p_to is null or p_from > p_to then raise exception 'athlevo: wrong days'; end if;
  perform pg_advisory_xact_lock(hashtextextended('athlevo_biz_ads:' || p_account, 0));
  insert into public.biz_ad_accounts (account_ref) values (p_account) on conflict (account_ref) do nothing;
  select * into a from public.biz_ad_accounts where account_ref = p_account for update;
  -- The covered days are one unbroken stretch.
  if a.covered_from is not null and (p_from > a.covered_to + 1 or p_to < a.covered_from - 1) then raise exception 'athlevo: days would be missing in between'; end if;
  if exists (select 1 from jsonb_array_elements(p_rows) r where (r ->> 'day')::date not between p_from and p_to) then raise exception 'athlevo: a day outside the range'; end if;
  -- An empty answer never erases spend that Meta reported before.
  select coalesce(sum(d.net_cents), 0) into v_old from public.biz_ad_daily d
    join public.biz_ad_campaigns c on c.campaign_key = d.campaign_key and c.purpose <> 'not_athlevo'
   where d.account_ref = p_account and d.day between p_from and p_to;
  select coalesce(sum((r ->> 'net_cents')::bigint), 0) into v_new from jsonb_array_elements(p_rows) r;
  if v_old > 0 and v_new = 0 then raise exception 'athlevo: meta returned no spend for days that had it'; end if;
  delete from public.biz_ad_daily where account_ref = p_account and day between p_from and p_to;
  insert into public.biz_ad_daily (account_ref, campaign_key, campaign, day, net_cents, spend_cents, impressions, clicks, link_clicks, chats, leads, purchases, purchase_value_cents)
  select p_account, r ->> 'campaign_key', r ->> 'campaign', (r ->> 'day')::date, (r ->> 'net_cents')::bigint, (r ->> 'spend_cents')::bigint,
         (r ->> 'impressions')::bigint, (r ->> 'clicks')::bigint, (r ->> 'link_clicks')::bigint, (r ->> 'chats')::bigint, (r ->> 'leads')::bigint, (r ->> 'purchases')::bigint, (r ->> 'purchase_value_cents')::bigint
    from jsonb_array_elements(p_rows) r;
  get diagnostics n = row_count;
  update public.biz_ad_accounts set timezone = p_timezone, covered_from = least(coalesce(covered_from, p_from), p_from), covered_to = greatest(coalesce(covered_to, p_to), p_to),
         waiting = coalesce(p_waiting, '[]'::jsonb), reread = false, last_ok_at = now(), last_error = null, last_error_at = null
   where account_ref = p_account;
  return n;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array['biz_ad_accounts', 'biz_ad_daily'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on table public.%I to service_role', t);
  end loop;
end $$;
revoke all on function public.athlevo_biz_store_ads(text, date, date, text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.athlevo_biz_store_ads(text, date, date, text, jsonb, jsonb) to service_role;

commit;
