/* Unit tests for the pure helpers in static/guide.js (run: node webapp/tests/test_guide_logic.js). */
"use strict";
const assert = require("assert");
const G = require("../static/guide.js");
let n = 0;
function t(name, fn) { fn(); n++; console.log("ok -", name); }

t("level words and bars are plain and monotone", () => {
  assert.strictEqual(G.levelWord("high"), "strong"); assert.strictEqual(G.levelWord("medium"), "moderate"); assert.strictEqual(G.levelWord("low"), "weak");
  assert.strictEqual(G.levelWord("zzz"), "moderate");
  assert.deepStrictEqual(["low", "medium", "high"].map(G.levelBars), [1, 2, 3]);
});
t("no internal jargon in the visible words", () => {
  ["high", "medium", "low"].forEach((l) => assert.ok(!/mondo|mechdist|tier|jaccard/i.test(G.levelWord(l))));
});
t("countsText pluralises and lists only non-zero levels", () => {
  assert.strictEqual(G.countsText({ high: 99, medium: 30, low: 15 }, 144), "144 diseases linked: 99 strong, 30 moderate, 15 weak");
  assert.strictEqual(G.countsText({ high: 0, medium: 1, low: 0 }, 1), "1 disease linked: 1 moderate");
  assert.strictEqual(G.countsText(null, 0), "0 diseases linked");
});
t("weightsFromRows uses explicit weight, else level, else 0.5", () => {
  const w = G.weightsFromRows([{ disease_id: "A", weight: 0.7 }, { disease_id: "B", level: "high" }, { disease_id: "C", level: "low" }, { disease_id: "D" }, { label: "no id" }]);
  assert.deepStrictEqual(w, { A: 0.7, B: 1, C: 0.35, D: 0.5 });
  assert.deepStrictEqual(G.weightsFromRows(null), {});
});
t("esc escapes html", () => { assert.strictEqual(G.esc('<a href="x">&\''), "&lt;a href=&quot;x&quot;&gt;&amp;&#39;"); assert.strictEqual(G.esc(null), ""); });

const brief = (o) => Object.assign({
  disease: { disease_id: "D1", label: "type 2 diabetes" },
  genes: [{ symbol: "GCK" }, { symbol: "PPARG" }], nearest: [{ disease_id: "D2", label: "diabetes mellitus" }, { disease_id: "D3", label: "obesity" }],
  drugs: [{ drug: "Metformin" }], drugs_nearby: [{ drug: "Prazosin" }], confidence: { level: "high" } }, o || {});
t("nextSteps: full briefing gives map, compare, genes, drugs (<=5)", () => {
  const s = G.nextSteps(brief());
  assert.deepStrictEqual(s.map((x) => x.kind), ["map", "pair", "ask", "ask"]);
  assert.strictEqual(s[0].text, "Show the 2 most similar diseases on the map");
  assert.strictEqual(s[1].other, "D2");
  assert.ok(/GCK and PPARG/.test(s[2].text));
  assert.ok(s.length <= 5);
});
t("nextSteps: low confidence adds an explanation chip, no neighbours drops map/compare", () => {
  const s = G.nextSteps(brief({ confidence: { level: "low" } }));
  assert.strictEqual(s[s.length - 1].text, "Why is the confidence low here?");
  const s2 = G.nextSteps(brief({ nearest: [], drugs_nearby: [], genes: [{ symbol: "A" }] }));
  assert.deepStrictEqual(s2.map((x) => x.kind), ["ask"]);          // only the current-drugs chip
  assert.ok(/How do the main drugs/.test(s2[0].ask));
});
t("nextSteps: empty / missing briefing", () => { assert.deepStrictEqual(G.nextSteps(null), []); assert.deepStrictEqual(G.nextSteps({}), []); });
t("no chip text carries ids or jargon", () => {
  G.nextSteps(brief({ confidence: { level: "low" } })).forEach((x) => assert.ok(!/MONDO|MechDist|tier|Jaccard/i.test(x.text + (x.ask || ""))));
});
console.log(n + " tests passed");
