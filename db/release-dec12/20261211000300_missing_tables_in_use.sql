-- Phase 0 · D2 · Create the missing objects that live code already uses.
-- Each block is copied from the repo migration that was never applied, and is
-- additive (create ... if not exists). No existing table or row is changed.
--
--   notification_preferences  used by js/notifications.js (reminder settings are
--                             currently not saved for anyone)
--   athlete_metrics           read by the coach athlete view
--                             (api/providers/index.js loadAthleteBundle)
--   activities indexes        speed up per-user activity reads (3,935 rows today)
--
-- NOT included, pending Dean's decision (features may be retired):
--   webinar_registrations, virtual_run_registrations, virtual_run_waitlist,
--   pace_feedback (no code uses it), training_sessions.structured_segments
--   (superseded by training_sessions.structure, which is live).


-- ===== from 2026-09-15_notification_preferences.sql =====
-- Athlevo — Phase 1 notification preferences (local training reminders only).
-- Run this MANUALLY in Supabase BEFORE deploying the matching client code.
-- Nothing here runs automatically.
--
-- Scope: Phase 1 ships native on-device local scheduling only (no server
-- push, no device tokens, no delivery log — those are Phase 2). This table
-- is deliberately the ONLY new table Phase 1 needs: one row per athlete
-- holding the toggles and reminder time that js/notifications.js reads to
-- decide what to schedule on-device. A dedicated table (rather than adding
-- columns to `profiles`) matches the existing convention of one small,
-- purpose-scoped, RLS-owned table per feature area (see coach_notes,
-- coach_action_proposals) instead of widening the already-large profiles
-- table with a feature that may grow its own columns in Phase 2.

create table if not exists public.notification_preferences (
  user_id uuid primary key
    references auth.users (id) on delete cascade,

  -- Master switch. Starts false: Phase 1 never enables notifications by
  -- itself — only an explicit "Enable reminders" tap (soft-ask accepted +
  -- OS permission granted) or a Settings toggle sets this true.
  notifications_enabled boolean not null default false,

  workout_reminders_enabled  boolean not null default true,
  recovery_reminders_enabled boolean not null default true,

  -- Local time-of-day the reminder fires, evening before the training day
  -- (default 7:00 PM). Stored as text "HH:MM" (24h) — simple, and avoids
  -- timezone ambiguity that a `time` column's display can introduce.
  reminder_time_local text not null default '19:00'
    check (reminder_time_local ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),

  -- IANA timezone captured from the device at the time preferences were
  -- last saved. Used only to interpret reminder_time_local; not a user-
  -- facing setting in Phase 1.
  timezone text not null default 'Asia/Manila',

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists notification_preferences_updated_idx
  on public.notification_preferences (updated_at desc);

alter table public.notification_preferences enable row level security;

drop policy if exists "Athletes read own notification preferences" on public.notification_preferences;
create policy "Athletes read own notification preferences"
  on public.notification_preferences for select
  using (auth.uid() = user_id);

drop policy if exists "Athletes insert own notification preferences" on public.notification_preferences;
create policy "Athletes insert own notification preferences"
  on public.notification_preferences for insert
  with check (auth.uid() = user_id);

drop policy if exists "Athletes update own notification preferences" on public.notification_preferences;
create policy "Athletes update own notification preferences"
  on public.notification_preferences for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Athletes delete own notification preferences" on public.notification_preferences;
create policy "Athletes delete own notification preferences"
  on public.notification_preferences for delete
  using (auth.uid() = user_id);

-- Deliberately NOT created in Phase 1 (belong to Phase 2 server-push work):
--   notification_devices   (push tokens)
--   notification_schedule  (server-side scheduled sends)
--   notification_log       (delivery/open history)
-- Phase 1's "history" is simply the OS's own pending-notification queue,
-- read via LocalNotifications.getPending() — no server-side log needed
-- when nothing is server-scheduled.

-- ===== from 2026-07-15_athlete_metrics.sql =====
-- Athlevo — athlete_metrics (Phase B Athlete Engine).
-- Run this MANUALLY in Supabase BEFORE deploying the matching code.
-- Nothing here runs automatically. Additive and idempotent (safe to run
-- more than once).
--
-- A single CURRENT snapshot per athlete of the metrics produced by the
-- Athlete Engine (lib/server/athleteEngine.js / js/athleteEngine.js). It
-- is a cache of DERIVED values so every screen and the AI coach can read
-- the same numbers cheaply — it is not an authoritative source. All of it
-- is recomputable from raw data (activities, execution records, confirmed
-- races) at any time, so the model can be improved without a migration.
--
-- One row per user (upsert on user_id). Scores are NULL while a component
-- is still "Building" — a missing quality is never stored as zero.
-- Historical VDOT lives in race_results (each confirmed race is raw VDOT
-- evidence), so no separate history table is introduced here.

create table if not exists public.athlete_metrics (
  user_id uuid primary key
    references auth.users (id) on delete cascade,

  -- Fitness (from the shared VDOT engine)
  current_vdot        numeric(5,1),
  estimated_vo2max    numeric(5,1),

  -- Composite component scores (0–100, or NULL while Building)
  aerobic_score       smallint check (aerobic_score   is null or aerobic_score   between 0 and 100),
  threshold_score     smallint check (threshold_score is null or threshold_score between 0 and 100),
  speed_score         smallint check (speed_score     is null or speed_score     between 0 and 100),
  endurance_score     smallint check (endurance_score is null or endurance_score between 0 and 100),
  fatigue_score       smallint check (fatigue_score   is null or fatigue_score   between 0 and 100),
  fitness_score       smallint check (fitness_score   is null or fitness_score   between 0 and 100),
  athlevo_score       smallint check (athlevo_score   is null or athlevo_score   between 0 and 100),

  -- Volume / consistency
  weekly_training_load integer,
  weekly_distance      numeric(7,1),
  weekly_duration      integer,          -- minutes

  -- Recovery / load model (wearable-free)
  acute_load           integer,
  chronic_load         integer,
  training_monotony    numeric(5,2),
  training_strain      integer,

  last_updated         timestamptz not null default now(),
  created_at           timestamptz not null default now()
);

create index if not exists athlete_metrics_updated_idx
  on public.athlete_metrics (last_updated desc);

alter table public.athlete_metrics enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies
    where schemaname='public' and tablename='athlete_metrics' and cmd='SELECT') then
    create policy "Athletes read own metrics"
      on public.athlete_metrics for select using (auth.uid() = user_id);
  end if;

  if not exists (select 1 from pg_policies
    where schemaname='public' and tablename='athlete_metrics' and cmd='INSERT') then
    create policy "Athletes insert own metrics"
      on public.athlete_metrics for insert with check (auth.uid() = user_id);
  end if;

  if not exists (select 1 from pg_policies
    where schemaname='public' and tablename='athlete_metrics' and cmd='UPDATE') then
    create policy "Athletes update own metrics"
      on public.athlete_metrics for update
      using (auth.uid() = user_id) with check (auth.uid() = user_id);
  end if;

  if not exists (select 1 from pg_policies
    where schemaname='public' and tablename='athlete_metrics' and cmd='DELETE') then
    create policy "Athletes delete own metrics"
      on public.athlete_metrics for delete using (auth.uid() = user_id);
  end if;
end $$;

-- The server (service role) bypasses RLS to recompute and upsert metrics
-- after an import and to read them when building coaching context.

-- ===== production_indexes (activities only; the training_sessions ones duplicate live keys) =====
create index if not exists activities_user_start_idx
  on public.activities (user_id, start_date desc);
create index if not exists activities_user_external_idx
  on public.activities (user_id, source, external_activity_id);
