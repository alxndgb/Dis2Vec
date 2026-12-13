// v4.13.0/1: pair explorer: ranked lists per evidence category (every row), background tab for phenotype/cell/tissue, filter, order, TSV, entry points.
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path");
const rd = f => fs.readFileSync(path.join(__dirname, "..", "static", f), "utf8");
const PV = require(path.join(__dirname, "..", "static", "pair_view.js"));
const mk = (n, pre, extra) => Array.from({ length: n }, (_, i) => Object.assign({ rank: i + 1, id: pre + i, label: pre + " item <" + i + ">", short: pre + " item <" + i + ">", type: "Reactome pathway", share: 0.2 / (i + 1), n_diseases: 10 + i, idf: 4.2 - i * 0.01, infectious: i === 1 }, extra || {}));
const byShare = rows => rows.slice().sort((a, b) => b.share - a.share).map((x, i) => Object.assign({}, x, { rank: i + 1 }));
const pw = mk(50, "P", { link: { kind: "pathway", id: "R-HSA-1" } }), ph = mk(50, "Ph", { type: "HPO phenotype" });
pw[0].idf = 1.0; pw[1].share = 0.9;     // the share order differs from the specificity order
const R = { available: true, has_evidence: true, release: "v3.2.0", n_items: 300, n_genes: 12, n_shared_neighbours: 9, n_hubs_dropped: 2, n_merged: 1, top_n: 50, default_tab: "pathway",
  a: { disease_id: "MONDO:1", label: "Crohn <disease>" }, b: { disease_id: "MONDO:2", label: "ulcerative colitis" },
  categories: [
    { key: "pathway", title: "Pathways", background: false, n: 200, share: 0.4, rows: pw, rows_share: byShare(pw) },
    { key: "gene", title: "Genes", background: false, n: 12, share: null, rows: mk(12, "G", { type: "Gene", link: { kind: "gene", id: "ENSG1" }, n_diseases: null }), rows_share: [] },
    { key: "nb", title: "Neighbour diseases", background: false, n: 1, share: null, rows: [{ rank: 1, id: "MONDO:9", label: "psoriasis", short: "psoriasis", type: "Neighbour disease", share: 0.02, idf: 3, via_a: ["IL-23 signalling"], via_b: ["TNF"] }], rows_share: [] },
    { key: "pheno", title: "Phenotype, cell, tissue", background: true, n: 315, share: 0.2, rows: ph, rows_share: byShare(ph) }],
  headline: { modules: [{ rank: 1, short: "IL-23 signalling", share: 0.2, tab: "pathway", infectious: true, color: "#2b6cb0" }], genes: [{ rank: 1, short: "IL23R", share: 0.03, tab: "gene", color: "#252525" }], neighbours: [{ rank: 1, short: "psoriasis", share: 0.02, tab: "nb", color: "#9a9a9a" }] },
  links: [{ rank: 1, short: "IL-23 signalling", label: "IL-23 signalling", type: "Reactome pathway", group: "Pathway", share: 0.2, color: "#2b6cb0", infectious: true }, { rank: 2, short: "TNF <b>", type: "Mechanism node (curated)", group: "Mechanism node", share: 0.05, color: "#7b3294" }],
  composition: [{ group: "Broad similarity", share: 0.3, color: "#1b9e77", background: true, tab: null }, { group: "Pathway", share: 0.4, color: "#1f77b4", tab: "pathway" }, { group: "Phenotype, cell or tissue", share: 0.2, color: "#b2182b", background: true, tab: "pheno" }],
  criteria: ["rule one"] };
