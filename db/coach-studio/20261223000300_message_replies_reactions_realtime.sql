-- ═══════════════════════════════════════════════════════════════════════════
--  Coach Studio · messaging: replies, reactions, a fast inbox and live updates
--
--  ADDITIVE ONLY. Apply after 20261217000100_coach_messaging.sql. Safe to run twice.
--  Rollback: 20261223000300_message_replies_reactions_realtime.rollback.sql
--  The app works before this is applied: replies and reactions stay hidden, the inbox uses the
--  slower read and new messages arrive by polling.
--
--  What it adds to public.coach_messages:
--    reply_to          the message being answered. A foreign key over (id, coach, athlete) makes the
--                      database refuse a reply that points into any other conversation.
--    coach_reaction    one reaction per person, like other messengers. A conversation has exactly
--    athlete_reaction  two people, so two columns are enough.
--  coach_studio_inbox()  the newest message and unread count of every conversation, one row each.
--    Server only. (The old read pulled raw messages and could miss quiet conversations once a coach
--    had more messages than one database page.)
--  Live updates: after a message, a read receipt or a reaction, both people's private channel gets a
--    note saying WHICH conversation changed. It never contains message text; the app then asks the
--    server, which checks the assignment as always. Each person can listen to their own channel only.
--    If live updates are unavailable, saving a message is never affected.
-- ═══════════════════════════════════════════════════════════════════════════
begin;

alter table public.coach_messages
  add column if not exists reply_to uuid,
  add column if not exists coach_reaction text,
  add column if not exists athlete_reaction text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'coach_messages_reactions_valid') then
    alter table public.coach_messages add constraint coach_messages_reactions_valid check (
      (coach_reaction is null or coach_reaction in ('👍', '❤️', '🔥', '💪', '😂', '🙏')) and
      (athlete_reaction is null or athlete_reaction in ('👍', '❤️', '🔥', '💪', '😂', '🙏')));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'coach_messages_id_thread_key') then
    alter table public.coach_messages add constraint coach_messages_id_thread_key unique (id, coach_id, athlete_id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'coach_messages_reply_same_thread') then
    alter table public.coach_messages add constraint coach_messages_reply_same_thread
      foreign key (reply_to, coach_id, athlete_id) references public.coach_messages (id, coach_id, athlete_id)
      on delete set null (reply_to);
  end if;
end $$;

create index if not exists coach_messages_reply_to_idx on public.coach_messages (reply_to) where reply_to is not null;

create or replace function public.coach_studio_inbox(p_coach uuid default null)
returns table (coach_id uuid, athlete_id uuid, body text, sender_role text, created_at timestamptz, unread bigint, coach_name text, athlete_name text)
language sql
stable
set search_path = ''
as $$
  with latest as (
    select distinct on (m.coach_id, m.athlete_id) m.coach_id, m.athlete_id, left(m.body, 400) as body, m.sender_role, m.created_at
    from public.coach_messages m
    where p_coach is null or m.coach_id = p_coach
    order by m.coach_id, m.athlete_id, m.created_at desc, m.id desc
  ), waiting as (
    select m.coach_id, m.athlete_id, count(*) as n
    from public.coach_messages m
    where m.read_at is null and m.sender_role = 'athlete' and (p_coach is null or m.coach_id = p_coach)
    group by m.coach_id, m.athlete_id
  )
  select l.coach_id, l.athlete_id, l.body, l.sender_role, l.created_at, coalesce(w.n, 0), c.full_name, a.full_name
  from latest l
  left join waiting w on w.coach_id = l.coach_id and w.athlete_id = l.athlete_id
  left join public.profiles c on c.id = l.coach_id
  left join public.profiles a on a.id = l.athlete_id
  order by l.created_at desc;
$$;
revoke all on function public.coach_studio_inbox(uuid) from public, anon, authenticated;
grant execute on function public.coach_studio_inbox(uuid) to service_role;

-- One note per conversation per statement (marking 30 messages read is one note, not 30).
create or replace function public.coach_messages_announce()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare r record; note jsonb;
begin
  begin
    if tg_op = 'INSERT' then
      for r in select n.coach_id, n.athlete_id, min(n.sender_role) as who, (array_agg(n.id))[1] as id from changed n group by 1, 2 loop
        note := jsonb_build_object('kind', 'message', 'by', r.who, 'id', r.id, 'coach_id', r.coach_id, 'athlete_id', r.athlete_id);
        perform realtime.send(note, 'changed', 'coach-messages:' || r.coach_id::text, true);
        perform realtime.send(note, 'changed', 'coach-messages:' || r.athlete_id::text, true);
      end loop;
    else
      for r in
        select distinct x.coach_id, x.athlete_id, x.kind, x.who from (
          select n.coach_id, n.athlete_id, 'read' as kind, case n.sender_role when 'athlete' then 'coach' else 'athlete' end as who
            from changed n join previous o on o.id = n.id where n.read_at is distinct from o.read_at
          union all
          select n.coach_id, n.athlete_id, 'reaction', 'coach' from changed n join previous o on o.id = n.id where n.coach_reaction is distinct from o.coach_reaction
          union all
          select n.coach_id, n.athlete_id, 'reaction', 'athlete' from changed n join previous o on o.id = n.id where n.athlete_reaction is distinct from o.athlete_reaction
        ) x
      loop
        note := jsonb_build_object('kind', r.kind, 'by', r.who, 'coach_id', r.coach_id, 'athlete_id', r.athlete_id);
        perform realtime.send(note, 'changed', 'coach-messages:' || r.coach_id::text, true);
        perform realtime.send(note, 'changed', 'coach-messages:' || r.athlete_id::text, true);
      end loop;
    end if;
  exception when others then
    null; -- live updates are a convenience: the message itself is always saved
  end;
  return null;
end;
$$;
revoke all on function public.coach_messages_announce() from public, anon, authenticated;

drop trigger if exists coach_messages_announce_insert on public.coach_messages;
create trigger coach_messages_announce_insert after insert on public.coach_messages
  referencing new table as changed for each statement execute function public.coach_messages_announce();
drop trigger if exists coach_messages_announce_update on public.coach_messages;
create trigger coach_messages_announce_update after update on public.coach_messages
  referencing old table as previous new table as changed for each statement execute function public.coach_messages_announce();

-- Listening: your own channel only. No insert policy, so nobody can send into a channel.
do $$
begin
  if to_regclass('realtime.messages') is not null then
    drop policy if exists "coach messages: own channel" on realtime.messages;
    create policy "coach messages: own channel" on realtime.messages for select to authenticated
      using (extension = 'broadcast' and (select realtime.topic()) = 'coach-messages:' || (select auth.uid())::text);
  end if;
end $$;

commit;
