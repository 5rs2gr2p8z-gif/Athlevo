/*
 * Human coach ↔ athlete messaging.
 *
 * This is deliberately separate from coach_conversations, which stores the athlete's AI Coach
 * chat. The coach/athlete pair is the thread identity, so opening a conversation from anywhere
 * (Coach Studio inbox, athlete profile, app coach dashboard) never creates a duplicate thread.
 *
 * Read state and photos come from db/coach-studio/20261217000100_coach_messaging.sql. Before that
 * update is applied every reader falls back to the original columns: text messages keep working,
 * photos are refused with a clear message and nothing is marked read.
 *
 * Privacy: callers (the providers gateway and Coach Studio) check the assignment first. This
 * module never decides who may read a thread; it only builds paths inside the pair's own folder
 * and signs files that belong to the thread it was asked for. The database refuses a message
 * whose photo path points outside its own coach/athlete folder.
 */

export const COACH_MESSAGE_MAX_LENGTH = 4000;
export const COACH_MESSAGE_LIMIT = 200;
export const MESSAGE_BUCKET = "coach-messages";
export const MAX_ATTACHMENTS = 4;
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const ATTACHMENT_TYPES = Object.freeze(["image/jpeg", "image/png", "image/webp"]);
export const SIGNED_SECONDS = 600;
export const PHOTO_ONLY_BODY = "Photo";
export const COACH_MESSAGING_VERSION = "coach-messaging-v2";

const FULL_COLUMNS = "id,coach_id,athlete_id,sender_user_id,sender_role,body,created_at,read_at,attachments";
const BASIC_COLUMNS = "id,coach_id,athlete_id,sender_user_id,sender_role,body,created_at";
const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const enc = v => encodeURIComponent(String(v));

function cleanText(value, max) {
  if (typeof value !== "string") return null;
  const cleaned = value.trim();
  return cleaned ? cleaned.slice(0, max) : null;
}

