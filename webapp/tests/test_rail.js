/* Section rail test (v4.9.0): runs the core and DOM blocks of static/rail.js against a stub DOM.
   Checks the section -> marker mapping (hidden sections dropped, nested Selected flagged), the active-section and
   next/previous logic, scroll progress, keyboard keys, marker clicks and rebuilds on hidden changes.
   Run: node webapp/tests/test_rail.js (Node >= 10) */
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path");
const src = fs.readFileSync(path.join(__dirname, "../static/rail.js"), "utf8");
const cut = (a, b) => { const i = src.indexOf(a), j = src.indexOf(b); assert(i >= 0 && j > i, a + " block not found"); return src.slice(i, j); };
const core = cut("/* rail:core:begin */", "/* rail:core:end */"), dom = cut("/* rail:dom:begin */", "/* rail:dom:end */");
const R = new Function(core + "\nreturn { RAIL_SECTIONS: RAIL_SECTIONS, railPresent: railPresent, railActive: railActive, railStep: railStep, railProgress: railProgress, railKey: railKey };")();
const mkInit = new Function(core + dom + "\nreturn initRail;")();

// ---- stub DOM
function el(tag, id) {
  const e = { nodeType: 1, tagName: tag.toUpperCase(), id: id || "", hidden: false, parentNode: null, children: [], attrs: {}, dataset: {}, style: {}, _l: {},
    top: 0, scrolledTo: 0, className: "", textContent: "",
    classList: { s: new Set(), add(c) { this.s.add(c); }, remove(c) { this.s.delete(c); }, contains(c) { return this.s.has(c); } },
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
    insertBefore(c, ref) { c.parentNode = this; const k = this.children.indexOf(ref); if (k < 0) this.children.push(c); else this.children.splice(k, 0, c); return c; },
    contains(o) { for (let x = o; x; x = x.parentNode) { if (x === this) return true; } return false; },
    setAttribute(k, v) { this.attrs[k] = String(v); }, removeAttribute(k) { delete this.attrs[k]; }, getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
    addEventListener(t, f) { (this._l[t] = this._l[t] || []).push(f); },
    getBoundingClientRect() { return { top: this.top }; }, scrollIntoView(o) { this.scrolledTo++; this.lastOpts = o; } };
  Object.defineProperty(e, "firstChild", { get() { return this.children[0] || null; } });
  Object.defineProperty(e, "textContent", { get() { return this._t || ""; }, set(v) { this._t = v; if (v === "") this.children = []; } });
  return e;
}
function page(opts) {
  opts = opts || {};
  const main = el("main"), body = el("body"); body.appendChild(main);
  const ids = {};
  const add = (id, parent) => { const e = el("section", id); (parent || main).appendChild(e); ids[id] = e; return e; };
  add("panel-search"); const map = add("map-panel"); add("header-selected", map);
  const br = add("briefing-card"); br.hidden = opts.briefing === false;
  const nb = add("panel-neigh"); const tr = add("tr-box", nb); tr.hidden = !opts.tr; add("panel-info");
  let mo = null;
  const win = { innerHeight: 1000, pageYOffset: 0, _l: {}, addEventListener(t, f) { (this._l[t] = this._l[t] || []).push(f); },
    requestAnimationFrame(f) { f(); return 0; }, matchMedia: () => ({ matches: false }),
    MutationObserver: function (cb) { mo = cb; this.observe = function () {}; } };
  const doc = { body: body, documentElement: {}, scrollingElement: { scrollHeight: 4000, scrollTop: 0 },
    getElementById: (id) => (id === "sec-rail" ? doc._rail || null : ids[id] || null), querySelector: (s) => (s === "main" ? main : null),
    createElement: (t) => el(t) };
  const fireKey = (k) => { let p = 0; (win._l.keydown || []).forEach((f) => f(Object.assign({ key: "", altKey: false, ctrlKey: false, metaKey: false, target: body, preventDefault() { p++; } }, k))); return p; };
  return { main, body, ids, win, doc, fireKey, mutate() { if (mo) mo([]); } };
}

