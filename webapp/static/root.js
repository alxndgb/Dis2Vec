/* URL prefix shim (for reverse proxies that serve the app under a path such as /content/<id>/).
   The app root is the folder this script is served from, so no server setting is needed. Root-absolute app URLs
   ("/api/...", "/nochat/...") are prefixed with that root for fetch, XMLHttpRequest, EventSource, sendBeacon,
   window.open and for src/href attributes added to the page. At "/" (local runs, prod) the shim does nothing.
   Load it first, as a plain (not deferred) script: <script src="root.js"></script> or "../root.js" from /nochat/. */
(function () {
  var s = document.currentScript;
  var root = s && s.src ? new URL(".", s.src).pathname.replace(/\/+$/, "") : "";
  window.DisAtlasRoot = root;
  if (!root) return;
  function fix(u) {
    if (typeof u !== "string" || u.charAt(0) !== "/" || u.charAt(1) === "/") return u;   // only root-absolute paths
    if (u === root || u.indexOf(root + "/") === 0) return u;                                 // already prefixed
    return root + u;
  }
  window.DisAtlasFixUrl = fix;
  var f = window.fetch;
  if (f) window.fetch = function (u, o) { return f.call(window, typeof u === "string" ? fix(u) : u, o); };
  var xo = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u) { var a = Array.prototype.slice.call(arguments); a[1] = fix(u); return xo.apply(this, a); };
  if (window.EventSource) {
    var ES = window.EventSource;
    window.EventSource = function (u, o) { return new ES(fix(u), o); };
    window.EventSource.prototype = ES.prototype;
  }
  if (navigator.sendBeacon) {
    var sb = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = function (u, d) { return sb(fix(u), d); };
  }
  var wo = window.open;
  window.open = function (u) { var a = Array.prototype.slice.call(arguments); a[0] = fix(u); return wo.apply(window, a); };
  function fixEl(el) {
    if (!el || el.nodeType !== 1) return;
    ["src", "href"].forEach(function (k) {
      var v = el.getAttribute(k);
      if (v) { var w = fix(v); if (w !== v) el.setAttribute(k, w); }
    });
  }
  new MutationObserver(function (ms) {
    ms.forEach(function (m) {
      if (m.type === "attributes") { fixEl(m.target); return; }
      m.addedNodes.forEach(function (n) {
        if (n.nodeType !== 1) return;
        fixEl(n);
        if (n.querySelectorAll) n.querySelectorAll("[src],[href]").forEach(fixEl);
      });
    });
  }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["src", "href"] });
})();