function cleanTimestamp(value) {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

/** True when `path` is a photo file inside this coach/athlete pair's own folder. */
export function isThreadAttachmentPath(path, coachId, athleteId) {
  if (typeof path !== "string" || !UUID.test(String(coachId || "")) || !UUID.test(String(athleteId || ""))) return false;
  const parts = path.split("/");
  if (parts.length !== 3) return false;
  return parts[0].toLowerCase() === String(coachId).toLowerCase()
    && parts[1].toLowerCase() === String(athleteId).toLowerCase()
    && /^[A-Za-z0-9_-]{8,80}\.(jpg|jpeg|png|webp)$/.test(parts[2]);
}

/** Attachments from the client, kept only when they belong to this thread. Never throws. */
export function cleanAttachments(input, coachId, athleteId) {
  const list = Array.isArray(input) ? input : [];
  const out = [];
  for (const item of list) {
    const path = item && typeof item === "object" ? item.path : item;
    if (!isThreadAttachmentPath(path, coachId, athleteId)) return { ok: false, error: "A photo could not be attached. Upload it again." };
    const ext = path.split(".").pop().toLowerCase();
    const type = ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg";
    const bytes = Number(item && item.bytes);
    if (out.some(a => a.path === path)) continue;
    out.push({ path, type, ...(Number.isFinite(bytes) && bytes > 0 && bytes <= MAX_ATTACHMENT_BYTES ? { bytes: Math.round(bytes) } : {}) });
  }
  if (out.length > MAX_ATTACHMENTS) return { ok: false, error: `You can attach up to ${MAX_ATTACHMENTS} photos.` };
  return { ok: true, value: out };
}

/**
 * Validates a message. Without `thread` ({ coachId, athleteId }) attachments are ignored, which is
 * the original text-only contract. A photo-only message is stored with the body "Photo".
 */
export function validateCoachMessage(input, thread) {
  const raw = input && typeof input.body === "string" ? input.body.trim() : "";
  let attachments = [];
  if (thread && input && input.attachments != null) {
    const cleaned = cleanAttachments(input.attachments, thread.coachId, thread.athleteId);
    if (!cleaned.ok) return cleaned;
    attachments = cleaned.value;
  }
  if (!raw && !attachments.length) return { ok: false, error: "Write a message before sending." };
  if (raw.length > COACH_MESSAGE_MAX_LENGTH) {
    return { ok: false, error: `Messages can be up to ${COACH_MESSAGE_MAX_LENGTH} characters.` };
  }
  const value = { body: raw || PHOTO_ONLY_BODY };
  if (attachments.length) value.attachments = attachments;
  return { ok: true, value };
}

export function sanitizeCoachMessage(row, options = {}) {
  if (!row || !row.id) return null;
  const body = cleanText(row.body, COACH_MESSAGE_MAX_LENGTH);
  const createdAt = cleanTimestamp(row.created_at);
  const senderRole = row.sender_role === "athlete" ? "athlete" : row.sender_role === "coach" ? "coach" : null;
  if (!body || !createdAt || !senderRole) return null;
  const message = { id: String(row.id), sender_role: senderRole, body, created_at: createdAt };
  if (row.read_at !== undefined) message.read_at = cleanTimestamp(row.read_at);
  const names = options.names || null;
  if (names && row.sender_user_id) {
    const name = names[String(row.sender_user_id)];
    if (name) message.sender_name = String(name).slice(0, 120);
  }
  const signed = options.signed || null;
  const atts = Array.isArray(row.attachments) ? row.attachments : [];
  if (atts.length) {
    message.attachments = atts
      .filter(a => a && typeof a.path === "string")
      .map(a => ({ type: ATTACHMENT_TYPES.includes(a.type) ? a.type : "image/jpeg", url: signed ? signed[a.path] || null : null }));
    message.photo_only = body === PHOTO_ONLY_BODY;
  }
  return message;
}

export function buildCoachThread(rows, options = {}) {
  const messages = (Array.isArray(rows) ? rows : [])
    .map(row => sanitizeCoachMessage(row, options))
    .filter(Boolean)
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .slice(-COACH_MESSAGE_LIMIT);
  const thread = { messages, can_send: options.canSend === true };
  if (options.photosEnabled !== undefined) thread.photos_enabled = options.photosEnabled === true;
  if (options.coachName) thread.coach_name = String(options.coachName).slice(0, 120);
  if (options.unread !== undefined) thread.unread = Math.max(0, Number(options.unread) || 0);
  return thread;
}

/** A fresh, unguessable file path inside the pair's folder. */
export function newAttachmentPath(coachId, athleteId, type, random = globalThis.crypto) {
  const ext = EXT[type];
  if (!ext) return null;
  const bytes = new Uint8Array(18);
  random.getRandomValues(bytes);
  const name = Buffer.from(bytes).toString("base64url");
  const path = `${coachId}/${athleteId}/${name}.${ext}`;
  return isThreadAttachmentPath(path, coachId, athleteId) ? path : null;
}

const objectPath = path => String(path).split("/").map(enc).join("/");

/** Storage calls with the server key. Only paths already checked by the caller reach here. */
export function makeMessageStorage({ url, key }) {
  const headers = { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
  const absolute = signed => signed.startsWith("http") ? signed : `${url}/storage/v1${signed.startsWith("/") ? "" : "/"}${signed}`;
  return {
    async signDownloads(paths) {
      const out = {};
      for (const path of paths) {
        try {
          const r = await fetch(`${url}/storage/v1/object/sign/${MESSAGE_BUCKET}/${objectPath(path)}`, {
            method: "POST", headers, body: JSON.stringify({ expiresIn: SIGNED_SECONDS })
          });
          if (!r.ok) continue;
          const body = await r.json().catch(() => null);
          const signed = body && (body.signedURL || body.signedUrl);
          if (signed) out[path] = absolute(signed);
        } catch {
          // A file that cannot be signed is shown as unavailable; the message still loads.
        }
      }
      return out;
    },
    /** Best effort removal (account deletion). Never throws. */
    async remove(paths) {
      const list = (Array.isArray(paths) ? paths : []).filter(p => typeof p === "string" && p && !p.includes(".."));
      if (!list.length) return { requested: 0, ok: true };
      try {
        const r = await fetch(`${url}/storage/v1/object/${MESSAGE_BUCKET}`, {
          method: "DELETE", headers, body: JSON.stringify({ prefixes: list })
        });
        return { requested: list.length, ok: r.ok };
      } catch {
        return { requested: list.length, ok: false };
      }
    },
    async signUpload(path) {
      try {
        const r = await fetch(`${url}/storage/v1/object/upload/sign/${MESSAGE_BUCKET}/${objectPath(path)}`, {
          method: "POST", headers, body: "{}"
        });
        if (!r.ok) return null;
        const body = await r.json().catch(() => null);
        const signed = body && (body.url || body.signedURL || body.signedUrl);
        return signed ? absolute(signed) : null;
      } catch {
        return null;
      }
    }
  };
}

/**
 * Thread reads and writes on top of the server's REST helpers ({ ok, rows }). Every function takes
 * a coach/athlete pair the caller has ALREADY authorized.
 */
export function makeMessageStore({ read, write, storage, now = () => new Date().toISOString() }) {
  async function names(ids) {
    const list = [...new Set(ids.filter(Boolean).map(String))].filter(id => UUID.test(id));
    if (!list.length) return {};
    const r = await read(`profiles?id=in.(${list.map(enc).join(",")})&select=id,full_name`);
    return Object.fromEntries((r.rows || []).map(p => [String(p.id), p.full_name || ""]));
  }

  async function rowsFor(coachId, athleteId) {
    const base = `coach_messages?coach_id=eq.${enc(coachId)}&athlete_id=eq.${enc(athleteId)}`;
    const tail = `&order=created_at.desc&limit=${COACH_MESSAGE_LIMIT}`;
    const full = await read(`${base}&select=${FULL_COLUMNS}${tail}`);
    if (full.ok) return { rows: full.rows, extended: true };
    const basic = await read(`${base}&select=${BASIC_COLUMNS}${tail}`);
    if (!basic.ok) throw new Error("coach_messages_read_failed");
    return { rows: basic.rows, extended: false };
  }

  /**
   * Loads one thread. `viewerRole` is "coach" or "athlete" when the caller is a participant who
   * should mark the other side's messages as read; null for an admin looking at another coach's
   * conversation (nothing is marked read).
   */
  async function thread(coachId, athleteId, { canSend = false, viewerRole = null } = {}) {
    const { rows, extended } = await rowsFor(coachId, athleteId);
    let unreadBefore = 0;
    if (extended && viewerRole) {
      const other = viewerRole === "coach" ? "athlete" : "coach";
      const stamp = now();
      const pending = rows.filter(r => r.sender_role === other && !r.read_at);
      unreadBefore = pending.length;
      if (pending.length) {
        await write(
          `coach_messages?coach_id=eq.${enc(coachId)}&athlete_id=eq.${enc(athleteId)}&sender_role=eq.${other}&read_at=is.null`,
          "PATCH", { read_at: stamp }, "return=minimal"
        );
        for (const r of pending) r.read_at = stamp;
      }
    }
    const paths = extended ? rows.flatMap(r => (Array.isArray(r.attachments) ? r.attachments : []).map(a => a && a.path))
      .filter(p => isThreadAttachmentPath(p, coachId, athleteId)) : [];
    const signed = paths.length && storage ? await storage.signDownloads(paths) : {};
    const nameMap = await names([coachId, ...rows.map(r => r.sender_user_id)]);
    return buildCoachThread(rows, {
      canSend, names: nameMap, signed, photosEnabled: extended && Boolean(storage),
      coachName: nameMap[String(coachId)] || "Coach", unread: unreadBefore
    });
  }

  async function send({ coachId, athleteId, senderId, senderRole, value }) {
    const row = { coach_id: coachId, athlete_id: athleteId, sender_user_id: senderId, sender_role: senderRole, body: value.body };
    if (value.attachments && value.attachments.length) row.attachments = value.attachments;
    const saved = await write("coach_messages", "POST", row);
    if (!saved.ok || !saved.rows || !saved.rows[0]) {
      return { ok: false, error: row.attachments ? "The photo could not be sent. Try again, or send text only." : "The message could not be sent." };
    }
    return { ok: true, id: String(saved.rows[0].id) };
  }

  /** Unread messages sent TO `role` across the given pairs' threads (or one coach's / athlete's). */
  async function unread({ coachId = null, athleteId = null, toRole }) {
    const from = toRole === "coach" ? "athlete" : "coach";
    const filters = [coachId ? `coach_id=eq.${enc(coachId)}` : "", athleteId ? `athlete_id=eq.${enc(athleteId)}` : ""].filter(Boolean).join("&");
    const r = await read(`coach_messages?${filters}&sender_role=eq.${from}&read_at=is.null&select=coach_id,athlete_id&limit=2000`);
    if (!r.ok) return { supported: false, total: 0, byPair: {} };
    const byPair = {};
    for (const row of r.rows) {
      const k = `${row.coach_id}:${row.athlete_id}`;
      byPair[k] = (byPair[k] || 0) + 1;
    }
    return { supported: true, total: r.rows.length, byPair };
  }

  async function uploadLink(coachId, athleteId, type) {
    if (!storage) return { ok: false, status: 503, error: "Photo messages are not set up yet." };
    if (!ATTACHMENT_TYPES.includes(type)) return { ok: false, status: 400, error: "Send a JPEG, PNG or WebP photo." };
    const probe = await read(`coach_messages?coach_id=eq.${enc(coachId)}&select=attachments&limit=1`);
    if (!probe.ok) return { ok: false, status: 503, error: "Photo messages need the messaging database update." };
    const path = newAttachmentPath(coachId, athleteId, type);
    if (!path) return { ok: false, status: 400, error: "That photo type is not supported." };
    const uploadUrl = await storage.signUpload(path);
    if (!uploadUrl) return { ok: false, status: 503, error: "Photo upload is unavailable right now." };
    return { ok: true, path, upload_url: uploadUrl, max_bytes: MAX_ATTACHMENT_BYTES, expires_in: 7200 };
  }

  /** Photo paths in every thread this user takes part in (account deletion). */
  async function attachmentPathsFor(userId) {
    const out = [];
    for (const col of ["athlete_id", "coach_id"]) {
      const r = await read(`coach_messages?${col}=eq.${enc(userId)}&attachments=neq.[]&select=attachments&limit=5000`);
      if (!r.ok) continue;
      for (const row of r.rows) for (const a of Array.isArray(row.attachments) ? row.attachments : []) if (a && a.path) out.push(String(a.path));
    }
    return [...new Set(out)];
  }

  return { thread, send, unread, uploadLink, names, attachmentPathsFor };
}
