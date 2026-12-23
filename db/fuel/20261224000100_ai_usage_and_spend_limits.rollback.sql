-- Removes the AI usage log and its functions. This deletes the recorded cost history.
-- Set FUEL_MODE=off first: Fuel photo analysis refuses to run without this log.
drop function if exists public.ai_usage_summary(integer);
drop function if exists public.ai_usage_settle(uuid, text, bigint, integer, integer, integer, integer);
drop function if exists public.ai_usage_reserve(uuid, text, text, text, text, bigint, jsonb);
drop table if exists public.ai_usage_events;
