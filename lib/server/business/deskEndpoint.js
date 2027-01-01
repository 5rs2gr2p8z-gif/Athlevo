/*
 * Athlevo Business workspace — review queue, retention, targets and advertising from Meta. Mounted by
 * endpoint.js, which has already checked that the caller is the founder. Writes only biz_* tables and the
 * founder's commission rates (coach_studio_settings): an
 * answer here never changes a Coach Studio subscription, a price someone pays, or anything in Whop or Meta.
 */
import { allocate, groupBy } from "./metrics.js";
import { buildEstimates } from "./estimates.js";
import { buildRetention } from "./retention.js";
import { buildJourney, MIN_JUDGED, purchases } from "./journey.js";
import { buildService } from "./service.js";
import { buildReview } from "./review.js";
import { buildByCoach, COMMISSION_KEY, CREDIT_FROM, parseRates } from "./byCoach.js";
import { buildStatements, parseSettled, settle, SETTLED_KEY } from "./commission.js";
import { buildRenewalBoard } from "./renewalBoard.js";
import { isAnonymous, SETTLING_DAYS } from "./insights.js";
import { sortCampaigns } from "./adSort.js";
import { parseMoney, prepareImport, rowsToRecord } from "./importer.js";
import { TIERS } from "../coachStudio/config.js";
import { addDays, addMonths, isDay, manilaDay, monthEnd, monthStart } from "./dates.js";

const enc = v => encodeURIComponent(String(v));
const bad = message => [400, { error: message }];
const METRICS = { mrr: "MRR", cash: "Cash collected", paying: "Paying athletes" };
/** Meta still corrects recent days and credits late conversions, so the last weeks are read again each time. */
const REREAD_DAYS = 28, HISTORY_FROM = "2026-01-01", STALE_HOURS = 36;
// What the founder may answer, by kind of question.
const ANSWERS = { payment: ["not_known"], period: ["correct"], same: ["different_people"], twice: ["correct"], account: ["not_a_client"], renewal: ["renewal_price", "not_known"], contact: ["correct", "not_known"], leaving: ["correct", "not_known"] }; // contact: the founder wrote to them about this plan; leaving: they said no to a next one

