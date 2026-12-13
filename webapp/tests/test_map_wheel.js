/* Wheel / zoom-note test (v4.9.0): runs static/map.js init() against a stub DOM (same approach as test_map_init_smoke.js).
   - a plain wheel over the map does not call preventDefault and does not change the view; it brightens the zoom note
   - Ctrl+wheel and meta(⌘)+wheel call preventDefault and zoom
   - the note sits in the bottom-left column, with the zoom panel (overview + back button) before it in DOM order
   - the note reads 'Hold Ctrl or ⌘ to zoom' on a Mac. Run: node webapp/tests/test_map_wheel.js (Node >= 10) */
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path"), vm = require("vm");
const SRC = fs.readFileSync(path.join(__dirname, "..", "static", "map.js"), "utf8");

function stubEl(name) {
  const cls = new Set();
  const el = { name: name, _l: {}, hidden: false, style: {}, dataset: {}, children: [], parentNode: null, className: "",
    classList: { add(c) { cls.add(c); }, remove(c) { cls.delete(c); }, toggle(c, on) { if (on === undefined) on = !cls.has(c); if (on) cls.add(c); else cls.delete(c); return on; }, contains: (c) => cls.has(c) },
    addEventListener(t, f) { (this._l[t] = this._l[t] || []).push(f); }, setAttribute() {}, removeAttribute() {}, remove() {},
    appendChild(c) { if (c.parentNode) { const k = c.parentNode.children.indexOf(c); if (k >= 0) c.parentNode.children.splice(k, 1); } c.parentNode = this; this.children.push(c); return c; },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 500, right: 800, bottom: 500 }), querySelector: (s) => stubEl(s), querySelectorAll: () => [],
    getContext: () => new Proxy({}, { get: (_, k) => (k === "measureText" ? () => ({ width: 10 }) : () => {}), set: () => true }),
    set innerHTML(v) { this._h = v; }, get innerHTML() { return this._h || ""; }, value: "cluster", textContent: "", title: "", width: 150, height: 100 };
  return el;
}

function boot(nav) {
  const panel = stubEl("panel"), cache = {};
  panel.querySelector = (s) => (cache[s] = cache[s] || stubEl(s));
  const DA = { release: "r", onHighlight() {}, onReleaseChange() {}, onQueryChange() {}, onSelectionChange() {}, onNeighbours() {} };
  const pts = []; for (let i = 0; i < 100; i++) pts.push({ id: "D" + i, x: (i % 10) * 4, y: Math.floor(i / 10) * 2.5, label: "d" + i, cluster: i % 3 });
  const timers = [];
  const win = { DisAtlas: DA, addEventListener() {}, devicePixelRatio: 1, requestAnimationFrame: (f) => 0, cancelAnimationFrame() {}, ResizeObserver: undefined };
  if (nav) win.navigator = nav;
  const ctx = { window: win, document: { readyState: "complete", getElementById: () => panel, createElement: (t) => stubEl(t), createTextNode: () => stubEl("t"), addEventListener() {}, body: stubEl("b") },
    fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({ points: pts, method: "isomap", release: "r" }) }),
    requestAnimationFrame: win.requestAnimationFrame, cancelAnimationFrame() {},
    setTimeout: (f, ms) => { timers.push({ f: f, ms: ms }); return timers.length; }, clearTimeout() {},
    console, Math, Set, Map, Array, Object, Promise, URL: {} };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  return { win, panel, cache, timers, wrap: cache[".map-canvas-wrap"], canvas: cache[".map-canvas"] };
}
function wheel(t, extra) {
  let prevented = 0;
  const e = Object.assign({ clientX: 400, clientY: 250, deltaY: -100, deltaMode: 0, ctrlKey: false, metaKey: false, preventDefault() { prevented++; } }, extra || {});
  (t.canvas._l.wheel || []).forEach((f) => f(e));
  return prevented;
}
const view = (M) => { const s = M.state(); return s.zoom + "|" + s.n_in_view; };

