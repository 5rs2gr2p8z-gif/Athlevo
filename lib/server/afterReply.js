/*
 * Athlevo — work that goes on after the answer has been sent.
 *
 * Whop waits five seconds for an answer to a webhook. Anything slower counts as a failed delivery and is sent again
 * (2026-12-29: the first real card payment was delivered four times, because the answer waited for the company's
 * records). Vercel keeps a function running for work handed to its request context, the same way as waitUntil() in
 * @vercel/functions. Where that is missing, the work is done first and the answer follows, so nothing is ever lost.
 */
const CONTEXT = Symbol.for("@vercel/request-context");

const requestContext = () => { const c = globalThis[CONTEXT]; return c && typeof c.get === "function" ? c.get() : null; };
/** Does this function keep running after its answer? */
export const canWorkAfterReply = () => { const r = requestContext(); return Boolean(r && typeof r.waitUntil === "function"); };

/** @param work called with true when the answer is already on its way, so it may take its time. */
export async function replyThen(reply, work) {
  const answered = canWorkAfterReply(), request = requestContext();
  const safely = async () => { try { await work(answered); } catch (e) { console.error("[after-reply]", e && e.message); } };
  if (!answered) { await safely(); return reply(); }
  request.waitUntil(safely());
  return reply();
}
