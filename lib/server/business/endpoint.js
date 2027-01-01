/*
 * Athlevo Business workspace — API (/api/providers?action=business&op=...).
 *
 * Founder only (see access.js), checked on every request from the caller's own session. Everyone else,
 * other administrators included, gets the same 403 and learns nothing else.
 * Reads existing billing records and writes only biz_* tables. One exception, on the founder's explicit
 * confirmation: linking a paid lead records its coaching period (leadsEndpoint.js).
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { resolveStudioRole } from "../coachStudio/access.js";
import { inferEnrollmentFromSignup } from "../coachStudio/enrollments.js";
import { isBusinessOwner } from "./access.js";
import { addDays, isDay, manilaDay, monthStart, addMonths, daysBetween } from "./dates.js";
import { signupEvents, signupPeriods, appEvents, mergePeriods, nameEvents, buildDashboard, reconcile, recurringOn, paidPeriodOn, groupBy } from "./metrics.js";
import { joinAccounts } from "./accounts.js";
import { buildPulse, buildSignups, historyOf, renewalsBetween } from "./signups.js";
import { buildBreakdown, isFigure, sources } from "./breakdown.js";
import { buildInsights, UNDECIDED_SHARE } from "./insights.js";
import { buildFreshness, buildStatus } from "./status.js";
import { parseMoney, IMPORT_KINDS, MAX_ROWS, normEmail, normName, prepareImport, rowsToRecord } from "./importer.js";
import { baselineDay } from "./journey.js";
import { leadOps } from "./leadsEndpoint.js";
import { deskOps } from "./deskEndpoint.js";
import { makeMetaReader, metaReportingReady } from "./metaSync.js";
import { adResults, attributedRoas, combineSpend, fullyRead, openSpend, unreadAccounts } from "./adsDaily.js";
import { certainFee, makeWhopReader, messageFee, STORED_EVENTS, storedWhopPayments, whopFeeKey, whopLookalike, whopPaymentRows, whopReportingReady } from "./whopSync.js";

const enc = v => encodeURIComponent(String(v));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE = 1000, MAX_PAGES = 50, FEES_PER_SYNC = 20, FEES_ON_OPEN = 3, FEES_AGAIN_MS = 5 * 60000;
const TABLES = { payments: "biz_ledger", periods: "biz_periods", ad_spend: "biz_ad_spend", expenses: "biz_expenses" };
const EXPENSES = ["software", "people", "equipment", "content", "events", "rent", "professional", "tax", "other"];
const PURPOSES = ["coaching", "app", "not_athlevo"];
const NOT_READY = [503, { error: "The Business database update has not been applied here yet.", code: "not_ready" }];
const bad = message => [400, { error: message }];
const sameSecret = (a, b) => timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
const refKey = v => String(v || "").toLowerCase().replace(/[^a-z0-9]/g, "");

class ReadFailed extends Error {}

/**
 * Imported clients without an account whose full name (two words or more) is exactly the name of one athlete
 * account, and of nobody else in the records. Nothing stored changes, and the founder can say they differ.
 */
export function sameNames(records, athletes, apart = new Set()) {
  const accounts = groupBy(athletes.map(p => ({ id: String(p.id), name: normName(p.full_name), shown: p.full_name })).filter(p => p.name.includes(" ")), "name");
  const keys = new Map(), out = new Map();
  for (const r of records) if (/^[en]:/.test(r.client_key)) { const n = normName(r.client_name); if (!keys.has(n)) keys.set(n, new Map()); keys.get(n).set(r.client_key, r.client_name); }
  for (const [name, found] of keys) {
    const own = accounts.get(name);
    if (!own || own.length !== 1 || found.size !== 1) continue;
    const [[key, shown]] = found, answer = `same:${key}|a:${own[0].id}`;
    if (!apart.has(answer)) out.set(key, { key: answer, client_key: key, name: shown, athlete_id: own[0].id, account: own[0].shown });
  }
  return out;
}

