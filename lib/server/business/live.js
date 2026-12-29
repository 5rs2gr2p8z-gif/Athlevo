/*
 * Athlevo Business workspace — records a Whop payment in the company's cash as soon as Whop reports it.
 *
 * Called by the webhook after the payment itself has been handled. It uses the same rules as the page
 * (duplicates, look-alikes, removed payments), so opening the page later adds nothing twice. It never throws
 * and never holds the webhook for long: what does not finish is picked up when the page is opened, or once a day.
 */
import { makeBusinessHandler } from "./endpoint.js";
import { STORED_EVENTS } from "./whopSync.js";

const WAIT_MS = 6000;
export const isMoneyEvent = type => STORED_EVENTS.includes(String(type || "").toLowerCase());

export async function recordWhopPaymentsNow(db, { env = process.env, wait = WAIT_MS, now, whop } = {}) {
  let timer;
  try {
    const business = makeBusinessHandler({ env, now, whop, getUser: async () => null, rpc: db.rpc, sbRead: db.read, sbWrite: (path, method, body, prefer) => db.write(path, method, body, prefer || "return=representation") });
    const late = new Promise(resolve => { timer = setTimeout(() => resolve({ error: "timeout" }), wait); });
    const out = await Promise.race([business.recordStored({ withFees: false }).catch(err => ({ error: String(err && err.message || "error") })), late]);
    if (out && out.error) console.error("[business] a Whop payment was not recorded at once:", out.error);
    // The fee is asked for only when Whop already has its answer (a long wait), and never counts as a late payment.
    if (wait > WAIT_MS && out && !out.error) {
      const fees = await Promise.race([business.takeFees(3).catch(() => null), late]);
      if (fees && fees.filled) out.fees = fees.filled;
    }
    return out;
  } catch (err) {
    console.error("[business] a Whop payment was not recorded at once:", err && err.message);
    return { error: "failed" };
  } finally { clearTimeout(timer); }
}
