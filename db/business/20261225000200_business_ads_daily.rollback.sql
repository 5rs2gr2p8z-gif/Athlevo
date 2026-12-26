-- Removes the copy of Meta's daily figures. Costs in biz_ad_spend were never changed and count again.
begin;
drop function if exists public.athlevo_biz_store_ads(text, date, date, text, jsonb, jsonb);
drop table if exists public.biz_ad_daily;
drop table if exists public.biz_ad_accounts;
commit;
