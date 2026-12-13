/* v4.10.4: Clear annotations first in the toolbar and clears everything; broad checkbox gone; chat colour code and hover-on-map; settings panel. Run: node webapp/tests/test_v4104_ui.js */
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path"), vm = require("vm");
function mk(tag) {
  const el = { tag, _l: {}, hidden: false, style: {}, dataset: {}, children: [], _cls: new Set(), value: "", title: "", width: 150, height: 100,
    offsetWidth: 300, offsetHeight: 180, checked: true, tabIndex: -1,
    classList: { add(c) { el._cls.add(c); }, toggle() {}, contains: (c) => el._cls.has(c), remove(c) { el._cls.delete(c); } },
    set className(v) { el._cls = new Set(String(v).split(/\s+/).filter(Boolean)); }, get className() { return Array.from(el._cls).join(" "); },
    addEventListener(t, f) { (el._l[t] = el._l[t] || []).push(f); }, setAttribute() {}, remove() {},
    appendChild(c) { el.children.push(c); c.parent = el; return c; },
    closest(sel) { let e = el; while (e) { if (e._cls && e._cls.has(sel.slice(1))) return e; e = e.parent; } return null; },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 500 }),
    querySelectorAll: () => [],
    getContext: () => new Proxy({}, { get: (_, k) => (k === "measureText" ? (t) => ({ width: String(t).length * 6 }) : () => {}), set: () => true }),
    set innerHTML(v) { el._h = v; el.children = []; }, get innerHTML() { return el._h || ""; },
    set textContent(v) { el.children = []; el._t = v; }, get textContent() { return (el._t || "") + el.children.map((c) => c.textContent).join(""); } };
  return el;
}
const panel = mk("panel"), cache = {};
panel.querySelector = (s) => (cache[s] = cache[s] || mk(s));
const errors = [], calls = [], winL = {};
let pageState = { pair: null };
const DA = { release: "r", pageState: () => pageState, onHighlight() {}, onReleaseChange() {}, onQueryChange() {}, onSelectionChange() {}, onNeighbours() {} };
const pts = []; for (let i = 0; i < 60; i++) pts.push({ id: "D" + i, x: (i % 10) * 4, y: Math.floor(i / 10) * 2.5, label: "disease " + i, cluster: i % 3, disease_class: i % 2 ? "rare" : "common" });
const ann = { release: "r", available: true, ids: pts.map((p) => p.id),
  columns: { symptom_count: pts.map((_, i) => i), gene_count: pts.map((_, i) => i % 5), pathway_count: pts.map((_, i) => i % 7),
             gwas_assoc: pts.map((_, i) => (i % 4 === 0 ? 3 : 0)), gwas_studies: pts.map(() => 1), gwas_genes_ot: pts.map(() => 0),
             gwas_any: pts.map((_, i) => (i % 4 === 0 ? 1 : 0)), prev_norm: pts.map((_, i) => (i === 7 ? 0.5 : null)),
             prev_per_million: pts.map((_, i) => (i === 7 ? 12.5 : null)), prev_basis: pts.map((_, i) => (i === 7 ? "own" : null)),
             prev_known: pts.map((_, i) => (i === 7 ? 1 : 0)), area_fine: pts.map((_, i) => ["neuro", "other", "cardio"][i % 3]),
             therapeutic_area_proxy: pts.map(() => "x"), gene_src: pts.map(() => "ClinVar 1") },
  fields: [{ key: "gwas_any", label: "GWAS evidence", kind: "cat" }, { key: "gene_count", label: "Genes with evidence", kind: "count" }],
  flagged_genes: { D7: ["GAA"] } };
const brief = { genes: [{ symbol: "FXN" }, { symbol: "GAA" }], n_genes: 2, processes: [{ name: "iron-sulfur cluster assembly" }],
  nearest: [{ label: "neighbour disease", probability: 0.9, level_word: "strong" }, {}], drugs: [{ status: "approved" }], n_drugs: 59, confidence: { word: "moderate" } };
function reply(u) {
  if (/guide\/clusters/.test(u)) return { clusters: [{ cluster: 1, label: "Hereditary ataxias", x: 0, y: 0, n: 20 }] };
  if (/\/api\/annotations\/gwas/.test(u)) return { top: { top_trait: "trait T", top_p: 1e-9, genes: ["G1"] } };
  if (/\/api\/annotations/.test(u)) return ann;
  if (/\/api\/guide\/briefing/.test(u)) return brief;
  if (/\/api\/pair/.test(u)) return { probability: 0.62, probability_sd: 0.05, shared_genes: [{ symbol: "FXN" }] };
  return { points: pts, method: "isomap", release: "r" };
}
const win = { DisAtlas: DA, addEventListener(t, f) { (winL[t] = winL[t] || []).push(f); }, devicePixelRatio: 1, requestAnimationFrame: () => 0, cancelAnimationFrame() {} };
const ctx = { window: win, document: { readyState: "complete", getElementById: () => panel, createElement: (t) => mk(t), createTextNode: (t) => { const n = mk("#t"); n._t = String(t); return n; }, addEventListener() {}, body: mk("b") },
  fetch: (u) => { calls.push(u); return Promise.resolve({ ok: true, json: () => Promise.resolve(reply(u)) }); },
  requestAnimationFrame: () => 0, cancelAnimationFrame() {}, console: { log: console.log, error: (...a) => errors.push(a), warn: (...a) => errors.push(a) },
  setTimeout, clearTimeout, Math, Set, Map, Array, Object, JSON, Number, String, Promise, Date, Node: function () {}, CustomEvent: function () {} };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "static", "map.js"), "utf8"), ctx);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SRC = (f) => fs.readFileSync(path.join(__dirname, "..", "static", f), "utf8");
