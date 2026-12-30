/*
 * Athlevo app environment (production / staging).
 *
 * Decides, from the page's hostname, which Supabase project this page talks
 * to. Loaded synchronously in <head>, before analytics and before the
 * Supabase client is created.
 *
 *  - The native app and every host not listed below use PRODUCTION, which is
 *    exactly the behaviour before this file existed.
 *  - Staging hosts (the separate staging Vercel project, staging.athlevo.org)
 *    and local development hosts use STAGING.
 *
 * Only public values live here: the project URL and the publishable key,
 * which browsers receive anyway. Never a service-role key.
 *
 * Safety: if the environment is not production but the chosen URL points at
 * the production project (or the reverse), AthlevoDeploy.ok is false and the
 * app refuses to create a Supabase client.
 */
(function (root) {
  "use strict";

  var PRODUCTION_REF = "hqwdehqsllyvrcnlcytj";
  var STAGING_REF = "qozxrczcnicegqcvsgyl";

  var CONFIG = {
    production: {
      supabaseUrl: "https://" + PRODUCTION_REF + ".supabase.co",
      supabaseAnonKey: "sb_publishable_KxbACTdnsHG_uFNAV01bfA_NGkW-PCt"
    },
    staging: {
      supabaseUrl: "https://" + STAGING_REF + ".supabase.co",
      supabaseAnonKey: "sb_publishable_HUI_f_TkE1fs0xr1X7ezBg_3_DJ5b9R"
    }
  };

  // Hosts of the separate staging Vercel project ("athlevo-staging"):
  // athlevo-staging.vercel.app and its per-deployment / per-branch URLs.
  var STAGING_VERCEL_HOST = /^athlevo-staging(?:-[a-z0-9-]+)?\.vercel\.app$/;
  var STAGING_HOSTS = { "staging.athlevo.org": true };
  var LOCAL_HOSTS = { "localhost": true, "127.0.0.1": true, "[::1]": true, "::1": true };

  function isNativeShell() {
    try {
      var cap = root.Capacitor;
      return Boolean(cap && typeof cap.isNativePlatform === "function" && cap.isNativePlatform());
    } catch (e) {
      return false;
    }
  }

  function environmentForHost(hostname, native) {
    var host = String(hostname || "").toLowerCase();
    // The native app is production, whether it bundles its files (localhost) or opens
    // athlevo.org. Only a test build that opens a staging host talks to staging.
    if (native && !STAGING_HOSTS[host] && !STAGING_VERCEL_HOST.test(host)) return "production";
    if (STAGING_HOSTS[host] || STAGING_VERCEL_HOST.test(host)) return "staging";
    if (LOCAL_HOSTS[host] || /\.localhost$/.test(host)) return "staging";
    return "production";
  }

  function refOf(url) {
    var m = /^https:\/\/([a-z0-9]+)\.supabase\.co\/?$/.exec(String(url || ""));
    return m ? m[1] : null;
  }

  function build(hostname, native) {
    var name = environmentForHost(hostname, native);
    var cfg = CONFIG[name];
    var ref = refOf(cfg.supabaseUrl);
    var expected = name === "production" ? PRODUCTION_REF : STAGING_REF;
    var ok = ref === expected && (name === "production" || ref !== PRODUCTION_REF);
    return {
      name: name,
      isProduction: name === "production",
      ok: ok,
      supabaseUrl: ok ? cfg.supabaseUrl : null,
      supabaseAnonKey: ok ? cfg.supabaseAnonKey : null,
      supabaseRef: ok ? ref : null,
      // Analytics and the Meta Pixel only ever run against real customers.
      analyticsEnabled: name === "production",
      label: name === "production" ? "" : "Staging · test data only"
    };
  }

  var host = "";
  try { host = root.location && root.location.hostname; } catch (e) { host = ""; }
  var env = build(host, isNativeShell());

  root.AthlevoDeploy = env;
  root.AthlevoDeployInternals = {
    build: build,
    environmentForHost: environmentForHost,
    PRODUCTION_REF: PRODUCTION_REF,
    STAGING_REF: STAGING_REF
  };

  if (!env.isProduction) {
    // Keep staging pages out of search results and away from the Meta Pixel.
    try {
      root.META_PIXEL_ID = "";
      root.ATHLEVO_ANALYTICS_DISABLED = true;
      var doc = root.document;
      if (doc && doc.head) {
        var robots = doc.createElement("meta");
        robots.name = "robots";
        robots.content = "noindex, nofollow";
        doc.head.appendChild(robots);
      }
      if (doc && typeof doc.addEventListener === "function") {
        doc.addEventListener("DOMContentLoaded", function () {
          try {
            if (doc.title.indexOf("[Staging]") !== 0) doc.title = "[Staging] " + doc.title;
            var bar = doc.createElement("div");
            bar.id = "athlevoEnvBanner";
            bar.setAttribute("role", "status");
            bar.textContent = env.ok ? "STAGING · test data only · not real customers"
                                     : "STAGING MISCONFIGURED · app disabled";
            bar.style.cssText = "position:fixed;left:0;right:0;top:0;z-index:2147483647;" +
              "padding:calc(env(safe-area-inset-top,0px) + 3px) 8px 3px;text-align:center;" +
              "font:700 11px/1.3 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;" +
              "letter-spacing:.06em;color:#1a1300;background:#ffcc33;pointer-events:none;";
            doc.body.appendChild(bar);
          } catch (e) { /* banner is cosmetic */ }
        });
      }
    } catch (e) { /* never block the page */ }
  }
})(typeof window !== "undefined" ? window : globalThis);
