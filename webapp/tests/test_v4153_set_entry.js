// v4.15.3: entry points for a selection of several diseases: the set briefing card (guide.js), the buttons on the
// multi-selection card and the Top-K rows (app.js), and the split hand-back.
const assert = require("assert"), fs = require("fs"), path = require("path"), vm = require("vm");
const S = (f) => fs.readFileSync(path.join(__dirname, "..", "static", f), "utf8");
const G = require("../static/guide.js"), PV = require("../static/pair_view.js");
const app = S("app.js"), gsrc = S("guide.js"), css = S("guide.css"), st = S("style.css"), ix = S("index.html");

const mem = [["MONDO:1", "lupus"], ["MONDO:2", "arthritis"], ["MONDO:3", "<img src=x onerror=alert(1)>"], ["MONDO:4", "colitis"]].map((x) => ({ disease_id: x[0], label: x[1] }));
const lab = mem.map((m) => m.label);
const B = {
  kind: "set", available: true, n_members: 4, members: mem, member_ids: mem.map((m) => m.disease_id), unknown: ["MONDO:999"], capped: false, cap: 200,
  coverage: { n_selected: 4, n_with_genes: 3, fraction: 0.75, no_genes: [{ disease_id: "MONDO:4", label: "colitis" }] },
  coherence: { heterogeneous: true, text: "These diseases are not all close to each other." }, confidence: {
    label: "medium", reasons: ["one member has no gene links"], rules: { support_high: 0.7, support_low: 0.4 },
    numbers: { support_top: 0.8, n_top: 5, loo_stability: 0.9, loo_min_overlap: 4, spread_top: 0.1, coherence: 0.4, coherence_label: "mixed", coverage: 0.75 } },
  genes: [{ symbol: "TNF", name: "tumor necrosis factor", level: "high", k: 3, n: 4, below_support: false, member_labels: lab.slice(0, 3) },
          { symbol: "IL6", name: "interleukin 6", level: "medium", k: 1, n: 4, below_support: true, member_labels: [lab[0]] }], n_genes: 9,
  pathways: [{ id: "R1", name: "Interleukin-10 signaling", hits: 13, genes: ["STAT3", "IL6"], k: 3, n: 4, below_support: false, member_labels: lab.slice(0, 3) }],
  processes: [], drugs: [{ drug: "Abatacept", status_word: "Approved", n_trials: 330, k: 2, n: 4, below_support: false, member_labels: lab.slice(0, 2) }],
  nearest: [{ disease_id: "MONDO:5", label: "psoriasis", level: "high", k: 4, n: 4, shared_genes: ["CD4", "CSF2"], n_shared_genes: 19, seeds_disagree: true, member_labels: lab }],
  text: "4 selected diseases.", note: "Every row shows k of n.", prompt: "write it up" };

