-- Undo 20261224000300_business_expenses.sql. Recorded expenses are lost: export them first.
begin;
drop table if exists public.biz_expenses;
commit;
