/*
 * Athlevo Coaching paywall: the in-app offer after the assessment (js/coachingPaywall.js), the
 * server's op=offer and self-serve op=start (lib/server/whopCoachingEndpoint.js), and the wiring in
 * index.html, js/onboarding.js and js/appMode.js. The database rules are in
 * whop-coaching-billing-db.test.mjs.
 *
 * Run: node tests/coaching-paywall.test.mjs
 */
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { makeCoachingBillingHandler } from "../lib/server/whopCoachingEndpoint.js";
import { makeTrialOps } from "../lib/server/coachStudio/trials.js";

let p = 0, f = 0;
const t = (n, c, e) => { c ? (p++, console.log("PASS — " + n)) : (f++, console.log("FAIL — " + n + (e ? "  [" + e + "]" : ""))); };
const read = x => readFileSync(new URL("../" + x, import.meta.url), "utf8");
const NOW = Date.parse("2026-12-21T02:00:00Z"); // 10:00 Manila, Monday
const COACH = "0b1c2d3e-4f50-4617-8899-aabbccddeeff";
const STAGING = {
  ATHLEVO_ENV: "staging", WHOP_ENVIRONMENT: "sandbox", WHOP_COACHING_API_KEY: "test_key",
  WHOP_COACHING_VARIANT_WEEKLY: "plan_W", WHOP_COACHING_VARIANT_MONTHLY: "plan_M", WHOP_COACHING_VARIANT_QUARTERLY: "plan_Q",
  WHOP_COACHING_VARIANT_PLAN: "plan_P", WHOP_COACHING_VARIANT_ONE_ON_ONE: "plan_O",
  WHOP_COACHING_BILLING_ENABLED: "true", APP_URL: "https://staging.athlevo.test", WHOP_COACHING_DEFAULT_COACH_ID: COACH
};
const PROD_OFF = { ATHLEVO_ENV: "production", WHOP_ENVIRONMENT: "production" };

function resObj() { const r = { code: null, body: null }; r.status = c => (r.code = c, r); r.json = b => (r.body = b, r); r.setHeader = () => {}; return r; }
async function run(h, req) { const r = resObj(); await h(Object.assign({ headers: {}, query: {} }, req), r); return r; }
function mockDb(state) {
  const calls = [];
  return {
    calls, configured: true,
    async user(tok) { return state.users[tok] || null; },
    async rpc(fn, args) {
      calls.push([fn, args]);
      if (fn === "athlevo_self_serve_trial_state") return state.trialState;
      if (fn === "athlevo_start_self_serve_trial") return state.start;
      if (fn === "athlevo_redeem_trial_invite") return { state: "invalid" };
      return null;
    },
    async read(path) {
      calls.push(["read", path]);
      if (path.startsWith("profiles")) return { ok: true, rows: [{ role: state.role || "athlete" }] };
      if (path.startsWith("coaching_subscriptions")) return { ok: true, rows: [{ id: "sub_1", status: "pending_checkout" }] };
      return { ok: true, rows: [] };
    },
    async write(path, method, body) { calls.push(["write", path, method, body]); return { ok: true, rows: [] }; }
  };
}
const whopLog = [];
const whopFor = () => ({ createCheckoutConfiguration: async b => { whopLog.push(b); return { id: "ch_1" }; } });
const auth = { authorization: "Bearer tok" };

