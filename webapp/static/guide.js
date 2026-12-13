/* DisAtlas guide layer: (1) start from a gene, pathway or biological process, (2) a plain-language briefing card for the
   selected disease, (3) next-step chips. Uses window.DisAtlas, window.DisAtlasMap and the /api/guide/* endpoints only.
   Pure helpers are exported for node tests (webapp/tests/test_guide_logic.js). */
(function () {
  "use strict";

  // ------------------------------------------------------------------ pure helpers
  var LEVEL_WORD = { high: "strong", medium: "moderate", low: "weak" };
  var LEVEL_WEIGHT = { high: 1, medium: 0.65, low: 0.35 };
  function levelBars(level) { return level === "high" ? 3 : level === "medium" ? 2 : 1; }
  function levelWord(level) { return LEVEL_WORD[level] || "moderate"; }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function plural(n, one, many) { return n + " " + (n === 1 ? one : (many || one + "s")); }
  function countsText(counts, n) {
    counts = counts || {};
    var parts = [];
    if (counts.high) { parts.push(counts.high + " strong"); }
    if (counts.medium) { parts.push(counts.medium + " moderate"); }
    if (counts.low) { parts.push(counts.low + " weak"); }
    return plural(n || 0, "disease") + " linked" + (parts.length ? ": " + parts.join(", ") : "");
  }
  // rows from /api/guide/diseases (carry .weight 0..1 and .level) or briefing neighbours (carry .level) -> {id: weight}
  function weightsFromRows(rows) {
    var w = {};
    (rows || []).forEach(function (r) {
      var id = r.disease_id; if (id == null) { return; }
      w[id] = r.weight != null ? r.weight : (LEVEL_WEIGHT[r.level] != null ? LEVEL_WEIGHT[r.level] : 0.5);
    });
    return w;
  }
  // Guided next steps for a briefing: at most 5 chips, each {text, kind: map|ask|pair|drug, ...}
  function nextSteps(b) {
    var out = [];
    if (!b || !b.disease) { return out; }
    var name = b.disease.label, near = b.nearest || [], genes = b.genes || [];
    if (near.length) { out.push({ kind: "map", text: "Show the " + near.length + " most similar diseases on the map" }); }
    if (near.length) {
      var strongest = near[0];
      out.push({ kind: "pair", text: "Compare with " + strongest.label, other: strongest.disease_id, otherLabel: strongest.label });
    }
    if (genes.length >= 2) {
      var g = genes.slice(0, 2).map(function (x) { return x.symbol; }).filter(Boolean);
      if (g.length === 2) { out.push({ kind: "ask", text: "What do " + g[0] + " and " + g[1] + " do in " + name + "?", ask: "What do " + g[0] + " and " + g[1] + " do in " + name + ", and how are they connected to its most similar diseases in the atlas?" }); }
    }
    if ((b.drugs_nearby || []).length) {
      out.push({ kind: "ask", text: "Which drugs from neighbouring diseases could be worth a look?", ask: "For " + name + ", which drugs used in its most similar diseases might be worth investigating, and what is the biological rationale? Say how confident the evidence is." });
    } else if ((b.drugs || []).length) {
      out.push({ kind: "ask", text: "How do the current drugs for " + name + " work?", ask: "How do the main drugs used for " + name + " work, and which genes or pathways do they act on?" });
    }
    if (b.confidence && b.confidence.level === "low") {
      out.push({ kind: "ask", text: "Why is the confidence low here?", ask: "Why is the atlas confidence for " + name + " low, and what would I need to check before relying on its neighbours?" });
    }
    return out.slice(0, 5);
  }

  // v4.15.3: briefing for a SET of selected diseases. Every row carries k of n (how many of the selected diseases back it).
  function knHtml(x) {
    if (!x || x.k == null || !x.n) { return ""; }
    var who = (x.member_labels || []).join(", ");
    return ' <span class="gd-kn' + (x.below_support ? " low" : "") + '" title="' + esc((x.below_support ? "Below the support floor. " : "") + (who ? "Backed by: " + who : "")) + '">' + x.k + " of " + x.n + "</span>";
  }
  function setBriefingHtml(b, confFn) {
    if (!b) { return ""; }
    if (b.available === false) { return '<div class="meta">No briefing is available for this selection.</div>'; }
    function ls(arr, fn) { return (arr || []).map(fn).join(""); }
    var n = b.n_members || (b.members || []).length;
    var h = '<div class="gd-b-head"><h2 class="inline">Briefing: ' + esc(plural(n, "selected disease")) + "</h2> " + ' <span class="meta">shared by k of n</span> <button type="button" class="pv-btn gd-whyset" title="What the selected diseases have in common, for these diseases only (no outside target): shared genes, pathways and processes, how close the members are, and the confidence">Why</button></div>';
    h += '<p class="gd-what">' + esc(b.text || "") + "</p>";
    var unk = (b.unknown || []).map(function (u) { return esc(typeof u === "string" ? u : (u.label || u.disease_id || u.id || "")); }).filter(Boolean);
    if (unk.length) { h += '<div class="meta">Not found in this release: ' + unk.join(", ") + ".</div>"; }
    if (b.capped) { h += '<div class="meta">Only the first ' + esc(b.cap) + " selected diseases were used.</div>"; }
    h += '<div class="gd-cols">';
    h += '<div class="gd-sec"><h3>Genes shared across the set</h3><div class="gd-chips">' + ls(b.genes, function (g) {
      return '<span class="gd-chip gd-' + esc(g.level) + '" title="' + esc(g.name || "") + '">' + esc(g.symbol || "unnamed gene") + knHtml(g) + "</span>"; }) + "</div>" +
      '<div class="meta">' + esc(plural(b.n_genes || 0, "gene link")) + " recorded across the set. A disease without the gene counts as zero.</div></div>";
    function enr(title, arr) {
      return (arr || []).length ? '<div class="gd-sub">' + title + '</div><ul class="gd-ul">' + ls(arr.slice(0, 4), function (p) {
        return "<li>" + esc(p.name) + knHtml(p) + ' <span class="meta">' + p.hits + " of its genes (" + (p.genes || []).slice(0, 3).map(esc).join(", ") + ")</span></li>"; }) + "</ul>" : "";
    }
    var enrich = enr("Processes", b.processes) + enr("Pathways", b.pathways);
    h += '<div class="gd-sec"><h3>What the pooled genes do</h3>' + (enrich || '<div class="meta">No process or pathway stands out for the pooled genes.</div>') + "</div>";
    h += '<div class="gd-sec"><h3>Closest to the set</h3><ul class="gd-ul gd-near">' + ls(b.nearest, function (x, i) {
      return '<li><button type="button" class="gd-dis" data-i="' + i + '" data-hover-id="' + esc(x.disease_id) + '">' + esc(x.label) + "</button> " + badge2(x.level) + knHtml(x) +
        ' <button type="button" class="pv-btn" data-i="' + i + '" title="Why is this selection close to this disease? Shows what the members share with it"><i class="pv-ico" aria-hidden="true"></i>why</button>' +
        (x.seeds_disagree ? ' <span class="gd-warn" title="The independent model runs gave different scores">runs disagree</span>' : "") +
        '<div class="meta">' + esc((x.shared_genes || []).slice(0, 4).join(", ")) + (x.n_shared_genes > 4 ? " … " + x.n_shared_genes + " shared genes" : "") + "</div></li>"; }) + "</ul></div>";
    h += '<div class="gd-sec"><h3>Drugs</h3>' + ((b.drugs || []).length ? '<div class="gd-chips">' + ls(b.drugs, function (x) {
      return '<span class="gd-chip plain" title="' + esc((x.status_word || "") + ", " + x.n_trials + " trials") + '">' + esc(x.drug) + ' <span class="meta">' + esc(x.status_word || "") + "</span>" + knHtml(x) + "</span>"; }) +
      '</div><div class="meta">Counted once per disease; what was tried in those diseases, not a recommendation.</div>' : '<div class="meta">No drugs recorded against these diseases.</div>') + "</div>";
    h += "</div>";
    var panel = confFn ? confFn(b) : "";
    h += panel || ('<div class="gd-conf gd-' + esc((b.confidence || {}).label || "medium") + '"><b>How far to trust this.</b> ' + esc(((b.confidence || {}).reasons || []).join("; ")) + "</div>");
    h += '<div class="gd-steps"><span class="meta">What next?</span> <button type="button" class="gd-step" data-act="map">Show the most similar diseases on the map</button> ' + (NOCHAT() ? "" : '<button type="button" class="gd-step" data-act="ask">Ask the assistant to write this up</button>') + '</div>';
    h += '<div class="gd-foot meta">' + esc(b.note || "") + "</div>";
    return h;
  }
  function badge2(level) { return level ? '<span class="gd-badge gd-' + esc(level) + '" title="Confidence: ' + levelWord(level) + '"><span class="gd-bw">' + levelWord(level) + "</span></span>" : ""; }
  var api = { setBriefingHtml: setBriefingHtml, knHtml: knHtml, levelBars: levelBars, levelWord: levelWord, countsText: countsText, weightsFromRows: weightsFromRows, nextSteps: nextSteps, esc: esc, LEVEL_WEIGHT: LEVEL_WEIGHT };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  if (typeof document === "undefined") { return; }

  // ------------------------------------------------------------------ DOM
  var DA, MAP = function () { return window.DisAtlasMap || null; };
  var $ = function (id) { return document.getElementById(id); };

  // v4.15.11: what the overall confidence of a one-disease briefing rests on (the rules of atlas_guide.briefing)
  function confTip() {
    var t = "Overall confidence in this briefing, from the disease's own record. High: at least 5 recorded gene links and clear nearest neighbours. Low: no recorded genes, or weak neighbours (the neighbours then rest on phenotype and ontology similarity only). Medium: anything in between. Neighbours are clear when at least 3 of the 5 nearest are rated high or medium; a neighbour is rated high at a score (5-seed mean cosine) of 0.88 or more with a seed spread of 0.05 or less, medium at 0.63 or more with a spread of 0.12 or less (or 0.88 or more), otherwise low; 0.88 and 0.63 are the 99.9th and 99th percentiles of the score over all disease pairs. The bars and the size of the badge follow the level. It is a similarity result, not proof of a shared cause.";
    return ' <span class="pv-q gd-conf-q" tabindex="0" role="img" aria-label="' + esc(t) + '" data-tip="' + esc(t) + '">?</span>';
  }
  // v4.15.20: what a neighbour's strength word means, and what the similarity rests on (wording only)
  // v4.15.21: the neighbour badge says how confident the model is in the similarity (not how strong a link is); a ? popup explains it
  var NB_WORD = { high: "high confidence", medium: "medium confidence", low: "low confidence" };
  function tagQ(t) { return '<span class="pv-q gd-tagq" tabindex="0" role="img" aria-label="' + esc(t) + '" data-tip="' + esc(t) + '">?</span>'; }
  function nbBadge(n) {
    var lv = n.level, w = NB_WORD[lv] || "medium confidence", nb = levelBars(lv), bars = "";
    var t = "Model similarity score " + (n.probability != null ? Number(n.probability).toFixed(2) : "?") + " (5-seed mean cosine of the disease embeddings, -1 to 1)" +
      (n.probability_sd != null ? ", varying by " + Number(n.probability_sd).toFixed(2) + " across the 5 model runs" : "") + ". " +
      "High confidence: score 0.88 or more (top 0.1% of all disease pairs) and varies by 0.05 or less. Medium: 0.63 or more (top 1%) and varies by 0.12 or less (or 0.88 or more). Low: the rest. " +
      "This is confidence that the two disease profiles look alike in the atlas. It is not clinical, genetic or diagnostic evidence.";
    for (var i = 1; i <= 3; i++) { bars += '<i class="gd-bar' + (i <= nb ? " on" : "") + '"></i>'; }
    return '<span class="gd-badge gd-' + esc(lv) + '">' + bars + '<span class="gd-bw">' + esc(w) + "</span></span>" + tagQ(t);
  }
  function basisTag(n) {
    if (n.n_shared_genes == null) { return ""; }
    return n.n_shared_genes > 0
      ? ' <span class="gd-tag gd-tag-gene">gene-linked</span>' + tagQ("Gene-linked: the two diseases share at least one recorded gene. The similarity also uses pathways, GO terms and phenotypes.")
      : ' <span class="gd-tag gd-tag-prof">profile only</span>' + tagQ("Profile only: no recorded gene in common. The similarity comes from shared pathways, GO terms and phenotypes, so it is not a genetic link.");
  }
  function groupTag(n) {
    return n.group_size ? ' <span class="gd-tag gd-tag-grp">group of ' + n.group_size + "</span>" + tagQ("Group: a broad MONDO category with " + n.group_size + " atlas diseases below it, not a single disease.") : "";
  }

  function badge(level, extra) {
    var n = levelBars(level), bars = "";
    for (var i = 1; i <= 3; i++) { bars += '<i class="gd-bar' + (i <= n ? " on" : "") + '"></i>'; }
    return '<span class="gd-badge gd-' + esc(level) + (extra ? " " + extra : "") + '" title="Confidence in this link: ' + levelWord(level) + '">' + bars + '<span class="gd-bw">' + levelWord(level) + "</span></span>";
  }
  function getJSON(url) {
    return fetch(url).then(function (r) { if (!r.ok) { throw new Error("HTTP " + r.status); } return r.json(); });
  }
  // v4.10.10: quiet = the diseases are marked on the map without the disease highlight bar (the Biology card is the panel for a gene / pathway / process)
  function showOnMap(rows, label, zoom, quiet) {
    var ids = (rows || []).map(function (r) { return r.disease_id; }).filter(Boolean);
    if (!ids.length || !DA) { return; }
    DA.highlight(ids, { label: label, quiet: !!quiet });
    var m = MAP();
    if (m) { m.setHighlightWeights(weightsFromRows(rows)); if (zoom !== false) { m.zoomTo("highlight"); } }
  }
  function NOCHAT() { return typeof window !== "undefined" && !!window.DisAtlasNoChat; }   // v4.15.22: /nochat/ page has no assistant
  function askAssistant(text) {
    var ta = document.querySelector("#chat-panel textarea"), form = document.querySelector("#chat-panel .chat-form");
    if (!ta || !form) { return false; }
    ta.value = text; ta.focus();
    try { if (typeof form.requestSubmit === "function") { form.requestSubmit(); } } catch (e) { /* user can press Send */ }
    return true;
  }

  // ---- entry: gene / pathway / process
  function initEntry() {
    var host = $("guide-entry"); if (!host) { return; }
    host.innerHTML =
      '<div class="gd-head"><h2 class="inline">Start from biology</h2> <span class="meta">type a gene (e.g. TP53), a pathway (e.g. Wnt signalling) or a process (e.g. glucose homeostasis)</span></div>' +
      '<div class="gd-search"><input id="gd-q" type="search" autocomplete="off" placeholder="Gene, pathway or process…" aria-label="Search genes, pathways and processes" title="Type a gene (e.g. TP53), a pathway (e.g. Wnt signalling) or a process (e.g. glucose homeostasis)">' +
      '<div id="gd-dd" class="gd-dd" hidden></div></div>' +
      '<div id="gd-res" class="gd-res" hidden></div>';
    var q = $("gd-q"), dd = $("gd-dd"), res = $("gd-res"), timer = null, seq = 0, items = [], act = -1;
    var KIND = { gene: "gene", pathway: "pathway", process: "process" };
    function close() { dd.hidden = true; act = -1; }
    var bTotal = 0, bLoading = false, browsing = false;
    function optHtml(r, i) {
      return '<div class="gd-opt" data-i="' + i + '"><span class="gd-kind gd-k-' + esc(r.kind) + '">' + esc(KIND[r.kind] || r.kind) + "</span> <b>" + esc(r.label) + "</b> <span class=\"meta\">" + esc(r.detail || "") + "</span></div>";
    }
    function footer() {
      var f = dd.querySelector(".gd-foot"); if (f) { f.remove(); }
      if (!browsing) { return; }
      var e = document.createElement("div"); e.className = "gd-foot";
      e.textContent = items.length + " of " + bTotal.toLocaleString() + (items.length < bTotal ? " \u2014 scroll for more" : "");
      dd.appendChild(e);
    }
    function render(list, append) {
      if (!append) { items = list; }
      if (!items.length) { dd.innerHTML = '<div class="gd-none">No match. Try a gene symbol or a word from a pathway name.</div>'; dd.hidden = false; return; }
      if (append) {
        var start = items.length; items = items.concat(list);
        var f = dd.querySelector(".gd-foot"); if (f) { f.remove(); }
        dd.insertAdjacentHTML("beforeend", list.map(function (r, k) { return optHtml(r, start + k); }).join(""));
      } else { dd.innerHTML = items.map(optHtml).join(""); dd.scrollTop = 0; }
      footer(); dd.hidden = false;
    }
    // empty box clicked: browse genes / pathways / processes, best-connected first; more load on scroll
    var bShuf = 0;
    function browse(more) {
      if (q.value.trim().length >= 2) { return; }
      if (more && (bLoading || items.length >= bTotal)) { return; }
      if (!more) { bShuf = 1 + Math.floor(Math.random() * 2147483646); }   // v4.4.8: new random order on every open
      var my = ++seq; bLoading = true; browsing = true;
      getJSON("/api/guide/search?q=&browse=1&limit=50&shuffle=" + bShuf + "&offset=" + (more ? items.length : 0)).then(function (d) {
        bLoading = false; if (my !== seq) { return; }
        bTotal = d.total || 0; render(d.results || [], !!more);
      }).catch(function () { bLoading = false; if (my === seq) { dd.innerHTML = '<div class="gd-none">Search is unavailable right now.</div>'; dd.hidden = false; } });
    }
    q.addEventListener("focus", function () { browse(false); });
    q.addEventListener("click", function () { if (dd.hidden) { if (q.value.trim().length >= 2) { dd.hidden = !items.length; } else { browse(false); } } });
    dd.addEventListener("scroll", function () { if (browsing && dd.scrollTop + dd.clientHeight > dd.scrollHeight - 60) { browse(true); } });
    q.addEventListener("input", function () {
      clearTimeout(timer);
      var v = q.value.trim();
      if (v.length < 2) { browsing = false; items = []; browse(false); return; }
      browsing = false;
      timer = setTimeout(function () {
        var my = ++seq;
        getJSON("/api/guide/search?limit=40&q=" + encodeURIComponent(v)).then(function (d) { if (my === seq) { render(d.results || []); } }).catch(function () { if (my === seq) { dd.innerHTML = '<div class="gd-none">Search is unavailable right now.</div>'; dd.hidden = false; } });
      }, 180);
    });
    q.addEventListener("keydown", function (e) {
      var opts = dd.querySelectorAll(".gd-opt");
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (!opts.length) { return; }
        e.preventDefault(); act = (act + (e.key === "ArrowDown" ? 1 : -1) + opts.length) % opts.length;
        Array.prototype.forEach.call(opts, function (o, i) { o.classList.toggle("active", i === act); });
      } else if (e.key === "Enter") {
        if (act >= 0 && items[act]) { e.preventDefault(); pick(items[act]); }
        else if (items[0] && !dd.hidden) { e.preventDefault(); pick(items[0]); }
      } else if (e.key === "Escape") { close(); }
    });
    dd.addEventListener("mousedown", function (e) {
      var o = e.target.closest && e.target.closest(".gd-opt"); if (!o) { return; }
      e.preventDefault(); pick(items[Number(o.dataset.i)]);
    });
    document.addEventListener("click", function (e) { if (!host.contains(e.target)) { close(); } });

    // results float over the map as a card: drag by its header, collapse, close (Esc too). Falls back to inline if no map.
    var pop = null, body = null, popTitle = null;
    function ensurePop() {
      var MD = window.DisAtlasModes, wrap = (MD && MD.dock && MD.dock("bio")) || document.querySelector("#map-panel .map-canvas-wrap");
      if (!wrap) { return null; }
      if (pop && pop.parentNode === wrap) { return pop; }
      if (pop && pop.parentNode && pop.parentNode.removeChild) { pop.parentNode.removeChild(pop); }   // v4.4: an early floating card is replaced by the docked one
      pop = document.createElement("div"); pop.className = "gd-pop" + (/\bctx-dock\b/.test(wrap.className || "") ? " docked" : ""); pop.hidden = true; pop.setAttribute("role", "dialog");
      pop.innerHTML = '<div class="gd-pop-head"><span class="gd-pop-title">Start from biology</span>' +
        '<button type="button" class="gd-pop-min" title="Collapse / expand" aria-label="Collapse">\u2013</button>' +
        '<button type="button" class="gd-pop-x" title="Close (Esc)" aria-label="Close">\u00d7</button></div><div class="gd-pop-body"></div>';
      wrap.appendChild(pop);
      body = pop.querySelector(".gd-pop-body"); popTitle = pop.querySelector(".gd-pop-title");
      pop.querySelector(".gd-pop-x").onclick = function () { closePop(true); };
      var minB = pop.querySelector(".gd-pop-min");
      minB.onclick = function () { pop.classList.toggle("collapsed"); var c = pop.classList.contains ? pop.classList.contains("collapsed") : false;
        minB.textContent = c ? "\u25a2" : "\u2013"; minB.title = c ? "Expand" : "Collapse"; };
      var head = pop.querySelector(".gd-pop-head"), drag = null;
      head.addEventListener("pointerdown", function (e) {
        if (e.target.closest("button") || /\bdocked\b/.test(pop.className || "")) { return; }
        var r = pop.getBoundingClientRect(), w = wrap.getBoundingClientRect();
        drag = { dx: e.clientX - r.left, dy: e.clientY - r.top, w: w, pw: r.width, ph: r.height };
        try { head.setPointerCapture(e.pointerId); } catch (x) { /* older browsers */ }
        e.preventDefault(); e.stopPropagation();
      });
      head.addEventListener("pointermove", function (e) {
        if (!drag) { return; }
        var x = Math.max(0, Math.min(drag.w.width - 60, e.clientX - drag.w.left - drag.dx)), y = Math.max(0, Math.min(drag.w.height - 30, e.clientY - drag.w.top - drag.dy));
        pop.style.left = x + "px"; pop.style.top = y + "px";
      });
      head.addEventListener("pointerup", function () { drag = null; });
      // keep map pan/zoom from firing under the card
      ["pointerdown", "mousedown", "wheel", "dblclick", "click"].forEach(function (t) { pop.addEventListener(t, function (e) { e.stopPropagation(); }); });
      document.addEventListener("keydown", function (e) { if (e.key === "Escape" && pop && !pop.hidden && !(e.target && e.target.id === "gd-q")) { closePop(false); } });
      return pop;
    }
    function closePop(clear) {
      if (pop) { pop.hidden = true; }
      if (window.DisAtlasModes) { window.DisAtlasModes.deactivate("bio"); }
      if (clear) { DA.clearHighlight(); q.value = ""; }
    }
    // v4.3.7: only one floating card at a time: opening biology results removes the drug layer, and vice versa
    // v4.5: chat map links open a gene / pathway / process in the Biology card
    if (window.addEventListener) window.addEventListener("disatlas:guide-pick", function (e) {
      var it = e.detail || {}; if (it.kind && it.id) { pick({ kind: it.kind, id: String(it.id), label: it.label || String(it.id) }); }
    });
    if (window.addEventListener) window.addEventListener("disatlas:exclusive", function (e) { if (e.detail && e.detail.src !== "guide" && pop && !pop.hidden) { closePop(true); } });
    function target() { var p = ensurePop(); if (p) { try { if (window.dispatchEvent && typeof CustomEvent === "function") { window.dispatchEvent(new CustomEvent("disatlas:exclusive", { detail: { src: "guide" } })); } } catch (x) { /* old browsers */ } res.hidden = true; p.hidden = false; if (window.DisAtlasModes) { window.DisAtlasModes.activate("bio", popTitle ? popTitle.textContent : ""); } p.classList.remove("collapsed"); var mb = p.querySelector(".gd-pop-min"); if (mb) { mb.textContent = "\u2013"; mb.title = "Collapse"; } return body; } res.hidden = false; return res; }

    function listRows(rows, n) {
      return rows.slice(0, n).map(function (r, i) {
        return '<li data-i="' + i + '"><button type="button" class="gd-dis" data-hover-id="' + esc(r.disease_id) + '" title="Select on the map and open its briefing">' + esc(r.label) + "</button> " + badge(r.level) + ' <span class="meta">' + esc(r.why || "") + "</span></li>";
      }).join("");
    }
    function pick(it) {
      close(); q.value = it.label;
      var out = target(); if (popTitle) { popTitle.textContent = it.label; } if (window.DisAtlasModes) { window.DisAtlasModes.setLabel("bio", it.label); }
      out.innerHTML = '<div class="meta">Looking up diseases linked to ' + esc(it.label) + "…</div>";
      getJSON("/api/guide/diseases?kind=" + encodeURIComponent(it.kind) + "&id=" + encodeURIComponent(it.id)).then(function (d) {
        var rows = d.rows || [];
        var html = '<div class="gd-res-top"><b>' + esc(d.label) + "</b> <span class=\"meta\">" + esc(d.detail || "") + "</span></div>";
        if (d.pathways && d.pathways.length) { html += '<div class="meta">Acts in: ' + d.pathways.map(esc).join("; ") + "</div>"; }
        html += '<div class="gd-count">' + esc(countsText(d.counts, d.n_diseases)) + ' <button type="button" class="gd-btn gd-show">Show on map</button></div>';
        html += '<ul class="gd-list">' + listRows(rows, 12) + "</ul>" + (rows.length > 12 ? '<div class="meta">' + (rows.length - 12) + ' more are marked on the map. <button type="button" class="gd-btn ghost gd-more">List all ' + rows.length + "</button> Larger dots = stronger links.</div>" : "");
        html += '<div class="gd-note meta">' + esc(d.note || "") + "</div>";
        out.innerHTML = html;
        showOnMap(rows, "linked to " + d.label, true, true);   // v4.11.4: picking a gene / pathway / process also frames its diseases on the map (as Show on map does)
        var on = function (sel, f) { var e = out.querySelector ? out.querySelector(sel) : null; if (e) { e.onclick = f; } };
        on(".gd-show", function () { showOnMap(rows, "linked to " + d.label, true, true); });   // the button is the explicit "take me there"
        out.querySelectorAll(".gd-dis").forEach(function (b) {
          b.onclick = function () { var r = rows[Number(b.parentNode.dataset.i)]; if (r) { DA.setQuery(r.disease_id); } };
        });
        on(".gd-more", function () { var more = this; var ul = out.querySelector(".gd-list"); ul.innerHTML = listRows(rows, rows.length); if (more.parentNode) { more.parentNode.removeChild(more); }
          out.querySelectorAll(".gd-dis").forEach(function (b) { b.onclick = function () { var r = rows[Number(b.parentNode.dataset.i)]; if (r) { DA.setQuery(r.disease_id); } }; }); });
      }).catch(function (e) { out.innerHTML = '<div class="error">Could not load diseases for this entry (' + esc(e.message) + ").</div>"; });
    }
  }

  // ---- briefing card for the selected disease
  function initBriefing() {
    var host = $("briefing-card"); if (!host) { return; }
    var cache = {}, token = 0, cur = null;
    function list(arr, fn) { return arr.map(fn).join(""); }
    function render(b) {
      var d = b.disease, conf = b.confidence || {};
      var h = '<div class="gd-b-head"><h2 class="inline" data-cls-id="' + esc(d.disease_id || d.id || "") + '">Briefing: ' + esc(d.label) + "</h2> " + badge(conf.level || "medium", "gd-size") + ' <span class="meta">overall confidence</span>' + confTip() + '</div>';
      h += '<p class="gd-what">' + esc(b.what) + "</p>";
      if (b.group) {
        h += '<div class="gd-group"><b>Group anchor.</b> This name stands for a set of diseases, not one disease: ' + esc(plural(b.group.n_members, "atlas disease")) +
          " sit below it. " + (b.group.on_map ? "It also has a point of its own on the map. " : "It has no point of its own on the map (broad categories are left off), so use the button to see where its members are. ") +
          "In the assistant's answers such names are links with a group icon; a click highlights all members." +
          ' <button type="button" class="gd-btn" id="gd-group-show">Show the ' + b.group.n_members + " diseases on the map</button></div>";
      }
      h += '<div class="gd-cols">';
      h += '<div class="gd-sec"><h3>Key genes</h3><div class="gd-chips">' + list(b.genes || [], function (g) {
        return '<span class="gd-chip gd-' + esc(g.level) + '" title="' + esc((g.name || "") + " — " + (g.support || "")) + '">' + esc(g.symbol || "unnamed gene") + "</span>"; }) + "</div>" +
        '<div class="meta">' + esc(plural(b.n_genes, "known gene link")) + ". Shading shows how well supported each link is.</div></div>";
      h += '<div class="gd-sec"><h3>What the genes do</h3>' +
        ((b.processes || []).length ? '<div class="gd-sub">Processes</div><ul class="gd-ul">' + list(b.processes.slice(0, 4), function (p) { return "<li>" + esc(p.name) + ' <span class="meta">' + p.hits + " of its genes (" + (p.genes || []).slice(0, 3).map(esc).join(", ") + ")</span></li>"; }) + "</ul>" : "") +
        ((b.pathways || []).length ? '<div class="gd-sub">Pathways</div><ul class="gd-ul">' + list(b.pathways.slice(0, 4), function (p) { return "<li>" + esc(p.name) + ' <span class="meta">' + p.hits + " of its genes</span></li>"; }) + "</ul>" : "") +
        (!(b.processes || []).length && !(b.pathways || []).length ? '<div class="meta">No process or pathway stands out for this disease.</div>' : "") + "</div>";
      h += '<div class="gd-sec"><h3>Most similar disease profiles</h3><div class="gd-scope meta">Ranked by how alike the diseases look in the atlas: their genes, pathways, GO terms and phenotypes. Useful for mechanisms and repurposing ideas; it does not measure how often two diseases occur together or the chance of a diagnosis.</div><ul class="gd-ul gd-near">' + list(b.nearest || [], function (n, i) {
        return '<li><button type="button" class="gd-dis" data-i="' + i + '" data-hover-id="' + esc(n.disease_id) + '">' + esc(n.label) + "</button> " + nbBadge(n) + basisTag(n) + groupTag(n) +
          ' <button type="button" class="pv-btn" data-i="' + i + '" title="Why are these two diseases close? Shows the shared pathways, genes and neighbour diseases"><i class="pv-ico" aria-hidden="true"></i>why</button>' +
          (n.infectious ? ' <span class="tag inf" title="Infectious diseases share immune and complement links with many conditions, so they are listed after disease-specific neighbours. Scores are unchanged.">infectious</span>' : "") +
          (n.seeds_disagree ? ' <span class="gd-warn" title="The independent model runs gave different scores for this pair">runs disagree</span>' : "") +
          '<div class="meta">' + esc(n.shared_text || "") + "</div></li>"; }) + "</ul></div>";
      h += '<div class="gd-sec"><h3>Drugs</h3>' +
        ((b.drugs || []).length ? '<div class="gd-sub">Already studied for this disease</div><div class="gd-chips">' + list(b.drugs, function (x) { return '<span class="gd-chip plain" title="' + esc(x.status_word + ", " + x.n_trials + " trials") + '">' + esc(x.drug) + ' <span class="meta">' + esc(x.status_word) + "</span></span>"; }) + "</div>" : '<div class="meta">No drugs on record for this disease.</div>') +
        ((b.drugs_nearby || []).length ? '<div class="gd-sub">Used in similar diseases: an idea to test, not evidence for this disease</div><div class="gd-chips">' + list(b.drugs_nearby, function (x) { return '<span class="gd-chip plain" title="' + esc("Used in: " + (x.used_in || []).join(", ")) + '">' + esc(x.drug) + ' <span class="meta">' + esc(x.status_word) + "</span></span>"; }) + "</div>" : "") + "</div>";
      h += "</div>";
      h += '<div class="gd-conf gd-' + esc(conf.level || "medium") + '"><b>How far to trust this.</b> ' + esc(conf.text || "") + "</div>";
      var steps = nextSteps(b); if (NOCHAT()) { steps = steps.filter(function (s) { return s.kind !== "ask"; }); }
      if (steps.length) { h += '<div class="gd-steps"><span class="meta">What next?</span> ' + list(steps, function (s, i) { return '<button type="button" class="gd-step" data-i="' + i + '">' + esc(s.text) + "</button>"; }) + "</div>"; }
      h += '<div class="gd-foot meta">' + esc(b.note || "") + ' ' + (NOCHAT() ? "" : '<button type="button" class="gd-btn ghost" id="gd-copy">Copy as assistant prompt</button>') + '</div>';
      host.innerHTML = h; host.hidden = false;
      var gs = $("gd-group-show");
      if (gs) { gs.onclick = function () { if (window.DisAtlasMapLinks) { window.DisAtlasMapLinks.run("map:group/" + d.disease_id, d.label); } }; }
      host.querySelectorAll(".gd-near .pv-btn").forEach(function (bt) { bt.onclick = function () { var n = b.nearest[Number(bt.dataset.i)]; if (n && window.DisAtlasPairView) { window.DisAtlasPairView.open({ disease_id: d.disease_id, label: d.label }, { disease_id: n.disease_id, label: n.label }); } }; });
      host.querySelectorAll(".gd-near .gd-dis").forEach(function (bt) { bt.onclick = function () { var n = b.nearest[Number(bt.dataset.i)]; if (n) { DA.setQuery(n.disease_id); } }; });
      host.querySelectorAll(".gd-step").forEach(function (bt) {
        bt.onclick = function () {
          var s = steps[Number(bt.dataset.i)];
          if (window.DisAtlasChatEvent) { window.DisAtlasChatEvent("next_step_chip", s.kind + ": " + (s.text || "")); }
          if (s.kind === "map") { showOnMap(b.nearest, "closest to " + d.label); }
          else if (s.kind === "pair") { DA.setPairA(d.disease_id).then(function () { return DA.setPairB(s.other); }).catch(function () {}); }
          else if (s.kind === "ask") { askAssistant(s.ask); }
        };
      });
      var cp = $("gd-copy");
      if (cp) { cp.onclick = function () { if (!askAssistant(b.prompt || "")) { /* assistant not available */ } }; cp.textContent = "Ask the assistant to write this up"; }
    }
    function load(q) {
      if (!q || !(q.disease_id || q.id)) { ++token; cur = null; host.hidden = true; host.innerHTML = ""; return; }
      var id = q.disease_id || q.id, key = (DA.release || "") + "|" + id;
      if (cur === key && !host.hidden) { return; }       // v4.11.1: bump the token only after this check; a repeat call used to orphan the pending fetch
      var my = ++token;
      cur = key;
      if (cache[key]) { render(cache[key]); return; }
      host.hidden = false; host.innerHTML = '<div class="meta">Preparing briefing…</div>';
      getJSON("/api/guide/briefing/" + encodeURIComponent(id) + (DA.release ? "?release=" + encodeURIComponent(DA.release) : "")).then(function (b) {
        cache[key] = b; if (my === token) { render(b); }
      }).catch(function (e) { if (my === token) { host.innerHTML = '<div class="meta">No briefing available for this disease (' + esc(e.message) + ").</div>"; } });
    }

    // v4.15.3: briefing for the whole selection (button on the multi-selection card)
    var scache = {};
    function briefSet(sel) {
      var ids = (sel || []).map(function (x) { return x.disease_id || x.id; }).filter(Boolean);
      if (ids.length < 2) { return false; }
      var key = "set|" + (DA.release || "") + "|" + ids.join(",");
      var my = ++token; cur = key;
      if (scache[key]) { renderSet(scache[key]); return true; }
      host.hidden = false; host.innerHTML = '<div class="meta">Preparing briefing for ' + ids.length + " selected diseases…</div>";
      getJSON("/api/guide/briefing_set?ids=" + encodeURIComponent(ids.join(",")) + (DA.release ? "&release=" + encodeURIComponent(DA.release) : "")).then(function (b) {
        if (!b || b.available === false) { throw new Error("no briefing for this selection"); }
        scache[key] = b; if (my === token) { renderSet(b); }
      }).catch(function (e) { if (my === token) { host.innerHTML = '<div class="meta">No briefing available for this selection (' + esc(e.message) + ").</div>"; } });
      return true;
    }
    function renderSet(b) {
      var PV = window.DisAtlasPairView;
      host.innerHTML = setBriefingHtml(b, PV && PV.confHtml ? PV.confHtml : null); host.hidden = false;
      host.querySelectorAll(".gd-near .pv-btn").forEach(function (bt) { bt.onclick = function () { var n = (b.nearest || [])[Number(bt.dataset.i)]; if (n && PV && PV.openSet) { PV.openSet(b.members || [], { disease_id: n.disease_id, label: n.label }); } }; });
      host.querySelectorAll(".gd-near .gd-dis").forEach(function (bt) { bt.onclick = function () { var n = (b.nearest || [])[Number(bt.dataset.i)]; if (n) { DA.setQuery(n.disease_id); } }; });
      host.querySelectorAll(".gd-whyset").forEach(function (bt) { bt.onclick = function () { var cs = DA.selection || []; if (PV && PV.openSelectionWhy) { PV.openSelectionWhy(cs.length >= 2 ? cs : (b.members || [])); } }; });
      host.querySelectorAll(".pv-splitb").forEach(function (bt) { bt.onclick = function () { window.dispatchEvent(new CustomEvent("disatlas:set-split", { detail: { ids: (bt.dataset.ids || "").split(",").filter(Boolean), target: null } })); }; });
      host.querySelectorAll(".gd-step").forEach(function (bt) { bt.onclick = function () {
        if (bt.dataset.act === "map") { showOnMap(b.nearest, "closest to the selection"); } else { askAssistant(b.prompt || ""); }
      }; });
    }
    window.DisAtlasGuide = Object.freeze({ briefSet: briefSet });
    DA.onQueryChange(load);
    DA.onReleaseChange(function () { cache = {}; scache = {}; cur = null; });
    if (DA.query) { load(DA.query); }
  }

  function init() {
    DA = window.DisAtlas; if (!DA) { return; }
    initEntry(); initBriefing();
  }
  if (document.readyState === "loading") { document.addEventListener("DOMContentLoaded", init); } else { init(); }
})();
