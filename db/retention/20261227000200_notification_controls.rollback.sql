-- Undoes the separate notification controls. Loses only those choices and any held message notice, never a message.
begin;
drop table if exists public.message_push_held;
delete from public.engagement_notifications where kind in ('workout', 'milestone');
alter table public.engagement_notifications drop constraint if exists engagement_notifications_kind_check;
alter table public.engagement_notifications add constraint engagement_notifications_kind_check check (kind in ('motivation', 'checkin', 'weekly', 'review'));
alter table public.engagement_preferences drop column if exists messages_on, drop column if exists workout_on;
commit;
