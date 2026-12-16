/*
 * Coach Studio — who may see what (pure, no I/O).
 *
 *   admin   profiles.role = 'admin', or the user id is in ADMIN_USER_IDS (the founder list the
 *           analytics dashboard already uses). Sees every coached athlete, finances and settings.
 *   coach   profiles.role = 'coach'. Sees ONLY athletes with an ACTIVE coach_athlete_assignments
 *           row to them. Writes need permission_level 'read_write' on that assignment.
 *   none    everyone else (athletes). Every Coach Studio request is refused with 403.
 *
 * The role always comes from the caller's own profiles row loaded with the service role, never
 * from the request.
 */

import { resolveRole } from "../coachRoles.js";

export function adminIdList(env = process.env) {
  return String(env.ADMIN_USER_IDS || "").split(",").map(s => s.trim()).filter(Boolean);
}

export function resolveStudioRole(profile, userId, env = process.env) {
  if (!userId) return "none";
  const role = resolveRole(profile);
  if (role === "admin") return "admin";
  if (adminIdList(env).includes(String(userId))) return "admin";
  if (role === "coach") return "coach";
  return "none";
}

/** Active assignments of this coach (the only rows that grant access). */
export function coachAssignmentRows(assignments, coachId) {
  return (Array.isArray(assignments) ? assignments : []).filter(a =>
    a && String(a.coach_id) === String(coachId) && a.status === "active");
}

export function canView(ctx, athleteId) {
  if (!ctx || !athleteId) return false;
  if (ctx.role === "admin") return true;
  if (ctx.role !== "coach") return false;
  return coachAssignmentRows(ctx.assignments, ctx.userId).some(a => String(a.athlete_id) === String(athleteId));
}

export function canWrite(ctx, athleteId) {
  if (!ctx || !athleteId) return false;
  if (ctx.role === "admin") return true;
  if (ctx.role !== "coach") return false;
  return coachAssignmentRows(ctx.assignments, ctx.userId)
    .some(a => String(a.athlete_id) === String(athleteId) && a.permission_level === "read_write");
}

export function canSeeFinancial(ctx) {
  return Boolean(ctx && ctx.role === "admin");
}

export const isUuid = v => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
