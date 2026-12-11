-- Phase 0 · D1 · Stop silently dropping analytics events.
-- Live check (2026-12-10): activation_events only accepts the 20 event names of
-- the July 21 migration. The app's event registry (js/analyticsRegistry.js) now
-- defines 151 events, and three later migrations that widened the list were never
-- applied. Since July 25 the database has rejected almost every event, and the
-- app ignores the error by design, so funnel data is missing.
--
-- Fix: replace the hard-coded name list with a format rule. The registry stays
-- the single source of truth for which events exist (it already strips any
-- property not allowed for an event), and new events no longer need a migration.
-- All 280 existing rows satisfy the new rule. Rollback restores the old list.

begin;
alter table public.activation_events
  drop constraint if exists activation_events_event_name_check;
alter table public.activation_events
  add constraint activation_events_event_name_check
  check (event_name ~ '^[a-z][a-z0-9_]{1,63}$') not valid;
alter table public.activation_events
  validate constraint activation_events_event_name_check;
commit;

-- Check: select pg_get_constraintdef(oid) from pg_constraint
--        where conname = 'activation_events_event_name_check';
