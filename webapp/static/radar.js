/* v4.15.16: the radar of the Why window for three or more selected diseases, drawn like panel b of the manuscript's complement figure
   (Figure S25 b): a filled polygon on spokes, one spoke per pair of selected diseases, the value being the percentile of the pair's cosine
   among all disease pairs; the scale is fixed for every selection: centre 0, rings at 25, 50, 75 and 100 (v4.15.19), with a light green band from 90 to 100, yellow from 70 to 90 and red below 70. With six or more diseases a spoke is one
   disease and shows its mean over its pairs. Display only. */
(function () {
  "use strict";
  var LO = 0, HI = 100, TICKS = [25, 50, 75, 100], BANDS = [[100, "pv-rd-g"], [90, "pv-rd-y"], [70, "pv-rd-r"]], R = 92, MAX_PAIR_MODE = 5, LINE = 11;
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function f1(v) { return (Math.round(v * 10) / 10).toFixed(1); }
  function wrap(text, width, maxLines) {
    var words = String(text || "").split(/\s+/).filter(Boolean), lines = [], cur = "";
    words.forEach(function (w) {
      if (cur && (cur + " " + w).length > width) { lines.push(cur); cur = w; } else { cur = cur ? cur + " " + w : w; }
    });
    if (cur) { lines.push(cur); }
    lines = lines.map(function (l) { return l.length > width ? l.slice(0, width - 1) + "…" : l; });
    if (lines.length > maxLines) { lines = lines.slice(0, maxLines); lines[maxLines - 1] = lines[maxLines - 1].replace(/…?$/, "") + "…"; }
    return lines;
  }
  function spokes(P, members) {
    var n = (members || []).length, pairs = ((P && P.pairs) || []).filter(function (p) { return typeof p.cos_percentile === "number"; });
    if (n < 3 || !pairs.length) { return null; }
    var items = [], mode = n > MAX_PAIR_MODE ? "disease" : "pair";
    if (mode === "pair") {
      if (pairs.length !== n * (n - 1) / 2) { return null; }
      items = pairs.map(function (p) { return { label: (p.a_label || p.a) + " – " + (p.b_label || p.b), value: p.cos_percentile, key: p.a + "|" + p.b }; });
    } else {
      var acc = {};
      pairs.forEach(function (p) { [[p.a, p.a_label], [p.b, p.b_label]].forEach(function (e) { (acc[e[0]] = acc[e[0]] || { label: e[1] || e[0], v: [] }).v.push(p.cos_percentile); }); });
      Object.keys(acc).forEach(function (id) { var a = acc[id]; items.push({ label: a.label, value: a.v.reduce(function (x, y) { return x + y; }, 0) / a.v.length, key: id }); });
    }
    if (items.length < 3) { return null; }
    items.sort(function (x, y) { return (y.value - x.value) || (x.key < y.key ? -1 : 1); });   // the closest first, at the top, then clockwise
    return { mode: mode, items: items };
  }
  function svg(P, members) {
    var S = spokes(P, members); if (!S) { return ""; }
    var K = S.items.length, out = [];
    var pos = function (k, r) { var t = 2 * Math.PI * k / K; return [r * Math.sin(t), -r * Math.cos(t)]; };
    var rad = function (v) { return R * (Math.min(HI, Math.max(LO, v)) - LO) / (HI - LO); };
    var alt = S.items.map(function (i) { return i.label + ": " + f1(i.value); }).join("; ");
    out.push('<svg class="pv-radar-svg" viewBox="-240 -150 480 310" role="img" aria-labelledby="pv-rd-t pv-rd-d" xmlns="http://www.w3.org/2000/svg">');
    out.push('<title id="pv-rd-t">Radar of the percentile of each ' + (S.mode === "pair" ? "pair" : "disease") + ' among all disease pairs</title><desc id="pv-rd-d">' + esc(alt) + "</desc>");
    BANDS.forEach(function (b) { out.push('<circle class="pv-rd-band ' + b[1] + '" cx="0" cy="0" r="' + rad(b[0]).toFixed(1) + '"/>'); });   // largest first, so the smaller bands lie on top
    TICKS.forEach(function (t) { out.push('<circle class="pv-rd-ring" cx="0" cy="0" r="' + rad(t).toFixed(1) + '"/>'); });
    S.items.forEach(function (it, k) { var e = pos(k, R); out.push('<line class="pv-rd-spoke" x1="0" y1="0" x2="' + e[0].toFixed(1) + '" y2="' + e[1].toFixed(1) + '"/>'); });
    var pts = S.items.map(function (it, k) { return pos(k, rad(it.value)); });
    out.push('<polygon class="pv-rd-poly" points="' + pts.map(function (p) { return p[0].toFixed(1) + "," + p[1].toFixed(1); }).join(" ") + '"/>');
    pts.forEach(function (p) { out.push('<circle class="pv-rd-pt" cx="' + p[0].toFixed(1) + '" cy="' + p[1].toFixed(1) + '" r="2.6"/>'); });
    var ta = 2 * Math.PI * (Math.round(210 / (360 / K) - 0.5) + 0.5) / K;                // ring labels on the ray between two spokes, lower left
    TICKS.forEach(function (t) { var r = rad(t); out.push('<text class="pv-rd-tick" x="' + (r * Math.sin(ta)).toFixed(1) + '" y="' + (-r * Math.cos(ta) + 3).toFixed(1) + '" text-anchor="middle">' + (t === HI ? "100" : String(t)) + "</text>"); });
    S.items.forEach(function (it, k) {
      var frac = (Math.min(HI, Math.max(LO, it.value)) - LO) / (HI - LO), sg = frac < 0.6 ? 1 : -1, t = 2 * Math.PI * k / K;
      var q = pos(k, rad(it.value)), x = q[0] + sg * 11 * Math.sin(t), y = q[1] - sg * 11 * Math.cos(t) + 3;
      out.push('<text class="pv-rd-val" x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" text-anchor="middle">' + f1(it.value) + "</text>");
    });
    S.items.forEach(function (it, k) {
      var t = 2 * Math.PI * k / K, s = Math.sin(t), c = Math.cos(t), p = pos(k, R + 9), L = wrap(it.label, 18, 4);
      var anchor = s > 0.3 ? "start" : (s < -0.3 ? "end" : "middle"), y0 = c > 0.5 ? -(L.length - 1) * LINE : (c < -0.5 ? 8 : -(L.length - 1) * LINE / 2 + 3);
      out.push('<text class="pv-rd-ax" x="' + p[0].toFixed(1) + '" y="' + (p[1] + y0).toFixed(1) + '" text-anchor="' + anchor + '"><title>' + esc(it.label) + "</title>" +
        L.map(function (l, i) { return '<tspan x="' + p[0].toFixed(1) + '" dy="' + (i ? LINE : 0) + '">' + esc(l) + "</tspan>"; }).join("") + "</text>");
    });
    out.push("</svg>");
    return out.join("");
  }
  window.DisAtlasRadar = Object.freeze({ svg: svg, spokes: spokes, wrap: wrap });
})();
