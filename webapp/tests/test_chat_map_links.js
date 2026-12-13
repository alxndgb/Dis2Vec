// v4.5 chat map links: renderer output, link -> action mapping, follow-up chips wiring.
// Run: node webapp/tests/test_chat_map_links.js
"use strict";
const fs = require("fs"), path = require("path"), assert = require("assert");
if (typeof globalThis === "undefined") { global.globalThis = global; }   // older node on the cluster
const MD = require(path.join(__dirname, "..", "static", "vendor", "mini-md.js"));
const src = fs.readFileSync(path.join(__dirname, "..", "static", "chat.js"), "utf8");
const grab = re => { const m = src.match(re); assert(m, "not found: " + re); return m[0]; };

// 1) renderer: map: links become icon anchors; javascript: stays blocked; https unchanged
const h = MD.render("See [asthma](map:disease/MONDO:0004979), [x](javascript:alert(1)) and [web](https://example.org).");
assert(/<a href="#" class="md-map" data-map="map:disease\/MONDO:0004979"><span class="md-map-ico" aria-hidden="true"><\/span>asthma<\/a>/.test(h), h);
assert(!/javascript:/.test(h), "javascript link must not render");
assert(/href="https:\/\/example.org"/.test(h));
const h2 = MD.render("[C34 <b>x</b>](map:cluster/34)");
assert(!/<b>/.test(h2) && /&lt;b&gt;/.test(h2), "label is escaped");
const h3 = MD.render("```\n[asthma](map:disease/MONDO:0004979)\n```");
assert(!/md-map/.test(h3), "no links inside code blocks");

// 2) link -> page actions
const fn = grab(/function mapLinkActions\(url, text\) \{[\s\S]*?\n  \}\n/);
const A = new Function(fn + "; return mapLinkActions;")();
let r = A("map:disease/MONDO:0004979", "asthma");
assert.deepStrictEqual(r.acts[0], { type: "select", ids: ["MONDO:0004979"], mode: "add", top_k: true });
assert.strictEqual(r.acts[1].type, "map_view");
r = A("map:highlight/MONDO:1,MONDO:2?label=Type%202", "these two");
assert.deepStrictEqual(r.acts[0], { type: "highlight", ids: ["MONDO:1", "MONDO:2"], label: "Type 2" });
assert(/Highlight 2 diseases/.test(r.what));
r = A("map:select/MONDO:1,MONDO:2", "both"); assert.strictEqual(r.acts[0].ids.length, 2);
r = A("map:drug/CHEMBL1201828", "dupilumab");
assert.deepStrictEqual(r.acts[0], { type: "select_drug", compound_id: "CHEMBL1201828", label: "dupilumab", zoom: true });
r = A("map:gene/ENSG00000077238", "IL4R"); assert.deepStrictEqual(r.guide, { kind: "gene", id: "ENSG00000077238", label: "IL4R" });
r = A("map:pathway/R-HSA-6785807", "IL-4 signalling"); assert.strictEqual(r.guide.kind, "pathway");
r = A("map:cluster/34", "C34"); assert.strictEqual(r.cluster, "34");
r = A("map:encode?colour_by=area_fine&size_by=drug_count&evil=1", "colour");
assert.deepStrictEqual(r.acts[0], { type: "map_encoding", colour_by: "area_fine", size_by: "drug_count" });
r = A("map:view/fit", "fit"); assert.deepStrictEqual(r.acts[0], { type: "map_view", zoom_to: "fit" });
assert.strictEqual(A("map:launch/1", "x"), null);
assert.strictEqual(A("map:disease/", "x"), null);
assert.strictEqual(A("https://x", "x"), null);

// 3) wiring: streamed text hides the <followups> block; final renders chips; clicks are delegated and logged
assert(/text\.replace\(\/\\n\*\\s\*<followups>\[\\s\\S\]\*\$\/i, ""\)/.test(src), "stream strips followups");
assert(/class="chat-fu" data-k=/.test(src) && /f\.followups/.test(src), "follow-up chips rendered");
assert(/closest\("a\.md-map"\)/.test(src), "delegated click handler");
assert(/logEvent\("map_link"/.test(src) && /logEvent\("followup_chip"/.test(src));
const py = fs.readFileSync(path.join(__dirname, "..", "app", "chat.py"), "utf8");
assert(/map_link\|followup_chip/.test(py), "event kinds accepted by the server");
console.log("test_chat_map_links: ok");
