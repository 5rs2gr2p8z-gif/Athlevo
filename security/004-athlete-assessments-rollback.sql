-- Rollback for Package G (Athlete Assessment Report).
-- Drops only the two tables, the guard trigger and its function. Nothing else in the app uses them.
-- WARNING: this deletes every consultation and assessment, including published reports.

begin;
drop trigger if exists athlete_assessments_guard_trg on public.athlete_assessments;
drop function if exists public.athlete_assessments_guard();
drop table if exists public.athlete_assessments;
drop table if exists public.athlete_consultations;
commit;
