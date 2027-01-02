import "../../lib/server/environmentGuard.js"; // keeps each deployment on its own database (see file)
import { environmentStatus } from "../../lib/server/environmentGuard.js";
import { handleCors } from "../../lib/server/cors.js";

/*
 * ══════════════════════════════════════════════════════════════════════
 *  Athlevo — Generic training-data provider gateway
 * ══════════════════════════════════════════════════════════════════════
 *
 *  ONE serverless function serving every non-Strava provider, routed by
 *  ?provider=<key>&action=<connect|callback|sync|disconnect|status>.
 *
 *  Why one function: Vercel Hobby allows 12 serverless functions and Athlevo
 *  uses 11. Three separate Intervals endpoints would break the deploy, so
 *  this file replaces the DORMANT api/terra/index.js (which had no UI, no
 *  webhook and a default-off flag) and keeps the count at 11 with one spare.
 *
 *  Strava is deliberately NOT routed here. Its connect/callback/sync flow is
 *  live, working and athlete-facing; moving it would risk a working feature
 *  for no benefit. Both providers write the same normalized `activities`
 *  rows, so the coaching engine cannot tell them apart — which is the point.
 *
 *  Security posture:
 *    · client secret and access tokens are read/written server-side only and
 *      are never returned to the browser or written to a log
 *    · OAuth state is HMAC-signed, bound to the Athlevo user, and expires
 *    · one external provider account cannot be linked to two Athlevo accounts
 *    · every log line is structured, correlated, and free of tokens/codes
 */

import crypto from "node:crypto";
import paymongoCheckoutHandler from "../../lib/server/paymongoCheckoutEndpoint.js";
import {
  coachingSignupCheckoutHandler, coachingSignupStatusHandler,
  guidedSignupCheckoutHandler, guidedSignupStatusHandler,
  planSignupCheckoutHandler, planSignupStatusHandler,
  vipSignupCheckoutHandler, vipSignupStatusHandler
} from "../../lib/server/planSignup.js";
import webinarRegisterHandler from "../../lib/server/webinarRegistration.js";
import {
  availabilityHandler as virtualRunAvailabilityHandler,
  registerHandler as virtualRunRegisterHandler,
  statusHandler as virtualRunStatusHandler
} from "../../lib/server/virtualRun.js";
import { adminHandler as virtualRunAdminHandler } from "../../lib/server/virtualRunAdmin.js";
import { waitlistHandler as virtualRunWaitlistHandler } from "../../lib/server/virtualRunWaitlist.js";
import diagnosticChatHandler from "../../lib/server/diagnosticChatEndpoint.js";
import coachAnonymousHandler from "../../lib/server/coachAnonymousEndpoint.js";
import anonymousHandoffHandler from "../../lib/server/anonymousHandoffEndpoint.js";
import whopClaimHandler from "../../lib/server/whopClaimEndpoint.js";
import { makeBusinessHandler } from "../../lib/server/business/endpoint.js";
import { linkWaiting } from "../../lib/server/whopInbox.js";
import { makeCoachingBillingHandler, makeSupabaseService } from "../../lib/server/whopCoachingEndpoint.js";
import { coachingBillingConfig, makeWhopV1Client } from "../../lib/server/whopCoachingBilling.js";
import { alertCheckout } from "../../lib/server/checkoutWatch.js";
import { stopCoachingCharges } from "../../lib/server/deletionBilling.js";
import { makeAccountReader } from "../../lib/server/business/accounts.js";
import { sendEmail as sendTransactionalEmail } from "../../lib/server/signupNotifications.js";
import { fuelAnalyzeMealHandler, fuelMealsHandler } from "../../lib/server/fuelEndpoint.js";
// Beta analytics aggregation (admin_analytics action). Folded into this
// gateway so the founder dashboard does not consume a separate Vercel
// serverless slot — keeping the Whop webhook within the Hobby 12-fn limit.
import {
  buildFunnel, computeRetention, activeUsers, classifySegments, topline, recentFailures
} from "../../lib/server/analyticsAggregation.js";

import { deriveActivitySyncStatus } from "../../lib/server/activitySyncStatus.js";
import { linkLateReports } from "../../lib/server/linkLateReports.js";
import { findExtraReport, readableExtraReports } from "../../lib/server/extraWorkouts.js";

/* ──────────────────── Coach Dashboard imports ─────────────────────────
 * Consolidated from the former api/coach-dashboard.js (removed to stay
 * within the Vercel Hobby 12-function limit). Actions are namespaced as
 * coaching_dashboard_roster, coaching_dashboard_athlete, coaching_dashboard_review.
 */
import {
  canAccessCoachDashboard,
  canManageOwnCoachInvites,
  isAdmin,
  resolveRole
} from "../../lib/server/coachRoles.js";
import {
  assignedAthleteIds,
  canCoachAccessAthlete,
  canCoachManageAthlete
} from "../../lib/server/coachAssignments.js";
import { classifyAttention } from "../../lib/server/attentionClassifier.js";
import {
  buildRosterEntry,
  buildAthleteOverview,
  deriveLastActiveAt
} from "../../lib/server/coachSanitize.js";
import { buildCoachAnalytics } from "../../lib/server/coachAnalytics.js";
import { buildCoachCheckIns } from "../../lib/server/coachCheckIns.js";
import {
  buildCoachNotes,
  canMutateCoachNote,
  validateCoachNoteCreate,
  validateCoachNotePatch
} from "../../lib/server/coachNotes.js";
import { validateCoachMessage, makeMessageStore, makeMessageStorage } from "../../lib/server/coachMessaging.js";
import { makePushService, PUSH_APPS } from "../../lib/server/pushNotifications.js";
import { makeMessageNotify } from "../../lib/server/messageNotify.js";
import {
  REPORT_EXECUTION_COLUMNS,
  REPORT_INBOX_DAYS,
  WORKOUT_REVIEW_PREFIX,
  acknowledgmentText,
  buildReportInbox,
  buildWorkoutReport,
  isReportReviewed,
  reportAlertKey,
  reviewedWorkoutsForAthlete,
  workoutReplyBody
} from "../../lib/server/workoutReports.js";
import {
  deleteScreenshots,
  isOwnScreenshotPath,
  listAthleteScreenshots,
  screenshotsEnabled,
  signScreenshots
} from "../../lib/server/workoutScreenshots.js";
import {
  INVITE_TTL_MS,
  generateJoinCode,
  normalizeJoinCode,
  validateJoinCode,
  generateInviteToken,
  hashInviteToken,
  isInviteExpired,
  normalizeInviteEmail,
  validateInviteEmail,
  validateInviteTransition
} from "../../lib/server/coachInvites.js";

/* ──────────────────── Athlete Mode imports ─────────────────────────────
 * Consolidated from the former api/athlete-mode.js (removed to stay
 * within the Vercel Hobby 12-function limit). Actions are namespaced as
 * athlete_coaching_mode, athlete_messages, athlete_request_adjustment.
 */
import { resolveCoachingMode, buildSafeCoachProfile } from "../../lib/server/coachingMode.js";
import { stripClientAuthorityFields, stampOwnership } from "../../lib/server/planAuthority.js";
import {
  addDateDays,
  buildCoachTrainingWeek,
  MAX_WORKOUTS_PER_DAY,
  nextFreeSlot,
  planWeekCopy,
  workoutInputFromRow,
  weekStartFor,
  canSafelyMutateCoachSession,
  dateKey,
  executionForSession,
  recentSkippedCount,
  sanitizeCoachWorkoutInput,
  withoutStructureColumn,
  withoutPublishColumns
} from "../../lib/server/coachTraining.js";
import { resolveAthletePaces } from "../../lib/server/coachPaces.js";
import { applySwaps, draftTrainingPlan, trainingLevel } from "../../lib/server/trainingEngine.js";
import { replyThen } from "../../lib/server/afterReply.js";
import { coachedRunDays, reportedRuns, reviewTrainingWeek } from "../../lib/server/trainingReview.js";
import { dedupeActivities } from "../../lib/server/assessmentReport.js";
import { deploymentEnvironment } from "../../lib/server/environmentGuard.js";
import { makeAssessmentHandler, ASSESSMENT_ACTIONS } from "../../lib/server/assessmentEndpoint.js";
import { paidForCoaching, PAYMENT_FIRST } from "../../lib/server/coachingPaid.js";
import { makeEngagement } from "../../lib/server/engagement/endpoint.js";
import { personalCoach } from "../../lib/server/personalCoach.js";
import { isTestAccount } from "../../lib/server/engagement/engine.js";
import { makeCoachStudioHandler } from "../../lib/server/coachStudio/endpoint.js";
import { requireAiConsent as requireAssessmentAiConsent } from "../../lib/server/aiConsent.js";
import { shapeRecentStrength, sanitizeLibraryItem, shapeLibraryRow, workoutInputFromTemplate } from "../../lib/server/coachWorkoutLibrary.js";
import { mapIntervals, normalizeIntervalLaps, toActivityRow, buildRecognitionFromRow, RECOGNITION_VERSION, isCurrentRecognitionVersion } from "../../lib/server/wearable/normalizer.js";
import { resolveDuplicates, mapProviderError, isIntervalsEnabled } from "../../lib/server/wearable/providers.js";
import {
  INTERVALS_AUTHORIZE_URL,
  INTERVALS_TOKEN_URL,
  INTERVALS_API_BASE,
  INTERVALS_SCOPE,
  getIntervalsRedirectUri,
  getAppReturnOrigin,
  isIntervalsConfigured
} from "../../lib/server/wearable/intervalsConfig.js";
import {
  createOAuthState,
  verifyOAuthState
} from "../../lib/server/oauthState.js";
import { makeWhopClient } from "../../lib/server/whopClient.js";
import {
  buildProviderTrendsResponse,
  dateRangeForTrends
} from "../../lib/server/providerTrends.js";
import { EMAIL_BRAND_HEADER } from "../../lib/server/emailBrand.js";
import { fetchWeatherContext } from "../../lib/server/weatherProvider.js";
import { deriveWeatherRisk } from "../../lib/server/weatherRisk.js";
import {
  extractStoredStreams,
  hasUsableStreams,
  normalizeProviderStreams,
  packStreamsForStore,
  availableGraphKeys,
  streamSampleCounts,
  payloadShapeKeys,
  intervalsActivityIdCandidates,
  intervalsStreamsQuery,
  parseIntervalsCsv,
  STRAVA_STREAM_KEYS,
  INTERVALS_STREAM_TYPES
} from "../../lib/server/activityStreams.js";

/*
 * Fuel photo analysis makes a vision-model call that can outlast the platform's
 * default function timeout, so the gateway is given the same 60 s ceiling the
 * other AI-backed functions already use (api/coach.js, api/training/generate-plan.js).
 * Every other gateway action returns in well under a second and is unaffected.
 */
export const maxDuration = 60;

/* ───────────────────────────── logging ──────────────────────────────── */

/*
 * Structured, privacy-safe logs. The allowlist below is the ONLY thing that
 * can ever be logged — tokens, codes, secrets and activity payloads are not
 * on it, so they cannot leak through a careless call site.
 */
const LOG_SAFE = new Set([
  "event", "correlationId", "provider", "status", "code", "httpStatus",
  "imported", "skipped", "failed", "duplicatesMarked", "windows",
  "durationMs", "reason", "hasLaps", "oldest", "newest",
  // Import diagnostics: counts and shape only — never activity values.
  "returnedByApi", "unparseableWindows", "count", "scanned", "analyzed",
  /*
   * Post-consent callback diagnostics. Booleans, statuses and ORIGINS only.
   * The authorization code, tokens, client secret, signed-state contents and
   * completion token are deliberately absent and must stay absent.
   */
  "invoked", "method", "pathname", "action", "hasCode", "hasState", "hasError",
  "stateValid", "tokenExchangeAttempted", "tokenHttpStatus",
  "pendingWriteAttempted", "pendingWriteOk", "pendingHttpStatus",
  "finalRedirectState", "returnOrigin", "redirectUriOrigin",
  "redirectUriSource", "originsMatch",
  // Ownership outcomes only. Raw Athlevo/provider identifiers are forbidden.
  "ownerExistsInAuth",
  "ownershipDecision", "ownershipLookupOk", "pendingRow"
]);

function log(event, fields = {}) {
  const safe = { event };
  for (const [k, v] of Object.entries(fields)) if (LOG_SAFE.has(k)) safe[k] = v;
  console.log(JSON.stringify(safe));
}

function newCorrelationId() {
  return crypto.randomBytes(8).toString("hex");
}

/* ──────────────────────────── supabase ──────────────────────────────── */

function sbHeaders() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
}

async function getAuthenticatedUser(accessToken) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase server configuration is missing.");
  const res = await fetch(`${url}/auth/v1/user`, {
    headers: { Authorization: `Bearer ${accessToken}`, apikey: key }
  });
  if (!res.ok) return null;
  return res.json();
}

async function requireUser(request) {
  const header = request.headers.authorization || "";
  if (!header.startsWith("Bearer ")) return null;
  const token = header.slice("Bearer ".length).trim();
  if (!token) return null;
  return getAuthenticatedUser(token);
}

/* ──────────────────── provider_accounts persistence ─────────────────── */

async function readProviderAccount(userId, provider) {
  const url = process.env.SUPABASE_URL;
  const res = await fetch(
    `${url}/rest/v1/provider_accounts?user_id=eq.${encodeURIComponent(userId)}` +
    `&provider=eq.${encodeURIComponent(provider)}&limit=1`,
    { headers: sbHeaders() }
  );
  if (!res.ok) return null;
  const rows = await res.json();
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}

// Who (if anyone) already owns this external provider account?
//
// AUTHORITATIVE by construction. Only a live connection matches: actionDisconnect
// nulls provider_athlete_id when an athlete disconnects, so a disconnected row can
// never be returned here. A hit therefore means "some Athlevo account still holds a
// real connection to this Intervals identity" — which is exactly the claim the
// ALREADY_LINKED guard is allowed to act on. Selects user_id ONLY; no token leaves
// the database.
async function findOwnerByProviderAthlete(provider, athleteId) {
  const url = process.env.SUPABASE_URL;
  try {
    const res = await fetch(
      `${url}/rest/v1/provider_accounts?provider=eq.${encodeURIComponent(provider)}` +
      `&provider_athlete_id=eq.${encodeURIComponent(String(athleteId))}&select=user_id&limit=1`,
      { headers: sbHeaders() }
    );
    if (!res.ok) return { ok: false, userId: null };
    const rows = await res.json();
    return { ok: true, userId: rows[0] ? String(rows[0].user_id) : null };
  } catch {
    return { ok: false, userId: null };
  }
}

/*
 * Does this Athlevo user still exist in auth.users?
 *
 * This is the line between "another ACTIVE account owns the athlete" (refuse) and
 * "a dead/orphaned account left a claim behind" (reclaimable). Uses the GoTrue
 * admin endpoint with the service role — the user object never leaves the server
 * and is never logged.
 *
 * FAIL CLOSED. Reclaim is permitted ONLY on a definitive 404. Any other outcome
 * (200, 5xx, network error, malformed) is treated as "still exists" so an
 * uncertain lookup can never relink a live account to a second user.
 *
 * `obs` is an OBSERVABILITY SINK ONLY. It records whether the lookup was
 * definitive, because the returned boolean deliberately collapses "exists"
 * and "could not tell" into the same fail-closed `true`. Writing to it
 * changes no branch and no return value.
 */
async function authUserExists(userId, obs) {
  const url = process.env.SUPABASE_URL;
  if (!userId) return false;
  try {
    const res = await fetch(
      `${url}/auth/v1/admin/users/${encodeURIComponent(String(userId))}`,
      { headers: sbHeaders() }
    );
    if (obs) obs.ownerExistsInAuth = res.status === 404 ? false : (res.ok ? true : "unknown");
    if (res.status === 404) return false;   // the ONLY signal that permits reclaim
    return true;                            // exists, or unknown → treat as active
  } catch {
    if (obs) obs.ownerExistsInAuth = "unknown";
    return true;                            // unknown → never reclaim
  }
}

/*
 * Ownership decision for one Intervals identity and one claiming Athlevo user.
 * Pure policy over the two lookups above; performs no writes. Returns:
 *
 *   { ok:false }                    → the ownership lookup itself failed (retry later)
 *   { ok:true, decision:'clear' }   → no authoritative owner → the claimant may take it
 *   { ok:true, decision:'self' }    → the claimant already owns it → reconnect
 *   { ok:true, decision:'blocked' } → another ACTIVE account owns it → ALREADY_LINKED
 *   { ok:true, decision:'reclaim', staleUserId }
 *                                   → the only owner is orphaned (gone from
 *                                     auth.users) → the claimant may reclaim it
 *
 * `obs` is an OBSERVABILITY SINK ONLY — it records the two lookup results and
 * the resulting label so a call site can log WHY a decision came out the way it
 * did. It is never read back here and influences no branch.
 */
async function decideOwnership(provider, athleteId, claimantUserId, obs) {
  const owner = await findOwnerByProviderAthlete(provider, athleteId);
  if (obs) {
    obs.ownershipLookupOk = owner.ok;
    obs.ownerUserId = owner.ok ? (owner.userId || null) : null;
    obs.ownerExistsInAuth = "not_checked";
    obs.ownershipDecision = null;
  }
  if (!owner.ok) return { ok: false };
  if (!owner.userId) {
    if (obs) { obs.ownerExistsInAuth = null; obs.ownershipDecision = "clear"; }
    return { ok: true, decision: "clear" };
  }
  if (owner.userId === String(claimantUserId)) {
    if (obs) obs.ownershipDecision = "self";
    return { ok: true, decision: "self" };
  }
  // A different account holds the authoritative row. It may block ONLY if that
  // account still exists; an orphaned row must never freeze the athlete forever.
  const prevExists = await authUserExists(owner.userId, obs);
  if (obs) obs.ownershipDecision = prevExists ? "blocked" : "reclaim";
  return prevExists
    ? { ok: true, decision: "blocked" }
    : { ok: true, decision: "reclaim", staleUserId: owner.userId };
}

/*
 * Remove an orphaned provider_accounts claim so one Intervals identity is never
 * owned by two rows. Called ONLY after decideOwnership() has proven the owner is
 * gone from auth.users. Scoped to (provider, athlete, the specific stale user),
 * so a live connection can never be touched. return=minimal → no token is read
 * back. (Deleting the auth.users row would normally cascade this away; this is
 * the belt-and-braces path for a claim that outlived its owner.)
 */
async function releaseOrphanedOwnership(provider, athleteId, staleUserId) {
  if (!staleUserId) return false;
  const url = process.env.SUPABASE_URL;
  try {
    const res = await fetch(
      `${url}/rest/v1/provider_accounts?provider=eq.${encodeURIComponent(provider)}` +
      `&provider_athlete_id=eq.${encodeURIComponent(String(athleteId))}` +
      `&user_id=eq.${encodeURIComponent(String(staleUserId))}`,
      { method: "DELETE", headers: { ...sbHeaders(), Prefer: "return=minimal" } }
    );
    return res.ok;
  } catch {
    return false;
  }
}

/*
 * Sweep abandoned pending handoffs for this Intervals identity that belong to a
 * DIFFERENT account than the one now connecting. A never-finalized attempt from
 * another user (the i652649 / 281d9a23 orphan) has no authority — it is not a
 * connection — so it must never linger as a phantom claim. The claimant's own
 * fresh pending row is left untouched. Best-effort; never blocks the flow.
 */
async function purgeForeignPendingForAthlete(provider, athleteId, keepUserId) {
  const url = process.env.SUPABASE_URL;
  try {
    await fetch(
      `${url}/rest/v1/pending_provider_connections?provider=eq.${encodeURIComponent(provider)}` +
      `&provider_athlete_id=eq.${encodeURIComponent(String(athleteId))}` +
      `&user_id=neq.${encodeURIComponent(String(keepUserId))}`,
      { method: "DELETE", headers: { ...sbHeaders(), Prefer: "return=minimal" } }
    );
  } catch (e) { /* housekeeping only */ }
}


