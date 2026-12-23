import "../lib/server/environmentGuard.js"; // keeps each deployment on its own database (see file)
import { meteredOpenAI, AiBudgetError, aiBudgetBody } from "../lib/server/aiUsage.js";
import { withoutScreenshots } from "../lib/server/workoutScreenshots.js";
import { buildAthlevoMethodPrompt } from "../lib/server/athlevoMethod.js";
import { checkAiRateLimit } from "../lib/server/rateLimit.js";
import {
  accessResponse,
  requirePaidAccess
} from "../lib/server/freemium.js";
import { summarizeExecutionRecord } from "../lib/server/executionRecords.js";
import { applyActivityOverrides } from "../lib/server/coachActions.js";
import {
  computeReadinessScore,
  READINESS_STATUS,
  summarizeReadiness
} from "../lib/server/readiness.js";
import { resolveCoachingMode } from "../lib/server/coachingMode.js";
import { handleCors } from "../lib/server/cors.js";
import { requireAiConsent, sendAiConsentRequired } from "../lib/server/aiConsent.js";

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY;
const OPENAI_API_KEY = process.env.OPENAI_API_KEY;

function sendJson(res, status, payload) {
  return res.status(status).json(payload);
}

function getBearerToken(req) {
  const authorization =
    req.headers.authorization ||
    req.headers.Authorization ||
    "";

  if (!authorization.startsWith("Bearer ")) {
    return null;
  }

  return authorization.slice(7).trim();
}

async function getAuthenticatedUser(accessToken) {
  const response = await fetch(
    `${SUPABASE_URL}/auth/v1/user`,
    {
      method: "GET",
      headers: {
        apikey: SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${accessToken}`
      }
    }
  );

  if (!response.ok) {
    return null;
  }

  return response.json();
}

async function supabaseRequest(
  path,
  {
    method = "GET",
    body,
    headers = {}
  } = {}
) {
  const response = await fetch(
    `${SUPABASE_URL}/rest/v1/${path}`,
    {
      method,
      headers: {
        apikey: SUPABASE_SERVICE_ROLE_KEY,
        Authorization:
          `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
        "Content-Type": "application/json",
        ...headers
      },
      body:
        body === undefined
          ? undefined
          : JSON.stringify(body)
    }
  );

  if (!response.ok) {
    const errorText = await response.text();

    throw new Error(
      `Supabase request failed: ` +
      `${response.status} ${errorText}`
    );
  }

  if (response.status === 204) {
    return null;
  }

  const text = await response.text();

  return text ? JSON.parse(text) : null;
}

async function loadProfile(userId) {
  const rows = await supabaseRequest(
    `profiles?id=eq.${encodeURIComponent(
      userId
    )}&select=*`
  );

  return Array.isArray(rows) ? rows[0] || null : null;
}

async function loadCoachingMode(userId) {
  const rows = await supabaseRequest(
    [
      "coach_athlete_assignments",
      `?athlete_id=eq.${encodeURIComponent(userId)}`,
      "&select=id,coach_id,athlete_id,status,assigned_at"
    ].join("")
  );
  return resolveCoachingMode(Array.isArray(rows) ? rows : [], userId);
}

async function loadMemories(userId) {
  const rows = await supabaseRequest(
    [
      "athlete_memory",
      `?user_id=eq.${encodeURIComponent(userId)}`,
      "&is_active=eq.true",
      "&select=id,category,memory_key,content,importance,updated_at",
      "&order=importance.desc,updated_at.desc",
      "&limit=30"
    ].join("")
  );

  return Array.isArray(rows) ? rows : [];
}

async function loadActivities(userId) {
  const rows = await supabaseRequest(
    [
      "activities",
      `?user_id=eq.${encodeURIComponent(userId)}`,
      "&select=*",
      "&order=start_date.desc",
      "&limit=200"
    ].join("")
  );

  return Array.isArray(rows) ? rows : [];
}

// Today's readiness (Asia/Manila calendar day). Optional: the table may
// not exist yet, so a failure must never block the brief.
async function loadTodayReadiness(userId) {
  try {
    const today = getDateKey();
    const rows = await supabaseRequest(
      [
        "daily_readiness",
        `?user_id=eq.${encodeURIComponent(userId)}`,
        `&readiness_date=eq.${today}`,
        "&select=*",
        "&limit=1"
      ].join("")
    );

    return Array.isArray(rows) ? rows[0] || null : null;
  } catch (error) {
    console.error(
      "Readiness unavailable for brief:",
      error?.message
    );
    return null;
  }
}

