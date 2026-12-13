// v4.15.2: set view in the pair explorer: the left end is a selection, k of n on every row, the confidence panel, the one-disease fallback.
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path");
const PV = require(path.join(__dirname, "..", "static", "pair_view.js"));
const css = fs.readFileSync(path.join(__dirname, "..", "static", "pair_view.css"), "utf8");
const js = fs.readFileSync(path.join(__dirname, "..", "static", "pair_view.js"), "utf8");

const sset = (k, n, below) => ({ k: k, n: n, support: k / n, mean_share: 0.04, median_share: 0.03, min_share: 0, max_share: 0.09, spread: 0.4, below_support: !!below });
const row = (i, s) => ({ rank: i, id: "P" + i, label: "pathway <" + i + ">", short: "pathway <" + i + ">", type: "Reactome pathway", share: 0.2 / i, n_diseases: 10 + i, idf: 4.2, set: s });
const R = {
  kind: "set_figure", available: true, has_evidence: true, release: "v3.2.0", n_items: 300, n_genes: 12, n_shared_neighbours: 9,
  n_members: 3, target: { disease_id: "MONDO:2", label: "ulcerative colitis" },
  members: [{ disease_id: "MONDO:1", label: "Crohn <disease>" }, { disease_id: "MONDO:3", label: "psoriasis" }, { disease_id: "MONDO:4", label: "sarcoidosis" }],
  coverage: { n_selected: 4, n_traced: 3, fraction: 0.75, no_trace: [{ id: "MONDO:9", label: "rare <thing>", reason: "no edges in the walk graph" }] },
  coherence: { mean_pairwise: 0.91, label: "coherent", heterogeneous: false, text: "The members are close to each other (above 99% of random atlas pairs, 0.91).", thresholds: { coherent: 0.84, heterogeneous: 0.35 } },
  pairwise: { mean: 0.91, min: 0.8, max: 0.97, n: 3 },
  confidence: { label: "high", reasons: ["the top links are shared by 90% of the members on average"],
    numbers: { support_top: 0.9, n_top: 5, spread_top: 0.33, loo_stability: 0.8, loo_min_overlap: 4, coverage: 0.75, coherence: 0.91, coherence_label: "coherent" },
    rules: { support_high: 0.7, support_low: 0.4, loo_high: 0.8, loo_low: 0.5, cover_high: 0.8, cover_low: 0.5 } },
  links: [{ rank: 1, short: "IL-23 signalling", label: "IL-23 signalling", type: "Reactome pathway", group: "Pathway", share: 0.2, color: "#2b6cb0", set: sset(3, 3) }],
  headline: { modules: [], genes: [{ rank: 1, short: "IL23R", share: 0.03, tab: "gene", color: "#252525", set: sset(2, 3) }], neighbours: [] },
  categories: [{ key: "pathway", title: "Pathways", background: false, n: 2, share: 0.4, rows: [row(1, sset(3, 3)), row(2, sset(1, 3, true))], rows_share: [] }],
  composition: [{ group: "Pathway", share: 0.4, color: "#1f77b4", tab: "pathway" }], criteria: ["rule one"], default_tab: "pathway" };

// ---- layout: the left box is the selection as a count, with the names on hover; the right box is the target
const dia = PV.diagramHtml(JSON.parse(JSON.stringify(R)));
assert.ok(dia.includes("3 selected diseases") && dia.includes("pv-aset"), "left box is the selection as a count");
assert.ok(/title="3 selected diseases: Crohn &lt;disease&gt;; psoriasis; sarcoidosis"/.test(dia), "member names on hover, escaped");
assert.ok(dia.indexOf("3 selected diseases") < dia.indexOf("IL-23 signalling") && dia.indexOf("IL-23 signalling") < dia.indexOf("ulcerative colitis"), "selection left, links, target right");
assert.ok(!dia.includes("Crohn <disease>"), "no raw label");

// ---- k of n: on the chips and on every table row, with mean, median and range
const html = PV.bodyHtml(JSON.parse(JSON.stringify(R)), { sort: "spec", q: "" });
assert.ok(html.includes('class="pv-kn"') && html.includes(">3/3<") && html.includes(">2/3<"), "k of n marker on the leading chips");
assert.ok(/shared by <b>3<\/b> of 3 · median 3.0%, range 0%–9.0%/.test(html), "k of n with median and range on the row, a non-sharing member as a true zero");
assert.ok(html.includes("below the support floor") && html.includes("pv-weak"), "a row below the support floor is flagged, not dropped");
assert.ok(html.includes("3</b> selected diseases with a usable trace") && html.includes("counted as zero"), "set summary says what the share column means");

