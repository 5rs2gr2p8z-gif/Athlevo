/*
 * Native Android push for the Google Play app through Firebase Cloud Messaging (free).
 *
 * Off unless FCM_SERVICE_ACCOUNT_JSON is set (the Firebase service account key, as JSON or as
 * base64 of the JSON). Then a short-lived Google access token is made from it with the standard
 * signed-JWT exchange (no extra library), and each notification goes to the FCM HTTP v1 API.
 *
 * Same privacy rules as Web Push: only the fixed title and line ("New message from Coach Dean")
 * and a same-site link; never message text, training or health details. The collapse key and tag
 * make a repeat delivery replace the earlier notification instead of stacking.
 * Tokens Firebase reports as gone (UNREGISTERED / 404) are removed.
 */
import crypto from "node:crypto";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const SEND_TIMEOUT_MS = 4000;
export const ANDROID_CHANNEL_ID = "athlevo_coach";
const enc = v => encodeURIComponent(String(v));
let cachedToken = null; // { key, token, expiresAt }

export function fcmConfig(env = process.env) {
  const raw = String(env.FCM_SERVICE_ACCOUNT_JSON || "").trim();
  if (!raw) return { enabled: false };
  let parsed = null;
  try { parsed = JSON.parse(raw.startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8")); } catch { parsed = null; }
  if (!parsed || !parsed.project_id || !parsed.client_email || !parsed.private_key) return { enabled: false, invalid: true };
  return { enabled: true, projectId: String(parsed.project_id), clientEmail: String(parsed.client_email), privateKey: String(parsed.private_key) };
}

/** A valid FCM registration token: long, URL-safe characters and ':' only. */
export function isFcmToken(token) {
  return typeof token === "string" && token.length >= 100 && token.length <= 4096 && /^[A-Za-z0-9_:\-]+$/.test(token);
}

/** The FCM v1 message body (pure). */
export function fcmMessage(token, n) {
  return {
    message: {
      token,
      notification: { title: String(n.title || "Athlevo").slice(0, 80), body: String(n.body || "").slice(0, 140) },
      data: { url: typeof n.url === "string" && n.url.startsWith("/") && !n.url.startsWith("//") ? n.url : "/ai?open=coach", id: n.id ? String(n.id) : "" },
      android: {
        priority: "HIGH",
        ttl: "86400s",
        collapse_key: String(n.tag || "athlevo").slice(0, 64),
        notification: { channel_id: ANDROID_CHANNEL_ID, tag: String(n.tag || "athlevo").slice(0, 64), color: "#C0272D" }
      }
    }
  };
}

function b64url(input) {
  return Buffer.from(input).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

export function signedAssertion(cfg, nowSec = Math.floor(Date.now() / 1000)) {
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(JSON.stringify({ iss: cfg.clientEmail, scope: SCOPE, aud: TOKEN_URL, iat: nowSec, exp: nowSec + 3600 }));
  const signature = crypto.createSign("RSA-SHA256").update(`${header}.${claims}`).sign(cfg.privateKey);
  return `${header}.${claims}.${b64url(signature)}`;
}

async function accessToken(cfg, fetchImpl) {
  const key = cfg.clientEmail;
  if (cachedToken && cachedToken.key === key && cachedToken.expiresAt > Date.now() + 60000) return cachedToken.token;
  const r = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: signedAssertion(cfg) }).toString(),
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS)
  });
  if (!r.ok) throw new Error("fcm_auth_failed");
  const data = await r.json();
  cachedToken = { key, token: data.access_token, expiresAt: Date.now() + (Number(data.expires_in) || 3000) * 1000 };
  return cachedToken.token;
}

/**
 * read/write are the service-role PostgREST helpers. notify(userId, app, notification) sends to
 * every Android device of the user registered for that app. Never throws.
 */
export function makeFcmService({ read, write, env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const cfg = fcmConfig(env);

  async function register(userId, app, token, platform) {
    if (!cfg.enabled) return { ok: false, status: 503, error: "App notifications are not set up yet." };
    if (app !== "athlete") return { ok: false, status: 400, error: "Unknown app." };
    if (platform !== "android") return { ok: false, status: 400, error: "Only Android is supported for now." };
    if (!isFcmToken(token)) return { ok: false, status: 400, error: "This device's notification token was not accepted." };
    // One row per device token; a phone that changes hands moves to the new account.
    const saved = await write("native_push_tokens?on_conflict=token", "POST",
      { user_id: userId, app, platform, token, failure_count: 0 }, "resolution=merge-duplicates,return=minimal");
    return saved.ok ? { ok: true } : { ok: false, status: 503, error: "App notifications need the database update." };
  }

  async function unregister(userId, token) {
    if (!isFcmToken(token)) return { ok: false, status: 400, error: "token is required." };
    await write(`native_push_tokens?user_id=eq.${enc(userId)}&token=eq.${enc(token)}`, "DELETE", null, "return=minimal");
    return { ok: true };
  }

  async function notify(userId, app, notification) {
    if (!cfg.enabled || !userId) return { sent: 0, skipped: true };
    try {
      const r = await read(`native_push_tokens?user_id=eq.${enc(userId)}&app=eq.${enc(app)}&select=id,token&limit=10`);
      const rows = (r.rows || []).filter(t => isFcmToken(t.token));
      if (!rows.length) return { sent: 0 };
      const bearer = await accessToken(cfg, fetchImpl);
      const url = `https://fcm.googleapis.com/v1/projects/${enc(cfg.projectId)}/messages:send`;
      const results = await Promise.allSettled(rows.map(t => fetchImpl(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
        body: JSON.stringify(fcmMessage(t.token, notification)),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS)
      })));
      let sent = 0;
      const gone = [];
      for (let i = 0; i < results.length; i += 1) {
        const res = results[i];
        if (res.status !== "fulfilled") continue;
        if (res.value.ok) { sent += 1; continue; }
        const detail = await res.value.json().catch(() => ({}));
        const code = detail && detail.error && (detail.error.status || "");
        if (res.value.status === 404 || code === "NOT_FOUND" || JSON.stringify(detail).includes("UNREGISTERED")) gone.push(rows[i].id);
      }
      if (gone.length) await write(`native_push_tokens?id=in.(${gone.map(enc).join(",")})`, "DELETE", null, "return=minimal");
      return { sent, removed: gone.length };
    } catch {
      return { sent: 0, error: true };
    }
  }

  return { config: cfg, register, unregister, notify };
}

/** Web Push and native push behind one notify(), as the notification center expects. */
export function combinePush(...services) {
  return {
    async notify(userId, app, notification) {
      const results = await Promise.all(services.filter(Boolean).map(s => s.notify(userId, app, notification).catch(() => ({ sent: 0 }))));
      return { sent: results.reduce((n, r) => n + (Number(r && r.sent) || 0), 0) };
    }
  };
}
