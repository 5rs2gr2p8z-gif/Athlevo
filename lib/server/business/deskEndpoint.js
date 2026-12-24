/*
 * Athlevo Business workspace — review queue, retention, targets and advertising from Meta. Mounted by
 * endpoint.js, which has already checked that the caller is the founder. Writes only biz_* tables: an
 * answer here never changes a Coach Studio subscription, a price someone pays, or anything in Whop or Meta.
 */
import { allocate, groupBy } from "./metrics.js";
import { buildEstimates } from "./estimates.js";
import { buildRetention } from "./retention.js";
import { buildReview } from "./review.js";
import { isAnonymous, SETTLING_DAYS } from "./insights.js";
import { parseMoney, prepareImport, rowsToRecord } from "./importer.js";
import { TIERS } from "../coachStudio/config.js";
import { addDays, addMonths, isDay, monthEnd, monthStart } from "./dates.js";

const enc = v => encodeURIComponent(String(v));
const bad = message => [400, { error: message }];
const METRICS = { mrr: "MRR", cash: "Cash collected", paying: "Paying athletes" };
/** Meta still corrects a day's spend shortly after it ends. */
const SETTLE_DAYS = 2, REREAD_DAYS = 35, MAX_DAYS = 90;
// What the founder may answer, by kind of question.
const ANSWERS = { payment: ["not_known"], period: ["correct"], same: ["different_people"], twice: ["correct"], account: ["not_a_client"], renewal: ["renewal_price", "not_known"] };

