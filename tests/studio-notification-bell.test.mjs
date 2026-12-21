/* Coach Studio bell: a real click must open the panel (the bell re-renders while the click is
 * still bubbling, so the "click outside closes it" listener must ignore the replaced element). */
import { readFileSync } from "node:fs";
import vm from "node:vm";

let passed = 0, failed = 0;
const test = (name, condition) => {
  if (condition) { passed += 1; console.log(`PASS — ${name}`); }
  else { failed += 1; console.log(`FAIL — ${name}`); }
};

function fakePage() {
  const docListeners = {};
  const host = { gen: 0, html: "", listeners: [] };
  const makeEl = (kind, gen) => ({
    kind, gen,
    get isConnected() { return kind === "outside" || this.gen === host.gen; },
    closest(sel) { return kind === "bell" && sel === "[data-notif-toggle]" ? this : null; }
  });
  Object.defineProperty(host, "innerHTML", {
    get() { return this.html; },
    set(v) { this.html = v; this.gen += 1; this.bell = makeEl("bell", this.gen); }
  });
  host.addEventListener = (type, fn) => { if (type === "click") host.listeners.push(fn); };
  host.contains = el => el.kind === "bell" && el.isConnected;
  const doc = {
    hidden: false,
    getElementById: id => (id === "cs-notif" ? host : null),
    addEventListener: (type, fn) => { (docListeners[type] = docListeners[type] || []).push(fn); }
  };
  const win = { document: doc, location: { hash: "", pathname: "/athlevo-coach-studio" }, navigator: {},
    addEventListener() {}, setInterval() {}, fetch: async () => ({ ok: false, json: async () => ({}) }) };
  const click = target => {
    const e = { target, preventDefault() {} };
    host.listeners.forEach(fn => fn(e));
    (docListeners.click || []).forEach(fn => fn(e));
  };
  return { host, win, click, outside: makeEl("outside", 0) };
}

const src = readFileSync("./js/studioNotifications.js", "utf8");
const page = fakePage();
const ctx = vm.createContext({ window: page.win, setInterval() {}, fetch: page.win.fetch, console });
vm.runInContext(src, ctx);
page.win.AthlevoStudioNotifications.start({ token: async () => null });
const isOpen = () => /aria-expanded="true"/.test(page.host.innerHTML) && !/cs-notif-panel" hidden/.test(page.host.innerHTML);

test("the bell starts closed", !isOpen());
page.click(page.host.bell);
test("clicking the bell opens the panel", isOpen());
page.click(page.host.bell);
test("clicking the bell again closes it", !isOpen());
page.click(page.host.bell);
page.click(page.outside);
test("a click elsewhere on the page closes it", !isOpen());
test("Coach Studio loads the fixed bell script, not a cached copy",
  readFileSync("./coach-studio.html", "utf8").includes("/js/studioNotifications.js?v=cs2"));

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
