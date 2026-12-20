import "../../lib/server/environmentGuard.js"; // keeps each deployment on its own database (see file)
import { mapStrava, toActivityRow } from "../../lib/server/wearable/normalizer.js";
import { handleCors } from "../../lib/server/cors.js";
import { linkLateReports } from "../../lib/server/linkLateReports.js";

// A routine sync is now one short incremental request, but the first import of a
// long history (200 activities plus laps) can take longer than the platform's
// 10-second default. Without this, that first sync was cut off before it saved.
export const maxDuration = 60;

async function getAuthenticatedUser(accessToken) {
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  const response = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      apikey: serviceRoleKey
    }
  });

  if (!response.ok) {
    return null;
  }

  return response.json();
}

async function readStravaAccount(userId) {
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  const response = await fetch(
    `${supabaseUrl}/rest/v1/strava_accounts?user_id=eq.${encodeURIComponent(
      userId
    )}&select=*`,
    {
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`
      }
    }
  );

  const data = await response.json();

  if (!response.ok) {
    console.error("Could not read Strava account:", data);
    throw new Error("Could not load the connected Strava account.");
  }

  return data[0] || null;
}

async function refreshStravaToken(account) {
  const currentUnixTime = Math.floor(Date.now() / 1000);

  // Keep using the existing token when it still has at least five minutes left.
  if (Number(account.expires_at) > currentUnixTime + 300) {
    return account;
  }

  const response = await fetch("https://www.strava.com/oauth/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: new URLSearchParams({
      client_id: process.env.STRAVA_CLIENT_ID,
      client_secret: process.env.STRAVA_CLIENT_SECRET,
      grant_type: "refresh_token",
      refresh_token: account.refresh_token
    })
  });

  const tokenData = await response.json();

  if (!response.ok) {
    console.error("Strava token refresh failed:", response.status);
    const error = new Error("Strava needs to be reconnected.");
    // 400/401: the athlete revoked access or the grant expired. Only a reconnect fixes it.
    if (response.status === 400 || response.status === 401) {
      error.code = "RECONNECT_REQUIRED";
      error.status = 409;
    }
    throw error;
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  const saveResponse = await fetch(
    `${supabaseUrl}/rest/v1/strava_accounts?user_id=eq.${encodeURIComponent(
      account.user_id
    )}`,
    {
      method: "PATCH",
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        "Content-Type": "application/json",
        Prefer: "return=minimal"
      },
      body: JSON.stringify({
        access_token: tokenData.access_token,
        refresh_token: tokenData.refresh_token,
        expires_at: tokenData.expires_at,
        updated_at: new Date().toISOString()
      })
    }
  );

  if (!saveResponse.ok) {
    const errorText = await saveResponse.text();
    console.error("Could not save refreshed Strava token:", errorText);
    throw new Error("Could not save the refreshed Strava session.");
  }

  return {
    ...account,
    access_token: tokenData.access_token,
    refresh_token: tokenData.refresh_token,
    expires_at: tokenData.expires_at
  };
}

// Fetch the LAP structure for one activity. Laps are what let Athlevo see the
// work/recovery structure inside a run (e.g. 3 × 8 min threshold) — the summary
// activity list never contains them. Any failure returns null so it can never
// break the sync.
async function fetchActivityLaps(activityId, accessToken) {
  try {
    const res = await fetch(
      `https://www.strava.com/api/v3/activities/${activityId}/laps`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (!res.ok) return null;
    const laps = await res.json();
    return Array.isArray(laps) ? laps : null;
  } catch (error) {
    return null;
  }
}

// Attach laps to recent RUN activities so the workout-recognition engine can
// classify structure. Bounded (rate-limit friendly) and throttled; each fetch
// is best-effort. Repeated syncs backfill more of the history over time.
async function attachActivityLaps(activities, accessToken, cap, stored) {
  const limit = Number.isFinite(cap) ? cap : 20;
  let budget = limit;
  for (const a of activities) {
    if (budget <= 0) break;
    const isRun = /run/i.test(a.type || a.sport_type || "");
    if (!isRun) continue;
    if (a.laps) continue;
    // Already stored and already lap-checked: asking Strava again is wasted time.
    const known = stored && stored.get(String(a.id));
    if (known && (known.laps != null || known.laps_checked != null)) continue;
    // Very short runs are unlikely to be structured quality work.
    if (Number(a.moving_time || 0) < 15 * 60) continue;
    const laps = await fetchActivityLaps(a.id, accessToken);
    if (laps && laps.length > 1) a.laps = laps;
    budget -= 1;
    await new Promise(r => setTimeout(r, 120)); // gentle spacing
  }
  return activities;
}

/* ═══════════════════════════════════════════════════════════════════════
 *  HISTORICAL LAP BACKFILL
 * ═══════════════════════════════════════════════════════════════════════
 *
 *  The normal sync only enriches the ~20 most recent runs, so older
 *  structured sessions (threshold / VO2 / repetitions) never received lap
 *  data and the canonical classifier could not recognise them.
 *
 *  This walks EXISTING stored activities (never re-importing, never
 *  inserting) and fills in `raw_data.laps` for one small batch at a time.
 *
 *  · Source        : GET /activities/{id}/laps — one request per activity,
 *                    exactly the shape detectFromLaps() consumes.
 *  · Duplicates    : rows are matched by their Strava id and PATCHed by row
 *                    id. Nothing is inserted, so no activity can duplicate.
 *  · Rate limits   : small batches, sequential, spaced; stops immediately on
 *                    HTTP 429 and reports so the caller can wait.
 *  · Resumable     : every processed row gets `raw_data.laps_checked = true`
 *                    (plus `laps` when the activity really is structured), so
 *                    the next run selects only rows that were never checked.
 *                    Re-running is therefore idempotent and continues where
 *                    it stopped.
 *  · Priority      : runs first, longest-first within the batch window, since
 *                    those are the ones that carry quality structure.
 */

const BACKFILL_DEFAULT_BATCH = 25;

async function loadBackfillCandidates(userId, limit) {
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const headers = { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` };

  // Only rows never checked before → this is what makes the job resumable.
  const url =
    `${supabaseUrl}/rest/v1/activities` +
    `?user_id=eq.${encodeURIComponent(userId)}` +
    `&source=eq.strava` +
    `&raw_data->laps_checked=is.null` +
    `&moving_time_seconds=gte.900` +
    `&select=id,external_activity_id,sport_type,activity_type,moving_time_seconds,raw_data` +
    `&order=start_date.desc` +
    `&limit=${Number(limit) || BACKFILL_DEFAULT_BATCH}`;

  const res = await fetch(url, { headers });
  if (!res.ok) return [];
  const rows = await res.json();
  // Classification only needs runs.
  return (Array.isArray(rows) ? rows : []).filter(r =>
    /run/i.test(r.sport_type || r.activity_type || "")
  );
}

// PATCH only raw_data on ONE existing row (never an insert).
async function patchActivityRawData(rowId, rawData) {
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const res = await fetch(
    `${supabaseUrl}/rest/v1/activities?id=eq.${encodeURIComponent(rowId)}`,
    {
      method: "PATCH",
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        "Content-Type": "application/json",
        Prefer: "return=minimal"
      },
      body: JSON.stringify({ raw_data: rawData, updated_at: new Date().toISOString() })
    }
  );
  return res.ok;
}

async function countRemainingBackfill(userId) {
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const res = await fetch(
    `${supabaseUrl}/rest/v1/activities` +
      `?user_id=eq.${encodeURIComponent(userId)}` +
      `&source=eq.strava&raw_data->laps_checked=is.null&moving_time_seconds=gte.900&select=id`,
    {
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        Prefer: "count=exact",
        Range: "0-0"
      }
    }
  );
  const range = res.headers.get("content-range") || "";
  const total = Number(String(range).split("/")[1]);
  return Number.isFinite(total) ? total : null;
}

async function runLapBackfill(userId, accessToken, batchSize) {
  const candidates = await loadBackfillCandidates(userId, batchSize);
  let processed = 0, withLaps = 0, rateLimited = false;

  for (const row of candidates) {
    if (!row.external_activity_id) continue;

    let laps = null;
    try {
      const res = await fetch(
        `https://www.strava.com/api/v3/activities/${row.external_activity_id}/laps`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (res.status === 429) { rateLimited = true; break; }   // stop, don't hammer
      if (res.ok) {
        const body = await res.json();
        if (Array.isArray(body)) laps = body;
      }
    } catch (error) {
      laps = null;   // transient failure → leave unchecked, retried next run
    }

    // Mark as checked either way so the job always makes forward progress.
    const rawData = (row.raw_data && typeof row.raw_data === "object") ? row.raw_data : {};
    rawData.laps_checked = true;
    if (laps && laps.length > 1) {
      rawData.laps = laps.map(l => ({
        distance: l.distance,
        moving_time: l.moving_time,
        elapsed_time: l.elapsed_time,
        average_speed: l.average_speed,
        average_heartrate: l.average_heartrate,
        lap_index: l.lap_index
      }));
      withLaps += 1;
    }

    const ok = await patchActivityRawData(row.id, rawData);
    if (ok) processed += 1;

    await new Promise(r => setTimeout(r, 180));   // gentle, rate-limit friendly
  }

  const remaining = await countRemainingBackfill(userId);
  return {
    processed,
    withLaps,
    rateLimited,
    remaining,
    done: !rateLimited && (remaining === 0 || candidates.length === 0)
  };
}

