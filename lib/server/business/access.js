/*
 * Athlevo Business workspace — who may open it (pure, no I/O).
 *
 * The founder only: an administrator whose user id is listed in BUSINESS_OWNER_USER_IDS on the server.
 * Both must be true. With the setting missing or empty nobody gets in, so a forgotten setting hides
 * company finances instead of exposing them. Being an administrator, or being in ADMIN_USER_IDS, is
 * not enough.
 */
import { resolveStudioRole } from "../coachStudio/access.js";

export function businessOwnerIds(env = process.env) {
  return String(env.BUSINESS_OWNER_USER_IDS || "").split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
}

export function isBusinessOwner(role, userId, env = process.env) {
  return role === "admin" && Boolean(userId) && businessOwnerIds(env).includes(String(userId).toLowerCase());
}

export function profileIsBusinessOwner(profile, userId, env = process.env) {
  return isBusinessOwner(resolveStudioRole(profile, userId, env), userId, env);
}
