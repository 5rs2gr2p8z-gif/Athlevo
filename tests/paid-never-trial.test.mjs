/*
 * Free coaching trials ended on 2027-01-02 (owner decision): people who wanted to pay kept ending up in one.
 * No page, old link, invitation or coach can start a new one, and new enrollments need a confirmed payment before
 * an assessment or a plan is drafted. Trials that were already running keep their terms.
 *
 * Run: node tests/paid-never-trial.test.mjs
 */
import { readFileSync, readdirSync } from "node:fs";
import vm from "node:vm";
import { makeCoachingBillingHandler, handleCoachingWebhook } from "../lib/server/whopCoachingEndpoint.js";
import { coachingBillingConfig } from "../lib/server/whopCoachingBilling.js";
import { paidPlanProblem, planIsClosed, ALERTS } from "../lib/server/checkoutWatch.js";
import { makeTrialOps } from "../lib/server/coachStudio/trials.js";
import { mayPrepareCoaching, paidForCoaching } from "../lib/server/coachingPaid.js";
let p = 0, f = 0;
const t = (n, c, e) => { c ? (p++, console.log("PASS — " + n)) : (f++, console.log("FAIL — " + n + (e === undefined ? "" : "  [" + JSON.stringify(e) + "]"))); };
const read = x => readFileSync(new URL("../" + x, import.meta.url), "utf8");
const PERIODS = ["weekly", "monthly", "quarterly"];
const PRICE = { weekly: "₱670.88", monthly: "₱2,238.88", quarterly: "₱5,150.88" }, CENTS = { weekly: 67088, monthly: 223888, quarterly: 515088 };
const DIRECT = { weekly: "plan_vBukrYXPwK1Ie", monthly: "plan_hDJUZKlOh47fW", quarterly: "plan_yqpGaomVihZNl" };
const TRIAL = { weekly: "plan_PF6s7heN71fZs", monthly: "plan_4SCUei2zPhpzT", quarterly: "plan_juBNwQ8eBbTcu" };
const REF = "aaaaaaaa-1111-4111-8111-111111111111", NOW = Date.parse("2027-01-04T02:00:00Z");
const PROD = { ATHLEVO_ENV: "production", SUPABASE_URL: "x", SUPABASE_SERVICE_ROLE_KEY: "x", WHOP_COACHING_API_KEY: "k", WHOP_COACHING_BILLING_ENABLED: "true",
  WHOP_COACHING_VARIANT_WEEKLY: "plan_TW", WHOP_COACHING_VARIANT_MONTHLY: "plan_TM", WHOP_COACHING_VARIANT_QUARTERLY: "plan_TQ" };

/* ── the server ── */
// `plans` changes what Whop answers about a plan; `open` is a free-trial page this athlete opened earlier.
function shop({ plans = {}, planError = null, open = null } = {}) {
  const made = [], closed = [], rpcs = [], mails = [];
  const whop = {
    getPlan: async id => {
      if (planError) throw planError;
      const k = PERIODS.find(x => DIRECT[x] === id || TRIAL[x] === id);
      return { id, renewal_price: CENTS[k] / 100, initial_price: 0, currency: "php", trial_period_days: TRIAL[k] === id ? 7 : 0, ...(plans[id] || {}) };
    },
    createCheckoutConfiguration: async b => { made.push(b); return { id: "ch_new" }; },
    getCheckoutConfiguration: async id => ({ id, metadata: { athlevo_checkout_ref: REF } }),
    deleteCheckoutConfiguration: async id => { closed.push(id); return {}; },
    listPayments: async () => ({ data: [] })
  };
  const db = { configured: true,
    user: async tok => tok === "tok" ? { id: "ath", email: "new@test" } : null,
    rpc: async (fn, a) => { rpcs.push([fn, a]); return /state$/.test(fn) ? "eligible" : /^athlevo_start/.test(fn) ? { state: "ok", checkout_ref: REF, subscription_id: "s1" } : {}; },
    read: async q => ({ ok: true, rows: q.startsWith("profiles") ? [{ role: "athlete" }]
      : open && /status=eq\.pending_checkout/.test(q) && /kind=in\.\([^)]*trial/.test(q) ? [{ id: "s1", checkout_ref: REF, whop_checkout_config_id: open }] : [] }),
    write: async () => ({ ok: true, rows: [] }) };
  const h = makeCoachingBillingHandler({ env: { ...PROD, CHECKOUT_ALERT_EMAIL: "o@test.ph", RESEND_API_KEY: "k" }, db, now: () => NOW, whopFor: () => whop, sendEmail: async m => { mails.push(m); return "sent"; } });
  return { made, closed, rpcs, mails, whop, db, async start(body) {
    const r = {}; r.status = c => (r.code = c, r); r.json = b => (r.body = b, r); r.setHeader = () => {};
    const e = console.error; console.error = () => {};
    await h({ method: "POST", headers: { authorization: "Bearer tok" }, query: {}, body: { op: "start", accepted_terms: true, ...body } }, r); console.error = e;
    return r; } };
}

