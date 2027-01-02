/*
 * Athlete Assessment Report — API actions. Mounted by api/providers/index.js (one serverless function).
 *
 *   GET   coaching_assessment               coach: overview for one athlete (consultation, draft, versions, score preview)
 *   POST  coaching_assessment_consultation  coach: save the consultation
 *   POST  coaching_assessment_generate      coach: build a draft again, with AI text where the athlete allows it
 *   PATCH coaching_assessment_draft         coach: edit the draft / review sections / set engine fields
 *   POST  coaching_assessment_publish       coach: freeze the draft as the next version
 *   GET   athlete_assessment                athlete: their own PUBLISHED reports (sanitized)
 *
 * prepare({ athleteId, coachId }) writes the FIRST draft by itself once onboarding is finished (lib/server/intakeAssessment.js,
 * no AI). Coach Studio calls it. It never replaces a draft, never follows a published report, and never publishes.
 *
 * Access: an ACTIVE assignment (read for viewing, read_write for changes) or an admin assessing their own account.
 * All database access uses the service role through the injected helpers; the browser has no table access.
 */
import { personalCoach } from "./personalCoach.js";
import {
  CONSULTATION_FIELDS, MAX_GENERATIONS_PER_DAY, sanitizeConsultationInput, missingConsultation, buildEvidence,
  buildDraft, emptyContentFrom, emptyEngine, validateAiOutput, applyAiToDraft, applyDraftEdits, publishBlockers,
  computeProgress, coachView, athleteView, ASSESSMENT_SCHEMA_VERSION, AI_PROMPT_VERSION
} from "./assessmentReport.js";
import { requestAssessmentDraft } from "./assessmentAi.js";
import { buildIntro } from "./athleteIntro.js";
import { intakeOf, applyIntake } from "./intakeAssessment.js";
import { paidForCoaching, PAYMENT_FIRST } from "./coachingPaid.js";

const SETUP_MESSAGE = "Assessments need the database update (Package G). Ask for it to be applied first.";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const enc = v => encodeURIComponent(String(v));

function manilaToday(now = new Date()) {
  return new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 10);
}

