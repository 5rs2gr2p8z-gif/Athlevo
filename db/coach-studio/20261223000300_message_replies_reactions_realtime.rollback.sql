-- Rollback for 20261223000300_message_replies_reactions_realtime.sql.
-- Messages, photos and read receipts are untouched. Which message a reply answered, and all
-- reactions, are lost. The app falls back to polling and hides replies and reactions by itself.
begin;
drop trigger if exists coach_messages_announce_insert on public.coach_messages;
drop trigger if exists coach_messages_announce_update on public.coach_messages;
drop function if exists public.coach_messages_announce();
drop function if exists public.coach_studio_inbox(uuid);
do $$ begin
  if to_regclass('realtime.messages') is not null then
    drop policy if exists "coach messages: own channel" on realtime.messages;
  end if;
end $$;
alter table public.coach_messages drop constraint if exists coach_messages_reply_same_thread;
alter table public.coach_messages drop constraint if exists coach_messages_id_thread_key;
alter table public.coach_messages drop constraint if exists coach_messages_reactions_valid;
drop index if exists public.coach_messages_reply_to_idx;
alter table public.coach_messages drop column if exists reply_to, drop column if exists coach_reaction, drop column if exists athlete_reaction;
commit;
