/*
 * Human coach ↔ athlete messaging.
 *
 * This is deliberately separate from coach_conversations, which stores the athlete's AI Coach
 * chat. The coach/athlete pair is the thread identity, so opening a conversation from anywhere
 * (Coach Studio inbox, athlete profile, app coach dashboard) never creates a duplicate thread.
 *
 * Read state and photos come from db/coach-studio/20261217000100_coach_messaging.sql. Before that
 * update is applied every reader falls back to the original columns: text messages keep working,
 * photos are refused with a clear message and nothing is marked read. Replies and reactions come
 * from 20261223000300_message_replies_reactions_realtime.sql and fall back the same way.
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

/** One reaction per person. The database accepts exactly these. */
export const REACTIONS = Object.freeze(["👍", "❤️", "🔥", "💪", "😂", "🙏"]);
// A signed photo link is reused for this long, so a refresh does not reload every photo.
const REUSE_SIGNED_MS = 300 * 1000;

const RICH_COLUMNS = "id,coach_id,athlete_id,sender_user_id,sender_role,body,created_at,read_at,attachments,reply_to,coach_reaction,athlete_reaction";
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
  if (thread && input) {
    // The sender's own id for the message: sending it again after a lost answer never duplicates it.
    if (input.client_id != null) {
      if (!UUID.test(String(input.client_id))) return { ok: false, error: "The message could not be sent. Refresh and try again." };
      value.id = String(input.client_id).toLowerCase();
    }
    if (input.reply_to != null) {
      if (!UUID.test(String(input.reply_to))) return { ok: false, error: "The message you are replying to was not found." };
      value.reply_to = String(input.reply_to).toLowerCase();
    }
  }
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
  if (row.reply_to) {
    const quoted = (options.quoted || {})[String(row.reply_to)];
    message.reply_to = quoted
      ? { id: String(quoted.id), sender_role: quoted.sender_role === "athlete" ? "athlete" : "coach", body: String(quoted.body || "").replace(/\s+/g, " ").trim().slice(0, 160) }
      : { id: String(row.reply_to), sender_role: null, body: "" };
  }
  if (REACTIONS.includes(row.coach_reaction)) message.coach_reaction = row.coach_reaction;
  if (REACTIONS.includes(row.athlete_reaction)) message.athlete_reaction = row.athlete_reaction;
  const signed = options.signed || null;
  const atts = Array.isArray(row.attachments) ? row.attachments : [];
  if (atts.length) {
    message.attachments = atts
      .filter(a => a && typeof a.path === "string")
      .map(a => ({ type: ATTACHMENT_TYPES.includes(a.type) ? a.type : "image/jpeg", url: signed ? signed[a.path] || null : null, ...(options.deferPhotos ? { deferred: true } : {}) }));
    message.photo_only = body === PHOTO_ONLY_BODY;
  }
  return message;
}

