-- ═══════════════════════════════════════════════════════════════════════════
--  Athlevo Retention Engine
--
--  ADDITIVE ONLY: new tables and functions. No existing table, row, policy, price, plan,
--  enrollment or message is changed. Safe to run twice.
--  Rollback: 20261227000100_retention_engine.rollback.sql
--
--  Every table is reached only by the server (service role): row-level security is on and there
--  are no policies, so a signed-in browser can neither read nor write them directly.
--
--  1 athlete_app_days          one row per athlete and calendar day the app was opened (streaks)
--  2 athlete_breaks            illness, injury, travel… days that protect a streak
--  3 coaching_phases           the coach's periodization: phases, dates, weekly intensity targets
--  4 workout_acknowledgments   a coach reviewed (and maybe acknowledged) a reported workout
--  5 engagement_preferences    which optional notifications an athlete wants, when, quiet hours
--  6 engagement_notifications  what was sent, once each (prevents repeats)
--  7 the scheduled run         OFF until engagement_dispatch_config.url is set
-- ═══════════════════════════════════════════════════════════════════════════
begin;

-- 1 ─────────────────────────────────────────────────────────────────────────
create table if not exists public.athlete_app_days (
  user_id     uuid not null references auth.users (id) on delete cascade,
  day         date not null,
  first_seen  timestamptz not null default now(),
  last_seen   timestamptz not null default now(),
  opens       integer not null default 1 check (opens > 0),
  primary key (user_id, day)
);
create index if not exists athlete_app_days_day_idx on public.athlete_app_days (day);

create or replace function public.athlevo_record_app_day(p_user uuid, p_day date)
returns void language sql security definer set search_path = public as $$
  insert into public.athlete_app_days (user_id, day) values (p_user, p_day)
  on conflict (user_id, day) do update set last_seen = now(), opens = public.athlete_app_days.opens + 1;
$$;
revoke all on function public.athlevo_record_app_day(uuid, date) from public, anon, authenticated;
grant execute on function public.athlevo_record_app_day(uuid, date) to service_role;

-- 2 ─────────────────────────────────────────────────────────────────────────
create table if not exists public.athlete_breaks (
  id           uuid primary key default gen_random_uuid(),
  athlete_id   uuid not null references auth.users (id) on delete cascade,
  kind         text not null check (kind in ('illness', 'injury', 'travel', 'planned', 'life')),
  starts_on    date not null,
  ends_on      date not null,
  source       text not null check (source in ('athlete', 'coach')),
  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  cancelled_at timestamptz,
  constraint athlete_breaks_order check (ends_on >= starts_on and ends_on - starts_on <= 366)
);
create index if not exists athlete_breaks_athlete_idx on public.athlete_breaks (athlete_id, ends_on desc);

-- 3 ─────────────────────────────────────────────────────────────────────────
create table if not exists public.coaching_phases (
  id                 uuid primary key default gen_random_uuid(),
  athlete_id         uuid not null references auth.users (id) on delete cascade,
  name               text not null check (char_length(name) between 1 and 60),
  kind               text not null check (kind in ('base', 'build', 'peak', 'taper', 'race', 'recovery', 'break', 'other')),
  starts_on          date not null,
  ends_on            date not null,
  focus              text check (char_length(focus) <= 240),
  -- Weekly minutes the coach prescribes at each level. Null: use the minutes in the published week.
  low_minutes        integer check (low_minutes between 0 and 3000),
  high_minutes       integer check (high_minutes between 0 and 1200),
  anaerobic_minutes  integer check (anaerobic_minutes between 0 and 300),
  created_by         uuid references auth.users (id) on delete set null,
  updated_by         uuid references auth.users (id) on delete set null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint coaching_phases_order check (ends_on >= starts_on and ends_on - starts_on <= 366)
);
-- Dates the coach wants on the roadmap, inside the phase: [{"date": "2027-01-10", "title": "10 km test"}]
alter table public.coaching_phases add column if not exists milestones jsonb not null default '[]'::jsonb;
create index if not exists coaching_phases_athlete_idx on public.coaching_phases (athlete_id, starts_on);

-- One athlete is in one phase at a time. The lock makes two simultaneous saves wait for each other.
create or replace function public.athlevo_phase_no_overlap()
returns trigger language plpgsql set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtext('athlevo_phase:' || new.athlete_id::text));
  if exists (select 1 from public.coaching_phases p
              where p.athlete_id = new.athlete_id and p.id <> new.id
                and p.starts_on <= new.ends_on and p.ends_on >= new.starts_on) then
    raise exception 'phase_overlap' using errcode = '23P01';
  end if;
  new.updated_at := now();
  return new;
