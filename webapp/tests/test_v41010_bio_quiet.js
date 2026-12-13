// v4.10.10: a gene / pathway / process pick does not use the disease highlight bar (v4.11.4: it does zoom, like Show on map)
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path");
const S = (f) => fs.readFileSync(path.join(__dirname, "..", "static", f), "utf8");
const g = S("guide.js"), a = S("app.js");
assert.ok(/function showOnMap\(rows, label, zoom, quiet\)/.test(g) && /quiet: !!quiet/.test(g), "showOnMap passes quiet");
assert.ok(/showOnMap\(rows, "linked to " \+ d\.label, true, true\);\s*\/\/ v4\.11\.4/.test(g), "a pick zooms (v4.11.4) and does not show the bar");
assert.ok(/gd-show", function \(\) \{ showOnMap\(rows, "linked to " \+ d\.label, true, true\)/.test(g), "the Show on map button still zooms");
assert.ok(/closest to " \+ d\.label\)/.test(g), "disease briefing keeps its own highlight bar");
assert.ok(/\$\("highlight-bar"\)\.hidden = quiet;/.test(a) && /placeHighlightBar\(!quiet\)/.test(a), "quiet hides the bar");
console.log("test_v41010_bio_quiet: ok");