(async () => {
  const t = boot(null);
  await new Promise((r) => setTimeout(r, 20));
  const M = t.win.DisAtlasMap; assert.ok(M, "map initialised");
  assert.strictEqual((t.canvas._l.wheel || []).length, 1, "one wheel listener on the canvas");

  // 1. plain wheel: no preventDefault, view unchanged, note brightened then dimmed after ~1.5 s
  const v0 = view(M), z0 = M.state().zoom;
  assert.strictEqual(wheel(t), 0, "plain wheel must not call preventDefault");
  assert.strictEqual(wheel(t, { deltaY: 120 }), 0);
  assert.strictEqual(view(M), v0, "plain wheel must not change the view");
  const corner = t.wrap.children.filter((c) => c.className === "map-corner-br")[0];
  assert.ok(corner, "bottom-left column appended to the map wrap");
  const note = corner.children[corner.children.length - 1];
  assert.strictEqual(note.className, "map-zoom-note", "note is the last item of the column");
  assert.strictEqual(note.textContent, "Hold Ctrl to zoom");
  assert.ok(note.classList.contains("hot"), "plain wheel brightens the note");
  const tm = t.timers.filter((x) => x.ms >= 1200 && x.ms <= 2000);
  assert.ok(tm.length >= 1, "a ~1.5 s timer dims the note again"); tm[tm.length - 1].f();
  assert.ok(!note.classList.contains("hot"), "note dims after the timer");

  // 2. Ctrl+wheel and meta+wheel: preventDefault and zoom (in on negative deltaY, out on positive)
  assert.strictEqual(wheel(t, { ctrlKey: true, deltaY: -100 }), 1, "ctrl+wheel calls preventDefault");
  const z1 = M.state().zoom; assert.ok(z1 > z0 * 1.3, "ctrl+wheel zooms in: " + z0 + " -> " + z1);
  assert.strictEqual(wheel(t, { metaKey: true, deltaY: 100 }), 1, "meta+wheel calls preventDefault");
  const z2 = M.state().zoom; assert.ok(z2 < z1, "meta+wheel zooms out: " + z1 + " -> " + z2);
  // trackpad pinch arrives as a small ctrlKey wheel
  assert.strictEqual(wheel(t, { ctrlKey: true, deltaY: -8 }), 1);
  assert.ok(M.state().zoom > z2, "pinch (ctrlKey, small delta) zooms");

  // 3. zoom panel (overview + back button) comes before the note in the column, i.e. stacked above it
  const zp = corner.children[0];
  assert.strictEqual(zp.className, "map-zoom-panel", "zoom panel is first in the column");
  assert.ok(corner.children.indexOf(zp) < corner.children.indexOf(note), "zoom panel before the note in DOM order");
  assert.ok(zp.children.indexOf(t.cache[".map-mini"]) >= 0, "overview inset is inside the zoom panel");
  assert.ok(zp.children.indexOf(t.cache[".map-back"]) >= 0, "back button is inside the zoom panel");
  // zoomed (a strong ctrl+wheel): back button and overview visible -> zoom panel shown and the wrap marked zoomed
  wheel(t, { ctrlKey: true, deltaY: -400 });
  assert.ok(M.state().zoom > 1.25, "zoomed in: " + M.state().zoom);
  assert.strictEqual(t.cache[".map-back"].hidden, false, "back button shown when zoomed");
  assert.strictEqual(zp.hidden, false, "zoom panel shown when zoomed");
  assert.ok(t.wrap.classList.contains("zoomed"), "wrap marked zoomed");
  // back to the fit scale by ctrl+wheel out at the same point: panel hidden again
  wheel(t, { ctrlKey: true, deltaY: 400 }); wheel(t, { ctrlKey: true, deltaY: 400 }); wheel(t, { ctrlKey: true, deltaY: 400 });
  assert.ok(M.state().zoom < 1.25, "zoomed out: " + M.state().zoom);

  // 4. +/- buttons still zoom (modebar click handler)
  const mb = t.cache[".map-modebar"], zb = M.state().zoom;
  const btn = (act) => ({ target: { closest: () => ({ dataset: { act: act } }) } });
  (mb._l.click || []).forEach((f) => f(btn("zoomin")));
  assert.ok(M.state().zoom > zb, "+ button zooms in");
  const zc = M.state().zoom; (mb._l.click || []).forEach((f) => f(btn("zoomout")));
  assert.ok(M.state().zoom < zc, "- button zooms out");
  assert.strictEqual((t.canvas._l.dblclick || []).length, 1, "double-click handler still bound");
  assert.ok((t.canvas._l.mousedown || []).length >= 1, "drag-pan handler still bound");

  // 5. Mac wording from navigator.platform and from userAgentData
  const tm1 = boot({ platform: "MacIntel" });
  const n1 = tm1.wrap.children.filter((c) => c.className === "map-corner-br")[0].children[1];
  assert.strictEqual(n1.textContent, "Hold Ctrl or \u2318 to zoom");
  const tm2 = boot({ platform: "", userAgentData: { platform: "macOS" } });
  assert.strictEqual(tm2.wrap.children.filter((c) => c.className === "map-corner-br")[0].children[1].textContent, "Hold Ctrl or \u2318 to zoom");
  const tw = boot({ platform: "Win32" });
  assert.strictEqual(tw.wrap.children.filter((c) => c.className === "map-corner-br")[0].children[1].textContent, "Hold Ctrl to zoom");
  await new Promise((r) => setTimeout(r, 20));
  console.log("map wheel tests passed");
})().catch((e) => { console.error(e); process.exit(1); });
