-- Rollback for 20261224000100_business_phase1.sql
-- Removes ONLY the Business workspace tables and functions. Coach Studio, billing, payments and client
-- records are untouched.
-- WARNING: this deletes imported payments, periods and advertising spend. Export them first.
begin;
drop table if exists public.biz_ledger;
drop table if exists public.biz_periods;
drop table if exists public.biz_ad_spend;
drop table if exists public.biz_ad_campaigns;
drop table if exists public.biz_imports;
drop table if exists public.biz_sync_runs;
drop table if exists public.biz_audit_log;
drop function if exists public.athlevo_biz_import(text, text, text, uuid, jsonb, integer);
drop function if exists public.athlevo_biz_undo_import(uuid, uuid);
drop function if exists public.athlevo_biz_mirror_periods();
drop function if exists public.athlevo_biz_link_client(text, uuid);
drop function if exists public.athlevo_biz_decide_campaigns(jsonb, uuid);
drop function if exists public.athlevo_biz_guard();
drop function if exists public.athlevo_biz_imports_guard();
commit;