async function upsertProviderAccount(row) {
  const url = process.env.SUPABASE_URL;
  const res = await fetch(
    `${url}/rest/v1/provider_accounts?on_conflict=user_id,provider`,
    {
      method: "POST",
      headers: { ...sbHeaders(), Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify([{ ...row, updated_at: new Date().toISOString() }])
    }
  );
  if (!res.ok) {
    // Previously this returned a bare false, so a schema/constraint rejection
    // was indistinguishable from a network failure.
    let code = "";
    try {
      const body = await res.json();
      code = String(body && body.code || "").slice(0, 12);   // e.g. "42P10", "42703"
    } catch (e) {}
    log("provider_write_failed", { provider: row.provider, httpStatus: res.status, code });
  }
  return res.ok;
}

async function patchProviderAccount(id, patch) {
  const url = process.env.SUPABASE_URL;
  const res = await fetch(`${url}/rest/v1/provider_accounts?id=eq.${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { ...sbHeaders(), Prefer: "return=minimal" },
    body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() })
  });
  return res.ok;
}


/* ═══════════════ pending connections (secure OAuth handoff) ══════════ */

/*
 * The provider callback cannot authenticate the browser — a redirect from
 * Intervals.icu carries no Supabase Bearer token. So credentials are parked
 * here, encrypted, and promoted to provider_accounts only by an authenticated
 * finalize call whose user.id matches the account that started the flow.
 */

const PENDING_TTL_MS = 8 * 60 * 1000;   // 8 minutes: long enough to sign in again

/*
 * Derived from OAUTH_STATE_SECRET with a distinct info string, so encryption
 * and state-signing never share key material and no new env var is required.
 * PROVIDER_ENCRYPTION_KEY overrides it if operators prefer a separate key.
 */
function encryptionKey() {
  const explicit = process.env.PROVIDER_ENCRYPTION_KEY;
  if (explicit) return crypto.createHash("sha256").update(explicit).digest();
  const base = process.env.OAUTH_STATE_SECRET;
  if (!base) throw new Error("Server encryption secret is not configured.");
  return crypto.hkdfSync("sha256", Buffer.from(base, "utf8"),
    Buffer.alloc(0), Buffer.from("athlevo:provider:pending:v1", "utf8"), 32);
}

function encryptPayload(obj) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", Buffer.from(encryptionKey()), iv);
  const ct = Buffer.concat([cipher.update(JSON.stringify(obj), "utf8"), cipher.final()]);
  return [iv.toString("base64url"), cipher.getAuthTag().toString("base64url"),
          ct.toString("base64url")].join(".");
}

/*
 * Returns null on ANY tampering. GCM's auth tag makes a modified ciphertext
 * throw rather than decrypt to attacker-chosen plaintext.
 */
function decryptPayload(packed) {
  try {
    const [ivB, tagB, ctB] = String(packed).split(".");
    if (!ivB || !tagB || !ctB) return null;
    const d = crypto.createDecipheriv("aes-256-gcm", Buffer.from(encryptionKey()),
      Buffer.from(ivB, "base64url"));
    d.setAuthTag(Buffer.from(tagB, "base64url"));
    return JSON.parse(Buffer.concat([d.update(Buffer.from(ctB, "base64url")), d.final()]).toString("utf8"));
  } catch { return null; }
}

// The DB stores only the hash; the raw token lives in the URL and nowhere else.
const hashToken = (raw) => crypto.createHash("sha256").update(String(raw)).digest("hex");

async function createPendingConnection({ userId, provider, athleteId, credentials }) {
  const url = process.env.SUPABASE_URL;
  const raw = crypto.randomBytes(32).toString("base64url");
  const res = await fetch(`${url}/rest/v1/pending_provider_connections`, {
    method: "POST",
    headers: { ...sbHeaders(), Prefer: "return=minimal" },
    body: JSON.stringify([{
      token_hash: hashToken(raw),
      user_id: userId,
      provider,
      provider_athlete_id: String(athleteId),
      payload_encrypted: encryptPayload(credentials),
      expires_at: new Date(Date.now() + PENDING_TTL_MS).toISOString()
    }])
  });
  if (!res.ok) {
    // A missing table, a schema mismatch and a network fault are all invisible
    // behind a bare null. Machine code and status only — never the payload.
    let code = "";
    try { const b = await res.json(); code = String((b && b.code) || "").slice(0, 12); }
    catch (e) {}
    log("intervals_pending_write_failed", {
      provider, pendingHttpStatus: res.status, code, pendingWriteOk: false
    });
  }
  return res.ok ? raw : null;
}

/*
 * ATOMIC single-use consume.
 *
 * The `consumed_at=is.null` filter is what makes this replay- and race-safe:
 * Postgres serialises the two UPDATEs, so of N concurrent finalize calls
 * exactly one matches an unconsumed row and the rest come back empty. The
 * check is done BY THE DATABASE, not by a read-then-write in JS.
 */
async function consumePendingConnection(rawToken) {
  const url = process.env.SUPABASE_URL;
  const res = await fetch(
    `${url}/rest/v1/pending_provider_connections` +
    `?token_hash=eq.${encodeURIComponent(hashToken(rawToken))}&consumed_at=is.null`,
    {
      method: "PATCH",
      headers: { ...sbHeaders(), Prefer: "return=representation" },
      body: JSON.stringify({ consumed_at: new Date().toISOString() })
    }
  );
  if (!res.ok) return { ok: false, code: "LOOKUP_FAILED" };
  const rows = await res.json();
  const row = Array.isArray(rows) && rows[0] ? rows[0] : null;
  // Absent, already consumed, or never existed — all indistinguishable by
  // design, so a probe cannot tell a used token from a forged one.
  if (!row) return { ok: false, code: "COMPLETION_INVALID" };
  if (new Date(row.expires_at).getTime() < Date.now()) {
    return { ok: false, code: "COMPLETION_EXPIRED" };
  }
  const credentials = decryptPayload(row.payload_encrypted);
  if (!credentials) return { ok: false, code: "COMPLETION_INVALID" };
  return { ok: true, row, credentials };
}

// Best-effort housekeeping; never blocks or fails a request.
async function purgeExpiredPending() {
  const url = process.env.SUPABASE_URL;
  try {
    await fetch(
      `${url}/rest/v1/pending_provider_connections?expires_at=lt.${encodeURIComponent(new Date().toISOString())}`,
      { method: "DELETE", headers: { ...sbHeaders(), Prefer: "return=minimal" } });
  } catch (e) { /* housekeeping only */ }
}

/*
 * Delete a specific consumed pending row by its id. Called ONLY after the
 * provider_accounts upsert succeeds — if the upsert fails the consumed row
 * stays so an operator can investigate (it is already burned and cannot be
 * replayed). Best-effort: a failed delete is harmless because purgeExpired
 * will catch it later once it passes its TTL.
 */
async function deletePendingConnection(rowId) {
  if (!rowId) return;
  const url = process.env.SUPABASE_URL;
  try {
    await fetch(
      `${url}/rest/v1/pending_provider_connections?id=eq.${encodeURIComponent(rowId)}`,
      { method: "DELETE", headers: { ...sbHeaders(), Prefer: "return=minimal" } });
  } catch (e) { /* best-effort */ }
}

/* ───────────────────────── activity persistence ─────────────────────── */

/*
 * Upsert on (source, external_activity_id) — the SAME identity Strava uses.
 * Re-importing an activity updates it in place, so repeated syncs are
 * idempotent and can never create a second copy of the same activity.
 */
async function saveActivities(rows) {
  if (!rows.length) return [];
  const url = process.env.SUPABASE_URL;
  const res = await fetch(
    `${url}/rest/v1/activities?on_conflict=source,external_activity_id`,
    {
      method: "POST",
      headers: { ...sbHeaders(), Prefer: "resolution=merge-duplicates,return=representation" },
      body: JSON.stringify(rows)
    }
  );
  if (!res.ok) throw new Error(`Could not save imported activities (${res.status}).`);
  return res.json();
}

// Existing rows in the same time window, for cross-provider matching.
async function loadNeighbourActivities(userId, oldestIso, newestIso) {
  const url = process.env.SUPABASE_URL;
  const res = await fetch(
    `${url}/rest/v1/activities?user_id=eq.${encodeURIComponent(userId)}` +
    `&start_date=gte.${encodeURIComponent(oldestIso)}` +
    `&start_date=lte.${encodeURIComponent(newestIso)}` +
    `&select=id,source,external_activity_id,sport_type,start_date,distance_meters,` +
    `moving_time_seconds,average_heartrate,max_heartrate,created_at,updated_at,raw_data`,
    { headers: sbHeaders() }
  );
  if (!res.ok) return [];
  const rows = await res.json();
  return Array.isArray(rows) ? rows : [];
}

/*
 * Flags a duplicate WITHOUT deleting it. The row keeps all of its data and
 * provenance; it is simply excluded from training totals at load time. One
 * flag cleared restores it, so this decision is always reversible.
 */
async function markSuperseded(rowId, existingRawData, supersededBy, reason) {
  const url = process.env.SUPABASE_URL;
  const raw = { ...(existingRawData || {}), superseded: true, superseded_by: supersededBy, superseded_reason: reason };
  const res = await fetch(`${url}/rest/v1/activities?id=eq.${encodeURIComponent(rowId)}`, {
    method: "PATCH",
    headers: { ...sbHeaders(), Prefer: "return=minimal" },
    body: JSON.stringify({ raw_data: raw, updated_at: new Date().toISOString() })
  });
  return res.ok;
}

/* ─────────────────────── Intervals.icu API calls ────────────────────── */

/*
 * Every Intervals.icu call goes through here. `meta` is an optional sink that
 * records what actually happened on the wire (status, shape, count) so a
 * "returned nothing" outcome can be told apart from a "returned something we
 * failed to parse" outcome. Never records the token or any activity values.
 */
async function intervalsFetch(path, accessToken, meta) {
  const res = await fetch(`${INTERVALS_API_BASE}${path}`, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" }
  });
  if (meta) {
    meta.httpStatus = res.status;
    meta.contentType = res.headers.get("content-type") || null;
  }
  /*
   * 401 and 403 mean DIFFERENT things and must not be conflated.
   *
   *   401 Unauthorized → the credential is bad, missing or revoked. The
   *                      athlete must reconnect. This is a token problem.
   *   403 Forbidden    → the credential is VALID but not permitted to touch
   *                      this resource. On Intervals.icu that is normally a
   *                      missing scope: Athlevo requests activity + wellness
   *                      reads, so settings endpoints legitimately return 403.
   *
   * Treating 403 as an expired token is what made a healthy connection look
   * broken. Only 401 may flip an account to reconnect_required.
   */
  if (res.status === 401) {
    const err = new Error("unauthorized");
    err.authExpired = true;
    throw err;
  }
  if (res.status === 403) {
    const err = new Error("forbidden");
    err.forbidden = true;   // insufficient scope — NOT a credential failure
    throw err;
  }
  if (res.status === 429) {
    const err = new Error("rate limit");
    err.rateLimited = true;
    throw err;
  }
  if (!res.ok) {
    // Capture a truncated body so a 4xx/5xx reason is visible instead of
    // collapsing to a bare status code.
    if (meta) {
      try { meta.errorBody = (await res.text()).slice(0, 300); } catch (e) {}
    }
    const err = new Error(`Intervals.icu request failed (${res.status}).`);
    err.httpStatus = res.status;
    throw err;
  }

  const body = await res.json();
  if (meta) {
    meta.isArray = Array.isArray(body);
    meta.count = Array.isArray(body) ? body.length : null;
    // Shape only — the KEYS of the response, never the values. Enough to spot
    // a wrapped payload (e.g. {activities:[…]}) without leaking training data.
    if (!Array.isArray(body) && body && typeof body === "object") {
      meta.objectKeys = Object.keys(body).slice(0, 20);
    }
    /*
     * An EMPTY array and an unexpected 200 payload both produced count 0 and
     * were indistinguishable. Record a short raw sample so "Intervals really
     * returned []" can be told apart from "Intervals returned something we
     * did not parse". Truncated; contains no tokens.
     */
    if (Array.isArray(body) && body.length === 0) {
      meta.rawSample = JSON.stringify(body).slice(0, 120);
    }
  }
  return body;
}

/*
 * Intervals.icu documents athlete id "0" as "the athlete this token belongs
 * to". We prefer it, but fall back to the id captured at OAuth time if a
 * probe with "0" comes back empty — cheap insurance against the shorthand
 * behaving differently for third-party OAuth tokens than for personal keys.
 */
function activitiesPath(athleteId, oldest, newest) {
  return `/athlete/${encodeURIComponent(athleteId)}/activities` +
    `?oldest=${oldest}&newest=${newest}`;
}

function wellnessPath(athleteId, oldest, newest) {
  return `/athlete/${encodeURIComponent(athleteId)}/wellness` +
    `?oldest=${oldest}&newest=${newest}`;
}

function accountHasScope(account, requiredScope) {
  const granted = String(account && account.scope || "")
    .split(/[\s,]+/)
    .map(scope => scope.trim().toUpperCase())
    .filter(Boolean);
  return granted.includes(String(requiredScope).toUpperCase());
}

const ymd = (d) => new Date(d).toISOString().slice(0, 10);

/*
 * Interval/lap structure. Intervals.icu computes detected intervals per
 * activity — genuinely richer than a Strava summary, because it segments the
 * workout even when the athlete never pressed the lap button.
 *
 * This is best-effort by design: a missing or changed endpoint must degrade
 * to "no laps for this activity", never fail the whole sync. The activity
 * still imports and still classifies from its summary evidence.
 */
async function fetchIntervalLaps(activityId, accessToken) {
  try {
    const data = await intervalsFetch(`/activity/${encodeURIComponent(activityId)}/intervals`, accessToken);
    const list = Array.isArray(data) ? data
      : (Array.isArray(data && data.icu_intervals) ? data.icu_intervals : null);
    return normalizeIntervalLaps(list);
  } catch (error) {
    if (error && error.authExpired) throw error;   // real auth problem: bubble up
    return null;                                    // anything else: no laps
  }
}

/* ═══════════════════════════ ACTION: connect ═════════════════════════ */

async function actionConnect(request, response, cid) {
  const user = await requireUser(request);
  if (!user?.id) return response.status(401).json({ error: "Authentication is required." });

  if (!isIntervalsConfigured()) {
    log("intervals_oauth_failure", { correlationId: cid, provider: "intervals", code: "NOT_CONFIGURED" });
    return response.status(503).json({
      error: "Intervals.icu connection isn't available right now. Please try again later.",
      code: "PROVIDER_NOT_CONFIGURED"
    });
  }

  const { uri: redirectUri } = getIntervalsRedirectUri();
  const requestedReturnTarget = request.body?.return_target;
  if (
    requestedReturnTarget !== undefined &&
    requestedReturnTarget !== "web" &&
    requestedReturnTarget !== "ios"
  ) {
    return response.status(400).json({
      error: "Invalid return target.",
      code: "INVALID_RETURN_TARGET"
    });
  }
  const state = createOAuthState(
    {
      userId: user.id,
      provider: "intervals",
      issuedAt: Date.now(),
      returnTarget: requestedReturnTarget || "web"
    },
    process.env.OAUTH_STATE_SECRET
  );

  const authorizeUrl = new URL(INTERVALS_AUTHORIZE_URL);
  /*
   * REQUIRED by OAuth 2.0 §4.1.1. Without it the authorization server has no
   * declared grant type, rejects the request on its own error page, and never
   * redirects to redirect_uri — so our callback never runs, no connection is
   * ever parked, and the client has nothing to finalize. Its absence looked
   * like a client bug for four investigations. api/strava/connect.js has
   * always set it; this endpoint never did.
   */
  authorizeUrl.searchParams.set("response_type", "code");
  authorizeUrl.searchParams.set("client_id", process.env.INTERVALS_CLIENT_ID);
  authorizeUrl.searchParams.set("redirect_uri", redirectUri);
  authorizeUrl.searchParams.set("scope", INTERVALS_SCOPE);
  authorizeUrl.searchParams.set("state", state);

  log("intervals_oauth_start", { correlationId: cid, provider: "intervals" });
  return response.status(200).json({ authorizationUrl: authorizeUrl.toString() });
}

/* ═══════════════════════════ ACTION: callback ════════════════════════ */

async function actionCallback(request, response, cid) {
  const origin = getAppReturnOrigin();
  let returnTarget = "web";

  /*
   * TEMPORARY POST-CONSENT DIAGNOSTICS.
   *
   * Production reaches the Intervals consent screen, the athlete approves, and
   * the browser comes back to Athlevo on the Today page with no connection and
   * no client-side trail. That is consistent with this function never running
   * AND with it running and bouncing the browser to a different origin — the
   * two cannot be told apart from the client. So the server says which.
   *
   * ORIGIN DIVERGENCE is the specific thing worth watching: the OUTBOUND
   * redirect_uri may come from INTERVALS_REDIRECT_URI, while the RETURN origin
   * is fixed to canonical HTTPS Athlevo (see intervalsConfig.js). Comparing
   * them proves an environment override cannot silently redirect the athlete
   * to a preview or other origin after OAuth.
   *
   * Origins and booleans only. No code, token, secret, state body or
   * completion token is ever recorded.
   */
  const q0 = request.query || {};
  let redirectUriOrigin = null, redirectUriSource = null;
  try {
    const info = getIntervalsRedirectUri();
    redirectUriSource = info.source;
    redirectUriOrigin = info.uri ? new URL(info.uri).origin : null;
  } catch (e) { /* diagnostics must never break the flow */ }

  const returnOrigin = origin ? (() => {
    try { return new URL(origin).origin; } catch (e) { return "unparseable"; }
  })() : "unset";

  log("intervals_callback_invoked", {
    correlationId: cid, provider: "intervals", invoked: true,
    method: request.method || null,
    pathname: "/api/providers",
    action: "callback",
    hasCode: Boolean(q0.code),
    hasState: Boolean(q0.state),
    hasError: Boolean(q0.error),
    returnOrigin,
    redirectUriOrigin,
    redirectUriSource,
    // The decisive comparison.
    originsMatch: Boolean(redirectUriOrigin) && redirectUriOrigin === returnOrigin
  });

  const backToApp = (status, message, reason, completion) => {
    log("intervals_callback_redirect", {
      correlationId: cid, provider: "intervals",
      finalRedirectState: status, returnOrigin
    });
    const native = returnTarget === "ios";
    const target = new URL(native
      ? "athlevo://provider/callback"
      : `${origin}/index.html`);
    if (native) {
      target.searchParams.set("provider", "intervals");
      target.searchParams.set("result", status);
    } else {
      target.searchParams.set("intervals", status);
    }
    if (!native && message) target.searchParams.set("message", message);
    // A machine-readable reason so the app can react correctly rather than
    // inferring the cause from prose. Never contains athlete data.
    if (!native && reason) target.searchParams.set("reason", reason);
    // Opaque, single-use, short-lived. Never a provider credential.
    if (completion) target.searchParams.set("completion", completion);
    response.setHeader("Location", target.toString());
    return response.status(302).end();
  };

  const q = request.query || {};
  const payload = verifyOAuthState(q.state, process.env.OAUTH_STATE_SECRET, {
    provider: "intervals"
  });
  if (payload?.returnTarget === "ios") returnTarget = "ios";

  log("intervals_callback_state", { correlationId: cid, provider: "intervals",
    stateValid: Boolean(payload) });

  if (!payload) {
    // Covers tampered, forged, replayed-after-expiry and missing state.
    log("intervals_oauth_failure", { correlationId: cid, provider: "intervals", code: "INVALID_STATE" });
    return backToApp("failed", "That connection link expired. Please try connecting again.");
  }
  // The athlete declined on Intervals.icu — not an error, just a choice, but
  // it still requires the valid state that bound the user and return channel.
  if (q.error) {
    log("intervals_oauth_failure", { correlationId: cid, provider: "intervals", code: "ACCESS_DENIED" });
    return backToApp("cancelled", "Intervals.icu connection was cancelled.");
  }
  if (!q.code) {
    log("intervals_oauth_failure", { correlationId: cid, provider: "intervals", code: "NO_CODE" });
    return backToApp("failed", "Intervals.icu didn't complete the connection — please try again.");
  }

  let token;
  try {
    const { uri: redirectUri } = getIntervalsRedirectUri();
    const res = await fetch(INTERVALS_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: process.env.INTERVALS_CLIENT_ID,
        client_secret: process.env.INTERVALS_CLIENT_SECRET,
        code: String(q.code),
        grant_type: "authorization_code",
        redirect_uri: redirectUri
      })
    });
    log("intervals_callback_token", { correlationId: cid, provider: "intervals",
      tokenExchangeAttempted: true, tokenHttpStatus: res.status });

    if (!res.ok) {
      // Log the STATUS only — the body sits next to token material.
      log("intervals_oauth_failure", { correlationId: cid, provider: "intervals", code: "TOKEN_EXCHANGE", httpStatus: res.status });
      return backToApp("failed", "We couldn't complete the Intervals.icu connection. Please try again.");
    }
    token = await res.json();
  } catch {
    log("intervals_oauth_failure", { correlationId: cid, provider: "intervals", code: "TOKEN_NETWORK" });
    return backToApp("failed", "We couldn't reach Intervals.icu. Please try again in a moment.");
  }

  const athleteId = token && token.athlete && token.athlete.id ? String(token.athlete.id) : null;
  if (!token.access_token || !athleteId) {
    log("intervals_oauth_failure", { correlationId: cid, provider: "intervals", code: "TOKEN_SHAPE" });
    return backToApp("failed", "Intervals.icu returned an unexpected response. Please try again.");
  }

  /*
   * Ownership. If this Intervals.icu athlete is already linked to a DIFFERENT
   * Athlevo account, refuse. The message never reveals which account holds
   * it — that would leak account existence to anyone who can run the flow.
   * Re-connecting the SAME athlete to the SAME Athlevo user is allowed and is
   * exactly how reconnect works (Intervals.icu issues a fresh token, which
   * replaces the old one).
   */
  /*
   * OWNERSHIP OBSERVABILITY (diagnostic only — changes no branch below).
   *
   * `userId` here is the claimant carried in the SIGNED STATE, i.e. the account
   * that was authenticated when the flow started. A callback is a redirect from
   * Intervals.icu and carries no Authorization header, so no session-derived
   * user id exists at this point — which is precisely why the event name says
   * "callback" and finalize has its own event.
   */
  const own = {};
  const ownership = await decideOwnership("intervals", athleteId, payload.userId, own);
  log("intervals_callback_ownership", {
    correlationId: cid, provider: "intervals",
    ownerExistsInAuth: own.ownerExistsInAuth ?? "not_checked",
    ownershipDecision: own.ownershipDecision ?? null,
    ownershipLookupOk: own.ownershipLookupOk ?? false,
    pendingRow: "not_yet"
  });
  if (!ownership.ok) {
    log("intervals_oauth_failure", { correlationId: cid, provider: "intervals", code: "OWNERSHIP_LOOKUP",
      ownershipDecision: null });
    return backToApp("failed", "We couldn't save the connection just now. Please try again in a moment.");
  }
  if (ownership.decision === "blocked") {
    // Another account that STILL EXISTS owns this athlete. Refuse — one active
    // Intervals identity can never belong to two active Athlevo users.
    log("intervals_oauth_failure", { correlationId: cid, provider: "intervals", code: "ALREADY_LINKED",
      ownerExistsInAuth: own.ownerExistsInAuth ?? "not_checked",
      ownershipDecision: "blocked", pendingRow: "not_created" });
    return backToApp(
      "failed",
      "This Intervals.icu account is already connected to another Athlevo account.",
      "already_linked"
    );
  }
  if (ownership.decision === "reclaim") {
    // The only claim is an orphan whose owner is gone from auth.users. Note it
    // and fall through — the AUTHORITATIVE reclaim (row deletion + write) happens
    // in finalize, where the caller's identity is proven.
    log("intervals_ownership_reclaim", { correlationId: cid, provider: "intervals", status: "callback",
      ownerExistsInAuth: own.ownerExistsInAuth ?? "not_checked",
      ownershipDecision: "reclaim" });
  }

  /*
   * DO NOT WRITE provider_accounts HERE.
   *
   * This request is a redirect from Intervals.icu. It has no Authorization
   * header, so we cannot know which Athlevo account is signed into the browser
   * right now — only which one STARTED the flow, minutes ago. Saving here
   * trusted that assumption and silently wrote the row to the wrong user when
   * the session had changed.
   *
   * Instead: park the credentials encrypted, hand the browser an opaque
   * one-time token, and let the AUTHENTICATED finalize call decide.
   */
  log("intervals_callback_pending", { correlationId: cid, provider: "intervals",
    pendingWriteAttempted: true });

  const completion = await createPendingConnection({
    userId: payload.userId,
    provider: "intervals",
    athleteId,
    credentials: {
      access_token: token.access_token,
      refresh_token: null,        // Intervals.icu issues no refresh tokens
      token_expires_at: null,
      scope: token.scope || INTERVALS_SCOPE
    }
  });

  log("intervals_callback_pending_result", { correlationId: cid, provider: "intervals",
    pendingWriteOk: Boolean(completion) });

  // Ties the pending-row outcome to the ownership decision that allowed it.
  log("intervals_callback_outcome", {
    correlationId: cid, provider: "intervals",
    ownerExistsInAuth: own.ownerExistsInAuth ?? "not_checked",
    ownershipDecision: own.ownershipDecision ?? null,
    pendingRow: completion ? "created" : "not_created",
    finalRedirectState: completion ? "pending" : "failed",
    code: completion ? null : "PENDING_PERSIST"
  });

  if (!completion) {
    log("intervals_oauth_failure", { correlationId: cid, provider: "intervals", code: "PENDING_PERSIST" });
    return backToApp("failed", "We connected to Intervals.icu but couldn't save it. Please try again.");
  }

  purgeExpiredPending();   // fire-and-forget housekeeping
  // Drop any abandoned handoff for this athlete left by a different account, so
  // a never-finalized orphan attempt cannot masquerade as a claim later.
  purgeForeignPendingForAthlete("intervals", athleteId, payload.userId);

  /*
   * Only the opaque completion token travels in the URL. It is a random
   * 32-byte value; the database holds only its SHA-256. No provider token,
   * athlete id, or user id is exposed to the browser, history, or referrer.
   */
  log("intervals_oauth_pending", { correlationId: cid, provider: "intervals" });
  return backToApp("pending", null, null, completion);
}

/* ═════════════════════════════ ACTION: sync ══════════════════════════ */

// Bounded windows: never an unbounded full-history fetch.
const FIRST_SYNC_DAYS = 180;   // initial import horizon
const OVERLAP_DAYS = 3;        // re-check recent days for late edits
const MAX_WINDOW_DAYS = 90;    // Intervals.icu range chunk
const MAX_WINDOWS = 3;         // hard ceiling per sync call
const MAX_LAP_FETCHES = 30;    // per sync — one extra request per activity
const SYNC_LOCK_MS = 5 * 60 * 1000;

/* ═══════════════════════ ACTION: finalize ════════════════════════════ */

/*
 * The security boundary of the whole OAuth flow.
 *
 * The callback proved that Intervals.icu authorised SOMEONE. This endpoint
 * proves WHO is asking — and refuses to save the connection unless that is
 * the same Athlevo account that started it.
 *
 * Identity comes exclusively from requireUser(). No user id is ever accepted
 * from the client, and no cookie participates.
 */
async function actionFinalize(request, response, cid) {
  const user = await requireUser(request);
  if (!user?.id) {
    return response.status(401).json({ error: "Authentication is required.", code: "UNAUTHENTICATED" });
  }

  const completion = request.body && request.body.completion;
  if (!completion || typeof completion !== "string") {
    return response.status(400).json({ error: "Missing completion token.", code: "COMPLETION_MISSING" });
  }

  /*
   * Consumed FIRST, atomically. Even a request that turns out to belong to the
   * wrong account burns the token — a mismatch must invalidate the pending
   * connection rather than leave it available for another attempt.
   */
  const pending = await consumePendingConnection(completion);
  // Diagnostic only. The completion token and its hash are NOT logged.
  log("intervals_finalize_pending", {
    correlationId: cid, provider: "intervals",
    pendingRow: pending.ok ? "consumed" : "not_consumed",
    code: pending.ok ? null : pending.code
  });
  if (!pending.ok) {
    log("intervals_finalize_failure", { correlationId: cid, provider: "intervals", code: pending.code });
    return response.status(pending.code === "LOOKUP_FAILED" ? 503 : 400).json({
      error: pending.code === "COMPLETION_EXPIRED"
        ? "That connection took too long to complete. Please connect again."
        : "That connection link is no longer valid. Please connect again.",
      code: pending.code
    });
  }

  const row = pending.row;

  /*
   * THE CHECK THIS ENTIRE REFACTOR EXISTS FOR.
   *
   * Never silently move, overwrite or relink an account between Athlevo users.
   * The pending row is already consumed above, so a mismatch cannot be retried.
   */
  if (String(row.user_id) !== String(user.id)) {
    log("intervals_finalize_failure", { correlationId: cid, provider: "intervals", code: "SESSION_CHANGED",
      pendingRow: "consumed" });
    return response.status(409).json({
      error: "Your Athlevo account changed while connecting your training data. " +
             "For security, please restart the connection from the account you want to use.",
      code: "SESSION_CHANGED"
    });
  }

  // Re-checked here, not just in the callback: ownership can change in between.
  const own = {};
  const ownership = await decideOwnership("intervals", row.provider_athlete_id, user.id, own);
  /*
   * OWNERSHIP OBSERVABILITY (diagnostic only — changes no branch below).
   * Here `userId` IS the session-authenticated caller from requireUser().
   */
  log("intervals_finalize_ownership", {
    correlationId: cid, provider: "intervals",
    ownerExistsInAuth: own.ownerExistsInAuth ?? "not_checked",
    ownershipDecision: own.ownershipDecision ?? null,
    ownershipLookupOk: own.ownershipLookupOk ?? false,
    pendingRow: "consumed"
  });
  if (!ownership.ok) {
    log("intervals_finalize_failure", { correlationId: cid, provider: "intervals", code: "OWNERSHIP_LOOKUP",
      ownershipDecision: null, pendingRow: "consumed" });
    return response.status(503).json({
      error: "We couldn't save the connection just now. Please try again in a moment.",
      code: "OWNERSHIP_LOOKUP"
    });
  }
  if (ownership.decision === "blocked") {
    // Another account that still exists owns it. Never relink an active account.
    log("intervals_finalize_failure", { correlationId: cid, provider: "intervals", code: "ALREADY_LINKED",
      ownerExistsInAuth: own.ownerExistsInAuth ?? "not_checked",
      ownershipDecision: "blocked", pendingRow: "consumed" });
    return response.status(409).json({
      error: "This Intervals.icu account is already connected to another Athlevo account.",
      code: "ALREADY_LINKED"
    });
  }
  if (ownership.decision === "reclaim") {
    /*
     * The sole owner is orphaned — gone from auth.users. Release the dead claim
     * BEFORE the upsert so the athlete id is never owned by two rows at once. If
     * the release fails we refuse rather than risk a split-ownership write; the
     * pending row is already consumed, so the athlete simply retries.
     */
    const released = await releaseOrphanedOwnership("intervals", row.provider_athlete_id, ownership.staleUserId);
    if (!released) {
      log("intervals_finalize_failure", { correlationId: cid, provider: "intervals", code: "OWNERSHIP_LOOKUP",
        ownershipDecision: "reclaim", pendingRow: "consumed" });
      return response.status(503).json({
        error: "We couldn't save the connection just now. Please try again in a moment.",
        code: "OWNERSHIP_LOOKUP"
      });
    }
    log("intervals_ownership_reclaim", { correlationId: cid, provider: "intervals", status: "finalize",
      ownerExistsInAuth: own.ownerExistsInAuth ?? "not_checked",
      ownershipDecision: "reclaim" });
  }

  const saved = await upsertProviderAccount({
    user_id: user.id,                       // from requireUser(), never the client
    provider: "intervals",
    provider_athlete_id: row.provider_athlete_id,
    access_token: pending.credentials.access_token,
    refresh_token: pending.credentials.refresh_token,
    token_expires_at: pending.credentials.token_expires_at,
    scope: pending.credentials.scope,
    /*
     * Reconnect path. The upsert targets (user_id, provider), so re-authorising
     * UPDATES the existing row — a second provider_accounts row is structurally
     * impossible, which is also what makes concurrent finalize calls safe.
     *
     * These three must be reset explicitly, not just the token:
     *   status           → clears reconnect_required
     *   last_sync_status → a stale "failed" keeps the UI looking broken
     *   sync_started_at  → a stale lock would reject the first sync with
     *                      SYNC_IN_PROGRESS for up to five minutes
     */
    status: "connected",
    last_sync_status: null,
    sync_started_at: null,
    connected_at: new Date().toISOString()
  });

  if (!saved) {
    log("intervals_finalize_failure", { correlationId: cid, provider: "intervals", code: "PERSIST",
      ownershipDecision: own.ownershipDecision ?? null, pendingRow: "consumed" });
    return response.status(503).json({
      error: "We connected to Intervals.icu but couldn't save it. Please try again.",
      code: "PERSIST"
    });
  }

  // The provider account is safely written — clean up the consumed pending
  // row so it does not linger in the table. Best-effort: failure here is
  // harmless because the row is already consumed (consumed_at is set) and
  // purgeExpiredPending will remove it once its TTL passes.
  deletePendingConnection(row.id);

  log("intervals_finalize_success", { correlationId: cid, provider: "intervals",
    ownerExistsInAuth: own.ownerExistsInAuth ?? "not_checked",
    ownershipDecision: own.ownershipDecision ?? null,
    pendingRow: "consumed", code: null });
  return response.status(200).json({ success: true, connected: true });
}

async function actionSync(request, response, cid) {
  const started = Date.now();
  const user = await requireUser(request);
  if (!user?.id) return response.status(401).json({ error: "Authentication is required." });

  const account = await readProviderAccount(user.id, "intervals");
  if (!account) {
    /*
     * 409, NOT 404. The route exists and the request is valid — the athlete
     * simply has no provider connection yet. Returning 404 made a normal
     * state indistinguishable from a missing endpoint, and sent debugging
     * after a routing bug that did not exist.
     */
    return response.status(409).json({ error: "No Intervals.icu account is connected.", code: "NOT_CONNECTED" });
  }
  if (!account.access_token) {
    return response.status(409).json({ error: "Please reconnect your Intervals.icu account.", code: "RECONNECT_REQUIRED" });
  }

  /*
   * Concurrency guard. Two syncs at once would double the API load and race
   * on duplicate resolution. A short timestamp lock is used rather than a
   * boolean so a crashed sync self-heals after 5 minutes instead of wedging
   * the connection permanently.
   */
  const lockedAt = account.sync_started_at ? Date.parse(account.sync_started_at) : 0;
  if (lockedAt && Date.now() - lockedAt < SYNC_LOCK_MS) {
    return response.status(409).json({ error: "A sync is already running. Give it a moment.", code: "SYNC_IN_PROGRESS" });
  }
  await patchProviderAccount(account.id, { sync_started_at: new Date().toISOString() });

  log("intervals_sync_start", { correlationId: cid, provider: "intervals" });

  let imported = 0, failed = 0, withLaps = 0, duplicatesMarked = 0, windows = 0;
  let newestSeen = null;
  // Diagnostics: what the API actually returned, before any of our parsing.
  let returnedByApi = 0, unparseableWindows = 0;
  const windowReports = [];

  try {
    /*
     * Incremental window. After the first sync we only look back to the last
     * synced date minus a small overlap, so a routine sync is one short
     * request rather than a full-history re-download.
     */
    const now = new Date();
    const lastSync = account.last_sync_at ? new Date(account.last_sync_at) : null;
    const startFrom = lastSync
      ? new Date(lastSync.getTime() - OVERLAP_DAYS * 86400000)
      : new Date(now.getTime() - FIRST_SYNC_DAYS * 86400000);

    // Chunk the range into bounded windows, newest first.
    const ranges = [];
    /*
     * Intervals.icu filters by the athlete's LOCAL calendar date, but `now` is
     * UTC. In the Philippines (UTC+8) a 6 AM run is dated today locally while
     * the UTC date is still yesterday, so a newest=<UTC today> window excluded
     * every run done before 8 AM until later in the day. Ask up to tomorrow
     * (UTC), which covers every time zone; a future date returns nothing extra.
     */
    let cursorEnd = new Date(now.getTime() + 86400000);
    while (cursorEnd > startFrom && ranges.length < MAX_WINDOWS) {
      const cursorStart = new Date(Math.max(
        startFrom.getTime(),
        cursorEnd.getTime() - MAX_WINDOW_DAYS * 86400000
      ));
      ranges.push({ oldest: ymd(cursorStart), newest: ymd(cursorEnd) });
      cursorEnd = new Date(cursorStart.getTime() - 86400000);
    }

    let lapBudget = MAX_LAP_FETCHES;
    const allRows = [];

    /*
     * PART 1 idempotency: the recognition already stored for these activities.
     * Keyed by external id, so toActivityRow can preserve an unchanged record
     * (analyzedAt included) rather than re-running recognition on every sync.
     */
    const existingRecognition = new Map();
    const knownIds = new Set();
    try {
      if (ranges.length) {
        const oldestIso = ranges[ranges.length - 1].oldest;
        const newestIso = ranges[0].newest + "T23:59:59Z";
        const prior = await loadNeighbourActivities(user.id, oldestIso, newestIso);
        for (const row of prior) {
          if (row && row.source === "intervals" && row.external_activity_id) knownIds.add(String(row.external_activity_id));
          if (row && row.source === "intervals" && row.external_activity_id &&
              row.raw_data && row.raw_data.recognition) {
            existingRecognition.set(String(row.external_activity_id), row.raw_data.recognition);
          }
        }
      }
    } catch (e) { /* no prior recognition available — recompute, still correct */ }

    for (const range of ranges) {
      windows += 1;

      const meta = { oldest: range.oldest, newest: range.newest, athleteId: "0" };
      let activities = await intervalsFetch(
        activitiesPath("0", range.oldest, range.newest), account.access_token, meta);

      /*
       * Fallback: if the "0" shorthand yields nothing but we hold the real
       * athlete id from the OAuth exchange, try that once before concluding
       * the window is genuinely empty. Costs one request only in the failing
       * case, and turns an ambiguous zero into a definite answer.
       */
      if ((!Array.isArray(activities) || activities.length === 0) && account.provider_athlete_id) {
        const retry = { oldest: range.oldest, newest: range.newest, athleteId: "explicit" };
        try {
          const alt = await intervalsFetch(
            activitiesPath(account.provider_athlete_id, range.oldest, range.newest),
            account.access_token, retry);
          if (Array.isArray(alt) && alt.length) {
            activities = alt;
            meta.usedExplicitAthleteId = true;
            meta.count = alt.length;
          } else {
            meta.explicitIdAlsoEmpty = true;

            // Last resort: the other athlete-id form (bare ↔ i-prefixed).
            const rawId = String(account.provider_athlete_id);
            const altId = rawId.startsWith("i") ? rawId.slice(1) : `i${rawId}`;
            try {
              const altMeta = { oldest: range.oldest, newest: range.newest, athleteId: "alt" };
              const altRows = await intervalsFetch(
                activitiesPath(altId, range.oldest, range.newest),
                account.access_token, altMeta);
              if (Array.isArray(altRows) && altRows.length) {
                activities = altRows;
                meta.usedAltAthleteIdForm = true;
                meta.count = altRows.length;
              }
            } catch { meta.altIdFailed = true; }
          }
        } catch { meta.explicitIdFailed = true; }
      }

      windowReports.push(meta);

      /*
       * A non-array response is a CONTRACT MISMATCH, not an empty window.
       * Previously this was skipped silently, which made "the API returned
       * nothing" indistinguishable from "we couldn't read what it returned"
       * — the exact ambiguity behind an imported:0/failed:0 result.
       */
      if (!Array.isArray(activities)) {
        unparseableWindows += 1;
        log("intervals_sync_shape_mismatch", {
          correlationId: cid, provider: "intervals",
          httpStatus: meta.httpStatus, oldest: meta.oldest, newest: meta.newest
        });
        continue;
      }
      returnedByApi += activities.length;

      for (const raw of activities) {
        /*
         * Partial-failure tolerance: one malformed activity must never abort
         * the sync or break the connection. It is counted and skipped; every
         * other activity still imports.
         */
        try {
          const workout = mapIntervals(raw);
          if (!workout.externalId || !workout.startDate) { failed += 1; continue; }

          // Lap structure only where it can change classification: runs of
          // real length. Bounded so a big first sync can't fan out.
          const isRun = workout.sport === "run";
          if (isRun && lapBudget > 0 && Number(workout.movingTimeSeconds || 0) >= 15 * 60) {
            lapBudget -= 1;
            const laps = await fetchIntervalLaps(workout.externalId, account.access_token);
            if (laps && laps.length > 1) { workout.laps = laps; withLaps += 1; }
          }

          const row = toActivityRow(user.id, workout, raw, {
            existingRecognition: existingRecognition.get(String(workout.externalId)) || null
          });
          row.activity_type = workout.activityType || row.activity_type;
          allRows.push(row);

          const t = Date.parse(workout.startDate);
          if (Number.isFinite(t) && (!newestSeen || t > newestSeen)) newestSeen = t;
        } catch {
          failed += 1;
        }
      }
    }

    /*
     * Collapse the batch by (source, external_activity_id) BEFORE writing.
     * Adjacent sync windows overlap at their boundaries, so the same activity
     * can legitimately appear twice in one batch — and Postgres rejects an
     * ON CONFLICT upsert whose payload touches the same key twice
     * ("cannot affect row a second time"), which would fail the entire sync.
     * Last write wins, which is the copy from the newest window.
     */
    const byKey = new Map();
    for (const row of allRows) byKey.set(`${row.source}:${row.external_activity_id}`, row);
    const uniqueRows = Array.from(byKey.values());

    // Which of these are genuinely new (the upsert re-saves the overlap window too).
    const savedRows = uniqueRows.length ? await saveActivities(uniqueRows) : [];
    imported = savedRows.length;
    const newActivities = uniqueRows.filter(r => !knownIds.has(String(r.external_activity_id))).length;

    /*
     * Cross-provider deduplication, AFTER the rows exist so both copies are
     * comparable. Only the window we just touched is examined, so this stays
     * cheap and can never sweep the athlete's whole history.
     */
    if (savedRows.length) {
      const times = savedRows.map(r => Date.parse(r.start_date)).filter(Number.isFinite);
      if (times.length) {
        const pad = 86400000;
        const neighbours = await loadNeighbourActivities(
          user.id,
          new Date(Math.min(...times) - pad).toISOString(),
          new Date(Math.max(...times) + pad).toISOString()
        );
        const marks = resolveDuplicates(savedRows, neighbours);
        for (const mark of marks) {
          const target = neighbours.find(n => n.id === mark.id) ||
            savedRows.find(n => n.id === mark.id);
          const ok = await markSuperseded(mark.id, target && target.raw_data, mark.supersededBy, mark.reason);
          if (ok) duplicatesMarked += 1;
        }
      }
    }

    await patchProviderAccount(account.id, {
      sync_started_at: null,
      status: "connected",
      last_sync_status: failed > 0 ? "partial" : "success",
      // Advance the cursor only to what we actually saw, so a short sync
      // never skips a gap it didn't cover.
      last_sync_at: newestSeen ? new Date(newestSeen).toISOString() : account.last_sync_at
    });

    const event = failed > 0 ? "intervals_sync_partial" : "intervals_sync_success";
    log(event, {
      correlationId: cid, provider: "intervals",
      imported, failed, duplicatesMarked, windows,
      returnedByApi, unparseableWindows,
      durationMs: Date.now() - started
    });

    /*
     * `returnedByApi` is the number Intervals.icu actually gave us, before any
     * Athlevo parsing. Combined with `windows`, it makes imported:0 readable
     * at a glance instead of a mystery:
     *
     *   returnedByApi 0, unparseableWindows 0 → the account has no activities
     *                                           in the requested range
     *   unparseableWindows > 0                → response shape mismatch
     *   returnedByApi > 0 but imported 0      → our normalization dropped them
     */
    // Reports the athlete sent before these activities arrived get linked to them now.
    const lateLinked = newActivities > 0
      ? await linkLateReports(user.id, uniqueRows.filter(r => !knownIds.has(String(r.external_activity_id))))
      : 0;
    await writeProviderSyncLog(user.id, "intervals", failed > 0 ? "partial" : "success", newActivities, null);

    return response.status(200).json({
      success: true, provider: "intervals",
      imported, newActivities, lateLinked, syncedAt: new Date().toISOString(), failed, withLaps, duplicatesMarked,
      status: failed > 0 ? "partial" : "success",
      diagnostics: { returnedByApi, unparseableWindows, windows, windowReports }
    });
  } catch (error) {
    /*
     * Always release the lock, then report a neutral, actionable message.
     *
     * ONLY a 401 flips the account to reconnect_required. A 403 means the
     * credential is valid but the resource is out of scope — marking that as
     * "reconnect" would send the athlete round an OAuth loop that cannot fix
     * anything, and would make a working connection look broken.
     */
    const authExpired = Boolean(error && error.authExpired);
    await patchProviderAccount(account.id, {
      sync_started_at: null,
      status: authExpired ? "reconnect_required" : account.status,
      last_sync_status: "failed"
    });
    await writeProviderSyncLog(user.id, "intervals", "failed", 0, authExpired ? "reconnect required" : "sync failed");
    const mapped = mapProviderError("intervals", error);
    log("intervals_sync_failure", { correlationId: cid, provider: "intervals", code: authExpired ? "AUTH_EXPIRED" : mapped.code, imported, failed });
    return response.status(authExpired ? 409 : 502).json({
      // Existing imported data is untouched by a failed sync — say so.
      error: authExpired
        ? "Your Intervals.icu connection needs to be re-authorised."
        : mapped.message,
      code: authExpired ? "RECONNECT_REQUIRED" : mapped.code,
      imported
    });
  }
}

/* ═══════════════════════════ ACTION: trends ══════════════════════════ */

/*
 * Read-only daily CTL/ATL/load history for Athlevo-owned charts.
 *
 * Identity is derived exclusively from the verified bearer token. The body
 * may choose a bounded range key, but no client-supplied user or athlete id
 * participates in account selection. Provider credentials stay server-side.
 */
async function actionTrends(request, response, cid) {
  const user = await requireUser(request);
  if (!user?.id) {
    return response.status(401).json({
      error: "Authentication is required.",
      code: "UNAUTHENTICATED"
    });
  }

  // Training trends are part of the free app: any signed-in athlete may read their own.
  const account = await readProviderAccount(user.id, "intervals");
  if (!account || !account.access_token) {
    return response.status(409).json({
      error: "Connect training data to see your training trends.",
      code: "NOT_CONNECTED"
    });
  }

  if (!accountHasScope(account, "WELLNESS:READ")) {
    return response.status(403).json({
      error: "Reconnect training data to enable fitness and fatigue trends.",
      code: "TRENDS_SCOPE_REQUIRED"
    });
  }

  const range = request.body && request.body.range;
  const dates = dateRangeForTrends(range, new Date());

  try {
    const records = await intervalsFetch(
      wellnessPath("0", dates.oldest, dates.newest),
      account.access_token
    );

    if (!Array.isArray(records)) {
      return response.status(502).json({
        error: "Training trends are temporarily unavailable.",
        code: "PROVIDER_RESPONSE_INVALID"
      });
    }

    return response.status(200).json(
      buildProviderTrendsResponse(records, dates.range, new Date(`${dates.newest}T00:00:00Z`))
    );
  } catch (error) {
    if (error && error.authExpired) {
      await patchProviderAccount(account.id, {
        status: "reconnect_required",
        last_sync_status: "failed"
      });
      return response.status(409).json({
        error: "Reconnect training data to refresh your trends.",
        code: "RECONNECT_REQUIRED"
      });
    }

    if (error && error.forbidden) {
      return response.status(403).json({
        error: "Reconnect training data to enable fitness and fatigue trends.",
        code: "TRENDS_SCOPE_REQUIRED"
      });
    }

    log("intervals_trends_failure", {
      correlationId: cid,
      provider: "intervals",
      code: error && error.rateLimited ? "RATE_LIMITED" : "PROVIDER_UNAVAILABLE"
    });
    return response.status(502).json({
      error: "Your last confirmed trends are still available. Try refreshing shortly.",
      code: error && error.rateLimited ? "RATE_LIMITED" : "PROVIDER_UNAVAILABLE"
    });
  }
}

/* ═══════════════════════════ ACTION: diagnose ════════════════════════ */

/*
 * Read-only probe of the live Intervals.icu connection. Writes nothing,
 * imports nothing, and touches no Athlevo data — safe to run repeatedly.
 *
 * It exists to make an `imported: 0` result unambiguous by separating the
 * candidate causes with evidence rather than inference:
 *
 *   profile probe fails            → the token is bad (cause 3 / auth)
 *   "0" empty but explicit id full → the athlete-id shorthand is the problem
 *   narrow empty, wide has data    → the date window is the problem
 *   both windows empty             → the account genuinely has no activities
 *   non-array response             → the response shape is the problem
 *   array full but sampleKeys odd  → our field mapping is the problem
 *
 * Privacy: reports HTTP status, counts, and the KEY NAMES of one sample
 * activity — never the token, never activity values beyond the athlete's own
 * id/type/date, which are shown only to that athlete in their own console.
 */
async function actionDiagnose(request, response, cid) {
  const user = await requireUser(request);
  if (!user?.id) return response.status(401).json({ error: "Authentication is required." });

  const account = await readProviderAccount(user.id, "intervals");
  if (!account || !account.access_token) {
    /*
     * 409, NOT 404. The route exists and the request is valid — the athlete
     * simply has no provider connection yet. Returning 404 made a normal
     * state indistinguishable from a missing endpoint, and sent debugging
     * after a routing bug that did not exist.
     */
    return response.status(409).json({ error: "No Intervals.icu account is connected.", code: "NOT_CONNECTED" });
  }

  const token = account.access_token;
  const day = (offsetDays) => ymd(new Date(Date.now() + offsetDays * 86400000));
  const probes = {};

  const run = async (name, path) => {
    const meta = { path: path.replace(/^\//, "") };
    try {
      const body = await intervalsFetch(path, token, meta);
      if (Array.isArray(body) && body.length) {
        const s = body[0];
        meta.sampleKeys = Object.keys(s).slice(0, 40);
        // The athlete's own identifiers, so field-name guesses can be checked.
        meta.sample = {
          id: s.id ?? null, type: s.type ?? null,
          start_date_local: s.start_date_local ?? null,
          start_date: s.start_date ?? null,
          hasDistance: s.distance != null || s.icu_distance != null,
          hasMovingTime: s.moving_time != null || s.icu_moving_time != null,
          source: s.source ?? null
        };
      }
    } catch (error) {
      meta.error = error && error.authExpired ? "AUTH_EXPIRED"
        : (error && error.forbidden ? "FORBIDDEN_SCOPE"
        : (error && error.rateLimited ? "RATE_LIMITED" : "REQUEST_FAILED"));
    }
    probes[name] = meta;
  };

  /*
   * 1. Liveness probe, INSIDE our scope. A 1-day activities query is the
   *    cheapest call ACTIVITY:READ can definitely make, so a failure here is
   *    a real credential failure rather than a permissions quirk.
   *
   *    The previous liveness probe was /athlete/0 — the athlete SETTINGS
   *    resource, which ACTIVITY:READ cannot read. Its 403 was expected
   *    behaviour, but it was reported as AUTH_EXPIRED and short-circuited the
   *    verdict into "token rejected", condemning a perfectly healthy
   *    connection. That was the bug.
   */
  await run("tokenLiveness", activitiesPath("0", day(-1), day(0)));
  // 2. The exact window the real sync uses (180 days back).
  await run("syncWindow180d", activitiesPath("0", day(-FIRST_SYNC_DAYS), day(0)));
  // 3. Same window, explicit athlete id — isolates the "0" shorthand.
  if (account.provider_athlete_id) {
    await run("explicitAthleteId", activitiesPath(account.provider_athlete_id, day(-FIRST_SYNC_DAYS), day(0)));
  }
  // 4. Very wide window — separates "no recent activities" from "no activities".
  await run("wideWindow3y", activitiesPath("0", day(-1095), day(1)));
  /*
   * 5. Athlete-id FORM probe. Intervals ids appear both bare ("2049151")
   *    and "i"-prefixed ("i2049151") in their API. The OAuth token exchange
   *    returns one form; the activities path may require the other. Probing
   *    both removes the guesswork entirely.
   */
  if (account.provider_athlete_id) {
    const raw = String(account.provider_athlete_id);
    const alt = raw.startsWith("i") ? raw.slice(1) : `i${raw}`;
    await run("athleteIdAltForm", activitiesPath(alt, day(-FIRST_SYNC_DAYS), day(0)));
  }

  // 6. Scope probe, informational only. A 403 here is EXPECTED and healthy —
  //    it confirms Athlevo holds activity-read access and nothing more.
  await run("scopeCheck_athleteSettings", "/athlete/0");

  // A plain-language reading of the evidence, so the answer isn't left to
  // interpretation.
  const n = (k) => (probes[k] && typeof probes[k].count === "number") ? probes[k].count : null;
  // Only an in-scope probe may be read as evidence about the credential.
  const liveness = probes.tokenLiveness || {};
  let verdict;
  if (liveness.error === "AUTH_EXPIRED") {
    verdict = "Token rejected by Intervals.icu (401). Reconnect the account.";
  } else if (liveness.error === "RATE_LIMITED") {
    verdict = "Intervals.icu is rate-limiting requests. Try again in a few minutes.";
  } else if (liveness.error === "FORBIDDEN_SCOPE") {
    verdict = "Activity access was refused (403). The connection may have been " +
      "authorised without ACTIVITY:READ — reconnect and accept activity access.";
  } else if (Object.values(probes).some(p => p.isArray === false && p.count === null && !p.error && p.path.includes("activities"))) {
    verdict = "Activities endpoint returned a non-array — response shape mismatch. See objectKeys.";
  } else if (n("syncWindow180d") === 0 && n("explicitAthleteId") > 0) {
    verdict = "Athlete id '0' returns nothing but the explicit id works — the shorthand is the cause.";
  } else if (n("syncWindow180d") === 0 && n("wideWindow3y") > 0) {
    verdict = "No activities in the last 180 days, but older ones exist — the date window is the cause.";
  } else if (n("syncWindow180d") === 0 && n("wideWindow3y") === 0) {
    verdict = "Intervals.icu genuinely has zero activities for this account in any window. " +
      "Connect Garmin/COROS/Strava inside Intervals.icu and let it backfill, then sync again.";
  } else if (n("syncWindow180d") > 0) {
    verdict = `Intervals.icu returns ${n("syncWindow180d")} activities in the sync window — ` +
      "the API is fine, so a zero import points at normalization or the upsert.";
  } else {
    verdict = "Inconclusive — see the probe details.";
  }

  log("intervals_diagnose", {
    correlationId: cid, provider: "intervals",
    httpStatus: probes.syncWindow180d ? probes.syncWindow180d.httpStatus : null,
    count: n("syncWindow180d")
  });

  return response.status(200).json({
    provider: "intervals",
    connectionStatus: account.status,
    hasAthleteId: Boolean(account.provider_athlete_id),
    athleteIdForm: account.provider_athlete_id
      ? (String(account.provider_athlete_id).startsWith("i") ? "i-prefixed" : "bare-numeric")
      : null,
    scope: account.scope || null,
    lastSyncAt: account.last_sync_at || null,
    lastSyncStatus: account.last_sync_status || null,
    verdict,
    probes
  });
}

/* ═════════════════════ ACTIONS: status / disconnect ══════════════════ */

async function actionStatus(request, response) {
  const user = await requireUser(request);
  if (!user?.id) return response.status(401).json({ error: "Authentication is required." });
  const account = await readProviderAccount(user.id, "intervals");
  // Deliberately returns NO token material — only what the UI needs.
  return response.status(200).json({
    provider: "intervals",
    available: isIntervalsEnabled(),
    connected: Boolean(account && account.access_token),
    status: account ? account.status : "not_connected",
    lastSync: account ? account.last_sync_at : null,
    lastSyncStatus: account ? account.last_sync_status : null
  });
}

async function actionDisconnect(request, response, cid) {
  const user = await requireUser(request);
  if (!user?.id) return response.status(401).json({ error: "Authentication is required." });
  const account = await readProviderAccount(user.id, "intervals");
  if (!account) return response.status(200).json({ success: true, provider: "intervals" });

  /*
   * Clears credentials but KEEPS the row and every imported activity. The
   * athlete's training history is theirs; disconnecting a data source must
   * never delete their training record.
   */
  const ok = await patchProviderAccount(account.id, {
    access_token: null, refresh_token: null, status: "reconnect_required",
    /*
     * provider_athlete_id MUST be released too.
     *
     * findOwnerByProviderAthlete() matches on this column alone, so leaving it
     * behind meant a disconnected athlete still "owned" the Intervals account
     * forever: reconnecting from any other Athlevo account hit ALREADY_LINKED
     * against a connection that no longer exists. Clearing it releases the
     * claim without weakening the guard — a LIVE connection still blocks a
     * second Athlevo user, which is the rule the guard exists to enforce.
     */
    provider_athlete_id: null
  });
  log("intervals_disconnect", { correlationId: cid, provider: "intervals", status: ok ? "ok" : "failed" });
  return response.status(ok ? 200 : 500).json(
    ok ? { success: true, provider: "intervals" }
       : { error: "Couldn't disconnect just now. Please try again." }
  );
}

/* ═══════════════════════ ACTION: reanalyze ═══════════════════════════ */

const REANALYZE_BATCH = 300;   // bounded: one call recognises at most this many

/*
 * Backfill / re-recognise the authenticated athlete's OWN activities.
 *
 * Regenerates recognition whenever it is MISSING or its version is not the
 * current engine version — so a stored v1 record ("17 × 5:11") is treated as
 * stale and replaced. Preserves a record only when it is already current.
 * User-scoped, bounded, per-activity fault-tolerant. Returns safe diagnostic
 * counts only — never activity data or credentials.
 */
async function actionReanalyze(request, response, cid) {
  const user = await requireUser(request);
  if (!user?.id) return response.status(401).json({ error: "Authentication is required.", code: "UNAUTHENTICATED" });

  const force = Boolean(request.body && request.body.force);
  const url = process.env.SUPABASE_URL;

  let rows = [];
  try {
    const res = await fetch(
      `${url}/rest/v1/activities?user_id=eq.${encodeURIComponent(user.id)}` +
      `&select=id,name,distance_meters,moving_time_seconds,elapsed_time_seconds,` +
      `average_heartrate,max_heartrate,elevation_gain_meters,raw_data` +
      `&order=start_date.desc&limit=${REANALYZE_BATCH}`,
      { headers: sbHeaders() }
    );
    if (res.ok) rows = await res.json();
  } catch (e) { /* reported as a service error below */ }
  if (!Array.isArray(rows)) rows = [];

  let scanned = 0, analyzed = 0, skipped = 0, failed = 0;
  let missingRecognition = 0, staleRecognition = 0;
  let rowsWithIntervals = 0, rowsWithoutIntervals = 0;

  /*
   * PART 3/6: safe per-row diagnostics for the athlete's specific activity
   * (~12.6 km / ~75 min / avg HR ~157 / max HR ~181). No provider-identifying
   * data — counts, version and lap structure only.
   */
  const probe = { readback: null, matched: null };
  const nnum = (v) => { const x = Number(v); return Number.isFinite(x) ? x : null; };
  const near = (a, b, tol) => a != null && Math.abs(a - b) <= tol;
  const matchRow = (r) => near(nnum(r.distance_meters), 12600, 700) &&
    near(nnum(r.moving_time_seconds), 4500, 400) &&
    (near(nnum(r.average_heartrate), 157, 6) || near(nnum(r.max_heartrate), 181, 6));

  for (const row of rows) {
    scanned += 1;
    const raw = row && row.raw_data ? row.raw_data : {};
    const laps = Array.isArray(raw.laps) ? raw.laps : null;
    if (laps && laps.length) rowsWithIntervals += 1; else rowsWithoutIntervals += 1;

    if (!probe.matched && matchRow(row)) {
      const typed = laps ? laps.filter(l => l && l.type).length : 0;
      const lapTypes = laps ? Array.from(new Set(laps.map(l => l && l.type).filter(Boolean))) : [];
      const seg = laps && laps.length ? (() => {
        try { const s2 = buildRecognitionFromRow(row); return s2 ? s2.segments : []; } catch (e) { return []; }
      })() : [];
      probe.matched = {
        found: true,
        recognitionVersion: raw.recognition ? raw.recognition.version : null,
        recognitionIntervalCount: raw.recognition && raw.recognition.segments
          ? raw.recognition.segments.filter(x => x.kind === "work").length : null,
        lapCount: laps ? laps.length : 0,
        typedLapCount: typed,
        lapTypes,
        durationValuesPresent: laps ? laps.every(l => Number(l.moving_time) > 0 || Number(l.moving_time_seconds) > 0) : false,
        paceValuesPresent: laps ? laps.every(l => Number(l.distance) > 0 || Number(l.distance_meters) > 0) : false,
        reconstructedWorkSegments: seg.filter(x => x.kind === "work").length,
        reconstructedWorkDurations: seg.filter(x => x.kind === "work").map(x => x.duration)
      };
    }

    const existing = raw.recognition;
    const current = isCurrentRecognitionVersion(existing);   // canonical, shape-tolerant
    if (!existing) missingRecognition += 1;
    else if (!current) staleRecognition += 1;

    // Preserve ONLY a genuinely current record (unless force). Missing or
    // stale (any version shape that isn't the current number) is regenerated.
    if (!force && current) { skipped += 1; continue; }
    try {
      const recognition = buildRecognitionFromRow(row);
      if (!recognition) { failed += 1; continue; }
      const nextRaw = Object.assign({}, raw, { recognition });   // preserve laps/intervals
      const patch = await fetch(
        `${url}/rest/v1/activities?id=eq.${encodeURIComponent(row.id)}` +
        `&user_id=eq.${encodeURIComponent(user.id)}`,
        { method: "PATCH", headers: { ...sbHeaders(), Prefer: "return=representation" },
          body: JSON.stringify({ raw_data: nextRaw }) }
      );
      if (patch.ok) {
        analyzed += 1;
        // PART 5: read-after-write proof. Confirm the PERSISTED record, from a
        // fresh row, actually carries the new work segments — a 200 alone is
        // not enough evidence the DB updated.
        try {
          const body = await patch.json();
          const persisted = Array.isArray(body) && body[0] && body[0].raw_data
            ? body[0].raw_data.recognition : recognition;
          const gw = (recognition.segments || []).filter(x => x.kind === "work").length;
          const pw = (persisted && persisted.segments || []).filter(x => x.kind === "work").length;
          if (probe) probe.readback = { generatedWorkSegments: gw, persistedWorkSegments: pw,
            persistedRecognitionVersion: persisted && persisted.version };
        } catch (e) {}
      } else failed += 1;
    } catch (e) { failed += 1; }
  }

  if (!probe.matched) probe.matched = { found: false };

  log("intervals_reanalyze", { correlationId: cid, provider: "intervals",
    scanned, analyzed, skipped, failed });
  return response.status(200).json({
    routeReached: true,
    build: "reanalyze-production-debug-v1",
    scanned, analyzed, skipped, failed,
    currentVersion: RECOGNITION_VERSION,
    missingRecognition, staleRecognition,
    rowsWithIntervals, rowsWithoutIntervals,
    readback: probe.readback || null,
    matched: probe.matched || null
  });
}

/* ═══════════════════ COACH DASHBOARD actions ═══════════════════════ */

/*
 * Consolidated from the former api/coach-dashboard.js. All three actions
 * reuse the gateway's existing auth helpers (requireUser, sbHeaders) and
 * Supabase URL/key from env. Security invariants are IDENTICAL to the
 * standalone file: role is read from the caller's own profile (service
 * role), athlete_id is authorized against ACTIVE assignments, provider
 * tokens and payment rows are never selected, the service-role key never
 * leaves the server.
 */

function enc(v) { return encodeURIComponent(String(v)); }

/** A refused read looks like "nothing found" to the app, so it must at least be seen. Table and code only, no ids. */
async function noteRefused(path, r) {
  // A table that is not set up yet, and the one column that is asked for with a second read behind it.
  if (r.status === 404 || /[,=]profile_photo_url/.test(path)) return;
  let code = null;
  try { code = ((await r.json()) || {}).code || null; } catch {}
  console.error(`[db] read refused: ${String(path).split("?")[0]} ${r.status}${code ? " " + code : ""}`);
}

async function sbSelect(path) {
  try {
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const r = await fetch(`${url}/rest/v1/${path}`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` }
    });
    if (!r.ok) { await noteRefused(path, r); return []; }
    const data = await r.json();
    return Array.isArray(data) ? data : [];
  } catch { return []; }
}

