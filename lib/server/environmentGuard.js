/*
 * Athlevo deployment-environment guard (server side).
 *
 * Every API entry file imports this module once. On Vercel (or whenever
 * ATHLEVO_ENV is set) it wraps the global fetch so that:
 *
 *   - a deployment can only reach ITS OWN Supabase project. Staging can never
 *     call the production project, and production can never call staging;
 *   - if the environment is misconfigured (wrong SUPABASE_URL for the declared
 *     environment, live PayMongo key on staging, test key on production),
 *     every Supabase and PayMongo call fails closed;
 *   - outside production, outbound email goes only to allowlisted test
 *     addresses (STAGING_EMAIL_ALLOWLIST), with "[STAGING]" in the subject;
 *     everything else is dropped. Product analytics are dropped. Whop (live) and the
 *     Meta Graph API are blocked; only the Whop sandbox (sandbox-api.whop.com) is allowed.
 *   - production can never call the Whop sandbox.
 *
 * ATHLEVO_ENV: "production" (default when unset) | "staging" | "development".
 * Nothing here reads, logs or returns secret values: only whether a key looks
 * like a test or live key.
 */

export const PRODUCTION_SUPABASE_REF = "hqwdehqsllyvrcnlcytj";
export const STAGING_SUPABASE_REF = "qozxrczcnicegqcvsgyl";

const NAMES = new Set(["production", "staging", "development"]);
const SUPABASE_HOST = /^([a-z0-9]+)\.supabase\.(?:co|in)$/;

export function supabaseRefFromUrl(url) {
  try {
    const host = new URL(String(url || "")).hostname.toLowerCase();
    const m = SUPABASE_HOST.exec(host);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

export function deploymentEnvironment(env = process.env) {
  const declared = String(env.ATHLEVO_ENV || "").trim().toLowerCase();
  const name = declared || "production";
  const isProduction = name === "production";
  const allowedRef = isProduction ? PRODUCTION_SUPABASE_REF : STAGING_SUPABASE_REF;
  const problems = [];

  if (!NAMES.has(name)) problems.push("ATHLEVO_ENV must be production, staging or development");

  const configuredRef = env.SUPABASE_URL ? supabaseRefFromUrl(env.SUPABASE_URL) : null;
  if (env.SUPABASE_URL && configuredRef !== allowedRef) {
    problems.push("SUPABASE_URL does not point at the " + name + " project");
  }

  const paymongo = String(env.PAYMONGO_SECRET_KEY || "");
  if (paymongo) {
    if (isProduction && paymongo.startsWith("sk_test_")) {
      problems.push("production is configured with a PayMongo test key");
    }
    if (!isProduction && !paymongo.startsWith("sk_test_")) {
      problems.push("non-production must use a PayMongo test key (sk_test_)");
    }
  }

  return {
    name,
    isProduction,
    declared: Boolean(declared),
    allowedRef,
    configuredRef,
    ok: problems.length === 0,
    problems
  };
}

/** Allowlist entries are full addresses or "@domain" suffixes, comma separated. */
export function emailAllowed(address, allowlist) {
  const email = String(address || "").trim().toLowerCase();
  const m = /<([^>]+)>/.exec(email);
  const bare = m ? m[1].trim() : email;
  if (!bare.includes("@")) return false;
  const entries = String(allowlist || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return entries.some((e) => (e.startsWith("@") ? bare.endsWith(e) : bare === e));
}

function recipientsOf(payload) {
  const out = [];
  for (const field of ["to", "cc", "bcc"]) {
    const v = payload && payload[field];
    if (Array.isArray(v)) out.push(...v);
    else if (v) out.push(v);
  }
  return out;
}

function urlOf(input) {
  try {
    if (typeof input === "string") return new URL(input);
    if (input && typeof input.url === "string") return new URL(input.url);
    if (input instanceof URL) return input;
  } catch {
    // fall through
  }
  return null;
}

function okResponse(body) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" }
  });
}

export class EnvironmentGuardError extends Error {
  constructor(message) {
    super(message);
    this.name = "EnvironmentGuardError";
    this.code = "environment_guard_blocked";
  }
}

