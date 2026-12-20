/*
 * Activity visibility and sync truthfulness (JB Luna, Dec 19).
 * Run: node tests/activity-sync-visibility.test.mjs
 */
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { deriveActivitySyncStatus } from "../lib/server/activitySyncStatus.js";
import { planLateReportLinks } from "../lib/server/linkLateReports.js";
import { stravaAfterParam, preserveStoredRawData } from "../api/strava/sync.js";

let passed = 0, failed = 0;
const t = (name, ok) => { if (ok) { passed++; console.log("PASS — " + name); } else { failed++; console.log("FAIL — " + name); } };
const section = n => console.log("\n── " + n);

section("server sync status never invents a success");
{
  const none = deriveActivitySyncStatus({});
  t("nothing connected → not connected, no success time", none.connected === false && none.lastSuccessAt === null);

  const jb = deriveActivitySyncStatus({
    providerAccounts: [{ provider: "intervals", status: "connected", last_sync_status: "success", sync_started_at: null, updated_at: "2026-12-19T23:37:50Z", last_sync_at: "2026-12-18T21:24:23Z" }],
    syncLogs: [], latestActivity: { start_date: "2026-12-18T21:24:23Z" }
  });
  t("Intervals: last success is when the sync finished, not the run's start time", jb.lastSuccessAt === "2026-12-19T23:37:50.000Z");
  t("Intervals: provider label", jb.providerLabel === "Intervals.icu");

  const failedAfter = deriveActivitySyncStatus({
    stravaAccount: { user_id: "u" },
    syncLogs: [
      { source: "strava", status: "failed", completed_at: "2026-12-20T01:00:00Z", error_message: "x" },
      { source: "strava", status: "success", activities_imported: 2, completed_at: "2026-12-19T01:00:00Z" }
    ]
  });
  t("Strava: a later failure is reported as the last status", failedAfter.lastStatus === "failed");
  t("Strava: success time stays the last real success", failedAfter.lastSuccessAt === "2026-12-19T01:00:00.000Z");
  t("Strava: new-activity count comes from the success row", failedAfter.lastNewActivities === 2);

  const reconnect = deriveActivitySyncStatus({ providerAccounts: [{ provider: "intervals", status: "reconnect_required" }] });
  t("Intervals reconnect_required → needsReconnect", reconnect.needsReconnect === true);

  const stravaReconnect = deriveActivitySyncStatus({ stravaAccount: {}, syncLogs: [{ source: "strava", status: "failed", error_message: "Strava needs to be reconnected.", completed_at: "2026-12-20T00:00:00Z" }] });
  t("Strava revoked → needsReconnect", stravaReconnect.needsReconnect === true);

  const both = deriveActivitySyncStatus({ stravaAccount: {}, providerAccounts: [{ provider: "intervals", status: "connected" }] });
  t("Intervals wins when both exist (same rule as the app's sync)", both.provider === "intervals");
}