// the card: every section carries k of n, the floor flag, the panel, and nothing is undefined
const h = G.setBriefingHtml(B, PV.confHtml);
assert.ok(h.includes("4 selected diseases") && h.includes("Genes shared across the set") && h.includes("Closest to the set") && h.includes("Drugs"), "sections");
assert.strictEqual((h.match(/class="gd-kn/g) || []).length, 5, "k of n on 2 genes, 1 pathway, 1 drug and the nearest disease");
assert.ok(h.includes(">3 of 4<") && h.includes(">1 of 4<") && h.includes("gd-kn low") && h.includes("Below the support floor"), "k of n and the floor flag");
assert.ok(h.includes('title="Backed by: lupus, arthritis, &lt;img'), "member names on hover, escaped");
assert.ok(h.includes("pv-conf") && h.includes("pv-splitb") && h.includes('data-ids="MONDO:1,MONDO:2,MONDO:3,MONDO:4"') && h.includes("Left out:"), "same confidence panel, coverage list and split offer as the explorer");
assert.ok(!/<img/.test(h) && !h.includes("onerror=alert(1)>") , "labels are escaped");
assert.ok(h.includes("Not found in this release: MONDO:999") && h.includes("runs disagree") && h.includes("19 shared genes"), "unknown ids, disagreeing runs and shared genes shown");
assert.ok(!/undefined|NaN|null/.test(h.replace(/n_null/g, "")), "no undefined / NaN in the card");
assert.strictEqual((h.match(/class="pv-btn"/g) || []).length, 1, "one why-close per nearest disease");
assert.ok(h.includes('data-act="map"') && h.includes('data-act="ask"'), "next-step buttons");
// without the panel function the card still says how far to trust it
assert.ok(G.setBriefingHtml(B, null).includes("How far to trust this") && G.setBriefingHtml(B, null).includes("one member has no gene links"), "fallback confidence line");
// edge cases
assert.ok(G.setBriefingHtml({ available: false }, PV.confHtml).includes("No briefing is available"), "unavailable");
assert.strictEqual(G.setBriefingHtml(null, PV.confHtml), "", "null");
const lean = G.setBriefingHtml({ available: true, n_members: 2, members: mem.slice(0, 2), confidence: { label: "low" }, text: "t" }, null);
assert.ok(lean.includes("No drugs recorded") && lean.includes("No process or pathway stands out") && !/undefined|NaN/.test(lean), "empty sections say so");
assert.strictEqual(G.knHtml({ k: 1 }), "", "no n, no marker"); assert.strictEqual(G.knHtml(null), "", "null row");
// the single-disease card is untouched: still two class="gd-dis" lists in the source plus the new one
assert.strictEqual((gsrc.match(/class="gd-dis"[^>]*data-hover-id/g) || []).length, 3, "three disease lists carry the hover link");
assert.ok(/window\.DisAtlasGuide = Object\.freeze\(\{ briefSet: briefSet \}\)/.test(gsrc) && /briefing_set\?ids=/.test(gsrc), "guide exposes briefSet and reads the set endpoint");
assert.ok(/if \(ids\.length < 2\) \{ return false; \}/.test(gsrc), "a selection of one is not briefed as a set");
assert.ok(/PV\.openSet\(b\.members \|\| \[\]/.test(gsrc) && /disatlas:set-split/.test(gsrc), "why-close on the card opens the set view; split re-dispatches the event");
assert.ok(/confHtml: confHtml/.test(S("pair_view.js")), "panel is reachable from the page");
// app.js: the buttons are on the multi card only
const mc = /function renderMultiCard\(\) \{[\s\S]*?\n  \}/.exec(app)[0], sc = /function renderQueryCard\(\) \{[\s\S]*?\n  \}/.exec(app)[0];
assert.ok(mc.includes("q-brief") && mc.includes("q-why") && mc.includes("q-target"), "multi card has both entry points");
assert.ok(!sc.includes("q-brief") && !app.slice(app.indexOf("function showQuery"), app.indexOf("function showQuery") + 700).includes("q-brief"), "single-disease card has none");
assert.ok(/state\.multi && !state\.query \? " <button type='button' class='pv-btn' data-set='1'/.test(app), "Top-K row button for a selection");
assert.ok(/class='pv-btn' data-pair=/.test(app) && /state\.query \? " <button/.test(app), "pair button for a single query disease is unchanged");
assert.ok(/else if \(state\.multi && window\.DisAtlasPairView && window\.DisAtlasPairView\.openSet\) window\.DisAtlasPairView\.openSet\(state\.sel/.test(app), "row click opens the set view");
// the delegated handlers, run for real against a fake page
const blk = app.slice(app.indexOf("  // v4.15.3: entry points"), app.indexOf("  // v4.14.2: Esc"));
assert.ok(blk.includes("disatlas:set-split"), "block found");
function page(nsel) {
  const log = { brief: [], set: [], search: [], sel: [], hl: [] }, ls = {}, wrap = { hidden: true, firstChild: null, querySelector: () => null };
  const sel = Array.from({ length: nsel }, (_, i) => ({ disease_id: "MONDO:" + (i + 1), label: "d" + (i + 1) }));
  const win = { DisAtlasGuide: { briefSet: (s) => log.brief.push(s.length) },
    DisAtlasPairView: { openSet: (m, t) => log.set.push([m.length, t]) },
    DisAtlas: { select: (ids, mode) => { log.sel.push([ids, mode]); return Promise.resolve(); }, highlight: (ids, o) => log.hl.push([ids, o && o.label]) },
    addEventListener: (n, f) => { ls[n] = f; } };
  const doc = { addEventListener: (n, f) => { ls.click = f; } };
  const run = new Function("document", "window", "state", "$", "makeSearch", blk);
  run(doc, win, { sel }, () => ({ querySelector: () => wrap }), (c, ph, cb) => { c.firstChild = {}; log.search.push(ph); log.cb = cb; });
  const click = (cls) => ls.click({ target: { closest: () => ({ classList: { contains: (c) => c === cls } }) } });
  return { log, ls, click, wrap, win };
}
{ const p = page(3); p.click("q-brief"); assert.deepStrictEqual(p.log.brief, [3], "Brief this selection passes the whole selection");
  p.click("q-why"); assert.strictEqual(p.wrap.hidden, false, "target picker opens"); assert.strictEqual(p.log.search.length, 1);
  p.log.cb({ disease_id: 77, label: "psoriasis" }); assert.strictEqual(p.wrap.hidden, true, "picker closes after a pick");
  assert.deepStrictEqual(p.log.set, [[3, { disease_id: "77", label: "psoriasis" }]], "target + whole selection reach the set view");
  p.click("q-why"); assert.strictEqual(p.log.search.length, 1, "the picker is built once"); p.log.cb({}); assert.strictEqual(p.log.set.length, 1, "a pick without an id does nothing"); }
{ const p = page(1); p.click("q-brief"); p.click("q-why"); assert.strictEqual(p.log.brief.length, 0); assert.strictEqual(p.log.search.length, 0, "a selection of one: neither entry point acts"); }
{ const p = page(0); p.click("q-brief"); assert.strictEqual(p.log.brief.length, 0, "empty selection"); }
{ const p = page(3); p.ls["disatlas:set-split"]({ detail: { ids: ["MONDO:1", "MONDO:2"] } });
  return_wait = Promise.resolve().then(() => Promise.resolve()).then(() => {
    assert.deepStrictEqual(p.log.sel, [[["MONDO:1", "MONDO:2"], "replace"]], "split puts the members back as the selection");
    assert.deepStrictEqual(p.log.hl, [[["MONDO:1", "MONDO:2"], "selection to split"]], "and shows them on the map");
    const q = page(3); q.ls["disatlas:set-split"]({ detail: { ids: ["MONDO:1"] } }); q.ls["disatlas:set-split"]({}); q.ls["disatlas:set-split"](undefined);
    assert.strictEqual(q.log.sel.length, 0, "fewer than two ids or no detail: ignored");
    console.log("test_v4153_set_entry: ok"); }); }
// styles and cache tags
assert.ok(/\.gd-kn \{/.test(css) && /\.gd-kn\.low \{/.test(css) && /\.q-acts \{/.test(css) && /\.q-brief, \.q-why \{/.test(css), "styles");
assert.ok(/app\.js\?v=v415[34689]/.test(ix) && /guide\.js\?v=v415(?:[34789]|2[0123])/.test(ix) && /guide\.css\?v=v415(?:[369]|2[0123])/.test(ix) && /pair_view\.js\?v=v415(?:[3689]|1[6789])/.test(ix), "cache tags bumped for every file this release touches");

// v4.15.4: the briefing for a selection of several diseases opens on its own; one disease or none does not trigger it
assert.ok(/briefTimer = setTimeout\(\(\) => \{ if \(state\.sel\.length >= 2 && window\.DisAtlasGuide\) window\.DisAtlasGuide\.briefSet\(state\.sel\); \}, 900\);/.test(app), "selection of 2+ schedules the briefing");
assert.ok(/if \(n <= 1\) \{ clearTimeout\(briefTimer\);/.test(app), "a selection of one cancels a pending briefing");
assert.ok(/var scache = \{\};/.test(gsrc) && /scache\[key\] = b/.test(gsrc) && /scache = \{\}; cur = null/.test(gsrc), "set briefings are cached per selection and release, and reset on release change");
assert.ok(/throw new Error\("no briefing for this selection"\)/.test(gsrc), "an unavailable briefing says so instead of rendering an empty card");