console.log("\n──── paid checkout ────");
for (const k of PERIODS) {
  const s = shop(), r = await s.start({ kind: "direct", period: k });
  t(`${k}: opens the paid plan, charged today, with no free days`, r.code === 200 && s.made.length === 1 && s.made[0].variant_id === DIRECT[k] && s.made[0].metadata.athlevo_kind === "direct" &&
    r.body.disclosure.due_today_display === PRICE[k] && !/trial/i.test(JSON.stringify(r.body)), [r.code, r.body, s.made]);
  for (const [what, opts] of [
    ["the plan got free days in Whop", { plans: { [DIRECT[k]]: { trial_period_days: 7 } } }],
    ["the plan charges another price", { plans: { [DIRECT[k]]: { renewal_price: 1 } } }],
    ["Whop does not show the plan", { planError: Object.assign(new Error("no"), { status: 500 }) }]]) {
    const x = shop(opts), b = await x.start({ kind: "direct", period: k });
    t(`${k}: refused when ${what}: no page, no record, and the owner is told`, b.code === 502 && /Nothing was charged|not available/i.test(b.body.error) && !x.made.length && !x.rpcs.some(c => /^athlevo_start/.test(c[0])) && x.mails.length === 1, [b.code, b.body, x.made.length, x.mails.length]);
  }
}
{
  const cfg = coachingBillingConfig(PROD), swapped = { ...cfg, directPlanIds: { ...cfg.directPlanIds, monthly: TRIAL.monthly } };
  t("a trial plan can never stand in for a paid one, even if Whop says nothing about it", /free trial plan/.test(await paidPlanProblem({ cfg: swapped, whop: { getPlan: async () => ({ renewal_price: 2238.88, trial_period_days: 0 }) }, period: "monthly" })));
  const s = shop({ open: "ch_trial" }), r = await s.start({ kind: "direct", period: "monthly" });
  t("a free-trial page opened earlier is closed before paying", r.code === 200 && s.closed.join() === "ch_trial" && s.made[0].variant_id === DIRECT.monthly, [s.closed, r.code]);
}

