#!/usr/bin/env node
/**
 * Whop coaching billing: local end-to-end demo (never deployed, never touches staging or production).
 *
 *   PGLITE_DIR=/path/with/node_modules/@electric-sql/pglite node scripts/staging/whop-billing-local-demo.mjs
 *   then open http://localhost:4173/coach-studio.html#/trials
 *
 * What is REAL here:
 *   - the pages (trial.html, subscription.html, coach-studio.html) and their JavaScript;
 *   - the server code: lib/server/whopCoachingEndpoint.js (athlete + cron handler),
 *     api/whop/webhook.js (signature check + routing), lib/server/coachStudio/trials.js;
 *   - the database: PostgreSQL (PGlite) with the Coach Studio phase 1 migration and the
 *     Whop billing migrations, so every state change runs through the real SQL functions.
 * What is EMULATED (because no Whop sandbox account or Supabase project is connected):
 *   - Supabase's REST and Auth endpoints: a small local stand-in that answers the same requests;
 *   - Whop: a local stand-in for the sandbox API, the embedded checkout frame and signed webhooks.
 *     The checkout box is clearly labelled as the stand-in; on staging it is Whop's own form.
 *
 * Demo controls (for screenshots): /__demo/advance?days=N moves the clock, /__demo/reminders runs
 * the daily reminder job, /__demo/charge?email=… has Whop collect the first payment,
 * /__demo/email shows the last reminder email.
 */