section("Intervals window covers the athlete's local 'today'");
{
  const src = readFileSync("./api/providers/index.js", "utf8");
  t("newest date is tomorrow (UTC), so a 5 AM Manila run is inside the window",
    /let cursorEnd = new Date\(now\.getTime\(\) \+ 86400000\)/.test(src));
  t("Intervals syncs write a sync log row", /writeProviderSyncLog\(user\.id, "intervals"/.test(src));
  t("activity_sync_status selects no token column",
    !/activity_sync_status[\s\S]{0,40}access_token,/.test(src) && /access_token=not\.is\.null&select=provider,status/.test(src));
}

section("Strava sync is incremental and keeps stored data");
{
  t("no stored activity → full import", stravaAfterParam(null) === null);
  t("stored activity → 3-day overlap", stravaAfterParam(1_000_000) === 1_000_000 - 3 * 86400);
  const row = preserveStoredRawData({ raw_data: { device: "x" } }, { laps: [1, 2], superseded: true, superseded_by: "b", laps_checked: true });
  t("re-sync keeps stored laps", Array.isArray(row.raw_data.laps));
  t("re-sync keeps the duplicate flag", row.raw_data.superseded === true && row.raw_data.superseded_by === "b");
  const fresh = preserveStoredRawData({ raw_data: { laps: [9, 9] } }, { laps: [1, 2] });
  t("fresh laps win over stored ones", fresh.raw_data.laps[0] === 9);
  const src = readFileSync("./api/strava/sync.js", "utf8");
  t("Strava sync has a 60 s limit", /export const maxDuration = 60/.test(src));
  t("Strava sync reports genuinely new activities", /newActivities/.test(src) && /"success",\s*newActivities/.test(src));
}

section("reports sent before the run arrived get linked");
{
  const sessions = [{ id: "s1", session_date: "2026-12-19", session_type: "long_run", duration_minutes: 70, distance_km: 11 }];
  const run = { id: "a1", start_date: "2026-12-18T21:24:23Z", sport_type: "run", distance_meters: 10820, moving_time_seconds: 4100, average_heartrate: 142 };
  const plan = planLateReportLinks({ sessions, executions: [{ training_session_id: "s1", status: "completed", imported_activity_id: null }], activities: [run] });
  t("JB's case: Dec 19 report links to the Dec 19 5:24 AM run", plan.length === 1 && plan[0].patch.imported_activity_id === "a1");
  t("fills empty distance", plan[0].patch.actual_distance_km === 10.82);
  const typed = planLateReportLinks({ sessions, executions: [{ training_session_id: "s1", status: "completed", imported_activity_id: null, actual_distance_km: 11 }], activities: [run] });
  t("never overwrites what the athlete typed", typed[0].patch.actual_distance_km === undefined);
  t("respects a rejected suggestion", planLateReportLinks({ sessions, executions: [{ training_session_id: "s1", status: "completed", manual_activity_override: true }], activities: [run] }).length === 0);
  t("skipped workouts are not linked", planLateReportLinks({ sessions, executions: [{ training_session_id: "s1", status: "skipped" }], activities: [run] }).length === 0);
  t("an activity already used by another report is not reused", planLateReportLinks({ sessions, executions: [{ training_session_id: "s1", status: "completed" }, { training_session_id: "s0", status: "completed", imported_activity_id: "a1" }], activities: [run] }).length === 0);
  const gym = [{ id: "s2", session_date: "2026-12-19", session_type: "strength" }];
  t("a run never links to a strength workout", planLateReportLinks({ sessions: gym, executions: [{ training_session_id: "s2", status: "completed" }], activities: [run] }).length === 0);
}

section("Home card: duplicates, labels, truthful sync line");
{
  const ctx = { window: {}, console, Date, Math, Number, String, isFinite, Promise, setTimeout };
  ctx.globalThis = ctx.window;
  vm.createContext(ctx);
  vm.runInContext(readFileSync("./js/homeActivity.js", "utf8").replace("typeof window !== \"undefined\" ? window : globalThis", "window"), ctx);
  const HA = ctx.window.AthlevoHomeActivity;
  const a = { id: "1", source: "strava", external_activity_id: "9", start_date: "2026-12-19T21:00:00Z", sport_type: "Run", distance_meters: 10000, moving_time_seconds: 3000 };
  const b = { id: "2", source: "intervals", external_activity_id: "i9", start_date: "2026-12-19T21:00:40Z", sport_type: "Run", distance_meters: 10050, moving_time_seconds: 3010 };
  const c = { id: "3", source: "strava", external_activity_id: "10", start_date: "2026-12-19T23:00:00Z", sport_type: "Walk", distance_meters: 2000, moving_time_seconds: 1500 };
  t("same run from two services shows once", HA.dedupeActivities([a, b, c]).length === 2);
  t("superseded rows never show", HA.dedupeActivities([Object.assign({}, a, { superseded: true })]).length === 0);
  const m = HA.metricsOf(a).map(x => x.k).join(",");
  t("run metrics: distance, time, pace", m === "Distance,Time,Pace");
  const now = Date.parse("2026-12-20T01:00:00Z");
  t("no record → never says synced", !/Synced with|Last synced/.test(HA.syncLine({ connected: true, providerLabel: "Strava" }, null, now).text));
  t("syncing state", HA.syncLine({ connected: true, providerLabel: "Strava" }, { state: "syncing", at: now }, now).tone === "busy");
  const ok = HA.syncLine({ connected: true, providerLabel: "Strava" }, { state: "success", newActivities: 1, syncedAt: new Date(now).toISOString(), at: now }, now);
  t("success shows new count", ok.tone === "ok" && /1 new activity/.test(ok.text));
  const bad = HA.syncLine({ connected: true, providerLabel: "Strava", lastSuccessAt: "2026-12-19T00:00:00Z" }, { state: "failed", at: now }, now);
  t("failure is red and says what is shown", bad.tone === "bad" && /didn't finish/.test(bad.text));
  t("reconnect is offered", HA.syncLine({ connected: true, needsReconnect: true, providerLabel: "Intervals.icu" }, null, now).action === "reconnect");
  const day = "2026-12-20";
  const report = HA.reportStateFor(Object.assign({}, a, { id: "x", start_date: "2026-12-20T03:00:00Z" }), { x: { session_id: "s" } }, {}, id => id === "s" ? "2026-12-20" : null);
  t("coach-reviewed label only when the coach reviewed it", report.key === "reviewed");
  t("imported but unplanned is labelled Unplanned", HA.reportStateFor(Object.assign({}, a, { start_date: "2026-12-20T03:00:00Z" }), {}, {}, null).key === "unplanned");
  t("planned but not reported is labelled", HA.reportStateFor(Object.assign({}, a, { start_date: "2026-12-20T03:00:00Z" }), {}, { [day]: [{ id: "s", execution: null, strength: false }] }, null).key === "open");
  const html = HA.renderHTML({ status: { connected: true, providerLabel: "Strava" }, sync: null, activities: [a], links: {}, sessionsByDay: {}, loaded: true }, now);
  t("card shows the source of the import", /Imported from Strava/.test(html));
  t("card has a Refresh button", /ha-refresh/.test(html));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