// Objective training signals for the readiness score, read from recent
// execution records (real data only — nothing invented).
function readinessTrainingSignals(executionRecords) {
  const signals = {
    yesterdayHard: false,
    recentCompletionRate: null,
    recentSkips: 0
  };

  const records = Array.isArray(executionRecords) ? executionRecords : [];
  if (!records.length) {
    return signals;
  }

  const yesterdayKey = getDateKey(new Date(Date.now() - 86400000));
  const sevenDaysAgo = new Date(Date.now() - 7 * 86400000);

  let completed = 0;
  let planned = 0;

  records.forEach(r => {
    const snap =
      r.original_session_snapshot &&
      typeof r.original_session_snapshot === "object"
        ? r.original_session_snapshot
        : {};
    const when = r.completed_at || r.updated_at;
    const whenKey = when ? getDateKey(new Date(when)) : null;

    if (snap.session_date === yesterdayKey || whenKey === yesterdayKey) {
      const rpe = Number(r.actual_rpe);
      const dur = Number(snap.duration_minutes);
      const type = String(snap.session_type || "").toLowerCase();
      if (
        (r.status === "completed" || r.status === "modified") &&
        (rpe >= 8 || dur >= 90 || /long|threshold|interval|tempo/.test(type))
      ) {
        signals.yesterdayHard = true;
      }
    }

    const when2 = when ? new Date(when) : null;
    if (when2 && !Number.isNaN(when2.getTime()) && when2 >= sevenDaysAgo) {
      if (r.status === "completed" || r.status === "modified") {
        completed += 1;
        planned += 1;
      } else if (r.status === "skipped") {
        signals.recentSkips += 1;
        planned += 1;
      }
    }
  });

  signals.recentCompletionRate = planned ? completed / planned : null;
  return signals;
}

// Combines the raw readiness answers with the calculated score.
function buildReadinessContext(readinessRecord, executionRecords) {
  const summary = summarizeReadiness(readinessRecord);

  if (!readinessRecord) {
    return summary; // null — the prompt says "not logged", never invents.
  }

  const signals = readinessTrainingSignals(executionRecords);

  const scored = computeReadinessScore({
    sleep: readinessRecord.sleep_quality,
    energy: readinessRecord.energy,
    soreness: readinessRecord.muscle_soreness,
    stress: readinessRecord.mental_stress,
    painPresent: readinessRecord.pain_present === true,
    painSeverity: readinessRecord.pain_severity,
    yesterdayHard: signals.yesterdayHard,
    recentCompletionRate: signals.recentCompletionRate,
    recentSkips: signals.recentSkips
  });

  if (scored.sufficient) {
    return {
      ...(summary || {}),
      readiness_score: scored.score,
      readiness_status:
        (READINESS_STATUS[scored.status] || {}).label || scored.status,
      readiness_explanation: scored.explanation
    };
  }

  return summary;
}

// Athlete-confirmed activity corrections. Optional: the table may not
// exist yet, so a failure must never block the brief.
async function loadActivityOverrides(userId) {
  try {
    const rows = await supabaseRequest(
      [
        "activity_data_overrides",
        `?user_id=eq.${encodeURIComponent(userId)}`,
        "&select=*"
      ].join("")
    );

    return Array.isArray(rows) ? rows : [];
  } catch (error) {
    console.error(
      "Activity overrides unavailable for brief:",
      error?.message
    );
    return [];
  }
}

// Recent explicit workout feedback. Optional: the table may not exist
// yet, so a failure must never block the daily brief.
async function loadRecentExecution(userId) {
  try {
    const rows = await supabaseRequest(
      [
        "workout_execution_records",
        `?user_id=eq.${encodeURIComponent(userId)}`,
        "&select=*",
        "&order=updated_at.desc",
        "&limit=14"
      ].join("")
    );

    // Screenshots never reach the AI brief.
    return Array.isArray(rows) ? withoutScreenshots(rows) : [];
  } catch (error) {
    console.error(
      "Execution records unavailable for brief:",
      error?.message
    );
    return [];
  }
}