export function makeBusinessHandler(deps) {
  const { sbRead, sbWrite, getUser, rpc } = deps;
  const env = deps.env || process.env;
  const clock = deps.now || (() => new Date().toISOString());
  const reader = deps.whop || (() => makeWhopReader(env));
  const feeReader = deps.whop || (() => makeWhopReader(env, undefined, whopFeeKey(env)));
  let feesAskedAt = 0;
  const metaReader = deps.meta || (() => makeMetaReader(env));

  /** Every row, page by page. A read that fails stops the request: a total is never built from part of the data. */
  async function all(path, { optional = false, order = "id" } = {}) {
    const out = [];
    for (let i = 0; i < MAX_PAGES; i++) {
      const r = await sbRead(`${path}${path.includes("?") ? "&" : "?"}order=${order}.asc&limit=${PAGE}&offset=${i * PAGE}`);
      if (!r.ok) { if (optional && r.status === 404) return []; throw Object.assign(new ReadFailed(path.split("?")[0]), { status: r.status }); }
      out.push(...r.rows);
      if (r.rows.length < PAGE) return out;
    }
    throw new ReadFailed("too many rows");
  }
  async function ready(table) {
    const r = await sbRead(`${table}?select=id&limit=1`);
    if (r.ok) return true;
    if (r.status === 404) return false;
    throw new ReadFailed(table);
  }
  const audit = (ctx, action, details) => sbWrite("biz_audit_log", "POST", { actor_id: ctx.userId, action, details: details || {} }, "return=minimal");

  async function authenticate(req) {
    const m = /^Bearer\s+(.+)$/i.exec(String((req.headers && (req.headers.authorization || req.headers.Authorization)) || ""));
    if (!m) return { error: [401, { error: "Authentication is required." }] };
    const user = await getUser(m[1]);
    if (!user || !user.id) return { error: [401, { error: "Your session is invalid or expired." }] };
    const p = await sbRead(`profiles?id=eq.${enc(user.id)}&select=id,role`);
    if (!p.ok) throw new ReadFailed("profiles");
    const role = resolveStudioRole(p.rows[0] || null, user.id, env);
    if (!isBusinessOwner(role, user.id, env)) return { error: [403, { error: "This area is private." }] };
    return { ctx: { userId: String(user.id) } };
  }

  async function load() {
    const today = manilaDay(clock());
    await rpc("athlevo_biz_mirror_periods", {});
    const [ledger, stored, spend, signups, appRows, subs, profiles, assigned, campaigns, costs, adDaily, adAccounts, apart] = await Promise.all([
      all("biz_ledger?voided_at=is.null&select=*"), all("biz_periods?voided_at=is.null&select=*"), all("biz_ad_spend?voided_at=is.null&select=*"),
      all("plan_signups?status=in.(paid,refunded)&select=*"), all("payment_transactions?status=in.(paid,refunded)&select=*", { optional: true }),
      all("coaching_subscriptions?select=id,athlete_id,status,tier,kind,created_at,trial_started_at,current_period_end,access_ends_at,last_payment_failed_at,price_cents,billing_period,cancel_at_period_end,first_paid_at,trial_ends_at,canceled_at,ended_at,whop_membership_id"),
      all("profiles?select=id,full_name,email,role,created_at"), all("coach_athlete_assignments?status=eq.active&select=id,athlete_id,coach_id,assigned_at"), all("biz_ad_campaigns?select=*"),
      all("biz_expenses?voided_at=is.null&select=*", { optional: true }), all("biz_ad_daily?select=*", { optional: true }), all("biz_ad_accounts?select=*", { optional: true }), all("biz_reviews?answer=eq.different_people&select=id,item_key", { optional: true })
    ]);
    // Test payments never count in production.
    const production = String(env.ATHLEVO_ENV || "production").trim().toLowerCase() === "production";
    const site = signups.filter(s => (s.currency || "PHP") === "PHP" && !(production && s.livemode === false));
    const nameOf = new Map(profiles.map(p => [String(p.id), p.full_name || p.email || "Athlete"]));
    const athletesByEmail = new Map();
    for (const r of [...ledger, ...stored]) if (r.athlete_id && normEmail(r.client_email)) athletesByEmail.set(normEmail(r.client_email), String(r.athlete_id));
    for (const p of profiles) if (normEmail(p.email)) athletesByEmail.set(normEmail(p.email), String(p.id));
    const linkedNames = new Map(), clashing = new Set();
    for (const r of [...ledger, ...stored.filter(p => p.origin === "import")]) {
      const n = normName(r.client_name), id = r.athlete_id && String(r.athlete_id);
      if (!id || !n || r.client_email) continue;
      if (linkedNames.has(n) && linkedNames.get(n) !== id) clashing.add(n);
      linkedNames.set(n, id);
    }
    for (const n of clashing) linkedNames.delete(n);
    const keyOfEmail = (email, name) => { const e = normEmail(email); return e ? (athletesByEmail.has(e) ? "a:" + athletesByEmail.get(e) : "e:" + e) : "n:" + (normName(name) || "website customer"); };
    const athletes = profiles.filter(p => (p.role || "athlete") === "athlete");
    const joined = sameNames([...ledger, ...stored], athletes, new Set(apart.map(x => x.item_key)));
    // Someone imported by email who opened an account since is the same client, and so is an imported full name
    // that only one account has. Counted twice they would be a client who left and another who joined.
    const settle = r => {
      const key = r.client_key.startsWith("e:") && athletesByEmail.has(r.client_key.slice(2)) ? "a:" + athletesByEmail.get(r.client_key.slice(2)) : joined.has(r.client_key) ? "a:" + joined.get(r.client_key).athlete_id : r.client_key;
      const num = v => v == null ? null : Number(v);
      const out = { ...r, client_key: key, client_name: (r.source === "whop" && nameOf.get(key.slice(2))) || r.client_name || nameOf.get(key.slice(2)) || "Client" };   // Whop sends a username
      for (const f of ["amount_cents", "fee_cents", "tax_cents", "price_cents"]) if (f in out) out[f] = num(out[f]);
      if ("occurred_on" in out) out.recorded_at = r.created_at || null;
      return out;
    };
    const settled = stored.map(settle), events = nameEvents([...ledger.map(settle), ...signupEvents(site, keyOfEmail), ...appEvents(appRows)], settled);
    // A website payment whose payer is already recorded with a period adds no client of its own.
    const placed = new Set(events.filter(e => e.named_by_plan && e.signup_id).map(e => e.signup_id));
    const inferred = s => { const e = inferEnrollmentFromSignup(s, null) || {}; return { tier: e.tier || null, period: e.billing_period || "other" }; };
    const periods = mergePeriods(settled, signupPeriods(site.filter(s => !placed.has(String(s.id))), keyOfEmail, inferred));
    const adSpend = combineSpend(spend.map(settleSpend), adDaily, adAccounts, campaigns);
    return { today, profiles, events, periods, adSpend, adAccounts, expenses: costs.map(x => ({ ...x, amount_cents: Number(x.amount_cents) })), subs, nameOf, athletesByEmail, linkedNames, ledger, stored, campaigns, joined: [...joined.values()], athletes: athletes.map(p => ({ id: String(p.id), name: p.full_name || "Athlete", email: p.email || null, joined: manilaDay(p.created_at) })).sort((a, b) => a.name.localeCompare(b.name)), coaches: new Map(assigned.map(a => [String(a.athlete_id), String(a.coach_id)])), assigned: [...new Set(assigned.map(a => String(a.athlete_id)))] };
  }
  const settleSpend = r => ({ ...r, amount_cents: Number(r.amount_cents) });

  function rangeOf(q, today) {
    const from = q.from || monthStart(today), to = q.to || today;
    if (!isDay(from) || !isDay(to)) return { error: "Choose a valid date range." };
    if (from > to || from > today) return { error: "The start date must be before the end date and not in the future." };
    if (daysBetween(from, to) > 3660) return { error: "Choose a range of ten years or less." };
    return { from, to: to > today ? today : to };
  }
  function dashboardOf(d, range) {
    const byClient = groupBy(d.periods, "client_key");
    const without = d.assigned.filter(id => { const p = byClient.get("a:" + id); return !p || !p.some(x => (x.is_trial && x.period_end >= d.today) || (!x.is_trial && x.price_cents !== 0 && x.period_start > d.today) || x.renewal_status === "not_renewing") && !paidPeriodOn(p, d.today, d.today); })
      .map(id => ({ athlete_id: id, name: d.nameOf.get(id) || "Athlete" })).sort((a, b) => a.name.localeCompare(b.name));
    return buildDashboard({ periods: d.periods, events: d.events, adSpend: d.adSpend, expenses: d.expenses, subscriptions: d.subs, today: d.today, ...range, coachedWithoutTerms: without });
  }

  /* ── Reads ─────────────────────────────────────────────────────────────── */

  /** The dashboard and its comparisons for some dates, as known on `d.today`. */
  function figures(d, range, { leads = [], waiting = [], judgedOn = d.today } = {}) {
    // Days read from every account count in full, also when nothing was spent. What a campaign without a decision
    // spent is passed on by name: a few pesos must not hide every cost figure, and are never left unsaid.
    // An account with Athlevo ads that Meta is not read for keeps the days after its last recorded cost open.
    // Those days hold the cost figures back only when they could change them; if not, what may be missing is said.
    const board = dashboardOf(d, range), unread = unreadAccounts(d.adSpend, d.adAccounts), adGaps = openSpend(d.adSpend, unread, range);
    const open = adGaps.concat(waiting).reduce((n, x) => n + ((x.cents ?? Number(x.amount_cents)) || 0), 0), small = open <= UNDECIDED_SHARE * (board.metrics.ad_spend.value || 0);
    const adRuns = fullyRead(d.adAccounts, small ? [] : unread, range.to);
    const insights = buildInsights({ dashboard: board, periods: d.periods, events: d.events, adSpend: d.adSpend, adRuns, adGaps, undecided: waiting, expenses: d.expenses, leads, today: d.today, judgedOn });
    insights.recurring = recurringOn(d.subs, range.to);
    return { board, insights };
  }

  const undecided = (d, ads) => { const decided = new Set(d.campaigns.map(c => c.campaign_key)); return ads.waiting.filter(c => !decided.has(c.campaign_key)); };

  const standing = async (d, people) => {
    const answers = await all("biz_reviews?answer=eq.not_a_client&select=id,item_key", { optional: true });
    return buildStatus({ periods: d.periods, events: d.events, subscriptions: d.subs, athletes: people ? people.map(p => ({ id: p.id, name: p.name || (p.email ? p.email.split("@")[0] : "No name yet"), joined: manilaDay(p.registered_at) })) : d.athletes, skip: new Set(answers.map(a => a.item_key.replace(/^account:/, "a:"))), today: d.today });
  };
  /** The records one figure is made of. */
  async function opBehind(ctx, q) {
    if (!isFigure(q.figure)) return bad("Unknown figure.");
    const { d } = await loadFresh(ctx), range = rangeOf(q, d.today);
    if (range.error) return bad(range.error);
    const ads = await desk.metaState(), { board, insights } = figures(d, range, { waiting: undecided(d, ads) });
    return [200, { figure: q.figure, range: board.range, ...buildBreakdown(q.figure, { d, board, insights, status: await standing(d) }) }];
  }

  /** Everyone who registered. Without the sign-in service's list, those who have a profile, and it is said. */
  async function registered(d) {
    let accounts = null;
    if (deps.accounts) try { accounts = await deps.accounts(); } catch (e) { console.error("[business] the list of accounts could not be read:", e && e.message); }
    const [answers, leads] = await Promise.all([all("biz_reviews?answer=eq.not_a_client&select=id,item_key", { optional: true }), all("biz_leads?select=id,athlete_id,tier,billing_period,paid_cents,paid_on,settled_at", { optional: true })]);
    const people = joinAccounts(d.profiles, accounts);
    return { ...buildSignups({ people, periods: d.periods, events: d.events, subs: d.subs, leads, coaches: d.coaches, nameOf: d.nameOf, skip: new Set(answers.map(a => a.item_key.replace(/^account:/, "a:"))), today: d.today }), people, complete: Boolean(accounts) };
  }
  async function opSignups(ctx) {
    const { d } = await loadFresh(ctx), r = await registered(d);
    return [200, { today: d.today, rows: r.rows.slice(0, 2000), total: r.rows.length, no_account: r.no_account, complete: r.complete }];
  }
  /** One person: what the list shows, and every record behind it. */
  async function opPerson(ctx, q) {
    if (!UUID.test(String(q.id || ""))) return bad("Unknown person.");
    const { d } = await loadFresh(ctx), r = await registered(d), row = r.rows.find(x => x.id === q.id), who = r.people.find(x => x.id === q.id);
    if (!row) return [404, { error: "This person is not on the list of registered athletes." }];
    const [assignments, leads] = await Promise.all([all(`coach_athlete_assignments?athlete_id=eq.${enc(q.id)}&select=id,coach_id,assigned_at`), all(`biz_leads?athlete_id=eq.${enc(q.id)}&select=id`, { optional: true })]);
    const notes = leads.length ? await all(`biz_lead_events?lead_id=eq.${enc(leads[0].id)}&select=id,kind,body,created_at`, { optional: true }) : [];
    return [200, { person: row, ...historyOf(who, { periods: d.periods, events: d.events, subs: d.subs, assignments, nameOf: d.nameOf, notes, today: d.today }) }];
  }

  async function opDashboard(ctx, q) {
    let { d, state } = await loadFresh(ctx);
    const fees = await feesOnOpen();
    if (fees && fees.filled) d = await load();
    const range = rangeOf(q, d.today);
    if (range.error) return bad(range.error);
    const leads = await all("biz_leads?select=id,full_name,paid_cents,paid_on,settled_at,follow_up_on", { optional: true });
    const { targets } = await desk.extras(), ads = await desk.metaState();
    const spentTo = d.adSpend.reduce((x, a) => a.purpose === "coaching" && a.spent_to > x ? a.spent_to : x, "") || null;
    const { board, insights } = figures(d, range, { leads, waiting: undecided(d, ads) });
    insights.meta_roas = attributedRoas(adResults(d.adSpend, d.adAccounts, range), range, unreadAccounts(d.adSpend.filter(a => a.spent_to >= range.from && a.spent_from <= range.to), d.adAccounts));
    const who = await registered(d);
    const [runs, messages, failed, status] = await Promise.all([sbRead("biz_sync_runs?source=eq.whop&select=status,read_count,added_count,message,finished_at&order=finished_at.desc&limit=1"),
      sbRead("whop_webhook_events?select=received_at&order=received_at.desc&limit=1"), sbRead("whop_webhook_events?status=eq.failed&select=webhook_id&limit=100"), standing(d, who.people)]);
    const { detail, ...said } = insights, pulse = buildPulse({ rows: { people: who.rows, starting: status.waiting.clients }, periods: d.periods, events: d.events, renewals: board.renewals.at(-1).clients, today: d.today });
    const freshness = buildFreshness({ now: clock(), events: d.events, message: messages.rows[0] ? messages.rows[0].received_at : null, failed: failed.rows.length, stored: state, sync: runs.rows[0] || null, ads });
    const from_whom = sources(d.events, insights, board.range.from, board.range.to).map(({ events, ...g }) => g);
    const again = renewalsBetween(d, board.range.from, board.range.to), renewed = again.filter(r => r.renewed).length;
    return [200, { ...board, renewed: { count: renewed, returned: again.length - renewed }, insights: said, status, freshness, pulse, signups: { rows: who.rows.slice(0, 5), total: who.rows.length, complete: who.complete }, sources: from_whom, ads: { ready: ads.ready, stale: ads.stale, error: ads.error, last_ok_at: ads.last_ok_at, waiting: undecided(d, ads).length, recorded_to: ads.covered_to || spentTo }, targets: desk.progress(targets, board, insights), whop: { ready: whopReportingReady(env), last: runs.rows[0] || null, stored: state } }];
  }

  /**
   * One month in the figures that say whether coaching is improving, worked out as they stood on its last
   * day. It is computed from the records each time, so a correction to that month is included later on.
   */
  async function opBaseline(ctx, q) {
    const month = String(q.month || "2026-12");
    if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(month)) return bad("Choose a month.");
    const { d } = await loadFresh(ctx), ads = await desk.metaState();
    if (month > d.today.slice(0, 7)) return bad("That month has not started.");
    const one = async m => {
      const { as_of, final } = baselineDay(m, d.today), range = { from: m + "-01", to: as_of }, { board, insights: x } = figures({ ...d, today: as_of }, range, { waiting: undecided(d, ads), judgedOn: d.today });
      const service = await desk.serviceOf(d, range), j = desk.journeyOf(d, as_of), b = board.metrics;
      return { month: m, as_of, final, mrr: b.mrr, paying: b.paying_users, cash: b.cash_collected, prepaid: b.prepaid, recurring: x.recurring, new_clients: x.new_clients, churn: x.churn, ad_spend: x.ad_spend, cac: x.cac, ltv: x.ltv, ltv_cac: x.ltv_cac, contribution: x.contribution, second: j.recent.second, third: j.recent.third, ended: { from: j.recent.from, to: j.recent.to }, service };
    };
    const now = d.today.slice(0, 7);
    return [200, { today: d.today, baseline: await one(month), current: now === month ? null : await one(now) }];
  }

  async function opRecords(ctx, q) {
    const kind = q.kind || "payments";
    if (!TABLES[kind]) return bad("Unknown record type.");
    const { d } = await loadFresh(ctx);
    const range = rangeOf(q, d.today);
    if (range.error) return bad(range.error);
    let rows;
    if (kind === "payments") rows = d.events.filter(e => e.occurred_on >= range.from && e.occurred_on <= range.to).sort((a, b) => b.occurred_on.localeCompare(a.occurred_on))
      .map(e => ({ id: e.id, date: e.occurred_on, name: e.client_name, kind: e.kind, amount_cents: e.amount_cents, fee_cents: e.fee_cents, tax_cents: e.tax_cents, category: e.category, method: e.method, reference: e.reference, source: e.source, can_void: UUID.test(e.id) }));
    else if (kind === "periods") rows = d.periods.filter(p => p.period_end >= range.from && (p.period_start <= range.to || range.to === d.today)).sort((a, b) => b.period_start.localeCompare(a.period_start))
      .map(p => ({ id: p.id, name: p.client_name, from: p.period_start, to: p.period_end, billing_period: p.billing_period, plan: p.tier, price_cents: p.price_cents, is_trial: p.is_trial, status: p.status, renewal_status: p.renewal_status, source: p.origin, can_void: p.origin === "import" }));
    else if (kind === "expenses") rows = d.expenses.filter(x => x.spent_on >= range.from && x.spent_on <= range.to).sort((a, b) => b.spent_on.localeCompare(a.spent_on))
      .map(x => ({ id: x.id, date: x.spent_on, category: x.category, description: x.description, paid_to: x.paid_to, amount_cents: x.amount_cents, method: x.method, reference: x.reference, can_void: true }));
    else rows = d.adSpend.filter(a => !a.daily && a.spent_to >= range.from && a.spent_from <= range.to).sort((a, b) => b.spent_from.localeCompare(a.spent_from))
      .map(a => ({ id: a.id, from: a.spent_from, to: a.spent_to, campaign: a.campaign, platform: a.platform, account: a.account_ref, amount_cents: a.amount_cents, purpose: a.purpose, source: a.source, can_void: true }));
    const spent = groupBy(d.adSpend, "campaign_key");
    const campaigns = kind === "ad_spend" ? d.campaigns.map(c => ({ campaign_key: c.campaign_key, campaign: c.campaign, account: c.account_ref, purpose: c.purpose, automatic: !c.decided_by, amount_cents: (spent.get(c.campaign_key) || []).reduce((n, a) => n + a.amount_cents, 0) })) : undefined;
    return [200, { kind, range, total: rows.length, rows: rows.slice(0, 500), campaigns, results: kind === "ad_spend" ? adResults(d.adSpend, d.adAccounts, range) : undefined }];
  }

  async function opReconcile(ctx) {
    const { d } = await loadFresh(ctx);
    const r = reconcile({ periods: d.periods, events: d.events, today: d.today });
    const linkable = new Set([...d.ledger, ...d.stored].filter(x => !x.athlete_id && !x.client_key.startsWith("a:")).map(x => x.client_key));
    return [200, { ...r, unlinked: r.unlinked.map(u => ({ ...u, linkable: linkable.has(u.client_key) })), athletes: [...d.nameOf].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)) }];
  }

  async function opImports() {
    const r = await sbRead("biz_imports?select=id,kind,origin,file_name,row_count,added_count,skipped_count,added_cents,created_at,undone_at&order=created_at.desc&limit=100");
    if (!r.ok) throw new ReadFailed("biz_imports");
    return [200, { imports: r.rows }];
  }

  /* ── Export ────────────────────────────────────────────────────────────── */

  const peso = c => c == null ? "" : (Number(c) / 100).toFixed(2);
  const cell = v => {
    let s = v == null ? "" : String(v);
    // Text that a spreadsheet would run as a formula is stored as text.
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = rows => "\uFEFF" + rows.map(r => r.map(cell).join(",")).join("\r\n") + "\r\n";
  async function opExport(ctx, b) {
    const d = await load();
    const range = rangeOf(b, d.today);
    if (range.error) return bad(range.error);
    let rows;
    if (b.kind === "summary") {
      const dash = dashboardOf(d, range);
      const rate = new Set(["mrr_growth"]), counts = new Set(["paying_users", "new_subscriptions", "active_trials", "cancellations"]);
      rows = [["Metric", "Value", "How it is known", "Note"], ...Object.entries(dash.metrics).map(([k, m]) => [k, m.value == null ? "not available" : rate.has(k) ? (m.value * 100).toFixed(1) + "%" : counts.has(k) ? m.value : peso(m.value), m.basis, m.reason || m.definition]),
        [], ["Month", "Complete", "How it is known", "MRR", "Paying clients", "New", "Returning", "Left", "Cash received", "Refunds", "Coaching ad spend", "Operating expenses"],
        ...dash.trend.map(t => [t.month, t.complete ? "yes" : "no", t.basis, peso(t.mrr_cents), t.paying, t.new_clients, t.returning_clients, t.churned_clients, peso(t.cash_cents), peso(t.refunds_cents), peso(t.ad_spend_cents), peso(t.expenses_cents)])];
    } else if (b.kind === "payments") rows = [["Date", "Client", "Email", "Type", "Amount", "Fee", "Tax", "Category", "Method", "Reference", "Source"],
      ...d.events.filter(e => e.occurred_on >= range.from && e.occurred_on <= range.to).sort((x, y) => x.occurred_on.localeCompare(y.occurred_on)).map(e => [e.occurred_on, e.client_name, e.client_email, e.kind, peso(e.amount_cents), peso(e.fee_cents), peso(e.tax_cents), e.category, e.method, e.reference, e.source])];
    else if (b.kind === "periods") rows = [["Client", "Email", "Plan", "Billing period", "Agreed price", "Start", "End", "Trial", "Status", "Renewal", "Source"],
      ...d.periods.filter(p => p.period_end >= range.from && p.period_start <= range.to).sort((x, y) => x.period_start.localeCompare(y.period_start)).map(p => [p.client_name, p.client_email, p.tier, p.billing_period, peso(p.price_cents), p.period_start, p.period_end, p.is_trial ? "yes" : "no", p.status, p.renewal_status, p.origin])];
    else if (b.kind === "ad_spend") rows = [["Start", "End", "Campaign", "Account", "Platform", "Amount", "Purpose", "Source"],
      ...d.adSpend.filter(a => a.spent_to >= range.from && a.spent_from <= range.to).sort((x, y) => x.spent_from.localeCompare(y.spent_from)).map(a => [a.spent_from, a.spent_to, a.campaign, a.account_ref, a.platform, peso(a.amount_cents), a.purpose, a.source])];
    else if (b.kind === "expenses") rows = [["Date", "Category", "Description", "Paid to", "Amount", "Method", "Reference"],
      ...d.expenses.filter(x => x.spent_on >= range.from && x.spent_on <= range.to).sort((x, y) => x.spent_on.localeCompare(y.spent_on)).map(x => [x.spent_on, x.category, x.description, x.paid_to, peso(x.amount_cents), x.method, x.reference])];
    else return bad("Unknown export.");
    await audit(ctx, "export", { kind: b.kind, ...range });
    return [200, { file_name: `athlevo-${b.kind}-${range.from}-to-${range.to}.csv`, csv: csv(rows) }];
  }

  /* ── Imports ───────────────────────────────────────────────────────────── */

  async function checkRows(b) {
    if (!IMPORT_KINDS.includes(b.kind)) return { error: bad("Choose what the file contains.") };
    if (!Array.isArray(b.rows) || !b.rows.length) return { error: bad("The file has no rows.") };
    if (b.rows.length > MAX_ROWS) return { error: bad(`Import up to ${MAX_ROWS} rows at a time.`) };
    const d = await load();
    // Decisions already made, then the ones the founder has just made on this file.
    const decisions = new Map(d.campaigns.map(c => [c.campaign_key, c.purpose]));
    const given = b.decisions && typeof b.decisions === "object" ? b.decisions : {};
    for (const [k, v] of Object.entries(given)) if (PURPOSES.includes(v)) decisions.set(k, v);
    const known = { keys: [...(b.kind === "payments" ? d.ledger : b.kind === "periods" ? d.stored : d.adSpend)].map(r => r.dedupe_key), events: d.events, periods: d.periods, spend: d.adSpend };
    return { d, checked: prepareImport(b.kind, b.rows, { order: ["mdy", "dmy"].includes(b.date_order) ? b.date_order : null, today: d.today, athletesByEmail: d.athletesByEmail, linkedNames: d.linkedNames, known, decisions, vat: b.vat === true }) };
  }
  async function opPreview(ctx, b) {
    const { error, d, checked } = await checkRows(b);
    if (error) return error;
    return [200, { campaigns: b.kind === "ad_spend" ? checked.campaigns : undefined, counts: checked.counts, cents: checked.cents, total: checked.total,
      results: checked.results.map(r => ({ row: r.row, status: r.status, messages: r.messages, client: r.value && (r.value.athlete_id ? d.nameOf.get(r.value.athlete_id) : r.value.client_name) || null, matched: Boolean(r.value && r.value.athlete_id),
        date: r.value && (r.value.occurred_on || r.value.period_start || r.value.spent_from) || null, until: r.value && (r.value.period_end || r.value.spent_to) || null, amount_cents: r.value ? r.value.amount_cents ?? r.value.price_cents : r.campaign ? r.campaign.amount_cents : null })) }];
  }
  async function opImport(ctx, b) {
    const { error, checked } = await checkRows(b);
    if (error) return error;
    const rows = rowsToRecord(checked.results, b.keep);
    // What is recorded is what the founder saw: anything else sends them back to the preview.
    if (Number(b.expected) !== rows.length) return [409, { error: "The records changed since the preview. Check the file again.", code: "changed" }];
    const decided = b.kind === "ad_spend" ? checked.campaigns.filter(c => c.purpose).map(({ campaign_key, campaign, account_ref, purpose }) => ({ campaign_key, campaign, account_ref, purpose })) : [];
    if (decided.length) {
      const n = await rpc("athlevo_biz_decide_campaigns", { p_rows: decided, p_actor: ctx.userId });
      if (n) await audit(ctx, "campaign_decisions", { decided: decided.map(c => ({ campaign_key: c.campaign_key, purpose: c.purpose })) });
    }
    if (!rows.length) return decided.length ? [200, { added: 0, skipped: checked.total, added_cents: 0, decided: decided.length }] : bad("There is nothing new to record.");
    const origin = b.manual === true ? "manual" : "file";
    const out = await rpc("athlevo_biz_import", { p_kind: b.kind, p_origin: origin, p_file: origin === "file" ? String(b.file_name || "").slice(0, 200) || null : null, p_actor: ctx.userId, p_rows: rows, p_row_count: checked.total });
    await audit(ctx, "import", { kind: b.kind, origin, import_id: out.import_id, added: out.added, skipped: out.skipped });
    return [200, out];
  }
  /** One operating expense, typed by the founder. Advertising and payment fees have their own place. */
  async function opExpense(ctx, b) {
    const short = (v, max) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, max) || null;
    const amount = parseMoney(b.amount), description = short(b.description, 200), today = manilaDay(clock());
    if (!isDay(b.spent_on)) return bad("Enter the date it was paid.");
    if (b.spent_on > today) return bad("The date cannot be in the future.");
    if (!EXPENSES.includes(b.category)) return bad("Choose a category.");
    if (!description) return bad("Say what it was for.");
    if (amount == null || amount <= 0 || amount > 100000000) return bad("The amount is not valid.");
    const same = await all(`biz_expenses?spent_on=eq.${enc(b.spent_on)}&amount_cents=eq.${amount}&voided_at=is.null&select=id,description`);
    if (same.length && b.separate !== true) return [409, { error: `An expense of the same amount is already recorded on this day (${same[0].description}).`, code: "possible_duplicate" }];
    const r = await sbWrite("biz_expenses", "POST", { spent_on: b.spent_on, category: b.category, description, paid_to: short(b.paid_to, 160), amount_cents: amount, method: short(b.method, 60), reference: short(b.reference, 160), created_by: ctx.userId });
    if (!r.ok) return r.status === 404 ? NOT_READY : [500, { error: "The expense could not be saved." }];
    await audit(ctx, "expense_added", { id: r.rows[0].id });
    return [200, { id: r.rows[0].id }];
  }
  async function opUndo(ctx, b) {
    if (!UUID.test(String(b.import_id || ""))) return bad("Choose an import.");
    const out = await rpc("athlevo_biz_undo_import", { p_import: b.import_id, p_actor: ctx.userId });
    if (out.state === "not_found") return [404, { error: "That import was not found." }];
    if (out.state === "already_undone") return [409, { error: "That import was already undone." }];
    await audit(ctx, "import_undo", { import_id: b.import_id, voided: out.voided });
    return [200, out];
  }
  async function opVoid(ctx, b) {
    const table = TABLES[b.kind], reason = String(b.reason || "").trim().slice(0, 300);
    if (!table || !UUID.test(String(b.id || ""))) return bad("Choose a record.");
    if (!reason) return bad("Say why this record is being removed.");
    const r = await sbWrite(`${table}?id=eq.${enc(b.id)}&voided_at=is.null${b.kind === "periods" ? "&origin=eq.import" : ""}`, "PATCH", { voided_at: clock(), voided_by: ctx.userId, void_reason: reason });
    if (!r.ok) return [500, { error: "The record could not be removed." }];
    if (!r.rows.length) return [404, { error: "That record was not found." }];
    await audit(ctx, "void", { kind: b.kind, id: b.id });
    return [200, { ok: true }];
  }
  async function opLink(ctx, b) {
    const key = String(b.client_key || "");
    if (!/^[en]:/.test(key) || !UUID.test(String(b.athlete_id || ""))) return bad("Choose the client and the athlete.");
    const n = await rpc("athlevo_biz_link_client", { p_key: key, p_athlete: b.athlete_id });
    if (!n) return [404, { error: "There is nothing to link for this client." }];
    await audit(ctx, "link_client", { athlete_id: b.athlete_id, records: n });
    return [200, { linked: n }];
  }
  async function opPurpose(ctx, b) {
    if (!PURPOSES.includes(b.purpose) || !b.campaign_key) return bad("Choose a campaign and whether it is Athlevo's.");
    const c = (await all(`biz_ad_campaigns?campaign_key=eq.${enc(b.campaign_key)}&select=*`))[0];
    if (!c) return [404, { error: "That campaign was not found." }];
    await rpc("athlevo_biz_decide_campaigns", { p_rows: [{ campaign_key: c.campaign_key, campaign: c.campaign, account_ref: c.account_ref, purpose: b.purpose }], p_actor: ctx.userId });
    if (c.purpose === "not_athlevo") await desk.rereadAccount(c.account_ref);
    await audit(ctx, "campaign_decisions", { decided: [{ campaign_key: c.campaign_key, purpose: b.purpose }] });
    return [200, { ok: true }];
  }

  /* ── Whop ──────────────────────────────────────────────────────────────── */

  /**
   * Whop payments that are not recorded yet, as ledger rows. One that looks like a payment typed by hand
   * waits in Review instead. `past` holds the keys of rows recorded before, also ones removed since.
   */
  async function unrecordedWhop(d, payments, past = new Set()) {
    const subsByMembership = new Map(d.subs.filter(s => s.whop_membership_id).map(s => [String(s.whop_membership_id), s]));
    const byRef = new Map();
    for (const e of d.events) for (const ref of e.refs || [e.reference]) if (ref) { const k = refKey(ref); if (!byRef.has(k)) byRef.set(k, []); byRef.get(k).push(e); }
    const typed = d.events.filter(e => e.source === "import" || e.source === "manual");
    const used = new Set(), rows = [];
    // Payments that looked like one typed by hand, and what the founder said about them.
    const heldRows = await all("biz_whop_held?select=*"), heldByKey = new Map(heldRows.map(x => [x.dedupe_key, x]));
    for (const x of heldRows) if (x.decision !== "separate") used.add(x.looks_like);
    let unreadable = 0, already = 0, waiting = 0;
    for (const p of payments) {
      let unsettled = false;
      const mine = byRef.get(refKey(p && p.id)) || [];
      const refunded = -mine.filter(e => e.kind === "refund").reduce((n, e) => n + e.amount_cents, 0);
      const out = whopPaymentRows(p, { subsByMembership, refunded, today: d.today });
      if (out.unreadable) unreadable++;
      for (const r of out.rows) {
        // Removed by the founder: it stays removed, and so does a refund of it.
        if (past.has(r.dedupe_key) || (r.kind === "refund" && past.has("payment:whop:" + p.id) && !mine.length)) { already++; continue; }
        if (r.client_key.startsWith("e:") && d.athletesByEmail.has(r.client_key.slice(2))) { r.athlete_id = d.athletesByEmail.get(r.client_key.slice(2)); r.client_key = "a:" + r.athlete_id; }
        if (r.kind === "payment" && mine.some(e => e.kind === "payment")) { already++; continue; }
        // Entered by hand or imported earlier without Whop's reference: the same money, not new money.
        const key = heldByKey.get(r.dedupe_key);
        if (r.kind === "payment" && key) {
          if (key.decision === "same") { already++; continue; }
          if (!key.decision) { waiting++; unsettled = true; continue; }
        }
        if (r.kind === "refund" && unsettled) continue;     // returned money follows the payment's answer
        const paidAs = r.kind === "refund" && heldByKey.get("payment:whop:" + p.id);
        const typedAs = paidAs && paidAs.decision === "same" && d.events.find(e => e.id === paidAs.looks_like);
        if (typedAs) Object.assign(r, { client_key: typedAs.client_key, athlete_id: typedAs.athlete_id || null, client_name: typedAs.client_name });
        const twin = typed.find(e => !used.has(e.id) && e.kind === r.kind && e.client_key === r.client_key && e.amount_cents === r.amount_cents && Math.abs(daysBetween(e.occurred_on, r.occurred_on)) <= 3);
        if (twin) { used.add(twin.id); already++; continue; }
        const like = r.kind === "payment" && !key && whopLookalike(typed, r, used);
        if (like) {
          const h = await sbWrite("biz_whop_held", "POST", { dedupe_key: r.dedupe_key, payment: r, looks_like: like.id, athlete_id: r.athlete_id });
          if (!h.ok) throw new ReadFailed("biz_whop_held");
          used.add(like.id); waiting++; unsettled = true; continue;
        }
        rows.push(r);
      }
    }
    return { rows, unreadable, already, waiting };
  }
  const recordWhop = (actor, rows) => rpc("athlevo_biz_import", { p_kind: "payments", p_origin: "whop", p_file: null, p_actor: actor, p_rows: rows, p_row_count: rows.length });
  const whopNotes = (waiting, unreadable, complete = true) => [waiting ? `${waiting} payment(s) wait in Review: they look like payments already entered` : null, unreadable ? `${unreadable} payment(s) could not be read` : null, complete ? null : "Only the newest payments were read"].filter(Boolean).join(". ") || null;

  /**
   * Payments from the messages Whop sent to Athlevo. Looked at when a payment message arrives (live.js), when
   * the founder opens a page that counts money, and once a day. With a reporting key too: the key adds fees and
   * payments no message came for. A problem here is reported and never hides the other figures.
   */
  async function takeStored(ctx, d) {
    const state = { from: "messages", error: null, waiting: 0, unreadable: 0, added: 0 };
    try {
      if (!(await ready("biz_whop_held"))) return { d, state: null };
      const messages = await all(`whop_webhook_events?event_type=in.(${STORED_EVENTS.join(",")})&status=in.(processed,ignored,failed)&select=webhook_id,event_type,payload,received_at`, { optional: true, order: "webhook_id" });
      if (!messages.length) return { d, state };
      const past = new Set((await all("biz_ledger?source=eq.whop&select=id,dedupe_key")).map(x => x.dedupe_key));
      const got = storedWhopPayments(messages), out = await unrecordedWhop(d, got.rows, past);
      Object.assign(state, { waiting: out.waiting, unreadable: out.unreadable + got.unreadable });
      if (!out.rows.length) return { d, state };
      const res = await recordWhop(ctx.userId, out.rows);
      if (!res || !(res.added >= 0)) throw new Error("not recorded");
      state.added = res.added;
      await sbWrite("biz_sync_runs", "POST", { source: "whop", status: "ok", read_count: got.rows.length, added_count: res.added, message: whopNotes(state.waiting, state.unreadable), finished_at: clock() }, "return=minimal");
      await audit(ctx, "whop_stored", { read: got.rows.length, added: res.added });
      return { d: await load(), state };
    } catch { return { d, state: { ...state, error: "Whop payments could not be recorded just now, so cash may be missing recent ones." } }; }
  }
  /** Everything recorded, after any new Whop payment has been added. */
  async function loadFresh(ctx) {
    return takeStored(ctx, await load());
  }
  /**
   * The fee Whop kept from each card payment that is recorded without one. Whop works fees out after the payment,
   * so this asks again: after each payment message, when the founder opens the dashboard, and once a day.
   * Only an empty fee is ever filled in, and only with one that is certain. Gives counts back.
   */
  async function takeFees(limit = FEES_PER_SYNC) {
    const out = { filled: 0, waiting: 0, error: null };
    const open = await sbRead(`biz_ledger?source=eq.whop&kind=eq.payment&fee_cents=is.null&voided_at=is.null&select=id,reference,occurred_on&order=occurred_on.desc&limit=${limit}`);
    if (!open.ok) return { ...out, error: "The records could not be read." };
    const asks = open.rows.filter(r => /^pay_\w+$/.test(String(r.reference || ""))), today = manilaDay(clock());
    if (!asks.length) return out;
    let whop = deps.whop || whopFeeKey(env) ? feeReader() : null, told = null;
    for (const row of asks) {
      let fee = null;
      if (whop) try {
        const [payment, lines] = await Promise.all([whop.payment(row.reference), whop.fees(row.reference)]);
        fee = certainFee(payment, lines, daysBetween(row.occurred_on, today));
      } catch (e) {
        if (e && (e.status === 401 || e.status === 403)) { whop = null; out.error = "Whop refused to show the fees of card payments."; }
        else out.error = "Whop did not answer about the fees of card payments.";
      }
      if (!whop) {
        told = told || new Map(storedWhopPayments(await all("whop_webhook_events?event_type=eq.payment.succeeded&select=webhook_id,event_type,payload,received_at", { optional: true, order: "webhook_id" })).rows.map(p => [String(p.id), p]));
        fee = messageFee(told.get(row.reference));
      }
      if (fee == null) { out.waiting++; continue; }
      const w = await sbWrite(`biz_ledger?id=eq.${enc(row.id)}&fee_cents=is.null`, "PATCH", { fee_cents: fee });
      if (w.ok && w.rows.length) out.filled++;
    }
    return out;
  }
  /** Fees while the dashboard opens: a few, seldom, and never waited for long. */
  async function feesOnOpen() {
    if (Date.now() - feesAskedAt < FEES_AGAIN_MS) return null;
    feesAskedAt = Date.now();
    let timer;
    const late = new Promise(done => { timer = setTimeout(() => done(null), 2500); });
    try { return await Promise.race([takeFees(FEES_ON_OPEN).catch(() => null), late]); } finally { clearTimeout(timer); }
  }
  /** The same without a person: for the webhook and the daily schedule. Gives counts back, never figures. */
  async function recordStored({ withFees = true } = {}) {
    if (!(await ready("biz_whop_held"))) return { skipped: true };
    const { state } = await takeStored({ userId: null }, await load());
    const fees = !withFees ? null : await takeFees().catch(() => ({ filled: 0, waiting: 0, error: "failed" }));
    if (fees && fees.error) console.error("[business] card payment fees:", fees.error);
    return { fees, added: state && state.added || 0, waiting: state ? state.waiting : 0, unreadable: state ? state.unreadable : 0, error: state ? state.error : null };
  }

  async function opWhopSync(ctx) {
    if (!whopReportingReady(env)) return [409, { error: "Automatic Whop payments are not connected yet.", code: "whop_off" }];
    const finish = (status, read, added, message) => sbWrite("biz_sync_runs", "POST", { source: "whop", status, read_count: read, added_count: added, message, finished_at: clock() }, "return=minimal");
    let read = 0;
    try {
      const d = await load();
      const whop = reader();
      const got = await whop.payments();
      read = got.rows.length;
      const { rows, unreadable, already, waiting } = await unrecordedWhop(d, got.rows);
      const res = rows.length ? await recordWhop(ctx.userId, rows) : { added: 0 };
      // Fees are asked for one payment at a time, a few per run, and only filled in once Whop reports them.
      const fees = (await takeFees()).filled;
      const notes = whopNotes(waiting, unreadable, got.complete);
      await finish("ok", read, res.added, notes);
      await audit(ctx, "whop_sync", { read, added: res.added });
      return [200, { read, added: res.added, already, waiting, unreadable, fees, complete: got.complete, message: notes }];
    } catch (err) {
      const denied = err && (err.status === 401 || err.status === 403);
      const message = denied ? "Whop refused the reporting key. Check that it can read payments." : "Whop payments could not be read. Nothing was changed.";
      await Promise.resolve(finish("failed", read, 0, message)).catch(() => null);
      return [502, { error: message }];
    }
  }

  const leads = leadOps({ UUID, all, load, rangeOf, sbRead, sbWrite, rpc, audit, checkRows, env, clock });
  const desk = deskOps({ UUID, all, load, loadFresh, rangeOf, sbRead, sbWrite, rpc, audit, env, clock, metaReader, metaReady: () => metaReportingReady(env), ReadFailed });
  const GET = { ...leads.GET, ...desk.GET, dashboard: opDashboard, behind: opBehind, signups: opSignups, person: opPerson, baseline: opBaseline, records: opRecords, reconcile: opReconcile, imports: opImports };
  const POST = { ...leads.POST, ...desk.POST, preview: opPreview, import: opImport, undo_import: opUndo, expense_add: opExpense, void: opVoid, link_client: opLink, ad_purpose: opPurpose, whop_sync: opWhopSync, export: opExport };

  async function businessHandler(req, res) {
    const send = ([code, payload]) => { if (res.setHeader) res.setHeader("Cache-Control", "no-store, private"); return res.status(code).json(payload); };
    try {
      // The daily schedule has no signed-in person. It can only record stored Whop payments and start the Meta reading, and gets counts back.
      if (req.method === "GET" && req.query && req.query.op === "ads_cron") {
        const secret = String(env.CRON_SECRET || ""), m = /^Bearer\s+(.+)$/i.exec(String((req.headers && req.headers.authorization) || ""));
        if (!secret || !m || !sameSecret(m[1], secret)) return send([401, { error: "Unauthorized." }]);
        const payments = await recordStored().catch(() => ({ error: "failed" }));
        if (!(await ready("biz_ad_accounts"))) return send(NOT_READY);
        const [code, body] = await desk.scheduled();
        return send([code, { ...body, payments }]);
      }
      const auth = await authenticate(req);
      if (auth.error) return send(auth.error);
      let input = req.query || {};
      if (req.method === "POST") {
        input = req.body;
        if (typeof input === "string") { try { input = JSON.parse(input); } catch { input = null; } }
        input = input && typeof input === "object" ? input : {};
      }
      const ops = req.method === "GET" ? GET : req.method === "POST" ? POST : null;
      if (!ops) return send([405, { error: "Method not allowed." }]);
      if (!Object.hasOwn(ops, String(input.op))) return send(bad("Unknown operation."));
      if (!(await ready(String(input.op).startsWith("lead") ? "biz_leads" : Object.hasOwn(ops === GET ? desk.GET : desk.POST, String(input.op)) || input.op === "whop_sync" ? (String(input.op).startsWith("meta") ? "biz_ad_accounts" : "biz_reviews") : "biz_imports"))) return send(NOT_READY);
      return send(await ops[input.op](auth.ctx, input));
    } catch (err) {
      if (err && (err.busy || err instanceof ReadFailed)) return send([503, { error: "The records could not be read completely, so no numbers are shown. Try again in a moment." }]);
      return send([500, { error: "The Business workspace could not complete the request." }]);
    }
  }
  return Object.assign(businessHandler, { recordStored, takeFees });
}
