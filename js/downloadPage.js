/*
 * athlevo.org/download: shows the right way to install Athlevo on this device.
 *
 *  - Android and desktop Chrome/Edge: a real Install button, once the browser offers installation.
 *  - iPhone and iPad: Safari steps (Apple gives websites no install button).
 *  - Messenger, Instagram and other in-app browsers: a way out to the real browser first.
 *
 * The page reads nothing about the athlete and never signs anyone in or out. Without JavaScript
 * the HTML shows every set of steps.
 */
(function (root) {
  "use strict";

  var IN_APP = [
    [/Instagram/i, "Instagram"],
    [/Messenger|MessengerForiOS|FB_IAB\/Orca|FBAN\/Messenger/i, "Messenger"],
    [/FBAN|FBAV|FB_IAB/i, "Facebook"],
    [/TikTok|musical_ly|BytedanceWebview/i, "TikTok"],
    [/Line\//i, "LINE"],
    [/Twitter|Snapchat|Pinterest|MicroMessenger|;\s?wv\)/i, "another app"]
  ];

  // Pure, so the tests can feed it real browser names.
  function detect(ua, touchPoints) {
    ua = String(ua || "");
    // iPadOS calls itself a Mac; a touch screen gives it away.
    var ios = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);
    var android = !ios && /Android/i.test(ua);
    var hit = IN_APP.filter(function (entry) { return entry[0].test(ua); })[0];
    return {
      platform: ios ? "ios" : android ? "android" : "desktop",
      inApp: hit ? hit[1] : null,
      safari: ios && !hit && /Safari\//.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|DuckDuckGo|GSA\/|YaBrowser|Brave/i.test(ua)
    };
  }

  // Best-effort links out of an in-app browser. The page always shows the manual way as well.
  function escapeUrl(device, pageUrl) {
    if (device.platform === "android") {
      return "intent://" + pageUrl.replace(/^https?:\/\//, "") +
        "#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=" + encodeURIComponent(pageUrl) + ";end";
    }
    if (device.platform === "ios") {
      return device.inApp === "Instagram"
        ? "instagram://extbrowser/?url=" + encodeURIComponent(pageUrl)
        : "x-safari-" + pageUrl;
    }
    return pageUrl;
  }

  root.AthlevoDownload = { detect: detect, escapeUrl: escapeUrl };
  var doc = root.document;
  if (!doc) return;

  var nav = root.navigator || {};
  var device = detect(nav.userAgent, nav.maxTouchPoints || 0);
  var pageUrl = root.location.origin + "/download";
  var installPrompt = null;
  var ready = false;

  function byId(id) { return doc.getElementById(id); }
  function all(selector) { return Array.prototype.slice.call(doc.querySelectorAll(selector)); }
  function say(text) { byId("status").textContent = text; }

  function isApp() {
    return Boolean((root.matchMedia && root.matchMedia("(display-mode: standalone)").matches) || nav.standalone === true);
  }

  function showTab(name) {
    all("[data-pane]").forEach(function (pane) { pane.hidden = pane.getAttribute("data-pane") !== name; });
    all("[data-tab]").forEach(function (tab) { tab.setAttribute("aria-pressed", String(tab.getAttribute("data-tab") === name)); });
  }

  function paintInstall() {
    if (!ready) return;
    all("[data-install], [data-install-note]").forEach(function (el) { el.hidden = !installPrompt; });
  }

  function showInstalled(insideApp) {
    byId("install").hidden = true;
    byId("inapp").hidden = true;
    byId("installed").hidden = false;
    if (insideApp) {
      byId("installedTitle").textContent = "You’re already in the app";
      byId("installedText").textContent = "Athlevo is installed on this device.";
      byId("installedOpen").hidden = false;
    } else if (device.platform === "desktop") {
      byId("installedText").textContent = "Open it like any other app on this computer and sign in with your usual account.";
    }
  }

  async function install() {
    if (!installPrompt) return;
    var prompt = installPrompt;
    installPrompt = null; // a browser lets each offer be used once
    try {
      prompt.prompt();
      var choice = await prompt.userChoice;
      if (choice && choice.outcome === "accepted") say("Installing Athlevo…");
      else say("Not installed. You can still use the steps on this page.");
    } catch (e) {
      say("The browser couldn’t start the installation. Please use the steps on this page.");
    }
    paintInstall();
  }

  async function copyLink() {
    var copied = false;
    try { await nav.clipboard.writeText(pageUrl); copied = true; } catch (e) {
      // Some in-app browsers block the clipboard API but still allow the older way.
      var box = doc.createElement("textarea");
      box.value = pageUrl;
      box.setAttribute("readonly", "");
      box.style.cssText = "position:fixed;top:0;opacity:0";
      doc.body.appendChild(box);
      box.select();
      box.setSelectionRange(0, pageUrl.length);
      try { copied = doc.execCommand("copy"); } catch (e2) { copied = false; }
      box.remove();
    }
    say(copied ? "Link copied. Paste it in " + (device.platform === "ios" ? "Safari." : "your browser.") : "Couldn’t copy. The address is " + pageUrl.replace(/^https?:\/\//, ""));
  }

  root.addEventListener("beforeinstallprompt", function (event) {
    event.preventDefault();
    installPrompt = event;
    paintInstall();
  });
  root.addEventListener("appinstalled", function () {
    installPrompt = null;
    say("");
    showInstalled(false);
  });

  doc.addEventListener("DOMContentLoaded", function () {
    ready = true;
    doc.documentElement.classList.add("js");
    byId("tabs").hidden = false;
    showTab(device.platform);
    all("[data-tab]").forEach(function (tab) { tab.addEventListener("click", function () { showTab(tab.getAttribute("data-tab")); }); });
    all("[data-install]").forEach(function (button) { button.addEventListener("click", install); });
    all("[data-copy]").forEach(function (button) { button.addEventListener("click", copyLink); });
    paintInstall();

    // Already in the right browser: the step that says to open it is done.
    var inPlace = device.safari || (device.platform === "android" && !device.inApp && /Chrome\//.test(nav.userAgent) && !/SamsungBrowser|EdgA|OPR\/|Brave/.test(nav.userAgent));
    if (inPlace) all('[data-pane="' + device.platform + '"] [data-open]').forEach(function (step) { step.hidden = true; });

    if (isApp()) { showInstalled(true); return; }
    if (device.inApp) {
      var browser = device.platform === "ios" ? "Safari" : device.platform === "android" ? "Chrome" : "your browser";
      byId("inapp").hidden = false;
      byId("inappTitle").textContent = "First, open this page in " + browser;
      byId("inappName").textContent = device.inApp;
      var link = byId("escape");
      link.textContent = "Open in " + browser;
      link.href = escapeUrl(device, pageUrl);
      // Facebook on iPhone only lets a page out to Safari through window.open.
      if (device.platform === "ios") link.addEventListener("click", function (event) { event.preventDefault(); root.open(link.href, "_blank"); });
    } else if (device.platform === "ios" && !device.safari) {
      byId("notSafari").hidden = false;
    }
  });

  // The same worker as the app, so the first launch from the Home Screen is quick and works offline.
  root.addEventListener("load", function () {
    if (device.inApp || !nav.serviceWorker) return;
    nav.serviceWorker.register("/service-worker.js", { updateViaCache: "none" }).catch(function () {});
  });
})(typeof window !== "undefined" ? window : globalThis);