export function deskOps({ UUID, all, load, rangeOf, sbRead, sbWrite, rpc, audit, clock, metaReader, metaReady, ReadFailed }) {
  const save = async (table, key, match, row) => {
    const had = await all(`${table}?${match}&select=id`);
    const r = had.length ? await sbWrite(`${table}?id=eq.${enc(had[0].id)}`, "PATCH", row) : await sbWrite(table, "POST", { ...key, ...row });
    return r.ok;
  };

  /** What the dashboard needs from the newer tables. Before the update is applied it simply has none. */
  async function extras() {
    const [runs, targets] = await Promise.all([all("biz_sync_runs?source=eq.meta&status=eq.ok&select=*", { optional: true }), all("biz_targets?select=*", { optional: true })]);
    return { targets, adRuns: runs.filter(r => r.covered_from && r.covered_to && !((r.details && r.details.waiting) || []).length).map(r => ({ spent_from: r.covered_from, spent_to: r.covered_to })) };
  }
  /** A target holds from its month until a later month has its own. */
  const targetFor = (targets, metric, month) => { const t = targets.filter(x => x.metric === metric && x.month <= month).sort((a, b) => b.month.localeCompare(a.month))[0]; return t && t.value != null ? { value: Number(t.value), since: t.month } : null; };
  function progress(targets, board, x) {
    const month = monthStart(board.range.to), whole = board.range.from === month, m = board.metrics, guess = x.mrr_estimate;
    const rows = [["mrr", m.mrr.value, guess && guess.value], ["cash", whole ? m.cash_collected.value : null, null], ["paying", m.paying_users.value, guess && guess.paying]]
      .map(([metric, value, estimate]) => ({ metric, label: METRICS[metric], value, estimate, target: targetFor(targets, metric, month) })).filter(r => r.target);
    return { month: month.slice(0, 7), whole, day: Number(board.range.to.slice(8)), days: Number(monthEnd(month).slice(8)), rows };
  }

  async function opReview() {
    const d = await load();
    const [answers, held, enrollments] = await Promise.all([all("biz_reviews?select=*"), all("biz_whop_held?select=*"), all("coaching_enrollments?select=id,athlete_id,source,is_trial,status,price_cents,period_end")]);
    return [200, { ...buildReview({ periods: d.periods, events: d.events, subscriptions: d.subs, enrollments, accounts: d.athletes, answers, held, today: d.today }), tiers: Object.values(TIERS).map(t => ({ key: t.key, label: t.label })) }];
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

  async function opRetention() {
    const d = await load(), byClient = groupBy(d.periods, "client_key");
    const paid = d.events.filter(e => e.kind === "payment" && e.category === "coaching").sort((a, b) => a.occurred_on.localeCompare(b.occurred_on));
    const start = d.events.reduce((s, e) => !s || e.occurred_on < s ? e.occurred_on : s, null), from = start ? addDays(start, SETTLING_DAYS) : null;
    const loose = allocate(d.events, byClient).loose.filter(e => e.kind === "payment");
    const est = buildEstimates({ byClient, loose, paid, from, today: d.today, isAnonymous });
    const answers = new Map((await all("biz_reviews?answer=eq.renewal_price&select=*")).map(a => [a.item_key, Number(a.amount_cents)]));
    const coming = [...byClient.values()].map(l => l.filter(p => !p.is_trial && p.price_cents !== 0 && p.status === "active").sort((a, b) => b.period_end.localeCompare(a.period_end))[0])
      .filter(p => p && p.period_end >= addDays(d.today, -21) && p.period_end <= addDays(d.today, 60)).sort((a, b) => a.period_end.localeCompare(b.period_end))
      .map(p => ({ key: "renewal:" + p.id, name: p.client_name, athlete_id: p.athlete_id || null, ends: p.period_end, price_cents: p.price_cents, billing_period: p.billing_period, not_renewing: p.renewal_status === "not_renewing", agreed_cents: answers.get("renewal:" + p.id) || null }));
    return [200, { today: d.today, records_from: start, counted_from: from, coming, ...buildRetention({ stretches: est.stretches(), paid: paid.filter(e => !isAnonymous(e.client_key)), from, today: d.today }) }];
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
  const metaState = async () => {
    const r = await sbRead("biz_sync_runs?source=eq.meta&select=status,added_count,message,finished_at,covered_to,details&order=finished_at.desc&limit=1");
    return { ready: metaReady(), last: (r.ok && r.rows[0]) || null };
  };
  async function opMetaSync(ctx) {
    if (!metaReady()) return [409, { error: "Automatic Meta spend is not connected yet.", code: "meta_off" }];
    const done = (status, read, added, message, extra = {}) => sbWrite("biz_sync_runs", "POST", { source: "meta", status, read_count: read, added_count: added, message, finished_at: clock(), ...extra }, "return=minimal");
    let read = 0;
    try {
      const d = await load(), meta = metaReader(), to = addDays(d.today, -SETTLE_DAYS);
      const latest = d.adSpend.reduce((x, a) => a.spent_to > x ? a.spent_to : x, "");
      // Recent days are read again, so a campaign confirmed late still gets its spend.
      let from = addDays(to, 1 - REREAD_DAYS);
      if (latest && latest < from) from = addDays(latest, 1);
      if (from < addDays(to, 1 - MAX_DAYS)) from = addDays(to, 1 - MAX_DAYS);
      await meta.check();
      const rows = [];
      for (const a of meta.accounts) rows.push(...await meta.spend(a, from, to));
      read = rows.length;
      const decisions = new Map(d.campaigns.map(c => [c.campaign_key, c.purpose]));
      const checked = prepareImport("ad_spend", rows, { order: null, today: d.today, vat: true, decisions, known: { keys: d.adSpend.map(r => r.dedupe_key), events: [], periods: [], spend: d.adSpend } });
      const fresh = rowsToRecord(checked.results, []);
      const unreadable = checked.counts.error, waiting = checked.campaigns.filter(c => !c.purpose).map(({ campaign_key, campaign, account_ref, amount_cents }) => ({ campaign_key, campaign, account_ref, amount_cents }));
      const changed = checked.results.filter(r => r.status === "conflict" && /different amount/.test(r.messages.join())).length;
      const res = fresh.length ? await rpc("athlevo_biz_import", { p_kind: "ad_spend", p_origin: "meta", p_file: null, p_actor: ctx.userId, p_rows: fresh, p_row_count: fresh.length }) : { added: 0 };
      const message = [waiting.length ? `${waiting.length} new campaign(s) need your decision` : null, unreadable ? `${unreadable} row(s) could not be read` : null, changed ? `Meta corrected ${changed} day(s) already recorded` : null].filter(Boolean).join(". ") || null;
      const ok = await done("ok", read, res.added, message, unreadable ? { details: { waiting } } : { covered_from: from, covered_to: to, details: { waiting } });
      if (!ok.ok) throw new ReadFailed("biz_sync_runs");
      await audit(ctx, "meta_sync", { read, added: res.added, waiting: waiting.length });
      return [200, { read, added: res.added, waiting, changed, unreadable, from, to, message }];
    } catch (err) {
      const message = err && err.reason ? err.reason : err && [400, 401, 403].includes(err.status) ? "Meta refused the key. It may have expired." : "Meta could not be read. Nothing was changed.";
      await Promise.resolve(done("failed", read, 0, message)).catch(() => null);
      return [502, { error: message }];
    }
  }
  /** Decide a campaign that Meta reported and nobody has reviewed yet. */
  async function opMetaDecide(ctx, b) {
    if (!["coaching", "app", "not_athlevo"].includes(b.purpose)) return bad("Choose whether the campaign is Athlevo's.");
    const last = (await metaState()).last, c = last && ((last.details && last.details.waiting) || []).find(x => x.campaign_key === b.campaign_key);
    if (!c) return [404, { error: "That campaign is no longer waiting." }];
    await rpc("athlevo_biz_decide_campaigns", { p_rows: [{ campaign_key: c.campaign_key, campaign: c.campaign, account_ref: c.account_ref, purpose: b.purpose }], p_actor: ctx.userId });
    await audit(ctx, "campaign_decisions", { decided: [{ campaign_key: c.campaign_key, purpose: b.purpose }] });
    return [200, { ok: true }];
  }
  async function opMeta() {
    const s = await metaState(), decided = new Set((await all("biz_ad_campaigns?select=id,campaign_key")).map(c => c.campaign_key));
    return [200, { ...s, waiting: ((s.last && s.last.details && s.last.details.waiting) || []).filter(c => !decided.has(c.campaign_key)) }];
  }
  return { extras, progress, GET: { review: opReview, retention: opRetention, targets: opTargets, meta: opMeta },
    POST: { review_answer: opAnswer, review_period: opPeriod, merge_clients: opMerge, whop_held: opHeld, targets_set: opSetTargets, meta_sync: opMetaSync, meta_decide: opMetaDecide } };
}
