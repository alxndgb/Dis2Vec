// v4.15.6: the "Why" button on the multi-selection card opens the selection-only explanation (no target disease, no picker), and the left box of the
// set explanation window lists the selected disease names. Pure helpers, a fake page for the card handler, and a fake DOM + fetch for the window itself.
// DISATLAS_STATIC=<dir> points the test at another copy of static/ (used for the mutation check).
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path"), vm = require("vm");
const SD = process.env.DISATLAS_STATIC || path.join(__dirname, "..", "static");
const S = (f) => fs.readFileSync(path.join(SD, f), "utf8");
const PV = require(path.join(SD, "pair_view.js"));
const app = S("app.js"), css = S("guide.css"), pcss = S("pair_view.css"), ix = S("index.html"), pvsrc = S("pair_view.js");
const clean = (h) => assert.ok(!/undefined|NaN|\[object|null/.test(h), "no undefined / NaN / null in: " + h.slice(0, 200));

// ---------------------------------------------------------------- left box with names
const mk = (names) => names.map((l, i) => ({ disease_id: "MONDO:" + (i + 1), label: l }));
const setR = (names) => ({ kind: "set_figure", available: true, members: mk(names), n_members: names.length, target: { disease_id: "MONDO:99", label: "target <b>" }, links: [] });
{
  const box = (names) => PV.diagramHtml(setR(names));
  const two = box(["lupus", "type 1 diabetes"]);
  assert.ok(two.includes('<span class="pv-nm">lupus</span>') && two.includes('<span class="pv-nm">type 1 diabetes</span>'), "both names are in the box");
  assert.ok(two.includes('<span class="pv-ncount">2 selected</span>'), "count kept as a small second line");
  assert.ok(!two.includes('pv-aset">2 selected diseases'), "the count text no longer is the box content");
  assert.ok(/title="2 selected diseases: lupus; type 1 diabetes"/.test(two), "full list still in the hover");
  assert.ok(two.indexOf("lupus") < two.indexOf("target &lt;b&gt;"), "selection left, target right");
  const six = box(["a1", "a2", "a3", "a4", "a5", "a6"]);
  assert.strictEqual((six.match(/class="pv-nm"/g) || []).length, 6, "six names: all shown"); assert.ok(!six.includes("more</span>"));
  const seven = box(["a1", "a2", "a3", "a4", "a5", "a6", "a7"]);
  assert.strictEqual((seven.match(/class="pv-nm">/g) || []).length, 5, "seven names: the first five");
  assert.ok(seven.includes('<span class="pv-nm pv-more">+2 more</span>') && seven.includes("7 selected</span>"), "+N more and the true count");
  assert.ok(/title="7 selected diseases: a1; a2; a3; a4; a5; a6; a7"/.test(seven) && !seven.includes(">a6<"), "the hover has all seven, the box does not");
  const twelve = box(Array.from({ length: 12 }, (_, i) => "d" + (i + 1)));
  assert.ok(twelve.includes("+7 more") && twelve.includes("12 selected</span>"));
  const evil = box(['<img src=x onerror=alert(1)>', 'a & "b"']);
  assert.ok(!evil.includes("<img") && evil.includes("&lt;img src=x onerror=alert(1)&gt;") && evil.includes("a &amp; &quot;b&quot;"), "names escaped in the box");
  assert.ok(/title="2 selected diseases: &lt;img/.test(evil), "and in the hover");
  [two, six, seven, twelve, evil].forEach(clean);
  const unnamed = PV.diagramHtml({ kind: "set_figure", members: [{ disease_id: "MONDO:1" }, { disease_id: "MONDO:2", label: "x" }, {}], target: { disease_id: "T", label: "t" }, links: [] });
  clean(unnamed); assert.ok(unnamed.includes("MONDO:1") && unnamed.includes("3 selected"), "a member without a label shows its id; a member with neither is not printed but is counted");
  const none = PV.diagramHtml({ kind: "set_figure", n_members: 4, target: { disease_id: "T", label: "t" }, links: [] });
  assert.ok(none.includes("4 selected diseases") && !none.includes("pv-names"), "no members in the payload: the old count text");
  const pair = PV.diagramHtml({ kind: "pair_figure", a: { disease_id: "A", label: "alpha <i>" }, b: { disease_id: "B", label: "beta" }, links: [] });
  assert.ok(pair.includes("alpha &lt;i&gt;") && !pair.includes("pv-names") && !pair.includes("pv-aset") && !pair.includes("selected"), "a pair keeps its two plain boxes");
  assert.strictEqual(PV.selBoxHtml([]), ""); assert.strictEqual(PV.selBoxHtml(null), "");
}
// the single-member fallback of openSet is the pair view (source check; the runtime path is below)
assert.ok(/return mem\.length === 1 \? open\(mem\[0\], target\) : undefined;/.test(pvsrc), "one member other than the target: still the pair window");

// ---------------------------------------------------------------- selection-only content
const mem = mk(["lupus", "arthritis", "<img src=x onerror=alert(1)>", "colitis"]), lab = mem.map((m) => m.label);
const BR = {
  kind: "set", available: true, n_members: 4, members: mem, member_ids: mem.map((m) => m.disease_id), unknown: ["MONDO:999"], capped: ["MONDO:500"], cap: 12,
  coverage: { n_selected: 4, n_with_genes: 3, fraction: 0.75, no_genes: [{ disease_id: "MONDO:4", label: "colitis" }] },
  coherence: { heterogeneous: false, label: "mixed", mean_pairwise: 0.6, text: "partly alike", thresholds: { coherent: 0.84, heterogeneous: 0.35 } },
  pairwise: { n: 6, mean: 0.6, min: 0.4, max: 0.9 },
  confidence: { label: "medium", reasons: ["one member has no gene links"], rules: { support_high: 0.7, support_low: 0.4 },
    numbers: { support_top: 0.8, n_top: 5, loo_stability: 0.9, loo_min_overlap: 4, spread_top: 0.1, coherence: 0.6, coherence_label: "mixed", coverage: 0.75 } },
  genes: [{ symbol: "TNF", name: "tumor <necrosis>", k: 3, n: 4, below_support: false, member_labels: lab.slice(0, 3) },
          { symbol: "IL6", name: "interleukin 6", k: 1, n: 4, below_support: true, member_labels: [lab[0]] }],
  pathways: [{ id: "R1", name: "Interleukin-10 signaling", hits: 13, genes: ["STAT3", "IL6"], k: 3, n: 4, below_support: false, member_labels: lab.slice(0, 3) }],
  processes: [{ id: "G1", name: "inflammatory response", hits: 9, genes: ["TNF"], k: 2, n: 4, below_support: false, member_labels: lab.slice(0, 2) }],
};
const PR = {
  kind: "set_pairs", available: true, n_members: 4, members: mem, unknown: ["MONDO:999"], failed_pairs: [{ a: "MONDO:1", b: "MONDO:4", a_label: "lupus", b_label: "colitis" }],
  pairs: [{ a: "MONDO:1", b: "MONDO:2", a_label: "lupus", b_label: "arthritis", probability: 0.912, probability_sd: 0.01, rank_ab: 3, rank_ba: 1234, n_candidates: 13020 },
          { a: "MONDO:2", b: "MONDO:3", a_label: "arthritis", b_label: "<img src=x onerror=alert(1)>", probability: 0.41, probability_sd: 0.2, rank_ab: 900, rank_ba: 77, n_candidates: 13020 }],
  member_means: [{ disease_id: "MONDO:1", label: "lupus", n_pairs: 2, mean_probability: 0.9 }, { disease_id: "MONDO:2", label: "arthritis", n_pairs: 2, mean_probability: 0.7 },
                 { disease_id: "MONDO:3", label: "<img src=x onerror=alert(1)>", n_pairs: 2, mean_probability: 0.3 }],
  coherence: BR.coherence, pairwise: BR.pairwise,
};
{
  const h = PV.selectionHtml(BR, PR, []);
  clean(h);
  assert.ok(!h.includes("<img") && h.includes("&lt;img src=x onerror=alert(1)&gt;"), "labels escaped everywhere");
  assert.ok(h.includes('class="pv-nm">lupus</span>') && h.includes("4 selected</span>"), "the left box of the new panel lists the names");
  assert.ok(h.includes("Medium confidence") && h.includes("median spread of their shares 0.10") && h.includes("75.0% of the selected diseases are usable"), "confidence label with the numbers behind it");
  assert.ok(/<span class="pv-kn" title="Shared by 3 of the 4 selected diseases: lupus; arthritis; &lt;img/.test(h) && h.includes(">3/4</span>"), "k of n marker with the members on hover");
  assert.ok(h.includes("Below the support floor") && h.includes("pv-evr pv-weak"), "a row below the support floor is marked");
  assert.ok(h.includes("Genes") && h.includes("TNF") && h.includes("Pathways") && h.includes("Interleukin-10 signaling") && h.includes("Biological processes") && h.includes("inflammatory response"));
  assert.ok(h.includes("0.912") && h.includes("3 / 1,234") && h.includes('data-a="MONDO:1"') && h.includes('data-b="MONDO:2"') && h.includes("pv-pairb"), "pair table: score, ranks both ways, a button per pair");
  assert.ok(h.indexOf("0.912") < h.indexOf("0.410"), "closest pair first, as the payload orders it");
  assert.ok(h.includes("least close to the others is <b>&lt;img") && h.includes("0.300 over its 2 pairs"), "least close member named");
  assert.ok(h.includes("Left out") && h.includes("colitis") && h.includes("no gene links are recorded") && h.includes("MONDO:999") && h.includes("not found in this release") && h.includes("MONDO:500") && h.includes("limit of 12") && h.includes("pair score could not be computed"), "left out with reasons");
  assert.ok(h.includes("Members close to each other") && h.includes("0.600"), "closeness line");
  assert.ok(!h.includes("pv-splitb"), "a mixed (not heterogeneous) set offers no split");
  assert.ok(!h.includes("Left out: ") , "the confidence panel's own left-out line is not repeated");
  assert.ok(!/q-target|target disease|pv-tabs|Top specific links/.test(h), "no target and no target picker in the panel");
  assert.ok(h.includes("Phenotype and literature-mechanism evidence needs two diseases"), "says what it does not show");
  // heterogeneous set offers the split, with the member ids
  const het = JSON.parse(JSON.stringify(BR)); het.coherence.heterogeneous = true; het.coherence.label = "heterogeneous"; het.coherence.text = "not close";
  const hh = PV.selectionHtml(het, PR, []); assert.ok(hh.includes("pv-splitb") && hh.includes('data-ids="MONDO:1,MONDO:2,MONDO:3,MONDO:4"'), "split offered for a heterogeneous set"); clean(hh);
  // partial data
  clean(PV.selectionHtml(null, PR, ["The shared evidence could not be loaded (HTTP 500)."]));
  const only = PV.selectionHtml(BR, null, ["The pairwise similarity could not be loaded (HTTP 500)."]); clean(only);
  assert.ok(only.includes("The pairwise similarity could not be loaded") && only.includes("TNF") && only.includes("Members close to each other"), "pairs missing: the rest still shows, closeness from the briefing");
  const un = PV.selectionHtml({ kind: "set", available: false, members: mem, reason: "Select at least two diseases." }, { available: false, pairs: [], reason: "No pairs." }, []); clean(un);
  assert.ok(un.includes("Select at least two diseases.") && un.includes("No pairs."));
  clean(PV.selectionHtml({ available: true, n_members: 2, members: mem.slice(0, 2), genes: [{ k: 1 }, { symbol: "A", k: 1, n: 2 }], pathways: [{ k: 2, n: 2 }], coherence: {}, confidence: { label: "low" } }, { pairs: [{ a: "x", b: "y", probability: null, rank_ab: null }] }, null));
  clean(PV.selectionHtml({}, {}, [])); clean(PV.selectionHtml(null, null, null));
}

// ---------------------------------------------------------------- the card
const mc = /function renderMultiCard\(\) \{[\s\S]*?\n  \}/.exec(app)[0], sc = /function renderQueryCard\(\) \{[\s\S]*?\n  \}/.exec(app)[0];
assert.ok(mc.includes("q-brief") && mc.includes("q-whyset") && mc.includes(">Why</button>") && mc.includes("q-why") && mc.includes("q-target") && mc.includes("Why close to…"), "Brief, Why, Why close to… with its picker");
assert.ok(mc.indexOf("q-brief") < mc.indexOf("q-whyset") && mc.indexOf("q-whyset") < mc.indexOf('class="q-why"'), "Why sits next to Brief this selection, before the target picker button");
assert.ok(/class="q-whyset" title="What the selected diseases have in common/.test(mc), "hover explains what the button does");
assert.ok(!sc.includes("q-whyset"), "the single-disease card has no Why button");
assert.ok(!/title="[^"]*"[^>]*class="q-whyset"/.test(mc.replace(/\s+/g, " ")), "attributes in the expected order");
assert.ok(/renderMultiCard\(\)/.test(app.replace(/function renderMultiCard/, "")), "the multi card is rendered by the selection code");
const blk = app.slice(app.indexOf("  // v4.15.3: entry points"), app.indexOf("  // v4.14.2: Esc"));
function page(nsel) {
  const log = { brief: [], set: [], selection: [], search: [] }, ls = {}, wrap = { hidden: true, firstChild: null, querySelector: () => null };
  const sel = Array.from({ length: nsel }, (_, i) => ({ disease_id: "MONDO:" + (i + 1), label: "d" + (i + 1) }));
  const win = { DisAtlasGuide: { briefSet: (s) => log.brief.push(s.length) }, DisAtlasPairView: { openSet: (m, t) => log.set.push([m.length, t]), openSelectionWhy: (m) => log.selection.push(m) },
    DisAtlas: { select: () => Promise.resolve(), highlight: () => {} }, addEventListener: (n, f) => { ls[n] = f; } };
  const doc = { addEventListener: (n, f) => { ls.click = f; } };
  new Function("document", "window", "state", "$", "makeSearch", blk)(doc, win, { sel }, () => ({ querySelector: () => wrap }), (c, ph, cb) => { c.firstChild = {}; log.search.push(ph); log.cb = cb; });
  return { log, ls, wrap, click: (cls) => ls.click({ target: { closest: (s) => (s.split(",").map((x) => x.trim().slice(1)).includes(cls) ? { classList: { contains: (c) => c === cls } } : null) } }) };
}
{ const p = page(3); p.click("q-whyset");
  assert.strictEqual(p.log.selection.length, 1, "Why opens the selection window"); assert.deepStrictEqual(p.log.selection[0].map((x) => x.disease_id), ["MONDO:1", "MONDO:2", "MONDO:3"], "with the whole selection");
  assert.strictEqual(p.log.search.length, 0, "no target picker is built"); assert.strictEqual(p.wrap.hidden, true); assert.strictEqual(p.log.set.length, 0, "and no target window opens"); assert.strictEqual(p.log.brief.length, 0);
  p.click("q-why"); assert.strictEqual(p.wrap.hidden, false, "Why close to… still opens its picker"); assert.strictEqual(p.log.search.length, 1);
  p.log.cb({ disease_id: 77, label: "psoriasis" }); assert.deepStrictEqual(p.log.set, [[3, { disease_id: "77", label: "psoriasis" }]], "…and still explains the selection against the chosen target");
  p.click("q-brief"); assert.deepStrictEqual(p.log.brief, [3], "Brief this selection unchanged"); assert.strictEqual(p.log.selection.length, 1); }
{ const p = page(1); p.click("q-whyset"); p.click("q-why"); p.click("q-brief"); assert.strictEqual(p.log.selection.length + p.log.brief.length + p.log.search.length, 0, "one disease: no entry point acts"); }
{ const p = page(0); p.click("q-whyset"); assert.strictEqual(p.log.selection.length, 0); }
assert.ok(/e\.target\.closest\("\.q-brief, \.q-why, \.q-whyset"\)/.test(app) && /\.q-whyset\b/.test(css), "selector and style");
assert.ok(/\.q-whyset \{/.test(css) && /\.pv-end\.pv-aset \.pv-nm/.test(pcss) && /\.pv-ncount/.test(pcss) && /\.pv-pairs/.test(pcss), "styles for the button, the names box and the pair table");
assert.ok(/app\.js\?v=v415[689]/.test(ix) && /guide\.css\?v=v415(?:[69]|2[0123])/.test(ix) && /pair_view\.js\?v=v415(?:[689]|1[6789])/.test(ix) && /pair_view\.css\?v=v415(?:[689]|1[6789])/.test(ix), "cache tags bumped");
assert.ok(/\.q-brief, \.q-why \{/.test(css), "the existing button rule is untouched");

// ---------------------------------------------------------------- the window (fake DOM + fake fetch)
function world(fetchImpl) {
  const els = {}, wl = {}, evs = [], bodyCls = new Set();
  const mkEl = (id) => { const e = { id, innerHTML: "", textContent: "", hidden: false, tabIndex: 0, dataset: {}, listeners: {}, classList: { add() {}, remove() {}, contains: () => false },
    addEventListener(n, f) { this.listeners[n] = f; }, focus() {}, querySelector: () => null, appendChild() {}, remove() {}, click() {} }; return e; };
  ["pv-title", "pv-body", "pv-map", "pv-close"].forEach((i) => { els[i] = mkEl(i); });
  const document = { activeElement: null, getElementById: (i) => els[i] || null, createElement: () => mkEl(""), body: { classList: { add: (c) => bodyCls.add(c), remove: (c) => bodyCls.delete(c) }, appendChild() {} } };
  const urls = [], window = { DisAtlas: { release: "v3.2.0" }, addEventListener: (n, f, cap) => { wl[n] = f; }, dispatchEvent: (e) => evs.push(e),
    DisAtlasMapLinks: { run: (...a) => evs.push(["map", ...a]) }, DisAtlasChatEvent: (k, v) => evs.push(["chat", k, v]) };
  const ctx = vm.createContext({ window, document, fetch: (u) => { urls.push(u); return fetchImpl(u); }, CustomEvent: function (n, o) { this.type = n; this.detail = o && o.detail; }, Promise, setTimeout, console, Blob: function () {}, URL: {} });
  vm.runInContext(pvsrc, ctx);
  return { PVx: window.DisAtlasPairView, els, urls, wl, evs, bodyCls, body: () => els["pv-body"].innerHTML,
    clickBody: (cls, ds) => els["pv-body"].listeners.click({ target: { dataset: ds || {}, id: "", classList: { contains: (c) => c === cls }, closest: () => ({ dataset: ds || {}, id: "", classList: { contains: (c) => c === cls } }) } }) };
}
const ok = (j) => Promise.resolve({ ok: true, json: () => Promise.resolve(JSON.parse(JSON.stringify(j))) });
const fail = (c) => Promise.resolve({ ok: false, status: c, json: () => Promise.resolve({}) });
const route = (u) => u.includes("/api/guide/briefing_set") ? ok(BR) : u.includes("/api/guide/set_pairs") ? ok(PR) : u.includes("/api/pair_figure") ? ok({ kind: "pair_figure", available: false, reason: "pair stub", a: { disease_id: "MONDO:1", label: "lupus" }, b: { disease_id: "MONDO:2", label: "arthritis" } }) : fail(404);
const tick = () => new Promise((r) => setTimeout(r, 5));
(async () => {
  { const w = world(route); w.PVx.openSelection(mem.concat([{ disease_id: "MONDO:1", label: "dup" }]));
    assert.strictEqual(w.els["pv-title"].textContent, "Why are the 4 selected diseases close to each other?", "title; duplicates removed");
    assert.ok(w.body().includes("collecting what the 4 selected diseases"), "loading text"); assert.ok(w.bodyCls.has("pv-open"));
    assert.strictEqual(w.els["pv-map"].textContent, "Show the selected diseases on the map");
    await tick(); await tick();
    assert.deepStrictEqual(w.urls, ["/api/guide/briefing_set?ids=MONDO%3A1%2CMONDO%3A2%2CMONDO%3A3%2CMONDO%3A4&release=v3.2.0", "/api/guide/set_pairs?ids=MONDO%3A1%2CMONDO%3A2%2CMONDO%3A3%2CMONDO%3A4&release=v3.2.0"], "two reads, selection only, no target parameter");
    assert.ok(!w.urls.some((u) => /target|set_figure/.test(u)));
    const h = w.body(); assert.ok(h.includes("TNF") && h.includes("pv-pairb") && h.includes("Medium confidence")); clean(h);
    assert.deepStrictEqual(w.evs.filter((e) => Array.isArray(e) && e[0] === "chat"), [["chat", "selection_why", "4 selected"]]);
    // map button: members only, no trailing target id
    w.els["pv-map"].onclick(); assert.deepStrictEqual(w.evs.filter((e) => Array.isArray(e) && e[0] === "map")[0].slice(1), ["map:select/MONDO:1,MONDO:2,MONDO:3,MONDO:4", "pair"]);
    assert.ok(w.els["pv-map"].onclick && w.PVx.isOpen() === false, "minimise hid the window");
    // Esc closes only this window and stops the page handlers
    w.PVx.openSelection(mem); let stopped = false, prevented = false; w.wl.keydown({ key: "Escape", stopImmediatePropagation: () => { stopped = true; }, preventDefault: () => { prevented = true; } });
    assert.ok(stopped && prevented && w.PVx.isOpen() === false, "Esc closes the window and owns the key");
    // a member pair opens the pair explorer with a way back; the way back reopens the selection
    await tick(); w.PVx.openSelection(mem); await tick(); await tick();
    w.clickBody("pv-pairb", { a: "MONDO:1", b: "MONDO:2", al: "lupus", bl: "arthritis" }); await tick(); await tick();
    assert.ok(w.urls.some((u) => /pair_figure\?a=MONDO%3A1&b=MONDO%3A2/.test(u)), "pair explorer opened for the pair");
    assert.ok(w.body().includes("pv-backsel") && w.body().includes("Back to the selected diseases") && w.body().includes("pair stub"), "pair window offers the way back"); clean(w.body());
    assert.strictEqual(w.els["pv-map"].textContent, "Show both on the map");
    const n0 = w.urls.length; w.clickBody("pv-backsel"); await tick(); await tick();
    assert.ok(w.urls.slice(n0).some((u) => /set_figure\?target=MONDO%3A1&members=MONDO%3A2%2CMONDO%3A3%2CMONDO%3A4/.test(u)), "v4.15.8: back reopens the selection in the Why close layout, first disease the target"); }
  { const w = world((u) => (u.includes("set_pairs") ? fail(500) : ok(BR))); w.PVx.openSelection(mem); await tick(); await tick();
    assert.ok(w.body().includes("TNF") && w.body().includes("The pairwise similarity could not be loaded (HTTP 500)."), "one read fails: the other still shows"); clean(w.body()); }
  { const w = world(() => fail(503)); w.PVx.openSelection(mem); await tick(); await tick();
    assert.ok(w.body().includes('class="error"') && w.body().includes("could not be loaded") && !w.body().includes("TNF")); clean(w.body()); }
  { const w = world(() => { throw new Error("offline"); }); w.PVx.openSelection(mem); await tick(); await tick(); assert.ok(w.body().includes("class=\"error\"") || w.body().includes("loading"), "a thrown fetch does not leave a blank window"); }
  { const w = world(route); w.PVx.openSelection(mem.slice(0, 1)); w.PVx.openSelection([]); w.PVx.openSelection(null); w.PVx.openSelection([mem[0], mem[0]]);
    assert.strictEqual(w.urls.length, 0, "fewer than two distinct diseases: nothing opens"); assert.strictEqual(w.PVx.isOpen(), false); }
  // a newer window wins over a slow older one
  { let slow; const w = world((u) => (u.includes("briefing_set") && !slow ? (slow = new Promise((r) => setTimeout(() => r({ ok: true, json: () => Promise.resolve(Object.assign({}, BR, { genes: [{ symbol: "STALE", k: 1, n: 4 }] })) }), 30))) : route(u)));
    w.PVx.openSelection(mem); w.PVx.openSelection(mem.slice(0, 2)); await new Promise((r) => setTimeout(r, 80)); assert.ok(!w.body().includes("STALE"), "a stale response never overwrites the newer window"); }
  // the set view (with a target) uses the names box; one member other than the target is the pair view
  { const SF = Object.assign(setR(["lupus", "arthritis", "colitis"]), { has_evidence: false, coverage: { n_selected: 3 } });
    const w = world((u) => (u.includes("set_figure") ? ok(SF) : u.includes("pair_figure") ? ok({ kind: "pair_figure", available: false, reason: "pair", a: {}, b: {} }) : fail(404)));
    w.PVx.openSet(mem.slice(0, 3), { disease_id: "MONDO:99", label: "T" }); await tick(); await tick(); assert.ok(w.urls[0].includes("/api/set_figure?target=MONDO%3A99"), "set window still reads set_figure"); assert.strictEqual(w.els["pv-map"].textContent, "Show both on the map");
    const w2 = world(route); w2.PVx.openSet([mem[0], mem[1]], { disease_id: "MONDO:2", label: "arthritis" }); assert.ok(w2.els["pv-title"].textContent.startsWith("Why are lupus and arthritis close"), "single member besides the target: pair window, unchanged"); }
  // v4.15.7: Why on a selection = the Why close window; first selected disease on the right, the others (in order) on the left
  { const w = world(route); const m3 = [{ disease_id: "MONDO:1", label: "first" }, { disease_id: "MONDO:2", label: "second" }, { disease_id: "MONDO:3", label: "third" }];
    w.PVx.openSelectionWhy(m3.slice(0, 2)); assert.ok(/pair_figure\?a=MONDO%3A2&b=MONDO%3A1/.test(w.urls[0]), "two diseases: the pair window, second left, first right: " + w.urls[0]);
    const w2 = world(route); w2.PVx.openSelectionWhy(m3); assert.ok(/set_figure\?target=MONDO%3A1&members=MONDO%3A2%2CMONDO%3A3/.test(w2.urls[0]), "three diseases: first is the target, the rest the members in order: " + w2.urls[0]);
    assert.ok(/Why are the 2 selected diseases close to first\?/.test(w2.els["pv-title"].textContent), "title: " + w2.els["pv-title"].textContent);
    const w3 = world(route); w3.PVx.openSelectionWhy([m3[0], m3[0]]); w3.PVx.openSelectionWhy([]); w3.PVx.openSelectionWhy(null); w3.PVx.openSelectionWhy(m3.slice(0, 1)); assert.strictEqual(w3.urls.length, 0, "fewer than two distinct diseases: nothing opens"); }
  // v4.15.8: the pair table sits in the same window; Why close on a row opens the pair with a way back to the table
  { const SF2 = Object.assign(setR(["a", "b"]), { has_evidence: false, coverage: { n_selected: 3 } }), route2 = (u) => (u.includes("set_figure") ? ok(SF2) : route(u)); const w = world(route2); const m3 = [{ disease_id: "MONDO:1", label: "first" }, { disease_id: "MONDO:2", label: "second" }, { disease_id: "MONDO:3", label: "third" }];
    w.PVx.openSelectionWhy(m3); await tick(); await tick(); await tick();
    assert.ok(w.urls.some((u) => /set_pairs\?ids=MONDO%3A2%2CMONDO%3A3%2CMONDO%3A1/.test(u)), "the pair table is read for the selection: " + w.urls.join(" "));
    assert.ok(w.body().includes("pv-pairs") && w.body().includes("pv-pairb"), "the pair table with Why close buttons is in the window");
    const u0 = w.urls.length; w.clickBody("pv-pairb", { a: "MONDO:2", b: "MONDO:3", al: "second", bl: "third" }); await tick(); await tick();
    assert.ok(w.urls.slice(u0).some((u) => /pair_figure\?a=MONDO%3A2&b=MONDO%3A3/.test(u)), "the pair opens"); assert.ok(w.body().includes("pv-backsel"), "with a way back to the table");
    const u1 = w.urls.length; w.clickBody("pv-backsel"); await tick(); await tick(); await tick();
    assert.ok(w.urls.slice(u1).some((u) => /set_figure\?target=MONDO%3A1&members=MONDO%3A2%2CMONDO%3A3/.test(u)), "back reopens the same window, first disease still the target");
    assert.ok(w.body().includes("pv-pairs"), "and the table is there again");
    const wf = world((u) => (u.includes("set_pairs") ? fail(500) : route2(u))); wf.PVx.openSelectionWhy(m3); await tick(); await tick(); await tick();
    assert.ok(!wf.body().includes('class="error"'), "a failed pair table does not break the window"); }
  assert.ok(!/>Why close</.test(pvsrc), "the pair button reads Why");
  { const SF3 = Object.assign(setR(["a", "b"]), { has_evidence: false, coverage: { n_selected: 3 } }), route2 = (u) => (u.includes("set_figure") ? ok(SF3) : route(u)); const w = world(route2); w.PVx.openSelectionWhy([{ disease_id: "MONDO:1", label: "f" }, { disease_id: "MONDO:2", label: "s" }, { disease_id: "MONDO:3", label: "t" }]); await tick(); await tick(); await tick(); const b = w.body();
    assert.ok(b.indexOf("pv-pairs") > -1, "table present"); assert.ok(/pv-pairb[^>]*>Why</.test(b), "row button reads Why"); }
  assert.ok(/\.pv-pairs \{ width: 100%; table-layout: fixed; \}/.test(pcss) && /overflow-wrap: anywhere/.test(pcss), "v4.15.8: pair names wrap");
  console.log("test_v4156_selection_why: ok");
})().catch((e) => { console.error(e); process.exit(1); });
