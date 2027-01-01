// Which coach a newly enrolled athlete gets, and what each coach's athletes brought in. No database, no network.
import assert from "node:assert/strict";
import { placeNewAthlete, placeQuietly, placeWaiting, coachForCheckout, relinkSubscriptions, linkOpenCheckout, releaseOpenCheckout, parseRule } from "../lib/server/newAthleteCoach.js";
import { handleCoachingWebhook } from "../lib/server/whopCoachingEndpoint.js";
import { buildByCoach, parseRates, rateOn } from "../lib/server/business/byCoach.js";
let passed = 0, seq = 500;
const test = async (n, f) => { await f(); passed++; console.log("  ok  " + n); };
const id = n => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const HEAD = id(1), NEWC = id(2), OTHER = id(3), ATH = id(10), SINCE = "2026-12-31T08:37:55Z", NOW = Date.parse("2027-01-03T02:00:00Z");
const auto = (a = ATH) => ({ id: id(100), athlete_id: a, coach_id: HEAD, status: "active", assigned_at: "2027-01-02T00:00:00Z", auto: true });
const enr = (x = {}) => ({ id: id(++seq), athlete_id: ATH, created_at: "2027-01-03T01:00:00Z", period_start: "2027-01-03", ...x });
function db(over = {}, fail = () => false) {
  const T = { coach_studio_settings: [{ key: "new_athlete_coach", value: { coach_id: NEWC, since: SINCE } }], profiles: [{ id: HEAD, role: "admin" }, { id: NEWC, role: "coach" }, { id: OTHER, role: "coach" }],
    coaching_enrollments: [enr()], coach_athlete_assignments: [auto()], coaching_subscriptions: [], biz_ledger: [], coach_studio_audit_log: [], ...over };
  const writes = [];
  const pick = path => { const [t, qs = ""] = path.split("?"); let rows = T[t]; assert.ok(rows, t);
    for (const [k, v] of new URLSearchParams(qs)) { if (["select", "order", "limit", "on_conflict"].includes(k)) continue; const [, op, x] = /^(eq|in|is|gte|lt|not\.is)\.(.*)$/s.exec(v);
      rows = rows.filter(r => op === "eq" ? String(r[k]) === x : op === "in" ? x.slice(1, -1).split(",").includes(String(r[k])) : op === "is" ? r[k] == null : op === "not.is" ? r[k] != null : op === "gte" ? String(r[k]) >= x : String(r[k]) < x); }
    return { t, rows }; };
  const read = async p => { if (fail("read", p)) return { ok: false, status: 500, rows: [] }; return { ok: true, status: 200, rows: structuredClone(pick(p).rows) }; };
  const write = async (p, m, b) => { writes.push([m, p, b]); if (fail("write", p, m)) return { ok: false, status: 500, rows: [] };
    if (m === "PATCH") { for (const r of pick(p).rows) Object.assign(r, b); return { ok: true, rows: [] }; }
    const t = p.split("?")[0];
    if (t === "coach_athlete_assignments" && T[t].some(a => a.athlete_id === b.athlete_id && a.coach_id === b.coach_id && a.status === "active")) return { ok: false, status: 409, rows: [] };
    const row = { id: id(++seq), ...b }; T[t].push(row); return { ok: true, rows: [row] }; };
  const rpc = async (f, a) => (T.coach_athlete_assignments.find(x => x.auto && x.athlete_id === a.p_athlete && x.status !== "ended") || {}).id || null;
  const live = () => T.coach_athlete_assignments.filter(a => a.status === "active").map(a => a.coach_id);
  return { T, writes, read, write, rpc, live, go: (x = {}) => placeNewAthlete({ read, write, rpc, athleteId: ATH, env: {}, nowMs: NOW, ...x }) };
}
const sub = (x = {}) => ({ id: id(200), athlete_id: ATH, status: "active", invite_id: null, coach_id: HEAD, assignment_id: id(100), ...x });

