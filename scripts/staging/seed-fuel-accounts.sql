-- Two synthetic Fuel testers. STAGING ONLY (qozxrczcnicegqcvsgyl). Never run against production. Safe to re-run.
-- fuel.a is in the pilot; fuel.b is not. Neither has coaching or any payment record.
do $$ begin
  if exists (select 1 from public.profiles where email not like '%@athlevo-staging.test' limit 1) then
    raise exception 'refusing: this database holds non-staging accounts';
  end if;
end $$;
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
select '00000000-0000-0000-0000-000000000000', i::uuid, 'authenticated', 'authenticated', e, '$2b$10$OxxahqqZnsLNATUPPKkUc..CjiRJbqAIAvcpIZURf0aHZEGu44HWy', now(), '{"provider":"email","providers":["email"]}', jsonb_build_object('full_name', n), now(), now(), '', '', '', ''
from (values ('5f000000-0000-4000-8000-000000000001', 'fuel.a@athlevo-staging.test', 'Fuel Tester A (staging)'),
             ('5f000000-0000-4000-8000-000000000002', 'fuel.b@athlevo-staging.test', 'Fuel Tester B (staging)')) v(i, e, n)
on conflict (id) do update set encrypted_password = excluded.encrypted_password, updated_at = now();
insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
select id, id, id::text, 'email', jsonb_build_object('sub', id::text, 'email', email, 'email_verified', true), now(), now(), now()
from auth.users where email in ('fuel.a@athlevo-staging.test', 'fuel.b@athlevo-staging.test')
on conflict (provider_id, provider) do nothing;
update public.profiles set role = 'athlete', full_name = case when email like 'fuel.a%' then 'Fuel Tester A (staging)' else 'Fuel Tester B (staging)' end,
  onboarding_complete = true, onboarding_step = 99, goal = 'Run a strong half marathon', training_days = 4, primary_sport = 'running', age = 30
where email in ('fuel.a@athlevo-staging.test', 'fuel.b@athlevo-staging.test');
insert into public.fuel_entitlements (user_id, source, note)
select id, 'pilot', 'Fuel staging test' from auth.users u where email = 'fuel.a@athlevo-staging.test'
and not exists (select 1 from public.fuel_entitlements f where f.user_id = u.id and f.source = 'pilot' and f.revoked_at is null);
