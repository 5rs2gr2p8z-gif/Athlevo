/*
 * A coaching payment made on a plain Whop link, from Whop's message to active coaching, on a real (in-memory) database.
 *   PGLITE_DIR=/folder/with/node_modules node tests/plain-payment-db.test.mjs
 */
import { loadPGlite, openDb, read } from "./fixtures/business-db.mjs";
import { receiveWhopMessage, linkWaiting } from "../lib/server/whopInbox.js";
import { handleCoachingWebhook, makeCoachingBillingHandler } from "../lib/server/whopCoachingEndpoint.js";
const PGlite = await loadPGlite();
if (!PGlite) { console.log("SKIP plain-payment-db: @electric-sql/pglite not available (set PGLITE_DIR)"); process.exit(0); }
const pg = await openDb(PGlite), q = async (s, p) => (await pg.query(s, p)).rows;
for (const f of ["20261224000200_paid_before_registering", "20261225000100_trial_never_replaces_manual_billing", "20261227000100_direct_checkout"]) await pg.exec(read("db/whop-billing/" + f + ".sql"));
await q("alter table public.profiles add column if not exists email text");
await q("alter table auth.users add column if not exists email_confirmed_at timestamptz");
await q("update public.athlevo_billing_settings set value = to_jsonb(now() - interval '30 days') where key='legacy_cutoff'");
let pass = 0, fail = 0; const log = console.log, quiet = () => {};
const check = (name, ok, note) => { ok ? pass++ : fail++; log(`${ok ? "PASS" : "FAIL"} — ${name}${ok || note == null ? "" : ": " + JSON.stringify(note).slice(0, 600)}`); };
console.log = console.error = quiet;

/* PostgREST, as far as these queries go. */
const OPS = { eq: "=", neq: "<>", gte: ">=", lte: "<=", gt: ">", lt: "<", ilike: "ilike" };
const col = c => c.includes("->") ? c.split(/->>?/).reduce((a, k, i, l) => i ? `${a}${i === l.length - 1 ? "->>" : "->"}'${k}'` : k, "") : `"${c}"`;
function cond(c, v) {
  let not = ""; if (v.startsWith("not.")) { not = "not "; v = v.slice(4); }
  const i = v.indexOf("."), op = v.slice(0, i), x = v.slice(i + 1), lit = s => `'${s.replace(/^"|"$/g, "").replace(/'/g, "''")}'`;
  if (op === "is") return `${not}(${col(c)} is ${x})`;
  if (op === "in") return `${not}(${col(c)}::text in (${x.slice(1, -1).split(",").map(lit).join(",")}))`;
  if (op === "like") return `${not}(${col(c)} like ${lit(x.replace(/\*/g, "%"))})`;
  if (!OPS[op]) throw new Error("operator " + op);
  return `${not}(${col(c)} ${OPS[op]} ${lit(x)})`;
}
function where(path) {
  const [table, qs = ""] = path.split("?"), w = [], o = { table, order: "", limit: "" };
  for (const part of qs.split("&").filter(Boolean)) {
    const i = part.indexOf("="), k = decodeURIComponent(part.slice(0, i)), v = decodeURIComponent(part.slice(i + 1));
    if (["select", "on_conflict"].includes(k)) continue;
    if (k === "limit") o.limit = ` limit ${Number(v)}`;
    else if (k === "order") o.order = " order by " + v.split(",").map(s => { const [c, d, n] = s.split("."); return `"${c}" ${d || "asc"}${n === "nullslast" ? " nulls last" : ""}`; }).join(",");
    else if (k === "or") w.push("(" + v.slice(1, -1).split(/,(?![^(]*\))/).map(s => cond(s.slice(0, s.indexOf(".")), s.slice(s.indexOf(".") + 1))).join(" or ") + ")");
    else w.push(cond(k, v));
  }
  o.where = w.length ? " where " + w.join(" and ") : ""; return o;
}
const val = v => v && typeof v === "object" ? JSON.stringify(v) : v;
const db = {
  configured: true,
  async read(path) { const o = where(path); try { return { ok: true, status: 200, rows: JSON.parse(JSON.stringify(await q(`select * from public.${o.table}${o.where}${o.order}${o.limit}`))) }; } catch (e) { if (/does not exist/.test(e.message)) return { ok: false, status: 404, rows: [] }; throw e; } },
  async write(path, method, body, prefer = "") {
    const o = where(path), ks = Object.keys(body || {}), vs = ks.map(k => val(body[k]));
    try {
      const rows = method === "PATCH" ? await q(`update public.${o.table} set ${ks.map((k, i) => `"${k}"=$${i + 1}`).join(",")}${o.where} returning *`, vs)
        : await q(`insert into public.${o.table}(${ks.map(k => `"${k}"`).join(",")}) values(${ks.map((_, i) => "$" + (i + 1)).join(",")})${/ignore-duplicates/.test(prefer) ? " on conflict do nothing" : ""} returning *`, vs);
      return { ok: true, status: 200, rows };
    } catch (e) { return { ok: false, status: /duplicate/.test(e.message) ? 409 : 400, rows: [], error: e.message }; }
  },
  async rpc(fn, a) { const k = Object.keys(a); return (await q(`select public.${fn}(${k.map((x, i) => `${x} => $${i + 1}`).join(",")}) r`, k.map(x => val(a[x]))))[0].r; },
  async adminUser(id) { return (await q("select id,email,email_confirmed_at from auth.users where id=$1", [id]))[0] || null; },
  async user(t) { return this.adminUser(t); }
};

