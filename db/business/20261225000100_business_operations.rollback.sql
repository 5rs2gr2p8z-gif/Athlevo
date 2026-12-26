-- Undo 20261225000100_business_operations.sql. Review answers and targets are lost. Payments, periods and
-- advertising already recorded stay, so 'meta' stays an allowed source. Joined names stay joined.
begin;
drop function if exists public.athlevo_biz_merge_clients(text, text);
drop table if exists public.biz_targets;
drop table if exists public.biz_whop_held;
drop table if exists public.biz_reviews;
commit;
