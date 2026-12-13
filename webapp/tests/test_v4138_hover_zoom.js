// v4.13.9: hovering a disease in the chat that is outside the map view shows the full map once; leaving does not zoom back in.
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path"), vm = require("vm");
const src = fs.readFileSync(path.join(__dirname, "..", "static", "map.js"), "utf8");
assert.ok(/anim\.tag === "hov"/.test(src), "hover fit code present");
assert.ok(!/restoreHoverView|hovSaved|viewIncluding/.test(src), "no partial zoom or restore code left");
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
const wl = {}, DA = { release: "r", onHighlight() {}, onReleaseChange() {}, onQueryChange() {}, onSelectionChange() {}, onNeighbours() {} };
const pts = []; for (let i = 0; i < 100; i++) pts.push({ id: "D" + i, x: (i % 10) * 4, y: Math.floor(i / 10) * 2.5, label: "d" + i, cluster: i % 3 });
const frames = [], timers = [];
const win = { DisAtlas: DA, addEventListener: (t, f) => { wl[t] = f; }, devicePixelRatio: 1, requestAnimationFrame: (f) => { frames.push(f); return frames.length; }, cancelAnimationFrame() {}, ResizeObserver: undefined };
const ctx = { window: win, document: { readyState: "complete", getElementById: () => panel, createElement: () => stubEl("x"), createTextNode: () => stubEl("t"), addEventListener() {}, body: stubEl("b") },
  fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({ points: pts, method: "isomap", release: "r" }) }),
  requestAnimationFrame: win.requestAnimationFrame, cancelAnimationFrame() {}, console, Math, Set, Map, Array, Object, Promise, URL: {},
  setTimeout: (f, ms) => { timers.push({ f, ms, on: true }); return timers.length; }, clearTimeout: (h) => { if (timers[h - 1]) timers[h - 1].on = false; } };
win.requestAnimationFrame = ctx.requestAnimationFrame;
vm.createContext(ctx); vm.runInContext(src, ctx);
let ts = 0; const run = () => { while (frames.length) { ts += 120; frames.shift()(ts); } };
const fire = () => { const t = timers.filter(x => x.on && x.ms === 220); t.forEach(x => { x.on = false; x.f(); }); return t.length; };
(async () => {
  await new Promise((r) => setTimeout(r, 20));
  const M = win.DisAtlasMap, st = () => M.state();
  M.zoomTo(["D55"]); run();                         // zoomed in on one disease
  const z0 = st().zoom, n0 = st().n_in_view; assert.ok(z0 > 1.5, "zoomed in " + z0);
  assert.strictEqual(M.hoverDisease("D55"), "on_map"); run(); assert.strictEqual(st().zoom, z0, "hover on a visible disease leaves the view alone");
  assert.strictEqual(M.hoverDisease(null), false); assert.strictEqual(fire(), 0, "nothing scheduled");
  assert.strictEqual(M.hoverDisease("D0"), "off_view"); M.hoverDisease("D99"); run();   // a second off-view hover does not restart the move
  assert.ok(Math.abs(st().zoom - 1) < 0.03, "full map shown: zoom " + st().zoom);
  assert.ok(st().n_in_view > n0, "the whole map is in view");
  assert.strictEqual(M.hoverDisease("D0"), "on_map", "the hovered disease and its marker are in view");
  M.hoverDisease(null); assert.strictEqual(fire(), 0, "no restore scheduled when the pointer leaves"); run();
  assert.ok(Math.abs(st().zoom - 1) < 0.03, "the view stays on the full map after leaving: " + st().zoom);
  // a later hover on a visible disease changes nothing
  M.hoverDisease("D5"); run(); assert.ok(Math.abs(st().zoom - 1) < 0.03); M.hoverDisease(null);
  console.log("test_v4138_hover_zoom: ok");
})().catch((e) => { console.error(e); process.exit(1); });