console.log("\n──── op=offer ────");
{
  const state = { users: { tok: { id: "ath_new" } }, trialState: "eligible" };
  const h = makeCoachingBillingHandler({ env: STAGING, db: mockDb(state), now: () => NOW, whopFor });
  const anon = await run(h, { method: "GET", query: { op: "offer" } });
  t("signed out: the offer is public, with no trial eligibility", anon.code === 200 && anon.body.eligible === false && anon.body.trial_state === "signed_out");
  const o = anon.body.offers || [];
  t("only Athlevo Coaching, weekly, monthly and 3 months", o.length === 3 && o.every(x => x.tier === "coaching") && o.map(x => x.period).join() === "weekly,monthly,quarterly");
  t("monthly is the default", anon.body.default_period === "monthly");
  t("prices are ₱670.88, ₱2,238.88 and ₱5,150.88", o.map(x => x.priceCents).join() === "67088,223888,515088");
  t("the private ₱999 and ₱4,998 options are never in it", !/999\b|4,998|4998/.test(JSON.stringify(o).replace(/2,238\.88|223888/g, "")));
  const m = o.find(x => x.period === "monthly");
  t("each option carries the full disclosure (total with tax, first charge date)", m.disclosure.total_display === "₱2,238.88" && /December/.test(m.disclosure.first_billing_date_display));
  const me = await run(h, { method: "GET", headers: auth, query: { op: "offer" } });
  t("signed in and eligible", me.body.eligible === true && me.body.checkout_enabled === true);
  for (const s of ["legacy_account", "trial_used", "already_subscribed"]) {
    state.trialState = s;
    const r = await run(h, { method: "GET", headers: auth, query: { op: "offer" } });
    t(`"${s}" accounts are not offered a trial`, r.body.eligible === false && r.body.trial_state === s);
  }
  state.trialState = "eligible"; state.role = "coach";
  const coach = await run(h, { method: "GET", headers: auth, query: { op: "offer" } });
  t("coaches and admins are not offered a trial", coach.body.eligible === false && coach.body.trial_state === "staff");
  const prod = makeCoachingBillingHandler({ env: PROD_OFF, db: mockDb({ users: {}, trialState: "eligible" }), now: () => NOW, whopFor });
  const pr = await run(prod, { method: "GET", query: { op: "offer" } });
  t("production with billing off: checkout is closed", pr.code === 200 && pr.body.checkout_enabled === false);
}

console.log("\n──── self-serve op=start ────");
{
  const REF = "6f1c2d3e-4b5a-4c7d-8e9f-0a1b2c3d4e5f";
  const state = { users: { tok: { id: "ath_new" } }, start: { state: "ok", subscription_id: "sub_1", checkout_ref: REF } };
  const db = mockDb(state);
  const h = makeCoachingBillingHandler({ env: STAGING, db, now: () => NOW, whopFor });
  const r = await run(h, { method: "POST", headers: auth, body: { op: "start", kind: "trial", tier: "performance", period: "monthly", accepted_terms: true } });
  const call = db.calls.find(x => x[0] === "athlevo_start_self_serve_trial");
  t("no invitation starts Athlevo Coaching only, whatever tier is sent", r.code === 200 && call && call[1].p_tier === "coaching");
  t("...with the default coach", call && call[1].p_coach === COACH);
  t("...and Whop's monthly Athlevo Coaching plan", whopLog[0] && whopLog[0].variant_id === "plan_M" && whopLog[0].metadata.athlevo_tier === "coaching");
  t("...never the invitation function", !db.calls.some(x => x[0] === "athlevo_redeem_trial_invite"));
  whopLog.length = 0;
  const nt = await run(h, { method: "POST", headers: auth, body: { op: "start", kind: "trial", period: "monthly" } });
  t("the terms must be confirmed", nt.code === 400 && !whopLog.length);
  for (const [s, code] of [["legacy_account", 409], ["trial_used", 409], ["already_subscribed", 409], ["invalid_tier", 400]]) {
    state.start = { state: s };
    const x = await run(h, { method: "POST", headers: auth, body: { op: "start", kind: "trial", period: "weekly", accepted_terms: true } });
    t(`"${s}" is refused with no checkout`, x.code === code && !whopLog.length, String(x.code));
  }
  state.role = "admin"; state.start = { state: "ok", subscription_id: "sub_1", checkout_ref: REF };
  const a = await run(h, { method: "POST", headers: auth, body: { op: "start", kind: "trial", period: "weekly", accepted_terms: true } });
  t("coach and admin accounts cannot start one", a.code === 409 && !whopLog.length);
  const off = makeCoachingBillingHandler({ env: { ...STAGING, WHOP_COACHING_BILLING_ENABLED: "" }, db: mockDb({ users: { tok: { id: "x" } }, start: state.start }), now: () => NOW, whopFor });
  const o = await run(off, { method: "POST", headers: auth, body: { op: "start", kind: "trial", period: "monthly", accepted_terms: true } });
  t("with billing off nothing can start", o.code === 503 && !whopLog.length);
  const bad = makeCoachingBillingHandler({ env: { ...STAGING, WHOP_COACHING_DEFAULT_COACH_ID: "not-a-uuid" }, db: mockDb({ users: { tok: { id: "y" } }, start: state.start }), now: () => NOW, whopFor });
  const b = await run(bad, { method: "POST", headers: auth, body: { op: "start", kind: "trial", period: "monthly", accepted_terms: true } });
  t("a malformed default coach id is ignored", b.code === 200);
}

