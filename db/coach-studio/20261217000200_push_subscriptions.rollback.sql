-- Rollback of 20261217000200_push_subscriptions.sql. Removes only the subscriptions table.
-- Devices simply stop receiving notifications; nothing else changes.
begin;
drop table if exists public.push_subscriptions;
commit;
