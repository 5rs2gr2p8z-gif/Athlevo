-- Minimal stand-ins for the parts of the Supabase schema the Whop billing migration touches.
-- Used only by tests/whop-coaching-billing-db.test.mjs (in-memory Postgres), never applied anywhere.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;

create schema if not exists auth;
create table if not exists auth.users (
  id uuid primary key default gen_random_uuid(),
  email text,
  created_at timestamptz not null default now()
);

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  role text default 'athlete',
  full_name text,
  email text
);

create table if not exists public.coach_athlete_assignments (
  id            uuid primary key default gen_random_uuid(),
  coach_id      uuid not null references auth.users (id) on delete cascade,
  athlete_id    uuid not null references auth.users (id) on delete cascade,
  status        text not null default 'invited' check (status in ('invited', 'active', 'paused', 'ended')),
  permission_level text not null default 'read' check (permission_level in ('read', 'read_write')),
  created_by    uuid references auth.users (id) on delete set null,
  assigned_at   timestamptz not null default now(),
  ended_at      timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint coach_athlete_distinct check (coach_id <> athlete_id)
);
create unique index if not exists coach_athlete_live_unique
  on public.coach_athlete_assignments (coach_id, athlete_id) where status in ('invited', 'active', 'paused');

-- The existing app-Pro tables, to prove they are never touched.
create table if not exists public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users (id) on delete cascade,
  plan_id text not null default 'free',
  status text not null default 'active',
  provider text,
  provider_subscription_id text,
  current_period_end timestamptz,
  updated_at timestamptz not null default now()
);
create table if not exists public.payment_transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  provider text not null,
  amount_cents integer not null,
  status text not null
);