console.log("\n──── no new free trial, whatever is sent ────");
for (const body of [{ kind: "trial", tier: "coaching", period: "weekly" }, { kind: "trial", tier: "coaching", period: "monthly" }, { kind: "trial", period: "quarterly" }, { tier: "coaching", period: "monthly" }, { period: "weekly" },
  { kind: "", period: "quarterly" }, { kind: "paid", period: "monthly" }, { code: "ABCDEFGHJKLMNPQRSTUVWX23", tier: "coaching", period: "monthly" }, { code: "ABCDEFGHJKLMNPQRSTUVWX23", tier: "performance", period: "weekly" }]) {
  const s = shop(), r = await s.start(body);
  t(`refused, and nothing opens (${JSON.stringify(body)})`, r.code === 410 && r.body.state === "trials_closed" && /athlevo\.org\/join/.test(r.body.error) && !s.made.length && !s.rpcs.some(c => /^athlevo_(start|redeem)/.test(c[0])), [r.code, r.body]);
}
{
  const s = shop(), h = makeCoachingBillingHandler({ env: PROD, db: s.db, now: () => NOW, whopFor: () => s.whop });
  const get = async q => { const r = {}; r.status = c => (r.code = c, r); r.json = b => (r.body = b, r); r.setHeader = () => {}; await h({ method: "GET", headers: { authorization: "Bearer tok" }, query: q }, r); return r; };
  const i = await get({ op: "invite", code: "ABCDEFGHJKLMNPQRSTUVWX23" }), o = await get({ op: "offer" });
  t("an old invitation says trials have ended", i.code === 410 && i.body.valid === false && i.body.state === "trials_closed");
  t("an older app asking for the trial offer is told it may not start one", o.code === 200 && o.body.eligible === false && o.body.trial_state === "trials_closed" && !/trial_days|first_billing/.test(JSON.stringify(o.body.offers)));
  const wrote = [], ops = makeTrialOps({ sbRead: async () => ({ ok: true, rows: [{ role: "coach" }] }), sbWrite: async (...a) => { wrote.push(a); return { ok: true, rows: [{ id: "x" }] }; }, rpc: async (...a) => { wrote.push(a); return { state: "ok" }; }, env: PROD, now: () => NOW });
  const admin = { role: "admin", userId: "5a000000-0000-4000-8000-000000000001" };
  const inv = await ops.opInviteCreate(admin, { recommended_tier: "coaching" }), man = await ops.opManualTrialStart(admin, { athlete_id: admin.userId, start_date: "2027-01-04", end_date: "2027-01-10" });
  t("Coach Studio cannot create a trial invitation or start a manual trial, not even the owner", inv[0] === 410 && man[0] === 410 && !wrote.length, [inv, man]);
  t("a running manual trial can still have its last day moved", (await ops.opManualTrialExtend(admin, { athlete_id: admin.userId, end_date: "2027-01-10" }))[0] === 200);
  const cs = read("js/coachStudio.js");
  t("Coach Studio has no button for a new trial", !/New trial invitation|Start manual trial|trial_invite_create|manual_trial_start/.test(cs));
}