console.log("\n──── js/coachingPaywall.js ────");
{
  const box = { localStorage: { getItem() { return null; }, setItem() {} } };
  box.window = box; box.globalThis = box;
  vm.runInNewContext(read("js/coachingPaywall.js"), box);
  const P = box.AthlevoCoachingOffer;
  t("the module loads", P && typeof P.afterOnboarding === "function" && typeof P.open === "function");
  // Feed it the server's real offer and read its helpers through a rendered state.
  const h = makeCoachingBillingHandler({ env: STAGING, db: mockDb({ users: {} }), now: () => NOW, whopFor });
  const offer = (await run(h, { method: "GET", query: { op: "offer", kind: "direct" } })).body;
  const monthly = offer.offers.find(x => x.period === "monthly");
  const text = P._disclosureText(monthly);
  t("disclosure: what is charged today, and the next charge date", /^₱2,238\.88\b.* is charged today/.test(text) && text.includes(monthly.disclosure.next_billing_date_display) && !/trial|₱0/i.test(text));
  t("disclosure: the price is the whole amount, no part of it is called tax", !/12%|including|VAT/.test(text) && !/₱1,999|₱239\.88/.test(text));
  t("disclosure: automatic renewal and how to cancel", /then the same amount every month from/.test(text) && /Cancel any time in the app/.test(text));
  t("goal summary from the assessment", P._goalSummary({ goal: "Half marathon in 1:59", target_race: "Manila Marathon", race_date: "2027-02-14" }) === "Half marathon in 1:59 · Manila Marathon · Feb 14, 2027");
  const src = read("js/coachingPaywall.js");
  t("the one button says Start Coaching", src.includes('"Start Coaching"') && !/"[^"]*Free Trial[^"]*"/.test(src));
  t("the free app is always one tap away", src.includes('"Continue with the free app"'));
  t("monthly is labelled Recommended and the 3-month option shows its savings", src.includes('monthly: "Recommended"') && /Save " \+ save \+ "% vs\. monthly/.test(src));
  const save = Math.round((1 - 515088 / (223888 * 3)) * 100);
  t("3 months saves 23% against paying monthly", save === 23);
  t("the subtitle says Running coaching", src.includes("Personalized training. Running coaching. Built around you."));
  t("it opens the paid checkout (tests/paid-never-trial.test.mjs)", src.includes('"/join?period="'));
  t("while billing is off it opens Messenger", src.includes("https://m.me/61574957235305"));
  t("no private price appears in the paywall", !/₱?999\b|4,998|4998/.test(src));
  t("coaches and admins never see it", /profile\.role === "coach" \|\| profile\.role === "admin"/.test(src));
}

console.log("\n──── wiring ────");
{
  const index = read("index.html"), onboarding = read("js/onboarding.js"), mode = read("js/appMode.js"), trial = read("js/coachingBilling.js");
  t("index.html has the paywall screen and loads the module", index.includes('id="screen-coaching-offer"') && index.includes('src="js/coachingPaywall.js?v='));
  t("the paywall shows after the assessment, then onboarding carries on", /AthlevoCoachingOffer\.afterOnboarding\(obProfile && obProfile\.id, obProfile, resolve\)/.test(onboarding));
  t("it is switched on in js/appMode.js", /root\.ATHLEVO_COACHING_PAYWALL = true;/.test(mode));
  t("Home's \"Connect with your coach\" opens it for eligible athletes with no coach, else the Coach tab",
    /notConnected && window\.AthlevoCoachingOffer && AthlevoCoachingOffer\.isOn\(\)\) \{\s*return AthlevoCoachingOffer\.open\(null, openCoachTab\)/.test(index));
  t("Settings > Upgrade to coaching opens it for eligible athletes", /AthlevoCoachingOffer\.open\(null, function \(\)/.test(index));
  t("the trial page works without an invitation", /!code && !params\.has\("invite"\)\) return selfServe/.test(trial));
  t("...and then says it is a trial and sends no invitation code", /state\.selfServe\s*\n?\s*\? \{ kind: "trial", tier: "coaching", period: state\.period, accepted_terms: true \}/.test(trial));
}

