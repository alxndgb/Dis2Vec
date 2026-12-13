// v4.10.13: the drug block in the hover card sets dark text on its light background (source check)
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path");
const css = fs.readFileSync(path.join(__dirname, "..", "static", "map.css"), "utf8");
assert.ok(/\.map-tooltip \.tt-drug \{ background: #f8fafc; color: #111827; \}/.test(css), "drug block text is dark");
assert.ok(/\.map-tooltip \.tt-drug-h \{ color: #111827;/.test(css), "drug name is dark");
assert.ok(/\.tt-drug-s\.sh-hub \{ opacity: 1;/.test(css), "hub line is not faded");
console.log("test_v41013_tip_contrast: ok");
