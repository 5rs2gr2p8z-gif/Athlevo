/**
 * Private workout screenshots (Package E app code, Dec 11).
 * Optional, private to the athlete and their current coach, validated on the phone, the server and in
 * storage rules, never sent to AI or Community, never blocking the report, cleaned up when removed.
 * Run: node tests/workout-screenshots.test.mjs
 */
import { readFileSync, readdirSync } from "node:fs";
import vm from "node:vm";

let passed = 0, failed = 0;
const test = (name, condition, detail = "") => {
  if (condition) { passed += 1; console.log("PASS — " + name); }
  else { failed += 1; console.log("FAIL — " + name + (detail ? `  [${detail}]` : "")); }
};
const section = name => console.log(`\n──── ${name} ────`);
const read = f => readFileSync(f, "utf8");

// Environment must be set before the handlers are imported (they read it at load).
process.env.SUPABASE_URL = "https://supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
delete process.env.WORKOUT_SCREENSHOTS_ENABLED;

const shots = await import("../lib/server/workoutScreenshots.js");
const getWeek = (await import("../api/training/get-week.js")).default;
const providers = (await import("../api/providers/index.js")).default;

const ATHLETE = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const SESSION = "33333333-3333-4333-8333-333333333333";
const p = (n, owner = ATHLETE, session = SESSION) => `${owner}/${session}/aaaaaaaa-bbbb-4ccc-8ddd-${String(n).padStart(12, "0")}.jpg`;

section("Which files can be attached (server rule, same as the database check)");
{
  test("own file for this workout is accepted", shots.isOwnScreenshotPath(p(1), ATHLETE, SESSION));
  test("another athlete's folder is refused", !shots.isOwnScreenshotPath(p(1, OTHER), ATHLETE, SESSION));
  test("another workout's folder is refused", !shots.isOwnScreenshotPath(p(1, ATHLETE, "other-session"), ATHLETE, SESSION));
  test("'..' and backslashes are refused", !shots.isOwnScreenshotPath(`${ATHLETE}/${SESSION}/../x.jpg`, ATHLETE, SESSION) && !shots.isOwnScreenshotPath(`${ATHLETE}/${SESSION}/a\\b.jpg`, ATHLETE, SESSION));
  test("extra folders are refused", !shots.isOwnScreenshotPath(`${ATHLETE}/${SESSION}/x/aaaaaaaaaa.jpg`, ATHLETE, SESSION));
  test("non-image names are refused", !shots.isOwnScreenshotPath(`${ATHLETE}/${SESSION}/aaaaaaaaaa.svg`, ATHLETE, SESSION) && !shots.isOwnScreenshotPath(`${ATHLETE}/${SESSION}/aaaaaaaaaa.html`, ATHLETE, SESSION));
  test("over-long paths are refused", !shots.isOwnScreenshotPath(`${ATHLETE}/${SESSION}/${"a".repeat(300)}.jpg`, ATHLETE, SESSION));
  test("non-strings are refused", !shots.isOwnScreenshotPath(null, ATHLETE, SESSION) && !shots.isOwnScreenshotPath({}, ATHLETE, SESSION));

  const clean = shots.cleanScreenshotPaths([p(1), p(1, OTHER), p(2), p(2), p(3), p(4)], ATHLETE, SESSION);
  test("cleaning keeps only own unique files, at most 3", clean.paths.join() === [p(1), p(2), p(3)].join() && clean.dropped === 3);
  test("no list sent means 'leave the saved list as it is'", shots.cleanScreenshotPaths(undefined, ATHLETE, SESSION).paths === undefined);
  test("an empty list removes all screenshots", shots.cleanScreenshotPaths([], ATHLETE, SESSION).paths.length === 0);
  test("a non-list is ignored, not saved", shots.cleanScreenshotPaths("x", ATHLETE, SESSION).paths === undefined);
  test("removed files are the saved ones no longer listed", shots.removedScreenshotPaths([p(1), p(2)], [p(2), p(3)]).join() === p(1));
  test("limits match the Package E bucket", shots.MAX_SCREENSHOTS === 3 && shots.MAX_SCREENSHOT_BYTES === 5242880 && shots.SCREENSHOT_TYPES.join() === "image/jpeg,image/png,image/webp" && shots.SCREENSHOT_BUCKET === "workout-reports");
  test("feature is off unless switched on", !shots.screenshotsEnabled({}) && !shots.screenshotsEnabled({ WORKOUT_SCREENSHOTS_ENABLED: "true" }) && shots.screenshotsEnabled({ WORKOUT_SCREENSHOTS_ENABLED: "1" }));
  const stripped = shots.withoutScreenshots([{ id: 1, screenshot_paths: [p(1)], actual_rpe: 6 }, { id: 2 }]);
  test("AI copy of execution rows has no screenshot paths", !("screenshot_paths" in stripped[0]) && stripped[0].actual_rpe === 6 && stripped[1].id === 2);
}

