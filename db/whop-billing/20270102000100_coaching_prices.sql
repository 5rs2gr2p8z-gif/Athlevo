-- Athlevo Coaching prices of 2027-01-02 (owner decision): ₱670.88 a week, ₱2,238.88 a month, ₱5,150.88 for 3 months.
--
-- Changes one function, the price a NEW subscription row starts with. No table, no row and no existing subscription
-- is touched: everyone keeps the price stored on their own row.
--
-- The checkout does not wait for this: after the row is made, the server writes the catalog's price on it
-- (lib/server/whopCoachingEndpoint.js), and the Whop plan decides what is charged. This keeps the database saying the same.
--
-- NOT applied to production: production database changes wait for the verified backup and restore.
-- Undo: db/whop-billing/20270102000100_coaching_prices.rollback.sql
begin;
create or replace function public.athlevo_coaching_price_cents(p_tier text, p_period text)
returns integer
language sql
immutable
set search_path = public
as $$
  select case p_tier || ':' || p_period
    when 'coaching:weekly' then 67088
    when 'coaching:monthly' then 223888
    when 'coaching:quarterly' then 515088
    when 'plan:monthly' then 99900
    when 'performance:monthly' then 499800
  end;
$$;
commit;
