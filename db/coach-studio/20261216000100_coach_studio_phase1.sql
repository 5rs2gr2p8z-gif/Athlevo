-- Athlevo Coach Studio · Phase 1 (additive only)
--
-- Adds the operational records Coach Studio needs that no existing table holds:
--   coaching_enrollments            coaching tier, billing period and renewal state per period
--   coach_studio_actions            the priority action queue (one row per detected event)
--   coach_studio_action_events      append-only history of every action change
--   coach_studio_checkins           scheduled / completed personal check-ins and follow-ups
--   coach_studio_onboarding         first-seven-days milestones confirmed by a coach
--   coach_studio_settings           configurable attention thresholds
--   coach_studio_audit_log          audit trail for sensitive administrative changes
--
-- Nothing existing is altered, dropped or rewritten. Existing athlete accounts,
-- subscriptions, payments, training plans, notes and messages are only READ by Coach Studio.
--
-- Security model (same as coach_notes / coach_messages / plan_signups):
--   RLS is ON for every table and there are NO policies for anon or authenticated, and
--   table privileges are revoked from both. The browser can never read or write these rows.
--   Only the server (service role) touches them, after it has verified the caller's JWT, their
--   role from profiles.role, and (for coaches) an active coach_athlete_assignments row.
--
-- Safe to re-run. Rollback: 20261216000100_coach_studio_phase1.rollback.sql

begin;

