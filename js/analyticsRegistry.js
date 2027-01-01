/*
 * ══════════════════════════════════════════════════════════════════════
 *  Athlevo — Analytics Event Registry  (the single canonical taxonomy)
 * ══════════════════════════════════════════════════════════════════════
 *
 *  ONE source of truth for every measurable moment in the beta funnel. Stable
 *  snake_case names, each with: whether it fires once (milestone) or may repeat
 *  (behavioural), and the ONLY categorical properties it may carry.
 *
 *  Privacy by construction: sanitizeProps() keeps ONLY an event's allowed keys
 *  and only short scalar values — so raw workout data, GPS, tokens, message
 *  text, emails, names, provider payloads, and free-form input can never reach
 *  analytics even if a caller passes them by mistake.
 *
 *  Dual-consumable: window.AthlevoAnalyticsRegistry in the browser, and
 *  module.exports for Node (server aggregation + tests).
 */
(function (root) {
  "use strict";

  var VERSION = "analytics-registry-v1";

  // event → { kind, props }.  kind: "milestone" (once/athlete) | "behavioural".
  var EVENTS = {
    // Retention engine (js/retention.js). Counts and switches only, never health or workout details.
    engagement_home_viewed:       { kind: "behavioural", props: ["streak", "coached", "on_break"] },
    engagement_push_opened:       { kind: "behavioural", props: ["kind"] },
    engagement_setting_changed:   { kind: "behavioural", props: ["messages", "reviews", "workout", "checkin", "milestones", "weekly"] },
    training_balance_opened:      { kind: "behavioural", props: ["has_phase"] },
    streak_opened:                { kind: "behavioural", props: ["streak"] },
    roadmap_opened:               { kind: "behavioural", props: ["phases"] },
    progress_review_opened:       { kind: "behavioural", props: [] },
    athlete_intro_opened:         { kind: "behavioural", props: ["has_assessment"] },
    athlete_intro_finished:       { kind: "behavioural", props: ["has_assessment"] },
    app_tour_started:             { kind: "behavioural", props: ["again"] },
    app_tour_practice:            { kind: "behavioural", props: ["sent"] },
    app_tour_finished:            { kind: "behavioural", props: ["step"] },
    app_tour_closed:              { kind: "behavioural", props: ["step"] },
    weekly_summary_opened:        { kind: "behavioural", props: ["planned", "completed"] },
    training_break_started:       { kind: "behavioural", props: ["days"] },
    training_break_ended:         { kind: "behavioural", props: [] },
    landing_viewed:               { kind: "behavioural", props: ["page_url", "page_path", "referrer", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "fbclid"] },
    ai_landing_viewed:            { kind: "behavioural", props: ["source", "path", "page_path", "referrer", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "fbclid", "initial_referrer", "acquisition_intent"] },
    ai_signup_viewed:             { kind: "behavioural", props: ["from", "diagnostic_completed", "path", "page_path", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "fbclid", "initial_referrer", "signup_surface", "browser_type", "traffic_source"] },
    payment_screen_viewed:        { kind: "behavioural", props: ["source", "price_php", "plan", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "fbclid", "initial_referrer"] },
    payment_completed:            { kind: "milestone",   props: ["provider", "plan_id", "price_php", "source", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "fbclid", "initial_referrer"] },
    signup_cta_clicked:           { kind: "behavioural", props: ["cta_text", "cta_location", "destination", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "fbclid"] },
    auth_screen_viewed:           { kind: "behavioural", props: ["entry_source", "previous_page", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "fbclid", "signup_surface", "browser_type", "traffic_source"] },
    paywall_viewed:               { kind: "behavioural", props: ["mode"] },
    paywall_trial_started:        { kind: "behavioural", props: ["period", "mode", "checkout"] },
    paywall_paid_started:         { kind: "behavioural", props: ["period", "mode"] },
    paywall_dismissed:            { kind: "behavioural", props: ["mode"] },
    google_signup_clicked:        { kind: "behavioural", props: ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "fbclid", "signup_surface", "browser_type", "traffic_source"] },
    email_signup_clicked:         { kind: "behavioural", props: ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "fbclid", "signup_surface", "browser_type", "traffic_source"] },
    login_clicked:                { kind: "behavioural", props: ["entry_source", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "fbclid"] },
    in_app_browser_signup_blocked:{ kind: "behavioural", props: ["browser", "intent", "source_surface"] },
    external_signup_link_copied:  { kind: "behavioural", props: ["browser", "intent", "source_surface"] },
    external_signup_continuation_viewed:{ kind: "behavioural", props: ["browser", "intent", "source_surface"] },
    // Cross-browser anonymous-diagnostic continuation handoff. Reuses the
    // existing browser/intent/source_surface taxonomy above — no new
    // enums invented. Never carries diagnostic answers or message text.
    external_handoff_created:  { kind: "behavioural", props: ["browser", "intent", "source_surface"] },
    external_handoff_restored: { kind: "behavioural", props: ["browser", "intent", "source_surface"] },
    external_handoff_failed:   { kind: "behavioural", props: ["browser", "intent", "source_surface", "failure_category"] },
    external_handoff_expired:  { kind: "behavioural", props: ["browser", "intent", "source_surface"] },
    registration_completed:      { kind: "milestone",   props: ["signup_method", "method", "source", "user_id", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "fbclid", "initial_referrer"] },
    onboarding_started:          { kind: "milestone",   props: ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "fbclid"] },
    data_connection_started:     { kind: "behavioural", props: ["provider", "source_surface", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "fbclid"] },
    provider_skipped:             { kind: "milestone",   props: ["source_surface"] },
    free_account_created:          { kind: "milestone",   props: ["auth_method", "source"] },
    onboarding_completed:         { kind: "milestone",   props: ["experience_level"] },
    data_connection_completed:    { kind: "milestone",   props: ["provider"] },
    first_value_viewed:           { kind: "milestone",   props: ["value_type", "source_surface", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "fbclid"] },
    activation_completed:         { kind: "milestone",   props: ["value_type", "source_surface", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "fbclid"] },
    signup_failed:                { kind: "behavioural", props: ["stage", "failure_category", "provider", "source_surface"] },
    onboarding_failed:            { kind: "behavioural", props: ["stage", "failure_category", "source_surface"] },
    data_connection_failed:       { kind: "behavioural", props: ["stage", "failure_category", "provider", "source_surface"] },
    activation_failed:            { kind: "behavioural", props: ["stage", "failure_category", "source_surface"] },
    free_limit_reached:           { kind: "behavioural", props: ["feature", "limit_period", "source"] },
    premium_feature_viewed:       { kind: "behavioural", props: ["feature", "surface"] },
    // "trigger" distinguishes WHY the upgrade path opened, for PostHog
    // funnel breakdown (see docs/acquisition-activation-analytics.md).
    // Reuses the existing feature/surface taxonomy — no new UI surfaces.
    upgrade_clicked:              { kind: "behavioural", props: ["feature", "surface", "trigger"] },
    upgrade_sheet_viewed:         { kind: "behavioural", props: ["feature", "surface", "access_tier", "trigger"] },
    checkout_started:             { kind: "behavioural", props: ["feature", "surface", "provider", "method", "price_php", "source", "trigger", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "fbclid", "initial_referrer"] },
    checkout_return_viewed:        { kind: "behavioural", props: ["outcome", "provider", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "fbclid", "initial_referrer"] },
    checkout_failed:              { kind: "behavioural", props: ["stage", "failure_category", "source_surface"] },
    subscription_activated:       { kind: "milestone",   props: ["source", "provider", "plan_id", "price_php"] },
    whop_pending_purchase_claimed:{ kind: "milestone",   props: ["source"] },
    whop_pending_purchase_claim_failed:{ kind: "behavioural", props: ["source", "reason"] },
    // AI-processing consent (App Store P0). "source" identifies which AI
    // surface triggered the prompt/block — never message text, health, or
    // workout data. consent_version tracks the disclosure copy version.
    ai_consent_prompt_shown:      { kind: "behavioural", props: ["source", "consent_version"] },
    ai_consent_granted:           { kind: "behavioural", props: ["source", "consent_version"] },
    ai_consent_declined:          { kind: "behavioural", props: ["source", "consent_version"] },
    ai_consent_withdrawn:         { kind: "behavioural", props: ["source", "consent_version"] },
    ai_consent_reenabled:         { kind: "behavioural", props: ["source", "consent_version"] },
    ai_request_blocked_no_consent:{ kind: "behavioural", props: ["source", "consent_version"] },
    // Athlevo Fuel (nutrition tracking V1). Categorical only — NEVER meal text,
    // photo contents, calories, macros, or notes. "source" is photo|manual|repeated.
    fuel_opened:                  { kind: "behavioural", props: ["source_surface"] },
    fuel_add_meal_started:        { kind: "behavioural", props: ["source_surface"] },
    fuel_photo_selected:          { kind: "behavioural", props: ["method"] },
    fuel_analysis_started:        { kind: "behavioural", props: [] },
    fuel_analysis_completed:      { kind: "behavioural", props: ["outcome"] },
    fuel_analysis_failed:         { kind: "behavioural", props: ["failure_category"] },
    fuel_estimate_edited:         { kind: "behavioural", props: ["edit_type"] },
    fuel_meal_logged:             { kind: "behavioural", props: ["source", "item_count_band"] },
    fuel_meal_edited:             { kind: "behavioural", props: [] },
    fuel_meal_deleted:            { kind: "behavioural", props: [] },
    fuel_meal_repeated:           { kind: "behavioural", props: [] },
    fuel_weekly_viewed:           { kind: "behavioural", props: [] },
    account_created:               { kind: "milestone",   props: ["method", "source"] },
    email_verified:                { kind: "milestone",   props: [] },
    athlete_onboarding_started:    { kind: "milestone",   props: [] },
    athlete_onboarding_completed:  { kind: "milestone",   props: ["experience_level"] },
    wearable_setup_started:        { kind: "milestone",   props: ["provider_type"] },
    sync_account_step_viewed:      { kind: "behavioural", props: [] },
    wearable_provider_step_viewed: { kind: "behavioural", props: ["provider_type"] },
    wearable_connection_succeeded: { kind: "milestone",   props: ["provider_type"] },
    wearable_connection_failed:    { kind: "behavioural", props: ["provider_type", "failure_category"] },
    first_sync_started:            { kind: "milestone",   props: ["provider_type"] },
    first_activity_imported:       { kind: "milestone",   props: ["activity_type", "activity_count_bucket"] },
    activity_imported:             { kind: "behavioural", props: ["activity_type"] },
    // Multi-sport classification taxonomy. Categorical only — never distance,
    // power, HR, titles, athlete ids, or raw payloads.
    activity_classified:           { kind: "behavioural", props: ["canonical_sport", "provider", "classification_source", "mapping_status"] },
    activity_type_unmapped:        { kind: "behavioural", props: ["provider", "classification_source", "mapping_status"] },
    sport_filter_viewed:           { kind: "behavioural", props: ["canonical_sport"] },
    // Coach dashboard taxonomy. Categorical only — never athlete name, email,
    // UUID, workout titles, pain notes, readiness values, distance, or power.
    coach_dashboard_viewed:        { kind: "behavioural", props: ["dashboard_surface", "roster_size_band"] },
    coach_roster_athlete_opened:   { kind: "behavioural", props: ["dashboard_surface", "athlete_sport"] },
    coach_attention_item_viewed:   { kind: "behavioural", props: ["attention_reason", "attention_severity", "athlete_sport"] },
    coach_attention_item_reviewed: { kind: "behavioural", props: ["attention_reason", "attention_severity", "athlete_sport"] },
    // Coach Mode events (Phase 15 — categorical only, never name/email/UUID)
    coach_mode_resolved:           { kind: "behavioural", props: ["coach_mode"] },
    coach_today_viewed:            { kind: "behavioural", props: ["coach_mode", "source_surface", "roster_size_band"] },
    coach_today_attention_opened:  { kind: "behavioural", props: ["coach_mode", "source_surface", "attention_reason", "attention_severity"] },
    coach_today_athlete_opened:    { kind: "behavioural", props: ["coach_mode", "source_surface"] },
    coach_tab_viewed:              { kind: "behavioural", props: ["coach_mode", "source_surface", "tab_name"] },
    coach_train_viewed:            { kind: "behavioural", props: ["coach_mode", "source_surface", "tab_name"] },
    coach_trends_viewed:           { kind: "behavioural", props: ["coach_mode", "source_surface", "tab_name"] },
    coach_you_viewed:              { kind: "behavioural", props: ["coach_mode", "source_surface", "tab_name"] },
    // Onboarding role choice & coach application events (categorical only —
    // never name, email, UUID, coaching brand, sports arrays, or free text)
    onboarding_role_choice_viewed: { kind: "behavioural", props: ["source_surface"] },
    onboarding_role_selected:      { kind: "behavioural", props: ["selected_role", "source_surface"] },
    coach_application_started:     { kind: "milestone",   props: ["source_surface"] },
    coach_application_submitted:   { kind: "milestone",   props: ["application_status", "source_surface"] },
    // Workspace switcher events (categorical only — never name/email/UUID)
    workspace_switcher_viewed:     { kind: "behavioural", props: ["source_surface"] },
    workspace_switched:            { kind: "behavioural", props: ["from_workspace", "to_workspace", "source_surface"] },
    // Managed athlete mode taxonomy. Categorical only — never coach email,
    // athlete UUID, workout content, pain/injury notes, or provider payloads.
    athlete_coaching_mode_resolved: { kind: "behavioural", props: ["coaching_mode"] },
    assigned_coach_viewed:          { kind: "behavioural", props: [] },
    coach_managed_plan_viewed:      { kind: "behavioural", props: [] },
    coach_adjustment_requested:     { kind: "behavioural", props: ["request_type"] },
    managed_coach_tab_viewed:       { kind: "behavioural", props: [] },
    first_workout_analysis_viewed: { kind: "milestone",   props: ["workout_type"] },
    plan_generation_started:       { kind: "behavioural", props: ["plan_goal_type"] },
    first_plan_generated:          { kind: "milestone",   props: ["plan_goal_type", "user_id", "goal_distance", "plan_start_date"] },
    // Free → Pro conversion moment: shown once, immediately after the
    // free athlete's first plan is generated (never before value). See
    // js/planSetup.js showSuccess(). Never fires for a paid_active athlete.
    free_plan_aha_seen:            { kind: "milestone",   props: ["surface"] },
    plan_generation_failed:        { kind: "behavioural", props: ["stage", "failure_category", "source_surface"] },
    // Phase 1 local training reminders (categorical only — never workout
    // text, race details, health metrics, email, device token, or any
    // user-entered text). "platform" is android|ios|web; "trigger" is the
    // UI/lifecycle source (e.g. first_plan_generated, settings, plan_change,
    // logout, account_deletion, account_switch).
    notification_soft_prompt_viewed:   { kind: "milestone",   props: ["notification_type", "platform", "trigger"] },
    notification_permission_requested: { kind: "behavioural", props: ["notification_type", "platform", "trigger"] },
    notification_soft_prompt_enable_clicked: { kind: "behavioural", props: ["notification_type", "platform", "trigger"] },
    notification_soft_prompt_dismissed:      { kind: "behavioural", props: ["notification_type", "platform", "trigger"] },
    notification_permission_granted:   { kind: "milestone",   props: ["notification_type", "platform", "trigger"] },
    notification_permission_denied:    { kind: "milestone",   props: ["notification_type", "platform", "trigger"] },
    notification_reminder_scheduled:   { kind: "behavioural", props: ["notification_type", "platform", "trigger"] },
    notification_reminder_cancelled:   { kind: "behavioural", props: ["notification_type", "platform", "trigger"] },
    notification_opened:               { kind: "behavioural", props: ["notification_type", "platform"] },
    notification_setting_changed:      { kind: "behavioural", props: ["notification_type", "platform", "trigger"] },
    coach_opened:                  { kind: "behavioural", props: ["screen_name"] },
    first_coach_message_sent:      { kind: "milestone",   props: [] },
    coach_message_submitted:       { kind: "behavioural", props: ["access_tier", "source_surface"] },
    coach_message_completed:       { kind: "behavioural", props: ["access_tier", "source_surface"] },
    coach_weekly_limit_reached:    { kind: "behavioural", props: ["access_tier", "source_surface"] },
    coach_request_failed:          { kind: "behavioural", props: ["access_tier", "failure_category", "source_surface"] },
    // Coach-advice-to-plan loop (STEP: connect coach advice to weekly
    // plan). "source" is "coach" or "calendar"; never message text or
    // raw athlete context.
    plan_action_shown:             { kind: "behavioural", props: ["source", "authenticated", "tier", "had_existing_plan"] },
    plan_action_clicked:           { kind: "behavioural", props: ["source", "authenticated", "tier", "had_existing_plan"] },
    plan_generation_completed:     { kind: "behavioural", props: ["source", "authenticated", "tier", "had_existing_plan", "week_offset"] },
    calendar_empty_plan_clicked:   { kind: "behavioural", props: ["source", "authenticated", "tier"] },
    adaptive_plan_reviewed:        { kind: "behavioural", props: [] },
    adaptive_plan_applied:         { kind: "behavioural", props: ["change_count_bucket"] },
    readiness_prompt_shown:        { kind: "behavioural", props: ["source"] },
    readiness_prompt_dismissed:    { kind: "behavioural", props: ["source"] },
    readiness_check_completed:     { kind: "behavioural", props: ["source", "completion_status"] },
    app_returned:                   { kind: "behavioural", props: [] },
    app_session_started:           { kind: "behavioural", props: ["source"] },
    primary_tab_viewed:            { kind: "behavioural", props: ["screen_name"] },
    // Pre-signup diagnostic events (categorical only — never injury
    // free text, pain descriptions, or medical details)
    diagnostic_viewed:             { kind: "behavioural", props: ["path", "page_path", "acquisition_intent"] },
    diagnostic_started:            { kind: "milestone",   props: ["first_input_type", "acquisition_source", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "fbclid", "initial_referrer", "acquisition_intent"] },
    diagnostic_resumed:            { kind: "behavioural", props: ["state"] },
    diagnostic_question_answered:  { kind: "behavioural", props: ["question_key", "questions_completed"] },
    diagnostic_step_completed:     { kind: "behavioural", props: ["step", "question_id", "answer_type", "answer_id", "diagnostic_stage", "acquisition_intent"] },
    diagnostic_insight_shown:      { kind: "behavioural", props: ["question_key"] },
    diagnostic_completed:          { kind: "milestone",   props: ["questions_answered", "primary_limiter", "recommended_product", "feasibility_rating", "injury_reported", "goal_distance", "training_status", "weekly_mileage", "has_race", "diagnostic_version", "acquisition_intent"] },
    diagnostic_result_viewed:      { kind: "behavioural", props: ["primary_limiter", "recommended_product", "feasibility_rating", "injury_reported"] },
    product_recommended:           { kind: "behavioural", props: ["recommended_product", "feasibility_rating"] },
    alternative_products_viewed:  { kind: "behavioural", props: ["recommended_product"] },
    product_selected:              { kind: "behavioural", props: ["recommended_product", "selected_product"] },
    diagnostic_signup_tapped:      { kind: "behavioural", props: ["recommended_product", "feasibility_rating"] },
    diagnostic_import_started:     { kind: "behavioural", props: [] },
    diagnostic_import_completed:   { kind: "milestone",   props: ["questions_answered", "primary_limiter", "recommended_product", "feasibility_rating", "injury_reported"] },
    diagnostic_import_failed:      { kind: "behavioural", props: ["stage", "failure_category"] },
    diagnostic_ai_fallback_used:   { kind: "behavioural", props: ["question_key"] },
    diagnostic_buyer_intent_detected: { kind: "behavioural", props: ["buyer_intent"] },
    diagnostic_pricing_asked:      { kind: "behavioural", props: [] },
    diagnostic_start_recommended:  { kind: "behavioural", props: ["buyer_intent"] },
    diagnostic_value_demonstrated: { kind: "behavioural", props: ["buyer_intent"] },
    diagnostic_payment_options_shown: { kind: "behavioural", props: ["surface"] },
    diagnostic_checkout_method_selected: { kind: "behavioural", props: ["surface", "checkout_method"] },
    diagnostic_social_proof_viewed: { kind: "behavioural", props: [] },
    signup_started:                { kind: "behavioural", props: ["source_surface"] },
    auth_method_attempted:         { kind: "behavioural", props: ["method", "source_surface", "acquisition_intent"] },
    // Today card — completed activity viewed and analyse CTA tapped.
    // Categorical only — never activity title, distance, HR, or athlete id.
    today_completed_activity_viewed: { kind: "behavioural", props: ["source_surface", "canonical_sport", "has_matched_plan"] },
    today_activity_analyze_tapped:   { kind: "behavioural", props: ["source_surface", "canonical_sport", "has_matched_plan"] }
  };

  // Legacy names still emitted by older call sites → the canonical event they
  // mean. track() records the canonical name so there is only ever ONE name
  // per action, while old instrumentation keeps working unchanged.
  var ALIASES = {
    signup_completed:     "free_account_created",
    profile_completed:    "onboarding_completed",
    connect_step_viewed:  "wearable_setup_started",
    intervals_connected:  "data_connection_completed",
    checkout_opened:      "checkout_started",
    paid_subscription_activated: "subscription_activated",
    coach_upgrade_sheet_viewed: "upgrade_sheet_viewed",
    initial_sync_started: "first_sync_started",
    initial_sync_completed:"first_activity_imported",
    activities_detected:  "first_sync_started",
    dashboard_opened:     "app_session_started",
    sync_failed:          "wearable_connection_failed"
  };

  // Keys that must NEVER be recorded, even if allow-listed by mistake elsewhere.
  var PROHIBITED_KEYS = /(email|name|token|secret|message|content|text|note|gps|lat|lng|lon|coord|address|phone|payload|raw|workout|injury|pain|dob|birth|password)/i;
  var APPROVED_NAMED_KEYS = { cta_text: true, utm_content: true, injury_reported: true };
  var APPROVED_CTA_TEXT = { "Build My Training Plan": true, "Start Training": true };
  var APPROVED_HANDOFF_VALUES = {
    browser: { facebook: true, instagram: true },
    intent: { signup: true, login: true },
    source_surface: {
      landing: true, auth: true, coach: true, onboarding: true,
      provider_connection: true, plan_generation: true, train: true,
      today: true, trends: true, upgrade_sheet: true,
      diagnostic: true, diagnostic_paywall: true, ai_signup: true
    },
    first_input_type: { chip: true, text: true },
    acquisition_intent: { first10k: true, general: true, sub2hm: true, marathon: true },
    answer_type: { chip: true, text: true, skip: true, autofill: true },
    diagnostic_stage: { goal: true, capacity: true, training: true, limiter: true, safety: true },
    from: { ai_diagnostic: true },
    method: { email: true, google: true, apple: true, card: true, local: true },
    access_tier: {
      free: true,
      paid_active: true,
      paid_inactive: true,
      unknown: true
    },
    provider: {
      google: true, email: true, strava: true, intervals: true, whop: true, paymongo: true,
      garmin: true, coros: true, polar: true, apple: true, suunto: true,
      other: true
    },
    stage: {
      auth_start: true, registration: true, session_restore: true,
      profile_load: true, profile_save: true, provider_authorization: true,
      provider_callback: true, provider_sync: true, plan_generation: true,
      first_value: true, checkout_open: true, webhook: true
    },
    failure_category: {
      auth: true, browser: true, cancelled: true, configuration: true,
      conflict: true, existing_account: true, invalid_state: true,
      network: true, not_connected: true, permission: true,
      popup_blocked: true, provider: true, rate_limit: true, server: true,
      session: true, timeout: true, unavailable: true, validation: true,
      unknown: true
    },
    value_type: { training_plan: true },
    coaching_mode: { self_guided: true, human_coached: true },
    request_type: { adjustment: true, unable_to_complete: true, move: true, feedback: true, availability: true },
    selected_role: { athlete: true, coach: true },
    application_status: { pending: true },
    outcome: { unpaid: true, activating: true, paid: true },
    signup_surface: { web: true, android: true, ios: true },
    browser_type: { standard: true, meta_in_app: true },
    traffic_source: { paid_social: true, organic: true, unknown: true },
    // Free -> Pro conversion trigger taxonomy (revenue-funnel breakdown).
    trigger: {
      first_plan: true, coach_limit: true, plan_limit: true,
      settings: true, pricing_direct: true
    }
  };

  function canonicalName(name) {
    if (ALIASES[name]) return ALIASES[name];
    return name;
  }
  function isKnown(name) { return Object.prototype.hasOwnProperty.call(EVENTS, canonicalName(name)); }
  function def(name) { return EVENTS[canonicalName(name)] || null; }
  function isMilestone(name) { var d = def(name); return !!d && d.kind === "milestone"; }
  function kindOf(name) { var d = def(name); return d ? d.kind : "behavioural"; }

  // Keep ONLY the event's allowed keys, and only short scalar values. Anything
  // else — objects, long strings (free text), prohibited keys — is dropped.
  function sanitizeProps(name, props) {
    var d = def(name);
    if (!d || !props || typeof props !== "object") return null;
    var out = {}, kept = 0;
    d.props.forEach(function (key) {
      if (PROHIBITED_KEYS.test(key) && !APPROVED_NAMED_KEYS[key]) return;
      var v = props[key];
      if (v == null) return;
      var tv = typeof v;
      if (tv === "number" || tv === "boolean") { out[key] = v; kept++; return; }
      if (key === "cta_text" && !APPROVED_CTA_TEXT[String(v).trim()]) return;
      if (APPROVED_HANDOFF_VALUES[key] &&
          !APPROVED_HANDOFF_VALUES[key][String(v).trim()]) return;
      var max = /^(page_url|referrer|fbclid|initial_referrer)$/.test(key) ? 500 :
        (/^(page_path|previous_page|destination|path)$/.test(key) ? 200 : 80);
      if (tv === "string" && v.length > 0 && v.length <= max && !/\s{2,}/.test(v)) { out[key] = v; kept++; }
    });
    return kept ? out : null;
  }

  var api = {
    VERSION: VERSION, EVENTS: EVENTS, ALIASES: ALIASES,
    names: function () { return Object.keys(EVENTS); },
    canonicalName: canonicalName, isKnown: isKnown, isMilestone: isMilestone,
    kindOf: kindOf, sanitizeProps: sanitizeProps, PROHIBITED_KEYS: PROHIBITED_KEYS
  };
  if (root) root.AthlevoAnalyticsRegistry = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
