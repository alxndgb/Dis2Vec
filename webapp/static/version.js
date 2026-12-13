/* Web app version badge (top left): version, build hash and server start time from GET /api/version. */
(function () {
  "use strict";
  function stamp(iso) {
    var d = new Date(iso);
    if (isNaN(d)) { return iso || ""; }
    function p(n) { return (n < 10 ? "0" : "") + n; }
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }
  function render(el, v) {
    el.textContent = "webapp v" + v.version + " \u00b7 build " + v.build;
    el.title = "Web app v" + v.version + ", build " + v.build + ", server started " + stamp(v.started) +
      " (your local time). The build changes whenever the deployed code changes.";
  }
  function load() {
    var el = document.getElementById("app-version");
    if (!el) { return; }
    fetch("api/version", { cache: "no-store" }).then(function (r) { return r.json(); })
      .then(function (v) { render(el, v); window.DISATLAS_WEBAPP_VERSION = v; })
      .catch(function () { el.textContent = "webapp version unavailable"; });
  }
  if (typeof module !== "undefined" && module.exports) { module.exports = { stamp: stamp, render: render }; }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") { document.addEventListener("DOMContentLoaded", function () { load(); }); } else { load(); }
  }
})();
