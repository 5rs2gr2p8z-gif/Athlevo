/*
 * Server wiring for notifications: service-role PostgREST helpers + Web Push + the notification
 * center, built from environment variables. Shared by api/providers and api/training so every
 * event goes through the same outbox, recipient rules and duplicate protection.
 * Best effort by design: nothing here throws into the request that caused the event.
 */
import { makePushService } from "./pushNotifications.js";
import { makeNotificationCenter } from "./notificationCenter.js";
import { makeFcmService, combinePush } from "./fcmPush.js";

function serviceHeaders(key, extra) {
  return { apikey: key, Authorization: `Bearer ${key}`, ...(extra || {}) };
}

export function makeServiceRest(env = process.env, fetchImpl = globalThis.fetch) {
  const base = String(env.SUPABASE_URL || "").replace(/\/+$/, "");
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  const configured = Boolean(base && key);
  async function read(path) {
    if (!configured) return { ok: false, status: 0, rows: [] };
    try {
      const r = await fetchImpl(`${base}/rest/v1/${path}`, { headers: serviceHeaders(key) });
      if (!r.ok) return { ok: false, status: r.status, rows: [] };
      const data = await r.json();
      return { ok: true, status: r.status, rows: Array.isArray(data) ? data : [] };
    } catch { return { ok: false, status: 0, rows: [] }; }
  }
  async function write(path, method, body, prefer) {
    if (!configured) return { ok: false, status: 0, rows: [] };
    try {
      const r = await fetchImpl(`${base}/rest/v1/${path}`, {
        method,
        headers: serviceHeaders(key, { "Content-Type": "application/json", Prefer: prefer || "return=representation" }),
        body: body == null ? undefined : JSON.stringify(body)
      });
      if (!r.ok) return { ok: false, status: r.status, rows: [] };
      const data = await r.json().catch(() => []);
      return { ok: true, status: r.status, rows: Array.isArray(data) ? data : [] };
    } catch { return { ok: false, status: 0, rows: [] }; }
  }
  return { configured, read, write };
}

export function notificationRuntime(env = process.env) {
  const rest = makeServiceRest(env);
  const push = makePushService({ read: rest.read, write: rest.write, env });
  const fcm = makeFcmService({ read: rest.read, write: rest.write, env });
  const center = makeNotificationCenter({ read: rest.read, write: rest.write, push: combinePush(push, fcm), env });
  return { rest, push, center };
}

/** Queue and deliver one event. Never throws, never blocks longer than the push timeout. */
export async function emitNotification(event, env = process.env) {
  try {
    const rt = notificationRuntime(env);
    if (!rt.rest.configured) return { skipped: true };
    return await rt.center.emit(event);
  } catch {
    return { error: true };
  }
}