import http from "node:http";
import crypto from "node:crypto";
import { readFileSync, existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join, dirname, extname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
const PORT = Number(process.env.DEMO_PORT || 4173);
const ORIGIN = `http://localhost:${PORT}`;
const DAY = 86400000;

/* ── clock ─────────────────────────────────────────────────────────────── */
let offsetMs = 0;
const now = () => Date.now() + offsetMs;
const iso = ms => new Date(ms).toISOString();

/* ── environment for the real server code ──────────────────────────────── */
const WEBHOOK_SECRET = "ws_local_demo_" + crypto.randomBytes(12).toString("hex");
const CRON_SECRET = crypto.randomBytes(16).toString("hex");
const SERVICE_KEY = "local-demo-service-key";
Object.assign(process.env, {
  ATHLEVO_ENV: "staging",
  SUPABASE_URL: `${ORIGIN}/sb`,
  SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
  WHOP_WEBHOOK_SECRET: WEBHOOK_SECRET,
  WHOP_ENVIRONMENT: "sandbox",
  WHOP_COACHING_API_KEY: "local_demo_key",
  WHOP_COACHING_VARIANT_PLAN: "plan_DemoPlan999",
  WHOP_COACHING_VARIANT_GUIDED: "plan_DemoGuided1998",
  WHOP_COACHING_VARIANT_WEEKLY: "plan_DemoWeekly599",
  WHOP_COACHING_VARIANT_MONTHLY: "plan_DemoMonthly1999",
  WHOP_COACHING_VARIANT_QUARTERLY: "plan_DemoQuarterly4599",
  WHOP_COACHING_VARIANT_ONE_ON_ONE: "plan_DemoOneOnOne4998",
  WHOP_COACHING_VARIANT_DIRECT_WEEKLY: "plan_DemoJoinWeekly599",
  WHOP_COACHING_VARIANT_DIRECT_MONTHLY: "plan_DemoJoinMonthly1999",
  WHOP_COACHING_VARIANT_DIRECT_QUARTERLY: "plan_DemoJoinQuarterly4599",
  WHOP_COACHING_PRODUCT_ID: "prod_DemoCoaching",
  WHOP_COACHING_BILLING_ENABLED: "true",
  APP_URL: ORIGIN,
  CRON_SECRET
});
for (const k of Object.keys(process.env)) if (/^(RESEND|OPENAI|PAYMONGO|POSTHOG|META_|STRAVA|WHOP_API_KEY$)/.test(k)) delete process.env[k];

/* ── database ──────────────────────────────────────────────────────────── */
const req = createRequire(process.env.PGLITE_DIR ? join(process.env.PGLITE_DIR, "package.json") : join(ROOT, "package.json"));
const { PGlite } = await import(pathToFileURL(req.resolve("@electric-sql/pglite")).href);
const db = new PGlite();
const read = f => readFileSync(join(ROOT, f), "utf8");
await db.exec(read("tests/fixtures/whop-billing-db-stubs.sql"));
await db.exec(read("db/coach-studio/20261216000100_coach_studio_phase1.sql"));

const passwords = new Map(); // email -> password (demo accounts only, in memory)
async function addUser(email, name, role, daysAgo) {
  const u = (await db.query(`insert into auth.users (email, created_at) values ($1, now() - make_interval(days => $2)) returning id`, [email, daysAgo])).rows[0];
  await db.query(`insert into public.profiles (id, role, full_name) values ($1, $2, $3)`, [u.id, role, name]);
  return u.id;
}
// Existing Athlevo people (before billing exists).
const COACH = await addUser("coach.dean@athlevo-demo.test", "Coach Dean", "admin", 400);
const LEGACY = await addUser("carlo.mendoza@athlevo-demo.test", "Carlo Mendoza", "athlete", 160);
await db.query(`insert into public.coach_athlete_assignments (coach_id, athlete_id, status, permission_level) values ($1, $2, 'active', 'read_write')`, [COACH, LEGACY]);
await db.query(`insert into public.coaching_enrollments (athlete_id, tier, billing_period, price_cents, period_start, period_end) values ($1, 'guided', 'monthly', 199800, current_date - 12, current_date + 18)`, [LEGACY]);
passwords.set("coach.dean@athlevo-demo.test", "demo-coach-pass");
passwords.set("carlo.mendoza@athlevo-demo.test", "demo-legacy-pass");
// The billing migration: every account above becomes legacy/manual and protected.
await db.exec(read("db/whop-billing/20261218000100_whop_coaching_billing.sql"));
for (const f of ["20261221000100_athlevo_coaching_offer", "20261221000200_self_serve_trial", "20261223000100_signup_auto_assignment", "20261223000200_manual_renewals",
  "20261223000300_manual_trials", "20261224000200_paid_before_registering", "20261225000100_trial_never_replaces_manual_billing", "20261227000100_direct_checkout"]) await db.exec(read(`db/whop-billing/${f}.sql`));

/* ── Supabase REST stand-in (the subset the code uses) ─────────────────── */
const IDENT = /^[a-z_][a-z0-9_]*$/;
function filters(params) {
  const where = [], vals = [];
  for (const [k, raw] of params) {
    if (["select", "order", "limit", "offset", "on_conflict"].includes(k)) continue;
    if (!IDENT.test(k)) throw new Error("bad column " + k);
    const dot = raw.indexOf(".");
    const op = raw.slice(0, dot), v = raw.slice(dot + 1);
    if (op === "is") where.push(`${k} is ${v === "null" ? "null" : v === "true" ? "true" : "false"}`);
    else if (op === "in") {
      const items = v.replace(/^\(|\)$/g, "").split(",").filter(Boolean);
      where.push(`${k}::text in (${items.map(x => (vals.push(x), "$" + vals.length)).join(",") || "null"})`);
    } else {
      const sym = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" }[op];
      if (!sym) throw new Error("bad op " + op);
      vals.push(v); where.push(`${k} ${sym} $${vals.length}`);
    }
  }
  return { where: where.length ? " where " + where.join(" and ") : "", vals };
}
function cols(sel) {
  if (!sel || sel === "*" || /[()]/.test(sel)) return "*";
  return sel.split(",").map(c => c.trim()).filter(c => IDENT.test(c)).join(",") || "*";
}
const asParam = v => (v !== null && typeof v === "object" && !(v instanceof Date)) ? JSON.stringify(v) : v;
async function rest(method, path, body, prefer) {
  const [tablePart, qs] = path.split("?");
  const params = [...new URLSearchParams(qs || "")];
  if (tablePart.startsWith("rpc/")) {
    const fn = tablePart.slice(4);
    if (!IDENT.test(fn)) throw new Error("bad fn");
    const args = Object.entries(body || {});
    const sql = `select * from public.${fn}(${args.map(([k], i) => `${k} => $${i + 1}`).join(", ")})`;
    const r = await db.query(sql, args.map(([, v]) => asParam(v)));
    const p = (await db.query(`select proretset from pg_proc where proname = $1 limit 1`, [fn])).rows[0];
    if (p && p.proretset) return r.rows;
    const row = r.rows[0] || null;
    if (row && Object.keys(row).length === 1 && Object.keys(row)[0] === fn) return row[fn];
    return row;
  }
  const table = tablePart;
  if (!IDENT.test(table)) throw new Error("bad table");
  const q = new Map(params);
  if (method === "GET") {
    const { where, vals } = filters(params);
    let sql = `select ${cols(q.get("select"))} from public.${table}${where}`;
    if (q.get("order")) sql += " order by " + q.get("order").split(",").map(o => { const [c, d] = o.split("."); if (!IDENT.test(c)) throw new Error("bad order"); return `${c} ${d === "desc" ? "desc" : "asc"}`; }).join(", ");
    if (q.get("limit")) sql += " limit " + Number(q.get("limit"));
    return (await db.query(sql, vals)).rows;
  }
  if (method === "POST") {
    const rows = Array.isArray(body) ? body : [body];
    const out = [];
    for (const row of rows) {
      const keys = Object.keys(row).filter(k => IDENT.test(k));
      const r = await db.query(`insert into public.${table} (${keys.join(",")}) values (${keys.map((_, i) => "$" + (i + 1)).join(",")}) returning *`, keys.map(k => asParam(row[k])));
      out.push(...r.rows);
    }
    return prefer && /return=minimal/.test(prefer) ? null : out;
  }
  if (method === "PATCH") {
    const keys = Object.keys(body || {}).filter(k => IDENT.test(k));
    const { where, vals } = filters(params);
    const setSql = keys.map((k, i) => `${k} = $${vals.length + i + 1}`).join(", ");
    const r = await db.query(`update public.${table} set ${setSql}${where} returning *`, [...vals, ...keys.map(k => asParam(body[k]))]);
    return prefer && /return=minimal/.test(prefer) ? null : r.rows;
  }
  throw new Error("method " + method);
}

/* ── Supabase Auth stand-in ────────────────────────────────────────────── */
const b64u = o => Buffer.from(JSON.stringify(o)).toString("base64url");
function tokenFor(user) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return b64u({ alg: "HS256", typ: "JWT" }) + "." + b64u({ sub: user.id, email: user.email, role: "authenticated", aud: "authenticated", exp }) + ".local";
}
function userFromToken(tok) {
  try { const p = JSON.parse(Buffer.from(String(tok).split(".")[1], "base64url").toString()); return p.sub ? p : null; } catch { return null; }
}
async function userRow(id) {
  const r = (await db.query(`select u.id, u.email, u.created_at, p.full_name from auth.users u left join public.profiles p on p.id = u.id where u.id = $1`, [id])).rows[0];
  return r ? { id: r.id, email: r.email, aud: "authenticated", role: "authenticated", created_at: r.created_at, user_metadata: { full_name: r.full_name } } : null;
}
function session(user) {
  return { access_token: tokenFor(user), token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: crypto.randomBytes(16).toString("hex"), user };
}

