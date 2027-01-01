import assert from "node:assert/strict"; import { readFileSync } from "node:fs";
const src = readFileSync(new URL("../js/trainCalendar.js", import.meta.url), "utf8"), fn = src.match(/function monthText\(monday\) \{[\s\S]*?\n  \}/)[0], months = src.match(/MONTHS = \[[\s\S]*?\]/)[0];
const text = new Function("const " + months + "; const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; }; " + fn + "; return monthText;")();
assert.equal(text(new Date(2027, 0, 4)), "January 2027");
assert.equal(text(new Date(2026, 11, 28)), "Dec \u2013 Jan 2027", "the week of New Year");
assert.equal(text(new Date(2026, 5, 29)), "Jun \u2013 Jul 2026");
assert.equal(text(new Date(2027, 1, 1)), "February 2027");
console.log("4 passed");
