-- ═══════════════════════════════════════════════════════════════════════════
--  Native app notifications (Google Play app, Firebase Cloud Messaging).
--  ADDITIVE ONLY. Safe to run twice. Apply with the next Google Play update.
--  Rollback: 20261221000100_native_push_tokens.rollback.sql
--  One row per phone that allowed notifications in the Athlevo Android app. Only the server
--  (service role) reads or writes it: RLS on, no policies.
-- ═══════════════════════════════════════════════════════════════════════════
begin;
create table if not exists public.native_push_tokens (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references auth.users (id) on delete cascade,
  app              text not null default 'athlete' check (app in ('athlete')),
  platform         text not null check (platform in ('android', 'ios')),
  token            text not null unique check (char_length(token) between 100 and 4096),
  created_at       timestamptz not null default now(),
  failure_count    integer not null default 0
);
create index if not exists native_push_tokens_user_idx on public.native_push_tokens (user_id, app);
alter table public.native_push_tokens enable row level security;
revoke all on public.native_push_tokens from anon, authenticated;
commit;
