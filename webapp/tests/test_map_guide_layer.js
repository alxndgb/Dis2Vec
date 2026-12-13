/* Unit tests for the guide-layer helpers in static/map.js (run: node webapp/tests/test_map_guide_layer.js). */
"use strict";
const assert = require("assert");
const M = require("../static/map.js");
let n = 0;
function t(name, fn) { fn(); n++; console.log("ok -", name); }

t("confidenceLevel mirrors the server thresholds", () => {
  assert.strictEqual(M.confidenceLevel(0.95, 0.01), "high");
  assert.strictEqual(M.confidenceLevel(0.95, 0.08), "medium");   // strong score but runs disagree
  assert.strictEqual(M.confidenceLevel(0.8, 0.1), "medium");
  assert.strictEqual(M.confidenceLevel(0.8, 0.2), "low");
  assert.strictEqual(M.confidenceLevel(0.5, 0), "low");
  assert.strictEqual(M.confidenceLevel(null, null), "low");
});
t("ringStyle: stronger links are thicker and more opaque; dashed when seeds disagree", () => {
  const h = M.ringStyle(0.97, 0.01), m = M.ringStyle(0.8, 0.1), l = M.ringStyle(0.5, 0.02);
  assert.ok(h.lw > m.lw && m.lw > l.lw); assert.ok(h.alpha > m.alpha && m.alpha > l.alpha);
  assert.strictEqual(h.dashed, false); assert.strictEqual(M.ringStyle(0.97, 0.15).dashed, true);
  assert.strictEqual(M.ringStyle(undefined, undefined).level, "low");
});
t("weightStyle clamps and grows with weight", () => {
  assert.ok(M.weightStyle(1).r > M.weightStyle(0).r); assert.ok(M.weightStyle(1).alpha > M.weightStyle(0).alpha);
  assert.deepStrictEqual(M.weightStyle(5), M.weightStyle(1)); assert.deepStrictEqual(M.weightStyle(-2), M.weightStyle(0));
  assert.deepStrictEqual(M.weightStyle(null), M.weightStyle(0.5));
});
const measure = (t) => t.length * 6 + 6;
t("placeLabels: biggest cluster wins an overlap, smaller one is dropped", () => {
  const out = M.placeLabels([{ x: 100, y: 100, text: "Small", n: 5 }, { x: 105, y: 102, text: "Large", n: 50 }], measure, 400, 300);
  assert.deepStrictEqual(out.map((o) => o.text), ["Large"]);
});
t("placeLabels: non-overlapping labels all kept, off-map labels dropped, central-basis labels placed last", () => {
  const items = [{ x: 60, y: 50, text: "A", n: 3 }, { x: 200, y: 50, text: "B", n: 9 }, { x: 5, y: 5, text: "Edge label", n: 99 }, { x: 200, y: 52, text: "Weak", n: 500, weak: true }];
  const out = M.placeLabels(items, measure, 400, 300);
  assert.deepStrictEqual(out.map((o) => o.text).sort(), ["A", "B"]);   // Edge leaves the map; Weak collides with B (B placed first although n smaller)
});
t("placeLabels: respects the label cap and never overlaps", () => {
  const items = []; for (let i = 0; i < 100; i++) items.push({ x: 20 + (i % 10) * 36, y: 20 + Math.floor(i / 10) * 20, text: "L" + i, n: i });
  const out = M.placeLabels(items, measure, 400, 300, 12);
  assert.ok(out.length <= 12);
  for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) {
    const a = out[i], b = out[j], wa = measure(a.text), wb = measure(b.text);
    assert.ok(Math.abs(a.x - b.x) >= (wa + wb) / 2 || Math.abs(a.y - b.y) >= 12, "overlap " + a.text + "/" + b.text);
  }
});
const ext = { x0: -10, x1: 10, y0: -5, y1: 5 };
t("miniViewport: full fit view covers the whole overview, zoomed view is a smaller rectangle inside it", () => {
  const W = 800, H = 500, base = M.viewFor(Math.min((W - 32) / 20, (H - 32) / 10), 0, 0, W, H);
  const full = M.miniViewport(base, W, H, ext, 150, 100);
  assert.ok(full.w >= 140 && full.h >= 60);
  const z = M.viewFor(base.s * 4, 5, 2, W, H), r = M.miniViewport(z, W, H, ext, 150, 100);
  assert.ok(r.w < full.w / 2 && r.h < full.h / 2 + 1);
  assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= 150.001 && r.y + r.h <= 100.001);
});
t("miniToData inverts the overview transform (round trip incl. y flip)", () => {
  const T = M.miniTransform(ext, 150, 100);
  [[-10, -5], [0, 0], [7, 3]].forEach(([x, y]) => {
    const mx = x * T.s + T.ox, my = -y * T.s + T.oy, d = M.miniToData(mx, my, ext, 150, 100);
    assert.ok(Math.abs(d.x - x) < 1e-9 && Math.abs(d.y - y) < 1e-9);
  });
});
t("viewport centre of a view centred on data (cx,cy) lands on that point of the overview", () => {
  const W = 800, H = 500, v = M.viewFor(80, 3, -1, W, H), r = M.miniViewport(v, W, H, ext, 150, 100), T = M.miniTransform(ext, 150, 100);
  assert.ok(Math.abs((r.x + r.w / 2) - (3 * T.s + T.ox)) < 1e-6 && Math.abs((r.y + r.h / 2) - (1 * T.s + T.oy)) < 1e-6);
});
t("shortLabel trims long names at a word boundary", () => {
  assert.strictEqual(M.shortLabel("Epilepsy"), "Epilepsy");
  const s = M.shortLabel("Near deafness with labyrinthine aplasia, microtia, and microdontia");
  assert.ok(s.length <= 28 && /\u2026$/.test(s) && !/\s\u2026$/.test(s), s);
});
console.log(n + " tests passed");
