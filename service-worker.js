/*
 * ══════════════════════════════════════════════════════════════════════
 *  Athlevo — Service Worker  (offline app shell + install support)
 * ══════════════════════════════════════════════════════════════════════
 *
 *  Makes Athlevo installable and resilient offline WITHOUT ever caching
 *  private or dynamic data. Strategy:
 *    · Navigations / HTML → network-first, current-shell offline fallback.
 *    · Static assets (CSS/JS/icons/fonts) → cache-first, updated in the
 *      background (stale-while-revalidate).
 *    · Everything dynamic or private (Supabase, /api, Strava, auth, any
 *      non-GET) → NETWORK ONLY, never touched by the cache.
 *    · Navigations offline → fall back to the cached app shell so the PWA
 *      opens even with no connection (the app then shows its own state).
 *
 *  Bump CACHE_VERSION to ship a new shell. Old caches are purged on
 *  activate. No coaching logic, auth, or API behaviour is affected.
 */

const ATHLEVO_CACHE_PREFIX = "athlevo-";
const CACHE_VERSION = "athlevo-shell-v122";
const SHELL = [
  "/",
  "/index.html",
  "/manifest.webmanifest",
  "/assets/athlevo-ae-icon.png",
  "/assets/athlevo-ae-logo.png",
  "/assets/pwa/icon-192.png",
  "/assets/pwa/icon-512.png",
  "/assets/pwa/apple-touch-180.png"
];

// Hosts/paths that must NEVER be served from cache (dynamic or private).
const NEVER_CACHE = [
  "/api/",
  "supabase.co",
  "strava.com",
  "tryterra.co",
  "intervals.icu",
  "/auth/",
  "openai.com"
];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then(cache =>
      // Best-effort: a single failed asset must not abort the install.
      Promise.allSettled(SHELL.map(url => cache.add(url)))
    ).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(
        keys
          .filter(k => k.startsWith(ATHLEVO_CACHE_PREFIX) && k !== CACHE_VERSION)
          .map(k => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

function isNeverCache(url) {
  return NEVER_CACHE.some(part => url.includes(part));
}

self.addEventListener("fetch", event => {
  const request = event.request;

  // Only handle GET; never interfere with POST/PUT (auth, sync, coach, …).
  if (request.method !== "GET") return;

  const url = request.url;

  // Dynamic / private → straight to the network, no cache involvement.
  if (isNeverCache(url)) return;

  /*
   * Navigations: network-first, cached shell only as an offline fallback.
   *
   * This is what stops an outdated shell dictating routing. The shell decides
   * landing-vs-app, so serving a stale one could resurrect the old boot
   * markup (which painted the marketing page before auth resolved). A fresh
   * shell is always preferred; the cache is refreshed on every successful
   * navigation so the offline copy can't drift far behind.
   */
  if (request.mode === "navigate") {
    const navPath = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
    // Coach Studio is a separate staff page; caching it as the app shell would replace the app offline.
    const isStaffPage = /^\/(athlevo-coach-studio(\/|$)|coach-studio\.html$)/.test(navPath);
    const isAppShellNav = !isStaffPage && (navPath === "/" || navPath === "/index.html" ||
      !/^\/(programs|store|landing-preview|virtual-run|lessons)(\/|$)/.test(navPath));
    event.respondWith(
      fetch(request, { cache: "no-store" }).then(response => {
        if (response && response.ok && isAppShellNav) {
          const copy = response.clone();
          event.waitUntil(
            caches.open(CACHE_VERSION).then(cache => cache.put("/index.html", copy))
          );
        }
        // Coach Studio keeps its own offline copy: the empty page only, never athlete data.
        if (response && response.ok && isStaffPage) {
          const copy = response.clone();
          event.waitUntil(caches.open(CACHE_VERSION).then(cache => cache.put("/coach-studio.html", copy)));
        }
        return response;
      }).catch(() => {
        if (isStaffPage) return caches.open(CACHE_VERSION).then(cache => cache.match("/coach-studio.html")).then(r => r || Response.error());
        if (!isAppShellNav) return Promise.resolve(undefined);
        return caches.open(CACHE_VERSION).then(cache =>
          cache.match("/index.html").then(r => r || cache.match("/"))
        );
      })
    );
    return;
  }

  // Static assets (same-origin + fonts): stale-while-revalidate.
  const sameOrigin = url.startsWith(self.location.origin);
  const isFont = url.includes("fonts.googleapis.com") || url.includes("fonts.gstatic.com");
  if (!sameOrigin && !isFont) return;

  event.respondWith(
    caches.open(CACHE_VERSION).then(cache => cache.match(request).then(cached => {
      const network = fetch(request).then(response => {
        if (response && response.status === 200 && (response.type === "basic" || response.type === "cors")) {
          const copy = response.clone();
          event.waitUntil(cache.put(request, copy));
        }
        return response;
      }).catch(() => cached);
      return cached || network;
    }))
  );
});

/*
 * Notifications (Web Push): messages, training plan changes, coach feedback, and for coaches new
 * athletes, onboarding, trials and workout reports. The server sends only a title, a fixed line
 * such as "New message from Coach Dean" and a same-site link: never message text or training or
 * health details. Tapping the notification opens or focuses the app (or Coach Studio) directly at
 * that conversation, athlete or training day. A notification with the same tag replaces the
 * previous one, so a repeat delivery never stacks a duplicate.
 */
const ATHLETE_HOME_URL = "/ai?open=coach";
function safeNotificationUrl(value, fallback) {
  return typeof value === "string" && value.charAt(0) === "/" && value.charAt(1) !== "/" ? value : fallback;
}

self.addEventListener("push", event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = {}; }
  const title = typeof data.title === "string" && data.title ? data.title.slice(0, 80) : "Athlevo";
  const body = typeof data.body === "string" && data.body ? data.body.slice(0, 140) : "You have a new notification";
  const url = safeNotificationUrl(data.url, ATHLETE_HOME_URL);
  event.waitUntil(self.registration.showNotification(title, {
    body,
    tag: typeof data.tag === "string" && data.tag ? data.tag.slice(0, 64) : "athlevo-message",
    renotify: true,
    icon: url.indexOf("/athlevo-coach-studio") === 0 ? "/assets/pwa/studio-192.png" : "/assets/pwa/icon-192.png",
    // Android draws the badge from its transparency only, so it is a one-colour mark.
    badge: "/assets/pwa/badge-96.png",
    data: { url, id: typeof data.id === "string" ? data.id.slice(0, 64) : null }
  }));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const data = event.notification.data || {};
  const path = safeNotificationUrl(data.url, ATHLETE_HOME_URL);
  const target = new URL(path, self.location.origin).href;
  const wantsStudio = path.indexOf("/athlevo-coach-studio") === 0;
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => {
    for (const client of list) {
      const isStudio = new URL(client.url).pathname.indexOf("/athlevo-coach-studio") === 0;
      if (isStudio !== wantsStudio) continue;
      // An open app routes itself without reloading (it keeps unsent text and scroll position).
      try { client.postMessage({ type: "athlevo:open", url: path, id: data.id || null }); } catch (e) {}
      return client.focus().catch(() => null);
    }
    return self.clients.openWindow(target);
  }));
});
