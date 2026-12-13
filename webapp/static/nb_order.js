/* DisAtlas H51 display rule (author decision): infectious diseases are listed after disease-specific neighbours.
 * Display only: rows, rank numbers (= score rank) and scores are never changed; nothing is removed.
 * The `infectious` flag on each row comes from the server (app/infectious.py, MONDO:0005550 branch). */
(function (root) {
  "use strict";
  var KEY = "disatlas.nb.prioritise";
  var TIP = "Infectious diseases share immune and complement links with many conditions, so they are listed after " +
            "disease-specific neighbours. Scores are unchanged.";
  // rows -> { order: [row index in display order], nMain, nInf } ; stable in both groups. on=false -> identity order.
  function displayOrder(rows, on) {
    var main = [], inf = [];
    (rows || []).forEach(function (r, i) { (on && r && r.infectious ? inf : main).push(i); });
    return { order: main.concat(inf), nMain: main.length, nInf: inf.length };
  }
  function isOn(store) {
    try { var s = store || root.localStorage; return !s || s.getItem(KEY) !== "0"; } catch (e) { return true; }
  }
  function setOn(on, store) {
    try { (store || root.localStorage).setItem(KEY, on ? "1" : "0"); } catch (e) { /* storage unavailable */ }
  }
  var api = { KEY: KEY, TIP: TIP, displayOrder: displayOrder, isOn: isOn, setOn: setOn };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; } else { root.DisAtlasNbOrder = api; }
})(typeof window !== "undefined" ? window : this);