function buildFeedbackContext(records) {
  return (records || [])
    .map(record => {
      const summary = summarizeExecutionRecord(record);

      if (!summary) {
        return null;
      }

      const snapshot =
        record.original_session_snapshot &&
        typeof record.original_session_snapshot === "object"
          ? record.original_session_snapshot
          : {};

      return {
        session_date: snapshot.session_date || null,
        prescribed: snapshot.title || snapshot.session_type || null,
        ...summary
      };
    })
    .filter(Boolean);
}

function getDateKey(date = new Date()) {
  return new Intl.DateTimeFormat(
    "en-CA",
    {
      timeZone: "Asia/Manila",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }
  ).format(date);
}

function getActivityDate(activity) {
  const value =
    activity.start_date ||
    activity.start_date_local ||
    activity.created_at;

  const date = value ? new Date(value) : null;

  return date &&
    !Number.isNaN(date.getTime())
      ? date
      : null;
}

function getDistanceMeters(activity) {
  return Number(
    activity.distance_meters ??
    activity.distance ??
    0
  );
}

function getMovingTimeSeconds(activity) {
  return Number(
    activity.moving_time_seconds ??
    activity.moving_time ??
    0
  );
}

function getAverageHeartRate(activity) {
  const value = Number(
    activity.average_heartrate ??
    activity.average_heart_rate ??
    0
  );

  return value > 0 ? value : null;
}

function createActivityFingerprint(activities) {
  return activities
    .slice(0, 20)
    .map(activity => {
      return [
        activity.external_activity_id ||
          activity.strava_activity_id ||
          activity.id ||
          "",
        activity.start_date ||
          activity.start_date_local ||
          "",
        getDistanceMeters(activity),
        getMovingTimeSeconds(activity)
      ].join(":");
    })
    .join("|");
}

function calculateActivityContext(activities) {
  const now = new Date();

  const sevenDaysAgo =
    new Date(now.getTime() - 7 * 86400000);

  const fourteenDaysAgo =
    new Date(now.getTime() - 14 * 86400000);

  const fortyTwoDaysAgo =
    new Date(now.getTime() - 42 * 86400000);

  // Sort newest-first by real start time so "latest" and "recent" never
  // depend on the order rows arrive in.
  const validActivities = activities
    .filter(activity => getActivityDate(activity))
    .sort(
      (a, b) =>
        getActivityDate(b).getTime() - getActivityDate(a).getTime()
    );

  const currentSevenDays =
    validActivities.filter(activity => {
      const date = getActivityDate(activity);

      return date >= sevenDaysAgo &&
        date <= now;
    });

  const previousSevenDays =
    validActivities.filter(activity => {
      const date = getActivityDate(activity);

      return date >= fourteenDaysAgo &&
        date < sevenDaysAgo;
    });

  const sixWeekActivities =
    validActivities.filter(activity => {
      const date = getActivityDate(activity);

      return date >= fortyTwoDaysAgo &&
        date <= now;
    });

  const summarize = list => {
    const distanceMeters = list.reduce(
      (total, activity) =>
        total + getDistanceMeters(activity),
      0
    );

    const movingTimeSeconds = list.reduce(
      (total, activity) =>
        total +
        getMovingTimeSeconds(activity),
      0
    );

    const heartRates = list
      .map(getAverageHeartRate)
      .filter(Boolean);

    return {
      activityCount: list.length,

      distanceKilometers:
        Number(
          (distanceMeters / 1000).toFixed(1)
        ),

      trainingHours:
        Number(
          (
            movingTimeSeconds / 3600
          ).toFixed(1)
        ),

      averageHeartRate:
        heartRates.length
          ? Math.round(
              heartRates.reduce(
                (sum, value) => sum + value,
                0
              ) / heartRates.length
            )
          : null
    };
  };

  const current = summarize(currentSevenDays);
  const previous = summarize(previousSevenDays);

  const weekOverWeekPercent =
    previous.distanceKilometers > 0
      ? Math.round(
          (
            (
              current.distanceKilometers -
              previous.distanceKilometers
            ) /
            previous.distanceKilometers
          ) * 100
        )
      : null;

  const recentActivities =
    validActivities
      .slice(0, 5)
      .map(activity => ({
        id:
          activity.external_activity_id ||
          activity.strava_activity_id ||
          activity.id ||
          null,

        name:
          activity.name ||
          activity.sport_type ||
          activity.activity_type ||
          "Activity",

        sportType:
          activity.sport_type ||
          activity.activity_type ||
          null,

        startDate:
          activity.start_date ||
          activity.start_date_local ||
          null,

        distanceKilometers:
          Number(
            (
              getDistanceMeters(activity) /
              1000
            ).toFixed(2)
          ),

        durationMinutes:
          Math.round(
            getMovingTimeSeconds(activity) /
            60
          ),

        averageHeartRate:
          getAverageHeartRate(activity)
            ? Math.round(
                getAverageHeartRate(activity)
              )
            : null
      }));

  return {
    currentSevenDays: current,
    previousSevenDays: previous,
    weekOverWeekPercent,

    sixWeekActivityCount:
      sixWeekActivities.length,

    latestActivity:
      recentActivities[0] || null,

    recentActivities
  };
}

