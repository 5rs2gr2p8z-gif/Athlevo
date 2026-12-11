-- Reference data present in production on 2026-12-10 (no personal data).
-- For staging only. Production already has these rows.
insert into public.subscription_plans (id, name, tier, currency, is_active, sort_order, description, monthly_price_cents, annual_price_cents, founder_price_cents) values
 ('free','Free',0,'PHP',true,0,'Core training tools to get started.',0,null,null),
 ('essentials','Essentials',1,'PHP',true,1,'Everyday AI coaching and adaptive guidance.',null,null,null),
 ('performance','Performance',2,'PHP',true,2,'Full adaptive coaching, modifications, and analysis.',59700,null,null),
 ('elite','Elite',3,'PHP',true,3,'Everything, plus advanced analytics and reports.',null,null,null)
on conflict (id) do nothing;
-- partner_codes (200 rows) and coach_join_links hold codes tied to real people: export them
-- separately with Dean's approval if staging needs them; not copied here.
