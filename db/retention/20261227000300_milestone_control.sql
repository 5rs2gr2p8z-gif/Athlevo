-- Milestones get their own switch, apart from the weekly summary.
-- ADDITIVE ONLY, safe to run twice. Needs 20261227000200_notification_controls.sql. Sends nothing by itself.
-- Anyone who had the combined switch on keeps both; a second run changes nobody's choice.
begin;
do $$ begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'engagement_preferences' and column_name = 'milestones_on') then
    alter table public.engagement_preferences add column milestones_on boolean not null default false;
    update public.engagement_preferences set milestones_on = true where weekly_on;
  end if;
end $$;
commit;
