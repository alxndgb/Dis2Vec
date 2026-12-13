/* Splitter drag test: runs the splitter block of static/layout.js against a stub DOM. Run: node webapp/tests/test_splitter.js */
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path");
const src = fs.readFileSync(path.join(__dirname, "../static/layout.js"), "utf8");
const block = src.slice(src.indexOf("/* splitter:begin */"), src.indexOf("/* splitter:end */"));
assert(block.length > 500, "splitter block not found");
function mk(innerWidth, saved) {
  const L = {}, store = saved ? { "disatlas.chatWidth2": String(saved) } : {};
  const on = (o) => (t, f) => { (o[t] = o[t] || []).push(f); };
  const fire = (o, t, e) => (o[t] || []).forEach(f => f(e || {}));
  const win = { innerWidth, _l: {}, addEventListener: null, dispatchEvent() {} }; win.addEventListener = on(win._l);
  const doc = { _l: {}, hidden: false, body: { cls: new Set(), classList: { add(c) { doc.body.cls.add(c); }, remove(c) { doc.body.cls.delete(c); } } } };
  doc.addEventListener = on(doc._l);
  const panel = { style: { width: "", flexBasis: "" }, getBoundingClientRect() { const w = parseFloat(this.style.width) || 380; return { right: innerWidth - 20, width: w, left: innerWidth - 20 - w }; } };
  const bar = { _l: {}, attrs: {}, captured: null, failCapture: false, setAttribute(k, v) { this.attrs[k] = v; }, setPointerCapture(id) { if (this.failCapture) throw new Error("InvalidPointerId"); this.captured = id; },
    releasePointerCapture() { this.captured = null; } }; bar.addEventListener = on(bar._l);
  const els = { "chat-panel": panel, "chat-splitter": bar };
  const document = Object.assign(doc, { getElementById: id => els[id] || null });
  const ls = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = v; }, removeItem: k => { delete store[k]; } };
  new Function("document", "window", "localStorage", "requestAnimationFrame", "Event", block)(document, win, ls, f => f(), function () {});
  return { win, doc, panel, bar, store, fire, L };
}
const down = (t) => t.fire(t.bar._l, "pointerdown", { button: 0, pointerId: 1, preventDefault() {} });
const move = (t, x, extra) => t.fire(t.win._l, "pointermove", Object.assign({ clientX: x, pointerType: "mouse", buttons: 1 }, extra));
// 1. width can reach 80% of the viewport, not more, and not less than 280
let t = mk(1600); down(t);
move(t, 1600 - 20 - 1280); assert.strictEqual(t.panel.style.width, "1280px");
move(t, 0); assert.strictEqual(t.panel.style.width, "1280px", "clamped at 80%");
move(t, 1590); assert.strictEqual(t.panel.style.width, "280px", "clamped at 280");
// 2. pointerup on the window ends the drag, saves the width, and later moves are ignored
move(t, 1600 - 20 - 700); t.fire(t.win._l, "pointerup"); assert(!t.doc.body.cls.has("splitter-dragging"));
assert.strictEqual(t.store["disatlas.chatWidth2"], "700"); move(t, 1000); assert.strictEqual(t.panel.style.width, "700px", "no drag after release");
// 3. capture refused: the drag still ends on window release
t = mk(1600); t.bar.failCapture = true; down(t); assert(t.doc.body.cls.has("splitter-dragging")); t.fire(t.win._l, "pointerup");
assert(!t.doc.body.cls.has("splitter-dragging")); const w3 = t.panel.style.width; move(t, 900); assert.strictEqual(t.panel.style.width, w3, "panel does not follow the cursor after a refused-capture release");
// 4. a missed release: a mouse move with no button held ends the drag
t = mk(1600); down(t); move(t, 1000); const w0 = t.panel.style.width; move(t, 800, { buttons: 0 });
assert(!t.doc.body.cls.has("splitter-dragging")); assert.strictEqual(t.panel.style.width, w0); move(t, 500); assert.strictEqual(t.panel.style.width, w0);
// 5. lost capture, blur, hidden tab and Escape each end the drag
const enders = [t => t.fire(t.bar._l, "lostpointercapture"), t => t.fire(t.win._l, "blur"), t => { t.doc.hidden = true; t.fire(t.doc._l, "visibilitychange"); }, t => t.fire(t.win._l, "keydown", { key: "Escape" })];
enders.forEach((f, i) => { t = mk(1600); down(t); move(t, 1000); f(t); assert(!t.doc.body.cls.has("splitter-dragging"), "ender " + i); });
// 6. a saved width above 80% is clamped on load; a window resize re-clamps
t = mk(1000, 900); assert.strictEqual(t.panel.style.width, "800px");
t = mk(1600); down(t); move(t, 1600 - 20 - 1200); t.fire(t.win._l, "pointerup"); t.win.innerWidth = 1000; t.fire(t.win._l, "resize"); assert.strictEqual(t.panel.style.width, "800px");
console.log("splitter tests passed");
