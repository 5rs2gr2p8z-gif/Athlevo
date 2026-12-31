/*
 * Athlevo Business workspace — what a new advertising campaign is for, read from its own ads. Pure functions.
 *
 * The founder's rule: a campaign whose ads promote the paid coaching is a coaching cost. The page alone never
 * decides, because app ads run from the same page. Anything unclear or mixed gets no answer and waits in Review.
 */
const COACHING = /\bcoach(es|ing|ed)?\b|\bstructured (plan|guidance)\b/i;
const APP = /\bai\b|\bapps?\b|\bgoogle play\b|\bplay store\b|\badaptive\b/i;
const APP_LINK = /(^|\.)(play\.google\.com|apps\.apple\.com|itunes\.apple\.com)$/i;
const CHAT = /MESSAGE|CHAT|MESSENGER/;
const CHAT_LINK = /(^|\.)(m\.me|wa\.me|ig\.me)$/i;
const COACHING_PATH = /^\/(join|trial)(\.html)?\/?$/i;

const list = v => Array.isArray(v) ? v : [];
const plain = s => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const urlOf = s => { try { return new URL(String(s)); } catch { return null; } };

/** One ad as Meta describes it, reduced to what the decision needs. */
export function adFacts(ad) {
  const c = ad && ad.creative || {}, spec = c.object_story_spec || {}, feed = c.asset_feed_spec || {};
  const parts = [spec.link_data, spec.video_data, spec.photo_data, spec.template_data, spec.text_data].filter(Boolean);
  const cards = parts.flatMap(p => list(p.child_attachments));
  const calls = [...parts, ...cards].map(p => p.call_to_action).filter(Boolean);
  const post = String(c.effective_object_story_id || c.object_story_id || "");
  const text = [c.title, c.body, ...parts.flatMap(p => [p.message, p.name, p.title, p.description, p.link_description, p.caption]), ...cards.flatMap(p => [p.name, p.description]),
    ...[feed.bodies, feed.titles, feed.descriptions].flatMap(l => list(l).map(x => x && x.text))].filter(x => typeof x === "string" && x.trim());
  return {
    campaign_key: "id" + (ad && ad.campaign_id), set: String(ad && ad.adset && ad.adset.name || ""), page: String(spec.page_id || (/^(\d+)_\d+$/.exec(post) || [])[1] || c.actor_id || "") || null, post: post || null, text: [...new Set(text)].join("\n"),
    buttons: [...new Set([c.call_to_action_type, ...calls.map(x => x.type), ...list(feed.call_to_action_types)].filter(Boolean).map(String))],
    links: [...new Set([c.object_url, c.link_url, ...[...parts, ...cards].map(p => p.link), ...calls.map(x => x.value && x.value.link), ...list(feed.link_urls).map(x => x && x.website_url)].filter(Boolean).map(String))]
  };
}

/** "coaching" only when the ad offers coaching and leads to a chat with Athlevo or to its coaching pages. */
function sellsCoaching(ad, campaign) {
  // A picture can sell the app while the text does not say so: the names given in Ads Manager count too.
  if (!COACHING.test(ad.text) || [ad.text, ad.set, campaign].some(x => APP.test(String(x || "").replace(/_/g, " ")))) return false;
  const links = ad.links.map(urlOf);
  // Every address it leads to must be a chat, the page itself or a coaching page. One that cannot be read decides nothing.
  const leads = links.map(u => !u ? "?" : APP_LINK.test(u.hostname) ? "app" : CHAT_LINK.test(u.hostname) || /messenger_doc/.test(u.pathname) ? "chat" : /(^|\.)athlevo\.org$/i.test(u.hostname) ? COACHING_PATH.test(u.pathname) ? "coaching" : "?"
    : /(^|\.)(facebook|instagram)\.com$/i.test(u.hostname) ? "page" : "?");
  if (leads.includes("?") || leads.includes("app")) return false;
  return leads.includes("coaching") || leads.includes("chat") || ad.buttons.some(b => CHAT.test(b));
}

/**
 * @param ads      every ad of the account, as adFacts
 * @param waiting  campaigns without a decision: [{ campaign_key, campaign }]
 * @param decided  campaigns the founder decided: [{ campaign_key, purpose }]. Automatic answers teach nothing.
 * @returns Map of campaign_key to { purpose, why }, only for campaigns that are clear
 */
export function sortCampaigns(ads, waiting, decided) {
  const purpose = new Map(decided.map(c => [c.campaign_key, c.purpose])), pages = new Map(), before = new Map(), out = new Map();
  const note = (map, key, value) => { if (key) map.set(key, (map.get(key) || new Set()).add(value)); };
  const same = a => [a.post && "post:" + a.post, a.page && plain(a.text).length >= 40 && `text:${a.page}:${plain(a.text)}`].filter(Boolean);
  for (const a of ads) { const p = purpose.get(a.campaign_key); if (!p) continue; note(pages, a.page, p); for (const k of same(a)) note(before, k, p); }
  const ours = page => { const p = pages.get(page); return !!p && !p.has("not_athlevo"); }, others = page => { const p = pages.get(page); return !!p && p.size === 1 && p.has("not_athlevo"); };
  for (const { campaign_key, campaign } of waiting) {
    const mine = ads.filter(a => a.campaign_key === campaign_key);
    if (!mine.length || purpose.has(campaign_key)) continue;
    const answers = mine.map(a => {
      const known = new Set(same(a).flatMap(k => [...(before.get(k) || [])]));
      if (known.size) return known.size === 1 ? { purpose: [...known][0], why: "same ad as a campaign you decided" } : null;
      if (others(a.page)) return { purpose: "not_athlevo", why: "runs from another business's page" };
      return ours(a.page) && sellsCoaching(a, campaign) ? { purpose: "coaching", why: "offers coaching and leads to a chat or a coaching page" } : null;
    });
    if (answers.every(Boolean) && new Set(answers.map(x => x.purpose)).size === 1) out.set(campaign_key, { purpose: answers[0].purpose, why: [...new Set(answers.map(x => x.why))].join("; ") });
  }
  return out;
}
