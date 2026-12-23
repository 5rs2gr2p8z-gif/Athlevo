-- Athlevo Business workspace · Phase 1 (additive only)
--
-- Financial records only the founder can read, through /api/providers?action=business.
--
--   biz_imports     one row per spreadsheet import (what was in the file, what was added, undone or not)
--   biz_ledger      money received and returned: one row per payment, refund or adjustment
--   biz_periods     subscription periods: imported history, plus a copy of Coach Studio's own periods
--                   so revenue history survives an account deletion
--   biz_ad_campaigns which advertising campaigns the founder confirmed as Athlevo's, and which are left out
--   biz_ad_spend    advertising spend per day (or date range) and campaign
--   biz_sync_runs   when an automatic import ran and how it ended
--   biz_audit_log   who imported, exported, corrected or linked what (append-only)
--
-- Nothing existing is altered. coaching_enrollments, coaching_subscriptions, plan_signups and
-- payment_transactions are only READ. No price, billing mode, access or client record changes.
--
-- Rules the database itself enforces:
--   * The same payment, period or ad cost cannot be recorded twice (unique dedupe_key among rows that
--     are not voided).
--   * A recorded amount or date never changes and a row is never deleted. A mistake is voided, with a
--     reason, and entered again.
--   * Deleting an athlete's account keeps the amounts and removes the person's name and email.
--
-- Security: RLS on, no policies, privileges revoked from anon and authenticated. Only the server
-- (service role) reads or writes, after checking the caller is the founder.
--
-- Needs the Whop billing migrations up to 20261223000300 (coaching_enrollments.is_trial).
-- Safe to re-run. Rollback: 20261224000100_business_phase1.rollback.sql

begin;

do $$ begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'coaching_enrollments' and column_name = 'is_trial') then
    raise exception 'athlevo: apply the Whop billing migrations up to 20261223000300 first';
  end if;
end $$;

-- ─── 1. Imports ──────────────────────────────────────────────────────────────
create table if not exists public.biz_imports (
  id            uuid primary key default gen_random_uuid(),
  kind          text not null check (kind in ('payments', 'periods', 'ad_spend')),
  origin        text not null default 'file' check (origin in ('file', 'manual', 'whop')),
  file_name     text check (file_name is null or char_length(file_name) <= 200),
  row_count     integer not null default 0,
  added_count   integer not null default 0,
  skipped_count integer not null default 0,
  added_cents   bigint not null default 0,
  created_by    uuid references auth.users (id) on delete set null,
  created_at    timestamptz not null default now(),
  undone_at     timestamptz,
  undone_by     uuid references auth.users (id) on delete set null
);

-- ─── 2. Ledger ───────────────────────────────────────────────────────────────
create table if not exists public.biz_ledger (
  id            uuid primary key default gen_random_uuid(),
  kind          text not null check (kind in ('payment', 'refund', 'adjustment')),
  occurred_on   date not null,
  -- Positive for a payment, negative for a refund. Includes any tax the client paid.
  amount_cents  bigint not null check (amount_cents <> 0),
  -- Null means "not known", which is reported as such. It is never read as zero.
  fee_cents     bigint check (fee_cents is null or fee_cents >= 0),
  tax_cents     bigint,
  currency      text not null default 'PHP' check (currency = 'PHP'),
  category      text not null default 'coaching' check (category in ('coaching', 'app_pro', 'other')),
  method        text check (method is null or char_length(method) <= 40),
  reference     text check (reference is null or char_length(reference) <= 160),
  note          text check (note is null or char_length(note) <= 500),
  client_key    text not null check (char_length(client_key) between 3 and 260),
  athlete_id    uuid references auth.users (id) on delete set null,
  client_name   text check (client_name is null or char_length(client_name) <= 160),
  client_email  text check (client_email is null or char_length(client_email) <= 254),
  source        text not null check (source in ('import', 'manual', 'whop')),
  dedupe_key    text not null check (char_length(dedupe_key) between 5 and 400),
  import_id     uuid references public.biz_imports (id) on delete restrict,
  created_by    uuid references auth.users (id) on delete set null,
  created_at    timestamptz not null default now(),
  voided_at     timestamptz,
  voided_by     uuid references auth.users (id) on delete set null,
  void_reason   text check (void_reason is null or char_length(void_reason) <= 300),
  constraint biz_ledger_sign check (kind = 'adjustment' or (kind = 'payment') = (amount_cents > 0)),
  constraint biz_ledger_void_reason check (voided_at is null or void_reason is not null)
);
create unique index if not exists biz_ledger_dedupe_uidx on public.biz_ledger (dedupe_key) where voided_at is null;
create index if not exists biz_ledger_date_idx on public.biz_ledger (occurred_on);
create index if not exists biz_ledger_client_idx on public.biz_ledger (client_key);
create index if not exists biz_ledger_import_idx on public.biz_ledger (import_id);