// ---- confidence panel: the label, the numbers behind it, the coverage list
assert.ok(html.includes("pv-conf-high") && html.includes("High confidence"), "confidence label");
assert.ok(html.includes("leave-one-out stability 0.80") && html.includes("4 of those rows survive") && html.includes("median spread of their shares 0.33") && html.includes("75.0% of the selected diseases are usable"), "the numbers behind the label");
assert.ok(/class="pv-q"[^>]*top 5 rows are shared by 90.0%/.test(html) || html.includes("top 5 rows are shared by 90.0%"), "the hover explainer lists the numbers");
assert.ok(html.includes("rare &lt;thing&gt;") && html.includes("3 of 4 were used"), "coverage list names the diseases left out");
assert.ok(!html.includes("Split the selection"), "no split offer for a coherent set");
const het = JSON.parse(JSON.stringify(R));
het.coherence = { mean_pairwise: 0.2, label: "heterogeneous", heterogeneous: true, text: "The members are not close to each other (0.20); consider splitting it.", thresholds: { coherent: 0.84, heterogeneous: 0.35 } };
het.confidence.label = "low";
const hh = PV.bodyHtml(het, { sort: "spec", q: "" });
assert.ok(hh.includes("Split the selection") && hh.includes('data-ids="MONDO:1,MONDO:3,MONDO:4"') && hh.includes("pv-conf-low"), "a mixed set offers the split, with the member ids");

// ---- the same panel is reusable on its own (the set briefing passes the same block)
const only = PV.confHtml({ confidence: R.confidence, coverage: { n_selected: 4, n_with_genes: 3, no_genes: [{ id: "MONDO:9", label: "rare one" }] }, coherence: R.coherence });
assert.ok(only.includes("High confidence") && only.includes("gene links recorded") && only.includes("rare one") && only.includes("3 of 4 were used"), "panel works with the briefing coverage shape");
assert.strictEqual(PV.confHtml({}), "", "no panel without a confidence block");

// ---- refusals and the pair path
const ref = PV.bodyHtml({ kind: "set_figure", available: false, reason: "Select at least two diseases other than the target.", confidence: null }, {});
assert.ok(ref.includes("Select at least two diseases"), "refusal is shown");
assert.ok(PV.bodyHtml({ kind: "set_figure", available: true, has_evidence: false }, {}).includes("for this selection"), "no-evidence wording for a set");
const pair = { available: true, has_evidence: true, release: "v3.2.0", n_items: 3, n_genes: 1, n_shared_neighbours: 0, a: { disease_id: "MONDO:1", label: "Crohn" }, b: { disease_id: "MONDO:2", label: "colitis" }, links: [{ rank: 1, short: "IL-23", share: 0.2, color: "#2b6cb0" }], headline: {}, categories: [], composition: [], criteria: [] };
const ph = PV.bodyHtml(pair, { sort: "spec", q: "" });
assert.ok(ph.includes("between Crohn and colitis") && !ph.includes("pv-kn") && !ph.includes("pv-conf") && !ph.includes("shared by"), "the pair view is unchanged: no set markers, no confidence panel");
assert.ok(PV.isSet(R) && !PV.isSet(pair), "set mode is read from kind");

// ---- one disease selected: the window falls back to the pair question; the entry point exists
assert.ok(/if \(mem\.length < 2\) \{ return mem\.length === 1 \? open\(mem\[0\], target\) : undefined; \}/.test(js), "one member other than the target falls back to the pair view");
assert.ok(js.includes("openSet: openSet") && js.includes("/api/set_figure?target="), "openSet is exported and reads the set endpoint");
assert.ok(js.includes('m.disease_id !== tid') && js.includes("seen[m.disease_id]"), "the target and duplicates are removed from the members");
assert.ok(js.includes('"disatlas:set-split"'), "the split button hands the members back to the page");
["pv-aset", "pv-kn", "pv-set", "pv-conf-high", "pv-conf-low", "pv-cov", "pv-splitb"].forEach(c => assert.ok(css.includes("." + c), "style for ." + c));
console.log("ok v4.15.2 set view");
