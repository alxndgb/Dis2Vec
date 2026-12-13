// v4.15.11: the overall-confidence badge is sized by level and explained by a ?
const assert = require("assert"), fs = require("fs"), path = require("path");
const S = (f) => fs.readFileSync(path.join(__dirname, "..", "static", f), "utf8");
const gj = S("guide.js"), css = S("guide.css"), ix = S("index.html");
assert.ok(/badge\(conf\.level \|\| "medium", "gd-size"\)/.test(gj), "the briefing heading badge asks for the sized variant");
assert.ok(/function confTip\(\)/.test(gj) && /class="pv-q gd-conf-q"/.test(gj) && /\+ confTip\(\) \+/.test(gj), "a ? with a tip follows 'overall confidence'");
assert.ok(/at least 5 recorded gene links/.test(gj) && /no recorded genes/.test(gj) && /0\.88/.test(gj) && /0\.05/.test(gj), "the tip states the rules (cosine thresholds 0.88 / 0.63)");
for (const lv of ["medium", "high"]) { assert.ok(new RegExp("\\.gd-badge\\.gd-size\\.gd-" + lv + " \\{ font-size: \\d+px").test(css), lv + " size rule"); }
const px = (re) => +css.match(re)[1];
assert.ok(px(/\.gd-badge\.gd-size \{ font-size: (\d+)px/) < px(/\.gd-size\.gd-medium \{ font-size: (\d+)px/) && px(/\.gd-size\.gd-medium \{ font-size: (\d+)px/) < px(/\.gd-size\.gd-high \{ font-size: (\d+)px/), "low < medium < high");
assert.ok(/guide\.css\?v=v(?:4159c|4152[0123456])/.test(ix) && /guide\.js\?v=v(?:4159c|4152[0123456])/.test(ix), "cache tags bumped");
// the plain list badges are unchanged: no size class unless asked
assert.ok(/\(extra \? " " \+ extra : ""\)/.test(gj));
// a selection of several diseases has no weak/moderate/strong label in its heading (the confidence panel below stays)
assert.ok(!/selected disease"\)\) \+ "<\/h2> " \+ badge2/.test(gj), "no level badge in the selection heading");
console.log("test_v41511_conf_size: ok");
