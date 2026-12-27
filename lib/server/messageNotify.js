/*
 * "New message" notifications between a coach and an athlete. Immediate, and independent of the
 * scheduled reminders: its own switch on the server (ATHLEVO_MESSAGE_PUSH=on), and its own choice for each athlete.
 *
 * An athlete's choice and quiet hours are respected. A message that arrives in quiet hours is held and
 * told once when they end, only if it is still unread. When the choice cannot be read, nothing is sent.
 * A coach turns notifications on or off per device in Coach Studio.
 */
import { messageNotification } from "./pushNotifications.js";
import { inQuietHours, localClock, pushLifetime } from "./engagement/engine.js";
import { prefsView, zoneOf } from "./engagement/preferences.js";

const enc = v => encodeURIComponent(String(v));
const HELD_MAX_MS = 48 * 3600000;

export function makeMessageNotify({ read, write, push, on = () => false, now = () => new Date().toISOString() }) {
  const service = () => { const p = on() ? push() : null; return p && p.config.enabled ? p : null; };

  async function clockFor(athleteId) {
    const r = await read(`engagement_preferences?user_id=eq.${enc(athleteId)}&select=*`);
    if (!r.ok) return null;
    const prefs = prefsView((r.rows || [])[0]), minute = localClock(now(), zoneOf(prefs)).minute;
    return { prefs, minute, quiet: inQuietHours(minute, prefs.quiet_from, prefs.quiet_to) };
  }

  /** Best effort: never throws, never delays or fails the message itself. */
  async function newMessage({ coachId, athleteId, senderRole }) {
    try {
      const p = service();
      if (!p) return false;
      const toAthlete = senderRole === "coach";
      let ttl;
      if (toAthlete) {
        const c = await clockFor(athleteId);
        if (!c || !c.prefs.messages_on) return false;
        if (c.quiet) {
          await write("message_push_held?on_conflict=athlete_id", "POST", { athlete_id: athleteId, held_at: now() }, "resolution=ignore-duplicates,return=minimal");
          return false;
        }
        ttl = pushLifetime(c.minute, c.prefs, 12);
      }
      const who = await read(`profiles?id=eq.${enc(toAthlete ? coachId : athleteId)}&select=full_name`);
      let name = ((who.rows || [])[0] || {}).full_name || "";
      if (toAthlete && name && !/^coach\b/i.test(name)) name = `Coach ${name}`;
      const note = messageNotification(toAthlete ? { toApp: "athlete", fromName: name } : { toApp: "studio", fromName: name, athleteId });
      const out = await p.notify(toAthlete ? athleteId : coachId, toAthlete ? "athlete" : "studio", ttl ? { ...note, ttl } : note);
      return Boolean(out && out.sent);
    } catch { return false; }
  }

  /** The scheduled part: quiet hours are over, so say once that something is waiting. */
  async function deliverHeld() {
    const p = service();
    if (!p) return 0;
    const held = await read("message_push_held?select=athlete_id,held_at&order=held_at.asc&limit=500");
    let sent = 0;
    for (const h of (held.ok && held.rows) || []) {
      const c = await clockFor(h.athlete_id);
      if (!c || (c.prefs.messages_on && c.quiet)) continue;
      // Taken off the list first, so two runs at once can never both send.
      const mine = await write(`message_push_held?athlete_id=eq.${enc(h.athlete_id)}`, "DELETE", null, "return=representation");
      if (!mine.ok || !(mine.rows || []).length || !c.prefs.messages_on) continue;
      if (Date.parse(now()) - Date.parse(h.held_at) > HELD_MAX_MS) continue;
      const unread = await read(`coach_messages?athlete_id=eq.${enc(h.athlete_id)}&sender_role=eq.coach&read_at=is.null&created_at=gte.${enc(new Date(Date.parse(h.held_at) - 60000).toISOString())}&select=id&limit=1`);
      if (!unread.ok || !unread.rows.length) continue;
      const out = await p.notify(h.athlete_id, "athlete", { ...messageNotification({ toApp: "athlete" }), ttl: pushLifetime(c.minute, c.prefs, 12) });
      if (out && out.sent) sent += 1;
    }
    return sent;
  }

  return { enabled: () => Boolean(service()), newMessage, deliverHeld };
}