async function sbCoachWrite(path, method, body, preferOverride) {
  try {
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const r = await fetch(`${url}/rest/v1/${path}`, {
      method,
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        Prefer: preferOverride || "return=representation"
      },
      body: body == null ? undefined : JSON.stringify(body)
    });
    if (!r.ok) {
      const detail = await r.json().catch(() => null);
      const message = detail && (detail.message || detail.hint || detail.details || detail.code);
      return { ok: false, status: r.status, rows: [], error: message ? String(message).slice(0, 240) : null };
    }
    const data = await r.json().catch(() => []);
    return { ok: true, status: r.status, rows: Array.isArray(data) ? data : [] };
  } catch {
    return { ok: false, status: 0, rows: [] };
  }
}

async function sbCoachRead(path) {
  try {
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const r = await fetch(`${url}/rest/v1/${path}`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` }
    });
    if (!r.ok) { await noteRefused(path, r); return { ok: false, status: r.status, rows: [] }; }
    const data = await r.json();
    return { ok: true, status: r.status, rows: Array.isArray(data) ? data : [] };
  } catch {
    return { ok: false, status: 0, rows: [] };
  }
}

async function loadCoachProfile(userId) {
  const rows = await sbSelect(
    `profiles?id=eq.${enc(userId)}&select=id,role,full_name`
  );
  return rows[0] || null;
}

async function loadActiveAssignments(coachId) {
  return sbSelect(
    `coach_athlete_assignments?coach_id=eq.${enc(coachId)}&status=eq.active` +
      `&select=id,coach_id,athlete_id,status,permission_level,assigned_at`
  );
}

async function loadCoachNotesForAthlete(athleteId, viewerId, canWrite) {
  const notesResult = await sbCoachRead(
    `coach_notes?athlete_id=eq.${enc(athleteId)}` +
      `&select=id,author_user_id,body,pinned,created_at,updated_at` +
      `&order=pinned.desc,created_at.desc&limit=100`
  );
  if (!notesResult.ok) throw new Error("coach_notes_read_failed");
  const authorIds = [...new Set(notesResult.rows.map(row => row.author_user_id).filter(Boolean).map(String))];
  const authorRows = authorIds.length
    ? await sbSelect(`profiles?id=in.(${authorIds.map(enc).join(",")})&select=id,full_name`)
    : [];
  const authorNames = Object.fromEntries(authorRows.map(row => [String(row.id), row.full_name]));
  return buildCoachNotes(notesResult.rows, { viewerId, canWrite, authorNames });
}

// Native coach ↔ athlete messaging (lib/server/coachMessaging.js). Callers check the assignment
// first; the store only reads, marks read and signs files for the pair it is given.
function coachMessageStore() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return makeMessageStore({
    read: sbCoachRead,
    write: sbCoachWrite,
    storage: url && key ? makeMessageStorage({ url, key }) : null
  });
}

// Phone/desktop notification for a message a person just sent. Fixed text, never the message
// itself. Waits for the push services (at most a few seconds) because a serverless function may
// stop once the response is sent; a failure never affects the message.
function pushService() {
  return makePushService({ read: sbCoachRead, write: sbCoachWrite });
}
// Its own switch, separate from the scheduled reminders (ATHLEVO_ENGAGEMENT_PUSH).
const messageNotify = makeMessageNotify({ read: sbCoachRead, write: sbCoachWrite, push: pushService, on: () => process.env.ATHLEVO_MESSAGE_PUSH === "on" });
const notifyNewMessage = input => messageNotify.newMessage(input);
const anyPushOn = () => process.env.ATHLEVO_MESSAGE_PUSH === "on" || process.env.ATHLEVO_ENGAGEMENT_PUSH === "on";

async function actionPush(request, response, action) {
  const push = pushService();
  if (action === "push_config") {
    const enabled = push.config.enabled && anyPushOn();
    return sendJson(response, 200, { enabled, public_key: enabled ? push.config.publicKey : null });
  }
  if (request.method !== "POST") { response.setHeader("Allow", "POST"); return sendJson(response, 405, { error: "Method not allowed." }); }
  const tok = bearer(request);
  if (!tok) return sendJson(response, 401, { error: "Authentication is required." });
  const user = await getCoachingUser(tok);
  if (!user || !user.id) return sendJson(response, 401, { error: "Your session is invalid or expired." });
  const body = request.body || {};
  if (action === "push_unsubscribe") {
    const out = await push.remove(user.id, body.endpoint);
    return sendJson(response, out.ok ? 200 : out.status, out.ok ? { ok: true } : { error: out.error });
  }
  const app = String(body.app || "");
  if (!PUSH_APPS.includes(app)) return sendJson(response, 400, { error: "Unknown app." });
  if (app === "studio") {
    const profile = await loadCoachProfile(user.id);
    if (!canAccessCoachDashboard(profile)) return sendJson(response, 403, { error: "Coach access is required." });
  }
  const ua = request.headers && request.headers["user-agent"];
  const out = await push.save(user.id, app, body.subscription, ua);
  return sendJson(response, out.ok ? 200 : out.status, out.ok ? { ok: true } : { error: out.error });
}

async function loadCoachMessageThread(coachId, athleteId, canSend, viewerRole = null) {
  return coachMessageStore().thread(coachId, athleteId, { canSend, viewerRole });
}

async function loadAthleteBundle(athleteId, nowIso, options = {}) {
  const idf = enc(athleteId);
  const todayKey = String(nowIso || new Date().toISOString()).slice(0, 10);
  const includeAnalytics = options.includeAnalytics === true;
  // Twelve displayed weeks plus the previous comparison period. These raw
  // rows remain server-side and are reduced to sanitized aggregates before
  // the athlete response is returned.
  const rangeStart = addDateDays(todayKey, includeAnalytics ? -167 : -28);
  const rangeEnd = addDateDays(todayKey, 56);
  const [profile, metrics, weekly, readiness, readinessHistory, sessions, latestAct, analyticsAct, provider, plans] =
    await Promise.all([
      sbSelect(`profiles?id=eq.${idf}&select=id,full_name,primary_sport,goal,target_race,race_date`),
      sbSelect(`athlete_metrics?user_id=eq.${idf}&select=weekly_training_load,weekly_distance,fatigue_score,fitness_score,last_updated`),
      sbSelect(`weekly_progress_summaries?user_id=eq.${idf}&select=planned_duration_minutes,completed_duration_minutes,planned_distance_km,completed_distance_km,recovery_status,consistency_status,injury_risk_status,trajectory_status,week_start&order=week_start.desc&limit=1`),
      sbSelect(`daily_readiness?user_id=eq.${idf}&select=readiness_date,sleep_quality,energy,muscle_soreness,mental_stress,pain_present,pain_severity&order=readiness_date.desc&limit=1`),
      includeAnalytics
        ? sbSelect(`daily_readiness?user_id=eq.${idf}&select=readiness_date,created_at,updated_at,sleep_quality,energy,muscle_soreness,mental_stress,pain_present,pain_location,pain_severity,notes&order=readiness_date.desc&limit=14`)
        : Promise.resolve([]),
      sbSelect(`training_sessions?user_id=eq.${idf}&session_date=gte.${enc(rangeStart)}&session_date=lte.${enc(rangeEnd)}&select=*&order=session_date.asc&limit=${includeAnalytics ? 500 : 100}`),
      sbSelect(`activities?user_id=eq.${idf}&select=start_date,sport_type,activity_type,source,distance_meters,moving_time_seconds,average_cadence,trainer,raw_data&order=start_date.desc&limit=8`),
      includeAnalytics
        ? sbSelect(`activities?user_id=eq.${idf}&start_date=gte.${enc(rangeStart)}T00:00:00Z&select=start_date,sport_type,activity_type,distance_meters,moving_time_seconds,recognition:raw_data->recognition&order=start_date.desc&limit=500`)
        : Promise.resolve([]),
      sbSelect(`provider_accounts?user_id=eq.${idf}&select=provider,last_sync_at,last_sync_status`),
      sbSelect(`training_plans?user_id=eq.${idf}&status=in.(active,current)&select=id,status,week_start,week_end,target_race,race_date,phase,phase_week,phase_length_weeks,week_focus,planned_distance_km,planned_hours,updated_at&order=updated_at.desc&limit=4`)
    ]);
  const sessionIds = sessions.map(row => row && row.id).filter(Boolean);
  const executionChunks = [];
  for (let index = 0; index < sessionIds.length; index += 100) {
    executionChunks.push(sessionIds.slice(index, index + 100));
  }
  const executions = executionChunks.length
    ? (await Promise.all(executionChunks.map(ids => sbSelect(
        `workout_execution_records?user_id=eq.${idf}` +
        `&training_session_id=in.(${ids.map(enc).join(",")})` +
        `&select=${REPORT_EXECUTION_COLUMNS.join(",")}`
      )))).flat()
    : [];
  return {
    profile: profile[0] || {},
    metrics: metrics[0] || {},
    weeklySummary: weekly[0] || {},
    readiness: readiness[0] || {},
    readinessHistory,
    trainingSessions: sessions,
    executions,
    currentPlan: plans[0] || null,
    activities: latestAct,
    analyticsActivities: analyticsAct,
    providerAccount: provider[0] || {}
  };
}

function readinessScoreFrom(rd) {
  if (!rd) return null;
  const energy = Number(rd.energy);
  const soreness = Number(rd.muscle_soreness);
  const stress = Number(rd.mental_stress);
  const sleep = Number(rd.sleep_quality);
  const parts = [];
  if (Number.isFinite(energy)) parts.push((energy / 10) * 100);
  if (Number.isFinite(soreness)) parts.push(((11 - soreness) / 10) * 100);
  if (Number.isFinite(stress)) parts.push(((11 - stress) / 10) * 100);
  if (Number.isFinite(sleep)) parts.push((sleep / 5) * 100);
  if (!parts.length) return null;
  return Math.round(parts.reduce((a, b) => a + b, 0) / parts.length);
}

function todaySession(sessions, nowIso) {
  const today = String(nowIso).slice(0, 10);
  return (sessions || []).find(s => String(s.session_date || "").slice(0, 10) === today) || null;
}

function buildSnapshot(bundle, nowIso) {
  const rd = bundle.readiness || {};
  const w = bundle.weeklySummary || {};
  const prov = bundle.providerAccount || {};
  const acts = bundle.activities || [];
  const lastActivityAt = acts.length ? acts[0].start_date : null;
  const lastReadinessAt = rd.readiness_date ? rd.readiness_date + "T12:00:00Z" : null;
  const lastSyncAt = prov.last_sync_at || null;
  const lastActiveAt = deriveLastActiveAt([lastActivityAt, lastReadinessAt, lastSyncAt]);
  const todayKey = String(nowIso).slice(0, 10);
  const keySkipped = (bundle.trainingSessions || []).some(session => {
    const sessionDate = String(session && session.session_date || "").slice(0, 10);
    const execution = executionForSession(bundle.executions, session && session.id);
    const ageDays = (Date.parse(todayKey + "T00:00:00Z") - Date.parse(sessionDate + "T00:00:00Z")) / 86400000;
    return execution && execution.status === "skipped" && ageDays >= 0 && ageDays <= 7 &&
      /threshold|tempo|interval|long|race|time.?trial|hill|speed/i.test(String(session.session_type || session.title || ""));
  });

  return {
    lastActivityAt,
    lastReadinessAt,
    lastActiveAt,
    lastSyncAt,
    readiness: {
      painPresent: rd.pain_present === true,
      painDate: rd.readiness_date || null,
      readinessScore: readinessScoreFrom(rd),
      checkInDate: rd.readiness_date || null
    },
    recoveryStatus: w.recovery_status || "unknown",
    missedKeyWorkout: keySkipped,
    targetEventDate: bundle.profile && bundle.profile.race_date || null,
    missedSessionCount: recentSkippedCount(bundle.trainingSessions, bundle.executions, String(nowIso).slice(0, 10), 7),
    syncFailed: String(prov.last_sync_status || "").toLowerCase() === "failed",
    planMissing: !(bundle.trainingSessions && bundle.trainingSessions.length),
    hasAnyData: Boolean(lastActivityAt || lastReadinessAt || (bundle.metrics && bundle.metrics.last_updated))
  };
}

function sendJson(res, code, body) { return res.status(code).json(body); }

function bearer(req) {
  const h = req.headers.authorization || req.headers.Authorization || "";
  return h.startsWith("Bearer ") ? h.slice(7).trim() : null;
}

async function getCoachingUser(token) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const r = await fetch(`${url}/auth/v1/user`, {
    headers: { Authorization: `Bearer ${token}`, apikey: key }
  });
  if (!r.ok) return null;
  return r.json();
}

/* ═════════════════════ ACTION: activity streams ═════════════════════
 * On-demand time-series for one activity the caller owns. Calendar cards
 * stay lightweight; detail fetches streams once, then we persist a
 * downsampled copy on the activity so reopen does not re-hit the provider.
 */

async function readOwnedActivity(userId, activityId) {
  const url = process.env.SUPABASE_URL;
  const res = await fetch(
    `${url}/rest/v1/activities?id=eq.${encodeURIComponent(activityId)}` +
    `&user_id=eq.${encodeURIComponent(userId)}` +
    `&select=id,source,external_activity_id,raw_data&limit=1`,
    { headers: sbHeaders() }
  );
  if (!res.ok) return null;
  const rows = await res.json();
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}

async function persistActivityStreams(userId, activityId, raw, packed) {
  const url = process.env.SUPABASE_URL;
  const nextRaw = Object.assign({}, raw || {}, { activity_streams: packed });
  await fetch(
    `${url}/rest/v1/activities?id=eq.${encodeURIComponent(activityId)}` +
    `&user_id=eq.${encodeURIComponent(userId)}`,
    {
      method: "PATCH",
      headers: { ...sbHeaders(), Prefer: "return=minimal" },
      body: JSON.stringify({ raw_data: nextRaw, updated_at: new Date().toISOString() })
    }
  );
}

async function readFreshStravaAccount(userId) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const res = await fetch(
    `${url}/rest/v1/strava_accounts?user_id=eq.${encodeURIComponent(userId)}&select=*&limit=1`,
    { headers: { apikey: key, Authorization: `Bearer ${key}` } }
  );
  if (!res.ok) return null;
  const rows = await res.json();
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}

async function refreshStravaAccount(account) {
  const currentUnixTime = Math.floor(Date.now() / 1000);
  if (Number(account.expires_at) > currentUnixTime + 300) return account;
  const response = await fetch("https://www.strava.com/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.STRAVA_CLIENT_ID || "",
      client_secret: process.env.STRAVA_CLIENT_SECRET || "",
      grant_type: "refresh_token",
      refresh_token: account.refresh_token
    })
  });
  const tokenData = await response.json();
  if (!response.ok) return account;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  await fetch(
    `${url}/rest/v1/strava_accounts?user_id=eq.${encodeURIComponent(account.user_id)}`,
    {
      method: "PATCH",
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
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
  return {
    ...account,
    access_token: tokenData.access_token,
    refresh_token: tokenData.refresh_token,
    expires_at: tokenData.expires_at
  };
}

async function fetchStravaActivityStreams(externalId, accessToken) {
  const res = await fetch(
    `https://www.strava.com/api/v3/activities/${encodeURIComponent(externalId)}/streams` +
    `?keys=${STRAVA_STREAM_KEYS}&key_by_type=true`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!res.ok) return null;
  return res.json();
}

function intervalsStreamPaths(id) {
  const typed = intervalsStreamsQuery(INTERVALS_STREAM_TYPES);
  return [
    `/activity/${encodeURIComponent(id)}/streams.json?${typed}`,
    `/activity/${encodeURIComponent(id)}/streams.json`,
    `/activity/${encodeURIComponent(id)}/streams.csv`
  ];
}

async function intervalsFetchStreams(path, accessToken, meta) {
  const wantsCsv = /\.csv(\?|$)/.test(path);
  const res = await fetch(`${INTERVALS_API_BASE}${path}`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: wantsCsv ? "text/csv,application/json,*/*" : "application/json"
    }
  });
  if (meta) {
    meta.httpStatus = res.status;
    meta.contentType = res.headers.get("content-type") || null;
    meta.path = path.split("?")[0];
  }
  if (res.status === 401) {
    const err = new Error("unauthorized");
    err.authExpired = true;
    err.httpStatus = 401;
    throw err;
  }
  if (res.status === 403) {
    const err = new Error("forbidden");
    err.forbidden = true;
    err.httpStatus = 403;
    throw err;
  }
  if (res.status === 429) {
    const err = new Error("rate limit");
    err.rateLimited = true;
    err.httpStatus = 429;
    throw err;
  }
  if (!res.ok) {
    const err = new Error(`Intervals.icu request failed (${res.status}).`);
    err.httpStatus = res.status;
    throw err;
  }
  const text = await res.text();
  const trimmed = String(text || "").trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try { return JSON.parse(trimmed); } catch (e) { return null; }
  }
  return parseIntervalsCsv(trimmed);
}

