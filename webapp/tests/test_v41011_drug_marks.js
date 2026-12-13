// v4.10.11: drug markers are larger and bold; the cluster legend is hidden by a class that beats the strip rule (source checks)
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path");
const S = (f) => fs.readFileSync(path.join(__dirname, "..", "static", f), "utf8");
const js = S("map.js"), css = S("map.css");
assert.ok(/var R = Math\.max\(8, Math\.min\(13, r \* 3\.8\)\)/.test(js), "larger drug markers");
assert.ok(/ctx\.strokeStyle = "#1a1a1a"; ctx\.lineWidth = 1\.8/.test(js) && /ctx\.strokeStyle = "#fff"; ctx\.lineWidth = 5; ctx\.stroke\(\)/.test(js), "halo and dark outline");
assert.ok(/ds\.alpha >= 0\.8 \? 1 : ds\.alpha/.test(js), "full opacity for non-hub rows");
const tail = css.slice(css.lastIndexOf(".map-legend.ctx-off"));
assert.ok(/\.map-legend\.ctx-off \{ display: none !important; \}/.test(tail), "class rule exists");
assert.ok(css.indexOf(".map-legend.ctx-off") > css.indexOf("v4.10.7"), "class rule comes after the strip rule");
console.log("test_v41011_drug_marks: ok");
