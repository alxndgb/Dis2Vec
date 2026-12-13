/* Smoke test for the guide layer in map.js: runs init() against a stub DOM, feeds cluster names, neighbour confidence and highlight
   weights, zooms in/out and asserts that drawing (rings, names, overview) never throws. Run: node webapp/tests/test_map_guide_smoke.js */
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path"), vm = require("vm");
function stubEl(name) {
  const el = { _l: {}, hidden: false, style: {}, dataset: {}, classList: { add() {}, toggle() {}, contains: () => false }, children: [], checked: true,
    addEventListener(t, f) { (this._l[t] = this._l[t] || []).push(f); }, setAttribute() {}, appendChild() {}, remove() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 500 }), querySelector: (s) => stubEl(s), querySelectorAll: () => [],
    getContext: () => new Proxy({}, { get: (_, k) => (k === "measureText" ? (t) => ({ width: String(t).length * 6 }) : () => {}), set: () => true }),
    set innerHTML(v) { this._h = v; }, get innerHTML() { return this._h || ""; }, value: "cluster", textContent: "", title: "", width: 150, height: 100 };
  return el;
}
const panel = stubEl("panel"), cache = {};
panel.querySelector = (s) => (cache[s] = cache[s] || stubEl(s));
const errors = [], calls = [], listeners = {};
const DA = { release: "r", onHighlight: (cb) => { listeners.hl = cb; }, onReleaseChange() {}, onQueryChange() {}, onSelectionChange() {}, onNeighbours: (cb) => { listeners.nb = cb; } };
const pts = []; for (let i = 0; i < 100; i++) pts.push({ id: "D" + i, x: (i % 10) * 4, y: Math.floor(i / 10) * 2.5, label: "d" + i, cluster: i % 3 });
const clusters = [{ cluster: 0, n: 40, x: 8, y: 5, label: "Heart muscle disease", basis: "names", examples: ["d1"] }, { cluster: 1, n: 30, x: 20, y: 10, label: "Near d5", basis: "central", examples: ["d5"] }];
const frames = [];
const win = { DisAtlas: DA, addEventListener() {}, devicePixelRatio: 1, requestAnimationFrame: (f) => { frames.push(f); return frames.length; }, cancelAnimationFrame() {}, ResizeObserver: undefined };
const ctx = { window: win, document: { readyState: "complete", getElementById: () => panel, createElement: () => stubEl("x"), createTextNode: () => stubEl("t"), addEventListener() {}, body: stubEl("b") },
  fetch: (u) => { calls.push(u); return Promise.resolve({ ok: true, json: () => Promise.resolve(/guide\/clusters/.test(u) ? { clusters } : { points: pts, method: "isomap", release: "r" }) }); },
  requestAnimationFrame: win.requestAnimationFrame, cancelAnimationFrame() {}, console: { log: console.log, error: (...a) => errors.push(a), warn: (...a) => errors.push(a) }, Math, Set, Map, Array, Object, Promise, URL: {} };
win.requestAnimationFrame = ctx.requestAnimationFrame;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "static", "map.js"), "utf8"), ctx);
(async () => {
  await new Promise((r) => setTimeout(r, 30));
  const M = win.DisAtlasMap; assert.ok(M, "map initialised");
  assert.ok(calls.some((u) => /\/api\/guide\/clusters/.test(u)), "cluster names requested after the map loads");
  listeners.hl({ ids: ["D1", "D2", "D3"], label: "linked to X" });
  M.setHighlightWeights({ D1: 1, D2: 0.4 });                 // D3 has no weight -> default style
  listeners.nb && listeners.nb([{ disease_id: "D4", probability: 0.97, probability_sd: 0.01 }, { disease_id: "D5", probability: 0.6, probability_sd: 0.2 }]);
  let ts = 0; M.zoomTo(["D55"]); while (frames.length) { ts += 120; frames.shift()(ts); }
  assert.ok(M.state().zoom > 1.25, "zoomed in, overview eligible");
  M.zoomTo("fit"); while (frames.length) { ts += 120; frames.shift()(ts); }
  M.setHighlightWeights(null);
  assert.deepStrictEqual(errors, [], "no errors while drawing: " + JSON.stringify(errors));
  console.log("guide smoke ok");
})().catch((e) => { console.error(e); process.exit(1); });
