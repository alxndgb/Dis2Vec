/* Hover card, clickable legend, colour / size / show controls and the assistant encoding hook in map.js.
   Runs init() against a small stub DOM with fake /api/map, /api/annotations, briefing and pair responses.
   Run: node webapp/tests/test_map_hover_encoding.js */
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

// ---- v4.14.3: the Show drop-down is gone; its items are Color items ----
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  await sleep(40);
  const M = win.DisAtlasMap, legend = cache[".map-legend"], h = panel.innerHTML;
  assert.ok(M && M.encoding().annotations_loaded, "map and annotations loaded");
  assert.ok(!/map-show/.test(h) && !/<label>Show /.test(h), "no Show drop-down");
  assert.ok(/<label>Color <select class="map-colour">/.test(h) && !/Colour/.test(h), "label is Color (US spelling)");
  for (const v of ["gene_count", "symptom_count", "pathway_count", "gwas_any", "prev_known"]) assert.ok(h.indexOf('value="' + v + '"') > h.indexOf("map-colour") && h.indexOf('value="' + v + '"') < h.indexOf("map-size"), "Color item " + v);
  M.setColour("gene_count"); assert.strictEqual(M.encoding().colour_by, "gene_count");
  const toggles = legend.children.filter((c) => c._cls.has("map-legend-toggle")).map((c) => c.dataset.cat).sort();
  assert.deepStrictEqual(toggles, ["has genes", "no genes"], "has / none legend: " + legend.textContent);
  assert.ok(/has genes \(48\)/.test(legend.textContent) && /no genes \(12\)/.test(legend.textContent), legend.textContent);   // gene_count = i % 5: 12 of 60 are zero
  legend._l.click[0]({ target: legend.children.find((c) => c.dataset.cat === "no genes") });
  assert.ok(legend.children.find((c) => c.dataset.cat === "no genes")._cls.has("off"), "clicking the none entry hides those diseases");
  M.setColour("pathway_count"); assert.deepStrictEqual(legend.children.filter((c) => c._cls.has("map-legend-toggle")).map((c) => c.dataset.cat).sort(), ["has pathways", "no pathways"]);
  M.setColour("symptom_count"); assert.ok(/has symptoms/.test(legend.textContent));
  assert.strictEqual(M.encoding().show_only, "all", "assistant show_only state still exists");
  assert.ok(!/Esc clears only/.test(h), "Clear All tooltip no longer says Esc clears only the assistant's marks");
  for (const f of ["chat.js"]) assert.ok(!/Colour the map/.test(fs.readFileSync(path.join(__dirname, "..", "static", f), "utf8")), "chat suggestion spelled Color");
  assert.deepStrictEqual(errors, [], "no console errors: " + JSON.stringify(errors));
  console.log("test_v4143_color_menu: ok");
})().catch((e) => { console.error(e); process.exit(1); });
