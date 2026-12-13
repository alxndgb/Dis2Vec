// v4.10.12: a drug pick zooms to its diseases once (source checks on the load path)
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path");
const S = (f) => fs.readFileSync(path.join(__dirname, "..", "static", f), "utf8");
const d = S("drugs.js"), m = S("map.js");
const i = d.indexOf("data = d; render(); emit();");
assert.ok(i > 0 && d.slice(i, i + 400).indexOf("disatlas:drug-zoom") > 0, "load() dispatches drug-zoom right after the drug data is drawn");
assert.strictEqual(d.split('"disatlas:drug-zoom"').length - 1, 2, "one dispatch on pick, one on the zoom-to button");
const emitBody = d.slice(d.indexOf("function emit()"), d.indexOf("function emit()") + 700);
assert.ok(emitBody.indexOf("drug-zoom") < 0, "emit() (used by the status filters) does not zoom");
assert.ok(/addEventListener\("disatlas:drug-zoom"[\s\S]{0,200}zoomToIds\(S\.drug\.rows/.test(m), "map zooms to the drug diseases");
console.log("test_v41012_drug_zoom: ok");
