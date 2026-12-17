/*
 * Message notifications on this device (Web Push), shared by the Athlevo app and Coach Studio.
 *
 * window.AthlevoMessagePush
 *   state()                     → Promise<"unsupported" | "needs-install" | "not-configured" | "denied" | "off" | "on">
 *   enable(app, getToken)       → Promise<state>; must run from a tap (browsers require it)
 *   sync(app, getToken)         → keeps an allowed device registered (no prompt, safe to call often)
 *   disable(getToken)           → this device stops receiving notifications (used on sign-out)
 * app is "athlete" or "studio". getToken() returns the signed-in user's access token.
 * The server stores the subscription; notifications say only who wrote, never what.
 */
(function (global) {
  "use strict";
  var nav = global.navigator || {};
  var configPromise = null;

  function supported() {
    return Boolean(nav.serviceWorker && global.PushManager && global.Notification);
  }
  // iPhone and iPad only allow web notifications once Athlevo is added to the Home Screen.
  function isIos() {
    return /iPad|iPhone|iPod/.test(nav.userAgent || "") || (nav.platform === "MacIntel" && nav.maxTouchPoints > 1);
  }
  function isStandalone() {
    return (global.matchMedia && global.matchMedia("(display-mode: standalone)").matches) || nav.standalone === true;
  }
  function config() {
    if (!configPromise) {
      configPromise = fetch("/api/providers?action=push_config", { cache: "no-store" })
        .then(function (r) { return r.ok ? r.json() : { enabled: false }; })
        .catch(function () { configPromise = null; return { enabled: false }; });
    }
    return configPromise;
  }
  function keyBytes(b64) {
    var s = String(b64).replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) s += "=";
    var raw = global.atob(s);
    var out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
    return out;
  }
  async function registration() {
    var reg = await nav.serviceWorker.getRegistration("/");
    if (!reg) reg = await nav.serviceWorker.register("/service-worker.js", { updateViaCache: "none" });
    return nav.serviceWorker.ready.then(function () { return reg; });
  }
  async function post(action, payload, getToken) {
    var token = await getToken();
    if (!token) throw new Error("Sign in again to turn on notifications.");
    var r = await fetch("/api/providers?action=" + action, {
      method: "POST", cache: "no-store",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    var data = await r.json().catch(function () { return {}; });
    if (!r.ok) throw new Error(data.error || "Notifications could not be turned on.");
    return data;
  }

  async function state() {
    if (!supported()) return isIos() && !isStandalone() ? "needs-install" : "unsupported";
    var cfg = await config();
    if (!cfg.enabled) return "not-configured";
    if (global.Notification.permission === "denied") return "denied";
    if (global.Notification.permission !== "granted") return "off";
    try {
      var reg = await nav.serviceWorker.getRegistration("/");
      var sub = reg && await reg.pushManager.getSubscription();
      return sub ? "on" : "off";
    } catch (e) { return "off"; }
  }

  async function subscribe(app, getToken, cfg) {
    var reg = await registration();
    var sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(cfg.public_key) });
    await post("push_subscribe", { app: app, subscription: sub.toJSON() }, getToken);
    return "on";
  }

  async function enable(app, getToken) {
    var current = await state();
    if (current === "unsupported" || current === "needs-install" || current === "not-configured" || current === "denied") return current;
    var permission = await global.Notification.requestPermission();
    if (permission !== "granted") return permission === "denied" ? "denied" : "off";
    return subscribe(app, getToken, await config());
  }

  async function sync(app, getToken) {
    try {
      if (!supported() || global.Notification.permission !== "granted") return;
      var cfg = await config();
      if (!cfg.enabled) return;
      await subscribe(app, getToken, cfg);
    } catch (e) { /* quiet: the next visit retries */ }
  }

  async function disable(getToken) {
    try {
      if (!supported()) return;
      var reg = await nav.serviceWorker.getRegistration("/");
      var sub = reg && await reg.pushManager.getSubscription();
      if (!sub) return;
      var endpoint = sub.endpoint;
      await sub.unsubscribe();
      if (getToken) await post("push_unsubscribe", { endpoint: endpoint }, getToken).catch(function () {});
    } catch (e) { /* quiet */ }
  }

  global.AthlevoMessagePush = { state: state, enable: enable, sync: sync, disable: disable };
})(typeof window !== "undefined" ? window : globalThis);
