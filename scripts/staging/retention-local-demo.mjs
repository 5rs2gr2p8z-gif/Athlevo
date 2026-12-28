#!/usr/bin/env node
/**
 * Retention Engine: local preview with made-up athletes (never deployed, never touches staging or production).
 *
 *   PGLITE_DIR=/path/with/node_modules/@electric-sql/pglite node scripts/staging/retention-local-demo.mjs
 *   http://localhost:4390/__demo/as/ana    the athlete app       http://localhost:4390/__demo/as/coach  Coach Studio
 *
 * REAL: the pages, their JavaScript, api/providers/index.js and the database migration (PostgreSQL in memory).
 * STAND-IN: Supabase's REST and sign-in endpoints. Everything lives in memory and is gone when it stops.
 */
import http from "node:http";
import crypto from "node:crypto";
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadPGlite, openRetentionDb, makeRest } from "../../tests/fixtures/retention-db.mjs";
import { addDays, dateKeyIn } from "../../lib/server/coachStudio/engine.js";

const ROOT = resolve(join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
const PORT = Number(process.env.DEMO_PORT || 4390), ORIGIN = `http://localhost:${PORT}`, SERVICE_KEY = "local-demo-service-key";
for (const k of Object.keys(process.env)) if (/^(RESEND|OPENAI|PAYMONGO|POSTHOG|META_|STRAVA|WHOP|VAPID|SUPABASE|INTERVALS)/.test(k)) delete process.env[k];
Object.assign(process.env, { ATHLEVO_ENV: "staging", SUPABASE_URL: `${ORIGIN}/sb`, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY, APP_URL: ORIGIN });
// DEMO_PUSH=on shows the notification choices, with throwaway keys. The demo has no scheduler and only made-up people.
if (process.env.DEMO_PUSH === "on") { const k = (await import("web-push")).default.generateVAPIDKeys(); Object.assign(process.env, { VAPID_PUBLIC_KEY: k.publicKey, VAPID_PRIVATE_KEY: k.privateKey, ATHLEVO_MESSAGE_PUSH: "on", ATHLEVO_ENGAGEMENT_PUSH: "on" }); }

const db = await openRetentionDb(await loadPGlite()), rest = makeRest(db);
// Tables the rest of the app looks at; empty here.
await db.exec("create table public.activity_data_overrides (id uuid, user_id uuid, activity_id uuid, field text, value jsonb, created_at timestamptz); create table public.training_plans (id uuid default gen_random_uuid(), user_id uuid, week_start date, week_end date, status text, updated_at timestamptz); create table public.strava_accounts (user_id uuid, athlete_id bigint, access_token text); create unique index on public.workout_execution_records (user_id, training_session_id)");
const q = (sql, args) => db.query(sql, args).then(r => r.rows);
const today = dateKeyIn(Date.now()), D = n => addDays(today, n);
const dow = (new Date(today + "T00:00:00Z").getUTCDay() + 6) % 7, MON = D(-dow);

/* ── made-up people ── */
const people = {};
async function person(key, name, role = "athlete", extra = {}) {
  const id = (await q("insert into auth.users (email, created_at) values ($1, now() - interval '150 days') returning id", [key + "@athlevo-demo.test"]))[0].id;
  await q("insert into public.profiles (id, role, full_name, email, primary_sport, goal, target_race, race_date, onboarding_complete, onboarding_step) values ($1,$2,$3,$4,'running','Half marathon',$5,$6,true,99)", [id, role, name, key + "@athlevo-demo.test", extra.race || null, extra.raceDate || null]);
  return people[key] = id;
}
const coach = await person("coach", "Coach Dean", "admin");
const Z = (type, min, zone) => ({ type, duration: { unit: "min", value: min }, target: { kind: "zone", zone } });
const plan = [
  ["Easy run", "easy", 45, [Z("steady", 45, "easy")]],
  ["Threshold intervals", "threshold", 62, [Z("warmup", 15, "easy"), { type: "repeat", reps: 4, steps: [Z("work", 7, "threshold"), Z("recovery", 2, "recovery")] }, Z("cooldown", 11, "easy")]],
  null,
  ["Easy run and strides", "easy", 44, [Z("steady", 36, "easy"), { type: "repeat", reps: 6, steps: [Z("work", 0.5, "repetition"), Z("recovery", 0.8, "recovery")] }]],
  ["Steady run", "tempo", 50, [Z("warmup", 15, "easy"), Z("steady", 25, "marathon"), Z("cooldown", 10, "easy")]],
  null,
  ["Long run", "long", 95, [Z("steady", 95, "easy")], { purpose: "Time on your feet at a relaxed effort. This is the run that carries the last third of the race." }]
];
async function athlete(key, name, { skipDays = [], opens = 40, done = 1, checks = 5, phases = true, enrolled = 60, day = null }) {
  const id = await person(key, name, "athlete", { race: "Manila Half Marathon", raceDate: D(52) });
  await q("insert into public.coach_athlete_assignments (coach_id, athlete_id, status, permission_level) values ($1,$2,'active','read_write')", [coach, id]);
  await q("insert into public.coaching_enrollments (athlete_id, tier, billing_period, period_start, period_end, status, renewal_status) values ($1,'guided','monthly',$2,$3,'ended','renewed'),($1,'guided','monthly',$4,$5,'active','upcoming')", [id, D(-enrolled), D(-enrolled + 30), D(-enrolled + 31), D(12)]);
  for (let i = 1; i <= opens; i += 1) if (!skipDays.includes(i)) await q("insert into public.athlete_app_days (user_id, day) values ($1,$2)", [id, D(-i)]);
  for (let i = 1; i <= 12; i += 1) if (i % 7 < checks) await q("insert into public.daily_readiness (user_id, readiness_date, sleep_quality, energy, muscle_soreness, mental_stress) values ($1,$2,4,7,3,3)", [id, D(-i)]);
  if (phases) await q(`insert into public.coaching_phases (athlete_id, name, kind, starts_on, ends_on, focus, low_minutes, high_minutes, anaerobic_minutes, created_by) values
    ($1,'Base','base',$2,$3,'Easy running, five days a week',230,20,3,$8),($1,'Build','build',$4,$5,'Threshold strength for the half',240,60,5,$8),($1,'Peak','peak',$6,$7,'Race-pace sessions',210,75,6,$8),
    ($1,'Taper','taper',$9,$10,'Less volume, same rhythm',150,40,5,$8)`, [id, addDays(MON, -42), addDays(MON, -8), addDays(MON, -7), addDays(MON, 20), addDays(MON, 21), addDays(MON, 41), coach, addDays(MON, 42), D(51)]);
  for (let w = -4; w <= 1; w += 1) for (let i = 0; i < 7; i += 1) {
    const date = addDays(MON, w * 7 + i); if (day && date === today) continue; // that athlete's today is set below
    const p = plan[i]; if (!p) continue;
    const s = (await q("insert into public.training_sessions (user_id, session_date, title, sport, session_type, duration_minutes, structure, purpose, source, coach_draft, published_at) values ($1,$2,$3,'run',$4,$5,$6,$7,'coach',false,now()) returning id", [id, date, p[0], p[1], p[2], JSON.stringify({ v: 1, sport: "run", steps: p[3] }), p[4]?.purpose || null]))[0].id;
    if (date >= today || ((w * 7 + i) * 7919 % 10 + 10) % 10 >= done * 10) continue;
    const at = date + "T22:30:00Z", skipped = w === -1 && i === 4;
    await q("insert into public.workout_execution_records (user_id, training_session_id, status, actual_duration_minutes, actual_distance_km, actual_rpe, overall_feeling, skip_reason, athlete_notes, completed_at, updated_at) values ($1,$2,$3,$4,$5,$6,'as_expected',$7,$8,$9,$9)",
      [id, s, skipped ? "skipped" : "completed", skipped ? null : p[2], skipped ? null : Math.round(p[2] / 5.8 * 10) / 10, skipped ? null : i === 1 ? 7 : 4, skipped ? "schedule" : null, i === 1 && w === 0 ? "Legs felt good. The last repeat was controlled." : null, at]);
    if (!skipped) await q("insert into public.activities (user_id, name, start_date, moving_time_seconds, elapsed_time_seconds, distance_meters, average_heartrate, raw_data) values ($1,$2,$3,$4,$4,$5,148,$6)", [id, p[0], addDays(date, -1) + "T22:00:00Z", p[2] * 60 + 120, p[2] / 5.8 * 1000, JSON.stringify({ training_load: Math.round(p[2] * (i === 1 ? 1.2 : 0.8)), provider_payload: { icu_hr_zone_times: i === 1 ? [600, 1200, 500, 1400, 100, 0, 0] : [900, p[2] * 60 - 1000, 220, 0, 0, 0, 0] } })]);
  }
  for (const s of day || []) {
    const row = (await q("insert into public.training_sessions (user_id, session_date, title, sport, session_type, duration_minutes, structure, strength, pace_guidance, warmup, main_set, cooldown, slot, purpose, fueling_guidance, source, coach_draft, published_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'coach',false,now()) returning id",
      [id, today, s.title, s.sport || "run", s.type, s.min, s.steps ? JSON.stringify({ v: 1, sport: "run", steps: s.steps }) : null, s.strength ? JSON.stringify(s.strength) : null, s.pace || null, JSON.stringify(s.warmup || []), JSON.stringify(s.main || []), JSON.stringify(s.cooldown || []), s.slot || 0, s.purpose || null, s.fuel || null]))[0].id;
    if (s.done) await q("insert into public.workout_execution_records (user_id, training_session_id, status, actual_duration_minutes, actual_rpe, overall_feeling, completed_at, updated_at) values ($1,$2,'completed',$3,7,'as_expected',now(),now())", [id, row, s.min]);
  }
  return id;
}
const ana = await athlete("ana", "Ana Demo", { opens: 23, skipDays: [9, 10, 11], checks: 6 });
await q("insert into public.athlete_breaks (athlete_id, kind, starts_on, ends_on, source, created_by) values ($1,'travel',$2,$3,'athlete',$1)", [ana, D(-11), D(-9)]);
await athlete("ben", "Ben Demo", { opens: 30, skipDays: [2, 5, 6, 12], done: 0.7, checks: 3 });
await athlete("cara", "Cara Demo", { opens: 28, skipDays: [1, 2, 3, 4, 5, 6, 8, 9, 13, 14, 15, 17, 20], done: 0.4, checks: 1, phases: false });
// The other states Home has: a hard session with a written prescription, a run plus strength already reported, and a rest day.
const intervals = { title: "Threshold intervals", type: "threshold", min: 62, steps: plan[1][3], pace: "4:30 to 4:40 per km", purpose: "Hold a controlled hard effort for longer, close to half marathon pace.", fuel: "Eat something light two hours before.", warmup: ["15 min easy warm-up"], main: ["4 x 7 min threshold / 2 min easy jog"], cooldown: ["11 min easy cool-down"] };
await athlete("ivy", "Ivy Demo", { opens: 6, checks: 4, day: [intervals] });
const dan = await athlete("dan", "Dan Demo", { opens: 48, checks: 6, day: [{ ...intervals, done: true }, { title: "Strength A", sport: "strength", type: "strength", min: 40, slot: 1, strength: { v: 1, exercises: [{ name: "Split squat", sets: 3, reps: "8" }, { name: "Calf raise", sets: 3, reps: "12" }, { name: "Side plank", sets: 3, reps: "30 s" }] } }] });
await q("insert into public.daily_readiness (user_id, readiness_date, sleep_quality, energy, muscle_soreness, mental_stress) values ($1,$2,4,7,3,3)", [dan, today]);
const rae = await athlete("rae", "Rae Demo", { opens: 12, checks: 5, day: [] });
await q("insert into public.athlete_breaks (athlete_id, kind, starts_on, ends_on, source, created_by) values ($1,'travel',$2,$3,'athlete',$1)", [rae, D(0), D(3)]);
await person("newbie", "Nina Demo"); // registered, not coached
// No race: a goal instead, a milestone in the phase, and a day that reaches the 14-day mark.
const noa = await athlete("noa", "Noa Demo", { opens: 13, checks: 0, day: [{ title: "Easy run and strides", type: "easy", min: 44, steps: plan[3][3] }] });
await q("update public.profiles set target_race = null, race_date = null, goal = 'Run 10 km without stopping' where id = $1", [noa]);
await q("update public.coaching_phases set milestones = $2 where athlete_id = $1 and kind = 'build'", [noa, JSON.stringify([{ date: MON, title: "First 60 minute run" }, { date: addDays(MON, 13), title: "8 km test" }])]);
// On a trial, with a run that arrived from a watch but no report yet; and someone who has gone quiet.
// Real reports carry the session they answer; the score reads it.
await q("update public.workout_execution_records e set original_session_snapshot = to_jsonb(s) from public.training_sessions s where s.id = e.training_session_id");
const tia = await athlete("tia", "Tia Demo", { opens: 4, checks: 2, day: [{ title: "Easy run", type: "easy", min: 45, steps: plan[0][3] }] });
await q("update public.coaching_enrollments set is_trial = true where athlete_id = $1 and status = 'active'", [tia]);
await q("delete from public.coaching_enrollments where athlete_id = $1 and status = 'ended'", [tia]);
await q("insert into public.activities (user_id, name, start_date, moving_time_seconds, elapsed_time_seconds, distance_meters, average_heartrate, raw_data) values ($1,'Morning run',now() - interval '2 hours',2760,2790,7900,141,'{}')", [tia]);
const quin = await athlete("quin", "Quin Demo", { opens: 30, skipDays: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], done: 0, checks: 0 });
await q("delete from public.activities where user_id = $1", [quin]);
// Something from the coach to read on Home.
const last = await q("select e.training_session_id id from public.workout_execution_records e join public.training_sessions s on s.id = e.training_session_id where e.user_id = $1 and e.status = 'completed' order by s.session_date desc limit 1", [ana]);
await q("insert into public.workout_acknowledgments (coach_id, athlete_id, training_session_id, ack, notified_at) values ($1,$2,$3,'well_paced',now())", [coach, ana, last[0].id]);
await q("insert into public.coach_messages (coach_id, athlete_id, sender_user_id, sender_role, body, created_at) values ($1,$2,$1,'coach',$3,now() - interval '14 hours')", [coach, ana, "Your easy pace on Wednesday was right where I want it. Keep today relaxed, even if the legs feel fresh."]);
await q("insert into public.coach_attention_reviews (coach_id, athlete_id, alert_key, reviewed_at) values ($1,$2,$3,now())", [coach, ana, "workout:" + last[0].id]);

