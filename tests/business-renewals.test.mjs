// The renewal dashboard: one group per client, nobody called lost, drafts that are never sent. No database, no network.
import assert from "node:assert/strict";
import { buildRenewalBoard, renewalDraft, GROUPS } from "../lib/server/business/renewalBoard.js";
import { readFileSync } from "node:fs";
let n = 0; const test = (name, fn) => { fn(); n++; console.log("  ok  " + name); };
const today = "2027-01-02", IAN = "c-ian", DEAN = "c-dean";
let id = 0; const per = (key, from, to, x = {}) => ({ id: "p" + (++id), client_key: key, client_name: x.name || key.slice(2) + " Cruz", period_start: from, period_end: to, billing_period: "monthly", price_cents: 199900, is_trial: false, status: "active", renewal_status: null, origin: "import", ...x });
const periods = [
  per("n:ana", "2026-11-28", "2026-12-27"), per("n:ana", "2026-10-29", "2026-11-27"),
  per("n:old", "2026-08-01", "2026-08-30"), per("n:long", "2026-10-01", "2026-10-30"),
  per("a:soon", "2026-12-09", "2027-01-08", { origin: "enrollment" }), per("a:card", "2026-12-07", "2027-01-06", { origin: "enrollment" }), per("a:late", "2026-12-02", "2027-01-01", { origin: "enrollment" }),
  per("a:again", "2026-11-25", "2026-12-25"), per("a:again", "2026-12-26", "2027-01-25", { origin: "enrollment" }),
  per("a:early", "2026-12-05", "2027-01-04"), per("a:early", "2027-01-05", "2027-02-04"),
  per("a:far", "2026-12-20", "2027-03-20", { billing_period: "quarterly" }), per("n:no", "2026-12-01", "2026-12-30", { renewal_status: "not_renewing" }), per("n:rest", "2026-12-01", "2026-12-30", { status: "paused" }),
  per("a:try", "2026-12-20", "2026-12-27", { is_trial: true, price_cents: 0 }), per("n:website customer", "2026-12-01", "2026-12-30"), per("n:bye", "2026-12-01", "2026-12-28"), per("a:hurt", "2026-12-01", "2026-12-29")];
const subscriptions = [{ athlete_id: "card", status: "active", created_at: "2026-12-07T01:00:00Z", first_paid_at: "2026-12-07T01:00:00Z", price_cents: 199900, billing_period: "monthly", current_period_end: "2027-01-06T01:00:00Z" }, { athlete_id: "late", status: "past_due", created_at: "2026-12-02T01:00:00Z", first_paid_at: "2026-12-02T01:00:00Z", price_cents: 199900, billing_period: "monthly", current_period_end: "2027-01-01T01:00:00Z" }];
const as = (a, c, on = "2026-12-01") => ({ id: "s-" + a, athlete_id: a, coach_id: c, status: "active", assigned_at: on + "T01:00:00Z" });
const bye = periods.find(p => p.client_key === "n:bye").id, ana = periods.find(p => p.client_key === "n:ana").id;
const board = over => buildRenewalBoard({ periods, events: [], subscriptions, assignments: [as("soon", IAN), as("again", DEAN), as("card", DEAN), as("hurt", DEAN), as("early", DEAN)], placedIds: new Set(), names: new Map([[IAN, "Coach Ian"], [DEAN, "Dean"]]), coachIds: [IAN, DEAN], leaving: new Set(["leaving:" + bye]), contacted: new Map([["contact:" + ana, "2027-01-01"]]), pain: new Set(["a:hurt"]), today, ...over });
const b = board(), inGroup = g => b.groups[g].map(r => r.client_key).sort();

test("every client is in exactly one group", () => {
  assert.deepEqual(inGroup("expired"), ["a:hurt", "a:late", "n:ana", "n:long"]); assert.deepEqual(inGroup("expiring"), ["a:soon"]); assert.deepEqual(inGroup("automatic"), ["a:card"]);
  assert.deepEqual(inGroup("renewed"), ["a:again", "a:early"]); assert.deepEqual(inGroup("later"), ["a:far"]); assert.deepEqual(inGroup("decided"), ["n:bye", "n:no", "n:rest"]);
  const all = GROUPS.flatMap(g => inGroup(g)); assert.equal(new Set(all).size, all.length);
  assert.equal(b.older, 1, "ended long ago: counted, not listed"); assert.ok(!all.includes("a:try") && !all.includes("n:website customer"), "a trial and a nameless payment are nobody's renewal");
});
test("an unrecorded renewal is never called a lost client", () => {
  const page = readFileSync("js/coachStudioDesk.js", "utf8"), part = page.slice(page.indexOf("/* ── Renewals ── */"), page.indexOf("async function retention"));
  assert.match(part, /does not mean they left/); assert.doesNotMatch(part, /churn|lost/i);
  assert.equal(b.groups.expired.find(r => r.client_key === "n:ana").contacted_on, "2027-01-01"); assert.equal(b.groups.expired.find(r => r.client_key === "n:ana").plans, 2);
});
test("drafts are personal, name no price, and ask before assuming", () => {
  const a = b.groups.expired.find(r => r.client_key === "n:ana").draft; assert.match(a, /^Hi Ana! Your coaching period ended on December 27\. Thank you for staying with us\./); assert.match(a, /already paid/);
  assert.match(b.groups.expired.find(r => r.client_key === "n:long").draft, /It has been a while/); assert.match(b.groups.expiring[0].draft, /ends on January 8/);
  assert.match(b.groups.expired.find(r => r.client_key === "a:late").draft, /card payment/); assert.equal(b.groups.expired.find(r => r.client_key === "a:hurt").draft, null, "pain first");
  for (const g of ["automatic", "renewed", "later", "decided"]) for (const r of b.groups[g]) assert.equal(r.draft, null);
  for (const g of GROUPS) for (const r of b.groups[g]) assert.doesNotMatch(r.draft || "", /₱|\d,\d{3}|undefined|null/);
  assert.match(renewalDraft({ group: "expiring", name: "MARIA", ends: "2027-01-03", days: 1, plans: 1, billing_period: "quarterly" }), /^Hi Maria! Your three months of coaching end tomorrow\./); assert.match(renewalDraft({ group: "expired", name: "@run99", ends: "2027-01-01", days: -1, plans: 1 }), /^Hi! /);
});
test("coaches: counts add up, and clients without a coach on record are credited to nobody", () => {
  const of = c => b.by_coach.find(x => x.coach_id === c);
  assert.equal(of(IAN).expiring, 1); assert.equal(of(DEAN).automatic, 1); assert.equal(of(null).expired, 3, "two without an account and one never assigned");
  for (const g of GROUPS) assert.equal(b.by_coach.reduce((s, c) => s + c[g], 0), b.total[g], g);
  const moved = board({ assignments: [{ ...as("soon", DEAN), id: "s1", status: "ended", ended_at: "2026-12-20T00:00:00Z" }, { ...as("soon", IAN, "2026-12-20"), id: "s2" }] });
  assert.equal(moved.groups.expiring[0].coach_name, "Coach Ian");
});
console.log(n + " passed");
