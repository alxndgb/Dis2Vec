/* v4.14.1: hovering a disease anywhere in the app (drug card, neighbour table, briefing lists, explanation window) does what hovering a
   disease in the chat does: the disease is highlighted on the map, and the full map is shown once when it is outside the view.
   An element opts in with data-hover-id="<disease id>". The chat keeps its own handler. */
(function () {
  "use strict";
  var cur = null;
  function off() { if (cur) { cur = null; var M = window.DisAtlasMap; if (M && M.hoverDisease) { M.hoverDisease(null); } } }
  function on(t) {
    var el = t && t.closest ? t.closest("[data-hover-id]") : null;
    if (!el) { off(); return; }
    if (el === cur) { return; }
    var id = el.getAttribute("data-hover-id"), M = window.DisAtlasMap;
    if (!id || !M || !M.hoverDisease) { off(); return; }
    cur = el; M.hoverDisease(id);
  }
  document.addEventListener("mouseover", function (e) { on(e.target); });
  document.addEventListener("mouseout", function (e) { if (!e.relatedTarget) { off(); } });
  document.addEventListener("focusin", function (e) { on(e.target); });
  document.addEventListener("focusout", function () { off(); });
  window.DisAtlasHoverLink = Object.freeze({ off: off });
})();