await test("a first enrollment moves from the sign-up list to the coach for new athletes, once", async () => {
  const d = db({ coaching_subscriptions: [sub()] });
  assert.equal((await d.go()).state, "placed"); assert.deepEqual(d.live(), [NEWC]);
  const s = d.T.coaching_subscriptions[0]; assert.equal(s.coach_id, NEWC); assert.equal(s.assignment_id, d.T.coach_athlete_assignments[1].id, "a cancellation ends the right assignment");
  assert.equal(d.T.coach_studio_audit_log.length, 1); const n = d.writes.length;
  assert.equal((await d.go()).state, "already"); assert.equal(d.writes.length, n); assert.deepEqual(d.live(), [NEWC]);
});
await test("weekly, monthly, quarterly, GCash and trial periods are all the same to the rule", async () => {
  for (const x of [{ billing_period: "weekly" }, { billing_period: "quarterly" }, { source: "manual", method: "gcash" }, { is_trial: true }, { period_start: "2027-02-01" }]) { const d = db({ coaching_enrollments: [enr(x)] }); assert.equal((await d.go()).state, "placed", JSON.stringify(x)); }
});
await test("a sign-up who has not enrolled stays where they are", async () => { const d = db({ coaching_enrollments: [] }); assert.equal((await d.go()).state, "not_new"); assert.deepEqual(d.live(), [HEAD]); });
await test("existing clients, renewals and people who come back are never moved", async () => {
  for (const old of [enr({ created_at: "2026-12-20T00:00:00Z", period_start: "2026-12-20" }), enr({ period_start: "2026-11-01" })]) {
    const d = db({ coaching_enrollments: [old, enr()] }); assert.equal((await d.go()).state, "not_new"); assert.equal(d.writes.length, 0); assert.deepEqual(d.live(), [HEAD]); }
  const paid = db({ biz_ledger: [{ id: id(5), athlete_id: ATH, kind: "payment", category: "coaching", voided_at: null, occurred_on: "2026-12-10" }] });
  assert.equal((await paid.go()).state, "not_new", "an earlier payment in the money records counts");
});
await test("a renewal after being placed, or after a change by hand, keeps the coach", async () => {
  const d = db(); await d.go(); d.T.coaching_enrollments.push(enr({ created_at: "2027-02-03T00:00:00Z", period_start: "2027-02-03" }));
  Object.assign(d.T.coach_athlete_assignments[1], { status: "ended" }); d.T.coach_athlete_assignments.push({ id: id(300), athlete_id: ATH, coach_id: HEAD, status: "active" });
  assert.equal((await d.go()).state, "kept"); assert.deepEqual(d.live(), [HEAD]);
});
await test("a coach chosen by hand or named in the invitation is respected", async () => {
  const hand = db({ coach_athlete_assignments: [{ ...auto(), auto: false, coach_id: OTHER }] }); assert.equal((await hand.go()).state, "kept"); assert.deepEqual(hand.live(), [OTHER]);
  const inv = db({ coaching_subscriptions: [sub({ invite_id: id(7), coach_id: OTHER })] }); assert.equal((await inv.go()).state, "kept");
  const off = db({ coach_athlete_assignments: [{ ...auto(), auto: false, status: "ended" }] }); assert.equal((await off.go()).state, "kept"); assert.deepEqual(off.live(), []);
});
await test("no rule, a broken rule or someone who is no coach: nothing moves", async () => {
  assert.equal((await db({ coach_studio_settings: [] }).go()).state, "no_rule"); assert.equal(parseRule({ coach_id: "x", since: SINCE }), null); assert.equal(parseRule({ coach_id: NEWC }), null);
  const d = db({ profiles: [{ id: NEWC, role: "athlete" }] }); assert.equal((await d.go()).state, "coach_unavailable"); assert.equal(d.writes.length, 0);
});
await test("a failure never leaves an athlete without a coach, never stops a payment, and is repaired later", async () => {
  let broken = true; const d = db({}, (k, p, m) => broken && k === "write" && m === "PATCH" && p.startsWith("coach_athlete"));
  assert.equal((await placeQuietly({ ...d, athleteId: ATH, env: {}, nowMs: NOW })).state, "failed"); assert.deepEqual(d.live(), [HEAD, NEWC]);
  broken = false; assert.deepEqual(await placeWaiting({ ...d, env: {}, nowMs: NOW }), { checked: 1, placed: 1, failed: 0 }); assert.deepEqual(d.live(), [NEWC]);
  const r = db({}, k => k === "read"); assert.equal((await placeQuietly({ ...r, athleteId: ATH })).state, "failed"); assert.equal(r.writes.length, 0);
});
await test("a card checkout names the new coach for new people and the last coach for returning ones", async () => {
  const fresh = db({ coaching_enrollments: [] }); assert.equal(await coachForCheckout({ read: fresh.read, athleteId: ATH, fallback: null }), NEWC);
  const back = db({ coaching_enrollments: [enr({ created_at: "2026-10-01T00:00:00Z", period_start: "2026-10-01" })] }); assert.equal(await coachForCheckout({ read: back.read, athleteId: ATH, fallback: null }), HEAD);
  assert.equal(await coachForCheckout({ read: db({ coach_studio_settings: [] }).read, athleteId: ATH, fallback: OTHER }), OTHER);
  assert.equal(await coachForCheckout({ read: fresh.read, rpc: fresh.rpc, athleteId: ATH }), NEWC, "the automatic sign-up list is not a choice");
  const chosen = db({ coaching_enrollments: [], coach_athlete_assignments: [{ ...auto(), status: "ended" }, { id: id(101), athlete_id: ATH, coach_id: OTHER, status: "active", assigned_at: "2027-01-03T00:00:00Z" }] });
  assert.equal(await coachForCheckout({ read: chosen.read, rpc: chosen.rpc, athleteId: ATH }), OTHER, "a coach chosen by hand is written on the checkout");
});
await test("Whop's payment message places the new athlete, and is still accepted when placing fails", async () => {
  const env = { ATHLEVO_ENV: "staging", WHOP_ENVIRONMENT: "sandbox", WHOP_COACHING_API_KEY: "test", WHOP_COACHING_VARIANT_PLAN: "plan_a", WHOP_COACHING_VARIANT_GUIDED: "plan_b", WHOP_COACHING_VARIANT_WEEKLY: "plan_c", WHOP_COACHING_VARIANT_MONTHLY: "plan_d", WHOP_COACHING_VARIANT_QUARTERLY: "plan_e", WHOP_COACHING_BILLING_ENABLED: "true", APP_URL: "https://staging.athlevo.test", SUPABASE_URL: "https://db.test", SUPABASE_SERVICE_ROLE_KEY: "x" };
  const event = { type: "payment.succeeded", data: { id: "pay_1", membership_id: "mem_1", total: { amount: "2238.88", currency: "php" } } };
  for (const broken of [false, true]) {
    const d = db({ coaching_subscriptions: [sub({ whop_membership_id: "mem_1" })] }, (k, p) => broken && p.startsWith("coach_studio_settings")), applied = [];
    const r = await handleCoachingWebhook({ event, webhookId: "w1", env, whop: { getMembership: async () => { throw new Error("down"); } }, now: () => NOW,
      db: { configured: true, read: d.read, write: d.write, rpc: async (f, a) => f === "athlevo_apply_whop_coaching_event" ? (applied.push(a), {}) : d.rpc(f, a) } });
    assert.equal(r[0], 200); assert.equal(applied.length, 1); assert.deepEqual(d.live(), broken ? [HEAD] : [NEWC]);
  }
});
await test("changing the coach by hand takes the card subscription along", async () => {
  const d = db({ coaching_subscriptions: [sub()] }); await relinkSubscriptions({ write: d.write, athleteId: ATH, fromIds: [id(100)], to: { id: id(301), coach_id: OTHER } });
  assert.deepEqual([d.T.coaching_subscriptions[0].assignment_id, d.T.coaching_subscriptions[0].coach_id], [id(301), OTHER]);
});
await test("a coach chosen before paying is named on the open checkout only, and a payment by hand lets it go", async () => {
  const open = { kind: "direct", status: "pending_checkout", whop_membership_id: null };
  const d = db({ coaching_subscriptions: [sub({ ...open, assignment_id: null, coach_id: NEWC }), sub({ id: id(201), kind: "renewal", status: "pending_checkout", whop_membership_id: null }), sub({ id: id(202), whop_membership_id: "mem_1" })] });
  const [a, renewal, live] = d.T.coaching_subscriptions;
  await linkOpenCheckout({ write: d.write, athleteId: ATH, to: { id: id(301), coach_id: HEAD } });
  assert.deepEqual([a.assignment_id, a.coach_id], [id(301), HEAD]);
  assert.deepEqual([renewal.assignment_id, live.assignment_id], [id(100), id(100)], "a renewal link and a paid subscription are not touched");
  await releaseOpenCheckout({ write: d.write, athleteId: ATH });
  assert.deepEqual([a.assignment_id, a.coach_id, renewal.assignment_id, live.assignment_id], [null, HEAD, id(100), id(100)]);
  const bad = db({}, k => k === "write"); await assert.rejects(linkOpenCheckout({ write: bad.write, athleteId: ATH, to: { id: id(1), coach_id: HEAD } }));
});

