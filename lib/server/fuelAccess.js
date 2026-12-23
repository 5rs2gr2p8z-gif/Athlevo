/*
 * Who may use Athlevo Fuel, and how many photo scans they have left. The server decides; the app
 * only shows the answer. Everything is per Athlevo account, so the Athlevo app and a future
 * standalone Fuel app share one access record, one allowance and one meal history.
 *
 * FUEL_MODE (setting):
 *   off    nobody (the default, so deploying this code opens nothing)
 *   pilot  only accounts with a 'pilot' row in fuel_entitlements
 *   open   pilot, comp and paid Fuel plans, Athlevo Coaching members, and everyone else on the
 *          free allowance
 *
 * Monthly scans (settings): FUEL_SCANS_FREE 5, FUEL_SCANS_COACHING 120, FUEL_SCANS_PLAN 120,
 * FUEL_SCANS_PILOT 120. A row's monthly_scans overrides its default. Months are Philippine months.
 *
 * Reads coaching records; never writes to coaching, billing or subscription tables.
 */

import { getSupabaseAdminHeaders } from "./supabaseServer.js";
import { monthStartManila, releaseUsageReservation } from "./freemium.js";

const SCAN_COUNTER = "fuel:photo_scan";
const DEFAULT_SCANS = { free: 5, coaching: 120, plan: 120, pilot: 120, comp: 120 };
// Tiers with a coach. The plan-only tier is not Athlevo Coaching.
const COACHING_TIERS = ["guided", "coaching", "performance"];
const LIVE_SUBSCRIPTION = ["trialing", "active", "past_due", "canceling"];

export function fuelMode(env = process.env) {
  const m = String(env.FUEL_MODE || "").trim().toLowerCase();
  return m === "pilot" || m === "open" ? m : "off";
}

function defaultScans(source, env = process.env) {
  const raw = String(env[`FUEL_SCANS_${source.toUpperCase()}`] ?? "").trim();
  const n = Number(raw);
  return raw !== "" && Number.isInteger(n) && n >= 0 && n <= 10000 ? n : DEFAULT_SCANS[source];
}

const enc = v => encodeURIComponent(String(v));
const manilaDate = now => new Date(now.getTime() + 8 * 3600_000).toISOString().slice(0, 10);

function nextMonthStart(windowStart) {
  const local = new Date(Date.parse(windowStart) + 8 * 3600_000);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 1) - 8 * 3600_000).toISOString();
}

async function rows(path) {
  const url = process.env.SUPABASE_URL;
  const headers = getSupabaseAdminHeaders();
  if (!url || !headers) throw new Error("db_unavailable");
  const res = await fetch(`${url}/rest/v1/${path}`, { headers });
  if (!res.ok) throw new Error("db_read_failed");
  const data = await res.json();
  if (!Array.isArray(data)) throw new Error("db_read_failed");
  return data;
}

async function hasCoaching(userId, now) {
  const today = manilaDate(now);
  const tiers = `tier=in.(${COACHING_TIERS.join(",")})`;
  const [enrolled, subscribed] = await Promise.all([
    rows(`coaching_enrollments?athlete_id=eq.${enc(userId)}&status=eq.active&${tiers}` +
      `&period_start=lte.${today}&period_end=gte.${today}&select=id&limit=1`),
    rows(`coaching_subscriptions?athlete_id=eq.${enc(userId)}&status=in.(${LIVE_SUBSCRIPTION.join(",")})&${tiers}&select=id&limit=1`)
  ]);
  return enrolled.length > 0 || subscribed.length > 0;
}

/*
 * → { allowed, source, reason, adultConfirmed, scans: { used, limit, remaining, resetsAt } }
 * reason: "off", "not_included" or "unavailable" when not allowed.
 */
