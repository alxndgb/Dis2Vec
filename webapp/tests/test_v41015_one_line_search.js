// v4.10.15: the Disease, Drug and Gene boxes share one line on wide screens (source check)
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path");
const css = fs.readFileSync(path.join(__dirname, "..", "static", "style.css"), "utf8");
const tail = css.slice(css.indexOf("v4.10.15"));
assert.ok(/\.qbar \{ grid-template-columns: minmax\(0,1fr\) minmax\(0,1fr\) minmax\(0,1\.2fr\); \}/.test(tail), "three columns");
assert.ok(/\.qbar #guide-panel \{ grid-column: auto; \}/.test(tail), "gene box no longer spans a second row");
assert.ok(/max-width: 820px\) \{ \.qbar \{ grid-template-columns: minmax\(0,1fr\) minmax\(0,1fr\); \} \.qbar #guide-panel \{ grid-column: 1 \/ -1; \}/.test(tail), "two-row fallback");
console.log("test_v41015_one_line_search: ok");
