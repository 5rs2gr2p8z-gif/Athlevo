// A connected Sync Partner whose activities all arrived empty (no distance, no time) must not read
// as healthy: the card says so and offers a direct Strava connection.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const win = { console: { log() {} }, document: null };
new Function("window", readFileSync("./js/syncStatus.js", "utf8"))(win);
const S = win.AthlevoSyncStatus;
let n = 0; const t = (name, ok) => { assert.ok(ok, name); n++; console.log("PASS " + name); };

const empty = S.deriveState({ connected: true, count: 50, usable: 0 });
t("50 activities with no usable data is the 'empty' state", empty.key === "empty");
t("some usable data is still 'connected'", S.deriveState({ connected: true, count: 50, usable: 3 }).key === "connected");
t("callers that do not pass usable keep the old behaviour", S.deriveState({ connected: true, count: 5 }).key === "connected");
t("zero activities is still 'waiting'", S.deriveState({ connected: true, count: 0, usable: 0 }).key === "waiting");
t("a lost connection stays 'lost'", S.deriveState({ connected: true, status: "reconnect_required", count: 50, usable: 0 }).key === "lost");

const html = S.renderCardHTML(empty, Date.now());
t("the card explains the data is empty", /no workout data/i.test(html) && /arrived empty/i.test(html));
t("the card offers Connect Strava directly", /AthlevoSyncStatus\.action\('connectStrava'\)/.test(html));
t("the not-connected card also offers Strava", /connectStrava/.test(S.renderCardHTML(S.deriveState({ connected: false }), Date.now())));

let called = 0;
win.connectStrava = () => { called++; };
S.action("connectStrava");
t("the Strava action calls connectStrava()", called === 1);
console.log(n + " passed");