/* ── Whop sandbox stand-in ─────────────────────────────────────────────── */
const whop = { configs: new Map(), memberships: new Map(), payments: new Map(), seq: 0 };
const wid = p => `${p}_${(++whop.seq).toString(36)}${crypto.randomBytes(5).toString("hex")}`;
const VARIANT_PRICE = { plan_DemoPlan999: "999.00", plan_DemoGuided1998: "1998.00",
  plan_DemoWeekly599: "599.00", plan_DemoMonthly1999: "1999.00", plan_DemoQuarterly4599: "4599.00", plan_DemoOneOnOne4998: "4998.00",
  plan_DemoJoinWeekly599: "599.00", plan_DemoJoinMonthly1999: "1999.00", plan_DemoJoinQuarterly4599: "4599.00" };
function whopApi(method, path, body) {
  let m;
  if (method === "POST" && path === "/checkout_configurations") {
    const v = body.variant || null; // an inline plan (renewal), a fixed no-trial plan (/join) or one of the trial plans
    // Like the live key: it may open checkouts but not create plans. DEMO_WHOP_REFUSE=1 refuses every checkout.
    if ((v && process.env.DEMO_WHOP_CREATE_PLANS === "0") || process.env.DEMO_WHOP_REFUSE === "1") return [403, { error: { type: "forbidden", message: "You are not authorized" } }];
    const c = { id: wid("ch"), plan_id: body.variant_id || wid("plan"), inline: v, trial_days: v ? Number(v.trial_period_days || 0) : /^plan_DemoJoin/.test(body.variant_id) ? 0 : 7, metadata: body.metadata || {}, redirect_url: body.redirect_url, purchase_url: `https://sandbox.whop.com/checkout/${body.variant_id}` };
    whop.configs.set(c.id, c); return [200, c];
  }
  if ((m = path.match(/^\/memberships\/([\w-]+)$/))) {
    const mem = whop.memberships.get(m[1]);
    if (!mem) return [404, { error: "not found" }];
    if (method === "PATCH") { mem.cancel_at_period_end = Boolean(body.cancel_at_period_end); mem.canceled_at = mem.cancel_at_period_end ? iso(now()) : null; mem.updated_at = iso(now()); }
    return [200, mem];
  }
  if ((m = path.match(/^\/payments\/([\w-]+)$/))) { const p = whop.payments.get(m[1]); return p ? [200, p] : [404, {}]; }
  return [404, { error: "not emulated" }];
}
async function deliver(type, data) {
  const id = wid("msg");
  const ts = String(Math.floor(Date.now() / 1000));
  const raw = JSON.stringify({ id, type, timestamp: iso(now()), data });
  const sig = crypto.createHmac("sha256", WEBHOOK_SECRET).update(`${id}.${ts}.${raw}`).digest("base64");
  const r = await fetch(`${ORIGIN}/api/whop/webhook`, { method: "POST", headers: { "content-type": "application/json", "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": `v1,${sig}` }, body: raw });
  const out = await r.json().catch(() => null);
  console.log(`[whop-emulator] ${type} -> ${r.status} ${JSON.stringify(out)}`);
  return out;
}
// What Whop collects today, plus 12% tax: initial_price and renewal_price together (a scheduled start waits with renewal_price).
const dueToday = c => c.trial_days ? 0 : Math.round(Number(c.inline ? c.inline.initial_price + (c.inline.metadata && c.inline.metadata.subscription_starts_at ? 0 : c.inline.renewal_price) : VARIANT_PRICE[c.plan_id]) * 112) / 100;
function payment(mem, c, t, extra = {}) {
  const pay = Object.assign({ id: wid("pay"), status: "paid", substatus: "succeeded", membership_id: mem.id, membership: { id: mem.id }, plan: { id: mem.plan.id }, metadata: mem.metadata,
    total: { amount: dueToday(c).toFixed(2), currency: "php" }, currency: "php", paid_at: iso(t), created_at: iso(t), billing_reason: "subscription_create" }, extra);
  whop.payments.set(pay.id, pay);
  return pay;
}
async function completeCheckout(configId, declined) {
  const c = whop.configs.get(configId);
  if (!c) throw new Error("unknown checkout");
  const t = now();
  const end = t + (c.trial_days || Number(c.inline && c.inline.billing_period) || 30) * DAY;
  const mem = {
    id: wid("mem"), status: c.trial_days ? "trialing" : "active", cancel_at_period_end: false, plan: { id: c.plan_id }, product: { id: "prod_DemoCoaching" },
    user: { id: wid("user") }, metadata: c.metadata, created_at: iso(t), updated_at: iso(t),
    current_period_start: iso(t), current_period_end: iso(end), renewal_period_start: iso(t), renewal_period_end: iso(end),
    manage_url: `https://sandbox.whop.com/billing/manage/${configId}`
  };
  whop.memberships.set(mem.id, mem);
  if (declined) {
    mem.status = "past_due";
    await deliver("payment.failed", payment(mem, c, t, { status: "open", substatus: "failed", paid_at: null, failure_message: "Your card was declined." }));
    whop.memberships.delete(mem.id);
    return null;
  }
  await deliver("membership.activated", mem);
  if (!c.trial_days) await deliver("payment.succeeded", payment(mem, c, t));
  return mem;
}
async function chargeFirstPayment(email) {
  const u = (await db.query(`select s.whop_membership_id from public.coaching_subscriptions s join auth.users u on u.id = s.athlete_id where u.email = $1 order by s.created_at desc limit 1`, [email])).rows[0];
  const mem = u && whop.memberships.get(u.whop_membership_id);
  if (!mem) throw new Error("no membership for " + email);
  const t = now();
  Object.assign(mem, { status: "active", current_period_start: iso(t), current_period_end: iso(t + 30 * DAY), renewal_period_start: iso(t), renewal_period_end: iso(t + 30 * DAY), updated_at: iso(t) });
  const pay = { id: wid("pay"), status: "paid", substatus: "succeeded", membership_id: mem.id, membership: { id: mem.id }, plan: { id: mem.plan.id }, metadata: mem.metadata,
    total: { amount: VARIANT_PRICE[mem.plan.id], currency: "php" }, currency: "php", paid_at: iso(t), created_at: iso(t), billing_reason: "subscription_cycle" };
  whop.payments.set(pay.id, pay);
  await deliver("payment.succeeded", pay);
  await deliver("membership.updated", mem);
  return pay;
}
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input));
  if (url.host === "sandbox-api.whop.com") {
    const [code, data] = whopApi((init.method || "GET").toUpperCase(), url.pathname.replace(/^\/api\/v1/, ""), init.body ? JSON.parse(init.body) : null);
    return new Response(JSON.stringify(data), { status: code, headers: { "content-type": "application/json" } });
  }
  if (url.host === "api.whop.com") throw new Error("live Whop is blocked in the local demo");
  return realFetch(input, init);
};

