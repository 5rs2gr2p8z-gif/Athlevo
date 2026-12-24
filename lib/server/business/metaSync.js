/*
 * Athlevo Business workspace — reading advertising spend from Meta.
 *
 * Read only: GET requests for the token's own permissions, the ad account's currency and the daily spend
 * of its campaigns. It is off until META_ADS_READ_TOKEN and META_ADS_ACCOUNT_IDS are set, and it refuses a
 * token that could change ads, so nothing here can ever create, edit or pause one.
 *
 * One ad account serves several businesses. Spend is recorded only for campaigns the founder confirmed as
 * Athlevo's; a new campaign waits for a decision, and campaigns of other businesses are never stored.
 */
const VERSION = "v26.0", MAX_PAGES = 40;
const WRITES = new Set(["ads_management", "business_management", "pages_manage_ads", "catalog_management"]);

export function metaReportingConfig(env = process.env) {
  return { token: String(env.META_ADS_READ_TOKEN || "").trim(), version: /^v\d+\.\d+$/.test(env.META_GRAPH_VERSION || "") ? env.META_GRAPH_VERSION : VERSION,
    accounts: String(env.META_ADS_ACCOUNT_IDS || "").split(",").map(s => s.trim().replace(/^act_/, "")).filter(s => /^\d{5,20}$/.test(s)) };
}
export const metaReportingReady = env => { const c = metaReportingConfig(env); return Boolean(c.token && c.accounts.length); };

export function makeMetaReader(env = process.env, fetchImpl = globalThis.fetch) {
  const cfg = metaReportingConfig(env);
  async function get(path, params = {}) {
    const r = await fetchImpl(`https://graph.facebook.com/${cfg.version}/${path}?${new URLSearchParams(params)}`, { method: "GET", headers: { Authorization: "Bearer " + cfg.token, Accept: "application/json" } });
    if (!r.ok) throw Object.assign(new Error("Meta answered " + r.status), { status: r.status });
    return r.json();
  }
  return {
    accounts: cfg.accounts,
    /** Throws unless the token can read ads and nothing more. */
    async check() {
      const d = await get("me/permissions");
      const has = (d && Array.isArray(d.data) ? d.data : []).filter(p => p.status === "granted").map(p => p.permission);
      if (!has.includes("ads_read")) throw Object.assign(new Error("no ads_read"), { reason: "The Meta key cannot read ads. It needs the ads_read permission." });
      if (has.some(p => WRITES.has(p))) throw Object.assign(new Error("can write"), { reason: "The Meta key can change ads or business settings. Replace it with one that has only ads_read." });
    },
    /** Spend per campaign per day of one account, in pesos. Every page, or an error: never part of it. */
    async spend(account, from, to) {
      const a = await get("act_" + account, { fields: "currency" });
      if (!a || a.currency !== "PHP") throw Object.assign(new Error("currency"), { reason: "The Meta ad account is not in pesos." });
      const out = [];
      let after = null;
      for (let i = 0; i < MAX_PAGES; i++) {
        const d = await get(`act_${account}/insights`, { level: "campaign", time_increment: "1", fields: "campaign_id,campaign_name,spend,date_start,date_stop", time_range: JSON.stringify({ since: from, until: to }), limit: "500", ...(after ? { after } : {}) });
        if (!d || !Array.isArray(d.data)) throw new Error("Meta's answer was not a list");
        for (const x of d.data) out.push({ date: x.date_start, date_to: x.date_stop, campaign: x.campaign_name, campaign_id: String(x.campaign_id || ""), account, amount: String(x.spend), currency: "PHP", platform: "meta" });
        const next = d.paging && d.paging.next && d.paging.cursors && d.paging.cursors.after;
        if (!next) return out;
        after = next;
      }
      throw new Error("too many pages");
    }
  };
}