export function deskOps({ UUID, all, load, loadFresh, rangeOf, sbRead, sbWrite, rpc, audit, clock, metaReader, metaReady, ReadFailed }) {
  const save = async (table, key, match, row) => {
    const had = await all(`${table}?${match}&select=id`);
    const r = had.length ? await sbWrite(`${table}?id=eq.${enc(had[0].id)}`, "PATCH", row) : await sbWrite(table, "POST", { ...key, ...row });
    return r.ok;
  };

  /** What the dashboard needs from the newer tables. Before the update is applied it simply has none. */
  async function extras() {
    return { targets: await all("biz_targets?select=*", { optional: true }) };
  }
  /** A target holds from its month until a later month has its own. */
  const targetFor = (targets, metric, month) => { const t = targets.filter(x => x.metric === metric && x.month <= month).sort((a, b) => b.month.localeCompare(a.month))[0]; return t && t.value != null ? { value: Number(t.value), since: t.month } : null; };
  function progress(targets, board, x) {
    const month = monthStart(board.range.to), whole = board.range.from === month, m = board.metrics, guess = x.mrr_estimate;
    const rows = [["mrr", m.mrr.value, guess && guess.value], ["cash", whole ? m.cash_collected.value : null, null], ["paying", m.paying_users.value, guess && guess.paying]]
      .map(([metric, value, estimate]) => ({ metric, label: METRICS[metric], value, estimate, target: targetFor(targets, metric, month) })).filter(r => r.target);
    return { month: month.slice(0, 7), whole, day: Number(board.range.to.slice(8)), days: Number(monthEnd(month).slice(8)), rows };
  }

  async function opReview(ctx) {
    const { d } = await loadFresh(ctx);
    const [answers, held, enrollments] = await Promise.all([all("biz_reviews?select=*"), all("biz_whop_held?select=*"), all("coaching_enrollments?select=id,athlete_id,source,is_trial,status,price_cents,period_end")]);
    return [200, { ...buildReview({ periods: d.periods, events: d.events, subscriptions: d.subs, enrollments, accounts: d.athletes, answers, held, today: d.today }), joined: d.joined, tiers: Object.values(TIERS).map(t => ({ key: t.key, label: t.label })) }];
  }
  async function opAnswer(ctx, b) {
    const key = String(b.key || "").slice(0, 400), kind = key.split(":")[0];
    if (!Object.hasOwn(ANSWERS, kind) || !ANSWERS[kind].includes(b.answer)) return bad("Choose an answer.");
    let amount = null;
    if (b.answer === "renewal_price") { amount = parseMoney(b.amount); if (amount == null || amount <= 0 || amount > 100000000) return bad("The renewal price is not valid."); }
    const row = { answer: b.answer, amount_cents: amount, note: String(b.note || "").trim().slice(0, 300) || null, decided_by: ctx.userId, decided_at: clock() };
    if (!(await save("biz_reviews", { item_key: key }, "item_key=eq." + enc(key), row))) return [500, { error: "The answer could not be saved." }];
    await audit(ctx, "review_answer", { key, answer: b.answer });
    return [200, { ok: true }];
  }
  /** The coaching dates one payment bought, as the founder states them. */
  async function opPeriod(ctx, b) {
    const d = await load(), e = d.events.find(x => String(x.id) === String(b.payment_id) && x.kind === "payment");
    if (!e || !allocate(d.events, groupBy(d.periods, "client_key")).loose.includes(e)) return [404, { error: "This payment already has coaching dates, or was removed." }];
    if (isAnonymous(e.client_key)) return bad("Say who paid first.");
    if (!isDay(b.start) || !isDay(b.end)) return bad("Enter the first and the last paid day.");
    if (b.tier && !TIERS[b.tier]) return bad("Choose a plan.");
    if (e.client_key.startsWith("a:") && b.end >= d.today) return [409, { error: "This client has an account. Record a current plan on their Subscription tab, so the app also knows they paid.", code: "use_coach_studio" }];
    if (e.occurred_on < addDays(b.start, -30) || e.occurred_on > addDays(b.end, 14)) return bad("These dates are too far from the payment to belong to it. Check them.");
    const known = { keys: d.stored.map(r => r.dedupe_key), events: d.events, periods: d.periods, spend: [] };
    const checked = prepareImport("periods", [{ client_name: e.client_name, plan: b.tier || "", billing_period: b.billing_period, price: b.price, period_start: b.start, period_end: b.end, note: b.note }],
      { today: d.today, known, resolve: () => ({ ident: e.client_key, client_key: e.client_key, athlete_id: e.athlete_id || null, client_name: e.client_name, client_email: e.client_email || null }) });
    const r = checked.results[0];
    if (r.status !== "new" && !(r.status === "possible" && b.separate === true)) return [r.status === "possible" ? 409 : 400, { error: r.messages[0] + ".", code: r.status === "possible" ? "possible_duplicate" : undefined }];
    const out = await rpc("athlevo_biz_import", { p_kind: "periods", p_origin: "manual", p_file: null, p_actor: ctx.userId, p_rows: rowsToRecord(checked.results, [0]), p_row_count: 1 });
    if (!out.added) return [409, { error: "These dates are already recorded." }];
    await audit(ctx, "review_period", { payment_id: e.id, import_id: out.import_id });
    return [200, { import_id: out.import_id }];
  }
  async function opMerge(ctx, b) {
    if (!/^[en]:/.test(String(b.from || "")) || !/^[en]:/.test(String(b.to || "")) || b.from === b.to) return bad("Choose the two names.");
    const n = await rpc("athlevo_biz_merge_clients", { p_from: b.from, p_to: b.to });
    if (!n) return [404, { error: "There is nothing to join." }];
    await audit(ctx, "merge_clients", { from: b.from, to: b.to, records: n });
    return [200, { joined: n }];
  }
  async function opHeld(ctx, b) {
    const x = UUID.test(String(b.id || "")) ? (await all(`biz_whop_held?id=eq.${enc(b.id)}&select=*`))[0] : null;
    if (!x) return [404, { error: "That payment was not found." }];
    if (x.decision) return [409, { error: "This payment was already settled." }];
    if (!["same", "separate"].includes(b.decision)) return bad("Say whether it is the same payment.");
    // Recorded first: if the second step fails, asking again cannot record it twice.
    if (b.decision === "separate") await rpc("athlevo_biz_import", { p_kind: "payments", p_origin: "whop", p_file: null, p_actor: ctx.userId, p_rows: [x.payment], p_row_count: 1 });
    const r = await sbWrite(`biz_whop_held?id=eq.${enc(x.id)}`, "PATCH", { decision: b.decision, decided_by: ctx.userId, decided_at: clock() });
    if (!r.ok) return [500, { error: "The answer could not be saved." }];
    await audit(ctx, "whop_held", { id: x.id, decision: b.decision });
    return [200, { ok: true }];
  }

  /** Paid time per client, from recorded dates and, where a payment has none, from its amount. */
  function historyOf(d) {
    const byClient = groupBy(d.periods, "client_key");
    const paid = d.events.filter(e => e.kind === "payment" && e.category === "coaching").sort((a, b) => a.occurred_on.localeCompare(b.occurred_on));
    const start = d.events.reduce((s, e) => !s || e.occurred_on < s ? e.occurred_on : s, null), from = start ? addDays(start, SETTLING_DAYS) : null;
    const { received, loose: left } = allocate(d.events, byClient), loose = left.filter(e => e.kind === "payment");
    const est = buildEstimates({ byClient, loose, paid, from, today: d.today, isAnonymous });
    return { byClient, paid, start, from, stretches: est.stretches(), received };
  }
  const coachNames = d => id => d.nameOf.get(String(id)) || "Coach";
  function journeyOf(d, asOf, h = historyOf(d)) {
    const coachOf = key => { const c = key.startsWith("a:") && d.coaches.get(key.slice(2)); return c ? coachNames(d)(c) : null; };
    return buildJourney({ plans: purchases(h.stretches, h.received), coachOf, from: h.from, asOf });
  }
  /** Reads the training, visits and messages of paying clients who have an account. */
  async function serviceOf(d, range, h = historyOf(d)) {
    const joined = new Map(d.athletes.map(a => [a.id, a.joined])), names = groupBy(d.periods, "client_key");
    const first = new Map(); for (const e of h.paid) if (!first.has(e.client_key)) first.set(e.client_key, e.occurred_on);
    const clients = [...names].map(([key, list]) => ({ key, athlete_id: key.startsWith("a:") ? key.slice(2) : null, joined: joined.get(key.slice(2)) || null, first_paid: first.get(key) || null, periods: list.filter(p => !p.is_trial && p.price_cents !== 0).map(p => ({ start: p.period_start, end: p.period_end })) })).filter(c => c.periods.length);
    const ids = clients.map(c => c.athlete_id).filter(id => id && UUID.test(id)), who = f => `${f}=in.(${ids.join(",")})`, opt = { optional: true };
    const none = Promise.resolve([]), read = (path, o = opt) => ids.length ? all(path, o) : none;
    const [sessions, reports, activities, visits, messages, days] = await Promise.all([
      read(`training_sessions?${who("user_id")}&select=id,user_id,session_date,title,session_type,status,source,coach_draft,published_at`), read(`workout_execution_records?${who("user_id")}&select=id,user_id,training_session_id,status,completed_at,created_at`),
      read(`activities?${who("user_id")}&select=id,user_id,start_date`), read(`athlete_app_days?${who("user_id")}&select=user_id,day`, { ...opt, order: "user_id.asc,day" }), read(`coach_messages?${who("athlete_id")}&select=id,coach_id,athlete_id,sender_role,created_at`),
      sbRead("athlete_app_days?select=day&order=day.asc&limit=1")]);
    return buildService({ clients, sessions, reports, activities, visits, messages, coachName: coachNames(d), ...range, now: clock(), tracked: days.ok && days.rows[0] ? String(days.rows[0].day).slice(0, 10) : null });
  }

  async function opRetention(ctx) {
    const { d } = await loadFresh(ctx), h = historyOf(d), { byClient, paid, start, from, stretches } = h;
    const answers = new Map((await all("biz_reviews?answer=eq.renewal_price&select=*")).map(a => [a.item_key, Number(a.amount_cents)]));
    const coming = [...byClient.values()].map(l => l.filter(p => !p.is_trial && p.price_cents !== 0 && p.status === "active").sort((a, b) => b.period_end.localeCompare(a.period_end))[0])
      .filter(p => p && p.period_end >= addDays(d.today, -21) && p.period_end <= addDays(d.today, 60)).sort((a, b) => a.period_end.localeCompare(b.period_end))
      .map(p => ({ key: "renewal:" + p.id, name: p.client_name, athlete_id: p.athlete_id || null, ends: p.period_end, price_cents: p.price_cents, billing_period: p.billing_period, not_renewing: p.renewal_status === "not_renewing", agreed_cents: answers.get("renewal:" + p.id) || null }));
    return [200, { today: d.today, records_from: start, counted_from: from, coming, ...buildRetention({ stretches, paid: paid.filter(e => !isAnonymous(e.client_key)), from, today: d.today }), journey: { ...journeyOf(d, d.today, h), least: MIN_JUDGED } }];
  }

  async function coaching() {
    const [assignments, placed, staff] = await Promise.all([
      all("coach_athlete_assignments?select=id,athlete_id,coach_id,status,assigned_at,ended_at"),
      all("coach_studio_audit_log?action=eq.new_athlete_placed&select=id,entity_id", { optional: true }),
      all("profiles?role=in.(coach,admin)&select=id,full_name")]);
    return { assignments, placedIds: new Set(placed.map(p => String(p.entity_id))), coachIds: staff.map(s => String(s.id)) };
  }
  const readRates = async () => parseRates(((await all(`coach_studio_settings?key=eq.${COMMISSION_KEY}&select=key,value`, { order: "key" }))[0] || {}).value);
  async function commissionOf(d, range) {
    const [who, rates, kept] = await Promise.all([coaching(), readRates(), all(`coach_studio_settings?key=eq.${SETTLED_KEY}&select=key,value,updated_at`, { order: "key" })]);
    const { lines, ...view } = buildByCoach({ ...who, rates, periods: d.periods, events: d.events, names: d.nameOf, from: range.from, to: range.to, today: d.today });
    const stored = kept[0] || null, settled = parseSettled(stored && stored.value);
    // A note that cannot be read must stop here: an approval must never be forgotten and given again.
    if (stored && settled.length !== ((stored.value || {}).settlements || []).length) throw new Error("commission approvals could not be read");
    return { view, rates, stored, settled, statements: buildStatements({ lines, settled, names: d.nameOf, today: d.today }) };
  }
  /** Athletes, renewals, retention, revenue and commission for each coach. Read only: nothing is ever paid from here. */
  async function opCoaches(ctx, q) {
    const { d } = await loadFresh(ctx), range = rangeOf(q, d.today);
    if (range.error) return bad(range.error);
    const { view, rates, statements } = await commissionOf(d, range);
    return [200, { range: { from: range.from, to: range.to, today: d.today }, rates, rates_from: CREDIT_FROM, ...view, statements }];
  }
  /** Notes what the founder approved and what they paid to a coach themselves. No money moves from here. */
  async function opSettle(ctx, b) {
    const { d } = await loadFresh(ctx), { statements, stored, settled } = await commissionOf(d, { from: d.today, to: d.today });
    const out = settle({ settled, statements, action: b.action, coach_id: String(b.coach_id || ""), month: b.month, cents: b.cents, settlement_id: b.settlement_id, paid_on: b.paid_on, userId: ctx.userId, nowIso: clock(), today: d.today, newId: () => globalThis.crypto.randomUUID() });
    if (out.error) return [out.status || 400, { error: out.error }];
    const row = { value: { settlements: out.settled }, updated_by: ctx.userId, updated_at: clock() };
    // Saved only over the version that was read, so two windows can never approve the same money twice.
    const w = stored ? await sbWrite(`coach_studio_settings?key=eq.${SETTLED_KEY}&updated_at=eq.${enc(stored.updated_at)}`, "PATCH", row) : await sbWrite("coach_studio_settings", "POST", [{ key: SETTLED_KEY, ...row }]);
    if (!w.ok || !(w.rows || []).length) return [409, { error: "It was not saved because something changed in between. Open the page again." }];
    await audit(ctx, "commission_" + b.action, { coach_id: b.coach_id || null, month: b.month || null, cents: b.cents ?? null, settlement_id: b.settlement_id || null, paid_on: b.paid_on || null });
    return [200, { ok: true }];
  }
  /** A coach's share from a day on. Earlier rates stay, so what was earned under them never changes. */
  async function opCommission(ctx, b) {
    const raw = String(b.percent ?? "").trim();
    if (!/^\d{1,3}(\.\d{1,2})?$/.test(raw) || Number(raw) > 100) return bad("Enter a percentage from 0 to 100.");
    if (!isDay(b.from) || b.from < CREDIT_FROM) return bad("Commission can start on December 31, 2026 at the earliest.");
    if (b.from > addDays(manilaDay(clock()), 366)) return bad("Choose a start date within the next year.");
    const coach = UUID.test(String(b.coach_id || "")) ? (await all(`profiles?id=eq.${enc(b.coach_id)}&role=in.(coach,admin)&select=id`))[0] : null;
    if (!coach) return bad("Choose a coach.");
    const row = { coach_id: String(coach.id), percent_bp: Math.round(Number(raw) * 100), from: b.from, after_fees: b.after_fees === true };
    const rates = (await readRates()).filter(r => !(r.coach_id === row.coach_id && r.from === row.from)).concat([row]);
    const w = await sbWrite("coach_studio_settings?on_conflict=key", "POST", [{ key: COMMISSION_KEY, value: { rates }, updated_by: ctx.userId, updated_at: clock() }], "resolution=merge-duplicates,return=representation");
    if (!w.ok) return [500, { error: "The rate could not be saved." }];
    await audit(ctx, "commission_rate_set", row);
    return [200, { ok: true }];
  }
  /** Where every client's renewal stands today. The messages are words to start from: nothing is sent. */
  async function opRenewals(ctx) {
    const { d } = await loadFresh(ctx);
    const [who, answers, pain] = await Promise.all([coaching(), all("biz_reviews?answer=in.(renewal_price,correct)&select=*"), all("coach_studio_actions?rule_key=eq.pain_reported&status=in.(open,in_progress,snoozed)&select=id,athlete_id", { optional: true })]);
    return [200, buildRenewalBoard({ ...who, periods: d.periods, events: d.events, subscriptions: d.subs, names: d.nameOf, today: d.today,
      agreed: new Map(answers.filter(a => a.answer === "renewal_price").map(a => [a.item_key, Number(a.amount_cents)])), contacted: new Map(answers.filter(a => a.answer === "correct" && a.item_key.startsWith("contact:")).map(a => [a.item_key, manilaDay(a.decided_at)])),
      leaving: new Set(answers.filter(a => a.answer === "correct" && a.item_key.startsWith("leaving:")).map(a => a.item_key)),
      pain: new Set(pain.map(a => "a:" + a.athlete_id)) })];
  }

  async function opTargets(ctx, q) {
    const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(q.month || "") ? q.month + "-01" : null;
    if (!month) return bad("Choose a month.");
    const { targets } = await extras();
    return [200, { month: q.month, targets: Object.fromEntries(Object.keys(METRICS).map(k => [k, targetFor(targets, k, month)])) }];
  }
  async function opSetTargets(ctx, b) {
    const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(b.month || "") ? b.month + "-01" : null;
    if (!month) return bad("Choose a month.");
    const values = {};
    for (const k of Object.keys(METRICS)) {
      const raw = String((b.values && b.values[k]) ?? "").trim();
      if (!raw) { values[k] = null; continue; }
      const v = k === "paying" ? (/^\d{1,6}$/.test(raw) ? Number(raw) : null) : parseMoney(raw);
      if (!(v > 0) || v > 100000000000) return bad(`The target for ${METRICS[k]} is not valid.`);
      values[k] = v;
    }
    const { targets } = await extras();
    for (const [metric, value] of Object.entries(values)) {
      const now = targetFor(targets, metric, month);
      if ((now ? now.value : null) === value) continue;
      if (!(await save("biz_targets", { metric, month }, `metric=eq.${metric}&month=eq.${month}`, { value, set_by: ctx.userId, updated_at: clock() }))) return [500, { error: "The targets could not be saved." }];
    }
    await audit(ctx, "targets_set", { month: b.month, values });
    return [200, { ok: true }];
  }

  /* ── Advertising from Meta ── */
  const accountsOf = () => all("biz_ad_accounts?select=*", { optional: true });
  /** How the automatic reading is doing, for the dashboard and the Advertising page. */
  async function metaState() {
    const ready = metaReady(), wanted = ready ? metaReader().accounts : [], rows = await accountsOf();
    const mine = wanted.map(ref => rows.find(a => a.account_ref === ref) || { account_ref: ref });
    const oldest = mine.map(a => a.last_ok_at || "").sort()[0] || null, error = mine.find(a => a.last_error);
    const stale = ready && (!oldest || Date.parse(clock()) - Date.parse(oldest) > STALE_HOURS * 3600000);
    return { ready, last_ok_at: oldest, stale, error: error ? error.last_error : null, covered_to: mine.length && mine.every(a => a.covered_to) ? mine.map(a => a.covered_to).sort()[0] : null, waiting: rows.flatMap(a => a.waiting || []) };
  }
  const reasonOf = err => err && err.reason ? err.reason : err && [400, 401, 403].includes(err.status) ? "Meta refused the key. It may have expired or cannot see this ad account."
    : err && err.status === 429 ? "Meta asked to wait before reading again." : "Meta could not be read completely. Nothing was changed.";

  /**
   * Decides the new campaigns whose own ads are clear, so only the unclear ones wait for the founder. Never
   * touches a campaign that has a decision, and a problem here leaves them waiting: the spend is still read.
   */
  async function sortNew(meta, account, waiting, campaigns) {
    try {
      const found = sortCampaigns(await meta.ads(account), waiting, campaigns.filter(c => c.decided_by)), done = new Map();
      if (!found.size) return done;
      const taken = new Set((await all("biz_ad_campaigns?select=id,campaign_key")).map(c => c.campaign_key));
      const rows = waiting.filter(c => found.has(c.campaign_key) && !taken.has(c.campaign_key)).map(c => ({ campaign_key: c.campaign_key, campaign: c.campaign, account_ref: account, purpose: found.get(c.campaign_key).purpose }));
      if (!rows.length) return done;
      await rpc("athlevo_biz_decide_campaigns", { p_rows: rows, p_actor: null });
      for (const r of rows) done.set(r.campaign_key, found.get(r.campaign_key));
      await audit({ userId: null }, "campaign_decisions", { by: "rule", decided: rows.map(r => ({ campaign_key: r.campaign_key, purpose: r.purpose, why: done.get(r.campaign_key).why })) });
      return done;
    } catch (err) {
      console.error("[business] new campaigns were not sorted: " + (err && err.message));
      return new Map();
    }
  }

  /** Reads every account and replaces the days read. An account that fails keeps what it had. */
  async function runMetaSync(userId) {
    const today = manilaDay(clock()), meta = metaReader();
    const [known, campaigns] = await Promise.all([all("biz_ad_accounts?select=*"), all("biz_ad_campaigns?select=*")]);
    const purpose = new Map(campaigns.map(c => [c.campaign_key, c.purpose]));
    const results = await Promise.all(meta.accounts.map(async account => {
      const had = known.find(a => a.account_ref === account) || {};
      const back = had.covered_to && addDays(had.covered_to < today ? had.covered_to : today, -REREAD_DAYS);
      const from = !back || had.reread || had.covered_from > HISTORY_FROM || back < HISTORY_FROM ? HISTORY_FROM : back;
      try {
        const got = await meta.daily(account, from, today);
        const waiting = new Map(from === HISTORY_FROM ? [] : (had.waiting || []).filter(c => !purpose.has(c.campaign_key)).map(c => [c.campaign_key, c]));
        const seen = new Map();
        for (const r of got.rows) if (!purpose.has(r.campaign_key)) seen.set(r.campaign_key, { campaign_key: r.campaign_key, campaign: r.campaign, account_ref: account, amount_cents: (seen.get(r.campaign_key) || { amount_cents: 0 }).amount_cents + r.spend_cents });
        for (const [k, c] of seen) if (c.amount_cents > 0) waiting.set(k, c);
        const sorted = waiting.size ? await sortNew(meta, account, [...waiting.values()], campaigns) : new Map(), late = (had.waiting || []).some(c => sorted.has(c.campaign_key) && sorted.get(c.campaign_key).purpose !== "not_athlevo");
        for (const [k, s] of sorted) { purpose.set(k, s.purpose); waiting.delete(k); }
        const rows = got.rows.filter(r => ["coaching", "app"].includes(purpose.get(r.campaign_key)));
        const stored = await rpc("athlevo_biz_store_ads", { p_account: account, p_from: from, p_to: today, p_timezone: got.timezone, p_rows: rows, p_waiting: [...waiting.values()] });
        // One that was already waiting has days before the ones just read.
        if (late && from !== HISTORY_FROM) await rereadAccount(account);
        return { account, read: got.rows.length, stored: Number(stored) || 0, waiting: waiting.size, sorted: sorted.size };
      } catch (err) {
        const message = reasonOf(err), row = { last_error: message, last_error_at: clock() };
        await Promise.resolve(save("biz_ad_accounts", { account_ref: account }, "account_ref=eq." + enc(account), row)).catch(() => null);
        return { account, read: 0, stored: 0, waiting: 0, error: message };
      }
    }));
    const sum = k => results.reduce((n, r) => n + r[k], 0), failed = results.filter(r => r.error);
    const out = { read: sum("read"), stored: sum("stored"), waiting: sum("waiting"), sorted: results.reduce((n, r) => n + (r.sorted || 0), 0), to: today, failed: failed.map(r => ({ account: r.account, message: r.error })) };
    const message = failed.length ? failed.map(r => `Account ending ${r.account.slice(-4)}: ${r.error}`).join(" ").slice(0, 300) : out.waiting ? `${out.waiting} new campaign(s) need your decision` : null;
    await sbWrite("biz_sync_runs", "POST", { source: "meta", status: failed.length ? "failed" : "ok", read_count: out.read, added_count: out.stored, message, finished_at: clock() }, "return=minimal");
    await audit({ userId }, "meta_sync", { by: userId ? "founder" : "schedule", read: out.read, stored: out.stored, failed: failed.length });
    return { ...out, message };
  }
  async function opMetaSync(ctx) {
    if (!metaReady()) return [409, { error: "Automatic Meta spend is not connected yet.", code: "meta_off" }];
    const r = await runMetaSync(ctx.userId);
    return r.failed.length ? [502, { error: r.message }] : [200, r];
  }
  /** Called by the daily schedule, not by a person (endpoint.js checks its secret). */
  async function scheduled() {
    if (!metaReady()) return [200, { skipped: "Meta is not connected here" }];
    const r = await runMetaSync(null);
    return [r.failed.length ? 502 : 200, { read: r.read, stored: r.stored, failed: r.failed.length }];
  }
  /** After a campaign's purpose changes, its past days are read on the next sync. */
  const rereadAccount = ref => ref && /^\d{5,20}$/.test(ref) ? sbWrite("biz_ad_accounts?account_ref=eq." + enc(ref), "PATCH", { reread: true }) : null;
  /** Decide a campaign that Meta reported and nobody has reviewed yet. */
  async function opMetaDecide(ctx, b) {
    if (!["coaching", "app", "not_athlevo"].includes(b.purpose)) return bad("Choose whether the campaign is Athlevo's.");
    const c = (await accountsOf()).flatMap(a => a.waiting || []).find(x => x.campaign_key === b.campaign_key);
    if (!c) return [404, { error: "That campaign is no longer waiting." }];
    await rpc("athlevo_biz_decide_campaigns", { p_rows: [{ campaign_key: c.campaign_key, campaign: c.campaign, account_ref: c.account_ref, purpose: b.purpose }], p_actor: ctx.userId });
    if (b.purpose !== "not_athlevo") await rereadAccount(c.account_ref);
    await audit(ctx, "campaign_decisions", { decided: [{ campaign_key: c.campaign_key, purpose: b.purpose }] });
    return [200, { ok: true }];
  }
  async function opMeta() {
    const s = await metaState(), decided = new Set((await all("biz_ad_campaigns?select=id,campaign_key")).map(c => c.campaign_key));
    return [200, { ...s, waiting: s.waiting.filter(c => !decided.has(c.campaign_key)) }];
  }
  return { extras, progress, journeyOf, serviceOf, metaState, scheduled, rereadAccount, GET: { review: opReview, retention: opRetention, coaches: opCoaches, renewals: opRenewals, targets: opTargets, meta: opMeta },
    POST: { review_answer: opAnswer, review_period: opPeriod, merge_clients: opMerge, whop_held: opHeld, targets_set: opSetTargets, commission_set: opCommission, commission_settle: opSettle, meta_sync: opMetaSync, meta_decide: opMetaDecide } };
}