export function makeAssessmentHandler(deps) {
  const { sbRead, sbWrite, sendJson, bearer, getUser, loadProfile, loadAssignments, canAccess, canManage, isAdminProfile, canUseCoachWorkspace } = deps;
  const getKey = deps.getAiKey || (() => process.env.OPENAI_API_KEY || "");
  const aiConsent = deps.requireAiConsent || (async () => ({ allowed: false, reason: "unavailable" }));
  const fetchAi = deps.fetchImpl;
  const engineInput = deps.loadEngineInput || null; // the training engine's own reading of the athlete
  const nowFn = deps.now || (() => new Date());

  async function authUser(request, response) {
    const tok = bearer(request);
    if (!tok) { sendJson(response, 401, { error: "Authentication is required." }); return null; }
    const user = await getUser(tok);
    if (!user || !user.id) { sendJson(response, 401, { error: "Your session is invalid or expired." }); return null; }
    return user;
  }

  /* Coach or admin. Returns { user, profile, athleteId, write } or null (response already sent). */
  async function authCoach(request, response, athleteId, needWrite) {
    const user = await authUser(request, response);
    if (!user) return null;
    const profile = await loadProfile(user.id);
    if (!canUseCoachWorkspace(profile)) { sendJson(response, 403, { error: "Coach access is required." }); return null; }
    if (!athleteId || !UUID.test(String(athleteId))) { sendJson(response, 400, { error: "athlete_id is required." }); return null; }
    const own = String(athleteId) === String(user.id);
    if (own && isAdminProfile(profile)) return { user, profile, athleteId: String(athleteId), self: true };
    const assignments = await loadAssignments(user.id);
    if (!canAccess(assignments, user.id, athleteId)) { sendJson(response, 403, { error: "You are not assigned to this athlete." }); return null; }
    if (needWrite && !canManage(assignments, user.id, athleteId)) { sendJson(response, 403, { error: "Your assignment does not allow changes for this athlete." }); return null; }
    return { user, profile, athleteId: String(athleteId), self: false };
  }

  async function schemaReady() {
    const a = await sbRead("athlete_assessments?select=id&limit=1");
    const b = await sbRead("athlete_consultations?select=id&limit=1");
    return a.ok && b.ok;
  }

  async function latestConsultation(athleteId) {
    const r = await sbRead(`athlete_consultations?athlete_id=eq.${enc(athleteId)}&select=*&order=updated_at.desc&limit=1`);
    return r.ok ? r.rows[0] || null : null;
  }

  async function loadInputs(athleteId, consultationRow) {
    const [profile, acts, races, scores] = await Promise.all([
      sbRead(`profiles?id=eq.${enc(athleteId)}&select=*&limit=1`),
      sbRead(`activities?user_id=eq.${enc(athleteId)}&select=source,external_activity_id,sport_type,activity_type,name,trainer,distance_meters,moving_time_seconds,average_heartrate,start_date&order=start_date.asc&limit=5000`),
      sbRead(`race_results?user_id=eq.${enc(athleteId)}&select=id,race_type,race_date,distance_meters,duration_seconds,source&limit=50`),
      sbRead(`athlevo_score_history?user_id=eq.${enc(athleteId)}&select=score_date,overall_score,component_scores,component_statuses,data_coverage,model_version,change_from_previous&order=score_date.desc&limit=400`)
    ]);
    return {
      ok: profile.ok && acts.ok && races.ok && scores.ok,
      profile: profile.rows[0] || {},
      activities: acts.rows, raceResults: races.rows, scoreRows: scores.rows,
      consultation: consultationRow ? { answers: consultationRow.answers || {}, free_notes: consultationRow.free_notes || null, consulted_at: consultationRow.consulted_at } : null
    };
  }

  async function versions(athleteId) {
    const r = await sbRead(`athlete_assessments?athlete_id=eq.${enc(athleteId)}&status=eq.published&select=id,version_no,is_baseline,published_at&order=version_no.desc&limit=50`);
    return r.ok ? r.rows : [];
  }

  async function draftRow(athleteId) {
    const r = await sbRead(`athlete_assessments?athlete_id=eq.${enc(athleteId)}&status=eq.draft&select=*&limit=1`);
    return r.ok ? r.rows[0] || null : null;
  }

  async function generationsToday(athleteId, today) {
    const r = await sbRead(`athlete_assessments?athlete_id=eq.${enc(athleteId)}&gen_day=eq.${enc(today)}&select=gen_count`);
    return r.ok ? r.rows.reduce((s, x) => s + (Number(x.gen_count) || 0), 0) : 0;
  }

  /** The sign-up answers and recent runs, read by the training engine. Null when they cannot be read: then the draft has facts only. */
  async function addIntake(athleteId, today, evidence, draft, engine) {
    const input = engineInput ? await engineInput(athleteId, today, {}).catch(() => null) : null;
    if (!input) return false;
    evidence.intake = intakeOf({ input, evidence });
    applyIntake({ draft, engine, evidence, intake: evidence.intake, profile: input.profile });
    return true;
  }

  /* ───────────────────────── the first draft, by itself ────────────── */
  async function prepare({ athleteId, coachId }) {
    if (!UUID.test(String(athleteId || ""))) return { created: false, reason: "athlete" };
    const any = await sbRead(`athlete_assessments?athlete_id=eq.${enc(athleteId)}&select=id&limit=1`);
    if (!any.ok) return { created: false, reason: "unread" };
    if (any.rows.length) return { created: false, reason: "exists" };
    if (await paidForCoaching(sbRead, athleteId) !== true) return { created: false, reason: "unpaid" };
    const consultation = await latestConsultation(athleteId), inputs = await loadInputs(athleteId, consultation);
    if (!inputs.ok) return { created: false, reason: "unread" };
    if (inputs.profile.onboarding_complete !== true) return { created: false, reason: "onboarding" };
    const today = manilaToday(nowFn()), evidence = buildEvidence({ ...inputs, now: nowFn() }), draft = buildDraft(evidence), engine = emptyEngine();
    if (!(await addIntake(athleteId, today, evidence, draft, engine))) return { created: false, reason: "unread" };
    // The one-draft index makes a second request at the same moment fail here, so there is never a duplicate.
    const saved = await sbWrite("athlete_assessments", "POST", {
      athlete_id: athleteId, coach_id: coachId || null, consultation_id: consultation ? consultation.id : null, status: "draft", schema_version: ASSESSMENT_SCHEMA_VERSION,
      evidence, content: emptyContentFrom(draft), engine, generation: { mode: "intake", ai_used: false, model: null, prompt_version: null, notices: [], rejected: [] },
      progress: null, gen_day: today, gen_count: 0, updated_at: nowFn().toISOString()
    });
    return saved.ok && saved.rows[0] ? { created: true, row: { id: saved.rows[0].id, athlete_id: athleteId, status: "draft", created_at: saved.rows[0].created_at } } : { created: false, reason: "save" };
  }

  /* ───────────────────────── coach: overview ───────────────────────── */
  async function overview(request, response) {
    if (request.method !== "GET") return sendJson(response, 405, { error: "Method not allowed." });
    const athleteId = request.query && request.query.athlete_id;
    const ctx = await authCoach(request, response, athleteId, false);
    if (!ctx) return;
    if (!(await schemaReady())) return sendJson(response, 200, { setup_needed: true, message: SETUP_MESSAGE });
    const today = manilaToday(nowFn());
    const [consultation, draft, published, used, athleteProfile, scores, consent] = await Promise.all([
      latestConsultation(ctx.athleteId), draftRow(ctx.athleteId), versions(ctx.athleteId), generationsToday(ctx.athleteId, today),
      sbRead(`profiles?id=eq.${enc(ctx.athleteId)}&select=full_name,onboarding_complete&limit=1`),
      sbRead(`athlevo_score_history?user_id=eq.${enc(ctx.athleteId)}&select=score_date,overall_score&order=score_date.desc&limit=30`),
      aiConsent(ctx.athleteId, "assessment")
    ]);
    const rows = scores.ok ? scores.rows : [];
    const valid = rows.find(r => r.overall_score != null) || null;
    const answers = consultation ? consultation.answers || {} : {};
    return sendJson(response, 200, {
      athlete_name: (athleteProfile.rows[0] && athleteProfile.rows[0].full_name) || "Athlete",
      self: ctx.self,
      can_write: true,
      onboarding_complete: Boolean(athleteProfile.rows[0] && athleteProfile.rows[0].onboarding_complete === true),
      fields: CONSULTATION_FIELDS,
      consultation: consultation ? { id: consultation.id, consulted_at: consultation.consulted_at, answers, free_notes: consultation.free_notes || "", updated_at: consultation.updated_at } : null,
      missing: missingConsultation(answers),
      draft: coachView(draft),
      published,
      score_preview: valid ? { status: "valid", overall: valid.overall_score, snapshot_date: String(valid.score_date).slice(0, 10) } : { status: rows.length ? "building" : "unavailable" },
      ai: { configured: Boolean(getKey()), athlete_consent: Boolean(consent && consent.allowed) },
      generations_today: used, generations_max: MAX_GENERATIONS_PER_DAY,
      today
    });
  }

  /* ───────────────────────── coach: consultation ───────────────────── */
  async function saveConsultation(request, response) {
    if (request.method !== "POST") return sendJson(response, 405, { error: "Method not allowed." });
    const body = request.body || {};
    const ctx = await authCoach(request, response, body.athlete_id, true);
    if (!ctx) return;
    if (!(await schemaReady())) return sendJson(response, 503, { error: SETUP_MESSAGE });
    const clean = sanitizeConsultationInput(body);
    const existing = await latestConsultation(ctx.athleteId);
    const row = {
      athlete_id: ctx.athleteId, coach_id: ctx.user.id, schema_version: 1, answers: clean.answers, free_notes: clean.free_notes,
      consulted_at: clean.consulted_at || (existing && existing.consulted_at) || manilaToday(nowFn()), updated_at: nowFn().toISOString()
    };
    const saved = existing
      ? await sbWrite(`athlete_consultations?id=eq.${enc(existing.id)}`, "PATCH", row)
      : await sbWrite("athlete_consultations", "POST", row);
    if (!saved.ok || !saved.rows[0]) return sendJson(response, 503, { error: "The consultation could not be saved. Please try again." });
    const c = saved.rows[0];
    return sendJson(response, 200, {
      consultation: { id: c.id, consulted_at: c.consulted_at, answers: c.answers || {}, free_notes: c.free_notes || "", updated_at: c.updated_at },
      missing: missingConsultation(c.answers || {})
    });
  }

  /* ───────────────────────── coach: generate ───────────────────────── */
  async function generate(request, response) {
    if (request.method !== "POST") return sendJson(response, 405, { error: "Method not allowed." });
    const body = request.body || {};
    const ctx = await authCoach(request, response, body.athlete_id, true);
    if (!ctx) return;
    if (!(await schemaReady())) return sendJson(response, 503, { error: SETUP_MESSAGE });
    const paid = ctx.self ? true : await paidForCoaching(sbRead, ctx.athleteId);
    if (paid === null) return sendJson(response, 503, { error: "Their payment could not be checked, so nothing was prepared. Please try again." });
    if (!paid) return sendJson(response, 409, { code: "payment_required", error: PAYMENT_FIRST });
    const consultation = await latestConsultation(ctx.athleteId);
    const asked = consultation ? null : await sbRead(`profiles?id=eq.${enc(ctx.athleteId)}&select=onboarding_complete&limit=1`);
    if (!consultation && !(asked.ok && asked.rows[0] && asked.rows[0].onboarding_complete === true)) return sendJson(response, 409, { code: "consultation_required", error: "They have not finished onboarding. Record the consultation first. Fields you leave blank stay Unavailable in the report." });

    const today = manilaToday(nowFn());
    const used = await generationsToday(ctx.athleteId, today);
    if (used >= MAX_GENERATIONS_PER_DAY) return sendJson(response, 429, { error: `This athlete has reached ${MAX_GENERATIONS_PER_DAY} generations today. Edit the draft, or try again tomorrow.` });
    const existing = await draftRow(ctx.athleteId);
    if (existing && body.confirm_replace !== true) {
      return sendJson(response, 409, { needs_confirm: true, error: "A draft already exists. Generating again replaces it, including your edits." });
    }

    const inputs = await loadInputs(ctx.athleteId, consultation);
    if (!inputs.ok) return sendJson(response, 503, { error: "The athlete's data could not be read. Please try again." });
    const evidence = buildEvidence({ ...inputs, now: nowFn() });
    const draft = buildDraft(evidence);
    let engine = emptyEngine();
    const generation = { mode: "deterministic", ai_used: false, model: null, prompt_version: AI_PROMPT_VERSION, notices: [], rejected: [] };

    const key = getKey();
    const wantAi = body.use_ai !== false;
    if (!wantAi) generation.notices.push("AI was turned off for this draft. Only measured and estimated facts and your consultation are included.");
    else if (!key) generation.notices.push("AI is not configured on this server. The draft has measured and estimated facts only; write the strategy yourself.");
    else {
      const consent = await aiConsent(ctx.athleteId, "assessment");
      if (!consent || !consent.allowed) generation.notices.push("This athlete has not turned on AI features, so no AI text was drafted. Write the strategy yourself.");
      else {
        try {
          const ai = await requestAssessmentDraft(evidence, { apiKey: key, fetchImpl: fetchAi });
          const checked = validateAiOutput(ai.raw, evidence);
          if (checked.error) generation.notices.push("The AI answer could not be used. The draft has measured and estimated facts only.");
          else {
            engine = applyAiToDraft(draft, checked);
            generation.mode = "ai"; generation.ai_used = true; generation.model = ai.model; generation.rejected = checked.rejected;
            if (checked.rejected.length) generation.notices.push(`${checked.rejected.length} AI statement${checked.rejected.length === 1 ? " was" : "s were"} removed because they used numbers or claims the evidence does not support.`);
          }
        } catch (error) {
          generation.notices.push("The AI draft could not be created right now. The draft has measured and estimated facts only.");
        }
      }
    }
    await addIntake(ctx.athleteId, today, evidence, draft, engine);
    if (evidence.score.stale) generation.notices.push(`The Athlevo Score snapshot is ${evidence.score.age_days} days old. Ask the athlete to open the app so it refreshes, then generate again.`);
    if (evidence.score.status === "unavailable") generation.notices.push("There is no Athlevo Score snapshot yet.");

    const prevCount = existing && existing.gen_day === today ? Number(existing.gen_count) || 0 : 0;
    const row = {
      athlete_id: ctx.athleteId, coach_id: ctx.user.id, consultation_id: consultation ? consultation.id : null, status: "draft", schema_version: ASSESSMENT_SCHEMA_VERSION,
      evidence, content: emptyContentFrom(draft), engine, generation, progress: null,
      gen_day: today, gen_count: prevCount + 1, updated_at: nowFn().toISOString()
    };
    const saved = existing
      ? await sbWrite(`athlete_assessments?id=eq.${enc(existing.id)}&status=eq.draft`, "PATCH", row)
      : await sbWrite("athlete_assessments", "POST", row);
    if (!saved.ok || !saved.rows[0]) return sendJson(response, 503, { error: "The draft could not be saved. Please try again." });
    return sendJson(response, 200, { draft: coachView(saved.rows[0]), generations_today: used + 1, generations_max: MAX_GENERATIONS_PER_DAY });
  }

  /* ───────────────────────── coach: edit draft ─────────────────────── */
  async function editDraft(request, response) {
    if (request.method !== "PATCH") return sendJson(response, 405, { error: "Method not allowed." });
    const body = request.body || {};
    const ctx = await authCoach(request, response, body.athlete_id, true);
    if (!ctx) return;
    const row = await draftRow(ctx.athleteId);
    if (!row || (body.assessment_id && String(body.assessment_id) !== String(row.id))) return sendJson(response, 404, { error: "There is no draft to edit. Generate an assessment first." });
    const result = applyDraftEdits(row.content, row.engine, body);
    if (result.errors.length) return sendJson(response, 400, { error: result.errors[0], errors: result.errors });
    const saved = await sbWrite(`athlete_assessments?id=eq.${enc(row.id)}&status=eq.draft`, "PATCH", { content: result.content, engine: result.engine, updated_at: nowFn().toISOString() });
    if (!saved.ok || !saved.rows[0]) return sendJson(response, 503, { error: "The draft could not be saved. Please try again." });
    return sendJson(response, 200, { draft: coachView(saved.rows[0]) });
  }

  /* ───────────────────────── coach: publish ────────────────────────── */
  async function publish(request, response) {
    if (request.method !== "POST") return sendJson(response, 405, { error: "Method not allowed." });
    const body = request.body || {};
    const ctx = await authCoach(request, response, body.athlete_id, true);
    if (!ctx) return;
    const row = await draftRow(ctx.athleteId);
    if (!row) return sendJson(response, 404, { error: "There is no draft to publish." });
    const blockers = publishBlockers(row.content, row.engine);
    if (blockers.length) return sendJson(response, 409, { error: "The assessment is not ready to publish.", blockers });
    if (body.confirm_publish !== true) return sendJson(response, 409, { needs_confirm: true, error: "Publishing sends this report to the athlete's Home screen. It cannot be edited afterwards; you can publish a new version later." });

    const all = await sbRead(`athlete_assessments?athlete_id=eq.${enc(ctx.athleteId)}&status=eq.published&select=*&order=version_no.asc&limit=100`);
    if (!all.ok) return sendJson(response, 503, { error: "Existing versions could not be read. Please try again." });
    const baseline = all.rows.find(r => r.is_baseline) || null;
    const nextVersion = all.rows.reduce((m, r) => Math.max(m, Number(r.version_no) || 0), 0) + 1;
    const progress = baseline ? computeProgress(baseline, row) : null;
    const nowIso = nowFn().toISOString();
    const saved = await sbWrite(`athlete_assessments?id=eq.${enc(row.id)}&status=eq.draft`, "PATCH", {
      status: "published", version_no: nextVersion, is_baseline: !baseline, progress, published_by: ctx.user.id, published_at: nowIso, updated_at: nowIso
    });
    if (!saved.ok || !saved.rows[0]) return sendJson(response, saved.status === 409 ? 409 : 503, { error: "The assessment could not be published. Please try again." });
    return sendJson(response, 200, { published: coachView(saved.rows[0]), published_versions: await versions(ctx.athleteId) });
  }

  /* ───────────────────────── coach: read one published version ─────── */
  async function readVersion(request, response) {
    if (request.method !== "GET") return sendJson(response, 405, { error: "Method not allowed." });
    const ctx = await authCoach(request, response, request.query && request.query.athlete_id, false);
    if (!ctx) return;
    const id = request.query && request.query.id;
    if (!id || !UUID.test(String(id))) return sendJson(response, 400, { error: "id is required." });
    const r = await sbRead(`athlete_assessments?id=eq.${enc(id)}&athlete_id=eq.${enc(ctx.athleteId)}&status=eq.published&select=*&limit=1`);
    if (!r.ok || !r.rows[0]) return sendJson(response, 404, { error: "Assessment not found." });
    return sendJson(response, 200, { assessment: coachView(r.rows[0]) });
  }

  /* ───────────────────────── athlete: what the introduction is built from (own rows only) */
  async function loadIntro(userId) {
    const id = enc(userId), today = manilaToday(nowFn());
    const until = new Date(Date.parse(today + "T00:00:00Z") + 35 * 86400000).toISOString().slice(0, 10);
    const [profile, asg, sessions, phases, exec, acts, wrote, enrolled] = await Promise.all([
      sbRead(`profiles?id=eq.${id}&select=*&limit=1`),
      personalCoach({ read: sbRead, athleteId: userId }).then(c => ({ ok: c.ok, rows: c.resolved.assignment ? [c.resolved.assignment] : [] })),
      sbRead(`training_sessions?user_id=eq.${id}&session_date=gte.${today}&session_date=lte.${until}&select=*&order=session_date.asc&limit=60`),
      sbRead(`coaching_phases?athlete_id=eq.${id}&select=*&order=starts_on.asc&limit=100`),
      sbRead(`workout_execution_records?user_id=eq.${id}&select=id&limit=1`),
      sbRead(`activities?user_id=eq.${id}&select=id&limit=1`),
      sbRead(`coach_messages?athlete_id=eq.${id}&sender_role=eq.athlete&select=id&limit=1`),
      sbRead(`coaching_enrollments?athlete_id=eq.${id}&select=period_start,status&order=period_start.asc&limit=50`)
    ]);
    if (!profile.ok || !asg.ok || !sessions.ok) return null;
    const assignment = asg.rows[0] || null;
    const coach = assignment ? await sbRead(`profiles?id=eq.${enc(assignment.coach_id)}&select=*&limit=1`) : null;
    return buildIntro({
      profile: profile.rows[0], assignment, coach: coach && coach.ok ? coach.rows[0] : null, sessions: sessions.rows, phases: phases.ok ? phases.rows : [], enrollments: enrolled.ok ? enrolled.rows : [],
      reported: exec.ok && exec.rows.length > 0, activities: acts.ok && acts.rows.length > 0, messaged: wrote.ok && wrote.rows.length > 0, today
    });
  }

  /* ───────────────────────── athlete: own published reports ────────── */
  async function athleteRead(request, response) {
    if (request.method !== "GET") return sendJson(response, 405, { error: "Method not allowed." });
    const user = await authUser(request, response);
    if (!user) return;
    const [list, intro] = await Promise.all([
      sbRead(`athlete_assessments?athlete_id=eq.${enc(user.id)}&status=eq.published&select=*&order=version_no.desc&limit=50`),
      request.query && request.query.intro === "1" ? loadIntro(user.id).catch(() => null) : null
    ]);
    if (!list.ok) return sendJson(response, 200, { available: false, versions: [], assessment: null, intro });
    const wanted = request.query && request.query.id && UUID.test(String(request.query.id)) ? list.rows.find(r => r.id === request.query.id) : list.rows[0];
    let coachName = null;
    if (wanted && wanted.published_by) {
      const p = await sbRead(`profiles?id=eq.${enc(wanted.published_by)}&select=full_name&limit=1`);
      coachName = p.ok && p.rows[0] ? p.rows[0].full_name || null : null;
    }
    return sendJson(response, 200, {
      available: true,
      versions: list.rows.map(r => ({ id: r.id, version_no: r.version_no, is_baseline: r.is_baseline === true, published_at: r.published_at })),
      assessment: athleteView(wanted, coachName),
      intro
    });
  }

  async function handleAssessmentAction(action, request, response) {
    switch (action) {
      case "coaching_assessment": return overview(request, response);
      case "coaching_assessment_consultation": return saveConsultation(request, response);
      case "coaching_assessment_generate": return generate(request, response);
      case "coaching_assessment_draft": return editDraft(request, response);
      case "coaching_assessment_publish": return publish(request, response);
      case "coaching_assessment_version": return readVersion(request, response);
      case "athlete_assessment": return athleteRead(request, response);
      default: return false;
    }
  }
  handleAssessmentAction.prepare = prepare;
  return handleAssessmentAction;
}

export const ASSESSMENT_ACTIONS = [
  "coaching_assessment", "coaching_assessment_consultation", "coaching_assessment_generate",
  "coaching_assessment_draft", "coaching_assessment_publish", "coaching_assessment_version", "athlete_assessment"
];