// 1. pure helpers
assert.deepStrictEqual(R.RAIL_SECTIONS.map((s) => s[1]), ["Search", "Map", "Briefing", "Neighbours", "Shared evidence", "Release info"], "Selected is merged into Map");
let P = page({ briefing: false, tr: false });
let L = R.railPresent(P.doc);
assert.deepStrictEqual(L.map((s) => s.id), ["panel-search", "map-panel", "panel-neigh", "panel-info"], "hidden briefing and tr-box dropped");
assert.deepStrictEqual(L.map((s) => s.nested), [false, false, false, false], "no separate Selected marker");
// the nested-section logic stays generic: exercise it with a hand-made list where the third entry is nested in the map
const LN = ["Search", "Map", "Selected", "Briefing", "Neighbours", "Shared evidence", "Release info"].map((l, i) => ({ id: "x" + i, label: l, nested: i === 2 }));
P = page({ tr: true }); L = R.railPresent(P.doc);
assert.deepStrictEqual(L.map((s) => s.label), ["Search", "Map", "Briefing", "Neighbours", "Shared evidence", "Release info"]);
// active: last top-level section whose top is at or above the probe; nested sections never win
const tops = [-900, -400, -360, 200, 900, 1400, 2400];
assert.strictEqual(R.railActive(LN, tops, 350), 3, "Briefing (top 200) is active at probe 350");
assert.strictEqual(R.railActive(LN, [-900, -400, 100, 500, 900, 1400, 2400], 350), 1, "Map, not the nested Selected");
assert.strictEqual(R.railActive(LN, [10, 600, 640, 1200, 1600, 2000, 2400], 0), 0, "top of page: first section");
assert.strictEqual(R.railActive([], [], 350), -1);
// next / previous
assert.strictEqual(R.railStep(LN, 3, 1, 0), 4); assert.strictEqual(R.railStep(LN, 4, -1, 0), 3);
assert.strictEqual(R.railStep(LN, 3, -1, 0), 1, "previous skips the nested Selected");
assert.strictEqual(R.railStep(LN, 1, 1, 0), 3, "next skips the nested Selected");
assert.strictEqual(R.railStep(LN, 3, -1, -300), 3, "previous returns to the top of a section scrolled past");
assert.strictEqual(R.railStep(LN, 6, 1, 0), -1, "no next after the last"); assert.strictEqual(R.railStep(LN, 0, -1, 0), -1);
assert.strictEqual(R.railStep(LN, -1, 1, 0), 0); assert.strictEqual(R.railStep([], -1, 1, 0), -1);
// progress
assert.strictEqual(R.railProgress(0, 4000, 1000), 0); assert.strictEqual(R.railProgress(1500, 4000, 1000), 0.5);
assert.strictEqual(R.railProgress(9000, 4000, 1000), 1); assert.strictEqual(R.railProgress(0, 800, 1000), 0);
// keys
const k = (o) => R.railKey(Object.assign({ key: "", altKey: false, ctrlKey: false, metaKey: false, target: { tagName: "BODY" } }, o));
assert.strictEqual(k({ key: "ArrowDown", altKey: true }), 1); assert.strictEqual(k({ key: "ArrowUp", altKey: true }), -1);
assert.strictEqual(k({ key: "ArrowDown" }), 0, "plain arrows keep their normal job");
assert.strictEqual(k({ key: "]" }), 1); assert.strictEqual(k({ key: "[" }), -1);
assert.strictEqual(k({ key: "]", target: { tagName: "INPUT" } }), 0); assert.strictEqual(k({ key: "[", target: { tagName: "textarea" } }), 0);
assert.strictEqual(k({ key: "]", target: { tagName: "DIV", isContentEditable: true } }), 0);
assert.strictEqual(k({ key: "]", ctrlKey: true }), 0);

