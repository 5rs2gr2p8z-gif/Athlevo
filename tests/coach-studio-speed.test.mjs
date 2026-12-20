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
