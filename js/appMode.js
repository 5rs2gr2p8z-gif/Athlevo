/*
 * Athlevo app mode.
 *
 * COACH-LED: the app is the coaching workspace. There is no in-app paywall,
 * upgrade sheet, trial timer or plan lock, and no AI Coach chat or AI sign-up
 * page. The offer athletes see is the Programs screen (js/programsScreen.js),
 * shown once after sign-up. Paying for a program happens at PayMongo hosted
 * checkout and is the only time the app hands off to a browser.
 *
 * Must load before every other app script. The server mirror is
 * lib/server/appMode.js (tests/app-mode.test.mjs keeps them aligned).
 * Set to false to bring the old freemium flow back; the old code is intact.
 */
(function (root) {
  "use strict";
  root.ATHLEVO_COACH_LED = true;
  // ATHLETE-ONLY: the app is for athletes only, for every account including
  // staff. Coach tools live outside the app (a separate web studio). The coach
  // workspace code and all coaching data/server endpoints are kept intact;
  // set to false to show the in-app coach workspace to authorized coaches again.
  root.ATHLEVO_ATHLETE_ONLY = true;
  // The Programs offer (js/programsScreen.js) is OFF: the app is completely free
  // for athletes and coaches. Set to true to show it once after sign-up again.
  root.ATHLEVO_PROGRAMS_OFFER = false;
  // The Athlevo Coaching paywall (js/coachingPaywall.js): shown once after the assessment, and from
  // Settings > Upgrade to coaching, only to athletes the server says may start a free trial. Never a
  // barrier: the free app stays open. Set to false to hide it.
  root.ATHLEVO_COACHING_PAYWALL = true;
  // No automatic daily check-in pop-up on Home. The Readiness card still lets an
  // athlete log a check-in on purpose. Set to true to bring the pop-up back.
  root.ATHLEVO_MORNING_PROMPT = false;
  // Where free athletes pick a coaching program (Settings > Upgrade to coaching).
  root.ATHLEVO_PROGRAMS_URL = "https://programs.athlevo.org";
  // Fuel opens only for accounts the server lets in (GET /api/fuel/status, setting FUEL_MODE);
  // everyone else sees a "locked" notice. Keep this true: the server refuses them either way.
  // (js/fuel.js reads this; index.html styles the sheet.)
  root.ATHLEVO_FUEL_LOCKED = true;
  // CSS hook: html.coach-led hides AI-chat and upgrade surfaces (see index.html).
  try {
    if (root.document && root.document.documentElement) {
      root.document.documentElement.classList.add("coach-led");
    }
  } catch (e) {}
  root.AthlevoAppMode = Object.freeze({
    coachLed: function () { return root.ATHLEVO_COACH_LED === true; },
    athleteOnly: function () { return root.ATHLEVO_ATHLETE_ONLY === true; }
  });
})(typeof window !== "undefined" ? window : globalThis);
