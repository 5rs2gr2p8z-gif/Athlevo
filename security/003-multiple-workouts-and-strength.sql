-- Package F (STAGING FIRST): several workouts per athlete per day + strength programming
-- ─────────────────────────────────────────────────────────────────────────────
-- What this does
--   • training_sessions.slot       order of a workout within its day (0 = first). The old rule
--                                  "one row per athlete per date" becomes "one row per athlete,
--                                  date AND slot", so a run and a strength session can share a day.
--   • training_sessions.strength   exercise-level strength programme (JSON, versioned, validated
--                                  by the server): exercises, sets, reps, load, rest, instructions.
--   • coach_workout_library.strength   so strength workouts can be saved and reused (structure may be empty for them).
--   • workout_execution_records.actual_performance   reserved for logging actual sets/reps/load
--                                  later (no app code writes it yet).
--
-- Safe for existing data
--   • Every existing row gets slot 0, so every existing workout stays exactly where it is.
--   • All new columns are nullable or defaulted. Nothing is deleted or rewritten.
--   • The AI planner's upsert keeps working: it now targets (user_id, session_date, slot) with slot 0.
--
-- Run once. Safe to run more than once. Rollback: 003-multiple-workouts-and-strength-rollback.sql

begin;

alter table public.training_sessions
  add column if not exists slot     smallint not null default 0,
  add column if not exists strength jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'training_sessions_slot_check') then
    alter table public.training_sessions
      add constraint training_sessions_slot_check check (slot between 0 and 9);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'training_sessions_strength_object_check') then
    alter table public.training_sessions
      add constraint training_sessions_strength_object_check
      check (strength is null or jsonb_typeof(strength) = 'object');
  end if;
end $$;

-- Swap the uniqueness rule. Add the new key first so the table is never without protection.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'training_sessions_user_date_slot_key') then
    alter table public.training_sessions
      add constraint training_sessions_user_date_slot_key unique (user_id, session_date, slot);
  end if;
  if exists (select 1 from pg_constraint where conname = 'training_sessions_user_id_session_date_key') then
    alter table public.training_sessions drop constraint training_sessions_user_id_session_date_key;
  end if;
end $$;

alter table public.coach_workout_library
  add column if not exists strength jsonb;
-- A saved strength workout has no run structure, so that column may now be empty.
alter table public.coach_workout_library
  alter column structure drop not null;

alter table public.workout_execution_records
  add column if not exists actual_performance jsonb;

commit;