const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

section("Storage helpers (service role, best effort)");
{
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, method: init.method || "GET", body: init.body ? JSON.parse(init.body) : null });
    if (url.includes("/object/sign/")) return url.includes("broken") ? json({}, 400) : json({ signedURL: "/object/sign/workout-reports/x?token=t" });
    if (url.includes("/object/list/")) {
      const prefix = JSON.parse(init.body).prefix;
      if (prefix === `${ATHLETE}/`) return json([{ name: SESSION, id: null }]);
      return json([{ name: "a.jpg", id: "f1" }, { name: "b.jpg", id: "f2" }]);
    }
    if (url.endsWith("/object/workout-reports") && init.method === "DELETE") return json([]);
    throw new Error("unexpected " + url);
  };
  const signed = await shots.signScreenshots("https://supabase.test", "k", [p(1), "broken/x/y.jpg"], Date.parse("2026-12-11T00:00:00Z"));
  test("signs each file for 10 minutes and skips files that cannot be signed", signed.length === 1 && signed[0].url.startsWith("https://supabase.test/storage/v1/object/sign/") && signed[0].expires_at === "2026-12-11T00:10:00.000Z");
  test("sign request asks for 600 seconds", calls.find(c => c.url.includes("/sign/")).body.expiresIn === 600);
  const del = await shots.deleteScreenshots("https://supabase.test", "k", [p(1), "../escape"]);
  test("delete sends only safe paths", del.requested === 1 && calls.at(-1).body.prefixes.join() === p(1));
  const files = await shots.listAthleteScreenshots("https://supabase.test", "k", ATHLETE);
  test("lists every file in the athlete's own folder", files.join() === `${ATHLETE}/${SESSION}/a.jpg,${ATHLETE}/${SESSION}/b.jpg`);
  globalThis.fetch = async () => { throw new Error("offline"); };
  test("storage outages never throw", (await shots.deleteScreenshots("https://supabase.test", "k", [p(1)])).ok === false && (await shots.signScreenshots("https://supabase.test", "k", [p(1)])).length === 0);
  globalThis.fetch = original;
}

