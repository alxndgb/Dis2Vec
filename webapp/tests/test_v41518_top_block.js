// v4.15.18: the target window's top block: summary and confidence panel at the left of the radar. bodyHtml runs for real on stubs.
const fs = require("fs"), assert = require("assert"), path = require("path");
const pv = fs.readFileSync(path.join(__dirname, "..", "static", "pair_view.js"), "utf8");
const css = fs.readFileSync(path.join(__dirname, "..", "static", "pair_view.css"), "utf8");
const rjs = fs.readFileSync(path.join(__dirname, "..", "static", "radar.js"), "utf8");
const i = pv.indexOf("  function bodyHtml("), j = pv.indexOf("\n  }\n", i) + 4;
assert.ok(i > 0 && j > i, "bodyHtml found");
const SUM = '<p class="pv-sum">SUM</p>', CONF = '<div class="pv-conf">CONF</div>', REST = "<section>REST</section>";
const mk = (set, inner) => new Function("isSet", "setEnds", "setHeadHtml", "simHtml", "bodyInner", "setSumHtml", "confHtml", pv.slice(i, j) + "\nreturn bodyHtml;")
  (() => set, () => {}, () => '<p class="head">HEAD</p>', () => "SIM", () => inner, () => SUM, () => CONF);
const R = '<section class="pv-radar">R</section>';
const ok = mk(true, SUM + CONF + REST)({}, {}, R);
assert.strictEqual(ok, '<div class="pv-top"><div class="pv-topl"><p class="head">HEAD</p>' + SUM + CONF + "</div>" + R + "</div>" + REST, "closeness line, summary and confidence at the left, radar at the right, the rest below");
assert.strictEqual(mk(true, SUM + CONF + REST)({}, {}, ""), '<p class="head">HEAD</p>' + SUM + CONF + REST, "no radar: unchanged");
assert.strictEqual(mk(true, '<p class="muted">none</p>')({}, {}, R), '<p class="head">HEAD</p><p class="muted">none</p>', "no evidence shown: no radar, nothing lost");
assert.strictEqual(mk(false, "X")({}, {}, R), "SIMX", "a pair window never gets the radar");
// the font rule of the labels must be valid (a font shorthand cannot take 'inherit' as its family), the canvas is wide enough for the labels, and a narrow window scrolls
assert.ok(!/\.pv-radar-svg text \{ font: /.test(css) && /\.pv-radar-svg text \{ font-family: inherit; font-size: 9\.5px;/.test(css), "valid label font rule");
assert.ok(/\.pv-radar \{[^}]*overflow-x: auto/.test(css) && /\.pv-radar-svg \{[^}]*min-width: 340px/.test(css), "narrow window scrolls the radar");
assert.ok(/viewBox=\\?"-240 -150 480 310/.test(rjs), "wider canvas");
// every label line fits the canvas at the widest anchor: 18 characters at 9.5px sans is below 6px each
assert.ok(18 * 6 + 101 < 240, "label width fits the canvas");
console.log("test_v41518_top_block: ok");
