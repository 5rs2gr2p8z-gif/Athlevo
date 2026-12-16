/*
 * Shared handler behind /api/paymongo/checkout and the consolidated gateway
 * (action=paymongo_checkout).
 *
 * This used to open a PayMongo checkout for Athlevo Pro (₱597 for 30 days). The Athlevo app is
 * free, so nothing in the app can be bought: every request is refused and no PayMongo session,
 * pending payment row or charge is ever created here.
 *
 * Paid coaching (Athlevo Plan, Guided, Performance) is sold on the public programs pages through
 * lib/server/planSignup.js, which is unaffected. Pro payments that were already started before
 * this change are still received and recorded by lib/server/paymongoWebhookEndpoint.js, so no
 * money goes unrecorded; db/app-free/pro-subscriber-audit.sql lists them for review.
 */

export const APP_IS_FREE = Object.freeze({
  code: "APP_IS_FREE",
  error: "The Athlevo app is free. There is nothing to buy in the app."
});

export default async function paymongoCheckoutHandler(request, response) {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    return response.status(405).json({ error: "Method not allowed." });
  }
  return response.status(410).json({ ...APP_IS_FREE });
}
