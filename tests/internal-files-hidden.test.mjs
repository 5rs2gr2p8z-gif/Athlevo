/*
 * Athlevo: internal project files must not be published on athlevo.org.
 *
 * Vercel serves every deployed file that is not a function. Each tracked file must therefore be
 * known to be public, left out of the deployment (.vercelignore), or closed by a redirect
 * (vercel.json) when the functions need it. A new top-level file or folder fails here until
 * someone decides which one it is.
 *
 * Run: node tests/internal-files-hidden.test.mjs
 */
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, posix } from "node:path";
import { fileURLToPath } from "node:url";

process.chdir(dirname(dirname(fileURLToPath(import.meta.url))));
let fail = 0, pass = 0;
const t = (name, bad) => {
  if (!bad.length) { pass++; console.log(`PASS — ${name}`); }
  else { fail++; console.log(`FAIL — ${name}  [${bad.slice(0, 8).join(", ")}${bad.length > 8 ? `, +${bad.length - 8}` : ""}]`); }
};

const git = (...a) => execFileSync("git", a, { encoding: "utf8" }).split("\0").filter(Boolean);
const files = git("ls-files", "-z");
// git applies the .vercelignore rules itself, so there is no second pattern matcher to get wrong.
const ignored = new Set(git("ls-files", "-z", "-i", "-c", "--exclude-from=.vercelignore"));
const deployed = files.filter(f => !ignored.has(f));

const config = JSON.parse(readFileSync("vercel.json", "utf8"));
const closed = config.redirects.filter(r => r.destination === "/404" && !r.has && !r.missing)
  .map(r => new RegExp("^" + r.source.replace(/:\w+(\(.*\))/, "$1") + "$"));
const isClosed = f => closed.some(r => r.test("/" + f));

// What visitors' browsers are meant to load.
const PUBLIC = [
  /^(assets|athlevo-assets|js|legal|method-pages|store-pages)\//,
  /^[\w-]+\.(html|css|webmanifest)$/, /^sitemap[\w-]*\.xml$/, /^(robots\.txt|favicon\.ico|service-worker\.js)$/,
];
const isFunction = f => /^api\/.*\.js$/.test(f);
const isDotfile = f => f.startsWith(".");

t("every deployed file is public on purpose, a function, or closed",
  deployed.filter(f => !isFunction(f) && !isDotfile(f) && !isClosed(f) && !PUBLIC.some(r => r.test(f))));
t("server code, database files and documents are not reachable",
  files.filter(f => /^(lib|content|db|docs|scripts|security|migrations|tests)\//.test(f) && !ignored.has(f) && !isClosed(f)));
// Redirects see the address as typed, but Vercel decodes it before looking for a file, so
// /%6cib/... or /lib%2F... would slip past the names above. No real link encodes these characters.
const spellings = f => [f.replace(/^./, c => "%" + c.charCodeAt(0).toString(16)), "%2F" + f,
  f.replaceAll("/", "%2F"), f.replaceAll("/", "%2f"), f.replaceAll("/", "%5C"), f.replaceAll(".", "%2E")].filter(x => x !== f);
t("percent-encoded spellings of closed files are closed too",
  deployed.filter(isClosed).flatMap(spellings).filter(f => !isClosed(f)));
t("normally encoded public addresses still open",
  [...files.filter(f => PUBLIC.some(r => r.test(f))), "a b/caf\u00e9.png", "u/a@b"].map(f => f.split("/").map(encodeURIComponent).join("/")).filter(isClosed));
t("no page, script, style or image is closed by mistake",
  files.filter(f => PUBLIC.some(r => r.test(f)) && (ignored.has(f) || isClosed(f))));

// Everything a deployed function imports must still be deployed.
const seen = new Set(), missing = [], queue = deployed.filter(isFunction);
while (queue.length) {
  const f = queue.pop();
  if (seen.has(f)) continue;
  seen.add(f);
  for (const m of readFileSync(f, "utf8").matchAll(/(?:from|import|import\()\s*["'](\.[^"']+)["']/g)) {
    const target = posix.join(posix.dirname(f), m[1]);
    if (files.includes(target) && !ignored.has(target)) queue.push(target);
    else missing.push(`${f} -> ${m[1]}`);
  }
}
t(`all ${seen.size} server files the functions use are still deployed`, missing);
// Rewrites must still point at deployed pages.
t("every rewritten page is still deployed", config.rewrites.map(r => r.destination)
  .filter(d => /^\/[^:]*\.html$/.test(d) && !deployed.includes(d.slice(1))));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
