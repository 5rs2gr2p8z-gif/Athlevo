/*
 * ═════════════════════════════════════════════
 *  Athlevo — Athlete Assessment Report view
 * ═════════════════════════════════════════════
 *
 *  One renderer for the report, used by the athlete (their published report) and by the coach (preview of a draft or a
 *  published version). Pure: report data in, HTML string out. Every piece of text is escaped. Mobile first.
 *
 *    AthlevoAssessmentView.html(report, { athleteName, preview })
 *    AthlevoAssessmentView.ensureStyle()
 *
 *  report = { sections:[{key,title,items}], score, engine, progress, published_at, version_no, is_baseline, coach_name }
 *  Items: { id, kind:"text"|"stat"|"series", label:"measured"|"estimated"|"coach"|"ai"|"unavailable", text|name,value,unit,sub|points }
 */
(function (root) {
  "use strict";

  var STYLE_ID = "athlevo-assessment-view-css";
  var LABEL_NAMES = { measured: "Measured", reported: "Athlete's answer", estimated: "Estimated", coach: "Coach observation", ai: "AI-assisted", suggested: "Suggested", unavailable: "Unavailable" };
  var PHASE_COPY = {
    base: "Build the aerobic foundation.", build: "Raise the training load step by step.", specific: "Train for the demands of the target race.",
    peak: "Sharpen and hold fitness.", taper: "Reduce load and arrive fresh.", recovery: "Absorb the work and restore energy.",
    maintenance: "Hold fitness with less stress.", "return": "Return to training with care."
  };
  var METRIC_NAMES = { score_overall: "Athlevo Score", weekly_km_avg: "Average weekly distance (km)", longest_run_km: "Longest run (km)", runs_per_week: "Runs per week" };

  var CSS = [
    ".asr{--asr-ink:var(--ink1,#14161a);--asr-sub:var(--ink2,#5b6068);--asr-line:var(--border,rgba(20,22,26,.1));--asr-card:var(--card,#fff);--asr-bg:var(--card2,#f4f4f2);",
    "color:var(--asr-ink);font-family:var(--sans,-apple-system,BlinkMacSystemFont,'SF Pro Text','Inter',system-ui,sans-serif);line-height:1.45;max-width:760px;margin:0 auto;padding:0 0 24px;-webkit-font-smoothing:antialiased}",
    ".asr *{box-sizing:border-box}",
    ".asr-cover{padding:28px 20px 24px;border-radius:22px;background:linear-gradient(160deg,#16181d,#2a2e36);color:#fff;margin:0 0 14px}",
    ".asr-eyebrow{font-size:11px;letter-spacing:.14em;text-transform:uppercase;font-weight:700;opacity:.7}",
    ".asr-title{font-family:var(--serif,Georgia,serif);font-size:34px;line-height:1.08;font-weight:500;margin:10px 0 6px;letter-spacing:-.01em}",
    ".asr-meta{font-size:14px;opacity:.8;display:flex;flex-wrap:wrap;gap:4px 14px;margin-top:10px}",
    ".asr-badge{display:inline-block;padding:3px 9px;border-radius:999px;background:rgba(255,255,255,.16);font-size:12px;font-weight:600}",
    ".asr-draft{display:block;margin:0 0 14px;padding:10px 14px;border-radius:14px;background:#fff6dd;color:#6b4d00;font-size:13px;font-weight:600}",
    ".asr-card{background:var(--asr-card);border:1px solid var(--asr-line);border-radius:20px;padding:20px 18px;margin:0 0 14px}",
    ".asr-h{margin:0 0 14px;font-size:13px;letter-spacing:.08em;text-transform:uppercase;font-weight:700;color:var(--asr-sub)}",
    ".asr-p{margin:0 0 12px;font-size:16px;line-height:1.5}.asr-p:last-child{margin-bottom:0}",
    ".asr-p--na{color:var(--asr-sub);font-style:italic}",
    ".asr-tag{display:inline-block;vertical-align:1px;margin-right:8px;padding:2px 8px;border-radius:999px;font-size:10.5px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;white-space:nowrap;border:1px solid transparent}",
    ".asr-tag--measured{background:#eceef2;color:#2d3340}.asr-tag--reported{background:#eceef2;color:#2d3340}.asr-tag--estimated{background:#e5eefc;color:#1f4f9e}.asr-tag--coach{background:#e3f4e9;color:#1c6a3a}",
    ".asr-tag--ai{background:#efe7fb;color:#5b34a3}.asr-tag--suggested{background:#fbf0dc;color:#7a4f00}.asr-tag--unavailable{background:transparent;color:#7a7f87;border:1px dashed #b9bdc4}",
    ".asr-stats{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin:0 0 14px}",
    ".asr-stat{background:var(--asr-bg);border-radius:16px;padding:14px 14px 12px}",
    ".asr-stat-v{font-family:var(--serif,Georgia,serif);font-size:30px;line-height:1.05;font-weight:500;letter-spacing:-.01em}",
    ".asr-stat-u{font-size:13px;color:var(--asr-sub);margin-left:4px;font-family:var(--sans,system-ui,sans-serif)}",
    ".asr-stat-n{margin-top:6px;font-size:13px;font-weight:600;line-height:1.3}",
    ".asr-stat-s{margin-top:2px;font-size:12px;color:var(--asr-sub)}",
    ".asr-hero{display:grid;justify-items:center;gap:6px;padding:6px 0 14px}",
    ".asr-ring{position:relative;width:176px;height:176px}.asr-ring svg{display:block;width:100%;height:100%}",
    ".asr-ring-n{position:absolute;inset:0;display:grid;place-items:center;align-content:center;text-align:center}",
    ".asr-ring-n b{font-family:var(--serif,Georgia,serif);font-size:54px;line-height:1;font-weight:500}.asr-ring-n span{font-size:12px;color:var(--asr-sub);margin-top:2px}",
    ".asr-ring-build{font-family:var(--serif,Georgia,serif);font-size:28px}",
    ".asr-cap{font-size:13px;color:var(--asr-sub);text-align:center}",
    ".asr-warn{margin:8px 0 0;padding:10px 12px;border-radius:12px;background:#fff6dd;color:#6b4d00;font-size:13px}",
    ".asr-bars{display:grid;gap:12px;margin-top:6px}",
    ".asr-bar-top{display:flex;justify-content:space-between;font-size:14px;margin-bottom:5px}.asr-bar-top span:last-child{font-weight:700}",
    ".asr-bar-top .asr-b{color:var(--asr-sub);font-weight:600;font-style:italic}",
    ".asr-track{height:8px;border-radius:99px;background:var(--asr-bg);overflow:hidden}.asr-fill{height:100%;border-radius:99px;background:var(--asr-ink)}",
    ".asr-fill--b{background:repeating-linear-gradient(90deg,#c9ccd2 0 6px,transparent 6px 10px);width:100%}",
    ".asr-chart{margin:4px 0 14px}.asr-chart-n{font-size:13px;font-weight:600;margin-bottom:8px}",
    ".asr-chart svg{display:block;width:100%;height:auto}",
    ".asr-phase{display:flex;align-items:center;gap:14px;padding:16px;border-radius:16px;background:var(--asr-ink);color:#fff;margin:0 0 14px}",
    ".asr-phase b{font-family:var(--serif,Georgia,serif);font-size:28px;font-weight:500}.asr-phase span{font-size:14px;opacity:.8}",
    ".asr-strip{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin:0 0 14px}",
    ".asr-ms{display:grid;gap:10px;margin:0 0 6px;padding:0;list-style:none}",
    ".asr-ms li{display:grid;grid-template-columns:22px 1fr;gap:10px;padding:12px;border:1px solid var(--asr-line);border-radius:14px;align-items:start}",
    ".asr-ms i{width:20px;height:20px;border-radius:50%;border:2px solid #b9bdc4;display:block;margin-top:1px}.asr-ms i.on{background:#1c6a3a;border-color:#1c6a3a}",
    ".asr-ms b{display:block;font-size:15px;font-weight:600}.asr-ms small{display:block;color:var(--asr-sub);font-size:12.5px;margin-top:3px}",
    ".asr-quote{margin:0;padding:6px 0 6px 16px;border-left:3px solid var(--asr-ink);font-family:var(--serif,Georgia,serif);font-size:20px;line-height:1.4}",
    ".asr-sign{margin-top:14px;font-size:14px;color:var(--asr-sub)}",
    ".asr-prog{display:grid;gap:8px}.asr-prog-row{display:flex;justify-content:space-between;gap:10px;font-size:15px;padding:8px 0;border-bottom:1px solid var(--asr-line)}",
    ".asr-prog-row:last-child{border-bottom:0}.asr-up{color:#1c6a3a;font-weight:700}.asr-down{color:#a0342a;font-weight:700}",
    ".asr-legend{display:grid;gap:8px;font-size:13px;color:var(--asr-sub)}.asr-legend div{display:flex;gap:10px;align-items:baseline}",
    ".asr-foot{font-size:12px;color:var(--asr-sub);text-align:center;margin-top:8px}",
    "@media(min-width:560px){.asr-stats{grid-template-columns:repeat(3,minmax(0,1fr))}.asr-strip{grid-template-columns:repeat(4,minmax(0,1fr))}.asr-title{font-size:40px}.asr-cover{padding:34px 28px 30px}}"
  ].join("");

  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function ensureStyle() {
    if (!root.document || root.document.getElementById(STYLE_ID)) return;
    var el = root.document.createElement("style");
    el.id = STYLE_ID; el.textContent = CSS;
    root.document.head.appendChild(el);
  }
  function fmtDate(v) {
    if (!v) return "";
    var d = new Date(String(v).slice(0, 10) + "T00:00:00Z");
    if (isNaN(d.getTime())) return String(v);
    return d.toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  }
  function tag(label) {
    var l = LABEL_NAMES[label] ? label : "unavailable";
    return '<span class="asr-tag asr-tag--' + l + '">' + LABEL_NAMES[l] + '</span>';
  }
  function range(r, unit) {
    if (!r || r.min == null || r.max == null) return null;
    var text = r.min === r.max ? String(r.min) : r.min + "–" + r.max;
    return text + (unit ? " " + unit : "");
  }

  function scoreHtml(score) {
    if (!score || score.status === "unavailable") {
      return '<div class="asr-hero"><div class="asr-ring"><div class="asr-ring-n"><b class="asr-ring-build">Unavailable</b></div></div><p class="asr-cap">' + esc((score && score.reason) || "No Athlevo Score has been saved yet.") + '</p></div>';
    }
    var valid = score.status === "valid" && score.overall != null;
    var C = 2 * Math.PI * 78, off = valid ? C * (1 - Math.max(0, Math.min(100, score.overall)) / 100) : C;
    var ring = '<svg viewBox="0 0 176 176" role="img" aria-label="' + (valid ? "Athlevo Score " + esc(score.overall) + " out of 100" : "Athlevo Score is still building") + '">' +
      '<circle cx="88" cy="88" r="78" fill="none" stroke="rgba(20,22,26,.08)" stroke-width="10"/>' +
      (valid ? '<circle cx="88" cy="88" r="78" fill="none" stroke="currentColor" stroke-width="10" stroke-linecap="round" stroke-dasharray="' + C.toFixed(1) + '" stroke-dashoffset="' + off.toFixed(1) + '" transform="rotate(-90 88 88)"/>' : '') + '</svg>';
    var center = valid ? '<b>' + esc(score.overall) + '</b><span>of 100</span>' : '<b class="asr-ring-build">Building</b><span>not enough data yet</span>';
    var bars = (score.components || []).map(function (c) {
      var b = c.score == null;
      return '<div><div class="asr-bar-top"><span>' + esc(c.label) + '</span><span' + (b ? ' class="asr-b"' : '') + '>' + (b ? 'Building' : esc(c.score)) + '</span></div>' +
        '<div class="asr-track"><div class="' + (b ? 'asr-fill asr-fill--b' : 'asr-fill') + '"' + (b ? '' : ' style="width:' + Math.max(2, Math.min(100, c.score)) + '%"') + '></div></div></div>';
    }).join("");
    return '<div class="asr-hero"><div class="asr-ring">' + ring + '<div class="asr-ring-n">' + center + '</div></div>' +
      '<div class="asr-cap">' + tag("estimated") + 'Snapshot ' + esc(fmtDate(score.snapshot_date)) + (score.model_version ? ' · ' + esc(score.model_version) : '') + (score.data_coverage ? ' · ' + esc(score.data_coverage) : '') + '</div></div>' +
      (score.stale ? '<div class="asr-warn">This score is ' + esc(score.age_days) + ' days old. It updates when the athlete opens the app.</div>' : '') +
      '<div class="asr-bars">' + bars + '</div>';
  }

  function seriesHtml(item) {
    var pts = item.points || [];
    if (!pts.length) return "";
    var W = 320, H = 110, pad = 6, max = Math.max.apply(null, pts.map(function (p) { return p.value; }).concat([1]));
    var bw = (W - pad * 2) / pts.length;
    var bars = pts.map(function (p, i) {
      var h = Math.max(p.value > 0 ? 3 : 0, (H - 26) * (p.value / max));
      return '<rect x="' + (pad + i * bw + bw * 0.14).toFixed(1) + '" y="' + (H - 18 - h).toFixed(1) + '" width="' + (bw * 0.72).toFixed(1) + '" height="' + h.toFixed(1) + '" rx="3" fill="currentColor" opacity="' + (i === pts.length - 1 ? 1 : .55) + '"/>';
    }).join("");
    return '<div class="asr-chart"><div class="asr-chart-n">' + tag(item.label) + esc(item.name) + (item.unit ? ' (' + esc(item.unit) + ')' : '') + '</div>' +
      '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(item.name) + '">' + bars +
      '<text x="' + pad + '" y="' + (H - 3) + '" font-size="10" fill="#6b7078">' + esc(pts[0].label) + '</text>' +
      '<text x="' + (W - pad) + '" y="' + (H - 3) + '" font-size="10" text-anchor="end" fill="#6b7078">' + esc(pts[pts.length - 1].label) + '</text>' +
      '<text x="' + (W - pad) + '" y="10" font-size="10" text-anchor="end" fill="#6b7078">max ' + esc(max) + '</text></svg></div>';
  }

  function itemsHtml(items) {
    var stats = [], rest = [];
    (items || []).forEach(function (i) { (i.kind === "stat" ? stats : rest).push(i); });
    var out = "";
    if (stats.length) {
      out += '<div class="asr-stats">' + stats.map(function (s) {
        return '<div class="asr-stat"><div class="asr-stat-v">' + esc(s.value) + (s.unit ? '<span class="asr-stat-u">' + esc(s.unit) + '</span>' : '') + '</div>' +
          '<div class="asr-stat-n">' + esc(s.name) + '</div>' + (s.sub ? '<div class="asr-stat-s">' + esc(s.sub) + '</div>' : '') + '<div class="asr-stat-s" style="margin-top:6px">' + tag(s.label) + '</div></div>';
      }).join("") + '</div>';
    }
    rest.forEach(function (i) {
      if (i.kind === "series") out += seriesHtml(i);
      else out += '<p class="asr-p' + (i.label === "unavailable" ? ' asr-p--na' : '') + '">' + tag(i.label) + esc(i.text) + '</p>';
    });
    return out;
  }

  function engineHtml(key, engine) {
    if (!engine) return "";
    if (key === "phase" && engine.phase && engine.phase.value) {
      return '<div class="asr-phase"><div><b>' + esc(engine.phase.label) + '</b><br><span>' + esc(PHASE_COPY[engine.phase.value] || "") + '</span></div></div>';
    }
    if (key === "workload") {
      var cells = [
        ["Runs per week", range(engine.runs_per_week)], ["Weekly distance", range(engine.weekly_km, "km")],
        ["Strength", range(engine.strength_sessions, "per week")], ["Long run", engine.long_run_km != null ? engine.long_run_km + " km" : null]
      ];
      if (cells.every(function (c) { return !c[1]; })) return "";
      return '<div class="asr-strip">' + cells.map(function (c) {
        return '<div class="asr-stat"><div class="asr-stat-v" style="font-size:' + (c[1] && c[1].length > 9 ? 22 : 28) + 'px">' + (c[1] ? esc(c[1]) : '<span style="font-size:15px;color:#7a7f87">Unavailable</span>') + '</div><div class="asr-stat-n">' + esc(c[0]) + '</div></div>';
      }).join("") + '</div>';
    }
    if (key === "milestones" && engine.milestones && engine.milestones.length) {
      return '<ul class="asr-ms">' + engine.milestones.map(function (m) {
        var target = m.metric && m.target != null ? esc(METRIC_NAMES[m.metric] || m.metric) + ': ' + esc(m.target) : "";
        var bits = [target, m.target_date ? 'by ' + esc(fmtDate(m.target_date)) : ""].filter(Boolean).join(" · ");
        return '<li><i></i><div><b>' + esc(m.text) + '</b>' + (bits ? '<small>' + bits + '</small>' : '') + '<small>' + tag(m.label || "coach") + '</small></div></li>';
      }).join("") + '</ul>';
    }
    return "";
  }

  function progressHtml(p) {
    if (!p) return "";
    function chg(v) { return v == null ? "" : '<span class="' + (v > 0 ? 'asr-up' : v < 0 ? 'asr-down' : '') + '"> ' + (v > 0 ? '+' : '') + esc(v) + '</span>'; }
    var rows = [];
    if (p.score && p.score.to != null) rows.push('<div class="asr-prog-row"><span>Athlevo Score</span><span>' + (p.score.from != null ? esc(p.score.from) + ' → ' : '') + esc(p.score.to) + chg(p.score.change) + '</span></div>');
    (p.components || []).forEach(function (c) {
      if (c.from != null && c.to != null) rows.push('<div class="asr-prog-row"><span>' + esc(c.label) + '</span><span>' + esc(c.from) + ' → ' + esc(c.to) + chg(c.change) + '</span></div>');
    });
    [["weekly_km_avg", "Weekly distance (km)"], ["runs_per_week", "Runs per week"], ["longest_run_km", "Longest run (km)"]].forEach(function (m) {
      var r = p[m[0]];
      if (r && r.from != null && r.to != null) rows.push('<div class="asr-prog-row"><span>' + m[1] + '</span><span>' + esc(r.from) + ' → ' + esc(r.to) + '</span></div>');
    });
    (p.milestones || []).forEach(function (m) {
      if (m.met != null) rows.push('<div class="asr-prog-row"><span>' + esc(m.text) + '</span><span class="' + (m.met ? 'asr-up' : '') + '">' + (m.met ? 'Met' : 'Not yet') + '</span></div>');
    });
    return '<section class="asr-card"><h2 class="asr-h">Since your baseline</h2><p class="asr-cap" style="text-align:left;margin:0 0 8px">Compared with version ' + esc(p.baseline_version) + (p.baseline_date ? ', ' + esc(fmtDate(p.baseline_date)) : '') + '. These figures are calculated by Athlevo, not written by AI.</p><div class="asr-prog">' + rows.join("") + '</div></section>';
  }

  function html(report, opts) {
    ensureStyle();
    opts = opts || {};
    if (!report) return "";
    var title = opts.athleteName ? esc(opts.athleteName) : "Athlete Assessment";
    var sections = report.sections || [];
    var body = sections.map(function (s) {
      if (s.key === "score") return '<section class="asr-card" id="asr-score"><h2 class="asr-h">' + esc(s.title) + '</h2>' + scoreHtml(report.score) + '</section>';
      if (s.key === "message") {
        var m = (s.items || []).filter(function (i) { return i.label !== "unavailable"; });
        return '<section class="asr-card"><h2 class="asr-h">' + esc(s.title) + '</h2>' +
          (m.length ? m.map(function (i) { return '<blockquote class="asr-quote">' + esc(i.text) + '</blockquote>'; }).join("") + '<div class="asr-sign">' + (report.coach_name ? esc(report.coach_name) + ', ' : '') + 'your coach</div>' : itemsHtml(s.items)) + '</section>';
      }
      var inner = engineHtml(s.key, report.engine);
      var items = s.items || [];
      if (inner && (s.key === "phase" || s.key === "workload" || s.key === "milestones")) items = items.filter(function (i) { return i.label !== "unavailable"; });
      return '<section class="asr-card"><h2 class="asr-h">' + esc(s.title) + '</h2>' + inner + itemsHtml(items) + '</section>';
    }).join("");
    var legend = '<section class="asr-card"><h2 class="asr-h">How to read this report</h2><div class="asr-legend">' +
      '<div>' + tag("measured") + '<span>Recorded by a device or reported by you.</span></div>' +
      '<div>' + tag("estimated") + '<span>Calculated by Athlevo\'s own models, such as the Athlevo Score.</span></div>' +
      '<div>' + tag("coach") + '<span>Written or approved by your coach.</span></div>' +
      '<div>' + tag("ai") + '<span>Interpretation drafted by AI from the data above and reviewed by your coach.</span></div>' +
      '<div>' + tag("unavailable") + '<span>We do not have this information yet. Nothing has been guessed.</span></div></div></section>';
    return '<article class="asr" aria-label="Athlete assessment">' +
      (opts.preview ? '<div class="asr-draft">Preview. This is how the athlete will see the report once you publish it.</div>' : '') +
      '<header class="asr-cover"><div class="asr-eyebrow">Athlevo · Athlete Assessment</div><h1 class="asr-title">' + title + '</h1>' +
      '<div class="asr-meta">' + (report.published_at ? '<span>' + esc(fmtDate(report.published_at)) + '</span>' : '') + (report.version_no ? '<span>Version ' + esc(report.version_no) + '</span>' : '') +
      (report.is_baseline ? '<span class="asr-badge">Baseline</span>' : '') + (report.coach_name ? '<span>Prepared by ' + esc(report.coach_name) + '</span>' : '') + '</div></header>' +
      progressHtml(report.progress) + body + legend +
      '<div class="asr-foot">Private to you and your coaching team.</div></article>';
  }

  root.AthlevoAssessmentView = { html: html, ensureStyle: ensureStyle, LABEL_NAMES: LABEL_NAMES };
})(typeof window !== "undefined" ? window : globalThis);