section("Saving a report with screenshots (POST /api/training/get-week)");
{
  const original = globalThis.fetch;
  async function save(body, { enabled = true, saved = [], columnMissing = false, upsertFailsWithPaths = false } = {}) {
    if (enabled) process.env.WORKOUT_SCREENSHOTS_ENABLED = "1"; else delete process.env.WORKOUT_SCREENSHOTS_ENABLED;
    const calls = [];
    globalThis.fetch = async (input, init = {}) => {
      const url = decodeURIComponent(String(input));
      const method = init.method || "GET";
      const parsed = init.body ? JSON.parse(init.body) : null;
      calls.push({ url, method, body: parsed });
      if (url.includes("/auth/v1/user")) return json({ id: ATHLETE });
      if (url.includes("training_sessions?user_id=eq." + ATHLETE)) return json([{ id: SESSION, user_id: ATHLETE, title: "Easy 8 km", session_date: "2026-12-16", duration_minutes: 50, distance_km: 8 }]);
      if (url.includes("workout_execution_records?user_id=eq.") && url.includes("select=screenshot_paths")) {
        return columnMissing ? json({ message: 'column "screenshot_paths" does not exist' }, 400) : json(saved.length ? [{ screenshot_paths: saved }] : []);
      }
      if (url.includes("workout_execution_records?on_conflict")) {
        if (upsertFailsWithPaths && parsed && "screenshot_paths" in parsed) return json({ message: "check constraint" }, 400);
        return json([{ ...parsed, id: "rec1" }], 201);
      }
      if (url.endsWith("/storage/v1/object/workout-reports") && method === "DELETE") return json([]);
      return json([]);
    };
    const result = { statusCode: null, body: null };
    const response = {
      setHeader() {}, getHeader() {}, end() {},
      status(c) { result.statusCode = c; return this; },
      json(v) { result.body = v; return v; },
      send(v) { result.body = typeof v === "string" ? JSON.parse(v) : v; return v; }
    };
    response.statusCode = 200;
    const res = new Proxy(response, { set(t, k, v) { if (k === "statusCode") result.statusCode = v; t[k] = v; return true; } });
    await getWeek({ method: "POST", headers: { authorization: "Bearer jwt", origin: "https://athlevo.org" }, query: {}, body: { training_session_id: SESSION, status: "completed", actual_rpe: 5, ...body } }, res);
    const upserts = calls.filter(c => c.url.includes("workout_execution_records?on_conflict"));
    const deletes = calls.filter(c => c.url.includes("/storage/v1/object/workout-reports") && c.method === "DELETE");
    return { ...result, calls, upserts, deletes, row: upserts.at(-1) && upserts.at(-1).body };
  }

  const off = await save({ screenshot_paths: [p(1)] }, { enabled: false });
  test("switched off: report saves exactly as before, no screenshot column, no storage calls",
    off.statusCode === 200 && off.row && !("screenshot_paths" in off.row) && off.deletes.length === 0 && !off.calls.some(c => c.url.includes("select=screenshot_paths")));

  const none = await save({});
  test("switched on but nothing attached: saved list is left alone", none.statusCode === 200 && !("screenshot_paths" in none.row) && none.deletes.length === 0);

  const add = await save({ screenshot_paths: [p(1), p(2)] });
  test("attached screenshots are saved with the report", add.statusCode === 200 && add.row.screenshot_paths.join() === [p(1), p(2)].join() && !add.body.screenshots_not_saved);

  const foreign = await save({ screenshot_paths: [p(1), p(9, OTHER), p(3, ATHLETE, "another-session")] });
  test("another athlete's or another workout's file is dropped and reported, the report still saves",
    foreign.statusCode === 200 && foreign.row.screenshot_paths.join() === p(1) && foreign.body.screenshots_not_saved === 2);

  const tooMany = await save({ screenshot_paths: [p(1), p(2), p(3), p(4)] });
  test("a 4th screenshot is not saved", tooMany.row.screenshot_paths.length === 3 && tooMany.body.screenshots_not_saved === 1);

  const replace = await save({ screenshot_paths: [p(2), p(5)] }, { saved: [p(1), p(2)] });
  test("replacing deletes the old file from storage", replace.deletes.length === 1 && replace.deletes[0].body.prefixes.join() === p(1));

  const removeAll = await save({ screenshot_paths: [] }, { saved: [p(1), p(2)] });
  test("removing all screenshots clears the list and deletes the files", removeAll.row.screenshot_paths.length === 0 && removeAll.deletes[0].body.prefixes.length === 2);

  const missing = await save({ screenshot_paths: [p(1)] }, { columnMissing: true });
  test("database not ready (column missing): the report still saves, screenshots reported as not saved",
    missing.statusCode === 200 && !("screenshot_paths" in missing.row) && missing.body.screenshots_not_saved === 1 && missing.deletes.length === 0);

  const refused = await save({ screenshot_paths: [p(1)] }, { upsertFailsWithPaths: true });
  test("database refuses the screenshot list: the report is saved again without it",
    refused.statusCode === 200 && refused.upserts.length === 2 && !("screenshot_paths" in refused.row) && refused.body.screenshots_not_saved === 1);

  delete process.env.WORKOUT_SCREENSHOTS_ENABLED;
  globalThis.fetch = original;
}