/* ── the real server code ─────────────────────────────────────────────── */
const { makeCoachingBillingHandler, makeSupabaseService } = await import(pathToFileURL(join(ROOT, "lib/server/whopCoachingEndpoint.js")).href);
const { makeTrialOps } = await import(pathToFileURL(join(ROOT, "lib/server/coachStudio/trials.js")).href);
const webhookHandler = (await import(pathToFileURL(join(ROOT, "api/whop/webhook.js")).href)).default;
const sentEmails = [];
const billing = makeCoachingBillingHandler({
  now,
  sendEmail: async (msg, opts) => { sentEmails.push({ msg, key: opts && opts.idempotencyKey, at: iso(now()) }); console.log(`[email] ${msg.subject} -> ${msg.to}`); return "sent"; }
});
const service = makeSupabaseService();
const trialOps = makeTrialOps({ sbRead: p => service.read(p), sbWrite: (p, m, b) => service.write(p, m, b, "return=representation"), env: process.env, now });

/* ── HTTP ──────────────────────────────────────────────────────────────── */
function wrapRes(res) {
  res.status = c => { res.statusCode = c; return res; };
  res.json = b => { if (!res.headersSent) res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(b)); return res; };
  return res;
}
async function bodyOf(req) { const ch = []; for await (const c of req) ch.push(c); const s = Buffer.concat(ch).toString(); try { return s ? JSON.parse(s) : {}; } catch { return {}; } }
const json = (res, code, b) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(b == null ? "" : JSON.stringify(b)); };
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json", ".json": "application/json", ".woff2": "font/woff2" };
const PRIVATE = /^\/(?:api|lib|db|scripts|tests|node_modules|docs|security|migrations)\//;

