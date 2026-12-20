-- Rollback of 20261221000100_native_push_tokens.sql. Phones stop getting app notifications.
begin;
drop table if exists public.native_push_tokens;
commit;
