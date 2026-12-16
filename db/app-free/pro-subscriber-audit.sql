-- ═══════════════════════════════════════════════════════════════════════════
--  Athlevo Pro (₱597) subscriber audit. READ-ONLY.
--
--  Run in the Supabase SQL editor of the PRODUCTION project (hqwdehqsllyvrcnlcytj).
--  Every statement is a SELECT inside a read-only transaction: nothing is changed,
--  cancelled, refunded or deleted. Coaching sign-ups (plan_signups: Plan, Guided,
--  Performance) are a different product and are NOT listed here.
--
--  How the ₱597 Pro was sold:
--    * Whop (recurring card subscription, plan_F5PftzWCJCQVw). Whop renews and charges
--      automatically until the membership is cancelled. THESE ARE THE ONLY ATHLETES WHO
--      CAN BE CHARGED AGAIN.
--    * PayMongo (QR Ph / GrabPay / Maya, one payment = 30 days). Never renews by itself.
--    * GCash manual (admin-recorded). Never renews by itself.
-- ═══════════════════════════════════════════════════════════════════════════
begin transaction read only;

-- 1. Summary: how many Pro rows of each kind exist, and how many are still in a paid period.
select
  coalesce(s.provider, '(none)')                                   as provider,
  s.plan_id,
  s.status,
  count(*)                                                         as athletes,
  count(*) filter (where coalesce(s.paid_until, s.current_period_end) > now()) as still_in_paid_period,
  count(*) filter (where s.provider = 'whop'
                     and s.status in ('active', 'trialing', 'past_due', 'grace')
                     and s.cancel_at_period_end = false)          as whop_will_renew
from public.subscriptions s
where s.plan_id <> 'free'
group by 1, 2, 3
order by 1, 2, 3;

-- 2. WHO CAN BE CHARGED AGAIN: Whop memberships that are live and not set to cancel.
--    Use the membership id to find each one in the Whop dashboard.
select
  u.email,
  s.plan_id,
  s.status,
  s.provider_subscription_id                                       as whop_membership_id,
  s.provider_customer_id                                           as whop_customer_id,
  s.current_period_start,
  s.current_period_end                                             as next_renewal_or_end,
  s.cancel_at_period_end
from public.subscriptions s
join auth.users u on u.id = s.user_id
where s.provider = 'whop'
  and s.status in ('active', 'trialing', 'past_due', 'grace')
order by s.current_period_end nulls last;

-- 3. Whop purchases made with an email that never signed in to Athlevo (unclaimed).
select
  p.email,
  p.whop_membership_id,
  p.plan_id,
  p.status,
  p.current_period_end,
  p.cancel_at_period_end,
  p.claimed_user_id is not null                                     as claimed
from public.pending_whop_entitlements p
where p.status in ('active', 'trialing', 'past_due', 'grace')
order by p.current_period_end nulls last;

-- 4. Every Pro payment received (all providers), newest first: who paid, how much, when,
--    and how many paid days are left. This is the basis for any refund decision.
select
  u.email,
  t.provider,
  t.product_id,
  round(t.amount_cents / 100.0, 2)                                  as amount_php,
  t.status,
  t.paid_at,
  t.refunded_at,
  t.entitlement_days,
  greatest(0, ceil(extract(epoch from (t.paid_at + make_interval(days => coalesce(t.entitlement_days, 30)) - now())) / 86400))::int
                                                                    as paid_days_left,
  t.reference_number
from public.payment_transactions t
join auth.users u on u.id = t.user_id
where t.status in ('paid', 'refunded')
order by t.paid_at desc nulls last;

-- 5. Pro checkouts that were opened but not paid. A late payment could still arrive for
--    these; it would be recorded, and listed in query 4 for a refund decision.
select
  u.email,
  t.provider,
  round(t.amount_cents / 100.0, 2) as amount_php,
  t.created_at,
  t.reference_number
from public.payment_transactions t
join auth.users u on u.id = t.user_id
where t.status = 'pending'
  and t.created_at > now() - interval '30 days'
order by t.created_at desc;

-- 6. Is anyone who paid for Pro also a coaching client? (Helps decide how to talk to them.)
select
  u.email,
  s.provider as pro_provider,
  s.status   as pro_status,
  exists (select 1 from public.plan_signups ps
          where lower(ps.customer_email) = lower(u.email) and ps.status = 'paid') as has_paid_coaching
from public.subscriptions s
join auth.users u on u.id = s.user_id
where s.plan_id <> 'free'
order by has_paid_coaching desc, u.email;

rollback;
