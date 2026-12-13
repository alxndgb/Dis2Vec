/* v4.10.0 shading.js core: flags, classes, tags, tooltips, legend toggles, filter, persistence, chat-link decoration.
   Synthetic data only. Node v10 compatible. Run: node webapp/tests/test_shading_core.js */
"use strict";
var assert = require("assert"), path = require("path");
var mod = require(path.join(__dirname, "..", "static", "shading.js"));

function memStore() { var m = {}; return { getItem: function (k) { return k in m ? m[k] : null; }, setItem: function (k, v) { m[k] = String(v); }, _m: m }; }
var store = memStore(), SH = mod.createShading(store);
SH.setHubs(["SYN:HUB"], "Hub disease: top 1% of 1,000 diseases (at least 50 neighbours).");
var rows = [
  { disease_id: "SYN:A", status: "approved" },
  { disease_id: "SYN:HUB", status: "phase2" },
  { disease_id: "SYN:B", status: "phase3", holdout: true },
  { disease_id: "SYN:HUB", status: "phase1", holdout: true }
];

// flags / classes / tags
assert.deepStrictEqual(SH.flags(rows[0]), { hub: false, holdout: false });
assert.deepStrictEqual(SH.flags(rows[1]), { hub: true, holdout: false });
assert.deepStrictEqual(SH.flags(rows[2]), { hub: false, holdout: true });
assert.strictEqual(SH.classes(rows[0]), "");
assert.strictEqual(SH.classes(rows[1]), "sh-hub");
assert.strictEqual(SH.classes(rows[2]), "sh-holdout");
assert.strictEqual(SH.classes(rows[3]), "sh-hub sh-holdout");
assert.strictEqual(SH.flags({ disease_id: "SYN:HUB", hub: false }).hub, false, "explicit server flag wins");
assert.strictEqual(SH.flags({ neighbour: "SYN:HUB" }).hub, true, "trace rows keyed by neighbour");
var t1 = SH.tags(rows[1]), t2 = SH.tags(rows[2]);
assert.ok(/class="tag hub"/.test(t1) && />hub</.test(t1), t1);
assert.ok(/at least 50 neighbours/.test(t1), "hub tooltip states the rule");
assert.ok(/class="tag holdout"/.test(t2) && />benchmark holdout</.test(t2), t2);
assert.ok(t2.indexOf('title="In the benchmark holdout split used for model selection; shown for completeness"') >= 0, t2);
assert.strictEqual(SH.tags(rows[0]), "");

// legend entries = toggles, default shown
var c = SH.counts(rows);
assert.deepStrictEqual(c, { hub: 2, holdout: 2 });
var lg = SH.legendHtml(c);
assert.ok(/data-sh="hub"/.test(lg) && /data-sh="holdout"/.test(lg), lg);
assert.ok(/hub diseases \(lighter shade\) <b>2<\/b>/.test(lg) && /benchmark holdout links <b>2<\/b>/.test(lg), lg);
assert.ok(!/ off"/.test(lg) && /aria-pressed="true"/.test(lg), "default: shown");
assert.ok(!/data-sh="hub"/.test(SH.legendHtml({ hub: 0, holdout: 1 })), "no entry for an absent kind");
assert.strictEqual(SH.filter(rows).length, 4, "everything shown by default");

// toggles hide / show, persist, notify
var seen = [];
SH.onChange(function (k, on) { seen.push(k + ":" + on); });
assert.strictEqual(SH.toggle("hub"), false);
assert.deepStrictEqual(SH.filter(rows).map(function (r) { return r.disease_id; }), ["SYN:A", "SYN:B"]);
assert.ok(/data-sh="hub" aria-pressed="false"/.test(SH.legendHtml(c)) && /sh-toggle  off/.test(SH.legendHtml(c)), SH.legendHtml(c));
SH.toggle("holdout");
assert.deepStrictEqual(SH.filter(rows).map(function (r) { return r.disease_id; }), ["SYN:A"]);
assert.strictEqual(store._m["disatlas.show.hub"], "0");
var SH2 = mod.createShading(store);
assert.strictEqual(SH2.isShown("hub"), false, "toggle remembered");
SH.setShown("hub", true); SH.setShown("holdout", true);
assert.strictEqual(SH.filter(rows).length, 4);
assert.deepStrictEqual(seen, ["hub:false", "holdout:false", "hub:true", "holdout:true"]);
SH.setShown("bogus", false); assert.strictEqual(seen.length, 4, "unknown kind ignored");

// map style
assert.deepStrictEqual(SH.mapStyle(rows[0]), { alpha: 0.82, ring: null, hub: false, holdout: false });
assert.ok(SH.mapStyle(rows[1]).alpha < SH.mapStyle(rows[0]).alpha, "hub drawn lighter");
assert.strictEqual(SH.mapStyle(rows[2]).ring, SH.COLOUR.holdout);
assert.notStrictEqual(SH.COLOUR.hub, SH.COLOUR.holdout, "two distinct shades");

// chat-link decoration (stub anchors)
function A(href) {
  var cls = {}, after = [];
  return { dataset: { map: href }, getAttribute: function () { return href; }, _cls: cls, _after: after,
    classList: { add: function (x) { cls[x] = 1; } }, insertAdjacentHTML: function (pos, h) { after.push(h); } };
}
var as = [A("map:disease/SYN:HUB"), A("map:disease/SYN:B"), A("map:disease/SYN:A"), A("map:drug/SYN:DRUG")];
SH.setHoldoutIds(["SYN:B"]);
SH.decorate({ querySelectorAll: function () { return as; } });
assert.ok(as[0]._cls["sh-hub"] && /tag hub/.test(as[0]._after.join("")));
assert.ok(as[1]._cls["sh-holdout"] && /benchmark holdout/.test(as[1]._after.join("")));
assert.strictEqual(Object.keys(as[2]._cls).length, 0); assert.strictEqual(as[3]._after.length, 0);
SH.decorate({ querySelectorAll: function () { return as; } });
assert.strictEqual(as[0]._after.length, 1, "decorate is idempotent");
console.log("shading core ok");
