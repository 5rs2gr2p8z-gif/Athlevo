/**
 * Development → staging → production separation (Dec 12).
 * The browser picks its Supabase project from the hostname; the server only
 * talks to the project that belongs to its declared environment; staging
 * never emails real customers, never sends analytics, never uses live keys.
 * Run: node tests/deployment-environment.test.mjs
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

let passed = 0, failed = 0;
const test = (name, condition, detail = "") => {
  if (condition) { passed += 1; console.log("PASS — " + name); }
  else { failed += 1; console.log("FAIL — " + name + (detail ? `  [${detail}]` : "")); }
};
const section = name => console.log(`\n──── ${name} ────`);
const read = f => readFileSync(f, "utf8");

const PROD = "hqwdehqsllyvrcnlcytj";
const STAGING = "qozxrczcnicegqcvsgyl";

// ─── browser: js/appEnvironment.js ───
section("Browser picks its project from the hostname");
function loadClient(hostname, native = false) {
  const appended = [];
  const listeners = {};
  const ctx = {
    location: { hostname },
    Capacitor: native ? { isNativePlatform: () => true } : undefined,
    document: {
      title: "Athlevo",
      head: { appendChild: el => appended.push(el) },
      body: { appendChild: el => appended.push(el) },
      createElement: tag => ({ tag, style: {}, setAttribute() {} }),
      addEventListener: (ev, fn) => { listeners[ev] = fn; }
    }
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(read("js/appEnvironment.js"), ctx);
  if (listeners.DOMContentLoaded) listeners.DOMContentLoaded();
  return { env: ctx.AthlevoDeploy, ctx, appended };
}
{
  const cases = [
    ["athlevo.org", "production"], ["www.athlevo.org", "production"], ["programs.athlevo.org", "production"],
    ["athlevo-ai.vercel.app", "production"], ["athlevo-ai-git-main-team.vercel.app", "production"],
    ["athlevo-staging.vercel.app", "staging"], ["athlevo-staging-git-staging-dec12-team.vercel.app", "staging"],
    ["staging.athlevo.org", "staging"], ["localhost", "staging"], ["127.0.0.1", "staging"],
    ["evil-athlevo-staging.vercel.app", "production"], ["athlevo-staging.vercel.app.evil.com", "production"]
  ];
  for (const [host, want] of cases) {
    const { env } = loadClient(host);
    test(`${host} → ${want}`, env.name === want, env.name);
  }
  const native = loadClient("localhost", true).env;
  test("the native app always uses production", native.name === "production" && native.supabaseUrl.includes(PROD));

  const prod = loadClient("athlevo.org");
  test("production uses the production project and keeps analytics on",
    prod.env.ok && prod.env.supabaseUrl === `https://${PROD}.supabase.co` && prod.env.analyticsEnabled === true);
  test("production page gets no banner, no noindex, no title change",
    prod.appended.length === 0 && prod.ctx.document.title === "Athlevo" && !prod.ctx.ATHLEVO_ANALYTICS_DISABLED);

  const stg = loadClient("athlevo-staging.vercel.app");
  test("staging uses the staging project, never the production one",
    stg.env.ok && stg.env.supabaseUrl === `https://${STAGING}.supabase.co` && !stg.env.supabaseUrl.includes(PROD));
  test("staging publishable key differs from production's", stg.env.supabaseAnonKey !== prod.env.supabaseAnonKey);
  test("staging turns analytics and the Meta Pixel off",
    stg.env.analyticsEnabled === false && stg.ctx.ATHLEVO_ANALYTICS_DISABLED === true && stg.ctx.META_PIXEL_ID === "");
  test("staging adds noindex and a visible STAGING banner",
    stg.appended.some(el => el.name === "robots" && /noindex/.test(el.content)) &&
    stg.appended.some(el => el.id === "athlevoEnvBanner" && /STAGING/.test(el.textContent)));
  test("staging prefixes the tab title", stg.ctx.document.title.startsWith("[Staging]"));
  test("no service-role key or secret in the client environment file",
    !/service_role|sk_live_|sk_test_|eyJhbGci/.test(read("js/appEnvironment.js")));
}

section("index.html wiring");
{
  const html = read("index.html");
  const envAt = html.indexOf('src="js/appEnvironment.js');
  const phAt = html.indexOf("posthog.init(");
  const clientAt = html.indexOf("supabase.createClient(");
  test("appEnvironment.js loads before analytics and before the Supabase client", envAt > 0 && envAt < phAt && envAt < clientAt);
  test("the PostHog snippet only runs when analytics are enabled",
    /if \(!window\.AthlevoDeploy \|\| window\.AthlevoDeploy\.analyticsEnabled\) \{[\s\S]{0,4000}posthog\.init\(/.test(html));
  test("the Supabase client no longer hard-codes the production project",
    !/const SUPABASE_URL = 'https:\/\/hqwdehqsllyvrcnlcytj/.test(html) &&
    /const SUPABASE_URL = window\.AthlevoDeploy\.supabaseUrl;/.test(html));
  test("a misconfigured environment refuses to create a client",
    /if \(!window\.AthlevoDeploy \|\| !window\.AthlevoDeploy\.ok\) \{\s*throw new Error/.test(html));
  test("js/analytics.js and js/metaPixel.js stand down on staging",
    read("js/analytics.js").includes("if (root.ATHLEVO_ANALYTICS_DISABLED) return;") &&
    read("js/metaPixel.js").includes("if (root.ATHLEVO_ANALYTICS_DISABLED) return null;"));
  const admin = read("virtual-run-admin.html");
  test("the virtual-run staff page loads appEnvironment.js before its own script",
    admin.indexOf("/js/appEnvironment.js") > 0 && admin.indexOf("/js/appEnvironment.js") < admin.indexOf("/js/virtualRunAdmin.js"));
  test("the virtual-run staff page switches to staging values off production",
    /DEPLOY && !DEPLOY\.isProduction/.test(read("js/virtualRunAdmin.js")));
}

// ─── server: lib/server/environmentGuard.js ───
section("Server environment rules");
const saved = { VERCEL: process.env.VERCEL, ATHLEVO_ENV: process.env.ATHLEVO_ENV };
delete process.env.VERCEL; delete process.env.ATHLEVO_ENV;
const g = await import("../lib/server/environmentGuard.js");
{
  const pu = `https://${PROD}.supabase.co`, su = `https://${STAGING}.supabase.co`;
  const de = env => g.deploymentEnvironment(env);
  test("unset ATHLEVO_ENV means production (today's deployment keeps working)",
    de({ SUPABASE_URL: pu, PAYMONGO_SECRET_KEY: "sk_live_x" }).ok && de({ SUPABASE_URL: pu }).name === "production");
  test("staging with the staging project and a test key is valid",
    de({ ATHLEVO_ENV: "staging", SUPABASE_URL: su, PAYMONGO_SECRET_KEY: "sk_test_x" }).ok);
  test("staging pointed at the production project is rejected",
    !de({ ATHLEVO_ENV: "staging", SUPABASE_URL: pu }).ok);
  test("production pointed at the staging project is rejected",
    !de({ SUPABASE_URL: su }).ok && !de({ ATHLEVO_ENV: "production", SUPABASE_URL: su }).ok);
  test("staging with a live PayMongo key is rejected",
    !de({ ATHLEVO_ENV: "staging", SUPABASE_URL: su, PAYMONGO_SECRET_KEY: "sk_live_x" }).ok);
  test("production with a PayMongo test key is rejected",
    !de({ SUPABASE_URL: pu, PAYMONGO_SECRET_KEY: "sk_test_x" }).ok);
  test("an unknown environment name is rejected", !de({ ATHLEVO_ENV: "prod", SUPABASE_URL: pu }).ok);
  test("development behaves like staging", de({ ATHLEVO_ENV: "development", SUPABASE_URL: su }).ok &&
    !de({ ATHLEVO_ENV: "development", SUPABASE_URL: pu }).ok);
  test("the guard is not active in plain test runs", g.guardActive({}) === false);
  test("the guard is active on Vercel and whenever ATHLEVO_ENV is set",
    g.guardActive({ VERCEL: "1" }) && g.guardActive({ ATHLEVO_ENV: "staging" }));
}

section("Server fetch guard");
{
  const calls = [];
  const base = async (input, init) => { calls.push({ url: String(input.url || input), init }); return new Response("{}", { status: 200 }); };
  const quiet = { warn() {} };
  const stagingEnv = {
    ATHLEVO_ENV: "staging", SUPABASE_URL: `https://${STAGING}.supabase.co`, PAYMONGO_SECRET_KEY: "sk_test_abc",
    STAGING_EMAIL_ALLOWLIST: "dean@example.test, @athlevo-staging.test"
  };
  const sf = g.guardedFetch(base, stagingEnv, quiet);
  const blocked = async fn => { try { await fn(); return false; } catch (e) { return e.code === "environment_guard_blocked"; } };

  test("staging can call its own project", (await sf(`https://${STAGING}.supabase.co/rest/v1/profiles`)).ok);
  test("staging cannot call the production project (REST)", await blocked(() => sf(`https://${PROD}.supabase.co/rest/v1/profiles`)));
  test("staging cannot call the production project (auth)", await blocked(() => sf(`https://${PROD}.supabase.co/auth/v1/user`)));
  test("staging cannot call the production project (storage, Request object)",
    await blocked(() => sf(new Request(`https://${PROD}.supabase.co/storage/v1/object/x`))));
  test("no production call ever reached the network", !calls.some(c => c.url.includes(PROD)));

  const emailBody = (to, subject = "Your invite") => ({ method: "POST", body: JSON.stringify({ from: "a@b.c", to, subject, html: "x" }) });
  calls.length = 0;
  const r1 = await sf("https://api.resend.com/emails", emailBody(["customer@gmail.com"]));
  const j1 = await r1.json();
  test("staging email to a real customer is suppressed (never sent)", calls.length === 0 && j1.suppressed === true);
  await sf("https://api.resend.com/emails", emailBody(["dean@example.test", "customer@gmail.com"]));
  test("one non-allowlisted recipient suppresses the whole email", calls.length === 0);
  await sf("https://api.resend.com/emails", emailBody(["Dean <dean@example.test>"]));
  test("allowlisted test address is sent, with [STAGING] in the subject",
    calls.length === 1 && JSON.parse(calls[0].init.body).subject === "[STAGING] Your invite");
  calls.length = 0;
  await sf("https://api.resend.com/emails", emailBody("coach1@athlevo-staging.test"));
  test("allowlisted test domain is sent", calls.length === 1);
  calls.length = 0;
  await sf("https://api.resend.com/emails", emailBody(["dean@example.test"], undefined));
  const noList = g.guardedFetch(base, { ...stagingEnv, STAGING_EMAIL_ALLOWLIST: "" }, quiet);
  calls.length = 0;
  await noList("https://api.resend.com/emails", emailBody(["dean@example.test"]));
  test("with no allowlist, staging sends no email at all", calls.length === 0);

  calls.length = 0;
  await sf("https://us.i.posthog.com/capture/", { method: "POST", body: "{}" });
  test("staging analytics are dropped", calls.length === 0);
  test("staging cannot call Whop", await blocked(() => sf("https://api.whop.com/api/v2/memberships")));
  test("staging cannot call the Meta Graph API", await blocked(() => sf("https://graph.facebook.com/v19.0/x/events")));
  calls.length = 0;
  await sf("https://api.paymongo.com/v1/checkout_sessions", { method: "POST", body: "{}" });
  test("staging can reach PayMongo with a test key", calls.length === 1);

  const bad = g.guardedFetch(base, { ...stagingEnv, PAYMONGO_SECRET_KEY: "sk_live_abc" }, quiet);
  test("a live key on staging stops PayMongo calls", await blocked(() => bad("https://api.paymongo.com/v1/checkout_sessions")));
  test("a live key on staging stops database calls too", await blocked(() => bad(`https://${STAGING}.supabase.co/rest/v1/x`)));
  const wrongDb = g.guardedFetch(base, { ...stagingEnv, SUPABASE_URL: `https://${PROD}.supabase.co` }, quiet);
  test("staging configured with the production URL cannot reach either project",
    await blocked(() => wrongDb(`https://${PROD}.supabase.co/rest/v1/x`)) && await blocked(() => wrongDb(`https://${STAGING}.supabase.co/rest/v1/x`)));

  const prodEnv = { SUPABASE_URL: `https://${PROD}.supabase.co`, PAYMONGO_SECRET_KEY: "sk_live_abc" };
  const pf = g.guardedFetch(base, prodEnv, quiet);
  calls.length = 0;
  await pf(`https://${PROD}.supabase.co/rest/v1/profiles`);
  await pf("https://api.resend.com/emails", emailBody(["customer@gmail.com"]));
  await pf("https://us.i.posthog.com/capture/", { method: "POST", body: "{}" });
  test("production behaves exactly as before (db, email, analytics pass through untouched)",
    calls.length === 3 && JSON.parse(calls[1].init.body).subject === "Your invite");
  test("production cannot call the staging project", await blocked(() => pf(`https://${STAGING}.supabase.co/rest/v1/x`)));

  const target = { fetch: base };
  test("install is a no-op outside Vercel unless ATHLEVO_ENV is set", g.installEnvironmentGuard({}, target) === false && target.fetch === base);
  test("install wraps fetch once", g.installEnvironmentGuard(stagingEnv, target) === true &&
    target.fetch !== base && (() => { const w = target.fetch; g.installEnvironmentGuard(stagingEnv, target); return target.fetch === w; })());

  const status = g.environmentStatus({ ...stagingEnv, SUPABASE_SERVICE_ROLE_KEY: "service-secret" });
  const text = JSON.stringify(status);
  test("environment_status reports name, project and mode, never secret values",
    status.environment === "staging" && status.ok && status.supabase_project === STAGING && status.paymongo_mode === "test" &&
    !text.includes("sk_test_abc") && !text.includes("service-secret") && !text.includes("dean@example.test"));
}

section("Every API entry point installs the guard first");
{
  const files = [];
  const walk = d => { for (const n of readdirSync(d)) { const p = join(d, n); statSync(p).isDirectory() ? walk(p) : p.endsWith(".js") && files.push(p); } };
  walk("api");
  const missing = files.filter(f => !/^import "(\.\.\/)+lib\/server\/environmentGuard\.js";/.test(read(f).split("\n")[0]));
  test(`all ${files.length} api files import the guard on line 1`, missing.length === 0, missing.join(", "));
  test("the gateway exposes environment_status", read("api/providers/index.js").includes('action === "environment_status"'));
}

if (saved.VERCEL !== undefined) process.env.VERCEL = saved.VERCEL;
if (saved.ATHLEVO_ENV !== undefined) process.env.ATHLEVO_ENV = saved.ATHLEVO_ENV;
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
