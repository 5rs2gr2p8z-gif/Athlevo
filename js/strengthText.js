/*
 * Athlevo — a strength session as plain text (pure; window.AthlevoStrengthText).
 *
 * Coaches write strength sessions as text: in notes, in chat, in a spreadsheet. This turns one
 * pasted session into the strength programme js/strengthWorkout.js validates and stores, and back.
 *
 *   parse(text)   → { title, strength: { exercises, notes? }, asNotes: [lines kept as notes],
 *                     sessions: number of sessions the text seems to hold }
 *   format(value) → text that parses back to the same programme
 *   split(text)   → one { title, label, week, weekday, strength } per session, for a pasted week or block
 *
 * Understands, one exercise per line:
 *   Back squat 4x6 @ 60kg, rest 2 min          3x10 Push-ups
 *   A1. Split squat 3 sets of 8 each leg        Plank 3x30s, rest 45s
 *   Bench press 4 x 6-8 @ RPE 7 tempo 3-1-1     Row<TAB>3<TAB>10<TAB>40kg   (from a spreadsheet)
 * and an exercise name with its sets, reps, rest or notes on the lines below it. Headings
 * (Warm-up, Main, Core, "Superset", "3 rounds") group the exercises under them.
 *
 * Nothing the coach pasted is dropped silently: what is not a number we store (pounds, ranges,
 * cues) stays in the exercise's notes, and lines that fit nowhere are returned in asNotes.
 */
