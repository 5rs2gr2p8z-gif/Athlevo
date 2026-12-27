-- Undoes the separate milestone switch. Loses only that choice.
begin;
alter table public.engagement_preferences drop column if exists milestones_on;
commit;
