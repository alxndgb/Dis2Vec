/* DisAtlas pair view (v4.13.1): "why are these two diseases close" as an evidence explorer.
   window.DisAtlasPairView.open(a, b) with a, b = {disease_id, label}. Data: /api/pair_figure (display only; the walk-mass trace of the
   release graph with the manuscript figure's display criteria). Per evidence category every row is listed, sortable and filterable,
   with links into the atlas and TSV export. Phenotype, cell and tissue terms are the least specific evidence and are shown last and muted.
   Pure helpers are exported for the tests. */
(function () {
  "use strict";
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function pct(x) { return x == null ? "–" : (100 * x < 0.1 ? "<0.1" : (100 * x).toFixed(1)) + "%"; }
  function barWidth(share, maxShare) { return !(share > 0) || !(maxShare > 0) ? 0 : Math.max(2, Math.round(1000 * share / maxShare) / 10); }
  function name(d) { return (d && (d.label || d.disease_id)) || ""; }
  /* ---- v4.15.2: set mode. The left end of the view is a selection of diseases, not one disease: the payload of
     /api/set_figure carries members[] and target, and every row an extra .set with k of n and the spread over the
     members. The pair path is untouched; everything below falls back to it when kind is not set_figure. ---- */
  function isSet(r) { return !!(r && r.kind === "set_figure"); }
  function setNames(r) { return ((r && r.members) || []).map(name); }
  function setEnds(r) {
    if (isSet(r) && !r.a) { r.a = { disease_id: "set", label: (r.n_members || setNames(r).length) + " selected diseases" }; r.b = r.target || r.b; }
    return r;
  }
  function endTipA(r) { var n = setNames(r); return isSet(r) && n.length ? n.length + " selected diseases: " + n.join("; ") : name(r.a); }
  /* v4.15.6: the left box of a set view carries the NAMES of the selected diseases (all of them up to BOX_ALL, otherwise the
     first BOX_FIRST and "+N more"; the full list stays in the hover) and the count as a small second line. */
  var BOX_ALL = 6, BOX_FIRST = 5;
  function selBoxHtml(mem) {
    var all = mem || [], nm = all.map(name).filter(Boolean); if (!nm.length) { return ""; }
    var shown = nm.length <= BOX_ALL ? nm : nm.slice(0, BOX_FIRST), more = nm.length - shown.length;
    return '<span class="pv-names">' + shown.map(function (x) { return '<span class="pv-nm">' + esc(x) + "</span>"; }).join("") +
      (more > 0 ? '<span class="pv-nm pv-more">+' + more + " more</span>" : "") + '</span><span class="pv-ncount">' + all.length + " selected</span>";
  }
  function cats(r) { return (r && r.categories) || []; }
  function catOf(r, key) { return cats(r).filter(function (c) { return c.key === key; })[0] || null; }
  function activeKey(r, st) { return st && st.tab && catOf(r, st.tab) ? st.tab : (r.default_tab && catOf(r, r.default_tab) ? r.default_tab : (cats(r)[0] || {}).key); }

  /* rows of a category in the chosen order, filtered by a text; the order is the specificity order of the app ("spec") or the share ("share") */
  function visibleRows(cat, sort, q) {
    var rows = (sort === "share" && cat.rows_share ? cat.rows_share : cat.rows) || [], f = String(q || "").trim().toLowerCase();
    return f ? rows.filter(function (x) { return String(x.label || x.short || "").toLowerCase().indexOf(f) >= 0; }) : rows;
  }
  function tsv(r, catList, sort) {
    var head = ["category", "rank", "id", "label", "type", "share_of_shared_walk_mass", "n_diseases", "specificity_idf", "infectious"], out = [head.join("\t")];
    catList.forEach(function (c) {
      visibleRows(c, sort, "").forEach(function (x) {
        out.push([c.title, x.rank, x.id, x.label, x.type, x.share, x.n_diseases == null ? "" : x.n_diseases, x.idf == null ? "" : x.idf, x.infectious ? "yes" : ""].map(function (v) {
          return String(v == null ? "" : v).replace(/[\t\r\n]+/g, " "); }).join("\t"));
      });
    });
    return out.join("\n") + "\n";
  }

  /* v4.13.5: small "?" with a hover explanation of what an item is */
  var HELP = {
    pathway: "Reactome pathways that both diseases connect to. Share = part of the shared walk mass that runs through the pathway; specificity (IDF) is higher when fewer diseases carry it.",
    mech: "Mechanism nodes: curated or automatically built groups of related biology (a process, a complex, a signalling step) that both diseases reach.",
    lit: "Literature mechanisms: mechanisms linked to both diseases through the literature-derived annotation.",
    named: "Named gene sets: curated gene sets (for example a complement or interleukin set) that both diseases share.",
    go: "Gene Ontology processes that both diseases are annotated with.",
    rare: "Rare genes (carried by few diseases) that both diseases share, a strong and specific link.",
    gene: "Genes that carry shared walk mass between the two diseases.",
    nb: "Neighbour diseases: other diseases in the atlas that are close to both diseases. Share = the part of the shared walk mass that passes through that disease; the lines below name the routes. Hub diseases are left out.",
    broad: "Broad similarity: the part of the shared walk over generic feature edges (GO, HPA, HPO, Pfam), not tied to a named pathway, gene or term. Each row is a neighbour disease that carries some of it. It says the diseases look alike, not why.",
    pheno: "Phenotype, cell and tissue terms: they mostly restate that two diseases affect similar organs or cell types.",
    bg: "Background (least specific evidence) says the diseases look alike on generic features but not why. It is shown last, muted, and left out of the top specific links and the leading evidence. It still counts in the evidence bar and does not change any score.",
    links: "The strongest shared pathways, mechanisms and gene sets, colour-coded by evidence type. Line thickness = share of the shared walk mass. Background evidence is not shown here.",
    kinds: "How the shared walk mass splits by evidence type. Specific evidence names a pathway, mechanism, gene set or gene; background evidence is generic similarity.",
    lists: "Every row of each evidence category. Order by specificity (share x IDF) or by share, filter by name, or download as TSV. Tabs overlap, so shares are not added across tabs."
  };
  var GHELP = { "Specific channel": "Specific channel: the part of the shared walk whose two edges are both specific-channel edges (shared mechanism evidence) in the released training graph.", "Both channels": "Both channels: the part of the shared walk where an edge is in both channels, or the two edges are in different channels.", "Broad similarity": HELP.broad, "Phenotype, cell or tissue": HELP.pheno, "Pathway": HELP.pathway, "Mechanism node": HELP.mech, "Literature mechanism": HELP.lit, "Named gene set": HELP.named, "GO process": HELP.go };
  function qm(text) { return text ? ' <span class="pv-q" tabindex="0" role="img" aria-label="' + esc(text) + '" data-tip="' + esc(text) + '">?</span>' : ""; }
  function lineWidth(share, maxShare) {
    if (!(share > 0) || !(maxShare > 0)) { return 1; }
    return Math.round((1 + 7 * Math.sqrt(share / maxShare)) * 10) / 10;
  }
  /* a leading item: colour = evidence type, not clickable (the ranked lists below carry the links) */
  function setSub(x) {
    var s = x && x.set; if (!s || !s.n) { return ""; }
    /* a member that does not share the row counts as a true zero, so it reads 0% and not the "<0.1" of a tiny share */
    var p0 = function (v) { return v === 0 ? "0%" : pct(v); };
    var sp = s.median_share == null ? "" : " · median " + p0(s.median_share) + ", range " + p0(s.min_share) + "–" + p0(s.max_share);
    return '<span class="pv-set' + (s.below_support ? " pv-weak" : "") + '" title="' + esc("Shared by " + s.k + " of the " + s.n +
      " selected diseases that have a usable trace. The share column is the mean over all " + s.n + ", counting a disease that does not share the item as zero" +
      (s.below_support ? "; it is below the support floor, so the row is sorted last." : ".")) + '">shared by <b>' + s.k + "</b> of " + s.n + sp +
      (s.below_support ? " · below the support floor" : "") + "</span>";
  }
  function setChip(x) {
    var s = x && x.set; return s && s.n ? ' <span class="pv-kn" title="' + esc("Shared by " + s.k + " of the " + s.n + " selected diseases") + '">' + s.k + "/" + s.n + "</span>" : "";
  }
  function chipHtml(x) {
    return '<span class="pv-chip" style="border-color:' + esc(x.color || "#999") + '" title="' + esc((x.label || x.short) + (x.type ? " · " + x.type : "") + " · " + pct(x.share) + " of the shared walk mass") + '"><i class="pv-n">' + x.rank + "</i> " + esc(x.short) +
      (x.infectious ? ' <span class="tag inf">infectious</span>' : "") + setChip(x) + ' <span class="pv-sh">' + pct(x.share) + "</span></span>";
  }
  /* the left box is the source disease, the right box the target; each line is a top specific link between them, as thick as its share */
  var HUB_TIP = "Hub disease: its number of neighbours is in the top 1% of all diseases. Almost every pair shares it, so it says little about one pair.";
  function hubSpan(r) { return ' <span class="tag hub" title="' + esc((r && r.hub_tip) || HUB_TIP) + '">hub</span>'; }
  function hubTag(r, isHub) { return isHub ? hubSpan(r) : ""; }
  function hubNote(r) {
    var n = r.n_hubs_dropped || 0;
    return n ? '<p class="pv-hubnote">' + esc(n) + " hub disease" + (n === 1 ? "" : "s") + " (linked to a very large number of other diseases) left out of the neighbour list: hubs carry annotations like these into many places, so they say little about why this pair is close. The Broad similarity tab still lists them, flagged.</p>" : "";
  }
  function diagramHtml(r) {
    setEnds(r);
    var L = r.links || [], mx = 0; L.forEach(function (x) { if (x.share > mx) { mx = x.share; } });
    var rows = L.map(function (x) {
      var w = lineWidth(x.share, mx), ln = '<span class="pv-ln" style="height:' + w + "px;background:" + esc(x.color) + '"></span>';
      return '<div class="pv-row">' + ln + chipHtml(x).replace('class="pv-chip"', 'class="pv-chip pv-link"').replace("</span></span>", "</span><span class=\"pv-ty\">" + esc(x.group || x.type || "") + "</span></span>") + ln + "</div>";
    }).join("");
    return '<div class="pv-dia"><div class="pv-end pv-a' + (isSet(r) ? " pv-aset" : "") + '" title="' + esc(endTipA(r)) + '">' + (isSet(r) && selBoxHtml(r.members) ? selBoxHtml(r.members) : esc(name(r.a))) + hubTag(r, r.hub_a) + '</div><div class="pv-mid">' + (rows || '<p class="muted">' + (isSet(r) ? "No link is shared by the selection." : "No pair-specific link.") + "</p>") + '</div><div class="pv-end pv-b" title="' + esc(name(r.b)) + '">' + esc(name(r.b)) + hubTag(r, r.hub_b) + "</div>" + hubNote(r) + "</div>";
  }
  function headlineHtml(r) {
    var H = r.headline || {};
    function line(t, list) { return list && list.length ? '<div class="pv-line"><b>' + t + "</b>" + list.map(chipHtml).join("") + "</div>" : ""; }
    return diagramHtml(r) + line("Leading genes", H.genes) + line("Leading shared neighbour diseases", H.neighbours);
  }
  function compositionHtml(r) {
    var C = r.composition || [], tot = C.reduce(function (s, c) { return s + c.share; }, 0) || 1;
    var fg = C.filter(function (c) { return !c.background; }).reduce(function (s, c) { return s + c.share; }, 0);
    var bgList = C.filter(function (c) { return c.background; });
    return '<div class="pv-stack" role="img" aria-label="Share of the walk mass by evidence type">' + C.map(function (c) {
      return '<span class="pv-seg' + (c.background ? " pv-bgseg" : "") + '" style="flex:' + (c.share / tot) + ";background:" + esc(c.color) + '" title="' + esc(c.group + ": " + pct(c.share)) + '"></span>'; }).join("") + "</div>" +
      '<ul class="pv-leg">' + C.map(function (c) {
        var inner = '<i style="background:' + esc(c.color) + '"></i>' + esc(c.group) + qm(GHELP[c.group]) + " <b>" + pct(c.share) + "</b>" + (c.background ? ' <span class="pv-bgtag" title="Generic similarity of the diseases\' features, not a named pathway, gene or term">background (least specific evidence)</span>' : "");
        return '<li class="' + (c.background ? "pv-bgli" : "") + '">' + inner + "</li>";
      }).join("") + "</ul>" +
      '<p class="meta">Specific evidence (pathways, mechanisms, gene sets, GO processes, rare genes) carries <b>' + pct(fg / tot) + "</b> of the shared walk mass" +
      (bgList.length ? "; " + bgList.map(function (c) { return esc(c.group.toLowerCase()) + " " + pct(c.share / tot); }).join(" and ") + " are background similarity." : ".") + "</p>";
  }
  function tabsHtml(r, st) {
    var act = activeKey(r, st), seenBg = false;
    return cats(r).map(function (c) {
      var pre = "";
      if (c.background && !seenBg) { seenBg = true; pre = '<span class="pv-tabsep">background (least specific evidence)' + qm(HELP.bg) + "</span>"; }
      return pre + '<button type="button" role="tab" class="pv-tab' + (c.key === act ? " on" : "") + (c.background ? " pv-tabbg" : "") + '" data-tab="' + esc(c.key) + '" aria-selected="' + (c.key === act) + '">' + esc(c.title) + ' <span class="pv-cnt">' + c.n + "</span>" + qm(HELP[c.key]) + "</button>";
    }).join("");
  }
  function actionHtml(c, x) {
    if (x.link) { return '<button type="button" class="pv-act2 pv-lk" data-kind="' + esc(x.link.kind) + '" data-id="' + esc(x.link.id) + '" data-label="' + esc(x.short) + '" title="List the atlas diseases linked to this ' + esc(x.link.kind) + '">diseases ›</button>'; }
    if (c.key === "nb" || c.key === "broad") { return '<button type="button" class="pv-act2 pv-nbm" data-id="' + esc(x.id) + '" data-hover-id="' + esc(x.id) + '" title="Show the two diseases and this neighbour on the map">map ›</button>'; }
    return "";
  }
  function rowHtml(c, x, mx, r) {
    var sub = c.key === "broad"
      ? (esc(pct(x.broad_a)) + " of the edge to " + esc(name(r.a)) + " and " + esc(pct(x.broad_b)) + " of the edge to " + esc(name(r.b)) + " is broad-channel similarity" + (x.hub ? hubSpan(r) : ""))
      : c.key === "nb"
      ? ((x.via_a && x.via_a.length ? "from " + esc(name(r.a)) + ": " + x.via_a.map(esc).join("; ") : "") + (x.via_b && x.via_b.length ? (x.via_a && x.via_a.length ? " · " : "") + "from " + esc(name(r.b)) + ": " + x.via_b.map(esc).join("; ") : ""))
      : esc(x.type || "");
    var ss = setSub(x); if (ss) { sub = sub ? sub + " · " + ss : ss; }
    return '<tr class="pv-tr"' + ((c.key === "nb" || c.key === "broad") && x.id ? ' data-hover-id="' + esc(x.id) + '"' : "") + '><td class="pv-rk">' + x.rank + '</td><td class="pv-nm"><span class="pv-nmt" title="' + esc(x.label || x.short) + '">' + esc(x.short) + "</span>" + (x.infectious ? ' <span class="tag inf">infectious</span>' : "") +
      (sub ? '<div class="pv-sub">' + sub + "</div>" : "") + '</td><td class="pv-shc"><span class="pv-bt"><span class="pv-bf" style="width:' + barWidth(x.share, mx) + '%"></span></span><span class="pv-pc">' + pct(x.share) + "</span></td>" +
      '<td class="pv-num" title="Diseases in the atlas that carry this item">' + (x.n_diseases == null ? "–" : Math.round(x.n_diseases)) + '</td><td class="pv-num" title="Specificity (IDF): higher means the item is carried by fewer diseases">' + (x.idf == null ? "–" : Number(x.idf).toFixed(1)) +
      '</td><td class="pv-ac">' + actionHtml(c, x) + "</td></tr>";
  }
  function tableHtml(r, st) {
    var c = catOf(r, activeKey(r, st)); if (!c) { return '<p class="muted">No evidence in this category.</p>'; }
    var rows = visibleRows(c, st && st.sort, st && st.q), mx = (c.rows_share && c.rows_share[0] ? c.rows_share[0].share : (c.rows[0] || {}).share) || 0;
    var note = c.key === "broad" ? '<p class="pv-bgnote">Broad similarity is the part of the shared walk that runs over generic feature edges (GO, HPA, HPO, Pfam) and is not tied to a named pathway, gene or term. Each row is a neighbour disease that carries some of it; the line under the name gives the broad-channel fraction of its edge to each of the two diseases. It is background evidence: it says the diseases look alike, not why.</p>' : c.background ? '<p class="pv-bgnote">Phenotype, cell and tissue terms are the least specific evidence: they mostly restate that two diseases affect similar organs or cell types. They are ranked by the same rule and kept here as background.</p>' : "";
    var count = "Showing " + rows.length + (st && st.q ? " matching" : "") + " of " + c.n + " in this category, " + (st && st.sort === "share" ? "by share of the shared walk mass" : "in specificity order") +
      (c.share != null ? ". The whole category carries " + pct(c.share) + " of the shared walk mass" : "") + ".";
    var th = '<thead><tr><th>#</th><th>' + (c.key === "nb" ? "Neighbour disease" : c.key === "gene" ? "Gene" : "Item") + '</th><th>Share of the shared walk mass</th><th title="Diseases in the atlas that carry this item">Diseases</th><th title="Specificity (IDF): higher means the item is carried by fewer diseases">Specificity</th><th></th></tr></thead>';
    return note + '<div class="pv-scroll' + (c.background ? " pv-bgtbl" : "") + '" tabindex="0" aria-label="' + esc(c.title) + '"><table class="pv-tb">' + th + "<tbody>" +
      (rows.length ? rows.map(function (x) { return rowHtml(c, x, mx, r); }).join("") : '<tr><td colspan="6" class="muted">Nothing matches the filter.</td></tr>') + "</tbody></table></div>" + '<p class="meta pv-count">' + esc(count) + "</p>";
  }
  function controlsHtml(r, st) {
    return '<label class="pv-ctl">Order <select id="pv-sort"><option value="spec"' + (st.sort !== "share" ? " selected" : "") + '>Specificity (share x IDF)</option><option value="share"' + (st.sort === "share" ? " selected" : "") + '>Share of walk mass</option></select></label>' +
      '<label class="pv-ctl">Filter <input type="search" id="pv-q" placeholder="name contains…" value="' + esc(st.q || "") + '" autocomplete="off"></label>' +
      '<span class="pv-ctl pv-dl"><button type="button" class="gd-btn ghost" id="pv-dl1">Download this list (TSV)</button><button type="button" class="gd-btn ghost" id="pv-dla">Download all lists (TSV)</button></span>';
  }
  function fmtN(n) { return Number(n).toLocaleString("en-US"); }
  /* v4.14.0: similarity score and rank at the top of the window (the numbers of the Top-K table) */
  function simHtml(r) {
    var s = r && r.similarity; if (!s || s.probability == null) { return ""; }
    var p = Number(s.probability), sd = Number(s.probability_sd), nm = name(r.a), nb = name(r.b);
    var tip = "Similarity score: the cosine of the embeddings of " + nb + " and " + nm + ", averaged over the 5 model seeds (SD " + sd.toFixed(3) +
      "; mean cosine " + Number(s.cosine_mean).toFixed(3) + "). Rank 1 is the closest of " + fmtN(s.n_candidates) + " other diseases; it is the row number in the Top-K table, " +
      "ranked by " + (s.by || "probability") + ". The reverse rank is the position of " + nm + " in the neighbour list of " + nb + ". Display only.";
    return '<p class="pv-sim" id="pv-sim"><span class="pv-sim-k">Similarity score' + qm(tip) + '</span> <b>' + p.toFixed(3) + '</b>' +
      '<span class="pv-sim-sep">·</span>rank <b>' + fmtN(s.rank_ab) + '</b> of ' + fmtN(s.n_candidates) + ' among ' + esc(nm) + "'s neighbours" +
      '<span class="pv-sim-sep">·</span>rank <b>' + fmtN(s.rank_ba) + '</b> among ' + esc(nb) + "'s</p>";
  }
  function setHeadHtml(r) {
    var pw = r.pairwise || {}, coh = r.coherence || {};
    if (coh.mean_pairwise == null) { return ""; }
    var tip = "Mean similarity score (5-seed mean cosine) over the " + (pw.n || 0) + " pairs of selected diseases (range " +
      Number(pw.min).toFixed(3) + "–" + Number(pw.max).toFixed(3) + "). A set above " + Number((coh.thresholds || {}).coherent).toFixed(2) +
      " is called coherent (the 99th percentile of random atlas pairs), below " + Number((coh.thresholds || {}).heterogeneous).toFixed(2) + " heterogeneous. Display only.";
    return '<p class="pv-sim" id="pv-sim"><span class="pv-sim-k">Members close to each other' + qm(tip) + '</span> <b>' +
      Number(coh.mean_pairwise).toFixed(3) + '</b><span class="pv-sim-sep">·</span>' + esc(coh.label || "") +
      (pw.n ? '<span class="pv-sim-sep">·</span>' + esc(pw.n + " member pair" + (pw.n === 1 ? "" : "s") + ", " + Number(pw.min).toFixed(3) + "–" + Number(pw.max).toFixed(3)) : "") + "</p>";
  }
  function setSumHtml(r) {
    var cov = r.coverage || {}, used = cov.n_traced == null ? cov.n_with_genes : cov.n_traced;
    return '<p class="pv-sum"><b>' + esc(r.n_items) + "</b> shared items, <b>" + esc(r.n_genes) + "</b> genes and <b>" + esc(r.n_shared_neighbours) +
      "</b> shared neighbour diseases between the <b>" + esc(used) + "</b> selected diseases with a usable trace and " + esc(name(r.b)) +
      ". Every row is the mean over those diseases, with one that does not share the item counted as zero; <i>shared by k of n</i> says how many of them carry it." +
      " Open a tab to read every row of that kind.</p>";
  }
  /* v4.15.2: one confidence label with the five numbers behind it, the coverage list and, for a mixed set, the
     offer to split it. Shared with the set briefing, which passes the same confidence/coverage/coherence block. */
  var CONF_WORD = { high: "High confidence", medium: "Medium confidence", low: "Low confidence" };
  function confHtml(r, opts) {
    var c = r && r.confidence; if (!c) { return ""; }
    var nm = c.numbers || {}, cov = (r && r.coverage) || {}, coh = (r && r.coherence) || {}, t = [];
    if (nm.support_top != null) { t.push("the top " + (nm.n_top || 0) + " rows are shared by " + pct(nm.support_top) + " of the members on average (high at or above " + pct((c.rules || {}).support_high) + ", low below " + pct((c.rules || {}).support_low) + ")"); }
    if (nm.loo_stability != null) { t.push("leave-one-out stability " + Number(nm.loo_stability).toFixed(2) + ": " + nm.loo_min_overlap + " of those rows survive dropping any one member"); }
    if (nm.spread_top != null) { t.push("median spread of their shares " + Number(nm.spread_top).toFixed(2) + " (coefficient of variation over the members that share the row)"); }
    if (nm.coherence != null) { t.push("the members are " + esc(nm.coherence_label || "") + " at " + Number(nm.coherence).toFixed(2) + " mean pairwise similarity score"); }
    if (nm.coverage != null) { t.push(pct(nm.coverage) + " of the selected diseases are usable" + (cov.n_with_genes == null ? "" : " (gene links recorded)")); }
    var miss = cov.no_trace || cov.no_genes || [], used = cov.n_traced == null ? cov.n_with_genes : cov.n_traced;
    var missHtml = miss.length && !(opts && opts.noLeftOut) ? '<p class="pv-cov">Left out: ' + miss.map(function (x) {
      return '<span title="' + esc(x.reason || "no usable evidence") + '">' + esc(name(x) || x.id) + "</span>"; }).join(", ") +
      " — " + esc(miss.length === 1 ? "this disease has" : "these diseases have") + " no usable evidence of this kind, so " + esc(String(used)) + " of " + esc(String(cov.n_selected)) + " were used.</p>" : "";
    var split = coh.heterogeneous ? '<p class="pv-split"><b>Mixed selection.</b> ' + esc(coh.text || "") +
      ' <button type="button" class="pv-splitb" data-ids="' + esc(setNames(r).length ? ((r.members || []).map(function (m) { return m.disease_id; }).join(",")) : "") + '">Split the selection</button></p>' : "";
    return '<section class="pv-sec pv-conf pv-conf-' + esc(c.label || "") + '"><h3>' + esc(CONF_WORD[c.label] || "Confidence") +
      qm("How much of this view would survive a different selection. " + t.join("; ") + ". Fixed thresholds, display only — not a model score.") + "</h3>" +
      (c.reasons && c.reasons.length ? '<p class="meta">Because ' + c.reasons.map(esc).join("; ") + ".</p>" : "") +
      '<ul class="pv-confn">' + t.map(function (x) { return "<li>" + x + "</li>"; }).join("") + "</ul>" + missHtml + split + "</section>";
  }
  /* ---- v4.15.6: the selection-only view ("Why" on the selection card). No target disease: what the selected diseases have in
     common (genes, pathways and processes shared by k of the n, from /api/guide/briefing_set) and how close they are to each
     other (every member pair with its score and rank, from /api/guide/set_pairs). Display only. ---- */
  function num3(x) { return x == null || x === "" || !isFinite(Number(x)) ? "–" : Number(x).toFixed(3); }
  function int0(x) { return x == null || x === "" || !isFinite(Number(x)) ? "–" : fmtN(x); }
  function knHtml(x) {
    var k = Number(x && x.k), n = Number(x && x.n); if (!isFinite(k) || !isFinite(n) || !(n > 0)) { return ""; }
    var who = (x.member_labels || []).filter(Boolean);
    return ' <span class="pv-kn" title="' + esc("Shared by " + k + " of the " + n + " selected diseases" + (who.length ? ": " + who.join("; ") : "") +
      (x.below_support ? ". Below the support floor, so the row is sorted last." : ".")) + '">' + k + "/" + n + "</span>";
  }
  function evRowHtml(label, sub, x) {
    var who = (x.member_labels || []).filter(Boolean);
    return '<li class="pv-evr' + (x.below_support ? " pv-weak" : "") + '"' + (who.length ? ' title="' + esc("Shared by: " + who.join("; ")) + '"' : "") + ">" +
      '<span class="pv-evl">' + esc(label) + "</span>" + (sub ? ' <span class="pv-evs">' + esc(sub) + "</span>" : "") + knHtml(x) + "</li>";
  }
  function evSecHtml(title, tip, rows) {
    return '<section class="pv-sec pv-evsec"><h3>' + esc(title) + qm(tip) + "</h3>" +
      (rows.length ? '<ul class="pv-evl-list">' + rows.join("") + "</ul>" : '<p class="muted">Nothing recorded for the selected diseases.</p>') + "</section>";
  }
  function sharedHtml(sel) {
    if (!sel) { return '<p class="muted">The shared evidence could not be loaded.</p>'; }
    var n = sel.n_members, g = (sel.genes || []).map(function (x) { return evRowHtml(x.symbol || "unnamed gene", x.name || "", x); }),
      sub = function (x) { return x && x.genes && x.genes.length ? x.genes.join(", ") : ""; },
      pw = (sel.pathways || []).map(function (x) { return evRowHtml(x.name || x.id, sub(x), x); }),
      pr = (sel.processes || []).map(function (x) { return evRowHtml(x.name || x.id, sub(x), x); });
    return '<p class="pv-sum">Evidence the selected diseases have in common. Every row says how many of the <b>' + esc(n) + "</b> selected diseases carry it (<i>k/n</i>); " +
      "hover a row to see which ones. A disease that lacks the item counts as zero, so a row they all share ranks above a row only one carries; rows below the support floor come last.</p>" +
      evSecHtml("Genes", "Genes linked to the selected diseases, ranked by how many of them record the gene and how well supported the link is.", g) +
      evSecHtml("Pathways", "Reactome pathways over-represented in the pooled genes of the selected diseases; k/n counts the diseases with a gene in the pathway.", pw) +
      evSecHtml("Biological processes", "GO processes over-represented in the pooled genes of the selected diseases; k/n counts the diseases with a gene in the process.", pr);
  }
  function pairsHtml(P) {
    if (!P) { return '<p class="muted">The pairwise similarity could not be loaded.</p>'; }
    var rows = P.pairs || [];
    if (!rows.length) { return '<p class="muted">' + esc(P.reason || "No pair score is available for this selection.") + "</p>"; }
    var mm = (P.member_means || []).filter(function (m) { return m.mean_probability != null; }), low = mm.length > 2 ? mm.slice().sort(function (a, b) { return a.mean_probability - b.mean_probability; })[0] : null;
    return '<table class="pv-tbl pv-pairs"><thead><tr><th>Pair</th><th>Similarity score' + qm("Cosine of the two disease embeddings, averaged over the 5 model seeds (the score of the Top-K table). Display only.") +
      "</th><th>Rank" + qm("Row number of the second disease in the Top-K list of the first, and of the first in the list of the second; rank 1 is the closest of all other diseases.") + "</th><th></th></tr></thead><tbody>" +
      rows.map(function (p) {
        return "<tr><td>" + esc(p.a_label || p.a) + " – " + esc(p.b_label || p.b) + "</td><td>" + num3(p.probability) + (p.probability_sd == null ? "" : ' <span class="pv-evs">±' + num3(p.probability_sd) + "</span>") + "</td><td>" +
          int0(p.rank_ab) + " / " + int0(p.rank_ba) + ' <span class="pv-evs">of ' + int0(p.n_candidates) + '</span></td><td><button type="button" class="pv-pairb gd-btn ghost" data-a="' + esc(p.a) + '" data-b="' + esc(p.b) +
          '" data-al="' + esc(p.a_label || "") + '" data-bl="' + esc(p.b_label || "") + '" title="Open the pair explorer: the evidence these two share">Why</button></td></tr>';
      }).join("") + "</tbody></table>" +
      (low ? '<p class="meta">The member least close to the others is <b>' + esc(low.label || low.disease_id) + "</b> (mean score " + num3(low.mean_probability) + " over its " + esc(low.n_pairs) + " pairs).</p>" : "");
  }
  function leftOutHtml(sel, P) {
    var out = [], cov = (sel && sel.coverage) || {};
    (cov.no_genes || []).forEach(function (x) { out.push([name(x) || x.disease_id, "no gene links are recorded, so it adds nothing to the shared genes, pathways and processes"]); });
    ((sel && sel.unknown) || []).concat((P && P.unknown) || []).filter(function (x, i, a) { return a.indexOf(x) === i; }).forEach(function (x) { out.push([x, "not found in this release"]); });
    ((sel && sel.capped) || []).forEach(function (x) { out.push([x, "beyond the limit of " + (sel.cap || 12) + " diseases per selection"]); });
    ((P && P.failed_pairs) || []).forEach(function (x) { out.push([(x.a_label || x.a) + " – " + (x.b_label || x.b), "the pair score could not be computed"]); });
    return '<section class="pv-sec"><h3>Left out</h3>' + (out.length ? '<ul class="pv-out">' + out.map(function (o) { return "<li><b>" + esc(o[0]) + "</b> — " + esc(o[1]) + ".</li>"; }).join("") + "</ul>"
      : '<p class="muted">No selected disease was left out.</p>') + "</section>";
  }
  function radarHtml(P, members) {
    if (!P || typeof window === "undefined" || !window.DisAtlasRadar || (members || []).length < 3) { return ""; }
    var s = window.DisAtlasRadar.svg(P, members); if (!s) { return ""; }
    var big = members.length > 5, tip = "Each point is " + (big ? "one selected disease and shows its mean over its pairs" : "a pair of the selected diseases") +
      "; its distance from the centre is the percentile of the cosine similarity of the " + (big ? "pairs" : "pair") + " among all " + Number(P.cos_universe || 0).toLocaleString("en-US") +
      " disease pairs in the atlas. The scale is the same for every selection: the centre is 0 and the rim 100, with rings at 25, 50, 75 and 100; the background is green from 90 to 100, yellow from 70 to 90 and red below 70. The cosine is the mean over the five model runs. The closest comes first, at the top, and the rest follow clockwise. Display only, not a model score.";
    return '<section class="pv-radar"><h3>Where the ' + (big ? "diseases" : "pairs") + " sit among all disease pairs" + qm(tip) + "</h3>" + s +
      '<p class="meta">Percentile of the cosine similarity among all disease pairs, on a fixed scale (0 at the centre, 100 at the rim).</p>' +
      '<p class="pv-rd-leg"><span><i class="pv-rd-g"></i>90 to 100</span><span><i class="pv-rd-y"></i>70 to 90</span><span><i class="pv-rd-r"></i>below 70</span></p></section>';
  }
  function selectionHtml(sel, P, errs) {
    var members = (sel && sel.members && sel.members.length) ? sel.members : ((P && P.members) || []), h = [];
    h.push('<div class="pv-top"><div class="pv-topl">');
    h.push('<div class="pv-dia pv-seldia"><div class="pv-end pv-a pv-aset" title="' + esc(members.length + " selected diseases: " + members.map(name).join("; ")) + '">' + (selBoxHtml(members) || esc(members.length + " selected diseases")) + "</div></div>");
    var coh = (P && P.coherence) || (sel && sel.coherence) || {}, pw = (P && P.pairwise) || (sel && sel.pairwise) || {};
    if (coh.mean_pairwise != null && pw.min != null && pw.max != null && coh.thresholds) { h.push(setHeadHtml({ pairwise: pw, coherence: coh })); }
    else if (coh.text) { h.push('<p class="pv-sim">' + esc(coh.text) + "</p>"); }
    h.push("</div>" + radarHtml(P, members) + "</div>");
    if (sel && sel.available === false) { h.push('<p class="muted">' + esc(sel.reason || "The shared evidence is not available for this selection.") + "</p>"); }
    else {
      if (sel && sel.confidence) { h.push(confHtml(Object.assign({}, sel, { members: members }), { noLeftOut: true })); }
      h.push(sharedHtml(sel));
    }
    h.push('<section class="pv-sec"><h3>How close the selected diseases are to each other' + qm("Every pair of selected diseases with its similarity score and rank, closest first. Open a pair to read the evidence those two share, including phenotypes and literature mechanisms.") + "</h3>" + pairsHtml(P) + "</section>");
    h.push(leftOutHtml(sel, P));
    (errs || []).forEach(function (e) { h.push('<p class="error">' + esc(e) + "</p>"); });
    h.push('<p class="meta">This view explains the selection on its own, with no outside disease. Phenotype and literature-mechanism evidence needs two diseases; open a pair above to see it. It does not change a score.</p>');
    return h.join("");
  }
  function bodyHtml(r, st, radar) {
    setEnds(r);
    var inner = bodyInner(r, st);
    if (!(isSet(r) && radar)) { return (isSet(r) ? setHeadHtml(r) : simHtml(r)) + inner; }
    // v4.15.18: the count of shared items and the confidence panel sit at the left of the radar; the rest follows below. When the inner
    // body does not start with them (no evidence to show), the window has no radar.
    var lead = setSumHtml(r) + confHtml(r);
    if (inner.indexOf(lead) !== 0) { return setHeadHtml(r) + inner; }
    return '<div class="pv-top"><div class="pv-topl">' + setHeadHtml(r) + lead + "</div>" + radar + "</div>" + inner.slice(lead.length);
  }
  function bodyInner(r, st) {
    st = st || { sort: "spec", q: "" }; setEnds(r);
    if (!r.available) { return '<p class="muted">' + esc(r.reason || "The explanation is not available for this " + (isSet(r) ? "selection" : "pair") + ".") + "</p>" + (isSet(r) ? confHtml(r) : ""); }
    if (!r.has_evidence) { return '<p class="muted">No shared evidence is left to show for this ' + (isSet(r) ? "selection" : "pair") + ' after the display rules.</p>'; }
    return (isSet(r) ? setSumHtml(r) + confHtml(r)
      : '<p class="pv-sum"><b>' + esc(r.n_items) + "</b> shared items, <b>" + esc(r.n_genes) + "</b> genes and <b>" + esc(r.n_shared_neighbours) + "</b> shared neighbour diseases between " + esc(name(r.a)) + " and " + esc(name(r.b)) +
      ". Open a tab to read every row of that kind.</p>") + (r.note ? '<p class="meta pv-note">' + esc(r.note) + "</p>" : "") +
      '<section class="pv-sec"><h3>Top specific links' + qm(HELP.links) + '</h3><p class="meta">The strongest shared pathways, mechanisms and gene sets, colour-coded by evidence type; the line thickness is the share of the shared walk mass.</p>' + headlineHtml(r) + "</section>" +
      '<section class="pv-sec"><h3>What kind of evidence' + qm(HELP.kinds) + '</h3>' + compositionHtml(r) + "</section>" +
      '<section class="pv-sec pv-ex"><h3>Ranked lists' + qm(HELP.lists) + '</h3><div class="pv-tabs" id="pv-tabs" role="tablist">' + tabsHtml(r, st) + '</div><div class="pv-ctls" id="pv-ctls">' + controlsHtml(r, st) + '</div><div id="pv-tbl">' + tableHtml(r, st) + "</div>" +
      '<p class="meta">Tabs overlap: a gene set, its pathways and its genes describe the same walk mass, so shares are not added across tabs.</p></section>' +
      '<details class="pv-crit"><summary>How this view was built (criteria)</summary><ul>' + (r.criteria || []).map(function (c) { return "<li>" + esc(c) + "</li>"; }).join("") +
      "</ul><p class=\"meta\">" + (r.n_hubs_dropped ? r.n_hubs_dropped + " hub disease" + (r.n_hubs_dropped === 1 ? "" : "s") + " left out of the neighbour list" + (r.n_merged ? "; " : ".") : "") + (r.n_merged ? r.n_merged + " Orphanet node" + (r.n_merged === 1 ? "" : "s") + " merged into the equivalent MONDO node." : "") +
      " Release " + esc(r.release || "") + ". This view explains the " + (isSet(r) ? "selection against " + esc(name(r.b)) : "pair") + "; it does not change a score.</p></details>";
  }
  var api = { selectionHtml: selectionHtml, selBoxHtml: selBoxHtml, pairsHtml: pairsHtml, sharedHtml: sharedHtml, leftOutHtml: leftOutHtml, simHtml: simHtml, isSet: isSet, setEnds: setEnds, setSub: setSub, setHeadHtml: setHeadHtml, setSumHtml: setSumHtml, confHtml: confHtml, bodyInner: bodyInner, esc: esc, pct: pct, barWidth: barWidth, bodyHtml: bodyHtml, tableHtml: tableHtml, tabsHtml: tabsHtml, headlineHtml: headlineHtml, hubNote: hubNote, hubTag: hubTag, qm: qm, diagramHtml: diagramHtml, lineWidth: lineWidth, compositionHtml: compositionHtml, visibleRows: visibleRows, tsv: tsv, activeKey: activeKey };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  if (typeof document === "undefined") { return; }

  var host = null, pill = null, seq = 0, lastFocus = null, cur = null, st = { sort: "spec", q: "", tab: null }, A = null, B = null, MEM = [], BACK = null, SELORD = [];
  function mapIds() { return (MEM.length ? MEM.map(function (m) { return m.disease_id; }) : [A.disease_id]).concat(B ? [B.disease_id] : []).join(","); }
  function ensure() {
    if (host) { return host; }
    host = document.createElement("div"); host.id = "pair-view"; host.className = "pv-back"; host.hidden = true;
    host.innerHTML = '<div class="pv-card" role="dialog" aria-modal="true" aria-labelledby="pv-title"><div class="pv-head"><h2 id="pv-title" class="inline"></h2>' +
      '<span class="pv-act"><button type="button" class="gd-btn ghost" id="pv-map">Show both on the map</button><button type="button" class="pv-x" id="pv-close" aria-label="Close">×</button></span></div><div id="pv-body" class="pv-body"></div></div>';
    document.body.appendChild(host);
    host.addEventListener("mousedown", function (e) { if (e.target === host) { close(); } });
    document.getElementById("pv-close").onclick = close;
    /* v4.13.7: while this window is open it owns Esc: the capture listener on window runs before every page handler (deselect, clear all, mode switch) and stops the event, so Esc closes only this window */
    window.addEventListener("keydown", function (e) { if (e.key === "Escape" && !host.hidden) { e.stopImmediatePropagation(); e.preventDefault(); close(); } }, true);
    var body = document.getElementById("pv-body");
    body.addEventListener("click", function (e) {
      var t = e.target.closest ? e.target.closest("[data-tab],.pv-lk,.pv-nbm,.pv-splitb,.pv-pairb,.pv-backsel,#pv-dl1,#pv-dla") : null; if (!t || !cur) { return; }
      if (t.id === "pv-dl1") { download(cats(cur).filter(function (c) { return c.key === activeKey(cur, st); }), "list"); return; }
      if (t.id === "pv-dla") { download(cats(cur), "all"); return; }
      if (t.classList.contains("pv-lk")) { minimise(function () { window.dispatchEvent(new CustomEvent("disatlas:guide-pick", { detail: { kind: t.dataset.kind, id: t.dataset.id, label: t.dataset.label } })); }); return; }
      if (t.classList.contains("pv-nbm")) { minimise(function () { if (window.DisAtlasMapLinks) { window.DisAtlasMapLinks.run("map:select/" + mapIds() + "," + t.dataset.id, "pair"); } }); return; }
      /* v4.15.6: a member pair of the selection view opens the pair explorer, which offers the way back */
      if (t.classList.contains("pv-pairb")) { open({ disease_id: t.dataset.a, label: t.dataset.al }, { disease_id: t.dataset.b, label: t.dataset.bl }, { back: SELORD.slice() }); return; }
      if (t.classList.contains("pv-backsel")) { if (BACK) { openSelectionWhy(BACK); } return; }
      /* v4.15.2: a mixed selection can be split: the page keeps the members and the user re-picks (handled in app.js) */
      if (t.classList.contains("pv-splitb")) { var ids = t.dataset.ids || ""; close(); window.dispatchEvent(new CustomEvent("disatlas:set-split", { detail: { ids: ids.split(",").filter(Boolean), target: B && B.disease_id } })); return; }
      if (t.dataset.tab) { st.tab = t.dataset.tab; st.q = ""; keepScroll(function () { refresh(true); }); if (t.focus) { try { t.focus({ preventScroll: true }); } catch (e2) { /* focus is cosmetic */ } } }
    });
    body.addEventListener("change", function (e) { if (e.target.id === "pv-sort") { st.sort = e.target.value; keepScroll(function () { refresh(false); }); } });
    body.addEventListener("input", function (e) { if (e.target.id === "pv-q") { st.q = e.target.value; refresh(false, true); } });
    return host;
  }
  /* re-rendering a list changes the height of the page: keep the reader where they are (the overlay is the scroller) */
  function keepScroll(fn) {
    var tb = document.getElementById("pv-tbl"), h = tb ? tb.offsetHeight : 0, top = host ? host.scrollTop : 0;
    if (tb && h) { tb.style.minHeight = h + "px"; }
    fn();
    if (host) { host.scrollTop = top; }
    if (tb) { setTimeout(function () { tb.style.minHeight = ""; if (host) { host.scrollTop = top; } }, 0); }
  }
  function refresh(withTabs, tableOnly) {
    if (!cur) { return; }
    var t = document.getElementById("pv-tbl"), tabs = document.getElementById("pv-tabs"), ctl = document.getElementById("pv-ctls");
    if (t) { t.innerHTML = tableHtml(cur, st); }
    if (withTabs) { if (tabs) { tabs.innerHTML = tabsHtml(cur, st); } if (ctl) { ctl.innerHTML = controlsHtml(cur, st); } }
  }
  function download(list, what) {
    if (!cur || !list.length) { return; }
    var blob = new Blob([tsv(cur, list, st.sort)], { type: "text/tab-separated-values" }), a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = (MEM.length ? "why_close_set_" : "why_close_") + String(A.disease_id).replace(/[^\w-]+/g, "_") + "_" + String(B ? B.disease_id : "selection").replace(/[^\w-]+/g, "_") + "_" + (what === "all" ? "all_lists" : list[0].key) + ".tsv";
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  }
  /* the panel steps aside so the map or the biology card can be read; a pill brings it back with its tab, order and filter */
  function minimise(then) {
    if (!host) { return; }
    host.hidden = true; document.body.classList.remove("pv-open");
    if (!pill) {
      pill = document.createElement("button"); pill.type = "button"; pill.className = "pv-pill";
      pill.onclick = function () { pill.hidden = true; host.hidden = false; document.body.classList.add("pv-open"); };
      document.body.appendChild(pill);
    }
    pill.textContent = B ? "Back to: why " + name(A) + " and " + name(B) + " are close" : "Back to: why the " + MEM.length + " selected diseases are close"; pill.hidden = false;
    if (then) { try { then(); } catch (e) { /* the panel stays reachable through the pill */ } }
  }
  function close() { if (host) { host.hidden = true; document.body.classList.remove("pv-open"); seq++; cur = null; if (pill) { pill.hidden = true; } if (lastFocus && lastFocus.focus) { try { lastFocus.focus(); } catch (e) {} } } }
  function backHtml() { return BACK ? '<p class="pv-backp"><button type="button" class="pv-backsel gd-btn ghost">‹ Back to the selected diseases</button></p>' : ""; }
  function mapBtn(txt) { var b = document.getElementById("pv-map"); if (b) { b.textContent = txt; } }
  function open(a, b, opts) {
    if (!a || !b) { return; }
    MEM = []; BACK = opts && opts.back && opts.back.length > 1 ? opts.back : null;
    A = { disease_id: a.disease_id || a.id, label: a.label }; B = { disease_id: b.disease_id || b.id, label: b.label };
    if (!A.disease_id || !B.disease_id) { return; }
    ensure(); lastFocus = document.activeElement; var my = ++seq; cur = null; st = { sort: "spec", q: "", tab: null }; if (pill) { pill.hidden = true; }
    document.getElementById("pv-title").textContent = "Why are " + (A.label || A.disease_id) + " and " + (B.label || B.disease_id) + " close?"; mapBtn("Show both on the map");
    var body = document.getElementById("pv-body"); body.innerHTML = backHtml() + '<p class="loading">tracing the shared evidence…</p>';
    host.hidden = false; document.body.classList.add("pv-open"); var card = host.querySelector ? host.querySelector(".pv-card") : null; if (card) { card.tabIndex = -1; try { card.focus({ preventScroll: true }); } catch (e3) { /* focus is cosmetic */ } }
    document.getElementById("pv-map").onclick = function () { minimise(function () { if (window.DisAtlasMapLinks) { window.DisAtlasMapLinks.run("map:select/" + mapIds(), "pair"); } }); };
    document.getElementById("pv-close").focus();
    var rel = window.DisAtlas && window.DisAtlas.release;
    var url = "/api/pair_figure?a=" + encodeURIComponent(A.disease_id) + "&b=" + encodeURIComponent(B.disease_id) + (rel ? "&release=" + encodeURIComponent(rel) : "");
    if (window.DisAtlasChatEvent) { try { window.DisAtlasChatEvent("pair_view", A.disease_id + " | " + B.disease_id); } catch (e) {} }
    fetch(url).then(function (res) { if (!res.ok) { throw new Error("HTTP " + res.status); } return res.json(); }).then(function (r) {
      if (my !== seq) { return; }
      cur = r; if (r.a && !A.label) { A.label = r.a.label; } if (r.b && !B.label) { B.label = r.b.label; }
      body.innerHTML = backHtml() + bodyHtml(r, st);
    }).catch(function (e) { if (my === seq) { body.innerHTML = '<p class="error">' + esc(e.message) + "</p>"; } });
  }
  /* v4.15.2: the same window for a SET of selected diseases against one target. One member other than the target
     is the pair question, so it falls back to open(); the window is otherwise identical, read from /api/set_figure. */
  function openSet(members, target, opts) {
    if (!target || !members || !members.length) { return; }
    var tid = target.disease_id || target.id;
    var mem = members.map(function (m) { return { disease_id: m.disease_id || m.id, label: m.label }; })
      .filter(function (m) { return m.disease_id && m.disease_id !== tid; });
    var seen = {}; mem = mem.filter(function (m) { return seen[m.disease_id] ? false : (seen[m.disease_id] = true); });
    if (mem.length < 2) { return mem.length === 1 ? open(mem[0], target) : undefined; }
    MEM = mem; BACK = null; mapBtn("Show both on the map");
    A = { disease_id: "set" + mem.length, label: mem.length + " selected diseases" }; B = { disease_id: tid, label: target.label };
    ensure(); lastFocus = document.activeElement; var my = ++seq; cur = null; st = { sort: "spec", q: "", tab: null }; if (pill) { pill.hidden = true; }
    document.getElementById("pv-title").textContent = "Why are the " + mem.length + " selected diseases close to " + (B.label || B.disease_id) + "?";
    var body = document.getElementById("pv-body"); body.innerHTML = '<p class="loading">tracing the shared evidence of ' + mem.length + " diseases…</p>";
    host.hidden = false; document.body.classList.add("pv-open"); var card = host.querySelector ? host.querySelector(".pv-card") : null; if (card) { card.tabIndex = -1; try { card.focus({ preventScroll: true }); } catch (e3) { /* focus is cosmetic */ } }
    document.getElementById("pv-map").onclick = function () { minimise(function () { if (window.DisAtlasMapLinks) { window.DisAtlasMapLinks.run("map:select/" + mapIds(), "pair"); } }); };
    document.getElementById("pv-close").focus();
    var rel = window.DisAtlas && window.DisAtlas.release;
    var url = "/api/set_figure?target=" + encodeURIComponent(B.disease_id) + "&members=" + encodeURIComponent(mapIds().split(",").slice(0, -1).join(",")) + (rel ? "&release=" + encodeURIComponent(rel) : "");
    if (window.DisAtlasChatEvent) { try { window.DisAtlasChatEvent("set_view", mem.length + " selected | " + B.disease_id); } catch (e) {} }
    var PP = null, ppDone = Promise.resolve();
    if (opts && opts.pairs) { ppDone = Promise.resolve().then(function () { return fetch("/api/guide/set_pairs?ids=" + encodeURIComponent(mapIds()) + (rel ? "&release=" + encodeURIComponent(rel) : "")); })
      .then(function (res) { return res.ok ? res.json() : null; }).then(function (j) { PP = j; }).catch(function () { PP = null; }); }
    var withPairs = function (h) {
      if (!(opts && opts.pairs)) { return h; }
      var sec = '<section class="pv-sec"><h3>How close the selected diseases are to each other' + qm("Every pair of selected diseases with its similarity score and rank, closest first. Open a pair to read the evidence those two share; a button there brings you back to this window.") + "</h3>" + pairsHtml(PP) + "</section>", k = h.indexOf('<section class="pv-sec"><h3>Top specific links'); if (k < 0) { k = h.indexOf('<details class="pv-crit">'); }
      return k < 0 ? h + sec : h.slice(0, k) + sec + h.slice(k);
    };
    fetch(url).then(function (res) { if (!res.ok) { throw new Error("HTTP " + res.status); } return res.json(); }).then(function (r) {
      if (my !== seq) { return; }
      return ppDone.then(function () { return r; });
    }).then(function (r) {
      if (!r || my !== seq) { return; }
      cur = r; if (r.target && !B.label) { B.label = r.target.label; }
      if (r.n_members && r.n_members !== mem.length) { A.label = r.n_members + " selected diseases"; document.getElementById("pv-title").textContent = "Why are the " + r.n_members + " selected diseases close to " + (B.label || B.disease_id) + "?"; }
      body.innerHTML = withPairs(bodyHtml(r, st, PP && PP.members ? radarHtml(PP, PP.members) : ""));
    }).catch(function (e) { if (my === seq) { body.innerHTML = '<p class="error">' + esc(e.message) + "</p>"; } });
  }

  /* v4.15.6: the selection-only window: no target, no picker. Two reads in parallel; if one fails the other is still shown. */
  function openSelection(members) {
    var seen = {}, mem = (members || []).filter(function (m) { if (!m || !m.disease_id || seen[m.disease_id]) { return false; } seen[m.disease_id] = true; return true; });
    if (mem.length < 2) { return; }
    MEM = mem; SELORD = mem.slice(); BACK = null; B = null; A = { disease_id: "set" + mem.length, label: mem.length + " selected diseases" };
    ensure(); lastFocus = document.activeElement; var my = ++seq; cur = null; st = { sort: "spec", q: "", tab: null }; if (pill) { pill.hidden = true; }
    document.getElementById("pv-title").textContent = "Why are the " + mem.length + " selected diseases close to each other?";
    var body = document.getElementById("pv-body"); body.innerHTML = '<p class="loading">collecting what the ' + mem.length + " selected diseases have in common…</p>";
    host.hidden = false; document.body.classList.add("pv-open"); var card = host.querySelector ? host.querySelector(".pv-card") : null; if (card) { card.tabIndex = -1; try { card.focus({ preventScroll: true }); } catch (e3) { /* focus is cosmetic */ } }
    mapBtn("Show the selected diseases on the map");
    document.getElementById("pv-map").onclick = function () { minimise(function () { if (window.DisAtlasMapLinks) { window.DisAtlasMapLinks.run("map:select/" + mapIds(), "pair"); } }); };
    document.getElementById("pv-close").focus();
    var rel = window.DisAtlas && window.DisAtlas.release, q = "ids=" + encodeURIComponent(mapIds()) + (rel ? "&release=" + encodeURIComponent(rel) : ""), errs = [];
    if (window.DisAtlasChatEvent) { try { window.DisAtlasChatEvent("selection_why", mem.length + " selected"); } catch (e) {} }
    var get = function (u, what) { return Promise.resolve().then(function () { return fetch(u); }).then(function (res) { if (!res.ok) { throw new Error("HTTP " + res.status); } return res.json(); }).catch(function (e) { errs.push(what + " could not be loaded (" + e.message + ")."); return null; }); };
    Promise.all([get("/api/guide/briefing_set?" + q, "The shared evidence"), get("/api/guide/set_pairs?" + q, "The pairwise similarity")]).then(function (rs) {
      if (my !== seq) { return; }
      cur = { kind: "selection_why", members: mem };
      body.innerHTML = rs[0] || rs[1] ? selectionHtml(rs[0], rs[1], errs) : '<p class="error">' + esc(errs.join(" ") || "Nothing could be loaded for this selection.") + "</p>";
    });
  }
  /* v4.15.8: the Why button on a selection (card and briefing heading) opens the Why close window. The first selected disease is the right box
     (the target); the others, in selection order, are the left box. Three or more diseases: the table of their pairs first (a Why button on each row, a
     way back from the pair), then the shared evidence. Two diseases is the plain pair window. */
  function openSelectionWhy(members) {
    var seen = {}, mem = (members || []).map(function (m) { return { disease_id: m && (m.disease_id || m.id), label: m && m.label }; })
      .filter(function (m) { return m.disease_id && !seen[m.disease_id] && (seen[m.disease_id] = true); });
    if (mem.length < 2) { return; }
    SELORD = mem.slice();
    if (mem.length === 2) { open(mem[1], mem[0]); } else { openSet(mem.slice(1), mem[0], { pairs: true }); }
  }
  window.DisAtlasPairView = Object.freeze({ open: open, openSet: openSet, openSelection: openSelection, openSelectionWhy: openSelectionWhy, confHtml: confHtml, close: close, isOpen: function () { return !!(host && !host.hidden); } });
})();