-- ─── 3. Subscription periods ─────────────────────────────────────────────────
create table if not exists public.biz_periods (
  id                 uuid primary key default gen_random_uuid(),
  -- 'import': history the founder entered. 'enrollment': a copy of a Coach Studio period, kept in step
  -- by athlevo_biz_mirror_periods() and used only if the original is gone.
  origin             text not null check (origin in ('import', 'enrollment')),
  origin_id          uuid,
  client_key         text not null check (char_length(client_key) between 3 and 260),
  athlete_id         uuid references auth.users (id) on delete set null,
  client_name        text check (client_name is null or char_length(client_name) <= 160),
  client_email       text check (client_email is null or char_length(client_email) <= 254),
  tier               text check (tier is null or char_length(tier) <= 40),
  billing_period     text not null check (billing_period in ('weekly', 'monthly', 'quarterly', 'other')),
  -- The price this client agreed to for the period. Never replaced by a list price.
  price_cents        bigint check (price_cents is null or price_cents >= 0),
  period_start       date not null,
  period_end         date not null,
  is_trial           boolean not null default false,
  status             text not null default 'active' check (status in ('active', 'paused', 'ended')),
  renewal_status     text,
  non_renewal_reason text,
  note               text check (note is null or char_length(note) <= 500),
  dedupe_key         text not null check (char_length(dedupe_key) between 5 and 400),
  import_id          uuid references public.biz_imports (id) on delete restrict,
  created_by         uuid references auth.users (id) on delete set null,
  created_at         timestamptz not null default now(),
  voided_at          timestamptz,
  voided_by          uuid references auth.users (id) on delete set null,
  void_reason        text check (void_reason is null or char_length(void_reason) <= 300),
  constraint biz_periods_order check (period_end >= period_start),
  constraint biz_periods_origin check ((origin = 'enrollment') = (origin_id is not null)),
  constraint biz_periods_void_reason check (voided_at is null or void_reason is not null)
);
create unique index if not exists biz_periods_dedupe_uidx on public.biz_periods (dedupe_key) where voided_at is null;
create unique index if not exists biz_periods_origin_uidx on public.biz_periods (origin_id) where origin_id is not null;
create index if not exists biz_periods_client_idx on public.biz_periods (client_key);
create index if not exists biz_periods_import_idx on public.biz_periods (import_id);

-- ─── 4. Advertising spend ────────────────────────────────────────────────────
-- One ad account can serve several businesses. Nothing is recorded for a campaign until the founder has
-- confirmed it here, and a campaign of another business is remembered as left out.
create table if not exists public.biz_ad_campaigns (
  id            uuid primary key default gen_random_uuid(),
  campaign_key  text not null unique check (char_length(campaign_key) between 3 and 400),
  campaign      text not null check (char_length(campaign) between 1 and 300),
  account_ref   text check (account_ref is null or char_length(account_ref) <= 60),
  purpose       text not null check (purpose in ('coaching', 'app', 'not_athlevo')),
  decided_by    uuid references auth.users (id) on delete set null,
  decided_at    timestamptz not null default now()
);

