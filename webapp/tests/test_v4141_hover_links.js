// v4.14.1: hovering a disease anywhere (data-hover-id) highlights it on the map like the chat; the drug card has outside link tags and a mechanism line
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path"), vm = require("vm");
const S = (f) => fs.readFileSync(path.join(__dirname, "..", "static", f), "utf8");

// ---- shared hover handler ----
const L = {}, calls = [];
const doc = { addEventListener: (t, f) => { L[t] = f; } };
const win = { DisAtlasMap: { hoverDisease: (id) => { calls.push(id); return "on_map"; } } };
vm.runInNewContext(S("hover_link.js"), { window: win, document: doc });
const mk = (id) => { const el = { getAttribute: () => id, contains: (x) => x === el }; el.closest = (s) => (s === "[data-hover-id]" ? el : null); return el; };
const plain = { closest: () => null };
const a = mk("MONDO:1"), b = mk("MONDO:2");
L.mouseover({ target: a }); L.mouseover({ target: a });
assert.deepStrictEqual(calls, ["MONDO:1"], "one hover call for the same element");
L.mouseover({ target: b }); assert.deepStrictEqual(calls, ["MONDO:1", "MONDO:2"]);
L.mouseover({ target: plain }); assert.deepStrictEqual(calls, ["MONDO:1", "MONDO:2", null], "leaving to a non-disease element clears the hover");
L.mouseover({ target: plain }); assert.strictEqual(calls.length, 3, "no second clear");
L.mouseover({ target: a }); L.mouseout({ relatedTarget: null }); assert.strictEqual(calls[calls.length - 1], null, "pointer leaving the window clears the hover");
L.focusin({ target: b }); L.focusout({}); assert.strictEqual(calls[calls.length - 1], null, "keyboard focus works the same");
win.DisAtlasMap = null; L.mouseover({ target: a });   // map not loaded: nothing throws

// ---- every disease list carries the attribute ----
const d = S("drugs.js"), pv = S("pair_view.js"), ap = S("app.js"), gd = S("guide.js"), ix = S("index.html");
assert.ok(/<a href="#" data-id="' \+ esc\(r\.disease_id\) \+ '" data-hover-id="' \+ esc\(r\.disease_id\)/.test(d), "drug card rows");
assert.ok(/pv-nbm" data-id="' \+ esc\(x\.id\) \+ '" data-hover-id=/.test(pv) && /class="pv-tr"' \+ \(\(c\.key === "nb"/.test(pv), "explanation window neighbour rows");
assert.ok(/td class='label' data-hover-id='" \+ esc\(r\.disease_id\)/.test(ap), "neighbour table");
assert.strictEqual((gd.match(/class="gd-dis"[^>]*data-hover-id/g) || []).length, 3, "briefing lists (v4.15.3: the set briefing adds a third)");
assert.ok(/hover_link\.js\?v=v4141/.test(ix) && ix.indexOf("hover_link.js") < ix.indexOf("chat.js"), "script included");

// ---- drug card links ----
assert.ok(/classList\.contains\("drug-ext-tag"\)\) return;[^\n]*\n\s*e\.preventDefault\(\)/.test(d), "outside links are not blocked by the card click handler");
const dw = { addEventListener() {}, DisAtlas: null }, dd = { readyState: "complete", getElementById: () => null, addEventListener() {} };
vm.runInNewContext(d, { window: dw, document: dd, CustomEvent: function () {}, fetch: () => Promise.reject(new Error("no")), Set, Map, Promise, encodeURIComponent, String, Array, Object, console });
const DL = dw.DisAtlasDrugLinks; assert.ok(DL, "link helpers exposed");
assert.strictEqual(DL.drugName({ label: "eculizumab, Biocad" }), "eculizumab");
assert.strictEqual(DL.drugName({ label: "perimentase (prop)" }), "perimentase");
assert.strictEqual(DL.chemblIdOf({ compound_id: "PHARMAPROJECTS:154610", aliases: [{ compound_id: "CHEMBL:CHEMBL1201" }] }), "CHEMBL1201");
assert.strictEqual(DL.chemblIdOf({ compound_id: "CHEMBL:12345", aliases: [] }), "CHEMBL12345");
assert.strictEqual(DL.chemblIdOf({ compound_id: "PHARMAPROJECTS:1", aliases: [] }), null);
const h1 = DL.html({ compound_id: "CHEMBL:12345", label: "aspirin", aliases: [] });
["compound_report_card/CHEMBL12345/", "go.drugbank.com/unearth/q?searcher=drugs&amp;query=aspirin", "wikipedia.org/wiki/Special:Search?search=aspirin", "pubchem.ncbi.nlm.nih.gov/#query=aspirin"].forEach((s) => assert.ok(h1.indexOf(s) > 0, s));
assert.strictEqual((h1.match(/rel="noopener noreferrer"/g) || []).length, 4, "four tags that open safely in a new tab");
const h2 = DL.html({ compound_id: "PHARMAPROJECTS:1", label: "x y & z", aliases: [] });
assert.ok(h2.indexOf("query=x%20y%20%26%20z") > 0 && h2.indexOf("<script") < 0, "name is URL-encoded");
assert.ok(/class="drug-ext"><span class="drug-moa meta"><\/span>/.test(d) && /fillMoa\(data\);\n  \}/.test(d), "mechanism line is rendered and filled");
console.log("test_v4141_hover_links: ok");