async function fetchIntervalsActivityStreams(externalId, accessToken) {
  const ids = intervalsActivityIdCandidates(externalId);
  let lastError = null;
  let lastMeta = {};
  let lastEmpty = null;
  for (const id of ids) {
    for (const path of intervalsStreamPaths(id)) {
      const meta = {};
      try {
        const payload = await intervalsFetchStreams(path, accessToken, meta);
        const streams = normalizeProviderStreams(payload);
        if (hasUsableStreams(streams)) {
          return { payload, streams, meta, externalId: id };
        }
        lastEmpty = { payload, meta, externalId: id };
      } catch (error) {
        lastError = error;
        lastMeta = meta;
        if (error && error.authExpired) throw error;
      }
    }
  }
  if (lastEmpty) {
    const err = new Error("intervals_streams_empty");
    err.empty = true;
    err.meta = lastEmpty.meta;
    err.payload = lastEmpty.payload;
    err.externalId = lastEmpty.externalId;
    err.httpStatus = (lastEmpty.meta && lastEmpty.meta.httpStatus) || 200;
    throw err;
  }
  const err = lastError || new Error("intervals_streams_failed");
  err.meta = lastMeta;
  throw err;
}

/*
 * The signed-in athlete's own sync status: which service feeds Athlevo, when
 * the last sync really finished, and whether it worked. Identity comes only
 * from the bearer token; no token or credential column is ever selected.
 */
async function actionActivitySyncStatus(request, response) {
  const user = await requireUser(request);
  if (!user?.id) return response.status(401).json({ error: "Authentication is required." });
  const idf = enc(user.id);
  const [strava, providers, logs, latest] = await Promise.all([
    sbSelect(`strava_accounts?user_id=eq.${idf}&select=user_id`),
    sbSelect(`provider_accounts?user_id=eq.${idf}&access_token=not.is.null&select=provider,status,last_sync_status,sync_started_at,updated_at`),
    sbSelect(`activity_sync_logs?user_id=eq.${idf}&select=source,status,activities_imported,error_message,completed_at&order=completed_at.desc&limit=10`),
    sbSelect(`activities?user_id=eq.${idf}&raw_data->superseded=is.null&select=start_date&order=start_date.desc&limit=1`)
  ]);
  response.setHeader("Cache-Control", "private, no-store");
  return response.status(200).json(deriveActivitySyncStatus({
    stravaAccount: strava[0] || null,
    providerAccounts: providers,
    syncLogs: logs,
    latestActivity: latest[0] || null
  }));
}

async function writeProviderSyncLog(userId, source, status, imported, errorMessage) {
  // Best effort: the status card reads these rows. A failed write never fails a sync.
  try {
    const url = process.env.SUPABASE_URL;
    await fetch(`${url}/rest/v1/activity_sync_logs`, {
      method: "POST",
      headers: { ...sbHeaders(), Prefer: "return=minimal" },
      body: JSON.stringify({
        user_id: userId, source, status, activities_imported: imported,
        error_message: errorMessage || null, completed_at: new Date().toISOString()
      })
    });
  } catch (e) { /* ignored on purpose */ }
}

async function actionActivityStreams(request, response) {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    return sendJson(response, 405, { error: "Method not allowed." });
  }
  const tok = bearer(request);
  if (!tok) return sendJson(response, 401, { error: "Authentication is required." });
  const user = await getCoachingUser(tok);
  if (!user?.id) return sendJson(response, 401, { error: "Your session is invalid or expired." });

  const body = request.body && typeof request.body === "object" ? request.body : {};
  const activityId = String(body.activityId || body.activity_id || "").trim();
  if (!activityId) return sendJson(response, 400, { error: "An activity is required." });

  let row;
  try {
    row = await readOwnedActivity(user.id, activityId);
  } catch (e) {
    return sendJson(response, 503, { streams: null, available: [], reason: "unavailable" });
  }
  if (!row) return sendJson(response, 404, { streams: null, available: [], reason: "not_found" });

  const raw = row.raw_data && typeof row.raw_data === "object" ? row.raw_data : {};
  const source = String(row.source || "").toLowerCase();
  const upstream = String(raw.upstream_source || "").toLowerCase();
  const externalId = row.external_activity_id || raw.upstream_id || null;
  const diagnostics = {
    activity_id: row.id,
    source: source || null,
    upstream_source: raw.upstream_source || null,
    external_id: externalId,
    cached: false,
    fetched_from: null,
    reason: null,
    http_status: null,
    payload_keys: [],
    available: [],
    sample_counts: {}
  };

  const stored = extractStoredStreams(raw);
  if (hasUsableStreams(stored)) {
    diagnostics.cached = true;
    diagnostics.fetched_from = (raw.activity_streams && raw.activity_streams.source) || source || null;
    diagnostics.available = availableGraphKeys(stored, "run");
    diagnostics.sample_counts = streamSampleCounts(stored);
    diagnostics.reason = "ok";
    return sendJson(response, 200, { streams: stored, ...diagnostics });
  }

  let payload = null;
  let fetchFailed = false;
  let intervalsAttempted = false;

  /* Intervals.icu is a gateway. Garmin/COROS/Strava-originated rows stored
     with source=intervals must be fetched from Intervals, not rerouted. */
  if ((source === "intervals" || (!source && raw.upstream_source)) && externalId) {
    intervalsAttempted = true;
    try {
      const account = await readProviderAccount(user.id, "intervals");
      if (account && account.access_token) {
        const fetched = await fetchIntervalsActivityStreams(externalId, account.access_token);
        payload = fetched && fetched.payload;
        diagnostics.fetched_from = "intervals";
        diagnostics.http_status = fetched && fetched.meta && fetched.meta.httpStatus || 200;
        diagnostics.payload_keys = payloadShapeKeys(payload);
        diagnostics.external_id = (fetched && fetched.externalId) || externalId;
      } else {
        fetchFailed = true;
        diagnostics.reason = "fetch_failed";
        diagnostics.http_status = 503;
      }
    } catch (e) {
      const status = Number(e && e.httpStatus) || Number(e && e.meta && e.meta.httpStatus) || 502;
      diagnostics.http_status = status;
      diagnostics.payload_keys = payloadShapeKeys(e && e.payload);
      diagnostics.external_id = (e && e.externalId) || diagnostics.external_id;
      if (e && e.empty) {
        diagnostics.fetched_from = "intervals";
        diagnostics.reason = "no_streams";
      } else if (status === 404) {
        diagnostics.reason = "no_streams";
      } else {
        fetchFailed = true;
        diagnostics.reason = "fetch_failed";
      }
    }
  }

  let streams = normalizeProviderStreams(payload);

  const stravaOwned = source === "strava" || (!intervalsAttempted && upstream === "strava");
  if (!hasUsableStreams(streams) && stravaOwned && (row.external_activity_id || raw.upstream_id)) {
    try {
      const stravaId = source === "strava" ? row.external_activity_id : (raw.upstream_id || row.external_activity_id);
      let account = await readFreshStravaAccount(user.id);
      if (account && account.access_token) {
        account = await refreshStravaAccount(account);
        payload = await fetchStravaActivityStreams(stravaId, account.access_token);
        diagnostics.fetched_from = "strava";
        diagnostics.payload_keys = payloadShapeKeys(payload);
        streams = normalizeProviderStreams(payload);
        fetchFailed = false;
      }
    } catch (e) {
      fetchFailed = true;
      diagnostics.http_status = diagnostics.http_status || 502;
    }
  }

  if (!hasUsableStreams(streams)) {
    diagnostics.reason = diagnostics.reason || (fetchFailed ? "fetch_failed" : "no_streams");
    diagnostics.available = [];
    diagnostics.sample_counts = {};
    const status = diagnostics.reason === "fetch_failed" ? 502 : 200;
    return sendJson(response, status, { streams: null, ...diagnostics });
  }

  const packed = packStreamsForStore(streams, { source: diagnostics.fetched_from || source || null });
  if (packed) {
    try { await persistActivityStreams(user.id, row.id, raw, packed); } catch (e) { /* cache is best-effort */ }
  }
  const usable = packed || streams;
  diagnostics.reason = "ok";
  diagnostics.available = availableGraphKeys(usable, "run");
  diagnostics.sample_counts = streamSampleCounts(usable);
  return sendJson(response, 200, { streams: usable, ...diagnostics });
}

/* ═════════════════════ ACTION: weather context ══════════════════════ */

function roundedCoordinate(value, min, max) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max) return null;
  return Math.round(number * 100) / 100;
}

async function actionWeatherContext(request, response) {
  const url = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    return sendJson(response, 503, {
      available: false,
      weather: null,
      risk: null,
      code: "WEATHER_UNAVAILABLE"
    });
  }

  const tok = bearer(request);
  if (!tok) return sendJson(response, 401, { error: "Authentication is required." });
  const user = await getCoachingUser(tok);
  if (!user?.id) return sendJson(response, 401, { error: "Your session is invalid or expired." });

  const body = request.body && typeof request.body === "object" ? request.body : {};
  const hasLat = body.lat !== undefined;
  const hasLng = body.lng !== undefined;
  if (hasLat !== hasLng) {
    return sendJson(response, 400, { error: "Both latitude and longitude are required." });
  }

  let query = "";
  if (hasLat && hasLng) {
    const lat = roundedCoordinate(body.lat, -90, 90);
    const lng = roundedCoordinate(body.lng, -180, 180);
    if (lat === null || lng === null) {
      return sendJson(response, 400, { error: "Location coordinates are invalid." });
    }
    query = `${lat.toFixed(2)},${lng.toFixed(2)}`;
  } else {
    // The caller cannot select an athlete. The verified JWT is the sole
    // authority for the profile fallback, and only the location column is read.
    const profile = await sbCoachRead(
      `profiles?id=eq.${enc(user.id)}&select=location&limit=1`
    );
    if (!profile.ok) {
      return sendJson(response, 503, {
        available: false,
        weather: null,
        risk: null,
        code: "WEATHER_UNAVAILABLE"
      });
    }
    query = String(profile.rows[0]?.location || "").trim().slice(0, 160);
    if (!query) {
      return sendJson(response, 200, {
        available: false,
        weather: null,
        risk: null,
        reason: "location_unavailable"
      });
    }
  }

  if (!process.env.WEATHERAPI_KEY) {
    return sendJson(response, 503, {
      available: false,
      weather: null,
      risk: null,
      code: "WEATHER_UNAVAILABLE"
    });
  }

  try {
    const weather = await fetchWeatherContext(query, {
      apiKey: process.env.WEATHERAPI_KEY
    });
    return sendJson(response, 200, {
      available: true,
      weather,
      risk: deriveWeatherRisk(weather)
    });
  } catch {
    // Provider failures are deliberately quiet and contain no location,
    // provider payload, token, or secret in logs or in the response.
    return sendJson(response, 503, {
      available: false,
      weather: null,
      risk: null,
      code: "WEATHER_UNAVAILABLE"
    });
  }
}

/* ═════════════════ COACH → ATHLETE INVITE actions ══════════════════ */

function safeInviteMetadata(invite) {
  const effectiveStatus = invite && invite.status === "pending" && isInviteExpired(invite)
    ? "expired"
    : invite && invite.status;
  return {
    id: invite && invite.id,
    email: invite && invite.email_normalized,
    status: effectiveStatus || "pending",
    permission_level: invite && invite.permission_level,
    created_at: invite && invite.created_at,
    expires_at: invite && invite.expires_at
  };
}

async function loadInviteActor(request) {
  const tok = bearer(request);
  if (!tok) return { ok: false, status: 401, error: "Authentication is required." };
  const user = await getCoachingUser(tok);
  if (!user || !user.id) {
    return { ok: false, status: 401, error: "Your session is invalid or expired." };
  }
  const profile = await loadCoachProfile(user.id);
  return { ok: true, user, profile };
}

async function sbCoachRpc(name, body) {
  try {
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const r = await fetch(`${url}/rest/v1/rpc/${encodeURIComponent(name)}`, {
      method: "POST",
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body || {})
    });
    const data = await r.json().catch(() => null);
    return { ok: r.ok, status: r.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

function inviteAppOrigin() {
  const configured = String(process.env.APP_URL || "").trim();
  try {
    const parsed = new URL(configured || "https://athlevo.org");
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.origin;
    }
  } catch {}
  return "https://athlevo.org";
}

function escapeInviteHtml(value) {
  return String(value == null ? "" : value).replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

async function sendCoachInviteEmail({ email, coachName, rawToken }) {
  const apiKey = String(process.env.RESEND_API_KEY || "").trim();
  if (!apiKey) return { ok: false, setupRequired: true, status: 0 };

  const from = String(process.env.ATHLEVO_INVITE_FROM_EMAIL || "").trim() ||
    "Athlevo <noreply@athlevo.org>";
  const displayName = (String(coachName || "Your coach").replace(/[\r\n\u0000-\u001f]+/g, " ").trim() || "Your coach").slice(0, 100);
  const acceptanceUrl = new URL(inviteAppOrigin() + "/");
  acceptanceUrl.searchParams.set("invite", rawToken);
  const safeName = escapeInviteHtml(displayName);
  const safeUrl = escapeInviteHtml(acceptanceUrl.toString());
  const html = `<!doctype html><html><body style="margin:0;background:#f6f6f4;color:#141416;font-family:Arial,sans-serif"><div style="max-width:560px;margin:0 auto;padding:36px 22px">${EMAIL_BRAND_HEADER}<p style="font-size:16px;line-height:1.6;margin:0 0 16px">${safeName} has invited you to join their coaching roster on Athlevo.</p><p style="font-size:16px;line-height:1.6;margin:0 0 24px">Accept this invitation to connect with your coach and start receiving personalized training.</p><a href="${safeUrl}" style="display:inline-block;background:#c0272d;color:#fff;text-decoration:none;font-weight:700;padding:13px 20px;border-radius:999px">Accept Invitation</a><p style="font-size:13px;line-height:1.5;color:#6d7075;margin:24px 0 0">This invitation expires in 7 days.</p><p style="font-size:13px;line-height:1.5;color:#6d7075;margin:8px 0 0">If you didn't expect this invitation, you can ignore this email.</p></div></body></html>`;

  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        from,
        to: [email],
        reply_to: "support@athlevo.org",
        subject: `${displayName} invited you to train with Athlevo`,
        html
      })
    });
    return {
      ok: r.ok,
      setupRequired: r.status === 401 || r.status === 403 || r.status === 422,
      status: r.status
    };
  } catch {
    return { ok: false, setupRequired: false, status: 0 };
  }
}

function inviteEmailFailure(response, result) {
  return sendJson(response, 503, {
    code: result && result.setupRequired
      ? "INVITE_EMAIL_SETUP_REQUIRED"
      : "INVITE_EMAIL_UNAVAILABLE",
    error: result && result.setupRequired
      ? "Invitation email is not configured yet. Set up and verify the Resend sender, then try again."
      : "The invitation email could not be sent. Please try again."
  });
}

async function actionCoachingInviteCreate(request, response) {
  const actor = await loadInviteActor(request);
  if (!actor.ok) return sendJson(response, actor.status, { error: actor.error });
  if (!canManageOwnCoachInvites(actor.profile)) {
    return sendJson(response, 403, { error: "Coach access is required.", role: resolveRole(actor.profile) });
  }

  const body = request.body && typeof request.body === "object" ? request.body : {};
  const email = normalizeInviteEmail(body.email);
  if (!validateInviteEmail(email)) {
    return sendJson(response, 400, { code: "INVALID_INVITE_EMAIL", error: "Enter a valid athlete email." });
  }
  if (normalizeInviteEmail(actor.user.email) === email) {
    return sendJson(response, 400, { code: "INVITE_SELF", error: "Invite an athlete using a different email." });
  }
  if (!process.env.RESEND_API_KEY) {
    return inviteEmailFailure(response, { setupRequired: true });
  }

  const existing = await sbCoachRead(
    `coach_athlete_invites?coach_id=eq.${enc(actor.user.id)}&email_normalized=eq.${enc(email)}` +
      `&status=eq.pending&select=id,email_normalized,status,permission_level,created_at,expires_at&limit=1`
  );
  if (!existing.ok) {
    return sendJson(response, 503, { error: "Invitations are unavailable right now." });
  }
  if (existing.rows[0]) {
    if (isInviteExpired(existing.rows[0])) {
      const expired = await sbCoachWrite(
        `coach_athlete_invites?id=eq.${enc(existing.rows[0].id)}&coach_id=eq.${enc(actor.user.id)}&status=eq.pending`,
        "PATCH",
        { status: "expired" }
      );
      if (!expired.ok || !expired.rows[0]) {
        return sendJson(response, 409, { error: "This invitation changed. Refresh and try again." });
      }
    } else {
      return sendJson(response, 409, {
        code: "INVITE_ALREADY_PENDING",
        error: "An invitation is already pending for this email.",
        invite: safeInviteMetadata(existing.rows[0])
      });
    }
  }

  const relationship = await sbCoachRpc("athlevo_invite_has_active_relationship", {
    p_coach_id: actor.user.id,
    p_email_normalized: email
  });
  if (!relationship.ok) {
    return sendJson(response, 503, { error: "The coaching roster could not be verified." });
  }
  if (relationship.data === true) {
    return sendJson(response, 409, {
      code: "ATHLETE_ALREADY_ON_ROSTER",
      error: "This athlete is already on your roster."
    });
  }

  const rawToken = generateInviteToken();
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS).toISOString();
  const saved = await sbCoachWrite("coach_athlete_invites", "POST", {
    coach_id: actor.user.id,
    email_normalized: email,
    token_hash: hashInviteToken(rawToken),
    permission_level: "read_write",
    status: "pending",
    expires_at: expiresAt
  });
  if (!saved.ok || !saved.rows[0]) {
    if (saved.status === 409) {
      return sendJson(response, 409, {
        code: "INVITE_ALREADY_PENDING",
        error: "An invitation is already pending for this email."
      });
    }
    return sendJson(response, 500, { error: "The invitation could not be created." });
  }

  const delivery = await sendCoachInviteEmail({
    email,
    coachName: actor.profile && actor.profile.full_name,
    rawToken
  });
  if (!delivery.ok) return inviteEmailFailure(response, delivery);
  return sendJson(response, 201, {
    sent: true,
    invite: safeInviteMetadata(saved.rows[0])
  });
}

async function actionCoachingInviteList(request, response) {
  const actor = await loadInviteActor(request);
  if (!actor.ok) return sendJson(response, actor.status, { error: actor.error });
  if (!canManageOwnCoachInvites(actor.profile)) {
    return sendJson(response, 403, { error: "Coach access is required.", role: resolveRole(actor.profile) });
  }
  const result = await sbCoachRead(
    `coach_athlete_invites?coach_id=eq.${enc(actor.user.id)}` +
      `&select=id,email_normalized,status,permission_level,created_at,expires_at` +
      `&order=created_at.desc&limit=100`
  );
  if (!result.ok) return sendJson(response, 503, { error: "Invitations are unavailable right now." });
  return sendJson(response, 200, { invites: result.rows.map(safeInviteMetadata) });
}

async function actionCoachingInviteResend(request, response) {
  const actor = await loadInviteActor(request);
  if (!actor.ok) return sendJson(response, actor.status, { error: actor.error });
  if (!canManageOwnCoachInvites(actor.profile)) {
    return sendJson(response, 403, { error: "Coach access is required.", role: resolveRole(actor.profile) });
  }
  if (!process.env.RESEND_API_KEY) {
    return inviteEmailFailure(response, { setupRequired: true });
  }
  const inviteId = request.body && request.body.invite_id;
  if (!inviteId) return sendJson(response, 400, { error: "invite_id is required." });
  const found = await sbCoachRead(
    `coach_athlete_invites?id=eq.${enc(inviteId)}&coach_id=eq.${enc(actor.user.id)}` +
      `&select=id,email_normalized,status,permission_level,created_at,expires_at&limit=1`
  );
  if (!found.ok) return sendJson(response, 503, { error: "The invitation could not be verified." });
  const invite = found.rows[0];
  if (!invite) return sendJson(response, 404, { error: "Invitation not found." });
  const transition = validateInviteTransition(invite.status, "resend");
  if (!transition.ok) {
    return sendJson(response, 409, { code: "INVITE_NOT_PENDING", error: "Only pending invitations can be resent." });
  }

  const rawToken = generateInviteToken();
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS).toISOString();
  const saved = await sbCoachWrite(
    `coach_athlete_invites?id=eq.${enc(invite.id)}&coach_id=eq.${enc(actor.user.id)}&status=eq.pending`,
    "PATCH",
    { token_hash: hashInviteToken(rawToken), expires_at: expiresAt }
  );
  if (!saved.ok || !saved.rows[0]) {
    return sendJson(response, 409, { error: "This invitation is no longer pending." });
  }
  const delivery = await sendCoachInviteEmail({
    email: invite.email_normalized,
    coachName: actor.profile && actor.profile.full_name,
    rawToken
  });
  if (!delivery.ok) return inviteEmailFailure(response, delivery);
  return sendJson(response, 200, { sent: true, invite: safeInviteMetadata(saved.rows[0]) });
}

