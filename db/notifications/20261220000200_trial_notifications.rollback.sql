do $$ begin
  if to_regclass('public.coaching_subscriptions') is not null then
    execute 'drop trigger if exists coaching_subscriptions_queue_trial on public.coaching_subscriptions';
  end if;
end $$;
drop function if exists public.athlevo_queue_trial_event();
