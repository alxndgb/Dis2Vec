/* DisAtlas single-page UI — vanilla JS, no dependencies. */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const state = {
    release: null, defaultRelease: null, releases: [],
    query: null, a: null, b: null, rows: [], gen: 0,
    sel: [], multi: null, multiInfo: null, topk: false, // selection tags under the map; multi = ids averaged
    highlight: null, // {ids:Set, label}
  };
  const listeners = { release: [], query: [], neighbours: [], highlight: [], selection: [] };
  const MAX_SEL = 200;
  function emit(kind, arg) {
    listeners[kind].forEach((cb) => {
      try { cb(arg); } catch (e) { console.error("DisAtlas " + kind + " listener failed", e); }
    });
  }
  function subscribe(kind, cb) {
    if (typeof cb !== "function") throw new TypeError("callback must be a function");
    listeners[kind].push(cb);
    return () => { const i = listeners[kind].indexOf(cb); if (i >= 0) listeners[kind].splice(i, 1); };
  }

  function esc(v) {
    return String(v === null || v === undefined ? "" : v)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function fmt(x, d) {
    if (x === null || x === undefined || x === "" || isNaN(Number(x))) return "—";
    return Number(x).toFixed(d === undefined ? 3 : d);
  }
  function showErr(el, msg) { el.hidden = !msg; el.textContent = msg || ""; }

  async function api(path, params) {
    const u = new URL(path, window.location.href);
    if (params) for (const [k, v] of Object.entries(params)) {
      if (v !== null && v !== undefined && v !== "") u.searchParams.set(k, v);
    }
    let r;
    try { r = await fetch(u.toString(), { headers: { Accept: "application/json" } }); }
    catch (e) { throw new Error("Network error: " + e.message); }
    let body = null;
    try { body = await r.json(); } catch (e) { /* non-JSON */ }
    if (!r.ok) {
      let d = body && body.detail;
      if (d && typeof d !== "string") d = JSON.stringify(d);
      throw new Error((d || r.statusText || "Request failed") + " (HTTP " + r.status + ")");
    }
    return body;
  }
  const rp = (extra) => Object.assign({ release: state.release }, extra || {});

  function diseaseHtml(d) {
    if (!d) return "—";
    const cls = d.disease_class ? ' <span class="tag ' + esc(d.disease_class) + '">' + esc(d.disease_class) + "</span>" : "";
    const ca = d.is_cancer ? ' <span class="tag">cancer</span>' : "";
    return "<b>" + esc(d.label || "(no label)") + "</b> <span class='meta'>" + esc(d.disease_id) + "</span>" + cls + ca;
  }

  /* ---------- search widget ---------- */
  // v4.4.9: body-system icon chip + cluster chip (cluster colour, biological cluster name) in front of each disease row
  const AREA = { neuro: ["\u{1F9E0}", "Neurology"], onco: ["\u{1F397}", "Oncology"], cardio: ["\u2764", "Cardiovascular"],
    endo: ["\u2697", "Endocrine / metabolic"], musculoskeletal: ["\u{1F9B4}", "Musculoskeletal"], eye: ["\u{1F441}", "Eye"],
    heme: ["\u{1FA78}", "Blood"], psych: ["\u{1F4AD}", "Psychiatry"], immune: ["\u{1F6E1}", "Immune"], oto: ["\u{1F442}", "Ear / hearing"],
    renal: ["\u{1FAD8}", "Kidney / urinary"], gi: ["\u{1F37D}", "Digestive"], derm: ["\u{1F590}", "Skin"], resp: ["\u{1FAC1}", "Respiratory"],
    repro: ["\u26A5", "Reproductive"], infect: ["\u{1F9A0}", "Infection"] };
  function diseaseChips(id) {
    const M = window.DisAtlasMap, inf = M && M.diseaseInfo ? M.diseaseInfo(id) : null;
    if (!inf) return "";
    let h = "";
    const a = AREA[inf.area];
    h += a ? "<span class='dz-area' title='Body system: " + esc(a[1]) + "'>" + a[0] + "</span>"
           : "<span class='dz-area dz-none' title='Body system: not assigned'>\u2022</span>";
    if (inf.cluster != null) {
      const nm = inf.cluster_label || ("cluster " + inf.cluster);
      h += "<span class='dz-clu' style='border-color:" + esc(inf.colour) + "' title='Map cluster C" + esc(String(inf.cluster)) + ": " + esc(nm) +
           (inf.cluster_weak ? " (mixed cluster)" : "") + "'><i style='background:" + esc(inf.colour) + "'></i>" + esc(nm.length > 26 ? nm.slice(0, 25) + "\u2026" : nm) + "</span>";
    }
    return h;
  }
  function makeSearch(container, placeholder, onPick) {
    const input = document.createElement("input");
    input.type = "search"; input.placeholder = placeholder; input.autocomplete = "off";
    const dd = document.createElement("div");
    dd.className = "dropdown"; dd.hidden = true;
    container.appendChild(input); container.appendChild(dd);
    let timer = null, seq = 0, items = [], active = -1;

    function close() { dd.hidden = true; active = -1; }
    function render() {
      dd.innerHTML = "";
      if (!items.length) { dd.innerHTML = "<div class='muted'>no matches</div>"; dd.hidden = false; return; }
      const keep = dd.scrollTop;
      items.forEach((it, i) => {
        const row = document.createElement("div");
        if (i === active) row.className = "active";
        row.innerHTML = diseaseChips(it.disease_id) + esc(it.label || "(no label)") + " <span class='id'>" + esc(it.disease_id) +
          (it.disease_class ? " · " + esc(it.disease_class) : "") + "</span>";
        row.addEventListener("mousedown", (e) => { e.preventDefault(); pick(it); });
        dd.appendChild(row);
      });
      footer(); dd.scrollTop = keep;
      dd.hidden = false;
    }
    function pick(it) { input.value = ""; lastQ = null; close(); onPick(it); }
    // v4.4.8: each time the empty box is opened the browse list comes back in a new random order; typing matches normally
    let shuf = 0;
    const newShuf = () => 1 + Math.floor(Math.random() * 2147483646);
    const FETCH = (q, off) => api("api/diseases", rp({ q: q, limit: PAGE, offset: off, browse: 1, shuffle: q ? 0 : shuf })), DRAW = render, PICK = pick;
    const PAGE = 50;
    let total = 0, loading = false, lastQ = null;
    function open() { if (dd.hidden) { if (!input.value.trim()) { shuf = newShuf(); lastQ = null; items = []; } run(true); } }
    async function run(force, more) {
      const q = input.value.trim();
      if (!force && !more && q === lastQ && !dd.hidden) return;
      if (more && (loading || items.length >= total)) return;
      const my = ++seq; loading = true;
      if (!more) { dd.hidden = false; if (!items.length || q !== lastQ) dd.innerHTML = "<div class='muted'>loading…</div>"; }
      try {
        const res = await FETCH(q, more ? items.length : 0);
        if (my !== seq) return;
        const got = res.results || [];
        items = more ? items.concat(got) : got; total = res.total != null ? res.total : items.length; lastQ = q;
        if (!more) { active = -1; dd.scrollTop = 0; }
        DRAW();
      } catch (e) {
        if (my !== seq) return;
        dd.innerHTML = "<div class='error'>" + esc(e.message) + "</div>"; dd.hidden = false;
      } finally { if (my === seq) loading = false; }
    }
    function footer() {
      const f = document.createElement("div"); f.className = "dd-foot";
      f.textContent = items.length < total ? `${items.length} of ${total} — scroll for more` : `${total} ${total === 1 ? "match" : "matches"}`;
      dd.appendChild(f);
    }
    function scrollActive() { const r = dd.children[active]; if (r && r.scrollIntoView) r.scrollIntoView({ block: "nearest" }); }
    dd.addEventListener("scroll", () => { if (dd.scrollTop + dd.clientHeight >= dd.scrollHeight - 60) run(false, true); });
    input.addEventListener("focus", open);
    input.addEventListener("click", open);
    input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => run(true), 150); });
    input.addEventListener("keydown", (e) => {
      if (dd.hidden && (e.key === "ArrowDown" || e.key === "Enter") ) { if (e.key === "ArrowDown") { open(); e.preventDefault(); } return; }
      if (dd.hidden || !items.length) { if (e.key === "Escape") close(); return; }
      if (e.key === "ArrowDown") { active = Math.min(active + 1, items.length - 1); DRAW(); scrollActive(); if (active >= items.length - 3) run(false, true); e.preventDefault(); }
      else if (e.key === "ArrowUp") { active = Math.max(active - 1, 0); DRAW(); scrollActive(); e.preventDefault(); }
      else if (e.key === "Enter" && (active >= 0 || items.length === 1)) { PICK(items[Math.max(active, 0)]); e.preventDefault(); }
      else if (e.key === "Escape") { close(); e.preventDefault(); }
    });
    input.addEventListener("blur", () => setTimeout(close, 150));
    return { input: input, close: close, open: open };
  }

  /* ---------- panel 1: query ---------- */
  function showQuery(d) {
    state.query = d; state.multi = null; state.multiInfo = null;
    $("query-card").className = "card" + (d ? "" : " muted");
    $("query-card").innerHTML = d ? diseaseHtml(d) + '<button type="button" class="q-clear" title="Unselect (Esc)">× unselect</button>' : "No query disease selected.";
    if (d) { state.a = d; renderPairPickers(); loadPair(); }
    emit("query", d ? Object.assign({}, d) : null);
    loadNeighbours();
  }
  /* ---------- selection (tags under the map) + Top-K over it ---------- */
  function setQuery(d) { setSelection(d ? [d] : [], { topk: !!d }); }
  function emitSel() { emit("selection", state.sel.map((x) => Object.assign({}, x))); }
  function setSelection(list, o) {
    o = o || {};
    const seen = new Set(), out = [];
    (list || []).forEach((x) => {
      if (!x || !x.disease_id) return; const id = String(x.disease_id);
      if (seen.has(id)) return; seen.add(id); out.push(Object.assign({}, x, { disease_id: id }));
    });
    const dropped = Math.max(0, out.length - MAX_SEL);
    state.sel = out.slice(0, MAX_SEL);
    // v4.3.5: Top-K neighbours are always shown for a non-empty selection (one disease -> its neighbours, several -> mean ranking)
    state.topk = state.sel.length > 0 && o.topk !== false;
    emitSel();
    if (state.topk || !state.sel.length) runTopK();
    else if (state.query && !state.sel.some((x) => x.disease_id === state.query.disease_id)) showQuery(null);
    return dropped;
  }
  let topkTimer = null, briefTimer = null;
  function runTopK() {
    clearTimeout(topkTimer);
    const n = state.sel.length;
    if (n <= 1) { clearTimeout(briefTimer); if (n || state.query || state.multi) showQuery(n ? state.sel[0] : null); return; }
    state.query = null; state.multi = state.sel.map((x) => x.disease_id); state.multiInfo = null;
    renderMultiCard();
    emit("query", null);
    topkTimer = setTimeout(loadNeighbours, 250);
    // v4.15.4: a selection of several diseases gets its briefing on its own, the way one disease does (the button re-opens it after it is closed)
    clearTimeout(briefTimer);
    briefTimer = setTimeout(() => { if (state.sel.length >= 2 && window.DisAtlasGuide) window.DisAtlasGuide.briefSet(state.sel); }, 900);
  }
  function renderMultiCard() {
    const n = state.sel.length, names = state.sel.slice(0, 8).map((x) => esc(x.label || x.disease_id)).join(", ");
    $("query-card").className = "card";
    $("query-card").innerHTML = "<div><b>Mean of " + n + " selected diseases</b></div><div class='muted'>" + names +
      (n > 8 ? " … +" + (n - 8) + " more" : "") + "</div>" +
      '<div class="q-acts"><button type="button" class="q-brief" title="Plain-language briefing for the whole selection: what recurs across the diseases, with how many of them back each gene, pathway and drug">Brief this selection</button> ' +
      '<button type="button" class="q-whyset" title="What the selected diseases have in common: the genes, pathways and processes shared by k of the n, how close the members are to each other, and how far to trust it. No outside disease is involved.">Why</button> ' +
      '<button type="button" class="q-why" title="Pick a disease and see why this selection is close to it">Why close to…</button></div><div class="q-target" hidden></div>' +
      '<button type="button" class="q-clear" title="Clear selection (Esc)">× clear selection</button>';
  }
  function labelOf(id) {
    const M = window.DisAtlasMap; try { return M && M.labelOf ? M.labelOf(id) : null; } catch (e) { return null; }
  }
  async function resolveDisease(id) {
    const lab = labelOf(id); if (lab) return { disease_id: String(id), label: lab };
    return await lookupDisease(id);
  }
  function toggleSelect(d) {
    if (typeof d === "string") d = { disease_id: d, label: labelOf(d) || undefined };
    if (!d || !d.disease_id) return;
    const id = String(d.disease_id), i = state.sel.findIndex((x) => x.disease_id === id);
    const next = state.sel.slice(); if (i >= 0) next.splice(i, 1); else next.push(d);
    return setSelection(next);
  }
  function renderQueryCard() {
    const d = state.query;
    $("query-card").className = "card" + (d ? "" : " muted");
    $("query-card").innerHTML = d ? diseaseHtml(d) : "No query disease selected.";
  }

  /* Resolve a bare disease id to {disease_id,label,disease_class,is_cancer} via the search endpoint. */
  async function lookupDisease(id) {
    id = String(id || "").trim();
    if (!id) return null;
    try {
      const res = await api("api/diseases", rp({ q: id, limit: 10 }));
      const hit = (res.results || []).find((r) => String(r.disease_id).toLowerCase() === id.toLowerCase());
      if (hit) return hit;
    } catch (e) { /* fall through: the panel endpoints will report unknown ids */ }
    return { disease_id: id };
  }

  /* ---------- panel 2: neighbours ---------- */
  async function loadNeighbours() {
    const tbody = $("nb-table").querySelector("tbody");
    showErr($("nb-error"), "");
    state.rows = []; state.nbInfOpen = false; $("nb-csv").disabled = true; $("nb-meta").textContent = "";
    if (typeof loadTrace === "function") loadTrace();
    if (!state.query && !state.multi) {
      tbody.innerHTML = "<tr><td colspan='8' class='muted'>Select diseases on the map (or search one), then Highlight Top-K.</td></tr>";
      emit("neighbours", []); return;
    }
    const my = ++state.gen;
    tbody.innerHTML = "<tr><td colspan='8' class='loading'>loading…</td></tr>";
    const t0 = performance.now();
    try {
      const opts = { k: $("nb-k").value, by: $("nb-by").value, disease_class: $("nb-class").value };
      const multi = state.multi ? state.multi.slice() : null;
      const res = multi ? await api("api/neighbours_multi", rp(Object.assign({ ids: multi.join(",") }, opts)))
                        : await api("api/neighbours/" + encodeURIComponent(state.query.disease_id), rp(opts));
      if (my !== state.gen) return;
      state.rows = res.rows || [];
      state.multiInfo = multi ? { queries: res.queries || [], unknown: res.unknown || [] } : null;
      if (!multi && res.query && state.query && res.query.disease_id === state.query.disease_id) {
        state.query = Object.assign({}, state.query, res.query); renderQueryCard();
      }
      $("nb-meta").textContent = (multi ? "mean of " + (res.queries || multi).length + " diseases" +
        (res.unknown && res.unknown.length ? " (" + res.unknown.length + " not in this release)" : "") + " · " : "") + state.rows.length + " rows · " + (res.n_candidates !== undefined ? res.n_candidates + " candidates · " : "") +
        "by " + esc(res.by || $("nb-by").value) + " · " + Math.round(performance.now() - t0) + " ms";
      renderNeighbours();
      $("nb-csv").disabled = !state.rows.length;
      emit("neighbours", state.rows.map((r) => Object.assign({}, r)));
    } catch (e) {
      if (my !== state.gen) return;
      tbody.innerHTML = "";
      showErr($("nb-error"), e.message);
      emit("neighbours", []);
    }
  }
  function renderNeighbours() {
    const tbody = $("nb-table").querySelector("tbody");
    if (!state.rows.length) { tbody.innerHTML = "<tr><td colspan='8' class='muted'>no neighbours</td></tr>"; return; }
    const NO = window.DisAtlasNbOrder, on = !!(NO && $("nb-prio") && $("nb-prio").checked);
    const d = NO ? NO.displayOrder(state.rows, on) : { order: state.rows.map((_, i) => i), nMain: state.rows.length, nInf: 0 };
    const rowHtml = (i, pos) => {
      const r = state.rows[i];
      const sel = (state.b && state.b.disease_id === r.disease_id ? " sel" : "") +
        (state.highlight && state.highlight.ids.has(String(r.disease_id)) ? " hl" : "") + (r.infectious && on ? " nb-inf" : "");
      return "<tr class='row" + sel + "' data-i='" + i + "'><td class='num muted'>" + pos + "</td><td class='num'>" + esc(r.rank) + "</td><td>" + esc(r.disease_id) +
        "</td><td class='label' data-hover-id='" + esc(r.disease_id) + "'>" + esc(r.label) + (r.infectious ? " <span class='tag inf' title='" + esc(NO ? NO.TIP : "") + "'>infectious</span>" : "") +
        (state.query ? " <button type='button' class='pv-btn' data-pair='" + esc(r.disease_id) + "' title='Why are these two diseases close? Shows the shared pathways, genes and neighbour diseases'><i class='pv-ico' aria-hidden='true'></i>why</button>" : "") +
        (state.multi && !state.query ? " <button type='button' class='pv-btn' data-set='1' title='Why is this whole selection close to this disease? Shows what the selected diseases share with it, with how many of them back each row'><i class='pv-ico' aria-hidden='true'></i>why</button>" : "") +
        "</td><td>" + (r.disease_class ? "<span class='tag " + esc(r.disease_class) + "'>" + esc(r.disease_class) + "</span>" : "") +
        "</td><td>" + (r.is_cancer ? "yes" : "") + "</td><td class='num'" + perQueryTitle(r) + ">" + fmt(r.probability) + " ± " + fmt(r.probability_sd) +
        "</td><td class='num'>" + fmt(r.cosine_mean) + "</td></tr>";
    };
    let html = d.order.slice(0, d.nMain).map((i, p) => rowHtml(i, p + 1)).join("");
    if (d.nInf) {
      const infIdx = d.order.slice(d.nMain);
      const hasB = state.b && infIdx.some((i) => state.rows[i].disease_id === state.b.disease_id);
      const nHl = state.highlight ? infIdx.filter((i) => state.highlight.ids.has(String(state.rows[i].disease_id))).length : 0;
      html += "<tr class='nb-inf-head' title='" + esc(NO.TIP) + "'><td colspan='8'><button type='button' class='nb-inf-tog' aria-expanded='" +
        (state.nbInfOpen ? "true" : "false") + "'>" + (state.nbInfOpen ? "▾" : "▸") + " Infectious diseases (" + d.nInf +
        "), broadly linked through immune pathways</button> <span class='muted'>ranks " +
        infIdx.map((i) => state.rows[i].rank).slice(0, 12).join(", ") + (d.nInf > 12 ? ", …" : "") +
        (hasB ? " · contains disease B" : "") + (nHl ? " · " + nHl + " highlighted" : "") + "</span> <span class='nb-inf-i' aria-label='why'>ⓘ</span></td></tr>";
      if (state.nbInfOpen) html += infIdx.map((i, p) => rowHtml(i, d.nMain + p + 1)).join("");
    }
    tbody.innerHTML = html;
  }
  function perQueryTitle(r) {
    if (!r.per_query || !state.multiInfo) return "";
    const q = state.multiInfo.queries;
    const t = "score (5-seed mean cosine) per selected disease:\n" +
      r.per_query.slice(0, 40).map((v, i) => (q[i] ? (q[i].label || q[i].disease_id) : "?") + ": " + fmt(v)).join("\n") +
      (r.per_query.length > 40 ? "\n…" : "") + (r.probability_sd != null ? "\n(± = SD across the selected diseases)" : "");
    return " title='" + esc(t) + "'";
  }
  $("nb-table").querySelector("tbody").addEventListener("click", (e) => {
    if (e.target.closest("tr.nb-inf-head")) { state.nbInfOpen = !state.nbInfOpen; renderNeighbours(); return; }
    const tr = e.target.closest("tr.row"); if (!tr) return;
    const r = state.rows[Number(tr.dataset.i)]; if (!r) return;
    if (e.target.closest(".pv-btn")) {            // v4.12.0: explanation view; the row selection is left as it is
      e.stopPropagation();
      if (state.query && window.DisAtlasPairView) window.DisAtlasPairView.open({ disease_id: state.query.disease_id, label: state.query.label }, { disease_id: r.disease_id, label: r.label });
      else if (state.multi && window.DisAtlasPairView && window.DisAtlasPairView.openSet) window.DisAtlasPairView.openSet(state.sel, { disease_id: r.disease_id, label: r.label });   // v4.15.3: the whole selection against this row
      return;
    }
    if (state.query) state.a = state.query;
    state.b = { disease_id: r.disease_id, label: r.label, disease_class: r.disease_class, is_cancer: r.is_cancer };
    renderPairPickers(); renderNeighbours(); loadPair(); loadTrace();
    if ($("panel-pair")) $("panel-pair").scrollIntoView({ behavior: "smooth", block: "nearest" });
  });

  /* ---------- evidence trace: neighbours shared by A and B (display rules: hub rule + H51; display only) ---------- */
  var traceSeq = 0;
  const TR_KEY = "disatlas.trace.rules";
  function traceRulesOn() { try { return localStorage.getItem(TR_KEY) !== "0"; } catch (e) { return true; } }
  let BROAD = null;   // v4.8.0: broad-term rule, for the help text
  try { fetch("api/broad_terms").then((r) => (r.ok ? r.json() : null)).then((d) => { BROAD = d; }).catch(() => {}); } catch (e) { /* optional */ }
  function broadHelp() {
    const n = BROAD && BROAD.ok ? BROAD.n_terms : null, ex = BROAD && BROAD.ok ? BROAD.terms.slice(0, 3).map((t) => esc(t.label)).join(", ") : "";
    return "<p><b>Broad-term rule.</b> Very broad MONDO categories" + (n ? " (" + n + " terms" + (ex ? ", for example " + ex : "") + ")" : "") +
      " are left off the map. A term counts as broad when at least " + ((BROAD && BROAD.min_atlas_descendants) || 200) + " diseases of the atlas lie below it in the MONDO is_a graph, " +
      "so the rule follows the ontology and not the names. It is display only: the terms keep their embeddings, scores and neighbour lists, " +
      "and you can still search for them. Counts do not change either: a drug card still counts indications on hidden terms as on the map and says how many of them are hidden. Untick <i>hide broad terms</i> in the map toolbar to draw them.</p>";
  }
  function rulesHelp(R) {
    const i = (R && R.infectious) || {}, hb = (R && R.hub) || {};
    return broadHelp() + "<p><b>Hub rule.</b> Diseases linked to very many others (number of neighbours in the top 1% of all " + (hb.n_diseases ? Number(hb.n_diseases).toLocaleString() : "") +
      " diseases" + (hb.degree_p99 ? ", at least " + Math.round(hb.degree_p99) + " neighbours" : "") + "; " + (hb.n_hubs || "–") + " diseases) are shown in a lighter shade with a <i>hub</i> tag " +
      "and listed after the other rows, because almost every pair shares them. Nothing is left out: use the <i>hub diseases</i> toggle to hide or show them.</p><p><b>Infectious-disease rule.</b> Diseases in the MONDO infectious-disease branch (release " + esc(i.mondo_data_version || "–") +
      ") are listed after the others, in the same order within each group. They are not removed, and they are the list when nothing else is shared. " +
      "Their broad immune and complement links say little that is specific to the two diseases.</p><p>Both rules change only what is shown and in what order. " +
      "Scores, ranks and the map are unchanged, and both rules follow the paper's interpretation figures. Untick <i>apply display rules</i> to see every shared neighbour in score order. " +
      "The shared-neighbour list above comes from each disease's top-100 list in this release.</p>" +
      "<p><b>Shared evidence (walk trace).</b> For release v3.2.0 the panel also splits the two-step walk between A and B in the " +
      "release graph into evidence modules (pathways, phenotype, cell-type and tissue modules), genes and shared diseases, each with its " +
      "share of the walk. This is the per-pair trace from the paper's interpretation analysis, computed live for any pair. The " +
      "'broad channel similarity' row is background similarity across GO, HPA, HPO and Pfam, not a specific link.</p>" +
      "<p><b>Specificity rule.</b> With <i>most specific first</i>, rows are ordered by share × IDF, where IDF = log(N / number of " +
      "diseases the item touches). Items that touch few diseases come first, and the hub and infectious rules still apply " +
      "(Reactome infection pathways are listed last). With <i>largest share first</i>, rows are ordered by share. The shares " +
      "themselves are unchanged in both orders." + ((!R || !R.specificity || R.specificity.ok) ? "" : " (Specificity tables are not loaded here, so rows are ordered by share.)") + "</p>";
  }
  // v4.10.0: hub rows are shown (lighter shade, 'hub' tag, rule in the tooltip); the legend toggle hides/shows them
  const SHD = () => window.DisAtlasShading || null;
  function hubTip(r) { const S = SHD(); return (r && r.hub_tooltip) || (S ? S.tip("hub") : "Hub disease (top 1% by number of neighbours)"); }
  function hubShown() { const S = SHD(); return !S || S.isShown("hub"); }
  function hubTag(r) { return " <span class='tag hub' title='" + esc(hubTip(r)) + "'>hub</span>"; }
  function hubToggle(n) { const S = SHD(); return n && S ? " " + S.legendHtml({ hub: n, holdout: 0 }, "tr-sh") : ""; }
  async function loadTrace() {
    const box = $("tr-box"); if (!box) return;
    const A = state.query, B = state.b;
    if (!A || !B || state.multi || A.disease_id === B.disease_id) { box.hidden = true; return; }
    box.hidden = false; const my = ++traceSeq, on = traceRulesOn(); $("tr-rules").checked = on;
    $("tr-title").textContent = (A.label || A.disease_id) + " and " + (B.label || B.disease_id);
    $("tr-body").innerHTML = "<p class='loading'>finding shared neighbours…</p>";
    try {
      const r = await api("api/pair_shared", rp({ a: A.disease_id, b: B.disease_id, k: 100, rules: on ? 1 : 0 }));
      if (my !== traceSeq) return;
      $("tr-help").innerHTML = rulesHelp(r.display_rules);
      const allRows = r.rows || [], nHub = allRows.filter((x) => x.hub).length;
      const rows = hubShown() ? allRows : allRows.filter((x) => !x.hub);
      let firstInf = rows.findIndex((x) => x.infectious);
      const body = rows.slice(0, 15).map((x, i) => (on && i === firstInf && i > 0 ? "<li class='tr-sep meta'>Infectious diseases (listed after disease-specific ones)</li>" : "") +
        "<li class='" + (x.infectious ? "tr-inf" : "") + (x.hub ? " tr-hub sh-hub" : "") + "'>" + esc(x.label || x.disease_id) +
        (x.infectious ? " <span class='tag inf'>infectious</span>" : "") + (x.hub ? hubTag(r) : "") +
        " <span class='meta'>score " + fmt(x.probability_a) + " with A, " + fmt(x.probability_b) + " with B</span></li>").join("");
      $("tr-body").innerHTML = (rows.length ? "<ol class='tr-list'>" + body + "</ol>" : "<p class='muted'>No neighbour in common in the two top-100 lists.</p>") +
        "<p class='meta'>" + r.n_shared + " shared in the two top-100 lists" + (rows.length > 15 ? ", first 15 shown" : "") +
        (nHub ? " · " + nHub + " hub disease" + (nHub === 1 ? "" : "s") + (hubShown() ? " (shaded)" : " (hidden by your toggle)") : "") +
        (r.n_infectious ? " · " + r.n_infectious + " infectious" : "") + "</p>" + hubToggle(nHub);
      state.trace = { a: A.disease_id, b: B.disease_id, rules_on: on, n_shared: r.n_shared, n_hubs: nHub, n_hidden_hubs: 0, hubs_hidden_by_user: !hubShown() && nHub > 0, n_infectious: r.n_infectious,
                      shown: rows.slice(0, 15).map((x) => ({ disease_id: x.disease_id, label: x.label, infectious: x.infectious, hub: x.hub })) };
      loadWalk(A, B, on);
    } catch (e) { if (my === traceSeq) $("tr-body").innerHTML = "<p class='error'>" + esc(e.message) + "</p>"; }
  }

  /* ---------- walk-mass trace: shared evidence modules, genes, diseases (H54 specificity rule; display only) ---------- */
  var walkSeq = 0;
  const TW_KEY = "disatlas.trace.rank";
  function walkRank() { try { return localStorage.getItem(TW_KEY) === "contribution" ? "contribution" : "specificity"; } catch (e) { return "specificity"; } }
  function pct(x) { return x == null ? "–" : (100 * x < 0.1 ? "<0.1" : (100 * x).toFixed(1)) + "%"; }
  async function loadWalk(A, B, on) {
    const body = $("tw-body"); if (!body) return;
    const my = ++walkSeq, rank = walkRank(); $("tw-rank").value = rank;
    body.innerHTML = "<p class='loading'>tracing shared evidence…</p>";
    try {
      const r = await api("api/pair_trace", rp({ a: A.disease_id, b: B.disease_id, rules: on ? 1 : 0, rank: rank, top: 8 }));
      if (my !== walkSeq) return;
      if (!r.available) { body.innerHTML = "<p class='muted'>" + esc(r.reason || "Shared evidence is not available here.") + "</p>"; if (state.trace) state.trace.walk = { available: false }; return; }
      const li = (x, kind) => {
        const inf = kind === "nb" ? x.infectious : x.reactome_infectious;
        const name = kind === "nb" ? (x.label || x.neighbour) : (x.label || x.item);
        const tag = x.item === "BROAD" ? " <span class='tag'>broad</span>" : (kind === "mod" && x.type ? " <span class='meta'>" + esc(x.type) + "</span>" : "");
        const hub = kind === "nb" && x.hub;
        return "<li class='" + (inf ? "tr-inf" : "") + (hub ? " tr-hub sh-hub" : "") + "'>" + esc(name) + tag + (inf ? " <span class='tag inf'>infectious</span>" : "") + (hub ? hubTag(r) : "") +
          " <span class='meta'>" + pct(x.frac_of_M2) + " of shared walk mass</span></li>";
      };
      const col = (t, rows, kind, n) => "<div class='tw-col'><div class='meta'><b>" + t + "</b> (" + n + ")</div>" +
        (rows.length ? "<ol class='tr-list'>" + rows.map((x) => li(x, kind)).join("") + "</ol>" : "<p class='muted'>none</p>") + "</div>";
      body.innerHTML = "<div class='tw-cols'>" + col("Evidence modules", r.modules, "mod", r.n_total.modules) + col("Genes", r.genes, "gene", r.n_total.genes) +
        col("Shared diseases", hubShown() ? r.neighbours : r.neighbours.filter((x) => !x.hub), "nb", r.n_total.neighbours) + "</div><p class='meta'>Order: " +
        (on ? (r.rank === "specificity" ? "most specific first (share × IDF), infectious after" : "largest share first, infectious diseases after") : "largest share first (rules off)") +
        (r.n_hubs ? " · " + r.n_hubs + " hub disease" + (r.n_hubs === 1 ? "" : "s") + (hubShown() ? " shaded" : " hidden by your toggle") : "") +
        (r.has_pair_specific ? "" : " · nothing specific to this pair beyond broad and infectious links") + "</p>";
      if (state.trace) state.trace.walk = { available: true, rank: r.rank, rules_on: on, broad_frac: r.broad_frac, n_total: r.n_total, n_hubs: r.n_hubs || 0, n_hidden_hubs: 0,
        modules: r.modules.map((x) => ({ label: x.label, type: x.type, share: x.frac_of_M2, infectious: !!x.reactome_infectious })),
        genes: r.genes.map((x) => ({ symbol: x.label, share: x.frac_of_M2 })),
        diseases: r.neighbours.map((x) => ({ disease_id: x.neighbour, label: x.label, share: x.frac_of_M2, infectious: !!x.infectious, hub: !!x.hub })) };
    } catch (e) { if (my === walkSeq) body.innerHTML = "<p class='error'>" + esc(e.message) + "</p>"; }
  }
  if ($("tw-rank")) $("tw-rank").addEventListener("change", () => { try { localStorage.setItem(TW_KEY, $("tw-rank").value); } catch (e) {} loadTrace(); });
  document.addEventListener("click", (e) => {
    const t = e.target.closest && e.target.closest(".sh-toggle.tr-sh"); if (!t || !SHD()) return;
    SHD().toggle(t.dataset.sh);
  });
  window.addEventListener("disatlas:shading", (e) => { if (e.detail && e.detail.kind === "hub" && state.query && state.b) loadTrace(); });
  if ($("tr-rules")) $("tr-rules").addEventListener("change", () => { try { localStorage.setItem(TR_KEY, $("tr-rules").checked ? "1" : "0"); } catch (e) {} loadTrace(); });
  document.addEventListener("click", (e) => { const b = e.target.closest(".tr-help-b"); if (!b) return; const h = $("tr-help"); h.hidden = !h.hidden; b.setAttribute("aria-expanded", String(!h.hidden)); });
  ["nb-k", "nb-by", "nb-class"].forEach((id) => $(id).addEventListener("change", loadNeighbours));
  if ($("nb-prio") && window.DisAtlasNbOrder) {      // H51 display toggle; remembered in this browser; order only, never scores
    $("nb-prio").checked = window.DisAtlasNbOrder.isOn();
    $("nb-prio").addEventListener("change", () => {
      window.DisAtlasNbOrder.setOn($("nb-prio").checked); renderNeighbours();
      emit("neighbours", state.rows.map((r) => Object.assign({}, r)));
    });
  }

  function csvCell(v) {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  $("nb-csv").addEventListener("click", () => {
    if (!state.rows.length || !(state.query || state.multi)) return;
    const cols = ["rank", "disease_id", "label", "disease_class", "is_cancer", "probability", "probability_sd", "cosine_mean", "infectious"];
    const qs = state.multiInfo ? state.multiInfo.queries : [];
    const lines = [cols.concat(qs.map((q) => "score_" + q.disease_id)).join(",")].concat(state.rows.map((r) =>
      cols.map((c) => csvCell(r[c])).concat(qs.map((_, i) => csvCell(r.per_query ? r.per_query[i] : ""))).join(",")));
    const blob = new Blob([lines.join("\n") + "\n"], { type: "text/csv" });
    const a = document.createElement("a");
    const safeId = state.query ? String(state.query.disease_id).replace(/[^A-Za-z0-9_.-]/g, "_") : "mean_of_" + state.multi.length;
    a.href = URL.createObjectURL(blob);
    a.download = "disatlas_" + state.release + "_" + safeId + "_neighbours_" + $("nb-by").value +
      ($("nb-class").value ? "_" + $("nb-class").value : "") + "_k" + $("nb-k").value + ".csv";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  /* ---------- panel 3: pair ---------- */
  function renderPairPickers() {
    if (!$("pair-a") || !$("pair-b")) return;          // pair panel removed from the page
    $("pair-a").className = "card" + (state.a ? "" : " muted"); $("pair-a").innerHTML = diseaseHtml(state.a);
    $("pair-b").className = "card" + (state.b ? "" : " muted"); $("pair-b").innerHTML = diseaseHtml(state.b);
  }
  let pairSeq = 0;
  async function loadPair() {
    const out = $("pair-result");
    if (!out) return;                                   // pair panel removed from the page
    showErr($("pair-error"), "");
    if (!state.a || !state.b) { out.innerHTML = "<p class='muted'>Pick diseases A and B.</p>"; return; }
    const my = ++pairSeq;
    out.innerHTML = "<p class='loading'>scoring…</p>";
    try {
      const res = await api("api/pair", rp({ a: state.a.disease_id, b: state.b.disease_id }));
      if (my !== pairSeq) return;
      state.pairRes = { a: res.a && res.a.disease_id, b: res.b && res.b.disease_id, probability: res.probability, probability_sd: res.probability_sd };
      if (res.a && state.a && res.a.disease_id === state.a.disease_id) state.a = Object.assign({}, state.a, res.a);
      if (res.b && state.b && res.b.disease_id === state.b.disease_id) state.b = Object.assign({}, state.b, res.b);
      renderPairPickers();
      const per = res.per_seed || {};
      const bars = Object.keys(per).map((s) => {
        const p = Number(per[s]); const w = isNaN(p) ? 0 : Math.max(0, Math.min(1, (p + 1) / 2)) * 100;   // cosine -1..1 -> 0..100%
        return "<div class='bar-row'><span class='meta'>seed " + esc(s) + "</span><div class='bar-track'><div class='bar-fill' style='width:" +
          w.toFixed(1) + "%'></div></div><span class='num'>" + fmt(p) + "</span></div>";
      }).join("");
      out.innerHTML = "<div class='bigprob'>score = " + fmt(res.probability) + " <span class='meta'>± " + fmt(res.probability_sd) + " (5-seed mean cosine, sd across seeds)</span></div>" +
        "<div>cosine (mean over seeds): <b>" + fmt(res.cosine_mean) + "</b></div>" +
        "<div class='bars'>" + (bars || "<span class='muted'>no per-seed values</span>") + "</div>";
    } catch (e) {
      if (my !== pairSeq) return;
      out.innerHTML = ""; showErr($("pair-error"), e.message);
    }
  }

  /* ---------- panel 4: info ---------- */
  async function loadInfo() {
    const body = $("info-body");
    showErr($("info-error"), "");
    body.className = "loading"; body.textContent = "loading release info…";
    try {
      const info = await api("api/info", rp());
      const reg = info.registry || {}; const g = info.graph || {};
      const relEntry = state.releases.find((r) => r.version === state.release) || {};
      const seeds = Array.isArray(info.seeds) ? info.seeds.join(", ") : info.seeds;
      const kv = [
        ["version", info.version], ["name", info.name], ["design", reg.design || relEntry.design],
        ["frozen_on", info.frozen_on || reg.frozen_on || relEntry.frozen_on], ["seeds", seeds],
        ["ensemble", typeof info.ensemble === "object" ? JSON.stringify(info.ensemble) : info.ensemble],
        ["graph nodes / edges", (g.n_nodes !== undefined ? g.n_nodes : "—") + " / " + (g.n_edges !== undefined ? g.n_edges : "—")],
        ["graph sha256", g.graph_file_sha256], ["git commit", info.git_commit], ["git branch", info.git_branch],
        ["n_embedded / n_labelled", (info.n_embedded !== undefined ? info.n_embedded : "—") + " / " + (info.n_labelled !== undefined ? info.n_labelled : "—")],
        ["package_dir", info.package_dir],
      ];
      let html = "<dl class='kv'>" + kv.map(([k, v]) => "<dt>" + esc(k) + "</dt><dd>" + esc(v === undefined || v === null ? "—" : v) + "</dd>").join("") + "</dl>";
      const docs = info.docs || {};
      Object.keys(docs).forEach((name) => {
        html += "<h3>" + esc(name) + "</h3><pre class='doc'>" + esc(docs[name]) + "</pre>";
      });
      body.className = ""; body.innerHTML = html;
    } catch (e) {
      body.className = "muted"; body.textContent = "";
      showErr($("info-error"), e.message);
    }
  }

  /* ---------- releases ---------- */
  function setReleaseStatus(msg, loading) {
    $("release-status").textContent = msg || "";
    $("release-status").className = "meta" + (loading ? " loading" : "");
  }
  async function activateRelease(version) {
    state.release = version;
    $("footer-release").textContent = version;
    const u = new URL(window.location.href);
    u.searchParams.set("release", version);
    history.replaceState(null, "", u.toString());
    const sel = $("release-select");
    sel.disabled = true;
    setReleaseStatus("loading release " + version + "…", true);
    const t0 = performance.now();
    // Warm the release (first load can take several seconds) before fanning out.
    try {
      await api("api/info", rp());
      setReleaseStatus("loaded in " + ((performance.now() - t0) / 1000).toFixed(1) + " s");
    } catch (e) {
      setReleaseStatus("");
      showErr($("info-error"), e.message);
    }
    sel.disabled = false;
    if (state.release !== version) return;
    loadInfo();
    loadNeighbours();
    loadPair();
    emit("release", version);
  }

  /* ---------- highlight (driven by chat / map) ---------- */
  function setHighlight(ids, opts) {
    const list = (Array.isArray(ids) ? ids : []).map(String).filter(Boolean);
    if (!list.length) { clearHighlight(); return; }
    const label = (opts && opts.label) ? String(opts.label) : "";
    state.highlight = { ids: new Set(list), label: label };
    $("highlight-text").textContent = "Highlighted " + list.length + " disease" + (list.length === 1 ? "" : "s") +
      (label ? ": " + label : "");
    $("highlight-text").title = $("highlight-text").textContent;
    const quiet = !!(opts && opts.quiet);   // v4.10.10: gene / pathway / process results use the Biology card, not this bar
    $("highlight-bar").hidden = quiet;
    placeHighlightBar(!quiet);
    renderNeighbours();
    emit("highlight", { ids: list.slice(), label: label });
  }
  function clearHighlight() {
    if (!state.highlight) return;
    state.highlight = null;
    $("highlight-bar").hidden = true;
    placeHighlightBar(false);
    renderNeighbours();
    emit("highlight", null);
  }
  $("highlight-clear").addEventListener("click", clearHighlight);
  // v4.5.3: the highlight notice sits over the bottom-left of the embedding, above the Clusters/Drug/Biology tabs
  function placeHighlightBar(on) {
    const bar = $("highlight-bar"), wrap = document.querySelector("#map-panel .map-canvas-wrap");
    if (!bar || !wrap) return;
    if (bar.parentNode !== wrap) { bar.classList.add("in-map"); wrap.appendChild(bar); }
    wrap.classList.toggle("has-hl", !!on);
  }

  /* ---------- chat dock toggle ---------- */
  (function () {
    // v4.3.6: the Assistant button was removed; the assistant is always docked (a stale "collapsed" flag is cleared)
    const btn = $("chat-toggle") || document.createElement("button");
    const KEY = "disatlas.chatCollapsed";
    try { localStorage.removeItem(KEY); } catch (e) { /* storage unavailable */ }
    function apply(collapsed) {
      document.body.classList.toggle("chat-collapsed", collapsed);
      btn.setAttribute("aria-expanded", collapsed ? "false" : "true");
    }
    let collapsed = false;
    try { collapsed = localStorage.getItem(KEY) === "1"; } catch (e) { /* storage unavailable */ }
    apply(collapsed);
    btn.addEventListener("click", () => {
      collapsed = !collapsed; apply(collapsed);
      try { localStorage.setItem(KEY, collapsed ? "1" : "0"); } catch (e) { /* ignore */ }
    });
  })();

  /* ---------- public integration API (used by map.js / chat.js) ---------- */
  window.DisAtlas = Object.freeze({
    get release() { return state.release; },
    get query() { return state.query ? Object.assign({}, state.query) : null; },
    onReleaseChange: (cb) => subscribe("release", cb),
    onQueryChange: (cb) => subscribe("query", cb),
    onNeighbours: (cb) => subscribe("neighbours", cb),
    onHighlight: (cb) => subscribe("highlight", cb),
    onSelectionChange: (cb) => subscribe("selection", cb),
    get selection() { return state.sel.map((x) => Object.assign({}, x)); },
    get topkActive() { return state.topk; },
    maxSelection: MAX_SEL,
    toggleSelect: (d) => toggleSelect(d),
    clearSelection: () => setSelection([]),
    topK: () => { if (!state.sel.length) return 0; state.topk = true; emitSel(); runTopK(); return state.sel.length; },
    select: async (ids, mode, notes) => {
      ids = (ids || []).map(String); notes = notes || {};
      const cur = new Map(state.sel.map((x) => [x.disease_id, x]));
      let next;
      if (mode === "remove") next = state.sel.filter((x) => ids.indexOf(x.disease_id) < 0);
      else {
        const add = [];
        for (const id of ids) add.push(cur.get(id) || await resolveDisease(id));
        next = mode === "replace" ? add : state.sel.concat(add);
      }
      next = next.map((x) => (notes[x.disease_id] !== undefined ? Object.assign({}, x, { note: String(notes[x.disease_id] || "").slice(0, 120) || undefined }) : x));
      Object.keys(notes).forEach((id) => { if (!next.some((x) => x.disease_id === id) && cur.has(id)) { /* note on a removed tag: ignore */ } });
      return setSelection(next);
    },
    setQuery: async (id) => { const d = await lookupDisease(id); setQuery(d); return d; },
    clearQuery: () => { if (state.query) setQuery(null); },
    setPairA: async (id) => {
      state.a = await lookupDisease(id); renderPairPickers(); loadPair(); return state.a;
    },
    setPairB: async (id) => {
      state.b = await lookupDisease(id); renderPairPickers(); renderNeighbours(); loadPair(); loadTrace(); return state.b;
    },
    highlight: (ids, opts) => setHighlight(ids, opts),
    clearHighlight: () => clearHighlight(),
    pageState: () => {
      const pr = state.pairRes && state.a && state.b && state.pairRes.a === state.a.disease_id && state.pairRes.b === state.b.disease_id ? state.pairRes : null;
      const sl = (d) => (d ? { disease_id: d.disease_id, label: d.label } : null);
      return {
        releases: (state.releases || []).filter((r) => r.available !== false).map((r) => r.version),
        pair: (state.a || state.b) ? { a: state.a && state.a.disease_id, b: state.b && state.b.disease_id, a_label: state.a && state.a.label, b_label: state.b && state.b.label,
                                        probability: pr ? pr.probability : null, probability_sd: pr ? pr.probability_sd : null } : null,
        selection: { n: state.sel.length, top_k_active: state.topk, max: MAX_SEL,
                     diseases: state.sel.slice(0, 60).map((x) => Object.assign({ disease_id: x.disease_id, label: x.label }, x.note ? { note: x.note } : {})) },
        neighbours: (state.query || state.multi) ? { mode: state.multi ? "mean over " + state.multi.length + " selected diseases" : "single query disease",
          k: Number($("nb-k").value), by: $("nb-by").value, disease_class: $("nb-class").value || "all", n_rows: state.rows.length,
          prioritise: !!($("nb-prio") && $("nb-prio").checked), n_infectious: state.rows.filter((r) => r.infectious).length,
          rows: state.rows.slice(0, 25).map((r) => ({ rank: r.rank, disease_id: r.disease_id, label: r.label, disease_class: r.disease_class, infectious: !!r.infectious,
                                                       probability: r.probability != null ? Math.round(r.probability * 1e4) / 1e4 : null })) } : null,
        shared_neighbours: state.trace && state.b && state.trace.b === state.b.disease_id ? Object.assign({ note: "display rules " + (state.trace.rules_on ? "on: hub diseases shown shaded and listed after the others (flag hub=true), infectious diseases after the others" : "off: every shared neighbour in score order") + "; scores unchanged" }, state.trace) : null,
        highlight: state.highlight ? { n: state.highlight.ids.size, label: state.highlight.label, ids: Array.from(state.highlight.ids).slice(0, 50) } : null,
        selected_pair_rows: [sl(state.a), sl(state.b)],
      };
    },
    setRelease: async (v) => {
      const sel = $("release-select");
      if (!(state.releases || []).some((r) => r.version === v && r.available !== false)) throw new Error("unknown release " + v);
      if (state.release === v) return v;
      sel.value = v; await activateRelease(v); return v;
    },
    setNeighbourOptions: (o) => {
      o = o || {};
      if (o.k != null) $("nb-k").value = String(o.k);
      if (o.by) $("nb-by").value = o.by;
      if (o.disease_class) $("nb-class").value = o.disease_class === "all" ? "" : o.disease_class;
      loadNeighbours();
    },
  });

  document.addEventListener("click", (e) => { if (e.target.closest && e.target.closest(".q-clear")) { e.preventDefault(); if (state.query || state.sel.length) setQuery(null); } });
  // v4.15.3: entry points for a selection of several diseases (the card only offers them for two or more)
  document.addEventListener("click", (e) => {
    const t = e.target.closest && e.target.closest(".q-brief, .q-why, .q-whyset"); if (!t) return;
    if (state.sel.length < 2) return;
    if (t.classList.contains("q-brief")) { if (window.DisAtlasGuide) window.DisAtlasGuide.briefSet(state.sel); return; }
    // v4.15.6: "Why" explains the selection on its own (no target disease, no picker); "Why close to…" below keeps the target picker
    if (t.classList.contains("q-whyset")) { if (window.DisAtlasPairView && window.DisAtlasPairView.openSelectionWhy) window.DisAtlasPairView.openSelectionWhy(state.sel); return; }
    const w = $("query-card").querySelector(".q-target"); if (!w) return;
    w.hidden = !w.hidden;
    if (w.hidden) return;
    if (!w.firstChild) makeSearch(w, "target disease (what is the selection close to?)…", (d) => {
      if (!d || !d.disease_id) return; w.hidden = true;
      if (window.DisAtlasPairView && window.DisAtlasPairView.openSet) window.DisAtlasPairView.openSet(state.sel, { disease_id: String(d.disease_id), label: d.label });
    });
    const inp = w.querySelector("input"); if (inp) inp.focus();
  });
  // the confidence panel offers to split a mixed selection: show the members on the map and keep them selected for re-picking
  window.addEventListener("disatlas:set-split", (e) => {
    const ids = ((e && e.detail && e.detail.ids) || []).map(String); if (ids.length < 2) return;
    window.DisAtlas.select(ids, "replace").then(() => window.DisAtlas.highlight(ids, { label: "selection to split" })).catch(() => {});
  });
  // v4.14.2: Esc is handled in agent_bridge.js, where it runs the same action as the Clear All button

  async function init() {
    // v4.3.5: picking in the Disease box ADDS to the selection (never clears it); Top-K is shown for the whole selection
    makeSearch($("search-query"), "Disease (name or id)…", (d) => {
      if (!d || !d.disease_id) return;
      const id = String(d.disease_id);
      if (state.sel.some((x) => x.disease_id === id)) { setSelection(state.sel, { topk: true }); return; }
      setSelection(state.sel.concat([d]), { topk: true });
    });
  try { $("search-query").querySelector("input").title = "Pick a disease: it is added to the selection and the Top-K is updated"; } catch (e) { /* ignore */ }
    if ($("search-a")) makeSearch($("search-a"), "disease A…", (d) => { state.a = d; renderPairPickers(); loadPair(); });
    if ($("search-b")) makeSearch($("search-b"), "disease B…", (d) => { state.b = d; renderPairPickers(); renderNeighbours(); loadPair(); });
    renderPairPickers(); loadPair();
    const sel = $("release-select");
    try {
      const res = await api("api/releases");
      state.releases = res.releases || [];
      state.defaultRelease = res.default;
      sel.innerHTML = state.releases.map((r) => {
        const lab = r.version + (r.default ? " (default)" : "") + (r.available === false ? " — unavailable" : "");
        return "<option value='" + esc(r.version) + "'" + (r.available === false ? " disabled" : "") + ">" + esc(lab) + "</option>";
      }).join("");
      const want = new URL(window.location.href).searchParams.get("release");
      const ok = (v) => state.releases.some((r) => r.version === v && r.available !== false);
      let v = want && ok(want) ? want : (ok(res.default) ? res.default : (state.releases.find((r) => r.available !== false) || {}).version);
      if (want && !ok(want)) setReleaseStatus("release '" + want + "' unavailable; using " + v);
      if (!v) { showErr($("info-error"), "No available releases."); return; }
      sel.value = v;
      sel.addEventListener("change", () => activateRelease(sel.value));
      await activateRelease(v);
    } catch (e) {
      sel.innerHTML = "<option>error</option>";
      setReleaseStatus("");
      showErr($("info-error"), "Could not load releases: " + e.message);
      $("info-details").open = true;
    }
  }
  init();
})();
