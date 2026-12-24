-- Athlevo Business workspace · operating expenses entered by the founder (additive only)
-- Advertising stays in biz_ad_spend and payment fees in biz_ledger, so nothing is counted twice.
-- Records are voided, never edited or deleted (athlevo_biz_guard). RLS on, no policies.
-- Needs 20261224000100_business_phase1.sql. Safe to re-run. Rollback: 20261224000300_business_expenses.rollback.sql

begin;
set local lock_timeout = '3s';

create table if not exists public.biz_expenses (
  id            uuid primary key default gen_random_uuid(),
  spent_on      date not null,
  category      text not null check (category in ('software', 'people', 'equipment', 'content', 'events', 'rent', 'professional', 'tax', 'other')),
  description   text not null check (char_length(description) between 1 and 200),
  paid_to       text check (paid_to is null or char_length(paid_to) <= 160),
  amount_cents  bigint not null check (amount_cents > 0),
  currency      text not null default 'PHP' check (currency = 'PHP'),
  method        text check (method is null or char_length(method) <= 60),
  reference     text check (reference is null or char_length(reference) <= 160),
  created_by    uuid references auth.users (id) on delete set null,
  created_at    timestamptz not null default now(),
  voided_at     timestamptz,
  voided_by     uuid references auth.users (id) on delete set null,
  void_reason   text
);
create index if not exists biz_expenses_day_idx on public.biz_expenses (spent_on) where voided_at is null;

drop trigger if exists biz_expenses_guard on public.biz_expenses;
create trigger biz_expenses_guard before update or delete on public.biz_expenses
  for each row execute function public.athlevo_biz_guard();

alter table public.biz_expenses enable row level security;
revoke all on table public.biz_expenses from anon, authenticated;
grant select, insert, update on table public.biz_expenses to service_role;

commit;