section("Coach access: only the currently assigned coach, through the server");
{
  const original = globalThis.fetch;
  async function coach(query, { enabled = true, assignment = "read_write", role = "coach", status = "active", stored = [p(1), p(2, OTHER)] } = {}) {
    if (enabled) process.env.WORKOUT_SCREENSHOTS_ENABLED = "1"; else delete process.env.WORKOUT_SCREENSHOTS_ENABLED;
    const calls = [];
    globalThis.fetch = async (input, init = {}) => {
      const url = decodeURIComponent(String(input));
      const method = init.method || "GET";
      calls.push({ url, method, body: init.body ? JSON.parse(init.body) : null });
      if (url.includes("/auth/v1/user")) return json({ id: "coach-1" });
      if (url.includes("profiles?id=eq.coach-1")) return json([{ id: "coach-1", role, full_name: "Dean" }]);
      if (url.includes("coach_athlete_assignments?coach_id")) return json(assignment ? [{ coach_id: "coach-1", athlete_id: ATHLETE, status, permission_level: assignment }] : []);
      if (url.includes("workout_execution_records?user_id=eq.")) return json([{ screenshot_paths: stored }]);
      if (url.includes("/storage/v1/object/sign/")) return json({ signedURL: "/object/sign/workout-reports/" + url.split("/workout-reports/")[1] + "?token=t" });
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    };
    const result = { statusCode: null, body: null, headers: {} };
    const response = { setHeader(k, v) { result.headers[k] = v; }, status(c) { result.statusCode = c; return this; }, json(v) { result.body = v; return v; } };
    await providers({ method: "GET", query: { action: "coaching_dashboard_report_screenshots", ...query }, headers: { authorization: "Bearer jwt" }, body: {} }, response);
    return { ...result, calls };
  }
  const ok = await coach({ athlete_id: ATHLETE, session_id: SESSION });
  test("assigned coach gets signed links for this workout's files only",
    ok.statusCode === 200 && ok.body.screenshots.length === 1 && ok.body.screenshots[0].url.includes(encodeURIComponent(ATHLETE).replace(/%2F/g, "/")) && ok.calls.filter(c => c.url.includes("/object/sign/")).length === 1);
  test("links are not cached", ok.headers["Cache-Control"] === "private, no-store");
  test("the read is scoped to the athlete and the workout", ok.calls.some(c => c.url.includes(`workout_execution_records?user_id=eq.${ATHLETE}&training_session_id=eq.${SESSION}`)));
  test("coach view is read-only", ok.calls.every(c => c.method === "GET" || c.url.includes("/object/sign/")));
  const unassigned = await coach({ athlete_id: OTHER, session_id: SESSION });
  test("a coach not assigned to the athlete gets nothing", unassigned.statusCode === 403 && !unassigned.calls.some(c => c.url.includes("workout_execution_records") || c.url.includes("/storage/")));
  const ended = await coach({ athlete_id: ATHLETE, session_id: SESSION }, { status: "ended" });
  test("a former coach (assignment ended) gets nothing", ended.statusCode === 403 && !ended.calls.some(c => c.url.includes("/storage/")));
  const athleteRole = await coach({ athlete_id: ATHLETE, session_id: SESSION }, { role: "athlete" });
  test("athletes cannot use the coach endpoint", athleteRole.statusCode === 403);
  const off = await coach({ athlete_id: ATHLETE, session_id: SESSION }, { enabled: false });
  test("switched off: no reads, no links", off.statusCode === 200 && off.body.screenshots.length === 0 && !off.calls.some(c => c.url.includes("workout_execution_records") || c.url.includes("/storage/")));
  const noIds = await coach({});
  test("athlete and workout are required", noIds.statusCode === 400);
  delete process.env.WORKOUT_SCREENSHOTS_ENABLED;
  globalThis.fetch = original;
}

