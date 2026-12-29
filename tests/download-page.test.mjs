/*
 * athlevo.org/download: device detection, ways out of in-app browsers, routing, and the
 * service-worker rules that keep the installed app current and its offline copy correct.
 * Run: node tests/download-page.test.mjs
 */
import { readFileSync, existsSync } from "node:fs";

let pass = 0, fail = 0;
const t = (name, ok) => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} — ${name}`); };
const read = f => readFileSync(new URL("../" + f, import.meta.url), "utf8");

const scope = {};
new Function("window", read("js/downloadPage.js"))(scope);
const { detect, escapeUrl } = scope.AthlevoDownload;

const IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const AND = "Mozilla/5.0 (Linux; Android 14; SM-A546E Build/UP1A) AppleWebKit/537.36 (KHTML, like Gecko)";
const cases = [
  ["iPhone Safari", IOS + " Version/26.1 Mobile/15E148 Safari/604.1", 5, "ios", null, true],
  ["iPhone Chrome", IOS + " CriOS/143.0 Mobile/15E148 Safari/604.1", 5, "ios", null, false],
  ["iPad Safari (calls itself a Mac)", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.1 Safari/605.1.15", 5, "ios", null, true],
  ["iPhone Instagram", IOS + " Mobile/15E148 Instagram 382.0.0", 5, "ios", "Instagram", false],
  ["iPhone Messenger", IOS + " Mobile/15E148 [FBAN/MessengerForiOS;FBAV/520.0]", 5, "ios", "Messenger", false],
  ["iPhone Facebook", IOS + " Mobile/15E148 [FBAN/FBIOS;FBAV/520.0]", 5, "ios", "Facebook", false],
  ["Android Chrome", AND + " Chrome/143.0 Mobile Safari/537.36", 5, "android", null, false],
  ["Android Messenger", AND + " Version/4.0 Chrome/143.0 Mobile Safari/537.36 [FB_IAB/Orca-Android;FBAV/480.0]", 5, "android", "Messenger", false],
  ["Android Facebook", AND + " Version/4.0 Chrome/143.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/480.0]", 5, "android", "Facebook", false],
  ["Android Instagram", AND + " Version/4.0 Chrome/143.0 Mobile Safari/537.36 Instagram 380.0", 5, "android", "Instagram", false],
  ["Mac Safari", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.1 Safari/605.1.15", 0, "desktop", null, false],
  ["Windows Chrome", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/143.0 Safari/537.36", 0, "desktop", null, false]
];
for (const [name, ua, touch, platform, inApp, safari] of cases) {
  const d = detect(ua, touch);
  t(`${name} is recognised`, d.platform === platform && d.inApp === inApp && d.safari === safari);
}

const url = "https://athlevo.org/download";
t("Android in-app browsers are sent to Chrome, with a fallback when Chrome is missing",
  escapeUrl({ platform: "android", inApp: "Messenger" }, url) ===
  "intent://athlevo.org/download#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=https%3A%2F%2Fathlevo.org%2Fdownload;end");
t("iPhone Messenger is sent to Safari", escapeUrl({ platform: "ios", inApp: "Messenger" }, url) === "x-safari-https://athlevo.org/download");
t("iPhone Instagram uses Instagram's own way out", escapeUrl({ platform: "ios", inApp: "Instagram" }, url) === "instagram://extbrowser/?url=https%3A%2F%2Fathlevo.org%2Fdownload");

const html = read("download.html");
const vercel = JSON.parse(read("vercel.json"));
const manifest = JSON.parse(read("manifest.webmanifest"));
t("/download serves download.html", ["/download", "/download/"].every(s => vercel.rewrites.some(r => r.source === s && r.destination === "/download.html")));
t("the page installs the app itself: the app's manifest, opening inside its scope",
  /rel="manifest" href="\/manifest\.webmanifest"/.test(html) && manifest.start_url.startsWith("/?") && manifest.scope === "/" && manifest.id === "/");
t("Google Play is offered as the alternative", html.includes("https://play.google.com/store/apps/details?id=org.athlevo.app"));
t("the old direct Android file is not linked", !/\/download\/android|\.apk/.test(html));
t("every local file the page and manifest use exists",
  [...html.matchAll(/(?:src|href)="(\/(?:assets|js)\/[^"?]+|\/download\.css|\/manifest\.webmanifest)/g)].map(m => m[1])
    .concat(manifest.icons.map(i => i.src), manifest.screenshots.map(s => s.src))
    .every(p => existsSync(new URL(".." + p, import.meta.url))));

const worker = read("service-worker.js");
const shell = JSON.parse(worker.match(/const APP_SHELL_PATHS = (\[[\s\S]*?\]);/)[1]);
const served = vercel.rewrites.filter(r => r.destination === "/index.html").map(r => r.source);
t("the offline copy is saved only from addresses that serve the app", JSON.stringify([...shell].sort()) === JSON.stringify(["/", "/index.html", ...served].sort()));

const index = read("index.html");
t("an app left open looks for a new version when it comes back", /visibilitychange[\s\S]{0,400}registration\.update\(\)/.test(index));
t("an update never reloads over something the athlete is filling in", /if \(Date\.now\(\) - openedAt > 20000 \|\| athleteIsBusy\(\)\) \{ showUpdateBar\(\); return; \}/.test(index));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
