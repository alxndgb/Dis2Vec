/* DisAtlas disease map: plain <canvas> scatter in #map-panel (no libraries).
 * Uses only window.DisAtlas (frontend integration contract) and fetch('/api/map?release=').
 * - colour by disease_class (rare / common / NA) or by cluster (toggle)
 * - Ctrl/⌘+wheel or trackpad pinch zooms (about the cursor); a plain wheel scrolls the page (v4.9.0); drag pan,
 *   double-click resets the view. A faint 'Hold Ctrl to zoom' note sits bottom-left with the zoom panel (overview +
 *   'Back to full map') stacked directly above it in one flex column (.map-corner-br, bottom-right since v4.9.1).
 * - hover tooltip (label, id) with a uniform-grid hit test
 * - click a point -> DisAtlas.toggleSelect (multi-selection; Top-K from the bar under the map)
 * - query point drawn large; neighbour rows (DisAtlas.onNeighbours) drawn as rings;
 *   DisAtlas.highlight(ids, {label}) drawn in a distinct colour with a legend entry.
 * Highlight hook: if DisAtlas exposes onHighlight(cb) it is used (cb gets app.js's single {ids,label} object, null for
 * clear, or the legacy (ids, opts) pair - see normaliseHighlightArgs); otherwise map.js wraps the public
 * DisAtlas.highlight / clearHighlight methods (calling the originals first). A 'disatlas:highlight' CustomEvent
 * on window ({detail:{ids, label}}) is also honoured.
 * Framing: programmatic zooms (zoomTo, drug zoom, layer zoom) are gentle - padded box, magnification capped at
 * MAX_FRAME_ZOOM x the full-map fit, eased animation - and a 'Back to full map' button appears whenever the view is not
 * the full-map fit.
 * Guide layer: neighbour rings are drawn thicker / more opaque for stronger links and dashed when the model seeds disagree;
 * cluster names (from /api/guide/clusters) are drawn when zoomed out; a small overview with the viewport rectangle appears when
 * zoomed in; DisAtlasMap.setHighlightWeights({id: 0..1}) sizes highlighted points by link strength.
 */
