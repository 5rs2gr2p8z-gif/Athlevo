/*
 * Athlevo Coach Studio — shared configuration (pure, no I/O).
 *
 * Every threshold the attention system uses lives here with its default. Admins can override any
 * of them in Coach Studio → Settings (stored in coach_studio_settings); unknown keys and values
 * outside the allowed range are ignored, so a bad setting can never switch a safety rule off.
 */

// Tiers, prices and products come from js/offerCatalog.js, the single source of truth for offers.
// A tier is what coaching an athlete receives; the price they pay is recorded per enrollment and
// may be a legacy arrangement (an earlier price or a discontinued offer). The two are never mixed.
import "../../../js/offerCatalog.js";
export const OFFERS = globalThis.AthlevoOffers;

export const TIERS = Object.freeze(Object.fromEntries(OFFERS.tiers.map(t => [t.key, Object.freeze({
  key: t.key, label: t.name.replace(/^Athlevo /, ""), name: t.name, rank: t.rank,
  weeklyCents: t.prices.weekly ? t.prices.weekly.cents : null,
  monthlyCents: t.prices.monthly.cents, quarterlyCents: t.prices.quarterly.cents
})])));
export const TIER_KEYS = Object.keys(TIERS);

export const BILLING_PERIODS = Object.freeze({
  weekly: { key: "weekly", label: "Weekly", months: 12 / 52 },
  monthly: { key: "monthly", label: "Monthly", months: 1 },
  quarterly: { key: "quarterly", label: "Quarterly", months: 3 },
  other: { key: "other", label: "Other", months: null }
});

/** Legacy arrangements Coach Studio knows by name (from the catalog). Free text is also allowed. */
export const LEGACY_ARRANGEMENTS = Object.freeze(Object.fromEntries(OFFERS.legacy.map(l => [l.key, Object.freeze({
  key: l.key, tier: l.tier, label: l.name, note: l.note, cents: l.cents, period: l.period, discontinued: Boolean(l.discontinued)
})])));

/** Today's list price for a tier and period, or null (e.g. "other"). */
export function listPriceCents(tier, period) {
  const t = TIERS[tier];
  if (!t) return null;
  if (period === "weekly") return t.weeklyCents;
  if (period === "monthly") return t.monthlyCents;
  if (period === "quarterly") return t.quarterlyCents;
  return null;
}

/*
 * Public checkout products → coaching tier, used only to READ an existing payment as an inferred
 * enrollment. VIP Coaching (discontinued) is reported under Performance as a legacy arrangement.
 */
export const PRODUCT_TIER = Object.freeze(Object.fromEntries(OFFERS.productIds.map(id => [id, OFFERS.product(id).tier])));

export const RENEWAL_STATUSES = Object.freeze([
  "upcoming", "progress_review_completed", "renewal_discussed",
  "awaiting_payment", "renewed", "not_renewing", "paused"
]);
export const RENEWAL_STATUS_LABELS = Object.freeze({
  upcoming: "Upcoming",
  progress_review_completed: "Progress review completed",
  renewal_discussed: "Renewal discussed",
  awaiting_payment: "Awaiting payment",
  renewed: "Renewed",
  not_renewing: "Not renewing",
  paused: "Paused"
});

export const NON_RENEWAL_REASONS = Object.freeze({
  financial: "Financial constraints",
  injury: "Injury",
  schedule: "Schedule or work commitments",
  lack_of_progress: "Lack of perceived progress",
  dissatisfaction: "Dissatisfaction",
  goal_completed: "Completed race or goal",
  temporary_break: "Temporary break",
  other: "Other",
  not_provided: "Not provided"
});

export const CHECKIN_REASONS = Object.freeze({
  new_athlete: "New athlete",
  training_inconsistency: "Training inconsistency",
  fatigue: "Fatigue",
  discomfort: "Reported discomfort",
  schedule_challenges: "Work and scheduling challenges",
  race_preparation: "Race preparation",
  post_race_recovery: "Post-race recovery",
  personal_record: "Personal record",
  motivation: "Motivation challenges",
  renewal: "Upcoming renewal",
  routine: "Routine check-in",
  commitment: "Outstanding commitment",
  other: "Other"
});

export const CHECKIN_CHANNELS = Object.freeze({
  message: "Message", call: "Call", video: "Video call", in_person: "In person", other: "Other"
});

export const ONBOARDING_MILESTONES = Object.freeze([
  { key: "account_created", label: "Account created", auto: true },
  { key: "subscription_confirmed", label: "Subscription confirmed", auto: true },
  { key: "profile_completed", label: "Athlete profile completed", auto: true },
  { key: "goals_submitted", label: "Training goals submitted", auto: true },
  { key: "coach_assigned", label: "Coach assigned", auto: true },
  { key: "plan_delivered", label: "Training plan delivered", auto: true },
  { key: "welcome_completed", label: "Personal welcome completed", auto: false },
  { key: "first_workout_completed", label: "First scheduled workout completed", auto: true },
  { key: "feedback_reviewed", label: "Initial training feedback reviewed", auto: true },
  { key: "first_week_checkin", label: "First-week check-in completed", auto: true }
]);
export const ONBOARDING_KEYS = ONBOARDING_MILESTONES.map(m => m.key);

