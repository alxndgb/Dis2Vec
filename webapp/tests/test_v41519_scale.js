// v4.15.19: the radar has one fixed scale 0-100 (rings 25/50/75/100) and light colour bands 90-100 green, 70-90 yellow, below 70 red.
const fs = require("fs"), assert = require("assert"), path = require("path"), vm = require("vm");
const S = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const ctx = { window: {} }; vm.createContext(ctx); vm.runInContext(S("static/radar.js"), ctx);
const R = ctx.window.DisAtlasRadar;
const mk = (vals) => { const n = 3, ids = ["A", "B", "C"], pairs = [["A", "B"], ["A", "C"], ["B", "C"]].map((p, i) => ({ a: p[0], b: p[1], a_label: "D" + p[0], b_label: "D" + p[1], cos_percentile: vals[i] }));
  return { P: { pairs, cos_universe: 1000 }, members: ids.map((d) => ({ disease_id: d })) }; };
const all = (s, re) => { const out = []; let m; re.lastIndex = 0; while ((m = re.exec(s))) out.push(m); return out; };
const radii = (s, cls) => all(s, new RegExp('class="' + cls + '[^"]*" cx="0" cy="0" r="([0-9.]+)"', "g")).map((m) => +m[1]);
const dist = (s) => all(s, /class="pv-rd-pt" cx="(-?[0-9.]+)" cy="(-?[0-9.]+)"/g).map((m) => Math.hypot(+m[1], +m[2]));
const a = mk([99.9, 96.1, 94.9]), b = mk([40, 70, 100]);
const sa = R.svg(a.P, a.members), sb = R.svg(b.P, b.members);
// the same rings for every selection
assert.deepStrictEqual(radii(sa, "pv-rd-ring"), radii(sb, "pv-rd-ring"), "rings do not depend on the values");
assert.deepStrictEqual(radii(sa, "pv-rd-ring").map((r) => Math.round(r / 92 * 100)), [25, 50, 75, 100], "rings at 25, 50, 75, 100");
// bands: 100 green outermost, then 90 yellow, then 70 red, drawn largest first
const bands = all(sa, /class="pv-rd-band (pv-rd-[gyr])" cx="0" cy="0" r="([0-9.]+)"/g).map((m) => [m[1], Math.round(+m[2] / 92 * 100)]);
assert.deepStrictEqual(bands, [["pv-rd-g", 100], ["pv-rd-y", 90], ["pv-rd-r", 70]], "colour bands");
assert.deepStrictEqual(radii(sa, "pv-rd-band"), radii(sb, "pv-rd-band"), "bands fixed");
// a point sits at value/100 of the radius, so 40 is well inside and nothing is clamped to a centre at 90
const d = dist(sb).map((x) => Math.round(x / 92 * 100)).sort((x, y) => x - y);
assert.deepStrictEqual(d, [40, 70, 100], "positions on the fixed scale");
assert.ok(/>40\.0</.test(sb) && /class="pv-rd-tick"[^>]*>25</.test(sb) && /class="pv-rd-tick"[^>]*>75</.test(sb), "labels");
const pv = S("static/pair_view.js"), css = S("static/pair_view.css"), ix = S("static/index.html");
assert.ok(/pv-rd-leg/.test(pv) && /fixed scale/.test(pv) && !/centre 90/.test(pv), "legend and caption");
assert.ok(/\.pv-radar-svg \.pv-rd-g \{ fill: #[0-9a-f]{6}/.test(css) && /\.pv-rd-y \{ fill/.test(css) && /\.pv-rd-r \{ fill/.test(css), "band colours");
assert.ok(/radar\.js\?v=v41519/.test(ix) && /pair_view\.css\?v=v41519/.test(ix), "cache tags");
console.log("test_v41519_scale: ok");