(async () => {
  await sleep(40);
  const M = win.DisAtlasMap, tip = cache[".map-tooltip"], canvas = cache[".map-canvas"];
  // toolbar: Clear annotations first control (before Colour), no broad-terms checkbox
  const map = SRC("map.js"), iClear = map.indexOf('class="map-clear-ann"'), iColour = map.indexOf('<label>Color <select');
  assert.ok(iClear > 0 && iClear < iColour, "clear button before Color");
  assert.ok(map.indexOf("map-title") < iClear, "clear button follows the title only");
  assert.ok(!/map-broad"|hide broad terms|hide_broad/.test(map), "broad-terms checkbox is gone");
  assert.ok(!/class="map-clear-ann" disabled/.test(map), "button is never disabled");
  assert.strictEqual(M.nBroadHidden(), 0, "nBroadHidden");
  // chat colour code source
  assert.strictEqual(M.diseaseClass("D1"), "rare"); assert.strictEqual(M.diseaseClass("D2"), "common"); assert.strictEqual(M.diseaseClass("nope"), null);
  // hover from outside the canvas
  assert.strictEqual(M.hoverDisease("nope"), false, "unknown id");
  assert.ok(M.hoverDisease("D7") === "on_map" || M.hoverDisease("D7") === "off_view", "known id");
  assert.ok(/D7/.test(M.state().hover || ""), "hover state set: " + M.state().hover);
  assert.ok(!tip.hidden && /disease 7/.test(tip.textContent), "tooltip shown: " + tip.textContent);
  assert.strictEqual(M.hoverDisease(null), false);
  assert.strictEqual(M.state().hover, null, "hover cleared"); assert.ok(tip.hidden, "tooltip hidden");
  // a real canvas move afterwards still works and clears the outside hover flag
  M.hoverDisease("D3");
  winL.mousemove.forEach((f) => f({ target: canvas, clientX: 1, clientY: 1 }));
  M.hoverDisease(null);  // no-op once the pointer is on the canvas
  // bridge: clearAll clears layers, highlight, drug, selection and query, then fits
  const log = [];
  const DAs = { release: "r", clearHighlight: () => log.push("hl"), clearSelection: () => log.push("sel"), clearQuery: () => log.push("q"), select: async () => log.push("rm"),
    query: { disease_id: "D1" }, selection: [{ disease_id: "D1" }], onHighlight() {}, onSelectionChange() {}, pageState: () => ({}) };
  const bw = { DisAtlas: DAs, DisAtlasMap: { clearLayers: () => log.push("layers"), zoomTo: (t) => log.push("zoom:" + t), state: () => ({ layers: [] }) },
    DisAtlasDrug: { clear: () => log.push("drug"), state: () => null }, addEventListener() {}, dispatchEvent: (e) => log.push("excl"), CustomEvent: function () {},
    DisAtlasModes: { deactivate: (k) => log.push("mode-off:" + k), show: (v) => log.push("mode-show:" + v) } };
  const bctx = { window: bw, document: { addEventListener() {}, getElementById: () => null }, console, setTimeout, clearTimeout, Promise, Set, Map, Array, Object, JSON, Date, CustomEvent: function () {} };
  vm.createContext(bctx);
  vm.runInContext(SRC("agent_bridge.js"), bctx);
  const AGt = bw.DisAtlasAgent; assert.ok(AGt && AGt.clearAll, "clearAll exported");
  AGt.clearAll(); await sleep(60);
  ["layers", "hl", "drug", "sel", "q", "zoom:fit", "excl", "mode-off:drug", "mode-off:bio", "mode-show:disease"].forEach((k) => assert.ok(log.indexOf(k) >= 0, "clearAll did " + k + " :: " + log.join(",")));
  // chat + settings + html source checks
  const chat = SRC("chat.js"), css = SRC("chat.css"), html = SRC("index.html"), set = SRC("settings.js");
  assert.ok(/cls-rare/.test(chat) && /cls-common/.test(chat) && /hoverDisease/.test(chat) && /paintClasses\(scope\)/.test(chat), "chat hooks");
  assert.ok(/a\.md-map\.cls-rare \{ background: #e9d9f3/.test(css) && /a\.md-map\.cls-common \{ background: #d9f0d3/.test(css), "light purple / light green");
  assert.ok(/id="settings-link" class="app-version/.test(html) && /settings\.js\?v=v4104/.test(html), "settings tab in the header");
  assert.ok(!/localStorage\.setItem|\.setItem\(/.test(set), "settings panel is read-only");
  // settings snapshot runs against stubs
  const sw = { DisAtlas: { release: "r" }, DisAtlasMap: M, addEventListener() {} }, el = { addEventListener() {}, focus() {} };
  const sctx = { window: sw, document: { getElementById: (i) => (i === "settings-link" ? el : null), addEventListener() {}, createElement: () => mk("div"), body: mk("body") },
    fetch: () => Promise.resolve({ ok: false }), console, JSON, Object, String, Promise };
  vm.createContext(sctx); vm.runInContext(set, sctx);
  const snap = sw.DisAtlasSettings.snapshot();
  assert.strictEqual(snap.read_only, true); assert.strictEqual(snap.map.broad_terms.hidden, true); assert.strictEqual(snap.release, "r");
  JSON.parse(JSON.stringify(snap));
  assert.deepStrictEqual(errors, [], "no errors: " + JSON.stringify(errors).slice(0, 300));
  console.log("test_v4104_ui: ok");
})().catch((e) => { console.error(e); process.exit(1); });