export const ACTION_STATUSES = Object.freeze(["open", "in_progress", "snoozed", "resolved"]);
export const ACTION_RESOLUTIONS = Object.freeze(["handled", "no_action_needed", "escalated", "duplicate"]);
export const PRIORITY_RANK = Object.freeze({ urgent: 0, high: 1, medium: 2, low: 3 });

/*
 * Thresholds. `min`/`max` bound what an admin can set.
 */
export const SETTING_DEFS = Object.freeze({
  pain_lookback_days: { default: 3, min: 1, max: 14, label: "Pain reports: look back (days)" },
  pain_urgent_severity: { default: 4, min: 1, max: 10, label: "Pain severity treated as urgent (1–10)" },
  missed_sessions_window_days: { default: 7, min: 3, max: 21, label: "Skipped sessions: window (days)" },
  missed_sessions_threshold: { default: 2, min: 1, max: 7, label: "Skipped sessions before an alert" },
  missing_reports_grace_days: { default: 2, min: 1, max: 7, label: "Days after a planned session before its report counts as missing" },
  missing_reports_threshold: { default: 2, min: 1, max: 7, label: "Missing reports before an alert" },
  fatigue_rpe_threshold: { default: 9, min: 6, max: 10, label: "RPE on an easy session treated as excessive fatigue" },
  fatigue_energy_threshold: { default: 3, min: 1, max: 5, label: "Readiness energy at or below this is low (1–10)" },
  unanswered_message_hours: { default: 24, min: 2, max: 120, label: "Unanswered athlete message after (hours)" },
  unreviewed_report_hours: { default: 48, min: 6, max: 168, label: "Unreviewed training report after (hours)" },
  checkin_days_plan: { default: 28, min: 7, max: 60, label: "Personal check-in cadence · Plan (days)" },
  checkin_days_guided: { default: 14, min: 3, max: 60, label: "Personal check-in cadence · Guided (days)" },
  checkin_days_coaching: { default: 7, min: 3, max: 60, label: "Personal check-in cadence · Coaching (days)" },
  checkin_days_performance: { default: 7, min: 3, max: 60, label: "Personal check-in cadence · Performance (days)" },
  renewal_window_days: { default: 14, min: 7, max: 30, label: "Renewal pipeline starts (days before expiry)" },
  recently_expired_days: { default: 14, min: 3, max: 60, label: "Recently expired window (days)" },
  quiet_days: { default: 7, min: 4, max: 30, label: "Nothing heard from an athlete with planned sessions (days)" },
  feedback_days: { default: 10, min: 3, max: 30, label: "Training without a personal word from the coach (days)" },
  trial_ending_days: { default: 3, min: 1, max: 7, label: "Trial ending alert (days before)" },
  onboarding_window_days: { default: 7, min: 3, max: 21, label: "Onboarding window (days)" },
  race_upcoming_days: { default: 14, min: 3, max: 42, label: "Upcoming race alert (days before)" },
  post_race_days: { default: 3, min: 1, max: 14, label: "Post-race check-in (days after)" },
  insufficient_data_days: { default: 14, min: 7, max: 60, label: "No data at all for this long → insufficient data" }
});

export function defaultSettings() {
  return Object.fromEntries(Object.entries(SETTING_DEFS).map(([k, d]) => [k, d.default]));
}

/** Validates one admin-supplied value; returns the integer or null when not allowed. */
export function validSettingValue(key, value) {
  const def = SETTING_DEFS[key];
  if (!def) return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < def.min || n > def.max) return null;
  return n;
}

/** Merges stored rows ({key, value}) over the defaults, ignoring anything invalid. */
export function resolveSettings(rows) {
  const out = defaultSettings();
  for (const row of Array.isArray(rows) ? rows : []) {
    const v = validSettingValue(row && row.key, row && row.value);
    if (v != null) out[row.key] = v;
  }
  return out;
}

export function checkinCadenceDays(settings, tier) {
  const s = settings || defaultSettings();
  if (tier === "performance") return s.checkin_days_performance;
  if (tier === "coaching") return s.checkin_days_coaching;
  if (tier === "guided") return s.checkin_days_guided;
  if (tier === "plan") return s.checkin_days_plan;
  return s.checkin_days_guided; // unknown: the middle commitment
}

/** Monthly recurring value of one enrollment, in centavos. Quarterly is spread over 3 months, weekly is 52 weeks over 12. */
export function monthlyRecurringCents(enrollment) {
  if (!enrollment) return null;
  const price = Number(enrollment.price_cents);
  if (!Number.isFinite(price) || price < 0) return null;
  if (enrollment.billing_period === "weekly") return Math.round(price * 52 / 12);
  if (enrollment.billing_period === "monthly") return Math.round(price);
  if (enrollment.billing_period === "quarterly") return Math.round(price / 3);
  // "other": spread over the plan's own length. A coaching month is 4 weeks, the last day counts,
  // and anything shorter than a week is not treated as recurring.
  const start = Date.parse(enrollment.period_start + "T00:00:00Z");
  const end = Date.parse(enrollment.period_end + "T00:00:00Z");
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  const days = Math.round((end - start) / 86400000) + 1;
  return days >= 7 ? Math.round(price * 28 / days) : null;
}

export const COACH_STUDIO_VERSION = "coach-studio-v1";
