-- Undo of 20270102000100_coaching_prices.sql: new rows start with the prices sold until 2027-01-02 again.
begin;
create or replace function public.athlevo_coaching_price_cents(p_tier text, p_period text)
returns integer
language sql
immutable
set search_path = public
as $$
  select case p_tier || ':' || p_period
    when 'coaching:weekly' then 59900
    when 'coaching:monthly' then 199900
    when 'coaching:quarterly' then 459900
    when 'plan:monthly' then 99900
    when 'performance:monthly' then 499800
  end;
$$;
commit;
