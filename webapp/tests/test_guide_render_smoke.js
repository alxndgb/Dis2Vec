/* Render smoke test for static/guide.js: stub DOM + stub DisAtlas, push a briefing and a gene lookup through the real code paths and
   check that the visible HTML is plain-language (no internal ids / jargon) and the map is driven with weights. Run: node webapp/tests/test_guide_render_smoke.js */
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path"), vm = require("vm");
function el(id) { return { id, hidden: false, innerHTML: "", value: "", dataset: {}, style: {}, classList: { toggle() {}, add() {}, remove() {} }, _l: {},
  addEventListener(t, f) { (this._l[t] = this._l[t] || []).push(f); }, contains: () => false, querySelectorAll: () => [], querySelector: () => null }; }
const els = {}; ["guide-entry", "briefing-card", "gd-q", "gd-dd", "gd-res", "gd-show", "gd-clear", "gd-copy"].forEach((i) => { els[i] = el(i); });
const brief = { release: "v3.2.0", disease: { disease_id: "MONDO:0005148", label: "type 2 diabetes mellitus" }, what: "type 2 diabetes mellitus is a common disease with 63 known gene links.",
  genes: [{ symbol: "GCK", name: "glucokinase", level: "high", support: "well supported" }, { symbol: null, level: "low", support: "weakly supported" }], n_genes: 63,
  pathways: [{ id: "R-HSA-1", name: "Complex I biogenesis", hits: 7, genes: ["NDUFB2"] }], processes: [{ id: "GO:1", name: "glucose homeostasis", hits: 7, genes: ["RFX6", "GCK"] }],
  nearest: [{ disease_id: "MONDO:0005015", label: "diabetes mellitus", level: "high", seeds_disagree: false, shared_text: "shares 46 genes (ABCC8, ACE)" },
            { disease_id: "MONDO:2", label: "obesity", level: "low", seeds_disagree: true, shared_text: "no shared gene" }],
  drugs: [{ drug: "Metformin", status_word: "Approved", n_trials: 4098 }], drugs_nearby: [{ drug: "Prazosin", status_word: "Approved", used_in: ["diabetes mellitus"] }],
  confidence: { level: "medium", text: "Reasonably well characterised." }, prompt: "Write a briefing", note: "Scores are link-prediction probabilities." };
const diseases = { label: "TP53", detail: "tumour protein p53", n_diseases: 2, counts: { high: 1, medium: 1, low: 0 }, pathways: ["Cell cycle"], note: "n",
  rows: [{ disease_id: "A", label: "Li-Fraumeni syndrome", level: "high", weight: 1, why: "TP53 is a known cause" }, { disease_id: "B", label: "x", level: "medium", weight: 0.6, why: "y" }] };
const search = { results: [{ kind: "gene", id: "ENSG1", label: "TP53", detail: "tumour protein p53" }] };
const calls = { hl: [], w: [], q: [] }, L = {};
const DA = { release: "v3.2.0", query: null, onQueryChange: (cb) => { L.q = cb; }, onReleaseChange() {}, highlight: (ids, o) => calls.hl.push([ids, o.label]), clearHighlight() {}, setQuery: async (id) => calls.q.push(id), setPairA: async () => {}, setPairB: async () => {} };
const MAP = { setHighlightWeights: (w) => calls.w.push(w), zoomTo: () => 1 };
const win = { DisAtlas: DA, DisAtlasMap: MAP };
const ctx = { window: win, document: { readyState: "complete", getElementById: (i) => els[i] || null, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [] },
  fetch: (u) => Promise.resolve({ ok: true, json: () => Promise.resolve(/briefing/.test(u) ? brief : /guide\/diseases/.test(u) ? diseases : search) }),
  setTimeout, clearTimeout, console, Math, Set, Map, Array, Object, Promise, String, Number, encodeURIComponent };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "static", "guide.js"), "utf8"), ctx);