(function (root) {
  "use strict";

  var REPS = "(\\d{1,3}(?:\\s*-\\s*\\d{1,3})?(?:\\s*[\\/,]\\s*\\d{1,3})*|amrap|max|failure)";
  var UNIT = "(?:\\s*(seconds?|secs?|s|minutes?|mins?|meters?|metres?|m|reps?)\\b)?";
  var SIDE = "(?:\\s*(?:\\/|per|each|ea\\b|e\\/s|a)\\s*(?:side|leg|arm|way|direction)?s?\\b)?";
  var NOT_LOAD = "(?!\\d)(?!\\s*(?:kgs?|kilos?|lbs?|pounds?|%|rm\\b))";
  // Each returns the match with .sets, .reps, .unit and .side filled in.
  var PRESCRIPTIONS = [
    { re: new RegExp("\\bsets?\\s*[:=]\\s*(\\d{1,2})\\W+reps?\\s*[:=]\\s*" + REPS + NOT_LOAD + UNIT + SIDE, "i"), sets: 1, reps: 2, unit: 3 },
    { re: new RegExp("\\b" + REPS + "\\s*reps?" + SIDE + "\\s*(?:x|for|,)\\s*(\\d{1,2})\\s*sets?\\b", "i"), sets: 2, reps: 1 },
    { re: new RegExp("\\b(\\d{1,2})\\s*(?:sets?|rounds?)\\s*(?:of|x|,|-|:)?\\s*" + REPS + NOT_LOAD + UNIT + SIDE, "i"), sets: 1, reps: 2, unit: 3 },
    { re: new RegExp("(?:^|[^\\d.])(\\d{1,2})\\s*x\\s*" + REPS + NOT_LOAD + UNIT + SIDE, "i"), sets: 1, reps: 2, unit: 3 }
  ];
  var MARK = "\u0001";
  var SECTION = /^(warm[\s-]?up|main\b|activation|prep\b|preparation|mobility|core\b|accessor(?:y|ies)|assistance|plyo|power\b|finisher|conditioning|cool[\s-]?down|stretch|superset|super set|tri-?set|giant set|circuit|block\b|part\b)/i;
  var TOGETHER = /super\s?set|tri-?set|giant set|circuit|\brounds?\b/i;
  var SENTENCE = /^(rest|keep|take|focus|aim|try|make|do|don't|dont|stay|remember|repeat|then|if|when|use|avoid|stop|no|it|this|these|between|start|finish)\b/i;
  var SESSION = /^(?:day|session|workout)\s*(?:\d{1,2}|[a-e])\b/i;

  var DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
  var WEEKDAY = /^(mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b\s*(?=$|[:\-(,.|]|\d)/i;
  var WEEK = /^week\s*(\d{1,2})\b/i;
  function bare(raw) { return raw.trim().replace(/^#{1,6}\s*/, "").replace(/^(?:[-*\u2022\u25aa\u25e6\u00b7\u25cf])\s+/, ""); }
  // "Day 1: Lower body", "Session B", "Monday - Lower body": a line that starts a new session.
  function startsSession(line) { return (SESSION.test(line) || WEEKDAY.test(line)) && !/\d\s*x\s*\d/i.test(line); }

  function trimEdges(s) {
    s = String(s || "").replace(/\s+/g, " ").replace(/\(\s*\)|\[\s*\]/g, "").trim();
    var prev;
    do {
      prev = s;
      s = s.replace(/^[\s,;:|\-@.·]+/, "").replace(/^x(?=\s|$)/i, "").replace(/[\s,;:|\-@·]+$/, "");
      if (/^\([^()]*\)$/.test(s) || /^\[[^\[\]]*\]$/.test(s)) s = s.slice(1, -1);
    } while (s !== prev);
    return s;
  }
  function joinNotes(a, b) {
    a = trimEdges(a); b = trimEdges(b);
    return a && b ? a.replace(/\.$/, "") + ". " + b : a || b;
  }
  function words(s) { return s ? s.split(/\s+/).length : 0; }

  function normalize(text) {
    return String(text == null ? "" : text)
      .replace(/\r\n?/g, "\n").replace(/[\u00a0\u2007\u202f]/g, " ").replace(/[\u200b\ufeff]/g, "")
      .replace(/[\u2010-\u2015\u2212]/g, "-").replace(/[\u2018\u2019\u2032]/g, "'").replace(/[\u201c\u201d\u2033]/g, '"')
      .replace(/[\u00d7\u2715\u2716]/g, "x").replace(/\*\*|__|`/g, "");
  }

  function seconds(value, colon, unit) {
    var n = Number(value);
    if (colon != null) return n * 60 + Number(colon);
    if (/^(m|')/i.test(unit || "")) return Math.round(n * 60);
    if (unit) return Math.round(n);
    return n <= 10 ? Math.round(n * 60) : Math.round(n); // "rest 2" is minutes, "rest 90" is seconds
  }

  // Takes the rest, tempo and load out of a line. What it cannot store exactly stays in the line.
  function takeDetails(line, into) {
    var time = "(\\d{1,4}(?:\\.\\d)?)(?::(\\d{2}))?\\s*(seconds?|secs?|s|minutes?|mins?|m|'|\")?(?![\\w:])";
    var keep = [];
    function hold(m) { keep.push(m.trim()); return " "; }
    var s = line
      .replace(/\b(?:rest|recovery)\s*[:=]?\s*\d+\s*-\s*\d+\s*(?:seconds?|secs?|s|minutes?|mins?|m)?\b/gi, hold)
      .replace(/\b\d+\s*-\s*\d+\s*(?:seconds?|secs?|s|minutes?|mins?|m)\s*(?:rest|recovery)\b/gi, hold)
      .replace(/\brpe\s*[:=]?\s*\d+(?:\.\d)?\s*-\s*\d+(?:\.\d)?/gi, hold)
      .replace(/@?\s*\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?\s*(?:kgs?\b|%(?:\s*(?:of\s*)?1?\s*rm\b)?)/gi, hold)
      .replace(/\b(?:bw|bodyweight)\s*\+\s*\d+(?:\.\d+)?\s*(?:kgs?|lbs?)?\b/gi, hold)
      .replace(/@?\s*\d+(?:\.\d+)?\s*(?:lbs?|pounds?)\b/gi, hold)
      .replace(/\b\d{1,2}\s*x\s*\d+(?:\.\d+)?\s*(?:kgs?|lbs?)\b/gi, hold);

    if (into.rest_seconds == null) {
      s = s.replace(new RegExp("\\b(?:rest|recovery)\\s*(?:for|of|[:=])?\\s*" + time + "(?:\\s*(?:between|b\\/w)(?:\\s+(?:each|all))?\\s*(?:sets?|rounds?)?)?", "i"), function (m, a, b, u) {
        var v = seconds(a, b, u); if (v > 1800) return m; into.rest_seconds = v; return " ";
      });
    }
    if (into.rest_seconds == null) {
      s = s.replace(new RegExp("(?:^|[\\s,(|])" + time + "\\s*(?:rest|recovery)\\b(?:\\s*between(?:\\s+(?:each|all))?\\s*(?:sets?|rounds?)?)?", "i"), function (m, a, b, u) {
        var v = seconds(a, b, u); if (v > 1800) return m; into.rest_seconds = v; return " ";
      });
    }
    if (!into.tempo) {
      var beat = "([0-9x](?:\\s*[-\\/]\\s*[0-9x]){2,3}|[0-9x]{3,4})";
      s = s.replace(new RegExp("\\btempo\\s*[:=]?\\s*" + beat + "(?![\\w])", "i"), function (m, t) { into.tempo = t.replace(/\s+/g, "").toUpperCase(); return " "; });
      if (!into.tempo) s = s.replace(new RegExp("(?:^|\\s)" + beat + "\\s*tempo\\b", "i"), function (m, t) { into.tempo = t.replace(/\s+/g, "").toUpperCase(); return " "; });
    }
    [
      ["kg", /(?:@|\bat\b|\bwith\b|\bx\b|\bload\s*[:=]|\bweight\s*[:=])?\s*(\d+(?:\.\d+)?)\s*(?:kgs?|kilos?|kilograms?)\b/i, 1000],
      ["percent_1rm", /(?:@|\bat\b)?\s*(\d+(?:\.\d+)?)\s*%(?!\s*(?:effort|speed))(?:\s*(?:of\s*)?(?:1?\s*rm|max)\b)?/i, 150],
      ["rpe", /@?\s*\brpe\s*[:=@]?\s*(\d+(?:\.\d)?)/i, 10],
      ["rpe", /@\s*(\d{1,2}(?:\.5)?)(?![\d.:])(?!\s*(?:s|sec|min|m|kg|lb|%|rir)\b)/i, 10]
    ].forEach(function (l) {
      if (into.load) return;
      s = s.replace(l[1], function (m, v) {
        var n = Number(v);
        if (!(n > 0) || n > l[2]) return m;
        into.load = { type: l[0], value: n };
        return " ";
      });
    });
    return { text: s, keep: keep };
  }

  function takePrescription(s) {
    for (var i = 0; i < PRESCRIPTIONS.length; i += 1) {
      var p = PRESCRIPTIONS[i], m = p.re.exec(s);
      if (!m) continue;
      var sets = Number(m[p.sets]);
      if (sets < 1 || sets > 20) continue;
      var lead = /^[^\w]/.test(m[0]) && m.index + 1 <= s.length && !/^\d/.test(m[0]) ? m[0].charAt(0) : "";
      return { sets: sets, raw: m[p.reps], unit: p.unit ? m[p.unit] : null, side: hasSide(m[0]),
        text: s.slice(0, m.index) + lead + " " + MARK + " " + s.slice(m.index + m[0].length) };
    }
    return null;
  }
  function hasSide(s) { return /(?:\/|\bper\b|\beach\b|\bea\b|e\/s)\s*(?:side|leg|arm|way|direction)?s?\s*(?:x|for|,|\d|sets?|\s)*$/i.test(s) && /side|leg|arm|way|direction|each|\bea\b|e\/s|per/i.test(s); }

  // "8", "8-10", "30s", "8 each": the forms js/strengthWorkout.js stores.
  function repsValue(raw, unit, side) {
    var r = String(raw).toLowerCase().replace(/\s+/g, ""), note = "";
    if (r === "failure") return { reps: "Max", note: "To failure" };
    if (r === "amrap") return { reps: "AMRAP", note: side ? "Each side" : "" };
    if (r === "max") return { reps: "Max", note: side ? "Each side" : "" };
    if (/[\/,]/.test(r)) {
      var list = r.split(/[\/,]/).map(Number);
      note = "Reps by set: " + list.join(", ");
      r = Math.min.apply(null, list) + "-" + Math.max.apply(null, list);
      if (Math.min.apply(null, list) === Math.max.apply(null, list)) r = String(list[0]);
    }
    var u = String(unit || "").toLowerCase();
    var suffix = /^s/.test(u) ? "s" : /^min/.test(u) ? " min" : /^m/.test(u) ? "m" : "";
    if (suffix) return { reps: r + suffix, note: joinNotes(note, side ? "Each side" : "") };
    return { reps: r + (side ? " each" : ""), note: note };
  }

  function parse(text) {
    var out = [], asNotes = [], sessionNotes = [], title = "", section = "", sessions = 0;
    var group = null, rounds = null, letters = 0;  // the superset or circuit being read
    var pending = null;                            // a line that may be the name of what follows
    var blank = true, columns = null;

    function last() { return out[out.length - 1] || null; }
    function newGroup() { letters += 1; return { letter: "ABCDEFGHIJKLMNOPQRSTUVWXYZ".charAt((letters - 1) % 26), n: 0 }; }
    function settle() {
      if (!pending) return;
      var p = pending; pending = null;
      if (p.sets || p.reps) { asNotes.push(p.raw); addNote(p.raw, p.afterBlank); return; }
      if (!out.length && !title && words(p.name) <= 10) { title = p.name; return; }
      if (p.afterBlank && words(p.name) <= 5) { startSection(p.name); return; }
      asNotes.push(p.raw);
      addNote(p.raw, p.afterBlank);
    }
    function addNote(note, detached) {
      if (last() && !detached) last().notes = joinNotes(last().notes, note);
      else sessionNotes.push(trimEdges(note));
    }
    function startSection(name) { section = trimEdges(name).slice(0, 40); group = null; rounds = null; }
    function add(e) {
      if (section) e.section = section;
      if (!e.group && group) { group.n += 1; e.group = group.letter + group.n; }
      if (!e.load) e.load = { type: "none" };
      if (!e.notes) delete e.notes;
      e.name = e.name.charAt(0).toUpperCase() + e.name.slice(1);
      e.id = "e" + (out.length + 1);
      out.push(e);
    }
    function build(name, p, d, note, label) {
      var r = repsValue(p.raw, p.unit, p.side);
      var e = { name: name.slice(0, 80), sets: p.sets, reps: r.reps, notes: joinNotes(r.note, note) };
      if (d.load) e.load = d.load;
      if (d.rest_seconds != null) e.rest_seconds = d.rest_seconds;
      if (d.tempo) e.tempo = d.tempo;
      if (label) e.group = label;
      add(e);
    }

    normalize(text).split("\n").forEach(function (rawLine) {
      var raw = rawLine.trim();
      if (!raw || /^[-=_*\s]+$/.test(raw)) {
        blank = true;
        if (group && group.n) { group = null; rounds = null; }
        return;
      }
      var afterBlank = blank;
      blank = false;

      // ── rows copied from a spreadsheet ──
      if (rawLine.indexOf("\t") >= 0) {
        var cells = rawLine.split("\t").map(function (c) { return c.trim(); });
        if (/exercise|movement|name/i.test(cells.join(" ")) && /sets?/i.test(cells.join(" "))) {
          columns = cells.map(function (c) {
            return /exercise|movement|name/i.test(c) ? "name" : /set/i.test(c) ? "sets" : /rep|time|duration/i.test(c) ? "reps" : /rest/i.test(c) ? "rest" :
              /load|weight|kg|intensity/i.test(c) ? "load" : /rpe/i.test(c) ? "rpe" : /tempo/i.test(c) ? "tempo" : "notes";
          });
          return;
        }
        var cols = columns || ["name", "sets", "reps", "load", "rest"].concat(cells.slice(5).map(function () { return "notes"; }));
        var row = {};
        cells.forEach(function (c, i) { if (c) row[cols[i] || "notes"] = row[cols[i]] ? row[cols[i]] + ", " + c : c; });
        if (row.name && /^\d{1,2}$/.test(row.sets || "") && row.reps) {
          settle();
          raw = row.name + " " + row.sets + "x" + row.reps + (row.load ? " @ " + (/^\d+(\.\d+)?$/.test(row.load) ? row.load + "kg" : row.load) : "") +
            (row.rpe ? " RPE " + row.rpe.replace(/rpe\s*/i, "") : "") + (row.rest ? ", rest " + row.rest.replace(/rest\s*/i, "") : "") +
            (row.tempo ? ", tempo " + row.tempo.replace(/tempo\s*/i, "") : "") + (row.notes ? ", " + row.notes : "");
        } else raw = cells.filter(Boolean).join(" ");
      }

      var heading = /^#{1,6}\s*/.test(raw) || /:$/.test(raw) || (raw.length > 3 && raw === raw.toUpperCase() && /[A-Z]{3}/.test(raw) && !/\d/.test(raw));
      var line = raw.replace(/^#{1,6}\s*/, "").replace(/^(?:[-*\u2022\u25aa\u25e6\u00b7\u25cf]|\d{1,2}[.)])\s+/, "");
      var label = null;
      line = line.replace(/^([A-Ha-h])\s?([1-9])\s*[.):\-]?\s+(?=\S)/, function (m, a, b) { label = a.toUpperCase() + b; return ""; });
      if (!label) line = line.replace(/^[A-H][.)]\s+(?=[A-Za-z\d])/, "");

      if (startsSession(line)) {
        settle(); sessions += 1;
        if (!title && !out.length) title = trimEdges(line); else startSection(line);
        return;
      }

      // ── "Notes: …", "Cue: …" ──
      var labelled = /^(notes?|cues?|coaching(?: cues?)?|instructions?|tips?|focus|goal|purpose)\s*[:\-]\s*(.+)$/i.exec(line);
      if (labelled) {
        if (pending && !(pending.sets || pending.reps)) {
          if (!out.length && !title) settle(); else { pending.notes = joinNotes(pending.notes, labelled[2]); return; }
        }
        addNote(labelled[2], afterBlank || !last());
        return;
      }

      // ── headings ──
      var isSection = SECTION.test(line) || /^\d{1,2}\s*rounds?\b/i.test(line);
      var d = {}, taken = takeDetails(line, d), p = takePrescription(taken.text);
      if (!p && (isSection || (heading && !/^(sets?|reps?|rest|load|weight|tempo|rpe)\b/i.test(line)))) {
        settle();
        var count = /(\d{1,2})\s*(?:rounds?|sets?)\b/i.exec(line) || /\bx\s*(\d{1,2})\s*:?$/i.exec(line);
        var name = trimEdges(line.replace(/\(?\s*(?:x\s*\d{1,2}|\d{1,2}\s*(?:rounds?|sets?)(?:\s*of)?)\s*\)?\s*:?\s*$/i, ""));
        if (!isSection && !out.length && !title && !section) title = trimEdges(line);
        else {
          startSection(name || (count ? count[1] + " rounds" : line));
          if (TOGETHER.test(line)) group = newGroup();
          if (count) rounds = Math.min(20, Math.max(1, Number(count[1])));
          if (d.rest_seconds != null) sessionNotes.push(trimEdges(section + ": rest " + d.rest_seconds + "s between rounds"));
        }
        return;
      }

      // ── an exercise with its sets and reps ──
      if (p) {
        var parts = p.text.split(MARK), before = trimEdges(parts[0]), after = parts.slice(1).join(" ");
        // "bodyweight" is a load after the numbers, but part of the name in "Bodyweight squat 3x15".
        if (!d.load) after = after.replace(/(?:@|\bat\b)?\s*\b(?:bw|body\s?weight)\b/i, function () { d.load = { type: "bodyweight" }; return " "; });
        var rest = taken.keep.concat(trimEdges(after)).filter(Boolean).map(trimEdges).join(", ");
        if (!before && pending && !(pending.sets || pending.reps)) {
          var named = pending; pending = null;
          build(named.name, p, Object.assign({}, named.details, d), joinNotes(named.notes, rest), named.label || label);
          return;
        }
        if (!before) {
          var cut = /\s-\s|[,;(|]/.exec(trimEdges(after));
          var tail = trimEdges(after);
          before = trimEdges(cut ? tail.slice(0, cut.index) : tail);
          rest = taken.keep.concat(cut ? trimEdges(tail.slice(cut.index)) : "").filter(Boolean).map(trimEdges).join(", ");
        }
        settle();
        if (before && /[a-z]/i.test(before)) { build(before, p, d, rest, label); return; }
        // Numbers with no name anywhere: more work for the exercise above, kept as its note.
        asNotes.push(raw); addNote(raw, false);
        return;
      }

      // ── one part of the exercise above: "Sets: 4", "Reps: 8", "Rest: 2 min", "RPE 7" ──
      var one = /^(sets?|reps?)\s*[:=]\s*(.+)$/i.exec(line);
      if (one && pending) {
        if (/^set/i.test(one[1])) pending.sets = parseInt(one[2], 10) || null;
        else pending.reps = one[2];
        if (pending.sets && pending.reps) {
          var whole = takePrescription(pending.sets + "x" + pending.reps), n = pending;
          pending = null;
          if (whole) build(n.name, whole, n.details, n.notes, n.label);
          else { asNotes.push(n.raw); sessionNotes.push(n.raw); }
        }
        return;
      }
      var left = trimEdges(taken.text.replace(/^\s*(?:load|weight|intensity)\s*[:=]?/i, ""));
      if (!d.load && /^(?:bw|body\s?weight)$/i.test(left)) { d.load = { type: "bodyweight" }; left = ""; }
      if (!left && (d.load || d.tempo || d.rest_seconds != null || taken.keep.length)) {
        var target = pending ? pending.details : last();
        if (target) {
          if (d.load && (!target.load || target.load.type === "none")) target.load = d.load;
          if (d.tempo && !target.tempo) target.tempo = d.tempo;
          if (d.rest_seconds != null && target.rest_seconds == null) target.rest_seconds = d.rest_seconds;
          if (taken.keep.length) { if (pending) pending.notes = joinNotes(pending.notes, taken.keep.join(", ")); else addNote(taken.keep.join(", ")); }
        } else sessionNotes.push(raw);
        return;
      }

      // ── one set, or one exercise of a circuit: "Bike 5 min", "10 push-ups", "Push-ups x 10" ──
      if (words(left) <= 7 && !SENTENCE.test(left)) {
        var single = new RegExp("^" + REPS + UNIT + SIDE + "\\s+(?:of\\s+)?([a-z].*)$", "i").exec(left), nameAt = 3;
        if (!single) {
          single = new RegExp("^(.*?[a-z)])\\s*(?:x|-|:|,|\\s)\\s*" + REPS + "\\s*(seconds?|secs?|s|minutes?|mins?|meters?|metres?|m|reps?)" + SIDE + "$", "i").exec(left) ||
            new RegExp("^(.*?[a-z)])\\s+x\\s*" + REPS + UNIT + SIDE + "$", "i").exec(left);
          nameAt = 1;
        }
        if (single && /[a-z]{2}/i.test(single[nameAt])) {
          settle();
          var shift = nameAt === 1 ? 1 : 0;
          build(trimEdges(single[nameAt]), { sets: rounds || 1, raw: single[1 + shift], unit: single[2 + shift], side: hasSide(left) || /\b(?:each|per)\s+(?:side|leg|arm)\b/i.test(left) }, d, taken.keep.join(", "), label);
          return;
        }
      }

      settle();
      pending = { raw: raw, name: trimEdges(left), details: d, notes: taken.keep.join(", "), label: label, afterBlank: afterBlank };
      if (SENTENCE.test(left) || words(left) > 10) {
        pending = null;
        asNotes.push(raw);
        addNote(raw, afterBlank);
      }
    });

    if (pending) {
      var end = pending; pending = null;
      if (!out.length && !title) title = end.name;
      else { asNotes.push(end.raw); addNote(end.raw, end.afterBlank); }
    }
    var strength = { exercises: out };
    var notes = sessionNotes.filter(Boolean).join("\n");
    if (notes) strength.notes = notes;
    return { title: title.slice(0, 120), strength: strength, asNotes: asNotes, sessions: Math.max(1, sessions) };
  }

  // A pasted week or block, one piece per session. Lines above the first heading stay with the first
  // session, unless they hold exercises of their own. Weeks count from 0, weekday 0 is Monday.
  function split(text) {
    var parts = [], intro = [], week = null, firstWeek = null, current = null;
    normalize(text).split("\n").forEach(function (raw) {
      var line = bare(raw), wk = !/\d\s*x\s*\d/i.test(line) && WEEK.exec(line);
      if (wk) {
        if (firstWeek == null) firstWeek = Number(wk[1]);
        week = Math.max(0, Number(wk[1]) - firstWeek);
        line = trimEdges(line.slice(wk[0].length));
        if (!startsSession(line)) { current = null; if (line) intro.push(line); return; }
      }
      if (startsSession(line)) {
        var day = WEEKDAY.exec(line), label = (day || SESSION.exec(line))[0].trim();
        current = { label: label, title: trimEdges(line.slice(label.length).replace(/^[\s).\]]+/, "")).slice(0, 120), week: week || 0,
          weekday: day ? DAYS.indexOf(day[1].slice(0, 3).toLowerCase()) : null, lines: [] };
        parts.push(current);
        return;
      }
      (current ? current.lines : intro).push(raw);
    });
    var before = intro.join("\n").trim();
    if (before && parts.length) {
      if (parse(before).strength.exercises.length) parts.unshift({ label: "", title: "", week: 0, weekday: null, lines: intro });
      else parts[0].intro = before.replace(/\s*\n\s*/g, ". ");
    }
    return parts.map(function (p) {
      var read = parse(p.lines.join("\n")), notes = [p.intro, read.strength.notes].filter(Boolean).join("\n");
      if (notes) read.strength.notes = notes;
      return { title: p.title || read.title || (p.weekday == null ? p.label : "") || "Strength", label: p.label, week: p.week, weekday: p.weekday, strength: read.strength };
    });
  }

  function format(value) {
    var lines = [], section = "";
    ((value && value.exercises) || []).forEach(function (e) {
      if ((e.section || "") !== section) {
        section = e.section || "";
        if (lines.length) lines.push("");
        if (section) lines.push(section + ":");
      }
      var load = e.load || {}, bits = [];
      var line = (e.group ? e.group + ". " : "") + e.name + " " + e.sets + "x" + e.reps;
      if (load.type === "bodyweight") line += " bodyweight";
      else if (load.type === "kg") line += " @ " + load.value + "kg";
      else if (load.type === "percent_1rm") line += " @ " + load.value + "%";
      else if (load.type === "rpe") line += " @ RPE " + load.value;
      if (e.rest_seconds != null && e.rest_seconds !== "") bits.push("rest " + e.rest_seconds + "s");
      if (e.tempo) bits.push("tempo " + e.tempo);
      if (e.notes) bits.push(e.notes);
      lines.push(line + (bits.length ? ", " + bits.join(", ") : ""));
    });
    if (value && value.notes) lines.push("", "Notes: " + String(value.notes).replace(/\s*\n\s*/g, ". "));
    return lines.join("\n");
  }

  root.AthlevoStrengthText = { parse: parse, format: format, split: split };
})(typeof globalThis !== "undefined" ? globalThis : typeof window !== "undefined" ? window : this);
