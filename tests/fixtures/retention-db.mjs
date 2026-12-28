/*
 * An in-memory PostgreSQL with the tables the Retention Engine reads, and a stand-in for the part of
 * Supabase's REST API the code uses. Shared by tests/retention-db.test.mjs and the local preview
 * (scripts/staging/retention-local-demo.mjs). Never connects to anything.
 */
import { read, loadPGlite } from "./business-db.mjs";
export { loadPGlite };
export const RETENTION = "db/retention/20261227000100_retention_engine";
export const CONTROLS = "db/retention/20261227000200_notification_controls";
export const MILESTONES = "db/retention/20261227000300_milestone_control";

export const REVIEWS = "db/retention/20261227000400_progress_reviews";

export async function openRetentionDb(PGlite, { migrate = true } = {}) {
  const db = new PGlite();
  await db.exec(read("tests/fixtures/whop-billing-db-stubs.sql"));
  await db.exec(read("db/coach-studio/20261216000100_coach_studio_phase1.sql"));
  await db.exec(read("db/coach-studio/20261217000200_push_subscriptions.sql"));
  await db.exec(`
    alter table public.profiles add column if not exists created_at timestamptz default now(), add column if not exists onboarding_complete boolean default true,
      add column if not exists onboarding_step integer, add column if not exists goal text, add column if not exists target_race text, add column if not exists race_date date, add column if not exists race_type text,
      add column if not exists target_time text, add column if not exists primary_sport text, add column if not exists experience_years text, add column if not exists weekly_distance text,
      add column if not exists training_days text, add column if not exists available_days text, add column if not exists work_schedule text, add column if not exists preferred_training_time text, add column if not exists location text,
      add column if not exists age integer, add column if not exists coaching_title text, add column if not exists strava_connected boolean default false, add column if not exists device text, add column if not exists profile_photo_url text, add column if not exists free_tier_started_at timestamptz;
    create table if not exists public.training_sessions (id uuid primary key default gen_random_uuid(), user_id uuid not null, session_date date, title text, sport text default 'run', session_type text,
      duration_minutes integer, distance_km numeric, intensity text, purpose text, instructions jsonb, warmup jsonb, main_set jsonb, cooldown jsonb, pace_guidance text, heart_rate_guidance text, fueling_guidance text,
      adjustment_rules jsonb, coach_reasoning text, status text default 'planned', source text, plan_week_start date, created_at timestamptz default now(), updated_at timestamptz default now(), training_plan_id uuid,
      phase text, weeks_until_race integer, week_focus text, day text, description text, target_rpe text, notes text, owner_type text, created_by uuid, updated_by uuid, requires_coach_approval boolean, structure jsonb,
      coach_draft boolean default false, published_at timestamptz, slot smallint default 0, strength jsonb);
    create table if not exists public.workout_execution_records (id uuid primary key default gen_random_uuid(), user_id uuid not null, training_session_id uuid, status text, completed_at timestamptz default now(),
      actual_duration_minutes integer, actual_distance_km numeric, actual_rpe integer, overall_feeling text, pain_present boolean default false, pain_location text, pain_severity integer, athlete_notes text,
      modification_reason text, skip_reason text, adjust_remaining_week boolean, as_prescribed boolean, original_session_snapshot jsonb, imported_activity_id uuid, created_at timestamptz default now(), updated_at timestamptz default now(),
      actual_average_pace text, actual_average_hr integer, manual_activity_override boolean, screenshot_paths text[] default '{}', actual_performance jsonb);
    create table if not exists public.daily_readiness (id uuid primary key default gen_random_uuid(), user_id uuid not null, readiness_date date not null, sleep_quality smallint, energy smallint, muscle_soreness smallint,
      mental_stress smallint, pain_present boolean default false, pain_location text, pain_severity smallint, notes text, created_at timestamptz default now(), updated_at timestamptz default now(), unique (user_id, readiness_date));
    create table if not exists public.activities (id uuid primary key default gen_random_uuid(), user_id uuid not null, source text default 'intervals', external_activity_id text, name text, sport_type text default 'Run', activity_type text,
      distance_meters numeric, moving_time_seconds integer, elapsed_time_seconds integer, elevation_gain_meters numeric, average_speed_mps numeric, max_speed_mps numeric, average_heartrate numeric, max_heartrate numeric,
      average_cadence numeric, start_date timestamptz, timezone text, trainer boolean, commute boolean, private boolean, raw_data jsonb default '{}', imported_at timestamptz default now(), updated_at timestamptz default now());
    create table if not exists public.coach_messages (id uuid primary key default gen_random_uuid(), coach_id uuid, athlete_id uuid, sender_user_id uuid, sender_role text, body text, attachments jsonb default '[]', read_at timestamptz, created_at timestamptz default now());
    create table if not exists public.coach_attention_reviews (id uuid primary key default gen_random_uuid(), coach_id uuid not null, athlete_id uuid not null, alert_key text not null, reviewed_at timestamptz default now(), unique (coach_id, athlete_id, alert_key));
    create table if not exists public.race_results (id uuid primary key default gen_random_uuid(), user_id uuid, race_type text, race_date date, created_at timestamptz default now(), distance_meters numeric, duration_seconds integer, activity_id uuid, source text);
    create table if not exists public.activation_events (id uuid primary key default gen_random_uuid(), user_id uuid, event_name text, event_kind text, properties jsonb, metadata jsonb, created_at timestamptz default now());
    create table if not exists public.provider_accounts (id uuid primary key default gen_random_uuid(), user_id uuid not null, provider text, status text, last_sync_at timestamptz, last_sync_status text, connected_at timestamptz default now(), updated_at timestamptz default now());
    create table if not exists public.plan_signups (id uuid primary key default gen_random_uuid(), product_id text, amount_cents integer, currency text, entitlement_days integer, paid_at timestamptz, paid_through timestamptz, status text, customer_email text, livemode boolean, refunded_at timestamptz, metadata jsonb);
    alter table public.coaching_enrollments add column if not exists is_trial boolean not null default false;`);
  if (migrate) { await db.exec(read(RETENTION + ".sql")); await db.exec(read(CONTROLS + ".sql")); await db.exec(read(MILESTONES + ".sql")); await db.exec(read(REVIEWS + ".sql")); }
  return db;
}

