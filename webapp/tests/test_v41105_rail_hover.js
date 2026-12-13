// v4.11.5: the section rail closes on pointer leave; a mouse click must not keep it open. Source checks.
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path");
const rd = f => fs.readFileSync(path.join(__dirname, "..", "static", f), "utf8");
const css = rd("style.css"), js = rd("rail.js"), h = rd("index.html");
assert.ok(!/\.sec-rail:focus-within/.test(css), "no focus-within expansion (a clicked link keeps focus)");
assert.strictEqual((css.match(/\.sec-rail:has\(:focus-visible\)/g) || []).length, 3, "keyboard focus still opens it");
assert.ok(/e\.detail > 0 && a\.blur\) a\.blur\(\)/.test(js), "a mouse click blurs the link");
assert.ok(/style\.css\?v=v\d+/.test(h) && /rail\.js\?v=v41105/.test(h), "cache tags");
console.log("test_v41105_rail_hover: ok");