const ELEMENTS_STANDIN = `
window.WhopElements = function () { return { checkout: { create: function (o) { return { create: function () { return { mount: function (sel) {
  var box = document.querySelector(sel); box.innerHTML = "";
  box.insertAdjacentHTML("beforeend", '<div style="font:600 11px/1.3 -apple-system,sans-serif;letter-spacing:.05em;text-transform:uppercase;color:#7a5b00;background:#fff4cc;border-radius:8px;padding:6px 8px;margin-bottom:12px">Local stand-in for Whop\\'s sandbox checkout · on staging this is Whop\\'s own secure form</div>'
   + '<div style="font:600 15px -apple-system,sans-serif;margin-bottom:10px">Payment method</div>'
   + '<div style="display:flex;gap:8px;margin-bottom:12px"><span style="flex:1;border:2px solid #111;border-radius:10px;padding:10px;text-align:center;font:600 14px -apple-system,sans-serif">Card</span><span style="flex:1;border:1px solid #ccc;border-radius:10px;padding:10px;text-align:center;font:600 14px -apple-system,sans-serif;background:#000;color:#fff"> Pay</span></div>'
   + '<label style="display:block;font:13px -apple-system,sans-serif;color:#555">Card number<input value="4242 4242 4242 4242" readonly style="display:block;width:100%;box-sizing:border-box;margin:4px 0 10px;padding:12px;border:1px solid #ccc;border-radius:10px;font:16px ui-monospace,monospace"></label>'
   + '<div style="display:flex;gap:8px"><label style="flex:1;font:13px -apple-system,sans-serif;color:#555">Expiry<input value="12 / 30" readonly style="display:block;width:100%;box-sizing:border-box;margin:4px 0 10px;padding:12px;border:1px solid #ccc;border-radius:10px;font:16px ui-monospace,monospace"></label><label style="flex:1;font:13px -apple-system,sans-serif;color:#555">CVC<input value="123" readonly style="display:block;width:100%;box-sizing:border-box;margin:4px 0 10px;padding:12px;border:1px solid #ccc;border-radius:10px;font:16px ui-monospace,monospace"></label></div>'
   + '<div data-due style="font:13px -apple-system,sans-serif;color:#555;margin:4px 0 12px"></div>');
  fetch("/__whop/config?id=" + encodeURIComponent(o.checkoutConfiguration)).then(function (r) { return r.json(); }).then(function (c) {
    box.querySelector("[data-due]").innerHTML = "Due today: <b>₱" + Number(c.due_today).toLocaleString("en-PH", { minimumFractionDigits: 2 }) + "</b>" + (c.trial_days ? " · " + c.trial_days + "-day free trial" : " · no free trial");
    b.textContent = c.trial_days ? "Start free trial" : "Pay and subscribe";
  });
  var b = document.createElement("button"); b.className = "cb-btn"; b.type = "button"; b.textContent = "Continue";
  b.onclick = async function () { b.disabled = true; b.textContent = "Processing…";
    var r = await fetch("/__whop/complete", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ config: o.checkoutConfiguration }) });
    if (r.ok) o.onComplete && o.onComplete(); else { b.disabled = false; b.textContent = "Try again"; } };
  box.appendChild(b);
} }; } }; } } }; };`;

