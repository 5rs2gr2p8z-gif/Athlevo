/*
 * AI cost monitoring and spending limits, for every AI call in every Athlevo app.
 *
 * beginAiCall() reserves an estimated cost in ai_usage_events and checks the spending limits in the
 * same database transaction. finish() replaces the estimate with the real cost from the provider's
 * token counts. meteredOpenAI() wraps both around one Responses API request.
 *
 * Limits are settings, in US dollars (Philippine calendar days and months). 0 stops spending:
 *   AI_BUDGET_DAY_USD, AI_BUDGET_MONTH_USD            everything together       (default: no limit)
 *   AI_BUDGET_USER_DAY_USD, AI_BUDGET_USER_MONTH_USD  any one account           (default: no limit)
 *   FUEL_AI_BUDGET_DAY_USD, FUEL_AI_BUDGET_MONTH_USD  Fuel photo analysis only  (default: 3 and 25)
 *
 * If the usage log cannot be reached, a call marked `required` (Fuel) is refused and any other
 * call goes ahead unrecorded, so a problem here can never take existing features down.
 *
 * Never logged or stored: prompts, photos, notes, answers.
 */

import { getSupabaseAdminHeaders } from "./supabaseServer.js";

const OPENAI_URL = "https://api.openai.com/v1/responses";
const LEDGER_TIMEOUT_MS = 4000;

/* US dollars per million tokens: [input, cached input, output]. Checked 2026-12-23 on each provider's
 * pricing page. Update here when a price changes. */
export const AI_PRICES = Object.freeze({
  "gpt-5.5": [5, 0.5, 30],
  "gpt-6-sol": [2, 0.2, 10],
  "gpt-6.1-terra": [1, 0.05, 5],
  "gpt-5.4-mini": [0.75, 0.075, 4.5],
  "gpt-6-luna": [0.1, 0.01, 0.5],
  "claude-opus-5-6": [4, 0.2, 20],
  "claude-sonnet-5-6": [2, 0.1, 10],
  "claude-haiku-5-5": [0.1, 0.01, 0.5],
  // Google's price until 2026-12-31 is half of this; the later price is used so costs are not understated.
  "gemini-3.8-flash": [1.5, 1.5, 7.5]
});
// An unlisted model is charged at the highest listed rate, never at zero.
const UNKNOWN_PRICE = [5, 5, 30];

/* Typical size of one call [input, output], used only for the reservation. */
const ESTIMATES = {
  "fuel-analyze": [2500, 1200],
  "generate-plan": [12000, 6000],
  assessment: [12000, 6000],
  coach: [10000, 1200]
};
const DEFAULT_ESTIMATE = [6000, 1000];

/* A provider's `usage` object (OpenAI field names) → plain counts. Reasoning tokens are already in output_tokens. */
export function readUsage(usage) {
  const n = v => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : 0);
  const input = n(usage?.input_tokens);
  return { input, cached: Math.min(input, n(usage?.input_tokens_details?.cached_tokens)), output: n(usage?.output_tokens) };
}

/* Dollars per million tokens × tokens = millionths of a dollar. */
export function costMicros(model, { input = 0, cached = 0, output = 0 }) {
  const [pIn, pCached, pOut] = AI_PRICES[model] || UNKNOWN_PRICE;
  return Math.ceil((input - cached) * pIn + cached * pCached + output * pOut);
}

function usdSetting(env, name, fallback) {
  const raw = String(env[name] ?? "").trim();
  if (raw === "") return fallback;
  const n = Number(raw);
  if (Number.isFinite(n) && n >= 0) return Math.round(n * 1e6);
  console.warn(JSON.stringify({ event: "ai_budget_setting_invalid", setting: name }));
  return fallback;
}

export function spendLimits(feature, env = process.env) {
  const all = {
    global_day: usdSetting(env, "AI_BUDGET_DAY_USD", null),
    global_month: usdSetting(env, "AI_BUDGET_MONTH_USD", null),
    user_day: usdSetting(env, "AI_BUDGET_USER_DAY_USD", null),
    user_month: usdSetting(env, "AI_BUDGET_USER_MONTH_USD", null)
  };
  if (feature === "fuel-analyze") {
    all.feature_day = usdSetting(env, "FUEL_AI_BUDGET_DAY_USD", 3e6);
    all.feature_month = usdSetting(env, "FUEL_AI_BUDGET_MONTH_USD", 25e6);
  }
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v !== null));
}

