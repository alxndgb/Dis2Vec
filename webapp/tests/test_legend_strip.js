// v4.10.7: the legend is a short strip that scrolls sideways (source checks)
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path");
const css = fs.readFileSync(path.join(__dirname, "..", "static", "map.css"), "utf8"), js = fs.readFileSync(path.join(__dirname, "..", "static", "map.js"), "utf8");
const last = css.slice(css.lastIndexOf("v4.10.7"));
assert.ok(/flex-direction:\s*column/.test(last) && /flex-wrap:\s*wrap/.test(last), "items fill columns");
assert.ok(/overflow-x:\s*auto/.test(last) && /overflow-y:\s*hidden/.test(last), "scrolls sideways only");
const hgt = Number((/height:\s*(\d+)px !important; max-height/.exec(last) || [])[1]); assert.ok(hgt > 0 && hgt <= 104 * 0.63, "at least 37% lower than the 104px cap, got " + hgt);
assert.ok(!/legend\.addEventListener\("wheel"/.test(js), "no wheel handler: a vertical wheel over the legend scrolls the page");
assert.ok(!/overscroll-behavior-x:\s*contain/.test(last), "horizontal overscroll is not captured");
console.log("test_legend_strip: ok");
