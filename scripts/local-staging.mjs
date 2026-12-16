#!/usr/bin/env node
/**
 * Athlevo local staging preview.
 *
 * Runs the whole web app (pages + server functions) on this computer, connected
 * ONLY to the Athlevo Staging database (qozxrczcnicegqcvsgyl). Nothing is deployed
 * and nothing costs money.
 *
 *   node scripts/local-staging.mjs
 *   then open http://localhost:4173
 *
 * On start it asks for the staging service-role key (Supabase -> Athlevo Staging ->
 * Project Settings -> API Keys). The key is typed into this terminal only, kept in
 * memory, never written to disk and never printed.
 *
 * Safety:
 *  - The database address is fixed to staging. Before serving anything the key is
 *    checked against staging; a production key is refused.
 *  - The server environment guard is on (ATHLEVO_ENV=staging): any call to the
 *    production database fails, email and analytics are dropped, Whop and Meta are
 *    blocked. Every integration key from your shell (OpenAI, Strava, PayMongo,
 *    Resend, Whop, PostHog...) is removed before the app loads.
 *  - It listens on this computer only (127.0.0.1), so no other device can reach it.
 *    Pages opened at localhost talk to staging (js/appEnvironment.js); any other
 *    address would talk to production, which is why phone-on-Wi-Fi access is off.
 *  - Payments are off here: PayMongo cannot send its confirmation to a laptop.
 */
