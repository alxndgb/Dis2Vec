// v4.15.23: opening zoom on /nochat/ and the optional duration of DisAtlasMap.zoomTo
const assert = require("assert"); const fs = require("fs"); const path = require("path"); const vm = require("vm");
const S = (f) => fs.readFileSync(path.join(__dirname, "../static", f), "utf8");
const map = S("map.js"), nc = S("nochat/nochat.js"), nhtml = S("nochat/index.html"), ix = S("index.html");
assert.ok(/function animateTo\(t, tag, ms\)/.test(map) && /\(ms > 0 \? ms : ANIM_MS\)/.test(map), "animateTo takes a duration");
assert.ok(/ANIM_MS = 350/.test(map), "default animation unchanged");
assert.ok(/zoomTo: function \(t, opts\)/.test(map) && /Math\.min\(\+opts\.ms, 10000\)/.test(map), "zoomTo takes {ms}, capped");
assert.ok(/zoomToIds\(Array\.from\(S\.nbr\)\.concat\(S\.query \? \[S\.query\] : \[\]\), ms\)/.test(map), "neighbours zoom passes the duration");
assert.ok(/map\.js\?v=v41523/.test(ix) && /map\.js\?v=v41523/.test(nhtml) && /nochat\.js\?v=v4152[3456]/.test(nhtml), "cache tags");
// the page script: run it with fakes and watch what it asks the map to do
const calls = []; const timers = [];
const box = { URLSearchParams, URL, DisAtlasMap: { zoomTo: (t, o) => { calls.push([t, o && o.ms]); return calls.length < 2 ? 0 : 5; } },
  setTimeout: (f, ms) => { timers.push([f, ms]); return timers.length; } };
box.window = box; vm.createContext(box); vm.runInContext(nc, box);
const ms = (q) => box.DisAtlasNoChatZoom.ms(q);
assert.strictEqual(ms(""), 3000); assert.strictEqual(ms("?zoom=0"), 0); assert.strictEqual(ms("?zoom=5"), 5000);
assert.strictEqual(ms("?zoom=99"), 10000); assert.strictEqual(ms("?zoom=0.1"), 500); assert.strictEqual(ms("?zoom=abc"), 3000);
box.DisAtlasNoChatZoom.open({}, 3000, 6);
assert.deepStrictEqual(calls[0], ["neighbours", 3000], "first tries the neighbours");
assert.deepStrictEqual(calls[1], ["selection", 3000], "falls back to the selection");
assert.strictEqual(calls.length, 2, "stops once something was framed");
calls.length = 0; box.DisAtlasNoChatZoom.open({}, 0, 6); assert.strictEqual(calls.length, 0, "zoom=0 does nothing");
console.log("test_v41523_open_zoom: ok");