const NOW = Date.now(), DAY = 86400000, iso = ms => new Date(ms).toISOString();
const ENV = { ATHLEVO_ENV: "production", SUPABASE_URL: "x", SUPABASE_SERVICE_ROLE_KEY: "x", WHOP_COACHING_API_KEY: "k", WHOP_COACHING_BILLING_ENABLED: "true", SIGNUP_ALERT_EMAIL: "owner@example.com",
  WHOP_COACHING_VARIANT_WEEKLY: "plan_TW", WHOP_COACHING_VARIANT_MONTHLY: "plan_TM", WHOP_COACHING_VARIANT_QUARTERLY: "plan_TQ" };
const MONTH = "plan_hDJUZKlOh47fW", OLD = "plan_3pGWMhZQ4tgao", QUARTER = "plan_yqpGaomVihZNl";
const COACH = "00000000-0000-4000-8000-000000000001"; let n = 1;
const person = async (email, { role = "athlete", confirmed = true, profileEmail = email } = {}) => { const id = `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
  await q("insert into auth.users(id,email,created_at,email_confirmed_at) values($1,$2,now(),$3)", [id, email, confirmed ? iso(NOW) : null]); await q("insert into public.profiles(id,role,full_name,email) values($1,$2,$3,$4) on conflict (id) do update set role=$2, full_name=$3, email=$4", [id, role, "P" + n, profileEmail]); return id; };
await q("insert into auth.users(id,email,created_at,email_confirmed_at) values($1,'coach@example.com',now(),now())", [COACH]); await q("insert into public.profiles(id,role,full_name,email) values($1,'coach','Coach','coach@example.com') on conflict (id) do update set role='coach'", [COACH]);

/* Whop: what it says now about each payment and membership. */
const whopNow = {}; let seq = 0;
const whop = { getPayment: async id => { if (whopNow.down) throw new Error("down"); return whopNow[id]; }, getMembership: async id => { if (whopNow.down) throw new Error("down"); return whopNow[id]; }, getCheckoutConfiguration: async id => whopNow[id], deleteCheckoutConfiguration: async id => { (whopNow.closed = whopNow.closed || []).push(id); }, listPayments: async () => ({ data: [], page_info: { has_next_page: false } }) };
function payment(email, { plan = MONTH, total = 2238.88, currency = "php", reason = "subscription_create", days = 30, mem = "mem_" + ++seq, status = "active", trial = false } = {}) {
  const pay = "pay_" + ++seq, data = { id: pay, status: "paid", substatus: "succeeded", total, currency, billing_reason: reason, plan: { id: plan }, membership: { id: mem, status }, user: { id: "user_" + seq, email }, paid_at: iso(NOW), created_at: iso(NOW), refunded_amount: 0 };
  whopNow[pay] = data; whopNow[mem] = { id: mem, status, plan: { id: plan }, user: { id: "user_" + seq }, member: { id: "mber_" + seq }, renewal_period_start: iso(NOW), renewal_period_end: iso(NOW + days * DAY), cancel_at_period_end: false, updated_at: iso(NOW), created_at: iso(NOW) };
  return { event: { type: "payment.succeeded", data }, webhookId: "msg_" + seq, pay, mem };
}
let mails = []; const sendEmail = async m => { mails.push(m); return "sent"; };
const deliver = m => handleCoachingWebhook({ event: m.event, webhookId: m.webhookId, env: ENV, db, whop, sendEmail }).then(r => r);
const state = async id => ({ subs: await q("select status,kind,price_cents,billing_period,whop_membership_id,coach_id from public.coaching_subscriptions where athlete_id=$1", [id]), periods: await q("select period_start,period_end,price_cents from public.coaching_enrollments where athlete_id=$1", [id]) });
const active = s => s.subs.length === 1 && s.subs[0].status === "active" && s.periods.length === 1;

let a = await person("joy@example.com"), m = payment("Joy@Example.com"), r = await deliver(m), s = await state(a);
check("a plain payment by the one confirmed account starts coaching at once", r[0] === 200 && active(s) && s.subs[0].price_cents === 223888 && s.subs[0].kind === "direct" && s.subs[0].whop_membership_id === m.mem, [r, s]);
r = await deliver(m); s = await state(a);
check("the same message again changes nothing", r[1].duplicate === true && active(s), r);
mails = []; r = await deliver(payment("joy@example.com")); s = await state(a);
check("a second subscription by the same person is not applied, and the owner is told", r[1].ignored && active(s) && mails.length === 1 && /already has coaching/.test(mails[0].text), [r, mails]);
a = await person("old@example.com"); await deliver(payment("old@example.com", { plan: OLD, total: 1999 })); s = await state(a);
check("an earlier plan keeps the price it was sold at", active(s) && s.subs[0].price_cents === 199900, s);
a = await person("quarter@example.com"); await deliver(payment("quarter@example.com", { plan: QUARTER, total: 5150.88, days: 90 })); s = await state(a);
check("three months is recorded as three months", active(s) && s.subs[0].billing_period === "quarterly", s);

async function refused(name, email, opts, word, prep) {
  const id = await person(email, (opts || {}).person); if (prep) await prep(id); mails = [];
  const before = JSON.stringify(await state(id)), x = payment(email, opts), got = await deliver(x), after = JSON.stringify(await state(id));
  check(name, got[0] === 200 && got[1].ignored === true && before === after && mails.length === 1 && word.test(mails[0].text), [got, mails.map(z => z.text), before === after]);
  return { id, x };
}
await refused("another amount is not linked", "amount@example.com", { total: 100 }, /amount or currency/);
await refused("another currency is not linked", "usd@example.com", { currency: "usd" }, /amount or currency/);
await refused("a renewal of an unknown subscription is not linked", "cycle@example.com", { reason: "subscription_cycle" }, /not the first payment/);
await refused("an email that was never confirmed is not enough", "nobody@example.com", { person: { confirmed: false } }, /No confirmed Athlevo account/);
await refused("someone who wrote another person's email in their profile gets nothing", "liar@example.com", { person: { profileEmail: "other@example.com" } }, /No confirmed Athlevo account/);
await refused("a coach's own payment is not coaching", "staff@example.com", { person: { role: "coach" } }, /coach or administrator/);
await refused("someone who paid by GCash is not enrolled twice", "gcash@example.com", {}, /paid by hand/, id => q("insert into public.coaching_enrollments(athlete_id,tier,billing_period,price_cents,period_start,period_end,source) values($1,'coaching','monthly',199900,current_date,current_date+27,'manual')", [id]));
await refused("a returning client is left to the owner", "back@example.com", {}, /had it before/, id => q("insert into public.coaching_enrollments(athlete_id,tier,billing_period,price_cents,period_start,period_end,source,status) values($1,'coaching','monthly',199900,current_date-90,current_date-60,'manual','ended')", [id]));
await refused("a subscription Whop says is over is not linked", "over@example.com", { status: "canceled" }, /not running/);
{ const o = await person("victim@example.com", {}), liar = await person("thief@example.com", { profileEmail: "victim@example.com" }); await deliver(payment("victim@example.com"));
  check("a copied profile email never takes someone's payment", active(await state(o)) && !(await state(liar)).subs.length); }

{ // an unpaid page of their own is closed, and its row is used
  const id = await person("page@example.com"), d = await db.rpc("athlevo_start_direct_purchase", { p_athlete: id, p_tier: "coaching", p_period: "weekly" });
  await q("update public.coaching_subscriptions set whop_checkout_config_id='ch_open' where athlete_id=$1", [id]); whopNow.ch_open = { id: "ch_open", metadata: { athlevo_checkout_ref: d.checkout_ref } };
  await deliver(payment("page@example.com")); const z = await state(id);
  check("their own unpaid payment page is closed, so it cannot charge as well", active(z) && z.subs[0].billing_period === "monthly" && (whopNow.closed || []).includes("ch_open"), z);
}
{ // Whop cannot be reached: nothing is decided, Whop sends again
  const id = await person("down@example.com"), x = payment("down@example.com"); whopNow.down = true; const first = await deliver(x); whopNow.down = false;
  check("when Whop cannot be asked, nothing is decided and the message is tried again", first[0] === 500 && !(await state(id)).subs.length, first);
  check("and then it is applied", (await deliver(x))[0] === 200 && active(await state(id)));
}
{ // paid first, registered later
  mails = []; const x = payment("later@example.com"); const first = await deliver(x);
  check("paid before registering: the owner is told to have them register, with the payer's email", first[1].ignored && mails.length === 1 && /register in Athlevo with the same email/.test(mails[0].text) && /later@example\.com/.test(mails[0].text), mails);
  const ask = email => linkWaiting({ db, env: ENV, sendEmail, email, whop });
  check("nothing happens while there is no account", (await ask("later@example.com")).waiting === 1);
  const id = await person("later@example.com", { confirmed: false });
  check("nor before they confirm their email", (await ask("later@example.com")).linked === 0 && !(await state(id)).subs.length);
  await q("update auth.users set email_confirmed_at=now() where id=$1", [id]);
  check("nor for someone else who signs in", (await ask("joy@example.com")).linked === 0 && !(await state(id)).subs.length);
  check("the confirmed account gets its coaching by itself, once", (await ask("later@example.com")).linked === 1 && active(await state(id)) && (await ask("later@example.com")).linked === 0);
}
{ // the card page never offers a second payment to someone whose payment is waiting
  const x = payment("twice@example.com", { total: 100 }), id = await person("twice@example.com"); await deliver(x);
  const h = makeCoachingBillingHandler({ env: ENV, db, whopFor: () => whop, sendEmail, rateLimit: async () => ({ allowed: true }) });
  const call = async (method, data) => { const o = {}; o.status = c => (o.code = c, o); o.json = b => (o.body = b, o); o.setHeader = quiet; await h({ method, headers: { authorization: "Bearer " + id }, query: method === "GET" ? data : {}, body: method === "POST" ? data : undefined }, o); return o; };
  const page = await call("GET", { op: "offer", kind: "direct" }), start = await call("POST", { op: "start", kind: "direct", accepted_terms: true });
  check("someone whose payment is waiting is told not to pay again", page.body.eligible === false && page.body.purchase_state === "paid_directly" && start.code === 409 && start.body.state === "paid_directly", [page.body.purchase_state, start.code, start.body]);
  whopNow[x.pay].status = "refunded"; whopNow[x.pay].substatus = "refunded";
  check("after a refund they can pay normally", (await call("GET", { op: "offer", kind: "direct" })).body.eligible === true);
}
{ // stored first, like every coaching message; other purchases keep their old path
  const x = payment("stored@example.com"); await person("stored@example.com"); globalThis.fetch = async () => { throw new Error("offline"); };
  const got = await receiveWhopMessage({ event: x.event, webhookId: x.webhookId, db, env: ENV, sendEmail });
  const row = (await q("select status from public.whop_webhook_events where webhook_id=$1", [x.webhookId]))[0];
  check("the message is stored before anything else, so it cannot be lost", got.result[0] === 500 && row && row.status === "failed", [got, row]);
  const other = payment("stored@example.com", { plan: "plan_SOMETHING_ELSE" });
  check("a purchase that is not coaching is left alone", (await deliver(other)) === null);
}
console.log = log; console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
