/* DisAtlas v4.10.0 shading: hub diseases and benchmark-holdout drug links are SHOWN, never hidden by the app.
   - hub: a disease whose number of neighbours is in the top 1% of all diseases (display_rules.hub_info()). Lighter shade,
     'hub' tag; the tooltip states the rule. Used on the pair trace lists, the drug card, the map drug layer and chat links.
   - holdout: a drug-disease link flagged holdout=true by /api/drug (benchmark holdout split used for model selection).
     Second, distinct shade (violet), 'benchmark holdout' tag.
   Each kind has a legend entry and a show/hide toggle (default: shown; remembered in localStorage).
   Pure core (createShading) is exported for node tests; the browser gets window.DisAtlasShading. Node v10 safe. */
(function () {
  "use strict";
  var HOLDOUT_TIP = "In the benchmark holdout split used for model selection; shown for completeness";
  var HUB_TIP = "Hub disease: its number of neighbours is in the top 1% of all diseases. Almost every pair shares it, " +
    "so it says little about one pair; shown in a lighter shade for completeness.";
  var KINDS = ["hub", "holdout"];
  var KEYS = { hub: "disatlas.show.hub", holdout: "disatlas.show.holdout" };
  var LABEL = { hub: "hub", holdout: "benchmark holdout" };
  var LEGEND = { hub: "hub diseases (lighter shade)", holdout: "benchmark holdout links" };
  var CLS = { hub: "sh-hub", holdout: "sh-holdout" };
  var COLOUR = { hub: "#9CA3AF", holdout: "#7C3AED" };
  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  }

  function createShading(store) {
    var hubIds = new Set(), hubTip = HUB_TIP, holdoutIds = new Set(), subs = [];
    function read(k) { try { return !store || store.getItem(KEYS[k]) !== "0"; } catch (e) { return true; } }
    var shown = { hub: read("hub"), holdout: read("holdout") };

    function flags(row) {
      var id = row && row.disease_id != null ? String(row.disease_id) : (row && row.neighbour != null ? String(row.neighbour) : "");
      return { hub: !!(row && (row.hub === true || (row.hub == null && hubIds.has(id)))), holdout: !!(row && row.holdout === true) };
    }
    function classes(row) {
      var f = flags(row), out = [];
      KINDS.forEach(function (k) { if (f[k]) { out.push(CLS[k]); } });
      return out.join(" ");
    }
    function tip(k) { return k === "hub" ? hubTip : HOLDOUT_TIP; }
    function tagHtml(k) { return '<span class="tag ' + k + '" title="' + esc(tip(k)) + '">' + esc(LABEL[k]) + "</span>"; }
    function tags(row) {
      var f = flags(row);
      return KINDS.filter(function (k) { return f[k]; }).map(function (k) { return " " + tagHtml(k); }).join("");
    }
    function visible(row) {
      var f = flags(row);
      return !(f.hub && !shown.hub) && !(f.holdout && !shown.holdout);
    }
    function filter(rows) { return (rows || []).filter(visible); }
    function counts(rows) {
      var c = { hub: 0, holdout: 0 };
      (rows || []).forEach(function (r) { var f = flags(r); if (f.hub) { c.hub++; } if (f.holdout) { c.holdout++; } });
      return c;
    }
    /* Legend entries = toggles. Only kinds present in `c` (counts) are drawn; pass null to draw both. */
    function legendHtml(c, cls) {
      return KINDS.filter(function (k) { return !c || c[k] > 0; }).map(function (k) {
        return '<button type="button" class="sh-toggle ' + (cls || "") + (shown[k] ? "" : " off") + '" data-sh="' + k + '" aria-pressed="' + (shown[k] ? "true" : "false") +
          '" title="' + esc(tip(k)) + ' · click to show / hide"><i class="sh-swatch ' + CLS[k] + '" aria-hidden="true"></i>' + esc(LEGEND[k]) +
          (c ? " <b>" + c[k] + "</b>" : "") + "</button>";
      }).join("");
    }
    function isShown(k) { return !!shown[k]; }
    function setShown(k, on) {
      if (KINDS.indexOf(k) < 0) { return; }
      shown[k] = !!on;
      try { if (store) { store.setItem(KEYS[k], on ? "1" : "0"); } } catch (e) { /* private mode */ }
      subs.slice().forEach(function (f) { try { f(k, shown[k]); } catch (e) { /* listener error */ } });
    }
    function toggle(k) { setShown(k, !shown[k]); return shown[k]; }
    function onChange(f) { subs.push(f); }
    function setHubs(ids, tooltip) { hubIds = new Set((ids || []).map(String)); if (tooltip) { hubTip = String(tooltip); } }
    function isHub(id) { return hubIds.has(String(id)); }
    function setHoldoutIds(ids) { holdoutIds = new Set((ids || []).map(String)); }
    function isHoldout(id) { return holdoutIds.has(String(id)); }
    /* Map style of one drug row: hub = lighter (alpha), holdout = violet dashed ring around the status symbol. */
    function mapStyle(row) {
      var f = flags(row);
      return { alpha: f.hub ? 0.35 : 0.82, ring: f.holdout ? COLOUR.holdout : null, hub: f.hub, holdout: f.holdout };
    }
    /* Chat answers: map:disease/<id> links get the classes and tags (hub list; holdout = links of the drug on the card). */
    function decorate(scope) {
      var as = scope && scope.querySelectorAll ? scope.querySelectorAll("a.md-map") : [];
      Array.prototype.forEach.call(as, function (a) {
        var m = /^map:disease\/([^?#]+)/.exec(String((a.dataset && a.dataset.map) || a.getAttribute("data-map") || ""));
        if (!m || (a.dataset && a.dataset.sh)) { return; }
        var id = decodeURIComponent(m[1]), row = { disease_id: id, hub: hubIds.has(id), holdout: holdoutIds.has(id) };
        var c = classes(row); if (!c) { return; }
        c.split(" ").forEach(function (x) { a.classList.add(x); });
        if (a.dataset) { a.dataset.sh = c; }
        if (a.insertAdjacentHTML) { a.insertAdjacentHTML("afterend", tags(row)); }
      });
    }
    return { flags: flags, classes: classes, tags: tags, tagHtml: tagHtml, tip: tip, visible: visible, filter: filter, counts: counts,
      legendHtml: legendHtml, isShown: isShown, setShown: setShown, toggle: toggle, onChange: onChange, setHubs: setHubs, isHub: isHub,
      setHoldoutIds: setHoldoutIds, isHoldout: isHoldout, mapStyle: mapStyle, decorate: decorate,
      KINDS: KINDS, LABEL: LABEL, LEGEND: LEGEND, CLS: CLS, COLOUR: COLOUR, HOLDOUT_TIP: HOLDOUT_TIP };
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { createShading: createShading, HOLDOUT_TIP: HOLDOUT_TIP, HUB_TIP: HUB_TIP };
  }
  if (typeof window === "undefined") { return; }
  var ls = null; try { ls = window.localStorage; } catch (e) { ls = null; }
  var SH = createShading(ls);
  window.DisAtlasShading = SH;
  SH.onChange(function (k, on) {
    try { window.dispatchEvent(new CustomEvent("disatlas:shading", { detail: { kind: k, shown: on } })); } catch (e) { /* old browsers */ }
  });
  try {
    if (typeof fetch === "function") {
      fetch("api/hub_diseases").then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
        if (d && d.ok) {
          SH.setHubs(d.ids, d.tooltip);
          try { window.dispatchEvent(new CustomEvent("disatlas:shading", { detail: { kind: "hub", loaded: true } })); } catch (e) { /* old */ }
        }
      }).catch(function () {});
    }
  } catch (e) { /* optional */ }
})();
