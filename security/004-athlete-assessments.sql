-- Package G (STAGING FIRST): Athlevo Athlete Assessment Report
-- ─────────────────────────────────────────────────────────────────────────────
-- What this does
--   • athlete_consultations  the coach's structured consultation record for an athlete.
--                            Coach-only. The athlete never reads the raw notes.
--   • athlete_assessments    one row per assessment version. A DRAFT can be edited; once PUBLISHED the
--                            row is frozen by a trigger, so earlier reports (and the baseline) can never change.
--
-- Privacy
--   • Row security is ON for both tables and there are NO client policies: the browser cannot read or
--     write them. Only the server (service role) touches them, after checking that the caller is the
--     athlete's active coach, or an admin assessing their own account. The athlete receives a sanitized
--     copy of the PUBLISHED report through the app API, never the consultation notes or the evidence.
--
-- Safe for existing data
--   • Two new tables only. No existing table is changed. No recurring cost.
--
-- Run once. Safe to run more than once. Rollback: 004-athlete-assessments-rollback.sql

begin;

create table if not exists public.athlete_consultations (
  id             uuid primary key default gen_random_uuid(),
  athlete_id     uuid not null references auth.users (id) on delete cascade,
  coach_id       uuid references auth.users (id) on delete set null,
  consulted_at   date not null default current_date,
  schema_version smallint not null default 1,
  answers        jsonb not null default '{}'::jsonb,
  free_notes     text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create index if not exists athlete_consultations_athlete_idx
  on public.athlete_consultations (athlete_id, consulted_at desc);

create table if not exists public.athlete_assessments (
  id              uuid primary key default gen_random_uuid(),
  athlete_id      uuid not null references auth.users (id) on delete cascade,
  coach_id        uuid references auth.users (id) on delete set null,
  consultation_id uuid references public.athlete_consultations (id) on delete set null,
  status          text not null default 'draft' check (status in ('draft', 'published')),
  version_no      integer check (version_no is null or version_no >= 1),
  is_baseline     boolean not null default false,
  schema_version  smallint not null default 1,
  -- Frozen copy of everything the report was built from (score snapshot, activity summary, consultation answers).
  evidence        jsonb not null default '{}'::jsonb,
  -- The report itself: sections of labelled statements, the score block, the coach message.
  content         jsonb not null default '{}'::jsonb,
  -- Structured fields for the future deterministic training engine (phase, frequency, workload, milestones).
  engine          jsonb not null default '{}'::jsonb,
  -- Progress against the baseline (computed by the server, from version 2).
  progress        jsonb,
  -- How the draft was made: AI model, prompt version, claims the checker rejected.
  generation      jsonb not null default '{}'::jsonb,
  -- Generation cap bookkeeping (3 per athlete per day).
  gen_day         date,
  gen_count       smallint not null default 0,
  published_by    uuid references auth.users (id) on delete set null,
  published_at    timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  check ((status = 'published') = (version_no is not null and published_at is not null))
);

-- One open draft per athlete, one version number per athlete, one baseline per athlete.
create unique index if not exists athlete_assessments_one_draft
  on public.athlete_assessments (athlete_id) where status = 'draft';
create unique index if not exists athlete_assessments_version
  on public.athlete_assessments (athlete_id, version_no) where version_no is not null;
create unique index if not exists athlete_assessments_one_baseline
  on public.athlete_assessments (athlete_id) where is_baseline;
create index if not exists athlete_assessments_athlete_idx
  on public.athlete_assessments (athlete_id, created_at desc);

-- A published assessment can never be edited. (Deleting is blocked for the app roles by privileges;
-- account deletion still works because it cascades from auth.users.)
create or replace function public.athlete_assessments_guard()
returns trigger
language plpgsql
as $$
begin
  if old.status = 'published' then
    raise exception 'Published assessments cannot be changed.' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists athlete_assessments_guard_trg on public.athlete_assessments;
create trigger athlete_assessments_guard_trg
  before update on public.athlete_assessments
  for each row execute function public.athlete_assessments_guard();

alter table public.athlete_consultations enable row level security;
alter table public.athlete_assessments  enable row level security;

-- No client policies on purpose (deny by default). Also remove table privileges from the app roles.
revoke all on public.athlete_consultations from anon, authenticated;
revoke all on public.athlete_assessments  from anon, authenticated;

commit;