import http from "node:http";
import crypto from "node:crypto";
import { readFileSync, statSync, existsSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const STAGING_REF = "qozxrczcnicegqcvsgyl";
export const PRODUCTION_REF = "hqwdehqsllyvrcnlcytj";
export const STAGING_URL = "https://" + STAGING_REF + ".supabase.co";
// Synthetic staging coach (scripts/staging/seed-test-accounts.sql): admin pages work for him only.
export const STAGING_ADMIN_ID = "5a000000-0000-4000-8000-000000000001";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

// Every variable a real integration could read. Removed so a key that happens to be
// in the shell (for example a live OpenAI or PayMongo key) can never be used here.
const STRIP = /^(SUPABASE|PAYMONGO|WHOP|POSTHOG|STRAVA|INTERVALS|OPENAI|RESEND|WEATHER|PROVIDER_|META_|VERCEL|ATHLEVO_|ADMIN_|APP_URL|OAUTH_|FUEL_|WEARABLE|STAGING_|WORKOUT_)/;

export function stagingEnv(serviceKey, port, base = process.env) {
  const env = {};
  for (const [k, v] of Object.entries(base)) if (!STRIP.test(k)) env[k] = v;
  Object.assign(env, {
    ATHLEVO_ENV: "staging",
    SUPABASE_URL: STAGING_URL,
    SUPABASE_SERVICE_ROLE_KEY: serviceKey,
    OAUTH_STATE_SECRET: crypto.randomBytes(32).toString("hex"),
    APP_URL: "http://localhost:" + port,
    ADMIN_USER_IDS: STAGING_ADMIN_ID,
    WORKOUT_SCREENSHOTS_ENABLED: "1",
    STAGING_EMAIL_ALLOWLIST: ""
  });
  return env;
}

/** Format check only; returns a reason string when the key cannot be a staging key. */
export function keyProblem(key) {
  const k = String(key || "").trim();
  if (!k) return "no key entered";
  if (k.startsWith("sb_publishable_")) return "that is the publishable key; paste the secret (service_role) key";
  if (k.startsWith("sb_secret_")) return null; // checked against staging below
  const parts = k.split(".");
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(Buffer.from(parts[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
      if (payload.ref === PRODUCTION_REF) return "that is the PRODUCTION key; use the Athlevo Staging key";
      if (payload.ref !== STAGING_REF) return "that key is not for Athlevo Staging";
      if (payload.role !== "service_role") return "that key is not the service_role key";
      return null;
    } catch {
      return "that does not look like a Supabase key";
    }
  }
  return "that does not look like a Supabase key";
}

/** Proves the key works against staging (a production key gets 401 here). */
async function verifyAgainstStaging(key) {
  const r = await fetch(STAGING_URL + "/auth/v1/admin/users?page=1&per_page=1", {
    headers: { apikey: key, Authorization: "Bearer " + key }
  });
  return r.ok;
}

function askHidden(question) {
  return new Promise((resolveAnswer) => {
    const stdin = process.stdin;
    process.stdout.write(question);
    if (!stdin.isTTY) {
      let data = "";
      stdin.setEncoding("utf8");
      stdin.on("data", (c) => { data += c; });
      stdin.on("end", () => resolveAnswer(data.trim()));
      return;
    }
    let value = "";
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.removeListener("data", onData);
          process.stdout.write("\n");
          resolveAnswer(value.trim());
          return;
        }
        if (ch === "\u0003") { process.stdout.write("\n"); process.exit(1); }
        if (ch === "\u007f" || ch === "\b") { value = value.slice(0, -1); continue; }
        value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

// ---------------------------------------------------------------- routing

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".png": "image/png", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".svg": "image/svg+xml",
  ".ico": "image/x-icon", ".mp4": "video/mp4", ".woff": "font/woff", ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json", ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8", ".pdf": "application/pdf"
};
// Never served: source, database files, tests, native projects, notes and secrets.
const PRIVATE = /^\/(?:\.|api\/|lib\/|db\/|scripts\/|tests\/|security\/|migrations\/|node_modules\/|android\/|ios\/|_|distribution\/|docs\/)|\/\.|\.(?:md|docx|patch|sql|sh|env)$/i;

function compileRewrites(root) {
  const cfg = JSON.parse(readFileSync(join(root, "vercel.json"), "utf8"));
  return (cfg.rewrites || []).filter((r) => !r.has).map((r) => {
    const names = [];
    const pattern = r.source.replace(/[.+*?^${}()|[\]\\]/g, "\\$&").replace(/:([a-zA-Z]+)/g, (_, n) => {
      names.push(n);
      return "([^/]+)";
    });
    return { re: new RegExp("^" + pattern + "$"), names, destination: r.destination };
  });
}

/** Paths that .vercelignore keeps out of the deployment, so production routes them by rewrite. */
function ignoredApiPaths(root) {
  const file = join(root, ".vercelignore");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").map((l) => l.trim())
    .filter((l) => l.startsWith("api/")).map((l) => "/" + l.replace(/\.js$/, "").replace(/\/+$/, ""));
}

export function rewrite(rules, pathname) {
  for (const rule of rules) {
    const m = rule.re.exec(pathname);
    if (!m) continue;
    let dest = rule.destination;
    rule.names.forEach((n, i) => { dest = dest.split(":" + n).join(m[i + 1]); });
    return dest;
  }
  return null;
}

function apiFile(root, pathname) {
  const rel = pathname.replace(/^\/+/, "").replace(/\/+$/, "");
  for (const candidate of [rel + ".js", rel + "/index.js"]) {
    const full = resolve(root, candidate);
    if (full.startsWith(resolve(root, "api") + sep) && existsSync(full) && statSync(full).isFile()) return full;
  }
  return null;
}

// ---------------------------------------------------------------- Vercel-style req/res

function readBody(req) {
  return new Promise((ok, fail) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > 6 * 1024 * 1024) { fail(Object.assign(new Error("Body too large"), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => ok(Buffer.concat(chunks)));
    req.on("error", fail);
  });
}

function parseBody(buf, type) {
  if (!buf.length) return undefined;
  const t = String(type || "").toLowerCase();
  if (t.includes("application/json")) return JSON.parse(buf.toString("utf8"));
  if (t.includes("application/x-www-form-urlencoded")) return Object.fromEntries(new URLSearchParams(buf.toString("utf8")));
  if (t.startsWith("text/")) return buf.toString("utf8");
  return buf;
}

function decorate(res) {
  res.status = function (code) { this.statusCode = code; return this; };
  res.json = function (obj) {
    if (!this.getHeader("Content-Type")) this.setHeader("Content-Type", "application/json; charset=utf-8");
    this.end(JSON.stringify(obj));
    return this;
  };
  res.send = function (body) {
    if (body && typeof body === "object" && !Buffer.isBuffer(body)) return this.json(body);
    this.end(body);
    return this;
  };
  res.redirect = function (a, b) {
    const [code, url] = typeof a === "number" ? [a, b] : [307, a];
    this.statusCode = code;
    this.setHeader("Location", url);
    this.end();
    return this;
  };
  return res;
}

// ---------------------------------------------------------------- server

export function createLocalStagingServer({ root = ROOT, port = 4173, log = console } = {}) {
  const rules = compileRewrites(root);
  const notDeployed = ignoredApiPaths(root);
  const modules = new Map();
  const allowedHosts = new Set(["localhost:" + port, "127.0.0.1:" + port]);

  async function handlerFor(file) {
    if (!modules.has(file)) modules.set(file, await import(pathToFileURL(file).href));
    return modules.get(file);
  }

  return http.createServer(async (req, res) => {
    decorate(res);
    const started = Date.now();
    // Refuse requests that did not come to localhost (blocks DNS-rebinding tricks).
    if (!allowedHosts.has(String(req.headers.host || "").toLowerCase())) {
      res.status(421).send("This preview only answers at http://localhost:" + port);
      return;
    }
    let url;
    try { url = new URL(req.url, "http://localhost:" + port); } catch { res.status(400).end(); return; }
    let pathname = decodeURIComponent(url.pathname);
    const query = new URLSearchParams(url.search);

    const dest = rewrite(rules, pathname);
    if (dest) {
      const d = new URL(dest, "http://localhost");
      pathname = d.pathname;
      for (const [k, v] of d.searchParams) if (!query.has(k)) query.set(k, v);
    }

    if (pathname === "/api" || pathname.startsWith("/api/")) {
      if (notDeployed.some((p) => pathname === p || pathname.startsWith(p + "/"))) {
        res.status(404).json({ error: "Not found" });
        return;
      }
      const file = apiFile(root, pathname);
      if (!file) { res.status(404).json({ error: "Not found" }); return; }
      try {
        const mod = await handlerFor(file);
        const handler = mod.default;
        if (typeof handler !== "function") throw new Error("no default export");
        req.query = {};
        for (const k of new Set(query.keys())) {
          const all = query.getAll(k);
          req.query[k] = all.length > 1 ? all : all[0];
        }
        if (!(mod.config && mod.config.api && mod.config.api.bodyParser === false)) {
          const buf = await readBody(req);
          try { req.body = parseBody(buf, req.headers["content-type"]); } catch {
            res.status(400).json({ error: "Invalid JSON body" });
            return;
          }
        }
        await handler(req, res);
        if (!res.writableEnded) res.end();
      } catch (e) {
        log.error("[local-staging] " + pathname + " failed: " + (e && e.message ? e.message : e));
        if (!res.headersSent) res.status(e && e.status ? e.status : 500).json({ error: "Server error" });
        else if (!res.writableEnded) res.end();
      } finally {
        const action = query.get("action");
        log.log("[api] " + req.method + " " + pathname + (action ? " (" + action + ")" : "") + " -> " + res.statusCode + " " + (Date.now() - started) + "ms");
      }
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") { res.status(405).end(); return; }
    if (pathname === "/") pathname = "/index.html";
    if (PRIVATE.test(pathname)) { res.status(404).send("Not found"); return; }
    const full = resolve(root, "." + pathname);
    if (!full.startsWith(root + sep)) { res.status(404).send("Not found"); return; }
    let target = full;
    if (existsSync(target) && statSync(target).isDirectory()) target = join(target, "index.html");
    if (!existsSync(target) || !statSync(target).isFile()) { res.status(404).send("Not found"); return; }
    res.setHeader("Content-Type", TYPES[extname(target).toLowerCase()] || "application/octet-stream");
    res.setHeader("Cache-Control", "no-store");
    res.end(req.method === "HEAD" ? undefined : readFileSync(target));
  });
}

// ---------------------------------------------------------------- start

async function main() {
  const port = Number(process.env.PORT || 4173);
  const major = Number(process.versions.node.split(".")[0]);
  if (major < 18) {
    console.error("Node 18 or newer is needed (you have " + process.versions.node + "). Install it from nodejs.org.");
    process.exit(1);
  }

  console.log("\nAthlevo local staging preview (test data only, nothing is deployed)\n");
  console.log("Paste the Athlevo STAGING service_role key (Supabase > Athlevo Staging >");
  console.log("Project Settings > API Keys). Nothing shows while you paste; press Enter.\n");
  const key = await askHidden("Staging key: ");
  const problem = keyProblem(key);
  if (problem) { console.error("\nNot started: " + problem + "."); process.exit(1); }

  let works = false;
  try { works = await verifyAgainstStaging(key); } catch (e) {
    console.error("\nNot started: could not reach the staging database (" + (e.message || e) + "). Check your internet connection.");
    process.exit(1);
  }
  if (!works) { console.error("\nNot started: staging did not accept that key. Copy the service_role key from the Athlevo Staging project."); process.exit(1); }

  // Replace the environment before any app module loads.
  const env = stagingEnv(key, port);
  for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k];
  Object.assign(process.env, env);

  const guard = await import("../lib/server/environmentGuard.js");
  guard.installEnvironmentGuard(process.env);
  const status = guard.environmentStatus(process.env);
  if (!status.ok || status.supabase_project !== STAGING_REF || !status.guard_active) {
    console.error("Not started: the staging safety check failed: " + JSON.stringify(status.problems));
    process.exit(1);
  }

  const server = createLocalStagingServer({ port });
  server.on("error", (e) => {
    console.error(e.code === "EADDRINUSE"
      ? "Port " + port + " is busy. Close the other preview, or run: PORT=4174 node scripts/local-staging.mjs"
      : "Server error: " + e.message);
    process.exit(1);
  });
  server.listen(port, "127.0.0.1", () => {
    console.log("\nReady. Open http://localhost:" + port + " in Chrome.");
    console.log("Connected to Athlevo Staging only. Payments and email are off.");
    console.log("Press Ctrl+C to stop.\n");
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
