/*
 * Athlevo — the athlete's activity sync status, from server records only.
 *
 * The app must never claim "synced" on a guess. Everything here comes from
 * rows the sync endpoints write when a sync really finishes:
 *   · activity_sync_logs  (one row per finished sync, success or failure)
 *   · provider_accounts   (Intervals.icu connection; last_sync_status)
 *   · strava_accounts     (Strava connection exists)
 *
 * Pure: takes rows, returns a plain object. No tokens are ever passed in.
 */

const SOURCE_LABEL = { strava: "Strava", intervals: "Intervals.icu" };

function ts(v) {
  const t = Date.parse(v || "");
  return Number.isFinite(t) ? t : null;
}

function iso(t) { return t == null ? null : new Date(t).toISOString(); }

export function deriveActivitySyncStatus({ stravaAccount, providerAccounts, syncLogs, latestActivity } = {}) {
  const intervals = (Array.isArray(providerAccounts) ? providerAccounts : [])
    .find(p => p && p.provider === "intervals" && p.connected !== false) || null;
  const hasStrava = Boolean(stravaAccount);

  // Same exclusive rule as the app's sync: Intervals first, Strava otherwise.
  const provider = intervals ? "intervals" : (hasStrava ? "strava" : null);
  const logs = (Array.isArray(syncLogs) ? syncLogs : [])
    .filter(l => l && (!provider || l.source === provider))
    .sort((a, b) => (ts(b.completed_at) || 0) - (ts(a.completed_at) || 0));

  const lastAttempt = logs[0] || null;
  const lastSuccess = logs.find(l => l.status === "success" || l.status === "partial") || null;

  let lastSuccessAt = lastSuccess ? ts(lastSuccess.completed_at) : null;
  let lastAttemptAt = lastAttempt ? ts(lastAttempt.completed_at) : null;
  let lastStatus = lastAttempt ? lastAttempt.status : null;

  // Older Intervals syncs wrote no log row: fall back to the account row, which
  // the sync endpoint updates only when a sync finishes.
  if (provider === "intervals" && intervals && !intervals.sync_started_at) {
    const accountAt = ts(intervals.updated_at);
    const ok = intervals.last_sync_status === "success" || intervals.last_sync_status === "partial";
    if (accountAt && (lastAttemptAt == null || accountAt > lastAttemptAt + 5000)) {
      lastAttemptAt = accountAt;
      lastStatus = intervals.last_sync_status || lastStatus;
      if (ok && (lastSuccessAt == null || accountAt > lastSuccessAt)) lastSuccessAt = accountAt;
    }
  }

  const needsReconnect = provider === "intervals"
    ? intervals.status === "reconnect_required"
    : Boolean(lastAttempt && lastAttempt.status === "failed" &&
        /reconnect/i.test(String(lastAttempt.error_message || "")));

  return {
    provider,
    providerLabel: provider ? SOURCE_LABEL[provider] : null,
    connected: Boolean(provider),
    needsReconnect,
    syncing: Boolean(provider === "intervals" && intervals && intervals.sync_started_at &&
      Date.now() - (ts(intervals.sync_started_at) || 0) < 5 * 60 * 1000),
    lastSuccessAt: iso(lastSuccessAt),
    lastAttemptAt: iso(lastAttemptAt),
    lastStatus: lastStatus || null,
    lastNewActivities: lastSuccess && Number.isFinite(Number(lastSuccess.activities_imported))
      ? Number(lastSuccess.activities_imported) : null,
    newestActivityAt: latestActivity ? iso(ts(latestActivity.start_date)) : null
  };
}
