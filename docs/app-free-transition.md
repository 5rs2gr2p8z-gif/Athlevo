# The Athlevo app is free: Pro (₱597) transition

Decision (Dean, Dec 16 2026): the Athlevo app is free. The only paid products are coaching:
Athlevo Plan, Guided and Performance (see `docs/offers.md`), sold outside the app.

## What the code does now

| Area | Before | Now |
|---|---|---|
| In-app Pro checkout (`/api/paymongo/checkout`, `action=paymongo_checkout`) | Opened a ₱597 PayMongo checkout | Refuses every request (410 `APP_IS_FREE`); never calls PayMongo or the database |
| Whop Pro checkout from the app (`js/accessGuard.js`) | Sent athletes to `whop.com/checkout/plan_F5PftzWCJCQVw` | Link removed; `checkout()` does nothing |
| Paywall, upgrade sheet, trial timer | Hidden by the coach-led switch, which could be turned off | Off for good in `js/accessGuard.js`, whatever the switch says |
| Feature access | Coach-led mode already treats every athlete as Pro (since `5c3ba78`) | Unchanged: every standalone app feature is open to everyone |
| Landing page | "Athlevo AI ₱597/month" card and search data | "Athlevo App, Free"; search data lists the app at ₱0 |
| Coaching checkout (`planSignup.js`) | Plan / Guided / Performance | Unchanged |
| Pro webhooks (PayMongo, Whop) | Record payments and membership changes | Unchanged, on purpose: a late payment or a Whop cancellation is still recorded, never lost |
| Billing records | `subscriptions`, `payment_transactions`, `pending_whop_entitlements` | Untouched. Nothing is deleted or rewritten |

Not yet removed (dormant, unreachable, next clean-up step): the old pricing screen, the
diagnostic paywall screen, the upgrade sheet markup and the freemium usage counters. They cannot
be shown or used, but their code and the words "₱597" are still in `index.html`.

## Existing Pro subscribers: what Dean does

1. **Audit (read-only).** Run `db/app-free/pro-subscriber-audit.sql` in the production SQL editor.
   It changes nothing. Query 2 lists the only athletes who can be charged again: live Whop
   memberships not set to cancel.
2. **Stop new Whop sales.** In the Whop dashboard, hide or archive the Athlevo Pro plan
   (`plan_F5PftzWCJCQVw`) so its checkout page stops selling. The app no longer links to it.
3. **Stop future Whop charges (needs your approval, per member).** Recommended: in Whop, set each
   live membership to cancel at the end of its current period. The athlete keeps what they paid
   for, is never charged again, and the Whop webhook records the cancellation automatically.
   The alternative is to cancel now and refund the unused days; that is your call per athlete.
4. **PayMongo and GCash Pro payers** cannot be charged again (each payment was 30 days, no
   renewal). Nothing to stop. Refunds, if you choose to offer them, are done in the PayMongo
   dashboard; record them by setting `payment_transactions.status = 'refunded'` only after the
   refund is confirmed.
5. **Tell them.** Suggested message (you send it; nothing is sent automatically):

   > Hi [name], the Athlevo app is now free for everyone, including every feature that was part of
   > Athlevo Pro. Your Pro membership will not renew and you will not be charged again. Everything
   > in your account stays as it is. If you would like a refund for the unused part of your current
   > month, reply to this message. If you want a coach to guide your training, Athlevo Plan,
   > Guided and Performance are at programs.athlevo.org.

No step above is done by Claude. Each one is yours to approve and carry out.
