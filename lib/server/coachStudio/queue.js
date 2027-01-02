/*
 * Coach Studio — the daily queue: one entry per athlete, not one per alert (pure, no I/O).
 *
 *   situationOf()   why this athlete is quiet or behind: hurt, resting, away, a sync fault, training
 *                   without reporting, or really out of touch. Rest is never called disengagement.
 *   suggestDraft()  words a coach can start from. They are edited and sent by the coach in Messages;
 *                   nothing here is ever sent. No draft asks for more training, or for training to be made up.
 *   buildQueue()    the order. An athlete's tier or price is never part of it.
 */
import { PRIORITY_RANK } from "./config.js";
import { addDays, dateKeyIn, daysBetween } from "./engine.js";

const RULE_GROUP = {
  pain_reported: "health", serious_concern: "health", fatigue: "health",
  unanswered_message: "reply",
  skipped_sessions: "training", missing_reports: "training", declining_participation: "training",
  gone_quiet: "away", training_gap: "away", app_away: "data",
  unreviewed_reports: "review", feedback_gap: "feedback",
  assessment_due: "assessment", assessment_review: "assessment", drafts_waiting: "drafts", plan_adjustment: "adjust",
  first_plan_due: "plan", no_upcoming_training: "plan", onboarding_incomplete: "onboarding", trial_started: "onboarding",
  sync_problem: "data", checkin_overdue: "checkin", followup_overdue: "checkin",
  renewal_upcoming: "renewal", renewal_expired: "renewal", progress_review_due: "renewal", trial_ending: "renewal"
};
export const QUEUE_GROUPS = Object.freeze([
  { key: "health", label: "Pain and fatigue" }, { key: "reply", label: "Waiting for a reply" }, { key: "assessment", label: "Assessments" }, { key: "drafts", label: "Drafts to approve" }, { key: "adjust", label: "Training to adjust" }, { key: "plan", label: "Waiting for a program" }, { key: "away", label: "Not training lately" },
  { key: "training", label: "Missed workouts" }, { key: "review", label: "Reports to review" }, { key: "feedback", label: "No recent feedback" }, { key: "onboarding", label: "New athletes" },
  { key: "renewal", label: "Renewals and trials" }, { key: "checkin", label: "Check-in due" }, { key: "data", label: "Sync and app use" }, { key: "other", label: "Other" }
]);
// Alerts about what coaching promises. They mean nothing for someone who uses the free app without a coach.
const COACHED_ONLY = new Set(["skipped_sessions", "missing_reports", "declining_participation", "gone_quiet", "training_gap", "app_away", "unreviewed_reports", "feedback_gap", "first_plan_due",
  "no_upcoming_training", "onboarding_incomplete", "sync_problem", "checkin_overdue", "fatigue", "race_upcoming", "post_race", "milestone", "progress_review_due", "assessment_due", "assessment_review", "plan_adjustment"]);
// What only comes up for someone new, so the coach can see all new athletes together.
const NEW_HERE = new Set(["first_plan_due", "assessment_due", "assessment_review"]);
export const groupOf = rule => RULE_GROUP[rule] || "other";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const longDay = k => { const [, m, d] = String(k).slice(0, 10).split("-").map(Number); return `${MONTHS[m - 1]} ${d}`; };
const BREAK_WORD = { illness: "unwell", injury: "injured", travel: "travelling", planned: "on a planned break", life: "busy with life and work", break: "on a break in the plan" };

