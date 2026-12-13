/* v4.10.0 map drug highlight shading: legend entries + toggles for hub-disease and benchmark-holdout links, lighter /
   ringed symbols, tooltip lines. Pure helpers + map.js init() on a stub DOM (pattern of test_map_init_smoke.js).
   Synthetic data only. Node v10. Run: node webapp/tests/test_map_drug_shading.js */
"use strict";
var assert = require("assert"), fs = require("fs"), path = require("path"), vm = require("vm");
var M0 = require(path.join(__dirname, "..", "static", "map.js"));
var SHmod = require(path.join(__dirname, "..", "static", "shading.js"));

// --- pure helpers
assert.deepStrictEqual(M0.shadingLegendItems(null), []);
var it = M0.shadingLegendItems({ counts: { hub: 2, holdout: 1 }, shown: { hub: true, holdout: false } });
assert.strictEqual(it.length, 2);
assert.strictEqual(it[0][2], "sh"); assert.strictEqual(it[0][3], "hub"); assert.strictEqual(it[0][4], true);
assert.ok(/hub-disease links/.test(it[0][0]) && /\(2\)/.test(it[0][0]));
assert.ok(/benchmark holdout links \(1, hidden\)/.test(it[1][0]) && it[1][4] === false, it[1][0]);
assert.notStrictEqual(it[0][1], it[1][1], "two distinct shades");
assert.strictEqual(M0.shadingLegendItems({ counts: { hub: 0, holdout: 3 } }).length, 1, "only kinds present");
var SH0 = SHmod.createShading(null); SH0.setHubs(["SYN:HUB"]);
assert.ok(/model selection/.test(M0.shadingLegendItems({ counts: { holdout: 1 } }, SH0)[0][5]), "legend tooltip from shading.js");
assert.ok(M0.drugRowStyle({ disease_id: "SYN:HUB" }, SH0).alpha < M0.drugRowStyle({ disease_id: "SYN:A" }, SH0).alpha);
assert.ok(M0.drugRowStyle({ disease_id: "SYN:A", holdout: true }, SH0).ring);
assert.strictEqual(M0.drugRowStyle({ disease_id: "SYN:A" }, SH0).ring, null);
assert.ok(M0.drugRowStyle({ hub: true }).alpha < 0.5 && M0.drugRowStyle({ holdout: true }).ring, "fallback without shading.js");

// --- map.js init() on a stub DOM
function stubEl(name) {
  var cls = new Set();
  var el = { _n: name, _l: {}, hidden: false, style: {}, dataset: {}, attrs: {}, children: [], tabIndex: 0,
    classList: { add: function (c) { cls.add(c); }, remove: function (c) { cls.delete(c); }, toggle: function () {}, contains: function (c) { return cls.has(c); } },
    addEventListener: function (t, f) { (this._l[t] = this._l[t] || []).push(f); }, setAttribute: function (k, v) { this.attrs[k] = v; },
    appendChild: function (c) { this.children.push(c); return c; }, remove: function () {},
    getBoundingClientRect: function () { return { left: 0, top: 0, width: 800, height: 500 }; },
    querySelector: function (s) { return stubEl(s); }, querySelectorAll: function () { return []; },
    getContext: function () { return new Proxy({}, { get: function (_, k) { return k === "measureText" ? function () { return { width: 10 }; } : function () {}; }, set: function () { return true; } }); },
    value: "cluster", textContent: "", title: "", width: 0, height: 0 };
  Object.defineProperty(el, "className", { get: function () { return Array.from(cls).join(" "); }, set: function (v) { cls = new Set(String(v).split(/\s+/).filter(Boolean)); } });
  Object.defineProperty(el, "innerHTML", { get: function () { return this._h || ""; }, set: function (v) { this._h = v; this.children = []; } });
  return el;
}
var panel = stubEl("panel"), cache = {};
panel.querySelector = function (s) { return (cache[s] = cache[s] || stubEl(s)); };
var wl = {};
var DA = { release: "r", onHighlight: function () {}, onReleaseChange: function () {}, onQueryChange: function () {}, onSelectionChange: function () {}, onNeighbours: function () {} };
var pts = []; for (var i = 0; i < 30; i++) { pts.push({ id: "SYN:" + i, x: i % 6, y: Math.floor(i / 6), label: "d" + i, cluster: i % 3 }); }
pts.push({ id: "SYN:HUB", x: 2, y: 2, label: "hub", cluster: 0 }); pts.push({ id: "SYN:HO", x: 3, y: 3, label: "ho", cluster: 1 });
var toggled = [];
var SH = SHmod.createShading(null); SH.setHubs(["SYN:HUB"]);
var realToggle = SH.toggle; SH.toggle = function (k) { toggled.push(k); return realToggle(k); };
var win = { DisAtlas: DA, DisAtlasShading: SH, DisAtlasDrugStyle: { ORDER: ["approved", "phase4", "phase3", "phase2", "phase1", "other"],
  SYM: { approved: "*", phase2: "s", phase3: "t" }, COL: { approved: "#009E73", phase2: "#E69F00", phase3: "#0072B2" } },
  addEventListener: function (t, f) { wl[t] = f; }, devicePixelRatio: 1, requestAnimationFrame: function () { return 1; }, cancelAnimationFrame: function () {} };
