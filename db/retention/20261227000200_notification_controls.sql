-- Separate notification controls: messages, workout reminders, check-ins, coach feedback, milestones and weekly summary.
-- ADDITIVE ONLY, safe to run twice. Needs 20261227000100_retention_engine.sql. Sends nothing by itself.
-- weekly_on now covers "milestones and weekly summary". motivation_on is no longer offered and no longer read.
begin;
alter table public.engagement_preferences
  add column if not exists messages_on boolean not null default true,
  add column if not exists workout_on  boolean not null default false;

alter table public.engagement_notifications drop constraint if exists engagement_notifications_kind_check;
alter table public.engagement_notifications add constraint engagement_notifications_kind_check
  check (kind in ('motivation', 'checkin', 'weekly', 'review', 'workout', 'milestone'));

-- A coach's message that arrived during an athlete's quiet hours: one line per athlete, told once afterwards.
-- Holds no message text and no sender.
create table if not exists public.message_push_held (
  athlete_id  uuid primary key references auth.users (id) on delete cascade,
  held_at     timestamptz not null default now()
);
alter table public.message_push_held enable row level security;
revoke all on public.message_push_held from anon, authenticated;
grant select, insert, update, delete on public.message_push_held to service_role;
commit;
