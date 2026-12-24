-- Who may use Athlevo Fuel, separate from every other subscription.
-- Applied to STAGING on 2026-12-24. NOT applied to production: that needs Dean's approval.
-- Rollback: 20261224000200_fuel_access.rollback.sql
--
-- One row per grant, for one Athlevo account, honoured by the Athlevo app and any future Fuel app:
--   pilot  a named tester            plan  a paid Fuel plan (nothing sells one yet)
--   comp   given free of charge
-- Athlevo Coaching members need no row: their coaching record is read directly.
-- Nothing here changes, charges or reads a payment.
--
-- Add a pilot tester:
--   insert into public.fuel_entitlements (user_id, source, note)
--   select id, 'pilot', 'Fuel pilot' from auth.users where email = '...';
-- Remove one:
--   update public.fuel_entitlements set revoked_at = now() where user_id = '...' and source = 'pilot';

create table if not exists public.fuel_entitlements (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users (id) on delete cascade,
  source        text not null check (source in ('pilot', 'plan', 'comp')),
  -- Where a paid plan came from, for example 'paymongo', 'apple' or 'google'. Unique, so a payment
  -- notice delivered twice cannot grant twice.
  provider      text check (provider is null or char_length(provider) <= 40),
  provider_ref  text check (provider_ref is null or char_length(provider_ref) <= 200),
  monthly_scans integer check (monthly_scans is null or monthly_scans between 0 and 10000),
  starts_at     timestamptz not null default now(),
  ends_at       timestamptz,
  revoked_at    timestamptz,
  note          text check (note is null or char_length(note) <= 500),
  created_at    timestamptz not null default now(),
  constraint fuel_entitlements_period check (ends_at is null or ends_at > starts_at),
  constraint fuel_entitlements_provider_ref unique (provider, provider_ref)
);
create index if not exists fuel_entitlements_user_idx on public.fuel_entitlements (user_id);

alter table public.fuel_entitlements enable row level security;
revoke all on public.fuel_entitlements from anon, authenticated;
grant select, insert, update, delete on public.fuel_entitlements to service_role;

-- When the person confirmed they are 18 or older. No birth date is stored.
alter table public.fuel_preferences add column if not exists adult_confirmed_at timestamptz;