end $$;
revoke all on function public.athlevo_phase_no_overlap() from public, anon, authenticated;
drop trigger if exists coaching_phases_no_overlap on public.coaching_phases;
create trigger coaching_phases_no_overlap before insert or update on public.coaching_phases
  for each row execute function public.athlevo_phase_no_overlap();

-- 4 ─────────────────────────────────────────────────────────────────────────
create table if not exists public.workout_acknowledgments (
  id                   uuid primary key default gen_random_uuid(),
  coach_id             uuid not null references auth.users (id) on delete cascade,
  athlete_id           uuid not null references auth.users (id) on delete cascade,
  training_session_id  uuid not null,
  ack                  text check (ack in ('great_work', 'well_paced', 'thanks_report', 'smart_call')), -- null: reviewed only
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  notified_at          timestamptz,
  seen_at              timestamptz,
  constraint workout_acknowledgments_once unique (coach_id, athlete_id, training_session_id)
);
create index if not exists workout_acknowledgments_athlete_idx on public.workout_acknowledgments (athlete_id, created_at desc);
create index if not exists workout_acknowledgments_waiting_idx on public.workout_acknowledgments (created_at) where notified_at is null;

-- 5 ─────────────────────────────────────────────────────────────────────────
create table if not exists public.engagement_preferences (
  user_id          uuid primary key references auth.users (id) on delete cascade,
  motivation_on    boolean not null default false,
  checkin_on       boolean not null default false,
  weekly_on        boolean not null default false,
  reviews_on       boolean not null default true,
  remind_at        time not null default '07:00',
  quiet_from       time not null default '21:00',
  quiet_to         time not null default '07:00',
  timezone         text not null default 'Asia/Manila' check (char_length(timezone) between 1 and 64),
  updated_at       timestamptz not null default now()
);

-- 6 ─────────────────────────────────────────────────────────────────────────
create table if not exists public.engagement_notifications (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  kind        text not null check (kind in ('motivation', 'checkin', 'weekly', 'review')),
  dedupe_key  text not null unique check (char_length(dedupe_key) between 3 and 200),
  sent_at     timestamptz not null default now(),
  devices     integer not null default 0,
  opened_at   timestamptz
);
create index if not exists engagement_notifications_user_idx on public.engagement_notifications (user_id, sent_at desc);

-- 7 ─────────────────────────────────────────────────────────────────────────
create table if not exists public.engagement_dispatch_config (
  id        boolean primary key default true check (id),
  url       text check (url ~ '^https://[a-z0-9.-]+/api/providers\?action=engagement_dispatch$'),
  last_run  timestamptz
);
insert into public.engagement_dispatch_config (id) values (true) on conflict (id) do nothing;

-- One run at a time, at most every 4 minutes, however often the address is called.
create or replace function public.athlevo_engagement_claim_run()
returns boolean language sql security definer set search_path = public as $$
  with claimed as (
    update public.engagement_dispatch_config set last_run = now()
     where id and (last_run is null or last_run < now() - interval '4 minutes') returning 1)
  select exists (select 1 from claimed);
$$;
revoke all on function public.athlevo_engagement_claim_run() from public, anon, authenticated;
grant execute on function public.athlevo_engagement_claim_run() to service_role;

create or replace function public.athlevo_engagement_kick()
returns void language plpgsql security definer set search_path = public, extensions as $$
declare target text;
begin
  select url into target from public.engagement_dispatch_config where id;
  if target is null then return; end if;
  perform net.http_post(url := target, body := '{}'::jsonb,
                        headers := '{"Content-Type":"application/json"}'::jsonb, timeout_milliseconds := 8000);
exception when others then null;
end $$;
revoke all on function public.athlevo_engagement_kick() from public, anon, authenticated;

do $rls$
declare t text;
begin
  foreach t in array array['athlete_app_days', 'athlete_breaks', 'coaching_phases', 'workout_acknowledgments',
                           'engagement_preferences', 'engagement_notifications', 'engagement_dispatch_config'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $rls$;

do $sweep$
begin
  create extension if not exists pg_net with schema extensions;
  create extension if not exists pg_cron;
  perform cron.unschedule(jobid) from cron.job where jobname = 'athlevo-engagement-dispatch';
  perform cron.schedule('athlevo-engagement-dispatch', '*/15 * * * *', 'select public.athlevo_engagement_kick()');
exception when others then
  raise notice 'pg_cron or pg_net is not available here; scheduled notifications stay off.';
end $sweep$;

commit;
