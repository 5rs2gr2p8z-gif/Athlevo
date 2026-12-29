/*
 * Athlevo Business workspace — reading advertising spend from Meta.
 *
 * Read only: GET requests for the token's own permissions, the ad account's currency and time zone, the
 * daily results of its campaigns, and what the ads of a new campaign say. It is off until a key and META_ADS_ACCOUNT_IDS are set, and it refuses a
 * token that could change ads, so nothing here can ever create, edit or pause one.
 *
 * One ad account serves several businesses. Spend is recorded only for campaigns the founder confirmed as
 * Athlevo's or whose own ads say so (adSort.js); any other new campaign waits for a decision, and campaigns of
 * other businesses are never stored.
 */
import { addDays } from "./dates.js";
import { dailyRow } from "./adsDaily.js";
import { adFacts } from "./adSort.js";

const VERSION = "v26.0", MAX_PAGES = 40, PART_DAYS = 31, AT_ONCE = 4;
const FIELDS = "campaign_id,campaign_name,spend,impressions,clicks,inline_link_clicks,actions,action_values,date_start,date_stop";
const AD_FIELDS = "campaign_id,adset{name},creative{actor_id,title,body,object_url,link_url,call_to_action_type,object_story_id,effective_object_story_id,object_story_spec,asset_feed_spec}";
// Meta leaves archived ads out unless they are asked for, and past decisions rest on them.
const AD_STATES = JSON.stringify(["ACTIVE", "PAUSED", "CAMPAIGN_PAUSED", "ADSET_PAUSED", "PENDING_REVIEW", "IN_PROCESS", "WITH_ISSUES", "DISAPPROVED", "ARCHIVED"]);
const WRITES = new Set(["ads_management", "business_management", "pages_manage_ads", "catalog_management"]);

export function metaReportingConfig(env = process.env) {
  const accounts = String(env.META_ADS_ACCOUNT_IDS || "").split(",").map(s => s.trim().replace(/^act_/, "")).filter(s => /^\d{5,20}$/.test(s));
  // An ad account outside the business portfolio needs a key of its own: META_ADS_READ_TOKEN_<account id>.
  const tokens = Object.fromEntries(accounts.map(a => [a, String(env["META_ADS_READ_TOKEN_" + a] || env.META_ADS_READ_TOKEN || "").trim()]));
  return { tokens, version: /^v\d+\.\d+$/.test(env.META_GRAPH_VERSION || "") ? env.META_GRAPH_VERSION : VERSION, accounts };
}
export const metaReportingReady = env => { const c = metaReportingConfig(env); return c.accounts.length > 0 && c.accounts.every(a => c.tokens[a]); };

export function makeMetaReader(env = process.env, fetchImpl = globalThis.fetch) {
  const cfg = metaReportingConfig(env);
  async function get(account, path, params = {}) {
    const r = await fetchImpl(`https://graph.facebook.com/${cfg.version}/${path}?${new URLSearchParams(params)}`, { method: "GET", headers: { Authorization: "Bearer " + cfg.tokens[account], Accept: "application/json" }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw Object.assign(new Error("Meta answered " + r.status), { status: r.status });
    return r.json();
  }
  /** Throws unless the key can read ads and nothing more. */
  async function check(account) {
    const d = await get(account, "me/permissions");
    const has = (d && Array.isArray(d.data) ? d.data : []).filter(p => p.status === "granted").map(p => p.permission);
    if (!has.includes("ads_read")) throw Object.assign(new Error("no ads_read"), { reason: "The Meta key cannot read ads. It needs the ads_read permission." });
    if (has.some(p => WRITES.has(p))) throw Object.assign(new Error("can write"), { reason: "The Meta key can change ads or business settings. Replace it with one that has only ads_read." });
  }
  /** Every page of a list, or an error: never part of it. */
  async function every(account, path, params, read) {
    const out = [];
    let after = null;
    for (let i = 0; i < MAX_PAGES; i++) {
      const d = await get(account, path, { ...params, ...(after ? { after } : {}) });
      if (!d || !Array.isArray(d.data)) throw new Error("Meta's answer was not a list");
      out.push(...d.data.map(read));
      const next = d.paging && d.paging.next && d.paging.cursors && d.paging.cursors.after;
      if (!next) return out;
      after = next;
    }
    throw new Error("too many pages");
  }
  const month = (account, from, to) => every(account, `act_${account}/insights`, { level: "campaign", time_increment: "1", fields: FIELDS, time_range: JSON.stringify({ since: from, until: to }), limit: "500" }, dailyRow);
  return {
    accounts: cfg.accounts,
    /** What each ad of an account says and leads to. Call after `daily`, which checks the key. */
    ads: account => every(account, `act_${account}/ads`, { fields: AD_FIELDS, effective_status: AD_STATES, limit: "100" }, adFacts),
    /** What Meta reports per campaign and day of one account. Every page, or an error: never part of it. */
    async daily(account, from, to) {
      await check(account);
      const a = await get(account, "act_" + account, { fields: "currency,timezone_name" });
      if (!a || a.currency !== "PHP") throw Object.assign(new Error("currency"), { reason: "The Meta ad account is not in pesos." });
      const parts = [], rows = [];
      for (let d = from; d <= to; d = addDays(d, PART_DAYS)) parts.push([d, addDays(d, PART_DAYS - 1) < to ? addDays(d, PART_DAYS - 1) : to]);
      for (let i = 0; i < parts.length; i += AT_ONCE) for (const r of await Promise.all(parts.slice(i, i + AT_ONCE).map(p => month(account, p[0], p[1])))) rows.push(...r);
      return { rows, timezone: String(a.timezone_name || "").slice(0, 60) || null };
    }
  };
}