async function actionCoachingInviteRevoke(request, response) {
  const actor = await loadInviteActor(request);
  if (!actor.ok) return sendJson(response, actor.status, { error: actor.error });
  if (!canManageOwnCoachInvites(actor.profile)) {
    return sendJson(response, 403, { error: "Coach access is required.", role: resolveRole(actor.profile) });
  }
  const inviteId = request.body && request.body.invite_id;
  if (!inviteId) return sendJson(response, 400, { error: "invite_id is required." });
  const found = await sbCoachRead(
    `coach_athlete_invites?id=eq.${enc(inviteId)}&coach_id=eq.${enc(actor.user.id)}` +
      `&select=id,email_normalized,status,permission_level,created_at,expires_at&limit=1`
  );
  if (!found.ok) return sendJson(response, 503, { error: "The invitation could not be verified." });
  const invite = found.rows[0];
  if (!invite) return sendJson(response, 404, { error: "Invitation not found." });
  const transition = validateInviteTransition(invite.status, "revoke");
  if (!transition.ok) {
    return sendJson(response, 409, { code: "INVITE_NOT_PENDING", error: "This invitation is no longer pending." });
  }
  const saved = await sbCoachWrite(
    `coach_athlete_invites?id=eq.${enc(invite.id)}&coach_id=eq.${enc(actor.user.id)}&status=eq.pending`,
    "PATCH",
    { status: "revoked", revoked_at: new Date().toISOString() }
  );
  if (!saved.ok || !saved.rows[0]) {
    return sendJson(response, 409, { error: "This invitation is no longer pending." });
  }
  return sendJson(response, 200, { revoked: true, invite: safeInviteMetadata(saved.rows[0]) });
}

async function actionCoachingInviteAccept(request, response) {
  const actor = await loadInviteActor(request);
  if (!actor.ok) return sendJson(response, actor.status, { error: actor.error });
  const body = request.body && typeof request.body === "object" ? request.body : {};
  const rawToken = typeof body.token === "string" ? body.token.trim() : "";
  if (rawToken.length < 20 || rawToken.length > 512) {
    return sendJson(response, 400, { state: "invalid", error: "This invitation link is invalid." });
  }
  const authenticatedEmail = normalizeInviteEmail(actor.user.email);
  if (!validateInviteEmail(authenticatedEmail)) {
    return sendJson(response, 409, { state: "wrong_email", error: "Your signed-in account has no verified email." });
  }
  const tokenHash = hashInviteToken(rawToken);
  const lookup = await sbCoachRead(
    `coach_athlete_invites?token_hash=eq.${enc(tokenHash)}` +
      `&select=id,coach_id,email_normalized,status,permission_level,created_at,expires_at,accepted_by&limit=1`
  );
  if (!lookup.ok) return sendJson(response, 503, { error: "The invitation could not be verified." });
  const invite = lookup.rows[0];
  if (!invite) return sendJson(response, 404, { state: "invalid", error: "This invitation link is invalid." });

  const coachRows = await sbSelect(
    `profiles?id=eq.${enc(invite.coach_id)}&select=full_name&limit=1`
  );
  const coachName = String(coachRows[0] && coachRows[0].full_name || "Your coach");
  let state = invite.status;
  if (invite.status === "pending" && isInviteExpired(invite)) state = "expired";
  if (authenticatedEmail !== invite.email_normalized) state = "wrong_email";

  if (body.intent === "preview") {
    return sendJson(response, 200, {
      state,
      coach_name: coachName,
      invitation_email: invite.email_normalized,
      current_email: authenticatedEmail,
      expires_at: invite.expires_at
    });
  }
  if (body.intent !== "accept") {
    return sendJson(response, 400, { error: "Invite intent must be preview or accept." });
  }
  if (state === "wrong_email") {
    return sendJson(response, 403, {
      state,
      invitation_email: invite.email_normalized,
      current_email: authenticatedEmail,
      error: "Sign in with the email address that received this invitation."
    });
  }

  const accepted = await sbCoachRpc("athlevo_accept_coach_invite", {
    p_token_hash: tokenHash,
    p_athlete_id: actor.user.id,
    p_email_normalized: authenticatedEmail
  });
  if (!accepted.ok) {
    return sendJson(response, 503, { error: "The invitation could not be accepted." });
  }
  const result = Array.isArray(accepted.data) ? accepted.data[0] : accepted.data;
  const resultState = result && result.result_state || "invalid";
  const success = resultState === "accepted_now";
  const alreadyAccepted = resultState === "accepted";
  const code = success ? 200 : alreadyAccepted ? 200 : resultState === "wrong_email" ? 403 : 409;
  return sendJson(response, code, {
    state: success ? "accepted" : resultState,
    accepted: success,
    already_accepted: alreadyAccepted,
    coach_name: coachName,
    assignment_id: success ? result.result_assignment_id : undefined
  });
}

/* ─────────────── Coach join links (shareable, no email service) ─────────────── */

function joinLinkUrl(code) {
  const link = new URL(inviteAppOrigin() + "/");
  link.searchParams.set("coach", code);
  return link.toString();
}

async function actionCoachingJoinLink(request, response) {
  const actor = await loadInviteActor(request);
  if (!actor.ok) return sendJson(response, actor.status, { error: actor.error });
  if (!canManageOwnCoachInvites(actor.profile)) {
    return sendJson(response, 403, { error: "Coach access is required.", role: resolveRole(actor.profile) });
  }
  const body = request.body && typeof request.body === "object" ? request.body : {};
  const existing = await sbCoachRead(
    `coach_join_links?coach_id=eq.${enc(actor.user.id)}&active=eq.true&select=id,code&limit=1`
  );
  if (!existing.ok) return sendJson(response, 503, { error: "Your invite link is unavailable right now." });
  const current = existing.rows[0];
  if (current && body.rotate !== true) {
    return sendJson(response, 200, { code: current.code, url: joinLinkUrl(current.code), created: false });
  }
  if (current) {
    const retired = await sbCoachWrite(
      `coach_join_links?id=eq.${enc(current.id)}&coach_id=eq.${enc(actor.user.id)}&active=eq.true`,
      "PATCH",
      { active: false, rotated_at: new Date().toISOString() }
    );
    if (!retired.ok) return sendJson(response, 503, { error: "Your invite link could not be replaced." });
  }
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = generateJoinCode();
    const saved = await sbCoachWrite("coach_join_links", "POST", { coach_id: actor.user.id, code, active: true });
    if (saved.ok && saved.rows[0]) {
      return sendJson(response, 201, { code, url: joinLinkUrl(code), created: true, rotated: Boolean(current) });
    }
    if (saved.status !== 409) break; // 409 = code collision; anything else is a real failure
  }
  return sendJson(response, 500, { error: "Your invite link could not be created." });
}

async function actionCoachingJoinAccept(request, response) {
  const actor = await loadInviteActor(request);
  if (!actor.ok) return sendJson(response, actor.status, { error: actor.error });
  const body = request.body && typeof request.body === "object" ? request.body : {};
  const code = normalizeJoinCode(body.code);
  if (!validateJoinCode(code)) {
    return sendJson(response, 400, { state: "invalid", error: "This invite link is not valid." });
  }
  if (body.intent !== "preview" && body.intent !== "accept") {
    return sendJson(response, 400, { error: "Intent must be preview or accept." });
  }
  const link = await sbCoachRead(`coach_join_links?code=eq.${enc(code)}&active=eq.true&select=id,coach_id&limit=1`);
  if (!link.ok) return sendJson(response, 503, { error: "The invite link could not be verified." });
  const row = link.rows[0];
  if (!row) return sendJson(response, 404, { state: "invalid", error: "This invite link is no longer valid." });

  const coachRows = await sbSelect(`profiles?id=eq.${enc(row.coach_id)}&select=full_name,role&limit=1`);
  const coachName = String(coachRows[0] && coachRows[0].full_name || "Your coach");

  if (body.intent === "preview") {
    let state = "pending";
    if (row.coach_id === actor.user.id) {
      state = "conflict";
    } else {
      const mine = await sbCoachRead(
        `coach_athlete_assignments?athlete_id=eq.${enc(actor.user.id)}&status=in.(invited,active,paused)` +
          `&select=coach_id,status&limit=10`
      );
      if (!mine.ok) return sendJson(response, 503, { error: "The invite link could not be verified." });
      if (mine.rows.some(item => item.coach_id === row.coach_id)) state = "already_on_roster";
      else if (mine.rows.some(item => item.status === "active")) state = "has_other_coach";
    }
    return sendJson(response, 200, { state, coach_name: coachName });
  }

  const joined = await sbCoachRpc("athlevo_join_coach_by_code", { p_code: code, p_athlete_id: actor.user.id });
  if (!joined.ok) return sendJson(response, 503, { error: "You could not be added right now." });
  const result = Array.isArray(joined.data) ? joined.data[0] : joined.data;
  const resultState = result && result.result_state || "invalid";
  const success = resultState === "accepted_now";
  return sendJson(response, success || resultState === "already_on_roster" ? 200 : 409, {
    state: success ? "accepted" : resultState,
    accepted: success,
    already_on_roster: resultState === "already_on_roster",
    coach_name: coachName
  });
}

/* Admin only: make a signed-up user a coach, or take coach access away. */
async function actionCoachingGrantCoach(request, response) {
  const actor = await loadInviteActor(request);
  if (!actor.ok) return sendJson(response, actor.status, { error: actor.error });
  if (resolveRole(actor.profile) !== "admin") {
    return sendJson(response, 403, { error: "Admin access is required.", role: resolveRole(actor.profile) });
  }
  const body = request.body && typeof request.body === "object" ? request.body : {};
  const email = normalizeInviteEmail(body.email);
  if (!validateInviteEmail(email)) {
    return sendJson(response, 400, { code: "INVALID_EMAIL", error: "Enter a valid email address." });
  }
  const role = body.role === "athlete" ? "athlete" : "coach";
  if (normalizeInviteEmail(actor.user.email) === email) {
    return sendJson(response, 400, { code: "SELF", error: "You cannot change your own access." });
  }
  const changed = await sbCoachRpc("athlevo_set_role_by_email", { p_email: email, p_role: role });
  if (!changed.ok) return sendJson(response, 503, { error: "Coach access could not be updated right now." });
  const result = Array.isArray(changed.data) ? changed.data[0] : changed.data;
  const state = result && result.result_state || "failed";
  if (state === "updated") return sendJson(response, 200, { state, role });
  const message = state === "not_found"
    ? "No Athlevo account uses that email yet. Ask them to sign up first, then try again."
    : state === "is_admin" ? "That account is an admin; its access is not changed here."
    : state === "no_profile" ? "That account has not finished signing up yet."
    : "Coach access could not be updated.";
  return sendJson(response, state === "not_found" ? 404 : 409, { state, error: message });
}

async function actionCoachingDashboardRoster(request, response) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return sendJson(response, 500, { error: "Server is not configured." });

  const tok = bearer(request);
  if (!tok) return sendJson(response, 401, { error: "Authentication is required." });
  const user = await getCoachingUser(tok);
  if (!user || !user.id) return sendJson(response, 401, { error: "Your session is invalid or expired." });

  const profile = await loadCoachProfile(user.id);
  if (!canAccessCoachDashboard(profile)) {
    return sendJson(response, 403, { error: "Coach access is required.", role: resolveRole(profile) });
  }
  const assignments = await loadActiveAssignments(user.id);
  const nowIso = new Date().toISOString();

  try {
    const ids = assignedAthleteIds(assignments, user.id);
    if (!ids.length) {
      return sendJson(response, 200, { role: resolveRole(profile), athletes: [], roster_size: 0 });
    }
    const reviews = await sbSelect(
      `coach_attention_reviews?coach_id=eq.${enc(user.id)}&alert_key=not.like.${enc(WORKOUT_REVIEW_PREFIX + "*")}&select=athlete_id,alert_key,reviewed_at`
    );
    const athletes = [];
    for (const athleteId of ids) {
      const bundle = await loadAthleteBundle(athleteId, nowIso);
      const snapshot = buildSnapshot(bundle, nowIso);
      const attention = classifyAttention(snapshot, { now: nowIso });
      const today = todaySession(bundle.trainingSessions, nowIso);
      const entry = buildRosterEntry({
        profile: bundle.profile,
        metrics: bundle.metrics,
        weeklySummary: bundle.weeklySummary,
        readiness: { readinessScore: snapshot.readiness.readinessScore, pain_present: snapshot.readiness.painPresent },
        todaySession: today,
        todayExecution: today ? executionForSession(bundle.executions, today.id) : null,
        latestActivity: (bundle.activities || [])[0] || null,
        providerAccount: { last_sync_at: bundle.providerAccount.last_sync_at, last_sync_status: bundle.providerAccount.last_sync_status },
        attention,
        lastActiveAt: snapshot.lastActiveAt
      });
      entry.reviewed_alert_keys = reviews
        .filter(r => String(r.athlete_id) === String(athleteId))
        .map(r => r.alert_key);
      athletes.push(entry);
    }
    return sendJson(response, 200, { role: resolveRole(profile), athletes, roster_size: athletes.length });
  } catch (err) {
    return sendJson(response, 500, { error: "The coach dashboard could not load." });
  }
}

async function actionCoachingDashboardAthlete(request, response) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return sendJson(response, 500, { error: "Server is not configured." });

  const tok = bearer(request);
  if (!tok) return sendJson(response, 401, { error: "Authentication is required." });
  const user = await getCoachingUser(tok);
  if (!user || !user.id) return sendJson(response, 401, { error: "Your session is invalid or expired." });

  const profile = await loadCoachProfile(user.id);
  if (!canAccessCoachDashboard(profile)) {
    return sendJson(response, 403, { error: "Coach access is required.", role: resolveRole(profile) });
  }
  const assignments = await loadActiveAssignments(user.id);
  const nowIso = new Date().toISOString();

  try {
    const athleteId = request.query && (request.query.athlete_id || request.query.athleteId);
    if (!athleteId) return sendJson(response, 400, { error: "athlete_id is required." });
    if (!canCoachAccessAthlete(assignments, user.id, athleteId)) {
      return sendJson(response, 403, { error: "You are not assigned to this athlete." });
    }
    const bundle = await loadAthleteBundle(athleteId, nowIso, { includeAnalytics: true });
    const snapshot = buildSnapshot(bundle, nowIso);
    const attention = classifyAttention(snapshot, { now: nowIso });
    const assignment = assignments.find(row =>
      String(row.coach_id) === String(user.id) &&
      String(row.athlete_id) === String(athleteId) &&
      row.status === "active"
    ) || null;
    const todayKey = nowIso.slice(0, 10);
    const upcoming = bundle.trainingSessions.find(session =>
      String(session.session_date || "").slice(0, 10) >= todayKey
    ) || null;
    const currentPlan = bundle.currentPlan || {};
    const planSession = bundle.trainingSessions.find(session => session && (session.phase || session.week_focus)) || {};
    // Completed work the athlete's watch/app already imported, for the week being viewed.
    // A failed lookup just leaves the week showing planned work only.
    const weekStartKey = dateKey(request.query && request.query.week_start) || todayKey;
    let weekActivities = [];
    try {
      weekActivities = await sbSelect(
        `activities?user_id=eq.${enc(athleteId)}` +
          `&start_date=gte.${enc(addDateDays(weekStartKey, -8))}T00:00:00Z` +
          `&start_date=lte.${enc(addDateDays(weekStartKey, 15))}T00:00:00Z` +
          `&select=start_date,timezone,sport_type,activity_type,source,distance_meters,moving_time_seconds,average_heartrate,trainer,raw_data` +
          `&order=start_date.asc&limit=120`
      );
    } catch (err) {
      weekActivities = [];
    }
    const trainingWeek = buildCoachTrainingWeek({
      sessions: bundle.trainingSessions,
      executions: bundle.executions,
      weekStart: request.query && request.query.week_start || todayKey,
      today: todayKey,
      activities: weekActivities
    });
    const overview = buildAthleteOverview({
      profile: bundle.profile,
      readiness: { readinessScore: snapshot.readiness.readinessScore, pain_present: snapshot.readiness.painPresent, readiness_date: bundle.readiness.readiness_date },
      weeklySummary: bundle.weeklySummary,
      recentActivities: bundle.activities,
      todaySession: todaySession(bundle.trainingSessions, nowIso),
      upcomingSession: upcoming,
      planPhase: currentPlan.phase || planSession.phase,
      planWeekFocus: currentPlan.week_focus || planSession.week_focus,
      hasActivePlan: Boolean(currentPlan.id),
      todayKey,
      metrics: bundle.metrics,
      assignmentPermission: assignment && assignment.permission_level,
      trainingWeek,
      attention,
      lastSyncAt: snapshot.lastSyncAt,
      lastActiveAt: snapshot.lastActiveAt
    });
    // Tells the screen whether to offer several workouts per day and strength programmes.
    overview.multi_workout_enabled = await multiWorkoutSchemaReady();
    overview.plan_draft_enabled = mayDraftPlans(profile) && overview.multi_workout_enabled;
    overview.coaching_analytics = buildCoachAnalytics({
      activities: bundle.analyticsActivities,
      sessions: bundle.trainingSessions,
      executions: bundle.executions,
      today: todayKey
    });
    overview.coach_check_ins = buildCoachCheckIns(bundle.readinessHistory);
    // The athlete's full report on each workout this week, with whether THIS coach has reviewed
    // it since it last changed. Read-only; a failed review lookup just shows "not reviewed".
    try {
      const weekSessions = (trainingWeek.sessions || []).map(row => String(row.id));
      const reviewRows = weekSessions.length
        ? await sbSelect(
            `coach_attention_reviews?coach_id=eq.${enc(user.id)}&athlete_id=eq.${enc(athleteId)}` +
              `&alert_key=in.(${weekSessions.map(id => enc(`"${reportAlertKey(id)}"`)).join(",")})` +
              `&select=alert_key,reviewed_at`
          )
        : [];
      const bySession = new Map(bundle.trainingSessions.map(row => [String(row.id), row]));
      overview.workout_reports = {};
      for (const execution of bundle.executions) {
        const id = String(execution.training_session_id);
        if (!weekSessions.includes(id)) continue;
        const report = buildWorkoutReport(bySession.get(id), execution);
        if (report) overview.workout_reports[id] = { ...report, reviewed: isReportReviewed(report, reviewRows) };
      }
    } catch {
      overview.workout_reports = {};
    }
    overview.screenshots_enabled = screenshotsEnabled();
    // The builder shows THIS athlete's numbers next to each zone target.
    overview.training_paces = await loadAthletePaces(athleteId);
    try {
      overview.coach_notes = await loadCoachNotesForAthlete(
        athleteId,
        user.id,
        canCoachManageAthlete(assignments, user.id, athleteId)
      );
    } catch {
      // Keep the rest of Athlete Detail usable if the additive migration has
      // not been applied yet; never misrepresent this as a genuine empty list.
      overview.coach_notes = { notes: [], can_create: false, unavailable: true };
    }
    return sendJson(response, 200, { athlete: overview });
  } catch (err) {
    return sendJson(response, 500, { error: "The coach dashboard could not load." });
  }
}

async function actionCoachingDashboardNotes(request, response) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return sendJson(response, 500, { error: "Server is not configured." });
  if (!["POST", "PATCH", "DELETE"].includes(request.method)) {
    response.setHeader("Allow", "POST, PATCH, DELETE");
    return sendJson(response, 405, { error: "Method not allowed." });
  }

  const tok = bearer(request);
  if (!tok) return sendJson(response, 401, { error: "Authentication is required." });
  const user = await getCoachingUser(tok);
  if (!user || !user.id) return sendJson(response, 401, { error: "Your session is invalid or expired." });
  const profile = await loadCoachProfile(user.id);
  if (!canAccessCoachDashboard(profile)) {
    return sendJson(response, 403, { error: "Coach access is required.", role: resolveRole(profile) });
  }

  const body = request.body || {};
  const athleteId = body.athlete_id;
  if (!athleteId) return sendJson(response, 400, { error: "athlete_id is required." });
  const assignments = await loadActiveAssignments(user.id);
  if (!canCoachAccessAthlete(assignments, user.id, athleteId)) {
    return sendJson(response, 403, { error: "You are not assigned to this athlete." });
  }
  const canWrite = canCoachManageAthlete(assignments, user.id, athleteId);
  if (!canWrite) {
    return sendJson(response, 403, { error: "This assignment allows viewing notes only." });
  }

  try {
    if (request.method === "POST") {
      const validated = validateCoachNoteCreate(body.note);
      if (!validated.ok) return sendJson(response, 400, { error: validated.error });
      const saved = await sbCoachWrite("coach_notes", "POST", {
        athlete_id: athleteId,
        author_user_id: user.id,
        body: validated.value.body,
        pinned: validated.value.pinned
      });
      if (!saved.ok || !saved.rows[0]) return sendJson(response, 500, { error: "The note could not be saved." });
    } else {
      const noteId = body.note_id;
      if (!noteId) return sendJson(response, 400, { error: "note_id is required." });
      const existing = await sbCoachRead(
        `coach_notes?id=eq.${enc(noteId)}&athlete_id=eq.${enc(athleteId)}` +
          `&select=id,athlete_id,author_user_id,body,pinned,created_at,updated_at&limit=1`
      );
      if (!existing.ok) return sendJson(response, 500, { error: "The note could not be verified." });
      const note = existing.rows[0];
      if (!note) return sendJson(response, 404, { error: "Note not found." });
      if (!canMutateCoachNote(note, user.id, canWrite)) {
        return sendJson(response, 403, { error: "Only the note author can change this note." });
      }
      if (request.method === "PATCH") {
        const validated = validateCoachNotePatch(body.note);
        if (!validated.ok) return sendJson(response, 400, { error: validated.error });
        const saved = await sbCoachWrite(
          `coach_notes?id=eq.${enc(noteId)}&athlete_id=eq.${enc(athleteId)}&author_user_id=eq.${enc(user.id)}`,
          "PATCH",
          { ...validated.value, updated_at: new Date().toISOString() }
        );
        if (!saved.ok || !saved.rows[0]) return sendJson(response, 500, { error: "The note could not be updated." });
      } else {
        const removed = await sbCoachWrite(
          `coach_notes?id=eq.${enc(noteId)}&athlete_id=eq.${enc(athleteId)}&author_user_id=eq.${enc(user.id)}`,
          "DELETE"
        );
        if (!removed.ok) return sendJson(response, 500, { error: "The note could not be deleted." });
      }
    }
    const notes = await loadCoachNotesForAthlete(athleteId, user.id, canWrite);
    return sendJson(response, 200, { coach_notes: notes });
  } catch (err) {
    return sendJson(response, 500, { error: "Coach notes are unavailable right now." });
  }
}

async function actionCoachingDashboardMessages(request, response) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return sendJson(response, 500, { error: "Server is not configured." });
  if (!["GET", "POST"].includes(request.method)) {
    response.setHeader("Allow", "GET, POST");
    return sendJson(response, 405, { error: "Method not allowed." });
  }

  const tok = bearer(request);
  if (!tok) return sendJson(response, 401, { error: "Authentication is required." });
  const user = await getCoachingUser(tok);
  if (!user || !user.id) return sendJson(response, 401, { error: "Your session is invalid or expired." });
  const profile = await loadCoachProfile(user.id);
  if (!canAccessCoachDashboard(profile)) {
    return sendJson(response, 403, { error: "Coach access is required.", role: resolveRole(profile) });
  }

  const athleteId = request.method === "GET"
    ? request.query && (request.query.athlete_id || request.query.athleteId)
    : request.body && request.body.athlete_id;
  if (!athleteId) return sendJson(response, 400, { error: "athlete_id is required." });
  const assignments = await loadActiveAssignments(user.id);
  if (!canCoachAccessAthlete(assignments, user.id, athleteId)) {
    return sendJson(response, 403, { error: "You are not assigned to this athlete." });
  }
  const canSend = canCoachManageAthlete(assignments, user.id, athleteId);

  try {
    if (request.method === "POST") {
      if (!canSend) {
        return sendJson(response, 403, { error: "This assignment is view-only." });
      }
      const validated = validateCoachMessage(request.body && request.body.message, { coachId: user.id, athleteId });
      if (!validated.ok) return sendJson(response, 400, { error: validated.error });
      const saved = await coachMessageStore().send({
        coachId: user.id, athleteId, senderId: user.id, senderRole: "coach", value: validated.value
      });
      if (!saved.ok) return sendJson(response, 500, { error: saved.error });
      await notifyNewMessage({ coachId: user.id, athleteId, senderRole: "coach" });
    }
    const thread = await loadCoachMessageThread(user.id, athleteId, canSend, "coach");
    return sendJson(response, 200, { thread });
  } catch {
    return sendJson(response, 500, { error: "Messages are unavailable right now." });
  }
}

/*
 * New workout reports across the coach's athletes (Dec 11 reporting, W1). Reads only:
 * recent execution records of actively assigned athletes and this coach's own review rows.
 */
async function actionCoachingDashboardReports(request, response) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return sendJson(response, 500, { error: "Server is not configured." });

  const tok = bearer(request);
  if (!tok) return sendJson(response, 401, { error: "Authentication is required." });
  const user = await getCoachingUser(tok);
  if (!user || !user.id) return sendJson(response, 401, { error: "Your session is invalid or expired." });
  const profile = await loadCoachProfile(user.id);
  if (!canAccessCoachDashboard(profile)) {
    return sendJson(response, 403, { error: "Coach access is required.", role: resolveRole(profile) });
  }
  const assignments = await loadActiveAssignments(user.id);
  const athleteIds = [...new Set(assignments
    .filter(row => String(row.coach_id) === String(user.id) && row.status === "active")
    .map(row => String(row.athlete_id)))];
  const nowIso = new Date().toISOString();
  if (!athleteIds.length) return sendJson(response, 200, { items: [], total: 0, safety_count: 0 });

  try {
    const since = new Date(Date.parse(nowIso) - REPORT_INBOX_DAYS * 86400000).toISOString();
    const ids = athleteIds.map(enc).join(",");
    const executionResult = await sbCoachRead(
      `workout_execution_records?user_id=in.(${ids})&updated_at=gte.${enc(since)}` +
        `&select=id,user_id,imported_activity_id,${REPORT_EXECUTION_COLUMNS.join(",")}&order=updated_at.desc&limit=500`
    );
    if (!executionResult.ok) return sendJson(response, 503, { error: "Reports are unavailable right now." });
    const sessionIds = [...new Set(executionResult.rows.map(row => row.training_session_id).filter(Boolean).map(String))];
    // Workouts nobody planned are reports too: they are listed under the activity they describe.
    const extraIds = executionResult.rows.filter(row => !row.training_session_id && row.imported_activity_id).map(row => String(row.imported_activity_id));
    const [planned, extraActivities, names, reviews] = await Promise.all([
      sessionIds.length
        ? sbSelect(`training_sessions?id=in.(${sessionIds.map(enc).join(",")})&user_id=in.(${ids})` +
            `&select=id,user_id,session_date,title,session_type,duration_minutes,distance_km,target_rpe`)
        : Promise.resolve([]),
      extraIds.length
        ? sbSelect(`activities?id=in.(${extraIds.map(enc).join(",")})&user_id=in.(${ids})&select=id,user_id,sport_type,activity_type,start_date,timezone,raw_data`)
        : Promise.resolve([]),
      sbSelect(`profiles?id=in.(${ids})&select=id,full_name`),
      sbSelect(`coach_attention_reviews?coach_id=eq.${enc(user.id)}&athlete_id=in.(${ids})` +
        `&alert_key=like.${enc(WORKOUT_REVIEW_PREFIX + "*")}&select=athlete_id,alert_key,reviewed_at`)
    ]);
    const { executions, headings } = readableExtraReports(executionResult.rows, extraActivities);
    const sessions = [...planned, ...headings.values()];
    const nameOf = new Map(names.map(row => [String(row.id), row.full_name]));
    const athletes = athleteIds.map(id => ({
      id,
      name: nameOf.get(id),
      // A session only counts for the athlete who owns it.
      sessions: sessions.filter(row => String(row.user_id) === id),
      executions: executions.filter(row => String(row.user_id) === id)
    }));
    return sendJson(response, 200, { ...buildReportInbox({ athletes, reviews, now: nowIso }), screenshots_enabled: screenshotsEnabled() });
  } catch {
    return sendJson(response, 500, { error: "Reports are unavailable right now." });
  }
}

/*
 * Respond to one workout report (W2): an optional reply or one-tap acknowledgment, posted to
 * the existing message thread with the workout quoted, and the report marked reviewed.
 * Body: { athlete_id, session_id, reply?, ack?, mark_reviewed? (default true) }.
 */
async function actionCoachingDashboardReportRespond(request, response) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return sendJson(response, 500, { error: "Server is not configured." });

  const tok = bearer(request);
  if (!tok) return sendJson(response, 401, { error: "Authentication is required." });
  const user = await getCoachingUser(tok);
  if (!user || !user.id) return sendJson(response, 401, { error: "Your session is invalid or expired." });
  const profile = await loadCoachProfile(user.id);
  if (!canAccessCoachDashboard(profile)) {
    return sendJson(response, 403, { error: "Coach access is required.", role: resolveRole(profile) });
  }

  const body = request.body || {};
  const athleteId = body.athlete_id;
  const sessionId = body.session_id;
  if (!athleteId || !sessionId) return sendJson(response, 400, { error: "athlete_id and session_id are required." });
  const assignments = await loadActiveAssignments(user.id);
  if (!canCoachAccessAthlete(assignments, user.id, athleteId)) {
    return sendJson(response, 403, { error: "You are not assigned to this athlete." });
  }

  let message = null;
  if (body.ack != null && body.ack !== "") {
    message = acknowledgmentText(String(body.ack));
    if (!message) return sendJson(response, 400, { error: "Unknown acknowledgment." });
  } else if (typeof body.reply === "string" && body.reply.trim()) {
    message = body.reply;
  }
  const markReviewed = body.mark_reviewed !== false;
  if (!message && !markReviewed) return sendJson(response, 400, { error: "Nothing to send." });
  if (message && !canCoachManageAthlete(assignments, user.id, athleteId)) {
    return sendJson(response, 403, { error: "This assignment is view-only." });
  }

  try {
    // The workout must belong to this athlete; never trust the pairing from the client.
    const sessionRows = await sbSelect(
      `training_sessions?id=eq.${enc(sessionId)}&user_id=eq.${enc(athleteId)}` +
        `&select=id,session_date,title,session_type&limit=1`
    );
    const extra = sessionRows[0] ? null : await findExtraReport(athleteId, sessionId);
    const session = sessionRows[0] || (extra && extra.heading);
    if (!session) return sendJson(response, 404, { error: "That workout was not found for this athlete." });

    let sent = false;
    if (message) {
      const composed = workoutReplyBody(session, message);
      if (!composed.ok) return sendJson(response, 400, { error: composed.error });
      const validated = validateCoachMessage({ body: composed.body });
      if (!validated.ok) return sendJson(response, 400, { error: validated.error });
      const saved = await sbCoachWrite("coach_messages", "POST", {
        coach_id: user.id,
        athlete_id: athleteId,
        sender_user_id: user.id,
        sender_role: "coach",
        body: validated.value.body
      });
      if (!saved.ok || !saved.rows[0]) return sendJson(response, 500, { error: "The reply could not be sent." });
      sent = true;
      await notifyNewMessage({ coachId: user.id, athleteId, senderRole: "coach" });
    }

    let reviewed = false;
    if (markReviewed) {
      const r = await fetch(
        `${url}/rest/v1/coach_attention_reviews?on_conflict=coach_id,athlete_id,alert_key`,
        {
          method: "POST",
          headers: {
            apikey: key,
            Authorization: `Bearer ${key}`,
            "Content-Type": "application/json",
            Prefer: "resolution=merge-duplicates,return=minimal"
          },
          body: JSON.stringify({
            coach_id: user.id,
            athlete_id: athleteId,
            alert_key: reportAlertKey(session.id),
            reviewed_at: new Date().toISOString()
          })
        }
      );
      // A sent reply is not undone if only the review mark failed; say exactly what happened.
      if (!r.ok) {
        return sendJson(response, sent ? 207 : 500, {
          sent,
          reviewed: false,
          error: sent ? "Reply sent, but the report could not be marked reviewed." : "Could not mark the report reviewed."
        });
      }
      reviewed = true;
    }
    return sendJson(response, 200, { sent, reviewed });
  } catch {
    return sendJson(response, 500, { error: "The report could not be updated." });
  }
}

