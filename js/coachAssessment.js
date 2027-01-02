/*
 * ═════════════════════════════════════════════
 *  Athlevo — Coach assessment panel (UI)
 * ═════════════════════════════════════════════
 *
 *  Inside the coach workspace: record the consultation → Generate Assessment → Edit Draft → Publish.
 *  Nothing reaches the athlete until the coach publishes. The server decides who may do what; this file only draws it.
 *
 *    AthlevoCoachAssessment.mount(hostElement, athleteId)   draw the panel inside a host (athlete page tab)
 *    AthlevoCoachAssessment.openSheet(athleteId)            full-screen sheet (used for "My Assessment")
 */
(function (root) {
  "use strict";

  var STYLE_ID = "athlevo-coach-assessment-css";
  var CSS = [
    ".ca{display:grid;gap:16px;max-width:760px;color:var(--ink1,#14161a)}",
    ".ca h2{margin:0;font-family:var(--serif,Georgia,serif);font-size:22px;font-weight:520}",
    ".ca-sub{margin:4px 0 0;font-size:14px;color:var(--ink2,#5b6068);line-height:1.45}",
    ".ca-card{border:1px solid var(--border,rgba(20,22,26,.1));border-radius:18px;background:var(--card,#fff);padding:16px;display:grid;gap:12px}",
    ".ca-step{font-size:11px;letter-spacing:.1em;text-transform:uppercase;font-weight:700;color:var(--ink2,#5b6068)}",
    ".ca-row{display:flex;flex-wrap:wrap;gap:10px;align-items:center}",
    ".ca-btn{min-height:44px;padding:0 18px;border-radius:12px;border:1px solid var(--border,rgba(20,22,26,.18));background:transparent;color:inherit;font:inherit;font-weight:600;cursor:pointer}",
    ".ca-btn--primary{background:var(--ink1,#14161a);border-color:var(--ink1,#14161a);color:var(--card,#fff)}",
    ".ca-btn:disabled{opacity:.45;cursor:default}",
    ".ca-btn--quiet{min-height:36px;padding:0 12px;font-size:13px}",
    ".ca-note{font-size:13px;color:var(--ink2,#5b6068);line-height:1.45}",
    ".ca-err{font-size:14px;color:#a0342a;min-height:18px}",
    ".ca-ok{font-size:14px;color:#1c6a3a}",
    ".ca-warn{padding:10px 12px;border-radius:12px;background:#fff6dd;color:#6b4d00;font-size:13px;line-height:1.4}",
    ".ca-gaps summary{min-height:44px;padding:10px 0;font-size:14px;line-height:1.45;color:var(--ink2,#5b6068);cursor:pointer}.ca-gaps .ca-item{margin-bottom:10px}",
    ".ca-ul{margin:6px 0 0;padding-left:18px;display:grid;gap:6px;font-size:14px;line-height:1.45}.ca-stop{background:#faeeee;color:#8a1c20}",
    ".ca-pill{display:inline-block;padding:3px 10px;border-radius:999px;background:var(--card2,#f2f2f0);font-size:12px;font-weight:700}",
    ".ca-pill--draft{background:#fff6dd;color:#6b4d00}.ca-pill--pub{background:#e3f4e9;color:#1c6a3a}",
    ".ca details{border:1px solid var(--border,rgba(20,22,26,.1));border-radius:14px;padding:0 14px}",
    ".ca summary{min-height:48px;display:flex;align-items:center;justify-content:space-between;cursor:pointer;font-weight:600;list-style:none}",
    ".ca summary::-webkit-details-marker{display:none}.ca summary small{font-weight:500;color:var(--ink2,#5b6068)}",
    ".ca-field{display:grid;gap:6px;padding:8px 0 12px}.ca-field label{font-size:13px;font-weight:600}",
    ".ca input[type=text],.ca input[type=date],.ca input[type=number],.ca select,.ca textarea{width:100%;font:inherit;font-size:16px;padding:10px 12px;border-radius:10px;border:1px solid var(--border,rgba(20,22,26,.18));background:var(--card,#fff);color:inherit}",
    ".ca textarea{min-height:76px;resize:vertical;line-height:1.4}",
    ".ca-sec{border-top:1px solid var(--border,rgba(20,22,26,.1));padding-top:12px;display:grid;gap:10px}",
    ".ca-sec-h{display:flex;justify-content:space-between;align-items:center;gap:10px}.ca-sec-h b{font-size:15px}",
    ".ca-rev{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;white-space:nowrap}.ca-rev input{width:20px;height:20px}",
    ".ca-item{display:grid;gap:6px}.ca-item-top{display:flex;justify-content:space-between;align-items:center;gap:8px}",
    ".ca-ro{font-size:14px;padding:8px 10px;border-radius:10px;background:var(--card2,#f2f2f0)}",
    ".ca-hint{font-size:12px;color:var(--ink2,#5b6068)}",
    ".ca-grid2{display:grid;grid-template-columns:1fr 1fr;gap:10px}",
    ".ca-ms{display:grid;grid-template-columns:1fr;gap:8px;padding:10px;border:1px solid var(--border,rgba(20,22,26,.1));border-radius:12px}",
    ".ca-vers{display:grid;gap:8px}.ca-ver{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:10px 12px;border:1px solid var(--border,rgba(20,22,26,.1));border-radius:12px;font-size:14px}",
    ".ca-sheet{position:fixed;inset:0;z-index:1200;background:var(--bg,#f7f7f5);overflow:auto;-webkit-overflow-scrolling:touch}",
    ".ca-sheet-in{max-width:820px;margin:0 auto;padding:16px 16px 90px}",
    ".ca-sheet-bar{display:flex;justify-content:space-between;align-items:center;margin-bottom:12px}",
    "@media(max-width:520px){.ca-grid2{grid-template-columns:1fr}}"
  ].join("");

  var state = new WeakMap();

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
  function client() { return typeof supabaseClient !== "undefined" ? supabaseClient : null; }

  /* In Coach Studio the page brings its own signed-in request; in the app the app's client is used. */
  async function call(host, action, opts) {
    opts = opts || {};
    var own = state.get(host) && state.get(host).call;
    if (own) return own(action, opts);
    var c = client();
    var session = null;
    try { var r = await c.auth.getSession(); session = r && r.data && r.data.session; } catch (e) { session = null; }
    if (!session || !session.access_token) return { ok: false, status: 401, body: { error: "Please sign in again." } };
    var url = "/api/providers?action=" + encodeURIComponent(action);
    Object.keys(opts.query || {}).forEach(function (k) { url += "&" + encodeURIComponent(k) + "=" + encodeURIComponent(opts.query[k]); });
    var init = { method: opts.method || "GET", headers: { Authorization: "Bearer " + session.access_token } };
    if (opts.body) { init.headers["Content-Type"] = "application/json"; init.body = JSON.stringify(opts.body); }
    try {
      var res = await fetch(url, init);
      var body = null;
      try { body = await res.json(); } catch (e) { body = null; }
      return { ok: res.ok, status: res.status, body: body || {} };
    } catch (e) { return { ok: false, status: 0, body: { error: "Network problem. Please try again." } }; }
  }

  function tag(label) {
    var V = root.AthlevoAssessmentView;
    var names = V ? V.LABEL_NAMES : {};
    return '<span class="asr-tag asr-tag--' + esc(label) + '">' + esc(names[label] || label) + '</span>';
  }
  function fmtDate(v) {
    if (!v) return "";
    var d = new Date(String(v).slice(0, 10) + "T00:00:00Z");
    return isNaN(d.getTime()) ? String(v) : d.toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  }

  /* ─────────────────────────── rendering ─────────────────────────── */

  function consultationHtml(s) {
    var o = s.data, answers = (o.consultation && o.consultation.answers) || {};
    var groups = [], seen = {};
    (o.fields || []).forEach(function (f) { if (!seen[f.group]) { seen[f.group] = []; groups.push(f.group); } seen[f.group].push(f); });
    var filledCount = (o.fields || []).filter(function (f) { return answers[f.key]; }).length;
    return '<section class="ca-card"><div><h2>Consultation</h2><p class="ca-sub">Record what you learned. Anything you leave blank stays <b>Unavailable</b> in the report. Nothing is guessed.</p></div>' +
      '<div class="ca-note">' + filledCount + ' of ' + (o.fields || []).length + ' fields answered.</div>' +
      groups.map(function (g) {
        var fs = seen[g], n = fs.filter(function (f) { return answers[f.key]; }).length;
        return '<details' + (n === 0 && g === groups[0] ? ' open' : '') + '><summary>' + esc(g) + '<small>' + n + '/' + fs.length + '</small></summary>' + fs.map(function (f) {
          var v = answers[f.key] || "";
          var input = f.long ? '<textarea data-cf="' + esc(f.key) + '" maxlength="' + f.max + '">' + esc(v) + '</textarea>'
            : '<input type="' + (f.kind === "date" ? "date" : "text") + '" data-cf="' + esc(f.key) + '" maxlength="' + f.max + '" value="' + esc(v) + '">';
          return '<div class="ca-field"><label>' + esc(f.label) + '</label>' + input + '</div>';
        }).join("") + '</details>';
      }).join("") +
      '<details><summary>Other notes<small>' + ((o.consultation && o.consultation.free_notes) ? "1/1" : "0/1") + '</small></summary><div class="ca-field"><label>Consultation notes</label><textarea data-cn maxlength="4000">' + esc((o.consultation && o.consultation.free_notes) || "") + '</textarea></div></details>' +
      '<div class="ca-row"><button class="ca-btn ca-btn--primary" data-act="save-consult">Save consultation</button><span class="ca-ok" data-msg="consult"></span></div><div class="ca-err" data-err="consult"></div></section>';
  }

  function generateHtml(s) {
    var o = s.data, sp = o.score_preview || {}, ai = o.ai || {};
    var score = sp.status === "valid" ? 'Latest Athlevo Score: <b>' + esc(sp.overall) + '</b> (saved ' + esc(fmtDate(sp.snapshot_date)) + '). The report copies this stored score; AI never changes it.'
      : sp.status === "building" ? 'The Athlevo Score is still Building, so the report will say so.' : 'No Athlevo Score has been saved yet. It is saved when the athlete opens the app.';
    var aiLine = !ai.configured ? 'AI is not set up on this server, so the draft will have measured and estimated facts only.'
      : !ai.athlete_consent ? 'This athlete has not turned on AI features, so no AI text will be drafted.' : 'AI will draft interpretation text that you review. Unsupported numbers and claims are removed automatically.';
    var missing = (o.missing || []).length;
    return '<section class="ca-card"><div><h2>Generate assessment</h2><p class="ca-sub">' + score + '</p></div>' +
      '<div class="ca-note">' + esc(aiLine) + '</div>' +
      (missing ? '<div class="ca-note">' + missing + ' consultation field' + (missing === 1 ? "" : "s") + ' still blank. They will show as Unavailable.</div>' : '') +
      '<div class="ca-row"><button class="ca-btn ca-btn--primary" data-act="generate"' + (o.consultation || o.onboarding_complete ? '' : ' disabled') + '>' + (o.draft ? 'Generate again' : 'Generate Assessment') + '</button>' +
      '<span class="ca-note">' + esc(o.generations_today) + ' of ' + esc(o.generations_max) + ' generations used today</span></div>' +
      (o.consultation || o.onboarding_complete ? '' : '<div class="ca-note">Save the consultation first.</div>') + '<div class="ca-err" data-err="generate"></div></section>';
  }

  function itemEditHtml(sec, it) {
    if (it.kind === "stat") return '<div class="ca-ro">' + tag(it.label) + esc(it.name) + ': <b>' + esc(it.value) + '</b>' + (it.unit ? ' ' + esc(it.unit) : '') + (it.sub ? ' <span class="ca-hint">' + esc(it.sub) + '</span>' : '') + '</div>';
    if (it.kind === "series") return '<div class="ca-ro">' + tag(it.label) + esc(it.name) + ' (chart, read only)</div>';
    var editable = it.label === "ai" || it.label === "coach" || it.label === "suggested" || it.label === "unavailable";
    if (!editable) return '<div class="ca-ro">' + tag(it.label) + esc(it.text) + '</div>';
    return '<div class="ca-item"><div class="ca-item-top">' + tag(it.label) + '<button class="ca-btn ca-btn--quiet" data-act="remove" data-sec="' + esc(sec.key) + '" data-item="' + esc(it.id) + '">Remove</button></div>' +
      '<textarea data-item-text data-sec="' + esc(sec.key) + '" data-item="' + esc(it.id) + '" data-orig="' + esc(it.text) + '">' + esc(it.text) + '</textarea>' +
      (it.hint ? '<div class="ca-hint">' + esc(it.hint) + '</div>' : '') + '</div>';
  }

  /* What is not known takes one line until the coach opens it: a new athlete can have twenty of these. */
  function itemsHtml(sec) {
    var all = sec.items || [], gaps = all.filter(function (i) { return i.label === "unavailable"; }), edit = function (it) { return itemEditHtml(sec, it); };
    return all.filter(function (i) { return i.label !== "unavailable"; }).map(edit).join("") + (gaps.length ? '<details class="ca-gaps"><summary>Not known yet: ' +
      esc(gaps.map(function (i) { return String(i.text || "").split(":")[0]; }).join(", ")) + '</summary>' + gaps.map(edit).join("") + '</details>' : '');
  }

  function engineEditHtml(d) {
    var e = d.engine || {};
    var r = function (name, v) { return '<input type="number" step="any" min="0" data-eng="' + name + '" value="' + (v == null ? "" : esc(v)) + '">'; };
    var phases = [["", "Choose a phase"], ["base", "Base"], ["build", "Build"], ["specific", "Race-specific"], ["peak", "Peak"], ["taper", "Taper"], ["recovery", "Recovery"], ["maintenance", "Maintenance"], ["return", "Return to training"]];
    var metrics = [["", "No measurable target"], ["score_overall", "Athlevo Score"], ["weekly_km_avg", "Average weekly distance (km)"], ["longest_run_km", "Longest run (km)"], ["runs_per_week", "Runs per week"]];
    var ms = (e.milestones || []).map(function (m, i) { return milestoneRow(m, i, metrics); }).join("");
    return '<div class="ca-sec"><div class="ca-sec-h"><b>Plan for the training engine</b></div><div class="ca-hint">These structured fields are what a future training engine will read. AI suggestions are marked and need your confirmation.</div>' +
      '<div class="ca-field"><label>Training phase</label><select data-eng="phase">' + phases.map(function (p) { return '<option value="' + p[0] + '"' + ((e.phase && e.phase.value || "") === p[0] ? " selected" : "") + '>' + p[1] + '</option>'; }).join("") + '</select></div>' +
      '<div class="ca-grid2"><div class="ca-field"><label>Runs per week (min)</label>' + r("rpw_min", e.runs_per_week && e.runs_per_week.min) + '</div><div class="ca-field"><label>Runs per week (max)</label>' + r("rpw_max", e.runs_per_week && e.runs_per_week.max) + '</div>' +
      '<div class="ca-field"><label>Weekly km (min)</label>' + r("km_min", e.weekly_km && e.weekly_km.min) + '</div><div class="ca-field"><label>Weekly km (max)</label>' + r("km_max", e.weekly_km && e.weekly_km.max) + '</div>' +
      '<div class="ca-field"><label>Strength sessions (min)</label>' + r("st_min", e.strength_sessions && e.strength_sessions.min) + '</div><div class="ca-field"><label>Strength sessions (max)</label>' + r("st_max", e.strength_sessions && e.strength_sessions.max) + '</div>' +
      '<div class="ca-field"><label>Long run (km)</label>' + r("lr", e.long_run_km) + '</div></div>' +
      '<div class="ca-field"><label>Milestones</label><div data-ms-list>' + ms + '</div><button class="ca-btn ca-btn--quiet" data-act="add-ms">Add milestone</button></div>' +
      '<label class="ca-rev"><input type="checkbox" data-eng-confirm' + (e.confirmed ? " checked" : "") + '> I confirm the phase, workload and milestones</label></div>';
  }
  function milestoneRow(m, i, metrics) {
    return '<div class="ca-ms" data-ms><input type="text" data-ms-text maxlength="300" placeholder="What the athlete should reach" value="' + esc(m.text || "") + '">' +
      '<div class="ca-grid2"><select data-ms-metric>' + metrics.map(function (p) { return '<option value="' + p[0] + '"' + ((m.metric || "") === p[0] ? " selected" : "") + '>' + p[1] + '</option>'; }).join("") + '</select>' +
      '<input type="number" step="any" min="0" data-ms-target placeholder="Target" value="' + (m.target == null ? "" : esc(m.target)) + '"></div>' +
      '<div class="ca-row"><input type="date" data-ms-date style="max-width:190px" value="' + esc(m.target_date || "") + '"><span>' + (m.label ? tag(m.label) : "") + '</span><button class="ca-btn ca-btn--quiet" data-act="del-ms">Remove</button></div></div>';
  }

  /* What the draft could not know, and what to clear up before any training. For the coach only. */
  function readable(t) { return String(t || "").replace(/\d{4}-\d{2}-\d{2}/g, function (d) { return fmtDate(d); }); }
  function intakeHtml(s) {
    var n = s.data.draft && s.data.draft.intake;
    if (!n) return "";
    var li = function (x) { return '<li><b>' + esc(readable(x.text)) + '</b>' + (x.effect ? ' ' + esc(readable(x.effect)) : '') + '</li>'; };
    var stop = n.flags.filter(function (f) { return f.level === "stop"; }), look = n.flags.filter(function (f) { return f.level !== "stop"; });
    return '<section class="ca-card"><div><h2>Before you review</h2><p class="ca-sub">Only you see this part. The draft stands on their sign-up answers and recorded runs.</p></div>' +
      (stop.length ? '<div class="ca-warn ca-stop"><b>Clear this up first</b><ul class="ca-ul">' + stop.map(li).join("") + '</ul>No training is suggested until you have talked to them.</div>' : '') +
      (n.missing.length ? '<div><b>Ask them</b><ul class="ca-ul">' + n.missing.map(li).join("") + '</ul></div>' + (n.ask ? '<div class="ca-field"><label>A message to start from<textarea data-ask style="min-height:190px">' + esc(n.ask) + '</textarea></label></div><div class="ca-row"><button class="ca-btn" data-act="copy-ask">Copy</button><span class="ca-note" data-msg="ask" role="status">Nothing is sent from here.</span></div>' : '') : '<div class="ca-ok">Nothing important is missing.</div>') +
      (look.length ? '<div><b>Worth a look</b><ul class="ca-ul">' + look.map(li).join("") + '</ul></div>' : '') +
      '<div class="ca-row">' + n.topics.filter(function (t) { return t.key !== "missing"; }).map(function (t) { return '<span class="ca-pill' + (t.known ? ' ca-pill--pub' : ' ca-pill--draft') + '">' + (t.known ? '✓ ' : '? ') + esc(t.label) + '</span>'; }).join("") + '</div></section>';
  }

  function draftHtml(s) {
    var d = s.data.draft;
    if (!d) return "";
    var g = d.generation || {};
    var notices = (g.notices || []).map(function (n) { return '<div class="ca-warn">' + esc(n) + '</div>'; }).join("");
    var secs = (d.content.sections || []).map(function (sec) {
      if (sec.key === "score") {
        return '<div class="ca-sec"><div class="ca-sec-h"><b>' + esc(sec.title) + '</b><label class="ca-rev"><input type="checkbox" data-rev="' + esc(sec.key) + '"' + (sec.reviewed ? " checked" : "") + '> Reviewed</label></div>' +
          '<div class="ca-ro">' + tag("estimated") + (d.content.score && d.content.score.status === "valid" ? 'Athlevo Score <b>' + esc(d.content.score.overall) + '</b>, saved ' + esc(fmtDate(d.content.score.snapshot_date)) + '. Copied from the stored snapshot. It cannot be edited here.' : 'No valid Athlevo Score snapshot yet. The report will say Building or Unavailable.') + '</div></div>';
      }
      var isMsg = sec.key === "message";
      var body = isMsg
        ? '<div class="ca-item"><textarea data-msg-text style="min-height:130px" placeholder="Write your personal message to the athlete">' + esc(((sec.items || []).filter(function (i) { return i.label !== "unavailable"; })[0] || {}).text || "") + '</textarea>' +
          (((sec.items || [])[0] || {}).label === "ai" ? '<div class="ca-hint">' + tag("ai") + 'AI offered this first draft. Rewrite it in your own words, then it becomes your observation.</div>' : '') + '</div>'
        : itemsHtml(sec);
      var engine = (sec.key === "phase" || sec.key === "workload") ? "" : "";
      var addBox = isMsg || sec.key === "score" ? "" : '<div class="ca-row"><input type="text" data-add-text="' + esc(sec.key) + '" maxlength="900" placeholder="Add your own note to this section" style="flex:1;min-width:200px"><button class="ca-btn ca-btn--quiet" data-act="add-note" data-sec="' + esc(sec.key) + '">Add</button></div>';
      return '<div class="ca-sec"><div class="ca-sec-h"><b>' + esc(sec.title) + '</b><label class="ca-rev"><input type="checkbox" data-rev="' + esc(sec.key) + '"' + (sec.reviewed ? " checked" : "") + '> Reviewed</label></div>' + engine + body + addBox + '</div>';
    }).join("");
    var pub = d.score_stale ? '<div class="ca-warn">The Athlevo Score in this draft is more than 7 days old. Ask the athlete to open the app, then generate again, or publish knowing the report states the date.</div>' : '';
    return '<section class="ca-card"><div class="ca-step"><span class="ca-pill ca-pill--draft">Draft</span></div><div><h2>Review the draft</h2><p class="ca-sub">Review every section. Tick <b>Reviewed</b> when you are happy. Editing text turns it into your own observation.</p></div>' +
      notices + pub + secs + engineEditHtml(d) +
      '<div class="ca-row"><button class="ca-btn" data-act="save-draft">Save draft</button><button class="ca-btn" data-act="preview">Preview as athlete</button><span class="ca-ok" data-msg="draft"></span></div><div class="ca-err" data-err="draft"></div></section>' +
      '<section class="ca-card"><div><h2>Publish</h2><p class="ca-sub">Publishing puts the report on the athlete\'s Home screen. It is then frozen as a numbered version. You can publish a newer version later.</p></div>' +
      '<div class="ca-row"><button class="ca-btn ca-btn--primary" data-act="publish">Publish to athlete</button></div><div class="ca-err" data-err="publish"></div></section>';
  }

  function versionsHtml(s) {
    var v = s.data.published || [];
    if (!v.length) return "";
    return '<section class="ca-card"><h2>Published versions</h2><div class="ca-vers">' + v.map(function (x) {
      return '<div class="ca-ver"><span><b>Version ' + esc(x.version_no) + '</b>' + (x.is_baseline ? ' · Baseline' : '') + ' · ' + esc(fmtDate(x.published_at)) + '</span><button class="ca-btn ca-btn--quiet" data-act="view" data-id="' + esc(x.id) + '">View</button></div>';
    }).join("") + '</div></section>';
  }

  function render(host) {
    var s = state.get(host);
    if (!s) return;
    if (s.loading) { host.innerHTML = '<div class="ca"><p class="ca-note">Loading assessment…</p></div>'; return; }
    if (s.error) { host.innerHTML = '<div class="ca"><div class="ca-err">' + esc(s.error) + '</div><button class="ca-btn" data-act="reload">Try again</button></div>'; bind(host); return; }
    var o = s.data;
    if (o.setup_needed) { host.innerHTML = '<div class="ca"><div class="ca-card"><h2>Assessment</h2><p class="ca-sub">' + esc(o.message) + '</p></div></div>'; return; }
    var status = o.draft ? '<span class="ca-pill ca-pill--draft">Draft in progress</span>' : (o.published && o.published.length ? '<span class="ca-pill ca-pill--pub">Published v' + esc(o.published[0].version_no) + '</span>' : '<span class="ca-pill">Not started</span>');
    host.innerHTML = '<div class="ca"><div class="ca-row" style="justify-content:space-between"><div><h2>Athlete Assessment</h2><p class="ca-sub">' + esc(o.athlete_name) + (o.self ? ' (you)' : '') + '. Private between the athlete and their coaching team.</p></div>' + status + '</div>' +
      intakeHtml(s) + (o.draft && !o.consultation ? draftHtml(s) + consultationHtml(s) + generateHtml(s) : consultationHtml(s) + generateHtml(s) + draftHtml(s)) + versionsHtml(s) + '</div>';
    bind(host);
  }

  /* ─────────────────────────── actions ─────────────────────────── */

  function collectConsult(host) {
    var answers = {};
    host.querySelectorAll("[data-cf]").forEach(function (el) { var v = el.value.trim(); if (v) answers[el.getAttribute("data-cf")] = v; });
    var n = host.querySelector("[data-cn]");
    return { answers: answers, free_notes: n ? n.value.trim() : "" };
  }
  function numVal(host, name) { var el = host.querySelector('[data-eng="' + name + '"]'); if (!el || el.value === "") return null; var n = Number(el.value); return isFinite(n) ? n : null; }
  function pair(host, a, b) { var lo = numVal(host, a), hi = numVal(host, b); return lo == null && hi == null ? null : { min: lo == null ? hi : lo, max: hi == null ? lo : hi }; }

  function collectDraft(host, s) {
    var d = s.data.draft, out = { items: [], remove: [], add: [], reviewed: [], engine: {} };
    host.querySelectorAll("[data-item-text]").forEach(function (el) {
      if (s.removed[el.getAttribute("data-item")]) return;
      if (el.value.trim() !== el.getAttribute("data-orig").trim() && el.value.trim()) out.items.push({ section_key: el.getAttribute("data-sec"), item_id: el.getAttribute("data-item"), text: el.value.trim() });
    });
    Object.keys(s.removed).forEach(function (id) { out.remove.push({ section_key: s.removed[id], item_id: id }); });
    Object.keys(s.added).forEach(function (k) { s.added[k].forEach(function (t) { out.add.push({ section_key: k, text: t }); }); });
    var msg = host.querySelector("[data-msg-text]");
    var msgSec = (d.content.sections || []).find(function (x) { return x.key === "message"; });
    var origMsg = ((msgSec && msgSec.items || []).filter(function (i) { return i.label !== "unavailable"; })[0] || {}).text || "";
    if (msg && msg.value.trim() !== origMsg.trim()) out.message = msg.value.trim();
    host.querySelectorAll("[data-rev]").forEach(function (el) { out.reviewed.push({ section_key: el.getAttribute("data-rev"), reviewed: el.checked }); });
    var ph = host.querySelector('[data-eng="phase"]');
    var engine = { phase: ph ? (ph.value || null) : undefined, runs_per_week: pair(host, "rpw_min", "rpw_max"), weekly_km: pair(host, "km_min", "km_max"), strength_sessions: pair(host, "st_min", "st_max"), long_run_km: numVal(host, "lr") };
    engine.milestones = Array.prototype.map.call(host.querySelectorAll("[data-ms]"), function (row, i) {
      var prev = (d.engine && d.engine.milestones || [])[i] || {};
      return { id: prev.id, text: row.querySelector("[data-ms-text]").value.trim(), metric: row.querySelector("[data-ms-metric]").value || null,
        target: row.querySelector("[data-ms-target]").value === "" ? null : Number(row.querySelector("[data-ms-target]").value), target_date: row.querySelector("[data-ms-date]").value || null };
    }).filter(function (m) { return m.text; });
    var conf = host.querySelector("[data-eng-confirm]");
    engine.confirmed = conf ? conf.checked : false;
    out.engine = engine;
    return out;
  }

  async function load(host, athleteId) {
    var s = state.get(host);
    s.loading = true; s.error = null; render(host);
    var r = await call(host, "coaching_assessment", { query: { athlete_id: athleteId } });
    s.loading = false;
    if (!r.ok) s.error = (r.body && r.body.error) || "The assessment could not be loaded.";
    else { s.data = r.body; s.removed = {}; s.added = {}; }
    render(host);
  }

  function setErr(host, key, msg) { var el = host.querySelector('[data-err="' + key + '"]'); if (el) el.textContent = msg || ""; }
  function setMsg(host, key, msg) { var el = host.querySelector('[data-msg="' + key + '"]'); if (el) el.textContent = msg || ""; }

  async function saveDraft(host, s) {
    var r = await call(host, "coaching_assessment_draft", { method: "PATCH", body: Object.assign({ athlete_id: s.athleteId }, collectDraft(host, s)) });
    if (!r.ok) return r;
    s.data.draft = r.body.draft; s.removed = {}; s.added = {};
    return r;
  }

  function openPreview(report, opts) {
    var V = root.AthlevoAssessmentView;
    if (!V) return;
    var sheet = root.document.createElement("div");
    sheet.className = "ca-sheet";
    sheet.setAttribute("role", "dialog"); sheet.setAttribute("aria-modal", "true");
    sheet.innerHTML = '<div class="ca-sheet-in"><div class="ca-sheet-bar"><button class="ca-btn" data-close>Close</button></div>' + V.html(report, opts) + '</div>';
    sheet.querySelector("[data-close]").addEventListener("click", function () { sheet.remove(); });
    root.document.body.appendChild(sheet);
  }

  async function onAction(host, act, el) {
    var s = state.get(host);
    if (act === "reload") return load(host, s.athleteId);
    if (act === "copy-ask") {
      var area = host.querySelector("[data-ask]"), told = host.querySelector('[data-msg="ask"]');
      try { await root.navigator.clipboard.writeText(area.value); told.textContent = "Copied. Paste it in Messages, then write their answers in the consultation."; }
      catch (e) { area.focus(); area.select(); told.textContent = "Press copy on your keyboard."; }
      return;
    }
    if (act === "save-consult") {
      el.disabled = true; setErr(host, "consult", ""); setMsg(host, "consult", "");
      var body = collectConsult(host);
      var r = await call(host, "coaching_assessment_consultation", { method: "POST", body: { athlete_id: s.athleteId, answers: body.answers, free_notes: body.free_notes } });
      el.disabled = false;
      if (!r.ok) return setErr(host, "consult", r.body.error || "The consultation could not be saved.");
      s.data.consultation = r.body.consultation; s.data.missing = r.body.missing;
      render(host);
      setMsg(host, "consult", "Saved");
      return;
    }
    if (act === "generate") {
      var replace = false;
      if (s.data.draft) {
        if (!root.confirm("Generating again replaces the current draft, including your edits. Continue?")) return;
        replace = true;
      }
      el.disabled = true; setErr(host, "generate", ""); el.textContent = "Generating…";
      var g = await call(host, "coaching_assessment_generate", { method: "POST", body: { athlete_id: s.athleteId, confirm_replace: replace } });
      if (!g.ok) { el.disabled = false; el.textContent = s.data.draft ? "Generate again" : "Generate Assessment"; return setErr(host, "generate", g.body.error || "The assessment could not be generated."); }
      s.data.draft = g.body.draft; s.data.generations_today = g.body.generations_today; s.removed = {}; s.added = {};
      render(host);
      var card = host.querySelector(".ca-sec"); if (card && card.scrollIntoView) card.scrollIntoView({ block: "start", behavior: "smooth" });
      return;
    }
    if (act === "remove") {
      s.removed[el.getAttribute("data-item")] = el.getAttribute("data-sec");
      var wrap = el.closest(".ca-item"); if (wrap) wrap.style.display = "none";
      return;
    }
    if (act === "add-note") {
      var key = el.getAttribute("data-sec");
      var input = host.querySelector('[data-add-text="' + key + '"]');
      if (!input || !input.value.trim()) return;
      (s.added[key] = s.added[key] || []).push(input.value.trim());
      setErr(host, "draft", "");
      var saved = await saveDraft(host, s);
      if (!saved.ok) return setErr(host, "draft", saved.body.error || "The note could not be added.");
      render(host);
      return;
    }
    if (act === "add-ms") {
      var list = host.querySelector("[data-ms-list]");
      var metrics = [["", "No measurable target"], ["score_overall", "Athlevo Score"], ["weekly_km_avg", "Average weekly distance (km)"], ["longest_run_km", "Longest run (km)"], ["runs_per_week", "Runs per week"]];
      var tmp = root.document.createElement("div");
      tmp.innerHTML = milestoneRow({}, 0, metrics);
      list.appendChild(tmp.firstChild);
      return;
    }
    if (act === "del-ms") { var row = el.closest("[data-ms]"); if (row) row.remove(); return; }
    if (act === "save-draft") {
      el.disabled = true; setErr(host, "draft", ""); setMsg(host, "draft", "");
      var sr = await saveDraft(host, s);
      el.disabled = false;
      if (!sr.ok) return setErr(host, "draft", sr.body.error || "The draft could not be saved.");
      render(host); setMsg(host, "draft", "Saved");
      return;
    }
    if (act === "preview") {
      var pr = await saveDraft(host, s);
      if (!pr.ok) return setErr(host, "draft", pr.body.error || "The draft could not be saved.");
      render(host);
      var d = s.data.draft;
      openPreview({ sections: d.content.sections, score: d.content.score, engine: d.engine, progress: null, coach_name: null, version_no: null }, { athleteName: s.data.athlete_name, preview: true });
      return;
    }
    if (act === "publish") {
      setErr(host, "publish", "");
      var ps = await saveDraft(host, s);
      if (!ps.ok) return setErr(host, "publish", ps.body.error || "The draft could not be saved.");
      render(host);
      var first = await call(host, "coaching_assessment_publish", { method: "POST", body: { athlete_id: s.athleteId } });
      if (first.status === 409 && first.body.blockers) { return setErr(host, "publish", first.body.blockers.slice(0, 4).join(" ") + (first.body.blockers.length > 4 ? " (+" + (first.body.blockers.length - 4) + " more)" : "")); }
      if (first.status === 409 && first.body.needs_confirm) {
        if (!root.confirm("Publish this assessment to the athlete? It appears on their Home screen and cannot be edited afterwards.")) return;
        var done = await call(host, "coaching_assessment_publish", { method: "POST", body: { athlete_id: s.athleteId, confirm_publish: true } });
        if (!done.ok) return setErr(host, "publish", done.body.error || "It could not be published.");
        return load(host, s.athleteId);
      }
      if (!first.ok) return setErr(host, "publish", first.body.error || "It could not be published.");
      return load(host, s.athleteId);
    }
    if (act === "view") {
      var v = await call(host, "coaching_assessment_version", { query: { athlete_id: s.athleteId, id: el.getAttribute("data-id") } });
      if (!v.ok) return;
      var a = v.body.assessment;
      openPreview({ sections: a.content.sections, score: a.content.score, engine: a.engine, progress: a.progress, coach_name: null, version_no: a.version_no, is_baseline: a.is_baseline, published_at: a.published_at }, { athleteName: s.data.athlete_name });
    }
  }

  function bind(host) {
    if (host.__caBound) return;
    host.__caBound = true;
    host.addEventListener("click", function (ev) {
      var el = ev.target.closest && ev.target.closest("[data-act]");
      if (!el || !host.contains(el)) return;
      ev.preventDefault();
      onAction(host, el.getAttribute("data-act"), el);
    });
  }

  function mount(host, athleteId, opts) {
    if (!host || !athleteId) return;
    ensureStyle();
    if (root.AthlevoAssessmentView) root.AthlevoAssessmentView.ensureStyle();
    if (host.getAttribute("data-assessment-mounted") === String(athleteId)) return;
    host.setAttribute("data-assessment-mounted", String(athleteId));
    state.set(host, { athleteId: String(athleteId), loading: true, data: null, error: null, removed: {}, added: {}, call: (opts && opts.call) || null });
    bind(host);
    load(host, String(athleteId));
  }

  function openSheet(athleteId) {
    ensureStyle();
    var sheet = root.document.createElement("div");
    sheet.className = "ca-sheet";
    sheet.setAttribute("role", "dialog"); sheet.setAttribute("aria-modal", "true");
    sheet.innerHTML = '<div class="ca-sheet-in"><div class="ca-sheet-bar"><button class="ca-btn" data-close>Close</button></div><div data-host></div></div>';
    sheet.querySelector("[data-close]").addEventListener("click", function () { sheet.remove(); });
    root.document.body.appendChild(sheet);
    mount(sheet.querySelector("[data-host]"), athleteId);
  }

  root.AthlevoCoachAssessment = { mount: mount, openSheet: openSheet };
})(typeof window !== "undefined" ? window : globalThis);
