/*
 * Notifications in the Google Play app (Firebase Cloud Messaging through @capacitor/push-notifications).
 *
 * window.AthlevoNativePush
 *   available()          true only in the Android app build that includes the plugin
 *   state()              Promise<"unsupported" | "not-configured" | "denied" | "off" | "on">
 *   enable(getToken)     asks Android for permission (from a tap only) and registers this phone
 *   sync(getToken)       keeps an allowed phone registered (no prompt)
 *   disable(getToken)    this phone stops receiving notifications (sign-out)
 * Tapping a notification opens the conversation or training day (AthlevoAthleteNotifications.open).
 * iPhone native push is not set up (it needs Apple push keys); iOS keeps the in-app dots.
 */
(function (global) {
  "use strict";
  var TOKEN_KEY = "athlevo.nativePushToken";
  var CHANNEL = "athlevo_coach";
  var listenersReady = false;
  var pendingToken = null;
  var configPromise = null;

  function plugin() {
    try { var c = global.Capacitor; return (c && c.Plugins && c.Plugins.PushNotifications) || null; } catch (e) { return null; }
  }
  function isAndroidApp() {
    try { return Boolean(global.AthlevoRuntime && global.AthlevoRuntime.isNative && global.AthlevoRuntime.isNative() && global.AthlevoRuntime.nativePlatform() === "android"); }
    catch (e) { return false; }
  }
  function available() { return isAndroidApp() && Boolean(plugin()); }
  function config() {
    if (!configPromise) {
      configPromise = fetch(apiBase() + "/api/providers?action=native_push_config", { cache: "no-store" })
        .then(function (r) { return r.ok ? r.json() : { enabled: false }; })
        .catch(function () { configPromise = null; return { enabled: false }; });
    }
    return configPromise;
  }
  // The app's fetch bridge (js/runtimeEnvironment.js) sends /api/ calls to the live site.
  function apiBase() { return ""; }
  async function post(action, payload, getToken) {
    var t = getToken ? await getToken() : null;
    if (!t) throw new Error("signed_out");
    var r = await fetch(apiBase() + "/api/providers?action=" + action, {
      method: "POST", cache: "no-store",
      headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    if (!r.ok) throw new Error("register_failed");
  }

  function setupListeners(getToken) {
    var p = plugin();
    if (!p || listenersReady) return;
    listenersReady = true;
    p.addListener("registration", function (t) {
      var value = t && t.value;
      if (!value) return;
      try { global.localStorage.setItem(TOKEN_KEY, value); } catch (e) {}
      pendingToken = value;
      post("native_push_register", { token: value, platform: "android" }, getToken).catch(function () {});
    });
    p.addListener("registrationError", function () { /* the in-app dots still work */ });
    p.addListener("pushNotificationActionPerformed", function (action) {
      var data = (action && action.notification && action.notification.data) || {};
      var url = typeof data.url === "string" ? data.url : "/ai?open=coach";
      var n = global.AthlevoAthleteNotifications;
      if (n && typeof n.open === "function") n.open(url);
    });
    // Shown while the app is open: refresh the dots instead of a second alert.
    p.addListener("pushNotificationReceived", function () {
      var n = global.AthlevoAthleteNotifications;
      if (n && typeof n.refresh === "function") n.refresh();
    });
  }

  async function state() {
    if (!available()) return "unsupported";
    var cfg = await config();
    if (!cfg.enabled) return "not-configured";
    try {
      var perm = await plugin().checkPermissions();
      if (perm.receive === "denied") return "denied";
      if (perm.receive !== "granted") return "off";
      var saved = null;
      try { saved = global.localStorage.getItem(TOKEN_KEY); } catch (e) {}
      return saved ? "on" : "off";
    } catch (e) { return "unsupported"; }
  }

  async function register(getToken) {
    var p = plugin();
    setupListeners(getToken);
    try { await p.createChannel({ id: CHANNEL, name: "Coach and training", description: "Messages and training plan changes from your coach", importance: 4, visibility: 0 }); } catch (e) {}
    await p.register();
  }

  async function enable(getToken) {
    var current = await state();
    if (current === "unsupported" || current === "not-configured") return current;
    var perm = await plugin().requestPermissions();
    if (perm.receive !== "granted") return perm.receive === "denied" ? "denied" : "off";
    await register(getToken);
    return "on";
  }

  async function sync(getToken) {
    try {
      if (!available()) return;
      var perm = await plugin().checkPermissions();
      if (perm.receive !== "granted") return;
      if (!(await config()).enabled) return;
      await register(getToken);
    } catch (e) { /* the next launch retries */ }
  }

  async function disable(getToken) {
    try {
      if (!available()) return;
      var saved = pendingToken;
      try { saved = saved || global.localStorage.getItem(TOKEN_KEY); global.localStorage.removeItem(TOKEN_KEY); } catch (e) {}
      if (saved && getToken) await post("native_push_unregister", { token: saved }, getToken).catch(function () {});
      await plugin().unregister().catch(function () {});
    } catch (e) { /* quiet */ }
  }

  global.AthlevoNativePush = { available: available, state: state, enable: enable, sync: sync, disable: disable };
})(typeof window !== "undefined" ? window : globalThis);
