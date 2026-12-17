-- ═══════════════════════════════════════════════════════════════════════════
--  Coach Studio · native coach–athlete messaging (read state + photo attachments)
--
--  ADDITIVE ONLY. Apply after 20261216000100_coach_studio_phase1.sql. Safe to run twice.
--  Rollback: 20261217000100_coach_messaging.rollback.sql
--
--  What it adds to the existing public.coach_messages (2026-08-12_coach_messages.sql):
--    read_at      when the OTHER participant opened the message (null = unread). Set only by the
--                 server when the recipient loads the thread.
--    attachments  up to 4 photos: [{ "path": "<coach id>/<athlete id>/<file>", "type": "image/jpeg",
--                 "bytes": 123456 }]. A database check refuses a path outside the message's own
--                 coach/athlete folder, so one thread can never point at another thread's files.
--  And a PRIVATE storage bucket "coach-messages" (JPEG/PNG/WebP, 5 MB). There are no storage rules
--  for signed-in users: files are uploaded and viewed only through short-lived links the server
--  signs after checking the caller is the athlete, the athlete's assigned coach, or an admin.
--
--  Existing messages: every existing row gets read_at = null and attachments = []. Nothing is
--  deleted or rewritten. Row-level security on coach_messages is unchanged (no browser access;
--  the server re-checks the assignment on every read and send).
-- ═══════════════════════════════════════════════════════════════════════════
begin;

alter table public.coach_messages
  add column if not exists read_at timestamptz,
  add column if not exists attachments jsonb not null default '[]'::jsonb;

create or replace function public.coach_message_attachments_valid(p_attachments jsonb, p_coach uuid, p_athlete uuid)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select jsonb_typeof(p_attachments) = 'array'
     and jsonb_array_length(p_attachments) <= 4
     and not exists (
       select 1 from jsonb_array_elements(p_attachments) a
       where jsonb_typeof(a) <> 'object'
          or coalesce(a->>'path', '') !~ ('^' || p_coach::text || '/' || p_athlete::text || '/[A-Za-z0-9_-]{8,80}\.(jpg|jpeg|png|webp)$')
          or coalesce(a->>'type', '') not in ('image/jpeg', 'image/png', 'image/webp')
     );
$$;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'coach_messages_attachments_valid') then
    alter table public.coach_messages
      add constraint coach_messages_attachments_valid
      check (public.coach_message_attachments_valid(attachments, coach_id, athlete_id));
  end if;
end $$;

-- Unread lookups: "messages to this athlete/coach that nobody has opened yet".
create index if not exists coach_messages_unread_idx
  on public.coach_messages (coach_id, athlete_id, sender_role)
  where read_at is null;

-- Private bucket for message photos. No storage.objects policies are created on purpose.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('coach-messages', 'coach-messages', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

commit;