/*
 * A coach's view of the screenshots on one workout report (Package E): 10-minute signed links,
 * only after the usual assignment check, and only for files inside that athlete's folder for that
 * workout. Coaches have no storage access of their own. Read-only.
 */
async function actionCoachingDashboardReportScreenshots(request, response) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return sendJson(response, 500, { error: "Server is not configured." });
  response.setHeader("Cache-Control", "private, no-store");

  const tok = bearer(request);
  if (!tok) return sendJson(response, 401, { error: "Authentication is required." });
  const user = await getCoachingUser(tok);
  if (!user || !user.id) return sendJson(response, 401, { error: "Your session is invalid or expired." });
  const profile = await loadCoachProfile(user.id);
  if (!canAccessCoachDashboard(profile)) {
    return sendJson(response, 403, { error: "Coach access is required.", role: resolveRole(profile) });
  }
  const athleteId = request.query && request.query.athlete_id;
  const sessionId = request.query && request.query.session_id;
  if (!athleteId || !sessionId) return sendJson(response, 400, { error: "athlete_id and session_id are required." });
  const assignments = await loadActiveAssignments(user.id);
  if (!canCoachAccessAthlete(assignments, user.id, athleteId)) {
    return sendJson(response, 403, { error: "You are not assigned to this athlete." });
  }
  if (!screenshotsEnabled()) return sendJson(response, 200, { screenshots: [] });

  try {
    const rows = await sbCoachRead(
      `workout_execution_records?user_id=eq.${enc(athleteId)}&training_session_id=eq.${enc(sessionId)}` +
        `&select=screenshot_paths&limit=1`
    );
    if (!rows.ok) return sendJson(response, 200, { screenshots: [], unavailable: true });
    if (!rows.rows[0]) {
      const extra = await findExtraReport(athleteId, sessionId);
      if (extra) rows.rows[0] = extra.report;
    }
    const paths = (rows.rows[0] && Array.isArray(rows.rows[0].screenshot_paths) ? rows.rows[0].screenshot_paths : [])
      .filter(path => isOwnScreenshotPath(path, athleteId, sessionId));
    const screenshots = await signScreenshots(url, key, paths);
    return sendJson(response, 200, { screenshots, missing: paths.length - screenshots.length });
  } catch {
    return sendJson(response, 200, { screenshots: [], unavailable: true });
  }
}

async function actionCoachingDashboardReview(request, response) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return sendJson(response, 500, { error: "Server is not configured." });

  if (request.method !== "POST") return sendJson(response, 405, { error: "Method not allowed." });

  const tok = bearer(request);
  if (!tok) return sendJson(response, 401, { error: "Authentication is required." });
  const user = await getCoachingUser(tok);
  if (!user || !user.id) return sendJson(response, 401, { error: "Your session is invalid or expired." });

  const profile = await loadCoachProfile(user.id);
  if (!canAccessCoachDashboard(profile)) {
    return sendJson(response, 403, { error: "Coach access is required.", role: resolveRole(profile) });
  }
  const assignments = await loadActiveAssignments(user.id);
  const nowIso = new Date().toISOString();

  try {
    const body = request.body || {};
    const athleteId = body.athlete_id;
    const alertKey = body.alert_key;
    if (!athleteId || !alertKey) return sendJson(response, 400, { error: "athlete_id and alert_key are required." });
    if (!canCoachAccessAthlete(assignments, user.id, athleteId)) {
      return sendJson(response, 403, { error: "You are not assigned to this athlete." });
    }
    const r = await fetch(
      `${url}/rest/v1/coach_attention_reviews?on_conflict=coach_id,athlete_id,alert_key`,
      {
        method: "POST",
        headers: {
          apikey: key,
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
          Prefer: "resolution=merge-duplicates,return=minimal"
        },
        body: JSON.stringify({
          coach_id: user.id,
          athlete_id: athleteId,
          alert_key: String(alertKey),
          reviewed_at: nowIso
        })
      }
    );
    if (!r.ok) return sendJson(response, 500, { error: "Could not record the review." });
    return sendJson(response, 200, { reviewed: true });
  } catch (err) {
    return sendJson(response, 500, { error: "The coach dashboard could not load." });
  }
}


/*
 * One athlete's training paces for the coach builder. Evidence rules match the
 * AI planner (see lib/server/coachPaces.js). Never throws: no evidence just
 * means zone names without numbers.
 */
async function loadAthletePaces(athleteId) {
  try {
    const idf = enc(athleteId);
    const [raceResults, activities] = await Promise.all([
      sbSelect(`race_results?user_id=eq.${idf}&select=race_type,race_date,distance_meters,duration_seconds&order=race_date.desc&limit=30`),
      sbSelect(`activities?user_id=eq.${idf}&select=start_date,sport_type,activity_type,distance_meters,moving_time_seconds&order=start_date.desc&limit=60`)
    ]);
    return resolveAthletePaces({ raceResults, activities });
  } catch {
    return { vdot: null, source: null, zones: null };
  }
}

/*
 * A coach can schedule for an athlete who has no AI plan yet (for example a
 * client moving over from another platform). Sessions hang off a weekly plan
 * row, so make sure one exists for the session's week. Insert-if-absent only:
 * an existing plan row is never overwritten.
 */
async function resolveCoachPlanForWeek(athleteId, weekStart, nowIso) {
  const userFilter = `user_id=eq.${enc(athleteId)}`;
  const sameWeek = await sbCoachRead(`training_plans?${userFilter}&week_start=eq.${enc(weekStart)}&select=id&limit=1`);
  if (!sameWeek.ok) return { ok: false, reason: "read_plan_failed", detail: sameWeek.error || null };
  if (sameWeek.rows[0] && sameWeek.rows[0].id) return { ok: true, id: sameWeek.rows[0].id };
  const active = await sbCoachRead(`training_plans?${userFilter}&status=in.(active,current)&select=id&order=updated_at.desc&limit=1`);
  if (!active.ok) return { ok: false, reason: "read_active_plan_failed", detail: active.error || null };
  if (active.rows[0] && active.rows[0].id) return { ok: true, id: active.rows[0].id };

  // Open a weekly plan row to hang the workout on. We mirror the exact shape the AI planner
  // already writes successfully (same table, same on_conflict), but with neutral, truthful
  // values for a coach-planned week. If a deployment's schema differs, the loop below reads the
  // database's own error and adds a column it says is required (NOT NULL) or drops one it says
  // does not exist, so a coach can always open a week without us knowing the schema in advance.
  const base = {
    user_id: athleteId,
    week_start: weekStart,
    week_end: addDateDays(weekStart, 6),
    target_race: null, race_date: null, weeks_until_race: null,
    phase: "maintenance", phase_week: 1, phase_length_weeks: 1,
    week_focus: "Planned by your coach", weekly_intent: "Planned by your coach",
    planned_distance_km: 0, planned_hours: 0,
    ground_percentage: 100, control_percentage: 0, threshold_percentage: 0, edge_percentage: 0,
    coach_summary: "Planned by your coach.", progression_reasoning: "Coach-planned week.",
    adaptation: { what_changed: "", why_it_changed: "", kept_stable: "" },
    status: "active", generated_at: nowIso, updated_at: nowIso
  };
  const defaultFor = name => {
    if (/_at$/.test(name)) return nowIso;
    if (/date$/.test(name)) return null;
    if (/(percentage|distance|hours|count|number|weeks_until|phase_week|phase_length|_km|_minutes|_hours)/.test(name)) return 0;
    return "Coach-planned";
  };

  let body = { ...base };
  const handled = new Set();
  let created = null;
  for (let attempt = 0; attempt < 12; attempt++) {
    created = await sbCoachWrite(
      "training_plans?on_conflict=user_id,week_start",
      "POST",
      body,
      "resolution=merge-duplicates,return=representation"
    );
    if (created.ok && created.rows[0] && created.rows[0].id) {
      return { ok: true, id: created.rows[0].id, created: true };
    }
    const err = String(created.error || "");
    const col = (err.match(/column "([^"]+)"/) || [])[1];
    if (!col || handled.has(col)) break;
    handled.add(col);
    if (/does not exist/.test(err)) {
      if (!(col in body)) break;
      delete body[col];
    } else if (/null value|not-null|not null/.test(err)) {
      body = { ...body, [col]: defaultFor(col) };
    } else {
      break;
    }
  }
  // A concurrent request may have created the row between our checks — read once more.
  const reread = await sbCoachRead(`training_plans?${userFilter}&week_start=eq.${enc(weekStart)}&select=id&limit=1`);
  if (reread.ok && reread.rows[0] && reread.rows[0].id) return { ok: true, id: reread.rows[0].id };
  console.error("coach_plan_week_create_failed", { status: created && created.status, error: created && created.error });
  return { ok: false, reason: "create_plan_failed", detail: (created && created.error) || null };
}

async function actionCoachingDashboardWorkout(request, response) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return sendJson(response, 500, { error: "Server is not configured." });

  const tok = bearer(request);
  if (!tok) return sendJson(response, 401, { error: "Authentication is required." });
  const user = await getCoachingUser(tok);
  if (!user || !user.id) return sendJson(response, 401, { error: "Your session is invalid or expired." });

  const profile = await loadCoachProfile(user.id);
  if (!canAccessCoachDashboard(profile)) {
    return sendJson(response, 403, { error: "Coach access is required.", role: resolveRole(profile) });
  }

  const body = stripClientAuthorityFields(request.body || {});
  const athleteId = body && body.athlete_id;
  if (!athleteId) return sendJson(response, 400, { error: "athlete_id is required." });

  const assignments = await loadActiveAssignments(user.id);
  if (!canCoachAccessAthlete(assignments, user.id, athleteId)) {
    return sendJson(response, 403, { error: "You are not assigned to this athlete." });
  }
  if (!canCoachManageAthlete(assignments, user.id, athleteId)) {
    return sendJson(response, 403, { error: "This assignment does not allow plan changes." });
  }

  const nowIso = new Date().toISOString();
  const todayKey = nowIso.slice(0, 10);
  const userFilter = `user_id=eq.${enc(athleteId)}`;
  const ownership = stampOwnership({
    mode: "human_coached",
    actorRole: resolveRole(profile),
    actorId: user.id
  });

  try {
    const wantsStructure = Boolean(body.workout && typeof body.workout === "object" && body.workout.structure != null);
    const athletePaces = wantsStructure ? await loadAthletePaces(athleteId) : null;
    const pacesByZone = athletePaces && athletePaces.zones ? athletePaces.zones : null;

    if (request.method === "POST") {
      const validated = sanitizeCoachWorkoutInput(body.workout, { paces: pacesByZone });
      if (!validated.ok) return sendJson(response, 400, { error: validated.error });
      if (validated.value.session_date < todayKey) {
        return sendJson(response, 409, { error: "Create workouts for today or a future date." });
      }

      // Several workouts can share a day once the multiple-workouts update is in the database.
      const multi = await multiWorkoutSchemaReady();
      if (validated.value.strength && !multi) {
        return sendJson(response, 409, { error: "Strength workouts need the database update first. Ask for Package F to be applied." });
      }
      const dayLookup = await sbCoachRead(
        `training_sessions?${userFilter}&session_date=eq.${enc(validated.value.session_date)}&select=id${multi ? ",slot" : ""}&limit=${MAX_WORKOUTS_PER_DAY + 1}`
      );
      if (!dayLookup.ok) { _multiSchema = { at: 0, ready: false }; return sendJson(response, 503, { error: "The athlete's plan could not be verified. Please try again." }); }
      let slot = 0;
      if (dayLookup.rows.length) {
        if (!multi) return sendJson(response, 409, { error: "A workout is already scheduled on that date." });
        slot = nextFreeSlot(dayLookup.rows.map(r => r.slot));
        if (slot == null) return sendJson(response, 409, { error: "That day already has the maximum of " + MAX_WORKOUTS_PER_DAY + " workouts." });
      }
      const planForWeek = await resolveCoachPlanForWeek(athleteId, validated.value.plan_week_start, nowIso);
      if (!planForWeek.ok) {
        return sendJson(response, 409, {
          error: "A training week could not be opened for this athlete. Please try again.",
          reason: planForWeek.reason || null,
          detail: planForWeek.detail || null
        });
      }

      // New workouts are drafts (hidden from the athlete) unless the coach chose Publish.
      const publishNow = body.publish === true;
      const row = {
        ...validated.value,
        user_id: athleteId,
        training_plan_id: planForWeek.id,
        coach_draft: !publishNow,
        published_at: publishNow ? nowIso : null,
        ...ownership,
        created_by: user.id,
        updated_at: nowIso
      };
      if (multi) row.slot = slot;
      let saved = await sbCoachWrite("training_sessions", "POST", row);
      if (!saved.ok && saved.status === 409 && multi) {
        // Someone took that slot a moment ago: take the next free one once.
        const again = await sbCoachRead(
          `training_sessions?${userFilter}&session_date=eq.${enc(validated.value.session_date)}&select=slot&limit=${MAX_WORKOUTS_PER_DAY + 1}`
        );
        const nextSlot = again.ok ? nextFreeSlot(again.rows.map(r => r.slot)) : null;
        if (nextSlot != null) { row.slot = nextSlot; saved = await sbCoachWrite("training_sessions", "POST", row); }
      }
      let structureSaved = Boolean(row.structure);
      let publishTracked = true;
      if (!saved.ok && saved.status === 400) {
        // The draft/publish columns are not in this database yet: save without them
        // (the workout is simply visible at once, the old behaviour).
        saved = await sbCoachWrite("training_sessions", "POST", withoutPublishColumns(row));
        publishTracked = false;
      }
      if (!saved.ok && row.structure && saved.status === 400) {
        // The structured-workout column is not applied yet: still save the readable workout.
        saved = await sbCoachWrite("training_sessions", "POST", withoutPublishColumns(withoutStructureColumn(row)));
        structureSaved = false;
        publishTracked = false;
      }
      if (!saved.ok || !saved.rows[0]) {
        return sendJson(response, saved.status === 409 ? 409 : 500, {
          error: saved.status === 409 ? "A workout is already scheduled on that date." : "The workout could not be saved.",
          detail: saved.error || null
        });
      }
      // Without the columns we cannot keep a workout hidden, so report it as published.
      const isPublished = publishNow || !publishTracked;
      return sendJson(response, 201, { saved: true, workout_id: saved.rows[0].id, structure_saved: structureSaved, published: isPublished });
    }

    const sessionId = body.session_id;
    if (!sessionId) return sendJson(response, 400, { error: "session_id is required." });
    const sessionLookup = await sbCoachRead(
      `training_sessions?${userFilter}&id=eq.${enc(sessionId)}&select=*&limit=1`
    );
    if (!sessionLookup.ok) return sendJson(response, 503, { error: "The workout could not be verified. Please try again." });
    const session = sessionLookup.rows[0] || null;
    if (!session) return sendJson(response, 404, { error: "Workout not found." });
    const executionLookup = await sbCoachRead(
      `workout_execution_records?${userFilter}&training_session_id=eq.${enc(sessionId)}` +
      `&select=training_session_id,status,completed_at&limit=1`
    );
    if (!executionLookup.ok) return sendJson(response, 503, { error: "Workout completion could not be verified. Please try again." });
    const execution = executionLookup.rows[0] || null;
    if (!canSafelyMutateCoachSession(session, execution, todayKey)) {
      return sendJson(response, 409, {
        error: "Past or already recorded workouts cannot be changed from the coach calendar."
      });
    }

    if (request.method === "DELETE") {
      const removed = await sbCoachWrite(
        `training_sessions?${userFilter}&id=eq.${enc(sessionId)}`,
        "DELETE"
      );
      if (!removed.ok) return sendJson(response, 500, { error: "The workout could not be removed." });
      return sendJson(response, 200, { removed: true });
    }

    if (request.method === "PATCH") {
      const validated = sanitizeCoachWorkoutInput(body.workout, { paces: pacesByZone });
      if (!validated.ok) return sendJson(response, 400, { error: validated.error });
      if (validated.value.session_date < todayKey) {
        return sendJson(response, 409, { error: "Move workouts to today or a future date." });
      }
      const multi = await multiWorkoutSchemaReady();
      if (validated.value.strength && !multi) {
        return sendJson(response, 409, { error: "Strength workouts need the database update first. Ask for Package F to be applied." });
      }
      let movedSlot = null;
      if (validated.value.session_date !== dateKey(session.session_date)) {
        const collisionLookup = await sbCoachRead(
          `training_sessions?${userFilter}&session_date=eq.${enc(validated.value.session_date)}&id=neq.${enc(sessionId)}&select=id${multi ? ",slot" : ""}&limit=${MAX_WORKOUTS_PER_DAY + 1}`
        );
        if (!collisionLookup.ok) return sendJson(response, 503, { error: "The athlete's plan could not be verified. Please try again." });
        if (collisionLookup.rows.length) {
          if (!multi) return sendJson(response, 409, { error: "A workout is already scheduled on that date." });
          movedSlot = nextFreeSlot(collisionLookup.rows.map(r => r.slot));
          if (movedSlot == null) return sendJson(response, 409, { error: "That day already has the maximum of " + MAX_WORKOUTS_PER_DAY + " workouts." });
        } else if (multi) {
          movedSlot = 0;
        }
      }
      // Editing leaves the draft/published state as it was; only an explicit Publish releases it.
      const publishNow = body.publish === true;
      const patch = { ...validated.value, ...ownership, updated_at: nowIso };
      if (movedSlot != null) patch.slot = movedSlot;
      if (publishNow) { patch.coach_draft = false; patch.published_at = session.published_at || nowIso; }
      const writePatch = part => sbCoachWrite(`training_sessions?${userFilter}&id=eq.${enc(sessionId)}`, "PATCH", part);
      let saved = await writePatch(patch);
      let structureSaved = Boolean(patch.structure);
      let publishTracked = publishNow;
      if (!saved.ok && publishNow && saved.status === 400) {
        // No draft/publish columns in this database: the workout is already visible.
        saved = await writePatch(withoutPublishColumns(patch));
        publishTracked = false;
      }
      if (!saved.ok && "structure" in patch && saved.status === 400) {
        saved = await writePatch(withoutPublishColumns(withoutStructureColumn(patch)));
        structureSaved = false;
        publishTracked = false;
      }
      if (!saved.ok || !saved.rows[0]) return sendJson(response, 500, { error: "The workout could not be saved.", detail: saved.error || null });
      const isPublished = publishNow || !publishTracked ? true : session.coach_draft !== true;
      return sendJson(response, 200, { saved: true, workout_id: saved.rows[0].id, structure_saved: structureSaved, published: isPublished });
    }

    return sendJson(response, 405, { error: "Method not allowed." });
  } catch {
    return sendJson(response, 500, { error: "The workout could not be saved." });
  }
}



// True once the multiple-workouts update (slot + strength columns) is in this database. Checked
// lazily and remembered briefly, so the app keeps working before and after the update is applied.
let _multiSchema = { at: 0, ready: false };
async function multiWorkoutSchemaReady() {
  const now = Date.now();
  if (now - _multiSchema.at < 60000) return _multiSchema.ready;
  let ready = false;
  try {
    const probe = await sbCoachRead("training_sessions?select=slot,strength&limit=1");
    ready = Boolean(probe && probe.ok);
  } catch { ready = false; }
  _multiSchema = { at: now, ready };
  return ready;
}

// Draft plans (lib/server/trainingEngine.js): the owner tries them first on the live site, every coach on staging.
function mayDraftPlans(profile) {
  return isAdmin(profile) || deploymentEnvironment().name !== "production";
}

/* The athlete's record as the Training Engine reads it. A read that fails stops the draft: a draft that silently
 * misses a pain report or recent running would be wrong in the dangerous direction. */
async function loadEngineInput(athleteId, today, options) {
  const who = enc(athleteId), since = addDateDays(today, -14);
  const month = addDateDays(today, -35);
  const [profile, activities, readiness, reports, results, planned, done, breaks, phases, consultations] = await Promise.all([
    sbCoachRead(`profiles?id=eq.${who}&select=goal,target_race,race_date,experience_years,weekly_distance,available_days,training_days,date_of_birth,age,injury_history,sleep_hours,stress_level&limit=1`),
    sbCoachRead(`activities?user_id=eq.${who}&start_date=gte.${enc(addDateDays(today, -125))}&select=source,external_activity_id,start_date,sport_type,activity_type,distance_meters,moving_time_seconds&order=start_date.desc&limit=400`),
    sbCoachRead(`daily_readiness?user_id=eq.${who}&readiness_date=gte.${enc(since)}&select=readiness_date,pain_present,pain_location,pain_severity,energy&order=readiness_date.desc&limit=20`),
    sbCoachRead(`workout_execution_records?user_id=eq.${who}&pain_present=is.true&updated_at=gte.${enc(since)}&select=completed_at,updated_at&order=updated_at.desc&limit=1`),
    sbCoachRead(`race_results?user_id=eq.${who}&select=race_type,race_date,distance_meters,duration_seconds&order=race_date.desc&limit=30`),
    sbCoachRead(`training_sessions?user_id=eq.${who}&session_date=gte.${enc(month)}&session_date=lte.${enc(today)}&select=id,session_date,title,session_type,sport,target_rpe,duration_minutes,coach_draft&limit=200`),
    sbCoachRead(`workout_execution_records?user_id=eq.${who}&status=in.(completed,modified)&updated_at=gte.${enc(month)}&select=training_session_id,status,as_prescribed,actual_duration_minutes,actual_distance_km&limit=200`),
    sbCoachRead(`athlete_breaks?athlete_id=eq.${who}&cancelled_at=is.null&ends_on=gte.${enc(today)}&select=starts_on,ends_on,kind&limit=20`),
    sbCoachRead(`coaching_phases?athlete_id=eq.${who}&ends_on=gte.${enc(today)}&select=starts_on,ends_on,kind,name,focus,low_minutes,high_minutes,anaerobic_minutes&order=starts_on.asc&limit=40`),
    sbCoachRead(`athlete_consultations?athlete_id=eq.${who}&select=answers,consulted_at&order=updated_at.desc&limit=1`)
  ]);
  if (![profile, activities, readiness, reports, results, planned, done, breaks, phases, consultations].every(r => r.ok) || !profile.rows[0]) return null;
  // One run uploaded by a watch and by Strava counts once.
  const runs = dedupeActivities(activities.rows).filter(a => a.isRun)
    .map(a => ({ activity_type: "Run", start_date: new Date(a.t).toISOString(), moving_time_seconds: a.min * 60, distance_meters: a.km * 1000 }));
  const report = reports.rows[0];
  return {
    profile: profile.rows[0], activities: [...runs, ...reportedRuns({ sessions: planned.rows, executions: done.rows, activities: runs })], coachedDays: coachedRunDays(planned.rows),
    breaks: [...breaks.rows, ...phases.rows.filter(p => p.kind === "break")], phases: phases.rows.filter(p => p.kind !== "break"), consultation: consultations.rows[0] || null, readiness: readiness.rows, today, options,
    painReport: report ? String(report.completed_at || report.updated_at).slice(0, 10) : null,
    paceSource: resolveAthletePaces({ raceResults: results.rows, activities: activities.rows }).source
  };
}

/* The last seven days and suggested changes (lib/server/trainingReview.js). Reads only: the coach applies a change
 * through the normal workout edit, with its own checks. */
async function loadTrainingReview(athleteId, today, known = null) {
  const who = enc(athleteId), input = known || await loadEngineInput(athleteId, today, {});
  if (!input) return null;
  const sessions = await sbCoachRead(`training_sessions?user_id=eq.${who}&session_date=gte.${enc(addDateDays(today, -7))}&session_date=lte.${enc(addDateDays(today, 7))}&select=*&order=session_date.asc&limit=100`);
  if (!sessions.ok) return null;
  const ids = sessions.rows.map(s => s.id);
  const executions = ids.length ? await sbCoachRead(`workout_execution_records?user_id=eq.${who}&training_session_id=in.(${ids.map(enc).join(",")})&select=training_session_id,status,skip_reason,actual_rpe,actual_duration_minutes,overall_feeling,pain_present,pain_location,pain_severity,completed_at,updated_at&limit=100`) : { ok: true, rows: [] };
  if (!executions.ok) return null;
  return reviewTrainingWeek({ today, sessions: sessions.rows, executions: executions.rows, activities: input.activities, readiness: input.readiness, level: trainingLevel(input), raceDate: input.profile.race_date });
}

/*
 * Duplicate a workout, or copy a whole week, onto other dates and/or other athletes. Copies are
 * always DRAFTS (the coach reviews, then publishes). mode "engine" drafts the next weeks from the athlete's record
 * (preview: true only shows them) and can never publish. mode "template" assigns a saved library workout
 * instead of an existing one, and only it may publish at once (publish: true). Run structures are re-resolved against the
 * TARGET athlete's own paces. Workouts that would land in the past are skipped and counted.
 */