/**
 * Build a guarded fetch around `baseFetch`. Exported for tests; production
 * code uses installEnvironmentGuard().
 */
export function guardedFetch(baseFetch, env = process.env, log = console) {
  return async function athlevoGuardedFetch(input, init) {
    const state = deploymentEnvironment(env);
    const url = urlOf(input);
    if (!url) return baseFetch(input, init);
    const host = url.hostname.toLowerCase();

    const sb = SUPABASE_HOST.exec(host);
    if (sb) {
      if (!state.ok) throw new EnvironmentGuardError("environment misconfigured: " + state.problems.join("; "));
      if (sb[1] !== state.allowedRef) {
        throw new EnvironmentGuardError("blocked " + state.name + " call to another Supabase project");
      }
      return baseFetch(input, init);
    }

    if (host === "api.paymongo.com" && !state.ok) {
      throw new EnvironmentGuardError("environment misconfigured: " + state.problems.join("; "));
    }

    // Whop's sandbox moves no real money: allowed outside production only, never from production.
    if (host === "sandbox-api.whop.com") {
      if (state.isProduction) throw new EnvironmentGuardError("blocked production call to the Whop sandbox");
      return baseFetch(input, init);
    }

    if (state.isProduction) return baseFetch(input, init);

    // ---- non-production only below ----
    if (host === "api.resend.com") {
      let payload = null;
      try { payload = init && typeof init.body === "string" ? JSON.parse(init.body) : null; } catch { payload = null; }
      const recipients = recipientsOf(payload);
      const allowed = recipients.length > 0 &&
        recipients.every((r) => emailAllowed(r, env.STAGING_EMAIL_ALLOWLIST));
      if (!allowed) {
        try { log.warn("[athlevo:" + state.name + "] email suppressed (" + recipients.length + " recipient(s) not on STAGING_EMAIL_ALLOWLIST)"); } catch { /* ignore */ }
        return okResponse({ id: "suppressed-" + state.name, suppressed: true });
      }
      const subject = String(payload.subject || "");
      payload.subject = subject.startsWith("[STAGING]") ? subject : "[STAGING] " + subject;
      return baseFetch(input, { ...init, body: JSON.stringify(payload) });
    }

    if (host.endsWith("posthog.com")) {
      return okResponse({ status: 1, dropped: state.name });
    }

    if (host === "api.whop.com" || host === "graph.facebook.com") {
      throw new EnvironmentGuardError("blocked " + state.name + " call to " + host);
    }

    return baseFetch(input, init);
  };
}

const INSTALLED = Symbol.for("athlevo.environmentGuard.installed");

/** Active on Vercel deployments and whenever ATHLEVO_ENV is set explicitly. */
export function guardActive(env = process.env) {
  return env.VERCEL === "1" || Boolean(String(env.ATHLEVO_ENV || "").trim());
}

export function installEnvironmentGuard(env = process.env, target = globalThis) {
  if (!guardActive(env)) return false;
  if (typeof target.fetch !== "function") return false;
  if (target.fetch[INSTALLED]) return true;
  const wrapped = guardedFetch(target.fetch.bind(target), env);
  wrapped[INSTALLED] = true;
  target.fetch = wrapped;
  return true;
}

/** Safe-to-share status (no secrets): used by ?action=environment_status. */
export function environmentStatus(env = process.env) {
  const s = deploymentEnvironment(env);
  return {
    environment: s.name,
    ok: s.ok,
    problems: s.problems,
    supabase_project: s.configuredRef,
    guard_active: guardActive(env),
    email_allowlist_entries: s.isProduction ? null :
      String(env.STAGING_EMAIL_ALLOWLIST || "").split(",").map((x) => x.trim()).filter(Boolean).length,
    paymongo_mode: env.PAYMONGO_SECRET_KEY
      ? (String(env.PAYMONGO_SECRET_KEY).startsWith("sk_test_") ? "test" : "live")
      : "not_configured"
  };
}

installEnvironmentGuard();