function emailPage() {
  const e = sentEmails[sentEmails.length - 1];
  if (!e) return "<p>No reminder sent yet.</p>";
  const esc = s => String(s).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
  return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Reminder email</title>
<body style="margin:0;background:#f2f2f2;font:15px/1.5 -apple-system,sans-serif">
<div style="background:#fff;padding:14px 16px;border-bottom:1px solid #ddd"><div style="font-size:12px;color:#777">From: Athlevo · To: ${esc(e.msg.to.join(", "))} · ${esc(new Date(e.at).toLocaleString("en-PH", { timeZone: "Asia/Manila", dateStyle: "medium", timeStyle: "short" }))}</div>
<div style="font-weight:700;font-size:17px;margin-top:4px">${esc(e.msg.subject)}</div></div>
<div style="background:#fff;margin:12px;padding:4px 16px;border-radius:12px">${e.msg.html}</div>
<div style="font-size:11px;color:#888;margin:0 16px">Rendered from the exact HTML the reminder job produced (idempotency key ${esc(e.key)}). Email sending is captured locally, not sent.</div></body>`;
}

http.createServer(async (rq, rs) => {
  const res = wrapRes(rs);
  const url = new URL(rq.url, ORIGIN);
  const p = url.pathname;
  try {
    // Supabase stand-in
    if (p.startsWith("/sb/auth/v1/")) {
      const sub = p.slice("/sb/auth/v1".length);
      if (sub === "/signup" && rq.method === "POST") {
        const b = await bodyOf(rq);
        const email = String(b.email || "").toLowerCase();
        if ((await db.query(`select 1 from auth.users where lower(email) = $1`, [email])).rows.length) return json(res, 422, { msg: "User already registered", error_code: "user_already_exists" });
        const u = (await db.query(`insert into auth.users (email) values ($1) returning id`, [email])).rows[0];
        await db.query(`insert into public.profiles (id, role, full_name) values ($1, 'athlete', $2)`, [u.id, (b.data && b.data.full_name) || null]);
        passwords.set(email, b.password);
        return json(res, 200, session(await userRow(u.id)));
      }
      if (sub === "/token" && rq.method === "POST") {
        const b = await bodyOf(rq);
        const email = String(b.email || "").toLowerCase();
        const u = (await db.query(`select id from auth.users where lower(email) = $1`, [email])).rows[0];
        if (!u || passwords.get(email) !== b.password) return json(res, 400, { error: "invalid_grant", error_description: "Invalid login credentials", msg: "Invalid login credentials" });
        return json(res, 200, session(await userRow(u.id)));
      }
      if (sub === "/user") {
        const tok = String(rq.headers.authorization || "").replace(/^Bearer /, "");
        const t = userFromToken(tok); const u = t && await userRow(t.sub);
        return u ? json(res, 200, u) : json(res, 401, { msg: "invalid token" });
      }
      if (sub.startsWith("/admin/users/")) { const u = await userRow(decodeURIComponent(sub.slice(13))); return u ? json(res, 200, u) : json(res, 404, {}); }
      if (sub === "/logout") return json(res, 204, null);
      return json(res, 404, { msg: "not emulated" });
    }
    if (p.startsWith("/sb/rest/v1/")) {
      if (rq.headers.apikey !== SERVICE_KEY) return json(res, 401, { message: "service role only in the demo" });
      const out = await rest(rq.method, p.slice("/sb/rest/v1/".length) + url.search, rq.method === "GET" ? null : await bodyOf(rq), rq.headers.prefer);
      return out == null ? json(res, 204, null) : json(res, 200, out);
    }
    // Real handlers
    if (p === "/api/whop/webhook") return await webhookHandler(Object.assign(rq, { query: Object.fromEntries(url.searchParams) }), res);
    if (p === "/api/providers" && url.searchParams.get("action") === "coaching_billing") {
      const body = rq.method === "POST" ? await bodyOf(rq) : undefined;
      return await billing({ method: rq.method, headers: rq.headers, query: Object.fromEntries(url.searchParams), body }, res);
    }
    if (p === "/api/coach-studio") {
      const t = userFromToken(String(rq.headers.authorization || "").replace(/^Bearer /, ""));
      if (!t) return json(res, 401, { error: "Please sign in." });
      const prof = (await db.query(`select full_name, role from public.profiles where id = $1`, [t.sub])).rows[0];
      if (!prof || !["admin", "coach"].includes(prof.role)) return json(res, 403, { error: "Coach Studio is for coaches." });
      const ctx = { userId: t.sub, role: prof.role };
      const op = rq.method === "POST" ? null : url.searchParams.get("op");
      if (op === "bootstrap") return json(res, 200, { me: { id: t.sub, name: prof.full_name, role: prof.role }, staff: [{ id: COACH, name: "Coach Dean", role: "admin" }], options: {}, schema_ready: true, settings: {}, setting_defs: {} });
      if (op === "unread") return json(res, 200, { unread: 0 });
      if (op === "trials") { const [c, b] = await trialOps.opTrials(ctx, Object.fromEntries(url.searchParams)); return json(res, c, b); }
      if (rq.method === "POST") {
        const b = await bodyOf(rq);
        const fn = { trial_invite_create: trialOps.opInviteCreate, trial_invite_revoke: trialOps.opInviteRevoke }[b.op];
        if (fn) { const [c, out] = await fn(ctx, b); return json(res, c, out); }
      }
      return json(res, 200, { schema_ready: true, note: "This page is not part of the billing demo." });
    }
    // Whop stand-in for the browser
    if (p === "/__whop/elements.js") { res.writeHead(200, { "Content-Type": "text/javascript" }); return res.end(ELEMENTS_STANDIN); }
    if (p === "/__whop/config") { const c = whop.configs.get(url.searchParams.get("id")); return c ? json(res, 200, { due_today: dueToday(c), trial_days: c.trial_days, plan: c.inline || c.plan_id }) : json(res, 404, {}); }
    if (p === "/__whop/complete" && rq.method === "POST") { const b = await bodyOf(rq); const m = await completeCheckout(b.config, b.declined); return json(res, m ? 200 : 402, { ok: Boolean(m), membership: m && m.id }); }
    // Demo controls
    if (p === "/__demo/advance") { offsetMs += Number(url.searchParams.get("days") || 0) * DAY + Number(url.searchParams.get("hours") || 0) * 3600e3; return json(res, 200, { now: iso(now()) }); }
    if (p === "/__demo/reminders") return await billing({ method: "GET", headers: { authorization: `Bearer ${CRON_SECRET}` }, query: { op: "reminders" } }, res);
    if (p === "/__demo/charge") { const pay = await chargeFirstPayment(String(url.searchParams.get("email") || "").toLowerCase()); return json(res, 200, { ok: true, payment: pay.id }); }
    if (p === "/__demo/email") { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); return res.end(emailPage()); }
    if (p === "/__demo/state") return json(res, 200, { now: iso(now()), subscriptions: (await db.query(`select s.kind, s.billing_period, s.price_cents, s.status, s.tier, s.trial_ends_at, s.first_paid_at, u.email from public.coaching_subscriptions s join auth.users u on u.id = s.athlete_id order by s.created_at`)).rows, enrollments: (await db.query(`select e.tier, e.status, e.source, e.period_start, e.period_end, u.email from public.coaching_enrollments e join auth.users u on u.id = e.athlete_id order by e.created_at`)).rows, assignments: (await db.query(`select a.status, u.email from public.coach_athlete_assignments a join auth.users u on u.id = a.athlete_id`)).rows, webhooks: (await db.query(`select event_type, status, attempts from public.whop_webhook_events order by received_at`)).rows });
    // Static pages
    const file = p === "/" ? "/index.html" : (p === "/trial" || p === "/trial/" || p === "/trial/complete") ? "/trial.html" : (p === "/join" || p === "/join/" || p === "/join/complete") ? "/join.html" : (p === "/subscription" || p === "/subscription/") ? "/subscription.html" : p;
    if (PRIVATE.test(file)) { res.writeHead(404); return res.end(); }
    const full = join(ROOT, decodeURIComponent(file));
    if (!full.startsWith(ROOT) || !existsSync(full) || statSync(full).isDirectory()) { res.writeHead(404); return res.end("Not found"); }
    let data = readFileSync(full);
    if (extname(full) === ".html") {
      data = Buffer.from(String(data).replace(/(<script src="\/js\/appEnvironment\.js[^"]*"><\/script>)/,
        `$1<script>window.AthlevoDeploy.supabaseUrl = location.origin + "/sb";</script>` + (file === "/trial.html" || file === "/join.html" ? `<script src="/__whop/elements.js"></script>` : "")));
    }
    res.writeHead(200, { "Content-Type": TYPES[extname(full)] || "application/octet-stream", "Cache-Control": "no-store" });
    res.end(data);
  } catch (err) {
    console.error("[demo]", err);
    json(res, 500, { error: String(err && err.message) });
  }
}).listen(PORT, "127.0.0.1", () => {
  console.log(`Whop coaching billing demo on ${ORIGIN}`);
  console.log(`Coach Studio: ${ORIGIN}/coach-studio.html#/trials  (coach.dean@athlevo-demo.test / demo-coach-pass)`);
});
