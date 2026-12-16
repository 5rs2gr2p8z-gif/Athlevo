-- Rollback of 20261217000100_coach_messaging.sql. Removes ONLY what it added.
-- Message text is untouched. Photo references (attachments) and read times are dropped; the files
-- themselves stay in the private bucket until removed through the Storage API (Supabase blocks SQL
-- deletes from storage tables). The empty or unused bucket is unreachable without signed links.
begin;
alter table public.coach_messages drop constraint if exists coach_messages_attachments_valid;
drop function if exists public.coach_message_attachments_valid(jsonb, uuid, uuid);
drop index if exists public.coach_messages_unread_idx;
alter table public.coach_messages drop column if exists attachments, drop column if exists read_at;
commit;