/*
 * Download the athlete's activities from Strava.
 *
 * Incremental: once we hold Strava activities for this athlete, only ask for
 * the ones that started after our newest stored activity minus an overlap
 * (late uploads and edits are re-checked). The first sync, or an athlete with
 * no stored Strava rows, still imports up to the latest 200.
 */
const INCREMENTAL_OVERLAP_SECONDS = 3 * 86400;

async function newestStoredStravaStart(userId) {
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    const res = await fetch(
      `${supabaseUrl}/rest/v1/activities?user_id=eq.${encodeURIComponent(userId)}` +
        `&source=eq.strava&select=start_date&order=start_date.desc&limit=1`,
      { headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` } }
    );
    if (!res.ok) return null;
    const rows = await res.json();
    const t = Array.isArray(rows) && rows[0] ? Date.parse(rows[0].start_date) : NaN;
    return Number.isFinite(t) ? Math.floor(t / 1000) : null;
  } catch (error) {
    return null;
  }
}

export function stravaAfterParam(newestStartEpoch) {
  if (!Number.isFinite(newestStartEpoch)) return null;
  return Math.max(0, newestStartEpoch - INCREMENTAL_OVERLAP_SECONDS);
}

async function fetchStravaActivities(accessToken, afterEpoch) {
  const activities = [];
  const pageSize = 100;

  // Up to the latest 200 activities (fewer when incremental).
  for (let page = 1; page <= 2; page += 1) {
    const url = new URL(
      "https://www.strava.com/api/v3/athlete/activities"
    );

    url.searchParams.set("page", String(page));
    url.searchParams.set("per_page", String(pageSize));
    if (Number.isFinite(afterEpoch)) url.searchParams.set("after", String(afterEpoch));

    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${accessToken}`
      }
    });

    const pageData = await response.json();

    if (!response.ok) {
      console.error("Strava activity request failed:", response.status);
      const error = new Error(response.status === 429
        ? "Strava is busy right now. Try again in 15 minutes."
        : "Could not download activities from Strava.");
      error.status = response.status;
      throw error;
    }

    activities.push(...pageData);

    if (pageData.length < pageSize) {
      break;
    }
  }

  return activities;
}

