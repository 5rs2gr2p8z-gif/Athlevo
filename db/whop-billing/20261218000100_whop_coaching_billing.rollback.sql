-- Rollback for 20261218000100_whop_coaching_billing.sql
--
-- Removes the Whop coaching billing objects. Existing athletes, subscriptions, payments,
-- manual enrollments and assignments are not touched.
--
-- Whop-sourced enrollments and the coach assignments created for Whop trials are KEPT (they are
-- the athlete's coaching history). Because of that, the widened enrollment source constraint is
-- only narrowed again when no 'whop' enrollment exists.
--
-- Before running on a database where real athletes subscribed through Whop, cancel their Whop
-- memberships first: Whop keeps billing them whether or not these tables exist.

begin;

drop trigger if exists coaching_enrollments_whop_guard on public.coaching_enrollments;
drop function if exists public.athlevo_whop_enrollment_guard();

drop function if exists public.athlevo_claim_trial_reminders(timestamptz, integer, integer);
drop function if exists public.athlevo_whop_event_failed(text, text, text);
drop function if exists public.athlevo_apply_whop_coaching_event(jsonb, timestamptz);
drop function if exists public.athlevo_whop_action(uuid, text, text, text, text, text, text, jsonb, timestamptz);
drop function if exists public.athlevo_whop_sync_entitlement(uuid, timestamptz);
drop function if exists public.athlevo_redeem_trial_invite(text, uuid, text, timestamptz);
drop function if exists public.athlevo_is_legacy_account(uuid);

drop table if exists public.whop_webhook_events;
drop table if exists public.coaching_subscriptions;
drop function if exists public.athlevo_coaching_subscriptions_guard();
drop table if exists public.coaching_trial_invites;
drop table if exists public.athlete_billing_accounts;
drop function if exists public.athlevo_billing_accounts_guard();
drop function if exists public.athlevo_billing_mode(uuid);
drop table if exists public.athlevo_billing_settings;

do $$
begin
  if not exists (select 1 from public.coaching_enrollments where source = 'whop') then
    alter table public.coaching_enrollments drop constraint if exists coaching_enrollments_source_check;
    alter table public.coaching_enrollments add constraint coaching_enrollments_source_check
      check (source in ('manual', 'plan_signup', 'migration'));
  end if;
end $$;

commit;
