/* DisAtlas v4.4: one context strip under the map, three modes.
 *   disease (default): Selected bar + cluster legend
 *   drug:    docked drug panel (status chips = legend + filters, two-column disease list)
 *   bio:     docked "Start from biology" results (gene / pathway / process)
 * Drug and bio are mutually exclusive layers (disatlas:exclusive); the Disease tab only switches the
 * strip back to the legend without removing the layer. Clearing the layer returns to Disease mode. */
(function () {
  "use strict";
  var mode = "disease", view = "disease", strip = null, tabs = null, docks = {}, have = { drug: false, bio: false }, labels = { drug: "", bio: "" };
  var listeners = [];
  function panel() { return document.querySelector("#map-panel"); }
  function ensure() {
    var p = panel(); if (!p) { return false; }
    var lg = p.querySelector(".map-legend"); if (!lg || !lg.parentNode) { return false; }
    if (strip && strip.parentNode) { return true; }
    tabs = document.createElement("div"); tabs.className = "ctx-tabs"; tabs.setAttribute("role", "tablist");
    tabs.innerHTML = '<button type="button" class="ctx-tab" data-v="disease" role="tab"><i class="qico-inline ico-disease"></i>Legend</button>' +
      '<button type="button" class="ctx-tab" data-v="drug" role="tab" hidden><i class="qico-inline ico-drug"></i><span class="ctx-lbl">Drug</span></button>' +
      '<button type="button" class="ctx-tab" data-v="bio" role="tab" hidden><i class="qico-inline ico-gene"></i><span class="ctx-lbl">Biology</span></button>';
    strip = document.createElement("div"); strip.className = "ctx-strip";
    docks.drug = document.createElement("div"); docks.drug.className = "ctx-dock ctx-dock-drug"; docks.drug.hidden = true;
    docks.bio = document.createElement("div"); docks.bio.className = "ctx-dock ctx-dock-bio"; docks.bio.hidden = true;
    strip.appendChild(docks.drug); strip.appendChild(docks.bio);
    lg.parentNode.insertBefore(tabs, lg); lg.parentNode.insertBefore(strip, lg);
    tabs.addEventListener("click", function (e) { var b = e.target.closest ? e.target.closest(".ctx-tab") : null; if (b && !b.disabled) { show(b.dataset.v); } });
    apply(); return true;
  }
  function apply() {
    if (!tabs) { return; }
    var lg = panel() && panel().querySelector(".map-legend");
    ["drug", "bio"].forEach(function (k) {
      var b = tabs.querySelector('[data-v="' + k + '"]'); b.hidden = !have[k];
      var l = b.querySelector(".ctx-lbl"); if (l) { l.textContent = labels[k] || (k === "drug" ? "Drug" : "Biology"); b.title = labels[k] || ""; }
      docks[k].hidden = view !== k;
    });
    if (lg) { lg.style.display = view === "disease" ? "" : "none"; if (lg.classList) { lg.classList.toggle("ctx-off", view !== "disease"); } }   // v4.10.11: the class wins over the strip rule's !important
    Array.prototype.forEach.call(tabs.querySelectorAll(".ctx-tab"), function (b) { var on = b.dataset.v === view; b.classList.toggle("on", on); b.setAttribute("aria-selected", on ? "true" : "false"); });
    tabs.hidden = !(have.drug || have.bio);
    document.body.classList.remove("mode-disease", "mode-drug", "mode-bio"); document.body.classList.add("mode-" + mode);
  }
  function show(v) { if (v !== "disease" && !have[v]) { return; }   // v4.10.5: a tab with no active layer (e.g. Biology before anything is picked) does nothing
    view = v; apply(); }
  function fire() { listeners.forEach(function (f) { try { f(mode); } catch (e) { /* ignore */ } }); }
  window.DisAtlasModes = Object.freeze({
    dock: function (k) { ensure(); return docks[k] || null; },
    // a layer (drug | bio) became active (label shown on its tab)
    activate: function (k, label) {
      ensure(); if (k !== "drug" && k !== "bio") { return; }
      var other = k === "drug" ? "bio" : "drug"; have[other] = false; labels[other] = "";
      have[k] = true; labels[k] = label || labels[k]; mode = k; view = k; apply(); fire();
    },
    setLabel: function (k, label) { labels[k] = label || ""; apply(); },
    deactivate: function (k) { if (!have[k]) { return; } have[k] = false; labels[k] = ""; if (mode === k) { mode = "disease"; } if (view === k) { view = "disease"; } apply(); fire(); },
    show: show,
    mode: function () { return mode; },
    view: function () { return view; },
    state: function () { return { mode: mode, strip_view: view, drug_layer: have.drug, biology_layer: have.bio, drug_label: labels.drug || null, biology_label: labels.bio || null }; },
    onChange: function (f) { listeners.push(f); },
  });
  function boot() { var n = 0, t = setInterval(function () { if (ensure() || ++n > 60) { clearInterval(t); } }, 200); }
  if (document.readyState === "loading") { document.addEventListener("DOMContentLoaded", boot); } else { boot(); }
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !(window.DisAtlasPairView && window.DisAtlasPairView.isOpen && window.DisAtlasPairView.isOpen()) && view !== "disease" && !(e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName))) { show("disease"); } });
})();