/* ── the coaching queue: pain, a sync fault, a message waiting, a period that ended, and a review already shared ── */
const pia = await athlete("pia", "Pia Demo", { opens: 20, checks: 4 });
await q("insert into public.daily_readiness (user_id, readiness_date, sleep_quality, energy, muscle_soreness, mental_stress, pain_present, pain_location, pain_severity) values ($1,$2,3,4,6,4,true,'Left knee',5) on conflict (user_id, readiness_date) do update set pain_present = true, pain_location = 'Left knee', pain_severity = 5", [pia, D(-1)]);
const sol = await athlete("sol", "Sol Demo", { opens: 14, skipDays: [1, 2, 3], checks: 2 });
await q("delete from public.activities where user_id = $1 and start_date > now() - interval '12 days'", [sol]);
await q("delete from public.workout_execution_records where user_id = $1 and completed_at > now() - interval '12 days'", [sol]);
await q("insert into public.provider_accounts (user_id, provider, status, last_sync_at, last_sync_status, connected_at) values ($1,'intervals','reconnect_required',now() - interval '12 days','error',now() - interval '50 days'),($2,'intervals','connected',now() - interval '3 hours','success',now() - interval '50 days')", [sol, ana]);
await q("insert into public.coach_messages (coach_id, athlete_id, sender_user_id, sender_role, body, created_at) values ($1,$2,$2,'athlete','Can I move the long run to Saturday this week?',now() - interval '30 hours')", [coach, people.ben]);
const omar = await athlete("omar", "Omar Demo", { opens: 10, checks: 2, phases: false });
await q("update public.coaching_enrollments set period_start = $2, period_end = $3 where athlete_id = $1 and status = 'active'", [omar, D(-59), D(-29)]);
await q("update public.coaching_enrollments set period_end = $2 where athlete_id = $1 and status = 'active'", [people.cara, D(5)]);
await q("insert into public.race_results (user_id, race_type, race_date, distance_meters, duration_seconds, source) values ($1,'official',$2,10000,3130,'manual'),($1,'time_trial',$3,10000,3004,'manual')", [ana, D(-70), D(-9)]);
await q("insert into public.coaching_progress_reviews (athlete_id, coach_id, status, facts, observations, achievements, next_phase, next_goal, internal_note, shared_at, created_by) values ($1,$2,'shared',$3,$4,$5,$6,$7,'Ask about Saturday mornings.',now() - interval '1 hour',$2)",
  [ana, coach, JSON.stringify({ since: D(-60), until: today, weeks: 9, sessions: { planned: 26, done: 24, pct: 92 }, consistency: { weeks: 9, trained: 9, longest_run: 9 }, volume: { activities: 24, hours: 24.2, run_km: 251 }, results: [{ km: 10, from: { date: D(-70), seconds: 3130 }, to: { date: D(-9), seconds: 3004 }, faster_by: 126 }], phases: ["Base"] }),
    "Your easy runs are finally easy. Two months ago you started every run too fast and paid for it on Thursday. Now you hold back early, and your threshold sessions are steadier because of it.", "The 10 km test, and the week you kept things light while travelling instead of squeezing runs in.", "Four more weeks of threshold work, then race-pace long runs. The total time stays about the same.", "A controlled half marathon in Manila, with the second half as strong as the first."]);

