-- Set FUEL_MODE=off first. Logged meals are kept.
alter table public.fuel_preferences drop column if exists adult_confirmed_at;
drop table if exists public.fuel_entitlements;
