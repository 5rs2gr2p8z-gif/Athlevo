/*
 * Web Push notifications for coach ↔ athlete messages.
 *
 * - Works for the Athlevo web app / installed PWA (Android Chrome, desktop browsers, iPhone when
 *   the app is added to the Home Screen, iOS 16.4+) and for Coach Studio in a desktop browser.
 * - Off unless VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are set. Then nothing is sent and the
 *   subscribe endpoint says notifications are not set up.
 * - Notifications NEVER contain message text or health details: only "New message from <name>"
 *   and the link to open. A phone's lock screen can be seen by others.
 * - The server sends a request to each subscription's endpoint, so endpoints are restricted to the
 *   known browser push services (no request to an arbitrary address can be triggered).
 * - Sending never blocks or fails the message itself: errors are swallowed, dead subscriptions
 *   (404/410 from the push service) are removed.
 */
import webpush from "web-push";

export const PUSH_APPS = Object.freeze(["athlete", "studio"]);
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /^android\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^push\.services\.mozilla\.com$/,
  /^web\.push\.apple\.com$/,
  /^[a-z0-9-]+\.push\.apple\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/
];
const B64URL = /^[A-Za-z0-9_-]+={0,2}$/;
const SEND_TIMEOUT_MS = 4000;
const MAX_PER_USER = 10;
const enc = v => encodeURIComponent(String(v));

export function pushConfig(env = process.env) {
  const publicKey = String(env.VAPID_PUBLIC_KEY || "").trim();
  const privateKey = String(env.VAPID_PRIVATE_KEY || "").trim();
  const subject = String(env.VAPID_SUBJECT || "mailto:support@athlevo.org").trim();
  return { enabled: Boolean(publicKey && privateKey), publicKey, privateKey, subject };
}

export function isPushEndpoint(endpoint, allowHost) {
  let url;
  try { url = new URL(String(endpoint || "")); } catch { return false; }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
  if (String(endpoint).length > 1000) return false;
  if (allowHost && allowHost(url.hostname)) return true;
  return PUSH_HOSTS.some(rx => rx.test(url.hostname));
}

/** A browser PushSubscription (toJSON shape), or null when anything is off. */
export function cleanSubscription(input, allowHost) {
  const sub = input && typeof input === "object" ? input : null;
  if (!sub || !isPushEndpoint(sub.endpoint, allowHost)) return null;
  const keys = sub.keys && typeof sub.keys === "object" ? sub.keys : {};
  const p256dh = String(keys.p256dh || "");
  const auth = String(keys.auth || "");
  if (!B64URL.test(p256dh) || p256dh.length < 40 || p256dh.length > 200) return null;
  if (!B64URL.test(auth) || auth.length < 8 || auth.length > 64) return null;
  return { endpoint: String(sub.endpoint), p256dh, auth };
}

/** The notification shown on the device. Text is fixed here; no message content is accepted. */
export function messageNotification({ toApp, fromName, athleteId }) {
  const name = String(fromName || "").replace(/\s+/g, " ").trim().slice(0, 60);
  if (toApp === "studio") {
    return {
      title: "Athlevo Coach Studio",
      body: name ? `New message from ${name}` : "New message from an athlete",
      url: athleteId ? `/athlevo-coach-studio#/messages/${athleteId}` : "/athlevo-coach-studio#/messages",
      tag: athleteId ? `cs-msg-${athleteId}` : "cs-msg"
    };
  }
  return {
    title: "Athlevo",
    body: name ? `New message from ${name}` : "New message from your coach",
    url: "/ai?screen=coach",
    tag: "coach-msg"
  };
}

export function makePushService({ read, write, env = process.env, send, allowHost } = {}) {
  const cfg = pushConfig(env);
  const deliver = send || ((subscription, body, options) => webpush.sendNotification(subscription, body, options));

  async function save(userId, app, input, userAgent) {
    if (!cfg.enabled) return { ok: false, status: 503, error: "Notifications are not set up yet." };
    if (!PUSH_APPS.includes(app)) return { ok: false, status: 400, error: "Unknown app." };
    const sub = cleanSubscription(input, allowHost);
    if (!sub) return { ok: false, status: 400, error: "This browser's notification subscription was not accepted." };
    const row = { user_id: userId, app, endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth,
      user_agent: userAgent ? String(userAgent).slice(0, 300) : null, failure_count: 0 };
    // One row per device and app; a device that changes hands moves to the new account.
    const saved = await write("push_subscriptions?on_conflict=endpoint,app", "POST", row,
      "resolution=merge-duplicates,return=minimal");
    if (!saved.ok) return { ok: false, status: 503, error: "Notifications need the database update." };
    const mine = await read(`push_subscriptions?user_id=eq.${enc(userId)}&app=eq.${app}&select=id,created_at&order=created_at.desc`);
    const extra = (mine.rows || []).slice(MAX_PER_USER);
    if (extra.length) await write(`push_subscriptions?id=in.(${extra.map(r => enc(r.id)).join(",")})`, "DELETE", null, "return=minimal");
    return { ok: true };
  }

  async function remove(userId, endpoint) {
    if (typeof endpoint !== "string" || !endpoint) return { ok: false, status: 400, error: "endpoint is required." };
    await write(`push_subscriptions?user_id=eq.${enc(userId)}&endpoint=eq.${enc(endpoint)}`, "DELETE", null, "return=minimal");
    return { ok: true };
  }

  /** Sends one notification to every device of `userId` registered for `app`. Never throws. */
  async function notify(userId, app, notification) {
    if (!cfg.enabled || !userId || !PUSH_APPS.includes(app)) return { sent: 0, skipped: true };
    try {
      const r = await read(`push_subscriptions?user_id=eq.${enc(userId)}&app=eq.${app}&select=id,endpoint,p256dh,auth&limit=${MAX_PER_USER}`);
      const subs = (r.rows || []).filter(s => isPushEndpoint(s.endpoint, allowHost));
      if (!subs.length) return { sent: 0 };
      const body = JSON.stringify({
        title: notification.title, body: notification.body, url: notification.url, tag: notification.tag
      });
      const options = {
        // How long an offline phone may still get it. A reminder is worthless, and unwelcome, hours later.
        TTL: Number.isInteger(notification.ttl) && notification.ttl > 0 ? notification.ttl : 60 * 60 * 24, urgency: "high", timeout: SEND_TIMEOUT_MS,
        vapidDetails: { subject: cfg.subject, publicKey: cfg.publicKey, privateKey: cfg.privateKey }
      };
      const results = await Promise.allSettled(subs.map(s =>
        deliver({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, options)));
      let sent = 0;
      const gone = [];
      results.forEach((res, i) => {
        if (res.status === "fulfilled") { sent += 1; return; }
        const code = res.reason && res.reason.statusCode;
        if (code === 404 || code === 410) gone.push(subs[i].id);
      });
      if (gone.length) await write(`push_subscriptions?id=in.(${gone.map(enc).join(",")})`, "DELETE", null, "return=minimal");
      return { sent, removed: gone.length };
    } catch {
      return { sent: 0, error: true };
    }
  }

  return { config: cfg, save, remove, notify };
}
