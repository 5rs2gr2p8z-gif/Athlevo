/*
 * Private workout screenshots (Package E, Dec 11).
 *
 * Optional images an athlete attaches to a workout report (Garmin, COROS, Strava, watch faces).
 *   · Stored in the PRIVATE bucket "workout-reports" at <athlete id>/<training session id>/<uuid>.jpg.
 *     The phone uploads them under the athlete's own sign-in; storage rules (Package E SQL) allow
 *     an athlete only their own folder. The bucket accepts only JPEG/PNG/WebP up to 5 MB.
 *   · workout_execution_records.screenshot_paths lists up to 3 of them. A database check refuses a
 *     path outside the row owner's folder; this module checks the same thing first.
 *   · A coach sees them only through the server: the gateway checks the active assignment and
 *     signs each file for 10 minutes. Coaches have no storage rule of their own.
 *   · Never public, never shown in Community, never sent to AI features (see withoutScreenshots).
 *
 * Off until WORKOUT_SCREENSHOTS_ENABLED=1, which is set only after the Package E SQL is applied.
 * With it off, nothing here touches the database or storage, and reporting works exactly as before.
 */

export const SCREENSHOT_BUCKET = "workout-reports";
export const MAX_SCREENSHOTS = 3;
export const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024;
export const SCREENSHOT_TYPES = Object.freeze(["image/jpeg", "image/png", "image/webp"]);
export const SIGNED_URL_SECONDS = 600;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const FILE_NAME = /^[A-Za-z0-9_-]{8,80}\.(jpg|jpeg|png|webp)$/;

export function screenshotsEnabled(env = process.env) {
  return String(env.WORKOUT_SCREENSHOTS_ENABLED || "") === "1";
}

/** True when `path` is a screenshot of this athlete for this workout, and nothing else. */
export function isOwnScreenshotPath(path, userId, sessionId) {
  if (typeof path !== "string" || !userId || !sessionId) return false;
  if (path.length > 300 || path.includes("..") || path.includes("\\")) return false;
  const parts = path.split("/");
  if (parts.length !== 3) return false;
  const [owner, session, file] = parts;
  return owner === String(userId) && session === String(sessionId) && FILE_NAME.test(file) &&
    new RegExp(`^${UUID}$`, "i").test(owner);
}

/**
 * The screenshot list to save from what the client sent: only this athlete's own files for this
 * workout, no duplicates, at most 3. Anything else is dropped (and counted), never saved, and
 * never blocks the report itself. `undefined` means "the client did not send a list": the saved
 * list is left as it is.
 */
export function cleanScreenshotPaths(input, userId, sessionId) {
  if (input === undefined || input === null) return { paths: undefined, dropped: 0 };
  if (!Array.isArray(input)) return { paths: undefined, dropped: 1 };
  const kept = [];
  let dropped = 0;
  for (const path of input) {
    if (kept.length < MAX_SCREENSHOTS && isOwnScreenshotPath(path, userId, sessionId) && !kept.includes(path)) kept.push(path);
    else dropped += 1;
  }
  return { paths: kept, dropped };
}

/** Paths that were saved before and are not in the new list: the files to delete. */
export function removedScreenshotPaths(before, after) {
  const next = new Set(Array.isArray(after) ? after : []);
  return (Array.isArray(before) ? before : []).filter(path => typeof path === "string" && !next.has(path));
}

/** A copy of execution rows without screenshot paths, for anything that feeds AI or analytics. */
export function withoutScreenshots(rows) {
  const strip = row => {
    if (!row || typeof row !== "object" || !("screenshot_paths" in row)) return row;
    const { screenshot_paths, ...rest } = row;
    return rest;
  };
  return Array.isArray(rows) ? rows.map(strip) : strip(rows);
}

function storageHeaders(key, json = true) {
  return { apikey: key, Authorization: `Bearer ${key}`, ...(json ? { "Content-Type": "application/json" } : {}) };
}

function objectPath(path) {
  return path.split("/").map(encodeURIComponent).join("/");
}

/** Delete files from the bucket (service role). Best effort: returns how many were asked for, never throws. */
export async function deleteScreenshots(url, key, paths) {
  const list = (Array.isArray(paths) ? paths : []).filter(p => typeof p === "string" && p && !p.includes(".."));
  if (!url || !key || !list.length) return { requested: 0, ok: true };
  try {
    const r = await fetch(`${url}/storage/v1/object/${SCREENSHOT_BUCKET}`, {
      method: "DELETE", headers: storageHeaders(key), body: JSON.stringify({ prefixes: list })
    });
    return { requested: list.length, ok: r.ok };
  } catch {
    return { requested: list.length, ok: false };
  }
}

/** 10-minute signed links for files the caller has already been authorized to see. */
export async function signScreenshots(url, key, paths, now = Date.now()) {
  const list = Array.isArray(paths) ? paths.slice(0, MAX_SCREENSHOTS) : [];
  const out = [];
  for (const path of list) {
    try {
      const r = await fetch(`${url}/storage/v1/object/sign/${SCREENSHOT_BUCKET}/${objectPath(path)}`, {
        method: "POST", headers: storageHeaders(key), body: JSON.stringify({ expiresIn: SIGNED_URL_SECONDS })
      });
      if (!r.ok) continue;
      const body = await r.json().catch(() => null);
      const signed = body && (body.signedURL || body.signedUrl);
      if (!signed) continue;
      out.push({
        url: signed.startsWith("http") ? signed : `${url}/storage/v1${signed.startsWith("/") ? "" : "/"}${signed}`,
        expires_at: new Date(now + SIGNED_URL_SECONDS * 1000).toISOString()
      });
    } catch {
      // A file that cannot be signed is simply not shown; the report itself still loads.
    }
  }
  return out;
}

/** Every file in one athlete's folder (for account deletion and the orphan sweep). */
export async function listAthleteScreenshots(url, key, userId) {
  if (!url || !key || !userId) return [];
  const list = async prefix => {
    const r = await fetch(`${url}/storage/v1/object/list/${SCREENSHOT_BUCKET}`, {
      method: "POST", headers: storageHeaders(key), body: JSON.stringify({ prefix, limit: 1000, offset: 0 })
    });
    if (!r.ok) return [];
    const rows = await r.json().catch(() => []);
    return Array.isArray(rows) ? rows : [];
  };
  const files = [];
  try {
    for (const folder of await list(`${userId}/`)) {
      if (!folder || !folder.name) continue;
      // Folders come back with no id; files directly under the athlete folder are not expected.
      if (folder.id) { files.push(`${userId}/${folder.name}`); continue; }
      for (const file of await list(`${userId}/${folder.name}/`)) {
        if (file && file.name && file.id) files.push(`${userId}/${folder.name}/${file.name}`);
      }
    }
  } catch {
    return files;
  }
  return files;
}
