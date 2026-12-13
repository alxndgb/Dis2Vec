/* DisAtlas /nochat/ page (v4.15.24): the map and the top-k table side by side, no assistant, no language model.
   Query string: ?disease=<MONDO id>[,<id>...] (none by default: the page then explains how to start)  ?k=<10-500> (default 50)
                 ?by=probability|cosine  ?class=rare|common|all  ?release=<version> (handled by app.js) */
(function (root) {
  "use strict";
  var EXAMPLE_ID = "MONDO:0016244";   // atypical hemolytic-uremic syndrome (aHUS): used by the example button only

  function norm(s) {
    s = String(s == null ? "" : s).trim();
    var m = /^(?:MONDO[:_])?(\d{1,7})$/i.exec(s);
    return m ? "MONDO:" + ("0000000" + m[1]).slice(-7) : s;
  }
  /* Pure: a query string -> the options the page uses. */
  function parse(search) {
    var p = new URLSearchParams(search || "");
    var raw = p.get("disease"), ids = [];
    String(raw == null ? "" : raw).split(",").forEach(function (x) {
      x = norm(x); if (x && ids.indexOf(x) < 0) { ids.push(x); }
    });
    var k = parseInt(p.get("k"), 10);
    var by = p.get("by"), cls = p.get("class");
    return {
      ids: ids,
      k: k >= 10 && k <= 500 ? k : 50,
      by: by === "cosine" || by === "probability" ? by : "probability",
      cls: cls === "rare" || cls === "common" ? cls : "",
      requested: raw
    };
  }
  root.DisAtlasNoChatParse = parse;
  root.DisAtlasNoChatExample = EXAMPLE_ID;

  // v4.15.23: when the page opens, the map first shows the whole atlas and then zooms slowly to the selected disease and
  // its top-k neighbours. ?zoom=0 turns this off; ?zoom=<seconds> sets the duration (0.5-10, default 3). Reduced-motion
  // users get the final view at once (the map handles that).
  var OPEN_DELAY_MS = 700, OPEN_ZOOM_MS = 3000;
  function openZoomMs(search) {
    var v = new URLSearchParams(search).get("zoom");
    if (v === null || v === "") { return OPEN_ZOOM_MS; }
    var x = Number(v); if (!isFinite(x)) { return OPEN_ZOOM_MS; }
    return x <= 0 ? 0 : Math.min(10, Math.max(0.5, x)) * 1000;
  }
  function openZoom(DA, ms, tries) {
    var M = root.DisAtlasMap; if (!ms || !M || !M.zoomTo) { return; }
    var n = 0;
    try { n = M.zoomTo("neighbours", { ms: ms }) || 0; } catch (e) { n = 0; }
    if (!n) { try { n = M.zoomTo("selection", { ms: ms }) || 0; } catch (e) { n = 0; } }
    if (!n && tries > 0) { root.setTimeout(function () { openZoom(DA, ms, tries - 1); }, 500); }
  }
  root.DisAtlasNoChatZoom = { ms: openZoomMs, open: openZoom };


  // v4.15.24: width of the table panel, set by dragging the divider. min 300 px for the table, and at least 360 px stay for the map.
  var SPLIT_KEY = "disatlas.nochatTableWidth", SPLIT_MIN = 300, SPLIT_MAP_MIN = 360;
  function clampTableWidth(w, total) {
    var max = Math.max(SPLIT_MIN, (total || 0) - 16 - SPLIT_MAP_MIN);
    w = Number(w); if (!isFinite(w)) { return null; }
    return Math.round(Math.max(SPLIT_MIN, Math.min(max, w)));
  }
  root.DisAtlasNoChatSplit = { clamp: clampTableWidth, key: SPLIT_KEY };
  if (!root.document || !root.document.getElementById) { return; }

  var doc = root.document;
  var $ = function (id) { return doc.getElementById(id); };
  function note(msg) { var n = $("nc-note"); if (!n) { return; } n.textContent = msg; n.hidden = !msg; }

  (function splitter() {
    var main = doc.querySelector(".nc-main"), bar = $("nc-splitter"), right = $("nc-right");
    if (!main || !bar || !right) { return; }
    function wide() { return !(root.matchMedia && root.matchMedia("(max-width: 900px)").matches); }
    function setW(w, save) {
      var c = clampTableWidth(w, main.getBoundingClientRect().width); if (c === null) { return; }
      main.style.setProperty("--nc-rw", c + "px");
      bar.setAttribute("aria-valuenow", String(c));
      if (save) { try { root.localStorage.setItem(SPLIT_KEY, String(c)); } catch (e) { /* storage unavailable */ } }
    }
    function reset() { main.style.removeProperty("--nc-rw"); bar.removeAttribute("aria-valuenow"); try { root.localStorage.removeItem(SPLIT_KEY); } catch (e) { /* ignore */ } }
    function notify() { try { root.dispatchEvent(new Event("resize")); } catch (e) { /* ignore */ } }
    var saved = NaN; try { saved = parseFloat(root.localStorage.getItem(SPLIT_KEY)); } catch (e) { /* ignore */ }
    if (isFinite(saved) && wide()) { setW(saved, false); }
    bar.setAttribute("aria-valuemin", String(SPLIT_MIN));
    var dragging = false, pid = null, raf = 0;
    function stop(save) {
      if (!dragging) { return; }
      dragging = false; doc.body.classList.remove("splitter-dragging");
      if (pid !== null) { try { bar.releasePointerCapture(pid); } catch (e) { /* ignore */ } }
      pid = null; setW(right.getBoundingClientRect().width, save); notify();
    }
    bar.addEventListener("pointerdown", function (e) {
      if (e.button !== 0 || dragging) { return; }
      dragging = true; pid = e.pointerId;
      try { bar.setPointerCapture(e.pointerId); } catch (err) { /* the window listeners still end the drag */ }
      doc.body.classList.add("splitter-dragging"); e.preventDefault();
    });
    root.addEventListener("pointermove", function (e) {
      if (!dragging) { return; }
      if (e.pointerType === "mouse" && e.buttons === 0) { stop(true); return; }
      setW(main.getBoundingClientRect().right - e.clientX - 20, false);
      if (!raf) { raf = root.requestAnimationFrame(function () { raf = 0; notify(); }); }
    });
    ["pointerup", "pointercancel", "blur"].forEach(function (t) { root.addEventListener(t, function () { stop(true); }); });
    bar.addEventListener("lostpointercapture", function () { stop(true); });
    root.addEventListener("keydown", function (e) { if (dragging && e.key === "Escape") { stop(true); } });
    bar.addEventListener("dblclick", function () { reset(); notify(); });
    bar.addEventListener("keydown", function (e) {
      var step = e.shiftKey ? 64 : 16, w = right.getBoundingClientRect().width;
      if (e.key === "ArrowLeft") { setW(w + step, true); notify(); e.preventDefault(); }
      else if (e.key === "ArrowRight") { setW(w - step, true); notify(); e.preventDefault(); }
    });
    root.addEventListener("resize", function () { var cur = parseFloat(main.style.getPropertyValue("--nc-rw")); if (isFinite(cur) && cur !== clampTableWidth(cur, main.getBoundingClientRect().width)) { setW(cur, false); } });
  })();

  // v4.15.24: with no disease selected the right column shows the guide; with one it shows the table.
  var DAref = null;
  function showIntro(on) {
    var a = $("nc-intro"), t = $("panel-neigh");
    if (a) { a.hidden = !on; }
    if (t) { t.hidden = !!on; }
  }
  if (!parse(root.location.search).ids.length) { showIntro(true); }
  (function () {
    var b = $("nc-example"); if (!b) { return; }
    b.addEventListener("click", function () {
      if (!DAref) { return; }
      DAref.select([EXAMPLE_ID], "replace").then(function () { root.setTimeout(function () { openZoom(DAref, openZoomMs(root.location.search) || 1500, 6); }, 200); });
    });
  })();

  /* v4.15.25: Clear All. On the main page this button is handled by the assistant bridge, which this page does not load, so it
     did nothing here. Same effect without it: deselect, drop the query disease, highlight, drug and layers, then ease the map
     back to the full view. The Selected panel's "x Clear" also zooms out. No network calls. */
  function fitMap() {
    var M = root.DisAtlasMap;
    if (M && M.zoomTo) { try { M.zoomTo("fit"); } catch (e) { /* map not ready */ } }
  }
  function clearAllHere() {
    var D = root.DisAtlas || {}, M = root.DisAtlasMap, G = root.DisAtlasDrug, MD = root.DisAtlasModes;
    if (M && M.clearLayers) { try { M.clearLayers(); } catch (e) { /* none */ } }
    if (D.clearHighlight) { D.clearHighlight(); }
    if (G && G.clear) { try { G.clear(); } catch (e) { /* none */ } }
    if (MD) { try { if (MD.deactivate) { MD.deactivate("drug"); MD.deactivate("bio"); } if (MD.show) { MD.show("disease"); } } catch (e) { /* none */ } }
    if (D.clearSelection) { D.clearSelection(); }
    if (D.clearQuery) { D.clearQuery(); }
    fitMap();
  }
  if (root.document && root.document.addEventListener) {
    root.document.addEventListener("click", function (ev) {
      var t = ev.target && ev.target.closest ? ev.target.closest(".map-clear-ann, .sel-clear") : null;
      if (!t) { return; }
      if (t.classList.contains("map-clear-ann")) { clearAllHere(); } else { root.setTimeout(fitMap, 0); }
    });
  }
  root.DisAtlasNoChatClearAll = clearAllHere;

  /* v4.15.25: the whole table row behaves like the label cell for hover: hovering it highlights that disease on the map (the shared hover
     script reacts to data-hover-id, so every row gets one). Clicking a row does nothing on this page. */
  function markRows() {
    var tb = document.querySelector("#nb-table tbody"); if (!tb) { return; }
    Array.prototype.forEach.call(tb.querySelectorAll("tr.row"), function (tr) {
      if (tr.hasAttribute("data-hover-id") || !tr.cells || tr.cells.length < 3) { return; }
      var id = (tr.cells[2].textContent || "").trim();
      if (id) { tr.setAttribute("data-hover-id", id); }
    });
  }
  function blockRowClick(ev) {
    var t = ev.target;
    if (t && t.closest && t.closest("tr.row") && !t.closest(".pv-btn")) { ev.stopPropagation(); }   // the main page's row click (pair/trace panels) is not used here
  }
  (function () {
    var tb = document.querySelector("#nb-table tbody"); if (!tb) { return; }
    tb.addEventListener("click", blockRowClick, true);
    if (root.MutationObserver) { new root.MutationObserver(markRows).observe(tb, { childList: true }); }
    markRows();
  })();

  function ready() {
    return new Promise(function (resolve, reject) {
      var t0 = Date.now();
      (function poll() {
        var sel = $("release-select");
        if (root.DisAtlas && root.DisAtlas.release && sel && !sel.disabled) { resolve(root.DisAtlas); return; }
        if (Date.now() - t0 > 90000) { reject(new Error("the atlas did not finish loading")); return; }
        setTimeout(poll, 120);
      })();
    });
  }
  function exists(DA, id) {
    return fetch("api/diseases?q=" + encodeURIComponent(id) + "&limit=10&release=" + encodeURIComponent(DA.release))
      .then(function (r) { return r.ok ? r.json() : { results: [] }; })
      .then(function (j) { return (j.results || []).some(function (x) { return String(x.disease_id).toLowerCase() === id.toLowerCase(); }); })
      .catch(function () { return false; });
  }
  function setSelect(el, v) {
    if (!el) { return; }
    v = String(v);
    var has = Array.prototype.some.call(el.options, function (o) { return o.value === v || o.text === v; });
    if (!has) { var o = doc.createElement("option"); o.textContent = v; o.value = v; el.appendChild(o); }
    el.value = v;
  }

  ready().then(function (DA) {
    var o = parse(root.location.search);
    setSelect($("nb-k"), o.k); setSelect($("nb-by"), o.by); $("nb-class").value = o.cls;
    var max = DA.maxSelection || 10;
    return Promise.all(o.ids.slice(0, max).map(function (id) { return exists(DA, id).then(function (ok) { return ok ? id : null; }); }))
      .then(function (found) {
        var good = found.filter(Boolean), bad = o.ids.slice(0, max).filter(function (id, i) { return !found[i]; });
        if (bad.length) {
          note("Not found in release " + DA.release + ": " + bad.join(", ") + ". " + (good.length ? "Showing the others." : "Select a disease to start."));
        }
        DAref = DA;
        if (!good.length) { return DA; }
        return DA.select(good, "replace").then(function () { return DA; });
      });
  }).then(function (DA) {
    var zms = openZoomMs(root.location.search);
    if ((DA.selection || []).length) { root.setTimeout(function () { openZoom(DA, zms, 6); }, OPEN_DELAY_MS); }
    showIntro(!(DA.selection || []).length);
    DA.onSelectionChange(function () { showIntro(!(DA.selection || []).length); });
  }).catch(function (e) { note("Could not set up the page: " + (e && e.message ? e.message : e)); });
})(window);