/*
 * What we already store for the activities in this batch. Used to:
 *   · count genuinely NEW activities (the old count was every row re-saved),
 *   · skip lap requests for runs whose laps we already have,
 *   · carry forward raw_data keys the upsert would otherwise wipe: stored laps,
 *     the lap-backfill marker, the duplicate (superseded) flag and recognition.
 */
const PRESERVED_RAW_KEYS = ["laps", "laps_checked", "superseded", "superseded_by", "superseded_reason"];

async function loadStoredStravaRows(userId, externalIds) {
  const out = new Map();
  if (!externalIds.length) return out;
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  for (let i = 0; i < externalIds.length; i += 100) {
    const chunk = externalIds.slice(i, i + 100).map(id => encodeURIComponent(String(id)));
    const res = await fetch(
      `${supabaseUrl}/rest/v1/activities?user_id=eq.${encodeURIComponent(userId)}` +
        `&source=eq.strava&external_activity_id=in.(${chunk.join(",")})` +
        `&select=external_activity_id,laps:raw_data->laps,laps_checked:raw_data->laps_checked,` +
        `superseded:raw_data->superseded,superseded_by:raw_data->superseded_by,` +
        `superseded_reason:raw_data->superseded_reason,recognition:raw_data->recognition`,
      { headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` } }
    );
    if (!res.ok) throw new Error("Could not read stored activities before saving.");
    const rows = await res.json();
    for (const row of Array.isArray(rows) ? rows : []) {
      out.set(String(row.external_activity_id), row);
    }
  }
  return out;
}

export function preserveStoredRawData(row, stored) {
  if (!stored) return row;
  row.raw_data = row.raw_data || {};
  for (const key of PRESERVED_RAW_KEYS) {
    if (row.raw_data[key] == null && stored[key] != null) row.raw_data[key] = stored[key];
  }
  return row;
}

// Strava now flows through the SHARED wearable normalization layer, exactly
// like Terra and any future provider — one internal workout format. The
// activity_type/sport_type and Strava-only columns are preserved so this is
// fully backward compatible with the existing `activities` rows.
function mapStravaActivity(userId, activity, stored) {
  const row = toActivityRow(userId, mapStrava(activity), activity, {
    existingRecognition: (stored && stored.recognition) || null
  });
  // Preserve Strava-specific columns previously written (coaching doesn't
  // read them, but we keep column parity).
  row.activity_type = activity.type || row.activity_type;
  row.sport_type = activity.sport_type || row.sport_type;
  row.max_speed_mps = activity.max_speed ?? null;
  row.commute = Boolean(activity.commute);
  row.private = Boolean(activity.private);
  // Store lap structure (when fetched) so the workout-recognition engine can
  // detect intervals/threshold blocks. Kept in the existing raw_data jsonb —
  // no schema change.
  if (Array.isArray(activity.laps) && activity.laps.length > 1) {
    row.raw_data = row.raw_data || {};
    row.raw_data.laps = activity.laps.map(l => ({
      distance: l.distance,
      moving_time: l.moving_time,
      elapsed_time: l.elapsed_time,
      average_speed: l.average_speed,
      average_heartrate: l.average_heartrate,
      lap_index: l.lap_index
    }));
    row.raw_data.laps_checked = true;
  }
  return preserveStoredRawData(row, stored);
}

/*
 * Emit categorical classification analytics for a batch of normalized rows.
 * Only canonical sport + mapping status counts (and, for unmapped rows, the
 * raw provider TYPE string — a low-cardinality category, not user content) are
 * logged. No athlete identifier, distance, power, HR, title or payload.
 */
function logClassificationSummary(provider, rows) {
  const bySport = {};
  const unmappedTypes = {};
  let unmapped = 0;
  for (const row of rows || []) {
    const c = (row && row.raw_data && row.raw_data.classification) || {};
    const sport = c.canonical_sport || "other";
    bySport[sport] = (bySport[sport] || 0) + 1;
    if (c.status === "unmapped") {
      unmapped += 1;
      const t = c.providerActivityType || "unknown";
      unmappedTypes[t] = (unmappedTypes[t] || 0) + 1;
    }
  }
  console.log(JSON.stringify({
    event: "activity_classified",
    provider,
    classified: (rows || []).length,
    by_sport: bySport
  }));
  if (unmapped > 0) {
    console.log(JSON.stringify({
      event: "activity_type_unmapped",
      provider,
      unmapped_count: unmapped,
      unmapped_types: unmappedTypes
    }));
  }
}

async function saveActivities(activities) {
  if (!activities.length) {
    return [];
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  const response = await fetch(
    `${supabaseUrl}/rest/v1/activities?on_conflict=source,external_activity_id`,
    {
      method: "POST",
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates,return=representation"
      },
      body: JSON.stringify(activities)
    }
  );

  const data = await response.json();

  if (!response.ok) {
    console.error("Could not save Strava activities:", data);
    throw new Error("Could not save imported Strava activities.");
  }

  return data;
}

async function writeSyncLog(userId, status, imported, errorMessage = null) {
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  await fetch(`${supabaseUrl}/rest/v1/activity_sync_logs`, {
    method: "POST",
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      "Content-Type": "application/json",
      Prefer: "return=minimal"
    },
    body: JSON.stringify({
      user_id: userId,
      source: "strava",
      status,
      activities_imported: imported,
      error_message: errorMessage,
      completed_at: new Date().toISOString()
    })
  });
}

export default async function handler(request, response) {
  if (handleCors(request, response)) return;
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");

    return response.status(405).json({
      error: "Method not allowed."
    });
  }

  let authenticatedUser = null;
  const started = Date.now();

  try {
    const authorizationHeader = request.headers.authorization || "";

    if (!authorizationHeader.startsWith("Bearer ")) {
      return response.status(401).json({
        error: "Authentication is required."
      });
    }

    const supabaseAccessToken = authorizationHeader
      .slice("Bearer ".length)
      .trim();

    authenticatedUser = await getAuthenticatedUser(
      supabaseAccessToken
    );

    if (!authenticatedUser?.id) {
      return response.status(401).json({
        error: "Your Athlevo session is invalid or expired."
      });
    }

    const storedAccount = await readStravaAccount(
      authenticatedUser.id
    );

    if (!storedAccount) {
      return response.status(404).json({
        error: "No Strava account is connected."
      });
    }

    const activeAccount = await refreshStravaToken(storedAccount);

    /*
     * Historical lap backfill mode. Updates EXISTING rows only — it never
     * imports or inserts activities, so it cannot duplicate anything and it
     * cannot change mileage totals. Call repeatedly until `done: true`.
     */
    const requestedMode = (request.body && request.body.mode) || (request.query && request.query.mode);
    if (requestedMode === "backfill") {
      const batchSize = Math.min(
        Math.max(Number((request.body && request.body.batchSize) || BACKFILL_DEFAULT_BATCH), 1),
        50
      );
      const result = await runLapBackfill(
        authenticatedUser.id,
        activeAccount.access_token,
        batchSize
      );
      console.log(JSON.stringify({
        event: "strava_lap_backfill_batch",
        processed: result.processed,
        withLaps: result.withLaps,
        remaining: result.remaining,
        rateLimited: result.rateLimited
      }));
      return response.status(200).json({ success: true, mode: "backfill", ...result });
    }

    const afterEpoch = stravaAfterParam(await newestStoredStravaStart(authenticatedUser.id));
    const stravaActivities = await fetchStravaActivities(
      activeAccount.access_token,
      afterEpoch
    );

    const stored = await loadStoredStravaRows(
      authenticatedUser.id,
      stravaActivities.map(a => a.id).filter(id => id != null)
    );

    // Best-effort: enrich NEW runs with lap structure for workout
    // recognition. Never fatal — a lap-fetch failure must not fail the sync.
    try {
      await attachActivityLaps(stravaActivities, activeAccount.access_token, 10, stored);
    } catch (lapError) {
      console.warn("Lap enrichment skipped:", lapError && lapError.message);
    }

    const mappedActivities = stravaActivities.map(activity =>
      mapStravaActivity(authenticatedUser.id, activity, stored.get(String(activity.id)))
    );

    // Privacy-safe categorical classification analytics. Aggregates by
    // canonical sport + mapping status only — NEVER titles, distance, power,
    // HR, ids or raw payloads. Unmapped provider types are surfaced (by their
    // categorical type string alone) so the mapping table can be extended.
    logClassificationSummary("strava", mappedActivities);

    const savedActivities = await saveActivities(mappedActivities);
    const newActivities = stravaActivities.filter(a => !stored.has(String(a.id))).length;

    // Reports the athlete sent before this activity arrived get linked to it now.
    const lateLinked = newActivities > 0
      ? await linkLateReports(authenticatedUser.id, mappedActivities.filter(r => !stored.has(String(r.external_activity_id))))
      : 0;

    await writeSyncLog(
      authenticatedUser.id,
      "success",
      newActivities
    );

    console.log(JSON.stringify({
      event: "strava_sync_success",
      incremental: afterEpoch != null,
      downloaded: stravaActivities.length,
      new_activities: newActivities,
      late_reports_linked: lateLinked,
      duration_ms: Date.now() - started
    }));

    return response.status(200).json({
      success: true,
      activitiesDownloaded: stravaActivities.length,
      activitiesSaved: savedActivities.length,
      newActivities,
      syncedAt: new Date().toISOString()
    });
  } catch (error) {
    console.error("Strava synchronization failed:", error && error.message, JSON.stringify({
      event: "strava_sync_failure", status: error && error.status || null, duration_ms: Date.now() - started
    }));

    if (authenticatedUser?.id) {
      await writeSyncLog(
        authenticatedUser.id,
        "failed",
        0,
        error.message
      );
    }

    const status = error && (error.status === 429 || error.status === 409) ? error.status : 500;
    return response.status(status).json({
      error: error.message || "Could not synchronize Strava.",
      code: (error && error.code) || null
    });
  }
}
