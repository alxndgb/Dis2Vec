// v4.15.17: the radar in the window opened by openSet (the target window). bodyHtml is run for real on stubs; openSet is checked in source.
const fs = require("fs"), assert = require("assert"), path = require("path");
const pv = fs.readFileSync(path.join(__dirname, "..", "static", "pair_view.js"), "utf8");
// openSet passes the radar only when the pair scores loaded
assert.ok(/withPairs\(bodyHtml\(r, st, PP && PP\.members \? radarHtml\(PP, PP\.members\) : ""\)\)/.test(pv), "openSet builds the radar from the set_pairs answer");
// radarHtml itself: empty for fewer than 3 members, for no answer, and when the radar module is missing
const k = pv.indexOf("  function radarHtml("), l = pv.indexOf("\n  }\n", k) + 4;
const rh = (win) => new Function("window", "qm", pv.slice(k, l) + "\nreturn radarHtml;")(win, () => "");
const P = { cos_universe: 100 };
assert.strictEqual(rh({ DisAtlasRadar: { svg: () => "<svg></svg>" } })(P, [1, 2]), "", "two members: none");
assert.strictEqual(rh({ DisAtlasRadar: { svg: () => "<svg></svg>" } })(null, [1, 2, 3]), "", "no answer: none");
assert.strictEqual(rh({})(P, [1, 2, 3]), "", "module missing: none");
assert.ok(/<svg><\/svg>/.test(rh({ DisAtlasRadar: { svg: () => "<svg></svg>" } })(P, [1, 2, 3])), "three members: radar");
console.log("test_v41517_target_radar: ok");
