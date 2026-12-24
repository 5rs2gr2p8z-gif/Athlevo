-- Undo 20261224000200_business_crm.sql. Leads and their notes are lost: export them first.
-- Coaching periods recorded while linking a lead stay in Coach Studio.
begin;
drop function if exists public.athlevo_biz_link_lead(uuid, uuid, uuid, boolean, text, text, date, date);
drop function if exists public.athlevo_biz_lead_matches();
drop table if exists public.biz_lead_events;
drop table if exists public.biz_leads;
drop function if exists public.athlevo_biz_lead_guard();
commit;
