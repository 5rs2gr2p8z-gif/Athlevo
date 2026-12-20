/*
 * Athlevo — Workout breakdown (pure, no DOM access, no network).
 *
 * Turns what the coach (or the plan) actually prescribed into a plain list
 * the athlete can read at a glance: warm-up, repetitions, target pace,
 * recovery, cool-down and total. It only re-arranges the session's own
 * fields (warmup[], main_set[], cooldown[], pace_guidance, duration_minutes,
 * distance_km). It never adds steps, paces or durations that are not there:
 * every prescribed line ends up, word for word, in one of the rows.
 *
 * The one thing it adds is a short plain-language name for Athlevo's own
 * workout names ("Pressure Waves" → "Threshold intervals"), taken from the
 * definitions in content/method.mjs.
 *
 * Browser: window.AthlevoWorkoutBreakdown. Node tests: module.exports.
 */
(function (root) {
  "use strict";

  // Athlevo workout names → what they are (content/method.mjs definitions).
  var NAMED = [
    { re: /foundation\s*long/i, what: "Easy long run" },
    { re: /foundation\s*run/i, what: "Easy aerobic run" },
    { re: /stability\s*cruise/i, what: "Continuous run at Control effort" },
    { re: /stability\s*blocks?/i, what: "Control-effort intervals" },
    { re: /pressure\s*waves?/i, what: "Threshold intervals" },
    { re: /pressure\s*ladder/i, what: "Threshold ladder, each effort shorter" },
    { re: /pressure\s*cruise/i, what: "Continuous threshold run" },
    { re: /surge\s*strides?/i, what: "Short, relaxed fast strides" },
    { re: /surge\s*hills?/i, what: "Short hill sprints" },
    { re: /conversion\s*run/i, what: "Easy run in place of a hard session" }
  ];

  function str(v) { return v == null ? "" : String(v).replace(/\s+/g, " ").trim(); }
  function lines(v) {
    if (Array.isArray(v)) return v.map(str).filter(Boolean);
    var s = str(v);
    return s ? [s] : [];
  }
  function num(v) { var n = Number(v); return isFinite(n) && n > 0 ? n : 0; }
  function cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }

  function plainName(session) {
    var s = session || {};
    var hay = str(s.title) + " | " + str(s.session_type);
    for (var i = 0; i < NAMED.length; i += 1) if (NAMED[i].re.test(hay)) return NAMED[i].what;
    return "";
  }

  var PACE_RE = /(\d{1,2}:\d{2})(?:\s*(?:-|–|to)\s*(\d{1,2}:\d{2}))?\s*(?:per\s*km|\/\s*km)/i;
  var DUR_RE = /(\d+(?:\.\d+)?)\s*(minutes?|mins?|min|seconds?|secs?|sec|s|km|m)\b/i;
  var RECOVERY_WORDS = /recover|jog|walk|rest|easy|ground|between|float/i;

  function paceOf(text) {
    var m = PACE_RE.exec(text || "");
    if (!m) return "";
    return m[1] + (m[2] && m[2] !== m[1] ? "–" + m[2] : "") + " /km";
  }

  function dropWord(line, re) {
    var out = str(str(line).replace(re, " ").replace(/^[:\-–—\s]+|[:\-–—\s]+$/g, ""));
    return cap(out) || cap(str(line));
  }
  function stripPrefix(line, re) { return cap(str(line).replace(re, "").replace(/^[:\-–—\s]+/, "")) || cap(str(line)); }

  // "5 × 8 min threshold at 4:30 per km / 2 min recovery"
  // "5 x 8 minutes at Control with 2 minutes of Ground between efforts"
  // "3 rounds: 2 min tempo then 1 min easy"
  function parseRepeat(line) {
    var m = /^\s*(\d{1,2})\s*(?:×|x|\*)\s*(.+)$/i.exec(line);
    var rounds = /^\s*(\d{1,2})\s*rounds?\s*:\s*(.+)$/i.exec(line);
    if (!m && !rounds) return null;
    var reps = Number((m || rounds)[1]);
    var rest = str((m || rounds)[2]);
    if (!(reps >= 2 && reps <= 50) || !rest) return null;
    rest = rest.replace(/[.\s]+$/, "");
    if (rounds) return { reps: reps, work: rest, recovery: "", line: line };
    var work = rest, recovery = "";
    var at = topLevelSeparator(rest);
    if (at > 0) {
      var tail = str(rest.slice(at).replace(/^\s*(?:\/|,|;|\bwith\b|\+)\s*/i, ""));
      if (tail && (RECOVERY_WORDS.test(tail) || DUR_RE.test(tail))) {
        work = str(rest.slice(0, at));
        recovery = tail.replace(/^with\s+/i, "");
      }
    }
    return { reps: reps, work: work, recovery: recovery, line: line };
  }

  // First "/", ",", ";", "+" or "with" that is not inside brackets: the coach's
  // effort cue "(Control: steady, you can still talk)" stays with the rep.
  function topLevelSeparator(text) {
    var depth = 0;
    for (var i = 1; i < text.length; i += 1) {
      var c = text.charAt(i);
      if (c === "(" || c === "[") depth += 1;
      else if ((c === ")" || c === "]") && depth > 0) depth -= 1;
      else if (c === "/" && /^\/\s*(?:km|mi|100\s*m)\b/i.test(text.slice(i))) continue; // a pace unit, not a separator
      else if (!depth && /[\/,;+]/.test(c)) return i;
      else if (!depth && /\s/.test(c) && /^\s+with\b/i.test(text.slice(i))) return i;
    }
    return -1;
  }

  // A coach who writes the whole session as one paragraph in Notes:
  // "15 min easy warm-up. Then 3 x 6 min at 6:45–6:55/km (…), with 2 min easy jog
  // between. 10 min easy cool-down. If it is hot, slow down…"
  // Sentences are sorted into warm-up / main set / cool-down / other, unchanged.
  function fromNotes(notes) {
    var out = { warmup: [], main: [], cooldown: [], other: [] };
    var text = String(notes || "").replace(/\r/g, "");
    var parts = [];
    text.split(/\n+/).forEach(function (para) {
      var depth = 0, start = 0;
      for (var i = 0; i < para.length; i += 1) {
        var c = para.charAt(i);
        if (c === "(") depth += 1;
        else if (c === ")" && depth > 0) depth -= 1;
        else if (!depth && (c === "." || c === "!" || c === "?") && (i === para.length - 1 || /\s/.test(para.charAt(i + 1))) && !/\d/.test(para.charAt(i + 1) || "")) {
          parts.push(para.slice(start, i)); start = i + 1;
        }
      }
      parts.push(para.slice(start));
    });
    parts.map(str).filter(Boolean).forEach(function (p) {
      if (/warm[\s-]*up/i.test(p) && !/cool[\s-]*down/i.test(p) && !/\d\s*(?:×|x|\*)\s*\d/i.test(p)) out.warmup.push(p);
      else if (/cool[\s-]*down/i.test(p) && !/warm[\s-]*up/i.test(p) && !/\d\s*(?:×|x|\*)\s*\d/i.test(p)) out.cooldown.push(p);
      else if (/^(?:then\s+|main set:?\s*)?\d{1,2}\s*(?:×|x|\*)\s*\d/i.test(p) || /^\d{1,2}\s*rounds?\b/i.test(p)) out.main.push(p.replace(/^(?:then\s+|main set:?\s*)/i, ""));
      else out.other.push(p);
    });
    return out;
  }

  function workDuration(work) {
    var m = DUR_RE.exec(work || "");
    return m ? m[0] : "";
  }

  /*
   * describe(session) → {
   *   name, plainName, summary,
   *   rows: [{ key, label, value }]   // in the order the athlete runs them
   * }
   * Returns rows: [] when the session has no prescribed steps at all.
   */
  function describe(session) {
    var s = session || {};
    var warm = lines(s.warmup), main = lines(s.main_set), cool = lines(s.cooldown);
    var notesLeft = s.notes == null ? "" : String(s.notes).trim();
    if (!warm.length && !main.length && !cool.length && notesLeft) {
      var n = fromNotes(notesLeft);
      if (n.main.length || (n.warmup.length && n.cooldown.length)) {
        warm = n.warmup; main = n.main; cool = n.cooldown;
        notesLeft = n.other.join(". ") + (n.other.length ? "." : "");
      }
    }
    var rows = [];
    var pace = "";
    var repeats = [];

    warm.forEach(function (l) { rows.push({ key: "warmup", label: "Warm-up", value: dropWord(l, /\s*\bwarm[\s-]*up\b\s*/i) }); });

    main.forEach(function (l) {
      var r = parseRepeat(l);
      if (r) repeats.push(r);
      if (!pace) pace = paceOf(l);
      if (!r && /^\s*\d/.test(l) && /between|recover|\bjog\b|\bwalk\b/i.test(l) && !paceOf(l)) rows.push({ key: "recovery", label: "Recovery", value: cap(l) });
      else if (!r) rows.push({ key: "main", label: "Main set", value: cap(l) });
      else rows.push({ key: "repeat", repeat: r });
    });

    // Repeats: one tidy block when there is a single repeat line; with several,
    // each line stays whole so nothing is merged that the coach kept apart.
    var single = repeats.length === 1;
    rows = rows.reduce(function (out, row) {
      if (row.key !== "repeat") { out.push(row); return out; }
      var r = row.repeat;
      if (!single) { out.push({ key: "reps", label: "Repetitions", value: cap(r.line) }); return out; }
      var linePace = paceOf(r.work);
      var workText = linePace ? str(r.work.replace(/\s*\bat\s*(?=\d{1,2}:\d{2})/i, " ").replace(PACE_RE, "")) : r.work;
      out.push({ key: "reps", label: "Repetitions", value: r.reps + " × " + (workText || r.work) });
      if (linePace) out.push({ key: "pace", label: "Target pace", value: linePace });
      if (r.recovery) out.push({ key: "recovery", label: "Recovery", value: cap(r.recovery) + (/between/i.test(r.recovery) ? "" : " between reps") });
      return out;
    }, []);

    if (!rows.some(function (r) { return r.key === "pace"; })) {
      var guide = str(s.pace_guidance);
      var p = guide || (single ? "" : pace);
      if (p) {
        var idx = rows.map(function (r) { return r.key; }).lastIndexOf("reps");
        if (idx < 0) idx = rows.map(function (r) { return r.key; }).lastIndexOf("main");
        rows.splice(idx < 0 ? rows.length : idx + 1, 0, { key: "pace", label: "Target pace", value: guide ? guide.replace(/\s*per\s*km\b/gi, " /km") : p });
      }
    }

    cool.forEach(function (l) { rows.push({ key: "cooldown", label: "Cool-down", value: dropWord(l, /\s*\bcool[\s-]*down\b\s*/i) }); });

    // Guidance the coach typed into its own fields, word for word.
    var hr = str(s.heart_rate_guidance);
    if (hr) rows.push({ key: "hr", label: "Target heart rate", value: hr });
    var hasSteps = rows.length > 0;

    var dur = num(s.duration_minutes), dist = num(s.distance_km);
    var total = [dur ? Math.round(dur) + " min" : "", dist ? "≈ " + (Math.round(dist * 10) / 10) + " km" : ""].filter(Boolean).join(" · ");
    if (hasSteps && total) rows.push({ key: "total", label: "Total", value: total });
    lines(s.instructions).forEach(function (l) { rows.push({ key: "notes", label: "Instructions", value: l }); });
    if (notesLeft) rows.push({ key: "notes", label: "Coach notes", value: notesLeft });

    var summary = "";
    if (single) {
      var r0 = repeats[0];
      var wd = workDuration(r0.work);
      var rd = r0.recovery ? workDuration(r0.recovery) : "";
      summary = r0.reps + " × " + (wd || r0.work) + (rd ? ", " + rd + " recovery" : "");
    }

    return {
      name: str(s.title) || str(s.session_type) || "Workout",
      plainName: plainName(s),
      summary: summary,
      rows: rows
    };
  }

  // "Threshold intervals · 5 × 5 min, 90 s recovery" — the line under the title.
  function subtitle(session) {
    var d = describe(session);
    return [d.plainName, d.summary].filter(Boolean).join(" · ");
  }

  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  // <dl> of the rows. cls lets each screen style it; nothing when there are no steps.
  function rowsHtml(session, cls) {
    var d = describe(session);
    if (!d.rows.length) return "";
    var c = cls || "wb";
    return '<dl class="' + c + '">' + d.rows.map(function (r) {
      return '<div class="' + c + '-row ' + c + '-row--' + r.key + '"><dt>' + esc(r.label) + '</dt><dd>' + esc(r.value) + '</dd></div>';
    }).join("") + '</dl>';
  }

  var api = { describe: describe, subtitle: subtitle, plainName: plainName, rowsHtml: rowsHtml };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.AthlevoWorkoutBreakdown = api;
})(typeof window !== "undefined" ? window : null);
