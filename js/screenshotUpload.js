/*
 *  Athlevo — optional workout screenshots (client)   ·   window.AthlevoScreenshots
 *
 *  An athlete can attach up to 3 screenshots (Garmin, COROS, Strava, a watch face) to a workout
 *  report. They are private: only the athlete and their currently assigned coach can see them.
 *
 *  · Checked before anything uploads: image type, size, and how many are attached.
 *  · Shrunk on the phone before upload (longest side 1600 px, JPEG), so a 4 MB screenshot
 *    becomes a few hundred KB and loads quickly on mobile data. Re-drawing the image also drops
 *    its hidden metadata (such as GPS position).
 *  · Uploaded straight to the private "workout-reports" bucket under the athlete's own sign-in, at
 *    <their id>/<workout id>/<random>.jpg. Storage rules refuse any other folder.
 *  · Never sent to AI features, analytics or Community.
 *
 *  Uploading is optional and never blocks the report: a failed upload is reported to the athlete
 *  and the report is saved without it.
 */
(function () {
  "use strict";

  var BUCKET = "workout-reports";
  var MAX_SCREENSHOTS = 3;
  var MAX_INPUT_BYTES = 20 * 1024 * 1024;   // what the athlete picks (before shrinking)
  var MAX_UPLOAD_BYTES = 5 * 1024 * 1024;   // the bucket's own limit
  var TARGET_BYTES = 600 * 1024;            // aim: comfortably small on mobile data
  var MAX_EDGE = 1600;
  var INPUT_TYPES = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"];
  var SIGNED_SECONDS = 600;

  /** Why this file cannot be attached, or null. `attached` is how many are already on the report. */
  function validateFile(file, attached) {
    if (!file) return "That file could not be read.";
    if ((attached || 0) >= MAX_SCREENSHOTS) return "You can attach up to " + MAX_SCREENSHOTS + " screenshots.";
    var type = String(file.type || "").toLowerCase();
    var name = String(file.name || "").toLowerCase();
    var heicByName = !type && /\.(heic|heif)$/.test(name);
    if (INPUT_TYPES.indexOf(type) < 0 && !heicByName) return "Please choose an image (JPEG, PNG, WebP or HEIC).";
    if (!(file.size > 0)) return "That image is empty.";
    if (file.size > MAX_INPUT_BYTES) return "That image is too large. Please choose one under 20 MB.";
    return null;
  }

  /** The size to draw at: the longest side at most `max`, never enlarged. */
  function scaledSize(width, height, max) {
    var w = Math.max(1, Math.round(Number(width) || 1));
    var h = Math.max(1, Math.round(Number(height) || 1));
    var limit = max || MAX_EDGE;
    var scale = Math.min(1, limit / Math.max(w, h));
    return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
  }

  function uuid() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") return window.crypto.randomUUID();
    var bytes = new Uint8Array(16);
    window.crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    var hex = Array.prototype.map.call(bytes, function (b) { return ("0" + b.toString(16)).slice(-2); }).join("");
    return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16) + "-" + hex.slice(16, 20) + "-" + hex.slice(20);
  }

  /** <athlete id>/<workout id>/<random>.jpg — the only shape the server and storage accept. */
  function newPath(userId, sessionId) {
    return String(userId) + "/" + String(sessionId) + "/" + uuid() + ".jpg";
  }

  function loadImage(file) {
    if (typeof window.createImageBitmap === "function") {
      return window.createImageBitmap(file).catch(function () { return loadWithElement(file); });
    }
    return loadWithElement(file);
  }

  function loadWithElement(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.decoding = "async";
      img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("decode")); };
      img.src = url;
    });
  }

  function toBlob(canvas, quality) {
    return new Promise(function (resolve) { canvas.toBlob(resolve, "image/jpeg", quality); });
  }

  /** A small JPEG of the picked image, or a rejected promise with a message for the athlete. */
  async function shrink(file) {
    var image;
    try { image = await loadImage(file); }
    catch (e) { throw new Error("That image could not be opened. Try a screenshot saved as JPEG or PNG."); }
    var size = scaledSize(image.width, image.height, MAX_EDGE);
    var canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    var ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";                 // transparent PNGs become white, not black
    ctx.fillRect(0, 0, size.width, size.height);
    ctx.drawImage(image, 0, 0, size.width, size.height);
    if (image.close) try { image.close(); } catch (e) {}
    var qualities = [0.82, 0.72, 0.6, 0.5];
    var blob = null;
    for (var i = 0; i < qualities.length; i += 1) {
      blob = await toBlob(canvas, qualities[i]);
      if (blob && blob.size <= TARGET_BYTES) break;
    }
    if (!blob) throw new Error("That image could not be prepared.");
    if (blob.size > MAX_UPLOAD_BYTES) throw new Error("That image is still too large after shrinking.");
    return blob;
  }

  function bucket(client) {
    return client && client.storage && client.storage.from(BUCKET);
  }

  /** Upload one shrunk image. Resolves { ok, path } and never throws. */
  async function upload(client, userId, sessionId, blob) {
    var store = bucket(client);
    if (!store || !userId || !sessionId || !blob) return { ok: false };
    var path = newPath(userId, sessionId);
    try {
      var result = await store.upload(path, blob, { contentType: "image/jpeg", cacheControl: "3600", upsert: false });
      return result && !result.error ? { ok: true, path: path } : { ok: false };
    } catch (e) {
      return { ok: false };
    }
  }

  /** Delete the athlete's own files (best effort). */
  async function remove(client, paths) {
    var store = bucket(client);
    var list = (paths || []).filter(Boolean);
    if (!store || !list.length) return;
    try { await store.remove(list); } catch (e) {}
  }

  /** Short-lived links for the athlete's own files, keyed by path. */
  async function signedUrls(client, paths) {
    var store = bucket(client);
    var list = (paths || []).filter(Boolean);
    var out = {};
    if (!store || !list.length) return out;
    try {
      var result = await store.createSignedUrls(list, SIGNED_SECONDS);
      (result && result.data || []).forEach(function (row) {
        if (row && row.path && row.signedUrl) out[row.path] = row.signedUrl;
      });
    } catch (e) {}
    return out;
  }

  window.AthlevoScreenshots = {
    MAX_SCREENSHOTS: MAX_SCREENSHOTS,
    INPUT_ACCEPT: INPUT_TYPES.join(","),
    validateFile: validateFile,
    scaledSize: scaledSize,
    newPath: newPath,
    shrink: shrink,
    upload: upload,
    remove: remove,
    signedUrls: signedUrls
  };
})();
