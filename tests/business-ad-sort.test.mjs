// Business: what a new Meta campaign is for, read from its own ads. No database, no network.
import assert from "node:assert/strict";
import { adFacts, sortCampaigns } from "../lib/server/business/adSort.js";
import { makeMetaReader } from "../lib/server/business/metaSync.js";
let passed = 0;
const test = async (n, f) => { await f(); passed++; console.log("  ok  " + n); };
const PAGE = "1000001", OTHER = "2000002";
let post = 0;
const ad = (campaign_id, body, { page = PAGE, button = "MESSAGE_PAGE", link, story, ...creative } = {}) => adFacts({ campaign_id, creative: { effective_object_story_id: story || `${page}_${++post}`, body, call_to_action_type: button, ...(link ? { object_url: link } : {}), ...creative } });
const DECIDED = [{ campaign_key: "id1", purpose: "coaching" }, { campaign_key: "id2", purpose: "app" }, { campaign_key: "id3", purpose: "not_athlevo" }];
const known = [ad("1", "Coaching for busy runners. Message to join", { story: PAGE + "_a1" }), ad("2", "Random Training vs Athlevo. See the difference a plan makes", { story: PAGE + "_900" }), ad("3", "Acrylic glass painting", { page: OTHER })];
const sort = (...ads) => { const r = sortCampaigns([...known, ...ads], [{ campaign_key: "id9" }], DECIDED).get("id9"); return r ? r.purpose : null; };

await test("an ad that offers coaching and opens a chat, or leads to a coaching page, is coaching", () => {
  assert.equal(sort(ad("9", "Personalized coaching for your first marathon. Send us a message")), "coaching");
  assert.equal(sort(ad("9", "4 weeks. 5 kg lighter. A structured plan. Want the same system? Send us a message")), "coaching");
  assert.equal(sort(ad("9", "Run with a coach", { button: "SIGN_UP", link: "https://athlevo.org/join?utm_source=fb" })), "coaching");
  assert.equal(sort(ad("9", "Work with a coach. 7 days free", { button: "LEARN_MORE", link: "https://www.athlevo.org/trial" })), "coaching");
});
await test("app ads from the same page, and ads without a clear offer or address, wait for the founder", () => {
  assert.equal(sort(ad("9", "Adaptive AI Endurance Coach. Build your plan at athlevo.org", { button: "LEARN_MORE", link: "https://athlevo.org/" })), null);
  assert.equal(sort(ad("9", "Athlevo AI is an AI coach")), null);
  assert.equal(sort(ad("9", "Coaching in one app")), null);
  assert.equal(sort(ad("9", "Your coach", { button: "INSTALL_MOBILE_APP", link: "https://play.google.com/store/apps/details?id=org.athlevo.app" })), null);
  assert.equal(sort(ad("9", "Congratulations to our finishers!")), null);
  assert.equal(sort(ad("9", "Personalized coaching", { button: "LEARN_MORE" })), null, "leads nowhere known");
  assert.equal(sort(ad("9", "Personalized coaching", { link: "https://athlevo.org.example.com/join" })), null, "a look-alike address");
  assert.equal(sort(ad("9", "Personalized coaching", { page: "555" })), null, "a page nobody has decided on");
});
await test("a campaign or ad set named after the app waits, whatever the ad says", () => {
  const coach = (campaign, set) => sortCampaigns([...known, { ...ad("9", "Your coach. Send us a message"), set }], [{ campaign_key: "id9", campaign }], DECIDED).size;
  assert.deepEqual([coach("Messages, Test 1", "Runners"), coach("Athlevo AI, Messages, Test 1", "Runners"), coach("Messages", "App_Installs"), coach("Maintenance runners", "")], [1, 0, 0, 1]);
  assert.equal(adFacts({ campaign_id: "9", adset: { name: "App" } }).set, "App");
});
await test("every ad of the campaign has to agree", () => {
  assert.equal(sort(ad("9", "Personalized coaching"), ad("9", "Join our coaching")), "coaching");
  assert.equal(sort(ad("9", "Personalized coaching"), ad("9", "Get the app")), null);
  assert.equal(sort(ad("9", "Personalized coaching"), ad("9", "Glass painting", { page: OTHER })), null);
  assert.equal(sort(), null, "no ad could be read");
});
await test("the same ad gets the answer the founder gave before, and another business's page is left out", () => {
  assert.equal(sort(ad("9", "", { story: PAGE + "_900" })), "app"); assert.equal(sort(ad("9", "Random training vs ATHLEVO: see the difference a plan makes!")), "app");
  assert.equal(sort(ad("9", "New glass painting class. Message us", { page: OTHER })), "not_athlevo");
  // The founder marked one ad two ways: no precedent to follow.
  const twice = ad("1", "", { story: PAGE + "_900" }); assert.equal(sort(twice, ad("9", "", { story: PAGE + "_900" })), null);
});
await test("a decided campaign is never answered again", () => {
  assert.equal(sortCampaigns([...known, ad("2", "Personalized coaching")], [{ campaign_key: "id2" }], DECIDED).size, 0);
});
await test("texts, buttons and addresses are found wherever Meta puts them", () => {
  const a = adFacts({ campaign_id: "9", creative: { object_story_spec: { page_id: PAGE, link_data: { message: "Coaching", link: "https://athlevo.org/join", call_to_action: { type: "SIGN_UP", value: { link: "https://athlevo.org/join" } }, child_attachments: [{ name: "A coach", link: "https://play.google.com/store" }] } } } });
  assert.deepEqual([a.page, a.buttons, a.links], [PAGE, ["SIGN_UP"], ["https://athlevo.org/join", "https://play.google.com/store"]]);
  const b = adFacts({ campaign_id: "9", creative: { effective_object_story_id: PAGE + "_5", asset_feed_spec: { bodies: [{ text: "Coaching" }], call_to_action_types: ["MESSAGE_PAGE"], link_urls: [{ website_url: "https://m.me/athlevo" }] } } });
  assert.deepEqual([b.text, b.buttons, b.links], ["Coaching", ["MESSAGE_PAGE"], ["https://m.me/athlevo"]]);
  assert.equal(adFacts({ campaign_id: "9" }).page, null);
});
await test("all pages of the ads are read with GET, and a broken answer is an error, not a part", async () => {
  const asked = [], pagesOf = list => async (url, o) => { asked.push([o.method, new URL(url)]); return new Response(JSON.stringify(list[asked.length - 1])); };
  const env = { META_ADS_ACCOUNT_IDS: "1234567", META_ADS_READ_TOKEN: "secret" };
  const got = await makeMetaReader(env, pagesOf([{ data: [{ campaign_id: "1", creative: {} }], paging: { next: "x", cursors: { after: "c2" } } }, { data: [{ campaign_id: "2", creative: {} }] }])).ads("1234567");
  assert.deepEqual(got.map(a => a.campaign_key), ["id1", "id2"]); assert.ok(asked.every(([m, u]) => m === "GET" && u.pathname.endsWith("/act_1234567/ads") && !u.search.includes("secret"))); assert.equal(asked[1][1].searchParams.get("after"), "c2");
  asked.length = 0; await assert.rejects(makeMetaReader(env, pagesOf([{ error: {} }])).ads("1234567"));
});
console.log("business-ad-sort: " + passed + " passed");
