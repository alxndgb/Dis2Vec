// v4.13.7: Esc in the Why close window closes only that window; the main window's deselect / clear-all / mode-switch handlers run only when it is closed.
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path"), vm = require("vm");
const S = f => fs.readFileSync(path.join(__dirname, "..", "static", f), "utf8");

// a small fake page: window capture listeners run first, then document listeners; stopImmediatePropagation ends the dispatch
function makePage() {
  const L = { wc: [], wb: [], d: [] }, els = {};
  const mkEl = id => { const e = { id, hidden: false, className: "", innerHTML: "", textContent: "", style: {}, children: [], focused: 0, tabIndex: null,
    classList: { add() {}, remove() {}, contains() { return false; } }, addEventListener() {}, appendChild(c) { e.children.push(c); return c; },
    querySelector() { return els.__card || (els.__card = mkEl("card")); }, focus() { e.focused++; }, getAttribute() { return null; } }; return e; };
  const get = id => els[id] || (els[id] = mkEl(id));
  const activeEl = mkEl("map"); 
  const document = { body: mkEl("body"), activeElement: activeEl, createElement: t => mkEl(t), getElementById: get, querySelector: () => null,
    addEventListener: (t, f) => { if (t === "keydown") L.d.push(f); } };
  const win = { addEventListener: (t, f, cap) => { if (t === "keydown") (cap ? L.wc : L.wb).push(f); }, dispatchEvent() {}, DisAtlasMapLinks: null };
  const ctx = vm.createContext({ window: win, document, fetch: () => new Promise(() => {}), console, Event: function () {}, CustomEvent: function () {}, encodeURIComponent });
  vm.runInContext(S("pair_view.js"), ctx);
  function key(k) {
    const ev = { key: k, target: activeEl, stopped: false, prevented: false, stopImmediatePropagation() { this.stopped = true; }, preventDefault() { this.prevented = true; } };
    for (const f of [].concat(L.wc, L.d, L.wb)) { if (ev.stopped) break; f(ev); }
    return ev;
  }
  return { win, document, key, els, activeEl, L };
}

{ const p = makePage(), PV = p.win.DisAtlasPairView;
  let mainCalls = 0;
  p.document.addEventListener("keydown", e => { if (e.key === "Escape") mainCalls++; });   // stands in for the page's deselect / clear-all handlers
  assert.strictEqual(PV.isOpen(), false);
  p.key("Escape"); assert.strictEqual(mainCalls, 1, "closed: Esc reaches the main window");
  PV.open({ disease_id: "MONDO:1", label: "A" }, { disease_id: "MONDO:2", label: "B" });
  assert.strictEqual(PV.isOpen(), true, "window open");
  assert.ok(p.els.__card && p.els.__card.focused === 1 && p.els.__card.tabIndex === -1, "focus moves into the window when it opens");
  const ev = p.key("Escape");
  assert.strictEqual(PV.isOpen(), false, "Esc closes the window");
  assert.strictEqual(mainCalls, 1, "open: Esc never reaches the main window handlers (selection and annotations untouched)");
  assert.ok(ev.stopped && ev.prevented, "the event is consumed");
  assert.strictEqual(p.activeEl.focused, 1, "focus returns to the element that had it");
  p.key("Escape"); assert.strictEqual(mainCalls, 2, "closed again: the main window's Esc works as before");
  PV.open({ disease_id: "MONDO:1", label: "A" }, { disease_id: "MONDO:2", label: "B" });
  p.key("Enter"); assert.strictEqual(PV.isOpen(), true, "only Esc closes it"); }

// the real main-window handlers stand down while the window is open
const G = /window\.DisAtlasPairView && window\.DisAtlasPairView\.isOpen && window\.DisAtlasPairView\.isOpen\(\)/;
{ const a = S("app.js"); assert.ok(!/key !== "Escape"/.test(a), "app.js: no separate Esc handler (v4.14.2 moved it into agent_bridge.js)"); }
{ const a = S("agent_bridge.js"), i = a.indexOf("function escOwnedElsewhere"), g = a.slice(i).search(G), s = a.slice(i).indexOf("somethingToClear");
  assert.ok(i > 0 && g > 0 && g < s, "agent_bridge.js: Esc checks the pop-up first"); }
{ const a = S("modes.js"), i = a.indexOf('e.key === "Escape"'), g = a.slice(i, i + 200).search(G);
  assert.ok(i > 0 && g > 0, "modes.js: mode-switch Esc checks the pop-up"); }
assert.ok(/window\.addEventListener\("keydown", function \(e\) \{ if \(e\.key === "Escape" && !host\.hidden\) \{ e\.stopImmediatePropagation\(\); e\.preventDefault\(\); close\(\); \} \}, true\)/.test(S("pair_view.js")), "pair_view.js: capture listener on window");
console.log("test_v4137_esc: ok");
