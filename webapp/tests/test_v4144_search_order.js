// v4.14.4: search bar order Disease | Gene, pathway or process | Drug
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path");
const S = (f) => fs.readFileSync(path.join(__dirname, "..", "static", f), "utf8");
const h = S("index.html"), c = S("style.css");
const i = h.indexOf('id="search-query"'), g = h.indexOf('id="guide-panel"'), d = h.indexOf('id="search-drug"'), k = h.indexOf('id="drug-card"');
assert.ok(i > 0 && g > i && d > g && k > d, "order in the page: disease, gene / pathway, drug (drug card stays with the drug box)");
assert.ok(/class="qfield qfield-drug"[^>]*>\s*<i class="qico ico-drug"/.test(h), "drug field is marked qfield-drug");
assert.ok(h.indexOf("</section>", d) > k && h.lastIndexOf('<section class="panel qbar"', d) > 0, "drug box still inside the search bar");
assert.ok(/min-width: 821px\) \{ \.qbar \{ grid-template-columns: minmax\(0,1fr\) minmax\(0,1\.2fr\) minmax\(0,1fr\); \} \}/.test(c), "wider middle column for the gene box");
assert.ok(/\.qfield-drug \.dropdown, \.qfield-drug \.gd-dd, \.qfield-drug \.drug-dd \{ left: auto; right: 0; \}/.test(c), "drug lists open leftwards from the right edge");
assert.ok(/\.qfield-drug #drug-card \{ left: auto; right: 0; \}/.test(c), "drug card opens leftwards");
assert.ok(/max-width: 820px\) \{ \.qbar #guide-panel \{ order: 3; \} \}/.test(c), "narrow layout keeps Disease | Drug on the first row");
assert.ok(/style\.css\?v=v4144/.test(h), "css cache tag bumped");
const mc = S("map.css");
assert.ok(/\.map-canvas-wrap \{ height: calc\(100vh - 360px\) !important; \}\s*$/.test(mc), "map is shorter than the earlier 300px rule and this rule is last");
assert.ok(/#chat-panel \{ height: calc\(100vh - 28px\) !important; \}\s*$/.test(c), "chat panel leaves a gap at the bottom and this rule is last");
assert.ok(/map\.css\?v=v4144/.test(h), "map.css cache tag bumped");
console.log("test_v4144_search_order: ok");
