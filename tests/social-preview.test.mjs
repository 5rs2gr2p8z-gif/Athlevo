/* Every public page carries the current share image, readable without JavaScript or sign-in. */
import { readFileSync, readdirSync } from "node:fs";
import { SOCIAL_IMAGE } from "../scripts/social-preview.mjs";
const root = new URL("../", import.meta.url);
let failed = 0;
function t(name, ok) { console.log((ok ? "PASS " : "FAIL ") + name); if (!ok) failed++; }
const pages = ["index.html", "store.html", "store-pages/athlevo-coaching.html", "webinar.html", "virtual-run.html", "method-pages/lessons.html",
  ...readdirSync(new URL("method-pages/lessons/", root)).filter((f) => f.endsWith(".html")).map((f) => "method-pages/lessons/" + f)];
const one = (html, key) => {
  const all = [...html.matchAll(new RegExp('<meta (?:property|name)="' + key + '" content="([^"]*)">', "g"))];
  return all.length === 1 ? all[0][1] : null;
};
for (const page of pages) {
  const html = readFileSync(new URL(page, root), "utf8");
  const head = html.slice(0, html.indexOf("</head>"));
  t(page + ": share image", one(head, "og:image") === SOCIAL_IMAGE.url && one(head, "twitter:image") === SOCIAL_IMAGE.url &&
    one(head, "og:image:width") === "1200" && one(head, "og:image:height") === "630");
  t(page + ": large card with matching text", one(head, "twitter:card") === "summary_large_image" && !!one(head, "og:title") &&
    one(head, "twitter:title") === one(head, "og:title") && one(head, "twitter:description") === one(head, "og:description"));
  t(page + ": no AI branding in the preview", ![one(head, "og:title"), one(head, "og:description")].some((v) => /\bAI\b/.test(v)));
}
const home = readFileSync(new URL("index.html", root), "utf8");
t("the home page's search description and company description carry no AI branding",
  !/\bAI\b/.test(one(home, "description")) && !/\bAI\b/.test(home.match(/"@type": "Organization"[\s\S]*?"description": "([^"]*)"/)[1]));
const jpg = readFileSync(new URL("." + new URL(SOCIAL_IMAGE.url).pathname, root));
let at = 2, size = null;
while (at < jpg.length && !size) {
  const marker = jpg[at + 1];
  if (marker >= 0xc0 && marker <= 0xc2) size = [jpg.readUInt16BE(at + 7), jpg.readUInt16BE(at + 5)];
  at += 2 + jpg.readUInt16BE(at + 2);
}
t("the image file is a 1200 x 630 JPEG under 300 KB", size && size[0] === 1200 && size[1] === 630 && jpg.length < 300 * 1024);
if (failed) process.exit(1);