export async function resolveFuelAccess(userId, { now = new Date() } = {}) {
  const mode = fuelMode();
  const no = reason => ({ allowed: false, source: null, reason, adultConfirmed: false, scans: null });
  if (mode === "off" || !userId) return no("off");
  try {
    const window = monthStartManila(now.getTime());
    const [grants, prefs, counter, coaching] = await Promise.all([
      rows(`fuel_entitlements?user_id=eq.${enc(userId)}&revoked_at=is.null&select=source,monthly_scans,starts_at,ends_at`),
      rows(`fuel_preferences?user_id=eq.${enc(userId)}&select=adult_confirmed_at&limit=1`),
      rows(`ai_rate_limits?user_id=eq.${enc(userId)}&endpoint=eq.${enc(SCAN_COUNTER)}&window_start=eq.${enc(window)}&select=request_count&limit=1`),
      mode === "open" ? hasCoaching(userId, now) : false
    ]);
    const options = grants
      .filter(g => Date.parse(g.starts_at) <= now.getTime() && (!g.ends_at || Date.parse(g.ends_at) > now.getTime()))
      .filter(g => mode === "open" || g.source === "pilot")
      .map(g => ({ source: g.source, limit: g.monthly_scans ?? defaultScans(g.source) }));
    if (coaching) options.push({ source: "coaching", limit: defaultScans("coaching") });
    if (mode === "open") options.push({ source: "free", limit: defaultScans("free") });
    if (!options.length) return no("not_included");
    // The most generous one applies; they do not add up.
    const best = options.reduce((a, b) => (b.limit > a.limit ? b : a));
    const used = Math.max(0, Number(counter[0]?.request_count) || 0);
    return {
      allowed: true,
      source: best.source,
      reason: null,
      adultConfirmed: Boolean(prefs[0]?.adult_confirmed_at),
      scans: { used, limit: best.limit, remaining: Math.max(0, best.limit - used), resetsAt: nextMonthStart(window) }
    };
  } catch {
    return no("unavailable");
  }
}

/*
 * Takes one scan from this month's allowance, atomically. → { allowed, unavailable?, scans, release }.
 * release() gives it back when the athlete got no answer. No counter means no scan.
 */
export async function takeFuelScan(userId, limit, { now = new Date() } = {}) {
  const window = monthStartManila(now.getTime());
  const release = () => releaseUsageReservation(userId, { endpoint: SCAN_COUNTER }, window);
  const scans = used => ({ used, limit, remaining: Math.max(0, limit - used), resetsAt: nextMonthStart(window) });
  if (limit < 1) return { allowed: false, scans: scans(0), release: async () => false };
  try {
    const res = await fetch(`${process.env.SUPABASE_URL}/rest/v1/rpc/increment_rate_limit`, {
      method: "POST",
      headers: getSupabaseAdminHeaders(),
      body: JSON.stringify({ p_user_id: userId, p_endpoint: SCAN_COUNTER, p_window_start: window, p_limit: limit })
    });
    const r = res.ok ? await res.json() : null;
    if (typeof r?.allowed !== "boolean") throw new Error("counter_unavailable");
    if (!r.allowed) await release(); // the function counts refused requests too
    return { allowed: r.allowed, scans: scans(r.allowed ? Number(r.current_count) || 0 : limit), release };
  } catch {
    return { allowed: false, unavailable: true, scans: null, release: async () => false };
  }
}

export async function confirmFuelAdult(userId, { now = new Date() } = {}) {
  const url = process.env.SUPABASE_URL;
  const headers = getSupabaseAdminHeaders({ Prefer: "resolution=merge-duplicates,return=minimal" });
  if (!url || !headers) return false;
  try {
    const res = await fetch(`${url}/rest/v1/fuel_preferences?on_conflict=user_id`, {
      method: "POST", headers,
      body: JSON.stringify({ user_id: userId, adult_confirmed_at: now.toISOString(), updated_at: now.toISOString() })
    });
    return res.ok;
  } catch {
    return false;
  }
}
