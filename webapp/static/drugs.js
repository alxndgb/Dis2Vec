/* DisAtlas drug query (Query panel, above the map).
   Search a drug -> GET api/drug?id=&release= -> dispatches 'disatlas:drug' {drug, rows} to map.js,
   which draws one symbol per on-map disease by development status. Uses only window.DisAtlas. */
(function () {
  "use strict";
  const SYM = { approved: "★", phase4: "●", phase3: "▲", phase2: "■", phase1: "◆", other: "✕" };
  const COL = { approved: "#009E73", phase4: "#56B4E9", phase3: "#0072B2", phase2: "#E69F00", phase1: "#CC79A7", other: "#777777" };
  const ORDER = ["approved", "phase4", "phase3", "phase2", "phase1", "other"];
  const KIND_LBL = { approved: "approved", phase4: "phase 4", phase3: "phase 3", phase2: "phase 2", phase1: "phase 1", other: "trial" };
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let cur = null, data = null, hidden = new Set();
  window.DisAtlasDrugStyle = { SYM: SYM, COL: COL, ORDER: ORDER };
  // v4.10.0: hub-disease and benchmark-holdout links are shown (shaded + tagged); shading.js toggles hide/show them
  const SHD = () => window.DisAtlasShading || null;
  const shVisible = (r) => { const S = SHD(); return !S || S.visible(r); };
  const statusRows = () => (data ? data.on_map.filter((r) => !hidden.has(r.status)) : []);
  const visibleRows = () => statusRows().filter(shVisible);

  // v4.14.1: outside links (ChEMBL, DrugBank, Wikipedia, PubChem) and a one-line mechanism of action from ChEMBL, looked up in the browser;
  // when ChEMBL cannot be reached or has no mechanism the line says so and the links remain
  const drugName = (d) => String((d && d.label) || "").split(",")[0].replace(/\s*\(.*$/, "").trim();
  const chemblIdOf = (d) => {
    const all = [d && d.compound_id].concat(((d && d.aliases) || []).map((a) => a.compound_id));
    for (const x of all) { const m = /CHEMBL:?\s*(?:CHEMBL)?(\d+)/i.exec(String(x || "")); if (m) return "CHEMBL" + m[1]; }
    return null;
  };
  function extLinksHtml(d) {
    const q = encodeURIComponent(drugName(d)), cid = chemblIdOf(d);
    const tag = (u, name, tip) => '<a class="drug-ext-tag" href="' + esc(u) + '" target="_blank" rel="noopener noreferrer" title="' + esc(tip) + '">' + name + " ↗</a>";
    return tag(cid ? "https://www.ebi.ac.uk/chembl/compound_report_card/" + cid + "/" : "https://www.ebi.ac.uk/chembl/g/#search_results/all/query=" + q, "ChEMBL", cid ? "ChEMBL compound report card " + cid : "Search ChEMBL for this drug") +
      tag("https://go.drugbank.com/unearth/q?searcher=drugs&query=" + q, "DrugBank", "Search DrugBank for this drug") +
      tag("https://en.wikipedia.org/wiki/Special:Search?search=" + q, "Wikipedia", "Search Wikipedia for this drug") +
      tag("https://pubchem.ncbi.nlm.nih.gov/#query=" + q, "PubChem", "Search PubChem for this drug");
  }
  const moaCache = {};
  function moaFor(d) {
    const key = d.compound_id;
    if (!(key in moaCache)) {
      const get = async (u) => { const r = await fetch(u, { headers: { Accept: "application/json" } }); if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); };
      moaCache[key] = (async () => {
        let cid = chemblIdOf(d);
        if (!cid) {
          const s = await get("https://www.ebi.ac.uk/chembl/api/data/molecule/search.json?q=" + encodeURIComponent(drugName(d)) + "&limit=5");
          const nm = drugName(d).toLowerCase(), m = (s.molecules || []).find((x) => String(x.pref_name || "").toLowerCase() === nm);
          cid = m ? m.molecule_chembl_id : null;       // only an exact name match is trusted
        }
        if (!cid) return null;
        const r = await get("https://www.ebi.ac.uk/chembl/api/data/mechanism.json?molecule_chembl_id=" + cid + "&limit=20");
        const seen = new Set(), out = [];
        (r.mechanisms || []).forEach((x) => { const t = String(x.mechanism_of_action || "").trim(); if (t && !seen.has(t.toLowerCase())) { seen.add(t.toLowerCase()); out.push(t); } });
        return out.length ? out.slice(0, 3).join("; ") : null;
      })().catch(() => null);
    }
    return moaCache[key];
  }
  function fillMoa(d) {
    const card = $("drug-card"), el = card && card.querySelector ? card.querySelector(".drug-moa") : null; if (!el) return;
    el.textContent = "Mechanism: looking up in ChEMBL…";
    moaFor(d).then((t) => {
      if (!data || data.compound_id !== d.compound_id) return;
      const e2 = card.querySelector(".drug-moa"); if (!e2) return;
      e2.textContent = t ? "Mechanism: " + t + " (ChEMBL)" : "Mechanism: not found in ChEMBL; see the links.";
    });
  }
  window.DisAtlasDrugLinks = Object.freeze({ html: extLinksHtml, chemblIdOf: chemblIdOf, drugName: drugName });

  async function api(path, params) {
    const u = new URL(path, window.location.href);
    Object.entries(params || {}).forEach(([k, v]) => { if (v != null && v !== "") u.searchParams.set(k, v); });
    const r = await fetch(u.toString(), { headers: { Accept: "application/json" } });
    let b = null; try { b = await r.json(); } catch (e) { /* non-JSON */ }
    if (!r.ok) throw new Error(((b && b.detail) || r.statusText) + " (HTTP " + r.status + ")");
    return b;
  }
  const release = () => (window.DisAtlas && window.DisAtlas.release) || "";

  function emit() {
    const S = SHD(), rows = visibleRows(), all = statusRows();
    if (S) S.setHoldoutIds(data ? data.on_map.filter((r) => r.holdout === true).map((r) => r.disease_id) : []);
    const sh = S && data ? { counts: S.counts(all), shown: { hub: S.isShown("hub"), holdout: S.isShown("holdout") } } : null;
    window.dispatchEvent(new CustomEvent("disatlas:drug", { detail: data ? { drug: { id: data.compound_id, label: data.label }, rows: rows, shading: sh } : null }));
  }
  // v4.3.5: drug details float over the map in a card like the "Start from biology" results: drag by the header, collapse, close (= clear drug)
  let dpop = null;
  function drugPop() {
    const MD = window.DisAtlasModes, wrap = (MD && MD.dock("drug")) || document.querySelector("#map-panel .map-canvas-wrap"), card = $("drug-card");
    if (!wrap || !card) return null;
    if (dpop) { if (dpop.parentNode !== wrap) { wrap.appendChild(dpop); dpop.classList.toggle("docked", wrap.classList.contains("ctx-dock")); } return dpop; }
    dpop = document.createElement("div"); dpop.className = "gd-pop drug-pop" + (wrap.classList.contains("ctx-dock") ? " docked" : ""); dpop.hidden = true; dpop.setAttribute("role", "dialog");
    dpop.innerHTML = '<div class="gd-pop-head"><i class="qico-inline ico-drug" aria-hidden="true"></i><span class="gd-pop-title">Drug</span>' +
      '<button type="button" class="gd-pop-min" title="Collapse / expand" aria-label="Collapse">\u2013</button>' +
      '<button type="button" class="gd-pop-x" title="Remove drug from map" aria-label="Close">\u00d7</button></div><div class="gd-pop-body"></div>';
    wrap.appendChild(dpop);
    dpop.querySelector(".gd-pop-body").appendChild(card);
    dpop.querySelector(".gd-pop-x").onclick = () => clearDrug();
    const minB = dpop.querySelector(".gd-pop-min");
    minB.onclick = () => { const c = dpop.classList.toggle("collapsed"); minB.textContent = c ? "\u25a2" : "\u2013"; minB.title = c ? "Expand" : "Collapse"; };
    const head = dpop.querySelector(".gd-pop-head"); let drag = null;
    head.addEventListener("pointerdown", (e) => {
      if (e.target.closest("button") || dpop.classList.contains("docked")) return;
      const r = dpop.getBoundingClientRect(), w = wrap.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top, w: w };
      try { head.setPointerCapture(e.pointerId); } catch (x) { /* older browsers */ }
      e.preventDefault(); e.stopPropagation();
    });
    head.addEventListener("pointermove", (e) => {
      if (!drag) return;
      dpop.style.left = Math.max(0, Math.min(drag.w.width - 60, e.clientX - drag.w.left - drag.dx)) + "px";
      dpop.style.right = "auto";
      dpop.style.top = Math.max(0, Math.min(drag.w.height - 30, e.clientY - drag.w.top - drag.dy)) + "px";
    });
    head.addEventListener("pointerup", () => { drag = null; });
    ["pointerdown", "mousedown", "wheel", "dblclick", "click"].forEach((t) => dpop.addEventListener(t, (e) => e.stopPropagation()));
    return dpop;
  }
  function showPop(on, title) {
    const p = drugPop(); if (!p) return;
    const MD = window.DisAtlasModes;
    if (MD) { if (on) { if (p.hidden || title != null) MD.activate("drug", title || (cur && cur.label)); } else MD.deactivate("drug"); }
    p.hidden = !on;
    if (title != null) { const t = p.querySelector(".gd-pop-title"); if (t) { t.textContent = title; t.title = title; } }
    if (on) { p.classList.remove("collapsed"); const mb = p.querySelector(".gd-pop-min"); if (mb) { mb.textContent = "\u2013"; mb.title = "Collapse"; } }
  }
  function render() {
    const card = $("drug-card"); if (!card) return;
    if (!cur) { card.className = "card muted"; card.innerHTML = "No drug selected."; showPop(false); updateSummary(); return; }
    if (!data) { card.className = "card"; card.textContent = "Loading " + cur.label + "…"; showPop(true, cur.label); return; }
    // v4.4: compact chips (they are the map legend and the show/hide filters); off-map counts only in the tooltip
    const chips = ORDER.filter((s) => data.counts[s] || data.off_map[s]).map((s) =>
      '<button type="button" class="drug-chip' + (hidden.has(s) ? " off" : "") + '" data-st="' + s + '" title="' + esc(data.status_labels[s]) + ": " + data.counts[s] + " on the map" +
      (data.off_map[s] ? ", " + data.off_map[s] + " not embedded in this release" : "") + ' · click to show / hide">' +
      '<span class="sym" style="color:' + COL[s] + '">' + SYM[s] + "</span>" + esc(data.status_labels[s]) + " <b>" + data.counts[s] + "</b></button>").join("");
    const rank = (r) => ORDER.indexOf(r.status);
    const S = SHD(), shc = S ? S.counts(statusRows()) : { hub: 0, holdout: 0 };
    const shLegend = S && (shc.hub || shc.holdout) ? '<div class="drug-sh">' + S.legendHtml(shc, "drug-sh-t") + "</div>" : "";
    const rows = visibleRows().slice().sort((x, y) => rank(x) - rank(y) || (y.n_trials || 0) - (x.n_trials || 0) || String(x.label).localeCompare(String(y.label)));
    const top = rows.slice(0, 400).map((r) =>
      '<li' + (S && S.classes(r) ? ' class="' + S.classes(r) + '"' : "") + '><a href="#" data-id="' + esc(r.disease_id) + '" data-hover-id="' + esc(r.disease_id) + '" title="' + esc(r.label) + " · " + esc(r.disease_id) + " · " + esc(data.status_labels[r.status] || r.status) +
      (r.n_trials ? " · " + r.n_trials + " trials" : "") + (r.status_class && r.status_class !== "approved" && r.status_class !== "trial recorded" ? " · " + r.status_class : "") + (r.first_year ? " · first trial " + r.first_year + " (event-time data)" : "") + (r.nct ? " · " + r.nct : "") + ' — click: zoom and add to selection"><span class="sym" style="color:' + COL[r.status] + '">' + SYM[r.status] + "</span>" +
      esc(r.label) + "</a>" + (S ? S.tags(r) : "") + (r.n_trials ? ' <span class="meta">' + r.n_trials + "</span>" : "") + "</li>").join("");
    card.className = "card";
    const wasHidden = !dpop || dpop.hidden;
    if (wasHidden) showPop(true, data.label); else { const t = dpop.querySelector(".gd-pop-title"); if (t) t.textContent = data.label; }
    card.innerHTML = '<div class="drug-head"><span class="meta drug-id">' + esc(data.compound_id) + "</span>" +
      '<span class="meta drug-n" title="' + data.n_off_map + ' indications/trials are on diseases not embedded in this release">' + data.on_map.length + " on map · " + data.n_off_map + " off" + hiddenNote(data) + "</span>" +
      '<button type="button" class="drug-zoom" title="Show these diseases on the map and zoom to them">show on map</button></div>' +
      '<div class="drug-ext"><span class="drug-moa meta"></span><span class="drug-ext-tags">' + extLinksHtml(data) + "</span></div>" +
      '<div class="drug-chips">' + (chips || '<span class="meta">no indications or trials recorded</span>') + "</div>" + shLegend +
      (rows.length ? '<ul class="drug-list">' + top + "</ul>" + (rows.length > 400 ? '<div class="meta">+' + (rows.length - 400) + " more on the map</div>" : "") : "") +
      (data.note ? '<div class="meta drug-note">' + esc(data.note) + "</div>" : "");
    updateSummary();
    fillMoa(data);
  }
  // v4.8.0: the on-map count is the atlas count and does not change with the broad-term rule; say how many of those diseases the map leaves out
  function hiddenNote(data) {
    const M = window.DisAtlasMap; if (!M || !M.hiddenBroad) return "";
    const k = data.on_map.filter((r) => M.hiddenBroad(r.disease_id)).length;
    return k ? " (" + k + " on broad terms hidden from the map)" : "";
  }
  window.addEventListener("disatlas:maploaded", () => { if (cur && data) render(); });   // v4.8.0: the hidden-term note follows the map toggle
  function updateSummary() {
    const el = $("query-summary"); if (!el) return;
    const q = window.DisAtlas && window.DisAtlas.query;
    const parts = [];
    if (q) parts.push("disease: " + (q.label || q.disease_id));
    if (cur) parts.push("drug: " + cur.label);
    el.textContent = parts.length ? "· " + parts.join(" · ") : "";
  }
  async function load() {
    if (!cur) { data = null; render(); emit(); return; }
    const want = cur.compound_id; data = null; render();
    try {
      const d = await api("api/drug", { id: want, release: release() });
      if (!cur || cur.compound_id !== want) return;
      data = d; render(); emit();
      // v4.10.12: picking a drug frames its diseases on the map (animated zoom); status filters and later redraws do not move the view
      try { window.dispatchEvent(new CustomEvent("disatlas:drug-zoom")); } catch (x) { /* old browsers */ }
    } catch (e) {
      $("drug-card").className = "card"; $("drug-card").innerHTML = '<span class="error">' + esc(e.message) + "</span>";
    }
  }
  function pickDrug(d) {
    try { window.dispatchEvent(new CustomEvent("disatlas:exclusive", { detail: { src: "drug" } })); } catch (x) { /* old browsers */ }
    cur = d; hidden = new Set(); load();
  }
  // v4.3.7: one floating card at a time: a gene/pathway/process result replaces the drug
  window.addEventListener("disatlas:exclusive", (e) => { if (e.detail && e.detail.src !== "drug" && cur) clearDrug(); });
  function clearDrug() { cur = null; data = null; render(); emit(); }

  function makeDrugSearch(container) {
    const input = document.createElement("input");
    input.type = "search"; input.title = "Pick a drug: its diseases are marked on the map by development status"; input.placeholder = "Drug (name or id)…"; input.autocomplete = "off";
    const dd = document.createElement("div"); dd.className = "dropdown gd-dd drug-dd"; dd.hidden = true;
    container.appendChild(input); container.appendChild(dd);
    let timer = null, seq = 0, items = [], active = -1;
    const close = () => { dd.hidden = true; active = -1; };
    function draw() {
      dd.innerHTML = "";
      if (!items.length) { dd.innerHTML = "<div class='muted'>no matches</div>"; dd.hidden = false; return; }
      const keep = dd.scrollTop;
      items.forEach((it, i) => {
        const row = document.createElement("div"); row.className = "gd-opt" + (i === active ? " active" : "");
        row.innerHTML = '<span class="gd-kind drug-kind" style="background:' + (COL[it.best] || "#777") + '">' + (SYM[it.best] || "") + " " + esc(KIND_LBL[it.best] || "drug") + "</span> <b>" + esc(it.label) +
          '</b> <span class="meta">' + esc(it.compound_id) + " · " + it.n_approved + " approved / " + it.n_diseases + " diseases</span>" +
          (it.n_holdout > 0 && SHD() ? " " + SHD().tagHtml("holdout") + ' <span class="meta">' + it.n_holdout + "</span>" : "");
        row.addEventListener("mousedown", (e) => { e.preventDefault(); pickIt(it); });
        dd.appendChild(row);
      });
      footer(); dd.scrollTop = keep;
      dd.hidden = false;
    }
    function pickIt(it) { input.value = ""; lastQ = null; close(); pickDrug(it); }
    // v4.4.8: shuffled browse list on every open of the empty box; typed queries are matched, not shuffled
    let shuf = 0;
    const newShuf = () => 1 + Math.floor(Math.random() * 2147483646);
    const FETCH = (q, off) => api("api/drugs", { q: q, limit: PAGE, offset: off, shuffle: q ? 0 : shuf }), DRAW = draw, PICK = pickIt;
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
  }

  function init() {
    const box = $("search-drug"); if (!box) return;
    makeDrugSearch(box);
    const card = $("drug-card");
    card.addEventListener("click", (e) => {
      const t = e.target.closest("button, a"); if (!t) return;
      if (t.classList.contains("drug-ext-tag")) return;       // v4.14.1: outside link, the browser opens it
      e.preventDefault();
      if (t.classList.contains("drug-clear")) clearDrug();
      else if (t.classList.contains("drug-zoom")) window.dispatchEvent(new CustomEvent("disatlas:drug-zoom"));
      else if (t.classList.contains("sh-toggle") && SHD()) { SHD().toggle(t.dataset.sh); }
      else if (t.classList.contains("drug-chip")) { const s = t.dataset.st; hidden.has(s) ? hidden.delete(s) : hidden.add(s); render(); emit(); }
      else if (t.dataset.id) {
        window.dispatchEvent(new CustomEvent("disatlas:zoom-ids", { detail: [t.dataset.id] }));
        const DA = window.DisAtlas; if (DA && DA.toggleSelect && !(DA.selection || []).some((x) => x.disease_id === t.dataset.id)) DA.toggleSelect(t.dataset.id);
      }
    });
    // v4.4: hovering a row pings its point on the map
    card.addEventListener("mouseover", (e) => { const a = e.target.closest && e.target.closest("a[data-id]"); window.dispatchEvent(new CustomEvent("disatlas:ping", { detail: a ? a.dataset.id : null })); });
    card.addEventListener("mouseleave", () => window.dispatchEvent(new CustomEvent("disatlas:ping", { detail: null })));
    window.addEventListener("disatlas:shading", () => { if (cur && data) { render(); emit(); } });
    if (window.DisAtlas) {
      window.DisAtlas.onReleaseChange(() => { if (cur) load(); });
      window.DisAtlas.onQueryChange(() => updateSummary());
    }
    window.DisAtlasDrug = Object.freeze({
      state: () => cur ? { compound_id: cur.compound_id, label: cur.label, loaded: !!data, hidden_status: Array.from(hidden),
        counts: data ? data.counts : null, off_map: data ? data.off_map : null, n_on_map: data ? data.on_map.length : null,
        rows: data ? visibleRows().slice(0, 40).map((r) => { const f = SHD() ? SHD().flags(r) : { hub: false, holdout: !!r.holdout };
          return { disease_id: r.disease_id, label: r.label, status: r.status, hub: f.hub, holdout: f.holdout }; }) : [],
        shading: SHD() && data ? { counts: SHD().counts(statusRows()), hub_shown: SHD().isShown("hub"), holdout_shown: SHD().isShown("holdout") } : null } : null,
      selectId: async (id, label) => { pickDrug({ compound_id: id, label: label || id }); return id; },
      showOnly: (sts) => { const keep = new Set(sts || []); hidden = new Set(keep.size ? ORDER.filter((s) => !keep.has(s)) : []); render(); emit(); },
      select: async (q) => { const r = await api("api/drugs", { q: q, limit: 1 }); if (r.results && r.results[0]) pickDrug(r.results[0]); return r.results && r.results[0]; }, clear: clearDrug });
    render();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