console.log("\n──── Coach Studio: trials started in the app ────");
{
  const C1 = "5a000000-0000-4000-8000-000000000001", A1 = "5a0000c0-0000-4000-8000-0000000000d1", A2 = "5a0000c0-0000-4000-8000-0000000000e1";
  const subs = [
    { id: "s1", athlete_id: A1, coach_id: C1, invite_id: null, tier: "coaching", billing_period: "quarterly", status: "trialing", created_at: "2026-12-20T01:00:00Z", trial_started_at: "2026-12-20T01:05:00Z", trial_ends_at: "2026-12-27T01:05:00Z" },
    { id: "s2", athlete_id: A2, coach_id: null, invite_id: null, tier: "coaching", billing_period: "monthly", status: "pending_checkout", created_at: "2026-12-21T01:00:00Z" },
    { id: "s3", athlete_id: "x", coach_id: C1, invite_id: "inv1", tier: "coaching", billing_period: "weekly", status: "active", created_at: "2026-12-10T01:00:00Z", first_paid_at: "2026-12-17T01:00:00Z" }
  ];
  const invites = [{ id: "inv1", code: "ABC", coach_id: C1, recommended_tier: "coaching", status: "active", created_at: "2026-12-09T00:00:00Z", expires_at: "2026-12-30T00:00:00Z", opened_at: "2026-12-09T01:00:00Z", redeemed_by: "x", redeemed_at: "2026-12-10T01:00:00Z" }];
  const reads = [];
  const sbRead = async path => {
    reads.push(path);
    const mine = path.includes("coach_id=eq.");
    if (path.startsWith("coaching_trial_invites")) return { ok: true, rows: invites };
    if (path.startsWith("coaching_subscriptions")) return { ok: true, rows: mine ? subs.filter(x => x.coach_id === C1) : subs };
    if (path.startsWith("profiles")) return { ok: true, rows: [{ id: A1, full_name: "Dina Paywall" }, { id: C1, full_name: "Coach Dean" }] };
    return { ok: true, rows: [] };
  };
  const ops = makeTrialOps({ sbRead, sbWrite: async () => ({ ok: true, rows: [] }), env: { ATHLEVO_ENV: "production" }, now: () => NOW });
  const [code, d] = await ops.opTrials({ role: "admin", userId: C1 });
  const app = d.invites.filter(r => r.source === "app");
  t("admins see every trial started in the app, next to invitations", code === 200 && app.length === 2 && d.invites.length === 3);
  const dina = app.find(r => r.athlete_id === A1);
  t("...with the athlete's name, offer, price and trial stage", dina.athlete_name === "Dina Paywall" && dina.stage === "trial_active" && /3 months|3-month/i.test(dina.offer_name + " " + (dina.sub && dina.sub.price)) && dina.sub.trial_ends_at === "2026-12-27T01:05:00Z");
  t("...counted as activated", d.counts.activated === 1 && d.counts.converted === 1);
  t("an app trial has no invitation link", dina.link === null);
  const pend = app.find(r => r.athlete_id === A2);
  t("one still at checkout shows as Account created, with no coach yet", pend.stage === "account_created" && pend.coach_name === "Not assigned yet");
  const [, mine] = await ops.opTrials({ role: "coach", userId: C1 });
  t("a coach sees the app trials assigned to them only", mine.invites.filter(r => r.source === "app").length === 1);
  const cs = read("js/coachStudio.js");
  t("Coach Studio labels them Signed up in the app", cs.includes('"Signed up in the app · "'));
}

console.log(`\n${p} passed, ${f} failed`);
if (f) process.exit(1);
