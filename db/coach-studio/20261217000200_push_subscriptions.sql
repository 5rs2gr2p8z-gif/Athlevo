-- ═══════════════════════════════════════════════════════════════════════════
--  Phone and desktop notifications for coach ↔ athlete messages (Web Push)
--
--  ADDITIVE ONLY. Apply after 20261217000100_coach_messaging.sql. Safe to run twice.
--  Rollback: 20261217000200_push_subscriptions.rollback.sql
--
--  One row per browser/phone that allowed notifications. `app` says which surface asked:
--  'athlete' (the Athlevo app) or 'studio' (Coach Studio). Only the server reads or writes this
--  table (service role): row-level security is on and there are no policies, so signed-in users
--  cannot read anyone's subscription, including their own, from the browser.
--  Notifications carry no message text: only "New message from <name>" and a link.
-- ═══════════════════════════════════════════════════════════════════════════
begin;

create table if not exists public.push_subscriptions (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references auth.users (id) on delete cascade,
  app              text not null check (app in ('athlete', 'studio')),
  endpoint         text not null check (char_length(endpoint) between 20 and 1000 and endpoint like 'https://%'),
  p256dh           text not null check (char_length(p256dh) between 40 and 200),
  auth             text not null check (char_length(auth) between 8 and 64),
  user_agent       text check (char_length(user_agent) <= 300),
  created_at       timestamptz not null default now(),
  last_success_at  timestamptz,
  failure_count    integer not null default 0
);

create unique index if not exists push_subscriptions_endpoint_app_uidx on public.push_subscriptions (endpoint, app);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions (user_id, app);

alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon, authenticated;

commit;