const NAME = /^[a-z_][a-z0-9_]*$/;
const ident = n => { if (!NAME.test(n)) throw new Error("bad name " + n); return `"${n}"`; };
const OPS = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" };

/** Answers PostgREST paths from the database: [status, rows]. */
export function makeRest(db) {
  const types = new Map();
  async function typesOf(table) {
    if (!types.has(table)) types.set(table, new Map((await db.query("select column_name c, format_type(a.atttypid, a.atttypmod) t from information_schema.columns i join pg_attribute a on a.attrelid = ('public.' || quote_ident($1))::regclass and a.attname = i.column_name where i.table_schema = 'public' and i.table_name = $1", [table])).rows.map(r => [r.c, r.t])));
    return types.get(table);
  }
  const cond = (T, k, raw, vals) => {
    const json = /^([a-z_]+)->([a-z_]+)$/.exec(k);
    if (json && raw === "is.null") return `${ident(json[1])}->'${json[2]}' is null`;
    const not = raw.startsWith("not."), body = not ? raw.slice(4) : raw, dot = body.indexOf("."), op = body.slice(0, dot), v = body.slice(dot + 1);
    const t = T.get(k); if (!t) throw Object.assign(new Error("no column " + k), { code: "42703" });
    let sql;
    if (op === "is") sql = `${ident(k)} is ${{ null: "null", true: "true", false: "false" }[v]}`;
    else if (op === "in") { vals.push(v.slice(1, -1).split(",").map(x => x.replace(/^"|"$/g, ""))); sql = `${ident(k)}::text = any($${vals.length})`; }
    else if (op === "like" || op === "ilike") { vals.push(v.replace(/\*/g, "%")); sql = `${ident(k)} ${op} $${vals.length}`; }
    else { if (!OPS[op]) throw new Error("op " + op); vals.push(v); sql = `${ident(k)} ${OPS[op]} ($${vals.length}::text)::${t}`; }
    return not ? `not (${sql})` : sql;
  };
  async function where(table, params, vals) {
    const T = await typesOf(table), out = [];
    if (!T.size) throw Object.assign(new Error("missing table " + table), { code: "42P01" });
    for (const [k, v] of params) {
      if (["select", "order", "limit", "offset", "on_conflict", "columns"].includes(k)) continue;
      if (k === "or") {
        out.push("(" + v.slice(1, -1).split(/,(?![^(]*\))/).map(c => { const i = c.indexOf("."); return cond(T, c.slice(0, i), c.slice(i + 1), vals); }).join(" or ") + ")");
      } else out.push(cond(T, k, v, vals));
    }
    return out.length ? " where " + out.join(" and ") : "";
  }
  const cols = sel => !sel || sel === "*" ? "*" : sel.split(",").map(c => {
    const m = /^(?:([a-z_]+):)?([a-z_]+)((?:->>?[A-Za-z_]+)*)$/.exec(c.trim()); if (!m) throw new Error("select " + c);
    const path = [...m[3].matchAll(/(->>?)([A-Za-z_]+)/g)].map(p => `${p[1]}'${p[2]}'`).join("");
    return ident(m[2]) + path + (m[1] ? " as " + ident(m[1]) : path ? " as " + ident(m[3].split(/->>?/).pop()) : "");
  }).join(",");
  const plain = rows => rows.map(r => r.j);
  const param = (v, t) => v !== null && typeof v === "object" ? (/\[\]$/.test(t || "") ? v : JSON.stringify(v)) : v;
  return async function rest(method, path, body, prefer = "") {
    const [table, qs = ""] = path.split("?"), params = [...new URLSearchParams(qs)], q = new Map(params), vals = [];
    try {
      if (table.startsWith("rpc/")) {
        const args = Object.entries(body || {});
        const r = await db.query(`select public.${ident(table.slice(4))}(${args.map(([k], i) => `${ident(k)} => $${i + 1}`).join(",")}) r`, args.map(([, v]) => param(v)));
        return [200, r.rows[0].r ?? null];
      }
      const T = await typesOf(table);
      if (method === "GET") {
        const w = await where(table, params, vals);
        const order = q.get("order") ? " order by " + q.get("order").split(",").map(o => { const [c, d] = o.split("."); return ident(c) + (d === "desc" ? " desc" : ""); }).join(",") : "";
        return [200, plain((await db.query(`select to_jsonb(q) j from (select ${cols(q.get("select"))} from public.${ident(table)}${w}${order} limit ${Math.min(1000, Number(q.get("limit") || 1000))} offset ${Number(q.get("offset") || 0)}) q`, vals)).rows)];
      }
      let rows = [];
      if (method === "POST") {
        for (const row of [].concat(body)) {
          const keys = Object.keys(row), on = q.get("on_conflict"), v = keys.map(k => param(row[k], T.get(k)));
          const conflict = !on ? "" : ` on conflict (${on.split(",").map(ident).join(",")}) do ` + (/ignore-duplicates/.test(prefer) ? "nothing" : "update set " + keys.map(k => `${ident(k)} = excluded.${ident(k)}`).join(","));
          rows.push(...plain((await db.query(`with q as (insert into public.${ident(table)} (${keys.map(ident).join(",")}) values (${keys.map((_, i) => "$" + (i + 1)).join(",")})${conflict} returning *) select to_jsonb(q) j from q`, v)).rows));
        }
      } else if (method === "PATCH") {
        const keys = Object.keys(body); keys.forEach(k => vals.push(param(body[k], T.get(k))));
        const set = keys.map((k, i) => `${ident(k)} = $${i + 1}`).join(",");
        rows = plain((await db.query(`with q as (update public.${ident(table)} set ${set}${await where(table, params, vals)} returning *) select to_jsonb(q) j from q`, vals)).rows);
      } else if (method === "DELETE") {
        rows = plain((await db.query(`with q as (delete from public.${ident(table)}${await where(table, params, vals)} returning *) select to_jsonb(q) j from q`, vals)).rows);
      }
      return [method === "POST" ? 201 : 200, /return=minimal/.test(prefer) ? null : rows];
    } catch (e) {
      if (process.env.REST_DEBUG) console.error("[rest]", method, path, e.message);
      return [e.code === "42P01" ? 404 : ["23P01", "23505"].includes(e.code) ? 409 : 400, { message: e.message, code: e.code }];
    }
  };
}
/** sbRead / sbWrite / rpc in the shape api/providers/index.js gives the handlers. */
export function service(db) {
  const rest = makeRest(db);
  const wrap = ([status, data]) => status < 300 ? { ok: true, status, rows: Array.isArray(data) ? data : [] } : { ok: false, status, rows: [], error: data.message };
  return {
    rest,
    sbRead: async p => wrap(await rest("GET", p)),
    sbWrite: async (p, m, b, prefer) => wrap(await rest(m, p, b, prefer)),
    rpc: async (fn, args) => { const [s, d] = await rest("POST", "rpc/" + fn, args); if (s >= 300) throw new Error(d.message); return d; }
  };
}
