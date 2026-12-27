-- Progress reviews: what a coach writes before a coaching period ends.
-- ADDITIVE ONLY, safe to run twice. Changes no existing table, sends nothing.
begin;
create table if not exists public.coaching_progress_reviews (
  id            uuid primary key default gen_random_uuid(),
  athlete_id    uuid not null references auth.users (id) on delete cascade,
  coach_id      uuid references auth.users (id) on delete set null,
  status        text not null default 'draft' check (status in ('draft', 'shared')),
  period_end    date,
  facts         jsonb not null default '{}'::jsonb,
  hidden_facts  text[] not null default '{}',
  observations  text check (observations is null or char_length(observations) <= 4000),
  achievements  text check (achievements is null or char_length(achievements) <= 2000),
  next_phase    text check (next_phase is null or char_length(next_phase) <= 2000),
  next_goal     text check (next_goal is null or char_length(next_goal) <= 1000),
  internal_note text check (internal_note is null or char_length(internal_note) <= 4000),
  shared_at     timestamptz,
  seen_at       timestamptz,
  created_by    uuid,
  updated_by    uuid,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint coaching_progress_reviews_shared check ((status = 'shared') = (shared_at is not null))
);
-- One draft at a time for each athlete; every shared review is kept.
create unique index if not exists coaching_progress_reviews_one_draft on public.coaching_progress_reviews (athlete_id) where status = 'draft';
create index if not exists coaching_progress_reviews_athlete on public.coaching_progress_reviews (athlete_id, created_at desc);
-- Read and written only by the server, which checks who is asking.
alter table public.coaching_progress_reviews enable row level security;
revoke all on public.coaching_progress_reviews from anon, authenticated;
grant select, insert, update, delete on public.coaching_progress_reviews to service_role;
commit;