// 2. DOM: markers, ARIA, active, progress, clicks, keys, rebuild on hidden change
P = page({ briefing: false, tr: false });
const tp = { "panel-search": 10, "map-panel": 60, "header-selected": 100, "briefing-card": 0, "panel-neigh": 900, "tr-box": 0, "panel-info": 2200 };
Object.keys(tp).forEach((id) => { P.ids[id].top = tp[id]; });
const rail = mkInit(P.doc, P.win); P.doc._rail = rail.nav;
assert.ok(P.main.children[0] === rail.nav, "rail is the first child of main");
assert.strictEqual(rail.nav.tagName, "NAV"); assert.strictEqual(rail.nav.attrs["aria-label"], "Page sections");
assert.ok(P.body.classList.contains("has-rail"), "main is padded via body.has-rail");
const ol = rail.nav.children[1], links = () => ol.children.map((li) => li.children[0]);
assert.deepStrictEqual(links().map((a) => a.href), ["#panel-search", "#map-panel", "#panel-neigh", "#panel-info"]);
assert.deepStrictEqual(links().map((a) => a.children[1].textContent), ["Search", "Map", "Neighbours", "Release info"]);
assert.ok(links().every((a) => a.children[0].className === "sec-ico" && /<svg/.test(a.children[0].innerHTML)), "every marker has an icon");
assert.strictEqual(rail.active(), 1, "Map active at the top (probe 350)");
assert.strictEqual(links()[1].attrs["aria-current"], "true"); assert.strictEqual(links()[0].attrs["aria-current"], undefined);
// scroll: Neighbours reaches the probe, fill follows the page position
Object.keys(tp).forEach((id) => { P.ids[id].top = tp[id] - 700; }); P.win.pageYOffset = 1500;
(P.win._l.scroll || []).forEach((f) => f());
assert.strictEqual(rail.active(), 2, "Neighbours active after scrolling"); assert.strictEqual(links()[2].attrs["aria-current"], "true");
assert.strictEqual(rail.nav.children[0].children[0].style.height, "50.0%", "progress fill");
// click a marker: smooth scroll to its section, default jump prevented
let pd = 0; links()[3]._l.click[0]({ preventDefault() { pd++; } });
assert.strictEqual(pd, 1); assert.strictEqual(P.ids["panel-info"].scrolledTo, 1); assert.strictEqual(P.ids["panel-info"].lastOpts.behavior, "smooth");
assert.strictEqual(links()[3].attrs["aria-current"], "true");
// keys: ] -> next section, Alt+Up -> previous, [ inside an input does nothing
(P.win._l.scroll || []).forEach((f) => f());  // back to Neighbours
assert.strictEqual(P.fireKey({ key: "]" }), 1); assert.strictEqual(P.ids["panel-info"].scrolledTo, 2);
(P.win._l.scroll || []).forEach((f) => f());
assert.strictEqual(P.fireKey({ key: "ArrowUp", altKey: true }), 1); assert.strictEqual(P.ids["map-panel"].scrolledTo, 1, "previous top-level section is Map");
assert.strictEqual(P.fireKey({ key: "[", target: { tagName: "INPUT" } }), 0, "no jump while typing");
// a section appears: the rail rebuilds with its marker
P.ids["briefing-card"].hidden = false; P.ids["briefing-card"].top = -100; P.mutate();
assert.deepStrictEqual(links().map((a) => a.dataset.target), ["panel-search", "map-panel", "briefing-card", "panel-neigh", "panel-info"]);
P.ids["tr-box"].hidden = false; P.mutate();
assert.ok(links().some((a) => a.dataset.target === "tr-box"), "Shared evidence marker added when tr-box shows");
P.ids["tr-box"].hidden = true; P.ids["briefing-card"].hidden = true; P.mutate();
assert.strictEqual(links().length, 4, "markers removed when sections hide again");
// no wheel handler on the rail: the wheel scrolls the page
assert.strictEqual((rail.nav._l.wheel || []).length, 0); assert.strictEqual((P.win._l.wheel || []).length, 0);
// a second init is a no-op
assert.strictEqual(mkInit(P.doc, P.win), null);
console.log("rail tests passed");
