-- ═══════════════════════════════════════════════════════════════════════════
--  Athlevo notifications: one outbox, an in-app inbox, athlete preferences.
--
--  ADDITIVE ONLY. Safe to run twice. Needs 20261217000200_push_subscriptions.sql first.
--  Rollback: 20261220000100_notifications.rollback.sql
--
--  How it works
--   1. Something meaningful happens. The server (messages, plan publishing, workout reports)
--      or a trigger here (new registration, onboarding finished) adds ONE row to
--      notification_events. dedupe_key is unique, so the same event can never be queued twice.
--   2. The server claims the row, works out who may be told (the athlete, or the coaches with an
--      ACTIVE assignment to that athlete, plus founders for sign-up events), writes one inbox row
--      per recipient (unique per event and recipient: no duplicates) and sends Web Push.
--   3. Events queued by a trigger are handed to the server straight away through pg_net, and a
--      once-a-minute pg_cron sweep retries anything left. Both are free Supabase extensions.
--      Until notification_dispatch_config has a url, nothing is called and events simply wait.
--
--  Privacy: rows hold fixed wording only ("New message from Maria", "Your training plan was
--  updated"). No message text, pain or health details are stored here or sent to a phone.
--  Only the server (service role) reads or writes these tables: RLS is on with no policies,
--  except athletes may read and change their own preference row (existing table).
-- ═══════════════════════════════════════════════════════════════════════════
begin;

create extension if not exists pg_net with schema extensions;

-- 1. Outbox ---------------------------------------------------------------------------------
create table if not exists public.notification_events (
  id            uuid primary key default gen_random_uuid(),
  kind          text not null check (kind in (
                  'athlete_registered', 'onboarding_completed', 'trial_started',
                  'athlete_message', 'workout_report',
                  'plan_published', 'plan_updated', 'coach_message', 'report_feedback', 'report_reviewed')),
  athlete_id    uuid not null references auth.users (id) on delete cascade,
  coach_id      uuid references auth.users (id) on delete set null,
  ref           text check (char_length(ref) <= 120),
  dedupe_key    text not null unique check (char_length(dedupe_key) between 3 and 200),
  created_at    timestamptz not null default now(),
  attempts      integer not null default 0,
  claimed_at    timestamptz,
  processed_at  timestamptz,
  last_error    text check (char_length(last_error) <= 300)
);
create index if not exists notification_events_pending_idx
  on public.notification_events (created_at) where processed_at is null;
create index if not exists notification_events_athlete_idx on public.notification_events (athlete_id, created_at desc);

alter table public.notification_events enable row level security;
revoke all on public.notification_events from anon, authenticated;

-- 2. Inbox: what the bell and the unread dots show, whether or not push reached a device -------
create table if not exists public.notifications (
  id            uuid primary key default gen_random_uuid(),
  event_id      uuid not null references public.notification_events (id) on delete cascade,
  recipient_id  uuid not null references auth.users (id) on delete cascade,
  app           text not null check (app in ('athlete', 'studio')),
  kind          text not null,
  athlete_id    uuid references auth.users (id) on delete cascade,
  title         text not null check (char_length(title) <= 80),
  body          text not null check (char_length(body) <= 140),
  url           text not null check (url like '/%' and url not like '//%' and char_length(url) <= 300),
  created_at    timestamptz not null default now(),
  read_at       timestamptz,
  push_sent     integer not null default 0,
  constraint notifications_once unique (event_id, recipient_id, app)
);
create index if not exists notifications_recipient_idx
  on public.notifications (recipient_id, app, created_at desc);
create index if not exists notifications_unread_idx
  on public.notifications (recipient_id, app) where read_at is null;

alter table public.notifications enable row level security;
revoke all on public.notifications from anon, authenticated;

-- 3. Athlete preferences: push switches on the existing per-athlete row ---------------------
alter table public.notification_preferences
  add column if not exists push_coach_messages  boolean not null default true,
  add column if not exists push_plan_updates    boolean not null default true,
  add column if not exists push_report_feedback boolean not null default true,
  add column if not exists push_prompt_answer   text check (push_prompt_answer in ('enabled', 'later', 'unavailable')),
  add column if not exists push_prompt_at       timestamptz;

-- 4. Where pg_net hands new events to the server (one row; set per environment) -------------
create table if not exists public.notification_dispatch_config (
  id    boolean primary key default true check (id),
  url   text check (url ~ '^https://[a-z0-9.-]+/api/providers\?action=notifications_drain$')
);
insert into public.notification_dispatch_config (id, url) values (true, null) on conflict (id) do nothing;
alter table public.notification_dispatch_config enable row level security;
revoke all on public.notification_dispatch_config from anon, authenticated;

create or replace function public.athlevo_notifications_kick()
returns void language plpgsql security definer set search_path = public, extensions as $$
declare target text;
begin
  select url into target from public.notification_dispatch_config where id;
  if target is null then return; end if;
  perform net.http_post(url := target, body := '{}'::jsonb,
                        headers := '{"Content-Type":"application/json"}'::jsonb, timeout_milliseconds := 8000);
exception when others then
  -- Never let a notification problem break the write that caused it. The sweep retries.
  null;
end $$;
revoke all on function public.athlevo_notifications_kick() from public, anon, authenticated;

create or replace function public.athlevo_notification_event_queued()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.athlevo_notifications_kick();
  return null;
end $$;
revoke all on function public.athlevo_notification_event_queued() from public, anon, authenticated;

-- Only events queued from inside the database need a nudge; the server dispatches its own.
drop trigger if exists notification_events_kick on public.notification_events;
create trigger notification_events_kick after insert on public.notification_events
  for each row when (new.kind in ('athlete_registered', 'onboarding_completed', 'trial_started'))
  execute function public.athlevo_notification_event_queued();

-- 5. Registration and onboarding (written by the athlete's browser, so caught here) ----------
create or replace function public.athlevo_queue_profile_events()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(lower(new.role), 'athlete') <> 'athlete' then return null; end if;
  if tg_op = 'INSERT' then
    insert into public.notification_events (kind, athlete_id, dedupe_key)
      values ('athlete_registered', new.id, 'registered:' || new.id) on conflict (dedupe_key) do nothing;
  end if;
  if new.onboarding_complete is true and (tg_op = 'INSERT' or old.onboarding_complete is distinct from true) then
    insert into public.notification_events (kind, athlete_id, dedupe_key)
      values ('onboarding_completed', new.id, 'onboarded:' || new.id) on conflict (dedupe_key) do nothing;
  end if;
  return null;
exception when others then
  return null; -- a profile save must never fail because of a notification
end $$;
revoke all on function public.athlevo_queue_profile_events() from public, anon, authenticated;

drop trigger if exists profiles_queue_notification_events on public.profiles;
create trigger profiles_queue_notification_events
  after insert or update of onboarding_complete on public.profiles
  for each row execute function public.athlevo_queue_profile_events();

-- 6. Safety sweep: once a minute, only when something is waiting -----------------------------
do $sweep$
begin
  create extension if not exists pg_cron;
  perform cron.unschedule(jobid) from cron.job where jobname = 'athlevo-notifications-sweep';
  perform cron.schedule('athlevo-notifications-sweep', '* * * * *', $job$
    select public.athlevo_notifications_kick()
     where exists (select 1 from public.notification_events
                    where processed_at is null and attempts < 5
                      and created_at < now() - interval '30 seconds'
                      and created_at > now() - interval '2 days')
  $job$);
exception when others then
  raise notice 'pg_cron is not available here; events still go out through pg_net and the server.';
end $sweep$;

commit;
