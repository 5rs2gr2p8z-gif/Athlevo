-- Rollback for 20261216000100_coach_studio_phase1.sql
-- Removes ONLY the Coach Studio tables and function added by that migration. Existing tables
-- (profiles, subscriptions, payments, plans, sessions, notes, messages, assignments) are untouched.
-- WARNING: this deletes Coach Studio records (actions, check-ins, enrollments, audit log).
-- Export them first if they matter.
begin;
drop table if exists public.coach_studio_action_events;
drop table if exists public.coach_studio_checkins;
drop table if exists public.coach_studio_actions;
drop table if exists public.coach_studio_onboarding;
drop table if exists public.coach_studio_settings;
drop table if exists public.coach_studio_audit_log;
drop table if exists public.coaching_enrollments;
drop function if exists public.coach_studio_touch_updated_at();
commit;
