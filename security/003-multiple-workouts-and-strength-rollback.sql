-- Rollback for Package F. Refuses to run if any athlete already has more than one workout on a
-- day (or a strength programme), because going back to "one per day" would lose coaching data.
-- Move or remove those workouts first, then run this.

begin;

do $$
begin
  if exists (select 1 from public.training_sessions where slot > 0) then
    raise exception 'Rollback blocked: % workouts use a second slot on a day. Move or delete them first.',
      (select count(*) from public.training_sessions where slot > 0);
  end if;
  if exists (select 1 from public.training_sessions where strength is not null) then
    raise exception 'Rollback blocked: % workouts carry a strength programme. Export them first.',
      (select count(*) from public.training_sessions where strength is not null);
  end if;
  if exists (select 1 from public.coach_workout_library where strength is not null) then
    raise exception 'Rollback blocked: saved library workouts carry strength programmes. Export them first.';
  end if;
  if exists (select 1 from public.workout_execution_records where actual_performance is not null) then
    raise exception 'Rollback blocked: logged strength performance exists. Export it first.';
  end if;
end $$;

alter table public.training_sessions
  add constraint training_sessions_user_id_session_date_key unique (user_id, session_date);
alter table public.training_sessions drop constraint if exists training_sessions_user_date_slot_key;
alter table public.training_sessions drop constraint if exists training_sessions_slot_check;
alter table public.training_sessions drop constraint if exists training_sessions_strength_object_check;
alter table public.training_sessions drop column if exists strength;
alter table public.training_sessions drop column if exists slot;
alter table public.coach_workout_library drop column if exists strength;
alter table public.coach_workout_library alter column structure set not null;
alter table public.workout_execution_records drop column if exists actual_performance;

commit;
