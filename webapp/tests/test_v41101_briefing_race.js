// v4.11.1: the briefing card must render when the same disease is requested twice in a row (and for group names).
// Run: node webapp/tests/test_v41101_briefing_race.js
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path"), vm = require("vm");
function el(id) { return { id, hidden: false, innerHTML: "", value: "", dataset: {}, style: {}, classList: { toggle() {}, add() {}, remove() {} }, _l: {},
  addEventListener(t, f) { (this._l[t] = this._l[t] || []).push(f); }, contains: () => false, querySelectorAll: () => [], querySelector: () => null }; }
const els = {}; ["guide-entry", "briefing-card", "gd-q", "gd-dd", "gd-res", "gd-show", "gd-clear", "gd-copy", "gd-group-show"].forEach(i => { els[i] = el(i); });
const brief = { release: "v3.2.0", disease: { disease_id: "MONDO:0019056", label: "neuromuscular disease" }, what: "neuromuscular disease is a group of diseases.",
  group: { id: "MONDO:0019056", n_members: 759, broad: true, on_map: false }, genes: [], n_genes: 0, pathways: [], processes: [], nearest: [], drugs: [], drugs_nearby: [],
  confidence: { level: "medium", text: "ok" }, prompt: "p", note: "n" };
let fetches = 0, L = {};
const DA = { release: "v3.2.0", query: null, onQueryChange: cb => { L.q = cb; }, onReleaseChange() {}, highlight() {}, clearHighlight() {}, setQuery: async () => {}, setPairA: async () => {}, setPairB: async () => {} };
const ctx = { window: { DisAtlas: DA, DisAtlasMap: {}, DisAtlasMapLinks: { run() { return true; } } },
  document: { readyState: "complete", getElementById: i => els[i] || null, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [] },
  fetch: () => { fetches++; return new Promise(r => setTimeout(() => r({ ok: true, json: () => Promise.resolve(brief) }), 30)); },
  setTimeout, clearTimeout, console, Math, Set, Map, Array, Object, Promise, String, Number, encodeURIComponent };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "static", "guide.js"), "utf8"), ctx);
const tick = () => new Promise(r => setTimeout(r, 200));
(async () => {
  const q = { disease_id: "MONDO:0019056", label: "neuromuscular disease" };
  L.q(q); L.q(q); await tick();                      // two change events for the same selection
  const h = els["briefing-card"].innerHTML;
  assert.ok(/Briefing: neuromuscular disease/.test(h), "card rendered, not stuck: " + h.slice(0, 80));
  assert.ok(/Group anchor/.test(h) && /759/.test(h) && /gd-group-show/.test(h), "group notice and button");
  assert.strictEqual(fetches, 1, "one fetch for a repeated request");
  L.q(null); assert.strictEqual(els["briefing-card"].hidden, true);
  console.log("test_v41101_briefing_race: ok");
})().catch(e => { console.error(e); process.exit(1); });