export function buildCoachThread(rows, options = {}) {
  const messages = (Array.isArray(rows) ? rows : [])
    .map(row => sanitizeCoachMessage(row, options))
    .filter(Boolean)
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
    .slice(-COACH_MESSAGE_LIMIT);
  const thread = { messages, can_send: options.canSend === true };
  if (options.photosEnabled !== undefined) thread.photos_enabled = options.photosEnabled === true;
  if (options.richEnabled !== undefined) thread.replies_enabled = options.richEnabled === true;
  if (options.cursor !== undefined) { thread.has_more = Boolean(options.cursor); thread.before = options.cursor || null; }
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

// Signed photo links already handed out, per project. Reading one still needs the thread it is in.
const linkMemory = new Map();
function signedLinksFor(url) {
  if (!linkMemory.has(url)) linkMemory.set(url, new Map());
  return linkMemory.get(url);
}

/** Storage calls with the server key. Only paths already checked by the caller reach here. */
export function makeMessageStorage({ url, key }) {
  const headers = { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
  const signedLinks = signedLinksFor(url);
  const absolute = signed => signed.startsWith("http") ? signed : `${url}/storage/v1${signed.startsWith("/") ? "" : "/"}${signed}`;
  return {
    async signDownloads(paths) {
      const out = {}, missing = [], now = Date.now();
      for (const path of new Set(paths)) {
        const hit = signedLinks.get(path);
        if (hit && hit.until > now) out[path] = hit.url; else missing.push(path);
      }
      const keep = (path, signed) => {
        out[path] = absolute(signed);
        if (signedLinks.size > 2000) signedLinks.clear();
        signedLinks.set(path, { url: out[path], until: now + REUSE_SIGNED_MS });
      };
      if (!missing.length) return out;
      try {
        // One request for all of them.
        const r = await fetch(`${url}/storage/v1/object/sign/${MESSAGE_BUCKET}`, {
          method: "POST", headers, body: JSON.stringify({ expiresIn: SIGNED_SECONDS, paths: missing })
        });
        const list = r.ok ? await r.json().catch(() => null) : null;
        if (Array.isArray(list)) for (const item of list) {
          const signed = item && !item.error && (item.signedURL || item.signedUrl);
          if (signed && missing.includes(item.path)) keep(item.path, signed);
        }
      } catch {
        // A file that cannot be signed is shown as unavailable; the message still loads.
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

const columnLevels = new WeakMap();

/** The page marker from an earlier answer ("<time>_<id>"), or null. Never trusted as text. */
function parseCursor(value) {
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2}))_([0-9a-f-]{36})$/i.exec(String(value || ""));
  return m && UUID.test(m[2]) ? { at: m[1], id: m[2] } : null;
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

  /*
   * Which columns this database has: 2 = replies and reactions, 1 = read state and photos, 0 = text.
   * Remembered for a minute so an older database is not asked the same failing question every time.
   */
  async function rowsFor(coachId, athleteId, filter) {
    const base = `coach_messages?coach_id=eq.${enc(coachId)}&athlete_id=eq.${enc(athleteId)}`;
    const known = columnLevels.get(read);
    const start = known && Date.now() - known.at < 60000 ? known.level : 2;
    for (let level = start; level >= 0; level -= 1) {
      const r = await read(`${base}&select=${[BASIC_COLUMNS, FULL_COLUMNS, RICH_COLUMNS][level]}${filter}`);
      if (!r.ok) continue;
      if (level < 2) { if (!known || known.level !== level || start === 2) columnLevels.set(read, { level, at: Date.now() }); }
      else columnLevels.delete(read);
      return { rows: r.rows, extended: level >= 1, rich: level === 2 };
    }
    columnLevels.delete(read);
    throw new Error("coach_messages_read_failed");
  }

  /** The messages quoted by these rows that are not among them. Same pair only. */
  async function quotedFor(rows, coachId, athleteId) {
    const byId = Object.fromEntries(rows.map(r => [String(r.id), r]));
    const missing = [...new Set(rows.map(r => r.reply_to && String(r.reply_to)).filter(id => id && !byId[id]))];
    if (missing.length) {
      const r = await read(`coach_messages?coach_id=eq.${enc(coachId)}&athlete_id=eq.${enc(athleteId)}&id=in.(${missing.map(enc).join(",")})&select=id,sender_role,body`);
      for (const q of r.rows || []) byId[String(q.id)] = q;
    }
    return byId;
  }

  const pathsOf = (rows, coachId, athleteId) => rows
    .flatMap(r => (Array.isArray(r.attachments) ? r.attachments : []).map(a => a && a.path))
    .filter(p => isThreadAttachmentPath(p, coachId, athleteId));

  /**
   * Loads one thread, newest messages first in time. `viewerRole` is "coach" or "athlete" when the
   * caller is a participant who should mark the other side's messages as read; null for an admin
   * looking at another coach's conversation, or a page loaded ahead of time (nothing is marked read).
   *   limit    how many messages (default and maximum COACH_MESSAGE_LIMIT)
   *   before   the `before` value of an earlier answer: the page just above it
   *   photos   false leaves photo links out (the app asks for them when the thread is opened)
   *   people   names already being read, as a promise of { id: name }
   */
  async function thread(coachId, athleteId, { canSend = false, viewerRole = null, limit = null, before = null, photos = true, people = null } = {}) {
    const size = Math.min(Math.max(Math.trunc(Number(limit)) || COACH_MESSAGE_LIMIT, 1), COACH_MESSAGE_LIMIT);
    const mark = parseCursor(before);
    const older = mark ? `&or=(created_at.lt.${enc(`"${mark.at}"`)},and(created_at.eq.${enc(`"${mark.at}"`)},id.lt.${mark.id}))` : "";
    const [found, nameMap] = await Promise.all([
      rowsFor(coachId, athleteId, `${older}&order=created_at.desc,id.desc&limit=${size + 1}`),
      people || names([coachId, athleteId])
    ]);
    const { extended, rich } = found;
    const more = found.rows.length > size;
    const rows = found.rows.slice(0, size);
    const last = rows[rows.length - 1];
    let unreadBefore = 0, marking = null;
    if (extended && viewerRole) {
      const other = viewerRole === "coach" ? "athlete" : "coach";
      const stamp = now();
      const pending = rows.filter(r => r.sender_role === other && !r.read_at);
      unreadBefore = pending.length;
      if (pending.length) {
        // Up to the newest message in this answer: one that arrives meanwhile stays unread.
        marking = write(
          `coach_messages?coach_id=eq.${enc(coachId)}&athlete_id=eq.${enc(athleteId)}&sender_role=eq.${other}&read_at=is.null&created_at=lte.${enc(pending[0].created_at)}`,
          "PATCH", { read_at: stamp }, "return=minimal"
        );
        for (const r of pending) r.read_at = stamp;
      }
    }
    const paths = extended && photos ? pathsOf(rows, coachId, athleteId) : [];
    const [signed, quoted] = await Promise.all([
      paths.length && storage ? storage.signDownloads(paths) : {},
      rich ? quotedFor(rows, coachId, athleteId) : {},
      marking
    ]);
    return buildCoachThread(rows, {
      canSend, names: nameMap, signed, quoted, deferPhotos: !photos, photosEnabled: extended && Boolean(storage), richEnabled: rich,
      cursor: more && last ? `${last.created_at}_${last.id}` : null,
      coachName: nameMap[String(coachId)] || "Coach", unread: unreadBefore
    });
  }

  /** The coach has read this conversation up to a moment: the same receipt that opening it leaves. */
  async function markRead(coachId, athleteId, upTo) {
    const r = await write(`coach_messages?coach_id=eq.${enc(coachId)}&athlete_id=eq.${enc(athleteId)}&sender_role=eq.athlete&read_at=is.null&created_at=lte.${enc(upTo)}`, "PATCH", { read_at: now() }, "return=minimal");
    return Boolean(r && r.ok);
  }

  /** One saved row, shaped like a thread message (the answer to a send). */
  async function message(row, coachId, athleteId) {
    const paths = pathsOf([row], coachId, athleteId);
    const [nameMap, signed, quoted] = await Promise.all([
      names([coachId, athleteId]), paths.length && storage ? storage.signDownloads(paths) : {}, row.reply_to ? quotedFor([row], coachId, athleteId) : {}
    ]);
    return sanitizeCoachMessage(row, { names: nameMap, signed, quoted });
  }

  /** New links for the photos of ONE message in this pair's thread, in order. Marks nothing as read. */
  async function photoLinks(coachId, athleteId, messageId) {
    if (!UUID.test(String(messageId || ""))) return { ok: false, status: 400, error: "That message was not found." };
    const r = await read(`coach_messages?id=eq.${enc(messageId)}&coach_id=eq.${enc(coachId)}&athlete_id=eq.${enc(athleteId)}&select=id,attachments&limit=1`);
    if (!r.ok || !storage) return { ok: false, status: 503, error: "Photos are unavailable right now." };
    const row = r.rows && r.rows[0];
    if (!row) return { ok: false, status: 404, error: "That message was not found." };
    const paths = pathsOf([row], coachId, athleteId);
    const signed = paths.length ? await storage.signDownloads(paths) : {};
    // The same list, in the same order, as the message itself shows (sanitizeCoachMessage).
    const list = (Array.isArray(row.attachments) ? row.attachments : []).filter(a => a && typeof a.path === "string");
    return { ok: true, photos: list.map(a => signed[a.path] || null) };
  }

  async function send({ coachId, athleteId, senderId, senderRole, value }) {
    const row = { coach_id: coachId, athlete_id: athleteId, sender_user_id: senderId, sender_role: senderRole, body: value.body };
    if (value.attachments && value.attachments.length) row.attachments = value.attachments;
    if (value.id) row.id = value.id;
    if (value.reply_to) row.reply_to = value.reply_to;
    const saved = await write("coach_messages", "POST", row);
    if (!saved.ok || !saved.rows || !saved.rows[0]) {
      if (value.id) {
        // The first try was saved but its answer was lost: this is the same message, not a new one.
        const again = await read(`coach_messages?id=eq.${enc(value.id)}&coach_id=eq.${enc(coachId)}&athlete_id=eq.${enc(athleteId)}&sender_user_id=eq.${enc(senderId)}&select=*`);
        if (again.ok && again.rows[0]) return { ok: true, id: String(again.rows[0].id), row: again.rows[0], duplicate: true };
      }
      return { ok: false, error: row.reply_to ? "The reply could not be sent. Try again without quoting." : row.attachments ? "The photo could not be sent. Try again, or send text only." : "The message could not be sent." };
    }
    return { ok: true, id: String(saved.rows[0].id), row: saved.rows[0] };
  }

  /** Sets or clears (emoji = null) one person's reaction to a message in this pair's thread. */
  async function react({ coachId, athleteId, role, messageId, emoji }) {
    if (!UUID.test(String(messageId || ""))) return { ok: false, status: 400, error: "That message was not found." };
    if (emoji != null && !REACTIONS.includes(emoji)) return { ok: false, status: 400, error: "That reaction is not available." };
    const saved = await write(`coach_messages?id=eq.${enc(messageId)}&coach_id=eq.${enc(coachId)}&athlete_id=eq.${enc(athleteId)}`,
      "PATCH", { [role === "coach" ? "coach_reaction" : "athlete_reaction"]: emoji == null ? null : emoji });
    if (!saved.ok) return { ok: false, status: 503, error: "The reaction could not be saved." };
    if (!saved.rows[0]) return { ok: false, status: 404, error: "That message was not found." };
    return { ok: true };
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

  return { thread, message, markRead, photoLinks, send, react, unread, uploadLink, names, attachmentPathsFor };
}
