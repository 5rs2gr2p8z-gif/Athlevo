-- AI usage log and spending limits, shared by every Athlevo app and feature.
-- Applied to STAGING on 2026-12-24. NOT applied to production: that needs Dean's approval.
-- Rollback: 20261224000100_ai_usage_and_spend_limits.rollback.sql
--
-- One row per AI call. The server reserves an estimated cost before calling the provider and
-- replaces it with the real cost afterwards, so calls running at the same moment cannot jointly
-- pass a limit. A call that never reports back keeps its estimate (the cautious reading).
-- Stored: who, which app and feature, model, token counts, cost, time taken.
-- Never stored: prompts, photos, notes, answers or nutrition values.
-- Amounts are millionths of a US dollar. Days and months are Philippine calendar days and months.

create table if not exists public.ai_usage_events (
  id                  uuid primary key default gen_random_uuid(),
  created_at          timestamptz not null default now(),
  settled_at          timestamptz,
  -- Kept without the person when an account is deleted, so past cost totals stay true.
  user_id             uuid references auth.users (id) on delete set null,
  app                 text not null check (char_length(app) between 1 and 40),
  feature             text not null check (char_length(feature) between 1 and 60),
  provider            text not null check (char_length(provider) between 1 and 40),
  model               text not null check (char_length(model) between 1 and 80),
  status              text not null default 'reserved' check (status in ('reserved', 'ok', 'failed')),
  cost_micros         bigint not null check (cost_micros >= 0),
  input_tokens        integer not null default 0 check (input_tokens >= 0),
  cached_input_tokens integer not null default 0 check (cached_input_tokens >= 0),
  output_tokens       integer not null default 0 check (output_tokens >= 0),
  latency_ms          integer check (latency_ms is null or latency_ms >= 0)
);
create index if not exists ai_usage_events_created_idx on public.ai_usage_events (created_at);
create index if not exists ai_usage_events_user_idx on public.ai_usage_events (user_id, created_at);

alter table public.ai_usage_events enable row level security;
revoke all on public.ai_usage_events from anon, authenticated;
grant select, insert, update on public.ai_usage_events to service_role;

-- p_limits keys (all optional): global_day, global_month, feature_day, feature_month, user_day, user_month.
create or replace function public.ai_usage_reserve(
  p_user_id uuid, p_app text, p_feature text, p_provider text, p_model text,
  p_estimate_micros bigint, p_limits jsonb default '{}'::jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_month timestamptz := date_trunc('month', now() at time zone 'Asia/Manila') at time zone 'Asia/Manila';
  v_day   timestamptz := date_trunc('day', now() at time zone 'Asia/Manila') at time zone 'Asia/Manila';
  v_spent jsonb;
  v_key   text;
  v_id    uuid;
begin
  if p_estimate_micros is null or p_estimate_micros < 0 then
    raise exception 'invalid estimate' using errcode = '22023';
  end if;
  -- One reservation at a time, so two calls cannot both take the last of a limit.
  perform pg_advisory_xact_lock(hashtext('ai_usage_reserve'));
  select jsonb_build_object(
    'global_month',  coalesce(sum(cost_micros), 0),
    'global_day',    coalesce(sum(cost_micros) filter (where created_at >= v_day), 0),
    'feature_month', coalesce(sum(cost_micros) filter (where feature = p_feature), 0),
    'feature_day',   coalesce(sum(cost_micros) filter (where feature = p_feature and created_at >= v_day), 0),
    'user_month',    coalesce(sum(cost_micros) filter (where user_id = p_user_id), 0),
    'user_day',      coalesce(sum(cost_micros) filter (where user_id = p_user_id and created_at >= v_day), 0)
  ) into v_spent from public.ai_usage_events where created_at >= v_month;

  foreach v_key in array array['global_day', 'global_month', 'feature_day', 'feature_month', 'user_day', 'user_month'] loop
    if (v_key not like 'user%' or p_user_id is not null)
       and jsonb_typeof(p_limits -> v_key) = 'number'
       and (v_spent ->> v_key)::bigint + p_estimate_micros > (p_limits ->> v_key)::bigint then
      return jsonb_build_object('allowed', false, 'blocked_by', v_key, 'spent', v_spent);
    end if;
  end loop;

  insert into public.ai_usage_events (user_id, app, feature, provider, model, cost_micros)
  values (p_user_id, p_app, p_feature, p_provider, p_model, p_estimate_micros)
  returning id into v_id;
  return jsonb_build_object('allowed', true, 'id', v_id, 'spent', v_spent);
end;
$$;

create or replace function public.ai_usage_settle(
  p_id uuid, p_status text, p_cost_micros bigint,
  p_input_tokens integer, p_cached_input_tokens integer, p_output_tokens integer, p_latency_ms integer
) returns boolean
language sql
security definer
set search_path = public
as $$
  with done as (
    update public.ai_usage_events
       set status = p_status, cost_micros = p_cost_micros, input_tokens = p_input_tokens,
           cached_input_tokens = p_cached_input_tokens, output_tokens = p_output_tokens,
           latency_ms = p_latency_ms, settled_at = now()
     where id = p_id and status = 'reserved'
    returning 1
  ) select exists (select 1 from done);
$$;

-- Totals for the staff cost report. No athlete is named; max_user_micros shows the heaviest single account.
create or replace function public.ai_usage_summary(p_days integer default 30)
returns table (
  day date, app text, feature text, provider text, model text,
  calls bigint, failed bigint, users bigint, input_tokens bigint, cached_input_tokens bigint,
  output_tokens bigint, cost_micros bigint, max_user_micros bigint, avg_latency_ms integer
)
language sql
stable
security definer
set search_path = public
as $$
  with e as (
    select u.*, (u.created_at at time zone 'Asia/Manila')::date as d
      from public.ai_usage_events u
     where u.created_at >= (date_trunc('day', now() at time zone 'Asia/Manila')
                            - make_interval(days => least(greatest(p_days, 1), 92) - 1)) at time zone 'Asia/Manila'
  ), per_user as (
    select d, e.app, e.feature, e.provider, e.model, user_id, sum(e.cost_micros) as c
      from e where user_id is not null group by 1, 2, 3, 4, 5, 6
  )
  select e.d, e.app, e.feature, e.provider, e.model,
         count(*), count(*) filter (where e.status = 'failed'), count(distinct e.user_id),
         sum(e.input_tokens), sum(e.cached_input_tokens), sum(e.output_tokens), sum(e.cost_micros)::bigint,
         coalesce((select max(c) from per_user p where (p.d, p.app, p.feature, p.provider, p.model)
                   = (e.d, e.app, e.feature, e.provider, e.model)), 0)::bigint,
         (avg(e.latency_ms))::integer
    from e group by 1, 2, 3, 4, 5 order by 1 desc, 12 desc;
$$;

revoke all on function public.ai_usage_reserve(uuid, text, text, text, text, bigint, jsonb) from public, anon, authenticated;
revoke all on function public.ai_usage_settle(uuid, text, bigint, integer, integer, integer, integer) from public, anon, authenticated;
revoke all on function public.ai_usage_summary(integer) from public, anon, authenticated;
grant execute on function public.ai_usage_reserve(uuid, text, text, text, text, bigint, jsonb) to service_role;
grant execute on function public.ai_usage_settle(uuid, text, bigint, integer, integer, integer, integer) to service_role;
grant execute on function public.ai_usage_summary(integer) to service_role;
