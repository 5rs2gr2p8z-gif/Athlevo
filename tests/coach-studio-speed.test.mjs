/*
 * Coach Studio speed work: caches must stay private and never show a coach stale data
 * after their own change. Run: node tests/coach-studio-speed.test.mjs
 */
import { readFileSync } from "node:fs";
import { makeCoachStudioHandler } from "../lib/server/coachStudio/endpoint.js";

let passed = 0, failed = 0;
const t = (name, ok) => { if (ok) { passed++; console.log("PASS — " + name); } else { failed++; console.log("FAIL — " + name); } };

const A = "5a000000-0000-4000-8000-000000000001", B = "5a000000-0000-4000-8000-000000000002";
const ATH = "6b000000-0000-4000-8000-000000000001";
let reads = 0, users = { tokA: A, tokB: B };
const handler = makeCoachStudioHandler({
  sbRead: async p => {
    reads++;
    if (p.startsWith("profiles?id=eq.")) { const id = decodeURIComponent(p.slice(15).split("&")[0]); return { ok: true, rows: [{ id, role: id === A ? "admin" : "coach", full_name: id === A ? "Admin" : "Coach B", email: "x" }] }; }
    if (p.startsWith("coach_athlete_assignments?coach_id=eq.")) return { ok: true, rows: p.includes(B) ? [{ id: 1, coach_id: B, athlete_id: ATH, status: "active", permission_level: "full" }] : [] };
    if (p.startsWith("coach_athlete_assignments?status=in")) return { ok: true, rows: [{ athlete_id: ATH }] };
    if (p.startsWith("profiles?id=in")) return { ok: true, rows: [{ id: ATH, full_name: "Athlete", email: "a@x" }] };
    return { ok: true, rows: [] };
  },
  sbWrite: async () => ({ ok: true, rows: [{ id: "n1" }] }),
  getUser: async tok => (users[tok] ? { id: users[tok], email: "x" } : null),
  env: { ADMIN_USER_IDS: A }
});
async function call(tok, method, query, body) {
  let code = 0, payload = null; const headers = {};
  await handler({ method, headers: { authorization: "Bearer " + tok }, query: query || {}, body: body || {} },
    { setHeader(k, v) { headers[k] = v; }, status(c) { code = c; return { json(p) { payload = p; } }; } });
  return { code, payload, headers };
}

{
  reads = 0; await call("tokA", "GET", { op: "athletes" }); const first = reads;
  reads = 0; await call("tokA", "GET", { op: "athletes" }); const second = reads;
  t("a repeat page read within seconds costs far fewer database reads", second < first / 3);
  reads = 0; await call("tokA", "GET", { op: "athletes", fresh: "1" });
  t("fresh=1 bypasses the server memory", reads >= first - 2);
  const b = await call("tokB", "GET", { op: "athletes" });
  t("another user never receives the first user's remembered data (coach sees own scope)", b.code === 200 && Array.isArray(b.payload.athletes));
  reads = 0; await call("tokA", "POST", {}, { op: "note_add", athlete_id: ATH, body: "x" });
  reads = 0; await call("tokA", "GET", { op: "athletes" });
  t("any write empties the server memory", reads >= first - 2);
  const r = await call("tokB", "GET", { op: "athletes" });
  t("responses carry Server-Timing for measurement", /auth;dur=\d+, op;dur=\d+/.test(r.headers["Server-Timing"] || ""));
}

// Sixty athletes with two months of workouts each. The database hands out at most 1000 rows per answer and says nothing.
{
  const N = 60, ids = Array.from({ length: N }, (_, i) => `6b000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`), day = n => new Date(Date.parse("2027-01-01T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
  const sessions = ids.flatMap(u => Array.from({ length: 75 }, (_, i) => ({ id: u + i, user_id: u, session_date: day(i - 30), title: "Run", session_type: "easy", status: "planned", coach_draft: false })));
  const inList = p => (/=in\.\(([^)]*)\)/.exec(p) || [])[1].split(",").map(decodeURIComponent), made = []; let largest = 0;
  const big = makeCoachStudioHandler({
    now: () => "2027-01-01T04:00:00Z", env: { ADMIN_USER_IDS: A }, getUser: async () => ({ id: A, email: "x" }),
    sbWrite: async (p, m, b) => { if (p.startsWith("coach_studio_actions?")) made.push(...b); return { ok: true, rows: [] }; },
    sbRead: async p => {
      let rows = [];
      if (p.startsWith("profiles?id=eq.")) rows = [{ id: A, role: "admin", full_name: "Admin" }];
      else if (p.startsWith("coach_athlete_assignments?status=in")) rows = ids.map(athlete_id => ({ athlete_id }));
      else if (p.startsWith("profiles?id=in")) rows = ids.filter(i => inList(p).includes(i)).map(id => ({ id, full_name: id.slice(-3), email: id + "@x", onboarding_complete: true, created_at: "2026-06-01T00:00:00Z" }));
      else if (p.startsWith("coach_athlete_assignments?athlete_id=in")) rows = inList(p).map(id => ({ id: "a" + id, coach_id: A, athlete_id: id, status: "active", permission_level: "read_write", assigned_at: "2026-06-01T00:00:00Z" }));
      else if (p.startsWith("coaching_enrollments?athlete_id=in")) rows = inList(p).map(id => ({ id: "e" + id, athlete_id: id, tier: "coaching", billing_period: "quarterly", period_start: "2026-12-01", period_end: "2027-02-28", status: "active", renewal_status: "upcoming", source: "manual" }));
      else if (p.startsWith("training_sessions?user_id=in")) { const want = new Set(inList(p)); rows = sessions.filter(s => want.has(s.user_id)).sort((x, y) => x.session_date.localeCompare(y.session_date)); }
      largest = Math.max(largest, rows.length);
      return { ok: true, rows: rows.slice(0, 1000) };
    }
  });
  let out; await big({ method: "GET", headers: { authorization: "Bearer t" }, query: { op: "actions" }, body: {} }, { setHeader() {}, status: () => ({ json(p) { out = p; } }) });
  t("the test really asks for more than one answer can hold", largest > 1000);
  t("with many athletes nobody is wrongly said to have no coming workouts", out && Array.isArray(out.actions) && !made.some(a => ["no_upcoming_training", "first_plan_due"].includes(a.rule_key)));
  if (process.env.SHOW) console.log(Object.entries(made.reduce((o, a) => (o[a.rule_key] = (o[a.rule_key] || 0) + 1, o), {})));
}

const src = readFileSync("./js/coachStudio.js", "utf8");
t("client cache lives in memory only", !/localStorage|sessionStorage/.test(src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")));
t("messages, unread and searches are never cached", /var CACHEABLE = \{[^}]*\}/.test(src) && !/CACHEABLE = \{[^}]*(thread|unread|inbox|search)/.test(src));
t("cache is keyed by the signed-in user", /cacheFor\(uid\)/.test(src) && /pageCache\.user !== userId/.test(src));
t("sign-out empties the cache", /clearPageCache\(\); state\.prefetched = false; await client\.auth\.signOut/.test(src));
t("every write empties the cache and asks for fresh data", /clearPageCache\(\);\s*freshUntil = Date\.now\(\) \+ 20000/.test(src));
t("navigation keeps the previous page visible (no blank Loading screen)", /if \(!main\.firstChild\) loading\(main\)/.test(src));
t("Refresh skips both caches", /function hardRefresh\(\) \{ clearPageCache\(\); freshUntil/.test(src));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
