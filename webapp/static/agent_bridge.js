/* DisAtlas agent bridge: lets the assistant see and operate the page.
   state()  -> snapshot of everything the user sees (sent with every chat message as context.page)
   apply(a) -> perform one UI action from the assistant (the same operations a user can do by hand).
   Uses only the public APIs window.DisAtlas (app.js), window.DisAtlasMap (map.js), window.DisAtlasDrug (drugs.js). */
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const DA = () => window.DisAtlas || {};
  const MAP = () => window.DisAtlasMap || null;
  const DRUG = () => window.DisAtlasDrug || null;
  const slim = (d) => (d ? { disease_id: d.disease_id, label: d.label, disease_class: d.disease_class, is_cancer: d.is_cancer } : null);

  function state() {
    const d = DA(), p = (d.pageState ? d.pageState() : {}) || {};
    const out = {
      release: d.release || null,
      releases: p.releases || [],
      query: slim(d.query),
      pair: p.pair || null,
      neighbours: p.neighbours || null,
      highlight: p.highlight || null,
      drug: DRUG() && DRUG().state ? DRUG().state() : null,
      map: MAP() && MAP().state ? MAP().state() : null,
      agent_annotations: (function () { const a = agentAnn(); return { layers: a.layers, highlight: a.highlight, selected: a.selected.length }; })(),
      panels: {
        query_panel: true,   // search bar is always visible (v4.3)
        info_panel: !!($("info-details") && $("info-details").open),
        assistant: true,   // always docked (v4.3.6)
      },
      mode: window.DisAtlasModes ? window.DisAtlasModes.state() : { mode: "disease" },
    };
    return out;
  }

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  async function until(fn, ms) {             // wait for async page updates (e.g. drug data, release load)
    const t0 = Date.now();
    while (Date.now() - t0 < (ms || 8000)) { try { if (fn()) return true; } catch (e) { /* not ready */ } await wait(120); }
    return false;
  }
  function scrollTo(name) {
    const id = { query: "panel-search", map: "map-panel", neighbours: "panel-neigh", info: "panel-info" }[name];
    const el = id && $(id); if (el && el.scrollIntoView) el.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  // v4.8.0: what the assistant itself drew or selected, so "Clear annotations" leaves the user's own marks alone.
  // Layers exist only when the assistant draws them; the highlight and the selection tags are counted as the assistant's
  // only when an assistant action set them (a later change by the user takes them out of the count).
  const AG = { layers: new Set(), hl: false, sel: new Set(), settingHl: false };
  function liveLayerLabels() {
    const m = MAP(); let s = null;
    try { s = m && m.state ? m.state() : null; } catch (e) { s = null; }
    return ((s && s.layers) || []).map((l) => l.label);
  }
  function liveSelIds() { const d = DA(); return new Set(((d && d.selection) || []).map((x) => x.disease_id)); }
  function agentAnn() {
    const cur = liveSelIds();
    return { layers: liveLayerLabels().filter((l) => AG.layers.has(l)), highlight: !!AG.hl, selected: Array.from(AG.sel).filter((i) => cur.has(i)) };
  }
  function notify() {
    const a = agentAnn();
    try { window.dispatchEvent(new CustomEvent("disatlas:annotations", { detail: { n: a.layers.length + (a.highlight ? 1 : 0) + a.selected.length } })); } catch (e) { /* no DOM events */ }
  }
  (function () {
    const d = DA();
    if (d.onHighlight) d.onHighlight((h) => { AG.hl = !!h && AG.settingHl; notify(); });
    if (d.onSelectionChange) d.onSelectionChange((list) => {
      const cur = new Set((list || []).map((x) => x.disease_id));
      Array.from(AG.sel).forEach((i) => { if (!cur.has(i)) AG.sel.delete(i); });
      notify();
    });
  })();
  async function clearAnnotations() {
    const d = DA(), m = MAP(), n = { layers: 0, highlight: 0, selected: 0 };
    if (m && m.clearLayers) { liveLayerLabels().forEach((l) => { if (AG.layers.has(l)) { m.clearLayers(l); n.layers++; } }); }
    AG.layers.clear();
    if (AG.hl && d.clearHighlight) { d.clearHighlight(); n.highlight = 1; }
    AG.hl = false;
    const cur = liveSelIds(), ids = Array.from(AG.sel).filter((i) => cur.has(i));
    AG.sel.clear();
    if (ids.length && d.select) { await d.select(ids, "remove"); n.selected = ids.length; }
    notify();
    return n;
  }
  // v4.10.4: the map's "Clear annotations" button clears everything at once: the assistant's marks, the user's selection
  // (which includes the query disease), the drug, the highlight and every layer, then fits the whole map.
  async function clearAll() {
    const d = DA(), m = MAP(), g = DRUG();
    await clearAnnotations();
    if (m && m.clearLayers) m.clearLayers();
    if (d.clearHighlight) d.clearHighlight();
    if (g && g.clear) g.clear();
    // v4.10.10: also close the Biology card (gene / pathway / process) and the drug layer, and go back to the Legend tab
    try { window.dispatchEvent(new CustomEvent("disatlas:exclusive", { detail: { src: "bridge" } })); } catch (e) { /* no DOM events */ }
    const MD = window.DisAtlasModes;
    if (MD) { if (MD.deactivate) { MD.deactivate("drug"); MD.deactivate("bio"); } if (MD.show) MD.show("disease"); }
    if (d.clearSelection) d.clearSelection();
    if (d.clearQuery) d.clearQuery();
    AG.sel.clear(); AG.layers.clear(); AG.hl = false;
    if (m && m.zoomTo) m.zoomTo("fit");
    notify();
  }
  // v4.14.2: one Esc press on the main page does what the Clear All button does. It stands down while a pop-up, menu or text field owns the key.
  const ESC_OVERLAYS = ".chat-suggest:not([hidden]), .chat-cap:not([hidden]), .chat-sessions:not([hidden]), .chat-lightbox:not([hidden]), .chat-share-menu, .chat-rename, .gd-pop:not([hidden]), .settings-pop:not([hidden]), .dropdown:not([hidden]), [role=dialog]:not([hidden])";
  // v4.15.7: an element counts as an open overlay only when no ancestor is hidden. The Why close window keeps its role=dialog card
  // inside a hidden host after it is closed; that card used to match, so Esc stopped running Clear All once any Why window had been opened.
  function visibleOverlay() {
    const q = document.querySelectorAll ? document.querySelectorAll(ESC_OVERLAYS) : (document.querySelector(ESC_OVERLAYS) ? [document.querySelector(ESC_OVERLAYS)] : []);
    for (let i = 0; i < q.length; i++) { const el = q[i]; if (!(el.closest && el.closest("[hidden]"))) return true; }
    return false;
  }
  function escOwnedElsewhere(e) {
    if (window.DisAtlasPairView && window.DisAtlasPairView.isOpen && window.DisAtlasPairView.isOpen()) return true;   // v4.13.7: the Why close window owns Esc while it is open
    const t = e.target, tag = (t && t.tagName) || "";
    // v4.15.7: a drop-down list (Top-K) or an empty search box does not need the key; typed text in a field still keeps it
    if (tag === "TEXTAREA" || (t && t.isContentEditable) || (tag === "INPUT" && t.value)) return true;
    try { if (visibleOverlay()) return true; } catch (x) { /* odd selector support */ }
    return false;
  }
  function somethingToClear() {
    const d = DA(), g = DRUG(), a = agentAnn();
    return !!(d.query || (d.selection || []).length || a.layers.length || a.highlight || (g && g.state && g.state()));
  }
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.defaultPrevented || escOwnedElsewhere(e) || !somethingToClear()) return;
    e.preventDefault(); enqueue({ type: "clear_all" });
  }, true);

  async function apply(a) {
    const d = DA(), m = MAP(), g = DRUG();
    switch (a && a.type) {
      case "highlight":
        if (d.highlight) { AG.settingHl = true; try { d.highlight(a.ids || [], { label: a.label || "assistant" }); } finally { AG.settingHl = false; } }
        break;
      case "clear_highlight": if (d.clearHighlight) d.clearHighlight(); break;
      case "set_query": if (d.setQuery) await d.setQuery(a.id); break;
      case "clear_query": if (d.clearQuery) d.clearQuery(); break;
      case "select":
        if (d.select) {
          const before = liveSelIds(), ids = (a.ids || []).map(String), mode = a.mode || "add";
          await d.select(ids, mode, a.notes || {});
          if (mode === "remove") { ids.forEach((i) => AG.sel.delete(i)); }
          else {
            if (mode === "replace") AG.sel.clear();
            const now = liveSelIds();
            ids.forEach((i) => { if (now.has(i) && (mode === "replace" || !before.has(i))) AG.sel.add(i); });
          }
          if (a.top_k && d.topK) d.topK();
          notify();
        }
        break;
      case "clear_selection": AG.sel.clear(); if (d.clearSelection) d.clearSelection(); break;
      case "clear_annotations": await clearAnnotations(); break;
      case "clear_all": await clearAll(); break;
      case "set_pair": if (d.setPairA) await d.setPairA(a.a); if (d.setPairB) await d.setPairB(a.b); break;
      case "set_pair_slot": if (a.slot === "a" && d.setPairA) await d.setPairA(a.id); else if (d.setPairB) await d.setPairB(a.id); break;
      case "nb_options": if (d.setNeighbourOptions) d.setNeighbourOptions(a); break;
      case "set_release": if (d.setRelease) await d.setRelease(a.version); break;
      case "layer":
        if (m) { m.setLayer(a.label, a.ids || [], a.colour); AG.layers.add(a.label); notify(); if (a.zoom) m.zoomTo("layer:" + a.label); }
        break;
      case "map_encoding": if (m && m.setEncoding) m.setEncoding(a); break;
      case "clear_layers": if (m) { m.clearLayers(a.label || null); if (a.label) AG.layers.delete(a.label); else AG.layers.clear(); notify(); } break;
      case "select_drug":
        if (g) {
          await g.selectId(a.compound_id, a.label);
          await until(() => { const s = g.state(); return s && s.loaded && s.compound_id === a.compound_id; });
          if (a.show_status && a.show_status.length) g.showOnly(a.show_status);
          if (a.zoom) { await wait(60); window.dispatchEvent(new CustomEvent("disatlas:drug-zoom")); }
        }
        break;
      case "drug_filter": if (g) g.showOnly(a.show_status || []); break;
      case "clear_drug": if (g) g.clear(); break;
      case "map_view":
        if (m) {
          if (a.colour) m.setColour(a.colour);
          if (a.tool) m.setTool(a.tool);
          if (a.zoom_ids && a.zoom_ids.length) m.zoomTo(a.zoom_ids);
          else if (a.zoom_to === "drug") window.dispatchEvent(new CustomEvent("disatlas:drug-zoom"));
          else if (a.zoom_to) m.zoomTo(a.zoom_to);
          if (a.zoom_factor) m.zoomBy(Number(a.zoom_factor));
          if (a.save_png) m.savePng();
        }
        break;
      case "panels":
        /* query_panel: the search bar is always visible since v4.3 */
        if (a.info_panel != null && $("info-details")) $("info-details").open = !!a.info_panel;
        if (a.scroll_to) scrollTo(a.scroll_to);
        break;
      case "download":
        if (a.what === "map_png" && m) m.savePng();
        else if (a.what === "neighbours_csv" && $("nb-csv") && !$("nb-csv").disabled) $("nb-csv").click();
        break;
      default: break;
    }
  }
  // actions run strictly in order (a zoom must follow the layer it targets)
  let chain = Promise.resolve();
  function enqueue(a) { chain = chain.then(() => apply(a)).catch((e) => console.warn("DisAtlas agent action failed", a && a.type, e)); return chain; }
  window.DisAtlasAgent = Object.freeze({ state: state, apply: enqueue, clearAnnotations: () => enqueue({ type: "clear_annotations" }), clearAll: () => enqueue({ type: "clear_all" }) });
})();