/** The one-line reading of an athlete. `rules` are the open alerts, `f` the facts from the engine. */
export function situationOf({ rules, facts: f }) {
  const has = k => rules.includes(k), s = (key, label, detail) => ({ key, label, detail });
  if (has("pain_reported") || (f.break && f.break.kind === "injury")) return s("injury", "Pain or injury", "Missed or lighter training is expected. Talk about the injury first.");
  if (f.break) return s("break", `On a break until ${longDay(f.break.to)}`, `${BREAK_WORD[f.break.kind] ? "The athlete is " + BREAK_WORD[f.break.kind] : "Resting"}. Nothing is expected of them, and nothing here counts as missed.`);
  if (f.enrollment_state === "paused") return s("paused", "Coaching is paused", "No training is expected.");
  if (f.enrollment_state === "expired" || f.enrollment_state === "ended") return s("ended", "Coaching period ended", "Missed training is not counted after the period ends.");
  if (has("serious_concern")) return s("concern", "Open concern", "A serious concern is recorded and not yet resolved.");
  if (has("unanswered_message")) return s("waiting", "Waiting for your reply", "They wrote to you. Read that before anything else.");
  if (has("first_plan_due")) return s("first_plan", "Waiting for a first program", "They are new and have nothing to train from yet. The next step is yours.");
  if (has("sync_problem") && (has("missing_reports") || has("training_gap") || has("gone_quiet") || has("declining_participation"))) return s("sync", "May be a sync problem", "Activities are not arriving, so silence here does not show whether they trained.");
  if (has("gone_quiet")) return s("quiet", "Out of touch", "Sessions were planned, and nothing came back: no visit, report, message or activity. No break or injury is recorded.");
  if (has("fatigue")) return s("fatigue", "Tired or unwell", "A lighter week may be the right answer.");
  if (has("training_gap")) return s("stopped", "Not training lately", "Sessions were planned, and none was done. They may still open the app or write.");
  if (has("missing_reports") && f.trained_unreported > 0) return s("unreported", "Training, not reporting", "Activities arrived on days without a report, so this is not missed training.");
  if (has("skipped_sessions") || has("declining_participation") || has("missing_reports")) return s("behind", "Behind on the plan", "In touch, but planned sessions were skipped or not reported.");
  if (has("plan_adjustment")) return s("adjust", "The next week may need a change", "Look at the last seven days before they start it.");
  if (has("onboarding_incomplete")) return s("starting", "Getting started", "In the first days. A personal welcome matters most now.");
  if (has("no_upcoming_training")) return s("no_plan", "Waiting for a plan", "The next step is yours, not the athlete's.");
  if (has("drafts_waiting")) return s("drafts", "Drafts waiting for you", "They cannot see these workouts until you publish.");
  if (has("assessment_review") || has("assessment_due")) return s("assess", "First assessment", "Their starting point, for you to check.");
  if (has("trial_ending")) return s("trial", "Trial ending soon", "A good moment to ask how it has felt so far.");
  if (has("feedback_gap")) return s("unheard", "No recent feedback", "They train and report, and have not had a personal word from you lately.");
  if (has("app_away")) return s("app_away", "Training, not using the app", "Training continues, but notes and plan changes may go unread.");
  if (has("sync_problem")) return s("sync", "Sync problem", "Training may be happening without showing up here.");
  if (f.day_off) return s("rest", "Rest day today", "No session is planned for today.");
  return s("on_track", "In touch", "No sign of a problem with their training.");
}

const first = name => { const w = String(name || "").trim().split(/\s+/)[0]; return w && !/^(unnamed|athlete)$/i.test(w) ? w : ""; };

