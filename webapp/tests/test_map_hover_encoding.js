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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  await sleep(40);
  const M = win.DisAtlasMap, canvas = cache[".map-canvas"], tip = cache[".map-tooltip"], legend = cache[".map-legend"], lbl = cache[".map-hover-label"];
  assert.ok(M && calls.some((u) => /\/api\/annotations\?release=r/.test(u)), "annotations requested");
  assert.ok(M.encoding().annotations_loaded, "annotations loaded");
  assert.ok(/Hover shows: /.test(lbl.textContent) && /prevalence/.test(lbl.textContent), "hover label present: " + lbl.textContent);
  // hover D7 (x=28, y=0): screen coords from the map's fitted view
  const st = () => M.state();
  function hoverAt(id) {
    for (let X = 0; X < 800; X += 2) for (let Y = 0; Y < 500; Y += 2) {
      winL.mousemove.forEach((f) => f({ target: canvas, clientX: X, clientY: Y }));
      if (st().hover && st().hover.indexOf("(" + id + ")") >= 0) return true;
    }
    return false;
  }
  assert.ok(hoverAt("D7"), "can hover D7");
  assert.ok(/disease 7/.test(tip.textContent) && /Region: Hereditary ataxias/.test(tip.textContent), "instant part: " + tip.textContent);
  assert.ok(/Prevalence: 1\.3 per 100,000|Prevalence: 1\.2 per 100,000/.test(tip.textContent), "prevalence normalised: " + tip.textContent);
  await sleep(250);
  const t = tip.textContent;
  assert.ok(/Genes \(2\): FXN, GAA ⚠ flagged/.test(t), "genes with flag: " + t);
  assert.ok(/Biology: iron-sulfur/.test(t) && /Closest: neighbour disease · 0\.90 strong \(\+1 more\)/.test(t) && /Drugs: 1 approved · 59 total/.test(t), t);
  assert.ok(/Evidence: 7 symptoms \(HPO\) · 2 genes · 0 pathways/.test(t), t);
  assert.ok(t.indexOf("Prevalence") > t.indexOf("Evidence") && /D7 · click for full briefing$/.test(t), "prevalence last before footer");
  assert.ok(!/Orphanet/.test(t), "no source name in prevalence");
  // a disease without prevalence
  assert.ok(hoverAt("D8")); assert.ok(/Prevalence: Not Available/.test(tip.textContent));
  // context line: pair A set
  pageState = { pair: { a: "D1", a_label: "disease 1" } };
  assert.ok(hoverAt("D9")); await sleep(250);
  assert.ok(/vs disease 1: 0\.62 .*shares FXN/.test(tip.textContent), "pair line: " + tip.textContent);
  // assistant: annotate with GWAS -> hover gets a 'For this view' part and the label says why
  M.setLayer("GWAS evidence", ann.ids.filter((_, i) => i % 4 === 0));
  M.setEncoding({ hover_fields: ["gwas_any", "gwas_assoc"], hover_note: "layer 'GWAS evidence' added by the assistant" });
  assert.ok(/for this view: GWAS evidence/.test(lbl.textContent) && /changed: layer 'GWAS evidence'/.test(lbl.textContent), lbl.textContent);
  assert.ok(hoverAt("D12")); await sleep(250);
  assert.ok(/For this view/.test(tip.textContent) && /GWAS evidence: yes \(3 hits/.test(tip.textContent) && /Top GWAS: trait T/.test(tip.textContent) && /layer: GWAS evidence/.test(tip.textContent), tip.textContent);
  // v4.3 marked points: highlighted disease shows a hexagon badge with the highlight label; the card border uses the node colour
  winL["disatlas:highlight"].forEach((f) => f({ detail: { ids: ["D12"], label: "TNF pathway" } }));
  assert.ok(hoverAt("D12")); await sleep(250);
  assert.ok(/in 'TNF pathway'/.test(tip.textContent), "marker badge: " + tip.textContent);
  assert.ok(/5px solid/.test(String(tip.style.borderLeft || "")), "node-coloured card border: " + tip.style.borderLeft);
  assert.ok(/hex|TNF pathway/.test(legend.textContent + (legend.innerHTML || "")), "highlight legend entry");
  winL["disatlas:highlight"].forEach((f) => f({ detail: null }));
  // manual controls: colour by body system, click legend entry to hide, size by genes, show only with GWAS
  M.setEncoding({ colour_by: "area_fine" });
  const tog = legend.children.filter((c) => c._cls.has("map-legend-toggle"));
  assert.deepStrictEqual(tog.map((c) => c.dataset.cat).sort(), ["cardio", "neuro", "other"]);
  const nAll = M.encoding().n_visible;
  legend._l.click[0]({ target: tog.find((c) => c.dataset.cat === "neuro") });
  assert.strictEqual(M.encoding().n_visible, nAll - 20); assert.deepStrictEqual(M.encoding().hidden_categories, ["neuro"]);
  assert.ok(legend.children.find((c) => c.dataset.cat === "neuro")._cls.has("off"), "hidden entry marked off");
  legend._l.click[0]({ target: legend.children.find((c) => c.dataset.cat === "neuro") });
  assert.strictEqual(M.encoding().n_visible, nAll);
  M.setEncoding({ size_by: "gene_count", show_only: "gwas_any" });
  assert.strictEqual(M.encoding().n_visible, 15);
  assert.ok(/showing only diseases with GWAS evidence/.test(legend.textContent), legend.textContent);
  assert.ok(/Genes with evidence \(size\)/.test(lbl.textContent), lbl.textContent);
  assert.strictEqual(M.state().encoding.size_by, "gene_count");
  // size key: top-right overlay, discrete classes largest first, real circle sizes, counts, plus the 'none' row
  const sk = panel.querySelector(".map-sizekey");
  assert.ok(!sk.hidden && /Size: Genes with evidence/.test(sk.innerHTML) && />n\/a</.test(sk.innerHTML), sk.innerHTML);
  const px = []; { const re = /<i style="width:([\d.]+)px/g; let mm; while ((mm = re.exec(sk.innerHTML))) px.push(+mm[1]); }
  assert.ok(px.length >= 3 && px.every((v, i) => i === 0 || v <= px[i - 1]) && px[0] >= 3 * px[px.length - 1], "size classes distinct: " + px);
  assert.ok(/>2\u20135</.test(sk.innerHTML) && />1</.test(sk.innerHTML), sk.innerHTML);   // gene_count 0..4 -> classes 1 and 2-5
  // z-order: smallest category drawn last (on top)
  M.setEncoding({ colour_by: "class", show_only: "all" });
  const zo = M.state().draw_order; assert.ok(zo.length >= 1, "draw order exported");
  // layout: v4.4.7 has no layout selector; the map always reports the manuscript Isomap layout
  assert.ok(/Isomap/.test(M.state().layout));
  M.setEncoding({ reset: true });
  assert.ok(panel.querySelector(".map-sizekey").hidden, "size key hidden without size-by");
  assert.deepStrictEqual([M.encoding().colour_by, M.encoding().size_by, M.encoding().show_only, M.encoding().hover_fields.length], ["cluster", "none", "all", 0]);
  // cluster mode: every cluster listed with its count and name, toggleable, plus show all / hide all
  const ctog = legend.children.filter((c) => c._cls.has("map-legend-toggle"));
  assert.deepStrictEqual(ctog.map((c) => c.dataset.cat).sort(), ["0", "1", "2"], legend.textContent);
  assert.ok(/3 clusters:/.test(legend.textContent) && /C1 \u2013 Hereditary ataxias \(20\)/.test(legend.textContent) && /C0 \u2013 cluster 0 \(20\)/.test(legend.textContent), legend.textContent);
  legend._l.click[0]({ target: ctog.find((c) => c.dataset.cat === "1") });
  assert.ok(legend.children.find((c) => c.dataset.cat === "1")._cls.has("off"), "cluster 1 hidden");
  legend._l.click[0]({ target: legend.children.find((c) => c.dataset.act === "none") });
  assert.strictEqual(legend.children.filter((c) => c._cls.has("off")).length, 3, "hide all");
  legend._l.click[0]({ target: legend.children.find((c) => c.dataset.act === "all") });
  assert.strictEqual(legend.children.filter((c) => c._cls.has("off")).length, 0, "show all");
  M.setColour("gwas_any"); assert.strictEqual(M.encoding().colour_by, "gwas_any");
  // briefing fetched once per disease (cache)
  assert.strictEqual(calls.filter((u) => /briefing\/D7\?/.test(u)).length, 1);
  assert.deepStrictEqual(errors, [], "no console errors: " + JSON.stringify(errors));
  console.log("map hover / encoding ok");
})().catch((e) => { console.error(e); process.exit(1); });
