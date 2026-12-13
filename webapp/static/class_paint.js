/* v4.15.13: colour code for disease names in the left panel, as in the chat: rare = light purple, common = light green.
   Every element that carries data-hover-id (briefing lists, drug card, gene / pathway lists, neighbour table, pair table) and the
   briefing title (data-cls-id) gets the class of its disease from the map. Painted again when the map has loaded and when the panel changes. */
(function () {
  "use strict";
  var queued = false;
  function target(el) { return el.classList.contains("pv-tr") ? (el.querySelector(".pv-nmt") || el) : el; }
  function paint() {
    queued = false;
    var M = window.DisAtlasMap;
    if (!M || !M.diseaseClass) { return; }
    var els = document.querySelectorAll("[data-hover-id], [data-cls-id]");
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (el.closest && el.closest(".chat-msg")) { continue; }
      var id = el.getAttribute("data-cls-id") || el.getAttribute("data-hover-id"); if (!id) { continue; }
      var c = M.diseaseClass(id), t = target(el);
      t.classList.remove("cls-rare", "cls-common");
      if (c === "rare" || c === "common") { t.classList.add("cls-" + c); }
    }
  }
  function queue() { if (!queued) { queued = true; (window.requestAnimationFrame || setTimeout)(paint); } }
  window.addEventListener("disatlas:maploaded", queue);
  if (window.MutationObserver) { new MutationObserver(queue).observe(document.documentElement, { childList: true, subtree: true }); }
  queue();
  window.DisAtlasClassPaint = Object.freeze({ paint: paint });
})();