async function actionCoachingDashboardCopy(request, response) {
  const user = await authenticateCoach(request, response);
  if (!user) return;
  const profile = await loadCoachProfile(user.id);
  if (!canAccessCoachDashboard(profile)) {
    return sendJson(response, 403, { error: "Coach access is required.", role: resolveRole(profile) });
  }
  const body = stripClientAuthorityFields(request.body || {});
  const fromTemplate = body.mode === "template";
  const sourceAthleteId = body.athlete_id;
  if (fromTemplate && !(Array.isArray(body.target_athlete_ids) && body.target_athlete_ids.length)) {
    return sendJson(response, 400, { error: "Choose at least one athlete." });
  }
  if (!sourceAthleteId && !fromTemplate) return sendJson(response, 400, { error: "athlete_id is required." });
  if (request.method !== "POST") return sendJson(response, 405, { error: "Method not allowed." });

  const assignments = await loadActiveAssignments(user.id);
  if (!fromTemplate && !canCoachAccessAthlete(assignments, user.id, sourceAthleteId)) {
    return sendJson(response, 403, { error: "You are not assigned to this athlete." });
  }
  const targetIds = Array.from(new Set((Array.isArray(body.target_athlete_ids) && body.target_athlete_ids.length
    ? body.target_athlete_ids : [sourceAthleteId]).map(String))).slice(0, 25);
  for (const id of targetIds) {
    if (!canCoachAccessAthlete(assignments, user.id, id)) return sendJson(response, 403, { error: "You are not assigned to one of the athletes." });
    if (!canCoachManageAthlete(assignments, user.id, id)) return sendJson(response, 403, { error: "One athlete's assignment does not allow plan changes." });
  }

  const nowIso = new Date().toISOString();
  const todayKey = nowIso.slice(0, 10);
  const ownership = stampOwnership({ mode: "human_coached", actorRole: resolveRole(profile), actorId: user.id });
  const multi = await multiWorkoutSchemaReady();
  const publishNow = fromTemplate && body.publish === true;

  try {
    // 1. Work out what to create: [{ date, input }]
    let plan;
    if (body.mode === "workout") {
      const dates = Array.from(new Set((Array.isArray(body.target_dates) ? body.target_dates : []).map(dateKey).filter(Boolean))).slice(0, 14);
      if (!body.session_id || !dates.length) return sendJson(response, 400, { error: "Choose a workout and at least one date." });
      const found = await sbCoachRead(`training_sessions?user_id=eq.${enc(sourceAthleteId)}&id=eq.${enc(body.session_id)}&select=*&limit=1`);
      if (!found.ok) return sendJson(response, 503, { error: "The workout could not be read. Please try again." });
      if (!found.rows[0]) return sendJson(response, 404, { error: "Workout not found." });
      const items = [];
      let skippedPast = 0;
      dates.forEach(date => {
        if (date < todayKey) { skippedPast += 1; return; }
        items.push({ date, input: workoutInputFromRow(found.rows[0], date) });
      });
      plan = { items, skipped_past: skippedPast };
    } else if (fromTemplate) {
      const dates = Array.from(new Set((Array.isArray(body.target_dates) ? body.target_dates : []).map(dateKey).filter(Boolean))).slice(0, 14);
      if (!body.library_id || !dates.length) return sendJson(response, 400, { error: "Choose a template and at least one date." });
      const found = await sbCoachRead(`coach_workout_library?coach_id=eq.${enc(user.id)}&id=eq.${enc(body.library_id)}&select=*&limit=1`);
      if (!found.ok) return sendJson(response, 503, { error: "The template could not be read. Please try again." });
      const template = shapeLibraryRow(found.rows[0]);
      if (!template) return sendJson(response, 404, { error: "Template not found." });
      const future = dates.filter(date => date >= todayKey);
      plan = {
        items: future.map(date => ({ date, input: workoutInputFromTemplate(template, date) })),
        skipped_past: dates.length - future.length
      };
    } else if (body.mode === "week") {
      const sourceWeek = weekStartFor(body.source_week_start);
      const targetWeeks = Array.from(new Set((Array.isArray(body.target_week_starts) ? body.target_week_starts : []).map(weekStartFor).filter(Boolean))).slice(0, 12);
      if (!sourceWeek || !targetWeeks.length) return sendJson(response, 400, { error: "Choose the week to copy and where to put it." });
      const found = await sbCoachRead(
        `training_sessions?user_id=eq.${enc(sourceAthleteId)}&session_date=gte.${enc(sourceWeek)}&session_date=lte.${enc(addDateDays(sourceWeek, 6))}&select=*&order=session_date.asc&limit=200`
      );
      if (!found.ok) return sendJson(response, 503, { error: "The week could not be read. Please try again." });
      const items = [];
      let skippedPast = 0;
      for (const target of targetWeeks) {
        const one = planWeekCopy({ sessions: found.rows, sourceWeekStart: sourceWeek, targetWeekStart: target, todayValue: todayKey });
        if (!one.ok) return sendJson(response, 400, { error: one.error });
        items.push(...one.items);
        skippedPast += one.skipped_past;
      }
      if (!found.rows.length) return sendJson(response, 409, { error: "That week has no workouts to copy." });
      plan = { items, skipped_past: skippedPast };
    } else if (body.mode === "engine") {
      if (!mayDraftPlans(profile)) return sendJson(response, 403, { error: "Draft plans are not available for your account yet." });
      if (targetIds.length !== 1 || targetIds[0] !== String(sourceAthleteId)) return sendJson(response, 400, { error: "A draft plan is made for one athlete." });
      const manilaToday = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
      if (body.review === true) {
        const review = await loadTrainingReview(sourceAthleteId, manilaToday);
        return review ? sendJson(response, 200, { review }) : sendJson(response, 503, { error: "Their week could not be read. Please try again." });
      }
      const paid = String(sourceAthleteId) === String(user.id) ? true : await paidForCoaching(sbCoachRead, sourceAthleteId);
      if (paid === null) return sendJson(response, 503, { error: "Their payment could not be checked, so no plan was drafted. Please try again." });
      if (!paid) return sendJson(response, 409, { code: "payment_required", error: PAYMENT_FIRST });
      const input = await loadEngineInput(sourceAthleteId, manilaToday, { weeks: 1, ...(body.options && typeof body.options === "object" ? body.options : {}) });
      if (!input) return sendJson(response, 503, { error: "Their record could not be read, so no plan was drafted. Please try again." });
      // Someone already in coaching continues from how the last week went; for a new athlete this is left out.
      if (input.coachedDays.length) {
        input.week = await loadTrainingReview(sourceAthleteId, manilaToday, input);
        if (!input.week) return sendJson(response, 503, { error: "Their last week could not be read, so no plan was drafted. Please try again." });
      }
      const draft = draftTrainingPlan(input), swaps = body.options && body.options.swaps;
      const saved = await sbCoachRead(`coach_workout_library?coach_id=eq.${enc(user.id)}&select=*&order=updated_at.desc&limit=100`);
      if (!saved.ok && swaps) return sendJson(response, 503, { error: "Your saved workouts could not be read, so nothing was changed. Please try again." });
      const library = saved.ok ? saved.rows.map(shapeLibraryRow).filter(x => x && (x.strength || x.structure)) : [];
      const { refused } = applySwaps(draft, swaps, library, workoutInputFromTemplate);
      if (refused.length && body.preview !== true) return sendJson(response, 409, { error: `Your saved workout could not be used for ${refused[0]}. Open the draft again and check it.` });
      if (body.preview === true) {
        const { sessions, ...view } = draft;
        return sendJson(response, 200, { draft: { ...view, library: library.map(x => ({ id: x.id, name: x.name, sport: x.sport })), weeks: draft.weeks.map(w => ({ ...w, sessions: w.sessions.map(({ date, day, kind, from, minutes, title, own, input: i }) => ({ date, day, kind, from, minutes, title, own: own === true, detail: i.description || (i.strength ? i.strength.exercises.map(e => e.name).join(", ") : ""), effort: i.target_rpe || null })) })) } });
      }
      // A plan is never saved past an open question about pain, injury or age. The coach says so for each one, and it is on record.
      const open = draft.flags.filter(f => f.level === "stop"), cleared = new Set((Array.isArray(body.cleared) ? body.cleared : []).map(String));
      const unresolved = open.filter(f => !cleared.has(f.key) || f.key === "limits");
      if (unresolved.length) {
        return sendJson(response, 409, { needs_clearance: true, flags: unresolved, error: unresolved[0].key === "limits" ? unresolved[0].text : "Clear this up first: " + unresolved.map(f => f.text).join(" ") });
      }
      if (open.length) {
        const noted = await sbCoachWrite("coach_studio_audit_log", "POST", {
          actor_id: user.id, actor_role: resolveRole(profile), action: "plan_draft_cleared", entity: "athlete", entity_id: String(sourceAthleteId), athlete_id: sourceAthleteId, details: { flags: open.map(f => f.key) }
        });
        if (!noted.ok) return sendJson(response, 503, { error: "Your confirmation could not be recorded, so nothing was saved. Please try again." });
      }
      plan = { items: draft.sessions.map(s => ({ date: s.date, input: s.input })), skipped_past: 0, span: draft.weeks.length ? [draft.options.start_on, addDateDays(draft.weeks[draft.weeks.length - 1].start, 6)] : null };
    } else {
      return sendJson(response, 400, { error: "mode must be workout, week, template or engine." });
    }
    if (plan.items.length * targetIds.length > 300) {
      return sendJson(response, 400, { error: "That would create more than 300 workouts at once. Copy fewer weeks or athletes." });
    }
    if (!plan.items.length) return sendJson(response, 200, { created: 0, skipped_past: plan.skipped_past, skipped_full: 0, failed: 0, by_athlete: {} });
    if (!multi && plan.items.some(i => i.input.strength)) {
      return sendJson(response, 409, { error: "Strength workouts need the database update first. Ask for Package F to be applied." });
    }

    // 2. Existing workouts on the target dates (so we append into free slots and can warn first).
    const allDates = plan.items.map(i => i.date).sort();
    const [from, to] = plan.span || [allDates[0], allDates[allDates.length - 1]];
    const replace = Boolean(plan.span) && body.replace_drafts === true;
    const taken = new Map();   // athleteId|date -> [slots]
    let existingCount = 0, draftCount = 0;
    for (const id of targetIds) {
      const existing = await sbCoachRead(
        `training_sessions?user_id=eq.${enc(id)}&session_date=gte.${enc(from)}&session_date=lte.${enc(to)}&select=session_date${multi ? ",slot" : ""}${plan.span ? ",coach_draft" : ""}&limit=500`
      );
      if (!existing.ok) return sendJson(response, 503, { error: "The target plan could not be checked. Please try again." });
      existing.rows.forEach(r => {
        if (r.coach_draft === true) { draftCount += 1; if (replace) return; }
        const k = id + "|" + dateKey(r.session_date);
        if (!taken.has(k)) taken.set(k, []);
        taken.get(k).push(multi ? r.slot : 0);
        if (plan.items.some(i => i.date === dateKey(r.session_date))) existingCount += 1;
      });
    }
    if ((existingCount || draftCount) && body.confirm_append !== true && !replace) {
      return sendJson(response, 409, {
        needs_confirm: true,
        existing_count: existingCount,
        draft_count: draftCount,
        error: "The target days already have " + existingCount + " workout" + (existingCount === 1 ? "" : "s") + ". The copies would be added alongside them."
      });
    }

    // 2b. A new draft in place of the old ones. Only workouts the athlete has never seen are taken away.
    let replaced = [];
    if (replace && draftCount) {
      const gone = await sbCoachWrite(`training_sessions?user_id=eq.${enc(sourceAthleteId)}&session_date=gte.${enc(from)}&session_date=lte.${enc(to)}&coach_draft=is.true`, "DELETE");
      if (!gone.ok) return sendJson(response, 503, { error: "The earlier drafts could not be removed, so nothing was changed. Please try again." });
      replaced = gone.rows;
    }

    // 3. Create the drafts.
    const planCache = new Map();
    let created = 0, skippedFull = 0, failed = 0;
    const byAthlete = {};
    for (const id of targetIds) {
      byAthlete[id] = 0;
      const hasStructure = plan.items.some(i => i.input.structure);
      const paces = hasStructure ? await loadAthletePaces(id) : null;
      const pacesByZone = paces && paces.zones ? paces.zones : null;
      for (const item of plan.items) {
        const validated = sanitizeCoachWorkoutInput(item.input, { paces: pacesByZone });
        if (!validated.ok) { failed += 1; continue; }
        const dayKey = id + "|" + item.date;
        const slotsUsed = taken.get(dayKey) || [];
        let slot = 0;
        if (slotsUsed.length) {
          if (!multi) { skippedFull += 1; continue; }
          slot = nextFreeSlot(slotsUsed);
          if (slot == null) { skippedFull += 1; continue; }
        }
        const weekKey = id + "|" + validated.value.plan_week_start;
        if (!planCache.has(weekKey)) planCache.set(weekKey, await resolveCoachPlanForWeek(id, validated.value.plan_week_start, nowIso));
        const planForWeek = planCache.get(weekKey);
        if (!planForWeek || !planForWeek.ok) { failed += 1; continue; }
        const row = {
          ...validated.value,
          user_id: id,
          training_plan_id: planForWeek.id,
          coach_draft: !publishNow,
          published_at: publishNow ? nowIso : null,
          ...ownership,
          created_by: user.id,
          updated_at: nowIso
        };
        if (multi) row.slot = slot;
        // Copies are drafts. Without the draft columns they would show to the athlete at once,
        // so a database that lacks them refuses the copy instead of publishing it.
        const saved = await sbCoachWrite("training_sessions", "POST", row);
        if (!saved.ok || !saved.rows[0]) { failed += 1; continue; }
        slotsUsed.push(slot);
        taken.set(dayKey, slotsUsed);
        created += 1;
        byAthlete[id] += 1;
      }
    }
    if (!created && replaced.length) {
      // Nothing took their place, so the coach gets the earlier drafts back.
      const back = await sbCoachWrite("training_sessions", "POST", replaced);
      return sendJson(response, 503, { error: back.ok ? "The new drafts could not be saved. Your earlier drafts are still there." : "The new drafts could not be saved, and the earlier ones are gone. Look at the calendar and draft the week again." });
    }
    return sendJson(response, 200, { created, skipped_past: plan.skipped_past, skipped_full: skippedFull, failed, published: publishNow, replaced: replaced.length, by_athlete: byAthlete });
  } catch {
    return sendJson(response, 500, { error: "The copy could not be completed." });
  }
}

/*
 * Publish coach-drafted workouts to the athlete. A workout the coach builds stays a draft
 * (hidden from the athlete) until it is published — one workout, a whole week, or discarded.
 * Mirrors V.O2's Publish Week / Publish / Clear Unpublished Workouts.
 */
async function actionCoachingDashboardPublish(request, response) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return sendJson(response, 500, { error: "Server is not configured." });
  const tok = bearer(request);
  if (!tok) return sendJson(response, 401, { error: "Authentication is required." });
  const user = await getCoachingUser(tok);
  if (!user || !user.id) return sendJson(response, 401, { error: "Your session is invalid or expired." });
  const profile = await loadCoachProfile(user.id);
  if (!canAccessCoachDashboard(profile)) {
    return sendJson(response, 403, { error: "Coach access is required.", role: resolveRole(profile) });
  }
  const body = stripClientAuthorityFields(request.body || {});
  const athleteId = body && body.athlete_id;
  if (!athleteId) return sendJson(response, 400, { error: "athlete_id is required." });
  const assignments = await loadActiveAssignments(user.id);
  if (!canCoachAccessAthlete(assignments, user.id, athleteId)) {
    return sendJson(response, 403, { error: "You are not assigned to this athlete." });
  }
  if (!canCoachManageAthlete(assignments, user.id, athleteId)) {
    return sendJson(response, 403, { error: "This assignment does not allow plan changes." });
  }

  const nowIso = new Date().toISOString();
  const userFilter = `user_id=eq.${enc(athleteId)}`;
  const isDraft = "coach_draft=is.true";
  try {
    // Scope: a single workout, or every draft in a calendar week.
    let scope;
    if (body.session_id) {
      scope = `${userFilter}&id=eq.${enc(body.session_id)}&${isDraft}`;
    } else if (body.week_start && /^\d{4}-\d{2}-\d{2}$/.test(String(body.week_start))) {
      const end = addDateDays(body.week_start, 6);
      scope = `${userFilter}&session_date=gte.${enc(body.week_start)}&session_date=lte.${enc(end)}&${isDraft}`;
    } else {
      return sendJson(response, 400, { error: "A workout or a week is required." });
    }

    if (body.discard === true) {
      const removed = await sbCoachWrite(`training_sessions?${scope}`, "DELETE");
      if (!removed.ok) {
        // No draft column yet means there are no drafts to discard.
        if (removed.status === 400) return sendJson(response, 200, { discarded: 0, unsupported: true });
        return sendJson(response, 500, { error: "The drafts could not be discarded.", detail: removed.error || null });
      }
      return sendJson(response, 200, { discarded: removed.rows.length });
    }

    const published = await sbCoachWrite(
      `training_sessions?${scope}`,
      "PATCH",
      { coach_draft: false, published_at: nowIso }
    );
    if (!published.ok) {
      // No draft/publish columns in this database: everything is already visible to the athlete.
      if (published.status === 400) return sendJson(response, 200, { published: 0, already_visible: true });
      return sendJson(response, 500, { error: "The workouts could not be published.", detail: published.error || null });
    }
    return sendJson(response, 200, { published: published.rows.length });
  } catch {
    return sendJson(response, 500, { error: "The workouts could not be published." });
  }
}

/* ═══════════════════ COACH WORKOUT LIBRARY ═════════════════════ */

async function authenticateCoach(request, response) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) { sendJson(response, 500, { error: "Server is not configured." }); return null; }
  const tok = bearer(request);
  if (!tok) { sendJson(response, 401, { error: "Authentication is required." }); return null; }
  const user = await getCoachingUser(tok);
  if (!user || !user.id) { sendJson(response, 401, { error: "Your session is invalid or expired." }); return null; }
  const profile = await loadCoachProfile(user.id);
  if (!canAccessCoachDashboard(profile)) {
    sendJson(response, 403, { error: "Coach access is required.", role: resolveRole(profile) });
    return null;
  }
  return user;
}

/* Athlete Assessment Report (lib/server/assessmentEndpoint.js). Mounted here to stay inside the 12-function limit. */
const handleAssessmentAction = makeAssessmentHandler({
  sbRead: sbCoachRead,
  sbWrite: sbCoachWrite,
  sendJson,
  bearer,
  getUser: getCoachingUser,
  loadProfile: loadCoachProfile,
  loadAssignments: loadActiveAssignments,
  canAccess: canCoachAccessAthlete,
  canManage: canCoachManageAthlete,
  isAdminProfile: profile => resolveRole(profile) === "admin",
  canUseCoachWorkspace: canAccessCoachDashboard,
  requireAiConsent: requireAssessmentAiConsent,
  loadEngineInput
});

/* Athlevo Coach Studio (lib/server/coachStudio/endpoint.js): /athlevo-coach-studio's API.
 * Role from the caller's own profile, coaches scoped to ACTIVE assignments, admin-only finances. */
const handleCoachingBilling = makeCoachingBillingHandler({ sendEmail: sendTransactionalEmail });

// Like getCoachingUser, but a sign-in service that did not answer is reported as busy, not as an
// expired session: the coach stays signed in and can try again.
async function getStudioUser(token) {
  const r = await fetch(`${process.env.SUPABASE_URL}/auth/v1/user`, {
    headers: { Authorization: `Bearer ${token}`, apikey: process.env.SUPABASE_SERVICE_ROLE_KEY }
  });
  if (r.status >= 500 || r.status === 429) throw Object.assign(new Error("auth_unavailable"), { busy: true });
  return r.ok ? r.json() : null;
}
const coachStudioDb = makeSupabaseService(process.env);
/* Streaks, readiness prompts, training balance, phases and coach acknowledgments. */
const engagement = makeEngagement({
  sbRead: sbCoachRead,
  sbWrite: sbCoachWrite,
  getUser: getStudioUser,
  rpc: (fn, args) => coachStudioDb.rpc(fn, args),
  push: pushService,
  messages: messageNotify,
  // Optional notifications stay off until ATHLEVO_ENGAGEMENT_PUSH=on.
  notificationsOn: () => process.env.ATHLEVO_ENGAGEMENT_PUSH === "on",
  isTest: p => String(process.env.ATHLEVO_ENV || "").toLowerCase() !== "staging" && isTestAccount(p, String(process.env.ATHLEVO_TEST_ACCOUNTS || "").split(",").map(x => x.trim()).filter(Boolean))
});
const handleCoachStudio = makeCoachStudioHandler({
  engagement,
  prepareAssessment: handleAssessmentAction.prepare,
  sbRead: sbCoachRead,
  sbWrite: sbCoachWrite,
  getUser: getStudioUser,
  onMessageSent: notifyNewMessage,
  rpc: (fn, args) => coachStudioDb.rpc(fn, args)
});

/* Business workspace (lib/server/business/endpoint.js): company finances, for the founder only. */
const handleBusiness = makeBusinessHandler({
  sbRead: sbCoachRead,
  sbWrite: sbCoachWrite,
  getUser: getStudioUser,
  rpc: (fn, args) => coachStudioDb.rpc(fn, args),
  accounts: makeAccountReader(() => ({ url: process.env.SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY }))
});

const LIBRARY_SETUP_MESSAGE = "The workout library is not set up yet. Run the structured-workouts migration in Supabase.";

async function actionCoachingLibraryList(request, response) {
  const user = await authenticateCoach(request, response);
  if (!user) return;
  let found = await sbCoachRead(
    `coach_workout_library?coach_id=eq.${enc(user.id)}&select=id,name,folder,sport,structure,strength,summary,notes,updated_at&order=updated_at.desc&limit=300`
  );
  // Before the strength update is applied the new columns do not exist: list the run workouts.
  if (!found.ok) {
    found = await sbCoachRead(
      `coach_workout_library?coach_id=eq.${enc(user.id)}&select=id,name,folder,structure,summary,notes,updated_at&order=updated_at.desc&limit=300`
    );
  }
  // A missing table is reported honestly, never shown as an empty library.
  if (!found.ok) return sendJson(response, 200, { items: [], unavailable: true, message: LIBRARY_SETUP_MESSAGE });
  const recent = await recentStrengthSessions(user.id, request.query && request.query.athlete_id);
  return sendJson(response, 200, { items: found.rows.map(shapeLibraryRow).filter(Boolean), ...(recent ? { recent } : {}) });
}

// The last different strength sessions written for one of this coach's athletes, to start the next one from.
async function recentStrengthSessions(coachId, athleteId) {
  if (!athleteId) return null;
  const assignments = await loadActiveAssignments(coachId);
  if (!canCoachAccessAthlete(assignments, coachId, athleteId)) return null;
  const found = await sbCoachRead(
    `training_sessions?user_id=eq.${enc(athleteId)}&strength=not.is.null&select=id,session_date,title,notes,strength&order=session_date.desc&limit=30`
  );
  return found.ok ? shapeRecentStrength(found.rows) : null;
}

async function actionCoachingLibrarySave(request, response) {
  const user = await authenticateCoach(request, response);
  if (!user) return;
  const body = stripClientAuthorityFields(request.body || {});
  const validated = sanitizeLibraryItem(body.item);
  if (!validated.ok) return sendJson(response, 400, { error: validated.error });
  const nowIso = new Date().toISOString();
  const id = body.item && body.item.id ? String(body.item.id) : null;
  let saved;
  if (id) {
    saved = await sbCoachWrite(
      `coach_workout_library?coach_id=eq.${enc(user.id)}&id=eq.${enc(id)}`,
      "PATCH",
      { ...validated.value, updated_at: nowIso }
    );
    if (saved.ok && !saved.rows[0]) return sendJson(response, 404, { error: "Library workout not found." });
  } else {
    saved = await sbCoachWrite("coach_workout_library", "POST", {
      ...validated.value, coach_id: user.id, created_at: nowIso, updated_at: nowIso
    });
  }
  if (!saved.ok || !saved.rows[0]) {
    return sendJson(response, saved.status === 404 || saved.status === 400 ? 503 : 500, {
      error: saved.status === 404 || saved.status === 400 ? LIBRARY_SETUP_MESSAGE : "The workout could not be saved to your library."
    });
  }
  return sendJson(response, id ? 200 : 201, { saved: true, item: shapeLibraryRow(saved.rows[0]) });
}

async function actionCoachingLibraryDelete(request, response) {
  const user = await authenticateCoach(request, response);
  if (!user) return;
  const id = (request.query && request.query.id) || (request.body && request.body.id);
  if (!id) return sendJson(response, 400, { error: "id is required." });
  const removed = await sbCoachWrite(
    `coach_workout_library?coach_id=eq.${enc(user.id)}&id=eq.${enc(id)}`,
    "DELETE"
  );
  if (!removed.ok) return sendJson(response, 500, { error: "The workout could not be removed." });
  return sendJson(response, 200, { removed: true });
}

/** Someone who paid on a Whop link before registering: their payment is linked the first time they open the app. */
async function foundEarlierPayment(user) {
  if (!(Date.now() - Date.parse(user.created_at) < 14 * 86400000)) return false;
  const found = await linkWaiting({ db: coachStudioDb, sendEmail: sendTransactionalEmail, email: user.email }).catch(() => null);
  return Boolean(found && found.linked);
}

/* ═══════════════════ ATHLETE MODE actions ══════════════════════════ */

/*
 * Consolidated from the former api/athlete-mode.js. Actions are namespaced
 * as athlete_coaching_mode, athlete_messages and athlete_request_adjustment. Security
 * invariants are IDENTICAL: the athlete may only see their own assignment,
 * scoped to user.id; coach email/tokens/business fields are never returned.
 */

/** The athlete's own coach: for the Coach tab, Home, messages and requests alike (lib/server/personalCoach.js). */
function athleteCoach(athleteId) {
  return personalCoach({ read: sbCoachRead, write: sbCoachWrite, rpc: (fn, args) => coachStudioDb.rpc(fn, args), athleteId });
}

async function actionAthleteCoachingMode(request, response) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return sendJson(response, 500, { error: "Server is not configured." });

  const tok = bearer(request);
  if (!tok) return sendJson(response, 401, { error: "Authentication is required." });
  const user = await getCoachingUser(tok);
  if (!user || !user.id) return sendJson(response, 401, { error: "Your session is invalid or expired." });

  let assignmentResult = await athleteCoach(user.id);
  if (assignmentResult.ok && assignmentResult.resolved.mode !== "human_coached" && await foundEarlierPayment(user)) assignmentResult = await athleteCoach(user.id);
  if (!assignmentResult.ok) {
    return sendJson(response, 503, { error: "Could not verify your coaching setup. Please try again." });
  }
  const resolved = assignmentResult.resolved;

  try {
    let coach = null;
    let transition = null;
    if (resolved.mode === "human_coached" && resolved.coachId) {
      const rows = await sbSelect(
        `profiles?id=eq.${enc(resolved.coachId)}&select=full_name`
      );
      coach = buildSafeCoachProfile(rows[0] || {}, resolved.assignment);
      const tr = await sbSelect(
        `coaching_transitions?athlete_id=eq.${enc(user.id)}&coach_id=eq.${enc(resolved.coachId)}` +
          `&state=neq.resolved&select=state,effective_date,ai_plan_detected&limit=1`
      );
      transition = tr[0] || null;
    }
    // "Coach reviewed" on the athlete's own workouts: review rows by any coach, newest 200.
    // Only session ids and times leave the server, never the coach's identity per review.
    let reviewedWorkouts = [];
    if (resolved.mode === "human_coached") {
      const reviewRows = await sbSelect(
        `coach_attention_reviews?athlete_id=eq.${enc(user.id)}` +
          `&alert_key=like.${enc(WORKOUT_REVIEW_PREFIX + "*")}` +
          `&select=alert_key,reviewed_at&order=reviewed_at.desc&limit=200`
      );
      reviewedWorkouts = reviewedWorkoutsForAthlete(reviewRows);
    }
    const answer = () => sendJson(response, 200, {
      coaching_mode: resolved.mode,
      assignment_status: resolved.assignment ? resolved.assignment.status : "none",
      ambiguous: resolved.ambiguous,
      coach,
      transition,
      reviewed_workouts: reviewedWorkouts,
      // Optional private screenshots on workout reports (Package E), for coached athletes only.
      screenshots_enabled: resolved.mode === "human_coached" && screenshotsEnabled()
    });
    // The first time someone new to coaching opens the app after onboarding, their coach's first assessment draft is
    // written, after the answer. It is made once, only after a payment, and the athlete never sees a draft.
    const since = resolved.mode === "human_coached" && resolved.assignment ? Date.parse(resolved.assignment.assigned_at) : NaN;
    if (!(Date.now() - since < 14 * 86400000)) return answer();
    return replyThen(answer, () => handleAssessmentAction.prepare({ athleteId: user.id, coachId: resolved.coachId }));
  } catch (err) {
    return sendJson(response, 500, { error: "Could not load your coaching status." });
  }
}

/*
 * Photo upload links for messages. The caller gets a one-time signed upload URL for a fresh,
 * random file name inside its OWN thread's folder (coach id / athlete id). The file only becomes
 * part of the conversation when a message naming that path is sent, and the database refuses a
 * path from any other thread. Viewing is always through 10-minute signed links.
 */
async function actionCoachingMessageUpload(request, response) {
  const tok = bearer(request);
  if (!tok) return sendJson(response, 401, { error: "Authentication is required." });
  const user = await getCoachingUser(tok);
  if (!user || !user.id) return sendJson(response, 401, { error: "Your session is invalid or expired." });
  const profile = await loadCoachProfile(user.id);
  if (!canAccessCoachDashboard(profile)) return sendJson(response, 403, { error: "Coach access is required." });
  const athleteId = request.body && request.body.athlete_id;
  if (!athleteId) return sendJson(response, 400, { error: "athlete_id is required." });
  const assignments = await loadActiveAssignments(user.id);
  if (!canCoachManageAthlete(assignments, user.id, athleteId)) {
    return sendJson(response, 403, { error: "You can only send photos to athletes you actively coach." });
  }
  const link = await coachMessageStore().uploadLink(user.id, athleteId, request.body && request.body.type);
  if (!link.ok) return sendJson(response, link.status, { error: link.error });
  return sendJson(response, 200, link);
}

async function actionAthleteMessageUpload(request, response) {
  const tok = bearer(request);
  if (!tok) return sendJson(response, 401, { error: "Authentication is required." });
  const user = await getCoachingUser(tok);
  if (!user || !user.id) return sendJson(response, 401, { error: "Your session is invalid or expired." });
  const assignmentResult = await athleteCoach(user.id);
  if (!assignmentResult.ok) return sendJson(response, 503, { error: "Could not verify your coaching setup." });
  const resolved = assignmentResult.resolved;
  if (resolved.mode !== "human_coached" || !resolved.coachId) {
    return sendJson(response, 403, { code: "HUMAN_COACH_REQUIRED", error: "Messaging is available when a coach is actively managing your training." });
  }
  const link = await coachMessageStore().uploadLink(resolved.coachId, user.id, request.body && request.body.type);
  if (!link.ok) return sendJson(response, link.status, { error: link.error });
  return sendJson(response, 200, link);
}

async function actionAthleteMessages(request, response) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return sendJson(response, 500, { error: "Server is not configured." });
  if (!["GET", "POST"].includes(request.method)) {
    response.setHeader("Allow", "GET, POST");
    return sendJson(response, 405, { error: "Method not allowed." });
  }

  const tok = bearer(request);
  if (!tok) return sendJson(response, 401, { error: "Authentication is required." });
  const user = await getCoachingUser(tok);
  if (!user || !user.id) return sendJson(response, 401, { error: "Your session is invalid or expired." });

  try {
    // The authenticated athlete is the sole source of athlete identity. A
    // client-provided athlete_id or coach_id is deliberately never read.
    const assignmentResult = await athleteCoach(user.id);
    if (!assignmentResult.ok) {
      return sendJson(response, 503, { error: "Could not verify your coaching setup. Please try again." });
    }
    const resolved = assignmentResult.resolved;
    if (resolved.mode !== "human_coached" || !resolved.coachId) {
      return sendJson(response, 403, {
        code: "HUMAN_COACH_REQUIRED",
        error: "Messaging is available when a coach is actively managing your training."
      });
    }

    // { react: { message_id, emoji } } sets or clears the athlete's own reaction.
    const react = request.method === "POST" && request.body && request.body.react;
    if (react) {
      const out = await coachMessageStore().react({
        coachId: resolved.coachId, athleteId: user.id, role: "athlete", messageId: react.message_id, emoji: react.emoji == null ? null : String(react.emoji)
      });
      return out.ok ? sendJson(response, 200, { ok: true }) : sendJson(response, out.status, { error: out.error });
    }

    if (request.method === "POST") {
      // { message: { body } } is the contract; a bare string is accepted from older clients.
      const incoming = request.body && request.body.message;
      const validated = validateCoachMessage(
        typeof incoming === "string" ? { body: incoming } : incoming,
        { coachId: resolved.coachId, athleteId: user.id }
      );
      if (!validated.ok) return sendJson(response, 400, { error: validated.error });
      const saved = await coachMessageStore().send({
        coachId: resolved.coachId, athleteId: user.id, senderId: user.id, senderRole: "athlete", value: validated.value
      });
      if (!saved.ok) return sendJson(response, 500, { error: saved.error });
      if (!saved.duplicate) await notifyNewMessage({ coachId: resolved.coachId, athleteId: user.id, senderRole: "athlete" });
    }

    // ?peek=1 returns only the unread count (the Coach tab badge) without marking anything read.
    if (request.method === "GET" && request.query && request.query.peek === "1") {
      const counts = await coachMessageStore().unread({ coachId: resolved.coachId, athleteId: user.id, toRole: "athlete" });
      return sendJson(response, 200, { unread: counts.total, read_state: counts.supported });
    }
    // ?photo=<message id> returns new links for that message's photos; the ones in a thread run out.
    if (request.method === "GET" && request.query && request.query.photo) {
      response.setHeader("Cache-Control", "private, no-store");
      const out = await coachMessageStore().photoLinks(resolved.coachId, user.id, String(request.query.photo));
      return out.ok ? sendJson(response, 200, { photos: out.photos }) : sendJson(response, out.status, { error: out.error });
    }
    const thread = await loadCoachMessageThread(resolved.coachId, user.id, true, "athlete");
    return sendJson(response, 200, { thread });
  } catch {
    return sendJson(response, 500, { error: "Messages are unavailable right now." });
  }
}

async function actionAthleteRequestAdjustment(request, response) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return sendJson(response, 500, { error: "Server is not configured." });

  if (request.method !== "POST") return sendJson(response, 405, { error: "Method not allowed." });

  const tok = bearer(request);
  if (!tok) return sendJson(response, 401, { error: "Authentication is required." });
  const user = await getCoachingUser(tok);
  if (!user || !user.id) return sendJson(response, 401, { error: "Your session is invalid or expired." });

  const assignmentResult = await athleteCoach(user.id);
  if (!assignmentResult.ok) {
    return sendJson(response, 503, { error: "Could not verify your coaching setup. Please try again." });
  }
  const resolved = assignmentResult.resolved;

  try {
    if (resolved.mode !== "human_coached") {
      return sendJson(response, 400, { error: "Adjustment requests are only available when a coach manages your plan." });
    }
    const body = stripClientAuthorityFields(request.body || {});
    const requestType = String(body.request_type || "adjustment");
    const allowed = ["adjustment", "unable_to_complete", "move", "feedback", "availability"];
    const safeType = allowed.includes(requestType) ? requestType : "adjustment";
    const row = {
      athlete_id: user.id,
      coach_id: resolved.coachId,
      session_date: body.session_date || null,
      origin: "athlete_request",
      request_type: safeType,
      status: "pending",
      payload: body.payload && typeof body.payload === "object" ? body.payload : null,
      created_by: user.id
    };
    const r = await fetch(`${url}/rest/v1/managed_plan_change_requests`, {
      method: "POST",
      headers: {
        apikey: key, Authorization: `Bearer ${key}`,
        "Content-Type": "application/json", Prefer: "return=minimal"
      },
      body: JSON.stringify(row)
    });
    if (!r.ok) return sendJson(response, 500, { error: "Your request could not be sent. Please try again." });
    return sendJson(response, 200, { requested: true, request_type: safeType });
  } catch (err) {
    return sendJson(response, 500, { error: "Could not load your coaching status." });
  }
}