section("Never sent to AI, analytics or Community");
{
  const ai = ["api/daily-brief.js", "api/training/generate-plan.js", "api/training/weekly-analysis.js"];
  ai.forEach(f => test(`${f} strips screenshots from execution rows`, read(f).includes("withoutScreenshots(")));
  const consumers = [...readdirSync("api", { recursive: true }).filter(f => String(f).endsWith(".js")).map(f => `api/${f}`),
    ...readdirSync("lib/server").filter(f => f.endsWith(".js")).map(f => `lib/server/${f}`)];
  const mentions = consumers.filter(f => /screenshot_paths|workout-reports/.test(read(f))).sort();
  test("only the save path, the coach gateway and the screenshot module touch screenshots",
    mentions.join() === ["api/providers/index.js", "api/training/get-week.js", "lib/server/extraWorkouts.js", "lib/server/workoutScreenshots.js"].join(), mentions.join(", "));
  const gateway = read("api/providers/index.js");
  test("the gateway never adds screenshots to AI, community or analytics actions",
    !/community[\s\S]{0,200}screenshot/i.test(gateway) && !/screenshot[\s\S]{0,200}(anthropic|openai|claude-)/i.test(gateway));
  const client = readdirSync("js").filter(f => f.endsWith(".js") && /screenshot|AthlevoScreenshots/i.test(read(`js/${f}`))).sort();
  // Coach Studio: the training view shows report screenshots (signed by the server), the reports list links to them,
  // messages view reuses the upload module's in-browser shrinking for message photos.
  test("only the upload module, the report sheet, athlete mode and the coach views know about screenshots",
    client.join() === ["athleteMode.js", "coachMode.js", "coachStudio.js", "coachStudioMessages.js", "coachStudioTraining.js", "screenshotUpload.js", "train.js"].join(), client.join(", "));
  test("community code never mentions screenshots", readdirSync("js").filter(f => /community/i.test(f)).every(f => !/screenshot/i.test(read(`js/${f}`))));
}

section("Account deletion removes the athlete's screenshots");
{
  const gateway = read("api/providers/index.js");
  const start = gateway.indexOf("async function actionDeleteAccount(");
  const body = gateway.slice(start, gateway.indexOf("Stage 5", start));
  test("deletion lists and deletes the athlete's own folder before the rows go",
    body.includes("listAthleteScreenshots(url, serviceKey, userId)") && body.indexOf("Stage 2b") < body.indexOf("Stage 3"));
}

