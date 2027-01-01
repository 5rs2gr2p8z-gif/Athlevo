/*
 * An in-memory PostgreSQL with the billing tables and the Business migration, behind the few PostgREST
 * calls the server makes. Used by tests/business-db.test.mjs. Never connects to anything.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
export const read = f => readFileSync(join(ROOT, f), "utf8");
export const MIGRATION = "db/business/20261224000100_business_phase1";
export const OPERATIONS = "db/business/20261225000100_business_operations";
export const ADS = "db/business/20261225000200_business_ads_daily";
export const EXPENSES = "db/business/20261224000300_business_expenses";
export const CRM = "db/business/20261224000200_business_crm";

export async function loadPGlite() {
  try {
    const req = createRequire(join(process.env.PGLITE_DIR || ROOT, "package.json"));
    return (await import(pathToFileURL(req.resolve("@electric-sql/pglite")).href)).PGlite;
  } catch { return null; }
}
export async function openDb(PGlite, { business = true } = {}) {
  const db = new PGlite();
  await db.exec(read("tests/fixtures/whop-billing-db-stubs.sql"));
  await db.exec(read("db/coach-studio/20261216000100_coach_studio_phase1.sql"));
  for (const f of ["20261218000100_whop_coaching_billing", "20261221000100_athlevo_coaching_offer", "20261221000200_self_serve_trial", "20261223000100_signup_auto_assignment", "20261223000200_manual_renewals", "20261223000300_manual_trials"])
    await db.exec(read("db/whop-billing/" + f + ".sql"));
  await db.exec(`
    create table if not exists public.plan_signups (id uuid primary key default gen_random_uuid(), reference_number text, provider text, provider_payment_id text, status text, product_id text,
      amount_cents integer, currency text default 'PHP', entitlement_days integer, payment_method_type text, customer_name text, customer_email text, livemode boolean, paid_at timestamptz,
      paid_through timestamptz, refunded_at timestamptz, metadata jsonb, created_at timestamptz default now(), partner_code text);
    alter table public.payment_transactions add column if not exists provider_payment_id text, add column if not exists reference_number text, add column if not exists payment_method_type text,
      add column if not exists paid_at timestamptz, add column if not exists refunded_at timestamptz;`);
  await db.exec("alter table auth.users add column if not exists email_confirmed_at timestamptz; alter table public.profiles add column if not exists created_at timestamptz not null default '2026-12-05T01:00:00Z'");
  if (business) for (const m of [MIGRATION, CRM, EXPENSES, OPERATIONS, ADS]) await db.exec(read(m + ".sql"));
  return db;
}

const id = n => { if (!/^[a-z_]+$/.test(n)) throw new Error("bad name " + n); return '"' + n + '"'; };
export function postgrest(db) {
  const where = params => {
    const out = [], args = [];
    for (const [k, v] of params) {
      if (["select", "order", "limit", "offset"].includes(k)) continue;
      const m = /^(eq|in|is)\.(.*)$/s.exec(v);
      if (!m) throw new Error("unsupported filter " + v);
      if (m[1] === "is") out.push(`${id(k)} is null`);
      else if (m[1] === "eq") { args.push(m[2]); out.push(/_at$/.test(k) ? `${id(k)} = $${args.length}::timestamptz` : `${id(k)}::text = $${args.length}`); }
      else { args.push(m[2].slice(1, -1).split(",")); out.push(`${id(k)}::text = any($${args.length})`); }
    }
    return { sql: out.length ? " where " + out.join(" and ") : "", args };
  };
  const upsert = (qs, keys) => { const on = new URLSearchParams(qs).get("on_conflict"); return on ? ` on conflict (${id(on)}) do update set ${keys.filter(k => k !== on).map(k => `${id(k)} = excluded.${id(k)}`).join(",")}` : ""; };
  const fail = e => ({ ok: false, status: e.code === "42P01" ? 404 : 400, rows: [], error: e.message });
  const json = v => JSON.parse(JSON.stringify(v, (k, x) => typeof x === "bigint" ? Number(x) : x));
  const run = async (sql, args) => json((await db.query(`with q as (${sql}) select to_jsonb(q) j from q`, args)).rows.map(r => r.j));
  return {
    async sbRead(path) {
      const [table, qs = ""] = path.split("?"), p = new URLSearchParams(qs), w = where(p);
      const order = p.get("order") ? " order by " + p.get("order").split(",").map(o => { const [c, d] = o.split("."); return id(c) + (d === "desc" ? " desc" : ""); }).join(",") : "";
      const cols = (p.get("select") || "*") === "*" ? "*" : p.get("select").split(",").map(id).join(",");
      const limit = Math.min(1000, Number(p.get("limit") || 1000));
      try { return { ok: true, status: 200, rows: (await db.query(`select to_jsonb(q) j from (select ${cols} from public.${id(table)}${w.sql}${order} limit ${limit} offset ${Number(p.get("offset") || 0)}) q`, w.args)).rows.map(r => r.j) }; } catch (e) { return fail(e); }
    },
    async sbWrite(path, method, body) {
      if (Array.isArray(body) && body.length === 1) body = body[0];
      const [table, qs = ""] = path.split("?"), keys = Object.keys(body || {}), vals = keys.map(k => body[k] && typeof body[k] === "object" ? JSON.stringify(body[k]) : body[k]);
      try {
        if (method === "POST") return { ok: true, status: 201, rows: await run(`insert into public.${id(table)} (${keys.map(id).join(",")}) values (${keys.map((_, i) => "$" + (i + 1)).join(",")})${upsert(qs, keys)} returning *`, vals) };
        const w = where(new URLSearchParams(qs));
        if (method === "DELETE") return { ok: true, status: 200, rows: await run(`delete from public.${id(table)}${w.sql} returning *`, w.args) };
        const shifted = w.sql.replace(/\$(\d+)/g, (m, n) => "$" + (Number(n) + vals.length));
        return { ok: true, status: 200, rows: await run(`update public.${id(table)} set ${keys.map((k, i) => `${id(k)} = $${i + 1}`).join(",")}${shifted} returning *`, [...vals, ...w.args]) };
      } catch (e) { return fail(e); }
    },
    async rpc(fn, args) {
      const keys = Object.keys(args), vals = keys.map(k => args[k] && typeof args[k] === "object" ? JSON.stringify(args[k]) : args[k]);
      if (fn === "athlevo_biz_lead_matches") return json((await db.query("select * from public.athlevo_biz_lead_matches()")).rows);
      return json((await db.query(`select public.${id(fn)}(${keys.map((k, i) => `${id(k)} => $${i + 1}`).join(",")}) r`, vals)).rows[0].r);
    }
  };
}
