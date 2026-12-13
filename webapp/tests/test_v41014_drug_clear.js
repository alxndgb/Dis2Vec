// v4.10.14 -> v4.11.4: the Drug panel no longer has its own Clear button (v4.11.4 removed it); the map toolbar's Clear All clears the drug.
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path");
const S = (f) => fs.readFileSync(path.join(__dirname, "..", "static", f), "utf8");
const d = S("drugs.js"), c = S("map.css"), m = S("map.js"), b = S("agent_bridge.js");
assert.ok(d.indexOf('class="drug-clear"') < 0, "no separate clear button in the drug card (removed in v4.11.4)");
assert.ok(/classList\.contains\("drug-clear"\)\) clearDrug\(\)/.test(d), "the drug-clear click handler still calls clearDrug()");
assert.ok(/\.drug-pop\.docked \.drug-clear \{/.test(c), "docked panel keeps the clear-button style");
assert.ok(/class="map-clear-ann"[^>]*>Clear All<\/button>/.test(m) && m.indexOf(">Clear annotations<") < 0, "toolbar button reads Clear All");
assert.ok(/g && g\.clear\) g\.clear\(\)/.test(b), "Clear All clears the drug");
console.log("test_v41014_drug_clear: ok");