async function loadCachedBriefing(
  userId,
  briefingDate
) {
  const rows = await supabaseRequest(
    [
      "daily_coach_briefings",
      `?user_id=eq.${encodeURIComponent(userId)}`,
      `&briefing_date=eq.${briefingDate}`,
      "&select=*",
      "&limit=1"
    ].join("")
  );

  return Array.isArray(rows)
    ? rows[0] || null
    : null;
}

function extractResponseText(data) {
  if (
    typeof data.output_text === "string" &&
    data.output_text.trim()
  ) {
    return data.output_text.trim();
  }

  const output = Array.isArray(data.output)
    ? data.output
    : [];

  for (const item of output) {
    const content = Array.isArray(item.content)
      ? item.content
      : [];

    for (const part of content) {
      if (
        part.type === "output_text" &&
        typeof part.text === "string"
      ) {
        return part.text;
      }
    }
  }

  return null;
}

async function generateBriefing({
  userId,
  profile,
  memories,
  activityContext,
  feedbackContext,
  readinessContext,
  briefingDate
}) {
  const methodPrompt =
    buildAthlevoMethodPrompt();

  const response = await meteredOpenAI(
    { feature: "daily-brief", userId },
    {
      method: "POST",

      headers: {
        "Content-Type": "application/json",
        Authorization:
          `Bearer ${OPENAI_API_KEY}`
      },

      body: JSON.stringify({
        model: "gpt-5.5",

        reasoning: {
          effort: "low"
        },

        input: [
          {
            role: "developer",
            content: `
${methodPrompt}

DAILY COACH BRIEFING RULES

Create a concise daily coaching briefing.

Use only facts contained in the supplied athlete data.

Do not invent sleep, HRV, readiness, pain, soreness, schedule, weather, or recovery information.

Do not diagnose medical conditions.

Do not output Markdown.

Do not use asterisks, headings, bullet symbols, or decorative formatting.

The headline should be brief and specific.

The training summary must describe recorded training only.

The coach observation should identify the most important defensible pattern.

The recommendation must be conservative when recovery information is missing.

The reasoning must explain why the recommendation follows from the available evidence.

Data limitations should explicitly name important missing inputs.

If there are no imported activities, say that there is not enough recent activity data and do not create a workout recommendation.

The athlete data may include sessionFeedback: the athlete's own reports of recently planned sessions (completed, skipped, or modified, with RPE, feeling, and pain). Use it as recorded fact. Never shame a skipped or modified session. If pain was reported, be cautious and conservative about intensity near the affected area, and do not diagnose. If a session was skipped for schedule reasons, treat it as a scheduling matter, not lost fitness. Do not invent feedback that is not present.

The athlete data may include todayReadiness: the athlete's own report of today's sleep, energy, muscle soreness, mental stress, and pain, plus a calculated readiness_score (0–100), readiness_status (Low/Moderate/Good/Optimal), and readiness_explanation. Treat it as real coaching input and let it shape the recommendation (protect quality when readiness is Low/Moderate, soreness/stress are high, or sleep was poor; be cautious if pain is present, without diagnosing). You may reference the score and their actual answers, but never fabricate an HRV, recovery, or readiness value that is not present. If todayReadiness is absent, say readiness has not been logged today rather than inventing it.
            `.trim()
          },

          {
            role: "user",
            content: JSON.stringify(
              {
                briefingDate,
                athleteProfile: profile,
                athleteMemories: memories,
                importedTraining:
                  activityContext,
                sessionFeedback:
                  feedbackContext && feedbackContext.length
                    ? feedbackContext
                    : null,
                todayReadiness: readinessContext || null
              },
              null,
              2
            )
          }
        ],

        text: {
          format: {
            type: "json_schema",
            name: "daily_coach_briefing",
            strict: true,

            schema: {
              type: "object",
              additionalProperties: false,

              properties: {
                headline: {
                  type: "string"
                },

                training_summary: {
                  type: "string"
                },

                coach_observation: {
                  type: "string"
                },

                recommendation: {
                  type: "string"
                },

                reasoning: {
                  type: "string"
                },

                data_limitations: {
                  type: "array",
                  items: {
                    type: "string"
                  }
                }
              },

              required: [
                "headline",
                "training_summary",
                "coach_observation",
                "recommendation",
                "reasoning",
                "data_limitations"
              ]
            }
          }
        }
      })
    }
  );

  const data = await response.json();

  if (!response.ok) {
    console.error(
      "Daily briefing OpenAI error:",
      data
    );

    throw new Error(
      data?.error?.message ||
      "Could not generate daily briefing."
    );
  }

  const outputText = extractResponseText(data);

  if (!outputText) {
    throw new Error(
      "The daily briefing response was empty."
    );
  }

  return JSON.parse(outputText);
}

