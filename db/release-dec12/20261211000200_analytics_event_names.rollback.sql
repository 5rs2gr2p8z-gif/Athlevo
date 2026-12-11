-- Rollback: restore the live 2026-07-21 list. NOT VALID so rows saved after the fix stay.
begin;
alter table public.activation_events drop constraint if exists activation_events_event_name_check;
alter table public.activation_events add constraint activation_events_event_name_check
  check (event_name = any (array['account_created','onboarding_completed','strava_connected','first_sync_completed','first_plan_created','first_workout_viewed','first_workout_completed','first_coach_message','app_opened','signup_started','signup_completed','profile_completed','connect_step_viewed','intervals_connected','activities_detected','initial_sync_started','initial_sync_completed','dashboard_opened','sync_failed','no_activities'])) not valid;
commit;
