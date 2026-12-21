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
  t("prices are ₱599, ₱1,999 and ₱4,599 before tax", o.map(x => x.priceCents).join() === "59900,199900,459900");
  t("the private ₱999 and ₱4,998 options are never in it", !/999\b|4,998|4998/.test(JSON.stringify(o).replace(/1,999|199900|1999/g, "")));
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
  const r = await run(h, { method: "POST", headers: auth, body: { op: "start", tier: "performance", period: "monthly", accepted_terms: true } });
  const call = db.calls.find(x => x[0] === "athlevo_start_self_serve_trial");
  t("no invitation starts Athlevo Coaching only, whatever tier is sent", r.code === 200 && call && call[1].p_tier === "coaching");
  t("...with the default coach", call && call[1].p_coach === COACH);
  t("...and Whop's monthly Athlevo Coaching plan", whopLog[0] && whopLog[0].variant_id === "plan_M" && whopLog[0].metadata.athlevo_tier === "coaching");
  t("...never the invitation function", !db.calls.some(x => x[0] === "athlevo_redeem_trial_invite"));
  whopLog.length = 0;
  const nt = await run(h, { method: "POST", headers: auth, body: { op: "start", period: "monthly" } });
  t("the terms must be confirmed", nt.code === 400 && !whopLog.length);
  for (const [s, code] of [["legacy_account", 409], ["trial_used", 409], ["already_subscribed", 409], ["invalid_tier", 400]]) {
    state.start = { state: s };
    const x = await run(h, { method: "POST", headers: auth, body: { op: "start", period: "weekly", accepted_terms: true } });
    t(`"${s}" is refused with no checkout`, x.code === code && !whopLog.length, String(x.code));
  }
  state.role = "admin"; state.start = { state: "ok", subscription_id: "sub_1", checkout_ref: REF };
  const a = await run(h, { method: "POST", headers: auth, body: { op: "start", period: "weekly", accepted_terms: true } });
  t("coach and admin accounts cannot start one", a.code === 409 && !whopLog.length);
  const off = makeCoachingBillingHandler({ env: { ...STAGING, WHOP_COACHING_BILLING_ENABLED: "" }, db: mockDb({ users: { tok: { id: "x" } }, start: state.start }), now: () => NOW, whopFor });
  const o = await run(off, { method: "POST", headers: auth, body: { op: "start", period: "monthly", accepted_terms: true } });
  t("with billing off nothing can start", o.code === 503 && !whopLog.length);
  const bad = makeCoachingBillingHandler({ env: { ...STAGING, WHOP_COACHING_DEFAULT_COACH_ID: "not-a-uuid" }, db: mockDb({ users: { tok: { id: "y" } }, start: state.start }), now: () => NOW, whopFor });
  const b = await run(bad, { method: "POST", headers: auth, body: { op: "start", period: "monthly", accepted_terms: true } });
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
  const offer = (await run(h, { method: "GET", query: { op: "offer" } })).body;
  const monthly = offer.offers.find(x => x.period === "monthly");
  const text = P._disclosureText(monthly);
  t("disclosure: ₱0 today, total with tax, first charge date", /^₱0 today\./.test(text) && text.includes("₱2,238.88/month") && text.includes(monthly.disclosure.first_billing_date_display));
  t("disclosure: tax shown on top of the base price", text.includes("including 12% tax (₱1,999 + ₱239.88)"));
  t("disclosure: automatic renewal and how to cancel", /Renews automatically/.test(text) && /Cancel any time in the app before/.test(text));
  t("goal summary from the assessment", P._goalSummary({ goal: "Half marathon in 1:59", target_race: "Manila Marathon", race_date: "2027-02-14" }) === "Half marathon in 1:59 · Manila Marathon · Feb 14, 2027");
  const src = read("js/coachingPaywall.js");
  t("the main button says Start My 7-Day Free Trial", src.includes('"Start My 7-Day Free Trial"'));
  t("the free app is always one tap away", src.includes('"Continue with the free app"'));
  t("monthly is labelled Recommended and the 3-month option shows its savings", src.includes('monthly: "Recommended"') && /Save " \+ save \+ "% vs\. monthly/.test(src));
  const save = Math.round((1 - 459900 / (199900 * 3)) * 100);
  t("3 months saves 23% against paying monthly", save === 23);
  t("the subtitle says Running coaching", src.includes("Personalized training. Running coaching. Built around you."));
  t("checkout goes to the same trial page and Whop checkout as invitations", src.includes('"/trial?offer=coaching&period="'));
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
  t("the trial page accepts the paywall's link (no invitation)", /params\.get\("offer"\) === "coaching"\) return selfServe/.test(trial));
  t("the trial page sends no invitation code for a paywall trial", /state\.selfServe\s*\n?\s*\? \{ tier: "coaching", period: state\.period, accepted_terms: true \}/.test(trial));
}

console.log(`\n${p} passed, ${f} failed`);
if (f) process.exit(1);
