// v4.10.14: docked icon rail (source checks): icons for every section, narrow when idle, full width on hover, opaque when open
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path");
const S = (f) => fs.readFileSync(path.join(__dirname, "..", "static", f), "utf8");
const js = S("rail.js"), css = S("style.css");
const secs = js.slice(js.indexOf("const RAIL_SECTIONS"), js.indexOf("];", js.indexOf("const RAIL_SECTIONS")));
const ids = (secs.match(/\["[a-z-]+", "[A-Za-z ]+"\]/g) || []).map((x) => x.match(/"([a-z-]+)"/)[1]);
assert.ok(ids.length === 6 && ids.indexOf("header-selected") < 0, "six sections, no Selected: " + ids);
ids.forEach((id) => assert.ok(js.indexOf('"' + id + "\": '<") > 0, "icon for " + id));
const tail = css.slice(css.indexOf("v4.10.14"));
assert.ok(/\.sec-rail \{ width: 30px;/.test(tail), "docked width");
assert.ok(/\.sec-rail:hover, \.sec-rail:has\(:focus-visible\) \{ width: 150px; background: #f7f8fa;/.test(tail), "opens fully, opaque");
assert.ok(/\.sec-rail \.sec-ico \{[^}]*opacity: \.55/.test(tail), "muted icons at rest");
assert.ok(/body\.has-rail main \{ padding-left: 40px !important; \}/.test(tail), "page padded for the docked rail");
const mj = S("map.js");
assert.ok(/>Clear All<\/button>/.test(mj) && !/>Clear annotations<\/button>/.test(mj), "toolbar button is Clear All");
console.log("test_v41014_rail_dock: ok");