async function saveBriefing({
  userId,
  briefingDate,
  briefing,
  activityFingerprint,
  latestActivityId
}) {
  const rows = await supabaseRequest(
    [
      "daily_coach_briefings",
      "?on_conflict=user_id,briefing_date"
    ].join(""),
    {
      method: "POST",

      headers: {
        Prefer:
          "resolution=merge-duplicates,return=representation"
      },

      body: {
        user_id: userId,
        briefing_date: briefingDate,

        headline: briefing.headline,

        training_summary:
          briefing.training_summary,

        coach_observation:
          briefing.coach_observation,

        recommendation:
          briefing.recommendation,

        reasoning:
          briefing.reasoning,

        data_limitations:
          briefing.data_limitations,

        latest_activity_id:
          latestActivityId
            ? String(latestActivityId)
            : null,

        activity_fingerprint:
          activityFingerprint,

        generated_at:
          new Date().toISOString(),

        updated_at:
          new Date().toISOString()
      }
    }
  );

  return Array.isArray(rows)
    ? rows[0] || null
    : rows;
}

export default async function handler(req, res) {
  if (handleCors(req, res)) return;
  if (req.method !== "POST") {
    return sendJson(res, 405, {
      error: "Method not allowed"
    });
  }

  if (
    !SUPABASE_URL ||
    !SUPABASE_SERVICE_ROLE_KEY
  ) {
    return sendJson(res, 503, {
      error: "Daily Brief is unavailable right now. Please try again shortly."
    });
  }

  try {
    const accessToken = getBearerToken(req);

    if (!accessToken) {
      return sendJson(res, 401, {
        error: "Authentication required"
      });
    }

    const user =
      await getAuthenticatedUser(accessToken);

    if (!user?.id) {
      return sendJson(res, 401, {
        error:
          "The authenticated user could not be verified."
      });
    }

    // A managed athlete receives coaching direction from their assigned
    // human coach. Resolve that server-side before AI consent, entitlement,
    // rate-limit, data loading, caching, or any model request can occur —
    // "your coach manages this" must never be masked by an AI-consent
    // response for an athlete who was never going to see AI output anyway.
    const coachingMode = await loadCoachingMode(user.id);
    if (coachingMode.mode === "human_coached") {
      return sendJson(res, 403, {
        code: "HUMAN_COACHED",
        error: "Your coach manages your coaching guidance."
      });
    }

    // AI-processing consent gate: must run before entitlement, rate-limit,
    // caching, or any model request can occur. Daily Brief is normally
    // triggered automatically (not a direct tap), so an ungranted athlete
    // gets a graceful skip (200) rather than a hard error — the client
    // shows the consent prompt only if the athlete deliberately opens the
    // Daily Brief screen, per the non-AI fallback behavior.
    const consentGate = await requireAiConsent(user.id, "daily_brief");
    if (!consentGate.allowed) {
      if (consentGate.reason === "unavailable") {
        return sendAiConsentRequired(res, consentGate);
      }
      return sendJson(res, 200, {
        skipped: true,
        code: "AI_CONSENT_REQUIRED",
        error: "AI-powered Daily Brief is turned off. Enable AI-powered features to use it."
      });
    }

    const paidAccess = await requirePaidAccess(user.id, "daily_brief");
    if (!paidAccess.allowed) {
      return accessResponse(res, paidAccess, user.id);
    }

    if (!OPENAI_API_KEY) {
      return sendJson(res, 503, {
        error: "Daily Brief is unavailable right now. Please try again shortly."
      });
    }

    // Per-athlete AI rate limit (fails open if the limiter is unavailable).
    const briefLimit = await checkAiRateLimit(user.id, "daily-brief");
    if (!briefLimit.allowed) {
      console.warn(JSON.stringify({
        event: "ai_rate_limited", endpoint: "daily-brief",
        retryAfterSeconds: briefLimit.retryAfterSeconds
      }));
      return sendJson(res, 429, {
        error: "You've reached the limit for now. Please try again shortly.",
        retryAfterSeconds: briefLimit.retryAfterSeconds
      });
    }

    const [
      profile,
      memories,
      rawActivities,
      executionRecords
    ] = await Promise.all([
      loadProfile(user.id),
      loadMemories(user.id),
      loadActivities(user.id),
      loadRecentExecution(user.id)
    ]);

    if (!profile) {
      return sendJson(res, 404, {
        error:
          "No athlete profile was found."
      });
    }

    // Prefer athlete-confirmed activity corrections over raw Strava.
    const activityOverrides = await loadActivityOverrides(user.id);
    const activities = applyActivityOverrides(
      rawActivities,
      activityOverrides
    );

    const feedbackContext =
      buildFeedbackContext(executionRecords);

    // Today's readiness — the athlete's own report — plus the calculated
    // score (same engine the Today ring and coach use). No invented data.
    const readinessRecord = await loadTodayReadiness(user.id);
    const readinessContext = buildReadinessContext(
      readinessRecord,
      executionRecords
    );

    const briefingDate = getDateKey();

    // Fold feedback + readiness signatures into the fingerprint so newly
    // recorded input regenerates today's brief.
    const feedbackFingerprint = executionRecords
      .map(
        record =>
          `${record.training_session_id || ""}:` +
          `${record.status || ""}:${record.updated_at || ""}`
      )
      .join("|");

    const readinessFingerprint = readinessRecord
      ? `rd:${readinessRecord.updated_at || readinessRecord.id || ""}`
      : "";

    const activityFingerprint =
      createActivityFingerprint(activities) +
      "##" +
      feedbackFingerprint +
      "##" +
      readinessFingerprint;

    const cachedBriefing =
      await loadCachedBriefing(
        user.id,
        briefingDate
      );

    const forceRegenerate =
      req.body?.force === true;

    if (
      !forceRegenerate &&
      cachedBriefing &&
      cachedBriefing.activity_fingerprint ===
        activityFingerprint
    ) {
      return sendJson(res, 200, {
        briefing: cachedBriefing,
        cached: true
      });
    }

    const activityContext =
      calculateActivityContext(activities);

    const briefing =
      await generateBriefing({
        userId: user.id,
        profile,
        memories,
        activityContext,
        feedbackContext,
        readinessContext,
        briefingDate
      });

    const savedBriefing =
      await saveBriefing({
        userId: user.id,
        briefingDate,
        briefing,
        activityFingerprint,

        latestActivityId:
          activityContext.latestActivity?.id ||
          null
      });

    return sendJson(res, 200, {
      briefing:
        savedBriefing || {
          ...briefing,
          briefing_date: briefingDate
        },

      cached: false
    });
  } catch (error) {
    if (error instanceof AiBudgetError) return sendJson(res, error.status, aiBudgetBody());
    console.error(
      "Daily briefing API error:",
      error
    );

    return sendJson(res, 500, {
      error:
        error.message ||
        "Could not create the daily briefing."
    });
  }
}