console.log("\n──── payment before coaching work ────");
{
  const day = "2027-01-05", P = (o = {}) => ({ source: "whop", source_ref: "mem_1:pay_1", price_cents: 223888, period_start: day, is_trial: false, ...o });
  const may = (periods, assignedAt = "2027-01-05T02:00:00Z") => mayPrepareCoaching({ periods, assignedAt });
  t("a new athlete with no payment gets no assessment or plan", !may([]));
  t("...nor with a free trial of any kind", !may([P({ source_ref: "mem_1:trial" })]) && !may([P({ source: "manual", is_trial: true, price_cents: 0 })]));
  t("...nor with a period recorded without money", !may([P({ source: "manual", price_cents: 0 })]) && !may([P({ source: "manual", price_cents: null })]));
  t("paid by card or by GCash: yes", may([P()]) && may([P({ source: "manual", source_ref: null })]));
  t("a trial that was already running keeps its assessment and plan", may([P({ source_ref: "mem_1:trial", period_start: "2027-01-02" })], "2027-01-02T04:41:00Z"));
  t("whoever was already with a coach is not blocked, even with no period recorded", may([], "2026-10-01T00:00:00Z") && may([], "2027-01-02T15:59:00Z") && !may([], "2027-01-02T16:01:00Z"));
  t("records that cannot be read are not taken as paid", await paidForCoaching(async () => ({ ok: false, rows: [] }), "a") === null);
  const api = read("api/providers/index.js"), engine = api.slice(api.indexOf('body.mode === "engine"'), api.indexOf("draftTrainingPlan(input)"));
  t("drafting a plan checks the payment before it reads or drafts anything", engine.indexOf("paidForCoaching(") > 0 && engine.indexOf("paidForCoaching(") < engine.indexOf("loadEngineInput(") && /code: "payment_required"/.test(engine));
  t("the Coach Studio list prepares a first assessment only after the same check", /filter\(a => a\.coach_id && mayPrepareCoaching\(/.test(read("lib/server/coachStudio/endpoint.js")));
}

console.log("\n──── what Whop reports ────");
for (const [kind, status, told] of [["direct", "trialing", true], ["direct", "active", false], ["trial", "trialing", false]]) {
  const s = shop(), e = console.error; console.error = () => {};
  await handleCoachingWebhook({ event: { type: "membership.activated", data: { id: "mem_1", status, plan: { id: kind === "trial" ? TRIAL.monthly : DIRECT.monthly }, metadata: { athlevo_checkout_ref: REF, athlevo_kind: kind, athlevo_period: "monthly", athlevo_price_cents: "223888" } } },
    webhookId: "w1", env: { ...PROD, CHECKOUT_ALERT_EMAIL: "o@test.ph", RESEND_API_KEY: "k" }, db: s.db, whop: { getMembership: async () => { throw new Error("offline"); } }, now: () => NOW, sendEmail: async m => { s.mails.push(m); return "sent"; } });
  console.error = e;
  t(`${kind} checkout, ${status}: the owner ${told ? "hears at once that a paid checkout started a trial" : "gets no such alert"}`, s.mails.some(m => JSON.stringify(m).includes(ALERTS.paid_started_trial.title)) === told, s.mails.length);
}

/* ── the pages ── */
console.log("\n──── /join and /trial ────");
function node(tag) {
  const n = { tag, children: [], attrs: {}, on: {}, className: "", style: {}, _t: "",
    get firstChild() { return this.children[0] || null; }, removeChild(c) { this.children = this.children.filter(x => x !== c); return c; },
    appendChild(c) { this.children.push(c); return c; }, setAttribute(k, v) { this.attrs[k] = v; if (k === "class") this.className = v; }, insertBefore(c) { this.children.unshift(c); return c; },
    addEventListener(k, fn) { this.on[k] = fn; }, remove() {},
    get textContent() { return this._t + this.children.map(c => c.textContent).join(" "); },
    set textContent(v) { this._t = v; this.children = []; } };
  return n;
}
const all = (n, ok) => [...(ok(n) ? [n] : []), ...n.children.flatMap(c => all(c, ok))];
const find = (n, cls) => all(n, x => String(x.className).split(" ").includes(cls));
const SHOP_OFFERS = (await (async () => { const o = {}; for (const kind of ["direct", ""]) {
  const s = shop(), h = makeCoachingBillingHandler({ env: PROD, db: s.db, now: () => NOW, whopFor: () => s.whop }), r = {}; r.status = () => r; r.json = b => (r.body = b, r); r.setHeader = () => {};
  await h({ method: "GET", headers: {}, query: { op: "offer", kind } }, r); o[kind || "trial"] = r.body; } return o; })());

async function page(address, { signedIn = false } = {}) {
  const u = new URL("https://athlevo.org" + address), main = node("main"), steps = node("div"), went = [], posts = [], store = {};
  const location = { href: u.href, pathname: u.pathname, search: u.search, hash: "", replace: x => went.push(x), reload() {} };
  const document = { createElement: node, createTextNode: s => Object.assign(node("#text"), { _t: s }), getElementById: id => id === "cb-main" ? main : id === "cb-steps" ? steps : null, querySelectorAll: () => [], addEventListener() {}, removeEventListener() {},
    body: Object.assign(node("body"), { getAttribute: () => u.pathname.startsWith("/join") ? "join" : "trial", dataset: { page: u.pathname.startsWith("/join") ? "join" : "trial" } }), readyState: "complete", hidden: false };
  const box = { console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, Date, JSON, Promise, URL, URLSearchParams, Intl, encodeURIComponent, location, document, navigator: { userAgent: "x" },
    localStorage: { setItem: (k, v) => { store[k] = v; }, removeItem() {} },
    AthlevoDeploy: { ok: true, isProduction: true, supabaseUrl: "x", supabaseAnonKey: "x" },
    supabase: { createClient: () => ({ auth: { getSession: async () => ({ data: { session: signedIn ? { access_token: "tok", user: { email: "a@test" } } : null } }) } }) },
    fetch: async (url, o) => {
      if (o && o.method === "POST") { posts.push(JSON.parse(o.body)); return { ok: false, status: 400, json: async () => ({ error: "stop here" }) }; }
      const direct = /kind=direct/.test(url), b = JSON.parse(JSON.stringify(SHOP_OFFERS[direct ? "direct" : "trial"]));
      return { ok: true, status: 200, json: async () => ({ ...b, eligible: true, trial_state: "eligible", purchase_state: "eligible" }) };
    } };
  box.window = box; box.globalThis = box;
  vm.runInNewContext(read("js/coachingBilling.js"), box);
  await new Promise(r => setTimeout(r, 30));
  return { main, went, posts, text: () => main.textContent, links: () => all(main, x => x.attrs.href).map(x => x.attrs.href),
    async press(label) { const b = all(main, x => x.tag === "button" && label.test(x.textContent))[0]; await b.on.click({ target: b }); await new Promise(r => setTimeout(r, 30)); },
    agree() { const a = all(main, x => x.attrs.id === "cb-agree")[0]; a.checked = true; a.on.change(); } };
}
for (const k of PERIODS) {
  const first = await page("/join?period=" + k);
  t(`/join, ${k}: no trial to choose and no way to one`, first.text().includes(PRICE[k]) && !first.links().some(x => /trial/.test(x)) && !/₱0/.test(first.text()) && !/start.{0,12}free trial|continue with the free trial/i.test(first.text()), [first.links(), first.text().slice(0, 300)]);
  const [base, added] = { weekly: ["₱599/week", "₱71.88"], monthly: ["₱1,999/month", "₱239.88"], quarterly: ["₱4,599/3 months", "₱551.88"] }[k], card = find(first.main, "cb-offer").filter(x => all(x, i => i.attrs.value === k).length)[0].textContent.replace(/\s+\//g, "/");
  t(`/join, ${k}: the card shows the base rate, the adjustment and the total`, card.includes(base) && card.includes("12% pricing adjustment") && card.includes("For payment processing and operational costs") && card.includes(added) && /Total ?₱/.test(card) && card.includes(PRICE[k]), card);
  t(`/join, ${k}: the button and the billing terms name the total, never the base rate`, all(first.main, x => x.tag === "button" && x.textContent === "Continue to pay " + PRICE[k] + " today").length === 1 && first.text().includes(PRICE[k] + " today, then the same amount every") && /Cancel any time/.test(first.text()));
  t(`/join, ${k}: no banner, nothing about trials, and no part of the price called a tax or a surcharge`, !find(first.main, "cb-kind").length && !/trial|VAT|surcharge|you pay today/i.test(first.text()), first.text());
  const me = await page("/join?period=" + k, { signedIn: true });
  t(`/join, ${k}, back from sign-up: the amount due today and the next charge, before paying`, /Before you pay/.test(me.text()) && /Due today/.test(me.text()) && me.text().includes(PRICE[k]) && /Next charge/.test(me.text()) && !me.links().some(x => /trial/.test(x)) && !/₱0/.test(me.text()), me.text().slice(0, 300));
  me.agree(); await me.press(/Continue to pay/);
  const sent = me.posts.filter(x => x.op === "start");
  t(`/join, ${k}: asks the server for paid coaching for exactly that period`, sent.length === 1 && sent[0].kind === "direct" && sent[0].period === k, me.posts);
  for (const a of ["/trial?period=" + k, "/trial?offer=coaching&period=" + k, "/trial?invite=ABCDEFGHJKLMNPQRSTUVWX23&period=" + k]) {
    const old = await page(a, { signedIn: true });
    t(`${a.slice(0, 40)}: an old trial address opens paid coaching and starts nothing`, old.went.join() === "/join?period=" + k && !old.posts.length && !/free trial/i.test(old.text()), old.went);
  }
}
{
  const p = await page("/join"), pay = () => all(p.main, x => x.tag === "button" && /^Continue to pay/.test(x.textContent))[0].textContent, pick = k => all(p.main, x => x.attrs.value === k)[0].on.change();
  t("/join opens on monthly", pay() === "Continue to pay " + PRICE.monthly + " today");
  for (const k of ["weekly", "quarterly", "monthly"]) { pick(k); t(`choosing ${k} changes the button and the terms`, pay() === "Continue to pay " + PRICE[k] + " today" && p.text().includes(PRICE[k] + " today, then the same amount every"), pay()); }
}
t("/trial alone, and an odd period, open /join", (await page("/trial")).went.join() === "/join" && (await page("/trial?period=//evil.test")).went.join() === "/join");

console.log("\n──── the app and the public pages ────");
async function paywall(answer = {}) {
  const root = node("div"), went = [], urls = [];
  const box = { console, setTimeout, clearTimeout, Date, JSON, Promise, encodeURIComponent, Intl,
    localStorage: { getItem: k => answer.choice && k === "athlevo_offer_choice" ? answer.choice : null, setItem() {} },
    location: { assign: u => went.push(u) }, scrollTo() {}, showScreen() {}, open: u => went.push(u), ATHLEVO_COACHING_PAYWALL: true,
    document: { createElement: node, getElementById: id => id === "coachingOfferRoot" ? root : null, querySelector: () => null },
    fetch: async url => { urls.push(url); return { ok: true, json: async () => ({ ...JSON.parse(JSON.stringify(SHOP_OFFERS.direct)), eligible: true, ...answer }) }; } };
  box.window = box; box.globalThis = box;
  vm.runInNewContext(read("js/coachingPaywall.js"), box);
  box.AthlevoCoachingOffer.open({ role: "athlete" }, () => went.push("fallback"));
  await new Promise(r => setTimeout(r, 30));
  return { root, went, urls, buttons: () => find(root, "pw-cta"), pick: per => find(root, "pw-option").find(o => o.attrs["data-period"] === per).on.click() };
}
for (const k of PERIODS) {
  const a = await paywall(); a.pick(k);
  const b = a.buttons();
  t(`the app's offer page, ${k}: one button, with what is paid today`, b.length === 1 && b[0].textContent.includes(PRICE[k] + " today. Next charge") && !/trial|₱0/i.test(a.root.textContent), a.root.textContent);
  b[0].on.click();
  t(`...and it opens paid coaching for ${k}`, a.went.join() === "/join?period=" + k, a.went);
}
t("the app asks only for the paid offer", (await paywall()).urls.every(u => /kind=direct/.test(u)));
t("someone who may not buy gets the usual screen instead", (await paywall({ eligible: false })).went.join() === "fallback");
{
  const back = await paywall({ choice: JSON.stringify({ kind: "paid", period: "quarterly", at: Date.now() }) });
  t("a period chosen before signing up is kept", back.buttons()[0].textContent.includes(PRICE.quarterly));
  t("a damaged saved choice breaks nothing", (await paywall({ choice: "{broken" })).buttons().length === 1);
  const shut = await paywall({ checkout_enabled: false }); shut.buttons()[0].on.click();
  t("while card payment is closed the button opens Messenger", /m\.me/.test(shut.went[0]));
}
{
  // Every button, page and script the public or an athlete can reach.
  const pages = ["store.html", ...readdirSync(new URL("../store-pages", import.meta.url)).filter(x => x.endsWith(".html")).map(x => "store-pages/" + x)];
  const offers = ["js/landingContent.js", "js/storeCatalog.js", "js/storefront.js", "js/trialLinks.js", "js/coachingPaywall.js"];
  const code = x => read(x).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  for (const x of pages) t(x + " offers no free trial", !/free trial|\/trial\b/i.test(read(x)));
  for (const x of offers) t(x + " offers no free trial and never links to it", !/free (coaching )?trial|["'`]\/trial/i.test(code(x)));
  const home = read("index.html");
  t("the home page and the app never link to the trial", !/["'`]\/trial\b/.test(home) && !/free coaching trial|7-day free trial/i.test(home));
  const b = code("js/coachingBilling.js");
  t("the checkout script has no link to the trial either", !/href: *"\/trial|"\/trial\?/.test(b));
  t("the real subscription decides the confirmation page, and a trial never reads as a payment", /if \(sub\.in_trial\) \{/.test(b) && (b.match(/started\(card, sub\);/g) || []).length === 2 && b.includes('"You paid ₱0 today"') && b.includes('"Paid today: " + sub.total_display'));
  t("no price is written into the public button script", !/599|1,999|4,599|2,238|670|5,150/.test(read("js/trialLinks.js")));
  const routes = JSON.parse(read("vercel.json")).rewrites, to = s => (routes.find(r => r.source === s) || {}).destination;
  t("/join and /trial stay two pages, and search engines are kept off the trial page", to("/join") === "/join.html" && to("/trial") === "/trial.html" && /noindex/.test(read("trial.html")));
}
t("the daily check sees when Whop still sells a free trial plan", planIsClosed({ visibility: "archived" }) && planIsClosed({ visibility: "hidden", unlimited_stock: false, stock: 0 })
  && !planIsClosed({ visibility: "hidden", unlimited_stock: true, stock: null }) && !planIsClosed({ visibility: "hidden", unlimited_stock: false, stock: 3 }) && !planIsClosed(null));
console.log(`\n${p} passed, ${f} failed`);
if (f) process.exit(1);