const html = PV.bodyHtml(R, { sort: "spec", q: "" });
assert.ok(html.includes("Crohn &lt;disease&gt;") && !html.includes("Crohn <disease>") && !html.includes("P item <0>"), "labels are escaped");
assert.ok(html.includes("pv-stack") && html.includes("pv-bgseg") && html.includes("rule one") && html.includes("2 hub diseases"), "composition bar with muted background segments, criteria, hub count");
assert.ok(/Specific evidence[^<]*<b>[\d.]+%<\/b>/.test(html) || html.includes("Specific evidence"), "foreground summary");
assert.ok(html.includes("IL-23 signalling") && html.includes("Top specific links") && html.includes("infectious"), "top links section");
// v4.13.1: two boxes (source left, target right) with the top links between them, colour-coded and not clickable
const dia = PV.diagramHtml(R);
assert.ok(dia.indexOf("Crohn &lt;disease&gt;") < dia.indexOf("IL-23 signalling") && dia.indexOf("IL-23 signalling") < dia.indexOf("ulcerative colitis") && (dia.match(/class="pv-row"/g) || []).length === 2, "source box, links, target box");
assert.ok(dia.includes("border-color:#2b6cb0") && dia.includes("background:#7b3294") && dia.includes("TNF &lt;b&gt;") && !dia.includes("<b>"), "colour by evidence type, escaped");
assert.ok(!/<button[^>]*pv-chip/.test(html) && !/data-tab="pathway"[^>]*class="pv-chip/.test(html) && !html.includes("pv-lg"), "leading evidence and the legend are not clickable");
assert.ok(html.indexOf("Top specific links") < html.indexOf("What kind of evidence") && html.indexOf("What kind of evidence") < html.indexOf("Ranked lists"), "section order");
assert.ok(PV.lineWidth(0.2, 0.2) > PV.lineWidth(0.02, 0.2) && PV.lineWidth(0, 0.2) === 1, "line thickness follows the share");
// tabs: all categories, background last and flagged
const tabs = PV.tabsHtml(R, { tab: null });
assert.ok(tabs.indexOf("Pathways") < tabs.indexOf("Genes") && tabs.indexOf("Genes") < tabs.indexOf("Phenotype, cell, tissue"), "tab order");
assert.ok(/pv-tabsep/.test(tabs) && /pv-tabbg/.test(tabs) && /data-tab="pathway"[^>]*aria-selected="true"/.test(tabs), "background tab muted, default tab selected");
assert.ok(PV.activeKey(R, { tab: "nb" }) === "nb" && PV.activeKey(R, { tab: "nope" }) === "pathway", "active tab falls back to the default");
// all rows of the category, scrollable, with links
const t1 = PV.tableHtml(R, { sort: "spec", q: "", tab: "pathway" });
assert.strictEqual((t1.match(/class="pv-tr"/g) || []).length, 50, "all rows given are rendered");
{ const big = Object.assign({}, R, { categories: [Object.assign({}, R.categories[0], { n: 400, rows: mk(400, "Q", {}), rows_share: [] })] }); const tb = PV.tableHtml(big, { sort: "spec", q: "", tab: "pathway" }); assert.strictEqual((tb.match(/class="pv-tr"/g) || []).length, 400, "no row limit in the table"); assert.ok(!/top 50|of the top/.test(PV.bodyHtml(big, { sort: "spec", q: "" })), "no top-50 wording"); }
assert.ok(t1.includes("pv-scroll") && t1.includes("pv-lk") && t1.includes('data-kind="pathway"') && t1.includes("of 200 in this category"), "scroll area, guide links, total");
assert.ok(t1.indexOf("<td class=\"pv-rk\">1</td>") > 0, "rank column");
// order and filter
const rs = PV.visibleRows(R.categories[0], "share", ""); assert.strictEqual(rs[0].share, 0.9, "share order");
assert.strictEqual(PV.visibleRows(R.categories[0], "spec", "")[0].rank, 1);
assert.strictEqual(PV.visibleRows(R.categories[0], "spec", "ITEM <7>").length, 1, "filter is case-insensitive");
assert.ok(PV.tableHtml(R, { sort: "spec", q: "zzz", tab: "pathway" }).includes("Nothing matches"), "empty filter result says so");
// neighbours show where they are reached from; genes without disease count
const t2 = PV.tableHtml(R, { tab: "nb" }); assert.ok(t2.includes("IL-23 signalling") && t2.includes("TNF") && t2.includes("pv-nbm") && t2.includes("from ulcerative colitis"), "neighbour route and map action");
const t3 = PV.tableHtml(R, { tab: "gene" }); assert.ok(t3.includes('data-kind="gene"') && t3.includes("<td class=\"pv-num\" title=\"Diseases in the atlas that carry this item\">–</td>"), "gene rows");
// phenotype is a muted list with a note
const t4 = PV.tableHtml(R, { tab: "pheno" }); assert.ok(t4.includes("pv-bgnote") && t4.includes("pv-bgtbl") && t4.includes("least specific"), "phenotype tab is background");
assert.ok(!PV.headlineHtml(R).includes("Phenotype"), "leading evidence leaves phenotype out");
// export
const tv = PV.tsv(R, [R.categories[0]], "spec").split("\n"); assert.strictEqual(tv[0].split("\t")[0], "category"); assert.strictEqual(tv.length, 52, "header + 50 rows + trailing newline");
assert.ok(!tv[1].includes("<tab>") && tv[1].split("\t").length === 9, "tsv columns");
assert.ok(PV.barWidth(0.2, 0.2) === 100 && PV.barWidth(0.001, 0.2) >= 2 && PV.barWidth(0, 0.2) === 0, "bar width");
assert.ok(PV.bodyHtml({ available: false, reason: "no edges" }).includes("no edges"), "unavailable pair says why");
assert.ok(PV.bodyHtml({ available: true, has_evidence: false }).includes("No shared evidence"), "empty pair says so");
const src = rd("pair_view.js");
assert.ok(/minimise\(function \(\) \{ window\.dispatchEvent\(new CustomEvent\("disatlas:guide-pick"/.test(src) && /pv-pill/.test(src) && /URL\.createObjectURL/.test(src), "panel steps aside for the guide and offers a way back");
const app = rd("app.js"), g = rd("guide.js"), c = rd("chat.js"), h = rd("index.html"), css = rd("pair_view.css");
assert.ok(/class='pv-btn' data-pair=/.test(app) && /state\.query \? " <button/.test(app), "table button only for a single query disease");
assert.ok(/closest\("\.pv-btn"\)\) \{[\s\S]{0,200}stopPropagation[\s\S]{0,300}DisAtlasPairView\.open/.test(app), "table click opens the view and leaves the row selection");
assert.ok(/gd-near \.pv-btn[\s\S]{0,300}DisAtlasPairView\.open/.test(g), "briefing button");
assert.ok(/case "pair": return ids\.length === 2/.test(c) && /r\.pair\) \{ if \(window\.DisAtlasPairView\)/.test(c) && /md-pair/.test(c) && /chat-key-sw pair/.test(c), "chat anchor");
assert.ok(h.indexOf("pair_view.js") > 0 && h.indexOf("pair_view.js") < h.indexOf("chat.js") && /pair_view\.css/.test(h), "page loads the view before chat.js");
assert.ok(/@media \(max-width: 640px\)[\s\S]*\.pv-dia \{ grid-template-columns: 1fr/.test(css), "narrow layout");
assert.ok(!/scrollIntoView/.test(src) && /function keepScroll/.test(src) && /preventScroll/.test(src), "choosing a tab does not move the page");
// chat link parsing through the real function
global.window = { };
const m = /function mapLinkActions[\s\S]*?\n  \}\n  \/\* v4\.11\.0/.exec(c);
assert.ok(m, "mapLinkActions found");
const mapLinkActions = new Function(m[0].replace(/\n  \/\* v4\.11\.0$/, "") + "; return mapLinkActions;")();
const ok = mapLinkActions("map:pair/MONDO:1,MONDO:2", "why close"), bad = mapLinkActions("map:pair/MONDO:1", "x");
assert.deepStrictEqual(ok.pair, ["MONDO:1", "MONDO:2"]); assert.strictEqual(bad, null);
// v4.13.2: the briefing sections flow in continuous columns (no row-height gaps between Key genes and Closest diseases)
{ const g = rd("guide.css"); assert.ok(/\.gd-cols \{[^}]*columns: 2 280px/.test(g) && !/\.gd-cols \{[^}]*display: grid/.test(g) && /\.gd-cols > \.gd-sec \{[^}]*break-inside: avoid/.test(g), "briefing sections flow in columns"); }
// v4.13.3: the Broad similarity tab explains broad similarity (not the phenotype note)
{ const bc = { key: "broad", title: "Broad similarity", background: true, n: 1, share: 0.2, rows: [{ rank: 1, id: "MONDO:9", label: "psoriasis", short: "psoriasis", type: "Neighbour disease", share: 0.01, broad_a: 0.2, broad_b: 0.3 }], rows_share: [] };
  const tb = PV.tableHtml(Object.assign({}, R, { categories: R.categories.concat([bc]) }), { sort: "spec", q: "", tab: "broad" });
  assert.ok(tb.includes("Broad similarity is the part of the shared walk") && !tb.includes("Phenotype, cell and tissue terms are the least specific"), "broad tab has its own note"); }
// v4.13.4: the background label names what it means
{ const bgR = Object.assign({}, R, { categories: R.categories.concat([{ key: "broad", title: "Broad similarity", background: true, n: 1, share: 0.2, rows: [], rows_share: [] }]), composition: [{ group: "Pathway", share: 0.5, color: "#2b6cb0", background: false }, { group: "Broad similarity", share: 0.2, color: "#888", background: true }] });
  const bh = PV.bodyHtml(bgR, { sort: "spec", q: "" });
  assert.ok(bh.includes('pv-tabsep">background (least specific evidence)') && (bh.match(/background \(least specific evidence\)/g) || []).length >= 2, "tab group and legend tag read background (least specific evidence)"); }
// v4.13.5: hover question marks and the hub note in the diagram box
{ const h = PV.bodyHtml(R, { sort: "spec", q: "" });
  assert.ok((h.match(/class="pv-q"/g) || []).length >= 8 && /data-tip="[^"]*Neighbour diseases: other diseases/.test(h) && /data-tip="Background \(least specific evidence\) says/.test(h), "question marks explain tabs, legend, background and headings");
  assert.ok(!h.includes("data-tip=\"undefined") && !/data-tip=""/.test(h), "every question mark has text");
  const dia = PV.diagramHtml(Object.assign({}, R, { n_hubs_dropped: 2 })), none = PV.diagramHtml(Object.assign({}, R, { n_hubs_dropped: 0 }));
  assert.ok(dia.includes("2 hub diseases") && dia.includes("carry annotations like these into many places") && dia.indexOf("pv-hubnote") > dia.indexOf("pv-b"), "hub note inside the diagram box");
  assert.ok(!none.includes("pv-hubnote"), "no hub note without hubs");
  assert.ok(/\.pv-q::after \{[^}]*content: attr\(data-tip\)/.test(rd("pair_view.css")), "tooltip styled"); }
// v4.13.6/7: a source or target disease that is itself a hub carries the usual inline "hub" tag, with the explanation on hover only
{ const d = PV.diagramHtml(Object.assign({}, R, { hub_a: true, hub_b: false, hub_tip: "Hub disease: top 1%" }));
  const ia = d.indexOf("pv-end pv-a"), ib = d.indexOf("pv-end pv-b"), ih = d.indexOf('class="tag hub"');
  assert.ok(ih > ia && ih < ib && d.split('class="tag hub"').length === 2 && d.includes('title="Hub disease: top 1%">hub</span>'), "hub tag only inside the source box, after the name, explanation in the title");
  assert.ok(!d.includes("shares annotations with many diseases") && !d.includes("pv-hubtag"), "no long text in the box");
  const e = PV.diagramHtml(Object.assign({}, R, { hub_a: false, hub_b: true }));
  assert.ok(e.indexOf('class="tag hub"') > e.indexOf("pv-end pv-b") && e.includes('title="Hub disease: its number of neighbours'), "hub tag inside the target box with the standard tip");
  assert.ok(!PV.diagramHtml(R).includes('class="tag hub"'), "no tag for non-hubs"); }
console.log("test_v4130_pair_explorer: ok");
