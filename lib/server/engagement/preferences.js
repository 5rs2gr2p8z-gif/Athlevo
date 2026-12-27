/* One athlete's notification choices, with what applies when nothing was chosen. */
import { STUDIO_TIMEZONE } from "../coachStudio/engine.js";
import { validTimezone } from "./engine.js";

export const SWITCHES = Object.freeze(["messages_on", "workout_on", "checkin_on", "reviews_on", "milestones_on", "weekly_on"]);
export const DEFAULT_PREFS = Object.freeze({ messages_on: true, workout_on: false, checkin_on: false, reviews_on: true, milestones_on: false, weekly_on: false, remind_at: "07:00", quiet_from: "21:00", quiet_to: "07:00", timezone: STUDIO_TIMEZONE });
export const prefsView = row => {
  const p = { ...DEFAULT_PREFS, ...(row || {}) }, t = k => String(p[k]).slice(0, 5);
  return { ...Object.fromEntries(SWITCHES.map(k => [k, p[k]])), remind_at: t("remind_at"), quiet_from: t("quiet_from"), quiet_to: t("quiet_to"), timezone: p.timezone };
};
export const zoneOf = prefs => validTimezone(prefs.timezone) || STUDIO_TIMEZONE;
