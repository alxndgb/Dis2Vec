// v4.11.4: gene / pathway / process pick zooms the map; the drug button is called "show on map". Source checks.
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path");
const rd = f => fs.readFileSync(path.join(__dirname, "..", "static", f), "utf8");
const g = rd("guide.js"), d = rd("drugs.js"), h = rd("index.html");
assert.ok(/showOnMap\(rows, "linked to " \+ d\.label, true, true\);\s*\/\/ v4\.11\.4/.test(g), "a pick zooms");
assert.ok(/class="drug-zoom"[^>]*>show on map<\/button>/.test(d), "drug button label");
assert.ok(!/>zoom to<\/button>/.test(d), "old label gone");
assert.ok(/contains\("drug-zoom"\)/.test(d), "handler unchanged");
const st = rd("style.css"), gc = rd("guide.css");
assert.ok(/<div class="drug-head">[\s\S]{0,500}class="drug-zoom"[\s\S]{0,500}<div class="drug-chips">/.test(d), "head row (id, counts, button) above the chips");
assert.ok(/\.drug-head \.drug-zoom \{[^}]*margin-left: auto/.test(st), "button stays right");
assert.ok(/\.gd-pop \{[^}]*width: min\(max\(300px, 46%\), 440px/.test(gc), "popup is at least 300px");
assert.ok(!/gd-clear/.test(g), "no Clear button in the biology card");
assert.ok(/gd-pop-x[\s\S]{0,120}closePop\(true\)/.test(g), "the x closes and clears");
assert.ok(/\.gd-pop \.gd-res-top > b:first-child \{ display: none; \}/.test(gc), "no duplicate title");
assert.ok(/guide\.js\?v=v4\d+/.test(h) && /drugs\.js\?v=v4\d+/.test(h), "cache tags (guide.js tag is bumped by later releases)");
console.log("test_v41104_show_on_map: ok");