var ctx = { window: win, document: { readyState: "complete", getElementById: function () { return panel; }, createElement: function (t) { return stubEl(t); },
  createTextNode: function (t) { var e = stubEl("#text"); e.textContent = t; return e; }, addEventListener: function () {}, body: stubEl("b") },
  fetch: function () { return Promise.resolve({ ok: true, json: function () { return Promise.resolve({ points: pts, method: "isomap", release: "r" }); } }); },
  requestAnimationFrame: win.requestAnimationFrame, cancelAnimationFrame: function () {}, console: console, Math: Math, Set: Set, Map: Map, Array: Array, Object: Object, Promise: Promise, URL: {}, Proxy: Proxy };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "static", "map.js"), "utf8"), ctx);
function legendEl() { var k = Object.keys(cache).filter(function (s) { return /map-legend/.test(s) && cache[s]._l.click; })[0]; return k ? cache[k] : null; }
function txt(e) { return e.textContent + e.children.map(txt).join(""); }
(async function () {
  await new Promise(function (r) { setTimeout(r, 20); });
  assert.ok(win.DisAtlasMap, "map initialised");
  var rows = [{ disease_id: "SYN:1", status: "approved" }, { disease_id: "SYN:HUB", status: "phase2" }, { disease_id: "SYN:HO", status: "phase3", holdout: true }];
  wl["disatlas:drug"]({ detail: { drug: { id: "SYN:DRUG", label: "synthetic drug" }, rows: rows,
    shading: { counts: SH.counts(rows), shown: { hub: true, holdout: true } } } });
  var L = legendEl(); assert.ok(L, "legend element found");
  var sh = L.children.filter(function (c) { return c.classList.contains("map-legend-sh"); });
  assert.strictEqual(sh.length, 2, "two shading legend entries");
  assert.deepStrictEqual(sh.map(function (c) { return c.dataset.sh; }), ["hub", "holdout"]);
  assert.ok(/hub-disease links \(lighter\) \(1\)/.test(txt(sh[0])) && /benchmark holdout links \(1\)/.test(txt(sh[1])), txt(sh[0]) + " | " + txt(sh[1]));
  assert.ok(sh[0].classList.contains("sh-hub") && sh[1].classList.contains("sh-holdout"));
  assert.ok(!sh[0].classList.contains("off") && /model selection/.test(sh[1].title));
  assert.strictEqual(sh[1].attrs.role, "button");
  // click toggles through shading.js
  L._l.click.forEach(function (f) { f({ target: { closest: function (s) { return s === ".map-legend-sh" ? sh[1] : null; } } }); });
  assert.deepStrictEqual(toggled, ["holdout"]); assert.strictEqual(SH.isShown("holdout"), false);
  // drugs.js re-emits without the holdout rows; the entry stays, marked off
  wl["disatlas:drug"]({ detail: { drug: { id: "SYN:DRUG", label: "synthetic drug" }, rows: SH.filter(rows),
    shading: { counts: SH.counts(rows), shown: { hub: true, holdout: false } } } });
  sh = legendEl().children.filter(function (c) { return c.classList.contains("map-legend-sh"); });
  assert.ok(sh[1].classList.contains("off") && /hidden/.test(txt(sh[1])), "off entry");
  assert.strictEqual(win.DisAtlasMap.state().drug_on_map.n, 2, "map shows only visible rows");
  // no shading block -> no entries
  wl["disatlas:drug"]({ detail: { drug: { id: "SYN:DRUG", label: "synthetic drug" }, rows: [rows[0]] } });
  assert.strictEqual(legendEl().children.filter(function (c) { return c.classList.contains("map-legend-sh"); }).length, 0);
  console.log("map drug shading ok");
})().catch(function (e) { console.error(e); process.exit(1); });
