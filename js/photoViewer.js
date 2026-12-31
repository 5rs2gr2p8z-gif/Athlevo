/*
 *  Athlevo — opens a private photo full size   ·   window.AthlevoPhotoViewer
 *
 *  Photos in messages and workout reports are private files behind links that stop working after a
 *  few minutes. The page keeps the link it was given when it loaded, so a photo opened later answered
 *  "InvalidJWT". Here every tap asks the server for a new link first (the server checks again who is
 *  asking), tries once more if that link fails, and otherwise says so and offers another try.
 *
 *    open(fresh, { alt, opener })   fresh() returns a promise of a new link, or null when there is none
 *    heal(img, fresh)               a small picture whose own link ran out: replaced once
 *    sameFile(links, old)           the new link to the same file as an old one
 *
 *  Links are never stored, logged or put in the address bar.
 */
(function (global) {
  "use strict";
  var doc = global.document;
  var FAILED = "This photo could not be opened. Check your connection and try again.";
  var CSS =
    ".apv{position:fixed;inset:0;z-index:10000;display:flex;flex-direction:column;background:#000;color:#fff}" +
    ".apv-bar{display:flex;justify-content:flex-end;padding:calc(8px + env(safe-area-inset-top)) 12px 8px}" +
    ".apv button{min-width:44px;min-height:44px;padding:0 16px;border:1px solid #fff;border-radius:22px;background:#000;color:#fff;font:inherit;cursor:pointer}" +
    ".apv button:focus-visible{outline:2px solid #fff;outline-offset:3px}" +
    ".apv-stage{flex:1;min-height:0;display:flex;overflow:auto;-webkit-overflow-scrolling:touch;padding-bottom:env(safe-area-inset-bottom)}" +
    ".apv-stage img{margin:auto;max-width:100%;max-height:100%;object-fit:contain;cursor:zoom-in}" +
    ".apv-stage.is-zoomed img{max-width:none;max-height:none;width:200%;cursor:zoom-out}" +
    ".apv-note{margin:auto;padding:24px;text-align:center;max-width:320px}.apv-note p{margin:0 0 16px}" +
    ".apv-open{display:block;padding:0;border:0;background:none;cursor:pointer;font:inherit}" +
    ".apv-open:focus-visible{outline:2px solid currentColor;outline-offset:2px}";
  var current = null;

  function make(tag, className, text) {
    var el = doc.createElement(tag);
    if (className) el.className = className;
    if (text) el.textContent = text;
    return el;
  }
  if (doc && doc.head) {
    var style = make("style");
    style.textContent = CSS;
    doc.head.appendChild(style);
  }

  function usable(link) { return typeof link === "string" && /^(https?:|blob:)/.test(link) ? link : null; }
  function ask(fresh) {
    return Promise.resolve().then(fresh).then(usable, function () { return null; });
  }

  function close() {
    var v = current;
    if (!v) return;
    current = null;
    doc.removeEventListener("keydown", v.onKey, true);
    if (v.root.parentNode) v.root.parentNode.removeChild(v.root);
    if (v.opener && v.opener.focus && doc.contains(v.opener)) v.opener.focus();
  }

  function open(fresh, options) {
    options = options || {};
    close();
    var root = make("div", "apv"), bar = make("div", "apv-bar"), stage = make("div", "apv-stage");
    var shut = make("button", "", "Close");
    var v = current = { root: root, opener: options.opener || null, onKey: null };
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", options.alt || "Photo");
    shut.type = "button";
    shut.addEventListener("click", close);
    bar.appendChild(shut);
    root.appendChild(bar);
    root.appendChild(stage);

    function show(node) { stage.className = "apv-stage"; stage.textContent = ""; stage.appendChild(node); }
    function note(text, again) {
      var box = make("div", "apv-note"), line = make("p", "", text);
      line.setAttribute("role", again ? "alert" : "status");
      box.appendChild(line);
      if (again) {
        var retry = make("button", "", "Try again");
        retry.type = "button";
        retry.addEventListener("click", function () { shut.focus(); load(1); });
        box.appendChild(retry);
      }
      show(box);
    }
    // `left` = how many more new links to ask for when this one does not open.
    function load(left) {
      note("Loading photo…", false);
      ask(fresh).then(function (link) {
        if (current !== v) return;
        function failed() {
          if (current !== v) return;
          if (left > 0) load(left - 1); else note(FAILED, true);
        }
        if (!link) return failed();
        var img = make("img");
        img.alt = options.alt || "Photo";
        img.referrerPolicy = "no-referrer";
        img.addEventListener("load", function () { if (current === v) show(img); });
        img.addEventListener("error", failed);
        img.addEventListener("click", function () { stage.classList.toggle("is-zoomed"); });
        img.src = link;
      });
    }
    v.onKey = function (event) {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); return; }
      if (event.key !== "Tab") return;
      // Keep the keyboard inside the viewer.
      var all = root.querySelectorAll("button"), last = all[all.length - 1];
      if (event.shiftKey && doc.activeElement === all[0]) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && doc.activeElement === last) { event.preventDefault(); all[0].focus(); }
    };
    doc.addEventListener("keydown", v.onKey, true);
    doc.body.appendChild(root);
    shut.focus();
    load(1);
  }

  // Android's back button closes the photo, not the app.
  if (global.addEventListener) global.addEventListener("athlevo:native-back", function (event) {
    if (!current) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    close();
  }, true);

  function heal(img, fresh) {
    if (!img || img.apvHealed) return Promise.resolve(false);
    img.apvHealed = true;
    return ask(fresh).then(function (link) { if (link) img.src = link; return Boolean(link); });
  }

  function fileOf(link) { return String(link || "").split("?")[0]; }
  function sameFile(links, old) {
    var file = fileOf(old);
    return (links || []).filter(function (link) { return file && fileOf(link) === file; })[0] || null;
  }

  global.AthlevoPhotoViewer = { open: open, close: close, isOpen: function () { return Boolean(current); }, heal: heal, sameFile: sameFile };
})(window);