async function rpc(name, body) {
  const url = process.env.SUPABASE_URL;
  const headers = getSupabaseAdminHeaders();
  if (!url || !headers) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LEDGER_TIMEOUT_MS);
  try {
    const res = await fetch(`${url}/rest/v1/rpc/${name}`, { method: "POST", headers, body: JSON.stringify(body), signal: controller.signal });
    return res && res.ok ? await res.json() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/*
 * → { allowed, reason?, finish }. reason: "budget" or "unavailable".
 * finish({ usage }) after an answer; finish({ failed: true }) after an error the provider did not
 * charge for; finish({ failed: true, charged: true }) when it may have (a timeout). Safe to call twice.
 */
export async function beginAiCall({ feature, userId = null, provider = "openai", model, app = "athlevo", required = false }) {
  const [input, output] = ESTIMATES[feature] || DEFAULT_ESTIMATE;
  const estimate = costMicros(model, { input, output });
  const limits = spendLimits(feature);
  const started = Date.now();
  const r = await rpc("ai_usage_reserve", {
    p_user_id: userId, p_app: app, p_feature: feature, p_provider: provider, p_model: model,
    p_estimate_micros: estimate, p_limits: limits
  });
  const noop = async () => {};
  if (!r || typeof r.allowed !== "boolean") {
    console.warn(JSON.stringify({ event: "ai_usage_not_recorded", feature }));
    return required ? { allowed: false, reason: "unavailable", finish: noop } : { allowed: true, finish: noop };
  }
  if (!r.allowed) {
    console.warn(JSON.stringify({ event: "ai_budget_reached", feature, limit: r.blocked_by }));
    return { allowed: false, reason: "budget", blockedBy: r.blocked_by, finish: noop };
  }
  for (const [key, limit] of Object.entries(limits)) {
    if (!key.startsWith("user") && limit > 0 && Number(r.spent?.[key]) >= limit * 0.8) {
      console.warn(JSON.stringify({ event: "ai_budget_80_percent", feature, limit: key }));
    }
  }
  let done = false;
  return {
    allowed: true,
    async finish({ usage = null, failed = false, charged = false } = {}) {
      if (done || !r.id) return;
      done = true;
      const t = readUsage(usage);
      const known = t.input + t.output > 0;
      await rpc("ai_usage_settle", {
        p_id: r.id,
        p_status: failed ? "failed" : "ok",
        // An answer without token counts, or a call that may have been charged, keeps the estimate.
        p_cost_micros: known ? costMicros(model, t) : (failed && !charged ? 0 : estimate),
        p_input_tokens: t.input, p_cached_input_tokens: t.cached, p_output_tokens: t.output,
        p_latency_ms: Math.max(0, Date.now() - started)
      });
    }
  };
}

export class AiBudgetError extends Error {
  constructor(reason) {
    super("AI features are paused for now. Please try again later.");
    this.name = "AiBudgetError";
    this.code = "AI_BUDGET_REACHED";
    this.status = 503;
    this.reason = reason;
  }
}
export const aiBudgetBody = () => ({ error: new AiBudgetError().message, code: "AI_BUDGET_REACHED" });

/*
 * fetch() for one non-streaming OpenAI Responses call, metered. Returns { ok, status, json() }.
 * Throws AiBudgetError when a spending limit refuses the call; otherwise throws what fetch throws.
 */
export async function meteredOpenAI({ feature, userId = null, fetchImpl }, init) {
  const { model } = JSON.parse(init.body);
  const call = await beginAiCall({ feature, userId, model });
  if (!call.allowed) throw new AiBudgetError(call.reason);
  let response, data;
  try {
    response = await (fetchImpl || fetch)(OPENAI_URL, init);
    data = await response.json();
  } catch (error) {
    // An unreadable error page costs nothing; a timeout or cut-off answer may have been charged.
    await call.finish({ failed: true, charged: !response || response.ok });
    if (response && !response.ok) return { ok: false, status: response.status, json: async () => null };
    throw error;
  }
  await call.finish({ usage: data?.usage, failed: !response.ok });
  return { ok: response.ok, status: response.status, json: async () => data };
}

/* GET ?action=ai_usage_report&days=30 — staff only (ADMIN_USER_IDS), totals only. */
export async function aiUsageReportHandler(request, response, { authenticate }) {
  if (request.method !== "GET") {
    response.setHeader("Allow", "GET");
    return response.status(405).json({ error: "Method not allowed." });
  }
  const user = await authenticate(request);
  if (!user?.id) return response.status(401).json({ error: "Authentication required." });
  const admins = String(process.env.ADMIN_USER_IDS || "").split(",").map(s => s.trim()).filter(Boolean);
  if (!admins.includes(user.id)) return response.status(403).json({ error: "Not authorized." });
  const days = Math.min(92, Math.max(1, Math.round(Number(request.query?.days)) || 30));
  const rows = await rpc("ai_usage_summary", { p_days: days });
  if (!Array.isArray(rows)) return response.status(503).json({ error: "The AI usage log isn't available." });
  const usd = m => Math.round(Number(m) / 100) / 1e4;
  const byFeature = {};
  for (const r of rows) {
    const f = byFeature[r.feature] || (byFeature[r.feature] = { calls: 0, failed: 0, cost_usd: 0 });
    f.calls += Number(r.calls); f.failed += Number(r.failed); f.cost_usd += Number(r.cost_micros);
  }
  for (const f of Object.values(byFeature)) f.cost_usd = usd(f.cost_usd);
  return response.status(200).json({
    days,
    total_usd: usd(rows.reduce((s, r) => s + Number(r.cost_micros), 0)),
    limits_usd: Object.fromEntries(Object.entries(spendLimits("fuel-analyze"))
      .map(([k, v]) => [k.replace("feature", "fuel"), usd(v)])),
    by_feature: byFeature,
    rows: rows.map(({ cost_micros, max_user_micros, ...r }) => ({ ...r, cost_usd: usd(cost_micros), max_user_usd: usd(max_user_micros) }))
  });
}