create table if not exists public.biz_ad_spend (
  id            uuid primary key default gen_random_uuid(),
  spent_from    date not null,
  spent_to      date not null,
  platform      text not null default 'meta' check (char_length(platform) between 1 and 40),
  account_ref   text check (account_ref is null or char_length(account_ref) <= 60),
  campaign      text not null check (char_length(campaign) between 1 and 300),
  campaign_key  text not null references public.biz_ad_campaigns (campaign_key) on delete restrict,
  campaign_ref  text check (campaign_ref is null or char_length(campaign_ref) <= 60),
  amount_cents  bigint not null check (amount_cents > 0),
  currency      text not null default 'PHP' check (currency = 'PHP'),
  -- Only 'coaching' may ever count towards the cost of winning a coaching client.
  -- 'not_athlevo' only when a campaign confirmed earlier is excluded later: its spend stops counting.
  purpose       text not null check (purpose in ('coaching', 'app', 'not_athlevo')),
  source        text not null check (source in ('import', 'manual')),
  dedupe_key    text not null check (char_length(dedupe_key) between 5 and 600),
  import_id     uuid references public.biz_imports (id) on delete restrict,
  created_by    uuid references auth.users (id) on delete set null,
  created_at    timestamptz not null default now(),
  voided_at     timestamptz,
  voided_by     uuid references auth.users (id) on delete set null,
  void_reason   text check (void_reason is null or char_length(void_reason) <= 300),
  constraint biz_ad_spend_order check (spent_to >= spent_from),
  constraint biz_ad_spend_void_reason check (voided_at is null or void_reason is not null)
);
create unique index if not exists biz_ad_spend_dedupe_uidx on public.biz_ad_spend (dedupe_key) where voided_at is null;
create index if not exists biz_ad_spend_date_idx on public.biz_ad_spend (spent_from);
create index if not exists biz_ad_spend_import_idx on public.biz_ad_spend (import_id);