(function () {
  "use strict";

  var CLASS_COL = { rare: "#7b3294", common: "#1a9641", NA: "#b0b0b0" };
  var CANCER_COL = { cancer: "#d7301f", other: "#c6c6c6" };
  var HL_COL = "#e66101", Q_COL = "#d7191c", NB_COL = "#2c7bb6"; var NB_INF_COL = "#9aa3ad";
  // beyond 55 clusters (other releases): golden-angle HSL fallback
  var NCLUST = 0;
  function clusterColour(c) {
    if (NCLUST > CLUSTER_PAL.length) return "hsl(" + ((c * 137.508) % 360).toFixed(1) + "," + (55 + (c % 3) * 12) + "%," + (38 + (c % 4) * 7) + "%)";
    return CLUSTER_PAL[((c % CLUSTER_PAL.length) + CLUSTER_PAL.length) % CLUSTER_PAL.length];
  }
  // 55 colours chosen by greedy max-min distance in CIELAB (min pairwise dE76 23.4; no greys / near-white / highlight orange),
  // assigned so clusters that sit next to each other on the v3.2 Isomap get the most different colours (nearest-4 neighbour dE >= 26)
  var CLUSTER_PAL = ["#fc6ccc", "#fc000c", "#00e400", "#009600", "#e69b95", "#d26066", "#9cd800", "#7e8a06", "#d2c600", "#60c6c6", "#f6a8fc", "#ba7e9c", "#ea6cf6", "#8490d8", "#0c6000", "#005aae", "#007efc", "#fc004e", "#004efc", "#b5e695", "#95e6c0", "#007266", "#7e12ae", "#a87ef0", "#8a2a3c", "#908a54", "#d2c678", "#95c5e6", "#6ca86c", "#ba0042", "#8a428a", "#00e466", "#723c5a", "#f60c78", "#00deb4", "#423ca8", "#177342", "#ae006c", "#fc00fc", "#debaea", "#4c3973", "#a22afc", "#00b460", "#244e78", "#0c00fc", "#9c0606", "#00c0fc", "#996763", "#8ad860", "#0084a2", "#f66c9c", "#b4009c", "#fc00a8", "#9c60fc", "#485424"];

  // ------------------------------------------------------------------ pure helpers (unit-tested in tests/)
  var MAX_FRAME_ZOOM = 3.5;   // programmatic framing never shows less than ~1/3.5 (29%) of the map extent
  var FRAME_PAD = 0.45;       // each side of the framed box is padded by 45% of its size
  var ANIM_MS = 350;          // eased view transition

  // app.js emits ONE argument ({ids,label} or null); older callers pass (ids, opts). Accept all.
  function normaliseHighlightArgs(a, b) {
    var ids = [], label;
    if (a == null) { return { ids: ids, label: undefined }; }
    if (Array.isArray(a)) { ids = a; label = b && b.label; }
    else if (typeof a === "object" && (a.ids != null)) {
      ids = Array.isArray(a.ids) ? a.ids : (typeof a.ids.forEach === "function" ? Array.from(a.ids) : []);
      label = a.label != null ? a.label : (b && b.label);
    }
    return { ids: ids, label: label };
  }
  function makeHighlightListener(setHL, clearHL) {
    return function (a, b) {
      var n = normaliseHighlightArgs(a, b);
      if (n.ids.length) { setHL(n.ids, { label: n.label }); } else { clearHL(); }
    };
  }
  // box = {x0,x1,y0,y1} in data units -> {s,cx,cy}: scale (px per data unit) and centre of a gentle frame
  function frameBox(box, W, H, baseS) {
    var pad = 16, w = Math.max((box.x1 - box.x0) * (1 + 2 * FRAME_PAD), 1e-9), h = Math.max((box.y1 - box.y0) * (1 + 2 * FRAME_PAD), 1e-9);
    var s = Math.min((W - 2 * pad) / w, (H - 2 * pad) / h);
    s = Math.max(baseS, Math.min(s, baseS * MAX_FRAME_ZOOM));
    return { s: s, cx: (box.x0 + box.x1) / 2, cy: (box.y0 + box.y1) / 2 };
  }
  function viewFor(s, cx, cy, W, H) { return { s: s, tx: W / 2 - s * cx, ty: H / 2 + s * cy }; }
  function easeInOutCubic(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  // interpolate in (log scale, data-centre) space so the zoom path is smooth; t in [0,1] is already eased
  function interpView(a, b, t, W, H) {
    var ca = { x: (W / 2 - a.tx) / a.s, y: (a.ty - H / 2) / a.s }, cb = { x: (W / 2 - b.tx) / b.s, y: (b.ty - H / 2) / b.s };
    var s = a.s * Math.pow(b.s / a.s, t);
    return viewFor(s, ca.x + (cb.x - ca.x) * t, ca.y + (cb.y - ca.y) * t, W, H);
  }

  // ---- guide-layer helpers (pure) ----
  function shortLabel(s, max) { max = max || 28; s = String(s == null ? "" : s); return s.length <= max ? s : s.slice(0, max - 1).replace(/\s+\S*$/, "") + "\u2026"; }
  // confidence of a link from the 5-seed mean cosine and seed spread: same thresholds as the server (atlas_guide.link_level: HIGH_COS 0.88, MED_COS 0.63)
  function confidenceLevel(p, sd) {
    if (p == null || isNaN(p)) { return "low"; }
    sd = (sd == null || isNaN(sd)) ? 0 : sd;
    if (p >= 0.88 && sd <= 0.05) { return "high"; }
    if ((p >= 0.63 && sd <= 0.12) || p >= 0.88) { return "medium"; }
    return "low";
  }
  // ring style for a neighbour: thicker + more opaque = stronger link; dashed = the model runs disagree with each other
  function ringStyle(p, sd) {
    var lv = confidenceLevel(p, sd);
    var base = lv === "high" ? { lw: 2.6, alpha: 1 } : lv === "medium" ? { lw: 1.7, alpha: 0.8 } : { lw: 1.1, alpha: 0.5 };
    return { level: lv, lw: base.lw, alpha: base.alpha, dashed: sd != null && sd > 0.1 };
  }
  // weight 0..1 -> {r, alpha} of a highlighted point
  function weightStyle(w) {
    w = (w == null || isNaN(w)) ? 0.5 : Math.max(0, Math.min(1, w));
    return { r: 2.6 + 3.4 * w, alpha: 0.4 + 0.6 * w };
  }
  // Greedy, collision-free placement of cluster names. items: [{x,y (screen px), text, n, weak}] -> placed subset with box.
  // measure(text, weak) -> width px. Largest clusters win; labels that would overlap an accepted one (or leave the map) are dropped.
  function placeLabels(items, measure, W, H, maxLabels) {
    var placed = [], out = [], lim = maxLabels || 60;
    items.slice().sort(function (a, b) { return ((a.weak ? 1 : 0) - (b.weak ? 1 : 0)) || (b.n - a.n); }).forEach(function (it) {
      if (out.length >= lim) { return; }
      var w = measure(it.text, !!it.weak), h = it.weak ? 12 : 14, x0 = it.x - w / 2, y0 = it.y - h / 2;
      if (x0 < 2 || y0 < 2 || x0 + w > W - 2 || y0 + h > H - 2) { return; }
      for (var i = 0; i < placed.length; i++) {
        var q = placed[i];
        if (x0 < q.x1 + 4 && x0 + w > q.x0 - 4 && y0 < q.y1 + 2 && y0 + h > q.y0 - 2) { return; }
      }
      placed.push({ x0: x0, y0: y0, x1: x0 + w, y1: y0 + h });
      out.push({ x: it.x, y: it.y, text: it.text, weak: !!it.weak, n: it.n });
    });
    return out;
  }
  // overview: data extent ext {x0,x1,y0,y1} -> mini canvas (mw x mh) transform, and the viewport rectangle on it
  function miniTransform(ext, mw, mh, pad) {
    pad = pad == null ? 4 : pad;
    var w = (ext.x1 - ext.x0) || 1, h = (ext.y1 - ext.y0) || 1, s = Math.min((mw - 2 * pad) / w, (mh - 2 * pad) / h);
    return { s: s, ox: mw / 2 - s * (ext.x0 + ext.x1) / 2, oy: mh / 2 + s * (ext.y0 + ext.y1) / 2 };   // y flipped like the main map
  }
  function miniViewport(view, W, H, ext, mw, mh) {
    var T = miniTransform(ext, mw, mh), dx0 = (0 - view.tx) / view.s, dx1 = (W - view.tx) / view.s, dy0 = (view.ty - 0) / view.s, dy1 = (view.ty - H) / view.s;
    var x0 = dx0 * T.s + T.ox, x1 = dx1 * T.s + T.ox, y0 = -dy0 * T.s + T.oy, y1 = -dy1 * T.s + T.oy;
    var cx0 = Math.max(0, Math.min(x0, x1)), cx1 = Math.min(mw, Math.max(x0, x1)), cy0 = Math.max(0, Math.min(y0, y1)), cy1 = Math.min(mh, Math.max(y0, y1));
    return { x: cx0, y: cy0, w: Math.max(2, cx1 - cx0), h: Math.max(2, cy1 - cy0) };
  }
  function miniToData(mx, my, ext, mw, mh) {
    var T = miniTransform(ext, mw, mh);
    return { x: (mx - T.ox) / T.s, y: (T.oy - my) / T.s };
  }
  // v4.10.0: legend entries (= toggles) for shaded drug links. sh = {counts:{hub,holdout}, shown:{hub,holdout}} from drugs.js.
  // Item shape: [text, colour, "sh", kind, shown, tooltip]
  function shadingLegendItems(sh, SH) {
    var out = [], K = ["hub", "holdout"], TXT = { hub: "hub-disease links (lighter)", holdout: "benchmark holdout links" },
      COLR = { hub: "#9CA3AF", holdout: "#7C3AED" };
    if (!sh || !sh.counts) { return out; }
    K.forEach(function (k) {
      var n = sh.counts[k] || 0; if (!n) { return; }
      var shown = !sh.shown || sh.shown[k] !== false;
      out.push([TXT[k] + " (" + n + (shown ? "" : ", hidden") + ")", COLR[k], "sh", k, shown, SH && SH.tip ? SH.tip(k) : TXT[k]]);
    });
    return out;
  }
  // v4.10.0: canvas style of one drug row: hub = lower alpha, holdout = violet dashed ring
  function drugRowStyle(row, SH) {
    if (SH && SH.mapStyle) { return SH.mapStyle(row); }
    return { alpha: row && row.hub ? 0.35 : 0.82, ring: row && row.holdout ? "#7C3AED" : null, hub: !!(row && row.hub), holdout: !!(row && row.holdout) };
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { shadingLegendItems: shadingLegendItems, drugRowStyle: drugRowStyle, normaliseHighlightArgs: normaliseHighlightArgs, makeHighlightListener: makeHighlightListener, frameBox: frameBox,
      viewFor: viewFor, easeInOutCubic: easeInOutCubic, confidenceLevel: confidenceLevel, shortLabel: shortLabel, ringStyle: ringStyle, weightStyle: weightStyle,
      placeLabels: placeLabels, miniTransform: miniTransform, miniViewport: miniViewport, miniToData: miniToData, interpView: interpView, MAX_FRAME_ZOOM: MAX_FRAME_ZOOM, FRAME_PAD: FRAME_PAD, ANIM_MS: ANIM_MS };
  }
  if (typeof document === "undefined") { return; }

  function init() {
    var DA = window.DisAtlas;
    var panel = document.getElementById("map-panel");
    if (!panel || !DA) { return; }

    panel.classList.add("map-panel");
    panel.innerHTML =
      '<div class="map-toolbar">' +
      '<span class="map-title">Disease map</span>' +
      // v4.4.7: Layout dropdown removed - the map always uses the manuscript Isomap layout
      '<button type="button" class="map-clear-ann" title="Clear everything at once: the assistant layers and highlight, the selected diseases, the query disease, the drug and any highlight. The map returns to the full view. Esc does the same.">Clear All</button>' +
      '<label>Color <select class="map-colour"><option value="class">rare / common</option>' +
      '<option value="cancer">cancer / non-cancer</option>' +
      '<option value="cluster" selected>cluster</option><option value="area_fine">body system</option>' +
      '<option value="therapeutic_area_proxy">cluster type</option><option value="gwas_any">GWAS evidence</option><option value="conf_rank">confidence</option>' +
      '<option value="prev_known">prevalence known</option>' +
      '<option value="gene_count">genes (has / none)</option><option value="symptom_count">symptoms (has / none)</option>' +
      '<option value="pathway_count">pathways (has / none)</option></select></label>' +
      '<label>Size <select class="map-size"><option value="none" selected>uniform</option>' +
      '<option value="symptom_count">symptoms (HPO)</option><option value="gene_count">genes</option>' +
      '<option value="pathway_count">pathways</option><option value="gwas_assoc">GWAS hits</option>' +
      '<option value="drug_count">drugs</option><option value="drug_approved">approved drugs</option>' +
      '<option value="prev_norm">prevalence</option></select></label>' +
      '<label class="map-lbl-toggle" title="Show cluster names when zoomed out"><input type="checkbox" class="map-labels" checked> names</label>' +
      '<span class="map-modebar" role="toolbar" aria-label="Map tools"><button type="button" class="mb-btn" data-act="zoomin" title="Zoom in" aria-label="Zoom in"><svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M7 2v10M2 7h10" /></svg></button><button type="button" class="mb-btn" data-act="zoomout" title="Zoom out" aria-label="Zoom out"><svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M2 7h10" /></svg></button><button type="button" class="mb-btn" data-act="pan" title="Pan (drag)" aria-label="Pan (drag)"><svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M7 1v12M1 7h12M7 1l-2 2M7 1l2 2M7 13l-2-2M7 13l2-2M1 7l2-2M1 7l2 2M13 7l-2-2M13 7l-2 2" /></svg></button><button type="button" class="mb-btn" data-act="box" title="Box zoom (drag a rectangle; or Shift+drag)" aria-label="Box zoom (drag a rectangle; or Shift+drag)"><svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><rect x="2" y="2" width="10" height="10" stroke-dasharray="2 1.5" /></svg></button><button type="button" class="mb-btn" data-act="reset" title="Reset view (or double-click)" aria-label="Reset view (or double-click)"><svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M1 5V1h4M9 1h4v4M13 9v4H9M5 13H1V9" /></svg></button><button type="button" class="mb-btn" data-act="png" title="Download map as PNG" aria-label="Download map as PNG"><svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M2 4h2l1-2h4l1 2h2v8H2z" /><circle cx="7" cy="8" r="2.2" /></svg></button></span>' +
      '<span class="map-status"></span></div>' +
      '<div class="map-canvas-wrap"><canvas class="map-canvas"></canvas>' +
      '<button type="button" class="map-back" hidden title="Reset to the full map view">Back to full map</button>' +
      '<canvas class="map-mini" width="150" height="100" hidden title="Overview: click or drag to move"></canvas>' +
      '<div class="map-tooltip" hidden></div><div class="map-zoombox" hidden></div>' +
      '<div class="map-sizekey" hidden aria-label="Size key"></div></div>' +
      '<div class="map-hover-label" aria-live="polite"></div><div class="map-legend" tabindex="0" aria-label="Legend (scrolls sideways)"></div>';

    var wrap = panel.querySelector(".map-canvas-wrap");
    // v4.4.6: map tools docked top-centre over the embedding (event handlers bind to the element, so moving is safe)
    (function () { var mb0 = panel.querySelector(".map-modebar"); if (mb0 && wrap && mb0.parentNode !== wrap) { mb0.classList.add("docked"); wrap.appendChild(mb0); } })();
    var canvas = panel.querySelector(".map-canvas");
    var tip = panel.querySelector(".map-tooltip");
    var legend = panel.querySelector(".map-legend");
    var status = panel.querySelector(".map-status");
    var backBtn = panel.querySelector(".map-back");
    var mini = panel.querySelector(".map-mini"), labelsEl = panel.querySelector(".map-labels");
    // v4.9.1: bottom-right column = zoom panel (overview + back button, shown when zoomed) above the zoom note (always shown)
    var zoomPanel = null, zoomNote = null, noteTimer = null;
    (function () {
      if (!wrap || typeof document.createElement !== "function") { return; }
      var corner = document.createElement("div"); corner.className = "map-corner-br";
      zoomPanel = document.createElement("div"); zoomPanel.className = "map-zoom-panel"; zoomPanel.hidden = true;
      if (mini) { zoomPanel.appendChild(mini); }
      if (backBtn) { zoomPanel.appendChild(backBtn); }
      zoomNote = document.createElement("div"); zoomNote.className = "map-zoom-note";
      zoomNote.textContent = zoomHint();
      corner.appendChild(zoomPanel); corner.appendChild(zoomNote); wrap.appendChild(corner);
    })();
    function zoomHint() {
      var nav = window.navigator || {}, uad = nav.userAgentData || {};
      var plat = String(uad.platform || nav.platform || "");
      return /mac/i.test(plat) ? "Hold Ctrl or \u2318 to zoom" : "Hold Ctrl to zoom";
    }
    function flashNote() {
      if (!zoomNote) { return; }
      zoomNote.classList.add("hot");
      if (noteTimer) { clearTimeout(noteTimer); }
      noteTimer = setTimeout(function () { noteTimer = null; zoomNote.classList.remove("hot"); }, 1500);
    }
    function syncZoomPanel() {
      if (!zoomPanel) { return; }
      zoomPanel.hidden = !!((!mini || mini.hidden) && (!backBtn || backBtn.hidden));
      if (wrap && wrap.classList) { wrap.classList.toggle("zoomed", !zoomPanel.hidden); }
    }
    var colourSel = panel.querySelector(".map-colour"), sizeSel = panel.querySelector(".map-size");
    var hoverLbl = panel.querySelector(".map-hover-label");
    var ctx = canvas.getContext("2d");
    // v4.10.4: broad terms are always left off the map (the checkbox is gone); Clear annotations clears everything
    var clrBtn = panel.querySelector(".map-clear-ann");
    function broadOn() { return true; }
    if (clrBtn) {
      clrBtn.addEventListener("click", function () { var AG = window.DisAtlasAgent; if (AG && AG.clearAll) { AG.clearAll(); } });
    }

    var S = {
      pts: [], byId: {}, method: "", release: null, drug: null,
      colourBy: "cluster", query: null, sel: new Set(), nbr: new Set(), hl: new Set(), hlW: null, nbrInfo: {}, clusters: [], hlLabel: "highlight", layers: [],
      view: { s: 1, tx: 0, ty: 0 }, // screen = data*s + t (y flipped in toScreen)
      grid: null, hover: -1, W: 0, H: 0, dpr: 1, req: 0,
      ann: null, sizeBy: "none", showOnly: "all", hidden: new Set(), hoverFields: [], hoverNote: "", sizeF: null, brief: {}, pairCache: {}
    };

    // ---------------------------------------------------------------- layout
    // "spread": per-axis rank equalisation blended with the Isomap coordinates (SPREAD_W). Monotone per axis, so the
    // left/right and up/down order of every disease is unchanged; crowded regions open up, sparse ones contract.
    var SPREAD_W = 0.75;
    S.layout = "isomap";
    function buildSpread() {
      S.spreadAx = ["x0", "y0"].map(function (k) {
        var v = S.pts.map(function (p) { return p[k]; }).filter(function (x) { return isFinite(x); }).sort(function (a, b) { return a - b; });
        return { v: v, lo: v[0], hi: v[v.length - 1] };
      });
    }
    function spreadVal(a, x) {
      var v = a.v, n = v.length; if (n < 2 || !(a.hi > a.lo)) { return x; }
      var lo = 0, hi = n - 1; if (x <= v[0]) { return a.lo; } if (x >= v[hi]) { return a.hi; }
      while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (v[mid] <= x) { lo = mid; } else { hi = mid; } }
      var r = (lo + (v[hi] > v[lo] ? (x - v[lo]) / (v[hi] - v[lo]) : 0)) / (n - 1);
      return SPREAD_W * (a.lo + r * (a.hi - a.lo)) + (1 - SPREAD_W) * x;
    }
    function applyLayout(refit) {
      var sp = S.layout === "spread" && S.spreadAx;
      var tr = function (o) { o.x = sp ? spreadVal(S.spreadAx[0], o.x0) : o.x0; o.y = sp ? spreadVal(S.spreadAx[1], o.y0) : o.y0; };
      S.pts.forEach(function (p) { if (p.x0 != null) { tr(p); } });
      (S.clusters || []).forEach(function (c) { if (c.x0 != null) { tr(c); } });
      if (refit) { fit(); buildGrid(); S.miniBase = null; redraw(); }
    }

    // ---------------------------------------------------------------- data
    function load() {
      var rel = DA.release;
      var myReq = ++S.req;
      status.textContent = "loading map…";
      var qs = []; if (rel) { qs.push("release=" + encodeURIComponent(rel)); } if (!broadOn()) { qs.push("rules=0"); }
      var url = "/api/map" + (qs.length ? "?" + qs.join("&") : "");
      fetch(url).then(function (r) {
        if (!r.ok) { throw new Error("HTTP " + r.status); }
        return r.json();
      }).then(function (d) {
        if (myReq !== S.req) { return; }
        S.pts = d.points || [];
        S.pts.forEach(function (p) { p.x0 = p.x; p.y0 = p.y; });
        buildSpread(); applyLayout(false);
        S.method = d.method || "";
        S.nClusters = NCLUST = d.n_clusters || 0;
        S.meta = d.meta || null;
        S.nUnmapped = d.n_unmapped || 0;
        S.nHidden = d.n_hidden_broad || 0;
        S.hiddenSet = {}; (d.hidden_broad_ids || []).forEach(function (h) { S.hiddenSet[h] = 1; });
        S.release = d.release;
        S.byId = {};
        for (var i = 0; i < S.pts.length; i++) { S.byId[S.pts[i].id] = i; }
        status.textContent = S.release + " · " + S.method + (S.meta && S.meta.K ? " · K=" + S.meta.K : "") + " · " + S.pts.length.toLocaleString() + " diseases" + (S.nUnmapped ? " (" + S.nUnmapped + " not in layout)" : "");
        status.title = (S.meta ? (S.meta.layout + "\n" + S.meta.cluster) : "") + (S.nHidden ? "\n" + S.nHidden + " broad terms hidden (display only)" : "");
        var bn = panel.querySelector(".map-broad-n"); if (bn) { bn.textContent = S.nHidden ? " (" + S.nHidden + ")" : ""; }
        fit(); buildGrid(); S.miniBase = null; draw(); drawLegend(); drawSizeKey(); loadClusters(rel); loadAnnotations(rel);
        try { window.dispatchEvent(new CustomEvent("disatlas:maploaded")); } catch (e) { /* optional */ }
      }).catch(function (e) {
        if (myReq !== S.req) { return; }
        S.pts = []; draw();
        status.textContent = "map unavailable (" + e.message + ")";
      });
    }

    function loadClusters(rel) {
      if (typeof fetch !== "function") { return; }
      var myReq = S.req;
      try {
        fetch("/api/guide/clusters" + (rel ? "?release=" + encodeURIComponent(rel) : "")).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
          if (myReq !== S.req || !d || !Array.isArray(d.clusters)) { return; }
          S.clusters = d.clusters; S.clusters.forEach(function (c) { c.x0 = c.x; c.y0 = c.y; }); applyLayout(false); redraw();
        }).catch(function () { /* optional layer */ });
      } catch (e) { /* optional layer */ }
    }

    // ---------------------------------------------------------------- geometry
    function loadAnnotations(rel) {
      S.ann = null; S.brief = {}; S.pairCache = {};
      fetch("/api/annotations" + (rel ? "?release=" + encodeURIComponent(rel) : "")).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
        if (!d || !d.available || (rel && d.release !== S.release && d.release !== rel)) { syncHoverLabel(); return; }
        var pos = {}; d.ids.forEach(function (id, i) { pos[id] = i; });
        S.ann = { cols: d.columns, pos: pos, fields: {}, flagged: d.flagged_genes || {} };
        (d.fields || []).forEach(function (f) { S.ann.fields[f.key] = f; });
        computeSize(); buildGrid(); redraw(); syncHoverLabel();
      }).catch(function () { syncHoverLabel(); });
    }
    function av(p, k) {   // annotation value for a point
      if (!S.ann || !S.ann.cols[k]) { return null; }
      var i = S.ann.pos[p.id]; return i == null ? null : S.ann.cols[k][i];
    }
    // Size classes: 5 discrete steps (radius roughly doubles across the range) plus "none". Upper bounds are inclusive.
    // Fixed, biologically readable breaks per field; prevalence in patients per 100,000 (50 = EU rare-disease threshold).
    var SIZE_NONE = 0.5, SIZE_STEPS = [1, 2, 3.5, 5.5, 8];
    var ALPHA_BASE = 0.62, ALPHA_SIZED = 0.45, ALPHA_DIM = 0.3;             // sized points overlap, so more transparent
    var SIZE_BREAKS = { symptom_count: [5, 15, 40, 80], gene_count: [1, 5, 25, 150], pathway_count: [2, 5, 15, 40],
                        gwas_assoc: [5, 25, 100, 500], prev_norm: [0.1, 1, 5, 50],
                        drug_count: [1, 5, 40, 250], drug_approved: [1, 3, 10, 30] };
    var SIZE_UNIT = { symptom_count: "symptoms", gene_count: "genes", pathway_count: "pathways", gwas_assoc: "GWAS hits", prev_norm: "per 100,000", drug_count: "drugs", drug_approved: "approved drugs" };
    function sizeValue(p) {
      if (S.sizeBy === "prev_norm" && S.ann.cols.prev_per_million) { var v = Number(av(p, "prev_per_million")); return v > 0 ? v / 10 : 0; }
      return Number(av(p, S.sizeBy)) || 0;
    }
    // v4.15.12: size by overall confidence. The level of every disease (the rule of the briefing heading badge) is computed once by the server
    // in the background; the page asks for it when this option is chosen and shows the progress in the status line until it is there.
    function ensureConf() {
      if (!S.ann || S.ann.cols.conf_rank || S.confBusy) { return; }
      S.confBusy = true;
      var ann = S.ann, st = panel.querySelector(".map-status");
      (function poll() {
        fetch("/api/guide/confidence_all" + (S.release ? "?release=" + encodeURIComponent(S.release) : "")).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
          if (S.ann !== ann) { S.confBusy = false; return; }
          if (d && d.ready) {
            var col = new Array(Object.keys(ann.pos).length).fill(0);
            Object.keys(d.rank).forEach(function (id) { if (ann.pos[id] != null) { col[ann.pos[id]] = d.rank[id]; } });
            ann.cols.conf_rank = col; S.confBusy = false;
            if (S.colourBy === "conf_rank") { buildGrid(); redraw(); }
            return;
          }
          if (d && d.error) { S.confBusy = false; if (st) { st.textContent = "confidence not available: " + d.error; } return; }
          if (st && d && d.total) { st.textContent = "computing confidence: " + Math.round(100 * d.done / d.total) + "%"; }
          setTimeout(poll, 1500);
        }).catch(function () { S.confBusy = false; });
      })();
    }
    function nice(v) { var e = Math.pow(10, Math.floor(Math.log10(v))), f = v / e; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * e; }
    function computeSize() {
      S.sizeF = null; S.sizeKey = null;
      if (S.colourBy === "conf_rank") { ensureConf(); }
      if (S.sizeBy === "none" || !S.ann || !S.ann.cols[S.sizeBy]) { return; }
      var vals = S.pts.map(sizeValue), nz = vals.filter(function (v) { return v > 0; }).sort(function (a, b) { return a - b; });
      if (!nz.length) { return; }
      var br = SIZE_BREAKS[S.sizeBy];
      if (!br) {   // unknown numeric field: rounded quantile breaks
        br = [0.4, 0.7, 0.9, 0.97].map(function (q) { return nice(nz[Math.min(nz.length - 1, Math.floor(q * nz.length))]); })
          .filter(function (v, i, a) { return i === 0 || v > a[i - 1]; });
      }
      var cnt = [0], cls = vals.map(function (v) {
        if (!(v > 0)) { cnt[0]++; return -1; }
        for (var j = 0; j < br.length; j++) { if (v <= br[j]) { break; } }
        cnt[j + 1] = (cnt[j + 1] || 0) + 1; return j;
      });
      var steps = SIZE_STEPS.slice(SIZE_STEPS.length - (br.length + 1));
      S.sizeF = cls.map(function (j) { return j < 0 ? SIZE_NONE : steps[j]; });
      var isInt = S.sizeBy !== "prev_norm", fmt = function (v) { return isInt ? Math.round(v).toLocaleString() : String(v); };
      var key = [];
      for (var j = 0; j <= br.length; j++) {
        var lo = j === 0 ? (isInt ? 1 : null) : (isInt ? br[j - 1] + 1 : br[j - 1]), hi = br[j], t;
        if (j === br.length) { t = "> " + fmt(br[j - 1]); }
        else if (lo == null) { t = "< " + fmt(hi); }
        else if (isInt && lo === hi) { t = fmt(hi); }
        else { t = fmt(lo) + "\u2013" + fmt(hi); }
        key.push({ text: t, f: steps[j], n: cnt[j + 1] || 0 });
      }
      key.reverse();
      key.push({ text: "none / not available", f: SIZE_NONE, n: cnt[0] });
      S.sizeKey = key;
    }
    var HAS_TXT = { gene_count: "genes", symptom_count: "symptoms", pathway_count: "pathways" };   // v4.14.3: former Show items, now Color items
    function catOf(p) {     // legend category key of a point in the current colour mode
      if (S.colourBy === "cluster") { return p.cluster == null ? "NA" : String(p.cluster); }
      if (S.colourBy === "cancer") { return p.is_cancer ? "cancer" : "non-cancer"; }
      if (S.colourBy === "class") { return p.disease_class || "NA"; }
      var v = av(p, S.colourBy);
      if (S.colourBy === "gwas_any") { return v ? "GWAS evidence" : "no GWAS evidence"; }
      if (S.colourBy === "prev_known") { return v ? "prevalence known" : "prevalence not available"; }
      if (S.colourBy === "conf_rank") { return v === 3 ? "high confidence" : v === 2 ? "medium confidence" : v === 1 ? "low confidence" : "NA"; }
      if (HAS_TXT[S.colourBy]) { return Number(v) > 0 ? "has " + HAS_TXT[S.colourBy] : "no " + HAS_TXT[S.colourBy]; }
      return v == null || v === "" ? "NA" : String(v);
    }
    function visible(i) {
      var p = S.pts[i];
      if (S.hidden.size && S.hidden.has(catOf(p))) { return false; }
      if (S.showOnly !== "all") { var v = av(p, S.showOnly); if (!v) { return false; } }
      return true;
    }
    function resize() {
      var r = wrap.getBoundingClientRect();
      S.dpr = window.devicePixelRatio || 1;
      S.W = Math.max(100, r.width); S.H = Math.max(100, r.height);
      canvas.width = Math.round(S.W * S.dpr); canvas.height = Math.round(S.H * S.dpr);
      canvas.style.width = S.W + "px"; canvas.style.height = S.H + "px";
      buildGrid(); draw();
    }
    function extent() {
      if (S.ext && S.ext.src === S.pts) { return S.ext; }
      var x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      S.pts.forEach(function (p) {
        if (p.x < x0) { x0 = p.x; } if (p.x > x1) { x1 = p.x; }
        if (p.y < y0) { y0 = p.y; } if (p.y > y1) { y1 = p.y; }
      });
      S.ext = { src: S.pts, x0: x0, x1: x1, y0: y0, y1: y1 };
      return S.ext;
    }
    function fitTarget() {
      if (!S.pts.length) { return null; }
      var e = extent(), pad = 16, w = (e.x1 - e.x0) || 1, h = (e.y1 - e.y0) || 1;
      // v4.4.2: keep the left strip free for the Selected sidebar (236 px + margins) on wide maps
      var padL = S.W >= 800 ? Math.min(260, Math.round(S.W * 0.22)) : pad;
      var s = Math.min((S.W - padL - pad) / w, (S.H - 2 * pad) / h);
      return { s: s, tx: padL + (S.W - padL - pad) / 2 - s * (e.x0 + e.x1) / 2, ty: S.H / 2 + s * (e.y0 + e.y1) / 2 };
    }
    function fit() {
      var t = fitTarget(); if (!t) { return; }
      cancelAnim();
      S.view.s = t.s; S.baseS = t.s;  // fitted scale: point radius grows modestly with zoom
      S.view.tx = t.tx; S.view.ty = t.ty;
    }
    // eased view transition (rAF); a user gesture cancels it
    var anim = null;
    function cancelAnim() { if (anim) { if (typeof cancelAnimationFrame === "function") { cancelAnimationFrame(anim.id); } anim = null; } }
    function animateTo(t, tag, ms) {   // v4.15.23: optional duration in ms (default ANIM_MS)
      cancelAnim();
      var from = { s: S.view.s, tx: S.view.tx, ty: S.view.ty };
      var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (typeof requestAnimationFrame !== "function" || reduce) { S.view.s = t.s; S.view.tx = t.tx; S.view.ty = t.ty; buildGrid(); draw(); return; }
      var t0 = null, me = { tag: tag };
      anim = me;
      function step(ts) {
        if (anim !== me) { return; }
        if (t0 === null) { t0 = ts; }
        var k = Math.min(1, (ts - t0) / (ms > 0 ? ms : ANIM_MS)), v = interpView(from, t, easeInOutCubic(k), S.W, S.H);
        S.view.s = v.s; S.view.tx = v.tx; S.view.ty = v.ty;
        if (k < 1) { draw(); me.id = requestAnimationFrame(step); }
        else { anim = null; S.view.s = t.s; S.view.tx = t.tx; S.view.ty = t.ty; buildGrid(); draw(); }
      }
      me.id = requestAnimationFrame(step);
    }
    function fitAnimated() {
      var t = fitTarget(); if (!t) { return; }
      S.baseS = t.s; animateTo(t);
    }
    function isFitView() {
      var t = fitTarget(); if (!t) { return true; }
      return Math.abs(S.view.s / t.s - 1) < 0.03 && Math.abs(S.view.tx - t.tx) < 6 && Math.abs(S.view.ty - t.ty) < 6;
    }
    function syncBack() { if (backBtn) { backBtn.hidden = isFitView(); } syncZoomPanel(); }
    function sx(p) { return p.x * S.view.s + S.view.tx; }
    function sy(p) { return -p.y * S.view.s + S.view.ty; }

    // Uniform screen-space grid for hover hit testing (rebuilt after every view change).
    var CELL = 12;
    function buildGrid() {
      if (!S.pts.length) { S.grid = null; return; }
      var nx = Math.ceil(S.W / CELL) + 1, ny = Math.ceil(S.H / CELL) + 1, g = new Map();
      for (var i = 0; i < S.pts.length; i++) {
        if (!visible(i)) { continue; }
        var X = sx(S.pts[i]), Y = sy(S.pts[i]);
        if (X < 0 || Y < 0 || X > S.W || Y > S.H) { continue; }
        var k = Math.floor(X / CELL) + Math.floor(Y / CELL) * nx;
        var b = g.get(k); if (b) { b.push(i); } else { g.set(k, [i]); }
      }
      S.grid = { g: g, nx: nx, ny: ny };
    }
    function hit(X, Y) {
      if (!S.grid) { return -1; }
      // plain dots: nearest within 8 px; marked dots (highlight, layers, selection, neighbours, drug overlay) win within ~14 px
      var cx = Math.floor(X / CELL), cy = Math.floor(Y / CELL), best = -1, bd = 64, anyMark = S.hl.size || S.layers.length || S.sel.size || S.nbr.size || S.drug;
      for (var dy = -2; dy <= 2; dy++) {
        for (var dx = -2; dx <= 2; dx++) {
          var b = S.grid.g.get((cx + dx) + (cy + dy) * S.grid.nx);
          if (!b) { continue; }
          for (var j = 0; j < b.length; j++) {
            var p = S.pts[b[j]], ddx = sx(p) - X, ddy = sy(p) - Y, d = ddx * ddx + ddy * ddy;
            if (anyMark && isMarked(p.id)) { d = d / 3; }
            if (d < bd) { bd = d; best = b[j]; }
          }
        }
      }
      return best;
    }

    // ---------------------------------------------------------------- marked points
    // A disease is "marked" when it is in the highlight set, an annotation layer, the selection, the neighbour rings, the drug
    // overlay or is the query. Marked points get a distinct marker, win the hover hit-test within ~14 px, and the hover card
    // shows the same marker icon so the user can tell by moving the mouse which dots are the marked ones.
    function isMarked(id) {
      if (S.hl.has(id) || S.sel.has(id) || S.nbr.has(id) || S.query === id) { return true; }
      if (S.drug && S.drug.byId && S.drug.byId[id]) { return true; }
      for (var i = 0; i < S.layers.length; i++) { if (S.layers[i].ids.indexOf(id) >= 0) { return true; } }
      return false;
    }
    function hexPath(c, X, Y, R) {
      c.beginPath();
      for (var k = 0; k < 6; k++) { var a = Math.PI / 6 + k * Math.PI / 3, x = X + R * Math.cos(a), y = Y + R * Math.sin(a); if (k) { c.lineTo(x, y); } else { c.moveTo(x, y); } }
      c.closePath();
    }
    function drawHex(X, Y, R, col, alpha) {
      ctx.globalAlpha = 1; ctx.lineWidth = 3; ctx.strokeStyle = "#fff"; hexPath(ctx, X, Y, R); ctx.stroke();   // white halo
      ctx.globalAlpha = alpha == null ? 1 : alpha; ctx.fillStyle = col; ctx.fill();
      ctx.globalAlpha = 1; ctx.lineWidth = 1.3; ctx.strokeStyle = "#1f2937"; ctx.stroke();
    }
    // tiny inline SVG icons for the hover card (same shapes as on the map)
    function svgIcon(kind, col) {
      var s = '<svg class="tt-ico" viewBox="0 0 14 14" width="14" height="14" aria-hidden="true">';
      if (kind === "hex") { var pts = []; for (var k = 0; k < 6; k++) { var a = Math.PI / 6 + k * Math.PI / 3; pts.push((7 + 5.6 * Math.cos(a)).toFixed(1) + "," + (7 + 5.6 * Math.sin(a)).toFixed(1)); }
        s += '<polygon points="' + pts.join(" ") + '" fill="' + col + '" stroke="#fff" stroke-width="1.2"/>'; }
      else if (kind === "ring") { s += '<circle cx="7" cy="7" r="2.2" fill="' + col + '"/><circle cx="7" cy="7" r="5.2" fill="none" stroke="' + col + '" stroke-width="1.6"/>'; }
      else if (kind === "big") { s += '<circle cx="7" cy="7" r="5.4" fill="' + col + '" stroke="#fff" stroke-width="1.4"/>'; }
      else { s += '<circle cx="7" cy="7" r="4.6" fill="' + col + '" stroke="#fff" stroke-width="0.8"/>'; }
      return s + "</svg>";
    }

    // ---------------------------------------------------------------- drawing
    function colourOf(p) {
      if (S.colourBy === "cluster") {
        return p.cluster == null ? CLASS_COL.NA : clusterColour(p.cluster);
      }
      if (S.colourBy === "cancer") { return p.is_cancer ? CANCER_COL.cancer : CANCER_COL.other; }
      if (S.colourBy === "class") { return CLASS_COL[p.disease_class] || CLASS_COL.NA; }
      return catColour(catOf(p));
    }
    var CAT_FIXED = { "GWAS evidence": "#c2410c", "no GWAS evidence": "#c9c9c9", "prevalence known": "#047857",
                      "prevalence not available": "#c9c9c9", "has genes": "#1d4ed8", "no genes": "#c9c9c9", "has symptoms": "#be185d", "no symptoms": "#c9c9c9",
                      "has pathways": "#0f766e", "no pathways": "#c9c9c9",
                      "high confidence": "#047857", "medium confidence": "#f59e0b", "low confidence": "#7c3aed", "other": "#bdbdbd", "NA": "#d4d4d4" };
    var catIdx = {};
    function catColour(k) {
      if (CAT_FIXED[k]) { return CAT_FIXED[k]; }
      if (catIdx[k] == null) { catIdx[k] = Object.keys(catIdx).length; }
      return CLUSTER_PAL[catIdx[k] % CLUSTER_PAL.length];
    }
    function catCounts() {
      var c = {}; S.pts.forEach(function (p) { var k = catOf(p); c[k] = (c[k] || 0) + 1; }); return c;
    }
    function draw() {
      ctx.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
      ctx.clearRect(0, 0, S.W, S.H);
      syncBack();
      if (!S.pts.length) { return; }
      var r = Math.max(1.2, Math.min(4, 1.2 * Math.sqrt(S.view.s / (S.baseS || S.view.s))));
      S.rCur = r;
      if (S.sizeF && S.keyR != null && Math.abs(S.keyR - r) > 0.05) { setTimeout(drawSizeKey, 0); }   // keep size key in step with zoom
      var dim = S.nbr.size || S.hl.size || S.query || S.drug || S.layers.length;
      ctx.globalAlpha = dim ? ALPHA_DIM : (S.sizeF ? ALPHA_SIZED : ALPHA_BASE);
      // group by legend category (not by colour: the cluster palette repeats hues), so z-order follows category size
      var groups = {};
      for (var i = 0; i < S.pts.length; i++) {
        if (!visible(i)) { continue; }
        var k = catOf(S.pts[i]); (groups[k] || (groups[k] = [])).push(i);
      }
      var order = Object.keys(groups);
      // z-order rule: categories with the most diseases drawn first, fewest last (on top) so small categories never hide
      order.sort(function (a, b) { return groups[b].length - groups[a].length || (a < b ? -1 : 1); });
      S.zOrder = order;
      order.forEach(function (k) {
        var idx = groups[k];
        ctx.fillStyle = colourOf(S.pts[idx[0]]);
        if (S.sizeF) {
          // within a category, large first so small points stay on top; one fill per point so overlaps show through alpha
          idx = idx.slice().sort(function (a, b) { return S.sizeF[b] - S.sizeF[a]; });
          idx.forEach(function (i) {
            var p = S.pts[i], X = sx(p), Y = sy(p), ri = r * S.sizeF[i];
            if (X < -ri || Y < -ri || X > S.W + ri || Y > S.H + ri) { return; }
            ctx.beginPath(); ctx.arc(X, Y, ri, 0, 2 * Math.PI); ctx.fill();
          });
          return;
        }
        ctx.beginPath();
        idx.forEach(function (i) {
          var p = S.pts[i], X = sx(p), Y = sy(p);
          if (X < -5 || Y < -5 || X > S.W + 5 || Y > S.H + 5) { return; }
          ctx.moveTo(X + r, Y); ctx.arc(X, Y, r, 0, 2 * Math.PI);
        });
        ctx.fill();
      });
      ctx.globalAlpha = 1;
      // highlight set: orange hexagons with a white halo and dark outline (distinct from round disease dots and drug symbols)
      if (S.hl.size) {
        var HR = Math.max(4.5, Math.min(8, r * 2.4));
        Array.from(S.hl).map(function (id) { return [id, S.hlW ? (S.hlW[id] || 0) : 1]; })
          .sort(function (x, y) { return x[1] - y[1]; })                       // strongest drawn last = on top
          .forEach(function (e) {
            var i = S.byId[e[0]]; if (i == null) { return; }
            var X = sx(S.pts[i]), Y = sy(S.pts[i]);
            if (X < -10 || Y < -10 || X > S.W + 10 || Y > S.H + 10) { return; }
            var ws = S.hlW ? weightStyle(S.hlW[e[0]]) : null;
            drawHex(X, Y, ws ? Math.max(HR * 0.8, ws.r * 1.15) : HR, HL_COL, ws ? Math.max(0.55, ws.alpha) : 0.95);
          });
        ctx.globalAlpha = 1;
      }
      // assistant / user annotation layers: filled dot + coloured ring per layer
      S.layers.map(function (L, li) { return [L, li]; }).sort(function (a, b) { return b[0].ids.length - a[0].ids.length; }).forEach(function (pair) {
        var L = pair[0], li = pair[1];
        var rr = 4.5 + li * 1.6;
        ctx.fillStyle = L.col; ctx.strokeStyle = L.col; ctx.lineWidth = 1.8;
        L.ids.forEach(function (id) {
          var i = S.byId[id]; if (i == null) { return; }
          var X = sx(S.pts[i]), Y = sy(S.pts[i]);
          if (X < -10 || Y < -10 || X > S.W + 10 || Y > S.H + 10) { return; }
          ctx.globalAlpha = 0.75; ctx.beginPath(); ctx.arc(X, Y, 2.6, 0, 2 * Math.PI); ctx.fill();
          ctx.globalAlpha = 0.85; ctx.beginPath(); ctx.arc(X, Y, rr, 0, 2 * Math.PI); ctx.stroke();
        });
      });
      ctx.globalAlpha = 1;
      // neighbours as rings
      if (S.nbr.size) {
        var RG = {};
        var INF = [], prio = !window.DisAtlasNbOrder || window.DisAtlasNbOrder.isOn();
        S.nbr.forEach(function (id) {
          var i = S.byId[id]; if (i == null) { return; }
          var inf = S.nbrInfo[id] || {};
          if (inf.inf && prio) { INF.push(i); return; }   // H51: infectious neighbours drawn muted (display only)
          var st = ringStyle(inf.p, inf.sd), key = st.lw + "|" + st.alpha + "|" + st.dashed;
          (RG[key] || (RG[key] = { st: st, ids: [] })).ids.push(i);
        });
        if (INF.length) {
          ctx.globalAlpha = 0.7; ctx.strokeStyle = NB_INF_COL; ctx.lineWidth = 0.6; ctx.setLineDash([2, 2]); ctx.beginPath();
          INF.forEach(function (i) { var X = sx(S.pts[i]), Y = sy(S.pts[i]); ctx.moveTo(X + 4, Y); ctx.arc(X, Y, 4, 0, 2 * Math.PI); });
          ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1;
        }
        // v4.4.2: solid blue dot with a white halo so Top-K stands out on the dimmed map; outer ring keeps the confidence code
        // v4.4.3: smaller target (centre dot 2.2 px, ring 5 px, thin strokes) so dense Top-K areas stay readable
        ctx.globalAlpha = 0.95; ctx.fillStyle = NB_COL; ctx.strokeStyle = "#fff"; ctx.lineWidth = 0.8; ctx.beginPath();
        Object.keys(RG).forEach(function (key) { RG[key].ids.forEach(function (i) { var X = sx(S.pts[i]), Y = sy(S.pts[i]); ctx.moveTo(X + 2.2, Y); ctx.arc(X, Y, 2.2, 0, 2 * Math.PI); }); });
        ctx.fill(); ctx.stroke();
        ctx.strokeStyle = NB_COL;
        Object.keys(RG).forEach(function (key) {
          var g = RG[key];
          ctx.lineWidth = 0.6 + 0.45 * g.st.lw; ctx.globalAlpha = Math.max(0.75, g.st.alpha); ctx.setLineDash(g.st.dashed ? [3, 2] : []); ctx.beginPath();
          g.ids.forEach(function (i) { var X = sx(S.pts[i]), Y = sy(S.pts[i]); ctx.moveTo(X + 5, Y); ctx.arc(X, Y, 5, 0, 2 * Math.PI); });
          ctx.stroke();
        });
        ctx.setLineDash([]); ctx.globalAlpha = 1;
      }
      // drug annotation: one symbol per disease, by development status (rarest status drawn last = on top)
      if (S.drug && S.drug.rows.length) {
        var ST = window.DisAtlasDrugStyle || {}, CNT = {};
        S.drug.rows.forEach(function (row) { CNT[row.status] = (CNT[row.status] || 0) + 1; });
        // z-order by status size: most frequent first, least frequent last (on top); ties keep the clinical order
        var BASE = (ST.ORDER || []).slice().reverse();
        var ORD = BASE.slice().sort(function (a, b) { return ((CNT[b] || 0) - (CNT[a] || 0)) || (BASE.indexOf(a) - BASE.indexOf(b)); });
        ctx.globalAlpha = 0.82;
        var R = Math.max(8, Math.min(13, r * 3.8));   // v4.10.11: larger, bold markers
        ORD.forEach(function (st) {
          S.drug.rows.forEach(function (row) {
            if (row.status !== st) { return; }
            var i = S.byId[row.disease_id]; if (i == null) { return; }
            var ds = drugRowStyle(row, window.DisAtlasShading), X_ = sx(S.pts[i]), Y_ = sy(S.pts[i]);
            ctx.globalAlpha = ds.alpha >= 0.8 ? 1 : ds.alpha;   // v4.10.11: full opacity unless the disease is a hub (lighter by design)
            drawSym(st, X_, Y_, R, (ST.COL || {})[st] || "#333");
            if (ds.ring) {
              ctx.globalAlpha = 0.95; ctx.strokeStyle = ds.ring; ctx.lineWidth = 2; ctx.setLineDash([3, 2]);
              ctx.beginPath(); ctx.arc(X_, Y_, R + 4, 0, 2 * Math.PI); ctx.stroke(); ctx.setLineDash([]);
            }
          });
        });
        ctx.globalAlpha = 1;
      }
      // selected diseases (tags under the map)
      if (S.sel.size) {
        ctx.fillStyle = Q_COL; ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.5;
        S.sel.forEach(function (id) {
          var i = S.byId[id]; if (i == null) { return; }
          ctx.beginPath(); ctx.arc(sx(S.pts[i]), sy(S.pts[i]), 6, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
        });
      }
      // query point
      var qi = S.query != null ? S.byId[S.query] : null;
      if (qi != null) {
        var qp = S.pts[qi], QX = sx(qp), QY = sy(qp);
        ctx.fillStyle = Q_COL; ctx.strokeStyle = "#fff"; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(QX, QY, 8, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
      }
      // v4.4: point pinged from a docked list row (drug / biology)
      var pgi = S.ping != null ? S.byId[S.ping] : null;
      if (pgi != null) {
        var pp = S.pts[pgi], PX = sx(pp), PY = sy(pp);
        ctx.globalAlpha = 1; ctx.strokeStyle = "#111"; ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.arc(PX, PY, 12, 0, 2 * Math.PI); ctx.stroke();
        ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.arc(PX, PY, 14.5, 0, 2 * Math.PI); ctx.stroke();
      }
      // hovered point
      if (S.hover >= 0 && S.pts[S.hover]) {
        var hp = S.pts[S.hover], HX = sx(hp), HY = sy(hp);
        if (S.hl.has(hp.id)) { drawHex(HX, HY, 9, HL_COL, 1); }
        else { ctx.globalAlpha = 1; ctx.fillStyle = colourOf(hp); ctx.strokeStyle = "#fff"; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(HX, HY, 5.5, 0, 2 * Math.PI); ctx.fill(); ctx.stroke(); }
        ctx.strokeStyle = "#111"; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(HX, HY, 10.5, 0, 2 * Math.PI); ctx.stroke();
      }
      drawClusterLabels();
      drawMini();
    }
    // cluster names: only when zoomed out (<= 2.4x the full fit), collision-free, biggest clusters first
    function clusterLabelFont(weak) { return (weak ? "italic 10px " : "600 11px ") + "system-ui, -apple-system, 'Segoe UI', sans-serif"; }
    function drawClusterLabels() {
      if (!S.clusters.length || (labelsEl && labelsEl.checked === false) || !S.baseS || S.view.s / S.baseS > 2.4) { return; }
      var items = S.clusters.map(function (c) { return { x: c.x * S.view.s + S.view.tx, y: -c.y * S.view.s + S.view.ty, text: shortLabel(c.label), n: c.n, weak: c.basis === "central" }; })
        .filter(function (it) { return it.x > 0 && it.y > 0 && it.x < S.W && it.y < S.H; });
      var placed = placeLabels(items, function (t, weak) { ctx.font = clusterLabelFont(weak); return ctx.measureText(t).width + 6; }, S.W, S.H, 40);
      ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.lineJoin = "round";
      placed.forEach(function (p) {
        ctx.font = clusterLabelFont(p.weak);
        ctx.globalAlpha = p.weak ? 0.7 : 0.95;
        ctx.lineWidth = 3; ctx.strokeStyle = "rgba(255,255,255,0.88)"; ctx.strokeText(p.text, p.x, p.y);
        ctx.fillStyle = p.weak ? "#555" : "#1c1c1c"; ctx.fillText(p.text, p.x, p.y);
      });
      ctx.globalAlpha = 1; ctx.textAlign = "start"; ctx.textBaseline = "alphabetic";
    }
    // overview with the current viewport (shown only when zoomed in)
    function drawMini() {
      if (!mini || !S.pts.length) { return; }
      var zoomed = !!S.baseS && S.view.s / S.baseS > 1.25;
      mini.hidden = !zoomed; syncZoomPanel();
      if (!zoomed || typeof document.createElement !== "function") { return; }
      var mw = mini.width, mh = mini.height, mctx = mini.getContext("2d"), ext = extent();
      if (!S.miniBase || S.miniBase.src !== S.pts) {
        var oc = document.createElement("canvas"); oc.width = mw; oc.height = mh;
        var octx = oc.getContext("2d"), T = miniTransform(ext, mw, mh);
        octx.fillStyle = "rgba(90,90,90,0.55)";
        for (var i = 0; i < S.pts.length; i++) { octx.fillRect(Math.round(S.pts[i].x * T.s + T.ox), Math.round(-S.pts[i].y * T.s + T.oy), 1.4, 1.4); }
        S.miniBase = { src: S.pts, canvas: oc };
      }
      mctx.clearRect(0, 0, mw, mh);
      mctx.fillStyle = "rgba(255,255,255,0.92)"; mctx.fillRect(0, 0, mw, mh);
      mctx.drawImage(S.miniBase.canvas, 0, 0);
      var vr = miniViewport(S.view, S.W, S.H, ext, mw, mh);
      mctx.strokeStyle = "#d7191c"; mctx.lineWidth = 1.5; mctx.strokeRect(vr.x, vr.y, vr.w, vr.h);
    }
    function drawSym(st, X, Y, R, col) {
      ctx.beginPath();
      if (st === "approved") {
        for (var k = 0; k < 10; k++) {
          var a = -Math.PI / 2 + k * Math.PI / 5, rr = k % 2 ? R * 0.45 : R * 1.15;
          if (k) { ctx.lineTo(X + rr * Math.cos(a), Y + rr * Math.sin(a)); } else { ctx.moveTo(X + rr * Math.cos(a), Y + rr * Math.sin(a)); }
        }
        ctx.closePath();
      } else if (st === "phase3") {
        ctx.moveTo(X, Y - R); ctx.lineTo(X + R * 0.95, Y + R * 0.7); ctx.lineTo(X - R * 0.95, Y + R * 0.7); ctx.closePath();
      } else if (st === "phase2") {
        ctx.rect(X - R * 0.72, Y - R * 0.72, R * 1.44, R * 1.44);
      } else if (st === "phase1") {
        ctx.moveTo(X, Y - R); ctx.lineTo(X + R * 0.8, Y); ctx.lineTo(X, Y + R); ctx.lineTo(X - R * 0.8, Y); ctx.closePath();
      } else if (st === "phase4") {
        ctx.arc(X, Y, R * 0.75, 0, 2 * Math.PI);
      } else {
        var d = R * 0.6; ctx.strokeStyle = "#fff"; ctx.lineWidth = 6; ctx.lineCap = "round";
        ctx.moveTo(X - d, Y - d); ctx.lineTo(X + d, Y + d); ctx.moveTo(X + d, Y - d); ctx.lineTo(X - d, Y + d); ctx.stroke();
        ctx.beginPath(); ctx.strokeStyle = col; ctx.lineWidth = 3.4;
        ctx.moveTo(X - d, Y - d); ctx.lineTo(X + d, Y + d); ctx.moveTo(X + d, Y - d); ctx.lineTo(X - d, Y + d); ctx.stroke(); ctx.lineCap = "butt";
        return;
      }
      // v4.10.11: white halo, filled colour, then a dark outline so the symbol stands out on the coloured dots
      ctx.lineJoin = "round"; ctx.strokeStyle = "#fff"; ctx.lineWidth = 5; ctx.stroke();
      ctx.fillStyle = col; ctx.fill(); ctx.strokeStyle = "#1a1a1a"; ctx.lineWidth = 1.8; ctx.stroke(); ctx.lineJoin = "miter";
    }
    // size key: top-right overlay over the canvas; one row per size class with the real on-map circle and disease count
    function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
    function drawSizeKey() {
      var box = panel.querySelector(".map-sizekey"); if (!box) { return; }
      if (!S.sizeF || !S.sizeKey) { box.hidden = true; box.innerHTML = ""; S.keyR = null; return; }
      var r = S.rCur || 1.2, fl = S.ann && S.ann.fields, f = Array.isArray(fl) ? fl.filter(function (x) { return x.key === S.sizeBy; })[0] : (fl && fl[S.sizeBy]);
      var lab = f ? f.label : ({ prev_norm: "Prevalence", symptom_count: "Symptoms (HPO)", gene_count: "Genes with evidence", pathway_count: "Pathways", gwas_assoc: "GWAS associations", drug_count: "Drugs", drug_approved: "Approved drugs" }[S.sizeBy] || S.sizeBy);
      var maxD = Math.max(4, 2 * r * SIZE_STEPS[SIZE_STEPS.length - 1]);
      // v4.4.4: compact key - short title, unit and column hint moved to the tooltip
      box.title = "Point size = " + lab + (SIZE_UNIT[S.sizeBy] ? " (" + SIZE_UNIT[S.sizeBy] + ")" : "") + ". Right column: number of diseases in each size class.";
      var h = '<div class="map-sizekey-title">Size: ' + esc(lab) + '</div>';
      S.sizeKey.forEach(function (k) {
        var d = Math.max(3, 2 * r * k.f);
        h += '<div class="map-sizekey-row"><span class="map-sizekey-dot" style="width:' + maxD.toFixed(1) + 'px"><i style="width:' + d.toFixed(1) +
             'px;height:' + d.toFixed(1) + 'px"></i></span><span>' + esc(/^none/i.test(k.text) ? "n/a" : k.text) + '</span><span class="map-sizekey-n">' + k.n.toLocaleString() + '</span></div>';
      });
      box.innerHTML = h; box.hidden = false; S.keyR = r;
    }
    function drawLegend() {
      var items = [];
      if (S.colourBy === "cluster") {
        var ccl = catCounts(), ck = Object.keys(ccl).sort(function (a, b) { return (a === "NA") - (b === "NA") || ccl[b] - ccl[a]; });
        if (!ck.length || (ck.length === 1 && ck[0] === "NA")) { items.push(["no cluster labels", CLUSTER_PAL[0], "dot"]); }
        else {
          var lab = {}; S.clusters.forEach(function (c) { lab[String(c.cluster)] = c.label; });
          items.push([ck.filter(function (k) { return k !== "NA"; }).length + " clusters:", "#333", "text"]);
          ck.forEach(function (k) {
            var name = k === "NA" ? "no cluster" : "C" + k + " \u2013 " + (lab[k] || "cluster " + k);
            items.push([name + " (" + ccl[k].toLocaleString() + ")", k === "NA" ? CLASS_COL.NA : clusterColour(+k), "dot", null, k, lab[k] || name]);
          });
          items.push(["show all", "#333", "action", "all"], ["hide all", "#333", "action", "none"]);
          items.push(["click an entry to hide / show it", "#888", "hint"]);
        }
      } else if (S.colourBy !== "class" && S.colourBy !== "cancer" && !S.ann) {
        items.push(["annotations not available for this release", "#999", "text"]);
      } else if (S.colourBy === "conf_rank" && S.ann && !S.ann.cols.conf_rank) {
        items.push(["computing confidence for all diseases (about a minute after a restart); the points take their colour when it is done", "#888", "text"]);
      } else {
        var cc = catCounts(), keys = Object.keys(cc).sort(function (a, b) { return (a === "NA" || a === "other") - (b === "NA" || b === "other") || cc[b] - cc[a]; });
        keys.forEach(function (k) {
          var col = S.colourBy === "class" ? (CLASS_COL[k] || CLASS_COL.NA) : S.colourBy === "cancer" ? (k === "cancer" ? CANCER_COL.cancer : CANCER_COL.other) : catColour(k);
          items.push([k + " (" + cc[k].toLocaleString() + ")", col, "dot", null, k]);
        });
        if (keys.length > 1) { items.push(["click an entry to hide / show it", "#888", "hint"]); }
      }

      if (S.showOnly !== "all") { items.push(["showing only diseases " + (SHOW_TXT[S.showOnly] || S.showOnly), "#555", "hint"]); }
      if (S.sel.size > 1) { items.push(["selected (" + S.sel.size + ")", Q_COL, "dot"]); }
      else if (S.query != null || S.sel.size) { items.push(["selected", Q_COL, "dot big"]); }
      if (S.nbr.size) { items.push(["neighbours (" + S.nbr.size + ") - thicker ring = stronger link, dashed = model runs disagree", NB_COL, "ring"]); }
      if (S.hl.size) { items.push([S.hlLabel + " (" + S.hl.size + ")", HL_COL, "hex"]); }
      S.layers.forEach(function (L) { var n = 0; L.ids.forEach(function (id) { if (S.byId[id] != null) { n++; } }); items.push([L.label + " (" + n + ")", L.col, "ring"]); });
      if (S.drug) {
        var STY = window.DisAtlasDrugStyle || { ORDER: [], SYM: {}, COL: {} }, cnt = {};
        S.drug.rows.forEach(function (row) { if (S.byId[row.disease_id] != null) { cnt[row.status] = (cnt[row.status] || 0) + 1; } });
        items.push([S.drug.label + ":", "#333", "text"]);
        STY.ORDER.forEach(function (st) { if (cnt[st]) { items.push([(S.drug.labels[st] || st) + " (" + cnt[st] + ")", STY.COL[st], "sym", STY.SYM[st]]); } });
        shadingLegendItems(S.drug.sh, window.DisAtlasShading).forEach(function (x) { items.push(x); });
      }
      legend.innerHTML = "";
      items.forEach(function (it) {
        var s = document.createElement("span"); s.className = "map-legend-item";
        var sw = document.createElement("i"); sw.className = "map-swatch " + it[2];
        if (it[0] === "break") { s.className = "map-legend-break"; legend.appendChild(s); return; }
        if (it[2] === "hex") {
          var hx = document.createElement("span"); hx.className = "map-swatch-svg"; hx.innerHTML = svgIcon("hex", it[1]);
          s.appendChild(hx); s.appendChild(document.createTextNode(it[0])); legend.appendChild(s); return;
        }
        if (it[2] === "size") {
          var d = Math.round(2 * it[3]); sw.className = "map-swatch size";
          sw.style.width = d + "px"; sw.style.height = d + "px"; sw.style.background = it[1];
          s.appendChild(sw); s.appendChild(document.createTextNode(it[0])); legend.appendChild(s); return;
        }
        if (it[2] === "sh") {   // v4.10.0: shading legend entry = show/hide toggle (shading.js)
          s.classList.add("map-legend-sh"); s.classList.add("sh-" + it[3]); s.setAttribute("role", "button"); s.tabIndex = 0;
          s.dataset.sh = it[3]; s.title = it[5] + " - click to hide / show"; if (!it[4]) { s.classList.add("off"); }
          sw.className = "map-swatch sh-swatch sh-" + it[3]; sw.style.borderColor = it[1];
          s.appendChild(sw); s.appendChild(document.createTextNode(it[0])); legend.appendChild(s); return;
        }
        if (it[2] === "text") { s.style.fontWeight = "600"; s.appendChild(document.createTextNode(it[0])); legend.appendChild(s); return; }
        if (it[2] === "hint") { s.classList.add("map-legend-hint"); s.appendChild(document.createTextNode(it[0])); legend.appendChild(s); return; }
        if (it[2] === "action") {
          s.className = "map-legend-action"; s.setAttribute("role", "button"); s.tabIndex = 0; s.dataset.act = it[3];
          s.appendChild(document.createTextNode(it[0])); legend.appendChild(s); return;
        }
        if (it[4] != null) {
          s.classList.add("map-legend-toggle"); s.setAttribute("role", "button"); s.tabIndex = 0;
          s.title = (it[5] ? it[5] + " - " : "") + "click to hide / show"; s.dataset.cat = it[4];
          if (S.hidden.has(it[4])) { s.classList.add("off"); }
        }
        if (it[2] === "sym") { sw.className = "map-sym"; sw.textContent = it[3]; sw.style.color = it[1]; }
        else if (it[2] === "ring") { sw.style.borderColor = it[1]; } else { sw.style.background = it[1]; }
        s.appendChild(sw); s.appendChild(document.createTextNode(it[0])); legend.appendChild(s);
      });
    }
    function redraw() { draw(); drawLegend(); drawSizeKey(); syncHoverLabel(); }
    var SHOW_TXT = { gwas_any: "with GWAS evidence", prev_known: "with a prevalence value", gene_count: "with gene evidence",
                     symptom_count: "with symptom annotations", pathway_count: "with pathway evidence" };
    function fieldLabel(k) { if (k === "conf_rank") { return "Confidence"; } return (S.ann && S.ann.fields[k] && S.ann.fields[k].label) || k; }
    function toggleCat(k) { if (S.hidden.has(k)) { S.hidden.delete(k); } else { S.hidden.add(k); } buildGrid(); redraw(); }
    function legendAct(a) {
      if (a === "all") { S.hidden = new Set(); } else { S.hidden = new Set(Object.keys(catCounts())); }
      buildGrid(); redraw();
    }
    // v4.10.8: a vertical wheel over the legend scrolls the page; the legend moves sideways with a horizontal swipe, shift + wheel or its scroll bar
    legend.addEventListener("click", function (e) {
      var a = e.target.closest && e.target.closest(".map-legend-action"); if (a) { legendAct(a.dataset.act); return; }
      var h = e.target.closest && e.target.closest(".map-legend-sh"); if (h) { if (window.DisAtlasShading) { window.DisAtlasShading.toggle(h.dataset.sh); } return; }
      var t = e.target.closest && e.target.closest(".map-legend-toggle"); if (t) { toggleCat(t.dataset.cat); }
    });
    legend.addEventListener("keydown", function (e) {
      if (e.key !== "Enter" && e.key !== " ") { return; }
      var a = e.target.closest && e.target.closest(".map-legend-action"); if (a) { e.preventDefault(); legendAct(a.dataset.act); return; }
      var h = e.target.closest && e.target.closest(".map-legend-sh"); if (h) { e.preventDefault(); if (window.DisAtlasShading) { window.DisAtlasShading.toggle(h.dataset.sh); } return; }
      var t = e.target.closest && e.target.closest(".map-legend-toggle"); if (t) { e.preventDefault(); toggleCat(t.dataset.cat); }
    });
    // ---------------------------------------------------------------- hover card
    function el(tag, cls, text) { var e = document.createElement(tag); if (cls) { e.className = cls; } if (text != null) { e.textContent = text; } return e; }
    function line(parent, key, val, cls) {
      var d = el("div", "tt-line" + (cls ? " " + cls : "")); if (key) { d.appendChild(el("span", "tt-k", key + ": ")); }
      if (val && typeof val === "object") { d.appendChild(val); } else { d.appendChild(document.createTextNode(val)); }
      parent.appendChild(d); return d;
    }
    function regionOf(p) {
      if (p.cluster == null) { return null; }
      for (var i = 0; i < S.clusters.length; i++) { if (S.clusters[i].cluster === p.cluster) { return S.clusters[i].label; } }
      return "cluster " + p.cluster;
    }
    function fmtN(v) { return v == null ? "–" : Number(v).toLocaleString(); }
    function prevText(p) {
      var v = av(p, "prev_per_million"), b = av(p, "prev_basis");
      if (!v) { return "Not Available"; }
      var per100k = v / 10, s = per100k >= 100 ? Math.round(per100k).toLocaleString() : per100k >= 1 ? per100k.toPrecision(2) : per100k.toPrecision(1);
      return (b === "class" ? "~" : "") + s + " per 100,000" + (b === "class" ? " (from a prevalence range)" : b === "subtypes" ? " (sum of subtypes)" : "");
    }
    function annLine(p, f) {
      var v = av(p, f);
      if (f === "gwas_any") { return v ? "yes (" + fmtN(av(p, "gwas_assoc")) + " hits, " + fmtN(av(p, "gwas_genes_ot")) + " GWAS-supported genes)" : "no"; }
      if (f === "prev_known") { return v ? "yes" : "no"; }
      if (f === "conf_rank") { return v === 3 ? "high" : v === 2 ? "medium" : v === 1 ? "low" : "computing"; }
      if (f === "prev_norm") { return v == null ? "Not Available" : "top " + Math.max(1, Math.round(100 - 100 * v)) + "% most prevalent"; }
      return v == null ? "–" : String(typeof v === "number" ? v.toLocaleString() : v);
    }
    function renderTip(h, X, Y) {
      var p = S.pts[h], B = S.brief[p.id];
      tip.textContent = "";
      var pc = colourOf(p); tip.style.borderLeft = "5px solid " + pc;
      var hd = el("div", "tt-head"), nm = el("b", "tt-name");
      var ico = el("span", "tt-icon"); ico.innerHTML = S.hl.has(p.id) ? svgIcon("hex", HL_COL) : svgIcon("dot", pc); nm.appendChild(ico);
      nm.appendChild(document.createTextNode(p.label || p.id)); hd.appendChild(nm);
      hd.appendChild(el("span", "tt-tag", (p.disease_class || "NA") + (p.is_cancer ? " · cancer" : "") + (B && B.confidence ? " · " + B.confidence.word + " evidence" : "")));
      tip.appendChild(hd);
      var rg = regionOf(p); if (rg) { line(tip, "Region", rg); }
      if (B === undefined || B === "loading") { line(tip, null, "loading details…", "tt-muted"); }
      else if (B) {
        if (B.genes && B.genes.length) {
          var fl = (S.ann && S.ann.flagged[p.id]) || [], g = el("span");
          B.genes.slice(0, 5).forEach(function (x, k) {
            if (k) { g.appendChild(document.createTextNode(", ")); }
            g.appendChild(document.createTextNode(x.symbol || x.ensembl));
            if (fl.indexOf(x.symbol) >= 0) { g.appendChild(el("span", "tt-flag", " \u26a0 flagged")); }
          });
          if (B.n_genes > 5) { g.appendChild(document.createTextNode(" +" + (B.n_genes - 5))); }
          line(tip, "Genes (" + B.n_genes + ")", g);
        } else { line(tip, "Genes", "none in the atlas inputs"); }
        var bio = (B.processes && B.processes[0]) || (B.pathways && B.pathways[0]);
        if (bio) { line(tip, "Biology", bio.name); }
        var nn = B.nearest && B.nearest[0];
        if (nn) { line(tip, "Closest", nn.label + " · " + nn.probability.toFixed(2) + " " + (nn.level_word || "") + (B.nearest.length > 1 ? " (+" + (B.nearest.length - 1) + " more)" : "")); }
        var nApp = (B.drugs || []).filter(function (d) { return d.status === "approved"; }).length;
        line(tip, "Drugs", B.n_drugs ? (nApp ? nApp + " approved · " : "") + B.n_drugs + " total incl. trials" : "none recorded");
      }
      if (S.ann) {
        var src = av(p, "gene_src");
        line(tip, "Evidence", fmtN(av(p, "symptom_count")) + " symptoms (HPO) · " + fmtN(av(p, "gene_count")) + " genes · " +
             fmtN(av(p, "pathway_count")) + " pathways (Reactome)");
        if (src) { line(tip, "Gene sources", src, "tt-muted"); }
      }
      // context: pair A, highlight search, layers
      var ps = DA.pageState ? DA.pageState() : null;
      if (ps && ps.pair && ps.pair.a && ps.pair.a !== p.id) {
        var pk = ps.pair.a + "|" + p.id, pr = S.pairCache[pk];
        line(tip, "vs " + shortLabel(ps.pair.a_label || ps.pair.a, 24), pr === undefined || pr === "loading" ? "…" : pr ? pr : "–", "tt-ctx");
      }
      // markers this disease carries on the map, with the same icon as drawn
      var mk = [];
      if (S.hl.has(p.id)) { mk.push([svgIcon("hex", HL_COL), "in '" + shortLabel(S.hlLabel, 30) + "'"]); }
      S.layers.forEach(function (L2) { if (L2.ids.indexOf(p.id) >= 0) { mk.push([svgIcon("ring", L2.col), "layer: " + shortLabel(L2.label, 30)]); } });
      if (S.query === p.id || S.sel.has(p.id)) { mk.push([svgIcon("big", Q_COL), "selected"]); }
      if (S.nbr.has(p.id)) { mk.push([svgIcon("ring", (S.nbrInfo[p.id] || {}).inf ? NB_INF_COL : NB_COL), "neighbour of the selected disease" + ((S.nbrInfo[p.id] || {}).inf ? " (infectious: listed after disease-specific neighbours; score unchanged)" : "")]); }
      if (mk.length) {
        var mb = el("div", "tt-marks"); mk.forEach(function (x) { var s = el("span", "tt-mark"); s.innerHTML = x[0]; s.appendChild(document.createTextNode(x[1])); mb.appendChild(s); });
        tip.appendChild(mb);
      } else if (S.hl.size) { line(tip, "In '" + shortLabel(S.hlLabel, 24) + "'", "no", "tt-ctx"); }
      // dynamic part: what the current view / assistant asked for
      var dyn = S.hoverFields.slice();
      if (S.colourBy !== "cluster" && S.colourBy !== "class" && S.colourBy !== "cancer") { dyn.push(S.colourBy); }
      if (S.sizeF) { dyn.push(S.sizeBy); }
      dyn = uniq(dyn).filter(function (f) { return f !== "prev_known"; });
      if (dyn.length && S.ann) {
        var box = el("div", "tt-dyn"); box.appendChild(el("div", "tt-dyn-h", "For this view"));
        dyn.forEach(function (f) { line(box, fieldLabel(f), annLine(p, f)); });
        if (dyn.indexOf("gwas_any") >= 0 || dyn.indexOf("gwas_assoc") >= 0) {
          var gd = S.brief["gwas:" + p.id];
          if (gd && gd.top) { line(box, "Top GWAS", shortLabel(gd.top.top_trait, 60) + (gd.top.top_p ? " · p=" + Number(gd.top.top_p).toExponential(0) : "") + (gd.top.genes && gd.top.genes.length ? " · " + gd.top.genes.slice(0, 4).join(", ") : ""), "tt-muted"); }
        }
        tip.appendChild(box);
      }
      var dr = S.drug && S.drug.byId[p.id];
      if (dr) {   // v4.4: drug block (the docked drug panel no longer repeats per-disease detail)
        var STY2 = window.DisAtlasDrugStyle || { SYM: {}, COL: {} }, db = el("div", "tt-drug");
        db.style.borderLeftColor = STY2.COL[dr.status] || "#0f766e";
        var dh = el("div", "tt-drug-h"); var sy_ = el("span", "sym", STY2.SYM[dr.status] || "\u25CF"); sy_.style.color = STY2.COL[dr.status] || "#0f766e";
        dh.appendChild(sy_); dh.appendChild(document.createTextNode(" " + S.drug.label)); db.appendChild(dh);
        db.appendChild(el("div", "tt-drug-s", (S.drug.labels[dr.status] || dr.status) + (dr.n_trials ? " · " + dr.n_trials + " trial" + (dr.n_trials === 1 ? "" : "s") : " · no trial count recorded")));
        var dsh = drugRowStyle(dr, window.DisAtlasShading);
        if (dsh.hub) { db.appendChild(el("div", "tt-drug-s sh-hub", "hub disease (lighter shade)")); }
        if (dsh.holdout) { db.appendChild(el("div", "tt-drug-s sh-holdout", "benchmark holdout: in the split used for model selection; shown for completeness")); }
        tip.appendChild(db);
      }
      if (S.hl.has(p.id) && S.hlLabel && !(S.drug && S.drug.byId[p.id])) { line(tip, "Linked via", S.hlLabel, "tt-muted"); }
      if (S.ann) { line(tip, "Prevalence", prevText(p), "tt-prev"); }
      tip.appendChild(el("div", "tt-foot", p.id + " · click for full briefing"));
      tip.hidden = false;
      var w = tip.offsetWidth || 300, hh = tip.offsetHeight || 200;
      var left = X + 14 + w > S.W ? X - 14 - w : X + 14, top = Y + 14 + hh > S.H ? Y - 14 - hh : Y + 14;
      tip.style.left = Math.max(2, left) + "px"; tip.style.top = Math.max(2, top) + "px";
    }
    function fillTip(h) {
      var p = S.pts[h]; if (!p) { return; }
      var rel = S.release ? "&release=" + encodeURIComponent(S.release) : "", jobs = [];
      if (S.brief[p.id] === undefined) {
        S.brief[p.id] = "loading";
        jobs.push(fetch("/api/guide/briefing/" + encodeURIComponent(p.id) + "?k=3" + rel).then(function (r) { return r.ok ? r.json() : null; })
          .then(function (d) { S.brief[p.id] = d ? { genes: d.genes, n_genes: d.n_genes, processes: d.processes, pathways: d.pathways, nearest: d.nearest,
                                                      drugs: d.drugs, n_drugs: d.n_drugs, confidence: d.confidence } : null; })
          .catch(function () { S.brief[p.id] = null; }));
      }
      var wantG = S.hoverFields.indexOf("gwas_any") >= 0 || S.hoverFields.indexOf("gwas_assoc") >= 0 || S.colourBy === "gwas_any" || S.sizeBy === "gwas_assoc";
      if (wantG && av(p, "gwas_assoc") && S.brief["gwas:" + p.id] === undefined) {
        S.brief["gwas:" + p.id] = null;
        jobs.push(fetch("/api/annotations/gwas/" + encodeURIComponent(p.id) + "?" + rel.slice(1)).then(function (r) { return r.ok ? r.json() : null; })
          .then(function (d) { S.brief["gwas:" + p.id] = d; }).catch(function () {}));
      }
      var ps = DA.pageState ? DA.pageState() : null;
      if (ps && ps.pair && ps.pair.a && ps.pair.a !== p.id) {
        var pk = ps.pair.a + "|" + p.id;
        if (S.pairCache[pk] === undefined) {
          S.pairCache[pk] = "loading";
          jobs.push(fetch("/api/pair?a=" + encodeURIComponent(ps.pair.a) + "&b=" + encodeURIComponent(p.id) + rel).then(function (r) { return r.ok ? r.json() : null; })
            .then(function (d) { S.pairCache[pk] = d ? pairText(d) : null; }).catch(function () { S.pairCache[pk] = null; }));
        }
      }
      if (!jobs.length) { return; }
      Promise.all(jobs).then(function () {
        if (S.tipFor === h && !tip.hidden) { renderTip(h, parseFloat(tip.dataset.x) || 0, parseFloat(tip.dataset.y) || 0); }
      });
    }
    function pairText(d) {
      if (d.probability == null) { return null; }
      var lv = confidenceLevel(d.probability, d.probability_sd), sg = d.shared_genes || [];
      var word = { high: "strong", medium: "moderate", low: "weak" }[lv] || "";
      return d.probability.toFixed(2) + (word ? " " + word : "") + (sg.length ? " · shares " + sg.slice(0, 3).map(function (g) { return g.symbol || g; }).join(", ") : "");
    }
    // ---------------------------------------------------------------- encoding (manual controls and assistant)
    function setEncoding(a) {
      a = a || {};
      if (a.reset) { S.colourBy = "cluster"; S.sizeBy = "none"; S.showOnly = "all"; S.hidden = new Set(); S.hoverFields = []; S.hoverNote = ""; }
      if (a.colour_by && a.colour_by !== S.colourBy) { S.colourBy = a.colour_by; S.hidden = new Set(); }
      if (a.size_by) { S.sizeBy = a.size_by; }
      if (a.show_only) { S.showOnly = a.show_only; }
      if (a.hide_categories) { S.hidden = new Set(a.hide_categories.map(String)); }
      if (a.hover_fields) { a.hover_fields.forEach(function (f) { if (S.hoverFields.indexOf(f) < 0) { S.hoverFields.push(f); } }); }
      if (a.hover_note != null) { S.hoverNote = String(a.hover_note).slice(0, 120); }
      colourSel.value = S.colourBy; sizeSel.value = S.sizeBy;
      computeSize(); buildGrid(); redraw();
    }
    function syncHoverLabel() {
      if (!hoverLbl) { return; }
      var parts = ["name, type, region, genes, biology, closest disease, drugs"];
      if (S.ann) { parts.push("symptoms / genes / pathways counts"); }
      var ctxl = [];
      var ps = DA.pageState ? DA.pageState() : null;
      if (ps && ps.pair && ps.pair.a) { ctxl.push("link to " + (ps.pair.a_label || ps.pair.a)); }
      if (S.hl.size) { ctxl.push("in '" + S.hlLabel + "'"); }
      S.layers.forEach(function (L2) { ctxl.push("in layer '" + L2.label + "'"); });
      var extra = S.hoverFields.map(fieldLabel);
      if (S.colourBy !== "cluster" && S.colourBy !== "class" && S.colourBy !== "cancer") { extra.push(fieldLabel(S.colourBy) + " (color)"); }
      if (S.sizeF) { extra.push(fieldLabel(S.sizeBy) + " (size)"); }
      hoverLbl.textContent = "";
      var b = document.createElement("b"); b.textContent = "Hover shows: "; hoverLbl.appendChild(b);
      hoverLbl.appendChild(document.createTextNode(parts.join(" · ") + (ctxl.length ? " · " + ctxl.join(", ") : "") +
        (extra.length ? " · for this view: " + uniq(extra).join(", ") : "") + (S.ann ? " · prevalence" : "")));
      if (S.hoverNote) { var n = document.createElement("span"); n.className = "map-hover-note"; n.textContent = " (changed: " + S.hoverNote + ")"; hoverLbl.appendChild(n); }
    }
    function uniq(a) { return a.filter(function (x, i) { return a.indexOf(x) === i; }); }

    // ---------------------------------------------------------------- interaction
    var drag = null, moved = false;
    // v4.9.0: a plain wheel is left to the page (no preventDefault) and only brightens the zoom note; Ctrl/⌘+wheel and
    // trackpad pinch (reported as wheel + ctrlKey) zoom about the cursor
    canvas.addEventListener("wheel", function (e) {
      if (!(e.ctrlKey || e.metaKey)) { flashNote(); return; }
      e.preventDefault(); cancelAnim();
      var r = canvas.getBoundingClientRect(), X = e.clientX - r.left, Y = e.clientY - r.top;
      var dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
      var f = Math.min(2.5, Math.max(0.4, Math.exp(-dy * 0.004)));
      S.view.tx = X - (X - S.view.tx) * f; S.view.ty = Y - (Y - S.view.ty) * f; S.view.s *= f;
      buildGrid(); draw();
    }, { passive: false });
    var zbox = panel.querySelector(".map-zoombox"), boxSel = null;
    S.mode = "pan";
    function zoomAt(f, X, Y) {
      cancelAnim();
      if (X == null) { X = S.W / 2; Y = S.H / 2; }
      S.view.tx = X - (X - S.view.tx) * f; S.view.ty = Y - (Y - S.view.ty) * f; S.view.s *= f;
      buildGrid(); draw();
    }
    function setMode(m) {
      S.mode = m;
      panel.querySelectorAll(".mb-btn[data-act=pan], .mb-btn[data-act=box]").forEach(function (b) {
        b.classList.toggle("active", b.dataset.act === m); b.setAttribute("aria-pressed", String(b.dataset.act === m));
      });
      canvas.style.cursor = m === "box" ? "crosshair" : "grab";
    }
    function savePng() {
      var out = document.createElement("canvas"); out.width = canvas.width; out.height = canvas.height;
      var c2 = out.getContext("2d"); c2.fillStyle = "#ffffff"; c2.fillRect(0, 0, out.width, out.height); c2.drawImage(canvas, 0, 0);
      out.toBlob(function (blob) {
        if (!blob) { return; }
        var a = document.createElement("a"); a.href = URL.createObjectURL(blob);
        a.download = "disatlas_map_" + (S.release || "release") + "_" + (S.method || "map") + ".png";
        document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
      }, "image/png");
    }
    panel.querySelector(".map-modebar").addEventListener("click", function (e) {
      var b = e.target.closest(".mb-btn"); if (!b) { return; }
      var act = b.dataset.act;
      if (act === "zoomin") { zoomAt(1.6); } else if (act === "zoomout") { zoomAt(1 / 1.6); }
      else if (act === "pan" || act === "box") { setMode(act); }
      else if (act === "reset") { fitAnimated(); }
      else if (act === "png") { savePng(); }
    });
    setMode("pan");
    canvas.addEventListener("mousedown", function (e) {
      if (e.button !== 0) { return; }
      cancelAnim();
      var r = canvas.getBoundingClientRect();
      moved = false;
      if (S.mode === "box" || e.shiftKey) {
        boxSel = { x0: e.clientX - r.left, y0: e.clientY - r.top, x1: e.clientX - r.left, y1: e.clientY - r.top, r: r };
        e.preventDefault(); return;
      }
      drag = { x: e.clientX, y: e.clientY, tx: S.view.tx, ty: S.view.ty };
      canvas.style.cursor = "grabbing";
    });
    window.addEventListener("mousemove", function (e) {
      if (!boxSel) { return; }
      boxSel.x1 = Math.max(0, Math.min(S.W, e.clientX - boxSel.r.left)); boxSel.y1 = Math.max(0, Math.min(S.H, e.clientY - boxSel.r.top));
      var x = Math.min(boxSel.x0, boxSel.x1), y = Math.min(boxSel.y0, boxSel.y1), w = Math.abs(boxSel.x1 - boxSel.x0), h = Math.abs(boxSel.y1 - boxSel.y0);
      if (w + h > 4) { moved = true; }
      zbox.hidden = false; zbox.style.left = x + "px"; zbox.style.top = y + "px"; zbox.style.width = w + "px"; zbox.style.height = h + "px";
    });
    window.addEventListener("mouseup", function () {
      if (!boxSel) { return; }
      var b = boxSel; boxSel = null; zbox.hidden = true;
      var w = Math.abs(b.x1 - b.x0), h = Math.abs(b.y1 - b.y0);
      if (w < 6 || h < 6) { return; }
      var k = Math.min(S.W / w, S.H / h), cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
      S.view.tx = S.W / 2 - (cx - S.view.tx) * k; S.view.ty = S.H / 2 - (cy - S.view.ty) * k; S.view.s *= k;
      buildGrid(); draw();
    });
    window.addEventListener("mousemove", function (e) {
      if (boxSel) { return; }
      if (drag) {
        var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 3) { moved = true; }
        S.view.tx = drag.tx + dx; S.view.ty = drag.ty + dy; draw();
        return;
      }
      if (e.target !== canvas) { return; }
      S.extHover = false;
      var r = canvas.getBoundingClientRect(), X = e.clientX - r.left, Y = e.clientY - r.top;
      var h = hit(X, Y);
      if (h !== S.hover) { S.hover = h; draw(); }
      if (h >= 0) {
        tip.dataset.x = X; tip.dataset.y = Y; renderTip(h, X, Y);
        if (h !== S.tipFor) { S.tipFor = h; clearTimeout(S.tipTimer); S.tipTimer = setTimeout(function () { fillTip(h); }, 150); }
        canvas.style.cursor = "pointer";
      } else { tip.hidden = true; S.tipFor = -1; clearTimeout(S.tipTimer); canvas.style.cursor = S.mode === "box" ? "crosshair" : "grab"; }
    });
    window.addEventListener("mouseup", function () {
      if (drag && moved) { buildGrid(); }
      if (drag) { canvas.style.cursor = S.mode === "box" ? "crosshair" : "grab"; }
      drag = null;
    });
    canvas.addEventListener("mouseleave", function () { tip.hidden = true; S.tipFor = -1; clearTimeout(S.tipTimer); if (S.hover >= 0) { S.hover = -1; draw(); } });
    canvas.addEventListener("click", function (e) {
      if (moved) { moved = false; return; }
      var r = canvas.getBoundingClientRect(), h = hit(e.clientX - r.left, e.clientY - r.top);
      if (h < 0) { return; }
      if (typeof DA.toggleSelect === "function") { DA.toggleSelect({ disease_id: S.pts[h].id, label: S.pts[h].label }); }
      else if (typeof DA.setQuery === "function") { DA.setQuery(S.pts[h].id); }
    });
    canvas.addEventListener("dblclick", fitAnimated);
    backBtn.addEventListener("click", fitAnimated);
    colourSel.addEventListener("change", function () { setEncoding({ colour_by: colourSel.value }); });
    var layoutSel = panel.querySelector(".map-layout");
    if (layoutSel) { layoutSel.addEventListener("change", function () { S.layout = layoutSel.value === "spread" ? "spread" : "isomap"; applyLayout(true);
      if (window.DisAtlasChatEvent) { window.DisAtlasChatEvent("map_layout", S.layout); } }); }
    sizeSel.addEventListener("change", function () { setEncoding({ size_by: sizeSel.value }); });

    // ---------------------------------------------------------------- contract hooks
    function setHighlight(ids, opts) {
      S.hl = new Set((ids || []).map(String));
      S.hlLabel = (opts && opts.label) || "highlight";
      S.hlW = null;
      redraw();
    }
    function clearHL() { S.hl = new Set(); S.hlW = null; redraw(); }

    if (typeof DA.onReleaseChange === "function") {
      DA.onReleaseChange(function () { S.query = null; S.nbr = new Set(); S.nbrInfo = {}; S.hl = new Set(); S.hlW = null; S.clusters = []; load(); });  // layers persist across releases (ids re-resolved)
    }
    if (typeof DA.onQueryChange === "function") {
      DA.onQueryChange(function (q) {
        S.query = q && typeof q === "object" ? (q.disease_id || q.id) : q;
        S.nbr = new Set(); redraw();
      });
    }
    if (typeof DA.onSelectionChange === "function") {
      DA.onSelectionChange(function (list) { S.sel = new Set((list || []).map(function (x) { return String(x.disease_id); })); redraw(); });
    }
    if (typeof DA.onNeighbours === "function") {
      DA.onNeighbours(function (rows) {
        S.nbr = new Set((rows || []).map(function (r) { return r.disease_id; }));
        S.nbrInfo = {}; (rows || []).forEach(function (r) { S.nbrInfo[r.disease_id] = { p: r.probability, sd: r.probability_sd, inf: !!r.infectious }; });
        redraw();
      });
    }
    if (typeof DA.onHighlight === "function") {
      DA.onHighlight(makeHighlightListener(setHighlight, clearHL));  // app.js emits one {ids,label} object (null = clear)
    } else {
      var origH = DA.highlight, origC = DA.clearHighlight;
      try {
        DA.highlight = function (ids, opts) {
          if (typeof origH === "function") { origH.call(DA, ids, opts); }
          setHighlight(ids, opts);
        };
        DA.clearHighlight = function () {
          if (typeof origC === "function") { origC.call(DA); }
          clearHL();
        };
      } catch (err) { /* frozen object: rely on the CustomEvent below */ }
    }
    window.addEventListener("disatlas:highlight", function (e) {
      makeHighlightListener(setHighlight, clearHL)(e.detail);
    });

    // drug annotation from drugs.js
    window.addEventListener("disatlas:drug", function (e) {
      var d = e.detail;
      if (!d || !d.drug) { S.drug = null; redraw(); return; }
      var by = {}; (d.rows || []).forEach(function (row) { by[row.disease_id] = row; });
      var st = window.DisAtlasDrugStyle || {};
      S.drug = { label: d.drug.label || d.drug.id, rows: d.rows || [], byId: by, sh: d.shading || null,
                 labels: { approved: "approved", phase4: "phase 4 trial", phase3: "phase 3", phase2: "phase 2", phase1: "phase 1", other: "trial, phase n/a" } };
      redraw();
    });
    // v4.4: docked lists ping / zoom single diseases
    window.addEventListener("disatlas:ping", function (e) { var id = e.detail == null ? null : String(e.detail); if (S.ping !== id) { S.ping = id; draw(); } });
    window.addEventListener("disatlas:zoom-ids", function (e) { var ids = (e.detail || []).map(String); if (ids.length) { zoomToIds(ids); } });
    window.addEventListener("disatlas:drug-zoom", function () {
      if (!S.drug) { return; }
      zoomToIds(S.drug.rows.map(function (r) { return r.disease_id; }));
    });

    // ---------------------------------------------------------------- public control API (agent bridge)
    var LAYER_PAL = ["#D55E00", "#7B3294", "#1B9E77", "#E7298A", "#4575B4", "#B8860B", "#008080", "#A6761D"];
    function zoomToIds(ids, ms) {
      var x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, n = 0;
      (ids || []).forEach(function (id) {
        var i = S.byId[id]; if (i == null) { return; }
        var p = S.pts[i]; n++;
        if (p.x < x0) { x0 = p.x; } if (p.x > x1) { x1 = p.x; } if (p.y < y0) { y0 = p.y; } if (p.y > y1) { y1 = p.y; }
      });
      if (!n) { return 0; }
      if (!S.baseS) { fit(); }
      var f = frameBox({ x0: x0, x1: x1, y0: y0, y1: y1 }, S.W, S.H, S.baseS);  // padded, capped at MAX_FRAME_ZOOM x fit
      animateTo(viewFor(f.s, f.cx, f.cy, S.W, S.H), undefined, ms);
      return n;
    }
    var COLOUR_MODES = ["class", "cancer", "cluster", "area_fine", "therapeutic_area_proxy", "gwas_any", "prev_known", "gene_count", "symptom_count", "pathway_count"];
    function encodingState() {
      return { colour_by: S.colourBy, size_by: S.sizeBy, show_only: S.showOnly, hidden_categories: Array.from(S.hidden),
               hover_fields: S.hoverFields.slice(), hover_note: S.hoverNote || null, annotations_loaded: !!S.ann,
               n_visible: S.pts.filter(function (_, i) { return visible(i); }).length };
    }
    function inView() {
      var out = [];
      for (var i = 0; i < S.pts.length; i++) {
        var X = sx(S.pts[i]), Y = sy(S.pts[i]);
        if (X >= 0 && Y >= 0 && X <= S.W && Y <= S.H) { out.push(i); }
      }
      return out;
    }
    window.DisAtlasMap = Object.freeze({
      // v4.10.4: broad-term count, rare / common class of a disease (chat colour code), and hovering a disease from outside the canvas
      nBroadHidden: function () { return S.nHidden || 0; },
      diseaseClass: function (id) { var i = S.byId ? S.byId[id] : null; return i == null || !S.pts[i] ? null : (S.pts[i].disease_class || null); },
      hoverDisease: function (id) {
        if (id == null) {
          if (S.extHover) { S.extHover = false; S.hover = -1; tip.hidden = true; S.tipFor = -1; clearTimeout(S.tipTimer); draw(); }
          return false;
        }
        var i = S.byId ? S.byId[id] : null;
        if (i == null || !S.pts[i] || !visible(i)) { return false; }
        var p = S.pts[i], X = sx(p), Y = sy(p), inside = X >= 0 && Y >= 0 && X <= S.W && Y <= S.H;
        if (!inside) {
          /* v4.13.9: a disease hovered in the chat that is outside the current view: show the full map once (no partial zoom, and the
             view is NOT put back when the pointer leaves). A running fit animation is not restarted by further hovers. */
          var tv = fitTarget();
          if (tv) {
            if (!(anim && anim.tag === "hov")) { S.baseS = tv.s; animateTo(tv, "hov"); }
            X = p.x * tv.s + tv.tx; Y = -p.y * tv.s + tv.ty;
          }
        }
        S.extHover = true; S.hover = i; draw();
        if (!inside) { X = Math.min(Math.max(X, 20), S.W - 20); Y = Math.min(Math.max(Y, 20), S.H - 20); }
        tip.dataset.x = X; tip.dataset.y = Y; renderTip(i, X, Y);
        if (i !== S.tipFor) { S.tipFor = i; clearTimeout(S.tipTimer); S.tipTimer = setTimeout(function () { fillTip(i); }, 150); }
        return inside ? "on_map" : "off_view";
      },
      // v4.8.0: true when the broad-term rule currently keeps this disease off the map
      hiddenBroad: function (id) { return !!(S.hiddenSet && S.hiddenSet[id]); },
      // v4.4.9: compact per-disease context for dropdown rows: cluster number, its biological name and colour, body system
      // v4.5: disease ids in one map cluster (chat cluster links) + its curated name
      clusterMembers: function (c) {
        c = Number(c); var ids = [], nm = "";
        (S.pts || []).forEach(function (p) { if (Number(p.cluster) === c) { ids.push(p.id); } });
        (S.clusters || []).forEach(function (x) { if (Number(x.cluster) === c) { nm = x.curated_label || x.label || x.name || ""; } });
        return { ids: ids, name: nm };
      },
      diseaseInfo: function (id) {
        var i = S.byId ? S.byId[id] : null; if (i == null || !S.pts[i]) { return null; }
        var p = S.pts[i], cl = null;
        if (p.cluster != null) { for (var k = 0; k < (S.clusters || []).length; k++) { if (S.clusters[k].cluster === p.cluster) { cl = S.clusters[k]; break; } } }
        return { cluster: p.cluster, cluster_label: cl ? cl.label : null, cluster_weak: cl ? (cl.confidence === "weak" || cl.basis === "central") : null,
                 colour: p.cluster == null ? null : clusterColour(p.cluster), area: av(p, "area_fine") };
      },
      state: function () {
        var iv = inView(), hp = S.hover >= 0 && S.pts[S.hover] ? S.pts[S.hover] : null;
        var smp = iv.length <= 30 ? iv : iv.filter(function (_, k) { return k % Math.ceil(iv.length / 30) === 0; });
        return {
          release: S.release, method: S.method, colour: S.colourBy, tool: S.mode, n_points: S.pts.length,
          zoom: S.baseS ? Math.round(S.view.s / S.baseS * 100) / 100 : 1, n_in_view: iv.length,
          in_view_sample: smp.slice(0, 30).map(function (i) { return { disease_id: S.pts[i].id, label: S.pts[i].label }; }),
          hover: hp ? (hp.label || hp.id) + " (" + hp.id + ")" : null,
          layers: S.layers.map(function (L) { return { label: L.label, colour: L.col, n: L.ids.length, ids: L.ids.slice(0, 60) }; }),
          drug_on_map: S.drug ? { label: S.drug.label, n: S.drug.rows.length } : null,
          selected_on_map: S.sel.size, neighbour_rings: S.nbr.size, highlight: S.hl.size ? { label: S.hlLabel, n: S.hl.size } : null,
          encoding: encodingState(), layout: S.layout === "spread" ? "spread out (rank-evened, order-preserving; not the manuscript layout)" : "Isomap (manuscript)", hover_shows: hoverLbl ? hoverLbl.textContent : null, draw_order: (S.zOrder || []).slice(-12)
        };
      },
      setLayer: function (label, ids, colour) {
        label = String(label || "layer");
        var k = -1; S.layers.forEach(function (L, i) { if (L.label === label) { k = i; } });
        var col = colour || (k >= 0 ? S.layers[k].col : LAYER_PAL[S.layers.length % LAYER_PAL.length]);
        var L = { label: label, ids: (ids || []).map(String), col: col };
        if (k >= 0) { S.layers[k] = L; } else { S.layers.push(L); }
        redraw(); return L.ids.length;
      },
      clearLayers: function (label) {
        S.layers = label ? S.layers.filter(function (L) { return L.label !== label; }) : []; redraw();
      },
      setHighlightWeights: function (w) { S.hlW = w && typeof w === "object" ? w : null; redraw(); },
      labelOf: function (id) { var i = S.byId[id]; return i == null ? null : (S.pts[i].label || null); },
      setColour: function (c) { if (COLOUR_MODES.indexOf(c) >= 0) { setEncoding({ colour_by: c }); } },
      setEncoding: function (a) { setEncoding(a); return encodingState(); },
      encoding: function () { return encodingState(); },
      setTool: function (m) { if (m === "pan" || m === "box") { setMode(m); } },
      zoomBy: function (f) {
        if (!(f > 0)) { return; }
        if (!S.baseS) { fit(); }
        var cap = Math.max(S.view.s, S.baseS * MAX_FRAME_ZOOM), s = Math.min(S.view.s * f, f > 1 ? cap : Infinity);  // agent zoom-in is capped
        var cx = (S.W / 2 - S.view.tx) / S.view.s, cy = (S.view.ty - S.H / 2) / S.view.s;
        animateTo(viewFor(s, cx, cy, S.W, S.H));
      },
      savePng: function () { savePng(); },
      zoomTo: function (t, opts) {
        var ms = opts && +opts.ms > 0 ? Math.min(+opts.ms, 10000) : 0;   // v4.15.23: slower animation on request (the /nochat/ page opening)
        if (Array.isArray(t)) { return zoomToIds(t, ms); }
        if (t === "fit") { fitAnimated(); return S.pts.length; }
        if (t === "query") { return S.query ? zoomToIds([S.query], ms) : 0; }
        if (t === "neighbours") { return zoomToIds(Array.from(S.nbr).concat(S.query ? [S.query] : []), ms); }
        if (t === "highlight") { return zoomToIds(Array.from(S.hl)); }
        if (t === "selection") { return zoomToIds(Array.from(S.sel), ms); }
        if (t === "drug") { return S.drug ? zoomToIds(S.drug.rows.map(function (r) { return r.disease_id; })) : 0; }
        if (typeof t === "string" && t.indexOf("layer:") === 0) {
          var lab = t.slice(6), L = S.layers.filter(function (x) { return x.label === lab; })[0];
          return L ? zoomToIds(L.ids) : 0;
        }
        return 0;
      }
    });

    if (labelsEl) { labelsEl.addEventListener("change", function () { draw(); }); }
    if (mini) {
      var mdrag = false;
      var miniGo = function (e) {
        var r = mini.getBoundingClientRect(), d = miniToData((e.clientX - r.left) * mini.width / (r.width || mini.width), (e.clientY - r.top) * mini.height / (r.height || mini.height), extent(), mini.width, mini.height);
        cancelAnim(); S.view.tx = S.W / 2 - S.view.s * d.x; S.view.ty = S.H / 2 + S.view.s * d.y; buildGrid(); draw();
      };
      mini.addEventListener("mousedown", function (e) { mdrag = true; miniGo(e); e.preventDefault(); e.stopPropagation(); });
      window.addEventListener("mousemove", function (e) { if (mdrag) { miniGo(e); } });
      window.addEventListener("mouseup", function () { mdrag = false; });
    }
    if (window.ResizeObserver) { new ResizeObserver(resize).observe(wrap); }
    else { window.addEventListener("resize", resize); }
    resize();
    load();
  }

  if (document.readyState === "loading") { document.addEventListener("DOMContentLoaded", init); }
  else { init(); }
})();
