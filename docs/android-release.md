# Android (Google Play) release workflow

The Play app is a **live shell**: it opens https://athlevo.org inside the native app. It does not
carry a copy of the website. Merging to `main` updates the website *and* the Android app.

- **Cold start:** the newest page is always fetched first.
- **App left in memory:** when it returns after 30+ minutes it checks for a new service worker and
  reloads if there is one. So bump `CACHE_VERSION` in `service-worker.js` with every release, as today.
- **No connection:** the saved copy opens. On a first start with no copy, `native-shell/offline.html`
  shows with a retry button.
- **Undoing a bad website release** undoes it in the Android app too. No Play step.

## When is a Play update needed?

Only when something native changes: icon, app name, permissions, a Capacitor plugin or version,
`native-shell/`, or Google's yearly target-SDK deadline. Everything in `index.html`, `js/`, `assets/`
and `api/` ships with the website.

## What website changes must respect

- Native-only behaviour is behind `AthlevoRuntime.isNative()`. `isLiveShell()` is true only in the Play app.
- No checkout inside the store app. `/trial`, `/join`, `/subscription`, the programs site and staff pages
  open in the browser (`WEB_ONLY_PATH` in `js/runtimeEnvironment.js`), and the coaching offer screen is
  hidden (`js/coachingPaywall.js`). Add any new payment page to that list.
- A plugin added to the app later is missing on older installs. Check `Capacitor.Plugins.X` before use.

## Making a Play update

1. Raise `versionCode` (always) and `versionName` in `android/app/build.gradle`, and the same two values
   in `distribution/android-release.json`.
2. On the Mac with `android/keystore.properties`: `npm ci && npm run android:bundle`. It writes the shell,
   syncs, runs the release gate (`scripts/android-live-shell.mjs check`) and builds the signed
   `android/app/build/outputs/bundle/release/app-release.aab`.
   The gate refuses a staging build, an old bundled copy, or an app that doesn't open athlevo.org.
3. Play Console → Production → upload the `.aab` → Save → Publishing overview → **Send for review** (Dean).

## Testing against staging

`ATHLEVO_SHELL_TEST_ORIGIN=https://athlevo-staging.vercel.app npm run android:debug` builds an app that
opens staging and uses the staging database. Never upload it. The gate refuses it.

## Why not a Trusted Web Activity

A TWA (the site running in Chrome, full screen) would also stay current and could use the website's push
notifications. It would drop the current sign-in and watch callbacks (`athlevo://`) and the local training
reminders, needs Chrome plus a verified `assetlinks.json` with Google's signing key, and could not hide
checkout as reliably. The live shell keeps everything that works now. Native push can be added to it later.