-- ─── 5. Sync runs and audit log ──────────────────────────────────────────────
create table if not exists public.biz_sync_runs (
  id          uuid primary key default gen_random_uuid(),
  source      text not null check (source in ('whop')),
  status      text not null check (status in ('ok', 'failed')),
  read_count  integer not null default 0,
  added_count integer not null default 0,
  message     text check (message is null or char_length(message) <= 300),
  finished_at timestamptz not null default now()
);
create table if not exists public.biz_audit_log (
  id         uuid primary key default gen_random_uuid(),
  actor_id   uuid references auth.users (id) on delete set null,
  action     text not null check (char_length(action) between 1 and 60),
  details    jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists biz_audit_log_created_idx on public.biz_audit_log (created_at desc);

-- ─── 6. Records are corrected by voiding, never by editing or deleting ───────
create or replace function public.athlevo_biz_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_old jsonb;
  v_new jsonb;
  v_open text[];
begin
  if tg_op = 'DELETE' then
    raise exception 'athlevo: financial records are voided, not deleted' using errcode = 'P0001';
  end if;
  v_old := to_jsonb(old);
  v_new := to_jsonb(new);
  if tg_table_name = 'biz_audit_log' then
    v_open := array['actor_id'];                         -- only when that account is deleted
  else
    v_open := array['voided_at', 'voided_by', 'void_reason', 'created_by'];
    if tg_table_name in ('biz_ledger', 'biz_periods') then
      -- The account was deleted: keep the money, drop the person.
      if v_old ->> 'athlete_id' is not null and v_new ->> 'athlete_id' is null then
        new.client_name := 'Deleted account';
        new.client_email := null;
        new.note := null;
        v_new := to_jsonb(new);
      end if;
      v_open := v_open || array['athlete_id', 'client_key', 'client_name', 'client_email', 'note'];
    end if;
    -- A fee the provider had not reported yet can be filled in once.
    if tg_table_name = 'biz_ledger' and v_old ->> 'fee_cents' is null then v_open := v_open || 'fee_cents'::text; end if;
    if tg_table_name = 'biz_ad_spend' then v_open := v_open || 'purpose'::text; end if;
    if tg_table_name = 'biz_periods' and v_old ->> 'origin' = 'enrollment' then return new; end if;
    if v_old ->> 'voided_at' is not null and v_new ->> 'voided_at' is null then
      raise exception 'athlevo: a voided record cannot be restored' using errcode = 'P0001';
    end if;
  end if;
  if (v_old - v_open) is distinct from (v_new - v_open) then
    raise exception 'athlevo: a financial record cannot be edited; void it and enter it again' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array['biz_ledger', 'biz_periods', 'biz_ad_spend', 'biz_audit_log'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_guard', t);
    execute format('create trigger %I before update or delete on public.%I for each row execute function public.athlevo_biz_guard()', t || '_guard', t);
  end loop;
end $$;

-- ─── 7. Import: all rows of a file, or none ──────────────────────────────────
-- p_rows is a json array the server has already validated. A row whose dedupe_key is already recorded
-- is skipped, so importing the same file twice adds nothing.
create or replace function public.athlevo_biz_import(
  p_kind text, p_origin text, p_file text, p_actor uuid, p_rows jsonb, p_row_count integer
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_added integer := 0;
  v_cents bigint := 0;
  v_source text := case when p_origin = 'file' then 'import' else p_origin end;
begin
  if jsonb_typeof(p_rows) <> 'array' then raise exception 'athlevo: rows must be a list'; end if;
  insert into public.biz_imports (kind, origin, file_name, row_count, created_by)
  values (p_kind, p_origin, left(p_file, 200), p_row_count, p_actor) returning id into v_id;

  if p_kind = 'payments' then
    with added as (
      insert into public.biz_ledger (kind, occurred_on, amount_cents, fee_cents, tax_cents, category, method, reference, note,
                                     client_key, athlete_id, client_name, client_email, source, dedupe_key, import_id, created_by)
      select r.kind, r.occurred_on, r.amount_cents, r.fee_cents, r.tax_cents, coalesce(r.category, 'coaching'), r.method, r.reference, r.note,
             r.client_key, r.athlete_id, r.client_name, r.client_email, v_source, r.dedupe_key, v_id, p_actor
        from jsonb_to_recordset(p_rows) as r(kind text, occurred_on date, amount_cents bigint, fee_cents bigint, tax_cents bigint,
             category text, method text, reference text, note text, client_key text, athlete_id uuid, client_name text, client_email text, dedupe_key text)
      on conflict (dedupe_key) where voided_at is null do nothing
      returning amount_cents
    ) select count(*), coalesce(sum(amount_cents), 0) into v_added, v_cents from added;
  elsif p_kind = 'periods' then
    with added as (
      insert into public.biz_periods (origin, client_key, athlete_id, client_name, client_email, tier, billing_period, price_cents,
                                      period_start, period_end, is_trial, renewal_status, non_renewal_reason, note, dedupe_key, import_id, created_by)
      select 'import', r.client_key, r.athlete_id, r.client_name, r.client_email, r.tier, r.billing_period, r.price_cents,
             r.period_start, r.period_end, coalesce(r.is_trial, false), r.renewal_status, r.non_renewal_reason, r.note, r.dedupe_key, v_id, p_actor
        from jsonb_to_recordset(p_rows) as r(client_key text, athlete_id uuid, client_name text, client_email text, tier text, billing_period text,
             price_cents bigint, period_start date, period_end date, is_trial boolean, renewal_status text, non_renewal_reason text, note text, dedupe_key text)
      on conflict (dedupe_key) where voided_at is null do nothing
      returning price_cents
    ) select count(*), coalesce(sum(price_cents), 0) into v_added, v_cents from added;
  elsif p_kind = 'ad_spend' then
    with added as (
      insert into public.biz_ad_spend (spent_from, spent_to, platform, account_ref, campaign, campaign_key, campaign_ref, amount_cents, purpose, source, dedupe_key, import_id, created_by)
      select r.spent_from, r.spent_to, coalesce(r.platform, 'meta'), r.account_ref, r.campaign, r.campaign_key, r.campaign_ref, r.amount_cents,
             c.purpose, v_source, r.dedupe_key, v_id, p_actor
        from jsonb_to_recordset(p_rows) as r(spent_from date, spent_to date, platform text, account_ref text, campaign text, campaign_key text, campaign_ref text,
             amount_cents bigint, dedupe_key text)
        join public.biz_ad_campaigns c on c.campaign_key = r.campaign_key and c.purpose in ('coaching', 'app')
      on conflict (dedupe_key) where voided_at is null do nothing
      returning amount_cents
    ) select count(*), coalesce(sum(amount_cents), 0) into v_added, v_cents from added;
  else
    raise exception 'athlevo: unknown import kind';
  end if;

  -- The guard only lets an import's undo fields change, so the counts are written while it is held open.
  perform set_config('athlevo.biz_import_open', v_id::text, true);
  update public.biz_imports set added_count = v_added, added_cents = v_cents, skipped_count = greatest(p_row_count - v_added, 0) where id = v_id;
  perform set_config('athlevo.biz_import_open', '', true);
  return jsonb_build_object('import_id', v_id, 'added', v_added, 'skipped', greatest(p_row_count - v_added, 0), 'added_cents', v_cents);
end;
$$;

create or replace function public.athlevo_biz_imports_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' and coalesce(current_setting('athlevo.biz_import_open', true), '') = old.id::text then return new; end if;
  if tg_op = 'DELETE' then raise exception 'athlevo: financial records are voided, not deleted' using errcode = 'P0001'; end if;
  if (to_jsonb(old) - array['undone_at', 'undone_by', 'created_by']) is distinct from (to_jsonb(new) - array['undone_at', 'undone_by', 'created_by']) then
    raise exception 'athlevo: an import cannot be edited' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
drop trigger if exists biz_imports_guard on public.biz_imports;
create trigger biz_imports_guard before update or delete on public.biz_imports
  for each row execute function public.athlevo_biz_imports_guard();

-- Undo one import: every row it added is voided. Nothing recorded by another import is touched.
create or replace function public.athlevo_biz_undo_import(p_import uuid, p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_imp public.biz_imports%rowtype;
  n1 integer; n2 integer; n3 integer;
begin
  select * into v_imp from public.biz_imports where id = p_import for update;
  if not found then return jsonb_build_object('state', 'not_found'); end if;
  if v_imp.undone_at is not null then return jsonb_build_object('state', 'already_undone'); end if;
  update public.biz_ledger set voided_at = now(), voided_by = p_actor, void_reason = 'Import undone' where import_id = p_import and voided_at is null;
  get diagnostics n1 = row_count;
  update public.biz_periods set voided_at = now(), voided_by = p_actor, void_reason = 'Import undone' where import_id = p_import and voided_at is null;
  get diagnostics n2 = row_count;
  update public.biz_ad_spend set voided_at = now(), voided_by = p_actor, void_reason = 'Import undone' where import_id = p_import and voided_at is null;
  get diagnostics n3 = row_count;
  update public.biz_imports set undone_at = now(), undone_by = p_actor where id = p_import;
  return jsonb_build_object('state', 'ok', 'voided', n1 + n2 + n3);
end;
$$;

-- ─── 8. Copy of Coach Studio's periods ───────────────────────────────────────
create or replace function public.athlevo_biz_mirror_periods()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare v_n integer;
begin
  insert into public.biz_periods as b (origin, origin_id, client_key, athlete_id, client_name, tier, billing_period, price_cents,
                                       period_start, period_end, is_trial, status, renewal_status, non_renewal_reason, dedupe_key, created_at)
  select 'enrollment', e.id, 'a:' || e.athlete_id, e.athlete_id, left(p.full_name, 160), e.tier, e.billing_period, e.price_cents,
         e.period_start, e.period_end, (e.is_trial or coalesce(e.source = 'whop' and e.source_ref like '%:trial', false)), e.status, e.renewal_status, e.non_renewal_reason, 'enrollment:' || e.id, e.created_at
    from public.coaching_enrollments e left join public.profiles p on p.id = e.athlete_id
  on conflict (origin_id) where origin_id is not null do update
     set tier = excluded.tier, billing_period = excluded.billing_period, price_cents = excluded.price_cents,
         period_start = excluded.period_start, period_end = excluded.period_end, is_trial = excluded.is_trial,
         status = excluded.status, renewal_status = excluded.renewal_status, non_renewal_reason = excluded.non_renewal_reason,
         client_name = excluded.client_name
   where (b.tier, b.billing_period, b.price_cents, b.period_start, b.period_end, b.is_trial, b.status, b.renewal_status, b.non_renewal_reason, b.client_name)
         is distinct from
         (excluded.tier, excluded.billing_period, excluded.price_cents, excluded.period_start, excluded.period_end, excluded.is_trial, excluded.status, excluded.renewal_status, excluded.non_renewal_reason, excluded.client_name);
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- ─── 9. Link imported records to an athlete account ──────────────────────────
create or replace function public.athlevo_biz_link_client(p_key text, p_athlete uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare n1 integer; n2 integer;
begin
  if p_key is null or p_key like 'a:%' then return 0; end if;
  if not exists (select 1 from public.profiles where id = p_athlete) then raise exception 'athlevo: unknown athlete'; end if;
  update public.biz_ledger set athlete_id = p_athlete, client_key = 'a:' || p_athlete where client_key = p_key and athlete_id is null;
  get diagnostics n1 = row_count;
  update public.biz_periods set athlete_id = p_athlete, client_key = 'a:' || p_athlete where client_key = p_key and athlete_id is null and origin = 'import';
  get diagnostics n2 = row_count;
  return n1 + n2;
end;
$$;

-- ─── 9b. Confirm or exclude campaigns ────────────────────────────────────────
-- p_rows: [{campaign_key, campaign, account_ref, purpose}]. Spend already recorded follows the decision.
create or replace function public.athlevo_biz_decide_campaigns(p_rows jsonb, p_actor uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare v_n integer;
begin
  insert into public.biz_ad_campaigns as c (campaign_key, campaign, account_ref, purpose, decided_by)
  select r.campaign_key, r.campaign, r.account_ref, r.purpose, p_actor
    from jsonb_to_recordset(p_rows) as r(campaign_key text, campaign text, account_ref text, purpose text)
  on conflict (campaign_key) do update set purpose = excluded.purpose, decided_by = excluded.decided_by, decided_at = now()
    where c.purpose is distinct from excluded.purpose;
  get diagnostics v_n = row_count;
  update public.biz_ad_spend s set purpose = c.purpose from public.biz_ad_campaigns c
   where c.campaign_key = s.campaign_key and s.purpose is distinct from c.purpose;
  return v_n;
end;
$$;

-- ─── 10. Security ────────────────────────────────────────────────────────────
do $$
declare t text;
begin
  foreach t in array array['biz_imports', 'biz_ledger', 'biz_periods', 'biz_ad_spend', 'biz_ad_campaigns', 'biz_sync_runs', 'biz_audit_log'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
    execute format('grant select, insert, update on table public.%I to service_role', t);
  end loop;
end $$;
revoke all on function public.athlevo_biz_guard() from public, anon, authenticated;
revoke all on function public.athlevo_biz_imports_guard() from public, anon, authenticated;
revoke all on function public.athlevo_biz_import(text, text, text, uuid, jsonb, integer) from public, anon, authenticated;
revoke all on function public.athlevo_biz_undo_import(uuid, uuid) from public, anon, authenticated;
revoke all on function public.athlevo_biz_mirror_periods() from public, anon, authenticated;
revoke all on function public.athlevo_biz_link_client(text, uuid) from public, anon, authenticated;
revoke all on function public.athlevo_biz_decide_campaigns(jsonb, uuid) from public, anon, authenticated;
grant execute on function public.athlevo_biz_decide_campaigns(jsonb, uuid) to service_role;
grant execute on function public.athlevo_biz_import(text, text, text, uuid, jsonb, integer) to service_role;
grant execute on function public.athlevo_biz_undo_import(uuid, uuid) to service_role;
grant execute on function public.athlevo_biz_mirror_periods() to service_role;
grant execute on function public.athlevo_biz_link_client(text, uuid) to service_role;

commit;
