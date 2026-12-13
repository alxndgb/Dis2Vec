/* Unit tests for the pure helpers exported by static/map.js (run: node webapp/tests/test_map_highlight_framing.js). */
"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const M = require("../static/map.js");

let n = 0;
function t(name, fn) { fn(); n++; console.log("ok -", name); }

t("normalise: app.js single {ids,label} object", () => {
  assert.deepStrictEqual(M.normaliseHighlightArgs({ ids: ["a", "b"], label: "L" }), { ids: ["a", "b"], label: "L" });
});
t("normalise: legacy (ids, opts)", () => {
  assert.deepStrictEqual(M.normaliseHighlightArgs(["a"], { label: "X" }), { ids: ["a"], label: "X" });
  assert.deepStrictEqual(M.normaliseHighlightArgs(["a"]), { ids: ["a"], label: undefined });
});
t("normalise: null / undefined / junk = clear, Set ids accepted", () => {
  assert.strictEqual(M.normaliseHighlightArgs(null).ids.length, 0);
  assert.strictEqual(M.normaliseHighlightArgs(undefined).ids.length, 0);
  assert.strictEqual(M.normaliseHighlightArgs({}).ids.length, 0);
  assert.strictEqual(M.normaliseHighlightArgs("x").ids.length, 0);
  assert.deepStrictEqual(M.normaliseHighlightArgs({ ids: new Set(["q"]), label: "S" }).ids, ["q"]);
});
t("listener: both call shapes set the highlight, null / empty clears", () => {
  const calls = [];
  const L = M.makeHighlightListener((ids, o) => calls.push(["set", ids.slice(), o.label]), () => calls.push(["clear"]));
  L({ ids: ["MONDO:1", "MONDO:2"], label: "assistant" });   // what app.js emits
  L(["MONDO:3"], { label: "legacy" });                       // legacy shape
  L(null);                                                   // app.js clearHighlight
  L({ ids: [], label: "x" });
  L([], {});
  assert.deepStrictEqual(calls, [
    ["set", ["MONDO:1", "MONDO:2"], "assistant"], ["set", ["MONDO:3"], "legacy"], ["clear"], ["clear"], ["clear"]]);
});
t("frameBox: tiny / single-point box is capped at MAX_FRAME_ZOOM x fit (>= ~28% of the map visible)", () => {
  const W = 800, H = 500, baseS = 10;
  const f = M.frameBox({ x0: 3, x1: 3, y0: -2, y1: -2 }, W, H, baseS);
  assert.strictEqual(f.s, baseS * M.MAX_FRAME_ZOOM);
  assert.ok(1 / (f.s / baseS) >= 0.28, "visible fraction " + 1 / (f.s / baseS));
  assert.deepStrictEqual([f.cx, f.cy], [3, -2]);
});
t("frameBox: moderate box is padded; whole-map box never zooms out past fit", () => {
  const W = 800, H = 500, baseS = 10;
  const mid = M.frameBox({ x0: 0, x1: 20, y0: 0, y1: 10 }, W, H, baseS);   // 20x10 data units, padded x1.9
  assert.ok(mid.s > baseS && mid.s <= baseS * M.MAX_FRAME_ZOOM);
  assert.ok((W - 32) / mid.s >= 20 * 1.89, "box plus padding fits horizontally");
  const all = M.frameBox({ x0: -40, x1: 40, y0: -25, y1: 25 }, W, H, baseS);
  assert.strictEqual(all.s, baseS);
});
t("easing and view interpolation hit endpoints and stay monotonic in scale", () => {
  assert.strictEqual(M.easeInOutCubic(0), 0); assert.strictEqual(M.easeInOutCubic(1), 1);
  const W = 800, H = 500, a = M.viewFor(10, 0, 0, W, H), b = M.viewFor(35, 12, -7, W, H);
  const v0 = M.interpView(a, b, 0, W, H), v1 = M.interpView(a, b, 1, W, H);
  assert.ok(Math.abs(v0.s - a.s) < 1e-9 && Math.abs(v1.s - b.s) < 1e-9 && Math.abs(v1.tx - b.tx) < 1e-6 && Math.abs(v1.ty - b.ty) < 1e-6);
  let prev = 0; for (let k = 0; k <= 10; k++) { const v = M.interpView(a, b, M.easeInOutCubic(k / 10), W, H); assert.ok(v.s >= prev); prev = v.s; }
  assert.ok(M.ANIM_MS >= 300 && M.ANIM_MS <= 400);
});
t("source check: old 40x cap and 1/6 query zoom are gone; back button + shared listener present", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "static", "map.js"), "utf8");
  assert.ok(!/baseS \* 40/.test(src) && !/zoomAt\(1 \/ 6\)/.test(src));
  assert.ok(/map-back/.test(src) && /makeHighlightListener\(setHighlight, clearHL\)/.test(src));
});
console.log(n + " tests passed");
