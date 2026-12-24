/* Athlete app: the red unread badge on the Coach tab (count, refresh, clears when read). */
import { readFileSync } from "node:fs";

let passed = 0, failed = 0;
const test = (name, condition) => {
  if (condition) { passed += 1; console.log(`PASS — ${name}`); }
  else { failed += 1; console.log(`FAIL — ${name}`); }
};

const js = readFileSync("./js/athleteMode.js", "utf8");
const html = readFileSync("./index.html", "utf8");

test("the badge shows the number of unread messages, capped at 9+",
  /setAttribute\("data-unread", _unreadCount > 9 \? "9\+" : String\(_unreadCount\)\)/.test(js));
test("the number is removed when nothing is unread", /else tab\.removeAttribute\("data-unread"\)/.test(js));
test("the badge CSS draws the count in a red bubble",
  /#tabbar \.tab\.has-unread::after\{content:attr\(data-unread\);[^}]*background:#e0262f;[^}]*color:#fff/.test(html));
test("an inactive Coach tab does not fade the badge (only its icon and label)",
  html.includes("#tabbar .tab.has-unread:not(.on){opacity:1}") &&
  html.includes("#tabbar .tab.has-unread:not(.on) svg,#tabbar .tab.has-unread:not(.on) span{opacity:.58}"));
test("the count is checked every 30 seconds", /UNREAD_POLL_MS = 30000/.test(js) && /setInterval\(peekUnread, UNREAD_POLL_MS\)/.test(js));
test("the count is checked again when the athlete returns to the app",
  /addEventListener\("visibilitychange", recheck\)/.test(js) && /addEventListener\("focus", recheck\)/.test(js));
test("opening the conversation clears the badge", /setUnreadBadge\(0\); \/\/ loading the thread marks the coach's messages read/.test(js));
test("the peek asks the server without marking messages read", js.includes('"/api/providers?action=athlete_messages&peek=1"'));

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
