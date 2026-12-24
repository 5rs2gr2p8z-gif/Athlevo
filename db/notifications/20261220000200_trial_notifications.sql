-- ═══════════════════════════════════════════════════════════════════════════
--  Optional: "New free trial" notifications for founders and the trial's coach.
--
--  Kept apart from the Whop billing release on purpose. It only adds a trigger on
--  coaching_subscriptions, and only when that table exists; otherwise it does nothing.
--  It never changes a subscription. Safe to run twice, before or after the billing release.
--  Needs 20261220000100_notifications.sql. Rollback: 20261220000200_trial_notifications.rollback.sql
-- ═══════════════════════════════════════════════════════════════════════════
create or replace function public.athlevo_queue_trial_event()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'trialing' and (tg_op = 'INSERT' or old.status is distinct from 'trialing') then
    insert into public.notification_events (kind, athlete_id, coach_id, ref, dedupe_key)
      values ('trial_started', new.athlete_id, new.coach_id, new.tier, 'trial:' || new.id)
      on conflict (dedupe_key) do nothing;
  end if;
  return null;
exception when others then
  return null; -- billing writes must never fail because of a notification
end $$;
revoke all on function public.athlevo_queue_trial_event() from public, anon, authenticated;

do $$
begin
  if to_regclass('public.coaching_subscriptions') is null then
    raise notice 'coaching_subscriptions does not exist yet; run this file again after the billing release.';
    return;
  end if;
  execute 'drop trigger if exists coaching_subscriptions_queue_trial on public.coaching_subscriptions';
  execute 'create trigger coaching_subscriptions_queue_trial after insert or update of status on public.coaching_subscriptions
           for each row execute function public.athlevo_queue_trial_event()';
end $$;