/* ── sign-in stand-in ── */
const b64u = o => Buffer.from(JSON.stringify(o)).toString("base64url");
const userRow = async id => { const r = (await q("select u.id, u.email, u.created_at, p.full_name from auth.users u join public.profiles p on p.id = u.id where u.id::text = $1", [String(id)]))[0]; return r ? { ...r, aud: "authenticated", role: "authenticated", app_metadata: {}, user_metadata: { full_name: r.full_name } } : null; };
const session = user => { const exp = Math.floor(Date.now() / 1000) + 86400; return { access_token: `${b64u({ alg: "HS256", typ: "JWT" })}.${b64u({ sub: user.id, email: user.email, role: "authenticated", aud: "authenticated", exp })}.${b64u("local")}`, token_type: "bearer", expires_in: 86400, expires_at: exp, refresh_token: crypto.randomBytes(12).toString("hex"), user }; };
const fromToken = async h => { try { return await userRow(JSON.parse(Buffer.from(String(h || "").replace(/^Bearer /, "").split(".")[1], "base64url").toString()).sub); } catch { return null; } };

const { default: providers } = await import("../../api/providers/index.js");
const { default: getWeek } = await import("../../api/training/get-week.js");
const bodyOf = rq => new Promise(ok => { let s = ""; rq.on("data", c => { s += c; }); rq.on("end", () => { try { ok(s ? JSON.parse(s) : {}); } catch { ok({}); } }); });
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".avif": "image/avif", ".jpg": "image/jpeg", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json", ".woff2": "font/woff2" };
http.createServer(async (rq, rs) => {
  const url = new URL(rq.url, ORIGIN), p = url.pathname;
  const json = (code, data) => { rs.writeHead(code, { "Content-Type": "application/json" }); rs.end(data == null ? "" : JSON.stringify(data)); };
  rs.status = c => { rs.statusCode = c; return rs; }; rs.json = d => { rs.setHeader("Content-Type", "application/json"); rs.end(JSON.stringify(d)); return rs; };
  try {
    if (p.startsWith("/sb/auth/v1/")) {
      if (p.endsWith("/user")) { const u = await fromToken(rq.headers.authorization); return u ? json(200, u) : json(401, { msg: "invalid token" }); }
      return json(p.endsWith("/logout") ? 200 : 404, {});
    }
    if (p.startsWith("/sb/rest/v1/")) {
      const [status, data] = await rest(rq.method, p.slice(12) + url.search, rq.method === "GET" ? null : await bodyOf(rq), rq.headers.prefer);
      const one = /vnd\.pgrst\.object/.test(rq.headers.accept || "");
      if (one && status < 300 && Array.isArray(data)) return data.length ? json(200, data[0]) : json(406, { code: "PGRST116", message: "no rows" });
      return json(status, data);
    }
    if (p.startsWith("/sb/")) return json(404, {});
    if (p === "/api/providers" || p === "/api/coach-studio") {
      const query = Object.fromEntries(url.searchParams); if (p === "/api/coach-studio") query.action = "coach_studio";
      return await providers({ method: rq.method, headers: rq.headers, query, url: rq.url, body: rq.method === "POST" ? await bodyOf(rq) : undefined }, rs);
    }
    if (p === "/api/training/get-week") return await getWeek({ method: rq.method, headers: rq.headers, query: Object.fromEntries(url.searchParams), url: rq.url, body: rq.method === "POST" ? await bodyOf(rq) : undefined }, rs);
    if (p.startsWith("/api/")) return json(404, { error: "Not part of this preview." });
    if (p.startsWith("/__demo/as/")) {
      const who = p.slice(11), u = people[who] && await userRow(people[who]);
      if (!u) return json(404, {});
      rs.writeHead(200, { "Content-Type": "text/html" });
      return rs.end(`<script>localStorage.clear();localStorage.setItem("sb-localhost-auth-token",${JSON.stringify(JSON.stringify(session(u)))});location.replace(${JSON.stringify(url.searchParams.get("to") || (who === "coach" ? "/athlevo-coach-studio#/reports" : "/ai"))})</script>`);
    }
    const file = ["/", "/ai", "/ai/"].includes(p) ? "/index.html" : p === "/athlevo-coach-studio" ? "/coach-studio.html" : decodeURIComponent(p);
    const full = join(ROOT, file);
    if (!full.startsWith(ROOT + "/") || /\/(\.|node_modules|db|lib|api|tests|scripts)/.test(file) || p === "/service-worker.js" || !existsSync(full) || statSync(full).isDirectory()) { rs.writeHead(404); return rs.end("Not found"); }
    let data = readFileSync(full);
    if (extname(full) === ".html") data = String(data).replace(/(<script src="\/?js\/appEnvironment\.js[^"]*"><\/script>)/, `$1<script>window.AthlevoDeploy.supabaseUrl = location.origin + "/sb";</script>`);
    rs.writeHead(200, { "Content-Type": TYPES[extname(full)] || "application/octet-stream", "Cache-Control": "no-store" });
    rs.end(data);
  } catch (err) { console.error("[demo]", p, err); if (!rs.headersSent) json(500, { error: String(err && err.message) }); }
}).listen(PORT, "127.0.0.1", () => console.log("Preview on " + ORIGIN));
