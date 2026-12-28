#!/usr/bin/env node
/*
 * The Google Play app as a "live shell".
 *
 * The app opens https://athlevo.org inside the native shell instead of carrying
 * its own copy of the website. A website release therefore reaches Android on
 * the next open, and a Play update is only needed when native parts change
 * (icon, permissions, plugins, Capacitor, target SDK).
 *
 * The package holds one page, native-shell/offline.html, for when the site
 * can't be reached. iOS and `npm run android:qa` still use the bundled build
 * (scripts/build-native-web.mjs).
 *
 *   node scripts/android-live-shell.mjs build    write the shell files to dist/
 *   node scripts/android-live-shell.mjs config   after `cap sync android`: point the app at the site
 *   node scripts/android-live-shell.mjs check    release gate, run before Gradle
 *
 * TEST BUILDS ONLY: ATHLEVO_SHELL_TEST_ORIGIN=https://athlevo-staging….vercel.app
 * makes `config` use that origin. `check` always refuses such a build.
 */
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const LIVE_ORIGIN = "https://athlevo.org";
const TEST_ORIGIN = /^https:\/\/athlevo-staging(?:-[a-z0-9-]+)?\.vercel\.app$/;
const ICON = "assets/athlevo-ae-icon.png";
const SHELL_FILES = ["athlevo-icon.png", "index.html", "offline.html"];
const CAPACITOR_FILES = new Set(["cordova.js", "cordova_plugins.js"]);

const args = process.argv.slice(2);
const rootArg = args.indexOf("--root");
const root = rootArg >= 0 ? resolve(args[rootArg + 1]) : resolve(dirname(fileURLToPath(import.meta.url)), "..");
const assets = join(root, "android", "app", "src", "main", "assets");
const configPath = join(assets, "capacitor.config.json");
const offlinePage = join(root, "native-shell", "offline.html");

function shellConfig(origin) {
  return {
    server: {
      url: origin,
      // The offline page is served from the packaged files under the same address,
      // so it keeps the native bridge and the athlete's sign-in.
      hostname: new URL(origin).hostname,
      androidScheme: "https",
      errorPath: "offline.html"
    },
    // The page hides the splash when it is ready; 8 seconds is the limit on a slow connection.
    splash: { launchAutoHide: true, launchShowDuration: 8000 }
  };
}

async function build() {
  const dist = join(root, "dist");
  await rm(dist, { recursive: true, force: true });
  await mkdir(dist, { recursive: true });
  await copyFile(offlinePage, join(dist, "offline.html"));
  await copyFile(offlinePage, join(dist, "index.html")); // Capacitor requires an index.html
  await copyFile(join(root, ICON), join(dist, "athlevo-icon.png"));
  console.log("Android live shell written to dist/.");
}

async function config() {
  const test = String(process.env.ATHLEVO_SHELL_TEST_ORIGIN || "").trim().replace(/\/+$/, "");
  if (test && !TEST_ORIGIN.test(test)) throw new Error("ATHLEVO_SHELL_TEST_ORIGIN must be an https://athlevo-staging….vercel.app address.");
  const wanted = shellConfig(test || LIVE_ORIGIN);
  const current = JSON.parse(await readFile(configPath, "utf8"));
  current.server = wanted.server;
  current.plugins = current.plugins || {};
  current.plugins.SplashScreen = { ...current.plugins.SplashScreen, ...wanted.splash };
  await writeFile(configPath, JSON.stringify(current, null, 2) + "\n");
  console.log(`Android app opens ${wanted.server.url}${test ? "  (TEST BUILD, never upload)" : ""}`);
}

async function check() {
  const problems = [];
  const read = async path => { try { return await readFile(path); } catch { return null; } };
  const raw = await read(configPath);
  if (!raw) problems.push("android/app/src/main/assets/capacitor.config.json is missing");
  else {
    const synced = JSON.parse(raw);
    const source = JSON.parse(await readFile(join(root, "capacitor.config.json"), "utf8"));
    const wanted = shellConfig(LIVE_ORIGIN);
    if (synced.appId !== source.appId) problems.push(`appId is ${synced.appId}, not ${source.appId}`);
    if (JSON.stringify(synced.server) !== JSON.stringify(wanted.server)) {
      problems.push(`the app does not open ${LIVE_ORIGIN}: ${JSON.stringify(synced.server)}`);
    }
    const splash = (synced.plugins && synced.plugins.SplashScreen) || {};
    for (const [key, value] of Object.entries(wanted.splash)) {
      if (splash[key] !== value) problems.push(`SplashScreen.${key} is ${splash[key]}, not ${value}`);
    }
  }
  const page = await readFile(offlinePage);
  for (const name of ["index.html", "offline.html"]) {
    const packaged = await read(join(assets, "public", name));
    if (!packaged || !packaged.equals(page)) problems.push(`packaged ${name} is missing or out of date`);
  }
  let packagedFiles = [];
  try { packagedFiles = await readdir(join(assets, "public")); } catch { /* reported above */ }
  for (const name of SHELL_FILES) if (!packagedFiles.includes(name)) problems.push(`packaged ${name} is missing`);
  for (const name of packagedFiles) {
    if (!SHELL_FILES.includes(name) && !CAPACITOR_FILES.has(name)) problems.push(`unexpected packaged file: ${name} (an old bundled copy of the site?)`);
  }
  if (problems.length) {
    console.error("✗ Android app is not release-ready:\n  - " + [...new Set(problems)].join("\n  - ") + "\n\nFix: npm run android:prepare");
    process.exit(1);
  }
  console.log(`✓ Android app opens ${LIVE_ORIGIN} and carries only its offline page.`);
}

const command = { build, config, check }[args[0]];
if (!command) {
  console.error("usage: android-live-shell.mjs build|config|check");
  process.exit(1);
}
await command();