-- ─── 1. Coaching enrollments ─────────────────────────────────────────────────
create table if not exists public.coaching_enrollments (
  id                  uuid primary key default gen_random_uuid(),
  athlete_id          uuid not null references auth.users (id) on delete cascade,
  -- The coaching tier delivered (js/offerCatalog.js). It is never the price: what this athlete
  -- pays, and any earlier or discontinued arrangement they keep, are recorded separately below.
  tier                text not null
                        check (tier in ('plan', 'guided', 'performance')),
  billing_period      text not null
                        check (billing_period in ('monthly', 'quarterly', 'other')),
  -- Price actually agreed for THIS athlete for this period (minor units). Legacy arrangements are
  -- recorded as they are; nothing here changes what an athlete pays or what they can use.
  price_cents         integer check (price_cents is null or price_cents >= 0),
  currency            text not null default 'PHP',
  is_legacy_pricing   boolean not null default false,
  -- Which legacy arrangement this is (a catalog key such as 'guided_2997' or 'vip_7998', or a short
  -- description), and what it includes that today's tier does not. Never changed automatically.
  legacy_arrangement  text check (legacy_arrangement is null or char_length(legacy_arrangement) <= 80),
  entitlements_note   text check (entitlements_note is null or char_length(entitlements_note) <= 1000),
  period_start        date not null,
  period_end          date not null,
  status              text not null default 'active'
                        check (status in ('active', 'paused', 'ended')),
  renewal_status      text not null default 'upcoming'
                        check (renewal_status in (
                          'upcoming', 'progress_review_completed', 'renewal_discussed',
                          'awaiting_payment', 'renewed', 'not_renewing', 'paused')),
  non_renewal_reason  text
                        check (non_renewal_reason is null or non_renewal_reason in (
                          'financial', 'injury', 'schedule', 'lack_of_progress',
                          'dissatisfaction', 'goal_completed', 'temporary_break',
                          'other', 'not_provided')),
  non_renewal_note    text check (non_renewal_note is null or char_length(non_renewal_note) <= 2000),
  previous_enrollment_id uuid references public.coaching_enrollments (id) on delete set null,
  source              text not null default 'manual'
                        check (source in ('manual', 'plan_signup', 'migration')),
  source_ref          text,
  created_by          uuid references auth.users (id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint coaching_enrollments_period_order check (period_end >= period_start),
  constraint coaching_enrollments_reason_only_when_not_renewing
    check (non_renewal_reason is null or renewal_status = 'not_renewing')
);

create index if not exists coaching_enrollments_athlete_idx
  on public.coaching_enrollments (athlete_id, period_end desc);
create index if not exists coaching_enrollments_period_end_idx
  on public.coaching_enrollments (period_end);
-- A payment can create at most one enrollment.
create unique index if not exists coaching_enrollments_source_ref_uidx
  on public.coaching_enrollments (source, source_ref) where source_ref is not null;

-- ─── 2. Priority actions ─────────────────────────────────────────────────────
create table if not exists public.coach_studio_actions (
  id                  uuid primary key default gen_random_uuid(),
  athlete_id          uuid not null references auth.users (id) on delete cascade,
  -- Deterministic key built from the rule and the event that triggered it
  -- (e.g. "pain:<athlete>:readiness:2026-12-15"). The unique index is what makes duplicate
  -- alerts impossible, even if two coaches open the dashboard at the same moment.
  dedupe_key          text not null,
  rule_key            text not null check (char_length(rule_key) between 1 and 60),
  priority            text not null check (priority in ('urgent', 'high', 'medium', 'low')),
  attention_level     text not null check (attention_level in ('red', 'amber', 'info', 'positive')),
  reason              text not null check (char_length(reason) between 1 and 500),
  recommended_action  text check (recommended_action is null or char_length(recommended_action) <= 500),
  evidence            jsonb not null default '{}'::jsonb,
  detected_at         timestamptz not null default now(),
  event_date          date,
  status              text not null default 'open'
                        check (status in ('open', 'in_progress', 'snoozed', 'resolved')),
  assigned_to         uuid references auth.users (id) on delete set null,
  follow_up_on        date,
  resolved_at         timestamptz,
  resolved_by         uuid references auth.users (id) on delete set null,
  resolution          text check (resolution is null or resolution in (
                        'handled', 'no_action_needed', 'condition_cleared', 'escalated', 'duplicate')),
  resolution_note     text check (resolution_note is null or char_length(resolution_note) <= 2000),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint coach_studio_actions_resolved_consistent
    check ((status = 'resolved') = (resolved_at is not null))
);

create unique index if not exists coach_studio_actions_dedupe_uidx
  on public.coach_studio_actions (dedupe_key);
create index if not exists coach_studio_actions_open_idx
  on public.coach_studio_actions (status, priority, detected_at desc);
create index if not exists coach_studio_actions_athlete_idx
  on public.coach_studio_actions (athlete_id, detected_at desc);

create table if not exists public.coach_studio_action_events (
  id          uuid primary key default gen_random_uuid(),
  action_id   uuid not null references public.coach_studio_actions (id) on delete cascade,
  athlete_id  uuid not null references auth.users (id) on delete cascade,
  actor_id    uuid references auth.users (id) on delete set null, -- null = the system
  event_type  text not null check (event_type in (
                'created', 'status_changed', 'note_added', 'assigned', 'follow_up_scheduled',
                'resolved', 'reopened', 'condition_cleared', 'check_in_recorded')),
  from_status text,
  to_status   text,
  note        text check (note is null or char_length(note) <= 2000),
  created_at  timestamptz not null default now()
);

create index if not exists coach_studio_action_events_action_idx
  on public.coach_studio_action_events (action_id, created_at);

-- ─── 3. Check-ins and follow-ups ─────────────────────────────────────────────
create table if not exists public.coach_studio_checkins (
  id              uuid primary key default gen_random_uuid(),
  athlete_id      uuid not null references auth.users (id) on delete cascade,
  coach_id        uuid references auth.users (id) on delete set null, -- who owns it
  created_by      uuid references auth.users (id) on delete set null,
  kind            text not null default 'check_in' check (kind in ('check_in', 'follow_up')),
  reason          text not null check (reason in (
                    'new_athlete', 'training_inconsistency', 'fatigue', 'discomfort',
                    'schedule_challenges', 'race_preparation', 'post_race_recovery',
                    'personal_record', 'motivation', 'renewal', 'routine', 'commitment', 'other')),
  status          text not null default 'scheduled'
                    check (status in ('scheduled', 'completed', 'cancelled')),
  due_on          date,
  completed_at    timestamptz,
  channel         text check (channel is null or channel in ('message', 'call', 'video', 'in_person', 'other')),
  summary         text check (summary is null or char_length(summary) <= 4000),
  internal_note   text check (internal_note is null or char_length(internal_note) <= 4000),
  athlete_concern text check (athlete_concern is null or char_length(athlete_concern) <= 2000),
  concern_level   text not null default 'none'
                    check (concern_level in ('none', 'minor', 'serious')),
  concern_resolved_at timestamptz,
  -- Prepared for future AI-assisted drafting. A draft is only ever text for the coach to edit and
  -- send personally; nothing in Coach Studio sends messages on a coach's behalf.
  draft_message   text check (draft_message is null or char_length(draft_message) <= 4000),
  draft_source    text check (draft_source is null or draft_source in ('coach', 'template', 'ai')),
  action_id       uuid references public.coach_studio_actions (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint coach_studio_checkins_completed_consistent
    check ((status = 'completed') = (completed_at is not null))
);

create index if not exists coach_studio_checkins_athlete_idx
  on public.coach_studio_checkins (athlete_id, created_at desc);
create index if not exists coach_studio_checkins_due_idx
  on public.coach_studio_checkins (status, due_on);

-- ─── 4. Onboarding milestones confirmed by a coach ───────────────────────────
-- Milestones the system can see in existing data (account, profile, goals, coach, plan, first
-- workout, reviewed feedback) are derived at read time and never copied here.
create table if not exists public.coach_studio_onboarding (
  id            uuid primary key default gen_random_uuid(),
  athlete_id    uuid not null references auth.users (id) on delete cascade,
  milestone_key text not null check (milestone_key in (
                  'account_created', 'subscription_confirmed', 'profile_completed',
                  'goals_submitted', 'coach_assigned', 'plan_delivered', 'welcome_completed',
                  'first_workout_completed', 'feedback_reviewed', 'first_week_checkin')),
  completed_at  timestamptz not null default now(),
  completed_by  uuid references auth.users (id) on delete set null,
  note          text check (note is null or char_length(note) <= 1000),
  created_at    timestamptz not null default now(),
  unique (athlete_id, milestone_key)
);

-- ─── 5. Settings (thresholds) ────────────────────────────────────────────────
create table if not exists public.coach_studio_settings (
  key         text primary key check (key ~ '^[a-z][a-z0-9_]{1,60}$'),
  value       jsonb not null,
  updated_by  uuid references auth.users (id) on delete set null,
  updated_at  timestamptz not null default now()
);

-- ─── 6. Audit log ────────────────────────────────────────────────────────────
create table if not exists public.coach_studio_audit_log (
  id          uuid primary key default gen_random_uuid(),
  actor_id    uuid references auth.users (id) on delete set null,
  actor_role  text,
  action      text not null check (char_length(action) between 1 and 80),
  entity      text not null check (char_length(entity) between 1 and 60),
  entity_id   text,
  athlete_id  uuid references auth.users (id) on delete set null,
  details     jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);

create index if not exists coach_studio_audit_log_created_idx
  on public.coach_studio_audit_log (created_at desc);

-- ─── 7. updated_at maintenance (own function; does not touch existing ones) ──
create or replace function public.coach_studio_touch_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function public.coach_studio_touch_updated_at() from public;

do $$
declare
  t text;
begin
  foreach t in array array['coaching_enrollments', 'coach_studio_actions', 'coach_studio_checkins'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_touch', t);
    execute format(
      'create trigger %I before update on public.%I for each row execute function public.coach_studio_touch_updated_at()',
      t || '_touch', t);
  end loop;
end $$;

-- ─── 8. Lock down: server only ───────────────────────────────────────────────
do $$
declare
  t text;
begin
  foreach t in array array[
    'coaching_enrollments', 'coach_studio_actions', 'coach_studio_action_events',
    'coach_studio_checkins', 'coach_studio_onboarding', 'coach_studio_settings',
    'coach_studio_audit_log'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
  end loop;
end $$;

-- The audit log is append-only even for the server: no updates or deletes through the API.
revoke update, delete on table public.coach_studio_audit_log from service_role;
revoke update, delete on table public.coach_studio_action_events from service_role;

commit;
