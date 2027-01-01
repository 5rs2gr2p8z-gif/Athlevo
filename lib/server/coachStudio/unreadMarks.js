/*
 * Coach Studio: conversations a coach marked as unread by hand.
 *
 * A mark is a note for that coach only. It never touches coach_messages.read_at, which is the read receipt the
 * athlete sees. One row per coach and athlete in the server-only coach_studio_settings table, so marks follow the
 * coach to every device and two devices cannot overwrite each other. Losing one loses a reminder, never a message.
 */
const enc = encodeURIComponent;
const short = id => BigInt("0x" + String(id).replace(/-/g, "")).toString(36).padStart(25, "0");
const prefix = coachId => `unread_${short(coachId)}_`;
/** At most 61 characters, lower case: what the table's key rule allows. */
export const unreadKey = (coachId, athleteId) => prefix(coachId) + short(athleteId);

export function makeUnreadMarks({ read, write }) {
  return {
    /** Athlete ids this coach marked. Empty when they cannot be read: the inbox itself must still open. */
    async list(coachId) {
      const r = await read(`coach_studio_settings?key=like.${enc(prefix(coachId))}*&select=value`);
      return new Set(((r && r.ok && r.rows) || []).map(x => x.value || {}).filter(v => String(v.coach_id) === String(coachId)).map(v => String(v.athlete_id)));
    },
    async set(coachId, athleteId, at) {
      const r = await write("coach_studio_settings?on_conflict=key", "POST",
        [{ key: unreadKey(coachId, athleteId), value: { coach_id: coachId, athlete_id: athleteId, at }, updated_by: coachId, updated_at: at }], "resolution=merge-duplicates,return=minimal");
      return Boolean(r && r.ok);
    },
    async clear(coachId, athleteId) {
      const r = await write(`coach_studio_settings?key=eq.${unreadKey(coachId, athleteId)}`, "DELETE", null, "return=minimal");
      return Boolean(r && r.ok);
    }
  };
}
