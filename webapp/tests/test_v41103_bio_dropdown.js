// v4.11.3: the gene / pathway / process dropdown is wider than its box (it may cover the chat while open). Source check.
// Run: node webapp/tests/test_v41103_bio_dropdown.js
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path");
const css = fs.readFileSync(path.join(__dirname, "..", "static", "style.css"), "utf8");
const m = /\.qfield-bio \.gd-dd \{([^}]*)\}/.exec(css);
assert.ok(m, "rule present");
assert.ok(/width:\s*max\(100%,\s*560px\)/.test(m[1]), "at least 560px wide: " + m[1]);
assert.ok(/max-width:\s*min\(92vw,\s*760px\)/.test(m[1]), "capped by the window");
assert.ok(!/width:\s*min\(100%/.test(m[1]), "no longer capped to the box width");
assert.ok(/\.qbar \{[^}]*z-index:\s*40/.test(css), "the search bar stacks above the chat panel");
console.log("test_v41103_bio_dropdown: ok");
