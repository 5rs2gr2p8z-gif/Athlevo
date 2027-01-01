// Which coach a newly enrolled athlete gets, and what each coach's athletes brought in. No database, no network.
import assert from "node:assert/strict";
import { placeNewAthlete, placeQuietly, placeWaiting, coachForCheckout, relinkSubscriptions, linkOpenCheckout, releaseOpenCheckout, parseRule } from "../lib/server/newAthleteCoach.js";
import { handleCoachingWebhook } from "../lib/server/whopCoachingEndpoint.js";
import { buildByCoach, parseRates, rateOn } from "../lib/server/business/byCoach.js";
import { buildStatements, parseSettled, settle } from "../lib/server/business/commission.js";
import { addDays } from "../lib/server/business/dates.js";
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
  broken = false; assert.deepEqual(await placeWaiting({ ...d, env: {}, nowMs: NOW }), { checked: 1, placed: 1, failed: 0, problems: [] }); assert.deepEqual(d.live(), [NEWC]);
  const r = db({}, k => k === "read"); assert.equal((await placeQuietly({ ...r, athleteId: ATH })).state, "failed"); assert.equal(r.writes.length, 0);
});
await test("the daily check names everyone in coaching who does not have exactly one coach, whichever way they enrolled", async () => {
  const check = (over, fail, env = {}) => placeWaiting({ ...db(over, fail), env, nowMs: NOW });
  const at = (coach_id, n, x = {}) => ({ id: id(n), athlete_id: ATH, coach_id, status: "active", assigned_at: "2027-01-01T00:00:00Z", ...x });
  const run = { coaching_enrollments: [enr({ status: "active", period_end: "2027-02-02" })] };
  for (const source of ["whop", "manual", "trial"]) assert.deepEqual((await check({ coaching_enrollments: [enr({ status: "active", period_end: "2027-02-02", source })] })).problems, [], source);
  assert.deepEqual((await check({ ...run, coach_athlete_assignments: [at(OTHER, 101)] })).problems, [], "a coach chosen by hand is fine");
  assert.match((await check({ ...run, coach_athlete_assignments: [at(OTHER, 101, { status: "ended" })] })).problems[0].why, /No coach/);
  assert.match((await check({ ...run, coach_athlete_assignments: [at(OTHER, 101), at(HEAD, 102)] })).problems[0].why, /2 coaches/);
  assert.deepEqual((await check({ coaching_enrollments: [enr({ status: "ended", period_end: "2027-01-03" })], coach_athlete_assignments: [at(OTHER, 101, { status: "ended" })] })).problems, [], "coaching that is over needs no coach");
  assert.deepEqual((await check(run, (k, p, m) => k === "write" && m === "POST" && p.startsWith("coach_athlete"))).problems.map(x => x.athleteId), [ATH]);
  assert.match((await check({ ...run, profiles: [{ id: HEAD, role: "admin" }, { id: NEWC, role: "athlete" }] })).problems[0].why, /cannot open Coach Studio/);
  assert.equal((await check(run, (k, p) => k === "read" && p.startsWith("coaching_enrollments"))).problems[0].athleteId, null);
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
const commission = ({ events, periods, assignments, rates, settled = [], today = "2027-08-15" }) => {
  const r = buildByCoach({ periods, events, assignments, placedIds: new Set(), names: new Map([[HEAD, "Head"], [NEWC, "New"]]), coachIds: [HEAD, NEWC], rates: parseRates({ rates }), from: "2027-01-01", to: today, today });
  return { ...r, of: c => r.rows.find(x => x.coach_id === c), statements: buildStatements({ lines: r.lines, settled, names: new Map([[NEWC, "New"]]), today }) };
};
const TWENTY = [rate(NEWC, 2000, "2027-01-01")], IAN = n => asg(500 + n, n, NEWC, "2026-12-31T10:00:00Z");
await test("the first 3-month payment earns nothing; the April 1 renewal at 4,599 earns 919.80", async () => {
  // As recorded for a converted trial: the plan of the trial week, cut short, and the plan that was paid.
  const periods = [per(40, "2027-01-01", "2027-01-08", { price_cents: 459900, status: "ended" }), per(40, "2027-01-01", "2027-04-01", { price_cents: 459900 }), per(40, "2027-04-01", "2027-06-30", { price_cents: 459900 })], events = [pay(40, "2027-01-01", 459900), pay(40, "2027-04-01", 459900)];
  const r = commission({ events, periods, assignments: [IAN(40)], rates: TWENTY });
  assert.equal(r.of(NEWC).commission_cents, 91980); assert.deepEqual(r.statements.map(s => [s.month, s.earned_cents, s.open_cents, s.renewals]), [["2027-04", 91980, 91980, 1]]);
  const early = commission({ events, periods: periods.slice(0, 2), assignments: [IAN(40)], rates: TWENTY }); assert.equal(early.of(NEWC).commission_cents, 0); assert.equal(early.lines.get(events[1].id).what, "undated", "not counted until its plan is recorded, and said");
});
await test("a trial that became paid is a first enrollment, also when the trial is recorded as a plan", async () => {
  const r = commission({ events: [pay(41, "2027-01-01", 223888)], periods: [per(41, "2026-12-30", "2027-01-01"), per(41, "2027-01-01", "2027-01-31", { price_cents: 223888 })], assignments: [IAN(41)], rates: TWENTY });
  assert.equal(r.of(NEWC).commission_cents, 0); assert.equal(r.statements.length, 0);
});
await test("weekly, monthly, 3-month and older prices, card or GCash: each later payment earns on what was received, rounded to centavos", async () => {
  const two = (n, len, cents, x = {}) => ({ periods: [per(n, "2027-02-01", addDays("2027-02-01", len), { price_cents: cents }), per(n, addDays("2027-02-01", len), addDays("2027-02-01", 2 * len), { price_cents: cents })], events: [pay(n, "2027-02-01", cents, x), pay(n, addDays("2027-02-01", len), cents, x)] });
  for (const [n, len, cents, want, x] of [[42, 7, 59900, 11980, { source: "whop", fee_cents: 4000 }], [43, 30, 199900, 39980, { source: "manual" }], [44, 90, 459900, 91980, { source: "whop", fee_cents: null }], [45, 30, 149933, 29987, { source: "import" }]])
    assert.equal(commission({ ...two(n, len, cents, x), assignments: [IAN(n)], rates: TWENTY }).of(NEWC).commission_cents, want, String(cents));
  const paidLess = { periods: [per(46, "2027-02-01", "2027-03-03"), per(46, "2027-03-03", "2027-04-02")], events: [pay(46, "2027-02-01"), pay(46, "2027-03-03", 150000)] };
  assert.equal(commission({ ...paidLess, assignments: [IAN(46)], rates: TWENTY }).of(NEWC).commission_cents, 30000, "the amount received, not the price");
});
await test("a client from before the rate earns from the next renewal; another coach's athletes, walk-ins and the time before never do", async () => {
  const periods = [per(47, "2026-12-26", "2027-01-22"), per(47, "2027-01-22", "2027-02-21"), per(48, "2026-12-01", "2026-12-31"), per(48, "2026-12-31", "2027-01-30")];
  const events = [pay(47, "2026-12-17", 199800), pay(47, "2027-01-22"), pay(48, "2026-12-01"), pay(48, "2026-12-31"), pay(0, "2027-01-04", 50000)];
  assert.equal(commission({ events, periods, assignments: [IAN(47), IAN(48)], rates: TWENTY }).of(NEWC).commission_cents, 39980, "December 31 was before the rate");
  const other = commission({ events, periods, assignments: [asg(600, 47, HEAD, "2026-12-26T00:00:00Z")], rates: TWENTY }); assert.equal(other.total.commission_cents, 0);
});
await test("paying the first plan in parts is no renewal", async () => {
  const parts = commission({ events: [pay(49, "2027-02-01", 100000), pay(49, "2027-02-08", 99900)], periods: [per(49, "2027-02-01", "2027-03-03")], assignments: [IAN(49)], rates: TWENTY }); assert.equal(parts.of(NEWC).commission_cents, 0);
});
await test("an athlete who comes back to the same coach earns them 20% however long they were away, kept apart from renewals", async () => {
  const gone = (n, first, again, x = {}) => ({ periods: [per(n, first, addDays(first, 30)), per(n, again, addDays(again, 30), { price_cents: 223888 })], events: [pay(n, first), pay(n, again, 223888, { source: "whop", fee_cents: 16930, reference: "again" + n, ...x })] });
  for (const again of ["2027-03-26", "2027-05-01", "2027-08-01"]) {
    const r = commission({ ...gone(49, "2027-02-01", again), assignments: [IAN(49)], rates: TWENTY }), c = r.of(NEWC);
    assert.deepEqual([c.commission_cents, c.reactivation_commission_cents, c.renewal_commission_cents, c.reactivations, c.reactivated_cents, c.renewals], [44778, 44778, 0, 1, 223888, 0], again);
    assert.deepEqual(r.statements.map(s => [s.month, s.earned_cents, s.renewals, s.reactivations, s.reactivation_cents]), [[again.slice(0, 7), 44778, 0, 1, 44778]]);
  }
  const near = commission({ ...gone(49, "2027-02-01", "2027-03-24"), assignments: [IAN(49)], rates: TWENTY }).of(NEWC); assert.deepEqual([near.renewals, near.reactivations, near.renewal_commission_cents], [1, 0, 44778], "three weeks is still a renewal");
  const a = gone(49, "2027-02-01", "2027-05-01"), next = { periods: [...a.periods, per(49, "2027-05-31", "2027-06-30", { price_cents: 223888 })], events: [...a.events, pay(49, "2027-05-31", 223888)] };
  const both = commission({ ...next, assignments: [IAN(49)], rates: TWENTY }).of(NEWC); assert.deepEqual([both.renewal_commission_cents, both.reactivation_commission_cents, both.commission_cents], [44778, 44778, 89556]);
  const back = commission({ periods: a.periods, events: [...a.events, pay(49, "2027-05-04", -223888, { kind: "refund", reference: "again49" })], assignments: [IAN(49)], rates: TWENTY }); assert.equal(back.of(NEWC).commission_cents, 0); assert.equal(back.of(NEWC).reactivation_commission_cents, 0);
  const parts = gone(49, "2027-02-01", "2027-05-01", { amount_cents: 100000 }); parts.events.push(pay(49, "2027-05-08", 123888));
  const two = commission({ ...parts, assignments: [IAN(49)], rates: TWENTY }).of(NEWC); assert.deepEqual([two.reactivations, two.commission_cents], [1, 44778], "paid in two parts is one athlete back");
});
await test("coming back to a different coach is a first enrollment for that coach; the coach they had while paying still counts", async () => {
  const periods = [per(53, "2027-02-01", "2027-03-03"), per(53, "2027-05-01", "2027-05-31")], events = [pay(53, "2027-02-01"), pay(53, "2027-05-01")];
  const moved = commission({ periods, events, assignments: [{ ...asg(700, 53, HEAD, "2027-01-15T00:00:00Z"), status: "ended" }, asg(701, 53, NEWC, "2027-04-20T00:00:00Z")], rates: TWENTY });
  assert.deepEqual([moved.of(NEWC).commission_cents, moved.of(NEWC).reactivations], [0, 1], "recovered revenue, no commission"); assert.equal(moved.lines.get(events[1].id).what, "returned");
  const during = commission({ periods, events, assignments: [{ ...asg(700, 53, HEAD, "2027-01-15T00:00:00Z"), status: "ended" }, asg(701, 53, NEWC, "2027-02-10T00:00:00Z")], rates: TWENTY });
  assert.equal(during.of(NEWC).commission_cents, 39980, "this coach was coaching them when the plan they paid for ended");
  const old = commission({ periods: [per(54, "2026-09-01", "2026-10-01"), per(54, "2027-02-01", "2027-03-03")], events: [pay(54, "2026-09-01"), pay(54, "2027-02-01")], assignments: [asg(702, 54, NEWC, "2027-01-31T00:00:00Z")], rates: TWENTY });
  assert.equal(old.of(NEWC).commission_cents, 0, "a client from before this coach's time who starts with them now");
});
await test("a refund takes back what its own payment earned, from the coach who earned it, and never more", async () => {
  const periods = [per(50, "2027-02-01", "2027-03-03"), per(50, "2027-03-03", "2027-04-02")], base = [pay(50, "2027-02-01", 199900, { reference: "p1" }), pay(50, "2027-03-03", 199933, { reference: "p2" })], back = (on, c, reference) => pay(50, on, -c, { kind: "refund", reference });
  const run = (extra, assignments = [IAN(50)]) => commission({ events: [...base, ...extra], periods, assignments, rates: [...TWENTY, rate(NEWC, 5000, "2027-03-20")] });
  assert.equal(run([back("2027-03-25", 199933, "p2")]).of(NEWC).commission_cents, 0, "at the rate it was earned with");
  assert.equal(run([back("2027-03-25", 199900, "p1")]).of(NEWC).commission_cents, 39987, "the first payment earned nothing, so nothing is taken back");
  assert.equal(run([back("2027-03-10", 66600, "p2"), back("2027-03-11", 133333, "p2")]).of(NEWC).commission_cents, 0, "in parts"); assert.equal(run([back("2027-03-10", 199933, "p2"), back("2027-03-11", 199933, "p2")]).of(NEWC).commission_cents, 0);
  const moved = run([back("2027-04-10", 199933, "p2")], [{ ...IAN(50), status: "ended" }, asg(601, 50, HEAD, "2027-04-05T00:00:00Z")]); assert.equal(moved.of(NEWC).commission_cents, 0); assert.equal(moved.of(HEAD).commission_cents, 0);
});
await test("a new rate never changes what was earned before it, 0 stops it, and card fees come off only when chosen", async () => {
  const periods = [per(51, "2027-01-02", "2027-02-01"), per(51, "2027-02-01", "2027-03-03"), per(51, "2027-03-03", "2027-04-02")], events = ["2027-01-02", "2027-02-01", "2027-03-03"].map(on => pay(51, on, 199900, { source: "whop", fee_cents: on < "2027-03" ? 15400 : null }));
  const run = rates => commission({ events, periods, assignments: [IAN(51)], rates }).of(NEWC);
  assert.equal(run([...TWENTY, rate(NEWC, 3000, "2027-03-01")]).commission_cents, 39980 + 59970); assert.equal(run([...TWENTY, rate(NEWC, 0, "2027-03-01")]).commission_cents, 39980);
  assert.deepEqual([run(TWENTY).commission_cents, run(TWENTY).fees_waiting], [79960, 0]); const net = run([rate(NEWC, 2000, "2027-01-01", true)]); assert.deepEqual([net.commission_cents, net.fees_waiting], [36900 + 39980, 1]);
});
await test("earned, approved and paid stay apart; a month is approved once, when it is over; later changes show as a difference", async () => {
  const periods = [per(52, "2027-02-01", "2027-03-03"), per(52, "2027-03-03", "2027-04-02")], events = [pay(52, "2027-02-01", 199900, { reference: "a" }), pay(52, "2027-03-03", 199900, { reference: "b" })], n = { i: 0 };
  let settled = [];
  const view = (extra = [], today = "2027-04-05") => commission({ events: [...events, ...extra], periods, assignments: [IAN(52)], rates: TWENTY, settled, today }).statements;
  const go = (action, x = {}, today = "2027-04-05", extra = []) => { const r = settle({ settled, statements: view(extra, today), action, coach_id: NEWC, month: "2027-03", userId: HEAD, nowIso: today + "T00:00:00Z", today, newId: () => "s" + ++n.i, ...x }); if (r.settled) settled = parseSettled({ settlements: r.settled }); return r; };
  assert.match(go("approve", { cents: 39980 }, "2027-03-20").error, /once it is over/); assert.equal(go("approve", { cents: 39979 }).status, 409);
  assert.ok(go("approve", { cents: 39980 }).settled); assert.match(go("approve", { cents: 0 }).error, /nothing to approve/);
  const nums = s => [s.earned_cents, s.open_cents, s.approved_cents, s.paid_cents]; assert.deepEqual(nums(view()[0]), [39980, 0, 39980, 0]);
  assert.match(go("paid", { settlement_id: "s1", paid_on: "2027-05-01" }).error, /today or earlier/); go("paid", { settlement_id: "s1", paid_on: "2027-04-05" }); assert.deepEqual(nums(view()[0]), [39980, 0, 0, 39980]);
  assert.ok(go("undo", { settlement_id: "s1" }).error, "paid is not undone by accident");
  const refund = [pay(52, "2027-04-03", -199900, { kind: "refund", reference: "b" })]; assert.deepEqual(view(refund, "2027-05-02").map(s => [s.month, ...nums(s)]), [["2027-04", -39980, -39980, 0, 0], ["2027-03", 39980, 0, 0, 39980]]);
  events.pop(); assert.deepEqual(nums(view()[0]), [0, -39980, 0, 39980], "a payment that was removed after it was approved"); events.push(pay(52, "2027-03-03"));
  go("unpaid", { settlement_id: "s1" }); go("undo", { settlement_id: "s1" }); assert.equal(settled.length, 0);
  assert.equal(parseSettled({ settlements: [{ id: "x", coach_id: NEWC, month: "2027-03", cents: 5, approved_at: "x", items: [{ id: "a", cents: 4 }] }] }).length, 0);
});
await test("a damaged or too early rate counts as none", async () => {
  assert.deepEqual(parseRates({ rates: [rate(NEWC, 2000, "2026-12-01"), rate(NEWC, 20000, "2027-01-01"), rate(NEWC, "20", "2027-01-01"), rate("", 20, "2027-01-01"), null] }), []);
  assert.deepEqual([parseRates(null), parseRates({}), rateOn([rate(NEWC, 100, "2027-02-01")], NEWC, "2027-01-31")], [[], [], null]);
});
console.log(`\n${passed} passed`);
