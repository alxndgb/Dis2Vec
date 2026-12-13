/* Smoke test: run map.js init() against a stub DOM + stub DisAtlas, push the three highlight call shapes through the
   real registered listener and exercise zoomTo / back button. Run: node webapp/tests/test_map_init_smoke.js */
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path"), vm = require("vm");
function stubEl(name) {
  const el = { _l: {}, hidden: false, style: {}, dataset: {}, classList: { add() {}, toggle() {}, contains: () => false }, children: [],
    addEventListener(t, f) { (this._l[t] = this._l[t] || []).push(f); }, setAttribute() {}, appendChild() {}, remove() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 500 }), querySelector: (s) => stubEl(s), querySelectorAll: () => [],
    getContext: () => new Proxy({}, { get: (_, k) => (k === "measureText" ? () => ({ width: 10 }) : () => {}), set: () => true }),
    set innerHTML(v) { this._h = v; }, get innerHTML() { return this._h || ""; }, value: "cluster", textContent: "", title: "", width: 0, height: 0 };
  return el;
}
const panel = stubEl("panel"), cache = {};
panel.querySelector = (s) => (cache[s] = cache[s] || stubEl(s));
const wl = {}, listeners = {};
const DA = { release: "r", onHighlight: (cb) => { listeners.hl = cb; }, onReleaseChange() {}, onQueryChange() {}, onSelectionChange() {}, onNeighbours() {} };
const pts = []; for (let i = 0; i < 100; i++) pts.push({ id: "D" + i, x: (i % 10) * 4, y: Math.floor(i / 10) * 2.5, label: "d" + i, cluster: i % 3 });
const frames = [];
const win = { DisAtlas: DA, addEventListener: (t, f) => { wl[t] = f; }, devicePixelRatio: 1,
  requestAnimationFrame: (f) => { frames.push(f); return frames.length; }, cancelAnimationFrame() {}, ResizeObserver: undefined };
const ctx = { window: win, document: { readyState: "complete", getElementById: () => panel, createElement: () => stubEl("x"), createTextNode: () => stubEl("t"), addEventListener() {}, body: stubEl("b") },
  fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({ points: pts, method: "isomap", release: "r" }) }),
  requestAnimationFrame: win.requestAnimationFrame, cancelAnimationFrame() {}, console, Math, Set, Map, Array, Object, Promise, URL: {} };
win.requestAnimationFrame = ctx.requestAnimationFrame;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "static", "map.js"), "utf8"), ctx);
(async () => {
  await new Promise((r) => setTimeout(r, 20));
  const M = win.DisAtlasMap; assert.ok(M && listeners.hl, "map initialised and highlight listener registered");
  const hl = () => { const h = M.state().highlight; return h && JSON.parse(JSON.stringify(h)); };
  listeners.hl({ ids: ["D1", "D2"], label: "assistant" });
  assert.deepStrictEqual(hl(), { label: "assistant", n: 2 });
  listeners.hl(null); assert.strictEqual(hl(), null);
  listeners.hl(["D3"], { label: "legacy" }); assert.deepStrictEqual(hl(), { label: "legacy", n: 1 });
  listeners.hl({ ids: [] }); assert.strictEqual(hl(), null);
  wl["disatlas:highlight"]({ detail: { ids: ["D4"], label: "evt" } }); assert.deepStrictEqual(hl(), { label: "evt", n: 1 });
  // zoom: single point -> capped, animated (view not yet moved before frames run)
  assert.strictEqual(M.state().zoom, 1);
  assert.strictEqual(M.zoomTo(["D55"]), 1);
  let ts = 0; while (frames.length) { ts += 120; frames.shift()(ts); }
  const z = M.state().zoom; assert.ok(z > 1 && z <= 3.5 + 1e-6, "zoom " + z);
  assert.ok(M.state().n_in_view >= 5 && M.state().n_in_view < 100, "n_in_view " + M.state().n_in_view);
  M.zoomBy(10); while (frames.length) { ts += 120; frames.shift()(ts); }
  assert.ok(M.state().zoom <= 3.5 + 1e-6, "agent zoom_factor capped: " + M.state().zoom);
  assert.strictEqual(panel.querySelector(".map-back").hidden, false, "back button visible when zoomed");
  M.zoomTo("fit"); while (frames.length) { ts += 120; frames.shift()(ts); }
  assert.ok(Math.abs(M.state().zoom - 1) < 0.03); assert.strictEqual(panel.querySelector(".map-back").hidden, true);
  console.log("smoke ok");
})().catch((e) => { console.error(e); process.exit(1); });