/** A starting point for a personal message, or null when the coach has to read or do something first. */
export function suggestDraft({ situation, rules, facts: f, name, coachName, race, painPlace }) {
  const has = k => rules.includes(k), who = first(name), hi = who ? `Hi ${who}, ` : "Hi, ", d = (key, text) => ({ key, text: hi + text });
  const me = first(coachName);
  // Health comes before anything else, and never shares a message with a renewal.
  if (has("pain_reported") || situation === "injury") return d("pain", `I saw you noted some pain${painPlace ? ` (${painPlace})` : ""}. How is it today? Please don't train through it. Leave the next session until we have talked. If it is sharp, getting worse or not settling, please see a doctor or physio.`);
  if (has("unanswered_message") || has("serious_concern")) return null; // read what they wrote first
  if (situation === "break") return f.break.kind === "illness" ? d("break", "I hope you are feeling a bit better. There is no need to train or report anything while you rest. Tell me when you feel ready and we will ease back in.")
    : d("break", "enjoy the time off. There is nothing to catch up on when you are back. Send me a message when you are ready and I will set up an easy first week.");
  if (situation === "ended" || has("renewal_expired")) return d("ended", "your coaching period has ended, and I wanted to thank you for the work you put in. Are you thinking of continuing, or is this a good time for a break? Either is fine. I would just like to plan it properly with you.");
  if (situation === "sync") return d("sync", has("sync_problem") && f.sync && f.sync.problem === "empty" ? "your activities are not reaching me at the moment, so I can't see your training. Do they show up in your watch's own app and in Intervals.icu? If you like, send me a screenshot and we will sort it out."
    : "your watch connection seems to have stopped, so I can't see your activities right now. Could you open Athlevo and connect it again? If it does not work, tell me and I will help. In the meantime, tell me how training felt.");
  if (has("fatigue") || situation === "fatigue") return d("fatigue", "your last check-ins and reports look like you may be tired. How have sleep and work been? If you still feel flat, skip the next session or keep it very easy, and tell me. I would rather adjust the week than push through it.");
  if (has("gone_quiet")) return d("quiet", "I have not heard from you for a while and wanted to ask how you are. No pressure about training. If something has changed, tell me and we will find a plan that fits.");
  if (has("training_gap")) return d("stopped", "it looks like training has been on hold for a little while. Is everything all right? If work, energy or anything else got in the way, tell me and we will start again with a small week. There is nothing to catch up on.");
  if (situation === "unreported") return d("unreported", "I can see you have been training. When you have a minute, tell me how those sessions felt. Even one line helps me get your next week right.");
  if (has("skipped_sessions") || has("declining_participation")) return d("behind", "it looks like some sessions did not fit lately. What would a realistic week look like for you right now? I can move or shorten sessions. There is no need to make up anything you missed.");
  if (has("missing_reports")) return d("missing", "how has training been going? If life got in the way, that is fine. Tell me and I will adjust the plan. There is no need to make anything up.");
  if (has("onboarding_incomplete") || has("first_plan_due")) return { key: "welcome", text: `${hi.replace(/, $/, "")}, welcome to Athlevo.${me ? ` I'm ${me}, your coach.` : ""} To get your plan right from the start: what does a normal week look like for you, and is there anything I should know about, such as an old injury?` };
  if (has("trial_ending")) return d("trial", `your trial ends${f.renewal && f.renewal.period_end ? ` on ${longDay(f.renewal.period_end)}` : " soon"}. How has it felt so far? Tell me what helped, what did not, and what you would like to work on. If you have questions before it ends, ask me here.`);
  if (has("post_race")) return d("post_race", "how did your race go, and how do you feel now? Take the next few days easy. When you have had time to think about it, tell me what went well and what you would change.");
  if (has("milestone")) return d("milestone", "I saw your new result. Well done. How did it feel from start to finish?");
  if (has("race_upcoming") && race) return d("race", `${race.name === "Target race" ? "your race" : race.name} is ${race.days === 0 ? "today" : race.days === 1 ? "tomorrow" : `${race.days} days away`}. How are you feeling about it? Let's go through pacing, food and getting there.`);
  if (has("renewal_upcoming") || has("progress_review_due")) return d("renewal", `your current coaching period ends${f.renewal && f.renewal.period_end ? ` on ${longDay(f.renewal.period_end)}` : " soon"}. Before then I would like to look back with you. What has gone well, what would you change, and what do you want to work toward next?`);
  if (has("feedback_gap")) return d("feedback", "I want to give you some proper feedback on your recent training. Which session felt best to you, and which one felt hardest? Tell me, and we can look at both together.");
  if (has("app_away")) return d("app_away", "I can see your training coming in. Your plan and my notes are in the app, so have a look when you can. Is anything there not working for you?");
  if (has("checkin_overdue") || has("followup_overdue")) return d("checkin", "how are things going? Training, sleep, work, anything you would like to change in the plan?");
  return null;
}

const waitsUntil = (a, today) => a.status === "snoozed" && a.follow_up_on && a.follow_up_on > today;

/**
 * `athletes`: { id, name, coach_id, coach_name, tier, facts, painPlace, can_write, is_mine, trained_unreported, day_off }
 * `actions`:  open alerts, already shaped for the coach. Returns entries for today, those waiting for a later date, and who is fine.
 */
export function buildQueue({ athletes, actions, today, coachName }) {
  const by = new Map();
  for (const a of actions) { const k = String(a.athlete_id); if (!by.has(k)) by.set(k, []); by.get(k).push(a); }
  const rank = a => PRIORITY_RANK[a.priority] ?? 9;
  const now = [], later = [], clear = [];
  let freeApp = 0;
  for (const a of athletes) {
    const free = a.facts.coached === false; // on the free app: only pain, a message or a payment brings them here
    const all = (by.get(a.id) || []).filter(x => !free || !COACHED_ONLY.has(x.rule_key)).sort((x, y) => rank(x) - rank(y) || String(x.detected_at).localeCompare(String(y.detected_at)));
    const due = all.filter(x => !waitsUntil(x, today)), list = due.length ? due : all;
    const facts = { ...a.facts, trained_unreported: a.trained_unreported || 0, day_off: a.day_off }, rules = list.map(x => x.rule_key);
    const situation = situationOf({ rules, facts });
    if (!all.length && free) { freeApp += 1; continue; }
    if (!all.length) { clear.push({ athlete_id: a.id, athlete_name: a.name, coach_id: a.coach_id, situation, last_contact_at: facts.last_coach_interaction_at || null }); continue; }
    const contacted = facts.last_coach_interaction_at ? dateKeyIn(facts.last_coach_interaction_at) : null;
    const entry = {
      athlete_id: a.id, athlete_name: a.name, coach_id: a.coach_id, coach_name: a.coach_name, tier: a.tier, can_write: a.can_write, is_mine: a.is_mine,
      priority: list[0].priority, attention_level: list[0].attention_level, groups: [...new Set(rules.flatMap(r => NEW_HERE.has(r) ? [groupOf(r), "onboarding"] : [groupOf(r)]))], situation, reasons: list,
      contacted_today: contacted === today,
      waiting_since: list.map(x => String(x.detected_at)).sort()[0] || null,
      follow_up_on: due.length ? null : all.map(x => x.follow_up_on).filter(Boolean).sort()[0] || null,
      review: facts.review && facts.review.state !== "none" ? facts.review : null,
      context: {
        last_contact_at: facts.last_coach_interaction_at || null, last_message_at: facts.last_athlete_message_at || null, last_report_at: facts.last_report_at || null,
        last_activity_on: facts.last_activity_on || null, last_open_on: facts.last_open_on || null, opens_recorded_since: facts.opens_recorded_since || null,
        adherence: facts.adherence, next_session: facts.next_session || null, next_race: facts.next_race || null, sync: facts.sync || null,
        period_end: facts.renewal ? facts.renewal.period_end : null, auto_renews: Boolean(facts.renewal && facts.renewal.auto_renews)
      },
      // Only the athlete's own coach writes to them, so only that coach is offered words.
      draft: a.is_mine && a.can_write ? suggestDraft({ situation: situation.key, rules, facts, name: a.name, coachName, race: facts.next_race, painPlace: a.painPlace }) : null
    };
    (due.length ? now : later).push(entry);
  }
  // Most urgent first. Within that, athletes nobody has written to today, then whoever has waited longest.
  now.sort((x, y) => rank(x) - rank(y) || x.contacted_today - y.contacted_today || String(x.waiting_since).localeCompare(String(y.waiting_since)));
  later.sort((x, y) => String(x.follow_up_on).localeCompare(String(y.follow_up_on)));
  clear.sort((x, y) => String(x.last_contact_at || "").localeCompare(String(y.last_contact_at || "")));
  return { now, later, clear, free_app: freeApp };
}

/** What the engine does not keep: places with pain, runs on days without a report, and whether today is free. */
export function queueFacts(data, today) {
  const done = new Set((data.executions || []).map(e => String(e.training_session_id))), days = new Set((data.activities || []).map(a => dateKeyIn(a.start_date)));
  const planned = (data.sessions || []).filter(s => s.coach_draft !== true && !/^(rest|note)$/i.test(String(s.session_type || "")));
  const recent = addDays(today, -4);
  const place = [...(data.readiness || []).filter(r => r.pain_present === true && String(r.readiness_date) >= recent).map(r => ({ at: String(r.readiness_date), p: r.pain_location })),
    ...(data.executions || []).filter(e => (e.pain_present === true || e.skip_reason === "pain") && String(e.completed_at || e.updated_at) >= recent).map(e => ({ at: String(e.completed_at || e.updated_at).slice(0, 10), p: e.pain_location }))]
    .sort((x, y) => y.at.localeCompare(x.at)).map(x => String(x.p || "").replace(/\s+/g, " ").trim()).find(p => p && p.length <= 40) || null;
  return {
    painPlace: place ? place.toLowerCase() : null,
    trained_unreported: planned.filter(s => { const d = String(s.session_date).slice(0, 10), n = daysBetween(d, today); return n >= 1 && n <= 9 && !done.has(String(s.id)) && days.has(d); }).length,
    day_off: planned.length > 0 && !planned.some(s => String(s.session_date).slice(0, 10) === today)
  };
}