const per = (n, s, e, x = {}) => ({ id: id(++seq), origin: "enrollment", client_key: "a:" + id(n), athlete_id: id(n), client_name: "Client " + n, tier: "coaching", billing_period: "monthly", price_cents: 199900, period_start: s, period_end: e, status: "active", is_trial: false, created_at: s + "T00:00:00Z", ...x });
const pay = (n, on, c = 199900, x = {}) => ({ id: id(++seq), kind: "payment", category: "coaching", client_key: n ? "a:" + id(n) : "n:walk in", client_name: "Client " + n, amount_cents: c, occurred_on: on, ...x });
const asg = (i, n, c, at, status = "active") => ({ id: id(i), athlete_id: id(n), coach_id: c, status, assigned_at: at });
await test("each payment counts for the coach of that day, and the totals are the cash that came in", async () => {
  const events = [pay(20, "2026-12-01"), pay(20, "2027-01-02"), pay(21, "2027-01-03", 223888, { tax_cents: 23988 }), pay(0, "2027-01-04", 50000), pay(21, "2027-01-05", -50000, { kind: "refund" })];
  const periods = [per(20, "2026-12-01", "2026-12-31"), per(20, "2027-01-02", "2027-02-01"), per(21, "2027-01-03", "2027-02-02"), per(22, "2026-11-01", "2026-12-02")];
  const assignments = [asg(401, 20, HEAD, "2026-12-01T00:00:00Z", "ended"), asg(402, 20, NEWC, "2027-01-20T00:00:00Z"), asg(403, 21, HEAD, "2027-01-03T00:00:00Z", "ended"), asg(404, 21, NEWC, "2027-01-05T03:00:00Z"), asg(405, 22, HEAD, "2026-11-01T00:00:00Z", "ended")];
  const run = (from, to) => buildByCoach({ periods, events, assignments, placedIds: new Set([id(404)]), names: new Map([[HEAD, "Head"], [NEWC, "New"]]), coachIds: [HEAD, NEWC], from, to, today: "2027-01-25" });
  const r = run("2027-01-01", "2027-01-25"), of = c => r.rows.find(x => x.coach_id === c);
  assert.deepEqual([of(HEAD).gross_cents, of(HEAD).renewals, of(HEAD).new_clients], [199900, 1, 0], "the renewal was before the change of coach");
  assert.deepEqual([of(NEWC).gross_cents, of(NEWC).new_clients, of(NEWC).refunds_cents, of(NEWC).net_cents, of(NEWC).paying], [223888, 1, 50000, 149900, 2], "placed two days after paying: still the new coach's");
  assert.equal(of(null).gross_cents, 50000); assert.equal(r.total.gross_cents, 199900 + 223888 + 50000);
  const dec = run("2026-12-01", "2026-12-31"), h = dec.rows.find(x => x.coach_id === HEAD); assert.deepEqual([h.ended, h.kept, h.left, h.waiting], [2, 1, 1, 0]);
});
await test("an older payment from before anyone was assigned is never given to a coach; a new one is", async () => {
  const events = [pay(23, "2026-12-17", 199800), pay(23, "2027-01-17", 199900), pay(24, "2027-01-02", 459900)], assignments = [asg(406, 23, NEWC, "2026-12-26T09:00:00Z"), asg(407, 24, NEWC, "2027-01-05T09:00:00Z")];
  const run = (from, to) => buildByCoach({ periods: [], events, assignments, placedIds: new Set(), names: new Map([[NEWC, "New"]]), coachIds: [NEWC], from, to, today: "2027-01-25" }).rows;
  const dec = run("2026-12-01", "2026-12-31"), jan = run("2027-01-01", "2027-01-25");
  assert.deepEqual([dec.find(x => x.coach_id === NEWC).gross_cents, dec.find(x => !x.coach_id).gross_cents], [0, 199800]);
  assert.equal(jan.find(x => x.coach_id === NEWC).gross_cents, 199900 + 459900); assert.ok(!jan.some(x => !x.coach_id));
});
const rate = (coach_id, percent_bp, from, after_fees = false) => ({ coach_id, percent_bp, from, after_fees });
await test("commission follows the rate of that day, after tax and refunds, and never goes to nobody", async () => {
  const events = [pay(30, "2027-01-02", 223888, { tax_cents: 23988 }), pay(30, "2027-01-12"), pay(30, "2027-01-20", -50000, { kind: "refund" }), pay(0, "2027-01-04", 50000), pay(31, "2027-01-05")];
  const assignments = [asg(410, 30, NEWC, "2027-01-01T00:00:00Z"), asg(411, 31, HEAD, "2027-01-01T00:00:00Z")];
  const run = rates => buildByCoach({ periods: [], events, assignments, placedIds: new Set(), names: new Map([[HEAD, "Head"], [NEWC, "New"]]), coachIds: [HEAD, NEWC], rates: parseRates({ rates }), from: "2027-01-01", to: "2027-01-31", today: "2027-01-31" });
  const r = run([rate(NEWC, 3000, "2027-01-10"), rate(NEWC, 2000, "2026-12-31")]), of = c => r.rows.find(x => x.coach_id === c);
  assert.equal(of(NEWC).commission_cents, 199900 * 0.2 + 199900 * 0.3 - 50000 * 0.3, "a new rate leaves earlier payments at the old one");
  assert.deepEqual([of(HEAD).commission_cents, of(HEAD).no_rate_cents, of(null).commission_cents], [0, 199900, 0]);
  assert.equal(r.total.commission_cents, of(NEWC).commission_cents); assert.equal(r.total.gross_cents, run([]).total.gross_cents); assert.equal(run([]).total.commission_cents, 0);
  assert.equal(run([rate(NEWC, 2000, "2026-12-31"), rate(NEWC, 0, "2027-01-10")]).total.commission_cents, 39980, "0 stops it");
});
await test("card fees come off first only when chosen, and a fee that is not known yet is said", async () => {
  const events = [pay(32, "2027-01-02", 199900, { source: "whop", fee_cents: 15400 }), pay(32, "2027-01-09", 199900, { source: "whop", fee_cents: null }), pay(32, "2027-01-10", 199900, { source: "manual", fee_cents: null })];
  const run = after => buildByCoach({ periods: [], events, assignments: [asg(412, 32, NEWC, "2027-01-01T00:00:00Z")], placedIds: new Set(), names: new Map(), coachIds: [NEWC], rates: [rate(NEWC, 5000, "2026-12-31", after)], from: "2027-01-01", to: "2027-01-31", today: "2027-01-31" }).total;
  assert.deepEqual([run(false).commission_cents, run(false).fees_waiting], [299850, 0]); assert.deepEqual([run(true).commission_cents, run(true).fees_waiting], [292150, 1]);
});
await test("a damaged or too early rate counts as none", async () => {
  assert.deepEqual(parseRates({ rates: [rate(NEWC, 2000, "2026-12-01"), rate(NEWC, 20000, "2027-01-01"), rate(NEWC, "20", "2027-01-01"), rate("", 20, "2027-01-01"), null] }), []);
  assert.deepEqual([parseRates(null), parseRates({}), rateOn([rate(NEWC, 100, "2027-02-01")], NEWC, "2027-01-31")], [[], [], null]);
});
console.log(`\n${passed} passed`);