section("Phone side: optional, checked before upload, small on mobile");
{
  const src = read("js/screenshotUpload.js");
  const context = { window: { crypto: { randomUUID: () => "aaaaaaaa-bbbb-4ccc-8ddd-000000000001" } }, Uint8Array, URL };
  vm.createContext(context);
  vm.runInContext(src, context);
  const S = context.window.AthlevoScreenshots;
  const file = (type, size, name = "x") => ({ type, size, name });
  test("JPEG, PNG, WebP and HEIC are accepted", ["image/jpeg", "image/png", "image/webp", "image/heic"].every(t => S.validateFile(file(t, 1000), 0) === null));
  test("an iPhone HEIC with no type is accepted by name", S.validateFile(file("", 1000, "IMG_1.HEIC"), 0) === null);
  test("other files are refused", S.validateFile(file("application/pdf", 1000), 0) !== null && S.validateFile(file("image/svg+xml", 1000), 0) !== null && S.validateFile(file("image/gif", 1000), 0) !== null);
  test("empty and huge files are refused", S.validateFile(file("image/jpeg", 0), 0) !== null && S.validateFile(file("image/jpeg", 21 * 1024 * 1024), 0) !== null);
  test("a 4th screenshot is refused", /up to 3/.test(S.validateFile(file("image/jpeg", 1000), 3)));
  test("images are shrunk to 1600 px on the long side, never enlarged",
    S.scaledSize(1290, 2796, 1600).height === 1600 && S.scaledSize(1290, 2796, 1600).width === 738 && S.scaledSize(800, 600, 1600).width === 800);
  test("upload paths are <athlete>/<workout>/<uuid>.jpg", S.newPath(ATHLETE, SESSION) === `${ATHLETE}/${SESSION}/aaaaaaaa-bbbb-4ccc-8ddd-000000000001.jpg`);
  test("uploads go to the private bucket as JPEG without overwriting", src.includes('BUCKET = "workout-reports"') && src.includes('contentType: "image/jpeg"') && src.includes("upsert: false"));
  test("re-drawing on a canvas drops hidden metadata such as GPS", src.includes("drawImage(") && src.includes('toBlob(resolve, "image/jpeg"'));
  test("upload failures resolve, never throw", /catch \(e\) \{\s*return \{ ok: false \};/.test(src));
}

section("Report sheet: optional, preview, remove, replace, never blocks the report");
{
  const train = read("js/train.js");
  test("only coached athletes with the switch on see the screenshot field", train.includes("if (screenshotsAllowed()) blocks.push(buildScreenshotBlock());") && /screenshotsAllowed\(\) \{[\s\S]*isCoachedAthlete\(\)[\s\S]*screenshotsEnabled\(\)/.test(train));
  test("the field says it is optional and private", train.includes("optional · up to") && train.includes("only you and your coach can see them"));
  test("preview, remove and replace controls exist", train.includes("data-shot-remove") && train.includes("data-shot-replace") && train.includes("URL.createObjectURL(blob)"));
  test("saved screenshots preview through short-lived private links", train.includes("AthlevoScreenshots.signedUrls(supabaseClient"));
  test("nothing is sent unless the athlete changed the screenshots", train.includes("if (screenshotDraft && screenshotsAllowed() && authSession?.user?.id)"));
  test("a failed upload still saves the report and tells the athlete", train.includes("could not be uploaded. You can add") && train.includes("else result.failed += 1;"));
  test("if the report itself fails, the just-uploaded files are removed", /The report did not save: remove the screenshots uploaded for it[\s\S]{0,200}AthlevoScreenshots\.remove\(supabaseClient, shots\.uploaded\)/.test(train));
  test("files the server did not keep are removed again", /data\.screenshots_not_saved && shots\.uploaded\.length[\s\S]{0,120}AthlevoScreenshots\.remove/.test(train));
  test("previews are released when the sheet closes", /releaseScreenshotPreviews\(screenshotDraft\);\s*screenshotDraft = null;/.test(train));
  test("thumbnails load lazily", train.includes('loading="lazy" decoding="async"'));
  const coachMode = read("js/coachMode.js");
  test("coach sees lazy thumbnails from server-signed links only", coachMode.includes('api("report_screenshots"') && coachMode.includes('loading="lazy"') && coachMode.includes("referrerpolicy=\"no-referrer\""));
  test("coach thumbnails only accept https links", coachMode.includes("if (!/^https:\\/\\//.test(src)) return"));
  const html = read("index.html");
  test("upload module loads before the report sheet", html.indexOf("js/screenshotUpload.js") > 0 && html.indexOf("js/screenshotUpload.js") < html.indexOf("js/train.js"));
}

section("Cleanup process for deleted reports and orphans");
{
  const sweep = read("scripts/sweep-workout-screenshots.mjs");
  test("orphan sweep is a dry run unless --delete is given", sweep.includes('process.argv.includes("--delete")') && /if \(!apply\)/.test(sweep));
  test("orphan sweep only removes files no report points to and older than a day", sweep.includes("referenced.has(") && sweep.includes("ONE_DAY_MS"));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