const tick = () => new Promise((r) => setTimeout(r, 300));
(async () => {
  assert.ok(/Start from biology/.test(els["guide-entry"].innerHTML), "entry rendered");
  L.q({ disease_id: "MONDO:0005148", label: "type 2 diabetes mellitus" }); await tick();
  const h = els["briefing-card"].innerHTML.replace(/ data-(hover|cls)-id="[^"]*"/g, "");   // v4.14.1: the hover attribute carries an id and is not visible text
  ["Briefing: type 2 diabetes mellitus", "GCK", "unnamed gene", "glucose homeostasis", "Complex I biogenesis", "diabetes mellitus", "runs disagree", "Metformin", "Prazosin", "How far to trust this", "moderate"].forEach((s) => assert.ok(h.indexOf(s) >= 0, "briefing shows: " + s));
  assert.ok(!/MONDO|MechDist|tier|Jaccard|ENSG|R-HSA|GO:\d/i.test(h), "no internal ids or jargon in visible card");
  assert.strictEqual(els["briefing-card"].hidden, false);
  L.q(null); assert.strictEqual(els["briefing-card"].hidden, true);
  // gene lookup path: pick the first search result via the input + Enter
  els["gd-q"].value = "TP53"; els["gd-q"]._l.input[0](); await tick();
  assert.ok(/TP53/.test(els["gd-dd"].innerHTML) && !els["gd-dd"].hidden, "dropdown shows result");
  els["gd-q"]._l.keydown[0]({ key: "Enter", preventDefault() {} }); await tick();
  assert.strictEqual(JSON.stringify(calls.hl[0]), JSON.stringify([["A", "B"], "linked to TP53"]));
  assert.strictEqual(JSON.stringify(calls.w[0]), JSON.stringify({ A: 1, B: 0.6 }));
  const r = els["gd-res"].innerHTML; assert.ok(/2 diseases linked: 1 strong, 1 moderate/.test(r) && /Li-Fraumeni/.test(r) && !/MONDO|ENSG/.test(r));
  // with the map present: results go into a floating card over the map, which can be collapsed and closed
  const wrap = el("wrap"); wrap.children = []; wrap.appendChild = (c) => { wrap.children.push(c); c.parentNode = wrap; return c; };
  const parts = {}; const mkPop = () => { const p = el("pop"); const cl = new Set();
    p.classList = { toggle: (c) => (cl.has(c) ? cl.delete(c) : cl.add(c)), contains: (c) => cl.has(c), add: (c) => cl.add(c), remove: (c) => cl.delete(c), has: (c) => cl.has(c) };
    p.setAttribute = () => {}; p.getBoundingClientRect = () => ({ left: 0, top: 0, width: 300, height: 200 });
    p.querySelector = (s) => (parts[s] = parts[s] || Object.assign(el(s), { querySelector: () => null, querySelectorAll: () => [] })); return p; };
  ctx.document.querySelector = (s) => (/map-canvas-wrap/.test(s) ? wrap : null);
  ctx.document.createElement = () => mkPop();
  els["gd-q"].value = "TP53"; els["gd-q"]._l.input[0](); await tick();
  els["gd-q"]._l.keydown[0]({ key: "Enter", preventDefault() {} }); await tick();
  const pop = wrap.children[0];
  assert.ok(pop && pop.hidden === false && els["gd-res"].hidden === true, "results shown in the map popup, inline block hidden");
  assert.ok(/Li-Fraumeni/.test(parts[".gd-pop-body"].innerHTML) && parts[".gd-pop-title"].textContent === "TP53", parts[".gd-pop-body"].innerHTML);
  parts[".gd-pop-min"].onclick(); assert.ok(pop.classList.has("collapsed") && parts[".gd-pop-min"].title === "Expand", "collapse");
  parts[".gd-pop-x"].onclick(); assert.strictEqual(pop.hidden, true, "close hides the popup");
  console.log("guide render smoke ok");
})().catch((e) => { console.error(e); process.exit(1); });