/* ═══════════════════════════════ router ══════════════════════════════ */

/* ─────────────────── admin: beta analytics (GET) ─────────────────────
 *
 * Founder-only aggregate view, authorized SERVER-SIDE against the
 * ADMIN_USER_IDS allowlist. A normal athlete's token → 403. The service role
 * reads activation_events across users; only counts/rates are returned — no
 * individual workout, chat, token, email or name. Lives here (not a separate
 * function) purely to respect the Vercel Hobby 12-function budget. */
async function actionAdminAnalytics(request, response) {
  const ADMIN_USER_IDS = String(process.env.ADMIN_USER_IDS || "")
    .split(",").map(s => s.trim()).filter(Boolean);
  const user = await requireUser(request);
  if (!user || !user.id) return response.status(401).json({ error: "Authentication required." });
  if (ADMIN_USER_IDS.length === 0 || !ADMIN_USER_IDS.includes(user.id)) {
    return response.status(403).json({ error: "Not authorized." });
  }
  const url = process.env.SUPABASE_URL;
  const r = await fetch(
    `${url}/rest/v1/activation_events?select=user_id,event_name,occurred_at,metadata&order=occurred_at.desc&limit=100000`,
    { headers: sbHeaders() });
  const rows = r.ok ? await r.json() : [];
  const list = Array.isArray(rows) ? rows : [];
  const now = Date.now();
  const segments = classifySegments(list, now);
  const segmentCounts = {};
  Object.keys(segments).forEach(k => (segmentCounts[k] = segments[k].count));   // counts only
  return response.status(200).json({
    ok: true, generatedAt: new Date(now).toISOString(),
    topline: topline(list), active: activeUsers(list, now),
    funnel: buildFunnel(list), retention: computeRetention(list, now),
    failures: recentFailures(list, now), segments: segmentCounts
  });
}

/* ═══════════════════════ ACTION: delete_account ════════════════════════
 *
 * Permanently deletes the authenticated user's account and ALL associated
 * data. Identity is resolved exclusively from the verified bearer token —
 * any user_id, email, or profile ID in the request body is ignored.
 *
 * Deletion order:
 *   1. Revoke external provider tokens (Strava, Intervals.icu)
 *   2. Remove stored provider credentials
 *   3. Delete relationship rows (coach_athlete_assignments, etc.)
 *   4. Delete user-owned rows from every data table
 *   5. Delete public.profiles
 *   6. Delete auth.users entry (last — only if all above succeeded)
 *
 * Idempotent: missing rows count as already deleted, not failures.
 * If a critical stage fails, the Auth account is NOT deleted so the
 * operation can be retried.
 */

async function actionDeleteAccount(request, response) {
  const user = await requireUser(request);
  if (!user?.id) return response.status(401).json({ error: "Authentication is required." });

  const userId = user.id;
  const url = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) return response.status(500).json({ error: "Server configuration error." });

  const errors = [];

  /* ── Helper: delete rows from a table by a column ────────────────── */
  async function deleteFrom(table, column, value) {
    try {
      const res = await fetch(
        `${url}/rest/v1/${encodeURIComponent(table)}?${encodeURIComponent(column)}=eq.${encodeURIComponent(value)}`,
        { method: "DELETE", headers: { ...sbHeaders(), Prefer: "return=minimal" } }
      );
      if (!res.ok && res.status !== 404) {
        errors.push({ table, column, status: res.status });
      }
    } catch (e) {
      errors.push({ table, column, error: e.message });
    }
  }

  /* ── Helper: SET NULL a column where it matches userId ───────────── */
  async function setNullWhere(table, column, value) {
    try {
      const res = await fetch(
        `${url}/rest/v1/${encodeURIComponent(table)}?${encodeURIComponent(column)}=eq.${encodeURIComponent(value)}`,
        {
          method: "PATCH",
          headers: { ...sbHeaders(), Prefer: "return=minimal" },
          body: JSON.stringify({ [column]: null })
        }
      );
      if (!res.ok && res.status !== 404) {
        errors.push({ table, column, status: res.status, op: "set_null" });
      }
    } catch (e) {
      errors.push({ table, column, error: e.message, op: "set_null" });
    }
  }

  /* ── Stage 1: Revoke external provider tokens ────────────────────── */
  const stage1Errors = [];

  // 1a. Revoke Strava
  try {
    const stravaRes = await fetch(
      `${url}/rest/v1/strava_accounts?user_id=eq.${encodeURIComponent(userId)}&select=access_token,refresh_token&limit=1`,
      { headers: sbHeaders() }
    );
    if (stravaRes.ok) {
      const rows = await stravaRes.json();
      const sa = Array.isArray(rows) && rows[0] ? rows[0] : null;
      if (sa && sa.access_token) {
        // Attempt Strava deauthorization
        try {
          await fetch("https://www.strava.com/oauth/deauthorize", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: `access_token=${encodeURIComponent(sa.access_token)}`
          });
          // Best-effort: do not block deletion on Strava API failures
        } catch { /* Strava unreachable — continue */ }
      }
    }
  } catch (e) {
    stage1Errors.push({ provider: "strava", error: e.message });
  }

  // 1b. Revoke Intervals.icu (clear stored tokens — no revoke endpoint)
  try {
    const intRes = await fetch(
      `${url}/rest/v1/provider_accounts?user_id=eq.${encodeURIComponent(userId)}&provider=eq.intervals&select=id,access_token&limit=1`,
      { headers: sbHeaders() }
    );
    if (intRes.ok) {
      const rows = await intRes.json();
      const ia = Array.isArray(rows) && rows[0] ? rows[0] : null;
      if (ia) {
        await patchProviderAccount(ia.id, {
          access_token: null, refresh_token: null, status: "reconnect_required",
          provider_athlete_id: null
        });
      }
    }
  } catch (e) {
    stage1Errors.push({ provider: "intervals", error: e.message });
  }

  // Provider revocation is best-effort — failures do not block deletion.
  if (stage1Errors.length) {
    log("delete_account_provider_revoke_warnings", { count: stage1Errors.length });
  }

  /* ── Stage 1c: Cancel active Whop subscription (best-effort) ─────────
   * Billing cancellation is NEVER allowed to block account deletion — a
   * Whop API hiccup, an already-cancelled membership, or a transient
   * network error must not leave the user stuck with an undeletable
   * account. Any failure here is logged and surfaced to the client as a
   * `billingWarning` so the confirmation UI can tell the user their
   * external subscription may still need to be cancelled separately.
   */
  let billingWarning = null;
  try {
    const subRes = await fetch(
      `${url}/rest/v1/subscriptions?user_id=eq.${encodeURIComponent(userId)}` +
      `&select=provider,provider_subscription_id,status&limit=1`,
      { headers: sbHeaders() }
    );
    if (subRes.ok) {
      const rows = await subRes.json();
      const sub = Array.isArray(rows) && rows[0] ? rows[0] : null;
      if (
        sub &&
        sub.provider === "whop" &&
        sub.provider_subscription_id &&
        /^(active|past_due)$/.test(sub.status || "")
      ) {
        const whop = makeWhopClient();
        if (whop.isConfigured()) {
          const membershipId = sub.provider_subscription_id;
          try {
            await whop.request(
              `/api/v5/app/memberships/${encodeURIComponent(membershipId)}/cancel`,
              { method: "POST" }
            );
            log("delete_account_whop_cancelled", { status: "ok" });
          } catch (whopErr) {
            // Best-effort: the membership may already be cancelled on Whop's
            // side, or the API may be briefly unreachable. Deletion proceeds
            // regardless — we warn the user instead of blocking them.
            log("delete_account_whop_cancel_failed", {
              reason: whopErr.message, httpStatus: whopErr.status || null
            });
            billingWarning =
              "Your account was deleted, but we couldn't confirm your Whop " +
              "subscription was cancelled. Please check your Whop billing " +
              "to make sure it isn't still active.";
          }
        } else {
          // WHOP_API_KEY not configured in this environment — cannot verify
          // or cancel. Warn rather than silently claiming cancellation.
          billingWarning =
            "Your account was deleted, but your Whop subscription could not " +
            "be automatically cancelled. Please cancel it directly in Whop.";
        }
      }
    }
  } catch (e) {
    // Failure to even READ the subscriptions table is unexpected (not a
    // billing-provider failure) — treat as best-effort too, since blocking
    // deletion on a read error would be worse than a missed cancellation.
    log("delete_account_subscription_lookup_failed", { reason: e.message });
    billingWarning =
      "Your account was deleted, but we couldn't verify your subscription " +
      "status. If you have an active Whop subscription, please cancel it " +
      "directly in Whop.";
  }

  // Card coaching (coaching_subscriptions): stop the card before the rows that name the subscription are gone.
  try {
    const stop = await stopCoachingCharges({ db: makeSupabaseService(), whop: makeWhopV1Client(coachingBillingConfig()), athleteId: userId });
    if (stop.stopped.length || stop.failed.length) {
      log("delete_account_coaching_billing", { stopped: stop.stopped.length, failed: stop.failed.length });
      await alertCheckout({
        kind: stop.failed.length ? "deleted_billed" : "deleted_stopped", ref: userId, sendEmail: sendTransactionalEmail,
        who: { name: (user.user_metadata && user.user_metadata.full_name) || "", email: user.email },
        detail: (stop.failed.length ? stop.failed : stop.stopped).join(", ")
      });
    }
    if (stop.failed.length) {
      billingWarning = "Your account was deleted, but we couldn't confirm that your card subscription stopped. " +
        "Please cancel it at whop.com/orders, or message us and we will do it for you.";
    }
  } catch (e) {
    log("delete_account_coaching_billing_failed", { reason: e && e.message });
    billingWarning = billingWarning || "Your account was deleted, but we couldn't check your card subscription. Please check whop.com/orders, or message us.";
  }

  /* ── Stage 2: Delete relationship rows ───────────────────────────── */
  // coach_athlete_assignments: athlete_id, coach_id, created_by
  await deleteFrom("coach_athlete_assignments", "athlete_id", userId);
  await deleteFrom("coach_athlete_assignments", "coach_id", userId);
  await deleteFrom("coach_athlete_assignments", "created_by", userId);

  // coach_attention_reviews: athlete_id, coach_id
  await deleteFrom("coach_attention_reviews", "athlete_id", userId);
  await deleteFrom("coach_attention_reviews", "coach_id", userId);

  // coach_notes: private records about this athlete or authored by this coach
  await deleteFrom("coach_notes", "athlete_id", userId);
  await deleteFrom("coach_notes", "author_user_id", userId);

  // coach_messages: participant and sender references all cascade, but explicit
  // cleanup keeps the account-deletion audit deterministic across environments.
  // Message photos first (the rows name the files), then the rows themselves.
  try {
    const store = coachMessageStore();
    const photoPaths = await store.attachmentPathsFor(userId);
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (photoPaths.length && url && key) await makeMessageStorage({ url, key }).remove(photoPaths);
  } catch {
    // Best effort, like workout screenshots: the rows are still removed below.
  }
  await deleteFrom("coach_messages", "athlete_id", userId);
  await deleteFrom("coach_messages", "coach_id", userId);
  await deleteFrom("coach_messages", "sender_user_id", userId);

  // coaching_transitions: athlete_id, coach_id
  await deleteFrom("coaching_transitions", "athlete_id", userId);
  // Athlete Assessment Report (Package G): keyed by athlete_id; coach-authored rows about this athlete go with them.
  await deleteFrom("athlete_assessments", "athlete_id", userId);
  await deleteFrom("athlete_consultations", "athlete_id", userId);
  await deleteFrom("coaching_transitions", "coach_id", userId);

  // managed_plan_change_requests: athlete_id, coach_id, created_by, reviewed_by
  await deleteFrom("managed_plan_change_requests", "athlete_id", userId);
  await deleteFrom("managed_plan_change_requests", "coach_id", userId);
  await deleteFrom("managed_plan_change_requests", "created_by", userId);
  await setNullWhere("managed_plan_change_requests", "reviewed_by", userId);

  // training_sessions: created_by, updated_by
  await deleteFrom("training_sessions", "created_by", userId);
  // Rows where updated_by = userId but created_by != userId: null the column
  await setNullWhere("training_sessions", "updated_by", userId);

  // coach_applications: reviewed_by → SET NULL (other accounts' applications)
  await setNullWhere("coach_applications", "reviewed_by", userId);

  if (errors.length) {
    log("delete_account_stage2_errors", { count: errors.length });
    return response.status(500).json({
      error: "Account deletion failed during relationship cleanup. Your account has NOT been deleted. Please try again.",
      stage: "relationships",
      retryable: true
    });
  }

  /* ── Stage 2b: Delete the athlete's private workout screenshots (Package E) ── */
  // Best effort, before the rows that point at them go. Only this user's own folder.
  if (screenshotsEnabled()) {
    try {
      const files = await listAthleteScreenshots(url, serviceKey, userId);
      for (let i = 0; i < files.length; i += 100) {
        const result = await deleteScreenshots(url, serviceKey, files.slice(i, i + 100));
        if (!result.ok) errors.push({ table: "storage:workout-reports", status: "delete_failed" });
      }
    } catch (e) {
      errors.push({ table: "storage:workout-reports", error: e.message });
    }
  }

  /* ── Stage 3: Delete user-owned rows from every data table ───────── */
  const userDataTables = [
    "activation_events",
    "activities",
    "athlete_diagnostics",
    "activity_data_overrides",
    "activity_sync_logs",
    "athlete_memory",
    "athlevo_score_history",
    "beta_feedback",
    "coach_action_proposals",
    "coach_applications",
    "coach_conversations",
    "coach_threads",
    "daily_coach_briefings",
    "daily_readiness",
    "pending_provider_connections",
    "provider_accounts",
    "race_results",
    "strava_accounts",
    "subscription_events",
    "subscriptions",
    "training_plans",
    "training_sessions",
    "trial_usage",
    "weekly_check_ins",
    "weekly_progress_summaries",
    "workout_execution_records",
    // Athlevo Fuel — fuel_meal_items cascade from fuel_meals.
    "fuel_meals",
    "fuel_preferences",
  ];

  for (const table of userDataTables) {
    await deleteFrom(table, "user_id", userId);
  }
  await deleteFrom("pending_whop_entitlements", "claimed_user_id", userId);

  if (errors.length) {
    log("delete_account_stage3_errors", { count: errors.length });
    return response.status(500).json({
      error: "Account deletion failed during data cleanup. Your account has NOT been deleted. Please try again.",
      stage: "user_data",
      retryable: true
    });
  }

  /* ── Stage 4: Delete public.profiles ─────────────────────────────── */
  await deleteFrom("profiles", "id", userId);

  if (errors.length) {
    log("delete_account_stage4_profile_error", { count: errors.length });
    return response.status(500).json({
      error: "Account deletion failed during profile cleanup. Your account has NOT been deleted. Please try again.",
      stage: "profile",
      retryable: true
    });
  }

  /* ── Stage 5: Delete auth.users entry (LAST) ─────────────────────── */
  try {
    const authRes = await fetch(
      `${url}/auth/v1/admin/users/${encodeURIComponent(userId)}`,
      { method: "DELETE", headers: { Authorization: `Bearer ${serviceKey}`, apikey: serviceKey } }
    );
    if (!authRes.ok && authRes.status !== 404) {
      log("delete_account_auth_delete_failed", { httpStatus: authRes.status });
      return response.status(500).json({
        error: "Account deletion failed at the authentication stage. Your data has been removed but your login still exists. Please contact support.",
        stage: "auth",
        retryable: true
      });
    }
  } catch (e) {
    log("delete_account_auth_delete_error", { reason: e.message });
    return response.status(500).json({
      error: "Account deletion failed at the authentication stage. Please try again.",
      stage: "auth",
      retryable: true
    });
  }

  log("delete_account_complete", { status: "ok", billingWarning: Boolean(billingWarning) });
  return response.status(200).json({ success: true, deleted: true, billingWarning: billingWarning || undefined });
}

export default async function handler(request, response) {
  if (handleCors(request, response)) return;
  const cid = newCorrelationId();
  const provider = String((request.query && request.query.provider) || "").toLowerCase();
  const action = String((request.query && request.query.action) || "").toLowerCase();

  try {
    // Which environment this deployment is, and whether its configuration is
    // consistent. No secrets: names and test/live mode only.
    if (action === "environment_status") {
      response.setHeader("Cache-Control", "no-store");
      return response.status(200).json(environmentStatus());
    }

    // Provider-independent routes (folded in to save serverless slots).
    if (action === "paymongo_checkout") {
      return paymongoCheckoutHandler(request, response);
    }

    // Athlevo Plan (the ₱999 monthly plan) sign-up on the public /programs page (no Athlevo account).
    if (action === "plan_signup_checkout") {
      return planSignupCheckoutHandler(request, response);
    }
    if (action === "plan_signup_status") {
      return planSignupStatusHandler(request, response);
    }
    // Athlevo Guided sign-up, same flow with its own product, price and switch.
    if (action === "guided_signup_checkout") {
      return guidedSignupCheckoutHandler(request, response);
    }
    if (action === "guided_signup_status") {
      return guidedSignupStatusHandler(request, response);
    }
    // Athlevo Coaching sign-up, same flow with its own product, price and switch.
    if (action === "coaching_signup_checkout") {
      return coachingSignupCheckoutHandler(request, response);
    }
    if (action === "coaching_signup_status") {
      return coachingSignupStatusHandler(request, response);
    }
    // Athlevo VIP Coaching sign-up, same flow again with its own product, price and switch.
    if (action === "vip_signup_checkout") {
      return vipSignupCheckoutHandler(request, response);
    }
    if (action === "vip_signup_status") {
      return vipSignupStatusHandler(request, response);
    }
    // Free webinar registration on the public /webinar page (no Athlevo account).
    if (action === "webinar_register") {
      return webinarRegisterHandler(request, response);
    }

    // Athlevo Sub-1 10k Challenge registration (/virtual-run, no Athlevo account). The admin action is
    // staff-only: the handler checks the caller's Supabase token against the staff list on every request.
    if (action === "virtual_run_register") {
      return virtualRunRegisterHandler(request, response);
    }
    if (action === "virtual_run_status") {
      return virtualRunStatusHandler(request, response);
    }
    if (action === "virtual_run_availability") {
      return virtualRunAvailabilityHandler(request, response);
    }
    if (action === "virtual_run_waitlist") {
      return virtualRunWaitlistHandler(request, response);
    }
    if (action === "virtual_run_admin") {
      return virtualRunAdminHandler(request, response, { authenticate: requireUser });
    }

    if (action === "diagnostic_chat") {
      return diagnosticChatHandler(request, response);
    }

    if (action === "coach_anonymous") {
      return coachAnonymousHandler(request, response);
    }

    if (action === "anonymous_handoff") {
      return anonymousHandoffHandler(request, response);
    }

    if (action === "claim_pending_purchase") {
      return whopClaimHandler(request, response);
    }

    // Athlevo Fuel (folded in so Fuel does not consume a 13th Hobby slot).
    if (action === "fuel_analyze_meal") {
      return fuelAnalyzeMealHandler(request, response);
    }
    if (action === "fuel_meals") {
      return fuelMealsHandler(request, response);
    }

    if (action === "delete_account") {
      if (request.method !== "POST") { response.setHeader("Allow", "POST"); return response.status(405).json({ error: "Method not allowed." }); }
      return actionDeleteAccount(request, response);
    }

    if (action === "admin_analytics") {
      if (request.method !== "GET") { response.setHeader("Allow", "GET"); return response.status(405).json({ error: "Method not allowed." }); }
      return actionAdminAnalytics(request, response);
    }

    if (action === "weather_context") {
      if (request.method !== "POST") { response.setHeader("Allow", "POST"); return response.status(405).json({ error: "Method not allowed." }); }
      return actionWeatherContext(request, response);
    }

    if (action === "activity_sync_status") {
      if (request.method !== "GET") { response.setHeader("Allow", "GET"); return response.status(405).json({ error: "Method not allowed." }); }
      return actionActivitySyncStatus(request, response);
    }

    if (action === "activity_streams") {
      return actionActivityStreams(request, response);
    }

    // Whop-managed coaching subscriptions (trial invitations, checkout, subscription management,
    // 48-hour reminders). See lib/server/whopCoachingEndpoint.js.
    if (action === "coaching_billing") {
      if (request.method !== "GET" && request.method !== "POST") { response.setHeader("Allow", "GET, POST"); return response.status(405).json({ error: "Method not allowed." }); }
      return handleCoachingBilling(request, response);
    }

    if (action === "engagement") return engagement.athlete(request, response);
    if (action === "engagement_dispatch") return engagement.dispatch(request, response);

    if (action === "coach_studio") {
      if (request.method !== "GET" && request.method !== "POST") { response.setHeader("Allow", "GET, POST"); return response.status(405).json({ error: "Method not allowed." }); }
      return handleCoachStudio(request, response);
    }

    if (action === "business") {
      if (request.method !== "GET" && request.method !== "POST") { response.setHeader("Allow", "GET, POST"); return response.status(405).json({ error: "Method not allowed." }); }
      return handleBusiness(request, response);
    }

    // Coach Dashboard actions (consolidated from api/coach-dashboard.js).
    if (action === "coaching_dashboard_roster") {
      if (request.method !== "GET") { response.setHeader("Allow", "GET"); return response.status(405).json({ error: "Method not allowed." }); }
      return actionCoachingDashboardRoster(request, response);
    }
    if (action === "coaching_dashboard_athlete") {
      if (request.method !== "GET") { response.setHeader("Allow", "GET"); return response.status(405).json({ error: "Method not allowed." }); }
      return actionCoachingDashboardAthlete(request, response);
    }
    if (action === "coaching_dashboard_reports") {
      if (request.method !== "GET") { response.setHeader("Allow", "GET"); return response.status(405).json({ error: "Method not allowed." }); }
      return actionCoachingDashboardReports(request, response);
    }
    if (action === "coaching_dashboard_report_respond") {
      if (request.method !== "POST") { response.setHeader("Allow", "POST"); return response.status(405).json({ error: "Method not allowed." }); }
      return actionCoachingDashboardReportRespond(request, response);
    }
    if (action === "coaching_dashboard_report_screenshots") {
      if (request.method !== "GET") { response.setHeader("Allow", "GET"); return response.status(405).json({ error: "Method not allowed." }); }
      return actionCoachingDashboardReportScreenshots(request, response);
    }
    if (action === "coaching_dashboard_review") {
      if (request.method !== "POST") { response.setHeader("Allow", "POST"); return response.status(405).json({ error: "Method not allowed." }); }
      return actionCoachingDashboardReview(request, response);
    }
    if (action === "coaching_dashboard_workout") {
      if (!["POST", "PATCH", "DELETE"].includes(request.method)) {
        response.setHeader("Allow", "POST, PATCH, DELETE");
        return response.status(405).json({ error: "Method not allowed." });
      }
      return actionCoachingDashboardWorkout(request, response);
    }
    if (ASSESSMENT_ACTIONS.includes(action)) {
      return handleAssessmentAction(action, request, response);
    }
    if (action === "coaching_dashboard_copy") {
      return actionCoachingDashboardCopy(request, response);
    }
    if (action === "coaching_dashboard_publish") {
      if (request.method !== "POST") { response.setHeader("Allow", "POST"); return response.status(405).json({ error: "Method not allowed." }); }
      return actionCoachingDashboardPublish(request, response);
    }
    if (action === "coaching_library_list") {
      if (request.method !== "GET") { response.setHeader("Allow", "GET"); return response.status(405).json({ error: "Method not allowed." }); }
      return actionCoachingLibraryList(request, response);
    }
    if (action === "coaching_library_save") {
      if (request.method !== "POST") { response.setHeader("Allow", "POST"); return response.status(405).json({ error: "Method not allowed." }); }
      return actionCoachingLibrarySave(request, response);
    }
    if (action === "coaching_library_delete") {
      if (!["DELETE", "POST"].includes(request.method)) { response.setHeader("Allow", "DELETE, POST"); return response.status(405).json({ error: "Method not allowed." }); }
      return actionCoachingLibraryDelete(request, response);
    }
    if (action === "coaching_dashboard_notes") {
      return actionCoachingDashboardNotes(request, response);
    }
    if (action === "coaching_dashboard_messages") {
      return actionCoachingDashboardMessages(request, response);
    }
    if (action === "coaching_invite_create") {
      if (request.method !== "POST") { response.setHeader("Allow", "POST"); return response.status(405).json({ error: "Method not allowed." }); }
      return actionCoachingInviteCreate(request, response);
    }
    if (action === "coaching_invite_list") {
      if (request.method !== "GET") { response.setHeader("Allow", "GET"); return response.status(405).json({ error: "Method not allowed." }); }
      return actionCoachingInviteList(request, response);
    }
    if (action === "coaching_invite_accept") {
      if (request.method !== "POST") { response.setHeader("Allow", "POST"); return response.status(405).json({ error: "Method not allowed." }); }
      return actionCoachingInviteAccept(request, response);
    }
    if (action === "coaching_join_link") {
      if (request.method !== "POST") { response.setHeader("Allow", "POST"); return response.status(405).json({ error: "Method not allowed." }); }
      return actionCoachingJoinLink(request, response);
    }
    if (action === "coaching_join_accept") {
      if (request.method !== "POST") { response.setHeader("Allow", "POST"); return response.status(405).json({ error: "Method not allowed." }); }
      return actionCoachingJoinAccept(request, response);
    }
    if (action === "coaching_grant_coach") {
      if (request.method !== "POST") { response.setHeader("Allow", "POST"); return response.status(405).json({ error: "Method not allowed." }); }
      return actionCoachingGrantCoach(request, response);
    }
    if (action === "coaching_invite_resend") {
      if (request.method !== "POST") { response.setHeader("Allow", "POST"); return response.status(405).json({ error: "Method not allowed." }); }
      return actionCoachingInviteResend(request, response);
    }
    if (action === "coaching_invite_revoke") {
      if (request.method !== "POST") { response.setHeader("Allow", "POST"); return response.status(405).json({ error: "Method not allowed." }); }
      return actionCoachingInviteRevoke(request, response);
    }

    // Athlete Mode actions (consolidated from api/athlete-mode.js).
    if (action === "athlete_coaching_mode") {
      if (request.method !== "GET") { response.setHeader("Allow", "GET"); return response.status(405).json({ error: "Method not allowed." }); }
      return actionAthleteCoachingMode(request, response);
    }
    if (action === "athlete_messages") {
      return actionAthleteMessages(request, response);
    }
    if (action === "push_config" || action === "push_subscribe" || action === "push_unsubscribe") {
      return actionPush(request, response, action);
    }
    if (action === "athlete_message_upload" || action === "coaching_message_upload") {
      if (request.method !== "POST") { response.setHeader("Allow", "POST"); return response.status(405).json({ error: "Method not allowed." }); }
      return action === "athlete_message_upload"
        ? actionAthleteMessageUpload(request, response)
        : actionCoachingMessageUpload(request, response);
    }
    if (action === "athlete_request_adjustment") {
      if (request.method !== "POST") { response.setHeader("Allow", "POST"); return response.status(405).json({ error: "Method not allowed." }); }
      return actionAthleteRequestAdjustment(request, response);
    }

    /*
     * Terra remains DORMANT and flag-gated exactly as before — this file
     * absorbs the old api/terra endpoint without changing its behaviour.
     */
    if (provider === "terra") {
      if (process.env.WEARABLE_TERRA_ENABLED !== "true") {
        return response.status(404).json({ error: "Wearable provider not available." });
      }
      return response.status(501).json({ error: "Wearable provider is enabled but not configured in this build." });
    }

    if (provider !== "intervals") {
      return response.status(404).json({ error: "Unknown provider." });
    }
    if (!isIntervalsEnabled() && action !== "status") {
      return response.status(503).json({ error: "Intervals.icu isn't available right now.", code: "PROVIDER_NOT_CONFIGURED" });
    }

    // The callback is a browser redirect (GET); everything else is POST from
    // the app with a Supabase bearer token.
    if (action === "callback") {
      if (request.method !== "GET") { response.setHeader("Allow", "GET"); return response.status(405).json({ error: "Method not allowed." }); }
      return actionCallback(request, response, cid);
    }
    if (request.method !== "POST") {
      response.setHeader("Allow", "POST");
      return response.status(405).json({ error: "Method not allowed." });
    }

    if (action === "connect") return actionConnect(request, response, cid);
    if (action === "finalize") return actionFinalize(request, response, cid);
    if (action === "sync") return actionSync(request, response, cid);
    if (action === "trends") return actionTrends(request, response, cid);
    if (action === "diagnose") return actionDiagnose(request, response, cid);
    if (action === "reanalyze") return actionReanalyze(request, response, cid);
    if (action === "status") return actionStatus(request, response);
    if (action === "disconnect") return actionDisconnect(request, response, cid);

    return response.status(400).json({ error: "Unknown action." });
  } catch (error) {
    log("intervals_sync_failure", { correlationId: cid, provider, code: "UNHANDLED" });
    console.error("Provider gateway error:", {
      correlationId: cid,
      provider: provider === "intervals" ? "intervals" : "unsupported",
      action: [
        "connect", "callback", "finalize", "sync", "trends", "diagnose",
        "reanalyze", "status", "disconnect", "admin_analytics",
        "weather_context", "activity_streams",
        "coaching_dashboard_roster", "coaching_dashboard_athlete",
        "coaching_dashboard_review", "coaching_dashboard_workout", "coaching_dashboard_publish", "athlete_coaching_mode",
        "coaching_invite_create", "coaching_invite_list", "coaching_invite_accept",
        "coaching_invite_resend", "coaching_invite_revoke",
        "coaching_join_link", "coaching_join_accept", "coaching_grant_coach",
        "athlete_messages", "athlete_message_upload", "coaching_message_upload",
        "push_config", "push_subscribe", "push_unsubscribe",
        "athlete_request_adjustment", "delete_account",
        "fuel_analyze_meal", "fuel_meals",
        "engagement", "engagement_dispatch"
      ].includes(action) ? action : "unsupported"
    });
    return response.status(500).json({ error: "Something went wrong. Please try again." });
  }
}
